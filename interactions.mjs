import {VehicleSensors} from './vehicle-sensors.mjs';
import {resolveFeedback,transformPoint,navigationFrame} from './feedback.mjs';
import {TrafficSimulation} from './traffic.mjs';
import {LaneMission} from './mission.mjs';
// Coordinates in metres. The controller receives only the current 50 m neighbourhood.
// The surface footprint uses the same joint pose as the renderer and the OctoMap.
import {routePose, routeLength, terrainPose} from './scene.mjs';
import {cruiseTarget, driveStep, vehicleFrame, localToWorld, truckScale, bowTube, BOW_TUBE_RADIUS, vehicleMassProperties} from './truck.mjs';
import {ARM_DEFAULTS,armPose,armCapsules,counterweightCorners} from './arm-geometry.mjs';
import {MirrorObservation} from './engine.mjs';
import {ServiceController} from './service.mjs';
export {continuousMissionScene} from './service.mjs';
import {resolveModels,resolveLighting} from './models.mjs';
import {observeRtk} from './rtk.mjs';
import {markerResidual} from './corner-echo.mjs';
import {receiveMirrors} from './sensor-frame.mjs';
import {RollingSteering,smoothRunIn} from './steering.mjs';

export const INTERACTIONS = Object.freeze([
  ['navigation','大闭环定位与行走调整',[]],
  ['nextMirror','感知下一面镜并靠镜',[]],
  ['bow','前置双弓碰镜检测',[]],
  ['currentMirror','感知当前镜面',[]],
  ['ground','感知地面平整度',[]],
  ['telescope','清洗臂展开与伸缩',['currentMirror']],
  ['armParallel','随车镜间距动态调节伸缩',['currentMirror','telescope']],
  ['brushParallel','刷头与镜面平行调节',['currentMirror','telescope']],
  ['service','水电消耗与返站补给',['navigation']],
  ['pedestrian','人员识别与停车保护',[]],
  ['meeting','人工清洗车会车避让',[]]
].map(([id,label,requires])=>Object.freeze({id,label,requires})));

const clamp=(v,lo,hi)=>Math.max(lo,Math.min(hi,v));
const advance=(current,target,limit)=>current+clamp(target-current,-limit,limit);
const difference=(a,b)=>Math.atan2(Math.sin(a-b),Math.cos(a-b));
const dot=(a,b)=>a.x*b.x+a.y*b.y+a.z*b.z;
const sub=(a,b)=>({x:a.x-b.x,y:a.y-b.y,z:a.z-b.z});
const offset=(p,axis,d)=>({x:p.x+axis.x*d,y:p.y+axis.y*d,z:p.z+axis.z*d});
const contactDeflection=.025; // Simulator bristle preload, not a measured cleaning force.
const stepLimit=.1;

// Damped position servo with force, speed and mechanical end stops. Integrate
// velocity as state so a command step or reversal cannot move a joint instantly.
function servoStep(joint,target,dt,mass,stiffness,damping,maxForce,maxSpeed,travel) {
  const n=Math.max(1,Math.ceil(dt/.02)), h=dt/n;
  for(let i=0;i<n;i++) {
    const desired=clamp(stiffness*(target-joint.position)/damping,-maxSpeed,maxSpeed);
    const acceleration=clamp(damping*(desired-joint.velocity),-maxForce,maxForce)/mass;
    joint.velocity+=acceleration*h;
    joint.position+=joint.velocity*h;
    if(joint.position<0 || joint.position>travel) {
      joint.position=clamp(joint.position,0,travel);joint.velocity=0;
    }
  }
  if(Math.abs(target-joint.position)<.0008 && Math.abs(joint.velocity)<.003) {
    joint.position=target;joint.velocity=0;
  }
}

function face(m) {
  const c=Math.cos(m.azimuth), s=Math.sin(m.azimuth), t=Math.sin(m.tilt), h=Math.cos(m.tilt);
  return {u:{x:-s,y:c,z:0}, v:{x:-c*h,y:-s*h,z:t}, n:{x:c*t,y:s*t,z:h}, front:{x:c,y:s,z:0}};
}

export function routeObstruction(vehicle,pose,mirrors) {
  const u={x:Math.cos(pose.yaw),y:Math.sin(pose.yaw)},v={x:-u.y,y:u.x};
  const w=vehicle.length/2+.16,h=vehicle.transportWidth/2+.16;
  const project=(a,b)=>a.x*b.x+a.y*b.y;
  for(const m of mirrors) {
    const d={x:m.x-pose.x,y:m.y-pose.y};
    if(Math.hypot(d.x,d.y)>Math.hypot(w,h)+Math.hypot(m.width,m.height)/2+.15)continue;
    const n={x:Math.cos(m.azimuth),y:Math.sin(m.azimuth)},t={x:-n.y,y:n.x};
    const depth=Math.max(.15,Math.abs(Math.cos(m.tilt))*m.height/2),half=m.width/2;
    if(![u,v,n,t].some(a=>Math.abs(project(a,d))>w*Math.abs(project(a,u))+h*Math.abs(project(a,v))+
      depth*Math.abs(project(a,n))+half*Math.abs(project(a,t))))return m;
  }
  return null;
}

function bowStop(mirrors,sensors,frame,pose,vehicle,margin=0) {
  if (!mirrors.length) return null;
  const scale=truckScale(vehicle), radius=BOW_TUBE_RADIUS*Math.max(scale.x,scale.y,scale.z)+margin;
  for (const sensor of sensors) {
    const side=sensor.bowSide ?? sensor.id;
    if (side!=='left' && side!=='right') continue;
    const tube=bowTube(side==='left'?1:-1,scale,vehicle.bowInsetM).map(p=>localToWorld(p,pose,frame));
    for (const m of mirrors) {
      const {u,v,n}=face(m);
      for (let i=1;i<tube.length;i++) {
        const start=sub(tube[i-1],m), span=sub(tube[i],tube[i-1]);
        let lo=0, hi=1;
        // Clip the same segmented probe centreline seen on the truck to a finite
        // mirror rectangle expanded by the tube radius along the face axes.
        for (const [axis,half] of [[u,m.width/2+radius],[v,m.height/2+radius],[n,radius]]) {
          const d=dot(start,axis), delta=dot(span,axis);
          if (Math.abs(delta)<1e-8) {
            if (Math.abs(d)>half) {hi=-1;break;}
          } else {
            const a=(-half-d)/delta, b=(half-d)/delta;
            lo=Math.max(lo,Math.min(a,b)); hi=Math.min(hi,Math.max(a,b));
          }
        }
        if (lo<=hi) return (sensor.label??sensor.id)+' · '+m.id;
      }
    }
  }
  return null;
}
function localHeight(p,pose,frame,local) {
  return (p.z-pose.z-local.x*frame.forward.z-local.y*frame.left.z)/Math.max(.1,frame.up.z);
}

const passedEntry='观测时已越过该镜的清洗起点';
function approachPlan(vehicle,m,pose,routeYaw) {
  const {u,front}=face(m);
  const forward=Math.cos(routeYaw)*u.x+Math.sin(routeYaw)*u.y;
  if(Math.abs(forward)<.72)return '镜面长边与当前行驶方向夹角过大';
  const sign=Math.sign(forward), tangent={x:u.x*sign,y:u.y*sign,z:0};
  const heading=Math.atan2(tangent.y,tangent.x), angular=difference(pose.yaw,heading);
  if(Math.abs(angular)>.85)return '当前车头朝向与镜面作业方向夹角过大';
  const side=Math.sign(tangent.y*front.x-tangent.x*front.y);
  const mode=side>0?'left-low':'right-low';
  const relative=sub(pose,m), lateral=dot(relative,front);
  if(lateral<=vehicle.width/2)return '镜面作业侧至车体中心的横距不足';
  const shoulderX=vehicle.arm ? vehicle.arm.mountX+vehicle.arm.shoulderForward : 0;
  const enter=-m.width/2-shoulderX, exit=m.width/2-shoulderX;
  const start=dot(relative,tangent), runway=enter-start;
  // A mirror already passed or observed too late needs a new pass.
  if(runway<-.12)return passedEntry;
  let desired=lateral,minOffset=lateral,maxOffset=lateral,normalReach;
  if(vehicle.arm) {
    const dz=m.z-pose.z+Math.cos(m.tilt)*(vehicle.arm.brushDiameter/2-contactDeflection);
    const aim={panelTilt:m.tilt,centerZ:dz};
    const closed=armPose(vehicle,mode,0,aim), extended=armPose(vehicle,mode,vehicle.arm.strokeM,aim);
    // Admissible chassis offset must let the retracted tool clear the glass
    // by the pre-approach gap AND the extended tool reach working preload.
    const horizontalNormal=Math.sin(m.tilt), verticalNormal=Math.cos(m.tilt);
    if(horizontalNormal<1e-6)return '镜面姿态无法沿侧向建立清洗接触';
    const offsetForGap=(arm,gap)=>side*arm.brushCenter.y+
      (arm.brushRadius+gap-(pose.z+arm.brushCenter.z-m.z)*verticalNormal)/horizontalNormal;
    minOffset=offsetForGap(closed,vehicle.arm.servo.approachGapM);
    maxOffset=offsetForGap(extended,-contactDeflection);
    if(vehicle.arm.strokeM>ARM_DEFAULTS.strokeM)
      normalReach=offsetForGap(armPose(vehicle,mode,ARM_DEFAULTS.strokeM,aim),-contactDeflection);
    if(minOffset>maxOffset)return '预靠间距与伸臂可达范围没有交集';
    const reserve=Math.min(.055,(maxOffset-minOffset)*.15);
    const withdrawalReserve=Math.min(.20,(maxOffset-minOffset)*.30);
    desired=clamp(lateral,minOffset+withdrawalReserve,maxOffset-reserve);
  }
  minOffset=Math.max(minOffset,vehicle.transportWidth/2+m.height*Math.cos(m.tilt)/2+.15);
  if(minOffset>maxOffset)return '靠镜工位的车体至镜面横向净空不足';
  desired=clamp(desired,minOffset,maxOffset);
  const initialSlope=(Math.cos(pose.yaw)*front.x+Math.sin(pose.yaw)*front.y)/Math.cos(angular);
  return {tangent,front,heading,side,mode,desired,minOffset,maxOffset,normalReach,entry:enter,exit,start,runway:Math.max(.001,runway),
    initialSlope,initialLateral:lateral,position:start,stage:'approach',passes:0};
}

function pathAt(m,p,s) {
  // Keep the measured reference used for the checked trajectory. The true
  // mirror is still used independently by the brush and collision checks.
  m=p.estimate??m;
  const k=clamp((s-p.start)/p.runway,0,1), k2=k*k, k3=k2*k;
  const finalSlope=p.washSlope??0;
  const run=Math.max(0,s-p.entry),bend=p.washBend??0;
  let lateral,slope;
  if(s>=p.entry) {
    lateral=p.desired+finalSlope*run+.5*bend*run*run;
    slope=finalSlope+bend*run;
  } else if(p.smooth) {
    const {b,c,d,e}=p.smooth;
    lateral=p.initialLateral+k*(p.runway*p.initialSlope+k*(b+k*(c+k*(d+k*e))));
    slope=p.initialSlope+k*(2*b+k*(3*c+k*(4*d+k*5*e)))/p.runway;
  } else {
    lateral=p.initialLateral+(p.desired-p.initialLateral)*(3*k2-2*k3)
      +p.initialSlope*p.runway*(k3-2*k2+k)+finalSlope*p.runway*(k3-k2);
    slope=(p.desired-p.initialLateral)*(6*k-6*k2)/p.runway+
      p.initialSlope*(3*k2-4*k+1)+finalSlope*(3*k2-2*k);
  }
  return {x:m.x+p.tangent.x*s+p.front.x*lateral, y:m.y+p.tangent.y*s+p.front.y*lateral,
    yaw:Math.atan2(p.tangent.y+p.front.y*slope,p.tangent.x+p.front.x*slope),slope};
}

