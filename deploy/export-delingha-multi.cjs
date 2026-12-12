#!/usr/bin/env node
'use strict';
// Execute on the protected ECS in the MFOSOSS service directory. Work on the
// published field snapshot in memory. Emit only this trial's corridor.
const path=require('node:path');
const {point,distance,roadLegs,projection,localPoint,siteTower,fieldRoads,cleaningRoadFor}=require('./export-delingha-aisle.cjs');
const projectId='project-01',siteId='project-01-site-1',roadId='south-58-59';
const baseline='e71e87389273c70af013309b87822f90e7d50a03cc644cfd1f37e8033f541d12';
const shape={width:5.8,height:3.5,z:2.5,cols:2,rows:2,tilt:80*Math.PI/180};
const yaw=(a,b)=>Math.atan2(b.y-a.y,b.x-a.x);
const length=points=>points.slice(1).reduce((s,p,i)=>s+distance(points[i],p),0);
const xy=({x,y})=>({x,y});
const end=points=>points.at(-1);
function nearest(p,legs) {
  let hit={distanceM:Infinity};
  for(const l of legs) {
    const q=projection(p,l);
    if(q.distanceM<hit.distanceM)hit=q;
  }
  return hit;
}
function chain(rows) {
  const pts=[];
  for(const row of rows) {
    if(!row||row.enabled!==true||row.site_id!==siteId||row.width_m<4||row.one_way||
      !row.points.every(point)||row.points.length<2)throw Error('通道不可用或方向、场区、路宽不匹配');
    if(pts.length && distance(end(pts),row.points[0])>.02)throw Error('DT 道路断开 '+row.key);
    for(const p of row.points)if(!pts.length||distance(end(pts),p)>.001)pts.push(xy(p));
  }
  if(pts.length<2)throw Error('未找到连续 DT 道路');
  return pts;
}
function cut(points,x0,x1) {
  if(points[0].x>x0 || end(points).x<x1 || x0>=x1)throw Error('选段超出原始通道');
  function at(x) {
    const leg=roadLegs(points).find(l=>l.a.x<=x&&l.b.x>=x && l.ux>0);
    if(!leg)throw Error('截点与通道不相交');
    return {x,y:leg.a.y+(x-leg.a.x)*leg.uy/leg.ux};
  }
  return [at(x0),...points.filter(p=>p.x>x0&&p.x<x1),at(x1)];
}
// Cubic Hermite transition in an open intersection. The DT centre lines are
// still shown as independent original records. Never label this curve as GPS.
function blend(a,b,alpha,beta,n=24) {
  const d=distance(a,b);
  return Array.from({length:n+1},(_,i)=>{
    const t=i/n,h=t*t*(3-2*t),u=d*t*(1-t)**2,v=-d*t*t*(1-t);
    return {x:a.x+h*(b.x-a.x)+u*Math.cos(alpha)+v*Math.cos(beta),
      y:a.y+h*(b.y-a.y)+u*Math.sin(alpha)+v*Math.sin(beta)};
  });
}
function turnRadius(points) {
  const legs=roadLegs(points);
  return legs.slice(1).reduce((min,b,i)=>{
    const a=legs[i],d=b.yaw-a.yaw;
    return Math.min(min,(a.length+b.length)/2/Math.abs(Math.atan2(Math.sin(d),Math.cos(d))));
  },Infinity);
}
// Suppress tiny collinear splits of DT intersections while keeping turns
// within 8 cm of the input polyline before rounding the waypoints.
function simplify(points) {
  if(points.length<3)return points;
  const [axis]=roadLegs([points[0],end(points)]);
  let cut=0,max=.08;
  for(let i=1;i<points.length-1;i++) {
    const d=projection(points[i],axis).distanceM;
    if(d>max){max=d;cut=i;}
  }
  return cut?[...simplify(points.slice(0,cut+1)).slice(0,-1),...simplify(points.slice(cut))]:[points[0],end(points)];
}
const move=(p,a,d)=>({x:p.x+d*Math.cos(a),y:p.y+d*Math.sin(a)});
function rounded(points,radius=9) {
  const legs=roadLegs(points),result=[points[0]];
  let used=0;
  for(let i=1;i<legs.length;i++) {
    const a=legs[i-1],b=legs[i],diff=b.yaw-a.yaw,angle=Math.atan2(Math.sin(diff),Math.cos(diff));
    if(Math.abs(angle)<.0001){result.push(b.a);used=0;continue;}
    const trim=radius*Math.tan(Math.abs(angle)/2),normal=Math.sign(angle)*Math.PI/2;
    if(trim+used>a.length||trim>b.length)throw Error('弯道净距不足 '+i+' / '+a.length+' / '+trim);
    const first=move(b.a,a.yaw,-trim),center=move(first,a.yaw+normal,radius);
    const n=Math.max(2,Math.ceil(Math.abs(angle)*radius/.85));
    for(let j=0;j<=n;j++)result.push(move(center,a.yaw-normal+angle*j/n,radius));
    used=trim;
  }
  return [...result,end(points)];
}

