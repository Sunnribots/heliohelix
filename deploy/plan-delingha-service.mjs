// Run inside the access-controlled HelioHelix ECS against the output of export-delingha-aisle.cjs.
import {readFileSync} from 'node:fs';
import {importScene,routeLength} from '../scene.mjs';
import {RoutePlanner} from '../service.mjs';

const input=JSON.parse(readFileSync(process.argv[2]??0,'utf8'));
if(input.project?.id!=='project-01'||input.scene_slice?.kind!=='reviewed-single-aisle' ||
    !['project-01-site-1','project-01-site-3'].includes(input.site_id)) {
  throw Error('需要指定德令哈已复核镜道切片');
}
// Only this explicit planning step may add a demonstration charging bay.
const dockingDisabled=input.heliohelix.docking===null;
if(dockingDisabled)delete input.heliohelix.docking;
const scene=importScene(input), planner=new RoutePlanner(scene);
// A reviewed single aisle does not document a loop via the trunk road.
// Check approach clearance for display, never infer an exit by reversing it.
function approachClear(planner,station) {
  return planner.spur(station)?.every(p=>planner.clear(p)) ?? false;
}
const candidates=[];
// The 50 MW export includes extra obstacle coverage at the aisle entrance only.
const limit=input.site_id==='project-01-site-1'?Math.min(20,planner.end):planner.end;
for(let roadStationM=0;roadStationM<=limit;roadStationM+=2) {
  const entry=planner.road(roadStationM);
  if(!planner.aisle(Math.max(0,roadStationM-2),roadStationM).every(p=>planner.clear(p)))break;
  for(const side of [-1,1]) for(const radius of [7,9,12,15]) for(const lead of [0,3]) {
    const yaw=entry.yaw;
    const local=(forward,lateral)=>({x:entry.x+Math.cos(yaw)*forward-side*Math.sin(yaw)*lateral,
      y:entry.y+Math.sin(yaw)*forward+side*Math.cos(yaw)*lateral});
    const access=[local(0,0)];
    if(lead)access.push(local(lead,0));
    for(let i=1;i<=6;i++) {
      const turn=i*Math.PI/12;
      access.push(local(lead+radius*Math.sin(turn),radius*(1-Math.cos(turn))));
    }
    access.push(local(lead+radius,radius+14));
    const station={roadStationM,access,bay:{...access.at(-1),yaw:yaw+side*Math.PI/2}};
    if(approachClear(planner,station))candidates.push({...station,travelM:roadStationM+routeLength(access)});
  }
}

function separated(a,b) {
  return Math.hypot(a.bay.x-b.bay.x,a.bay.y-b.bay.y)>=16;
}
const labels=[['field-battery','候选充电车巢','battery'],['field-water-1','候选补水位 1','water'],
  ['field-water-2','候选补水位 2','water']];
function stationsFor(...options) {
  return options.map(({travelM,...station},i)=>{
    const [id,label,kind]=labels[i];
    return {...station,id,label,kind,siteId:scene.road.siteId,roadId:scene.road.id,
      reachable:false,evidence:'候选泊位，仅校核进站扫掠。缺少前进出站及回环路线，暂不调度'};
  });
}
function choose() {
  const options=candidates.sort((a,b)=>a.travelM-b.travelM);
  function clearApproaches(stations) {
    const routePlanner=new RoutePlanner({...scene,service:{...scene.service,stations}});
    return stations.every(s=>approachClear(routePlanner,s) &&
      routePlanner.aisle(0,s.roadStationM).every(p=>routePlanner.clear(p)));
  }
  const powerOptions=options.filter(power=>clearApproaches(stationsFor(power)));
  const waterOptions=options.filter(water=>clearApproaches([{...stationsFor(water)[0],kind:'water'}]));
  let pair;
  for(const power of powerOptions) {
    const waters=waterOptions.filter(candidate=>separated(power,candidate));
    for(const [i,a] of waters.entries()) {
      const two=stationsFor(power,a);
      if(!clearApproaches(two))continue;
      pair??=two;
      for(const b of waters.slice(i+1)) {
        if(!separated(a,b))continue;
        const three=stationsFor(power,a,b);
        if(clearApproaches(three))return three;
      }
    }
  }
  if(pair)return pair;
  if(input.site_id==='project-01-site-1')return [];
  throw Error('当前镜面模型和车辆扫掠下未发现可同时进站的候选充电及补水泊位（候选 '+options.length+'，单独可用充电 '+powerOptions.length+'、补水 '+waterOptions.length+'）');
}

const service=input.heliohelix.service;
if(service.stations.some(s=>s.exit))throw Error('已有出站路线，不应用候选泊位覆盖');
service.stations=choose();
if(dockingDisabled && !service.stations.length)input.heliohelix.docking=null;
// A candidate-only scene cannot support the exporter's low-resource drill.
if(service.initialWaterL===520 && service.initialEnergyKWh===29.2) {
  delete service.initialWaterL;
  delete service.initialEnergyKWh;
}
// Persist the resolved working poses for raw consumers as well as the
// configurable runtime. Source coordinates and DT fixes stay intact.
for(const [index,m] of scene.mirrors.entries()) {
  Object.assign(input.geometry.mirrors[index],{azimuth:m.azimuth,tilt:m.tilt,stationM:m.stationM});
}
for(const [index,m] of scene.service.obstacleMirrors.entries()) {
  Object.assign(input.heliohelix.service.obstacleMirrors[index],{
    azimuth:m.azimuth,tilt:m.tilt,cleaningRoadId:m.cleaningRoadId
  });
}
importScene(input);
process.stderr.write('仅进站扫掠通过的候选泊位（不参与调度） '+(service.stations.map(s=>s.kind+' '+s.roadStationM+' m').join('、')||'无')+'\n');
process.stdout.write(JSON.stringify(input)+'\n');
