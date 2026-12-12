import {createDemo,routePose,routeLength} from './scene.mjs';
import {withWashDesign} from './wash-design.mjs';
import {resolveModels} from './models.mjs';
import {TrafficInterlock,trafficRadar} from './traffic.mjs';
import {FleetDepot} from './fleet-depot.mjs';
import {normalizeStorage} from './storage.mjs';

const defaults={vehicles:6,manual:1,swapSites:2,swapBays:1,waterBays:1,spareSets:6,
  allowInferred:true,workers:true,seed:42,exercise:false};
export function fleetConfig(input={}) {
  if(!input || Array.isArray(input) || typeof input!=='object' ||
     Object.keys(input).some(k=>!Object.hasOwn(defaults,k)&&k!=='storage'))throw Error('请核对车队参数');
  const c={...defaults,...input};
  for(const [key,min,max] of [['vehicles',2,24],['manual',0,Math.min(4,Math.floor((c.vehicles-1)/2))],
    ['swapSites',1,4],['swapBays',1,8],['waterBays',1,4],['spareSets',1,32],['seed',1,999999]]) {
    if(key==='manual'&&input.manual===undefined)c.manual=Math.min(c.manual,max);
    if(!Number.isInteger(c[key]) || c[key]<min || c[key]>max)throw Error(key==='manual'?
      '人工车应少于无人车，最多 4 辆':'车队参数 '+key+' 应为 '+min+' 至 '+max+' 的整数');
  }
  for(const key of ['allowInferred','workers','exercise'])if(typeof c[key]!=='boolean')throw Error('开关参数无效');
  if(c.storage!==undefined) {
    if(!Array.isArray(c.storage?.fields)||c.storage.fields.length>32 ||
      c.storage.fields.reduce((n,r)=>n+(r?.intervals?.length??Infinity),0)>2048)throw Error('配电计划需提供 fields，最多 32 个镜场、2048 条分配时段');
    if(c.storage.ports!=null&&c.storage.ports!==c.spareSets)throw Error('配电计划与每站备用电池套数不符');
    normalizeStorage({...c.storage,ports:c.spareSets});
  }
  return c;
}

const truck=withWashDesign(createDemo(),'efficient').vehicle;
const models=resolveModels();
const panelArea=5.8*3.5,perMirrorL=.8*panelArea,perMirrorKWh=.012*panelArea;
const {capacityKWh:capacity}=truck.battery,waterCapacity=truck.tank.capacityL;
const cruise=truck.drive.cruiseMps;
const auxKW=.75,driveKWhPerM=.0015;
const energy=(meters,seconds,washed=0)=>meters*driveKWhPerM+seconds*auxKW/3600+washed*perMirrorKWh;
const span=(a,b)=>Math.hypot(a.x-b.x,a.y-b.y);
const coord=p=>({x:p.x,y:p.y});
const cleanTime=(m,n,manual)=>n?m/.52+n*(manual?12:8)+10:0;
const minimumWater=waterCapacity*.05,minimumEnergy=capacity*.12;
const rounded=v=>Math.round(v*1000)/1000;

// Add one site at a time, minimizing total round-trip access distance weighted
// by assigned mirrors. Existing DT facilities are retained. No straight-line
// shortcut is allowed between a disconnected candidate and an aisle.
export function selectSites(network,wanted) {
  const chosen=network.stations.filter(s=>s.kind==='swap').slice(0,wanted);
  const candidates=(network.swapCandidates??[]).filter(s=>s.kind==='swap');
  // An adjacent pass can start near either gate. Treat each permitted exit
  // independently, since a vehicle need not return to the start of that pass.
  const gates=network.lanes.flatMap(lane=>{
    const nodes=lane.reversible?[lane.from,lane.to]:[lane.to];
    return nodes.map(node=>({node,weight:lane.mirrorIds.length/nodes.length}));
  });
  const distance=(gate,s)=>network.distance(gate.node,s.node)+network.distance(s.node,gate.node);
  const costs=gates.map(l=>Math.min(1e7,...chosen.map(s=>distance(l,s))));
  while(chosen.length<wanted) {
    let best,gain=0;
    for(const s of candidates) {
      if(chosen.some(c=>c.id===s.id || c.node===s.node))continue;
      const value=gates.reduce((n,l,i)=>n+Math.max(0,costs[i]-distance(l,s))*l.weight,0);
      if(value>gain) {best=s;gain=value;}
    }
    if(!best)break;
    chosen.push({...best,planned:true});
    costs.forEach((v,i)=>costs[i]=Math.min(v,distance(gates[i],best)));
  }
  return chosen;
}

