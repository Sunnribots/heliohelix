import {armPose,armCapsules,counterweightCorners} from './arm-geometry.mjs';
import {localToWorld,vehicleFrame} from './truck.mjs';

/** World axes are east/forward X, left Y, up Z, all distances in metres. */
export const MIRROR_RADIUS = 50;
export const RESOLUTION = 0.5;
const MAX_DEPTH = 16;
const BIAS = 1 << 15;
const WORLD_MIN = -BIAS * RESOLUTION;
const ROOT_SIZE = 2 * BIAS * RESOLUTION;
const DISPLAY_DEPTH = 14; // 2 m. The native mirror occupancy grid uses depth 16.
const EPS = 1e-9;
const XYZ = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
const clock = () => performance.now();
const levels = () => Array.from({length: MAX_DEPTH + 1}, () => new Map());
const pack = (x, y, z) => (x * 65536 + y) * 65536 + z;
const unpack = key => [Math.floor(key / 4294967296), Math.floor(key / 65536) % 65536, key % 65536];
const cellSize = depth => ROOT_SIZE / 2 ** depth;
const centre = (coord, size) => WORLD_MIN + (coord + 0.5) * size;
const cellIndex = (coord, size) => Math.floor((coord - WORLD_MIN) / size);
const inWorld = v => Number.isFinite(v) && v >= WORLD_MIN && v < -WORLD_MIN;
const dot = (a, b) => a[0]*b[0] + a[1]*b[1] + a[2]*b[2];
const cross = (a, b) => [a[1]*b[2]-a[2]*b[1], a[2]*b[0]-a[0]*b[2], a[0]*b[1]-a[1]*b[0]];
const minus = (a, b) => a.map((v, i) => v - b[i]);
const bucket = (x, y) => Math.floor(x / MIRROR_RADIUS) + '/' + Math.floor(y / MIRROR_RADIUS);

// Physical points have stable leaf addresses even where the display uses a
// coarser cell or has not instantiated the empty-space field.
const leafAddress = key => MAX_DEPTH+'/'+key;
export function pointCellKey({x,y,z}) {
  const point=[x,y,z];
  return point.every(inWorld) ? leafAddress(pack(...point.map(v=>cellIndex(v,RESOLUTION)))) : null;
}

function decodeCell(address) {
  const match = /^(\d{1,2})\/(\d{1,15})$/.exec(address);
  if (!match) throw new RangeError('体素键无效');
  const depth = Number(match[1]), index = unpack(Number(match[2]));
  if (depth > MAX_DEPTH || index.some(i => i >= 2 ** depth)) throw new RangeError('体素键超出层级范围');
  const [x,y,z] = index.map(i => centre(i,cellSize(depth)));
  return {x,y,z,depth};
}

export function cellCenter(address) {
  const {x,y,z}=decodeCell(address);
  return {x,y,z};
}

// Separating axes for the convex shape and a world-aligned voxel. Interval
// projections are precomputed once per sensor pose or mirror admission.
function intersectionTester(vertices, faceNormals, edges) {
  const axes = [];
  for (const axis of [...XYZ, ...faceNormals, ...edges.flatMap(edge => XYZ.map(basis => cross(edge, basis)))]) {
    const length = Math.hypot(...axis);
    if (length < EPS) continue;
    const unit = axis.map(v => v / length);
    if (axes.some(other => Math.abs(dot(other.unit, unit)) > 1 - 1e-12)) continue;
    const projections = vertices.map(v => dot(v, unit));
    axes.push({unit, extent: Math.abs(unit[0]) + Math.abs(unit[1]) + Math.abs(unit[2]),
      low: Math.min(...projections), high: Math.max(...projections)});
  }
  return (x, y, z, half) => {
    for (const {unit, extent, low, high} of axes) {
      const value = x*unit[0] + y*unit[1] + z*unit[2];
      const radius = half * extent;
      if (value + radius < low - EPS || value - radius > high + EPS) return false;
    }
    return true;
  };
}

