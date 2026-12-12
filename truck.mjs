import {armPose,armCapsules,counterweightCorners,DEFAULT_COUNTERWEIGHT} from './arm-geometry.mjs';

// All positions are in metres in the vehicle frame (+X forwards, +Y left).
// Proportions follow the wheel-truck photographs; dimensions and energy ratings are template values.
export const TRUCK_SIZE = Object.freeze({length:9.6,width:2.55,height:3.45});
// The short cab leaves a bay for the swept tail of the slewing counterweight.
// These are reference-truck design coordinates, pending as-built measurement.
export const CAB_REAR_X=2.42;
const rad = degrees => degrees * Math.PI / 180;

// Reference truck coordinates, shared by the rendered front probes and contact sensing.
export const BOW_TUBE_RADIUS = .047;
const bowProfile = [[4.44,1.46,.67],[4.45,1.52,.86],[4.44,1.53,1.54],
  [4.42,1.53,2.38],[4.39,1.53,3.42],[4.34,1.52,3.79],[4.26,1.51,3.98]];
export function bowTube(side, scale={x:1,y:1,z:1}, insetM=0) {
  return bowProfile.map(([x,y,z])=>({x:x*scale.x,y:side*(y*scale.y-insetM),z:z*scale.z}));
}

function checkBowInset(insetM) {
  if(!Number.isFinite(insetM) || insetM<0 || insetM>.030)throw RangeError('双弓单侧内移量须为 0 至 0.030 米');
}

// Apply an absolute, per-side displacement to a normalized scene before
// constructing the sensor registry. Only the original probe mounts follow it.
export function withBowInset(scene,insetM=0) {
  checkBowInset(insetM);
  const vehicle={...scene.vehicle,bowInsetM:insetM};
  const before=truckSensors(scene.vehicle),after=truckSensors(vehicle);
  const sensors=scene.sensors.map(sensor=>{
    const side=sensor.bowSide??sensor.id;
    if(side!=='left' && side!=='right')return sensor;
    const mount=before.find(s=>s.id===side);
    if(['x','y','z'].some(k=>Math.abs(sensor[k]-mount[k])>1e-8))return sensor;
    return {...sensor,y:after.find(s=>s.id===side).y};
  });
  vehicle.transportWidth=transportWidth(vehicle,sensors);
  return {...scene,vehicle,sensors};
}

function measured(value, keys, label) {
  if (!value || typeof value !== 'object' || !keys.every(k => Number.isFinite(value[k]))) {
    throw Error('车辆'+label+'参数无效');
  }
  return value;
}

function bounds(value, keys, label) {
  measured(value, keys, label);
  if (keys.some(k => value[k]<=0)) throw Error('车辆'+label+'尺寸或容量需大于零');
}

export function truckScale(v) {
  return {x:v.length/TRUCK_SIZE.length,y:v.width/TRUCK_SIZE.width,z:v.height/TRUCK_SIZE.height};
}

// Rim centre in body coordinates. The vertical neck sits outboard of the
// left handrail, leaving the centreline free for the folded boom and brush.
export function waterInlet(vehicle) {
  const t=vehicle.tank,sx=t.length/4.38,sy=t.width/2.28,sz=t.height/1.68;
  const x=t.x+.84*sx,y=t.y+.79*sy,z=t.z+.96*sz;
  const scale=Math.min(sx,sy,1),radiusM=.15*scale,insertionM=.12*sz;
  const arm=vehicle.arm && armPose(vehicle,'stowed');
  let top=Math.max(t.z+1.08*sz,4.08*vehicle.height/TRUCK_SIZE.height),clear=true;
  // Conservative horizontal clearance for the entire descent column,
  // including the outer sleeve, socket alignment tolerance and guide ring.
  const reach=radiusM+.05;
  if(arm) {
    for(const [a,b,r] of armCapsules(arm)) {
      top=Math.max(top,a.z+r,b.z+r);
      const dx=b.x-a.x,dy=b.y-a.y;
      const f=Math.min(1,Math.max(0,((x-a.x)*dx+(y-a.y)*dy)/(dx*dx+dy*dy || 1)));
      if(Math.hypot(x-a.x-f*dx,y-a.y-f*dy)<r+reach)clear=false;
    }
    if(arm.counterweight) {
      const corners=counterweightCorners(arm.counterweight);
      top=Math.max(top,...corners.map(p=>p.z));
      if(['x','y'].every(k=>Math.min(...corners.map(p=>p[k]))-reach<=(k==='x'?x:y) &&
                          Math.max(...corners.map(p=>p[k]))+reach>=(k==='x'?x:y)))clear=false;
    }
  }
  return {x,y,z,radiusM,nozzleRadiusM:.062*scale,insertionM,clear,
    retractedHeightM:Math.max(5.05,top+.45),alignmentTravelM:1.40*sy};
}

