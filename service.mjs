// A service journey follows the configured aisle and surveyed access points.
// Navigation maps and the simulator's physical collision check are independent.
import {relativeBayPose,swapAligned,SwapVisit} from './swap-station.mjs';
import {SwapStorage} from './storage.mjs';
export {relativeBayPose} from './swap-station.mjs';
import {resolveLighting,resolveModels} from './models.mjs';
import {routePose,routeLength,withSwapStations} from './scene.mjs';
import {DockingTrial,parkingAlignment,shelterEnvelope} from './docking.mjs';
import {cruiseTarget,driveStep,localToWorld,waterInlet} from './truck.mjs';

const rad=a=>Math.atan2(Math.sin(a),Math.cos(a));
const span=(a,b)=>Math.hypot(a.x-b.x,a.y-b.y);
const lerp=(a,b,t)=>a+(b-a)*t;
const poseAt=(a,b,t)=>({x:lerp(a.x,b.x,t),y:lerp(a.y,b.y,t),z:lerp(a.z??0,b.z??0,t),yaw:rad(a.yaw+rad(b.yaw-a.yaw)*t),
  pitch:lerp(a.pitch??0,b.pitch??0,t),roll:lerp(a.roll??0,b.roll??0,t)});
const routeMeters=path=>path.reduce((m,p,i)=>m+(i?span(path[i-1],p):0),0);
const labels={work:'作业中',stow:'停车收回清洗臂',outbound:'沿路驶往补给位',align:'补给位停车对准',
  centering:'上方注水管横移对准',inserting:'注水管下降插入',awaiting:'等待人工确认',filling:'顶部注水中',
  lifting:'关闭水阀并拔管',parking:'注水管横移归位',charging:'充电中',returning:'沿路返回镜道接续点',blocked:'补给受阻'};
const clamp=(x,a,b)=>Math.max(a,Math.min(b,x));
const manoeuvreMps=1.4;
// Template gantry speeds, in m/s. Stroke comes from the same inlet geometry as the 3D model.
const traverseMps=.45, plungeMps=.35;

// Resolve departure stocks once before loading. Never replenish a truck
// when resuming or repeating a pass.
export function departureScene(scene,mode) {
  const {vehicle,service}=scene;
  const stock=mode==='normal'?{initialWaterL:vehicle.tank.capacityL,
    initialEnergyKWh:vehicle.battery.capacityKWh*vehicle.battery.initialSoc}:{};
  return {...scene,service:{...service,...stock,allowRingEntry:true}};
}

// Build a single launch configuration without modifying an imported scene.
// A demonstration gate is not a lane boundary. Removing it up front preserves
// route, controller, odometer, pack inventory and sensor history across the seam.
export function continuousMissionScene(scene,{exercise=true}={}) {
  const road={...scene.road};
  delete road.continueAtM;
  let next={...scene,road,continuousMission:true,missionSupply:{exercise:false,reason:''}};
  if(scene.service)next.service={...scene.service,autoConfirm:true,allowRingEntry:true};
  if(!exercise)return next;
  const {tank,battery}=scene.vehicle;
  const unavailable=reason=>({...(!tank||!battery||!scene.service?next:departureScene(next,'normal')),
    missionSupply:{exercise:false,reason}});
  if(!tank || !battery)return unavailable('车辆未同时配置水箱和动力电池。');
  const bays=scene.service?.stations?.filter(s=>s.enabled!==false && s.reachable!==false &&
    !s.entryReverse && s.exit?.length && Number.isFinite(s.returnStationM))??[];
  if(!['water','battery'].every(kind=>bays.some(s=>s.kind===kind)))
    return unavailable('缺少可向前进出并回道的换电站或补水点，本次按常规出车。');
  if(!scene.service.swap)next=withSwapStations(next);

  // A multi-aisle exercise can deliberately start with enough resources for
  // the first aisle. Preserve its authored stock and budget at each junction.
  const service=next.service;
  const staged=road.workSections?.filter(s=>s.kind!=='transit').length>1 &&
    Number.isFinite(service.initialWaterL) && Number.isFinite(service.initialEnergyKWh);
  if(!staged) {
    // For a single aisle, make the stop before entry. Check the same directed
    // access and return routes as live dispatch, without using mirror poses.
    const models=resolveModels(next.models),supply=new ServiceController(next,models.service);
    supply.planner=navigationPlanner(next);
    supply.checkpoint={meters:0,pose:routePose(next.route,0)};
    supply.serviceSpeed=Math.min(manoeuvreMps,next.vehicle.drive.cruiseMps)*(models.navigation.slowPct??100)/100;
    supply.requiredEnergy=supply.energyReserveKWh;
    const power=supply.choose('battery',null,supply.energyReserveKWh);
    if(!power || !supply.choose('water',power.station,supply.energyCapacityKWh-supply.requiredEnergy))
      return unavailable('从起点无法依次换电、补水并向前回道，本次按常规出车。');
    service.initialWaterL=supply.waterReserveL;
    service.initialEnergyKWh=supply.energyReserveKWh;
  }
  next.missionSupply={exercise:true,reason:''};
  return next;
}

// A footprint index has no route search or scoring interface. During a live
// trial only the actuator's collision veto gets the simulator's physical index.
class BodyClearance {
  constructor(scene) {
    this.cells=new Map();
    this.swapBay=!!scene.service?.swap;
    this.vehicleBounds=shelterEnvelope(scene.vehicle,scene.sensors);
    for(const m of [...(scene.mirrors??[]),...(scene.service?.obstacleMirrors??[])]) {
      const n={x:Math.cos(m.azimuth),y:Math.sin(m.azimuth)};
      const v={x:-n.y,y:n.x};
      const obstacle={x:m.x,y:m.y,u:n,v,w:Math.max(.15,Math.abs(Math.cos(m.tilt))*m.height/2),h:m.width/2};
      this.register(obstacle);
    }
    for(const st of scene.service?.stations??[])this.stationSolids(st);
  }
  register(o) {
    const radius=Math.hypot(o.w,o.h);
    for(let x=Math.floor((o.x-radius)/30);x<=Math.floor((o.x+radius)/30);x++)
      for(let y=Math.floor((o.y-radius)/30);y<=Math.floor((o.y+radius)/30);y++) {
        const key=x+','+y;
        if(!this.cells.has(key))this.cells.set(key,[]);
        this.cells.get(key).push(o);
      }
  }
  stationSolids(station) {
    if(!station.bay)return;
    const {x,y,yaw}=station.bay,u={x:Math.cos(yaw),y:Math.sin(yaw)},v={x:-u.y,y:u.x};
    const add=(dx,dy,w,h)=>this.register({x:x+dx*u.x+dy*v.x,y:y+dx*u.y+dy*v.y,u,v,w,h});
    const dims=this.vehicleBounds;
    if(station.kind==='battery') {
      for(const side of [-1,1]) {
        if(this.swapBay)add(0,side*3.65,3.5,.45);
        add(0,side*(dims.clearWidth/2+.10),dims.length/2+.10,.10);
        for(const end of [-1,1])add(end*dims.length/2,side*(dims.doorWidth/2+.09),.09,.098);
      }
    } else if(station.kind==='water') {
      const y=dims.vehicleWidth/2+1.40;
      add(-.65,y,1.325,.84);add(1.12,y-.05,.34,.50);
    }
  }
  clear(pose,padding=.17) {
    const u={x:Math.cos(pose.yaw),y:Math.sin(pose.yaw)},v={x:-u.y,y:u.x};
    // Account for the body sweeping between consecutive 0.25 m samples.
    const w=this.vehicleBounds.vehicleLength/2+padding,h=this.vehicleBounds.vehicleWidth/2+padding, r=Math.hypot(w,h);
    const dot=(a,b)=>a.x*b.x+a.y*b.y;
    for(let x=Math.floor((pose.x-r)/30);x<=Math.floor((pose.x+r)/30);x++)
      for(let y=Math.floor((pose.y-r)/30);y<=Math.floor((pose.y+r)/30);y++) {
        for(const o of this.cells.get(x+','+y)??[]) {
          const d={x:o.x-pose.x,y:o.y-pose.y};
          if(![u,v,o.u,o.v].some(axis=>Math.abs(dot(d,axis))>
            w*Math.abs(dot(u,axis))+h*Math.abs(dot(v,axis))+o.w*Math.abs(dot(o.u,axis))+o.h*Math.abs(dot(o.v,axis))))return false;
        }
      }
    return true;
  }
}