function frustum(sensor, pose) {
  const body=vehicleFrame(pose);
  const {x,y,z}=localToWorld(sensor,pose,body);
  const origin=[x,y,z];
  const rotate=({x,y,z})=>['x','y','z'].map(k=>x*body.forward[k]+y*body.left[k]+z*body.up[k]);
  const yaw=sensor.yaw,pitch=sensor.pitch;
  const forward=rotate({x:Math.cos(yaw)*Math.cos(pitch), y:Math.sin(yaw)*Math.cos(pitch), z:Math.sin(pitch)});
  const left=rotate({x:-Math.sin(yaw),y:Math.cos(yaw),z:0});
  const up = cross(forward, left);
  const halfW = sensor.range * Math.tan(sensor.hfov / 2);
  const halfH = sensor.range * Math.tan(sensor.vfov / 2);
  const corners = [[-1,-1], [1,-1], [1,1], [-1,1]].map(([u,v]) =>
    origin.map((p, i) => p + sensor.range*forward[i] + u*halfW*left[i] + v*halfH*up[i]));
  const rays = corners.map(end => minus(end, origin));
  const normals = rays.map((ray, i) => cross(ray, rays[(i + 1) % 4]));
  return intersectionTester([origin, ...corners], [forward, ...normals], [left, up, ...rays]);
}

function mirrorLeafKeys(mirror) {
  const {x,y,z,width,height,azimuth,tilt} = mirror;
  if (![x,y,z,width,height,azimuth,tilt].every(Number.isFinite) || width <= 0 || height <= 0 || width > 100 || height > 100)
    throw new RangeError('镜面三维参数无效 ' + mirror.id);
  const a = [-Math.sin(azimuth), Math.cos(azimuth), 0];
  const b = [-Math.cos(azimuth)*Math.cos(tilt), -Math.sin(azimuth)*Math.cos(tilt), Math.sin(tilt)];
  const vertices = [[-1,-1],[1,-1],[1,1],[-1,1]].map(([i,j]) =>
    [x,y,z].map((v,k) => v + i*width*a[k]/2 + j*height*b[k]/2));
  if (!vertices.every(v => v.every(inWorld))) throw new RangeError('镜面超出本地八叉树坐标范围 ' + mirror.id);
  return convexLeafKeys(vertices,[cross(a,b)],[a,b]);
}

// A convex mid-plane polygon in world XYZ, extruded in both directions.
// Reuse the surface SAT and leaf grid without modifying mirror occupancy.
export function prismCellKeys(polygon,halfAxis) {
  const vertices=polygon.flatMap(p=>[-1,1].map(s=>p.map((v,i)=>v+s*halfAxis[i])));
  const edges=polygon.map((p,i)=>minus(p,polygon[(i+1)%polygon.length]));
  const normals=edges.map(edge=>cross(halfAxis,edge));
  return convexLeafKeys(vertices,[halfAxis,...normals],[halfAxis,...edges]).map(leafAddress);
}

function convexLeafKeys(vertices,normals,edges) {
  const intersects = intersectionTester(vertices,normals,edges);
  const from = XYZ.map((_,i) => Math.max(0,cellIndex(Math.min(...vertices.map(v => v[i])), RESOLUTION)));
  const to = XYZ.map((_,i) => Math.min(2*BIAS-1,cellIndex(Math.max(...vertices.map(v => v[i])), RESOLUTION)));
  const keys = [];
  for (let i = from[0]; i <= to[0]; ++i) for (let j = from[1]; j <= to[1]; ++j)
    for (let k = from[2]; k <= to[2]; ++k) {
      if (intersects(centre(i,RESOLUTION), centre(j,RESOLUTION), centre(k,RESOLUTION), RESOLUTION/2))
        keys.push(pack(i,j,k));
    }
  return keys;
}

// Both the feedback scheduler and the display consume the same registered
// surface leaves and frustum-vs-voxel test. A control tick does not need to
// rebuild the arm, visible mesh or the octree's empty-space sensor layers.
export class MirrorObservation {
  constructor(sensors) {
    this.sensors=sensors;
    this.leaves=new Map();
    this.fieldCache=null;
  }

  retain(admitted) {
    for(const id of this.leaves.keys()) if(!admitted.has(id))this.leaves.delete(id);
  }

  leavesFor(m) {
    let leaves=this.leaves.get(m.id);
    if(!leaves) {
      leaves=mirrorLeafKeys(m);
      this.leaves.set(m.id,leaves);
    }
    return leaves;
  }

  fields(pose,mask) {
    const prev=this.fieldCache;
    if(prev && prev.mask===mask && ['x','y','z','yaw','pitch','roll'].every(k=>(pose[k]??0)===prev.pose[k]))return prev.tests;
    const normalized={x:pose.x,y:pose.y,z:pose.z??0,yaw:pose.yaw??0,pitch:pose.pitch??0,roll:pose.roll??0};
    const tests=this.sensors.map((sensor,i)=>mask & (1<<i) ? frustum(sensor,normalized) : null);
    this.fieldCache={pose:normalized,mask,tests};
    return tests;
  }

