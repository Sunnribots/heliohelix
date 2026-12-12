import {SwapStorage} from './storage.mjs';
import {SwapCycle} from './swap.mjs';
import {waterInlet} from './truck.mjs';

const time=t=>{
  if(!Number.isFinite(t) || t<0 || t>Number.MAX_SAFE_INTEGER)throw Error('补给时刻必须为有效仿真秒数');
  return t;
};
function count(n) {
  if(!Number.isInteger(n) || n<0 || n>64)throw Error('工位与整套备包数应为 0 至 64 的整数');
  return n;
}

// Reuse the single-truck nominal, aligned workflow. A fleet reservation spans
// the stationary service only; reaching the bay and driving away are road legs.
function swapDuration(vehicle) {
  const cycle=new SwapCycle(vehicle);
  const observation={ready:true,aligned:true,speedMps:0,dxM:0,dyM:0,yawRad:0};
  let ticks=0;
  while(!cycle.done && !cycle.fault) {
    cycle.step(.1,observation);
    ticks++;
  }
  if(cycle.fault)throw Error(cycle.fault);
  return ticks/10;
}

function waterSetup(vehicle) {
  const inlet=waterInlet(vehicle);
  if(!inlet.clear)throw Error('收臂后加水口仍受遮挡');
  // Same settle, traverse and plunge speeds as ServiceController.
  const slide=Math.ceil(10*inlet.alignmentTravelM/.45);
  const lower=Math.ceil(10*(inlet.retractedHeightM-inlet.z+inlet.insertionM)/.35);
  return (Math.ceil(.75*10)+2*(slide+lower))/10;
}

// Full sets stay in the ledger until the measured cycle duration has elapsed.
// While held they are neither rechargeable nor assignable to another bay.
// Swap durations are equal, so completions follow the order of starts.
class Ledger {
  constructor(settings,capacity,record=false) {
    this.bank=new SwapStorage(settings,capacity);
    this.held=[];
    if(record)this.timeline=[];
    this.record();
  }
  forecast() {
    // Copy only mutable state. A route score must not consume real inventory
    // or integrate power beyond the next event on the fleet clock.
    const b=this.bank;
    const bank=Object.assign(Object.create(SwapStorage.prototype),b,{
      indices:b.indices.slice(),stock:b.stock.slice(),feeds:b.feeds.map(f=>({...f}))
    });
    return Object.assign(Object.create(Ledger.prototype),{bank,held:this.held.slice()});
  }
  get ready() {
    const b=this.bank;
    return b.stock.filter(kWh=>kWh===b.config.pack_kwh).length>this.held.length;
  }
  snapshot() {
    const s=this.bank.snapshot();
    return {...s,readySets:s.readySets-this.held.length,reservedSets:this.held.length};
  }
  record() {
    if(!this.timeline)return;
    const {elapsedS:at,readySets,reservedSets,storedKWh,inputKW,availableKW,swaps}=this.snapshot();
    const point={at,readySets,reservedSets,storedKWh,inputKW,availableKW,swaps};
    if(this.timeline.at(-1)?.at===at)this.timeline.pop();
    this.timeline.push(point);
  }
  hold(job) {
    if(!this.ready)throw Error('无可预留的满电套装');
    this.held.push(job);
    this.record();
  }
  advance(limit) {
    // Stop at each feed change, release and full pack. At constant power,
    // SwapStorage gives the fullest incomplete pack first use of a port.
    const b=this.bank;
    const {pack_kwh:pack,rate,efficiency}=b.config;
    while(b.elapsedS<limit) {
      if(limit===Infinity && this.ready)return true;
      let next=Math.min(limit,b.nextS,this.held[0]?.endS??Infinity);
      const power=Math.min(b.inputKW,rate);
      if(power>0) {
        const fullest=Math.max(...b.stock.filter(kWh=>kWh<pack));
        const fullS=(pack-fullest)*3600/(power*efficiency);
        next=Math.min(next,b.elapsedS+fullS);
      }
      // No further feed or returns, or no representable charging instant.
      if(!Number.isFinite(next) || next<=b.elapsedS || next>Number.MAX_SAFE_INTEGER)return false;
      b.step(next-b.elapsedS);
      while(this.held[0]?.endS<=b.elapsedS) {
        const job=this.held.shift();
        if(b.exchange(job.oldKWh)===null)throw Error('备用库存交割失败');
      }
      this.record();
    }
    return true;
  }
}

