// A service journey follows the configured aisle and surveyed access points.
// Mirror footprints used for route clearance are map metadata, not OctoMap loads.
import {routePose,routeLength} from './scene.mjs';
import {DockingTrial,parkingAlignment,shelterEnvelope} from './docking.mjs';
import {localToWorld,waterInlet} from './truck.mjs';

const rad=a=>Math.atan2(Math.sin(a),Math.cos(a));
const span=(a,b)=>Math.hypot(a.x-b.x,a.y-b.y);
const lerp=(a,b,t)=>a+(b-a)*t;
const poseAt=(a,b,t)=>({x:lerp(a.x,b.x,t),y:lerp(a.y,b.y,t),z:lerp(a.z??0,b.z??0,t),yaw:rad(a.yaw+rad(b.yaw-a.yaw)*t),
  pitch:lerp(a.pitch??0,b.pitch??0,t),roll:lerp(a.roll??0,b.roll??0,t)});
const routeMeters=path=>path.reduce((m,p,i)=>m+(i?span(path[i-1],p):0),0);
const labels={work:'作业中',stow:'停车收回清洗臂',outbound:'沿路驶往补给位',align:'补给位停车对准',
  centering:'上方注水管横移对准',inserting:'注水管下降插入',awaiting:'等待人工确认',filling:'顶部注水中',
  lifting:'关闭水阀并拔管',parking:'注水管横移归位',charging:'充电中',returning:'沿路返回作业断点',blocked:'补给受阻'};
const clamp=(x,a,b)=>Math.max(a,Math.min(b,x));
const speedMps=1.4;
// Template gantry speeds, in m/s. Stroke comes from the same inlet geometry as the 3D model.
const traverseMps=.45, plungeMps=.35;