  sense(pose,nearMirrors,sensorMask=(1<<this.sensors.length)-1) {
    const near=Array.from(nearMirrors).filter(m=>(m.x-pose.x)**2+(m.y-pose.y)**2<=MIRROR_RADIUS**2);
    this.retain(new Set(near.map(m=>m.id)));
    if(!sensorMask || !near.length)return [];
    const tests=this.fields(pose,sensorMask).filter(Boolean);
    return near.filter(m=>{
      // Every centre of an occupied leaf lies inside this conservative cube.
      const half=Math.hypot(m.width,m.height)/2+RESOLUTION;
      const candidates=tests.filter(test=>test(m.x,m.y,m.z,half));
      if(!candidates.length)return false;
      for(const key of this.leavesFor(m)) {
        const [i,j,k]=unpack(key);
        const x=centre(i,RESOLUTION),y=centre(j,RESOLUTION),z=centre(k,RESOLUTION);
        if(candidates.some(test=>test(x,y,z,RESOLUTION/2)))return true;
      }
      return false;
    });
  }
}

function keysAtDepths(leaves) {
  const keys = Array(MAX_DEPTH + 1);
  keys[MAX_DEPTH] = leaves;
  for (let d = MAX_DEPTH - 1; d >= 0; --d) {
    const parents = new Set();
    for (const key of keys[d + 1]) {
      const [i,j,k] = unpack(key);
      parents.add(pack(i >> 1, j >> 1, k >> 1));
    }
    keys[d] = parents;
  }
  return keys;
}

const ARM_PARTS = ['立柱', '固定臂架', '刷头', '伸缩内臂','配重'];

// A segment swept by a sphere intersects a voxel only if its centreline
// intersects that voxel expanded along each axis by the sphere radius. The
// expanded box conservatively includes the rounded corners of the exact sum.
function segmentHitsBox(start, delta, x,y,z, half) {
  let from = 0, to = 1;
  const center = [x,y,z];
  for (let axis = 0; axis < 3; axis++) {
    const offset = center[axis] - start[axis];
    if (Math.abs(delta[axis]) < EPS) {
      if (Math.abs(offset) > half + EPS) return false;
      continue;
    }
    const a = (offset - half)/delta[axis], b = (offset + half)/delta[axis];
    from = Math.max(from,Math.min(a,b));
    to = Math.min(to,Math.max(a,b));
    if (from > to + EPS) return false;
  }
  return true;
}

function armRegistration(arm, pose) {
  const body=vehicleFrame(pose);
  const world = p => {
    const {x,y,z}=localToWorld(p,pose,body);
    return [x,y,z];
  };
  const index = levels();
  function register(bit,intersects) {
    const visit = (depth,i,j,k) => {
      const size = cellSize(depth);
      if (!intersects(centre(i,size),centre(j,size),centre(k,size),size/2)) return;
      const key = pack(i,j,k);
      index[depth].set(key,(index[depth].get(key) || 0) | bit);
      if (depth === MAX_DEPTH) return;
      for (let u=0;u<2;u++) for (let v=0;v<2;v++) for (let w=0;w<2;w++)
        visit(depth+1,i*2+u,j*2+v,k*2+w);
    };
    visit(0,0,0,0);
  }
  for (const [a,b,radius,bit] of armCapsules(arm)) {
    const start = world(a), end = world(b), delta = minus(end,start);
    if (!(Number.isFinite(radius) && radius > 0)) throw new RangeError('机械臂登记半径无效');
    register(bit,(x,y,z,half)=>segmentHitsBox(start,delta,x,y,z,half+radius));
  }
  if(arm.counterweight) {
    const vertices=counterweightCorners(arm.counterweight).map(world);
    const axes=[4,2,1].map(neighbour=>minus(vertices[neighbour],vertices[0]));
    register(16,intersectionTester(vertices,axes,axes));
  }
  return index;
}

