// Vehicle frame: +X forward, +Y left, +Z up. Linear dimensions in m, angles in radians.
const rad = degrees => degrees * Math.PI / 180;
export const ARM_MODES = Object.freeze(['stowed', 'right-low', 'right-high', 'left-low', 'left-high']);
export const ARM_DEFAULTS = Object.freeze({
  reference: 'SRB-GA-001 Rev C · C_01 / C_02 / C_03',
  mountX: 0, mountY: 0,
  // Render mounting interface on the prototype wheeled frame. The tracked reference carries a different deck.
  mountZ: 1.20,
  // Conservative radius proxies bounding the illustrative mast, box beam and wrist link.
  mastRadius: .42, boomRadius: .20, wristRadius: .11,
  shoulderZ: 3.785, pinLength: 3.530, wristOffset: 0.30, brushLength: 2.80, brushDiameter: 0.30,
  panelTilt: rad(80), lowCenterZ: 2.155, highCenterZ: 4.136,
  stowPitch: rad(-36), stowRoll: rad(38)
});

export function normalizeArm(overrides) {
  if (overrides === null) return null;
  if (overrides !== undefined && (!overrides || typeof overrides !== 'object' || Array.isArray(overrides))) {
    throw new TypeError('机械臂配置应为对象或 null');
  }
  const a = {...ARM_DEFAULTS, ...overrides};
  for (const key of Object.keys(ARM_DEFAULTS)) {
    if (key !== 'reference' && !Number.isFinite(a[key])) throw new Error('机械臂参数无效：' + key);
  }
  if (['pinLength','wristOffset','brushLength','brushDiameter','shoulderZ','mastRadius','boomRadius','wristRadius'].some(k => a[k] <= 0 || a[k] > 50)
    || [a.mountX,a.mountY,a.mountZ].some(v => Math.abs(v) > 100) || a.mountZ < 0 || a.mountZ >= a.shoulderZ
    || a.panelTilt <= 0 || a.panelTilt > Math.PI/2 || Math.abs(a.stowRoll) > Math.PI/2 || Math.abs(a.stowPitch) > Math.PI/2
    || a.lowCenterZ <= 0 || a.highCenterZ < a.lowCenterZ) throw new Error('机械臂尺寸、安装位或角度超出可用范围');
  const wristLift = a.wristOffset * Math.cos(a.panelTilt);
  if ([a.lowCenterZ,a.highCenterZ].some(z => Math.abs(z + wristLift - a.shoulderZ) > a.pinLength)) {
    throw new Error('刷辊工位高度超出肩腕销距可达范围');
  }
  return a;
}

const point = (x,y,z) => ({x,y,z});
function shifted(p, axis, distance) {
  return point(p.x + distance*axis.x, p.y + distance*axis.y, p.z + distance*axis.z);
}

export function armPose(vehicle, mode = 'stowed') {
  if (!ARM_MODES.includes(mode)) throw new Error('未知机械臂工位：' + mode);
  const arm = normalizeArm(vehicle.arm);
  if (!arm) return null;
  const base = point(arm.mountX,arm.mountY,arm.mountZ);
  const shoulder = point(base.x,base.y,arm.shoulderZ);
  let wrist, brushCenter, axis, pitch, yaw;
  if (mode === 'stowed') {
    pitch = arm.stowPitch;
    yaw = Math.PI;
    wrist = shifted(shoulder,point(-Math.cos(pitch),0,Math.sin(pitch)),arm.pinLength);
    brushCenter = shifted(wrist,point(-1,0,0),arm.wristOffset);
    axis = point(0,-Math.cos(arm.stowRoll),Math.sin(arm.stowRoll));
  } else {
    const side = mode.startsWith('left') ? 1 : -1;
    const z = mode.endsWith('high') ? arm.highCenterZ : arm.lowCenterZ;
    // The brush axis leans away from the vehicle at its upper end; the wrist is
    // inward of the brush by one panel normal. C_02 quotes rounded pitch angles,
    // so solve from the tabulated brush heights to preserve the exact pin length.
    const normal = point(0,side * Math.sin(arm.panelTilt),-Math.cos(arm.panelTilt));
    axis = point(0,side * Math.cos(arm.panelTilt),Math.sin(arm.panelTilt));
    const dz = z - normal.z * arm.wristOffset - shoulder.z;
    pitch = Math.asin(dz / arm.pinLength);
    yaw = side * Math.PI / 2;
    wrist = point(shoulder.x,shoulder.y + side * Math.cos(pitch) * arm.pinLength,shoulder.z + dz);
    brushCenter = shifted(wrist,normal,arm.wristOffset);
  }
  return {mode,base,shoulder,wrist,brushCenter,axis,pitch,yaw,
    mastRadius:arm.mastRadius, boomRadius:arm.boomRadius, wristRadius:arm.wristRadius,
    brushA:shifted(brushCenter,axis,-arm.brushLength/2),
    brushB:shifted(brushCenter,axis,arm.brushLength/2),brushRadius:arm.brushDiameter/2};
}