// V32's nominal ring is not a measured tire track. Follow the gap between
// observed rows, anchored at the upstream end of the wash section. A gap in
// either row must stop the export rather than silently switch to another row.
function westernAisle(mirrors,route) {
  const rad=Math.PI/180,at=(angle,r)=>({x:-r*Math.sin(rad*angle),y:-r*Math.cos(rad*angle)});
  const samples=mirrors.filter(m=>m.site_id===siteId&&point(m)&&m.x<0&&
    ['image_interpreted','operator_confirmed'].includes(m.evidence))
    .map(m=>({angle:Math.atan2(-m.x,-m.y)/rad,r:Math.hypot(m.x,m.y)})).filter(p=>p.r>460&&p.r<515);
  const gaps=[];
  let r=Math.hypot(route[0].x,route[0].y);
  for(let angle=10;angle<=119;angle++) {
    const rows=samples.filter(p=>Math.abs(p.angle-angle)<1.6&&Math.abs(p.r-r)<8.5);
    const inner=rows.filter(p=>p.r<r),outer=rows.filter(p=>p.r>=r);
    const mean=arr=>arr.reduce((s,p)=>s+p.r,0)/arr.length;
    const a=mean(inner),b=mean(outer);
    if(!(b-a>=7&&b-a<=13))throw Error('西侧镜间通行带不连续 '+angle+'°');
    r=(a+b)/2;
    gaps.push(r);
  }
  const pts=gaps.map((r,i)=>at(i+10,((gaps[i-1]??r)+2*r+(gaps[i+1]??r))/4));
  // Match the tangent of the DT work route before reaching the first mirror.
  const start=route[0],alpha=yaw(start,route[1]),lead=move(start,alpha,-4);
  return [start,lead,...blend(lead,pts[2],alpha+Math.PI,yaw(pts[1],pts[3]),22).slice(1,-1),...pts.slice(2)].reverse();
}
function northbound(roads,mirrors,route) {
  const family=name=>roads.filter(r=>(r.key==='dt-image-main-'+siteId+'-'+name||
    r.key.startsWith('dt-image-main-'+siteId+'-'+name+'~'))&&r.evidence==='image_interpreted');
  const south=family('south').filter(r=>r.points[0].y>-614).sort((a,b)=>b.points[0].y-a.points[0].y);
  const tower=family('tower-circulation').filter(r=>r.points[0].x<-80&&r.points[0].y>0)
    .sort((a,b)=>b.points[0].y-a.points[0].y);
  const nw=family('nw').filter(r=>Math.hypot(r.points[0].x,r.points[0].y)<480)
    .sort((a,b)=>b.points[0].x-a.points[0].x);
  const stem=chain([...tower,...south]).reverse(),diagonal=chain(nw);
  if(distance(end(stem),diagonal[0])>.02)throw Error('塔区与西北主干道未接续');
  const aisle=westernAisle(mirrors,route);
  const last=diagonal.findIndex(p=>Math.hypot(p.x,p.y)>477);
  if(last<1||distance(diagonal[last],aisle[0])>13)throw Error('西侧通行线未接入西北主干道');
  const junction=move(diagonal[last-1],yaw(diagonal[last-1],diagonal[last]),477.4-Math.hypot(diagonal[last-1].x,diagonal[last-1].y));
  // Offset the simulated tire track around the innermost mirror row.
  // Preserve the original DT coordinates separately in fieldContext.
  const inner=stem.map(p=>p.x<-70&&p.y>0?{x:p.x+6,y:p.y-3}:p);
  const outbound=diagonal.slice(1,last).filter(p=>p.x< -90).map(p=>{
    const delta=3*Math.min(1,Math.max(0,(p.x+300)/80));
    return {x:p.x-.5*delta,y:p.y-.866*delta};
  });
  const line=simplify([...inner,...outbound,junction]);
  return [...rounded([...line,aisle[1]]),...aisle.slice(2)];
}
function layout(snapshot) {
  const roads=snapshot.geometry.roads.filter(r=>r.site_id===siteId&&r.enabled);
  const key=k=>roads.find(r=>r.key===k);
  const bySouth=r=>r.key.startsWith('dt-image-main-'+siteId+'-south~')&&r.evidence==='image_interpreted';
  const mains=roads.filter(bySouth).sort((a,b)=>b.points[0].y-a.points[0].y);
  const west=key('sweep-312'),east=key('sweep-324-seg-2');
  const arc=(ring,x)=>roads.find(r=>r.ring_id==ring && r.role==='circumferential' && r.key.startsWith('dt-arc-') &&
    r.points[0].x<=x && end(r.points).x>x);
  const a=[west,arc(58,-18)],b=[arc(59,-3),arc(59,8),key('sweep-324-seg-1'),east];
  if(a.some(r=>r?.ring_id!=58)||b.some(r=>r?.ring_id!=59)||[west,east].some(r=>r.evidence!=='design_per_mirror'))
    throw Error('未识别南主干道两侧的作业镜道');
  const south=mains.find(r=>distance(r.points[0],end(a[1].points))<.02);
  if(!south || distance(end(south.points),b[0].points[0])>.02)throw Error('南主干道与作业环端点不接续');
  const first=cut(chain(a),-78,-20),second=cut(chain(b),1,96);
  const connector=blend(end(first),second[0],yaw(first.at(-2),end(first)),yaw(second[0],second[1]));
  const route=[...first,...connector.slice(1),...second.slice(1)];
  const continueAtM=length(route);
  // A deliberate stop after the original two aisles. The optional next run
  // stays on the very same DT polyline, with no relocation at the seam.
  route.push(...cut(chain([east]),96,160).slice(1));
  const from=length(first),to=from+length(connector);
  const workSections=[
    {id:'west-58',fromM:0,kind:'wash',ringId:'58',mirrorSide:'right',sourceIds:a.map(r=>r.id)},
    {id:'south-crossing',fromM:from,kind:'transit',mirrorSide:'right',sourceIds:[south.id]},
    {id:'east-59',fromM:to,kind:'wash',ringId:'59',mirrorSide:'right',sourceIds:b.map(r=>r.id)}
  ];
  const electric=snapshot.energy.find(s=>s.enabled&&s.site_id===siteId&&s.kind==='electric'&&s.evidence==='design_hypothesis');
  const water=snapshot.geometry.water.find(s=>s.enabled&&s.site_id===siteId&&s.kind==='water'&&s.evidence==='design_hypothesis');
  if(!point(electric)||!point(water)||!(electric.rate>0&&water.flow_lps>0))throw Error('南侧水电点或流量功率待核实');
  const entry=4,merge=mains.findIndex(r=>r.points[0].y<-515);
  const trunk=chain(mains.slice(merge,mains.findIndex(r=>r.points[0].y<-605)));
  const shared=[...blend(connector[entry],trunk[0],yaw(connector[entry-1],connector[entry+1]),yaw(trunk[0],trunk[1])),...trunk.slice(1)];
  const branch=shared.findIndex(p=>p.y<-574);
  const chargeLead={x:electric.x,y:electric.y+13};
  const powerPath=[...shared.slice(0,branch),...blend(shared[branch],chargeLead,yaw(shared[branch-1],shared[branch]),-Math.PI/2),xy(electric)];
  // Use the south perimeter's confirmed road vertices up to the water point.
  const perimeter=roads.filter(r=>r.role==='main'&&r.evidence==='operator_confirmed'&&
    r.points.every(p=>p.y<-613&&p.y>-620)&&end(r.points).x>r.points[0].x&&
    r.points[0].x>=-1 && end(r.points).x<=water.x+.01).sort((a,b)=>a.points[0].x-b.points[0].x);
  const edge=chain(perimeter);
  if(distance(end(edge),water)>.02)throw Error('水点未接入南侧道路');
  const run=cut(edge,10,water.x);
  const before=shared.findIndex(p=>p.y<-600);
  const waterPath=[...shared.slice(0,before),...blend(shared[before],run[0],yaw(shared[before-1],shared[before]),yaw(run[0],run[1])),...run.slice(1)];
  const roadStationM=from+length(connector.slice(0,entry+1));
  const origin=route[0],local=p=>localPoint(p,origin);
  const north=northbound(roads,snapshot.geometry.mirrors,route);
  const join=north.findIndex(p=>p.y>-574);
  const turn={x:north[0].x+3,y:north[0].y};
  const paths=[route];
  function bay(source,kind,label,points,departure,edgeX,candidate=false) {
    const last=end(points);
    while(distance(last,points.at(-2))<5)points.splice(-2,1);
    // Drive through the bay, turn on the apron, then follow the westbound
    // perimeter to the south radial. The two paths use separate tangents.
    const rim=cut(edge,11,edgeX).reverse();
    const exit=[...rounded([xy(source),...departure,...simplify(rim),turn,{x:turn.x,y:turn.y+16},north[join]]),...north.slice(join+1)];
    paths.push(points,exit);
    return {kind,id:source.id,label,siteId,roadId,roadStationM,access:points.map(local),exit:exit.map(local),returnStationM:0,
      bay:{...local(source),yaw:yaw(points.at(-2),last)},evidence:(candidate?'南侧增设补水候选位':'50 MW 场区设施配置（规划点）')+
        ' · 接入与出站为仿真规划，主干道按 DT，西侧通行线据镜位推算'};
  }
  const apron=electric.y-25,via=x=>({x,y:apron}),common=[via(7),via(12)];
  const charger=bay(electric,'battery','南侧充电仓',powerPath,[via(electric.x),...common,via(24)],24);
  const waterBays=[45,185].map((x,i)=>{
    const source={id:'planned-water-'+(i+1),...via(x)};
    const access=[...shared.slice(0,before),...rounded([shared[before],via(north[0].x),...common,source])];
    return bay(source,'water','南侧补水候选位 '+(i+1),access,[via(x+24)],x+24,true);
  });
  const eastWater=bay(water,'water','东南补水仓',waterPath,
    [move(water,yaw(waterPath.at(-2),water),24),{x:water.x+24,y:apron-15},{x:300,y:apron-15}],300);
  const stations=[charger,...waterBays,eastWater];
  const minimum=Math.min(...paths.map(turnRadius));
  if(!(minimum>=6))throw Error('接续曲线转弯半径不足 '+paths.map(turnRadius).join('/'));
  return {route,continueAtM,workSections,stations,paths,minimum,powerKW:electric.rate,fillLPerS:water.flow_lps};
}
function makeSlice(snapshot) {
  const {project,geometry_revision,baseline_id,anchor}=snapshot;
  if(project.id!==projectId||geometry_revision!==32||baseline_id!==baseline)throw Error('DT V32 版本变化，需重新核对通道');
  const {route,continueAtM,workSections,stations,paths,minimum,powerKW,fillLPerS}=layout(snapshot);
  const origin=route[0],local=p=>localPoint(p,origin),work=roadLegs(route),extent=length(route);
  const tower=siteTower(snapshot,origin,siteId);
  if(!tower)throw Error('缺少本场塔位');
  const center={x:tower.x+origin.x,y:tower.y+origin.y};
  // Index all route segments, including exits, before selecting the 55 m
  // metadata envelope. Runtime voxel loading still uses a 50 m live radius.
  const envelope=paths.flatMap(roadLegs),tasks=[],obstacleMirrors=[];
  const cells=new Map(),cell=x=>Math.floor(x/60);
  for(const leg of envelope) {
    const {a,b}=leg;
    for(let x=cell(Math.min(a.x,b.x)-55);x<=cell(Math.max(a.x,b.x)+55);x++)
      for(let y=cell(Math.min(a.y,b.y)-55);y<=cell(Math.max(a.y,b.y)+55);y++) {
        const key=x+','+y;
        if(!cells.has(key))cells.set(key,[]);
        cells.get(key).push(leg);
      }
  }
  const close=(p,r=55)=>cells.get(cell(p.x)+','+cell(p.y))?.some(l=>projection(p,l).distanceM<=r);
  const inScope=p=>p.x>=-220&&p.x<=460&&p.y>=-690&&p.y<=-370;
  const nearby=snapshot.geometry.roads.filter(r=>r.site_id===siteId && r.points?.some(inScope));
  const rows=fieldRoads({geometry:{roads:nearby}},origin,work,siteId,115);
  const ids=new Set(rows.map(r=>r.record.id));
  for(const part of workSections)if(!part.sourceIds.every(id=>ids.has(id)))throw Error('缺少原始环道或主路');
  const roads=rows.map(r=>({...r.record,site_id:siteId}));
  for(const r of snapshot.geometry.roads)if(r.enabled&&r.site_id===siteId&&!ids.has(r.id)&&
    (r.role==='main'||r.work_path_type==='main')&&r.points.some(p=>close(p,35))) {
    if(length(r.points)<.001)continue;
    roads.push({id:r.id,site_id:siteId,kind:'main',planned:!['operator_confirmed','image_interpreted'].includes(r.evidence),
      points:r.points.map(local),evidence:r.evidence,widthM:r.width_m});
  }
  roads.push({id:roadId,site_id:siteId,kind:'aisle',planned:true,points:route.map(local),widthM:4});
  for(const m of snapshot.geometry.mirrors) {
    if(m.site_id!==siteId||!point(m)||!close(m))continue;
    const hit=nearest(m,work),part=workSections.findLast(s=>s.fromM<=hit.stationM);
    const azimuth=Math.atan2(center.y-m.y,center.x-m.x);
    const after=hit.stationM>continueAtM;
    const limit=after?extent:part===workSections[0]?workSections[1].fromM:continueAtM;
    const task=part.kind==='wash'&&hit.offsetM<0&&hit.distanceM<=7 &&
      hit.stationM>=(after?continueAtM:part.fromM)+10 && hit.stationM<=limit-8;
    if(task) {
      if(!['image_interpreted','operator_confirmed'].includes(m.evidence))throw Error('作业镜位来源未核实');
      tasks.push({id:m.id,site_id:siteId,...xy(m),stationM:hit.stationM,workSection:part.id,evidence:m.evidence,azimuth});
    } else {
      const cleaningRoadId=hit.distanceM<=55?cleaningRoadFor(m,rows,center):null;
      obstacleMirrors.push({...shape,id:m.id,site_id:siteId,...local(m),azimuth,evidence:m.evidence,
        ...(cleaningRoadId?{cleaningRoadId}:{})});
    }
  }
  tasks.sort((a,b)=>a.stationM-b.stationM);
  const count=tasks.filter(m=>m.stationM<continueAtM).length;
  if(!count||count===tasks.length)throw Error('首次作业或后续路段未匹配到任务镜');
  for(const s of workSections)if(s.kind==='wash'&&!tasks.some(m=>m.workSection===s.id))throw Error('作业环缺少任务镜');
  return {project:{id:projectId,name:'德令哈中控 50 MW 镜场'},site_id:siteId,geometry_revision,baseline_id,anchor,
    scene_slice:{kind:'multi-aisle',displayName:'第 58 环 → 南主干道 → 第 59 环',
      lengthMeters:continueAtM,mirrorsInSlice:count,minRadiusM:minimum,
      extraMirrors:tasks.length-count,extraMeters:extent-continueAtM,
      source:'DT 镜位与环道 · '+continueAtM.toFixed(1)+' m · 主干道据 DT，西侧通行线据镜位推算，换环与补给接入为仿真规划，未实车核验'},
    geometry:{roads:[{id:roadId,key:'南侧跨环作业',site_id:siteId,points:route,evidence:'planned_transition',role:'aisle',
      width_m:4,enabled:true,one_way:false,surface:'unpaved'}],mirrors:tasks},
    heliohelix:{roadId,mirrorDefaults:shape,workSections,continueAtM,finishAtExit:true,docking:{powerKW},
      models:{nextMirror:{model:'lidar'}},
      cleaningPose:{interpolateRing:false,tilt:shape.tilt,facing:'tower'},
      fieldContext:{radiusM:150,roads,tower:{...tower,site_id:siteId}},
      vehicle:{arm:{brushFit:{mirrorId:tasks[0].id,edgeMarginM:.10}}},
      service:{stations,obstacleMirrors,initialWaterL:610,waterReserveL:500,initialEnergyKWh:33,energyReserveKWh:28.8,
        autoConfirm:true,fillLPerS,chargeTargetSoc:.20}}};
}
function readSlice() {
  const source=name=>require(path.resolve(process.cwd(),name));
  const {Store}=source('lib/store'),{readProjectSnapshot}=source('lib/sossim-source');
  process.env.MFOSOSS_PG_CONFIG='/etc/mfososs/postgres.json';
  const store=new Store('postgresql');
  try {
    store.db.exec('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const project=store.get('SELECT id,name,code FROM projects WHERE id=?',projectId);
    const snapshot=readProjectSnapshot(store,{projects:[project]},
      new URLSearchParams({project_id:projectId,scope:'project'}),{preview:true});
    return makeSlice(snapshot);
  } finally {store.db.exec('ROLLBACK');store.db.close();}
}
module.exports={chain,cut,blend,turnRadius,makeSlice};
if(require.main===module)process.stdout.write(JSON.stringify(readSlice())+'\n');
