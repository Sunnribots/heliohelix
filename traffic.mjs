import {armPose,armCapsules} from './arm-geometry.mjs';
import {routePose,routeLength,groundHeight} from './scene.mjs';

const manual={kind:'manual',length:7.4,width:2.5,height:3.3};
const worker={kind:'worker',length:.6,width:.6,height:1.78};
const clamp=(v,a,b)=>Math.min(b,Math.max(a,v));
const round=v=>Math.round(v*100)/100;
const point=(p,x,y)=>({x:p.x+x*Math.cos(p.yaw)-y*Math.sin(p.yaw),y:p.y+x*Math.sin(p.yaw)+y*Math.cos(p.yaw)});
const wrap=a=>Math.atan2(Math.sin(a),Math.cos(a));
const halfWidth=v=>(v.transportWidth??v.width)/2;

// The renderer and the sensor simulator alone see world poses. The synthetic
// surrounding radar reports classified tracks, not scene nodes or route IDs.
// Bearings, object headings, ranges and velocity components are quantised.
export function trafficRadar(pose,actors,models,timeS) {
  const detections=[];
  for(const a of actors) {
    const range=a.kind==='worker'?models.pedestrian?.rangeM:models.meeting?.rangeM;
    const dx=a.x-pose.x,dy=a.y-pose.y,r=Math.hypot(dx,dy);
    if(!range||r>range)continue;
    const bearing=round(wrap(Math.atan2(dy,dx)-pose.yaw)*10)/10;
    const angle=round(wrap(a.yaw-pose.yaw)*10)/10;
    const c=Math.cos(angle),s=Math.sin(angle);
    detections.push({id:a.id,kind:a.kind,rangeM:round(r),bearingRad:bearing,
      x:round(r*Math.cos(bearing)),y:round(r*Math.sin(bearing)),
      vx:round(a.speedMps*c),vy:round(a.speedMps*s),speedMps:round(Math.abs(a.speedMps)),
      halfX:round((a.length*Math.abs(c)+a.width*Math.abs(s))/2),
      halfY:round((a.length*Math.abs(s)+a.width*Math.abs(c))/2)});
  }
  return {timeS,detections};
}

function validPacket(frame,timeS) {
  return frame?.timeS===timeS && Array.isArray(frame.detections) && frame.detections.every(t=>
    t && typeof t.id==='string' && (t.kind==='worker'||t.kind==='manual') &&
    [t.x,t.y,t.vx,t.vy,t.halfX,t.halfY,t.rangeM,t.speedMps].every(Number.isFinite) &&
    t.halfX>0 && t.halfY>0 && t.rangeM>=0 && t.speedMps>=0);
}

// Swept interval intersection, including a crossing between successive samples.
function enters(t,z,speed,horizon) {
  let start=0,end=horizon;
  for(const [x,v,min,max] of [[t.x,t.vx-speed,-z.rearM-t.halfX,z.frontM+t.halfX],
    [t.y,t.vy,-z.rightM-t.halfY,z.leftM+t.halfY]]) {
    if(Math.abs(v)<1e-6) {if(x<min||x>max)return false;continue;}
    const a=(min-x)/v,b=(max-x)/v;
    start=Math.max(start,Math.min(a,b));end=Math.min(end,Math.max(a,b));
  }
  return start<=end;
}

// Expand the vehicle frame with both the measured and the next extrapolated
// arm configuration, including the brush guard and the outboard motor.
function includeArm(zone,vehicle,mode,joints,margin,dt) {
  if(!vehicle.arm)return;
  const {slideM,slewRad,slideRate=0,slewRate=0,aim}=joints;
  for(const t of [0,dt]) {
    const deployment=clamp((slewRad+t*slewRate)*2/Math.PI,0,1);
    const arm=armPose(vehicle,mode,slideM+t*slideRate,{...aim,deployment});
    for(const [a,b,r] of armCapsules(arm)) {
      const pad=r+margin;
      zone.leftM=Math.max(zone.leftM,a.y+pad,b.y+pad);
      zone.rightM=Math.max(zone.rightM,-a.y+pad,-b.y+pad);
      zone.frontM=Math.max(zone.frontM,a.x+pad,b.x+pad);
      zone.rearM=Math.max(zone.rearM,-a.x+pad,-b.x+pad);
    }
    if(!slideRate && !slewRate)break;
  }
}

