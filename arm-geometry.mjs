// Vehicle frame: +X forward, +Y left, +Z up. Linear dimensions in m, angles in radians.
const rad = degrees => degrees * Math.PI / 180;
const trackedRef = 'SRB-GA-001 Rev C · C_01 / C_02 / C_03';
const shortWheelRef = '轮式原车照片 01–04（收纳）· SRB-GA-001 Rev C（作业尺寸）';
const tilt = rad(80);
// Provisional single-stage geometry. The outer sleeve spans 82% of the closed pin distance.
// Ten percent of the closed pin distance remains engaged at the full configured stroke.
const sleeveFraction = .82, fullStrokeEngagement = .10;
export const ARM_MODES = Object.freeze(['stowed', 'right-low', 'right-high', 'left-low', 'left-high']);
export const ARM_DEFAULTS = Object.freeze({
  reference: '轮式原车照片 01–04（长刷及收纳）· Rev C 肩腕销距',
  // Estimated from the wheeled vehicle photographs; work link dimensions below use the Rev C drawing.
  mountX: 1.02, mountY: 0, mountZ: 1.35, shoulderForward: .24,
  // Conservative radius proxies bounding the illustrative mast, box beam and wrist link.
  mastRadius: .42, boomRadius: .20, wristRadius: .11,
  shoulderZ: 3.785, pinLength: 3.530, strokeM: 1.20, wristOffset: 0.30, brushLength: 5.30, brushDiameter: 0.30,
  guardLength: 5.56, headLength: 6.10, mountLead: .34,
  panelTilt: tilt, lowCenterZ: .78+2.65*Math.sin(tilt), highCenterZ: 1.53+2.65*Math.sin(tilt),
  stowPitch: rad(3), stowRoll: 0
});

// Lumped actuator parameters for the bench. Commands are integrated in simulation
// time; forces and torques apply to effective moving mass and reflected inertia.
export const ARM_SERVO_DEFAULTS=Object.freeze({
  slideMassKg:240,slideStiffnessNpm:1100,slideDampingNsPm:1030,
  maxSlideForceN:120,maxSlideSpeedMps:.38,contactSpeedMps:.075,
  slewInertiaKgM2:1200,slewStiffnessNmPerRad:3600,slewDampingNmsPerRad:4150,
  maxSlewTorqueNm:450,maxSlewRateRadS:.42,approachGapM:.14,contactHoldS:.6,
  transferMaxSpacingM:18,transferClearanceM:.08,transferMaxSpeedMps:.65
});

// Estimated wheel-truck ballast in the upper carriage frame, relative to the
// shoulder slew axis. Dimensions are metres and mass is kilograms.
export const DEFAULT_COUNTERWEIGHT=Object.freeze({
  massKg:450, size:Object.freeze({length:.76,width:.68,height:.64}),
  offset:Object.freeze({x:-.47,y:0,z:-.57}), comOffset:Object.freeze({x:0,y:0,z:0})
});

function normalizeCounterweight(raw) {
  if(raw===null)return null;
  if(raw===undefined || raw===DEFAULT_COUNTERWEIGHT)return DEFAULT_COUNTERWEIGHT;
  const record=v=>v && typeof v==='object' && !Array.isArray(v);
  if(!record(raw))throw new TypeError('配重配置应为对象或 null');
  const weight={massKg:raw.massKg===undefined?DEFAULT_COUNTERWEIGHT.massKg:raw.massKg};
  if(!Number.isFinite(weight.massKg) || weight.massKg<=0)throw new RangeError('配重质量应大于零');
  for(const key of ['size','offset','comOffset']) {
    if(raw[key]!==undefined && !record(raw[key]))throw new TypeError('配重尺寸与位置应为对象');
    weight[key]={...DEFAULT_COUNTERWEIGHT[key],...raw[key]};
    if(!Object.values(weight[key]).every(Number.isFinite))throw new RangeError('配重尺寸与位置需为有限值');
  }
  for(const [axis,dimension] of [['x','length'],['y','width'],['z','height']]) {
    const extent=weight.size[dimension];
    if(extent<=0 || extent>50 || Math.abs(weight.offset[axis])>100 || Math.abs(weight.comOffset[axis])>extent/2)
      throw new RangeError('配重尺寸、安装位置或重心超出范围');
  }
  return weight;
}