// Cover the chassis centre *axis*, from the rear to the front overhang, by
// the union of road segments eroded by the truck half-width. Sweeping that
// axis with the half-width disc contains the whole truck rectangle. Checking
// its middle alone would miss the outside front corner while steering.
function bodyInsideLane(pose,halfLength,limit,segments) {
  const ux=Math.cos(pose.yaw),uy=Math.sin(pose.yaw),intervals=[];
  function add(lo,hi) {
    if(lo<=hi && hi>=-halfLength && lo<=halfLength)intervals.push([lo,hi]);
  }
  for(const s of segments) {
    const sx=s.dx/s.len,sy=s.dy/s.len,px=pose.x-s.a.x,py=pose.y-s.a.y;
    const longitudinal=px*sx+py*sy,transverse=-px*sy+py*sx;
    if(Math.abs(transverse)>limit+halfLength || longitudinal< -halfLength-limit || longitudinal>s.len+halfLength+limit)continue;
    let lo=-halfLength,hi=halfLength;
    const clip=(x,dx,min,max)=>{
      if(Math.abs(dx)<1e-10) {if(x<min || x>max)hi=-Infinity;return;}
      const a=(min-x)/dx,b=(max-x)/dx;
      lo=Math.max(lo,Math.min(a,b));hi=Math.min(hi,Math.max(a,b));
    };
    // At the initial pose the rear overhang already occupies half a truck
    // length behind route[0]. Only this starting footprint is included.
    clip(longitudinal,ux*sx+uy*sy,s.station===0?-halfLength:0,s.len);
    clip(transverse,-ux*sy+uy*sx,-limit,limit);
    if(lo<=-halfLength && hi>=halfLength)return true;
    add(lo,hi);
    for(const endpoint of [s.a,{x:s.a.x+s.dx,y:s.a.y+s.dy}]) {
      const dx=endpoint.x-pose.x,dy=endpoint.y-pose.y;
      const along=dx*ux+dy*uy,across=dy*ux-dx*uy;
      if(Math.abs(across)>limit)continue;
      const reach=Math.sqrt(Math.max(0,limit*limit-across*across));
      add(along-reach,along+reach);
    }
  }
  let end=-halfLength;
  for(const [lo,hi] of intervals.sort((a,b)=>a[0]-b[0])) {
    if(lo>end+1e-8)break;
    end=Math.max(end,hi);
    if(end>=halfLength-1e-8)return true;
  }
  return false;
}

// A lower bound on separation: project each physical capsule onto the three
// mirror axes and subtract its radius from the largest separated interval.
// Taking the minimum over all components and nearby mirrors is conservative.
function transferClearance(vehicle,pose,mode,extension,aim,mirrors,checkGround) {
  const arm=armPose(vehicle,mode,extension,aim), frame=vehicleFrame(pose);
  // The wheel plane is the last measured terrain. Predict locally and
  // recheck at every new contact, without querying future terrain cells.
  const height=(x,y)=>pose.z-((x-pose.x)*frame.up.x+(y-pose.y)*frame.up.y)/Math.max(.1,frame.up.z);
  const parts=armCapsules(arm).map(([a,b,r])=>[localToWorld(a,pose,frame),localToWorld(b,pose,frame),r]);
  let clearance=Infinity;
  for(const [a,b,r] of parts) {
    if(checkGround) {
      for(const t of [0,.5,1]) {
        const z=height(a.x+(b.x-a.x)*t,a.y+(b.y-a.y)*t);
        if(!Number.isFinite(z))return -Infinity;
        clearance=Math.min(clearance,a.z+(b.z-a.z)*t-z-r);
      }
    }
    for(const m of mirrors) {
      const basis=face(m), start=sub(a,m), end=sub(b,m);
      let separated=-Infinity;
      for(const [axis,half] of [[basis.u,m.width/2],[basis.v,m.height/2],[basis.n,0]]) {
        const x=dot(start,axis), y=dot(end,axis);
        separated=Math.max(separated,Math.min(x,y)-half,-Math.max(x,y)-half);
      }
      clearance=Math.min(clearance,separated-r);
    }
  }
  if(arm.counterweight) {
    const box=arm.counterweight;
    const corners=counterweightCorners(box).map(p=>localToWorld(p,pose,frame));
    if(checkGround) {
      for(const p of [...corners,localToWorld(box.center,pose,frame)]) {
        const z=height(p.x,p.y);
        if(!Number.isFinite(z))return -Infinity;
        clearance=Math.min(clearance,p.z-z);
      }
    }
    for(const mirror of mirrors) {
      const {u,v,n}=face(mirror);
      let separated=-Infinity;
      for(const [axis,half] of [[u,mirror.width/2],[v,mirror.height/2],[n,0]]) {
        const projections=corners.map(p=>dot(sub(p,mirror),axis));
        separated=Math.max(separated,Math.min(...projections)-half,-Math.max(...projections)-half);
      }
      clearance=Math.min(clearance,separated);
    }
  }
  return clearance;
}

// A mirror-local, bounded, unique area accumulator. For every height sample,
// intersect the roller's bristle cylinder with the surface along that row.
class SurfaceCoverage {
  constructor(m) {
    this.cols=clamp(Math.ceil(m.width/.08),8,140);
    this.rows=clamp(Math.ceil(m.height/.12),6,80);
    this.bits=new Uint8Array(this.cols*this.rows); this.count=0; this.area=m.width*m.height;
    this.id=m.id; this.swaths=[];
  }
  paint(m,basis,start,end,r,maxNewCells=Infinity) {
    const a=sub(start,m), b=sub(end,m);
    const v0=dot(a,basis.v), v1=dot(b,basis.v);
    if(Math.abs(v1-v0)<.001)return;
    const u0=dot(a,basis.u), u1=dot(b,basis.u), n0=dot(a,basis.n), n1=dot(b,basis.n);
    let changed=false,limited=false;
    for(let row=0;row<this.rows;row++) {
      const v=m.height*((row+.5)/this.rows-.5), t=(v-v0)/(v1-v0);
      if(t<0||t>1)continue;
      const depth=n0+t*(n1-n0);
      // Work on the front surface. Overcompression and a free-running roller cannot clean.
      if(depth<Math.max(0,r-.08)||depth>r)continue;
      const halfWidth=Math.sqrt(Math.max(0,r*r-depth*depth));
      const u=u0+t*(u1-u0);
      const lo=Math.max(0,Math.ceil(((u-halfWidth)/m.width+.5)*this.cols-.5));
      const hi=Math.min(this.cols-1,Math.floor(((u+halfWidth)/m.width+.5)*this.cols-.5));
      for(let i=lo;i<=hi;i++) {
        const index=row*this.cols+i;
        if(!this.bits[index]) {
          if(maxNewCells>0){this.bits[index]=1;this.count++;changed=true;maxNewCells--;}
          else limited=true;
        }
      }
    }
    if(changed)this.swaths=null;
    return limited;
  }
  strips() {
    if(this.swaths)return this.swaths;
    const strips=[], previous=new Map();
    for(let row=0;row<this.rows;row++) {
      const carry=new Map();
      for(let i=0;i<this.cols;) {
        if(!this.bits[row*this.cols+i]){i++;continue;}
        const start=i;
        while(i<this.cols&&this.bits[row*this.cols+i])i++;
        const key=start+'-'+i;
        const rect=previous.get(key)??{mirrorId:this.id,u0:start/this.cols,u1:i/this.cols,v0:row/this.rows};
        if(!previous.has(key))strips.push(rect);
        rect.v1=(row+1)/this.rows;
        carry.set(key,rect);
      }
      previous.clear(); for(const [key,r] of carry)previous.set(key,r);
    }
    return this.swaths=strips;
  }
  get fraction(){return this.count/this.bits.length;}
}

export class CleaningTrial {
  constructor(scene,selection=[],{meters=0,pose,armMode='stowed',armExtensionM=0,observer,signals,replay,forceReceiver,trafficReceiver,receiver=receiveMirrors}={}) {
    this.enabled=new Set(selection);
    const models=resolveModels(scene.models);
    this.models=Object.freeze(Object.fromEntries([...this.enabled].map(id=>[id,models[id]])));
    this.useRtk=this.models.navigation?.model==='multipath';
    this.useCorners=['lidar','mmwave'].includes(this.models.nextMirror?.model);
    this.signals=signals;
    this.feedback=resolveFeedback(scene.feedback);
    this.replay=replay;
    this.forceReceiver=forceReceiver;
    this.mission=scene.mission?.mode==='find' && ['navigation','nextMirror','currentMirror','telescope'].every(id=>this.enabled.has(id))?
      new LaneMission(scene):null;
    this.receiver=receiver;
    this.trafficReceiver=trafficReceiver;
    this.lighting=resolveLighting(scene.lighting);
    // Only task metadata can cross into a decoded observation, never map coordinates or angles.
    this.assignments=new Map(scene.mirrors.map(({id,road,roadId,road_id,site_id,workSection})=>
      [id,{road,roadId,road_id,site_id,workSection}]));
    this.elapsedS=0;
    this.pass=1;
    this.priorAreaM2=0;
    this.priorWashes=0;
    this.bowMarginM=(this.models.bow?.marginMm??0)/1000;
    this.routeEnd=routeLength(scene.route);
    const gate=scene.road?.continueAtM;
    this.nextScene=!this.mission && gate>meters && gate<this.routeEnd?scene:null;
    this.scene=this.nextScene?{...scene,mirrors:scene.mirrors.filter(m=>m.stationM<gate)}:scene;
    this.workMirrorIds=new Set(this.scene.mirrors.map(m=>m.id));
    this.service=this.enabled.has('service')?new ServiceController(scene,this.models.service):null;
    for(const id of this.enabled)if(!INTERACTIONS.some(s=>s.id===id))throw new RangeError('未知交互项 '+id);
    this.end=this.nextScene?gate:this.routeEnd;
    this.finishAtExit=!!scene.road?.finishAtExit || !!scene.continuousMission && this.enabled.has('navigation');
    this.needsNearbyMirrors=this.useRtk||['nextMirror','currentMirror','bow'].some(id=>this.enabled.has(id));
    this.observation=this.enabled.has('nextMirror')||this.enabled.has('currentMirror')?
      (observer??new MirrorObservation(scene.sensors)):null;
    this.counts=Object.fromEntries([...this.enabled].map(id=>[id,0]));
    this.routeSegments=[];
    let station=0;
    for(let i=1;i<scene.route.length;i++) {
      const a=scene.route[i-1], b=scene.route[i];
      const dx=b.x-a.x,dy=b.y-a.y,len=Math.hypot(dx,dy);
      if(len)this.routeSegments.push({a,dx,dy,len,station});
      station+=len;
    }
    this.startPass(meters,pose,armMode,armExtensionM);
  }

  startPass(meters=0,pose,armMode='stowed',armExtensionM=0) {
    const scene=this.scene;
    this.traffic=null;
    this.trafficSimulation=(scene.traffic?.workers && this.models.pedestrian || scene.traffic?.manualTruck && this.models.meeting)?
      new TrafficSimulation(scene,this.models,this.trafficReceiver,this.pass):null;
    this.meters=clamp(meters,0,this.end);
    this.pose={...routePose(scene.route,this.meters),...pose};
    this.cornerEcho=null;
    this.cornerLock=null;
    this.rtk=null;
    this.confirmations=new Map();
    this.approachRejections=new Map();this.rejectionRows=null;
    this.armMode=armMode; this.armExtensionM=clamp(armExtensionM,0,scene.vehicle.arm?.strokeM??0);
    this.armControl=null; this.completed=new Set(); this.completedArea=0; this.surfaces=new Map(); this.active=[];
    this.steering=this.enabled.has('navigation')||this.enabled.has('nextMirror')?new RollingSteering(scene.vehicle):null;
    this.speed=0; this.phase='待命'; this.waiting=[]; this.done=false; this.roughness=null;
    this.target=null; this.plan=null; this.current=null; this.bowHit=null; this.gap=null; this.angle=null;
    this.slide={position:this.armExtensionM,velocity:0};
    this.slew={position:armMode==='stowed'?0:Math.PI/2,velocity:0};
    this.slewInertiaKgM2=null;
    this.armTargetExtensionM=this.armExtensionM;this.contactHeldS=0;this.contactReady=false;
    this.armMotionPhase='收纳';this.standoffReached=false;
    this.feedExtension=null; this.previousId=null; this.lost=0; this.lastSurface=null;
    this.transfer=null;this.transferCount=0;
    this.measuredGapM=null;this.workReading=null;this.measuredStandoffM=null;
    this.observed=[];this.obstacles=[];this.memory=new Map();
    this.finished=new Set();this.estimatedSurfaces=new Map();this.estimatedArea=0;
    this.instruments=new VehicleSensors(this.feedback,this.replay);
    this.commands=[];this.previousFix=null;
    this.sensors=null;this.camera=null;this.forceN=null;
    this.dispatchedIds=scene.continuousMission && this.mission?new Set():null;
    if(this.mission)this.dispatchLane();
    else if(this.enabled.has('navigation'))this.service?.prepare(this);
  }