function depots(config,sites,waters) {
  const storage=normalizeStorage({...config.storage,ports:config.spareSets},capacity);
  // Each site's incoming schedule has its own share of the upstream power.
  // Never duplicate the entire allocation on opening a second site.
  storage.fields=storage.fields.map(f=>({...f,intervals:f.intervals.map(t=>({...t,surplusKW:t.surplusKW/sites.length}))}));
  const banks=new Map();
  sites.forEach((s,i)=>{
    const stations=i===0?[s,...waters]:[s];
    const depot=new FleetDepot({...config,vehicle:truck,stations,storage});
    for(const site of stations)banks.set(site.id,depot);
  });
  return banks;
}

function finishBanks(sites,banks,durationS) {
  const byStation=Object.fromEntries(sites.map(s=>[s.id,banks.get(s.id).finish(durationS)]));
  const accounts=Object.values(byStation);
  const sum=k=>accounts.reduce((n,a)=>n+a[k],0);
  const result={source:accounts[0]?.source??'无可达换电站',byStation,timeline:[]};
  for(const k of ['capacityKWh','storedKWh','readySets','swaps','receivedKWh','chargedKWh','returnedKWh','issuedKWh','lossKWh','unusedKWh'])result[k]=sum(k);
  const index=accounts.map(()=>0);
  const times=new Set(accounts.flatMap(a=>a.timeline.map(p=>p.at)));
  for(const at of [...times].sort((a,b)=>a-b)) {
    const row={at,availableKW:0,inputKW:0,readySets:0,reservedSets:0,storedKWh:0,swaps:0};
    accounts.forEach(({timeline},i)=>{
      while(index[i]+1<timeline.length && timeline[index[i]+1].at<=at)index[i]++;
      const t=timeline[index[i]];
      for(const k of ['readySets','reservedSets','availableKW','inputKW','swaps'])row[k]+=t[k];
      row.storedKWh+=t.storedKWh+(at-t.at)*t.inputKW*accounts[i].efficiency/3600;
    });
    result.timeline.push(row);
  }
  return result;
}

// Time windows for directed travel through the shared road network. Limit
// simultaneous entry at junctions and opposite use of the same narrow edge.
// Plan the full departure time before moving, so there is no mid-road deadlock.
class RoadCalendar {
  blocks=new Map();
  reserve(car,path,duration,gatesOnly=false) {
    let distance=0;
    const windows=[],key=p=>p.x.toFixed(2)+','+p.y.toFixed(2);
    const time=m=>m/path.lengthM*duration;
    if(gatesOnly){
      windows.push({key:key(path.points[0]),from:0,to:0},
        {key:key(path.points.at(-1)),from:duration,to:duration});
    } else for(let i=0;i<path.points.length;i++) {
      const pt=path.points[i],node=key(pt),start=time(distance);
      windows.push({key:node,from:start,to:start});
      if(i===path.points.length-1)break;
      const next=path.points[i+1],other=key(next);
      distance+=span(pt,next);
      const forward=node<other;
      windows.push({key:forward?node+'/'+other:other+'/'+node,from:start,to:time(distance),forward});
    }
    let departure=car.time,blocker;
    for(let i=0;i<500;i++) {
      const before=departure;
      for(const w of windows)for(const booked of this.blocks.get(w.key)??[]) {
        if(booked.car===car.id)continue;
        const gap=car.manual||booked.manual?9:5;
        const same=w.forward!=null && w.forward===booked.forward;
        const exit=same?booked.from:booked.to;
        if(departure+w.from>=exit+gap || departure+(same?w.from:w.to)<=booked.from-gap)continue;
        departure=exit+gap-w.from+1e-6;
        blocker=booked;
      }
      if(before===departure)break;
      if(i===499)throw Error('无法分配无冲突的道路时间窗');
    }
    for(const w of windows) {
      if(!this.blocks.has(w.key))this.blocks.set(w.key,[]);
      this.blocks.get(w.key).push({from:departure+w.from,to:departure+w.to,forward:w.forward,car:car.id,manual:car.manual});
    }
    return {waitS:departure-car.time,blocker};
  }
}

