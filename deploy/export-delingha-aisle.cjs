#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const path = require('node:path');

const projectId = 'project-01';
const siteId = 'project-01-site-3';
const snapshotId = '46bc485c-0c12-82c1-afce-9f911a2f28f3';
const scenarioId = 'fbebf8e9-560e-8340-a729-c331a4703edb';
const roadId = 'work-link-bd21815f-bfa6-48ba-a5eb-5f5dd125dcfa';
const mirrorDefaults = {width:5.8,height:3.5,z:2.55,cols:2,rows:2,tilt:Math.PI*72/180};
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

function makeSlice(snapshot) {
  const {project,geometry,geometry_revision,anchor,baseline_id}=snapshot;
  if(project?.id!==projectId || geometry_revision!==31 || !baseline_id || !geometry) throw Error('需使用德令哈中控 DT V31 冻结快照');
  const road=geometry.roads.find(r=>r.id===roadId && r.site_id===siteId);
  if(!road || road.evidence!=='operator_confirmed' || road.ring_id!=='39' || road.role!=='circumferential' ||
      road.enabled===false || !Array.isArray(road.points) || road.points.length<2 || !road.points.every(point)) {
    throw Error('第 39 环已复核通道的路段或证据不匹配');
  }
  const origin=road.points[0], legs=[];
  let length=0;
  for(let i=1;i<road.points.length;i++) {
    if(distance(road.points[i-1],road.points[i])===0)continue;
    const leg=segment(road.points[i-1],road.points[i],length);
    length+=leg.length;legs.push(leg);
  }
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
  // The service approaches lie within 40 m of the aisle. Keep the next 50 m
  // as context for the moving sensor window during both washing and servicing.
  const obstacleMirrors=positioned.filter(({mirror,nearest})=>!targetIds.has(mirror.id) && nearest.distanceM<=90)
    .map(({mirror,nearest})=>({...mirrorDefaults,id:mirror.id,evidence:mirror.evidence,
      x:mirror.x-origin.x,y:mirror.y-origin.y,azimuth:nearest.yaw-Math.sign(nearest.offsetM)*Math.PI/2}));
  return {project,site_id:siteId,snapshot_id:snapshotId,geometry_revision,anchor,baseline_id,
    scene_slice:{scenarioId,snapshotId,kind:'reviewed-single-aisle',displayName:'10 MW 二号镜场 · 第 39 环单通道',
      lengthMeters:length,mirrorSide:'left',mirrorsInSlice:mirrors.length,
      source:'源路为 DT 已复核原有通道，镜心为本场影像判读。镜型、姿态、补给位和初始低水低电为模拟设置，通行待现场核验'},
    geometry:{roads:[road],mirrors},heliohelix:{roadId,mirrorDefaults,
      vehicle:{arm:{brushFit:{mirrorId:mirrors[0].id,edgeMarginM:.1}}},service:{stations:[],obstacleMirrors,
        initialWaterL:503,initialEnergyKWh:29,waterReserveL:500,energyReserveKWh:28.8}}};
}

loadSnapshot(process.argv[2]).then(snapshot=>{
  const slice=makeSlice(snapshot);
  process.stderr.write(`DT V${slice.geometry_revision} / ${slice.scene_slice.lengthMeters.toFixed(1)} m / ${slice.geometry.mirrors.length} 面 / 周边干涉镜 ${slice.heliohelix.service.obstacleMirrors.length}\n`);
  process.stdout.write(JSON.stringify(slice)+'\n');
}).catch(error=>{console.error(error.message);process.exitCode=1;});