  dispatchLane() {
    const lane=this.mission.select(this.meters);
    this.workMirrorIds=new Set(lane?.ids??[]);
    this.waiting=[];this.done=!lane;
    if(!lane){this.phase=this.mission.reason;return;}
    if(this.dispatchedIds)for(const id of lane.ids)this.dispatchedIds.add(id);
    this.end=lane.toM;this.finishAtExit=!!this.scene.continuousMission && lane.toM===this.routeEnd;
    this.phase='前往'+lane.label;
    this.service?.prepare(this);
  }

  get estimate() {
    return this.sensors?.pose;
  }

  readInstruments(local,mask) {
    const on=this.enabled;
    this.forceN=null;this.camera=null;this.measuredStandoffM=null;
    if(on.has('ground'))this.pose=terrainPose(this.scene,this.pose);
    this.active=local.filter(m=>(m.x-this.pose.x)**2+(m.y-this.pose.y)**2<=2500);
    const valid=!this.useRtk || this.sampleNavigation(this.active);
    const sensors=this.sensors=this.instruments.sample({timeS:this.elapsedS,pose:this.pose,speedMps:this.speed,
      rtk:this.rtk,slide:this.slide,slew:this.slew,armControl:this.armControl,steering:this.steering?.snapshot(),
      navigation:on.has('navigation')||on.has('nextMirror'),armEnabled:on.has('telescope')});
    // A delayed reading belongs to the integration interval that produced
    // it, not to the latest command. Consume each wheel increment only once.
    if(sensors.usable) {
      const stamp=this.elapsedS-sensors.ageMs/1000;
      const from=this.previousFix;
      this.previousFix=sensors.pose;
      let ds=0,travel=0;
      while(this.commands.length && this.commands[0].timeS<stamp-1e-8) {
        const cmd=this.commands.shift();
        travel+=cmd.travel;
        if(cmd.plan===this.plan)ds+=cmd.ds;
      }
      if(sensors.wheelDistanceM<=0 && travel>.005) {
        sensors.usable=false;sensors.reason='轮速未确认行驶，等待检查';
      } else if(ds && this.plan && from) {
        const along=dot(sub(sensors.pose,from),this.plan.tangent);
        const correction=along-ds;
        if(Math.abs(correction)>.003)this.plan.position+=clamp(correction,-ds,0);
      }
    } else {
      this.commands.length=0;this.previousFix=null;
    }
    const fault=on.has('bow')&&this.feedback.bowOffline?'双弓信号中断':
      on.has('ground')&&this.feedback.groundOffline?'轮位高程信号中断':null;
    if(fault){sensors.usable=false;sensors.reason=fault;}
    if(!sensors.usable) {
      if(valid){this.phase='等待传感器恢复';this.waiting=[sensors.reason];}
      this.speed=0;this.contactReady=false;this.contactHeldS=0;this.confirmations.clear();
      this.current=null;this.workReading=null;this.cornerEcho=null;this.measuredGapM=null;
      this.signals?.gap(this.elapsedS,this.pass,sensors,this.service);
      return false;
    }
    this.probes=on.has('bow')?this.scene.sensors.filter((_,i)=>mask&(1<<i)):[];
    this.bowHit=this.probes.length?bowStop(this.active,this.probes,vehicleFrame(this.pose),this.pose,this.scene.vehicle,this.bowMarginM):null;
    sensors.obstacle=!!this.bowHit;
    return true;
  }

  station(pose=this.pose,reference=this.meters) {
    let best=Infinity, at=reference;
    // Search adjacent stretches only. At a crossing the current pass keeps its station.
    for(const s of this.routeSegments) {
      if(s.station>reference+20||s.station+s.len<reference-20)continue;
      const p=pose, t=clamp(((p.x-s.a.x)*s.dx+(p.y-s.a.y)*s.dy)/(s.len*s.len),0,1);
      const distance=(p.x-s.a.x-s.dx*t)**2+(p.y-s.a.y-s.dy*t)**2;
      const station=s.station+t*s.len;
      // Keep station projection local to one control tick. Never switch onto a
      // nearby return leg of a bend, even when the two segments overlap.
      if(this.scene.road?.finishAtExit && Math.abs(station-reference)>2)continue;
      if(distance<best||distance===best&&Math.abs(station-reference)<Math.abs(at-reference)) {
        best=distance;at=station;
      }
    }
    return at;
  }

  sectionAt(meters=this.meters) {
    return this.scene.road?.workSections?.findLast(s=>s.fromM<=meters)??null;
  }

  inWorkSection(m,section) {
    if(!section)return true;
    if(section.kind==='transit' || m.workSection && m.workSection!==section.id)return false;
    if(section.kind==='wash' && Number.isFinite(m.stationM))return this.sectionAt(m.stationM)?.id===section.id;
    return true;
  }

  canApproach(m,p) {
    const vehicle=this.scene.vehicle, radius=vehicle.drive.minTurnRadiusM??6;
    const change=p.desired-p.initialLateral;
    if(Math.abs(change)>Math.max(.4,p.runway*.55))return '剩余进镜距离不足以调整至作业横距';
    // |h''| bounds curvature |h''|/(1+h'²)^(3/2) over this cubic.
    // h'' is linear so its maximum absolute value occurs at an endpoint.
    const first=6*change/(p.runway*p.runway)-(4*p.initialSlope+2*(p.washSlope??0))/p.runway;
    const last=-6*change/(p.runway*p.runway)+(2*p.initialSlope+4*(p.washSlope??0))/p.runway;
    if(Math.max(p.smooth?.peak??Math.max(Math.abs(first),Math.abs(last)),Math.abs(p.washBend??0))>1/radius)
      return '靠镜弯道过急，车辆最小转弯半径为 '+radius+' m';
    const background=this.obstacles;
    if(background.length) {
      const samples=Math.max(1,Math.ceil((p.exit-p.start)/.28));
      for(let i=0;i<=samples;i++) {
        const hit=routeObstruction(vehicle,pathAt(m,p,p.start+(p.exit-p.start)*i/samples),background);
        if(hit)return '靠镜通道与背景镜 '+hit.id+' 净空不足';
      }
    }
    // The open yard can admit off-strip manoeuvres. Never use that
    // exception to justify an extra move towards a panel.
    if(this.scene.provenance?.kind==='template' && !p.preferLane)return null;
    const corridor=this.scene.road?.width;
    if(!Number.isFinite(corridor))return '缺少已测作业通道宽度';
    // Use only the selected mapped corridor on field imports. The open yard
    // template explicitly admits off-centre manoeuvres over synthetic terrain.
    const limit=(corridor-vehicle.transportWidth)/2;
    if(limit<0)return '车辆通行外宽超过作业通道';
    const nearby=this.routeSegments.filter(s=>s.station<=this.meters+60 && s.station+s.len>=this.meters-20);
    const samples=Math.max(1,Math.ceil((p.exit-p.start)/.25));
    // Reject a work strip that does not fit before testing every approach pose.
    for(const s of [p.entry,p.exit]) {
      if(!bodyInsideLane(pathAt(m,p,s),vehicle.length/2,limit,nearby))return '靠镜路径超出已知作业通道';
    }
    for(let i=0;i<=samples;i++) {
      if(!bodyInsideLane(pathAt(m,p,p.start+(p.exit-p.start)*i/samples),vehicle.length/2,limit,nearby))
        return '靠镜路径超出已知作业通道';
    }
    return null;
  }

  // A short gap between faces leaves little room to change lateral offset.
  // Shape the *wash* path as well as the run-in. The lateral and wrist loops
  // track the plane of the glass while the truck follows the ring.
  ringApproach(m,p,section) {
    const tower=this.scene.fieldContext?.tower;
    if(!tower || Math.cos(m.azimuth)*(tower.x-m.x)+Math.sin(m.azimuth)*(tower.y-m.y)<=0 || !Number.isFinite(m.stationM) || !this.scene.vehicle.arm ||
      !this.enabled.has('armParallel') || !this.enabled.has('brushParallel'))return;
    const radius=q=>Math.hypot(q.x-tower.x,q.y-tower.y);
    const r=radius(m);
    if(r-p.maxOffset<10*m.width)return;
    const roadRadius=radius(routePose(this.scene.route,m.stationM));
    // A tower-facing panel is outside the truck's ring. Prefer the near
    // edge of the lane, leaving space for chassis overhang and curvature.
    const laneMargin=Math.max(0,(this.scene.road.width-this.scene.vehicle.transportWidth)/2-.06);
    const neighbours=this.observed.filter(other=>this.workMirrorIds.has(other.id) && this.inWorkSection(other,section));
    const outer=Math.max(r,...neighbours.map(radius));
    const base=clamp(outer-(p.maxOffset+p.minOffset)/2,roadRadius-laneMargin,roadRadius+laneMargin);
    const nominal=base+(roadRadius+laneMargin-base)*this.models.nextMirror.approachPct/100;
    // Estimate a shared radial band from assigned faces in the active 50 m.
    // Reserve 2 cm near full stroke and 15 cm near the retracted position.
    // Ease the bound for distant faces by up to 4 mm/m, rounding the peak
    // over one face width so a limiting mirror doesn't cause a steering kink.
    const preferredRadius=delta=>{
      let lo=-Infinity,hi=Infinity;
      for(const other of this.observed) {
        if(!this.workMirrorIds.has(other.id) || Math.cos(other.azimuth)*(tower.x-other.x)+Math.sin(other.azimuth)*(tower.y-other.y)<=0 ||
          !Number.isFinite(other.stationM) || !this.inWorkSection(other,section))continue;
        const drift=.004*(Math.hypot(other.stationM-m.stationM-delta,m.width)-m.width);
        lo=Math.max(lo,radius(other)-p.maxOffset+.020-drift);
        hi=Math.min(hi,radius(other)-p.minOffset-.15+drift);
      }
      return lo<=hi?clamp(nominal,lo,hi):nominal;
    };
    const target=preferredRadius(0);
    // Spread the lateral correction over both run-in and washing distance.
    // Very short gaps alone may not admit the required steering curvature.
    const startRadius=r-p.initialLateral+.5*p.start*p.start/roadRadius;
    const preferred=clamp((preferredRadius(m.width)-startRadius)/(p.runway+m.width),-.006,.006);
    if(target<10*m.width)return;
    // Local second-order approximation of the ring in mirror coordinates.
    // Check the exact extrema of this quadratic over the entire brush pass.
    const bend=1/target;
    // A short lead-in may fit only if steering continues through the wash.
    // Try nearby exit headings within the same swept-body and stroke checks.
    for(const drift of new Set([preferred,0,-.004,.004,-.008,.008,-.012,.012,-.016,.016])) {
      const washSlope=bend*p.entry-drift, exit=p.exit+Math.abs(washSlope)*p.maxOffset;
      const wanted=r-target+.5*bend*p.entry*p.entry+drift*m.width;
      const offset=ds=>washSlope*ds+.5*bend*ds*ds;
      const min=p.minOffset-offset(clamp(-washSlope/bend,0,exit-p.entry));
      const max=p.maxOffset-Math.max(0,offset(exit-p.entry));
      if(min>max)continue;
      // Invert the cubic's endpoint curvature bounds before the costly
      // swept-lane check. There is no feasible start outside this interval.
      const run=p.runway, room=run*run/(6*(this.scene.vehicle.drive.minTurnRadiusM??6));
      const a=p.initialLateral+run*(2*p.initialSlope+washSlope)/3;
      const b=p.initialLateral+run*(p.initialSlope+2*washSlope)/3;
      const lo=Math.max(min,a-room,b-room),hi=Math.min(max,a+room,b+room);
      if(lo>hi)continue;
      const center=clamp(wanted,lo,hi);
      const candidates=new Set([center]);
      for(let mm=5;mm<=150;mm+=5) {
        candidates.add(clamp(center-mm/1000,lo,hi));
        candidates.add(clamp(center+mm/1000,lo,hi));
      }
      for(const desired of candidates) {
        const plan={...p,desired,washSlope,washBend:bend,exit};
        const end=this.station(pathAt(m,plan,exit),this.meters+exit-p.start);
        if(this.sectionAt(end)?.id===section.id && !this.canApproach(m,plan))return plan;
      }
    }
  }