// Keep the offline clearance tool compatible with full-scene checks. A
// controller constructs it only through navigationPlanner's map allowlist.
export class RoutePlanner extends BodyClearance {
  constructor(scene) {
    super(scene);
    this.scene=scene;
    this.end=routeLength(scene.route);
    for(const o of scene.service?.navigationObstacles??[]) {
      if(typeof o.evidence!=='string'||!o.evidence.trim() ||
        ![o.x,o.y,o.yaw,o.width,o.length].every(Number.isFinite) || o.width<=0 || o.length<=0)
        throw Error('导航障碍缺少来源或矩形范围无效');
      const u={x:Math.cos(o.yaw),y:Math.sin(o.yaw)};
      this.register({x:o.x,y:o.y,u,v:{x:-u.y,y:u.x},w:o.length/2,h:o.width/2});
    }
  }
  road(station) {
    const r=this.scene.route,p=routePose(r,station),a=routePose(r,Math.max(0,station-1)),b=routePose(r,Math.min(this.end,station+1));
    return {...p,yaw:Math.atan2(b.y-a.y,b.x-a.x)};
  }
  aisle(from,to) {
    const n=Math.max(1,Math.ceil(Math.abs(to-from)/.25));
    return Array.from({length:n+1},(_,i)=>this.road(lerp(from,to,i/n)));
  }
  blend(pose,q,sign) {
    const d=span(pose,q);
    if(d<.05 && Math.abs(rad(q.yaw-pose.yaw))<.05)return [pose,q];
    if(d<1 || Math.abs(rad(pose.yaw-q.yaw))>.8)return null;
    const n=Math.ceil(d/.24),path=[];
    for(let i=0;i<=n;i++) {
      const t=i/n,t2=t*t,t3=t2*t;
      const position=k=>{
        const a=sign*d*(k==='x'?Math.cos(pose.yaw):Math.sin(pose.yaw));
        const b=sign*d*(k==='x'?Math.cos(q.yaw):Math.sin(q.yaw));
        return [(2*t3-3*t2+1)*pose[k]+(t3-2*t2+t)*a+(-2*t3+3*t2)*q[k]+(t3-t2)*b,
          (6*t2-6*t)*pose[k]+(3*t2-4*t+1)*a+(-6*t2+6*t)*q[k]+(3*t2-2*t)*b];
      };
      const [x,dx]=position('x'),[y,dy]=position('y');
      const p={x,y,z:lerp(pose.z??0,q.z??0,t),yaw:Math.atan2(sign*dy,sign*dx),
        pitch:lerp(pose.pitch??0,q.pitch??0,t),roll:lerp(pose.roll??0,q.roll??0,t)};
      const last=path.at(-1), radius=this.scene.vehicle.drive.minTurnRadiusM??5;
      if(last && Math.abs(rad(p.yaw-last.yaw))>span(p,last)/radius+.001)return null;
      path.push(p);
    }
    return path;
  }
  // Site polylines are directed. Never "repair" a reversal by flipping the cab.
  corridor(rows,start,goal) {
    if(!Array.isArray(rows)||rows.length<2||rows.some(p=>!p||!Number.isFinite(p.x)||!Number.isFinite(p.y))||
       span(start,rows[0])>.05 || span(goal,rows.at(-1))>.05)return null;
    const points=[start];
    for(const p of rows.slice(1,-1)) {
      if(span(points.at(-1),p)>.001)points.push({...p,z:p.z??start.z});
    }
    if(span(points.at(-1),goal)<.001)points.pop();
    if(!points.length)return null;
    points.push(goal);
    const headings=points.slice(1).map((p,i)=>Math.atan2(p.y-points[i].y,p.x-points[i].x));
    const radius=this.scene.vehicle.drive.minTurnRadiusM??6;
    if(Math.abs(rad(headings[0]-start.yaw))>.15 || Math.abs(rad(headings.at(-1)-goal.yaw))>.15)return null;
    const path=[start];
    for(let i=1;i<points.length;i++) {
      const a=path.at(-1),p=points[i],d=span(a,p),n=Math.max(1,Math.ceil(d/.24));
      const angle=i===points.length-1?0:rad(headings[i]-headings[i-1]);
      if(Math.abs(angle)>=Math.PI/2)return null;
      const b=i===points.length-1?goal:{...p,yaw:rad(headings[i-1]+angle/2)};
      if(Math.abs(rad(b.yaw-a.yaw))>d/radius+.01)return null;
      for(let j=1;j<n;j++)path.push(poseAt(a,b,j/n));
      path.push(b);
    }
    return path;
  }
  spur(station) {
    const {roadStationM:at,access,bay}=station;
    if(station.entryReverse || !Number.isFinite(at)||at<0||at>this.end || !bay||
      ![bay.x,bay.y,bay.yaw].every(Number.isFinite))return null;
    const start=this.road(at),goal={...bay,z:bay.z??start.z};
    const path=this.corridor(access,start,goal);
    if(!path || station.kind!=='battery' || this.scene.service?.swap)return path;
    const docking=this.scene.docking;
    if(!docking||!this.scene.vehicle.chargePort||!this.scene.vehicle.battery)return null;
    const dock=new DockingTrial(this.scene.vehicle,bay,{...docking,bayPose:{x:0,y:0,z:0,yaw:0}});
    const target=dock.target;
    if(span(goal,target)<1e-6 && Math.abs(rad(goal.yaw-target.yaw))<1e-6)return path;
    // The same actual socket-aligned pose is the origin of the departure.
    if(span(goal,target)>docking.alignDistanceM || Math.abs(rad(goal.yaw-target.yaw))>.7)return null;
    const runway=Math.min(docking.entryDistanceM,span(access.at(-2),goal));
    let i=path.length-1;
    while(i>0 && span(path[i],goal)<runway-1e-6)i--;
    const corrected=this.blend(path[i],target,1);
    return corrected?[...path.slice(0,i),...corrected]:null;
  }
  exit(station,parked=this.spur(station)?.at(-1)) {
    const {returnStationM:at,exit,bay}=station;
    if(!parked || !Number.isFinite(at) || at<0 || at>this.end)return null;
    const path=this.corridor(exit,{...bay,z:bay.z??parked.z},this.road(at));
    if(!path)return null;
    // Keep the body straight until the rear has passed the shelter doors.
    const runway=path.findIndex(p=>span(p,bay)>=12-1e-6);
    if(runway<0 || path.slice(1,runway).some(p=>Math.abs(rad(Math.atan2(p.y-bay.y,p.x-bay.x)-bay.yaw))>.05))return null;
    if(span(parked,bay)<1e-6 && Math.abs(rad(parked.yaw-bay.yaw))<1e-6)return path;
    const corrected=this.blend(parked,path[runway],1);
    return corrected?[...corrected,...path.slice(runway+1)]:null;
  }
  // Build one continuous, collision-checked itinerary with labels indexed by
  // the next sample. Each seam must describe the same pose in both legs.
  itinerary(parts) {
    const path=[],legs=[];
    for(const [label,row] of parts) {
      if(!row?.length)return null;
      const last=path.at(-1);
      if(last && (span(last,row[0])>1e-5 || Math.abs(rad(last.yaw-row[0].yaw))>1e-4 ||
         Math.abs((last.z??0)-(row[0].z??0))>.001))return null;
      for(let i=last?1:0;i<row.length;i++) {
        const p=row[i],q=path.at(-1);
        if(q) {
          const d=span(p,q);
          if(d<1e-8)continue;
          const travel=Math.atan2(p.y-q.y,p.x-q.x);
          if(Math.cos(q.yaw-travel)<=0 || Math.cos(p.yaw-travel)<=0 ||
             Math.abs(rad(p.yaw-q.yaw))>d/(this.scene.vehicle.drive.minTurnRadiusM??6)+.01)return null;
        }
        if(!this.clear(p))return null;
        path.push(p);
      }
      legs.push({label,end:path.length-1});
    }
    return {path,legs,distance:routeMeters(path)};
  }
  departure(path) {
    const i=path.findIndex(p=>span(p,path[0])>=12-1e-6);
    if(i<0)return [['前进驶出补给位',path]];
    return [['前进驶出补给位',path.slice(0,i+1)],['沿主干道行驶',path.slice(i)]];
  }
  // Short-circuit a station-to-station trip only at a common directed
  // sample. A crossing, opposite lane or unconnected nearby road cannot join.
  transfer(exit,access) {
    const key=p=>p.x.toFixed(5)+','+p.y.toFixed(5);
    const suffix=new Map();
    let d=0;
    for(let j=access.length-1;j>=0;j--) {
      const p=access[j];
      if(!this.clear(p))break;
      if(j<access.length-1)d+=span(p,access[j+1]);
      const k=key(p);
      if(!suffix.has(k))suffix.set(k,[]);
      suffix.get(k).push({j,d});
    }
    let best=null;
    d=0;
    for(let i=0;i<exit.length;i++) {
      const p=exit[i];
      if(!this.clear(p))break;
      if(i)d+=span(p,exit[i-1]);
      if(d<12-1e-6)continue;
      for(const candidate of suffix.get(key(p))??[]) {
        const {j}=candidate,q=access[j],distance=d+candidate.d;
        if(best && best.distance<=distance || span(p,q)>1e-6 || Math.abs(rad(p.yaw-q.yaw))>1e-4 ||
           Math.abs((p.z??0)-(q.z??0))>.001)continue;
        best={i,j,distance};
      }
    }
    if(!best)return null;
    return this.itinerary([...this.departure(exit.slice(0,best.i+1)),['前往下一补给位',access.slice(best.j)]]);
  }
  // Match an off-centre washing pose to the aisle ahead when leaving and
  // behind when resuming. No blend or aisle segment may run backwards.
  reconnect(checkpoint,at,corridor,returning) {
    const {meters,pose}=checkpoint;
    const available=returning?meters-at:at-meters;
    if(available<0)return null;
    for(const offset of new Set([0,7,12,18].map(d=>Math.min(d,available)))) {
      const join=meters+(returning?-offset:offset),road=this.road(join);
      if(!offset && (span(pose,road)>1e-6 || Math.abs(rad(pose.yaw-road.yaw))>1e-4))continue;
      const blend=returning?this.blend(road,pose,1):this.blend(pose,road,1);
      if(!blend)continue;
      const result=this.itinerary(returning?
        [...this.departure(corridor),['重新驶入作业环道',this.aisle(at,join)],['回到镜道接续点',blend]]:
        [['驶离镜道接续点',blend],['沿作业环道前往出口',this.aisle(join,at)],['沿补给通道进站',corridor]]);
      if(result)return result;
    }
    return null;
  }
  // The DT main road and the next ring share an actual endpoint. An observed
  // crossing of two unrelated polylines is never sufficient to infer a turn.
  ringEntry(exit,lane) {
    const {road,fieldContext,vehicle}=this.scene;
    const sections=road.workSections,index=sections?.findIndex(s=>s.id===lane.id);
    const link=sections?.[index-1];
    if(link?.kind!=='transit' || lane.kind!=='wash' || !road.siteId || !fieldContext?.roads ||
       !link.sourceIds?.length || !lane.sourceIds?.length)return null;
    const find=id=>fieldContext.roads.find(r=>r.id===id && r.site_id===road.siteId &&
      r.widthM>=vehicle.transportWidth && r.points?.length>1);
    const main=find(link.sourceIds.at(-1)),ring=find(lane.sourceIds[0]);
    if(main?.kind!=='main' || ring?.kind!=='ring' || String(ring.ringId)!==String(lane.ringId))return null;
    const node=ring.points[0];
    if(span(main.points.at(-1),node)>.02)return null;
    // Exit traffic runs up the radial, opposite to its DT point order.
    const up=main.points.at(-2),heading=Math.atan2(up.y-node.y,up.x-node.x);
    const entry=this.road(lane.fromM);
    // Leave two metres of straight travel to unwind the front wheels while
    // rolling, before the first mirror is unlocked at the section boundary.
    const goal={...entry,x:entry.x-2*Math.cos(entry.yaw),y:entry.y-2*Math.sin(entry.yaw)};
    const lead=span(goal,node),radius=vehicle.drive.minTurnRadiusM??6;
    if(lead<radius || lead>18 || Math.abs(rad(goal.yaw-Math.atan2(goal.y-node.y,goal.x-node.x)))>.10)return null;
    const joint=exit.findIndex(p=>span(p,node)<.25 && Math.abs(rad(p.yaw-heading))<.06);
    if(joint<1)return null;
    let i=joint;
    while(i>0 && span(exit[i],node)<lead)i--;
    const start=exit[i],turn=rad(goal.yaw-start.yaw);
    if(i===0 || span(exit[0],start)<12 || Math.abs(turn)<1 || Math.abs(turn)>2 ||
       Math.abs(rad(start.yaw-Math.atan2(node.y-start.y,node.x-start.x)))>.06 ||
       Math.abs((start.z??0)-(goal.z??0))>.05)return null;
    // Round this particular junction with a tangent cubic. Sample the
    // complete vehicle envelope and check curvature before offering it.
    const handle=4/3*Math.tan(Math.abs(turn)/4)/Math.tan(Math.abs(turn)/2);
    const a=handle*span(start,node),b=handle*lead;
    const n=Math.ceil(2*lead/.16),curve=[start];
    for(let j=1;j<=n;j++) {
      const t=j/n,u=1-t;
      const axis=(k,f)=>{
        const e=goal[k]-start[k],v=a*f(start.yaw),w=b*f(goal.yaw);
        return [start[k]+t*t*(3-2*t)*e+3*t*u*(u*v-t*w),
          2*t*u*e+u*(1-3*t)*v+t*(3*t-2)*w];
      };
      const [x,dx]=axis('x',Math.cos),[y,dy]=axis('y',Math.sin);
      const p={...poseAt(start,goal,t),x,y,yaw:Math.atan2(dy,dx)},q=curve.at(-1);
      if(Math.abs(rad(p.yaw-q.yaw))>span(p,q)/radius+1e-8)return null;
      curve.push(p);
    }
    for(let k=1;k<=12;k++)curve.push(poseAt(goal,entry,k/12));
    const label='第 '+lane.ringId+' 环入口';
    const home=this.itinerary([...this.departure(exit.slice(0,i+1)),['转入'+label,curve]]);
    return home?{...home,resumeM:lane.fromM,resumeLabel:label}:null;
  }
  plan(checkpoint,station,origin=null) {
    const road=this.scene.road;
    if(!road || station.enabled===false || station.reachable===false ||
      station.roadId!=null && station.roadId!==road.id && station.roadId!==road.key ||
      station.siteId!=null && road.siteId!=null && station.siteId!==road.siteId)return null;
    const {pose,meters}=checkpoint;
    if(span(this.road(meters),pose)>(road.width??0)/2+.05 || !Number.isFinite(road.width) ||
      road.width<this.scene.vehicle.transportWidth)return null;
    const spur=this.spur(station);
    if(!spur)return null;
    const exit=this.exit(station,spur.at(-1));
    if(!exit)return null;
    const direct=checkpoint.entry && station.siteId===road.siteId && station.roadId===road.id &&
      station.roadStationM>=checkpoint.meters && station.roadStationM<checkpoint.entry.fromM &&
      this.ringEntry(exit,checkpoint.entry);
    const home=direct && direct.distance<routeMeters(exit)?direct:
      this.reconnect(checkpoint,station.returnStationM,exit,true);
    if(!home)return null;
    let route;
    if(!origin)route=this.reconnect(checkpoint,station.roadStationM,spur,false);
    else {
      const from=this.exit(origin);
      if(!from)return null;
      route=this.transfer(from,spur);
      if(!route && origin.returnStationM<=station.roadStationM) {
        route=this.itinerary([...this.departure(from),
          ['沿作业环道前往出口',this.aisle(origin.returnStationM,station.roadStationM)],['沿补给通道进站',spur]]);
      }
    }
    return route?{...route,station,home}:null;
  }
}