// Right-handed vehicle frame. Positive pitch raises the nose, positive roll the left side.
export function vehicleFrame({yaw=0,pitch=0,roll=0}) {
  const c=Math.cos(yaw), s=Math.sin(yaw), cp=Math.cos(pitch), sp=Math.sin(pitch);
  const cr=Math.cos(roll), sr=Math.sin(roll);
  return {
    forward:{x:c*cp, y:s*cp, z:sp},
    left:{x:-s*cr-c*sp*sr, y:c*cr-s*sp*sr, z:cp*sr},
    up:{x:s*sr-c*sp*cr, y:-c*sr-s*sp*cr, z:cp*cr}
  };
}

export function localToWorld(p,pose,{forward,left,up}=vehicleFrame(pose)) {
  return {
    x:pose.x+p.x*forward.x+p.y*left.x+p.z*up.x,
    y:pose.y+p.x*forward.y+p.y*left.y+p.z*up.y,
    z:(pose.z??0)+p.x*forward.z+p.y*left.z+p.z*up.z
  };
}

export function truckSensors(vehicle) {
  const s=truckScale(vehicle);
  const bowY=1.41-(vehicle.bowInsetM??0)/s.y;
  const make=(id,label,x,y,z,yaw,pitch,hfov,vfov,range,color) =>
    ({id,label,x:x*s.x,y:y*s.y,z:z*s.z,yaw:rad(yaw),pitch:rad(pitch),hfov:rad(hfov),vfov:rad(vfov),range,color});
  return [
    make('forward','前向感知',3.58,0,3.43,0,-7,78,29,16,'#40c5c1'),
    make('left','左弓探障',4.42,bowY,2.38,32,-8,85,35,12,'#e3a95b'),
    make('right','右弓探障',4.42,-bowY,2.38,-32,-8,85,35,12,'#788fe6'),
    {...make('left-work','左侧镜面测距',CAB_REAR_X+.12,1.26,2.50,90,0,126,86,12,'#9576b8'),mount:'cab-pillar'},
    {...make('right-work','右侧镜面测距',CAB_REAR_X+.12,-1.26,2.50,-90,0,126,86,12,'#739756'),mount:'cab-pillar'}
  ];
}

// Transit envelope with arm stowed. The outboard probe tubes and collars extend
// 1.585 m from centreline on the reference truck; detector heads sit inboard.
export function transportWidth(vehicle,sensors) {
  const halfBow=Math.max(vehicle.width/2,1.585*truckScale(vehicle).y-(vehicle.bowInsetM??0));
  let left=halfBow, right=-halfBow;
  function register(center,half) {
    left=Math.max(left,center+half);
    right=Math.min(right,center-half);
  }
  register(vehicle.tank.y,vehicle.tank.width/2);
  for(const w of vehicle.wheels) register(w.y,w.width/2);
  for(const b of vehicle.battery?.packs??[]) register(b.y,b.width/2);
  if(vehicle.chargePort) register(vehicle.chargePort.y,.18*truckScale(vehicle).y*Math.abs(Math.cos(vehicle.chargePort.yaw))+.077*Math.abs(Math.sin(vehicle.chargePort.yaw)));
  for(const sensor of sensors) {
    // Project the sensor housing's three oriented axes onto the vehicle lateral axis.
    const sin=Math.abs(Math.sin(sensor.yaw)), cos=Math.abs(Math.cos(sensor.yaw));
    const half=.11*sin*Math.abs(Math.cos(sensor.pitch))+.115*cos+.095*sin*Math.abs(Math.sin(sensor.pitch));
    register(sensor.y,half);
  }
  return left-right;
}