export class TrafficInterlock {
  constructor(vehicle,models) {
    this.vehicle=vehicle;this.models=models;
    this.hold=null;this.hazardId=null;this.clear=0;
    this.workerStops=0;this.manualStops=0;this.delayS=0;
  }
  update(frame,inputs) {
    const {timeS,dt,speedMps,armMode,wide}=inputs;
    const v=this.vehicle,p=this.models.pedestrian,m=this.models.meeting;
    const valid=validPacket(frame,timeS);
    const detections=valid?frame.detections:[];
    const speed=Math.max(0,speedMps),brake=Math.min(v.drive.brakeDecelMps2,v.drive.grip*9.81);
    const braking=speed*(.3+speed/(2*brake));
    const flank=halfWidth(v)+(p?.marginM??.6);
    const zone={frontM:v.length/2+3.6+braking,rearM:v.length/2+1,halfWidthM:flank,leftM:flank,rightM:flank};
    includeArm(zone,v,armMode,inputs,p?.marginM??.6,dt);
    let hold=null,hazardId=null,reason='',passing=false,speedLimitMps=Infinity;
    if(!valid) {hold='fault';reason='周向雷达数据无效，保持停车';}
    // A lost in-zone track is not positive evidence of an exit. Reacquire
    // it outside the protected envelope before starting the clear timer.
    if(this.missing && !detections.some(t=>t.id===this.missing)) {
      hold='fault';reason='危险目标失去跟踪，保持停车';hazardId=this.missing;
    } else this.missing=null;
    for(const t of detections) {
      if(t.kind==='worker' && p) {
        if(enters(t,zone,speed,p.horizonS??0)) {
          hold='worker';hazardId=t.id;this.missing=t.id;
          reason=enters(t,zone,speed,0)?'人员进入警戒区，停车停刷':'预判人员横穿，停车停刷';break;
        }
        if(enters(t,zone,speed,2))speedLimitMps=Math.min(speedLimitMps,.6);
      }
      if(t.kind==='manual' && m && t.x+t.halfX>=-zone.rearM) {
        const gap=t.x-t.halfX-v.length/2;
        if(gap<m.gapM+braking+3 && !wide)this.missing=t.id;
        const closing=Math.max(0,speed-t.vx);
        const clearSide=Math.abs(t.y)-t.halfY>halfWidth(v)+.5;
        // Hold our position during a lateral pass. Moving off the centreline
        // without measured clearance would put the bows or brush at risk.
        passing=wide && clearSide;
        const yielding=t.vx>.2 && gap>m.gapM+braking+3;
        if(m.model==='predictive' && !wide &&
           (yielding || this.hold!=='manual' && gap>m.gapM+braking+Math.max(3,closing*m.horizonS))) {
          speedLimitMps=Math.min(speedLimitMps,yielding?Math.min(1,t.vx*.75):.8);
        } else {
          hold='manual';hazardId=t.id;
          reason=wide?'本车停车，等待人工车侧向通过':'窄道停车，等待人工车退让';
        }
      }
    }
    if(hold) {
      if(hold!==this.hold) {
        if(hold==='worker')this.workerStops++;
        if(hold==='manual')this.manualStops++;
      }
      this.hold=hold;this.hazardId=hazardId;this.clear=0;
    } else if(this.hold) {
      this.clear+=dt;
      const wait=this.hold==='manual'?m?.clearS:p?.clearS;
      if(this.clear+1e-8>=(wait??1)) {this.hold=null;this.hazardId=null;}
      else reason='连续确认净空，保持停车';
    }
    if(this.hold) {this.delayS+=dt;speedLimitMps=0;}
    return {hold:this.hold,hazardId:this.hazardId,reason,detections,zone,wide,passing,speedLimitMps,
      workerStops:this.workerStops,manualStops:this.manualStops,delayS:this.delayS};
  }
}

