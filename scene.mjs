import {normalizeStorage} from './storage.mjs';
import {resolveFeedback} from './feedback.mjs';
import {resolveModels,resolveLighting} from './models.mjs';
import {alignFieldMirrors,interpolateRing} from './ring-geometry.mjs';
import {TRUCK_SIZE, normalizeTruck, truckSensors, transportWidth} from './truck.mjs';
import {normalizeDocking} from './docking.mjs';
import {normalizeArm,ARM_DEFAULTS,DEFAULT_COUNTERWEIGHT} from './arm-geometry.mjs';

// Metres and radians throughout. X points forward, Y left and Z up in the vehicle frame.
const radians = degrees => degrees * Math.PI / 180;
const vehicleTemplate = {id: 'double-bow', name: '双前弓六驱清洗卡车', ...TRUCK_SIZE};
const mirrorTemplate = {width: 5.2, height: 3.2, z: 2.55, azimuth: -Math.PI / 2, tilt: radians(62)};
// Keep the legacy generic fallback for geometry-only snapshots. Field coordinates alone
// cannot distinguish the two hardware types used by the Delingha 10 MW plant.
const referenceMirrors = {
  large: {width:5.8,height:3.5,z:2.55,cols:2,rows:2},
  small: {width:1.6,height:1.2,z:1.70,cols:1,rows:1}
};
const formatSource = 'https://www.heliocon.org/resources/heliostat_database/SUPCON_China.html';
const largeFormatSource = 'https://docs.nlr.gov/docs/fy22osti/83041.pdf#page=26';
const trialTerrain = {kind:'synthetic-dirt',amplitudeM:.035,source:'合成砂土地表，非现场测绘'};

export function groundHeight(scene,x,y) {
  const grid=scene.terrain;
  if (grid?.kind==='height-grid') {
    const col=(x-grid.originX)/grid.spacingM,row=(y-grid.originY)/grid.spacingM;
    const width=grid.heights[0].length,height=grid.heights.length;
    if(col<0 || row<0 || col>width-1 || row>height-1) return null;
    const i=Math.min(width-2,Math.floor(col)),j=Math.min(height-2,Math.floor(row));
    const u=col-i,v=row-j;
    let z=0;
    for(const [di,dj,weight] of [[0,0,(1-u)*(1-v)],[1,0,u*(1-v)],[0,1,(1-u)*v],[1,1,u*v]]) {
      if(weight===0) continue;
      const sample=grid.heights[j+dj][i+di];
      if(sample===null) return null;
      z+=weight*sample;
    }
    return z;
  }
  if (grid?.kind !== 'synthetic-dirt') return 0;
  return (scene.terrain.amplitudeM ?? trialTerrain.amplitudeM) *
    (.50*Math.sin(x*.65+y*.36) + .32*Math.sin(x*.32-y*.73) + .18*Math.sin(y*1.21-x*.94));
}

// Fit a plane to the heights under the configured wheel contact positions. The
// RMS residual measures local unevenness independently of a uniform grade.
export function terrainPose(scene,pose) {
  const unknown=()=>({...pose,pitch:0,roll:0,roughnessM:null});
  // A route without a surface model is locally level at its own z. A gap
  // in an explicitly supplied grid, however, must remain unknown.
  if (!scene.terrain) return {...pose,pitch:0,roll:0,roughnessM:0};
  const c=Math.cos(pose.yaw),s=Math.sin(pose.yaw), contacts=scene.vehicle.wheels.map(({x,y})=>
    ({x,y,z:groundHeight(scene,pose.x+c*x-s*y,pose.y+s*x+c*y)}));
  if(contacts.some(p=>!Number.isFinite(p.z))) return unknown();
  const mean=k=>contacts.reduce((sum,p)=>sum+p[k],0)/contacts.length;
  const cx=mean('x'),cy=mean('y'),cz=mean('z');
  let xx=0,yy=0,xy=0,xz=0,yz=0;
  for(const p of contacts) {
    const x=p.x-cx,y=p.y-cy,z=p.z-cz;
    xx+=x*x; yy+=y*y; xy+=x*y; xz+=x*z; yz+=y*z;
  }
  const det=xx*yy-xy*xy;
  const a=det>1e-10 ? (yy*xz-xy*yz)/det : xx>1e-10 ? xz/xx : 0;
  const b=det>1e-10 ? (xx*yz-xy*xz)/det : yy>1e-10 && xx<1e-10 ? yz/yy : 0;
  const z=cz-a*cx-b*cy;
  const sum=contacts.reduce((total,p)=>total+(p.z-z-a*p.x-b*p.y)**2,0);
  return {...pose,z,pitch:Math.atan(a),roll:Math.atan2(b,Math.hypot(1,a)),roughnessM:Math.sqrt(sum/contacts.length)};
}

