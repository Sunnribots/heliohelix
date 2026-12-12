#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const path = require('node:path');

const projectId = 'project-01';
const siteId = 'project-01-site-3';
const snapshotId = '46bc485c-0c12-82c1-afce-9f911a2f28f3';
const scenarioId = 'fbebf8e9-560e-8340-a729-c331a4703edb';
const roadId = 'work-link-bd21815f-bfa6-48ba-a5eb-5f5dd125dcfa';
const mirrorDefaults = {width:5.8,height:3.5,z:2.55,cols:2,rows:2,tilt:Math.PI*80/180};
const documentedEvidence = new Set(['image_interpreted','operator_confirmed','surveyed','measured','verified','field_collected']);
const mainRoles = new Set(['main','entrance','field-entrance','site-access','perimeter','trunk','image-road']);
const point = p => p && Number.isFinite(p.x) && Number.isFinite(p.y);
const distance = (a,b) => Math.hypot(a.x-b.x,a.y-b.y);

async function loadSnapshot(input) {
  if (input !== '--frozen') return JSON.parse(fs.readFileSync(input || 0,'utf8'));
  // Run as the SOSSIM service account on its ECS; no business data leaves the SQL transaction except the selected slice.
  const {connect} = require(path.join(process.cwd(),'db.js'));
  const pool = connect('/etc/sossim/postgres.json');
  const db = await pool.connect();
  try {
    await db.query('BEGIN READ ONLY');
    const {rows:[row]} = await db.query('SELECT document FROM snapshots WHERE id=$1 AND project_id=$2',[snapshotId,projectId]);
    if (!row) throw Error('找不到指定的德令哈冻结想定');
    return row.document;
  } finally {
    await db.query('ROLLBACK');
    db.release();
    await pool.end();
  }
}

function segment(a,b,from) {
  const dx=b.x-a.x,dy=b.y-a.y,length=Math.hypot(dx,dy);
  return {a,b,from,length,ux:dx/length,uy:dy/length,yaw:Math.atan2(dy,dx)};
}

function projection(p,{a,from,length,ux,uy,yaw}) {
  const x=p.x-a.x,y=p.y-a.y,t=x*ux+y*uy;
  const clamped=Math.max(0,Math.min(length,t));
  return {stationM:from+clamped,distanceM:Math.hypot(x-clamped*ux,y-clamped*uy),offsetM:-x*uy+y*ux,yaw};
}

function localPoint(p,origin) {
  return {x:p.x-origin.x,y:p.y-origin.y};
}

function roadLegs(points) {
  let length=0;
  return points.slice(1).flatMap((b,i)=>{
    const a=points[i];
    if(distance(a,b)===0)return [];
    const leg=segment(a,b,length);
    length+=leg.length;
    return [leg];
  });
}

function segmentGap(a,b) {
  const x=b.a.x-a.a.x,y=b.a.y-a.a.y,det=a.ux*b.uy-a.uy*b.ux;
  if(Math.abs(det)>1e-9) {
    const u=(x*b.uy-y*b.ux)/det,v=(x*a.uy-y*a.ux)/det;
    if(u>=0&&u<=a.length&&v>=0&&v<=b.length)return 0;
  }
  return Math.min(projection(a.a,b).distanceM,projection(a.b,b).distanceM,
    projection(b.a,a).distanceM,projection(b.b,a).distanceM);
}

function siteTower(snapshot,origin,siteId='project-01-site-3') {
  const reference=snapshot.field_references?.find(r=>r.site_id===siteId&&point(r.tower));
  if(!reference)return null;
  const {frame,tower}=reference,anchor=snapshot.anchor;
  let converted=tower;
  if(Number.isFinite(frame?.lon)&&Number.isFinite(frame?.lat)&&Number.isFinite(anchor?.lon)&&Number.isFinite(anchor?.lat)&&
      (frame.lon!==anchor.lon||frame.lat!==anchor.lat)) {
    // Same WGS84 local east/north transform used by MFOSOSS public/geospatial.js.
    const radians=Math.PI/180,metersPerDegree=6378137*radians;
    const frameX=metersPerDegree*Math.cos(frame.lat*radians),anchorX=metersPerDegree*Math.cos(anchor.lat*radians);
    converted={x:(frame.lon-anchor.lon+tower.x/frameX)*anchorX,y:(frame.lat-anchor.lat)*metersPerDegree+tower.y};
  }
  return {...localPoint(converted,origin),evidence:tower.evidence??'unknown',label:tower.label??'本场集热塔'};
}