export class RoutePlanner {
  constructor(scene) {
    this.scene=scene;
    this.end=routeLength(scene.route);
    this.cells=new Map();
    this.vehicleBounds=shelterEnvelope(scene.vehicle,scene.sensors);
    for(const m of [...scene.mirrors,...(scene.service?.obstacleMirrors??[])]) {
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
        add(0,side*(dims.clearWidth/2+.10),dims.length/2+.10,.10);
        for(const end of [-1,1])add(end*dims.length/2,side*(dims.doorWidth/2+.09),.09,.098);
      }
    } else if(station.kind==='water') {
      const y=dims.vehicleWidth/2+1.40;
      add(-.65,y,1.325,.84);add(1.12,y-.05,.34,.50);
    }
  }
  clear(pose) {
    const u={x:Math.cos(pose.yaw),y:Math.sin(pose.yaw)},v={x:-u.y,y:u.x};
    // Account for the body sweeping between consecutive 0.25 m samples.
    const w=this.vehicleBounds.vehicleLength/2+.17,h=this.vehicleBounds.vehicleWidth/2+.17, r=Math.hypot(w,h);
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
  road(station) {
    const r=this.scene.route,p=routePose(r,station),a=routePose(r,Math.max(0,station-1)),b=routePose(r,Math.min(this.end,station+1));
    return {...p,yaw:Math.atan2(b.y-a.y,b.x-a.x)};
  }
  aisle(from,to) {
    const n=Math.max(1,Math.ceil(Math.abs(to-from)/.25));
    return Array.from({length:n+1},(_,i)=>this.road(lerp(from,to,i/n)));
  }
  join(pose,meters,at) {
    return this.blend(pose,this.road(at),at>=meters?1:-1);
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
      const p={x,y,z:lerp(pose.z??0,q.z??0,t),yaw:Math.atan2(sign*dy,sign*dx)};
      const last=path.at(-1), radius=this.scene.vehicle.drive.minTurnRadiusM??5;
      if(last && Math.abs(rad(p.yaw-last.yaw))>span(p,last)/radius+.001)return null;
      path.push(p);
    }
    return path;
  }
  spur(station) {
    const {roadStationM:at,access,bay}=station;
    if(!Number.isFinite(at)||at<0||at>this.end || !Array.isArray(access)||!access.length||!bay||
      ![bay.x,bay.y,bay.yaw].every(Number.isFinite))return null;
    const start=this.road(at),last=access.at(-1);
    if(span(start,access[0])>.05||span(last,bay)>.05)return null;
    const points=[start];
    for(const p of access) {
      if(!Number.isFinite(p.x)||!Number.isFinite(p.y))return null;
      if(span(points.at(-1),p)>.001)points.push({...p,z:p.z??start.z});
    }
    if(points.length===1)return Math.abs(rad(start.yaw-bay.yaw))<.05?[{...bay,z:bay.z??start.z}]:null;
    // Work backwards from the parking heading. The access supports forward
    // or reversing entry. Each vertex has a continuous chassis heading.
    const headings=[];
    for(let i=points.length-2;i>=0;i--) {
      const a=points[i],b=points[i+1],travel=Math.atan2(b.y-a.y,b.x-a.x),reference=headings[i+1]??bay.yaw;
      headings[i]=Math.abs(rad(travel-reference))<Math.PI/2?travel:rad(travel+Math.PI);
    }
    if(Math.abs(rad(headings.at(-1)-bay.yaw))>.12 || Math.abs(rad(headings[0]-start.yaw))>.7)return null;
    const vertices=points.map((p,i)=>({...p,yaw:i===0?start.yaw:i===points.length-1?bay.yaw:rad(headings[i-1]+rad(headings[i]-headings[i-1])/2)}));
    vertices[vertices.length-1]={...bay,z:bay.z??points.at(-1).z};
    const path=[vertices[0]], radius=this.scene.vehicle.drive.minTurnRadiusM??5;
    for(let i=1;i<vertices.length;i++) {
      const a=vertices[i-1],b=vertices[i],d=span(a,b),n=Math.max(1,Math.ceil(d/.24));
      if(Math.abs(rad(b.yaw-a.yaw))>d/radius+.05)return null;
      for(let j=1;j<=n;j++)path.push(poseAt(a,b,j/n));
    }
    if(station.kind==='battery') {
      const docking=this.scene.docking;
      if(!docking||!this.scene.vehicle.chargePort||!this.scene.vehicle.battery)return null;
      const dock=new DockingTrial(this.scene.vehicle,bay,{...docking,bayPose:{x:0,y:0,z:0,yaw:0}});
      const target=dock.target,goal=path.at(-1);
      if(span(goal,target)>1e-6 || Math.abs(rad(goal.yaw-target.yaw))>1e-6) {
        // Use the surveyed final straight as the entry corridor. The terminal
        // path joins the body pose that truly mates the two configured sockets.
        if(span(goal,target)>docking.alignDistanceM || Math.abs(rad(goal.yaw-target.yaw))>.7)return null;
        const runway=Math.min(docking.entryDistanceM,span(vertices.at(-2),goal));
        let start=path.length-1;
        while(start>0 && span(path[start],goal)<runway-1e-6)start--;
        const corrected=this.blend(path[start],target,1);
        if(!corrected)return null;
        return [...path.slice(0,start),...corrected];
      }
    }
    return path;
  }
  plan(checkpoint,station,origin=null) {
    const road=this.scene.road;
    if(!road || station.enabled===false || station.reachable===false ||
      station.roadId!=null && station.roadId!==road.id && station.roadId!==road.key ||
      station.siteId!=null && road.siteId!=null && station.siteId!==road.siteId)return null;
    // The configured single aisle has no alternative return leg on a
    // one-way road. Never assume driving against it is an admissible return.
    const to=station.roadStationM,spur=this.spur(station);
    if(!spur || road.oneWay && Math.abs(to-checkpoint.meters)>.05)return null;
    const {pose,meters}=checkpoint;
    const onRoad=this.road(meters);
    const maxOffset=(road.width??0)/2;
    if(span(onRoad,pose)>maxOffset+.05 || !Number.isFinite(road.width) || road.width<this.scene.vehicle.transportWidth)return null;
    let shortest=null;
    const from=origin?.roadStationM;
    const anchor=origin?this.spur(origin):null;
    if(origin&&!anchor)return null;
    // Both bays may share a feeder. Reverse only to the actual split,
    // then follow the other spur without revisiting the working aisle.
    if(anchor && from===to) {
      let common=0;
      while(common<Math.min(anchor.length,spur.length) && span(anchor[common],spur[common])<1e-6 &&
          Math.abs(rad(anchor[common].yaw-spur[common].yaw))<1e-6)common++;
      if(common>1) {
        const path=[...anchor.slice(common-1).reverse(),...spur.slice(common)];
        if(path.every(p=>this.clear(p)))return {path,distance:routeMeters(path),station};
        return null;
      }
    }
    const offsets=origin?[0]:span(onRoad,pose)<.05?[0]:[-7,7,-12,12,-18,18];
    for(const offset of offsets) {
      const at=origin?from:clamp(meters+offset,0,this.end);
      const connection=origin?[...anchor].reverse():this.join(pose,meters,at);
      if(!connection)continue;
      const path=[...connection,...this.aisle(at,to).slice(1),...spur.slice(1)];
      const distance=routeMeters(path);
      if(shortest&&distance>=shortest.distance)continue;
      if(path.every(p=>this.clear(p)))shortest={path,distance,station};
    }
    return shortest;
  }
}