function checkedTerrain(spec) {
  if(spec.kind==='height-grid') {
    const {originX,originY,spacingM,heights}=spec;
    if (![originX,originY,spacingM].every(Number.isFinite) || spacingM<=0 ||
      !Array.isArray(heights) || heights.length<2 || heights.length>256 ||
      !Array.isArray(heights[0]) || heights[0].length<2 || heights[0].length>256 ||
      !heights.every(row=>Array.isArray(row) && row.length===heights[0].length &&
        row.every(z=>z===null || Number.isFinite(z)&&Math.abs(z)<worldExtent)))
      throw Error('高程网格需提供局部原点、正数间距和 2 至 256 行列的米制高程，空测点填 null');
    return {...spec,heights:heights.map(row=>row.slice())};
  }
  if (spec.kind !== 'synthetic-dirt') throw Error('未知地表模型');
  const amplitudeM=spec.amplitudeM??trialTerrain.amplitudeM;
  if (!Number.isFinite(amplitudeM) || amplitudeM<0 || amplitudeM>.5) throw Error('试验地形振幅需为 0 至 0.5 米');
  return {...spec,amplitudeM};
}

// Other actors (for example, a crew or support truck) are scene inventory.
function actorOptions(actors) {
  if(actors===undefined) return {};
  const ids=new Set();
  if(!Array.isArray(actors) || actors.some(a=>{
    if(!a || typeof a.id!=='string' || !a.id || ids.has(a.id)) return true;
    ids.add(a.id);
    return typeof a.kind!=='string' || !a.kind || (a.label!==undefined && typeof a.label!=='string');
  }))throw Error('场景参与对象需有唯一编号和类型');
  return {actors:actors.map(({id,kind,label})=>({id,kind,label:label??id}))};
}

function trafficOptions(input) {
  if(input===undefined)return {};
  if(!isRecord(input) || Object.keys(input).some(k=>!['workers','manualTruck','seed'].includes(k)))
    throw Error('人员与车辆场景配置无效');
  const {workers=false,manualTruck=false,seed=42}=input;
  if(typeof workers!=='boolean'||typeof manualTruck!=='boolean'||!Number.isInteger(seed)||seed<1||seed>999999)
    throw Error('人员和人工车应使用开关，随机种子应为 1 至 999999 的整数');
  return {traffic:Object.freeze({workers,manualTruck,seed})};
}

function modelOptions(input) {
  return input===undefined?{}:{models:resolveModels(input)};
}

function interactionOptions(ids) {
  if (ids===undefined) return {};
  if (!Array.isArray(ids) || ids.some(id=>typeof id!=='string')) throw Error('交互配置需为模块编号数组');
  return {interactions:[...new Set(ids)]};
}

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

const resourceFields = ['initialWaterL','initialEnergyKWh','waterReserveL','energyReserveKWh',
  'waterLPerM2','driveKWhPerKm','washKWhPerM2','auxKW'];

// Frozen DT slices identify an electrical bay as "battery". Preserve that
// navigation ID, approach and exit while replacing the bay equipment.
export function withSwapStations(scene,storage=scene.service?.swap?.storage) {
  if(!scene.service?.stations.some(s=>s.kind==='battery'))return scene;
  if(!scene.vehicle.battery)throw Error('换电站需要配置车载电池');
  return {...scene,service:{...scene.service,swap:{storage:normalizeStorage(storage,scene.vehicle.battery.capacityKWh)},
    stations:scene.service.stations.map(s=>s.kind!=='battery'?s:{...s,
      label:s.label.replace(/充电(车巢|仓|站|位)?/g,'换电站')})}};
}