export function normalizeArm(overrides) {
  if (overrides === null) return null;
  if (overrides !== undefined && (!overrides || typeof overrides !== 'object' || Array.isArray(overrides))) {
    throw new TypeError('机械臂配置应为对象或 null');
  }
  const a = {...ARM_DEFAULTS, ...overrides};
  a.counterweight=normalizeCounterweight(overrides?.counterweight);
  a.servo={...ARM_SERVO_DEFAULTS,...overrides?.servo};
  if (Object.keys(ARM_SERVO_DEFAULTS).some(key=>!Number.isFinite(a.servo[key]) || a.servo[key]<=0))
    throw new RangeError('Invalid arm servo parameter');
  const availableStroke = (sleeveFraction-fullStrokeEngagement)*a.pinLength;
  if (overrides?.strokeM === undefined) {
    a.strokeM = overrides?.reference === trackedRef ? 0 : Math.min(ARM_DEFAULTS.strokeM,availableStroke);
  }
  const shortTemplate = overrides?.reference === trackedRef || overrides?.reference === shortWheelRef;
  if (shortTemplate && overrides?.brushLength === undefined) a.brushLength = 2.80;
  const scale = a.brushLength/ARM_DEFAULTS.brushLength, r = a.brushDiameter/2;
  a.guardLength = overrides?.guardLength ?? (shortTemplate ? a.brushLength+.60*r : ARM_DEFAULTS.guardLength*scale);
  a.headLength = overrides?.headLength ?? (shortTemplate ? a.guardLength+1.26*r : a.guardLength+.54*scale);
  a.mountLead = overrides?.mountLead ?? (shortTemplate ? 0 : ARM_DEFAULTS.mountLead*scale);
  // Wheel-truck bands place the lower end of the active bristles 0.78 / 1.53 m above ground.
  const halfRise = a.brushLength/2*Math.sin(a.panelTilt);
  a.lowCenterZ = overrides?.lowCenterZ ?? (shortTemplate ? 2.155 : .78+halfRise);
  a.highCenterZ = overrides?.highCenterZ ?? (shortTemplate ? 4.136 : 1.53+halfRise);
  // Previously exported factory scenes contain the tracked drawing's default aft/down pose.
  // Replace this obsolete preset while retaining explicit custom joint angles.
  if (overrides?.reference === trackedRef
    && overrides.stowPitch === rad(-36) && overrides.stowRoll === rad(38)) {
    a.stowPitch = ARM_DEFAULTS.stowPitch;
    a.stowRoll = ARM_DEFAULTS.stowRoll;
    a.reference = ARM_DEFAULTS.reference;
  }
  for (const key of Object.keys(ARM_DEFAULTS)) {
    if (key !== 'reference' && !Number.isFinite(a[key])) throw new Error('机械臂参数无效：' + key);
  }
  if (['pinLength','wristOffset','brushLength','brushDiameter','guardLength','headLength','shoulderZ','mastRadius','boomRadius','wristRadius'].some(k => a[k] <= 0 || a[k] > 50)
    || a.guardLength < a.brushLength || a.headLength <= a.guardLength || Math.abs(a.mountLead) > a.brushLength/2
    || [a.mountX,a.mountY,a.mountZ,a.shoulderForward].some(v => Math.abs(v) > 100) || a.mountZ < 0 || a.mountZ >= a.shoulderZ
    || a.panelTilt <= 0 || a.panelTilt > Math.PI/2 || Math.abs(a.stowRoll) > Math.PI/2 || Math.abs(a.stowPitch) > Math.PI/2
    || a.lowCenterZ <= 0 || a.highCenterZ < a.lowCenterZ) throw new Error('机械臂尺寸、安装位或角度超出可用范围');
  const wristLift = a.wristOffset * Math.cos(a.panelTilt) - a.mountLead * Math.sin(a.panelTilt);
  if ([a.lowCenterZ,a.highCenterZ].some(z => Math.abs(z + wristLift - a.shoulderZ) > a.pinLength)) {
    throw new Error('刷辊工位高度超出肩腕销距可达范围');
  }
  if (a.strokeM < 0 || a.strokeM > availableStroke) throw new Error('伸缩行程超出外套可容纳的单级内臂长度');
  if(a.lowCenterZ - a.guardLength/2*Math.sin(a.panelTilt) + .60*r*Math.cos(a.panelTilt) <= 2.3*r) {
    throw new Error('下带工位刷头包络落入地面，请调整刷长或工位高度');
  }
  return a;
}

const point = (x,y,z) => ({x,y,z});
function shifted(p, axis, distance) {
  return point(p.x + distance*axis.x, p.y + distance*axis.y, p.z + distance*axis.z);
}