function navigationPlanner({road,route,fieldContext,vehicle,sensors,docking,service}) {
  // Neither task mirrors nor background mirrors are navigation constraints.
  // Even an evidence field on a simulated panel does not grant map access.
  return new RoutePlanner({road,route,vehicle,sensors,docking,fieldContext:{roads:fieldContext?.roads},
    service:{stations:service?.stations,swap:!!service?.swap,navigationObstacles:service?.navigationObstacles}});
}

// The BMS and tank transmitter are sampled independently from their physical
// stores. Sensor faults may alter dispatch but cannot create stock.
export function readStock({waterL,energyKWh,waterCapacityL,energyCapacityKWh},feedback={}) {
  if(feedback.supplyOffline)return null;
  return {
    waterL:clamp(waterL+(feedback.waterBiasL??0),0,waterCapacityL),
    energyKWh:clamp(energyKWh+(feedback.energyBiasKWh??0),0,energyCapacityKWh)
  };
}

function validPose(pose) {
  return !!pose && [pose.x,pose.y,pose.yaw,pose.z??0].every(Number.isFinite);
}

// Translate along the checked corridor strictly by encoder distance. A second
// invocation with a command distance provides a preview without committing it.
function followDistance(path,ref,cursor,meters) {
  let p=ref,left=meters;
  while(cursor<path.length) {
    const next=path[cursor],d=span(p,next);
    if(d<=1e-8){cursor++;continue;}
    if(left<=1e-10)break;
    if(left<d-1e-9){p=poseAt(p,next,left/d);left=0;break;}
    p=next;left=Math.max(0,left-d);cursor++;
  }
  return {p,cursor,distance:meters-left};
}