function serviceOptions(service, route, mirrors=[],vehicle) {
  if (service === undefined) return {};
  if (!isRecord(service) || !Array.isArray(service.stations)) throw Error('补给配置需提供站点数组');
  const ids = new Set(), extent = routeLength(route);
  const stations = service.stations.map(station => {
    if (!isRecord(station) || typeof station.id !== 'string' || !station.id || ids.has(station.id) ||
        !['water','battery','swap'].includes(station.kind) || !Number.isFinite(station.roadStationM) ||
        station.roadStationM < 0 || station.roadStationM > extent) throw Error('补给点需提供唯一编号、类型和有效主路径里程');
    ids.add(station.id);
    const links = {};
    for (const [key,type] of [['enabled','boolean'],['reachable','boolean'],['entryReverse','boolean'],['roadId','string'],['siteId','string']]) {
      if (station[key] === undefined) continue;
      if (typeof station[key] !== type || type==='string' && !station[key]) throw Error('补给点 '+station.id+' 的 '+key+' 无效');
      links[key] = station[key];
    }
    const {bay, roadStationM} = station;
    const access = checkedRoute(station.access);
    const last = access.at(-1), before = access.at(-2);
    const heading = Math.atan2(last.y-before.y,last.x-before.x);
    if (!validPoint(bay) || !safeWorldPoint(bay) || !Number.isFinite(bay.yaw) ||
        distance(access[0],routePose(route,roadStationM)) > .05 ||
        distance(last,bay) > .05 || Math.abs(heightOf(last)-heightOf(bay)) > .05 ||
        distance(last,before) < 3 || Math.cos(heading-bay.yaw+(station.entryReverse?Math.PI:0)) < Math.cos(radians(3))) {
      throw Error('补给点 '+station.id+' 的接入线需由主路径接出，直线驶入泊位并与泊位姿态对齐');
    }
    if (station.exit!==undefined || station.returnStationM!==undefined) {
      const exit=checkedRoute(station.exit),at=station.returnStationM;
      const start=exit[0], finish=exit.at(-1);
      const first=exit.find(p=>distance(start,p)>.001), prior=exit.findLast(p=>distance(finish,p)>.001);
      const entry=routePose(route,at);
      if (!Number.isFinite(at)||at<0||at>extent||!first||!prior||
          distance(start,bay)>.001||Math.abs(heightOf(start)-heightOf(bay))>.001||
          distance(finish,entry)>.001||Math.abs(heightOf(finish)-heightOf(entry))>.001||
          Math.cos(Math.atan2(first.y-start.y,first.x-start.x)-bay.yaw)<Math.cos(radians(3))||
          Math.cos(Math.atan2(finish.y-prior.y,finish.x-prior.x)-entry.yaw)<Math.cos(radians(3))) {
        throw Error('补给点 '+station.id+' 的出站线需从泊位向前驶出，并同向接回主路径');
      }
      Object.assign(links,{exit,returnStationM:at});
    }
    return {id:station.id,label:String(station.label??station.id),kind:station.kind==='swap'?'battery':station.kind,roadStationM,access,...links,
      bay:{x:bay.x,y:bay.y,...(bay.z===undefined?{}:{z:bay.z}),yaw:bay.yaw},
      ...(typeof station.evidence==='string'?{evidence:station.evidence}:{})};
  });
  const config = {stations};
  const swapStation=service.stations.find(s=>s.kind==='swap');
  if(service.swap!==undefined || swapStation) {
    if(service.swap!==undefined && !isRecord(service.swap))throw Error('换电站配置应为对象');
    if(!vehicle?.battery || !stations.some(s=>s.kind==='battery'))throw Error('换电需配置车载电池和停车位');
    const {pack_kwh,ports,rate}=swapStation??{};
    config.swap={storage:normalizeStorage(service.swap?.storage??swapStation?.storage??{pack_kwh,ports,rate},vehicle.battery.capacityKWh)};
  }
  if (service.autoConfirm!==undefined) {
    if(typeof service.autoConfirm!=='boolean')throw Error('自动补给确认需为布尔值');
    config.autoConfirm=service.autoConfirm;
  }
  for(const key of ['fillLPerS','chargeTargetSoc']) {
    if(service[key]===undefined)continue;
    if(!Number.isFinite(service[key]) || service[key]<=0 || key==='chargeTargetSoc' && service[key]>1)
      throw Error('补给参数 '+key+' 超出范围');
    config[key]=service[key];
  }
  if (service.navigationObstacles!==undefined) {
    const rows=service.navigationObstacles;
    if(!Array.isArray(rows) || rows.length>8000 || rows.some(r=>!r || !validPoint(r) || !safeWorldPoint(r) ||
       ![r.yaw,r.length,r.width].every(Number.isFinite) || r.width<=0 || r.length<=0 || r.width>100 || r.length>100 ||
       typeof r.evidence!=='string' || !r.evidence.trim()))throw Error('导航障碍需要有效的矩形范围和依据');
    config.navigationObstacles=rows.map(({x,y,yaw,length,width,evidence})=>({x,y,yaw,length,width,evidence}));
  }
  if (service.obstacleMirrors !== undefined) {
    const mirrorIds = new Set(mirrors.map(m=>m.id));
    if (!Array.isArray(service.obstacleMirrors) || service.obstacleMirrors.length>8000 ||
        service.obstacleMirrors.some(m=>{
          if (!validPoint(m)||!safeWorldPoint(m)||![m.azimuth,m.tilt,m.width,m.height].every(Number.isFinite)||
              m.width<=0||m.height<=0||m.width>100||m.height>100||
              [m.cols,m.rows].some(n=>n!==undefined&&(!Number.isInteger(n)||n<1||n>64)))return true;
          if (m.id===undefined) return false;
          if (typeof m.id!=='string'||!m.id||mirrorIds.has(m.id)) return true;
          mirrorIds.add(m.id);
          return false;
        })) throw Error('补给路径的障碍镜面几何或编号无效');
    config.obstacleMirrors = service.obstacleMirrors.map(({id,x,y,z,azimuth,tilt,width,height,cols,rows,evidence,cleaningRoadId})=>({
      x,y,azimuth,tilt,width,height,...(typeof cleaningRoadId==='string'?{cleaningRoadId}:{}),...(id===undefined?{}:{id}),...(z===undefined?{}:{z}),
      ...(cols===undefined?{}:{cols}),...(rows===undefined?{}:{rows}),...(typeof evidence==='string'?{evidence}:{})}));
  }
  for (const key of resourceFields) {
    if (service[key] === undefined) continue;
    if (!Number.isFinite(service[key]) || service[key] < 0) throw Error('补给参数 '+key+' 需为非负数');
    config[key] = service[key];
  }
  return {service:config};
}

