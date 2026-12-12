// Run inside the access-controlled HelioHelix ECS against the output of export-delingha-aisle.cjs.
import {readFileSync} from 'node:fs';
import {importScene} from '../scene.mjs';
import {RoutePlanner} from '../service.mjs';

const input=JSON.parse(readFileSync(process.argv[2]??0,'utf8'));
if(input.project?.id!=='project-01'||input.scene_slice?.kind!=='reviewed-single-aisle' ||
    !['project-01-site-1','project-01-site-3'].includes(input.site_id)) {
  throw Error('需要指定德令哈已复核镜道切片');
}
// Only this explicit planning step may add a demonstration charging bay.
if(input.heliohelix.docking===null)delete input.heliohelix.docking;
const scene=importScene(input), planner=new RoutePlanner(scene);
const checkpoint={meters:0,pose:planner.road(0)};
const candidates=[];
// The 50 MW export includes extra obstacle coverage at the aisle entrance only.
const limit=input.site_id==='project-01-site-1'?Math.min(20,planner.end):planner.end;
for(let roadStationM=0;roadStationM<=limit;roadStationM+=2) {
  const entry=planner.road(roadStationM);
  if(!planner.clear(entry))break;
  for (const entryReverse of [false,true]) for(const side of [-1,1]) for(const radius of [7,9,12,15]) for(const lead of [0,3]) {
    const yaw=entry.yaw+(entryReverse?Math.PI:0);
    const local=(forward,lateral)=>({x:entry.x+Math.cos(yaw)*forward-side*Math.sin(yaw)*lateral,
      y:entry.y+Math.sin(yaw)*forward+side*Math.cos(yaw)*lateral});
    const access=[local(0,0)];
    if(lead)access.push(local(lead,0));
    for(let i=1;i<=6;i++) {
      const turn=i*Math.PI/12;
      access.push(local(lead+radius*Math.sin(turn),radius*(1-Math.cos(turn))));
    }
    access.push(local(lead+radius,radius+14));
    const station={roadStationM,access,...(entryReverse?{entryReverse}:{}),
      bay:{...access.at(-1),yaw:yaw+side*Math.PI/2+(entryReverse?Math.PI:0)}};
    const route=planner.plan(checkpoint,station);
    if(route)candidates.push({...station,travelM:route.distance});
  }
}

function separated(a,b) {
  return Math.hypot(a.bay.x-b.bay.x,a.bay.y-b.bay.y)>=16;
}
const labels=[['field-battery','规划充电车巢','battery'],['field-water-1','规划补水位 1','water'],
  ['field-water-2','规划补水位 2','water']];
function stationsFor(...options) {
  return options.map(({travelM,...station},i)=>{
    const [id,label,kind]=labels[i];
    return {...station,id,label,kind,siteId:scene.road.siteId,roadId:scene.road.id,
      evidence:'规划接入及泊位；按冻结镜心及模拟镜型校核，净宽、地形及通行均待现场核验'};
  });
}
function choose() {
  const options=candidates.sort((a,b)=>a.travelM-b.travelM);
  function reachable(stations) {
    const routePlanner=new RoutePlanner({...scene,service:{...scene.service,stations}});
    return stations.every(s=>routePlanner.plan(checkpoint,s)) &&
      (stations.length===1 || stations.slice(1).some(water=>routePlanner.plan(checkpoint,water,stations[0])));
  }
  const powerOptions=options.filter(power=>reachable(stationsFor(power)));
  const waterOptions=options.filter(water=>reachable([{...stationsFor(water)[0],kind:'water'}]));
  let pair;
  for(const power of powerOptions) {
    const waters=waterOptions.filter(candidate=>separated(power,candidate));
    for(const [i,a] of waters.entries()) {
      const two=stationsFor(power,a);
      if(!reachable(two))continue;
      pair??=two;
      for(const b of waters.slice(i+1)) {
        if(!separated(a,b))continue;
        const three=stationsFor(power,a,b);
        if(reachable(three))return three;
      }
    }
  }
  if(pair)return pair;
  throw Error('当前镜面模型和车辆扫掠下未发现同时可往返的规划充电及补水泊位（候选 '+options.length+'，单独可用充电 '+powerOptions.length+'、补水 '+waterOptions.length+'）');
}

input.heliohelix.service.stations=choose();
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
process.stderr.write('通过车辆扫掠校核的规划补给位：'+input.heliohelix.service.stations.map(s=>s.kind+' '+s.roadStationM+' m').join('、')+'\n');
process.stdout.write(JSON.stringify(input)+'\n');
