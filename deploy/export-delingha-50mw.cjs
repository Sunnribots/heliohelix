#!/usr/bin/env node
'use strict';
// Run from MFOSOSS on the protected ECS. Read the same published geometry
// as SOSSIM, emitting only the selected corridor, without fleet identities.
const path=require('node:path');
const {point,distance,roadLegs,projection,localPoint,siteTower,fieldRoads,cleaningRoadFor}=require('./export-delingha-aisle.cjs');
const projectId='project-01',siteId='project-01-site-1';
const roadId='03946721-3e0d-46f8-ad2d-b05da87f1cd8';
const baseline='e71e87389273c70af013309b87822f90e7d50a03cc644cfd1f37e8033f541d12';
const day='2026-11-24',first=day+'T09:38:38.000Z',last=day+'T09:42:16.000Z';
const shape={width:5.8,height:3.5,z:2.50,cols:2,rows:2,tilt:80*Math.PI/180};
function closest(p,legs) {
  let best;
  for(const leg of legs) {
    const hit=projection(p,leg);
    if(!best||hit.distanceM<best.distanceM)best=hit;
  }
  return best;
}

function passage(points,legs) {
  if(points.length!==24 || points[0].at!==first || points.at(-1).at!==last)return null;
  const fixes=points.map(p=>({...p,...closest(p,legs)}));
  for(const [i,p] of fixes.entries()) {
    if(!point(p)||!(p.distanceM<2.5))return null;
    if(!i)continue;
    const prev=fixes[i-1],dt=(Date.parse(p.at)-Date.parse(prev.at))/1000,d=distance(prev,p);
    if(p.segment!==prev.segment||p.mapping!==prev.mapping||!(dt>0&&dt<=10)||
        d<.25||d>35||d/dt>4||p.stationM<=prev.stationM)return null;
  }
  // The next part of this road approaches closely spaced mirror centres.
  // Restrict the trial to the entry section, ending on an observed fix.
  const selected=fixes.filter(p=>p.stationM<=230);
  if(selected.length<8)return null;
  const start=selected[0].stationM,end=selected.at(-1).stationM;
  const dt=[atStation(legs,start),...legs.filter(l=>l.from>start&&l.from<end).map(l=>l.a),atStation(legs,end)];
  const offsets=selected.map(p=>p.distanceM).sort((a,b)=>a-b),half=Math.floor(offsets.length/2);
  const gps={date:day,fromM:start,toM:end,points:selected.map(p=>localPoint(p,dt[0])),
    medianOffsetM:(offsets[half]+offsets[Math.floor((offsets.length-1)/2)])/2,maxOffsetM:offsets.at(-1)};
  return {gps,dt};
}
function atStation(legs,s) {
  const leg=legs.find(l=>l.from+l.length>=s);
  return {x:leg.a.x+(s-leg.from)*leg.ux,y:leg.a.y+(s-leg.from)*leg.uy};
}
function makeSlice(snapshot,observations) {
  const {geometry,project,geometry_revision,anchor,baseline_id}=snapshot;
  const road=geometry.roads.find(o=>o.id===roadId&&o.site_id===siteId);
  if(project.id!==projectId||geometry_revision!==32||baseline_id!==baseline||
      !road?.enabled||road.role!=='circumferential'||String(road.ring_id)!=='59'||
      road.evidence!=='design_per_mirror'||!road.points.every(point)||road.width_m!==4)
    throw Error('50 MW 第 59 环项目版本或道路依据变化，需要重新核验');
  const legs=roadLegs(road.points);
  const matches=observations.map(track=>passage(track,legs)).filter(Boolean);
  if(matches.length!==1)throw Error('无法唯一复核实车连续段，不跨定位断点生成线路');
  const {gps,dt}=matches[0],origin=dt[0],work=roadLegs(dt),length=gps.toM-gps.fromM;
  const tower=siteTower(snapshot,origin,siteId);
  if(!tower)throw Error('缺少 50 MW 本场集热塔');
  const towerXY={x:tower.x+origin.x,y:tower.y+origin.y};
  // Export the observed interval, retaining every intervening DT vertex.
  // No endpoint outside the interval is claimed to be a road junction.
  const selected={id:roadId,key:road.key,site_id:siteId,role:road.role,ring_id:road.ring_id,
    evidence:road.evidence,width_m:road.width_m,one_way:road.one_way,enabled:true,points:dt.map(({x,y})=>({x,y}))};
  const roads=fieldRoads(snapshot,origin,work,siteId,120);
  const active=roads.find(x=>x.record.id===roadId);
  active.record.points=dt.map(p=>localPoint(p,origin));
  active.legs=work;
  const entry=work.filter(l=>l.from<=20),tasks=[],obstacleMirrors=[];
  for(const m of geometry.mirrors) {
    if(m.site_id!==siteId||!point(m)||distance(m,origin)>length+96)continue;
    const hit=closest(m,work);
    // Include the 50 m moving window plus chassis offset. The first 20 m
    // has an extra 40 m margin to check potential service spurs.
    if(hit.distanceM>55 && closest(m,entry).distanceM>92)continue;
    const local=localPoint(m,origin);
    const azimuth=Math.atan2(tower.y-local.y,tower.x-local.x);
    const task=hit.offsetM<0 && hit.distanceM<=8 && hit.stationM>=7 && hit.stationM<=length-7;
    if(task) {
      if(!['operator_confirmed','image_interpreted'].includes(m.evidence))throw Error('作业镜位依据待核实');
      tasks.push({id:m.id,site_id:siteId,x:m.x,y:m.y,evidence:m.evidence,stationM:hit.stationM,
        workSection:'selected-field-aisle',azimuth});
    } else {
      const cleaningRoadId=cleaningRoadFor(m,roads,towerXY);
      obstacleMirrors.push({...shape,id:m.id,site_id:siteId,...local,evidence:m.evidence,azimuth,
        ...(cleaningRoadId?{cleaningRoadId}:{})});
    }
  }
  tasks.sort((a,b)=>a.stationM-b.stationM);
  if(!tasks.length)throw Error('缺少右侧作业镜');
  return {project:{id:projectId,name:'德令哈中控 50 MW 镜场'},site_id:siteId,geometry_revision,baseline_id,anchor,
    scene_slice:{kind:'reviewed-single-aisle',displayName:'第 59 环 · '+road.key,
      lengthMeters:length,mirrorSide:'right',mirrorsInSlice:tasks.length,
      source:'DT 设计中心线 '+length.toFixed(1)+' m · '+gps.date+' 实车 GPS '+gps.points.length+' 点对照 · 镜位与塔位取自本场，镜型和倾角为仿真配置'},
    geometry:{roads:[selected],mirrors:tasks},heliohelix:{roadId,mirrorDefaults:shape,
      docking:null,cleaningPose:{interpolateRing:false,tilt:shape.tilt,facing:'tower'},
      fieldContext:{radiusM:100,roads:roads.map(r=>({...r.record,site_id:siteId})),tower:{...tower,site_id:siteId},gps},
      vehicle:{arm:{brushFit:{mirrorId:tasks[0].id,edgeMarginM:.10}}},service:{stations:[],obstacleMirrors}}};
}
function readSlice() {
  const source=name=>require(path.resolve(process.cwd(),name));
  const {Store}=source('lib/store'),{readProjectSnapshot}=source('lib/sossim-source');
  const {fixesSql,assessVehicle}=source('lib/vehicle-tracks'),{inventory}=source('lib/daily-analysis-archive');
  const {toLocal}=source('public/geospatial');
  process.env.MFOSOSS_PG_CONFIG='/etc/mfososs/postgres.json';
  const store=new Store('postgresql');
  try {
    store.db.exec('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const project=store.get('SELECT id,name,code FROM projects WHERE id=?',projectId);
    const snapshot=readProjectSnapshot(store,{projects:[project]},
      new URLSearchParams({project_id:projectId,scope:'project'}),{preview:true});
    const start='2026-11-23T16:00:00.000Z',end='2026-11-24T16:00:00.000Z';
    const observations=[];
    for(const [asset] of inventory(store,projectId,start,end)) {
      const rows=store.all(fixesSql()+' SELECT * FROM valid ORDER BY occurred_at,received_at,mapping_id LIMIT 250001',
        projectId,asset,'2026-11-22T16:00:00.000Z',end);
      const fixes=assessVehicle(rows).points.filter(p=>p.occurred_at>=first&&p.occurred_at<=last);
      observations.push(fixes.map(p=>({...toLocal(snapshot.anchor,[p.lon,p.lat]),at:p.occurred_at,segment:p.replay_segment,mapping:p.mapping_id})));
    }
    return makeSlice(snapshot,observations);
  } finally {
    store.db.exec('ROLLBACK');
    store.db.close();
  }
}
module.exports={passage,makeSlice};
if(require.main===module)process.stdout.write(JSON.stringify(readSlice())+'\n');