function factoryService(route, workSections, serviceDemo) {
  // Both spurs leave the first straight on the side opposite the mirrors.
  // Through bays feed a perimeter road that rejoins the aisle from upstream.
  const origin=routePose(route,0), side=workSections[0].mirrorSide==='right'?1:-1;
  const c=Math.cos(origin.yaw), s=Math.sin(origin.yaw);
  const point=(f,l)=>({x:origin.x+c*f-s*side*l,y:origin.y+s*f+c*side*l});
  const radius=10;
  const turn=(cx,cy,startDeg)=>Array.from({length:19},(_,i)=>{
    const a=radians(startDeg+5*i);
    return point(cx+radius*Math.cos(a),cy+radius*Math.sin(a));
  });
  const outer=62; // 13 m of straight travel beyond the last bay before turning.
  const reentry=[...turn(-8,outer,90),...turn(-8,radius,180),point(0,0)];
  const lane=(roadStationM,bays)=>{
    const x=roadStationM+3+radius;
    const entry=[point(roadStationM,0),...turn(x-radius,radius,-90)];
    const stops=bays.map(([,,,offset])=>point(x,offset));
    const departure=[...turn(x-radius,outer,0),...reentry];
    // The charger and second water bay share a straight through lane.
    // Reuse its points so a truck can continue directly to the next stop.
    return bays.map(([id,label,kind],i)=>({
      id,label,kind,roadStationM,access:[...entry,...stops.slice(0,i+1)],
      bay:{...stops[i],yaw:origin.yaw+side*Math.PI/2},
      exit:[...stops.slice(i),...departure],returnStationM:0,evidence:'模板规划位'
    }));
  };
  const stations=[
    ...lane(28,[['yard-water-1','厂内补水位 1','water',25]]),
    ...lane(48,[['yard-battery','厂内规划充电车巢','battery',25],
      ['yard-water-2','厂内补水位 2','water',49]])
  ];
  return serviceOptions({stations,...(serviceDemo?{
    initialWaterL:503,initialEnergyKWh:29,waterReserveL:500,energyReserveKWh:28.8
  }:{})},route);
}