// Check a reserved straight segment using route geometry and the measured
// vehicle pose. A missing road width, bend, deployed brush or oblique vehicle
// blocks a pass. No assumption of extra hard shoulder outside the map.
function sideCorridor(scene,station,nav,stowed) {
  const {road,route,vehicle}=scene;
  const lane=road.workSections?.findLast(r=>r.fromM<=station)??road;
  const width=lane.width??road.width;
  const offset=halfWidth(vehicle)+manual.width/2+1;
  if(!stowed || !(width/2>offset+manual.width/2+.4) || station-(lane.fromM??0)<=12)return false;
  const here=routePose(route,station);
  if(Math.hypot(here.x-nav.x,here.y-nav.y)>.25 || Math.abs(wrap(here.yaw-nav.yaw))>.035)return false;
  for(let i=-12;i<=22;i++)if(Math.abs(wrap(routePose(route,station+i).yaw-here.yaw))>.01)return false;
  return true;
}

function truckPose(route,car,station) {
  const center=routePose(route,station);
  const u=car.wide?clamp((car.entry-station)/10,0,1):0;
  const lateral=car.offset*u*u*(3-2*u);
  const yaw=center.yaw+Math.PI-Math.atan(car.offset*6*u*(1-u)/10);
  return {...manual,...point(center,0,lateral),z:center.z,yaw,id:car.id,speedMps:car.speed};
}

// The simulated driver checks both projected envelopes on the intended
// manoeuvre. A retreat retraces the same curve instead of snapping to centre.
function separation(a,pose,vehicle) {
  const angle=a.yaw-pose.yaw,c=Math.abs(Math.cos(angle)),s=Math.abs(Math.sin(angle));
  const dx=a.x-pose.x,dy=a.y-pose.y;
  const longitudinal=Math.abs(dx*Math.cos(pose.yaw)+dy*Math.sin(pose.yaw));
  const lateral=Math.abs(dy*Math.cos(pose.yaw)-dx*Math.sin(pose.yaw));
  return Math.max(longitudinal-(vehicle.length+a.length*c+a.width*s)/2,
    lateral-halfWidth(vehicle)-(a.length*s+a.width*c)/2);
}