export class Engine {
  constructor({mirrors, sensors, occupancy, vehicle,service}) {
    this.vehicle = vehicle;
    this.armCache = null;
    this.sensors = sensors;
    this.observer = new MirrorObservation(sensors);
    this.occupancy = occupancy;
    this.occupancy?.reset(RESOLUTION);
    if (sensors.length > 8 || !sensors.every(s =>
      [s.x,s.y,s.z,s.yaw,s.pitch,s.hfov,s.vfov,s.range].every(Number.isFinite) &&
      s.hfov > 0 && s.hfov <= 5*Math.PI/6 && s.vfov > 0 && s.vfov <= 5*Math.PI/6 && s.range > 0 && s.range <= 50))
      throw new RangeError('传感器视场或量程无效');
    this.catalog = new Map();
    const ids = new Set();
    const taskIds=new Set(mirrors.map(m=>m.id)),background=[];
    for(const item of service?.obstacleMirrors??[]) {
      // Older files only carried footprints. The coordinate-derived ID does
      // not change when a different part of the field is admitted or unloaded.
      const id=item.id??('BG@'+item.x+','+item.y);
      if(taskIds.has(id)) {
        const existing=mirrors.find(m=>m.id===id);
        if(existing.x===item.x && existing.y===item.y)continue;
        throw new RangeError('背景镜与作业镜编号重复 '+id);
      }
      const sample=mirrors[0];
      background.push({...item,id,background:true,z:item.z??sample?.z??2.55,
        cols:item.cols??Math.max(1,Math.round(item.width/1.5)),rows:item.rows??Math.max(1,Math.round(item.height/1.5))});
    }
    for (const m of [...mirrors,...background]) {
      if (m.id == null || ids.has(m.id) || !inWorld(m.x) || !inWorld(m.y)) throw new RangeError('镜号或平面坐标无效');
      ids.add(m.id);
      const index = bucket(m.x, m.y);
      if (!this.catalog.has(index)) this.catalog.set(index, []);
      this.catalog.get(index).push(m);   // Metadata only; no far mirror geometry.
    }
    this.active = new Map();
    this.mirrorLevels = levels();
    this.fieldLevels = levels();
  }

  near(x,y) {
    const visible = new Map();
    const bx = Math.floor(x / MIRROR_RADIUS), by = Math.floor(y / MIRROR_RADIUS);
    for (let i = bx-1; i <= bx+1; ++i) for (let j = by-1; j <= by+1; ++j) {
      const candidates = this.catalog.get(i + '/' + j) || [];
      for (const m of candidates)
        if ((m.x-x)**2 + (m.y-y)**2 <= MIRROR_RADIUS**2) visible.set(m.id, m);
    }
    return visible;
  }

  registerMirror(id, keys, enter) {
    for (let depth = 0; depth <= MAX_DEPTH; ++depth) {
      const level = this.mirrorLevels[depth];
      for (const key of keys[depth]) {
        let ids = level.get(key);
        if (enter) {
          if (!ids) level.set(key, ids = new Set());
          ids.add(id);
        } else {
          ids.delete(id);
          if (!ids.size) level.delete(key);
        }
        if (depth === MAX_DEPTH && this.occupancy && ids.size === (enter ? 1 : 0)) {
          const [x,y,z] = unpack(key).map(i => centre(i,RESOLUTION));
          this.occupancy.set(x,y,z,enter);
        }
      }
    }
  }