function carriagePoint(origin,axes,offset) {
  const along=k=>origin[k]+offset.x*axes[0][k]+offset.y*axes[1][k]+offset.z*axes[2][k];
  return point(along('x'),along('y'),along('z'));
}

function counterweightPose(config,shoulder,yaw) {
  if(!config)return null;
  const axes=[point(Math.cos(yaw),Math.sin(yaw),0),point(-Math.sin(yaw),Math.cos(yaw),0),point(0,0,1)];
  const center=carriagePoint(shoulder,axes,config.offset);
  return {center,axes,size:config.size,massKg:config.massKg,centerOfMass:carriagePoint(center,axes,config.comOffset)};
}

export function counterweightCorners(box) {
  const corners=[];
  for(const x of [-.5,.5])for(const y of [-.5,.5])for(const z of [-.5,.5])
    corners.push(carriagePoint(box.center,box.axes,{x:x*box.size.length,y:y*box.size.width,z:z*box.size.height}));
  return corners;
}

export function armPose(vehicle, mode = 'stowed', extensionM = 0, aim = null) {
  if (!ARM_MODES.includes(mode)) throw new Error('未知机械臂工位：' + mode);
  const arm = normalizeArm(vehicle.arm);
  if (!arm) return null;
  if (!Number.isFinite(extensionM)) throw new RangeError('伸缩位移必须为有限米数');
  extensionM = Math.max(0,Math.min(arm.strokeM,extensionM));
  const pinDistanceM = arm.pinLength+extensionM;
  const base = point(arm.mountX,arm.mountY,arm.mountZ);
  const shoulder = point(base.x + arm.shoulderForward,base.y,arm.shoulderZ);
  let wrist, brushMount, axis, pitch, yaw,headYaw=0;
  if (mode === 'stowed') {
    pitch = arm.stowPitch;
    yaw = Math.PI;
    wrist = shifted(shoulder,point(-Math.cos(pitch),0,Math.sin(pitch)),pinDistanceM);
    // Rear and front views show the narrow end of the shroud. Its long axis lies
    // along the truck, above the tank. The wrist supports the tool from below.
    axis = point(Math.cos(arm.stowRoll),0,Math.sin(arm.stowRoll));
    brushMount = shifted(wrist,point(-axis.z,0,axis.x),arm.wristOffset);
  } else {
    const side = mode.startsWith('left') ? 1 : -1;
    const requestedTilt = aim?.panelTilt ?? arm.panelTilt;
    const z = aim?.centerZ ?? (mode.endsWith('high') ? arm.highCenterZ : arm.lowCenterZ);
    if (![requestedTilt,z,aim?.headYaw??0].every(Number.isFinite)) throw Error('刷头姿态设定需为有限值');
    const panelTilt = Math.max(0,Math.min(Math.PI/2,requestedTilt));
    // The wrist supports the head off-centre. Solve the pin position from the
    // target brush-band centre, the axial offset and one panel-normal offset.
    // Provisional +/-35 degree wrist-yaw stops for the interaction bench.
    headYaw=Math.max(-rad(35),Math.min(rad(35),aim?.headYaw??0));
    const nx=-side*Math.sin(headYaw),ny=side*Math.cos(headYaw);
    const normal = point(nx*Math.sin(panelTilt),ny*Math.sin(panelTilt),-Math.cos(panelTilt));
    axis = point(nx*Math.cos(panelTilt),ny*Math.cos(panelTilt),Math.sin(panelTilt));
    const minCenter = arm.guardLength/2*axis.z + 2.3*arm.brushDiameter/2;
    const targetZ = aim ? Math.max(minCenter,z) : z;
    const reachZ = targetZ - axis.z * arm.mountLead - normal.z * arm.wristOffset - shoulder.z;
    // A latched shoulder joint is independent of telescope stroke. Tracking
    // a surface instead uses inverse kinematics for its requested tool height.
    if(aim?.boomPitch!=null && (!Number.isFinite(aim.boomPitch)||Math.abs(aim.boomPitch)>Math.PI/2))
      throw new RangeError('大臂俯仰角无效');
    const dz = aim?.boomPitch!=null ? pinDistanceM*Math.sin(aim.boomPitch) : Math.max(-pinDistanceM, Math.min(pinDistanceM, reachZ));
    pitch = aim?.boomPitch ?? Math.asin(dz / pinDistanceM);
    yaw = side * Math.PI / 2;
    wrist = point(shoulder.x,shoulder.y + side * Math.cos(pitch) * pinDistanceM,shoulder.z + dz);
    brushMount = shifted(wrist,normal,arm.wristOffset);
  }
  const deployment=mode==='stowed'?0:aim?.deployment??1;
  if(!Number.isFinite(deployment)||deployment<0||deployment>1)throw new RangeError('Invalid arm deployment');
  if(mode!=='stowed' && deployment<1) {
    // Move over the tank at stow elevation first, then lower the tool after
    // slewing outboard. Blend a complete orthonormal tool frame so the hood
    // turns continuously with the roller and the shoulder-wrist link stays rigid.
    const side=mode.startsWith('left')?1:-1;
    const smooth=x=>{const t=Math.max(0,Math.min(1,x));return t*t*(3-2*t);};
    const swing=deployment;
    const unfold=smooth((deployment-.40)/.60);
    yaw=Math.PI-side*swing*Math.PI/2;
    pitch=arm.stowPitch+(pitch-arm.stowPitch)*unfold;
    wrist=shifted(shoulder,point(Math.cos(yaw)*Math.cos(pitch),Math.sin(yaw)*Math.cos(pitch),Math.sin(pitch)),pinDistanceM);
    const bearing=(side*Math.PI/2+headYaw)*swing;
    const elevation=arm.stowRoll+(Math.asin(axis.z)-arm.stowRoll)*unfold;
    const c=Math.cos(bearing),s=Math.sin(bearing),h=Math.cos(elevation),v=Math.sin(elevation);
    axis=point(c*h,s*h,v);
    const twist=side*Math.PI*unfold, a=Math.cos(twist),b=Math.sin(twist);
    const normal=point(-v*c*a+s*b,-v*s*a-c*b,h*a);
    brushMount=shifted(wrist,normal,arm.wristOffset);
  }
  // The outer tube and the inner slider each have a constant length. Only the
  // part of the slider between the sleeve mouth and the wrist is exposed.
  const boomAxis = point((wrist.x-shoulder.x)/pinDistanceM,(wrist.y-shoulder.y)/pinDistanceM,
    (wrist.z-shoulder.z)/pinDistanceM);
  const sleeveEnd = arm.strokeM ? shifted(shoulder,boomAxis,arm.pinLength*sleeveFraction) : wrist;
  const brushCenter = shifted(brushMount,axis,arm.mountLead);
  const brushRadius = arm.brushDiameter/2;
  const brushA = shifted(brushCenter,axis,-arm.brushLength/2);
  const brushB = shifted(brushCenter,axis,arm.brushLength/2);
  const inward = point((wrist.x-brushMount.x)/arm.wristOffset,(wrist.y-brushMount.y)/arm.wristOffset,
    (wrist.z-brushMount.z)/arm.wristOffset);
  // The photos supply the hood and end-motor layout; shell dimensions are proportional allowances.
  // These capsule bounds cover the pan, folded cheeks, spray bar and the outboard motor.
  const shellA = shifted(brushCenter,axis,-arm.guardLength/2), shellB = shifted(brushCenter,axis,arm.guardLength/2);
  const guardA = shifted(shellA,inward,.60*brushRadius), guardB = shifted(shellB,inward,.60*brushRadius);
  return {mode,deployment,base,shoulder,counterweight:counterweightPose(arm.counterweight,shoulder,yaw),sleeveEnd,wrist,brushMount,brushCenter,axis,pitch,yaw,headYaw,inward,shellA,shellB,
    extensionM,strokeM:arm.strokeM,pinDistanceM,innerBoomRadius:.75*arm.boomRadius,
    brushLength:arm.brushLength,guardLength:arm.guardLength,headLength:arm.headLength,
    mastRadius:arm.mastRadius, boomRadius:arm.boomRadius, wristRadius:arm.wristRadius,
    brushA,brushB,brushRadius,guardA,guardB,guardRadius:2.3*brushRadius,
    motorEnd:shifted(shellB,axis,arm.headLength-arm.guardLength)};
}

// Vehicle-frame capsule endpoints, radius and OctoMap registration bit.
export function armCapsules(arm) {
  const segments = [
    [arm.base,arm.shoulder,arm.mastRadius,1],
    [arm.shoulder,arm.sleeveEnd,arm.boomRadius,2],
    [arm.wrist,arm.brushMount,arm.wristRadius,2],
    [arm.brushA,arm.brushB,arm.brushRadius,4],
    [arm.guardA,arm.guardB,arm.guardRadius,4],
    [arm.shellB,arm.motorEnd,arm.brushRadius*.86,4]
  ];
  if (arm.strokeM > 0) segments.push([arm.sleeveEnd,arm.wrist,arm.innerBoomRadius,8]);
  return segments;
}