export class ServiceController {
  constructor(scene) {
    this.scene=scene;this.config=scene.service??{};
    const c=this.config,vehicle=scene.vehicle;
    this.waterCapacityL=vehicle.tank?.capacityL??0;
    this.energyCapacityKWh=vehicle.battery?.capacityKWh??0;
    this.waterL=c.initialWaterL??this.waterCapacityL;
    this.energyKWh=c.initialEnergyKWh??this.energyCapacityKWh*(vehicle.battery?.initialSoc??0);
    this.waterReserveL=c.waterReserveL??this.waterCapacityL*.05;
    this.energyReserveKWh=c.energyReserveKWh??this.energyCapacityKWh*.12;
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
    this.driveRate=(c.driveKWhPerKm??1.5)/1000;this.auxRate=(c.auxKW??.75)/3600;
    this.phase='work';this.completedStops=0;this.chargeSeconds=0;this.odometerM=0;
    this.station=null;this.kind=null;this.reason=null;this.checkpoint=null;
    this.settled=0;this.remainingM=0;this.dock=null;this.lastStop=null;
  }
  use(distance,area,seconds) {
    this.odometerM+=distance;
    this.waterL=Math.max(0,this.waterL-area*this.waterRate);
    this.energyKWh=Math.max(0,this.energyKWh-distance*this.driveRate-area*this.washRate-seconds*this.auxRate);
  }
  demand() {
    if(this.energyCapacityKWh>0 && (this.energyKWh<=this.energyReserveKWh||this.cellDemand==='battery'))return 'battery';
    if(this.waterCapacityL>0 && (this.waterL<=this.waterReserveL||this.cellDemand==='water'))return 'water';
    return null;
  }
  coverageLimit(cellArea) {
    const waterCells=this.waterRate>0?Math.floor(this.waterL/(cellArea*this.waterRate)+1e-10):Infinity;
    const energyCells=this.washRate>0&&this.energyCapacityKWh?Math.floor(this.energyKWh/(cellArea*this.washRate)+1e-10):Infinity;
    this.limitingResource=energyCells<waterCells?'battery':'water';
    if(energyCells<=0)this.cellDemand='battery';
    else if(waterCells<=0)this.cellDemand='water';
    return Math.min(waterCells,energyCells);
  }
  block(reason) {this.phase='blocked';this.reason=reason;}
  estimate(distance) {
    return distance*(this.driveRate+this.auxRate/speedMps);
  }
  choose(kind,origin=null) {
    let best=null;
    for(const station of this.config.stations??[]) {
      if(station.kind!==kind || kind==='battery' && (!this.scene.vehicle.chargePort || !this.scene.docking))continue;
      const route=this.planner.plan(this.checkpoint,station,origin);
      if(!route || best&&route.distance>=best.distance)continue;
      const home=this.planner.plan(this.checkpoint,station);
      if(!home)continue;
      if(kind==='battery' && this.estimate(home.distance)>this.energyCapacityKWh)continue;
      if(this.energyCapacityKWh && this.estimate(route.distance)>this.energyKWh+1e-9)continue;
      best={...route,home};
    }
    return best;
  }
  follow(path,phase) {
    this.path=path;this.cursor=1;this.remainingM=routeMeters(path);
    this.phase=phase;this.settled=0;this.reason=null;
  }
  dispatch(origin=null) {
    this.planner??=new RoutePlanner(this.scene);
    const need=this.demand();
    if(need==='water' && !this.inlet?.clear) {
      this.block('水箱注水口上方缺少收臂净空，无法下探注水管');
      return;
    }
    let route=this.choose(need,origin);
    if(need==='water' && this.energyCapacityKWh && route &&
      this.energyKWh < this.energyReserveKWh+this.estimate(route.distance+route.home.distance)) {
      const battery=this.choose('battery',origin);
      if(battery && this.energyKWh<this.energyCapacityKWh-1e-8)route=battery;
    }
    // A full battery still needs enough energy to return after taking water.
    if(need==='water' && route?.station.kind==='water' &&
      this.energyCapacityKWh && this.estimate(route.distance+route.home.distance)>this.energyKWh)route=null;
    if(!route) {
      this.kind=need;this.station=null;
      this.block('没有具备往返通道和所需余量的'+(need==='water'?'补水位':'充电位'));
      return;
    }
    this.kind=route.station.kind;this.station=route.station;this.home=route.home.path;
    this.follow(route.path,'outbound');
  }
  move(trial,dt) {
    let budget=speedMps*dt,travel=0;
    if(this.energyCapacityKWh) {
      if(this.energyKWh<=1e-12 && this.remainingM>.0001) {this.block('动力电量耗尽，车辆原地等待救援');return;}
      const costPerMeter=this.driveRate+this.auxRate/speedMps;
      if(costPerMeter>0)budget=Math.min(budget,this.energyKWh/costPerMeter);
    }
    while(this.cursor<this.path.length) {
      const next=this.path[this.cursor],d=span(trial.pose,next);
      if(d<=1e-8){this.cursor++;continue;}
      if(budget<=1e-12)break;
      const distance=Math.min(budget,d);
      trial.pose={...trial.pose,...poseAt(trial.pose,next,distance/d)};
      budget-=distance;travel+=distance;
      if(distance>=d-1e-9)this.cursor++;
    }
    this.remainingM=Math.max(0,this.remainingM-travel);
    this.use(travel,0,travel/speedMps);trial.speed=dt>0?travel/dt:0;
    // A remote water point can project onto a future wash lane. Keep task
    // progress at the break while the service odometer tracks the detour.
    trial.meters=this.scene.road?.finishAtExit?this.checkpoint.meters:trial.station(trial.pose,trial.meters);
    if(this.cursor>=this.path.length) {
      trial.speed=0;this.remainingM=0;
      if(this.phase==='returning') {
        // The last sample is the exact interrupted pose; no relocation is
        // needed to reconnect the preserved mirror plan and coverage grid.
        trial.meters=this.checkpoint.meters;
        trial.previousId=null;trial.current=null;trial.transfer=null;
        this.phase='work';this.checkpoint=null;this.station=null;this.kind=null;
      } else {
        this.phase='align';this.settled=0;
        if(this.kind==='battery') {
          this.dock=new DockingTrial(this.scene.vehicle,this.station.bay,{...this.scene.docking,bayPose:{x:0,y:0,z:0,yaw:0}});
          this.dock.start({pose:trial.pose,storedKWh:this.energyKWh});
        }
      }
    }
  }
  aligned(trial) {
    const bay=this.station.bay;
    const c=this.scene.docking;
    if(this.kind==='battery')return parkingAlignment(this.scene.vehicle,trial.pose,bay,c,trial.speed).aligned;
    if(!this.inlet || trial.armMode!=='stowed')return false;
    // Compare the tank mouth, not just the body origin. A small heading error
    // at the front axle can put the vertical pipe outside a rear-mounted inlet.
    const desired=localToWorld(this.inlet,bay),actual=localToWorld(this.inlet,trial.pose);
    const tolerance=Math.min(c?.positionToleranceM??.035,.035,this.inlet.radiusM-this.inlet.nozzleRadiusM);
    return Math.hypot(actual.x-desired.x,actual.y-desired.y,actual.z-desired.z)<=tolerance &&
      Math.abs(rad(trial.pose.yaw-bay.yaw))<=(c?.headingToleranceRad??Math.PI/120) &&
      Math.abs(trial.speed)<=(c?.stoppedMps??.01);
  }
  moveNozzle(trial,dt) {
    if(!this.aligned(trial)){this.block('注水口偏移，水阀关闭，车辆保持停车');return;}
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
    return this.nozzleAlignment===1 && this.nozzleProgress===1 && this.aligned(trial);
  }
  fill(seconds,trial) {
    if(this.phase!=='filling')return;
    if(!this.inserted(trial)){this.block('注水对接失效，水阀关闭，车辆保持停车');return;}
    const remaining=this.waterCapacityL-this.waterL;
    const amount=Math.min(remaining,seconds*this.fillRate);
    this.waterAddedL+=amount;
    this.waterL=amount===remaining ? this.waterCapacityL : this.waterL+amount;
    if(this.waterL===this.waterCapacityL)this.phase='lifting';
  }
  finishStop() {
    const from=this.station;
    this.lastStop={id:from.id,kind:from.kind};
    this.completedStops++;this.dock=null;
    if(this.cellDemand===from.kind)this.cellDemand=null;
    if(this.demand())this.dispatch(from);
    else this.follow([...this.home].reverse(),'returning');
  }
  charge(seconds,trial) {
    if(this.phase!=='charging'||!this.dock)return;
    const rate=this.dock.config.powerKW*this.dock.config.efficiency/3600;
    const before=this.dock.snapshot();
    // A partial automatic top-up must still cover the selected return path.
    const target=Math.min(this.energyCapacityKWh,Math.max(this.energyCapacityKWh*this.chargeTargetSoc,
      this.chargeStartKWh+.01,this.disconnectReserve+.01));
    if(this.autoConfirm)seconds=Math.min(seconds,Math.max(0,target-before.storedKWh)/rate);
    const result=this.dock.step(seconds,{pose:trial.pose,speedMps:trial.speed});
    this.chargeSeconds+=Math.max(0,result.storedKWh-before.storedKWh)/rate;
    this.energyKWh=result.storedKWh;
    if(result.phase==='full'){this.dock.disconnect();this.finishStop();}
    else if(result.phase==='fault')this.block('充电连接中断，车辆保持停车');
    else if(this.autoConfirm && this.energyKWh>=target-1e-9)this.disconnect(trial);
  }
  confirm(trial) {
    if(this.phase!=='awaiting'||!this.aligned(trial))return;
    if(this.kind==='water'){
      if(this.inserted(trial))this.phase='filling';
      return;
    }
    if(this.dock?.snapshot().phase!=='awaiting-connection')return;
    const connected=this.dock.confirmConnection();
    if(connected.phase==='fault'){this.block('充电连接未建立');return;}
    this.chargeStartKWh=this.energyKWh;
    let remaining=routeMeters(this.home);
    if(this.waterL<=this.waterReserveL) {
      const trips=[];
      for(const water of (this.config.stations??[]).filter(s=>s.kind==='water')) {
        const route=this.planner.plan(this.checkpoint,water,this.station),home=this.planner.plan(this.checkpoint,water);
        if(route && home)trips.push(route.distance+home.distance);
      }
      if(trips.length)remaining=Math.min(...trips);
    }
    this.disconnectReserve=this.energyReserveKWh+this.estimate(remaining);
    this.phase='charging';
  }
  canDisconnect() {
    return this.phase==='charging' && this.energyKWh>this.chargeStartKWh+1e-9 && this.energyKWh>this.disconnectReserve;
  }
  disconnect(trial) {
    if(!this.canDisconnect()||!this.aligned(trial))return;
    this.dock.disconnect();
    this.finishStop();
  }
  tick(trial,dt) {
    if(this.phase==='work') {
      const need=this.demand();
      if(!need || trial.completed.size>0 && trial.completed.size===trial.scene.mirrors.length &&
        !(need==='battery' && this.scene.road?.finishAtExit))return false;
      this.checkpoint={pose:{...trial.pose},meters:trial.meters};this.kind=need;
      this.phase='stow';trial.speed=0;trial.transfer=null;
    }
    if(this.phase==='stow') {
      trial.speed=0;
      if(trial.stow(dt))this.dispatch();
    } else if(this.phase==='outbound'||this.phase==='returning')this.move(trial,dt);
    else if(this.phase==='align') {
      trial.speed=0;
      if(this.kind==='battery') {
        const s=this.dock.step(dt,{pose:trial.pose,speedMps:0});
        if(s.phase==='awaiting-connection')this.phase='awaiting';
        else if(s.phase==='fault')this.block('电口位置或朝向无法对准');
      } else {
        if(!this.aligned(trial))this.block('水箱顶部注水口与泊位未对准');
        else {
          this.settled+=dt;
          if(this.settled>=(this.scene.docking?.settleSeconds??.75))this.phase='centering';
        }
      }
    } else if(this.phase==='awaiting' && !this.aligned(trial))this.block('停车对位失效，请重新对接');
    else if(this.phase==='charging')this.charge(dt,trial);
    else if(this.phase==='filling')this.fill(dt,trial);
    else if(this.kind==='water' && ['centering','inserting','lifting','parking'].includes(this.phase))this.moveNozzle(trial,dt);
    if(this.phase==='awaiting' && this.autoConfirm)this.confirm(trial);
    trial.phase=labels[this.phase];trial.waiting=this.reason?[this.reason]:[];
    trial.gap=null;trial.angle=null;trial.contactHeldS=0;trial.contactReady=false;
    return true;
  }
  snapshot() {
    return {phase:this.phase,label:labels[this.phase],reason:this.reason,kind:this.kind,
      stationId:this.station?.id??null,stationLabel:this.station?.label??this.station?.id??null,
      waterL:this.waterL,waterCapacityL:this.waterCapacityL,energyKWh:this.energyKWh,energyCapacityKWh:this.energyCapacityKWh,
      waterReserveL:this.waterReserveL,energyReserveKWh:this.energyReserveKWh,
      autoConfirm:this.autoConfirm,canConfirm:this.phase==='awaiting',canDisconnect:this.canDisconnect(),remainingM:this.remainingM,completedStops:this.completedStops,
      nozzleAlignment:this.nozzleAlignment,nozzleProgress:this.nozzleProgress,filling:this.phase==='filling',
      fillLPerS:this.phase==='filling'?this.fillRate:0,fillSeconds:this.waterAddedL/this.fillRate,waterAddedL:this.waterAddedL,
      chargeSeconds:this.chargeSeconds,odometerM:this.odometerM,powerKW:this.dock?.snapshot().powerKW??0,
      lastStop:this.lastStop?{...this.lastStop}:null};
  }
}
