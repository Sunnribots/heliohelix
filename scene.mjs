import {TRUCK_SIZE, normalizeTruck, truckSensors, transportWidth} from './truck.mjs';
import {normalizeDocking} from './docking.mjs';
import {normalizeArm} from './arm-geometry.mjs';

// Metres and radians throughout. X points forward, Y left and Z up in the vehicle frame.
const radians = degrees => degrees * Math.PI / 180;
const vehicleTemplate = {id: 'double-bow', name: '双前弓六驱清洗卡车', ...TRUCK_SIZE};
const mirrorTemplate = {width: 5.2, height: 3.2, z: 2.55, azimuth: -Math.PI / 2, tilt: radians(62)};
const frontSensors = truckSensors(vehicleTemplate);

function dockingFor(vehicle, config) {
  return vehicle.chargePort && vehicle.battery ? normalizeDocking(config) : null;
}

const validPoint = p => p && Number.isFinite(p.x) && Number.isFinite(p.y);
const distance = (a, b) => Math.hypot(b.x - a.x, b.y - a.y);
const heightOf = p => p.z ?? 0;
// At 0.5 m leaves OctoMap depth 16 spans ±16,384 m in each dimension.
const worldExtent = 16384;
const safeWorldPoint = p => [p.x,p.y,p.z ?? 0].every(v => Number.isFinite(v) && Math.abs(v) < worldExtent);
const isRecord = value => value && typeof value === 'object' && !Array.isArray(value);

export function routeLength(route) {
  let length = 0;
  for (let i = 1; i < route.length; i++) length += distance(route[i-1], route[i]);
  return length;
}

export function routePose(route, meters = 0) {
  if (!Array.isArray(route) || !route.length || !Number.isFinite(meters)) throw new Error('路线或里程无效');
  let remaining = Math.max(0, meters), lastPose = null;
  for (let i = 1; i < route.length; i++) {
    const a = route[i-1], b = route[i], len = distance(a, b);
    if (!len) continue;
    const yaw = Math.atan2(b.y - a.y, b.x - a.x);
    if (remaining < len) {
      const t = remaining / len;
      return {x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t,
        z: heightOf(a) + (heightOf(b) - heightOf(a)) * t, yaw};
    }
    remaining -= len;
    lastPose = {x: b.x, y: b.y, z: heightOf(b), yaw};
  }
  return lastPose ?? {x: route[0].x, y: route[0].y, z: heightOf(route[0]), yaw: 0};
}

function checkedVehicle(extras = {}, overrides = {}) {
  const vehicle = {...vehicleTemplate, ...extras, ...overrides};
  for (const part of ['arm','tank','drive','battery','chargePort']) {
    if (isRecord(extras[part]) && isRecord(overrides[part])) vehicle[part]={...extras[part],...overrides[part]};
  }
  for (const field of ['width','height','length']) {
    if (!Number.isFinite(vehicle[field]) || vehicle[field] <= 0 || vehicle[field] > 100) throw new Error('车型模板的长、宽、高需大于零且不超过 100 米');
  }
  vehicle.arm = normalizeArm(vehicle.arm);
  return normalizeTruck(vehicle);
}