// The driver and pedestrians belong to the environment. Each working section
// has its own simulation boundary. No off-road shortcut or passing bay is added.
export class TrafficSimulation {
  constructor(scene,models,receiver,pass=1) {
    this.scene=scene;this.models=models;this.receiver=receiver;
    this.controller=new TrafficInterlock(scene.vehicle,models);
    this.workers=scene.traffic?.workers && !!models.pedestrian;
    this.manual=scene.traffic?.manualTruck && !!models.meeting;
    this.seed=((scene.traffic?.seed??42)+pass-1)>>>0;
    this.clock=0;this.nextWorker=.6+this.random()*.8;this.nextTruck=this.workers?10:1;
    this.served=new Set();this.workerCount=0;this.manualCount=0;
    this.length=routeLength(scene.route);
  }
  random() {
    this.seed=(1664525*this.seed+1013904223)>>>0;
    return this.seed/4294967296;
  }
  cross(pose,speed,dt,actors,canSpawn) {
    if(!this.person && canSpawn && this.clock>=this.nextWorker) {
      const side=this.random()<.5?-1:1;
      const ahead=this.scene.vehicle.length/2+2.5+this.random()+speed*speed/4;
      this.person={id:'W'+(++this.workerCount),origin:{...pose},ahead,side,travel:0,speed:1.05+this.random()*.45};
    }
    const w=this.person;
    if(!w)return;
    w.travel+=dt*w.speed;
    const position=point(w.origin,w.ahead,(3.8-w.travel)*w.side);
    const a={...worker,...position,id:w.id,yaw:w.origin.yaw-w.side*Math.PI/2,speedMps:w.speed};
    actors.push({...a,z:this.scene.terrain?groundHeight(this.scene,a.x,a.y)??w.origin.z:w.origin.z});
    if(w.travel>=7.6 && this.controller.hazardId!==w.id) {
      this.person=null;this.nextWorker=this.clock+40+this.random()*65;
    }
  }
  encounter(pose,station,dt,actors,canSpawn,stowed) {
    const {road,route,vehicle}=this.scene;
    const sections=road.workSections??[];
    const lane=sections.findLast(r=>r.fromM<=station)??road;
    const end=sections.find(r=>r.fromM>station)?.fromM??this.length;
    if(!this.truck && canSpawn && !this.served.has(lane.id) && this.clock>=this.nextTruck &&
        lane.kind!=='transit' && !road.oneWay && !lane.oneWay && end-station>=19) {
      const width=lane.width??road.width;
      const approach=Math.min(end-1,station+19+this.random()*3);
      const here=routePose(route,station),opposite=routePose(route,approach);
      if(Math.abs(wrap(here.yaw-opposite.yaw))>.35)return;
      // Only use a mapped straight with room for a complete lateral move,
      // both envelopes, edge buffers and an exit behind the stationary ego.
      const offset=halfWidth(vehicle)+manual.width/2+1;
      const start=lane.fromM??0;
      if(!(width>=manual.width+.4))return;
      const wide=sideCorridor(this.scene,station,pose,stowed);
      this.served.add(lane.id);
      this.truck={id:'M'+(++this.manualCount),at:approach,start,end,wide,offset,entry:approach,
        speed:1.3,backing:false};
    }
    const car=this.truck;
    if(!car)return;
    const axis=routePose(route,car.at);
    const distance=Math.hypot(axis.x-pose.x,axis.y-pose.y);
    if(!car.wide && distance<16)car.backing=true;
    if(car.wide && !car.backing) {
      // At 1.3 m/s and 1.2 m/s² the driver needs under one metre to brake.
      for(let look=0;look<=1.25;look+=.25) {
        const planned=truckPose(route,car,car.at-look);
        if(separation(planned,pose,vehicle)<.5) {car.backing=true;break;}
      }
    }
    const target=car.backing?-1.8:1.3;
    car.speed+=clamp(target-car.speed,-1.2*dt,1.2*dt);
    car.at=clamp(car.at-car.speed*dt,car.start,car.end);
    actors.push(truckPose(route,car,car.at));
    if(car.at===car.end||car.at===car.start)this.truck=null;
  }
  step({dt,timeS,pose,station,sensors,armMode,phase}) {
    this.clock+=dt;
    const actors=[],working=phase==='work',speedMps=sensors.speedMps;
    const stowed=armMode==='stowed' && sensors.slew.position<.01;
    if(this.workers)this.cross(pose,speedMps,dt,actors,!this.truck &&
      (working || phase==='outbound' || phase==='returning'));
    if(this.manual)this.encounter(pose,station,dt,actors,working && !actors.length,stowed);
    const frame=trafficRadar(pose,actors,this.models,timeS);
    const packet=this.receiver?this.receiver(frame):frame;
    const wide=!!this.manual && working && sideCorridor(this.scene,station,sensors.pose,stowed);
    const decision=this.controller.update(packet,{dt,timeS,speedMps,armMode,
      slideM:sensors.slide.position,slewRad:sensors.slew.position,aim:sensors.armControl,
      slideRate:sensors.slide.velocity,slewRate:sensors.slew.velocity,wide});
    return {...decision,actors};
  }
}