  planApproach(m,heading,pose=this.estimate) {
    const result=this.rawApproach(m,heading,pose);
    if(!result.plan || !this.steering)return result;
    const wheels=this.sensors?.steering;
    const initialK=wheels?Math.tan(wheels.frontRad)/this.steering.arm:0;
    const smooth=smoothRunIn(result.plan,initialK);
    if(!smooth)return result;
    // Keep the original, already checked strip if smoothing would exceed
    // steering reach, lane width or obstacle clearance on a short approach.
    const plan={...result.plan,smooth};
    return this.canApproach(m,plan)?result:{plan};
  }

  rawApproach(m,heading,pose) {
    const p=approachPlan(this.scene.vehicle,m,pose,heading);
    if(typeof p==='string')return {reason:p,rank:p===passedEntry?1:2};
    if(this.scene.provenance?.kind!=='template' && Number.isFinite(this.scene.road?.width)) {
      if(this.scene.road.width<this.scene.vehicle.transportWidth)return {reason:'车辆通行外宽超过作业通道',rank:4};
      let roadDistance=Infinity;
      for(const s of this.routeSegments) {
        const dx=m.x-s.a.x,dy=m.y-s.a.y,t=clamp((dx*s.dx+dy*s.dy)/(s.len*s.len),0,1);
        roadDistance=Math.min(roadDistance,Math.hypot(dx-t*s.dx,dy-t*s.dy));
      }
      // When the roller crosses the face centre, the corresponding point on
      // the chassis axis must be inside the eroded lane. The triangle
      // inequality gives a necessary stand-off regardless of approach shape.
      const needed=roadDistance-(this.scene.road.width-this.scene.vehicle.transportWidth)/2;
      if(needed>p.maxOffset+.001)return {rank:4,reason:'通道内作业横距至少 '+needed.toFixed(3)+
        ' m，全伸压刷上限 '+p.maxOffset.toFixed(3)+' m，尚差 '+(needed-p.maxOffset).toFixed(3)+' m'};
    }
    const section=this.sectionAt();
    if(section?.kind==='wash') {
      if(p.side!==(section.mirrorSide==='left'?1:-1))return {reason:'镜面位于本段作业侧以外',rank:2};
      const end=this.station(pathAt(m,p,p.exit),this.meters+p.exit-p.start);
      if(this.sectionAt(end)?.id!==section.id)return {reason:'清洗末端越过本作业段',rank:3};
      // Use extended travel as reserve. Moving the whole strip to the
      // midpoint of a longer slider can strand the next, closer panel.
      const standard=p.normalReach>p.minOffset && this.ringApproach(m,{...p,maxOffset:p.normalReach},section);
      const plan=standard || this.ringApproach(m,p,section);
      if(plan)return {plan};
    }
    // Approach the observed plane with the chassis before spending
    // telescopic travel. Preserve withdrawal room at the folded tool.
    if(this.scene.vehicle.arm && p.desired>p.minOffset) {
      const near=p.minOffset+Math.min(.20,(p.maxOffset-p.minOffset)*.30);
      // Determine the feasible reference independently of the preference.
      // Changing the percentage must not move the feasibility grid.
      const fraction=this.models.nextMirror.approachPct/100;
      for(let step=8;fraction>0 && near<p.desired && step>0;step--) {
        const move=(p.desired-near)*step/8;
        const plan={...p,preferLane:true,desired:p.desired-move};
        if(this.canApproach(m,plan))continue;
        if(fraction===1)return {plan};
        // In-between paths can hit an obstacle even if the endpoints fit.
        plan.desired=p.desired-move*fraction;
        if(!this.canApproach(m,plan))return {plan};
      }
    }
    const reason=this.canApproach(m,p);
    if(!reason)return {plan:p};
    if(this.scene.provenance?.kind==='template' || !Number.isFinite(this.scene.road?.width))return {reason,rank:3};
    // The withdrawal reserve is preferred for a carried transfer. A stationary
    // wash can use every stand-off between the real precontact and contact
    // end stops. Try the exact limits as well as the interior of that interval.
    const n=Math.max(1,Math.ceil((p.maxOffset-p.minOffset)/.025));
    const offsets=Array.from({length:n+1},(_,i)=>p.minOffset+(p.maxOffset-p.minOffset)*i/n)
      .sort((a,b)=>Math.abs(a-p.desired)-Math.abs(b-p.desired));
    for(const desired of offsets) {
      const next={...p,desired};
      if(!this.canApproach(m,next))return {plan:next};
    }
    // A long chassis can fit a curved lane with a small heading correction
    // while the wrist and telescope keep the tool parallel to the glass.
    // Check the entire swept approach and wash, with the same reach limits.
    if(this.sectionAt()?.kind==='wash' && this.enabled.has('armParallel') && this.enabled.has('brushParallel')) {
      for(const washSlope of [-.002,-.003,-.004,-.005]) {
        const desired=p.maxOffset;
        const next={...p,washSlope,desired,exit:p.exit+Math.abs(washSlope)*p.maxOffset};
        if(desired+(next.exit-next.entry)*washSlope<p.minOffset)continue;
        if(!this.canApproach(m,next))return {plan:next};
      }
    }
    return {reason,rank:3};
  }

  // Sample from the physical antenna. Never write a position fix into pose:
  // all collision, coverage and lever-arm calculations stay in truth space.
  sampleNavigation(near) {
    const cfg=this.models.navigation,prev=this.rtk;
    // The synthetic constellation is fixed. During a long parked refill
    // retain the deterministic ray solution only while all inputs match.
    const parked=this.service?.phase==='charging'||this.service?.phase==='filling';
    const key=parked?JSON.stringify([this.pose,near.map(m=>[m.id,m.x,m.y,m.z,m.azimuth,m.tilt,m.width,m.height])]):null;
    const obs=this.feedback.rtkLost?{usable:false,visible:0,echoes:0,reason:'接收机失锁'}:
      parked && key===this.stationaryRtk?.key?this.stationaryRtk.obs:observeRtk(this.pose,near,cfg);
    this.stationaryRtk=parked?{key,obs}:null;
    const {usable,visible}=obs;
    const dx=usable?obs.dx:null,dy=usable?obs.dy:null;
    const errorM=usable?Math.hypot(dx,dy):null;
    const slow=visible<cfg.minSat;
    this.rtk={...obs,dx,dy,errorM,
      observedX:usable?this.pose.x+dx:null,observedY:usable?this.pose.y+dy:null,
      peakErrorM:usable?Math.max(prev?.peakErrorM??0,errorM):prev?.peakErrorM??null,
      epochs:(prev?.epochs??0)+1,echoEpochs:(prev?.echoEpochs??0)+Number(obs.echoes>0),
      speedScale:!usable?0:slow?cfg.slowPct/100:1,
      mode:!usable?'定位不可用 · 停车':slow?'可用星不足 · 降速':'定位可用'};
    if(!usable) {
      this.phase='等待定位恢复';this.speed=0;
      this.contactReady=false;this.contactHeldS=0;
      this.confirmations.clear();this.current=null;this.workReading=null;this.cornerEcho=null;this.measuredGapM=null;
      this.waiting=['RTK · '+obs.reason+'，已停车。请检查天线位置与卫星截止仰角。'];
    }
    return usable;
  }

  confirmedMirrors(visible) {
    const cfg=this.models.nextMirror;
    if(cfg?.model!=='confirmed')return visible;
    const streaks=new Map();
    const confirmed=visible.filter(m=>{
      if(Math.hypot(m.x-this.estimate.x,m.y-this.estimate.y)>cfg.rangeM)return false;
      const count=(this.confirmations.get(m.id)??0)+1;
      streaks.set(m.id,count);
      return count>=cfg.frames;
    });
    this.confirmations=streaks;
    return confirmed;
  }

  acquire(visible,routeYaw) {
    // Direct consumers can hand in a reading before the first drive tick.
    if(!this.sensors)this.readInstruments([],0);
    if(!this.sensors.usable)return;
    let best=Infinity, reason=null, retryBefore=Infinity;
    // Assigned mirrors may be visible across the boundary into the next
    // work section. Route station, measured along the configured direction
    // of travel, unlocks their acquisition. Observations remain unfiltered.
    const section=this.sectionAt();
    for(const m of visible) {
      if(!this.workMirrorIds.has(m.id))continue;
      if(this.finished.has(m.id))continue;
      if(!this.inWorkSection(m,section))continue;
      const {plan,reason:rejected,rank}=this.planApproach(m,routeYaw);
      if(rejected){
        // A later observation from beyond the mirror does not explain why an earlier approach failed.
        // Prefer the actual swept-path check over a later geometric entry condition for this same mirror.
        const previous=this.approachRejections.get(m.id);
        if(!previous||rank>previous.rank){
          this.approachRejections.set(m.id,{id:m.id,reason:rejected,meters:this.meters,rank});this.rejectionRows=null;
        }
        if(rank>=3)reason=rejected;
        // Give an earlier observed panel another approach before committing
        // to a farther one. A proven reach deficit cannot improve by waiting.
        if(rank===3 && Number.isFinite(m.stationM) && m.stationM-this.meters>m.width/2+3)
          retryBefore=Math.min(retryBefore,m.stationM);
        continue;
      }
      if(this.approachRejections.delete(m.id))this.rejectionRows=null;
      const distance=m.stationM??Math.hypot(this.estimate.x-m.x,this.estimate.y-m.y);
      if(distance>=best)continue;
      plan.estimate=m;
      this.target=m.id;this.plan=plan;best=distance;
    }
    if(best>retryBefore && this.enabled.has('navigation')) {
      this.plan=null;this.target=null;
    }
    if(this.plan)this.lost=0;
    // A rejected candidate does not stop a moving search. Keep it in
    // approachRejections for the end-of-pass report, not the live stop banner.
    else if(reason && !this.enabled.has('navigation'))this.waiting.push(reason);
  }

  transferPose(t,m,plan,s) {
    const chassis=pathAt(m,plan,s);
    const station=this.station(chassis,clamp(t.startStation+s-plan.start,0,this.end));
    let pose={...this.estimate,...chassis,z:routePose(this.scene.route,station).z};
    if(this.enabled.has('ground')) {
      const {up}=vehicleFrame(this.estimate);
      pose.z=this.estimate.z-((pose.x-this.estimate.x)*up.x+(pose.y-this.estimate.y)*up.y)/Math.max(.1,up.z);
    }
    return pose;
  }

  alignmentTarget(m,pose,aim) {
    const frame=vehicleFrame(pose), n=face(m).n, v=this.scene.vehicle,a=v.arm;
    const side=this.armMode.startsWith('left')?1:-1;
    let toTilt=aim.panelTilt,toYaw=aim.headYaw;
    if(this.enabled.has('brushParallel')) {
      const nx=dot(n,frame.forward),ny=dot(n,frame.left),nz=dot(n,frame.up);
      toTilt=clamp(Math.atan2(Math.hypot(nx,ny),nz)+(this.models.brushParallel.tiltDeg??0)*Math.PI/180,.01,Math.PI/2);
      toYaw=clamp(difference(Math.atan2(ny,nx),-side*Math.PI/2)+(this.models.brushParallel.yawDeg??0)*Math.PI/180,-35*Math.PI/180,35*Math.PI/180);
    }
    const destination=offset(m,n,a.brushDiameter/2-contactDeflection);
    const prior=armPose(v,this.armMode,0,aim);
    const centerZ=localHeight(destination,pose,frame,prior.brushCenter);
    const goal={deployment:1,panelTilt:toTilt,headYaw:toYaw,centerZ};
    return {...goal,boomPitch:armPose(v,this.armMode,0,goal).pitch};
  }

  alignmentStep(current,goal,dt) {
    return {...goal,panelTilt:advance(current.panelTilt,goal.panelTilt,.7*dt),
      headYaw:advance(current.headYaw,goal.headYaw,.7*dt),
      boomPitch:advance(current.boomPitch,goal.boomPitch,.18*dt)};
  }