// A reproducible crossing on a wash segment. The stop and clearance intervals
// come from the same classified radar packets as the detailed single truck.
function crossing(seed,lane,points,manual) {
  let h=seed;
  for(const c of lane.id)h=Math.imul(h^c.charCodeAt(0),16777619)>>>0;
  const u=()=>((h=Math.imul(h,1664525)+1013904223>>>0)/4294967296);
  if(lane.mirrorIds.length<2 || u()>.32)return null;
  const n=Math.max(1,Math.floor((.25+.5*u())*lane.mirrorIds.length));
  const total=routeLength(points);
  const d=lane.mirrorOffsetsM?.length?(lane.mirrorOffsetsM[n-1]+lane.mirrorOffsetsM[n])/2:total*n/lane.mirrorIds.length;
  if(d<=0||d>=total)return null;
  const ratio=d/total;
  const pose=routePose(points,d),velocity=1+u()*.6;
  const pedestrian=y=>({id:'P',kind:'worker',width:.6,length:.6,speedMps:velocity,yaw:pose.yaw+Math.PI/2,
    x:pose.x+7*Math.cos(pose.yaw)-y*Math.sin(pose.yaw),y:pose.y+7*Math.sin(pose.yaw)+y*Math.cos(pose.yaw)});
  const interlock=new TrafficInterlock(truck,models);
  const dt=.1;
  let first,stop;
  for(let i=0;i<200;i++) {
    const timeS=i*dt,person=pedestrian(-4+velocity*timeS);
    const gate=interlock.update(trafficRadar(pose,[person],models,timeS),{timeS,dt,speedMps:first?0:.52,
      armMode:'stowed',slideM:0,slewRad:0});
    if(gate.hold)first??=coord(person);
    else if(first){stop=coord(person);break;}
  }
  if(!stop)return null;
  let m=0,split=1;
  while(split<points.length-1 && (m+=span(points[split-1],points[split]))<d)split++;
  return {n,ratio,waitS:rounded(interlock.delayS),workerFrom:first,workerTo:stop,
    left:[...points.slice(0,split),coord(pose)],right:[coord(pose),...points.slice(split)]};
}
const snapshot=v=>({waterL:rounded(v.water),energyKWh:rounded(v.power),washed:v.washed});
function append(v,kind,seconds,points,data={},meters=0,count=0) {
  if(seconds<0 || !Number.isFinite(seconds))throw Error('仿真时刻无效');
  const before=snapshot(v),startS=v.time;
  if(kind==='water')v.water=waterCapacity;
  else if(kind==='swap')v.power=capacity;
  else if(kind!=='queue') {
    v.water-=perMirrorL*count;v.washed+=count;
    v.power-=energy(meters,seconds,count);
  }
  if(v.power<-.001||v.water<-.001)throw Error('整道水电预算出现负值');
  v.time+=seconds;
  v.segments.push({kind,startS,endS:v.time,points,before,after:snapshot(v),meters,...data});
}