function checkedVehicle(extras = {}, overrides = {}, mirrors = []) {
  const vehicle = {...vehicleTemplate, ...extras, ...overrides};
  for (const part of ['arm','tank','drive','battery','chargePort']) {
    if (isRecord(extras[part]) && isRecord(overrides[part])) vehicle[part]={...extras[part],...overrides[part]};
  }
  const baseWeight=extras.arm?.counterweight, customWeight=overrides.arm?.counterweight;
  if(isRecord(baseWeight) && isRecord(customWeight)) {
    const weight={...baseWeight,...customWeight};
    for(const key of ['size','offset','comOffset']) {
      if(isRecord(baseWeight[key]) && isRecord(customWeight[key]))weight[key]={...baseWeight[key],...customWeight[key]};
    }
    vehicle.arm.counterweight=weight;
  }
  // Older light vehicles had an as-fitted drive mass and no ballast data.
  // Importing one must not silently install a box heavier than the vehicle.
  if(vehicle.drive?.referenceCounterweightMassKg===undefined && vehicle.drive?.massKg<=DEFAULT_COUNTERWEIGHT.massKg &&
    vehicle.arm!==null && vehicle.arm?.counterweight===undefined) vehicle.arm={...vehicle.arm,counterweight:null};
  // Preserve the mass basis of the original record when an import override
  // fits or removes a component. The explicit reference in newer exports wins.
  const originalMass=extras.drive?.massKg;
  if(originalMass!==undefined && overrides.drive?.massKg===undefined && vehicle.drive?.referenceCounterweightMassKg===undefined) {
    const defaultMass=originalMass>DEFAULT_COUNTERWEIGHT.massKg?DEFAULT_COUNTERWEIGHT.massKg:0;
    const reference=extras.arm===null || baseWeight===null ? 0 : baseWeight?.massKg??defaultMass;
    vehicle.drive={...vehicle.drive,referenceCounterweightMassKg:reference};
  }
  for (const field of ['width','height','length']) {
    if (!Number.isFinite(vehicle[field]) || vehicle[field] <= 0 || vehicle[field] > 100) throw new Error('车型模板的长、宽、高需大于零且不超过 100 米');
  }
  const arm=vehicle.arm, fit=arm?.brushFit;
  if(fit && !Object.hasOwn(overrides.arm??{},'brushLength')) {
    const reference=mirrors.find(m=>m.id===fit.mirrorId);
    const margin=fit.edgeMarginM ?? .10;
    if (!reference || !Number.isFinite(margin) || margin<0 || margin>1) throw Error('拟配刷长需指定有效镜号及 0 至 1 米的单边余量');
    const fitted={...arm,brushLength:reference.height+2*margin};
    // These dependent dimensions describe the installed head; recompute them on a refit.
    for(const key of ['guardLength','headLength','mountLead','lowCenterZ','highCenterZ']) {
      if(!Object.hasOwn(overrides.arm??{},key)) delete fitted[key];
    }
    vehicle.arm=normalizeArm(fitted);
  } else {
    if (fit && Object.hasOwn(overrides.arm??{},'brushLength')) {
      vehicle.arm={...arm};
      delete vehicle.arm.brushFit;
      for(const key of ['guardLength','headLength','mountLead','lowCenterZ','highCenterZ']) {
        if(!Object.hasOwn(overrides.arm,key)) delete vehicle.arm[key];
      }
    }
    vehicle.arm = normalizeArm(vehicle.arm);
  }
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

function validateContinueAt(gate,finishAtExit,route,mirrors) {
  if(gate===undefined)return;
  const end=routeLength(route);
  if(finishAtExit!==true||!Number.isFinite(gate)||gate<=0||gate>=end ||
      mirrors.some(m=>!Number.isFinite(m.stationM)||m.stationM<0||m.stationM>end))
    throw Error('分段停车需在连续作业路线内部，并为所有任务镜指定有效里程');
}

function checkedRoute(rows, relative = true) {
  if (!Array.isArray(rows) || rows.length < 2 || !rows.every(p => validPoint(p)
    && (p.z === undefined || Number.isFinite(p.z)) && (!relative || safeWorldPoint(p))) || !routeLength(rows)) throw new Error('路线需有连续有效的米制坐标，且长度大于零');
  return rows.map(p => ({x: p.x, y: p.y, ...(p.z === undefined ? {} : {z: p.z})}));
}

function checkedContext(input) {
  if(input==null)return null;
  if(!Array.isArray(input.roads)||input.roads.length>4000)throw Error('周边路网格式无效');
  const ids=new Set();
  let count=0;
  const roads=input.roads.map(road=>{
    if(!road || typeof road.id!=='string'||!road.id||ids.has(road.id)||
        !['ring','aisle','main'].includes(road.kind))throw Error('周边道路编号或类型无效');
    ids.add(road.id);
    const points=checkedRoute(road.points);
    count+=points.length;
    if(count>100000)throw Error('周边道路点数超过范围');
    return {...road,points,ringId:road.ringId==null?null:String(road.ringId),planned:road.planned===true};
  });
  const tower=input.tower;
  if(tower!=null&&(!validPoint(tower)||!safeWorldPoint(tower)))throw Error('集热塔坐标无效');
  const radiusM=input.radiusM??150;
  if(!Number.isFinite(radiusM)||radiusM<1||radiusM>2000)throw Error('周边地图范围无效');
  const context={roads,tower:tower??null,radiusM};
  if(input.gps!=null) {
    const {date,points,medianOffsetM,maxOffsetM,fromM,toM}=input.gps;
    if(typeof date!=='string' || !/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(Date.parse(date)) ||
      new Date(date).toISOString().slice(0,10)!==date)throw Error('实车 GPS 日期需为有效的 YYYY-MM-DD');
    if(!Array.isArray(points)||!points.length||points.length>100000 ||
      !points.every(p=>validPoint(p)&&safeWorldPoint(p)))throw Error('实车 GPS 点需提供有效的本地米制坐标');
    if(![medianOffsetM,maxOffsetM,fromM,toM].every(v=>Number.isFinite(v)&&v>=0) ||
      medianOffsetM>maxOffsetM || fromM===toM)throw Error('实车 GPS 横向偏差或原 DT 路段里程范围无效');
    // GPS evidence is an independent set of samples. Never append to or
    // interpolate the driving route, and never bridge missing measurements.
    context.gps={date,points:points.map(({x,y})=>({x,y})),medianOffsetM,maxOffsetM,fromM,toM};
  }
  return context;
}

function validateWorkSections(workSections,route) {
  const length=routeLength(route);
  const sectionIds=new Set();
  if(!Array.isArray(workSections)||!workSections.length || workSections.some((section,i)=>{
    if(!section || typeof section.id!=='string' || !section.id || sectionIds.has(section.id))return true;
    sectionIds.add(section.id);
    return !['left','right'].includes(section.mirrorSide) || !Number.isFinite(section.fromM) ||
      (i===0?section.fromM!==0:section.fromM<=workSections[i-1].fromM) || section.fromM>=length;
  }))throw Error('作业环段需按里程递增，从 0 米开始，并标明唯一段号和布镜侧');
  return sectionIds;
}

// Sections use chainage along the direction of travel. A bend within a section
// changes the local normal, while preserving the configured working side.
export function createDemo(format='large',workSections=[{id:'yard-aisle',fromM:0,mirrorSide:'right'}],{serviceDemo=false}={}) {
  if (!Object.hasOwn(referenceMirrors,format)) throw Error('未知试验镜型');
  const mirrorShape=referenceMirrors[format];
  const route = [{x: -48, y: 0}, {x: -8, y: 0}, {x: 32, y: 0}, {x: 58, y: 3}, {x: 90, y: 3}, {x: 117.5, y: -2}];
  validateWorkSections(workSections,route);
  const mirrors = [];
  const firstStationM=7, spacingM=16, mirrorCount=10;
  const bendStartM=routeLength(route.slice(0,3));
  for (let i=0;i<mirrorCount;i++) {
    const stationM=firstStationM+i*spacingM, pos=routePose(route,stationM);
    const section=workSections.findLast(row=>row.fromM<=stationM);
    const side=section.mirrorSide==='left'?1:-1;
    const heading = pos.yaw + side * Math.PI / 2;
    const previous=mirrors.at(-1);
    let lateral=5.25+(i%3)*.45, tiltDeg=[62,69,55][i%3];
    if(previous?.workSection!==section.id) {
      // Short run-in at a section entrance, including after a side change.
      lateral=4.45;
      tiltDeg=80;
    } else if(previous.stationM<bendStartM && stationM>=bendStartM) {
      // At the first bend the truck is still turning towards the wash line.
      lateral=5.50;
      tiltDeg=65;
    }
    mirrors.push({id: 'HX-M' + String(i+1).padStart(2, '0'), ...mirrorTemplate,...mirrorShape,workSection:section.id,stationM,
      x: pos.x + lateral * Math.cos(heading), y: pos.y + lateral * Math.sin(heading),
      azimuth: heading + Math.PI, tilt: radians(tiltDeg)});
  }
  const vehicle=checkedVehicle({arm:{brushFit:{mirrorId:mirrors[0].id,edgeMarginM:.10}}},{},mirrors);
  const sensors=checkedSensors(truckSensors(vehicle));
  vehicle.transportWidth=transportWidth(vehicle,sensors);
  return {schema: 'heliohelix.scene.v1', name: '厂内试验镜道', source: '演示厂区 · 三轴六驱清洗卡车',
    vehicle, docking:dockingFor(vehicle), sensors, route, mirrors,...factoryService(route,workSections,serviceDemo),
    road: {id: 'test-lane', width: 6, oneWay: false, role: 'aisle',surface:'unpaved',workSections:workSections.map(row=>({...row}))}, terrain:{...trialTerrain},
    provenance: {kind: 'template', origin: {x: 0, y: 0}, positioned: mirrors.length,mirrorFormat:format,
      mirrorSizeSource:format==='large'?largeFormatSource:formatSource}};
}

export default createDemo;

// Accept a SOSSIM snapshot, the raw geometry response from /api/scenarios/:id/geometry,
// or native scene JSON. SOSSIM's compact canvas/tiles are display-only and lack asset IDs.
export function importScene(doc, options = {}) {
  if (!isRecord(doc)) throw new Error('请选择场景 JSON 对象');
  if(doc.template==='factory' && !doc.route && !doc.geometry && !doc.snapshot) {
    const demo=createDemo(doc.mirrorFormat,doc.workSections,{serviceDemo:doc.serviceDemo===true});
    return importScene({...demo,feedback:doc.feedback,mission:doc.mission,lighting:doc.lighting,service:doc.service??demo.service,heliohelix:doc.heliohelix,models:doc.models,interactions:doc.interactions,actors:doc.actors,traffic:doc.traffic},options);
  }
  const snapshot = doc.snapshot ?? doc;
  const geometry = snapshot.geometry ?? snapshot;
  const config = {...snapshot.heliohelix,...doc.heliohelix, ...options};
  const fieldContext=checkedContext(config.fieldContext??doc.fieldContext);
  if (Array.isArray(doc.route) && Array.isArray(doc.mirrors)) {
    if (!doc.mirrors.every(validPoint)) throw new Error('场景镜面缺少有效的米制坐标');
    const mirrors=checkedMirrors(doc.mirrors,config.mirrorDefaults,config.mirrorOverrides ?? {},{x:0,y:0});
    // A generated trial scene may be edited to remove every mirror. Keep the last installed
    // brush in that case, unless the user explicitly requested a refit.
    let original=doc.vehicle;
    // Older exported wheel-truck templates baked in the stock shoulder offset
    // and sensor mounts before the counterweight and short cab were modelled.
    const oldBench=doc.provenance?.kind==='template' && original?.arm?.reference===ARM_DEFAULTS.reference &&
      !Object.hasOwn(original.arm,'counterweight') && original.arm.mountX===1.02 && original.arm.mountY===0 &&
      original.arm.mountZ===1.35 && original.arm.shoulderForward===.46;
    if(oldBench)original={...original,arm:{...original.arm,shoulderForward:ARM_DEFAULTS.shoulderForward}};
    if(original?.arm?.brushFit && !mirrors.length && !config.vehicle?.arm?.brushFit) {
      const arm={...original.arm};
      delete arm.brushFit;
      original={...original,arm};
    }
    if (original?.arm===undefined && config.vehicle?.arm===undefined && Number.isFinite(doc.mirrors[0]?.height)) {
      original={...original,arm:{brushFit:{mirrorId:mirrors[0].id,edgeMarginM:.10}}};
    }
    const vehicle=checkedVehicle(original,config.vehicle,mirrors);
    const standard=truckSensors(vehicle);
    let savedSensors=doc.sensors;
    if(oldBench && Array.isArray(savedSensors) && config.sensors==null) {
      savedSensors=savedSensors.map(sensor=>{
        const mount=standard.find(row=>row.id===sensor?.id && row.mount==='cab-pillar');
        if(!mount || sensor.mount!=null || sensor.z!==mount.z ||
          sensor.x!==1.48*(vehicle.length/TRUCK_SIZE.length) ||
          sensor.y!==Math.sign(mount.y)*1.15*(vehicle.width/TRUCK_SIZE.width))return sensor;
        return {...sensor,x:mount.x,y:mount.y,mount:mount.mount};
      });
    }
    const sensors=checkedSensors(config.sensors ?? savedSensors ?? standard);
    vehicle.transportWidth=transportWidth(vehicle,sensors);
    const route=checkedRoute(doc.route), road=doc.road??{id:'local-route',oneWay:false};
    validateContinueAt(road.continueAtM,road.finishAtExit,route,mirrors);
    if(road.workSections!==undefined) {
      const ids=validateWorkSections(road.workSections,route);
      const missing=mirrors.find(m=>m.workSection && !ids.has(m.workSection));
      if(missing)throw Error('镜面 '+missing.id+' 所属作业段未配置：'+missing.workSection);
    }
    return {schema: 'heliohelix.scene.v1', name: String(doc.name || '自定义试验场景'),
      source: String(doc.source || '本地场景文件'), provenance: doc.provenance ?? {kind: 'native'},
      vehicle, docking:dockingFor(vehicle,config.docking === undefined ? doc.docking : config.docking),
      ...actorOptions(config.actors ?? doc.actors),...trafficOptions(config.traffic??doc.traffic),
      feedback:resolveFeedback(config.feedback??doc.feedback),mission:config.mission??doc.mission,
      ...modelOptions(config.models ?? doc.models),lighting:resolveLighting(config.lighting??doc.lighting),
      ...interactionOptions(config.interactions ?? doc.interactions ?? vehicle.interactions),
      ...serviceOptions(config.service ?? doc.service,route,mirrors,vehicle),
      ...(config.terrain??doc.terrain ? {terrain:checkedTerrain(config.terrain??doc.terrain)} : {}),sensors,mirrors,
      road,route,...(fieldContext?{fieldContext}:{})};
  }
  if (!Array.isArray(geometry.mirrors) || !Array.isArray(geometry.roads)) throw new Error('快照需包含 mirrors 和 roads 数组');
  if (geometry.mirrors.some(Array.isArray) || geometry.roads.some(Array.isArray)) {
    throw new Error('请导入 SOSSIM 完整 geometry；canvas 或 tiles 摘要缺少镜面身份及路段信息');
  }
  const selectedVehicle = config.vehicleId ? snapshot.vehicles?.find(v => v.id === config.vehicleId) : null;
  if (config.vehicleId && !selectedVehicle) throw new Error('快照中找不到指定车辆');
  const siteId = config.siteId ?? snapshot.site_id;
  // Road eligibility needs the vehicle transport width before the chosen road gives us the local origin.
  const originalVehicle={...selectedVehicle, ...(Number.isFinite(selectedVehicle?.width_m) ? {width: selectedVehicle.width_m} : {})};
  const fitId=config.vehicle?.arm?.brushFit?.mirrorId ?? originalVehicle.arm?.brushFit?.mirrorId;
  const reference=fitId && geometry.mirrors.find(m=>m?.id===fitId && (!siteId || m.site_id===siteId) && validPoint(m));
  const fitMirrors=reference ? [{...mirrorTemplate,...config.mirrorDefaults,...reference,...config.mirrorOverrides?.[fitId]}] : [];
  const vehicle = checkedVehicle(originalVehicle,config.vehicle,fitMirrors);
  const sensors=checkedSensors(config.sensors ?? truckSensors(vehicle));
  vehicle.transportWidth=transportWidth(vehicle,sensors);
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
  const fixes=checkedRoute(original.map(p=>({...p,x:p.x-origin.x,y:p.y-origin.y})));
  const pose=config.cleaningPose && {...config.cleaningPose};
  if(pose) {
    if(pose.facing===undefined)pose.facing=fieldContext?.tower?'mixed':'road';
    if(!['mixed','tower','road'].includes(pose.facing))throw Error('镜面朝向策略需为 mixed、tower 或 road');
    if(pose.facing!=='road' && !fieldContext?.tower)throw Error('此镜面朝向策略需要集热塔坐标，请配置 fieldContext.tower 或选择按镜道朝向');
  }
  const route=pose?.interpolateRing && road.role==='circumferential'?interpolateRing(fixes):fixes;
  const active=fieldContext?.roads.find(r=>r.id===road.id);
  if(active) {
    active.points=route;
    fieldContext.sourcePoints=fixes;
    fieldContext.sourceLengthM=routeLength(fixes);
    fieldContext.interpolated=route!==fixes;
  }
  const field = road.site_id ?? siteId;
  const fieldRows = geometry.mirrors.filter(m => m && (!field || m.site_id === field));
  const placed = fieldRows.filter(validPoint);
  let mirrors = checkedMirrors(placed, config.mirrorDefaults, config.mirrorOverrides ?? {}, origin);
  const slice = snapshot.scene_slice;
  // This legacy export contains the whole 50 m neighbourhood of a planning
  // line. Keep every mirror in the spatial index, with no implicit wash jobs.
  const preview=slice?.kind==='50m-swept-corridor' && road.evidence==='planned_semicircle' && !pose;
  let service=config.service;
  if(preview) {
    service={stations:[],...service,obstacleMirrors:[...mirrors,...(service?.obstacleMirrors??[])]};
    mirrors=[];
  }
  const supply=serviceOptions(service,route,mirrors,vehicle);
  if(pose) {
    if(!active||!Number.isFinite(pose.tilt)||pose.tilt<=0||pose.tilt>Math.PI/2)throw Error('清洗姿态需提供作业环道与有效倾角');
    const aligned=alignFieldMirrors(mirrors,supply.service?.obstacleMirrors??[],fieldContext,active,pose.tilt,config.mirrorOverrides,pose.facing);
    mirrors=aligned.tasks;
    if(supply.service?.obstacleMirrors)supply.service.obstacleMirrors=aligned.obstacles;
  }
  const version = snapshot.baseline_id ?? snapshot.version?.version_id ?? snapshot.layout?.id ?? snapshot.geometry_revision ?? null;
  // A cropped ring has the same swept wash constraints as a multi-ring
  // job. Preserve free-form and preview sections that have no ring task.
  const ringTask=slice?.kind==='reviewed-single-aisle' && road.ring_id!=null && !!pose;
  const section = slice?.mirrorSide && {id:'selected-field-aisle',fromM:0,mirrorSide:slice.mirrorSide,
    ...(ringTask?{kind:'wash',ringId:String(road.ring_id)}:{})};
  const workSections=config.workSections ?? (section?[section]:null);
  const gate=config.continueAtM;
  validateContinueAt(gate,config.finishAtExit,route,mirrors);
  if(config.finishAtExit===true && (!Array.isArray(workSections) || !workSections.some(p=>p?.kind==='wash')))
    throw Error('连续作业需要清洗通道');
  if(workSections) {
    const ids=validateWorkSections(workSections,route);
    for(const part of workSections) {
      if(part.kind!=null && !['wash','transit'].includes(part.kind))throw Error('清洗任务路段类型无效');
    }
    for(const mirror of mirrors) {
      const part=workSections.findLast(s=>s.fromM<=mirror.stationM);
      if(mirror.workSection && (!ids.has(mirror.workSection) || part && (part.kind==='transit'||part.id!==mirror.workSection)))
        throw Error('作业镜未分配到对应清洗通道');
      if(part?.ringId!=null && mirror.alignment)mirror.alignment.ringId=String(part.ringId);
    }
  }
  return {schema: 'heliohelix.scene.v1', name: String(snapshot.project?.name || 'SOSSIM 镜场'),
    source: ['SOSSIM', snapshot.geometry_revision == null ? '' : 'DT V' + snapshot.geometry_revision,
      slice?.displayName ?? (road.key || road.id),slice?.source ?? '三维姿态为模板'].filter(Boolean).join(' · '),
    ...actorOptions(config.actors),...trafficOptions(config.traffic??doc.traffic??snapshot.traffic),
    feedback:resolveFeedback(config.feedback??snapshot.feedback),mission:config.mission??snapshot.mission,
    ...modelOptions(config.models ?? snapshot.models),lighting:resolveLighting(config.lighting??snapshot.lighting),
    ...interactionOptions(config.interactions ?? snapshot.interactions ?? vehicle.interactions),...(config.terrain ? {terrain:checkedTerrain(config.terrain)} : {}),
    vehicle, docking:dockingFor(vehicle,config.docking), sensors, route, mirrors,...supply,...(fieldContext?{fieldContext}:{}),
    ...(pose?{cleaningPose:pose}:{}),
    road: {id: road.id, key: road.key, width: road.width_m, oneWay: road.one_way === true, role: road.role,
      siteId: field, editorLink:road.editor_link===true, ...(road.ring_id!=null?{ringId:String(road.ring_id)}:{}), surface: road.surface, evidence: road.evidence ?? null, from: road.from, to: road.to,
      ...(preview?{previewOnly:true}:{}),...(workSections?{workSections:workSections.map(s=>({...s}))}:{}),...(config.finishAtExit===true?{finishAtExit:true,...(gate===undefined?{}:{continueAtM:gate})}:{})},
    provenance: {kind: 'sossim', baselineId: snapshot.baseline_id ?? null, snapshotId: snapshot.snapshot_id ?? null, slice: snapshot.scene_slice ?? null, geometryRevision: snapshot.geometry_revision ?? null,
      projectId: snapshot.project?.id ?? null, version, siteId: field, anchor: snapshot.anchor ?? null, origin,
      unpositioned: fieldRows.length - placed.length, positioned: placed.length, defaults: '未提供的三维参数采用双弓演示模板'}};
}