  carriedClear(pose,aim,margin) {
    const ground=this.enabled.has('ground');
    return (!ground || pose.roughnessM!=null) &&
      transferClearance(this.scene.vehicle,pose,this.armMode,0,aim,this.observed,ground)>=margin;
  }

  transferStop(t,m,plan) {
    const margin=t.minClearanceM+.025;
    // Prefer the start of the wash pass. If the tool held in the last working
    // attitude cannot enter it, park short of the leading edge to reorient.
    for(const setback of [0,.50,1,1.50]) {
      const stop=plan.entry-setback;
      if(stop<=plan.start)continue;
      const n=Math.ceil((stop-plan.start)/.18);
      let clear=true;
      for(let i=0;i<=n&&clear;i++)
        clear=this.carriedClear(this.transferPose(t,m,plan,plan.start+(stop-plan.start)*i/n),t.aim,margin);
      if(!clear)continue;
      const pose=this.transferPose(t,m,plan,stop), goal=this.alignmentTarget(m,pose,t.aim);
      if(!this.enabled.has('brushParallel')) {
        const arm=armPose(this.scene.vehicle,this.armMode,0,goal);
        const normal=sub(localToWorld(arm.inward,pose,vehicleFrame(pose)),pose);
        if(dot(normal,face(m).n)<Math.cos(.025))continue;
      }
      const duration=Math.max(Math.abs(t.aim.panelTilt-goal.panelTilt)/.7,
        Math.abs(t.aim.headYaw-goal.headYaw)/.7,Math.abs(t.aim.boomPitch-goal.boomPitch)/.18);
      const turns=Math.max(1,Math.ceil(duration/.04));
      for(let i=1;i<=turns&&clear;i++)
        clear=this.carriedClear(pose,this.alignmentStep(t.aim,goal,duration*i/turns),margin);
      const steps=Math.ceil(setback/.12);
      for(let i=1;i<=steps&&clear;i++)
        clear=this.carriedClear(this.transferPose(t,m,plan,stop+setback*i/steps),goal,margin);
      if(clear)return stop;
    }
    return null;
  }

  finishTransfer() {
    const control=this.armControl;
    // Seed surface tracking from the physical tool height after the final
    // zero-stroke pose, so releasing the shoulder lock introduces no jump.
    const arm=armPose(this.scene.vehicle,this.armMode,0,control);
    this.armControl={panelTilt:control.panelTilt,headYaw:control.headYaw,centerZ:arm.brushCenter.z,deployment:1};
    this.transfer=null;this.transferCount++;this.plan.stage='wash';this.speed=0;
  }

  transferRoadPosition(m) {
    const {road,vehicle}=this.scene;
    const reference=m.road??m.roadId??m.road_id;
    if(reference!=null && reference!==road?.id && reference!==road?.key)return null;
    if(m.site_id!=null && road?.siteId!=null && m.site_id!==road.siteId)return null;
    // Keep projections local. Parallel/reversing route branches must be
    // distinguishable before treating a visually close mirror as a neighbour.
    const projections=[];
    for(const s of this.routeSegments) {
      if(s.station>this.meters+50 || s.station+s.len<this.meters-50)continue;
      const along=((m.x-s.a.x)*s.dx+(m.y-s.a.y)*s.dy)/s.len;
      const at=clamp(along,0,s.len),ex=m.x-s.a.x-at*s.dx/s.len,ey=m.y-s.a.y-at*s.dy/s.len;
      const station=s.station+at;
      if(Number.isFinite(m.stationM) && Math.abs(station-m.stationM)>1)continue;
      projections.push({station,distance:Math.hypot(ex,ey),side:Math.sign(s.dx*ey-s.dy*ex)});
    }
    projections.sort((a,b)=>a.distance-b.distance);
    const first=projections[0],arm=vehicle.arm;
    const reach=(this.scene.road?.width??vehicle.transportWidth)/2+arm.pinLength+arm.strokeM+arm.headLength/2;
    if(!first || !first.side || first.distance>reach || projections.some(p=>
      Math.abs(p.station-first.station)>2 && p.distance<first.distance+.50))return null;
    const station=Number.isFinite(m.stationM)?m.stationM:first.station;
    const segment=this.sectionAt(station);
    if(segment && (!this.inWorkSection(m,segment) ||
      (segment.mirrorSide==='left'?1:-1)!==first.side))return null;
    return {station,side:first.side,section:m.workSection??segment?.id??null};
  }

  startTransfer(m,visible,routeTarget) {
    if(this.sensors.slew.position!==Math.PI/2 || !this.armControl)return false;
    const v=this.scene.vehicle,g=v.arm.servo;
    const source=this.transferRoadPosition(m);
    if(!source || source.side!==this.plan.side)return false;
    // The immediate mapped neighbour must itself be observed. Never skip an
    // unseen mirror and transfer to a farther observation in the same aisle.
    const neighbours=this.observed.filter(row=>row.id!==m.id && this.workMirrorIds.has(row.id)).map(row=>({row,p:this.transferRoadPosition(row)}))
      .filter(({p})=>p && p.station>source.station+.01)
      .sort((a,b)=>a.p.station-b.p.station);
    const next=neighbours[0]?.row;
    if(!next || this.finished.has(next.id) || !visible.some(row=>row.id===next.id) ||
      neighbours[0].p.section!==source.section || neighbours[0].p.side!==source.side ||
      neighbours[1] && neighbours[1].p.station-neighbours[0].p.station<.50 ||
      neighbours[0].p.station-source.station>g.transferMaxSpacingM ||
      Math.hypot(next.x-m.x,next.y-m.y)>g.transferMaxSpacingM)return false;
    const observed=visible.find(row=>row.id===next.id);
    const {plan}=this.planApproach(observed,routeTarget?.yaw??this.estimate.yaw);
    if(!plan || plan.side!==this.plan.side || plan.runway<.2)return false;
    plan.estimate=observed;
    const arm=armPose(v,this.armMode,this.sensors.slide.position,this.armControl);
    const t={fromId:m.id,toId:next.id,stage:'withdraw',aim:{...this.armControl,boomPitch:arm.pitch},
      heldBoomPitchRad:arm.pitch,heldBoomYawRad:arm.yaw,holdExtensionM:0,
      startStation:this.meters,clearanceM:null,minClearanceM:g.transferClearanceM};
    // The cleaned face is the intentional initial contact. Other glass and
    // ground must stay clear through the complete parked withdrawal sweep.
    const otherMirrors=this.observed.filter(row=>row.id!==m.id), steps=Math.max(1,Math.ceil(this.sensors.slide.position/.03));
    for(let i=0;i<=steps;i++) {
      const x=this.sensors.slide.position*(1-i/steps);
      if(transferClearance(v,this.estimate,this.armMode,x,t.aim,otherMirrors,this.enabled.has('ground'))<t.minClearanceM)return false;
    }
    t.stop=this.transferStop(t,observed,plan);
    if(t.stop===null)return false;
    this.transfer=t;this.target=next.id;this.plan=plan;this.lost=0;
    this.measuredStandoffM=dot(sub(this.estimate,observed),face(observed).front);
    if(this.approachRejections.delete(next.id))this.rejectionRows=null;
    this.armControl={...t.aim};this.armTargetExtensionM=0;
    this.standoffReached=false;this.feedExtension=null;this.contactReady=false;this.contactHeldS=0;
    this.speed=0;this.phase='同侧接续退刷';this.armMotionPhase='大臂保持，小臂回零';return true;
  }

  abortTransfer() {
    this.transfer=null;this.plan.stage='retract';this.speed=0;
    this.phase='接续条件失效，停车收臂';
  }

  driveArm(command,angle,dt,creep=false) {
    const arm=this.scene.vehicle.arm, g=arm.servo;
    // Fixed to the turntable, the ballast keeps its moment about that axis
    // throughout the slew. Evaluate once per loaded controller.
    this.slewInertiaKgM2??=vehicleMassProperties(this.scene.vehicle).slewInertiaKgM2;
    this.armTargetExtensionM=clamp(command,0,arm.strokeM);
    const slideLimit=g.maxSlideSpeedMps*(this.models.telescope?.speedPct??100)/100;
    const act=this.instruments.hydraulic(this.armTargetExtensionM,angle,dt);
    servoStep(this.slide,act.command,dt,g.slideMassKg,g.slideStiffnessNpm,g.slideDampingNsPm,
      g.maxSlideForceN,creep?Math.min(g.contactSpeedMps,slideLimit):slideLimit,arm.strokeM);
    servoStep(this.slew,act.angle,dt,this.slewInertiaKgM2,g.slewStiffnessNmPerRad,g.slewDampingNmsPerRad,
      g.maxSlewTorqueNm,g.maxSlewRateRadS,Math.PI/2);
    this.armExtensionM=this.slide.position;
    this.armControl={...this.armControl,deployment:this.slew.position/(Math.PI/2)};
  }

  stow(dt) {
    this.standoffReached=false;this.contactHeldS=0;this.contactReady=false;this.feedExtension=null;
    if(this.armMode==='stowed' || !this.scene.vehicle.arm)return true;
    const withdrawn=this.sensors.slide.position===0 && this.sensors.slide.velocity===0;
    this.armMotionPhase=withdrawn?'回转收纳':'退刷收臂';
    this.driveArm(0,withdrawn?0:this.sensors.slew.position,dt);
    if(this.sensors.slew.position!==0 || this.sensors.slide.position!==0)return false;
    this.armMode='stowed';this.armControl=null;this.armMotionPhase='收纳';return true;
  }