  step({x,y,z=0,yaw=0,pitch=0,roll=0}, {sensorMask = (1 << this.sensors.length) - 1, armMode = 'right-low',armExtensionM = 0,armAim = null} = {}) {
    if (![x,y,z].every(inWorld) || ![yaw,pitch,roll].every(Number.isFinite)) throw new RangeError('车辆位姿超出本地八叉树范围');
    const started = clock(), pose = {x,y,z,yaw,pitch,roll};
    const mirrors = this.near(x,y);
    let armIndex;
    if (this.vehicle?.arm != null) {
      const cached = this.armCache;
      const arm=armPose(this.vehicle,armMode,armExtensionM,armAim);
      if (!cached || cached.x !== x || cached.y !== y || cached.z !== z || cached.yaw !== yaw
        || cached.pitch !== pitch || cached.roll !== roll || cached.axisZ !== arm.axis.z || cached.headYaw !== arm.headYaw || cached.centerZ !== arm.brushCenter.z
        || cached.deployment !== arm.deployment || cached.mode !== armMode || cached.extensionM !== arm.extensionM) {
        this.armCache = {...pose,deployment:arm.deployment,axisZ:arm.axis.z,headYaw:arm.headYaw,centerZ:arm.brushCenter.z,mode:armMode,extensionM:arm.extensionM,index:armRegistration(arm,pose)};
      }
      armIndex = this.armCache.index;
    }
    // Stage new geometry before mutating the current scene.
    this.observer.retain(mirrors);
    const newMirrors = [];
    for (const [id, m] of mirrors) if (!this.active.has(id)) newMirrors.push([id, keysAtDepths(this.observer.leavesFor(m))]);
    let removed = 0, voxelized = 0;
    for (const [id, keys] of this.active) if (!mirrors.has(id)) {
      this.registerMirror(id, keys, false);
      this.active.delete(id);
      removed++;
    }
    for (const [id, keys] of newMirrors) {
      this.registerMirror(id, keys, true);
      this.active.set(id, keys);
      voxelized += keys[MAX_DEPTH].length;
    }
    const geometryMs = clock() - started;
    const sensors = this.observer.fields(pose,sensorMask);
    const cells = [], fields = levels(), depthCounts = {};
    let overlap = 0, interference = 0, armMirror = 0, visited = 0, fieldTests = 0;
    const visit = (depth, i, j, k, possible) => {
      const key = pack(i,j,k), size = cellSize(depth), half = size / 2;
      const cx = centre(i,size), cy = centre(j,size), cz = centre(k,size);
      const mirrorCount = this.mirrorLevels[depth].get(key)?.size || 0;
      const armMask = armIndex?.[depth].get(key) || 0;
      let mask = 0;
      visited++;
      for (let s = 0; s < sensors.length; ++s) {
        if (!(possible & (1 << s))) continue;
        fieldTests++;
        if (sensors[s](cx,cy,cz,half)) mask |= 1 << s;
      }
      if (!mask && !mirrorCount && !armMask) return;
      // Refine close to the vehicle and wherever physical mirror geometry exists.
      const delta2 = (cx-x)**2 + (cy-y)**2 + (cz-z)**2;
      const targetDepth = mirrorCount || armMask || delta2 < 36 ? MAX_DEPTH : delta2 < 256 ? MAX_DEPTH - 1 : DISPLAY_DEPTH;
      const leaf = depth >= targetDepth;
      fields[depth].set(key, (armMask << 9) | (mask << 1) | Number(leaf));
      if (leaf) {
        cells.push({x:cx,y:cy,z:cz,size,mask,armMask,mirrorCount,depth,key:depth+'/'+key});
        if (mask & (mask - 1)) overlap++;
        if ((mask || armMask) && mirrorCount) {
          const occupied = this.occupancy?.has(cx,cy,cz);
          if (mask && occupied !== false) interference++;
          if (armMask && occupied === true) armMirror++;
        }
        depthCounts[depth] = (depthCounts[depth] || 0) + 1;
        return;
      }
      for (let a = 0; a < 2; ++a) for (let b = 0; b < 2; ++b) for (let c = 0; c < 2; ++c)
        visit(depth + 1, i*2+a, j*2+b, k*2+c, mask);
    };
    visit(0,0,0,0,sensorMask);
    this.fieldLevels = fields;
    const refreshMs = clock() - started;
    const stats = {loaded:mirrors.size,added:newMirrors.length,removed,cells:cells.length,overlap,interference,armMirror,
      armCells:armIndex?.[MAX_DEPTH].size || 0,refreshMs,geometryMs,registrationMs:refreshMs-geometryMs,voxelized,depthCounts,visited,fieldTests,
      occupied:this.mirrorLevels[MAX_DEPTH].size};
    return {pose,mirrors:[...mirrors.values()],cells,stats};
  }

  queryKey(address) {
    const {x,y,z,depth}=decodeCell(address);
    return this.query(x,y,z,depth);
  }

  // Query resolves to a coarser leaf when the adaptive field stops before
  // requestedDepth. Inner nodes return the union of geometrically present fields.
  query(x,y,z,requestedDepth=MAX_DEPTH) {
    if (![x,y,z].every(inWorld) || !Number.isInteger(requestedDepth) || requestedDepth < 0 || requestedDepth > MAX_DEPTH)
      throw new RangeError('体素查询超出范围');
    for (let depth = 0; depth <= requestedDepth; ++depth) {
      const size = cellSize(depth);
      const indices = [x,y,z].map(v => cellIndex(v,size));
      const key = pack(...indices), entry = this.fieldLevels[depth].get(key);
      if (entry !== undefined && !(entry & 1) && depth !== requestedDepth) continue;
      const mask = ((entry || 0) >> 1) & 255, armMask = (entry || 0) >> 9, ids = [...(this.mirrorLevels[depth].get(key) || [])];
      const [cx,cy,cz] = indices.map(i => centre(i,size));
      return {x:cx,y:cy,z:cz,size,depth,key:depth+'/'+key,mask,armMask,armParts:ARM_PARTS.filter((_,i) => armMask & (1 << i)),mirrorIds:ids,mirrorCount:ids.length,
        sensorIds:this.sensors.filter((_,i) => mask & (1 << i)).map(s => s.id)};
    }
  }
}