export function normalizeTruck(v) {
  if(v.bowInsetM!==undefined)checkBowInset(v.bowInsetM);
  const s=truckScale(v);
  // Nominal loaded mass and wheel-end drive limits for the configurable truck.
  // A legacy explicit mass is the as-fitted mass of that vehicle. Only the
  // implicit 26-tonne truck rating assumes the standard reference ballast.
  const fittedMassKg=v.arm?.counterweight?.massKg??0;
  const referenceCounterweightMassKg=v.drive?.massKg!==undefined || v.arm==null ? fittedMassKg : DEFAULT_COUNTERWEIGHT.massKg;
  const drive={massKg:26000,referenceCounterweightMassKg,
    maxWheelTorqueNm:3200,grip:.65,brakeDecelMps2:2.0,minTurnRadiusM:6,cruiseMps:3,...v.drive};
  bounds(drive,['massKg','maxWheelTorqueNm','grip','brakeDecelMps2','minTurnRadiusM','cruiseMps'],'底盘运动');
  if(!Number.isFinite(drive.referenceCounterweightMassKg) || drive.referenceCounterweightMassKg<0 ||
    drive.referenceCounterweightMassKg>=drive.massKg) throw Error('车辆基准配重质量应介于零与整车基准质量之间，整车去配重后仍需有正质量');
  v.drive=drive;
  const defaultWheels=[];
  for (const [axle,x] of [3.08,-1.75,-3.17].entries()) {
    for (const side of [1,-1]) {
      defaultWheels.push({id:['front','middle','rear'][axle]+'-'+(side>0?'left':'right'),
        x:x*s.x,y:side*1.075*s.y,radius:.57*s.z,width:.36*s.y,driven:true,steers:axle===0});
    }
  }
  const wheels=v.wheels ?? defaultWheels;
  if (!Array.isArray(wheels) || !wheels.length || wheels.length>32) throw Error('车轮布置数量需为 1 至 32');
  const leadingAxle=Math.max(...wheels.map(w=>w?.x));
  const wheelIds=new Set();
  v.wheels=wheels.map((w,i)=>{
    measured(w,['x','y'],'车轮');
    const wheel={id:'wheel-'+i,radius:.57*s.z,width:.36*s.y,steers:w.x===leadingAxle,driven:true,...w};
    bounds(wheel,['radius','width'],'车轮');
    if(wheel.maxTorqueNm!==undefined) bounds(wheel,['maxTorqueNm'],'轮端扭矩');
    if(typeof wheel.id!=='string'||!wheel.id||wheelIds.has(wheel.id)||
       typeof wheel.driven!=='boolean'||typeof wheel.steers!=='boolean') throw Error('车轮编号或驱动、转向配置无效');
    wheelIds.add(wheel.id);
    return wheel;
  });
  const tank={x:-1.94*s.x,y:0,z:2.38*s.z,length:4.38*s.x,width:2.28*s.y,height:1.68*s.z,
    capacityL:10000*s.x*s.y*s.z,...v.tank};
  measured(tank,['x','y','z'],'水箱');bounds(tank,['length','width','height','capacityL'],'水箱');
  v.tank=tank;
  if(v.battery!==null) {
    const battery={capacityKWh:240,initialSoc:.4,...v.battery};
    bounds(battery,['capacityKWh'],'电池');
    if(!Number.isFinite(battery.initialSoc)||battery.initialSoc<0||battery.initialSoc>1) throw Error('电池初始荷电比例需为 0 至 1');
    const packs=battery.packs ?? [1,-1].map(n=>({x:.66*s.x,y:n*.945*s.y,z:.96*s.z,
      length:2.30*s.x,width:.55*s.y,height:.66*s.z}));
    if(!Array.isArray(packs)||!packs.length||packs.length>16) throw Error('电池箱布置数量需为 1 至 16');
    battery.packs=packs.map(pack=>{
      measured(pack,['x','y','z'],'电池箱');bounds(pack,['length','width','height'],'电池箱');
      return {...pack};
    });
    v.battery=battery;
  }
  if(v.chargePort!==null) {
    const port={x:.66*s.x,y:1.245*s.y,z:1.05*s.z,yaw:Math.PI/2,...v.chargePort};
    measured(port,['x','y','z','yaw'],'充电口');
    v.chargePort=port;
  }
  return v;
}