  articulate(m,dt,frame) {
    const v=this.scene.vehicle, a=v.arm;
    if(!a){this.waiting.push('车型未安装清洗臂');return;}
    const side=this.plan?.side??(dot(sub(m,this.estimate),frame.left)>0?1:-1);
    const mode=side>0?'left-low':'right-low';
    if(this.armMode!=='stowed' && !this.armMode.startsWith(side>0?'left':'right')){this.stow(dt);return;}
    this.armMode=mode;
    const basis=face(m), radius=a.brushDiameter/2;
    const prior=armPose(v,this.armMode,this.sensors.slide.position,{...this.armControl,deployment:1});
    const desiredCenter=offset(m,basis.n,radius-contactDeflection);
    const centerZ=localHeight(desiredCenter,this.estimate,frame,prior.brushCenter);
    let tilt=this.armControl?.panelTilt??a.panelTilt;
    let headYaw=this.armControl?.headYaw??0;
    if(this.enabled.has('brushParallel')) {
      // Account for chassis attitude about all three axes, including yaw
      // twist that a comparison of the roller axis alone cannot distinguish.
      const nx=dot(basis.n,frame.forward), ny=dot(basis.n,frame.left), nz=dot(basis.n,frame.up);
      const sensor=this.models.brushParallel;
      const desiredTilt=Math.atan2(Math.hypot(nx,ny),nz)+(sensor.tiltDeg??0)*Math.PI/180;
      const desiredYaw=difference(Math.atan2(ny,nx),-side*Math.PI/2)+(sensor.yawDeg??0)*Math.PI/180;
      tilt=advance(tilt,clamp(desiredTilt,.01,Math.PI/2),.7*dt);
      headYaw=advance(headYaw,clamp(desiredYaw,-35*Math.PI/180,35*Math.PI/180),.7*dt);
    }
    const priorZ=this.armControl?.centerZ??a.lowCenterZ;
    this.armControl={panelTilt:tilt,headYaw,centerZ:advance(priorZ,centerZ,.65*dt)};
    const readyToExtend=this.sensors.slew.position===Math.PI/2;
    const desiredGap=this.standoffReached?-contactDeflection:a.servo.approachGapM;
    // Save the setpoint actually used, before a change of servo phase.
    this.targetGapM=readyToExtend?desiredGap:null;
    if(readyToExtend && (this.feedExtension===null || this.enabled.has('armParallel'))) {
      const bias=(this.models.armParallel?.biasMm??0)/1000;
      const pistonGap=ext=>dot(sub(localToWorld(armPose(v,this.armMode,ext,this.armControl).brushCenter,this.estimate,frame),m),basis.n)-radius+bias;
      let lo=0,hi=a.strokeM;
      if(pistonGap(lo)<=desiredGap)hi=0;
      else if(pistonGap(hi)>=desiredGap)lo=hi;
      else for(let i=0;i<12;i++) {
        const mid=(lo+hi)/2;
        if(pistonGap(mid)>desiredGap)lo=mid;else hi=mid;
      }
      this.feedExtension=(lo+hi)/2;
    }
    this.driveArm(readyToExtend?(this.feedExtension??0):0,Math.PI/2,dt,this.standoffReached);
    const feedback=this.sensors.armControl;
    const arm=armPose(v,this.armMode,this.sensors.slide.position,feedback??undefined);
    const start=localToWorld(arm.brushA,this.estimate,frame),end=localToWorld(arm.brushB,this.estimate,frame);
    const center=localToWorld(arm.brushCenter,this.estimate,frame);
    const bias=(this.models.armParallel?.biasMm??0)/1000;
    this.measuredGapM=dot(sub(center,m),basis.n)-radius+bias;
    const inward=sub(localToWorld(arm.inward,this.estimate,frame),this.estimate);
    const measuredAngle=Math.acos(clamp(dot(inward,basis.n),-1,1));
    // Independent contact diagnostics. No geometry from the physical scorer
    // is available to the servo, the contact latch or the task scheduler.
    const physical=this.active.find(row=>row.id===m.id);
    const plane=physical && face(physical);
    const body=vehicleFrame(this.pose),actual=armPose(v,this.armMode,this.armExtensionM,this.armControl);
    const world=p=>localToWorld(p,this.pose,body);
    this.gap=physical?dot(sub(world(actual.brushCenter),physical),plane.n)-radius:null;
    this.angle=physical?Math.acos(clamp(dot(sub(world(actual.inward),this.pose),plane.n),-1,1)):null;
    this.armMotionPhase=!readyToExtend?'回转展开':!this.standoffReached?'伸臂至预靠位':'低速贴镜';
    if(!readyToExtend)return;
    if(!this.standoffReached) {
      const settled=Math.abs(this.sensors.slide.position-this.armTargetExtensionM)<.015 && Math.abs(this.sensors.slide.velocity)<.035;
      if(!settled)return;
      const tolerance=Math.min(.015,a.servo.approachGapM*.1);
      const edgeGap=Math.min(dot(sub(start,m),basis.n),dot(sub(end,m),basis.n))-radius;
      if(Math.abs(this.measuredGapM-a.servo.approachGapM)<=tolerance && edgeGap>0) {
        this.standoffReached=true;this.feedExtension=null;
      } else if(this.armTargetExtensionM===0 || this.armTargetExtensionM===a.strokeM) {
        this.armMotionPhase='预靠位不可达，等待调整车位';
        this.waiting.push('臂已到行程端点，当前车位无法建立预靠间隙');
      }
      return;
    }
    // Require a continuous low-speed contact interval before counting new area.
    // The contact transducer sees compression at the real bristles. A
    // displaced range fit must not generate pressure on an unloaded tool.
    const load=this.forceReceiver?this.instruments.load(this.forceReceiver(this.elapsedS)):
      this.instruments.brushLoad(physical,plane,world(actual.brushCenter),radius);
    this.forceN=load.forceN;
    if(load.forceN===null)this.waiting.push('刷头接触力信号中断');
    const aligned=load.ok && this.measuredGapM>=-.055 && this.measuredGapM<=-.003 && measuredAngle<=.025;
    if(!aligned) {this.contactReady=false;this.contactHeldS=0;return;}
    if(!this.contactReady) {
      this.armMotionPhase='贴镜稳定';
      this.contactHeldS=Math.abs(this.sensors.slide.velocity)<.035 ? Math.min(a.servo.contactHoldS,this.contactHeldS+dt) : 0;
      if(this.contactHeldS+1e-9<a.servo.contactHoldS)return;
      this.contactReady=true;
    }
    this.armMotionPhase='稳定刷洗';
    let estimated=this.estimatedSurfaces.get(m.id);
    if(!estimated){estimated=new SurfaceCoverage(m);this.estimatedSurfaces.set(m.id,estimated);}
    const limit=this.service && this.enabled.has('navigation')?this.service.coverageLimit(estimated.area/estimated.bits.length):Infinity;
    const before=estimated.fraction;
    if(estimated.paint(m,basis,start,end,radius,limit))this.service.cellDemand=this.service.limitingResource;
    this.estimatedArea+=estimated.area*(estimated.fraction-before);
    // A last column whose centre was just grazed is not a robust hand-off.
    // Sweep another half cell, bounded by the already checked end of the strip.
    if(estimated.fraction===1 && this.plan) {
      const p=this.plan;
      p.confirmAt??=Math.min(p.exit,p.position+m.width/(2*estimated.cols));
      if(p.position>=p.confirmAt-1e-6)this.finished.add(m.id);
    } else if(estimated.fraction===1)this.finished.add(m.id);
    if(this.finished.has(m.id)){
      this.estimatedSurfaces.delete(m.id);
    }
    if(!physical || this.completed.has(m.id))return;
    this.scoreContact(physical,plane,world(actual.brushA),world(actual.brushB),radius,limit);
  }

  scoreContact(m,basis,start,end,radius,limit) {
    let coverage=this.surfaces.get(m.id);
    if(!coverage){coverage=new SurfaceCoverage(m);this.surfaces.set(m.id,coverage);}
    if(this.angle<=3*Math.PI/180) {
      coverage.paint(m,basis,start,end,radius,limit);
    }
    this.lastSurface=m.id;
    if(coverage.count===coverage.bits.length) {
      this.completed.add(m.id);
      if(this.approachRejections.delete(m.id))this.rejectionRows=null;
      this.completedArea+=coverage.area;
      this.surfaces.delete(m.id);
    }
  }

  trafficStop(dt) {
    const phase=this.service?.phase??'work';
    this.traffic=this.trafficSimulation.step({dt,timeS:this.elapsedS,pose:this.pose,station:this.meters,
      sensors:this.sensors,armMode:this.armMode,phase});
    for(const id of ['pedestrian','meeting'])if(this.enabled.has(id))this.counts[id]++;
    if(!this.traffic.hold)return false;
    // Discrete stop interlock. Keep the plan, brush pose, route checkpoint
    // and both coverage maps, but require fresh pressure before washing again.
    this.speed=0;this.slide.velocity=0;this.slew.velocity=0;
    this.contactReady=false;this.contactHeldS=0;this.forceN=null;
    this.cornerEcho=null;this.workReading=null;this.measuredGapM=null;
    this.waiting=[];this.phase=this.traffic.hold==='worker'?'人员避让':this.traffic.hold==='manual'?'停车会车':'雷达异常';
    if(this.enabled.has('navigation')) {
      this.counts.navigation++;
      if(this.service) {this.service.use(0,0,dt);this.counts.service++;}
    }
    this.signals?.gap(this.elapsedS,this.pass,this.sensors,this.service);
    return true;
  }

  step(dt,nearMirrors=[],sensorMask=(1<<this.scene.sensors.length)-1) {
    if(!Number.isFinite(dt)||dt<0||dt>10)throw new RangeError('交互步长须介于 0 与 10 秒');
    if(!dt||this.done||!this.enabled.size)return this.snapshot();
    const local=this.needsNearbyMirrors?Array.from(nearMirrors):[];
    const steps=Math.ceil(dt/stepLimit);
    for(let i=0;i<steps&&!this.done;i++) {
      const seconds=dt/steps,before=this.pose;
      this.elapsedS+=seconds;
      this.service?.storage?.step(seconds);
      if(!this.readInstruments(local,sensorMask)) {
        if(this.enabled.has('navigation'))this.counts.navigation++;
        continue;
      }
      if(this.trafficSimulation && this.trafficStop(seconds))continue;
      if(!this.service || !this.enabled.has('navigation'))this.tick(seconds,local,sensorMask);
      else if(this.service.tick(this,seconds)) {
        this.steering.advance(before,this.pose,seconds);
        this.counts.service++;
        if(this.useRtk)this.counts.navigation++;
        this.signals?.gap(this.elapsedS,this.pass,this.sensors,this.service);
        this.cornerEcho=null;this.cornerLock=null;
        this.confirmations.clear();
        this.active=local.filter(m=>Math.hypot(m.x-this.pose.x,m.y-this.pose.y)<=50);
        this.observation?.retain?.(new Set(this.active.map(m=>m.id)));
        this.current=null;this.workReading=null;this.measuredGapM=null;
      } else {
        const oldPose=this.pose,area=this.estimatedArea;
        this.tick(seconds,local,sensorMask);
        this.service.use(Math.hypot(this.pose.x-oldPose.x,this.pose.y-oldPose.y),Math.max(0,this.estimatedArea-area),seconds);
      }
      this.signals?.feedback(this);
      // Advance only to an admissible work order. Never loop a finished
      // mission, clear a fault or skip an operator pause on its own.
      if(this.done && this.scene.continuousMission && this.continuation==='lane')this.nextLane();
      if(this.done && !this.mission && this.pass>1 && !this.scene.continuousMission) {
        this.repeatRoute();
        // The supplied neighbourhood belongs to the old end of the route.
        break;
      }
    }
    return this.snapshot();
  }

  cleanedArea() {
    let area=this.completedArea;
    for(const c of this.surfaces.values())area+=c.area*c.fraction;
    return area;
  }

  get continuation() {
    if(!this.done)return null;
    if(this.mission)return this.mission.find(this.meters)?'lane':this.mission.active?'repeat':null;
    if(this.nextScene || !this.finishAtExit && this.enabled.has('navigation') && this.meters<this.routeEnd-.03)
      return 'extend';
    return 'repeat';
  }

  // The field slice has no surveyed return link. Replay the same work at
  // station zero without billing a fictitious trip or refreshing the tanks.
  repeatRoute() {
    this.priorAreaM2+=this.cleanedArea();
    this.priorWashes+=this.completed.size;
    this.pass++;
    this.finishAtExit=true;
    if(this.mission)this.mission=new LaneMission(this.scene);
    this.observation?.retain?.(new Set());
    this.startPass();
    this.phase='从场景起点循环复演';
  }

  nextLane() {
    for(const id of this.finished)this.mission.done.add(id);
    this.dispatchLane();
  }

  resume() {
    // Keep the same trial, observation cache, coverage, counters and resource
    // balances. A service fault may only replan from its verified stop.
    if(this.service?.phase==='blocked') {
      this.service.retry(this);
      this.phase=this.service.snapshot().label;
      this.waiting=this.service.reason?[this.service.reason]:[];
    } else if(this.continuation==='lane') {
      this.nextLane();
    } else if(this.continuation==='repeat') {
      this.repeatRoute();
    } else if(this.continuation==='extend') {
      if(this.nextScene) {
        this.scene=this.nextScene;
        this.nextScene=null;
        for(const m of this.scene.mirrors)this.workMirrorIds.add(m.id);
      }
      this.end=this.routeEnd;
      this.finishAtExit=true;
      this.done=false;
      this.waiting=[];
      this.phase='继续沿作业道前进';
    }
    return this.snapshot();
  }

  confirmService() {
    this.service?.confirm(this);
    if(this.service && this.service.phase!=='work')this.phase=this.service.snapshot().label;
    return this.snapshot();
  }

  advanceService(seconds) {
    if(!Number.isFinite(seconds)||seconds<0)throw new RangeError('补给仿真时长须为非负有限秒数');
    const service=this.service;
    if(service && (service.phase==='filling'||service.phase==='charging')) {
      const before=service.chargeSeconds+service.waterAddedL/service.fillRate;
      if(service.phase==='filling')service.fill(seconds,this);
      else service.charge(seconds,this);
      const elapsed=service.chargeSeconds+service.waterAddedL/service.fillRate-before;
      this.elapsedS+=elapsed;
      service.storage?.step(elapsed);
      this.signals?.gap(this.elapsedS,this.pass,this.sensors,this.service);
    }
    if(this.service && this.service.phase!=='work')this.phase=this.service.snapshot().label;
    return this.snapshot();
  }

  disconnectService() {
    this.service?.disconnect(this);
    if(this.service && this.service.phase!=='work')this.phase=this.service.snapshot().label;
    return this.snapshot();
  }