// Plan on the graph. A lane is reserved by one vehicle until its last
// mirror. A vehicle that needs supplies retains that reservation throughout.
export function schedule(network,input={}) {
  const config=fleetConfig(input);
  const sites=selectSites(network,config.swapSites);
  const waters=network.stations.filter(s=>s.kind==='water');
  const stations=[...sites,...waters],banks=depots(config,sites,waters);
  const lanes=[],seen=new Set(),laneIds=new Set();
  for(const source of network.lanes) {
    if(laneIds.has(source.id))throw Error('镜道编号重复');
    laneIds.add(source.id);
    const mirrorIds=[],mirrorOffsetsM=[];
    source.mirrorIds.forEach((id,index)=>{
      if(seen.has(id))return;
      seen.add(id);mirrorIds.push(id);
      mirrorOffsetsM.push(source.mirrorOffsetsM?.[index]??(index+.5)*source.lengthM/source.mirrorIds.length);
    });
    if(mirrorIds.length)lanes.push({...source,mirrorIds,mirrorOffsetsM});
  }
  const parked=sites.length?sites:waters;
  const vehicles=Array.from({length:config.vehicles},(_,i)=>{
    const manual=i>=config.vehicles-config.manual;
    // Human crews report to the original staffed depot. Autonomous units
    // are distributed across the available sites before dispatch.
    const site=parked[manual?0:i%parked.length];
    return {id:(manual?'M':'A')+String(i+1).padStart(2,'0'),manual,node:site?.node,
      point:site?coord(site):network.tower,time:0,segments:[],water:config.exercise?610:waterCapacity,
      power:config.exercise?33:capacity*truck.battery.initialSoc,washed:0,visits:0,failed:new Set()};
  });
  const pending=new Set(lanes),bookings=[],calendar=new RoadCalendar();
  const owns=new Map(),cleaned=new Set(),unreachable=new Map(),incoming=new Map();
  const summary={washed:0,laneCount:0,workM:0,transferM:0,serviceM:0,waitS:0,workerStops:0,manualStops:0,roadStops:0,
    stops:0,swaps:0,refills:0,stockWaitS:0,avoidS:0,vehicleHours:0};
  const distance=(a,b)=>a===b?0:network.distance(a,b);
  function release(v,reason) {
    if(v.job) {
      unreachable.set(v.job.id,reason);
      v.failed.add(v.job.id);pending.add(v.job.original);
      owns.delete(v.job.id);v.job=null;
    }
    v.arrival=null;
    v.reason=reason;
  }
  const returnCosts=new Map();
  function back(node) {
    if(!returnCosts.has(node))returnCosts.set(node,Math.min(...sites.map(s=>distance(node,s.node))));
    return returnCosts.get(node);
  }
  function assign(v) {
    let target,reverse,score=Infinity;
    if(v.node==null || !sites.length)return false;
    for(const lane of pending) {
      if(v.failed.has(lane.id))continue;
      const count=lane.mirrorIds.length;
      if(perMirrorL*count+minimumWater>waterCapacity) {unreachable.set(lane.id,'整道水量超出单车容量');continue;}
      for(const rev of lane.reversible?[false,true]:[false]) {
        const d=distance(v.node,rev?lane.to:lane.from);
        if(!Number.isFinite(d)||d>score)continue;
        const end=rev?lane.from:lane.to;
        if(!Number.isFinite(back(end)))continue;
        const ringStep=Number(lane.ring)-Number(v.lastRing);
        const cost=d+(v.lastRing==null?0:ringStep===1?0:Math.min(100,Math.abs(ringStep||0)*4+12))+
          (v.sector==null||lane.sector===v.sector?0:40);
        if(cost<score) {target=lane;reverse=rev;score=cost;}
      }
    }
    if(!target)return false;
    const {from,to,points}=target;
    v.job={...target,original:target,from:reverse?to:from,to:reverse?from:to,
      mirrorOffsetsM:reverse?target.mirrorOffsetsM.map(m=>target.lengthM-m).reverse():target.mirrorOffsetsM,
      points:reverse?points.slice().reverse():points};
    v.visits=0;
    pending.delete(target);
    owns.set(target.id,v.id);
    return true;
  }
  function yieldRoad(v,details,{waitS,blocker}) {
    if(waitS<=0)return;
    const human=blocker.manual || v.manual;
    append(v,'yield',waitS,[v.point],{...details,peer:blocker.car,reason:
      (human?'人工车会车避让':'路段互斥放行')+' · 等待 '+blocker.car+' 通过'});
    summary.avoidS+=waitS;
    if(human)summary.manualStops++;else summary.roadStops++;
  }
  function travel(v,to,kind,stationId) {
    if(v.node===to)return true;
    const path=network.path(v.node,to);
    if(!path||!Number.isFinite(path.lengthM))return false;
    const duration=path.lengthM/(v.manual?cruise*.85:cruise);
    const details={laneId:v.job.id,returning:kind==='transfer'&&v.visits>0,...(stationId?{stationId}:{})};
    if(duration>0) {
      yieldRoad(v,details,calendar.reserve(v,path,duration));
      append(v,kind,duration,path.points,details,path.lengthM);
      summary[v.visits?'serviceM':'transferM']+=path.lengthM;
    }
    v.node=to;v.point=coord(path.points.at(-1));return true;
  }
  function request(v,kind) {
    const job=v.job,now=v.time;
    let best=null,score=Infinity;
    for(const s of kind==='swap'?sites:waters) {
      const d=distance(v.node,s.node),rejoin=distance(s.node,job.from);
      if(!Number.isFinite(d+rejoin) || !banks.has(s.id))continue;
      if(energy(d,d/2)+.25>v.power)continue;
      const arrival=now+d/(v.manual?cruise*.85:cruise);
      const depot=banks.get(s.id);
      const free=depot.estimate(s.id,arrival,incoming.get(s.id));
      const durationS=kind==='swap'?depot.swapS:depot.waterSetupS+(waterCapacity-v.water)/(s.fillLPerS??5);
      const cost=free+durationS+rejoin/(v.manual?cruise*.85:cruise);
      if(cost<score) {best={s};score=cost;}
    }
    if(!best || ++v.visits>3 || !travel(v,best.s.node,'service',best.s.id)) {
      release(v,kind==='water'?'补水位不可达或补给后仍不足':'缺少可达换电站或满电套装');
      return;
    }
    const list=incoming.get(best.s.id)??[];
    v.arrival={...best,arrivalS:v.time,reservedS:now,vehicleId:v.id,oldKWh:v.power,litres:waterCapacity-v.water};
    list.push(v.arrival);incoming.set(best.s.id,list);
  }
  function arrive(v) {
    const {s,reservedS}=v.arrival,list=incoming.get(s.id);
    list.splice(list.indexOf(v.arrival),1);v.arrival=null;
    const slot=banks.get(s.id).reserve({vehicleId:v.id,stationId:s.id,arrivalS:v.time,oldKWh:v.power,litres:waterCapacity-v.water});
    if(!slot) {release(v,'到站后无满电套装且配电不足');return;}
    const details={stationId:s.id,bay:slot.bay,laneId:v.job.id};
    bookings.push({...slot,reservedS,laneId:v.job.id});
    if(slot.waitS>0) {
      append(v,'queue',slot.waitS,[v.point],{...details,reason:slot.stockWaitS>0?'等待工位与备包回充':'等待空闲工位'});
      summary.waitS+=slot.waitS;summary.stockWaitS+=slot.stockWaitS;
    }
    append(v,s.kind,slot.endS-slot.startS,[v.point],details);
    summary.stops++;if(s.kind==='water')summary.refills++;else summary.swaps++;
  }
  function dispatch(v) {
    const job=v.job,n=job.mirrorIds.length;
    const meters=job.lengthM,seconds=cleanTime(meters,n,v.manual);
    const access=distance(v.node,job.from),returnM=back(job.to);
    const required=minimumEnergy+energy(access+meters+returnM,seconds+access/2+returnM/2+60,n);
    const waterNeed=minimumWater+n*perMirrorL;
    if(required>capacity && v.power>=capacity-.001){release(v,'整道能耗超过整套电池容量');return;}
    if(v.power<required) {request(v,'swap');return;}
    if(v.water<waterNeed) {request(v,'water');return;}
    if(!travel(v,job.from,'transfer')) {release(v,'主干道接续中断');return;}
    if(owns.get(job.id)!==v.id)throw Error('镜道归属冲突');
    const data={laneId:job.id},offsetsM=job.mirrorOffsetsM;
    const x=config.workers?crossing(config.seed,job,job.points,v.manual):null;
    // Work segments themselves have a unique owner. Their entrance and
    // exit are shared with transfers even when dispatch occurs at the gate.
    yieldRoad(v,data,calendar.reserve(v,job,seconds+(x?.waitS??0),true));
    if(x) {
      const splitM=meters*x.ratio,firstS=splitM/.52+x.n*(v.manual?12:8)+5;
      append(v,'wash',firstS,x.left,{...data,offsetsM:offsetsM.slice(0,x.n)},splitM,x.n);
      append(v,'worker',x.waitS,[x.left.at(-1)],{...data,reason:'人员横穿，停行停刷并确认净空',workerFrom:x.workerFrom,workerTo:x.workerTo});
      summary.workerStops++;summary.avoidS+=x.waitS;
      append(v,'wash',seconds-firstS,x.right,{...data,offsetsM:offsetsM.slice(x.n).map(m=>m-splitM)},meters-splitM,n-x.n);
    } else append(v,'wash',seconds,job.points,{...data,offsetsM},meters,n);
    for(const id of job.mirrorIds) {
      if(cleaned.has(id))throw Error('发现重复洗镜');
      cleaned.add(id);
    }
    summary.workM+=meters;summary.laneCount++;
    v.node=job.to;v.point=coord(job.points.at(-1));v.lastRing=job.ring;v.sector=job.sector;
    v.job=null;v.reason=null;unreachable.delete(job.id);
  }

  // Earliest event wins. At equal times admit arrivals before dispatches,
  // then give the human driver priority over automatic movement.
  // A car with no remaining feasible task becomes idle, never starts a new pass.
  const ready=vehicles.slice();
  while(ready.length) {
    ready.sort((a,b)=>a.time-b.time || Number(!!b.arrival)-Number(!!a.arrival) || Number(b.manual)-Number(a.manual) || a.id.localeCompare(b.id));
    const v=ready.shift();
    if(v.arrival)arrive(v);
    else if(v.job || assign(v))dispatch(v);
    else continue;
    ready.push(v);
  }
  const durationS=Math.max(0,...vehicles.map(v=>v.time));
  const storage=finishBanks(sites,banks,durationS);
  summary.durationS=durationS;summary.washed=cleaned.size;summary.unserved=network.stats.total-cleaned.size;
  summary.vehicleHours=vehicles.reduce((n,v)=>n+v.time/3600,0);
  summary.duplicateCount=vehicles.reduce((n,v)=>n+v.washed,0)-cleaned.size;
  summary.reason=[!sites.length?'没有可用换电站':'',
    network.stats.total>seen.size?'未分配 '+(network.stats.total-seen.size)+' 面，缺少可接续镜道或有效镜位':'',
    pending.size?'未完成 '+pending.size+' 条镜道，'+([...new Set(unreachable.values())].join('、')||'路径不连通'):''
  ].filter(Boolean).join('。');
  return {config:{...config,storage:undefined},summary,storage,bookings,
    vehicles:vehicles.map(({id,manual,segments,reason,washed,point})=>({id,manual,segments,reason,washed,point})),
    field:{revision:network.revision,gaps:[...network.gapCells?.values()??[]],tower:network.tower,roads:network.roads,stations,stats:{...network.stats,reachable:seen.size},
      lanes:lanes.map(({id,label,ring,sector,points,mirrorIds,lengthM})=>
        ({id,label,ring,sector,points,lengthM,count:mirrorIds.length,vehicleId:owns.get(id),reason:unreachable.get(id)}))}};
}