// drive.massKg is the operating mass including the specified reference ballast.
// An explicitly unballasted weighbridge reading uses referenceCounterweightMassKg=0.
function unballastedMass(vehicle,fittedMassKg) {
  // Direct driveStep callers may supply only drive and wheels, bypassing
  // scene normalisation. Their existing mass is likewise the as-fitted total.
  return vehicle.drive.massKg-(vehicle.drive.referenceCounterweightMassKg??fittedMassKg);
}

export function vehicleMassProperties(vehicle,geometry=vehicle.arm?armPose(vehicle):null) {
  const box=geometry?.counterweight;
  const unballastedMassKg=unballastedMass(vehicle,box?.massKg??0);
  const baseInertia=vehicle.arm?.servo?.slewInertiaKgM2??0;
  if(!box) return {unballastedMassKg,operatingMassKg:unballastedMassKg,slewInertiaKgM2:baseInertia,counterweight:null};
  const {massKg,centerOfMass,size,axes}=box;
  const {length:l,width:w,height:h}=size;
  const [a,b,c]=axes;
  // Equivalent cuboid's principal moments at its configured mass centre,
  // projected onto the vehicle-vertical turntable axis through the shoulder.
  const centroidalInertiaKgM2=massKg/12*((w*w+h*h)*a.z*a.z+(l*l+h*h)*b.z*b.z+(l*l+w*w)*c.z*c.z);
  const dx=centerOfMass.x-geometry.shoulder.x,dy=centerOfMass.y-geometry.shoulder.y;
  const parallelAxisInertiaKgM2=massKg*(dx*dx+dy*dy);
  const slewInertiaKgM2=centroidalInertiaKgM2+parallelAxisInertiaKgM2;
  // Level ground, two support groups. Equalised rear axles share the rear
  // group's reaction. These are ballast-only increments over the bare truck.
  const [frontX,...rearAxles]=[...new Set(vehicle.wheels.map(wheel=>wheel.x))].sort((x,y)=>y-x);
  let frontAxleGroupN=null,rearAxleGroupN=null;
  if(rearAxles.length) {
    const rearX=rearAxles.reduce((sum,x)=>sum+x,0)/rearAxles.length;
    frontAxleGroupN=massKg*9.81*(centerOfMass.x-rearX)/(frontX-rearX);
    rearAxleGroupN=massKg*9.81-frontAxleGroupN;
  }
  return {unballastedMassKg,operatingMassKg:unballastedMassKg+massKg,
    slewInertiaKgM2:baseInertia+slewInertiaKgM2,counterweight:{massKg,centerOfMass:{...centerOfMass},
      centroidalInertiaKgM2,parallelAxisInertiaKgM2,slewInertiaKgM2,
      longitudinalMassMomentKgM:massKg*centerOfMass.x,frontAxleGroupN,rearAxleGroupN}};
}