function fieldRoads(snapshot,origin,workLegs,siteId='project-01-site-3',maxGap=200) {
  const all=snapshot.geometry.roads.flatMap(road=>{
    if(road.site_id!==siteId||road.enabled===false||!Array.isArray(road.points)||!road.points.every(point))return [];
    const legs=roadLegs(road.points);
    if(!legs.length)return [];
    const ring=road.ring_id??road.survey_ring??null;
    const kind=road.work_path_type==='main'||mainRoles.has(road.role)?'main':
      ring!==null||road.role==='circumferential'?'ring':'aisle';
    const evidence=road.evidence??'unknown', sourceEvidence=road.source_evidence??null;
    const planned=!documentedEvidence.has(evidence)||sourceEvidence!==null&&!documentedEvidence.has(sourceEvidence);
    const gap=Math.min(...legs.flatMap(leg=>workLegs.map(work=>segmentGap(leg,work))));
    const record={id:road.id,kind,ringId:ring===null?null:String(ring),points:road.points.map(p=>localPoint(p,origin)),
      widthM:Number.isFinite(road.width_m)&&road.width_m>0?road.width_m:null,evidence,planned,
      ...(sourceEvidence===null?{}:{sourceEvidence})};
    return [{record,legs,gap,role:road.role,keys:new Set([road.id,road.key,road.path_id,road.editor_parent,road.mfososs_road_key])}];
  });
  const nearestMain=all.filter(({record})=>record.kind==='main'&&!record.planned).sort((a,b)=>a.gap-b.gap)[0];
  // Keep source vertices and identities intact. The additional 50 m includes
  // the planned spurs while the displayed field can crop to its live radius.
  return all.filter(row=>row.gap<=maxGap||row===nearestMain);
}

function cleaningRoadFor(mirror,rows,tower) {
  const radial=tower?Math.atan2(mirror.y-tower.y,mirror.x-tower.x):null;
  const candidates=rows.flatMap(row=>{
    if(row.record.kind==='main'||row.record.kind!=='ring'&&row.role!=='aisle')return [];
    const nearest=row.legs.map(leg=>projection(mirror,leg)).reduce((a,b)=>a.distanceM<=b.distanceM?a:b);
    if(nearest.distanceM>14||radial!==null&&Math.abs(Math.cos(nearest.yaw-radial))>Math.sin(Math.PI*35/180))return [];
    return [{id:row.record.id,distance:nearest.distanceM,direct:typeof mirror.road==='string'&&row.keys.has(mirror.road),
      ring:row.record.kind==='ring',planned:row.record.planned}];
  });
  candidates.sort((a,b)=>Number(b.direct)-Number(a.direct)||Number(b.ring)-Number(a.ring)||
    a.distance-b.distance||Number(a.planned)-Number(b.planned)||a.id.localeCompare(b.id));
  return candidates[0]?.id;
}