export class ServiceController {
  constructor(scene,model,baySensor=relativeBayPose,stockSensor=readStock) {
    this.baySensor=scene.feedback?.bayOffline?null:baySensor;
    this.stockSensor=stockSensor;
    this.scene=scene;this.config=scene.service??{};
    const c=this.config,vehicle=scene.vehicle;
    this.waterCapacityL=vehicle.tank?.capacityL??0;
    this.energyCapacityKWh=vehicle.battery?.capacityKWh??0;
    this.storage=c.swap?new SwapStorage(c.swap.storage,this.energyCapacityKWh):null;
    this.swapVisit=null;
    this.waterL=c.initialWaterL??this.waterCapacityL;
    this.energyKWh=c.initialEnergyKWh??this.energyCapacityKWh*(vehicle.battery?.initialSoc??0);
    this.waterReserveL=c.waterReserveL??this.waterCapacityL*.05;
    this.energyReserveKWh=c.energyReserveKWh??this.energyCapacityKWh*.12;
    if(model?.model==='percent') {
      this.waterReserveL=this.waterCapacityL*model.waterPct/100;
      this.energyReserveKWh=this.energyCapacityKWh*model.energyPct/100;
    }
    if(this.waterL<0||this.waterL>this.waterCapacityL||this.energyKWh<0||this.energyKWh>this.energyCapacityKWh ||
      this.waterCapacityL>0&&this.waterReserveL>=this.waterCapacityL ||
      this.energyCapacityKWh>0&&this.energyReserveKWh>=this.energyCapacityKWh)throw Error('补给初始资源或低水电阈值超出车载容量');
    this.waterRate=c.waterLPerM2??.8;this.washRate=c.washKWhPerM2??.012;
    this.autoConfirm=c.autoConfirm===true;
    this.fillRate=c.fillLPerS??40;
    this.chargeTargetSoc=c.chargeTargetSoc??1;
    if(!Number.isFinite(this.fillRate)||this.fillRate<=0 || !Number.isFinite(this.chargeTargetSoc)||
      this.chargeTargetSoc<=0||this.chargeTargetSoc>1)throw Error('注水流量或自动充电目标无效');
    this.inlet=vehicle.tank?waterInlet(vehicle):null;
    this.nozzleAlignment=0;this.nozzleProgress=0;this.waterAddedL=0;
    const lighting=resolveLighting(scene.lighting);
    this.lampKW=lighting.period==='night'?lighting.lampKW:0;
    this.driveRate=(c.driveKWhPerKm??1.5)/1000;this.auxRate=((c.auxKW??.75)+this.lampKW)/3600;
    this.phase='work';this.completedStops=0;this.waterStops=0;this.chargeSeconds=0;this.odometerM=0;
    this.station=null;this.kind=null;this.reason=null;this.checkpoint=null;
    this.settled=0;this.remainingM=0;this.dock=null;this.lastStop=null;
    this.sampleStock();
  }
  sampleStock() {
    const {waterL,energyKWh,waterCapacityL,energyCapacityKWh}=this;
    const r=this.stockSensor?.({waterL,energyKWh,waterCapacityL,energyCapacityKWh},this.scene.feedback);
    this.stock=r && Number.isFinite(r.waterL) && r.waterL>=0 && r.waterL<=waterCapacityL &&
      Number.isFinite(r.energyKWh) && r.energyKWh>=0 && r.energyKWh<=energyCapacityKWh ?
      {waterL:r.waterL,energyKWh:r.energyKWh}:null;
    return !!this.stock;
  }
  requireStock() {
    if(this.sampleStock())return true;
    if(this.phase==='charging')this.dock?.fail();
    this.block('水箱液位或电量反馈缺失，停车检查');
    return false;
  }
  // A demo pause inside a ring is not an exit. Budget the entire mapped
  // section, including its continuation, without loading remote mirror meshes.
  prepare(trial) {
    const sections=this.scene.road?.workSections?.length ? this.scene.road.workSections :
      [{id:this.scene.road?.id??'作业镜道',fromM:0}];
    this.lanes=sections.map((part,i)=>({
      ...part,end:sections[i+1]?.fromM??trial.routeEnd,mirrors:[]
    })).filter(s=>s.kind!=='transit' && s.end>trial.meters);
    const selected=trial.mission?.active?.id;
    if(selected!=null)this.lanes=this.lanes.filter(s=>s.id===selected);
    if(!this.lanes.length)this.lanes=[{id:'通行段',end:trial.routeEnd,mirrors:[]}];
    const washing=trial.enabled.has('currentMirror') && trial.enabled.has('telescope') && this.scene.vehicle.arm;
    if(washing)for(const m of this.scene.mirrors) {
      if(selected!=null && !trial.workMirrorIds.has(m.id))continue;
      const lane=m.workSection?this.lanes.find(s=>s.id===m.workSection):
        this.lanes.find(s=>!Number.isFinite(m.stationM)||m.stationM<s.end);
      if(lane)lane.mirrors.push(m);
    }
    // Budget the whole service trip at manoeuvring speed. Long, straight
    // portions may run faster but should not be needed to make a trip viable.
    this.speedScale=(trial.models.navigation?.slowPct??100)/100;
    this.serviceSpeed=Math.min(manoeuvreMps,this.scene.vehicle.drive.cruiseMps)*this.speedScale;
    this.laneIndex=0;
    this.forecast(trial);
  }
  forecast(trial) {
    const lane=this.lanes[this.laneIndex];
    const rows=lane.mirrors.filter(m=>!trial.finished.has(m.id));
    const area=rows.reduce((sum,m)=>sum+m.width*m.height*(1-(trial.estimatedSurfaces.get(m.id)?.fraction??0)),0);
    // Include the connector, a 10% allowance for lateral travel, travel at
    // brush speed and a full cycle allowance per mirror. Actual use is metered.
    const distance=Math.max(0,lane.end-trial.meters)*1.10;
    const {arm,drive}=this.scene.vehicle;
    const cycleS=rows.length?35+2*arm.strokeM/(arm.servo.maxSlideSpeedMps*(trial.models.telescope?.speedPct??100)/100):0;
    const seconds=distance/((rows.length ? .52 : drive.cruiseMps)*this.speedScale)+rows.length*cycleS;
    const waterL=area*this.waterRate;
    const energyKWh=area*this.washRate+distance*this.driveRate+seconds*this.auxRate;
    this.requiredWater=this.waterReserveL+waterL;
    this.requiredEnergy=this.energyReserveKWh+energyKWh;
    this.budget={section:lane.id,label:lane.ringId!=null?'第 '+lane.ringId+' 环':lane.id,
      mirrors:rows.length,areaM2:area,distanceM:distance,seconds,waterL,energyKWh,
      requiredWaterL:this.requiredWater,requiredEnergyKWh:this.requiredEnergy,admitted:false};
  }
  admission(trial) {
    if(this.budget.admitted) {
      if(this.cellDemand || this.energyCapacityKWh && (this.stock.energyKWh<=1e-12 || this.energyKWh<=1e-12)) {
        this.block('镜道内资源异常耗尽，停车等待处理');
        return;
      }
      const lane=this.lanes[this.laneIndex];
      if(trial.plan || trial.transfer || trial.armMode!=='stowed' || !this.lanes[this.laneIndex+1])return;
      // As soon as the last brush is stowed, decide before passing the
      // junction. Never divert on the basis of a reserve crossing mid-wash.
      if(trial.meters<lane.end && !(lane.mirrors.length && lane.mirrors.every(m=>trial.finished.has(m.id))))return;
      this.laneIndex++;
      this.forecast(trial);
    }
    if(this.waterCapacityL && this.requiredWater>this.waterCapacityL+1e-8 ||
       this.energyCapacityKWh && this.requiredEnergy>this.energyCapacityKWh+1e-8) {
      this.block('满载水电也不足以完成'+this.budget.label+'并保留储备，请调整镜道任务或车辆配置');
      return;
    }
    const need=this.demand();
    if(!need){this.budget.admitted=true;return;}
    const observed=trial.sensors?.pose;
    if(!validPose(observed)){this.block('出发定位不可用，未派遣补给');return;}
    const origin=routePose(this.scene.route,0);
    const atStart=trial.meters===0 && span(observed,origin)<.02 && Math.abs(rad(observed.yaw-origin.yaw))<.002;
    this.checkpoint={pose:{...(atStart?origin:observed)},meters:trial.meters};
    const prior=this.lanes[this.laneIndex-1],next=this.lanes[this.laneIndex];
    // Selecting one aisle removes earlier rows from this budget. Retain
    // the confirmed completion of the approach aisle for a direct re-entry.
    const cleared=prior?.mirrors.length?prior.mirrors.every(m=>trial.finished.has(m.id)):
      trial.mission?.rows.filter(r=>r.fromM<next.fromM && r.toM>trial.meters)
        .every(r=>r.ids.every(id=>trial.mission.done.has(id) || trial.finished.has(id)));
    if(this.config.allowRingEntry && cleared && next.mirrors.length && next.fromM>trial.meters &&
       next.fromM<trial.end && trial.target==null && trial.armMode==='stowed' &&
       next.mirrors.every(m=>m.stationM>=next.fromM && !trial.finished.has(m.id) && !trial.estimatedSurfaces.has(m.id))) {
      this.checkpoint.entry=next;
    }
    this.kind=need;this.phase='stow';trial.speed=0;
  }
  use(distance,area,seconds) {
    this.odometerM+=distance;
    this.waterL=Math.max(0,this.waterL-area*this.waterRate);
    this.energyKWh=Math.max(0,this.energyKWh-distance*this.driveRate-area*this.washRate-seconds*this.auxRate);
    this.sampleStock();
  }
  needsWater() {
    return this.waterCapacityL>0 && (this.stock.waterL+1e-8<this.requiredWater || this.stock.waterL<=this.waterReserveL);
  }
  demand() {
    if(this.energyCapacityKWh>0 && this.stock.energyKWh+1e-8<this.requiredEnergy)return 'battery';
    if(this.needsWater())return 'water';
    return null;
  }
  coverageLimit(cellArea) {
    const waterCells=this.waterRate>0?Math.floor(Math.min(this.stock.waterL,this.waterL)/(cellArea*this.waterRate)+1e-10):Infinity;
    const energyCells=this.washRate>0&&this.energyCapacityKWh?Math.floor(Math.min(this.stock.energyKWh,this.energyKWh)/(cellArea*this.washRate)+1e-10):Infinity;
    this.limitingResource=energyCells<waterCells?'battery':'water';
    if(energyCells<=0)this.cellDemand='battery';
    else if(waterCells<=0)this.cellDemand='water';
    return Math.min(waterCells,energyCells);
  }
  block(reason) {this.phase='blocked';this.reason=reason;}
  estimate(distance) {
    return distance*(this.driveRate+this.auxRate/this.serviceSpeed);
  }
  choose(kind,origin=null,available=this.stock.energyKWh) {
    let best=null;
    // Compare complete journeys when different return entrances are available.
    const cost=r=>r.distance+(this.checkpoint.entry?r.home.distance:0);
    for(const station of this.config.stations??[]) {
      if(station.kind!==kind || kind==='battery' && !this.storage && (!this.scene.vehicle.chargePort || !this.scene.docking))continue;
      const route=this.planner.plan(this.checkpoint,station,origin);
      if(!route)continue;
      if(best && cost(route)>=cost(best))continue;
      if(this.energyCapacityKWh) {
        // The charger can restore energy at the bay. Water stops must cover
        // both the run to the station and the independently planned return.
        const needed=route.distance+(kind==='battery'?0:route.home.distance);
        if(this.estimate(needed)>available+1e-9 ||
           this.estimate(route.home.distance)+this.requiredEnergy>this.energyCapacityKWh+1e-8)continue;
      }
      best=route;
    }
    return best;
  }
  follow(route,phase) {
    this.path=route.path;this.legs=route.legs;this.cursor=1;this.remainingM=route.distance;
    // Cumulative distance to the next bend. Start and end each service
    // trip with 12 m at low speed to clear the full length of a bay.
    this.travelM=route.distance;
    this.straightM=new Float64Array(this.path.length);
    for(let i=this.path.length-1;i>0;i--) {
      const a=this.path[i-1],b=this.path[i],ds=span(a,b);
      if(Math.abs(rad(b.yaw-a.yaw))<=.025*ds)this.straightM[i-1]=ds+this.straightM[i];
    }
    this.reference=this.path[0];this.lastOdometer=null;this.expectedM=0;this.trackingErrorM=null;
    this.phase=phase;this.settled=0;this.reason=null;
  }
  dispatch(origin=null) {
    this.planner??=navigationPlanner(this.scene);
    // Only dispatch failures leave the truck at a known, disconnected origin.
    // An interrupted fill, charge or drive cannot use this recovery path.
    this.retryContext={originId:origin?.id,pose:{...(origin?this.path.at(-1):this.checkpoint.pose)}};
    const need=this.demand();
    if(need==='water' && !this.inlet?.clear) {
      this.block('水箱注水口上方缺少收臂净空，无法下探注水管');
      return;
    }
    let route=this.choose(need,origin,this.stock.energyKWh-(need==='water'?this.requiredEnergy:0));
    if(!route && need==='water' && this.energyCapacityKWh) {
      // Preserve the next lane's allocation through both legs of a water stop.
      if(origin?.kind!=='battery' && this.stock.energyKWh<this.energyCapacityKWh-1e-8 &&
          this.choose('water',origin,this.energyCapacityKWh-this.requiredEnergy))route=this.choose('battery',origin);
    }
    if(!route) {
      this.kind=need;this.station=null;
      this.block(this.energyCapacityKWh && this.energyKWh<=1e-12?'动力电量耗尽，车辆原地等待救援':
        '没有可向前进出且电量足够往返的'+(need==='water'?'补水位':this.storage?'换电位':'充电位'));
      return;
    }
    this.kind=route.station.kind;this.station=route.station;this.home=route.home;
    this.retryContext=null;
    this.follow(route,'outbound');
  }
  retry(trial) {
    if(this.phase!=='blocked' || !this.retryContext || !this.checkpoint)return false;
    const {originId,pose}=this.retryContext;
    const match=p=>p && span(p,pose)<1e-6 && Math.abs(rad(p.yaw-pose.yaw))<1e-6 &&
      Math.abs((p.z??0)-(pose.z??0))<1e-6;
    if(!validPose(trial.sensors?.pose) || span(trial.sensors.pose,pose)>.04 ||
       span(trial.pose,pose)>.04 || Math.abs(rad(trial.pose.yaw-pose.yaw))>.02 ||
       !Number.isFinite(trial.sensors.speedMps) || Math.abs(trial.sensors.speedMps)>.01 || Math.abs(trial.speed)>1e-8 || trial.armMode!=='stowed' ||
       this.nozzleProgress || this.nozzleAlignment || this.dock) {
      this.block('车辆未在原调度位置停稳、收臂并解除补给连接，无法重新调度');
      return false;
    }
    this.planner=navigationPlanner(this.scene);
    const origin=originId?this.config.stations.find(st=>st.id===originId):null;
    if(originId && (!origin || !match(this.planner.spur(origin)?.at(-1)))) {
      this.block('补给泊位已变化，无法确认车辆出站起点');
      return false;
    }
    if(!this.requireStock())return false;
    this.dispatch(origin);
    return this.phase==='outbound';
  }
  move(trial,dt) {
    const frame=trial.sensors,pose=frame?.pose;
    const halt=reason=>{trial.speed=0;this.block(reason);};
    if(!validPose(pose) || frame.usable===false || !Number.isFinite(frame.odometerM) || !Number.isFinite(frame.speedMps) ||
       trial.rtk?.usable===false)return halt('补给定位或轮速反馈不可用，车辆停车');
    if(frame.obstacle)return halt('补给通道实时探障触发，车辆停车');
    const measured=frame.odometerM-(this.lastOdometer??frame.odometerM);
    this.lastOdometer=frame.odometerM;
    if(measured<-.001 || Math.abs(measured-this.expectedM)>.055 ||
       (this.expectedM>.001 && measured<=0))return halt('补给里程观测异常，车辆停车');
    // Encoder bins below two millimetres are absorbed by the velocity
    // prediction. Larger innovations shift the corridor station this tick.
    const ds=Math.abs(measured-this.expectedM)<.002 ? this.expectedM : Math.max(0,measured);
    const {p,cursor,distance}=followDistance(this.path,this.reference,this.cursor,ds);
    this.reference=p;this.cursor=cursor;this.remainingM=Math.max(0,this.remainingM-distance);
    this.trackingErrorM=span(pose,p);
    const yawError=rad(pose.yaw-p.yaw);
    if(this.trackingErrorM>.32 || Math.abs(yawError)>.18)
      return halt('补给定位超出通道跟踪容差，车辆停车');
    if(this.cursor>=this.path.length) {
      if(this.trackingErrorM>.05 || Math.abs(yawError)>.03)
        return halt('补给路段终点观测超出容差，车辆停车');
      trial.speed=0;this.remainingM=0;
      if(this.phase==='returning') {
        trial.meters=this.home.resumeM??this.checkpoint.meters;
        if(this.home.resumeM!=null)this.forecast(trial);
        trial.previousId=null;trial.current=null;trial.transfer=null;
        this.phase='work';this.checkpoint=null;this.station=null;this.kind=null;
      } else {
        this.phase='align';this.settled=0;
        if(this.kind==='battery' && !this.storage) {
          this.dock=new DockingTrial(this.scene.vehicle,this.station.bay,{...this.scene.docking,bayPose:{x:0,y:0,z:0,yaw:0}});
        }
      }
      return;
    }
    const vehicle=this.scene.vehicle;
    const scaleLimit=(trial.rtk?.speedScale??1)*(this.trackingErrorM>.08 ? .5 : 1);
    if(scaleLimit<=0)return halt('补给定位无解，车辆停车');
    const straightM=this.straightM[cursor-1]-span(this.path[cursor-1],p);
    const clearM=Math.min(this.remainingM-12,straightM-4);
    const cap=this.travelM-this.remainingM<12?manoeuvreMps:
      Math.max(manoeuvreMps,cruiseTarget(vehicle,{remainingM:clearM,dt}));
    const stop=cruiseTarget(vehicle,{remainingM:this.remainingM,dt});
    const target=Math.min(cap,Math.max(.15,stop),vehicle.drive.cruiseMps)*scaleLimit;
    const move=driveStep(vehicle,Math.max(0,frame.speedMps),Math.min(target,trial.traffic?.speedLimitMps??Infinity),dt);
    let budget=move.distanceM;
    if(budget<=0)return halt('补给行驶无驱动力，车辆停车');
    if(this.energyCapacityKWh) {
      const battery=Math.min(this.stock.energyKWh,this.energyKWh);
      if(battery<=1e-12)return halt('动力电量耗尽，车辆原地等待救援');
      const costPerMeter=this.driveRate+this.auxRate*dt/budget;
      if(costPerMeter>0)budget=Math.min(budget,battery/costPerMeter);
    }
    // Steer in the estimated vehicle frame. Only the actuation below touches
    // the physical pose. A shifted observation cannot teleport the truck.
    const preview=followDistance(this.path,p,cursor,budget),q=preview.p;
    const lateral=(pose.y-p.y)*Math.cos(p.yaw)-(pose.x-p.x)*Math.sin(p.yaw);
    const correction=clamp(-(Math.abs(lateral)>.018?lateral:0)*.7-
      (Math.abs(yawError)>.002?yawError:0)*1.5,-.12,.12);
    const d=preview.distance,travel=trial.instruments.distance(d);
    const scale=d>0?travel/d:0;
    const turn=rad(q.yaw-p.yaw)*scale+correction*travel;
    const chord=rad(Math.atan2(q.y-p.y,q.x-p.x)-p.yaw)+.5*correction*travel;
    const body=trial.pose,heading=body.yaw+chord,displacement=span(q,p)*scale;
    const proposed={...body,x:body.x+Math.cos(heading)*displacement,y:body.y+Math.sin(heading)*displacement,
      yaw:rad(body.yaw+turn),z:(body.z??0)+((q.z??0)-(p.z??0))*scale,
      pitch:(body.pitch??0)+((q.pitch??0)-(p.pitch??0))*scale,
      roll:(body.roll??0)+((q.roll??0)-(p.roll??0))*scale};
    // Independent mechanical veto, without steering hints from the simulator.
    const actuated=trial.instruments.steer(body,proposed,dt);
    this.physicalClearance??=new BodyClearance(this.scene);
    if(!this.physicalClearance.clear(actuated,0))return halt('车辆实体与补给通道障碍干涉，停车');
    trial.pose=actuated;this.expectedM=d;
    this.use(travel,0,dt);trial.speed=d<move.distanceM-1e-8?0:move.speedMps*scale;
    trial.meters=this.checkpoint.meters;
  }
  alignedPose(trial) {
    if(!Number.isFinite(trial.sensors?.speedMps) || trial.sensors.usable===false)return null;
    const b=this.station.bay,r=this.baySensor?.(trial.pose,b);
    if(!r || ![r.x,r.y,r.z,r.yaw,r.pitch,r.roll].every(Number.isFinite))return null;
    const c=Math.cos(b.yaw),s=Math.sin(b.yaw);
    const pose={x:b.x+c*r.x-s*r.y,y:b.y+s*r.x+c*r.y,z:(b.z??0)+r.z,
      yaw:rad(b.yaw+r.yaw),pitch:r.pitch,roll:r.roll};
    // Observations authorize the operation. Independently veto real geometric
    // interference even if a biased or quantized reading looks aligned.
    return this.aligned(trial,pose,trial.sensors?.speedMps) &&
      this.aligned(trial,trial.pose,trial.speed)?pose:null;
  }
  aligned(trial,pose,measuredSpeed) {
    const bay=this.station.bay;
    const c=this.scene.docking;
    if(this.kind==='battery' && this.storage)
      return trial.armMode==='stowed' && swapAligned(relativeBayPose(pose,bay),measuredSpeed);
    if(this.kind==='battery')return parkingAlignment(this.scene.vehicle,pose,bay,c,measuredSpeed).aligned;
    if(!this.inlet || trial.armMode!=='stowed')return false;
    // Compare the tank mouth, not just the body origin. A small heading error
    // at the front axle can put the vertical pipe outside a rear-mounted inlet.
    const desired=localToWorld(this.inlet,bay),actual=localToWorld(this.inlet,pose);
    const tolerance=Math.min(c?.positionToleranceM??.035,.035,this.inlet.radiusM-this.inlet.nozzleRadiusM);
    return Math.hypot(actual.x-desired.x,actual.y-desired.y,actual.z-desired.z)<=tolerance &&
      Math.abs(rad(pose.yaw-bay.yaw))<=(c?.headingToleranceRad??Math.PI/120) &&
      Math.abs(measuredSpeed)<=(c?.stoppedMps??.01);
  }
  moveNozzle(trial,dt) {
    if(!this.alignedPose(trial)){this.block('注水口对位失效，水阀关闭，车辆保持停车');return;}
    const {retractedHeightM,z,insertionM,alignmentTravelM}=this.inlet;
    const reach=retractedHeightM-z+insertionM;
    const slide=dt*traverseMps/alignmentTravelM, plunge=dt*plungeMps/reach;
    if(this.phase==='centering') {
      this.nozzleAlignment=Math.min(1,this.nozzleAlignment+slide);
      if(this.nozzleAlignment===1)this.phase='inserting';
    } else if(this.phase==='inserting') {
      this.nozzleProgress=Math.min(1,this.nozzleProgress+plunge);
      if(this.nozzleProgress===1)this.phase='awaiting';
    } else if(this.phase==='lifting') {
      this.nozzleProgress=Math.max(0,this.nozzleProgress-plunge);
      if(!this.nozzleProgress)this.phase='parking';
    } else if(this.phase==='parking') {
      this.nozzleAlignment=Math.max(0,this.nozzleAlignment-slide);
      if(!this.nozzleAlignment)this.finishStop();
    }
  }
  inserted(trial) {
    return this.nozzleAlignment===1 && this.nozzleProgress===1 && !!this.alignedPose(trial);
  }
  fill(seconds,trial) {
    if(this.phase!=='filling' || !this.requireStock())return;
    if(!this.inserted(trial)){this.block('注水对接失效，水阀关闭，车辆保持停车');return;}
    const remaining=this.waterCapacityL-this.waterL;
    const amount=Math.min(remaining,this.waterCapacityL-this.stock.waterL,seconds*this.fillRate);
    this.waterAddedL+=amount;
    this.waterL=amount===remaining ? this.waterCapacityL : this.waterL+amount;
    if(this.requireStock() && (this.waterL===this.waterCapacityL || this.stock.waterL>=this.waterCapacityL-1e-9))this.phase='lifting';
  }
  finishStop() {
    const from=this.station;
    this.lastStop={id:from.id,kind:from.kind};
    if(from.kind==='water')this.waterStops++;
    this.completedStops++;this.dock=null;this.swapVisit=null;
    if(this.cellDemand===from.kind)this.cellDemand=null;
    if(this.demand()===from.kind) {
      this.block('补给后余量反馈仍无法满足作业预算，停车检查');
      return;
    }
    if(this.demand())this.dispatch(from);
    else this.follow(this.home,'returning');
  }
  charge(seconds,trial) {
    if(this.phase!=='charging'||!this.dock || !this.requireStock())return;
    const pose=this.alignedPose(trial);
    if(!pose){this.dock.fail();this.block('充电对位反馈失效，车辆保持停车');return;}
    const rate=this.dock.config.powerKW*this.dock.config.efficiency/3600;
    const before=this.dock.snapshot();
    // A partial automatic top-up must still cover the selected return path.
    const target=Math.min(this.energyCapacityKWh,Math.max(this.energyCapacityKWh*this.chargeTargetSoc,
      this.chargeStartKWh+.01,this.disconnectReserve+.01));
    if(this.autoConfirm)seconds=Math.min(seconds,Math.max(0,target-this.stock.energyKWh)/rate);
    const result=this.dock.step(seconds,{pose,speedMps:trial.sensors.speedMps});
    this.chargeSeconds+=Math.max(0,result.storedKWh-before.storedKWh)/rate;
    this.energyKWh=result.storedKWh;
    if(!this.requireStock())return;
    if(result.phase==='full'){this.dock.disconnect();this.finishStop();}
    else if(result.phase==='fault')this.block('充电连接中断，车辆保持停车');
    else if(this.autoConfirm && this.stock.energyKWh>=target-1e-9)this.disconnect(trial);
  }
  confirm(trial) {
    if(this.phase!=='awaiting'||!this.requireStock())return;
    if(this.kind==='water'){
      if(this.inserted(trial))this.phase='filling';
      return;
    }
    if(!this.alignedPose(trial)||this.dock?.snapshot().phase!=='awaiting-connection')return;
    const connected=this.dock.confirmConnection();
    if(connected.phase==='fault'){this.block('充电连接未建立');return;}
    this.chargeStartKWh=this.stock.energyKWh;
    let remaining=this.home.distance;
    if(this.needsWater()) {
      const water=this.choose('water',this.station,this.energyCapacityKWh-this.requiredEnergy);
      if(water)remaining=water.distance+water.home.distance;
    }
    this.disconnectReserve=this.requiredEnergy+this.estimate(remaining);
    this.phase='charging';
  }
  canDisconnect() {
    return this.phase==='charging' && !!this.stock && this.stock.energyKWh>this.chargeStartKWh+1e-9 && this.stock.energyKWh>this.disconnectReserve;
  }
  disconnect(trial) {
    if(this.phase!=='charging'||!this.requireStock()||!this.canDisconnect()||!this.alignedPose(trial))return;
    this.dock.disconnect();
    this.finishStop();
  }
  exchange(trial,dt) {
    trial.speed=0;
    const pose=this.alignedPose(trial);
    if(!pose) {this.block('换电中车辆对位丢失，叉车与车辆保持停止');return;}
    const state=this.swapVisit.step(dt,relativeBayPose(pose,this.station.bay),trial.sensors.speedMps);
    if(state.fault) {this.block(state.fault);return;}
    if(!state.done || state.newKWh===null)return;
    this.energyKWh=state.newKWh;
    if(this.requireStock())this.finishStop();
  }
  tick(trial,dt) {
    if(this.phase!=='blocked' && !this.requireStock())trial.speed=0;
    if(this.phase==='work') {
      this.admission(trial);
      if(this.phase==='work')return false;
      trial.speed=0;
    }
    if(this.phase==='stow') {
      trial.speed=0;
      if(trial.stow(dt))this.dispatch();
    } else if(this.phase==='outbound'||this.phase==='returning')this.move(trial,dt);
    else if(this.phase==='align') {
      trial.speed=0;
      const pose=this.alignedPose(trial);
      if(!pose)this.block('补给位对位观测缺失或超出容差，车辆保持停车');
      else if(this.kind==='battery' && this.storage) {
        this.swapVisit=new SwapVisit(this.scene.vehicle,this.station,this.storage,this.energyKWh);
        this.phase='swap';
      } else if(this.kind==='battery') {
        if(this.dock.phase==='idle')this.dock.start({pose,storedKWh:this.energyKWh});
        const s=this.dock.step(dt,{pose,speedMps:trial.sensors.speedMps});
        if(s.phase==='awaiting-connection')this.phase='awaiting';
        else if(s.phase==='fault')this.block('电口位置或朝向无法对准');
      } else {
        this.settled+=dt;
        if(this.settled>=(this.scene.docking?.settleSeconds??.75))this.phase='centering';
      }
    } else if(this.phase==='swap')this.exchange(trial,dt);
    else if(this.phase==='awaiting' && !this.alignedPose(trial))this.block('停车对位失效，请重新对接');
    else if(this.phase==='charging')this.charge(dt,trial);
    else if(this.phase==='filling')this.fill(dt,trial);
    else if(this.kind==='water' && ['centering','inserting','lifting','parking'].includes(this.phase))this.moveNozzle(trial,dt);
    if(this.phase==='awaiting' && this.autoConfirm)this.confirm(trial);
    trial.phase=this.phase==='swap'?this.swapVisit.snapshot().label:labels[this.phase];trial.waiting=this.reason?[this.reason]:[];
    trial.gap=null;trial.angle=null;trial.contactHeldS=0;trial.contactReady=false;
    return true;
  }
  snapshot() {
    const legLabel=this.phase==='outbound'||this.phase==='returning'?
      this.legs.find(leg=>leg.end>=this.cursor)?.label:null;
    const swap=this.swapVisit?.snapshot()??null;
    return {phase:this.phase,label:this.phase==='swap'?swap.label:labels[this.phase],
      swap,storage:swap?.storage??this.storage?.snapshot()??null,legLabel,reason:this.reason,kind:this.kind,
      resumeM:this.station?this.home?.resumeM??null:null,
      resumeLabel:this.station?this.home?.resumeLabel??null:null,
      returnPath:this.station && this.home?.resumeM!=null?this.home.path:null,
      measuredWaterL:this.stock?.waterL??null,measuredEnergyKWh:this.stock?.energyKWh??null,
      stockValid:!!this.stock,trackingErrorM:this.trackingErrorM??null,
      budget:this.budget?{...this.budget}:null,
      canRetry:this.phase==='blocked' && !!this.retryContext,
      stationId:this.station?.id??null,stationLabel:this.station?.label??this.station?.id??null,
      waterL:this.waterL,waterCapacityL:this.waterCapacityL,energyKWh:this.energyKWh,energyCapacityKWh:this.energyCapacityKWh,
      waterReserveL:this.waterReserveL,energyReserveKWh:this.energyReserveKWh,
      autoConfirm:this.autoConfirm,canConfirm:this.phase==='awaiting',canDisconnect:this.canDisconnect(),remainingM:this.remainingM,completedStops:this.completedStops,
      waterStops:this.waterStops,swapStops:this.storage?.swaps??0,
      nozzleAlignment:this.nozzleAlignment,nozzleProgress:this.nozzleProgress,filling:this.phase==='filling',
      fillLPerS:this.phase==='filling'?this.fillRate:0,fillSeconds:this.waterAddedL/this.fillRate,waterAddedL:this.waterAddedL,
      chargeSeconds:this.chargeSeconds,odometerM:this.odometerM,powerKW:this.dock?.snapshot().powerKW??0,
      lastStop:this.lastStop?{...this.lastStop}:null};
  }
}
