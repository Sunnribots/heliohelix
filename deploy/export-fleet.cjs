#!/usr/bin/env node
'use strict';

// Run from the MFOSOSS release as in export-delingha-multi.cjs. Only this
// site's fleet input goes to stdout; no account records or GPS interpolation.
const {resolve}=require('node:path');
const {siteTower}=require('./export-delingha-aisle.cjs');
const projectId='project-01',siteId='project-01-site-1';
const point=p=>Number.isFinite(p?.x)&&Number.isFinite(p?.y);
const round=n=>Math.round(n*100)/100;
const xy=p=>({x:round(p.x),y:round(p.y)});

// Same named, millimetre-precision endpoint as SOSSIM routingEndpoint.
// Keep DT's original linework. This separate table only records aliases
// already present in the published network, never nearby unnamed points.
function publishedJunctions(roads) {
  const groups=new Map();
  for(const r of roads)for(const side of ['from','to']) {
    const name=r[side],p=side==='from'?r.points[0]:r.points.at(-1);
    const anchor=r['editor_anchor_'+side];
    if(!name||!point(p)||anchor!=null&&!point(anchor))continue;
    const a=anchor??p;
    const id=JSON.stringify([name,a.x.toFixed(3),a.y.toFixed(3)]);
    if(!groups.has(id))groups.set(id,{name,...xy(a),ends:[]});
    groups.get(id).ends.push({road:r.key,side,registered:!!anchor,gapM:Math.hypot(p.x-a.x,p.y-a.y)});
  }
  return [...groups.values()].filter(g=>g.ends.length>1&&g.ends.some(e=>e.registered));
}

function makeField(snapshot,projectId,siteId) {
  const here=r=>r.site_id===siteId;
  const site=snapshot.fields?.find(f=>f.id===siteId);
  if(!siteId||!projectId||snapshot.project?.id!==projectId||!site)
    throw Object.assign(Error('所选镜场尚未绑定本项目的镜场基线'),{status:422});
  const tower=siteTower(snapshot,{x:0,y:0},siteId);
  const {geometry}=snapshot;
  const mirrors=geometry.mirrors.filter(here).map(m=>({
    id:m.id,road:m.road,evidence:m.evidence,...(m.review==='blocked'?{review:m.review}:{}),...(point(m)?xy(m):{})
  }));
  if(!mirrors.length)throw Object.assign(Error('当前镜场尚无定日镜，请在 DT 登记镜位后再试'),{status:422});
  if(new Set(mirrors.map(m=>m.id)).size!==mirrors.length)
    throw Object.assign(Error('发现重复镜号，请在 DT 修正后再试'),{status:422});
  const roads=geometry.roads.filter(here).map(r=>{
    if(!Array.isArray(r.points)||!r.points.every(point))throw Object.assign(Error('道路坐标缺失，请先在 DT 核实断点'),{status:422});
    return {id:r.id,key:r.key,role:r.role,type:r.work_path_type,ring:r.ring_id??r.survey_ring,
      parent:r.editor_parent,group:r.path_id,
      enabled:r.enabled===true,widthM:r.width_m,oneWay:r.one_way===true,
      evidence:r.evidence,points:r.points.map(xy)};
  });
  const stations=[...snapshot.energy??[],...geometry.water??[]].filter(here)
    .filter(s=>s.enabled&&point(s)&&['water','swap','electric'].includes(s.kind))
    .map(s=>({id:s.id,label:s.label,kind:s.kind,evidence:s.evidence,
      ...xy(s),ports:s.ports,rate:s.rate,fillLPerS:s.flow_lps}));
  return {schema:'heliohelix.fleet.v1',project_id:projectId,site_id:siteId,
    project_name:snapshot.project.name,site_name:site.name,ledger_count:site.ledger_count,
    geometry_revision:snapshot.geometry_revision,baseline_id:snapshot.baseline_id,
    road_revision:snapshot.road_revision,work_network_version:geometry.work_network_version,
    tower:tower?{...xy(tower),evidence:tower.evidence}:null,roads,mirrors,stations,
    publishedJunctions:publishedJunctions(geometry.roads.filter(here))};
}
// Legacy single-field admin export. Web requests only use makeField after per-session checks.
function readField() {
  const source=name=>require(resolve(process.cwd(),name));
  const {Store}=source('lib/store'),{readProjectSnapshot}=source('lib/sossim-source');
  process.env.MFOSOSS_PG_CONFIG='/etc/mfososs/postgres.json';
  const store=new Store('postgresql');
  try {
    store.db.exec('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const project=store.get('SELECT id,name,code FROM projects WHERE id=?',projectId);
    const snapshot=readProjectSnapshot(store,{projects:[project]},
      new URLSearchParams({project_id:projectId,scope:'project'}),{preview:true});
    return makeField(snapshot,projectId,siteId);
  } finally {store.db.exec('ROLLBACK');store.db.close();}
}
module.exports={makeField};
if(require.main===module)process.stdout.write(JSON.stringify(readField())+'\n');