function makeSlice(snapshot) {
  const {project,geometry,geometry_revision,anchor,baseline_id}=snapshot;
  if(project?.id!==projectId || geometry_revision!==31 || !baseline_id || !geometry) throw Error('需使用德令哈中控 DT V31 冻结快照');
  const road=geometry.roads.find(r=>r.id===roadId && r.site_id===siteId);
  if(!road || road.evidence!=='operator_confirmed' || road.ring_id!=='39' || road.role!=='circumferential' ||
      road.enabled===false || !Array.isArray(road.points) || road.points.length<2 || !road.points.every(point)) {
    throw Error('第 39 环已复核通道的路段或证据不匹配');
  }
  const origin=road.points[0],legs=roadLegs(road.points);
  const length=legs.at(-1)?legs.at(-1).from+legs.at(-1).length:0;
  if (length<45) throw Error('所选作业通道过短');
  const physical=geometry.mirrors.filter(m=>m.site_id===siteId&&point(m)&&
    ['image_interpreted','operator_confirmed'].includes(m.evidence));
  const positioned=physical.map(m=>({mirror:m,nearest:legs.map(leg=>projection(m,leg)).reduce((a,b)=>a.distanceM<=b.distanceM?a:b)}));
  const targets=positioned
    .filter(({nearest:n})=>n.stationM>=7 && n.stationM<=length-7 && n.offsetM>0 && n.distanceM>=3.3 && n.distanceM<=5.6)
    .sort((a,b)=>a.nearest.stationM-b.nearest.stationM);
  if(targets.length<6) throw Error('连续作业通道没有足够的同侧实际镜心');
  const mirrors=targets.map(({mirror,nearest})=>({...mirror,stationM:nearest.stationM,workSection:'selected-field-aisle',
    azimuth:nearest.yaw-Math.PI/2,poseEvidence:'规划停镜姿态；三维尺寸、离地高度和镜型待现场核验'}));
  const targetIds=new Set(mirrors.map(m=>m.id));
  const roads=fieldRoads(snapshot,origin,legs),tower=siteTower(snapshot,origin);
  const towerInSnapshot=tower&&{x:tower.x+origin.x,y:tower.y+origin.y};
  // The service approaches lie within 40 m of the aisle. Keep the next 50 m
  // as context for the moving sensor window during both washing and servicing.
  const obstacleMirrors=positioned.filter(({mirror,nearest})=>!targetIds.has(mirror.id) && nearest.distanceM<=90)
    .map(({mirror,nearest})=>{
      const cleaningRoadId=cleaningRoadFor(mirror,roads,towerInSnapshot);
      return {...mirrorDefaults,id:mirror.id,evidence:mirror.evidence,...localPoint(mirror,origin),
        azimuth:nearest.yaw-Math.sign(nearest.offsetM)*Math.PI/2,...(cleaningRoadId?{cleaningRoadId}:{})};
    });
  return {project,site_id:siteId,snapshot_id:snapshotId,geometry_revision,anchor,baseline_id,
    scene_slice:{scenarioId,snapshotId,kind:'reviewed-single-aisle',displayName:'10 MW 二号镜场 · 第 39 环人工标绘段',
      connections:{start:'接规划半环，约 237 m 后至模型主路',end:'接模型主路'},
      lengthMeters:length,mirrorSide:'left',mirrorsInSlice:mirrors.length,
      source:'5 点插值，缺少实车轨迹 · 镜心与塔位取自影像 · 镜型、80° 清洗姿态和补给位为仿真配置'},
    geometry:{roads:[road],mirrors},heliohelix:{roadId,mirrorDefaults,cleaningPose:{interpolateRing:true,tilt:mirrorDefaults.tilt},fieldContext:{radiusM:150,roads:roads.map(r=>r.record),tower},
      vehicle:{arm:{brushFit:{mirrorId:mirrors[0].id,edgeMarginM:.1}}},service:{stations:[],obstacleMirrors,
        initialWaterL:520,initialEnergyKWh:29.2,waterReserveL:500,energyReserveKWh:28.8}}};
}

module.exports={point,distance,roadLegs,projection,localPoint,siteTower,fieldRoads,cleaningRoadFor};
if(require.main===module)loadSnapshot(process.argv[2]).then(snapshot=>{
  const slice=makeSlice(snapshot);
  process.stderr.write(`DT V${slice.geometry_revision} / ${slice.scene_slice.lengthMeters.toFixed(1)} m / ${slice.geometry.mirrors.length} 面 / 周边干涉镜 ${slice.heliohelix.service.obstacleMirrors.length}\n`);
  process.stdout.write(JSON.stringify(slice)+'\n');
}).catch(error=>{console.error(error.message);process.exitCode=1;});
