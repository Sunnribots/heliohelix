// On-demand, single-site DT trial. Only the work pass and mirror centres
// are site data. A virtual depot is attached upstream of the first gate.
import {prepareField} from './fleet-prepare.mjs';
import {importScene,routePose} from './scene.mjs';
import {RoutePlanner} from './service.mjs';
import {LaneMission} from './mission.mjs';
import {faceRoad} from './ring-geometry.mjs';

const shape={width:5.8,height:3.5,z:2.5,cols:2,rows:2,tilt:80*Math.PI/180};
const apronM=34;
const point=p=>Number.isFinite(p?.x)&&Number.isFinite(p?.y);
const measured=new Set(['operator_confirmed','image_interpreted','surveyed','measured','verified','field_collected']);
const kind=r=>r.type==='main'||r.role==='main'||r.role==='junction'?'main':r.ring!=null?'ring':'aisle';

function choices(network,roads,mirrors){
  const out=[];
  for(const lane of network.lanes){
    const sources=lane.sourceKeys.map(k=>roads.get(k)).filter(r=>r?.enabled);
    const width=Math.min(...sources.map(r=>r.widthM));
    if(!Number.isFinite(width)||width<network.stats.vehicleWidthM)continue;
    const sides={left:[],right:[]};
    // Reserve space for detection, brush travel and stow at the gates. This
    // is an offline work order, not a source of observations for the driver.
    for(const id of lane.mirrorIds){
      const m=mirrors.get(id);
      const {side,distance,station}=faceRoad({...m,width:shape.width},lane,shape.tilt).alignment;
      const margin=(width-network.stats.vehicleWidthM)/2;
      if(distance<Math.max(2.5,3.8-margin)||distance>5.55+margin||station<10||station>lane.lengthM-10)continue;
      sides[side].push(m);
    }
    for(const [side,tasks] of Object.entries(sides)){
      if(!tasks.length)continue;
      const confidence=tasks.filter(m=>measured.has(m.evidence)).length/tasks.length;
      // Prefer a short, well-evidenced pass over a distant isolated panel.
      const score=confidence*10+Math.min(tasks.length,12)-lane.lengthM/200-(lane.inferred?1:0);
      out.push({lane,sources,width,side,tasks,score});
    }
  }
  return out.sort((a,b)=>b.score-a.score);
}

// Both bays use one straight, so the second stop can be entered directly
// from the first. All four turns are 10 m radius, the last exit has 14 m
// of straight runway. Frame and stationing are local to the imported route.
function virtualBays(siteId,roadId,yaw,sign){
  const c=Math.cos(yaw),s=Math.sin(yaw);
  const p=(x,y)=>({x:c*x-sign*s*y,y:s*x+sign*c*y});
  const arc=(x,y,a)=>Array.from({length:19},(_,i)=>{
    const t=(a+i*5)*Math.PI/180;
    return p(x+10*Math.cos(t),y+10*Math.sin(t));
  });
  const entrance=[p(5,0),...arc(8,10,-90)];
  const stops=[p(18,26),p(18,48)];
  const exit=[...arc(8,62,0),...arc(-8,62,90),...arc(-8,10,180),p(0,0)];
  return ['swap','water'].map((kind,i)=>({
    id:'virtual-'+kind,kind,label:i?'虚拟补水位':'虚拟换电位',siteId,roadId,
    roadStationM:5,returnStationM:0,access:[...entrance,...stops.slice(0,i+1)],
    bay:{...stops[i],yaw:yaw+sign*Math.PI/2},exit:[...stops.slice(i),...exit],
    evidence:'仿真场坪，泊位与进出线未实测'
  }));
}

// Most entrances in the middle of a dense field have neighbouring rows.
// Reject occupied station pads before assembling a trial's context.
function padCheck(mirrors){
  const cells=new Map(),cell=x=>Math.floor(x/16);
  for(const m of mirrors.values()){
    const key=cell(m.x)+','+cell(m.y);
    if(!cells.has(key))cells.set(key,[]);
    cells.get(key).push(m);
  }
  return (x,y)=>{
    for(let i=cell(x-11);i<=cell(x+11);i++)for(let j=cell(y-11);j<=cell(y+11);j++){
      if(cells.get(i+','+j)?.some(m=>Math.hypot(m.x-x,m.y-y)<11))return false;
    }
    return true;
  };
}