// Arc length is projected along each axle's rolling direction. A tandem's fixed wheels
// can scrub laterally; their reported roll contains only the longitudinal component.
export function wheelTravel(vehicle,from,to) {
  const da=Math.atan2(Math.sin(to.yaw-from.yaw),Math.cos(to.yaw-from.yaw));
  const mid=from.yaw+da/2, dx=to.x-from.x, dy=to.y-from.y;
  // Recover body arc length from the endpoint chord, including backwards motion.
  const arc=Math.abs(da)<1e-7 ? 1 : da/(2*Math.sin(da/2));
  const longitudinal=(dx*Math.cos(mid)+dy*Math.sin(mid))*arc;
  const lateral=(-dx*Math.sin(mid)+dy*Math.cos(mid))*arc;
  const driven=vehicle.wheels.filter(w=>w.driven).length;
  return vehicle.wheels.map(w=>{
    const along=longitudinal-da*w.y, across=lateral+da*w.x;
    const reverse=along<0?-1:1;
    const steer=w.steers && (along!==0 || across!==0) ? Math.atan2(reverse*across,reverse*along) : 0;
    const travel=w.steers ? reverse*Math.hypot(along,across) : along;
    return {id:w.id,deltaAngle:travel/w.radius,steer,driveShare:w.driven ? 1/driven : 0};
  });
}

// Stowed travel and distant run-in. Distances come from the tracked route and
// sensor observations. Never use a panel's scene coordinates as a brake cue.
// With one control tick reserved, solve v*dt + (v²-u²)/(2*b) <= distance.
export function cruiseTarget(vehicle,{remainingM=Infinity,mirrorM=Infinity,turnRad=0,dt=.1}={}) {
  const d=vehicle.drive,brake=Math.min(d.brakeDecelMps2,d.grip*9.81);
  const lead=brake*dt;
  const approach=(distance,u)=>Math.max(u,Math.sqrt(u*u+2*brake*Math.max(0,distance)+lead*lead)-lead);
  // 4 m look-ahead. Ease down to the previous low-speed regime at bends.
  const turn=Math.abs(Math.atan2(Math.sin(turnRad),Math.cos(turnRad)));
  const bendLimit=d.cruiseMps-(d.cruiseMps-1.5)*Math.max(0,Math.min(1,(turn-.05)/.20));
  return Math.min(d.cruiseMps,bendLimit,approach(remainingM,0),approach(mirrorM-5,1.5));
}

// A level-ground longitudinal bench. Gravity is shared equally by the configured
// wheels. Each driven wheel supplies force up to both its motor and adhesion limits.
// Braking acts on all wheels. No drag or grade is applied during constant-speed travel.
export function driveStep(vehicle,speedMps,targetMps,dt) {
  if (![speedMps,targetMps,dt].every(Number.isFinite) || dt<0) throw Error('车辆速度及时间步长无效');
  const d=vehicle.drive;
  const fittedMassKg=vehicle.arm?.counterweight?.massKg??0;
  const operatingMassKg=unballastedMass(vehicle,fittedMassKg)+fittedMassKg;
  const wheelLimitN=d.grip*operatingMassKg*9.81/vehicle.wheels.length;
  const forces=vehicle.wheels.map(w=>w.driven ? Math.min(wheelLimitN,(w.maxTorqueNm??d.maxWheelTorqueNm)/w.radius) : 0);
  const totalN=forces.reduce((sum,f)=>sum+f,0);
  const accel=totalN/operatingMassKg, brake=Math.min(d.brakeDecelMps2,d.grip*9.81);
  let v=speedMps, time=dt, distanceM=0, driveSeconds=0;
  function accelerateTo(target,rate,traction) {
    const sign=Math.sign(target-v);
    if (!time || !sign || !rate) return;
    const duration=Math.min(time,Math.abs(target-v)/rate);
    const next=duration===Math.abs(target-v)/rate ? target : v+sign*rate*duration;
    distanceM+=(v+next)*.5*duration;
    if(traction) driveSeconds+=sign*duration;
    time-=duration;
    v=next;
  }
  // A reversal must brake to rest before the motors pull in the new direction.
  if(v*targetMps<0) accelerateTo(0,brake,false);
  if(time && v*targetMps>=0) {
    const pulling=Math.abs(targetMps)>Math.abs(v);
    accelerateTo(targetMps,pulling?accel:brake,pulling);
  }
  distanceM+=time*v;
  const duty=dt ? driveSeconds/dt : 0;
  return {speedMps:v,distanceM,driveForceN:totalN*duty,
    wheelTorqueNm:forces.map((f,i)=>f*vehicle.wheels[i].radius*duty)};
}