  tick(dt,near,sensorMask) {
    const on=this.enabled, scene=this.scene, vehicle=scene.vehicle;
    for(const id of on)if(!this.trafficSimulation || id!=='pedestrian' && id!=='meeting')this.counts[id]++;
    this.waiting=[];this.gap=null;this.measuredGapM=null;this.workReading=null;this.targetGapM=null;this.angle=null;
    for(const spec of INTERACTIONS) {
      if(on.has(spec.id)&&spec.requires.some(id=>!on.has(id)))
        this.waiting.push(spec.label+'缺少'+spec.requires.filter(id=>!on.has(id)).map(id=>INTERACTIONS.find(s=>s.id===id).label).join('、'));
    }
    const nav=this.estimate,fix=nav;
    if(on.has('ground')) {
      this.roughness=nav.roughnessM;
      if(this.roughness==null)this.waiting.push('当前轮位的地面数据不完整，换镜时将收臂');
    }
    const frame=on.has('telescope')?vehicleFrame(nav):null;
    const station=this.station(nav);
    const routeTarget=on.has('navigation')?routePose(scene.route,Math.min(this.end,station+4)):null;
    // The back and side tags can return signals before the glass faces the
    // vehicle. Keep the independent front-face interlock for actual washing.
    const raw=this.receiver({pose:this.pose,near:this.active,mask:sensorMask,observer:this.observation,
      models:this.models,lighting:this.lighting,feedback:this.feedback,target:this.target,
      anchor:this.plan?.estimate?transformPoint(this.plan.estimate,nav,this.pose):null});
    const packet=navigationFrame(raw,this.pose,nav);
    this.camera=packet.camera;
    if(this.feedback.rangeOffline && on.has('currentMirror')) {
      packet.work=[];
      if(this.target)this.waiting.push('作业侧测距信号中断');
    }
    const annotate=m=>{
      const meta=this.assignments.get(m.id);
      // Project the decoded centre, not the mirror's map position. The work
      // order can restrict the projection to one aisle at a crossing.
      let best=Infinity,stationM;
      for(const s of this.routeSegments) {
        if(s.station>this.meters+51 || s.station+s.len<this.meters-51)continue;
        const x=m.x-s.a.x,y=m.y-s.a.y;
        const f=clamp((x*s.dx+y*s.dy)/(s.len*s.len),0,1);
        const d=(x-f*s.dx)**2+(y-f*s.dy)**2;
        if(d>=best)continue;
        const at=s.station+f*s.len;
        if(meta?.workSection && this.sectionAt(at)?.id!==meta.workSection)continue;
        best=d;stationM=at;
      }
      return {...m,...meta,stationM};
    };
    const front=m=>m && dot(sub(nav,m),face(m).n)>=-.1;
    const echoes=this.useCorners?packet.echoes??[]:null;
    const candidates=(echoes?echoes.map(r=>r.estimate).filter(front):this.confirmedMirrors(packet.visible)).map(annotate);
    const workingMirrors=packet.work.map(annotate);
    // A short-lived map supports clearance checks only. Acquisition and motion
    // permissions below always use fresh packets, never a cached detection.
    for(const item of [...packet.obstacles,...candidates,...workingMirrors.filter(row=>row.id===this.target)])this.memory.set(item.id,{item,time:this.elapsedS});
    for(const [id,{item,time}] of this.memory)if(this.elapsedS-time>4 || Math.hypot(nav.x-item.x,nav.y-item.y)>50)this.memory.delete(id);
    this.observed=Array.from(this.memory.values(),row=>row.item);
    this.obstacles=this.observed.filter(m=>!this.assignments.has(m.id));
    const probes=this.probes;
    if(on.has('nextMirror')&&this.target===null)this.acquire(candidates,routeTarget?.yaw??nav.yaw);
    const latest=candidates.find(row=>row.id===this.target);
    if(latest && this.plan?.stage==='approach' && !this.transfer) {
      // Moving horizon: a new neighbour or a changed range can invalidate
      // the run-in. Refit from the present pose, never teleport to a new line.
      const p=this.plan, d=Math.hypot(latest.x-p.estimate.x,latest.y-p.estimate.y);
      if(d>.015 || Math.abs(difference(latest.azimuth,p.estimate.azimuth))>.005 ||
        p.washBend && p.entry-p.position>3 && p.neighbours!==this.memory.size) {
        const {plan}=this.planApproach(latest,routeTarget?.yaw??nav.yaw);
        if(plan)this.plan={...plan,estimate:latest,neighbours:this.memory.size};
        else if(d>.10){this.speed=0;this.phase='观测变化，停车重新规划';this.plan=null;this.target=null;this.current=null;return;}
      }
    }
    const m=this.plan?.estimate;
    // Long-range tracking still guides the approach. The short-range
    // channel must independently see the glass before the arm can engage.
    if(echoes) {
      const focus=this.target?echoes.find(r=>r.mirrorId===this.target):
        echoes.filter(row=>this.workMirrorIds.has(row.mirrorId) && !this.finished.has(row.mirrorId))
          .sort((a,b)=>(a.rangeM??Infinity)-(b.rangeM??Infinity))[0];
      this.cornerEcho=focus??null;
      // Capture the first valid observation even if the swept route still
      // needs refining. Only acquire() can authorize a motion target.
      if(!this.target && !focus?.estimate)this.cornerLock=null;
      else if(focus?.estimate && this.cornerLock?.mirrorId!==focus.mirrorId) {
        const dx=focus.estimate.x-nav.x,dy=focus.estimate.y-nav.y;
        this.cornerLock={mirrorId:focus.mirrorId,aheadM:dx*Math.cos(nav.yaw)+dy*Math.sin(nav.yaw),
          lateralM:focus.lateralM,corners:focus.corners,side:focus.side};
      }
    }
    let seen=this.target!==null?workingMirrors.find(m=>m.id===this.target):null;
    if(on.has('currentMirror')&&!on.has('nextMirror')) {
      let best=Infinity;
      for(const row of workingMirrors) {
        if(!this.workMirrorIds.has(row.id))continue;
        if(this.finished.has(row.id))continue;
        const d=(row.x-nav.x)**2+(row.y-nav.y)**2;
        if(d<best){best=d;seen=row;}
      }
    }
    this.workReading=seen??null;
    this.current=seen?.id??null;
    const tracked=this.plan?.stage==='wash'?seen:latest??seen;
    if(tracked && this.plan)this.measuredStandoffM=dot(sub(nav,tracked),face(tracked).front);
    // Two independently identified corners are normally required to solve
    // pose. A fresh matching return can bridge a brief field-of-view seam
    // during an already locked, stowed approach. Never authorize work with it.
    let partial=false;
    if(this.plan?.stage==='approach' && latest)this.plan.lastFix=this.plan.position;
    if(this.useCorners && !tracked && this.plan?.stage==='approach' && !this.transfer &&
       this.armMode==='stowed' && this.plan.position-this.plan.lastFix<2.5-1e-8) {
      const residual=markerResidual(m,this.cornerEcho,this.models.nextMirror);
      partial=residual!==null && residual<.05;
    }
    this.signals?.record(this.elapsedS,this.pass,this.pose,this.active,this.useCorners?raw.echoes:null,sensorMask,this.target??this.current,on.has('currentMirror')?this.current:undefined);
    const section=this.sectionAt();
    // Metres along the current leg gate actuation, not sensor observations.
    // Even a visible neighbour is ineligible on a road connecting two rings.
    if(section?.kind==='transit' && (this.plan || this.armMode!=='stowed')) {
      this.speed=0;this.transfer=null;this.phase='转场前停车收臂';
      if(this.stow(dt)){this.plan=null;this.target=null;}
      return;
    }
    if(this.transfer && (!tracked || this.bowHit || on.has('ground') && this.roughness==null))this.abortTransfer();
    if(this.bowHit && this.plan?.stage!=='retract') {this.phase='双弓触发停车';this.speed=0;this.contactHeldS=0;this.contactReady=false;return;}
    if(this.plan?.stage==='retract') {
      this.phase='收回清洗臂';this.speed=0;
      if(this.stow(dt)){
        this.target=null;this.plan=null;
        if([...this.workMirrorIds].every(id=>this.finished.has(id)) && !this.finishAtExit){this.phase='本段镜面已洗完';this.done=true;}
      }
      return;
    }
    if(this.plan && !tracked && !partial) {
      this.lost+=dt;this.speed=0;this.contactReady=false;this.contactHeldS=0;
      this.phase='等待重新感知目标镜';
      if(this.plan.stage==='wash') {
        this.waiting.push('作业侧测距回波丢失，暂停贴镜');
        this.stow(dt);
      } else this.waiting.push('等待角标或侧向测距重新定位');
      return;
    }
    this.lost=0;
    if(this.transfer) {
      const t=this.transfer;
      const expected=pathAt(m,this.plan,this.plan.position);
      if(Math.hypot(expected.x-nav.x,expected.y-nav.y)>.25 ||
        Math.abs(difference(expected.yaw,nav.yaw))>.12){this.abortTransfer();return;}
      this.driveArm(0,Math.PI/2,dt);
      t.clearanceM=transferClearance(vehicle,nav,this.armMode,this.sensors.slide.position,this.armControl,this.observed,on.has('ground'));
      if(t.stage==='withdraw') {
        this.phase='同侧接续退刷';this.armMotionPhase='大臂保持，小臂回零';this.speed=0;
        if(this.sensors.slide.position===0 && this.sensors.slide.velocity===0) {
          if(t.clearanceM<t.minClearanceM)this.abortTransfer();
          else t.stage='travel';
        }
        return;
      }
      if(t.clearanceM<t.minClearanceM){this.abortTransfer();return;}
      if(t.stage==='align') {
        this.phase='下一面停车调姿';this.armMotionPhase='小臂零位，大臂与刷头对准';this.speed=0;
        const goal=this.alignmentTarget(tracked,nav,this.armControl);
        const steps=Math.ceil(dt/.025);
        for(let i=1;i<=steps;i++) {
          const aim=this.alignmentStep(this.armControl,goal,dt/steps);
          const gap=transferClearance(vehicle,nav,this.armMode,0,aim,this.observed,on.has('ground'));
          if(gap<t.minClearanceM){this.abortTransfer();return;}
          this.armControl=aim;t.clearanceM=gap;
        }
        if(Math.abs(this.armControl.boomPitch-goal.boomPitch)<1e-6 &&
          Math.abs(this.armControl.headYaw-goal.headYaw)<1e-6 && Math.abs(this.armControl.panelTilt-goal.panelTilt)<1e-6) {
          if(this.plan.entry-this.plan.position<=.00001)this.finishTransfer();
          else {
            const arm=armPose(vehicle,this.armMode,0,this.armControl);
            t.heldBoomPitchRad=arm.pitch;t.heldBoomYawRad=arm.yaw;t.stage='approach';
          }
        }
        return;
      }
    }
    const working=seen && this.inWorkSection(seen,section) && this.current!==null && on.has('telescope') && !this.finished.has(seen.id) &&
      (!this.plan||this.plan.stage==='wash');
    if(working && this.feedback.forceLost) {
      this.contactReady=false;this.contactHeldS=0;this.speed=0;
      this.phase='等待刷头接触力反馈';this.waiting.push('刷头接触力信号中断');
      this.stow(dt);return;
    }
    if(working) {
      if(this.previousId!==seen.id) {
        this.feedExtension=null;this.standoffReached=false;this.contactReady=false;this.contactHeldS=0;
      }
      this.previousId=seen.id;
      this.articulate(seen,dt,frame);
      if(this.service?.cellDemand){this.speed=0;return;}
    } else if(!this.transfer && on.has('telescope')&&on.has('currentMirror')) {
      this.stow(dt);
    }
    let nextPose=null,advanceM=0;
    const gain=this.models.ground?.gain??5;
    const limit=(this.rtk?.speedScale??1)*(on.has('ground')?1/(1+gain*(this.roughness??0)):1);
    if(this.plan) {
      const p=this.plan;
      if(this.finished.has(m.id)) {
        if(this.startTransfer(seen,candidates,routeTarget))return;
        this.phase='镜面洗完，准备收臂';p.stage='retract';this.speed=0;
        return;
      }
      const approaching=p.stage==='approach';
      const stop=this.transfer?.stage==='travel'?this.transfer.stop:p.entry;
      const remaining=approaching?stop-p.position:p.exit-p.position;
      if(!approaching) {
        if(!working||this.measuredGapM===null){this.phase='靠镜完成，等待清洗臂';this.speed=0;return;}
        if(!this.contactReady){
          this.phase=this.armMotionPhase;this.speed=0;return;
        }
      }
      this.phase=partial?'角标短距跟踪':approaching?'中闭环靠镜':'沿镜面清洗';
      if(this.transfer){this.phase=this.transfer.stage==='approach'?'对准后短距靠镜':'同侧持臂移车';this.armMotionPhase='大臂保持，小臂零位';}
      if(remaining<=.00001) {
        if(approaching) {
          if(!seen && on.has('currentMirror') && this.transfer?.stage!=='travel') {
            this.phase='等待作业侧测距';this.speed=0;this.waiting.push('当前镜面缺少有效作业侧测距回波');return;
          }
          if(this.transfer?.stage==='travel')this.transfer.stage='align';
          else if(this.transfer)this.finishTransfer();
          else p.stage='wash';
          this.speed=0;return;
        }
        this.phase='刷面覆盖不足';this.speed=0;return;
      }
      // Cruise to the observed entry, then decelerate. Rolling with the
      // boom out is permitted only after complete slider withdrawal.
      const bend=difference(pathAt(m,p,Math.min(stop,p.position+4)).yaw,nav.yaw);
      const entrySpeed=cruiseTarget(vehicle,{remainingM:remaining,mirrorM:remaining,turnRad:bend,dt});
      const speedLimit=!approaching ? .52 :this.transfer?
        Math.min(entrySpeed,vehicle.arm.servo.transferMaxSpeedMps):
        partial?Math.min(.7,entrySpeed):this.armMode==='stowed'?entrySpeed:Math.min(1.5,entrySpeed);
      const movement=driveStep(vehicle,this.sensors.speedMps,Math.min(limit*speedLimit,this.traffic?.speedLimitMps??Infinity),dt);
      this.speed=movement.speedMps;
      const derivative=pathAt(m,p,p.position).slope;
      const bridge=partial?Math.max(0,p.lastFix+2.5-p.position):Infinity;
      const ds=Math.min(remaining,bridge,movement.distanceM/Math.hypot(1,derivative));
      if(this.transfer) {
        const t=this.transfer, steps=Math.max(1,Math.ceil(ds/.03));
        for(let i=1;i<=steps;i++) {
          const pose=this.transferPose(t,m,p,p.position+ds*i/steps);
          const gap=transferClearance(vehicle,pose,this.armMode,0,this.armControl,this.observed,on.has('ground'));
          if(on.has('ground') && pose.roughnessM==null || gap<t.minClearanceM){this.abortTransfer();return;}
          t.clearanceM=gap;
        }
      }
      // Track the observed run-in using small body increments. Never set
      // the plant position to the coordinates of an estimated mirror.
      const ref=pathAt(m,p,p.position);
      p.position+=ds;advanceM=ds;
      const goal=pathAt(m,p,p.position);
      const adjust=e=>clamp(e*.6,-.04,.04)*ds;
      nextPose={x:nav.x+goal.x-ref.x+adjust(ref.x-nav.x),y:nav.y+goal.y-ref.y+adjust(ref.y-nav.y),
        yaw:nav.yaw+difference(goal.yaw,ref.yaw)+adjust(difference(ref.yaw,nav.yaw))};
    } else if(routeTarget) {
      if(this.meters>=this.end-.03||Math.hypot(routeTarget.x-nav.x,routeTarget.y-nav.y)<.03) {
        this.phase=this.nextScene?'本段已结束，可沿当前镜道继续推演':'已到路段终点';this.done=true;this.speed=0;return;
      }
      let mirrorM=Infinity;
      for(const target of candidates) {
        if(!this.workMirrorIds.has(target.id) || this.finished.has(target.id) || !this.inWorkSection(target,section) ||
           this.approachRejections.get(target.id)?.rank===4)continue;
        const entry=target.stationM-station-target.width/2-(vehicle.arm?.mountX??0)-(vehicle.arm?.shoulderForward??0);
        if(entry>=-.12)mirrorM=Math.min(mirrorM,entry);
      }
      const speedLimit=cruiseTarget(vehicle,{remainingM:this.end-station,mirrorM,turnRad:difference(routeTarget.yaw,nav.yaw),dt});
      const movement=driveStep(vehicle,this.sensors.speedMps,Math.min(limit*speedLimit,this.traffic?.speedLimitMps??Infinity),dt);
      this.speed=movement.speedMps;
      const distance=Math.min(movement.distanceM,Math.hypot(routeTarget.x-nav.x,routeTarget.y-nav.y));
      nextPose=this.steering.preview(nav,fix,routeTarget,distance,dt);
      this.phase=section?.kind==='transit'?'收臂沿连接道路行驶':on.has('nextMirror')?'沿线寻找下一面镜':'大闭环循迹';
    } else {
      this.phase=working?'当前镜面作业':on.has('nextMirror')?'等待可接近的镜面':'原位交互';this.speed=0;
    }
    if(nextPose) {
      if(on.has('nextMirror')) {
        const hit=routeObstruction(vehicle,nextPose,this.obstacles);
        if(hit) {
          if(this.plan)this.plan.position=dot(sub(nav,this.plan.estimate??m),this.plan.tangent);
          if(this.transfer)this.abortTransfer();
          this.speed=0;this.phase='背景镜阻挡通道，停车';
          this.waiting.push('车辆行走包络与 '+hit.id+' 净空不足');return;
        }
      }
      const projected=this.station(nextPose,this.meters);
      const travel=Math.hypot(nextPose.x-nav.x,nextPose.y-nav.y);
      nextPose=this.instruments.drive(nav,nextPose,dt);
      nextPose={...transformPoint(nextPose,nav,this.pose),yaw:this.pose.yaw+difference(nextPose.yaw,nav.yaw)};
      if(probes.length && this.active.length) {
        const dx=nextPose.x-this.pose.x,dy=nextPose.y-this.pose.y;
        const dyaw=difference(nextPose.yaw,this.pose.yaw);
        const sweep=Math.hypot(dx,dy)+Math.abs(dyaw)*vehicle.length/2;
        const steps=Math.max(1,Math.ceil(sweep/Math.max(.015,BOW_TUBE_RADIUS*Math.min(1,truckScale(vehicle).x))));
        // Integrate the mechanical probe at substeps. Keep the travel to
        // first contact sample instead of cancelling an entire 100 ms tick.
        const origin=this.pose;
        for(let i=1;i<=steps;i++) {
          const t=i/steps;
          const sample={...origin,x:origin.x+t*dx,y:origin.y+t*dy,yaw:origin.yaw+t*dyaw};
          this.bowHit=bowStop(this.active,probes,vehicleFrame(sample),sample,vehicle,this.bowMarginM);
          if(this.bowHit) {
            // Resolve the contact event within the substep. The probe stays
            // pressed on the next frame until the obstacle clears.
            let lo=(i-1)/steps,fraction=t;
            for(let j=0;j<12;j++) {
              const f=(lo+fraction)/2;
              const q={...origin,x:origin.x+f*dx,y:origin.y+f*dy,yaw:origin.yaw+f*dyaw};
              if(bowStop(this.active,probes,vehicleFrame(q),q,vehicle,this.bowMarginM))fraction=f;else lo=f;
            }
            this.pose={...origin,x:origin.x+fraction*dx,y:origin.y+fraction*dy,yaw:origin.yaw+fraction*dyaw};
            this.steering.advance(origin,this.pose,dt*fraction);
            this.sensors.obstacle=true;
            if(this.plan)this.plan.position-=advanceM*(1-fraction);
            if(this.transfer)this.abortTransfer();
            this.phase='双弓触发停车';this.speed=0;return;
          }
        }
      }
      this.commands.push({timeS:this.elapsedS,plan:this.plan,ds:advanceM,travel});
      this.steering.advance(this.pose,nextPose,dt);
      this.pose={...this.pose,x:nextPose.x,y:nextPose.y,yaw:nextPose.yaw};
      // The route station is tied to the measured pose. The short predictor
      // is capped by the control interval and cannot unlock a different leg.
      const measured=this.station(nav);
      const sameLeg=projected<=measured+travel+.005 && this.sectionAt(projected)?.id===this.sectionAt(measured)?.id;
      this.meters=Math.max(this.meters,sameLeg?projected:measured);
      this.pose.z=routePose(scene.route,this.meters).z;
      if(on.has('ground')){
        this.pose=terrainPose(scene,this.pose);
        this.roughness=this.pose.roughnessM;
      }
    }
  }