function makeDoc(field,selection,points,side,ordered,roads,mirrors,sign,padFree){
  const {site_id,geometry_revision,baseline_id}=field;
  const {lane,width,sources}=selection;
  const yaw=Math.atan2(points[1].y-points[0].y,points[1].x-points[0].x);
  const origin={x:points[0].x-apronM*Math.cos(yaw),y:points[0].y-apronM*Math.sin(yaw)};
  const local=p=>({x:p.x-origin.x,y:p.y-origin.y});
  const route=[origin,...points];
  const bounds=k=>[Math.min(...route.map(p=>p[k]))-145,Math.max(...route.map(p=>p[k]))+145];
  const [x0,x1]=bounds('x'),[y0,y1]=bounds('y');
  const nearby=p=>p.x>=x0&&p.x<=x1&&p.y>=y0&&p.y<=y1;
  const tower=point(field.tower)?{...local(field.tower),evidence:field.tower.evidence,site_id}:null;
  const id='trial-'+lane.id;
  const taskIds=new Set(ordered.map(m=>m.id));
  const stations=virtualBays(site_id,id,yaw,sign);
  if(stations.some(({bay})=>!padFree(bay.x+origin.x,bay.y+origin.y)))return null;
  const sourceIds=[...new Set(sources.map(r=>r.id))];
  const nearbyRoads=[{id,kind:'aisle',points:route.map(local),widthM:width,planned:true,site_id}];
  for(const r of roads.values()){
    if(!r.enabled||!r.points?.length||!r.points.every(point)||r.id===id)continue;
    if(!sourceIds.includes(r.id)&&!r.points.some(nearby))continue;
    if(!r.points.some(p=>p.x!==r.points[0].x||p.y!==r.points[0].y))continue;
    nearbyRoads.push({id:r.id,kind:kind(r),points:r.points.map(local),widthM:r.widthM,
      evidence:r.evidence,ringId:r.ring,planned:!measured.has(r.evidence),site_id});
  }
  const obstacleMirrors=[];
  for(const m of mirrors.values()){
    if(taskIds.has(m.id)||!nearby(m))continue;
    const position=local(m);
    const azimuth=tower?Math.atan2(tower.y-position.y,tower.x-position.x):yaw+Math.PI/2;
    obstacleMirrors.push({...shape,id:m.id,site_id,...position,azimuth,evidence:m.evidence,cleaningRoadId:roads.get(m.road)?.id});
  }
  if(obstacleMirrors.length>8000||nearbyRoads.length>4000||
    nearbyRoads.reduce((n,r)=>n+r.points.length,0)>100000)return null;
  const section={id:lane.label,kind:'wash',fromM:apronM,mirrorSide:side,sourceIds,
    ...(lane.ring==null?{}:{ringId:String(lane.ring)})};
  const source=[
    'DT 贯通作业道 '+lane.lengthM.toFixed(1)+' m，单侧选取 '+ordered.length+' 面',
    lane.inferred?'含规划或登记锚点接续':'按登记路点行驶',
    ordered.every(m=>measured.has(m.evidence))?'镜位据影像或现场登记':'镜位含设计或待核实记录',
    '镜面尺寸采用 5.8 × 3.5 m 模板',
    ...(sources.some(s=>s.assumedWidth)?['缺失路宽按 4 m 试算']:[]),
    '入口前 '+apronM+' m 接驳段、换电及补水回路为虚拟布局，未实车核验'
  ].join(' · ');
  const tasks=ordered.map(({id,x,y,evidence})=>({id,x,y,site_id,evidence,workSection:section.id}));
  return {
    project:{id:field.project_id,name:field.project_name},site_id,geometry_revision,baseline_id,
    scene_slice:{kind:'project-aisle',displayName:field.site_name+' · '+lane.label,
      source,sourceIds,mirrorSide:side,lengthMeters:apronM+lane.lengthM,mirrorsInSlice:tasks.length},
    geometry:{roads:[{id,key:id,site_id,points:route,role:'aisle',evidence:'virtual_depot_and_dt_aisle',
      width_m:width,enabled:true,one_way:!lane.reversible,surface:'unpaved'}],mirrors:tasks},
    heliohelix:{roadId:id,finishAtExit:true,mirrorDefaults:shape,
      workSections:[{id:'虚拟接驳',kind:'transit',fromM:0,mirrorSide:side},section],
      models:{nextMirror:{model:'lidar'}},vehicle:{arm:{brushFit:{mirrorId:tasks[0].id,edgeMarginM:.1}}},
      fieldContext:{radiusM:150,tower,roads:nearbyRoads},cleaningPose:{facing:'road',tilt:shape.tilt},
      service:{stations,obstacleMirrors,waterReserveL:500,energyReserveKWh:28.8}}
  };
}

// Reuse the physical footprint and forward-only route checks of the actual
// simulator. This pass checks feasibility, it never runs a cleaning step.
function usable(doc){
  let scene;
  try{scene=importScene(doc);}
  catch(error){
    error.issues=['场区几何数据不适合单车仿真。'+error.message];
    throw error;
  }
  if(!new LaneMission(scene).find(0))return false;
  const planner=new RoutePlanner(scene),start={meters:0,pose:routePose(scene.route,0)};
  const [battery,water]=scene.service.stations;
  return planner.plan(start,battery)&&planner.plan(start,water,battery)&&planner.plan(start,water)&&
    planner.aisle(0,planner.end).every(p=>planner.clear(p));
}

export function singleScene(field){
  const {network,roads:valid}=prepareField(field,{singleTruck:true});
  const roads=new Map(valid.map((r,i)=>[r.key,{...r,assumedWidth:field.roads[i].widthM==null}]));
  const mirrors=new Map(field.mirrors.filter(point).map(m=>[m.id,m]));
  const candidates=choices(network,roads,mirrors),padFree=padCheck(mirrors);
  for(const selection of candidates){
    const {lane,tasks,side}=selection;
    for(const reverse of lane.reversible?[false,true]:[false]){
      const direction=reverse?(side==='left'?'right':'left'):side;
      const points=reverse?[...lane.points].reverse():lane.points;
      const ordered=reverse?[...tasks].reverse():tasks;
      for(const sign of [1,-1]){
        const doc=makeDoc(field,selection,points,direction,ordered,roads,mirrors,sign,padFree);
        if(doc&&usable(doc))return doc;
      }
    }
  }
  const error=Error('当前镜场缺少可运行的单车镜道');
  error.issues=[candidates.length?'未找到可供车辆前进出入的虚拟补给空间，请核对作业道入口、弯道和周边镜位净空。':
    '未找到可侧向触达的同侧镜面，请核对 DT 镜位与镜道间距及两端靠镜空间。'];
  throw error;
}
