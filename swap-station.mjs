import {SwapCycle} from './swap.mjs';
import {SwapStorage} from './storage.mjs';
import {driveStep} from './truck.mjs';

// Relative position of the vehicle reference point, observed at the bay.
// The same receiver is used in the isolated exercise and on a service trip.
export function relativeBayPose(pose,bay) {
  const dx=pose.x-bay.x,dy=pose.y-bay.y,dz=(pose.z??0)-(bay.z??0);
  if(Math.hypot(dx,dy,dz)>5)return null;
  const c=Math.cos(bay.yaw),s=Math.sin(bay.yaw);
  const mm=n=>Math.round(n*1000)/1000,a=pose.yaw-bay.yaw;
  const angle=v=>Math.round(Math.atan2(Math.sin(v),Math.cos(v))*18000/Math.PI)*Math.PI/18000;
  return {x:mm(c*dx+s*dy),y:mm(c*dy-s*dx),z:mm(dz),yaw:angle(a),
    pitch:angle(pose.pitch??0),roll:angle(pose.roll??0)};
}

export function swapAligned(r,speed) {
  return !!r && Math.abs(speed)<=.01 && Math.abs(r.x)<=.10 && Math.abs(r.y)<=.10 &&
    Math.abs(r.yaw)<=Math.PI/120 && Math.abs(r.z)<=.02 &&
    Math.abs(r.pitch)<=.01 && Math.abs(r.roll)<=.01;
}

// One vehicle occupies the bay until both sides are locked and all forks
// have cleared it. Transfer the pair and residual kWh atomically, once.
export class SwapVisit {
  constructor(vehicle,station,storage,oldKWh,receiver) {
    this.cycle=new SwapCycle(vehicle,{receiver});
    this.storage=storage;this.stationId=station.id;
    this.oldKWh=oldKWh;this.newKWh=null;
    this.state=this.cycle.snapshot();
  }
  step(dt,r,speedMps,physicalClear=true) {
    if(this.state.fault || this.newKWh!==null)return this.snapshot();
    const aligned=physicalClear && swapAligned(r,speedMps);
    if(!this.storage.ready && aligned)return this.snapshot();
    this.state=this.cycle.step(dt,{aligned,speedMps,dxM:r?.x,dyM:r?.y,yawRad:r?.yaw,ready:this.storage.ready});
    if(this.state.done && this.state.locked && this.state.onVehicle==='new' && !this.state.fault) {
      this.newKWh=this.storage.exchange(this.oldKWh);
      if(this.newKWh===null)throw Error('换电站备电库存与换电记录不一致');
    }
    return this.snapshot();
  }
  snapshot() {
    const wait=!this.storage.ready && !this.state.fault && this.newKWh===null;
    return {...this.state,...(wait?{phase:'wait-stock',label:'等待配电回充备包',
      robots:this.state.robots.map(r=>r.id==='B'?{...r,load:null}:r)}:{}),
      oldKWh:this.oldKWh,newKWh:this.newKWh,stationId:this.stationId,storage:this.storage.snapshot()};
  }
}

// A short independent bay test. Only the straight ends of the supplied
// approach and departure paths are used. No return link is inferred here.
export class SwapTrial {
  constructor(scene,station) {
    this.scene=scene;this.station=station;
    const {bay,access,exit}=station;
    const span=p=>Math.hypot(p.x-bay.x,p.y-bay.y);
    this.entryM=Math.min(4.8,span(access.at(-2)));
    const first=exit?.find(p=>span(p)>.001);
    this.exitM=first?Math.min(8,span(first)):0;
    this.capacity=scene.vehicle.battery.capacityKWh;
    this.initial=scene.service.initialEnergyKWh??this.capacity*scene.vehicle.battery.initialSoc;
    this.phase='idle';this.stored=this.initial;this.speed=0;this.position=-this.entryM;
    this.storage=new SwapStorage(scene.service.swap.storage,this.capacity);
  }
  get pose() {
    const b=this.station.bay;
    return {...b,x:b.x+this.position*Math.cos(b.yaw),y:b.y+this.position*Math.sin(b.yaw),z:b.z??0};
  }
  start() {
    this.storage=new SwapStorage(this.scene.service.swap.storage,this.capacity);
    this.speed=0;this.position=-this.entryM;this.stored=this.initial;this.fault=null;
    this.visit=new SwapVisit(this.scene.vehicle,this.station,this.storage,this.initial);
    this.phase='entry';
    if(!this.exitM||this.station.entryReverse||this.station.enabled===false||this.station.reachable===false)
      this.stop('换电位缺少可用的前进出入路径');
    return this.snapshot();
  }
  stop(reason) {this.speed=0;this.phase='fault';this.fault=reason;}
  step(seconds) {
    if(!Number.isFinite(seconds)||seconds<0||seconds>600)throw Error('换电推演步长无效');
    const n=Math.ceil(seconds/.05),dt=seconds/n;
    for(let i=0;i<n&&!['idle','fault','complete'].includes(this.phase);i++) {
      this.storage.step(dt);
      const f=this.scene.feedback;
      if(f?.wheelLost || f?.supplyOffline || f?.bayOffline) {this.stop('换电反馈中断，停车检查');break;}
      const reading=relativeBayPose(this.pose,this.station.bay);
      if(this.phase==='swap') {
        const result=this.visit.step(dt,reading,this.speed);
        if(result.fault)this.stop(result.fault);
        else if(result.done && result.newKWh!==null) {
          this.stored=result.newKWh;this.phase='exit';this.departureM=0;
        }
        continue;
      }
      const entering=this.phase==='entry';
      if(entering&&!reading) {this.stop('换电位测距失效');break;}
      const left=entering?-reading.x:this.exitM-this.departureM;
      if(left<=.002 && this.speed<=.01) {
        this.speed=0;this.phase=entering?'swap':'complete';continue;
      }
      const move=driveStep(this.scene.vehicle,this.speed,Math.min(1.2,Math.max(0,left*2)),dt);
      this.position+=move.distanceM;this.speed=move.speedMps;
      if(!entering)this.departureM+=move.distanceM;
    }
    return this.snapshot();
  }
  snapshot() {
    const swap=this.visit?.snapshot();
    const labels={idle:'待命',entry:'驶入换电位',swap:swap?.label,exit:'已锁紧，向前出站',complete:'换电完成，车辆已出站',fault:this.fault};
    return {phase:this.phase,label:labels[this.phase],pose:this.pose,speedMps:this.speed,
      swap,storage:swap?.storage??this.storage.snapshot(),soc:this.stored/this.capacity,storedKWh:this.stored,
      deliveredKWh:this.stored-this.initial,station:this.station,plugged:false};
  }
  disconnect() {
    this.phase='idle';this.speed=0;this.visit=null;this.stored=this.initial;this.position=-this.entryM;
    this.storage=new SwapStorage(this.scene.service.swap.storage,this.capacity);
  }
}
