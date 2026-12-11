// Coordinates in metres. The controller receives only the current 50 m neighbourhood.
// The surface footprint uses the same joint pose as the renderer and the OctoMap.
import {routePose, routeLength, terrainPose} from './scene.mjs';
import {driveStep, vehicleFrame, localToWorld, truckScale, bowTube, BOW_TUBE_RADIUS} from './truck.mjs';
import {armPose} from './arm-geometry.mjs';
import {MirrorObservation} from './engine.mjs';

export const INTERACTIONS = Object.freeze([
  ['navigation','大闭环定位与行走调整',[]],
  ['nextMirror','感知下一面镜并靠镜',[]],
  ['bow','前置双弓碰镜检测',[]],
  ['currentMirror','感知当前镜面',[]],
  ['ground','感知地面平整度',[]],
  ['telescope','清洗臂展开与伸缩',['currentMirror']],
  ['armParallel','随车镜间距动态调节伸缩',['currentMirror','telescope']],
  ['brushParallel','刷头与镜面平行调节',['currentMirror','telescope']]
].map(([id,label,requires])=>Object.freeze({id,label,requires})));

const clamp=(v,lo,hi)=>Math.max(lo,Math.min(hi,v));
const advance=(current,target,limit)=>current+clamp(target-current,-limit,limit);
const difference=(a,b)=>Math.atan2(Math.sin(a-b),Math.cos(a-b));
const dot=(a,b)=>a.x*b.x+a.y*b.y+a.z*b.z;
const sub=(a,b)=>({x:a.x-b.x,y:a.y-b.y,z:a.z-b.z});
const offset=(p,axis,d)=>({x:p.x+axis.x*d,y:p.y+axis.y*d,z:p.z+axis.z*d});
const contactDeflection=.025; // Simulator bristle preload, not a measured cleaning force.
const stepLimit=.1;

function face(m) {
  const c=Math.cos(m.azimuth), s=Math.sin(m.azimuth), t=Math.sin(m.tilt), h=Math.cos(m.tilt);
  return {u:{x:-s,y:c,z:0}, v:{x:-c*h,y:-s*h,z:t}, n:{x:c*t,y:s*t,z:h}, front:{x:c,y:s,z:0}};
}