// The event loop submits admissions in arrival order, breaking ties in its
// deterministic dispatch order. Both the bay and the battery must be free
// at the start. Water points have separate calendars and independent flows.
export class FleetDepot {
  constructor({stations,swapBays=1,waterBays=1,spareSets,storage={},vehicle}) {
    this.capacity=vehicle.battery.capacityKWh;
    const configured=storage.ports??storage.initialKWh?.length??
      (storage.capacityKWh==null?1:storage.capacityKWh/this.capacity);
    const sets=count(spareSets??configured);
    if(storage.ports!=null && storage.ports!==sets)throw Error('配电计划与备包套数不匹配');
    this.settings={...storage,ports:sets};
    this.ledger=sets?new Ledger(this.settings,this.capacity):null;
    const bays=Array(count(swapBays)).fill(0);
    this.swapS=bays.length && sets && stations.some(s=>s.kind==='swap')?swapDuration(vehicle):0;
    this.waterSetupS=count(waterBays) && stations.some(s=>s.kind==='water')?waterSetup(vehicle):0;
    this.maxLitres=vehicle.tank?.capacityL??0;
    this.swapJobs=[];
    this.stations=new Map();
    this.busyUntil=new Map();
    this.lastArrival=0;
    for(const {id,kind,fillLPerS=5} of stations) {
      if(!id || this.stations.has(id) || !['swap','water'].includes(kind))throw Error('补给站点编号或类型无效');
      if(kind==='water' && (!Number.isFinite(fillLPerS) || fillLPerS<=0))throw Error('补水流量无效');
      this.stations.set(id,{kind,fillLPerS,bays:kind==='swap'?bays:Array(waterBays).fill(0)});
    }
  }

  slot(stationId,arrivalS) {
    time(arrivalS);
    const station=this.stations.get(stationId);
    if(!station)throw Error('未知补给站点');
    const {kind,bays}=station;
    if(!bays.length || kind==='swap' && !this.ledger)return null;
    const free=Math.min(...bays);
    const index=bays.indexOf(free),bayS=Math.max(free,arrivalS);
    if(kind==='water')return {station,index,bayS,startS:bayS};
    const projected=this.ledger.forecast();
    if(!projected.advance(bayS) || !projected.advance(Infinity))return null;
    return {station,index,bayS,startS:projected.bank.elapsedS,projected};
  }

  estimate(stationId,arrivalS,announced=[]) {
    const queue=announced.filter(a=>a.arrivalS<=arrivalS).sort((a,b)=>a.arrivalS-b.arrivalS);
    if(!queue.length)return this.slot(stationId,arrivalS)?.startS??Infinity;
    // Forecast the FCFS order including en-route vehicles, without committing
    // a pack, consuming capacity or changing the real station's event clock.
    const station=this.stations.get(stationId);
    const projection=Object.assign(Object.create(FleetDepot.prototype),this,{
      stations:new Map([[stationId,{...station,bays:station.bays.slice()}]]),
      ledger:this.ledger?.forecast(),swapJobs:[],busyUntil:new Map()
    });
    for(const item of queue)if(!projection.reserve({...item,stationId}))return Infinity;
    return projection.slot(stationId,arrivalS)?.startS??Infinity;
  }

  reserve({stationId,vehicleId,arrivalS,oldKWh,litres}) {
    if(!vehicleId || time(arrivalS)<this.lastArrival)throw Error('请按车辆到站时刻依次预约');
    if(arrivalS<this.busyUntil.get(vehicleId))throw Error('同一辆车不能重叠预约补给');
    const slot=this.slot(stationId,arrivalS);
    if(!slot)return null;
    const {station,index,bayS,startS,projected}=slot;
    const {kind,fillLPerS}=station;
    const swap=kind==='swap';
    if(swap?(!Number.isFinite(oldKWh) || oldKWh<0 || oldKWh>this.capacity):
        (!Number.isFinite(litres) || litres<=0 || litres>this.maxLitres))throw Error('交回电量或所需补水量无效');
    const duration=swap?this.swapS:this.waterSetupS+Math.ceil(litres/fillLPerS*10)/10;
    const endS=time(startS+duration);
    const job=Object.freeze({kind,stationId,vehicleId,arrivalS,startS,endS,bay:index+1,
      waitS:startS-arrivalS,stockWaitS:startS-bayS,bayWaitS:bayS-arrivalS,
      ...(swap?{oldKWh,newKWh:this.capacity}:{litres,fillLPerS})});
    if(swap) {
      projected.hold(job);
      this.ledger=projected;
      this.swapJobs.push(job);
    }
    station.bays[index]=endS;
    this.busyUntil.set(vehicleId,endS);
    this.lastArrival=arrivalS;
    return job;
  }

  finish(timeS) {
    time(timeS);
    if(!this.ledger) {
      const zero={readySets:0,reservedSets:0,storedKWh:0,inputKW:0,availableKW:0,swaps:0};
      return {...zero,elapsedS:timeS,capacityKWh:0,packKWh:this.capacity,sets:0,
        source:'未配置备包',feeds:[],receivedKWh:0,chargedKWh:0,lossKWh:0,
        issuedKWh:0,returnedKWh:0,unusedKWh:0,timeline:[{at:0,...zero}]};
    }
    const ledger=new Ledger(this.settings,this.capacity,true);
    for(const job of this.swapJobs) {
      if(job.startS>timeS)break;
      if(!ledger.advance(job.startS))throw Error('换电开始时刻无效');
      ledger.hold(job);
    }
    if(!ledger.advance(timeS))throw Error('储能回放时刻无效');
    return {...ledger.snapshot(),timeline:ledger.timeline};
  }
}