  snapshot() {
    const loaded=new Set(this.active.map(m=>m.id));
    const swaths=this.active.filter(m=>this.completed.has(m.id))
      .map(m=>({mirrorId:m.id,u0:0,u1:1,v0:0,v1:1}));
    let area=this.completedArea;
    for(const [id,coverage] of this.surfaces) {
      area+=coverage.area*coverage.fraction;
      if(loaded.has(id))swaths.push(...coverage.strips());
    }
    const focus=this.target??this.current??this.lastSurface;
    const unreachable=this.rejectionRows??=Object.freeze(Array.from(this.approachRejections.values(),
      ({id,reason,meters})=>Object.freeze({id,reason,meters})));
    const assigned=this.dispatchedIds??this.workMirrorIds;
    const missed=this.done?this.scene.mirrors.filter(m=>assigned.has(m.id)&&!this.completed.has(m.id)).map(m=>{
      const record=this.approachRejections.get(m.id),coverage=this.surfaces.get(m.id)?.fraction??0;
      const reason=record?.reason??(coverage>0?'本趟只完成部分镜面覆盖':'本趟未获取可行靠镜轨迹');
      return {id:m.id,reason,coverage,...(record?{meters:record.meters}:{})};
    }):[];
    return {traffic:this.traffic,mission:this.mission?.summary(this.meters,this.finished),sensors:this.sensors,camera:this.camera,forceN:this.forceN,
      pose:{...this.pose},steering:this.steering?.snapshot()??null,rtk:this.rtk,meters:this.meters,workSection:this.sectionAt()?.id??null,service:this.service?.snapshot()??null,armMode:this.armMode,armExtensionM:this.armExtensionM,
      armTargetExtensionM:this.armTargetExtensionM,armExtensionVelocityMps:this.slide.velocity,
      atWashEntry:!this.traffic?.hold && this.plan?.stage==='wash' && Math.abs(this.plan.position-this.plan.entry)<=1e-5 &&
        !this.contactReady && this.current===this.target && !this.bowHit,
      armDeployment:this.slew.position/(Math.PI/2),armMotionPhase:this.armMotionPhase,contactHeldS:this.contactHeldS,
      transfer:this.transfer?{fromId:this.transfer.fromId,toId:this.transfer.toId,stage:this.transfer.stage,
        holdExtensionM:this.transfer.holdExtensionM,minClearanceM:this.transfer.minClearanceM,clearanceM:this.transfer.clearanceM,
        heldBoomPitchRad:this.transfer.heldBoomPitchRad,heldBoomYawRad:this.transfer.heldBoomYawRad}:null,
      transferCount:this.transferCount,
      entryStandoffM:this.plan && this.plan.stage!=='retract'?this.plan.desired:null,
      measuredStandoffM:this.plan?this.measuredStandoffM:null,
      cornerEcho:this.cornerEcho,cornerLock:this.cornerLock,armControl:this.armControl?{...this.armControl}:null,phase:this.phase,targetId:this.target,observedId:this.current,
      unreachable,missed,completedIds:[...this.completed],coverage:this.completed.has(focus)?1:this.surfaces.get(focus)?.fraction??0,cleanedAreaM2:area,
      lighting:this.lighting,measuredGapM:this.measuredGapM,workSensorId:this.workReading?.sensorId??null,
      workSamples:this.workReading?.samples??0,estimatedIds:[...this.finished],estimatedAreaM2:this.estimatedArea,gapM:this.gap,parallelErrorRad:this.angle,groundRoughnessM:this.roughness,bowHit:this.bowHit,
      counts:{...this.counts},waiting:this.done?[]:[...this.waiting],done:this.done,canContinue:!!this.continuation,continuation:this.continuation,
      elapsedS:this.elapsedS,pass:this.pass,totalAreaM2:this.priorAreaM2+area,totalWashes:this.priorWashes+this.completed.size,swaths};
  }
}