function bowStop(mirrors,sensors,frame,pose,vehicle) {
  if (!mirrors.length) return null;
  const scale=truckScale(vehicle), radius=BOW_TUBE_RADIUS*Math.max(scale.x,scale.y,scale.z);
  for (const sensor of sensors) {
    const side=sensor.bowSide ?? sensor.id;
    if (side!=='left' && side!=='right') continue;
    const tube=bowTube(side==='left'?1:-1,scale).map(p=>localToWorld(p,pose,frame));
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

function approachPlan(vehicle,m,pose,routeYaw) {
  const {u,front}=face(m);
  const forward=Math.cos(routeYaw)*u.x+Math.sin(routeYaw)*u.y;
  if(Math.abs(forward)<.72)return null;
  const sign=Math.sign(forward), tangent={x:u.x*sign,y:u.y*sign,z:0};
  const heading=Math.atan2(tangent.y,tangent.x), angular=difference(pose.yaw,heading);
  if(Math.abs(angular)>.85)return null;
  const side=Math.sign(tangent.y*front.x-tangent.x*front.y);
  const mode=side>0?'left-low':'right-low';
  const relative=sub(pose,m), lateral=dot(relative,front);
  if(lateral<=vehicle.width/2)return null;
  const shoulderX=vehicle.arm ? vehicle.arm.mountX+vehicle.arm.shoulderForward : 0;
  const enter=-m.width/2-shoulderX, exit=m.width/2-shoulderX;
  const start=dot(relative,tangent), runway=enter-start;
  // A mirror already passed or observed too late needs a new pass.
  if(runway<-.12)return null;
  let desired=lateral;
  if(vehicle.arm) {
    const dz=m.z-pose.z+Math.cos(m.tilt)*(vehicle.arm.brushDiameter/2-contactDeflection);
    const aim={panelTilt:m.tilt,centerZ:dz};
    const closed=armPose(vehicle,mode,0,aim), extended=armPose(vehicle,mode,vehicle.arm.strokeM,aim);
    const planeOffset=(closed.brushRadius-contactDeflection)*Math.sin(m.tilt);
    const reserve=Math.min(.055,(Math.abs(extended.brushCenter.y)-Math.abs(closed.brushCenter.y))*.15);
    desired=clamp(lateral,Math.abs(closed.brushCenter.y)+planeOffset+reserve,
      Math.abs(extended.brushCenter.y)+planeOffset-reserve);
  }
  if(desired<vehicle.transportWidth/2+m.height*Math.cos(m.tilt)/2+.15 || Math.abs(desired-lateral)>Math.max(.4,runway*.55))return null;
  const initialSlope=(Math.cos(pose.yaw)*front.x+Math.sin(pose.yaw)*front.y)/Math.cos(angular);
  return {tangent,front,heading,side,mode,desired,entry:enter,exit,start,runway:Math.max(.001,runway),
    initialSlope,initialLateral:lateral,position:start,stage:'approach',passes:0};
}

function pathAt(m,p,s) {
  const k=clamp((s-p.start)/p.runway,0,1), k2=k*k, k3=k2*k;
  const lateral=p.initialLateral+(p.desired-p.initialLateral)*(3*k2-2*k3)
    +p.initialSlope*p.runway*(k3-2*k2+k);
  const slope=s>=p.entry?0:(p.desired-p.initialLateral)*(6*k-6*k2)/p.runway+p.initialSlope*(3*k2-4*k+1);
  return {x:m.x+p.tangent.x*s+p.front.x*lateral, y:m.y+p.tangent.y*s+p.front.y*lateral,
    yaw:Math.atan2(p.tangent.y+p.front.y*slope,p.tangent.x+p.front.x*slope),slope};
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
  paint(m,basis,start,end,r) {
    const a=sub(start,m), b=sub(end,m);
    const v0=dot(a,basis.v), v1=dot(b,basis.v);
    if(Math.abs(v1-v0)<.001)return;
    const u0=dot(a,basis.u), u1=dot(b,basis.u), n0=dot(a,basis.n), n1=dot(b,basis.n);
    let changed=false;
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
        if(!this.bits[index]){this.bits[index]=1;this.count++;changed=true;}
      }
    }
    if(changed)this.swaths=null;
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
  constructor(scene,selection=[],{meters=0,pose,armMode='stowed',armExtensionM=0,observer}={}) {
    this.scene=scene; this.enabled=new Set(selection);
    for(const id of this.enabled)if(!INTERACTIONS.some(s=>s.id===id))throw new RangeError('未知交互项 '+id);
    this.end=routeLength(scene.route);
    this.meters=clamp(meters,0,this.end); this.pose={...routePose(scene.route,this.meters),...pose};
    this.needsNearbyMirrors=['nextMirror','currentMirror','bow'].some(id=>this.enabled.has(id));
    this.observation=this.enabled.has('nextMirror')||this.enabled.has('currentMirror')?
      (observer??new MirrorObservation(scene.sensors)):null;
    this.counts=Object.fromEntries([...this.enabled].map(id=>[id,0]));
    this.armMode=armMode; this.armExtensionM=clamp(armExtensionM,0,scene.vehicle.arm?.strokeM??0);
    this.armControl=null; this.completed=new Set(); this.completedArea=0; this.surfaces=new Map(); this.active=[];
    this.speed=0; this.phase='待命'; this.waiting=[]; this.done=false; this.roughness=null;
    this.target=null; this.plan=null; this.current=null; this.bowHit=null; this.gap=null; this.angle=null;
    this.feedExtension=null; this.previousId=null; this.lost=0; this.lastSurface=null;
    this.routeSegments=[];
    let station=0;
    for(let i=1;i<scene.route.length;i++) {
      const a=scene.route[i-1], b=scene.route[i];
      const dx=b.x-a.x,dy=b.y-a.y,len=Math.hypot(dx,dy);
      if(len)this.routeSegments.push({a,dx,dy,len,station});
      station+=len;
    }
  }

  station() {
    let best=Infinity, at=this.meters;
    // Search adjacent stretches only. At a crossing the current pass keeps its station.
    for(const s of this.routeSegments) {
      if(s.station>this.meters+20||s.station+s.len<this.meters-20)continue;
      const p=this.pose, t=clamp(((p.x-s.a.x)*s.dx+(p.y-s.a.y)*s.dy)/(s.len*s.len),0,1);
      const distance=(p.x-s.a.x-s.dx*t)**2+(p.y-s.a.y-s.dy*t)**2;
      const station=s.station+t*s.len;
      if(distance<best||distance===best&&Math.abs(station-this.meters)<Math.abs(at-this.meters)) {
        best=distance;at=station;
      }
    }
    return at;
  }

  canApproach(m,p) {
    const vehicle=this.scene.vehicle, radius=vehicle.drive.minTurnRadiusM??6;
    const change=p.desired-p.initialLateral;
    // |h''| bounds curvature |h''|/(1+h'²)^(3/2) over this cubic.
    // h'' is linear so its maximum absolute value occurs at an endpoint.
    const first=6*change/(p.runway*p.runway)-4*p.initialSlope/p.runway;
    const last=-6*change/(p.runway*p.runway)+2*p.initialSlope/p.runway;
    if(Math.max(Math.abs(first),Math.abs(last))>1/radius)return '靠镜路径超出转弯半径';
    if(this.scene.provenance?.kind==='template')return null;
    const corridor=this.scene.road?.width;
    if(!Number.isFinite(corridor))return '缺少已测作业通道宽度';
    // Use only the selected mapped corridor on field imports. The open yard
    // template explicitly admits off-centre manoeuvres over synthetic terrain.
    const limit=(corridor-vehicle.transportWidth)/2;
    if(limit<0)return '车辆通行外宽超过作业通道';
    const nearby=this.routeSegments.filter(s=>s.station<=this.meters+60 && s.station+s.len>=this.meters-20);
    const samples=Math.ceil((p.exit-p.start)/.5);
    for(let i=0;i<=samples;i++) {
      const {x,y}=pathAt(m,p,p.start+(p.exit-p.start)*i/samples);
      if(!nearby.some(s=>{
        const t=clamp(((x-s.a.x)*s.dx+(y-s.a.y)*s.dy)/(s.len*s.len),0,1);
        return Math.hypot(x-s.a.x-s.dx*t,y-s.a.y-s.dy*t)<=limit;
      }))return '靠镜路径超出已知作业通道';
    }
    return null;
  }

  acquire(visible,routeYaw) {
    let best=Infinity, reason=null;
    for(const m of visible) {
      if(this.completed.has(m.id))continue;
      const plan=approachPlan(this.scene.vehicle,m,this.pose,routeYaw);
      if(!plan)continue;
      const rejected=this.canApproach(m,plan);
      if(rejected){reason=rejected;continue;}
      const distance=Math.hypot(this.pose.x-m.x,this.pose.y-m.y);
      if(distance>=best)continue;
      this.target=m.id;this.plan=plan;best=distance;
    }
    if(this.plan)this.lost=0;
    else if(reason)this.waiting.push(reason);
  }

  articulate(m,dt,frame) {
    const v=this.scene.vehicle, a=v.arm;
    if(!a){this.waiting.push('车型未安装清洗臂');return;}
    const side=this.plan?.side??(dot(sub(m,this.pose),frame.left)>0?1:-1);
    this.armMode=side>0?'left-low':'right-low';
    const basis=face(m), radius=a.brushDiameter/2;
    const prior=armPose(v,this.armMode,this.armExtensionM,this.armControl??undefined);
    const desiredCenter=offset(m,basis.n,radius-contactDeflection);
    const centerZ=localHeight(desiredCenter,this.pose,frame,prior.brushCenter);
    let tilt=this.armControl?.panelTilt??a.panelTilt;
    let headYaw=this.armControl?.headYaw??0;
    if(this.enabled.has('brushParallel')) {
      // Account for chassis attitude about all three axes, including yaw
      // twist that a comparison of the roller axis alone cannot distinguish.
      const nx=dot(basis.n,frame.forward), ny=dot(basis.n,frame.left), nz=dot(basis.n,frame.up);
      const desiredTilt=Math.atan2(Math.hypot(nx,ny),nz);
      const desiredYaw=difference(Math.atan2(ny,nx),-side*Math.PI/2);
      tilt=advance(tilt,clamp(desiredTilt,.01,Math.PI/2),.7*dt);
      headYaw=advance(headYaw,clamp(desiredYaw,-35*Math.PI/180,35*Math.PI/180),.7*dt);
    }
    const priorZ=this.armControl?.centerZ??a.lowCenterZ;
    this.armControl={panelTilt:tilt,headYaw,centerZ:advance(priorZ,centerZ,.65*dt)};
    // The endpoint is monotonic with extension. A single feed-forward command
    // suffices until the optional dynamic standoff servo requests a new solve.
    if(this.feedExtension===null||this.enabled.has('armParallel')) {
      const pistonGap=ext=>dot(sub(localToWorld(armPose(v,this.armMode,ext,this.armControl).brushCenter,this.pose,frame),m),basis.n)-radius;
      let lo=0,hi=a.strokeM;
      if(pistonGap(lo)<=-contactDeflection)hi=0;
      else if(pistonGap(hi)>=-contactDeflection)lo=hi;
      else for(let i=0;i<12;i++){
        const mid=(lo+hi)/2;
        if(pistonGap(mid)>-contactDeflection)lo=mid;else hi=mid;
      }
      this.feedExtension=(lo+hi)/2;
    }
    this.armExtensionM=advance(this.armExtensionM,this.feedExtension,.65*dt);
    const arm=armPose(v,this.armMode,this.armExtensionM,this.armControl??undefined);
    const start=localToWorld(arm.brushA,this.pose,frame),end=localToWorld(arm.brushB,this.pose,frame);
    this.gap=dot(sub(localToWorld(arm.brushCenter,this.pose,frame),m),basis.n)-radius;
    const inward=sub(localToWorld(arm.inward,this.pose,frame),this.pose);
    this.angle=Math.acos(clamp(dot(inward,basis.n),-1,1));
    let coverage=this.surfaces.get(m.id);
    if(!coverage){coverage=new SurfaceCoverage(m);this.surfaces.set(m.id,coverage);}
    if(this.angle<=3*Math.PI/180)coverage.paint(m,basis,start,end,radius);
    this.lastSurface=m.id;
    if(coverage.count===coverage.bits.length) {
      this.completed.add(m.id);
      this.completedArea+=coverage.area;
      this.surfaces.delete(m.id);
    }
  }

  step(dt,nearMirrors=[],sensorMask=(1<<this.scene.sensors.length)-1) {
    if(!Number.isFinite(dt)||dt<0||dt>10)throw new RangeError('交互步长须介于 0 与 10 秒');
    if(!dt||this.done||!this.enabled.size)return this.snapshot();
    const local=this.needsNearbyMirrors?Array.from(nearMirrors):[];
    const steps=Math.ceil(dt/stepLimit);
    for(let i=0;i<steps&&!this.done;i++)this.tick(dt/steps,local,sensorMask);
    return this.snapshot();
  }

  tick(dt,near,sensorMask) {
    const on=this.enabled, scene=this.scene, vehicle=scene.vehicle;
    for(const id of on)this.counts[id]++;
    this.waiting=[];this.gap=null;this.angle=null;this.bowHit=null;
    for(const spec of INTERACTIONS) {
      if(on.has(spec.id)&&spec.requires.some(id=>!on.has(id)))
        this.waiting.push(spec.label+'缺少'+spec.requires.filter(id=>!on.has(id)).map(id=>INTERACTIONS.find(s=>s.id===id).label).join('、'));
    }
    if(on.has('ground')) {
      this.pose=terrainPose(scene,this.pose);
      this.roughness=this.pose.roughnessM;
      if(this.roughness==null)this.waiting.push('场景未提供地形高程');
    }
    const frame=on.has('bow') || on.has('telescope') ? vehicleFrame(this.pose) : null;
    this.active=this.needsNearbyMirrors?near.filter(m=>(m.x-this.pose.x)**2+(m.y-this.pose.y)**2<=2500):[];
    const routeTarget=on.has('navigation')?routePose(scene.route,Math.min(this.end,this.meters+4)):null;
    // Broad sensing uses exactly the same occupied leaf/frustum intersection
    // as the OctoMap view. Only reflective faces visible from this side can be acquired.
    const visible=this.observation?this.observation.sense(this.pose,this.active,sensorMask)
      .filter(m=>dot(sub(this.pose,m),face(m).n)>=-.1):[];
    const probes=on.has('bow')?scene.sensors.filter((_,i)=>sensorMask&(1<<i)):[];
    if(probes.length)this.bowHit=bowStop(this.active,probes,frame,this.pose,vehicle);
    if(on.has('nextMirror')&&this.target===null)this.acquire(visible,routeTarget?.yaw??this.pose.yaw);
    const m=this.active.find(m=>m.id===this.target);
    let seen=this.target!==null?visible.find(m=>m.id===this.target):null;
    if(on.has('currentMirror')&&!on.has('nextMirror')) {
      let best=Infinity;
      for(const row of visible) {
        if(this.completed.has(row.id))continue;
        const d=(row.x-this.pose.x)**2+(row.y-this.pose.y)**2;
        if(d<best){best=d;seen=row;}
      }
    }
    this.current=on.has('currentMirror')?(seen?.id??null):null;
    if(this.bowHit) {this.phase='双弓触发停车';this.speed=0;return;}
    if(this.plan?.stage==='retract') {
      this.phase='收回清洗臂';this.speed=0;
      this.armExtensionM=advance(this.armExtensionM,0,.65*dt);
      if(this.armExtensionM===0){
        this.armMode='stowed';this.armControl=null;
        this.target=null;this.plan=null;
        if(this.completed.size===scene.mirrors.length){this.phase='本段镜面已洗完';this.done=true;}
      }
      return;
    }
    const working=seen && this.current!==null && on.has('telescope') && !this.completed.has(seen.id) &&
      (!this.plan||this.plan.stage==='wash');
    if(working) {
      if(this.previousId!==seen.id)this.feedExtension=null;
      this.previousId=seen.id;
      this.articulate(seen,dt,frame);
    } else if(on.has('telescope')&&on.has('currentMirror')) {
      this.armExtensionM=advance(this.armExtensionM,0,.65*dt);
      if(this.armExtensionM===0){this.armMode='stowed';this.armControl=null;}
    }
    let nextPose=null;
    const limit=on.has('ground')?1/(1+5*(this.roughness??0)):1;
    if(this.plan) {
      const p=this.plan;
      this.lost=seen?0:this.lost+dt;
      if(!m||this.lost>1.5||p.stage==='wash'&&!seen){
        this.phase='等待重新感知目标镜';this.speed=0;return;
      }
      if(this.completed.has(m.id)) {
        this.phase='镜面洗完，准备收臂';p.stage='retract';this.speed=0;
        return;
      }
      const approaching=p.stage==='approach';
      const remaining=approaching?p.entry-p.position:p.exit-p.position;
      if(!approaching) {
        if(!working||this.gap===null){this.phase='靠镜完成，等待清洗臂';this.speed=0;return;}
        const parallelReady=!on.has('brushParallel')||this.angle<.025;
        if(this.gap>.002||this.gap<-.075||!parallelReady){
          this.phase='调整刷头接触';this.speed=0;return;
        }
      }
      this.phase=approaching?'中闭环靠镜':'沿镜面清洗';
      if(remaining<=.00001) {
        if(approaching) {p.stage='wash';this.speed=0;return;}
        this.phase='刷面覆盖不足';this.speed=0;return;
      }
      const movement=driveStep(vehicle,this.speed,limit*(approaching?1.5:.52),dt);
      this.speed=movement.speedMps;
      const derivative=pathAt(m,p,p.position).slope;
      p.position+=Math.min(remaining,movement.distanceM/Math.hypot(1,derivative));
      nextPose=pathAt(m,p,p.position);
    } else if(routeTarget) {
      if(this.meters>=this.end-.03||Math.hypot(routeTarget.x-this.pose.x,routeTarget.y-this.pose.y)<.03) {
        this.phase='已到路段终点';this.done=true;this.speed=0;return;
      }
      const heading=Math.atan2(routeTarget.y-this.pose.y,routeTarget.x-this.pose.x);
      const movement=driveStep(vehicle,this.speed,limit*1.8,dt);
      this.speed=movement.speedMps;
      const distance=Math.min(movement.distanceM,Math.hypot(routeTarget.x-this.pose.x,routeTarget.y-this.pose.y));
      const maxYaw=distance/(vehicle.drive.minTurnRadiusM??6);
      const yaw=this.pose.yaw+clamp(difference(heading,this.pose.yaw),-maxYaw,maxYaw);
      nextPose={x:this.pose.x+Math.cos(yaw)*distance,y:this.pose.y+Math.sin(yaw)*distance,yaw};
      this.phase=on.has('nextMirror')?'沿线寻找下一面镜':'大闭环循迹';
    } else {
      this.phase=working?'当前镜面作业':on.has('nextMirror')?'等待可接近的镜面':'原位交互';this.speed=0;
    }
    if(nextPose) {
      if(probes.length && this.active.length) {
        const dx=nextPose.x-this.pose.x,dy=nextPose.y-this.pose.y;
        const dyaw=difference(nextPose.yaw,this.pose.yaw);
        const sweep=Math.hypot(dx,dy)+Math.abs(dyaw)*vehicle.length/2;
        const steps=Math.max(1,Math.ceil(sweep/Math.max(.015,BOW_TUBE_RADIUS*Math.min(1,truckScale(vehicle).x))));
        for(let i=1;i<=steps;i++) {
          const t=i/steps;
          const future={...this.pose,x:this.pose.x+t*dx,y:this.pose.y+t*dy,yaw:this.pose.yaw+t*dyaw};
          this.bowHit=bowStop(this.active,probes,vehicleFrame(future),future,vehicle);
          if(this.bowHit) {
            if(this.plan) this.plan.position=dot(sub(this.pose,m),this.plan.tangent);
            this.phase='双弓预判触镜停车';this.speed=0;return;
          }
        }
      }
      this.pose={...this.pose,x:nextPose.x,y:nextPose.y,yaw:nextPose.yaw};
      this.meters=this.station();
      this.pose.z=routePose(scene.route,this.meters).z;
      if(on.has('ground'))this.pose=terrainPose(scene,this.pose);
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
    return {pose:{...this.pose},meters:this.meters,armMode:this.armMode,armExtensionM:this.armExtensionM,
      armControl:this.armControl?{...this.armControl}:null,phase:this.phase,targetId:this.target,observedId:this.current,
      completedIds:[...this.completed],coverage:this.completed.has(focus)?1:this.surfaces.get(focus)?.fraction??0,cleanedAreaM2:area,
      gapM:this.gap,parallelErrorRad:this.angle,groundRoughnessM:this.roughness,bowHit:this.bowHit,
      counts:{...this.counts},waiting:[...this.waiting],done:this.done,swaths};
  }
}