function checkedSensors(rows) {
  if (!Array.isArray(rows) || rows.length > 8) throw new Error('可同时配置 0 至 8 个传感器');
  const seen = new Set();
  let totalVolume = 0;
  return rows.map((raw, index) => {
    const sensor = {...raw};
    if (typeof sensor.id !== 'string' || !sensor.id || seen.has(sensor.id)) throw new Error('传感器 ID 为空或重复');
    seen.add(sensor.id);
    if (!['x','y','z','yaw','pitch','hfov','vfov','range'].every(key => Number.isFinite(sensor[key]))) {
      throw new Error('传感器需提供米制位置、弧度朝向、视场和量程');
    }
    if (!(sensor.range > 0 && sensor.range <= 50 && sensor.hfov > 0 && sensor.hfov <= radians(150)
      && sensor.vfov > 0 && sensor.vfov <= radians(150))) throw new Error('传感器量程需大于零且不超过 50 米，视场角需大于零且不超过 150°（输入为弧度）');
    if (Math.max(Math.abs(sensor.x), Math.abs(sensor.y), Math.abs(sensor.z)) > 100) throw new Error('传感器安装点超出 100 米构型范围');
    totalVolume += 4 / 3 * sensor.range ** 3 * Math.tan(sensor.hfov / 2) * Math.tan(sensor.vfov / 2);
    if (totalVolume > 100000) throw new Error('当前分辨率下视场计算体积过大，请缩小量程或视场角');
    if (sensor.color != null && !/^#[0-9a-f]{6}$/i.test(sensor.color)) throw new Error('传感器颜色请使用 #RRGGBB');
    sensor.color ??= frontSensors[index % frontSensors.length].color;
    sensor.label = String(sensor.label ?? sensor.id);
    return sensor;
  });
}

function checkedMirrors(rows, defaults, overrides, origin) {
  const ids = new Set();
  return rows.map(row => {
    if (typeof row.id !== 'string' || !row.id || ids.has(row.id)) throw new Error('镜面 ID 为空或重复');
    ids.add(row.id);
    const params = {...mirrorTemplate, ...defaults, ...row,
      ...(Object.hasOwn(overrides, row.id) ? overrides[row.id] : {})};
    if (!['z','width','height','azimuth','tilt'].every(key => Number.isFinite(params[key]))
      || params.width <= 0 || params.height <= 0 || params.width > 100 || params.height > 100) throw new Error('镜面尺寸或姿态无效：' + row.id);
    // Overrides change the 3-D configuration; plan coordinates and asset identity belong to the snapshot.
    const mirror = {...params, id: row.id, x: row.x - origin.x, y: row.y - origin.y};
    const halfExtent = Math.hypot(mirror.width,mirror.height) / 2;
    if (!safeWorldPoint(mirror) || [mirror.x,mirror.y,mirror.z].some(v => Math.abs(v) + halfExtent >= worldExtent)) {
      throw new Error('镜面超出本地八叉树坐标范围：' + row.id);
    }
    return mirror;
  });
}

function checkedRoute(rows, relative = true) {
  if (!Array.isArray(rows) || rows.length < 2 || !rows.every(p => validPoint(p)
    && (p.z === undefined || Number.isFinite(p.z)) && (!relative || safeWorldPoint(p))) || !routeLength(rows)) throw new Error('路线需有连续有效的米制坐标，且长度大于零');
  return rows.map(p => ({x: p.x, y: p.y, ...(p.z === undefined ? {} : {z: p.z})}));
}

export function createDemo() {
  const route = [{x: -48, y: 0}, {x: -8, y: 0}, {x: 32, y: 0}, {x: 58, y: 3}, {x: 90, y: 3}, {x: 117.5, y: -2}];
  const mirrors = [];
  for (let i = 0; i < 8; i++) {
    const pos = routePose(route, i * 22 + 7);
    const side = i % 2 ? 1 : -1;
    const heading = pos.yaw + side * Math.PI / 2;
    // The first template panel lets the right-side roller enter the mirror's voxel layer at 7 m.
    const lateral = i === 0 ? 3.60 : 6.0 + i % 3;
    mirrors.push({id: 'HX-M' + String(i+1).padStart(2, '0'), ...mirrorTemplate,
      x: pos.x + lateral * Math.cos(heading), y: pos.y + lateral * Math.sin(heading),
      azimuth: heading + Math.PI, tilt: radians(i === 0 ? 80 : [62,69,55][i%3])});
  }
  const vehicle=checkedVehicle();
  const sensors=checkedSensors(truckSensors(vehicle));
  vehicle.transportWidth=transportWidth(vehicle,sensors);
  return {schema: 'heliohelix.scene.v1', name: '厂内试验镜道', source: '演示厂区 · 三轴六驱清洗卡车',
    vehicle, docking:dockingFor(vehicle), sensors, route, mirrors,
    road: {id: 'test-lane', width: 6, oneWay: false, role: 'aisle'},
    provenance: {kind: 'template', origin: {x: 0, y: 0}, positioned: mirrors.length}};
}

export default createDemo;

// Accept a SOSSIM snapshot, the raw geometry response from /api/scenarios/:id/geometry,
// or native scene JSON. SOSSIM's compact canvas/tiles are display-only and lack asset IDs.
export function importScene(doc, options = {}) {
  if (!isRecord(doc)) throw new Error('请选择场景 JSON 对象');
  const snapshot = doc.snapshot ?? doc;
  const geometry = snapshot.geometry ?? snapshot;
  const config = {...doc.heliohelix, ...options};
  if (Array.isArray(doc.route) && Array.isArray(doc.mirrors)) {
    if (!doc.mirrors.every(validPoint)) throw new Error('场景镜面缺少有效的米制坐标');
    const vehicle=checkedVehicle(doc.vehicle,config.vehicle);
    const sensors=checkedSensors(config.sensors ?? doc.sensors ?? truckSensors(vehicle));
    vehicle.transportWidth=transportWidth(vehicle,sensors);
    return {schema: 'heliohelix.scene.v1', name: String(doc.name || '自定义试验场景'),
      source: String(doc.source || '本地场景文件'), provenance: doc.provenance ?? {kind: 'native'},
      vehicle, docking:dockingFor(vehicle,config.docking === undefined ? doc.docking : config.docking),
      sensors,
      road: doc.road ?? {id: 'local-route', oneWay: false}, route: checkedRoute(doc.route),
      mirrors: checkedMirrors(doc.mirrors, config.mirrorDefaults, config.mirrorOverrides ?? {}, {x: 0, y: 0})};
  }
  if (!Array.isArray(geometry.mirrors) || !Array.isArray(geometry.roads)) throw new Error('快照需包含 mirrors 和 roads 数组');
  if (geometry.mirrors.some(Array.isArray) || geometry.roads.some(Array.isArray)) {
    throw new Error('请导入 SOSSIM 完整 geometry；canvas 或 tiles 摘要缺少镜面身份及路段信息');
  }
  const selectedVehicle = config.vehicleId ? snapshot.vehicles?.find(v => v.id === config.vehicleId) : null;
  if (config.vehicleId && !selectedVehicle) throw new Error('快照中找不到指定车辆');
  const vehicle = checkedVehicle({...selectedVehicle, ...(Number.isFinite(selectedVehicle?.width_m) ? {width: selectedVehicle.width_m} : {})}, config.vehicle);
  const sensors=checkedSensors(config.sensors ?? truckSensors(vehicle));
  vehicle.transportWidth=transportWidth(vehicle,sensors);
  const siteId = config.siteId ?? snapshot.site_id;
  const roads = geometry.roads.filter(r => r && r.enabled !== false && (!siteId || r.site_id === siteId)
    && !(Number.isFinite(r.width_m) && r.width_m < vehicle.transportWidth)
    && Array.isArray(r.points) && r.points.length > 1 && r.points.every(validPoint) && routeLength(r.points) > 0);
  const mirrorRoad = geometry.mirrors.find(m => validPoint(m) && (!siteId || m.site_id === siteId) && m.road)?.road;
  let road;
  if (config.roadId) {
    road = roads.find(r => r.id === config.roadId || r.key === config.roadId);
    if (!road) throw new Error('指定路段不可用，请检查 ID、有效坐标、场区、启用状态与路宽');
  } else {
    road = roads.find(r => r.key === mirrorRoad && mirrorRoad != null)
      ?? roads.find(r => r.role === 'aisle' || r.role === 'cleaning') ?? roads[0];
  }
  if (!road) throw new Error('快照没有可用的连续路段');
  const original = checkedRoute(road.points, false);
  const origin = {x: original[0].x, y: original[0].y};
  const route = checkedRoute(original.map(p => ({...p, x: p.x - origin.x, y: p.y - origin.y})));
  const field = road.site_id ?? siteId;
  const fieldRows = geometry.mirrors.filter(m => m && (!field || m.site_id === field));
  const placed = fieldRows.filter(validPoint);
  const mirrors = checkedMirrors(placed, config.mirrorDefaults, config.mirrorOverrides ?? {}, origin);
  const version = snapshot.baseline_id ?? snapshot.version?.version_id ?? snapshot.layout?.id ?? snapshot.geometry_revision ?? null;
  return {schema: 'heliohelix.scene.v1', name: String(snapshot.project?.name || 'SOSSIM 镜场'),
    source: ['SOSSIM', snapshot.geometry_revision == null ? '' : 'DT V' + snapshot.geometry_revision, road.key || road.id, '三维姿态为模板'].filter(Boolean).join(' · '),
    vehicle, docking:dockingFor(vehicle,config.docking), sensors, route, mirrors,
    road: {id: road.id, key: road.key, width: road.width_m, oneWay: road.one_way === true, role: road.role,
      siteId: field, evidence: road.evidence ?? null, from: road.from, to: road.to},
    provenance: {kind: 'sossim', baselineId: snapshot.baseline_id ?? null, snapshotId: snapshot.snapshot_id ?? null, slice: snapshot.scene_slice ?? null, geometryRevision: snapshot.geometry_revision ?? null,
      projectId: snapshot.project?.id ?? null, version, siteId: field, anchor: snapshot.anchor ?? null, origin,
      unpositioned: fieldRows.length - placed.length, positioned: placed.length, defaults: '未提供的三维参数采用双弓演示模板'}};
}
