import test from 'node:test';
import assert from 'node:assert/strict';
import createDemo, {groundHeight, importScene, routeLength, routePose,terrainPose} from './scene.mjs';
import {towerOffset} from './ring-geometry.mjs';

const road = (id, siteId, points, extra = {}) => ({id, site_id: siteId, points, width_m: 5, enabled: true, ...extra});
const p = (x, y) => ({x, y});
function snapshot() {
  return {
    baseline_id: 'test-frozen-layout',
    geometry_revision: 12,
    anchor: {latitude: 37, longitude: 97},
    geometry: {
      roads: [
        road('other', 'site-2', [p(10,10), p(100, 10)]),
        road('narrow', 'site-1', [p(10,20), p(20, 30)], {width_m: 1}),
        road('gap', 'site-1', [p(4, 0), null, p(12, 0)]),
        road('closed', 'site-1', [p(1, 1), p(2, 2)], {enabled: false}),
        road('ring-1', 'site-1', [p(100,200), p(100,220), p(130,220)], {key: 'arc', role:'aisle', one_way: true})
      ],
      mirrors: [{id:'M1', site_id:'site-1', x:105,y:210, road:'arc', evidence:'survey'},
        {id:'M2', site_id:'site-1', x:null,y:200}, {id:'M3', site_id:'site-2',x:105,y:209}]
    }
  };
}

test('factory route has ten mirror stations with local neighbourhoods at both ends', () => {
  const a = createDemo(), b = createDemo();
  assert.equal(a.sensors.length, 5);
  assert.equal(a.provenance.kind, 'template');
  const activeAt = pose => a.mirrors.filter(m => Math.hypot(m.x-pose.x,m.y-pose.y) <= 50);
  const start = activeAt(routePose(a.route, 0)), finish = activeAt(routePose(a.route, routeLength(a.route)));
  assert.deepEqual(a.mirrors.map(m=>m.stationM),[7,23,39,55,71,87,103,119,135,151]);
  assert.deepEqual(start.map(m=>m.id),['HX-M01','HX-M02','HX-M03']);
  assert.deepEqual(finish.map(m=>m.id),['HX-M08','HX-M09','HX-M10']);
  assert.ok(start.every(m => !finish.includes(m)));
  a.sensors[0].range = 5;
  assert.equal(b.sensors[0].range, 16);
});

test('frozen snapshot preserves identity, registration and one-way direction', () => {
  const config = importScene(snapshot(), {siteId:'site-1', mirrorOverrides:{M1:{tilt:0, width:6}}});
  assert.equal(config.road.id,'ring-1');
  assert.equal(config.road.oneWay,true);
  assert.equal(config.road.width,5);
  assert.deepEqual(config.route,[p(0,0),p(0,20),p(30,20)]);
  assert.deepEqual(config.provenance.origin,p(100,200));
  assert.equal(config.provenance.baselineId,'test-frozen-layout');
  assert.equal(config.provenance.geometryRevision,12);
  assert.equal(config.provenance.unpositioned,1);
  assert.deepEqual(config.mirrors.map(m => [m.id,m.x,m.y,m.tilt,m.width,m.evidence]),[['M1',5,10,0,6,'survey']]);
  assert.equal(config.mirrors[0].z,2.55);
});

test('geometry API response and wrapper both work; input stays unchanged', () => {
  const data = snapshot();
  const geometry = importScene(data.geometry,{siteId:'site-1'});
  const wrapped = importScene({snapshot:data,heliohelix:{roadId:'arc', sensors:[]}});
  assert.equal(geometry.mirrors[0].id,'M1');
  assert.equal(wrapped.sensors.length,0);
  assert.equal(wrapped.road.id,'ring-1');
  assert.deepEqual(data.geometry.roads.at(-1).points[0],p(100,200));
});

test('unusable roads and compact geometry fail rather than joining gaps or inventing IDs', () => {
  for (const roadId of ['gap','closed','narrow','missing']) assert.throws(() => importScene(snapshot(), {roadId}),/路段/);
  assert.throws(() => importScene({mirrors:[[0,0,'M']], roads:[]}),/canvas/);
});

test('route interpolation is clamped, handles repeated vertices and respects the heading at turns', () => {
  const route = [p(0,0),p(0,0),p(5,0),p(5,5)];
  assert.equal(routeLength(route),10);
  assert.deepEqual(routePose(route,-20), {x:0,y:0,z:0,yaw:0});
  assert.deepEqual(routePose(route,5), {x:5,y:0,z:0,yaw:Math.PI/2});
  assert.deepEqual(routePose(route,99), {x:5,y:5,z:0,yaw:Math.PI/2});
});

test('native configuration is round-trippable and enforces valid units and unique IDs', () => {
  const data = createDemo();
  const parsed = importScene(structuredClone(data));
  assert.deepEqual(parsed.mirrors,data.mirrors);
  assert.deepEqual(parsed.sensors,data.sensors);
  assert.deepEqual(parsed.route,data.route);
  assert.deepEqual(parsed.service,data.service);
  assert.throws(() => importScene({...data,sensors:[{...data.sensors[0],hfov:90}]}),/视场角/);
  assert.throws(() => importScene({...data,mirrors:[data.mirrors[0],data.mirrors[0]]}),/重复/);
});

test('厂内低储量想定独立保留补给位及设定，常规厂内开始时用车辆默认储量',()=>{
  const ordinary=createDemo();
  const exercise=importScene({template:'factory',serviceDemo:true});
  assert.deepEqual(exercise.service.stations,ordinary.service.stations);
  assert.deepEqual(ordinary.service.stations.map(s=>s.kind),['water','battery','water']);
  assert.equal(ordinary.service.initialWaterL,undefined);
  assert.equal(ordinary.service.initialEnergyKWh,undefined);
  assert.equal(exercise.service.initialWaterL,503);
  assert.equal(exercise.service.initialEnergyKWh,29);
  const station=ordinary.service.stations[0];
  const service={stations:[{...station,access:[p(100,100),...station.access.slice(1)]}]};
  assert.throws(()=>importScene({...ordinary,service}),/接入线/);
  assert.throws(()=>importScene({...ordinary,service:{stations:[{...station,bay:{...station.bay,yaw:0}}]}}),/接入线/);
  const backing={...station,entryReverse:true,bay:{...station.bay,yaw:station.bay.yaw+Math.PI}};
  for (const invalid of [backing,{...station,returnStationM:7},{...station,exit:[...station.exit].reverse()}])
    assert.throws(()=>importScene({...ordinary,service:{stations:[invalid]}}),/出站线/);
});

test('同侧路段切片保留源路证据和镜点，补给坐标采用导入后的局部坐标',()=>{
  const doc=snapshot();
  doc.scene_slice={mirrorSide:'right',source:'镜心影像判读；姿态及泊位规划'};
  doc.geometry.roads.at(-1).evidence='operator_confirmed';
  const station={id:'planned',kind:'water',roadStationM:5,access:[p(0,5),p(14,5)],
    bay:{...p(14,5),yaw:0},evidence:'规划位',enabled:false,reachable:true,roadId:'ring-1',siteId:'site-1'};
  const obstacle={id:'outside-work',x:5,y:6,z:2.55,cols:2,rows:3,azimuth:0,tilt:1,width:2,height:1,evidence:'image_interpreted'};
  const scene=importScene(doc,{service:{stations:[station],obstacleMirrors:[obstacle]}});
  assert.deepEqual(scene.route,[p(0,0),p(0,20),p(30,20)]);
  assert.equal(scene.road.evidence,'operator_confirmed');
  assert.equal(scene.road.workSections[0].mirrorSide,'right');
  assert.equal(scene.mirrors[0].x,5);
  assert.equal(scene.mirrors[0].y,10);
  assert.equal(scene.service.stations[0].evidence,'规划位');
  assert.deepEqual(scene.service.stations[0],{...station,label:'planned'});
  assert.deepEqual(scene.service.obstacleMirrors,[obstacle]);
  assert.throws(()=>importScene(doc,{service:{stations:[{...station,enabled:'false'}]}}),/enabled/);
  assert.throws(()=>importScene(doc,{service:{stations:[station],obstacleMirrors:[{...obstacle,id:'M1'}]}}),/编号/);
});

test('rejects extreme FOV, work volume, world positions and panel sizes before registration', () => {
  const demo = createDemo();
  const sensor = demo.sensors[0];
  assert.throws(() => importScene({...demo,sensors:[{...sensor,hfov:Math.PI*179/180}]}), /视场角/);
  assert.throws(() => importScene({...demo,sensors:[{...sensor,range:50,hfov:2.5,vfov:2.5}]}), /计算体积/);
  assert.throws(() => importScene({...demo,mirrors:[{...demo.mirrors[0],x:1e12}]}), /坐标范围/);
  assert.throws(() => importScene({...demo,mirrors:[{...demo.mirrors[0],height:1e9}]}), /尺寸或姿态/);
  assert.throws(() => importScene({...demo,route:[p(0,0),p(17000,0)]}), /路线/);
});

test('native and SOSSIM load a vehicle recipe; explicit scene opt-out takes precedence',()=>{
  const doc=createDemo();
  doc.vehicle.interactions=['terrain','nextMirror'];
  assert.deepEqual(importScene(doc).interactions,doc.vehicle.interactions);
  assert.deepEqual(importScene({...doc,interactions:[]}).interactions,[]);
  assert.equal(importScene(snapshot()).interactions,undefined);
  const saved={snapshot:snapshot(),heliohelix:{vehicle:{interactions:['terrain']}}};
  assert.deepEqual(importScene(saved).interactions,['terrain']);
  assert.deepEqual(importScene(saved,{interactions:[]}).interactions,[]);
});

test('brush is selected at load against face height and a configurable margin',()=>{
  for(const [type,height,width,brush] of [['small',1.2,1.6,1.4],['large',3.5,5.8,3.7]]) {
    const demo=createDemo(type);
    assert.equal(demo.mirrors[0].height,height);
    assert.equal(demo.mirrors[0].width,width);
    assert.ok(Math.abs(demo.vehicle.arm.brushLength-brush)<1e-10);
    assert.equal(importScene(demo).vehicle.arm.brushLength, demo.vehicle.arm.brushLength);
    const custom=importScene(demo,{vehicle:{arm:{brushFit:{mirrorId:demo.mirrors[1].id,edgeMarginM:.05}}},
      mirrorOverrides:{[demo.mirrors[1].id]:{height:2.7}}});
    assert.ok(Math.abs(custom.vehicle.arm.brushLength-2.8)<1e-10);
    assert.equal(custom.mirrors[0].height,height);
    const fixed=importScene(demo,{vehicle:{arm:{brushLength:2.5}}});
    assert.equal(importScene(fixed).vehicle.arm.brushLength,2.5);
  }
});

test('dirt template samples the wheel footprint independently of the previous pose',()=>{
  const scene=createDemo(), pose={x:7,y:2,yaw:1.2,z:0};
  const terrain=terrainPose(scene,pose);
  assert.deepEqual(terrain,terrainPose(scene,terrain));
  assert.ok(terrain.roughnessM>0);
  assert.ok(Math.abs(terrain.pitch)+Math.abs(terrain.roll)>.0001);
  assert.equal(groundHeight(importScene(snapshot()),1,2),0);
  const flat=terrainPose(importScene(snapshot()),{...pose,z:7,pitch:1,roll:.2});
  assert.deepEqual(flat,{...pose,z:7,pitch:0,roll:0,roughnessM:0});
});

test('50 m planning-line preview keeps nearby geometry out of the wash queue',()=>{
  const doc=snapshot();
  doc.scene_slice={kind:'50m-swept-corridor'};
  assert.equal(importScene(doc).mirrors.length,1);
  doc.geometry.roads.at(-1).evidence='planned_semicircle';
  const scene=importScene(doc);
  assert.equal(scene.road.previewOnly,true);
  assert.deepEqual(scene.mirrors,[]);
  assert.deepEqual(scene.service.obstacleMirrors.map(({id,x,y})=>[id,x,y]),[['M1',5,10]]);
  assert.equal(scene.provenance.positioned,1);
});

test('survey height grid interpolates local metres and keeps gaps and exterior samples unknown',()=>{
  const data=createDemo();
  const grid={kind:'height-grid',originX:-10,originY:-10,spacingM:10,
    heights:[[0,1,2],[2,3,4],[4,5,null]]};
  const scene=importScene({...data,terrain:grid});
  assert.equal(groundHeight(scene,-5,-5),1.5);
  assert.equal(groundHeight(scene,10,-10),2);
  assert.equal(groundHeight(scene,-10,10),4);
  assert.equal(groundHeight(scene,5,5),null);
  assert.equal(groundHeight(scene,10.001,-10),null);
  const fit=terrainPose(scene,{x:-5,y:-5,z:0,yaw:0});
  assert.ok(Math.abs(fit.z-1.5)<1e-8 && fit.roughnessM<1e-10);
  const outside=terrainPose(scene,{x:-10,y:-10,z:0,yaw:0});
  assert.equal(outside.roughnessM,null);
  assert.throws(()=>importScene({...data,terrain:{...grid,heights:[[1,2],[1]]}}),/高程网格/);
});

test('factory mirror layout provides separate poses for the first bend and a section entrance',()=>{
  const split=[{id:'inner',fromM:0,mirrorSide:'right'},{id:'outer',fromM:80,mirrorSide:'left'}];
  for(const size of ['large','small']) {
    for(const [sections,lateral,tilt] of [[undefined,5.50,65],[split,4.45,80]]) {
      const scene=createDemo(size,sections);
      const m=scene.mirrors.find(mirror=>mirror.id==='HX-M06');
      assert.equal(m.stationM,87);
      const p=routePose(scene.route,m.stationM);
      assert.ok(Math.abs(Math.hypot(m.x-p.x,m.y-p.y)-lateral)<1e-8);
      assert.ok(Math.abs(m.tilt-tilt*Math.PI/180)<1e-8);
    }
  }
});

test('factory mirrors keep one working side per declared section, relative to the local tangent',()=>{
  const sections=[{id:'inner',fromM:0,mirrorSide:'right'},{id:'outer',fromM:80,mirrorSide:'left'}];
  const side=(scene,m)=>{
    const p=routePose(scene.route,m.stationM);
    return Math.sign(-(m.x-p.x)*Math.sin(p.yaw)+(m.y-p.y)*Math.cos(p.yaw));
  };
  const single=createDemo(), switched=importScene({template:'factory',workSections:sections});
  assert.deepEqual(single.mirrors.map(m=>side(single,m)),Array(10).fill(-1));
  assert.deepEqual(switched.mirrors.map(m=>side(switched,m)),[-1,-1,-1,-1,-1,1,1,1,1,1]);
  for(const m of [switched.mirrors[0],switched.mirrors[5]]) {
    const p=routePose(switched.route,m.stationM);
    assert.ok(Math.abs(Math.hypot(m.x-p.x,m.y-p.y)-4.45)<1e-8);
    assert.ok(Math.abs(m.tilt-80*Math.PI/180)<1e-8);
  }
  assert.deepEqual(importScene(switched).road.workSections,sections);
  assert.throws(()=>createDemo('large',sections.slice(1)));
  assert.throws(()=>importScene({...single,road:{workSections:'inner'}}),/作业环段/);
  assert.throws(()=>importScene({...single,road:{workSections:sections}}),/所属作业段未配置/);
  const actors=[{id:'service-2',kind:'vehicle',label:'Support 2'}];
  assert.deepEqual(importScene({...single,actors}).actors,actors);
});

test('旧版厂内导出仅迁移原装肩轴和侧测距安装点，保留显式配置及实测坐标',()=>{
  const current=createDemo(), legacy=structuredClone(current);
  legacy.vehicle.arm.shoulderForward=.46;
  delete legacy.vehicle.arm.counterweight;
  for(const s of legacy.sensors.filter(row=>row.id.endsWith('-work'))) {
    s.x=1.48;s.y=Math.sign(s.y)*1.15;delete s.mount;
  }
  const sensor=(scene,id)=>scene.sensors.find(s=>s.id===id);
  const saved=structuredClone(legacy);
  const migrated=importScene(legacy);
  assert.equal(migrated.vehicle.arm.shoulderForward,current.vehicle.arm.shoulderForward);
  for(const id of ['left-work','right-work'])assert.deepEqual(sensor(migrated,id),sensor(current,id));
  assert.deepEqual(legacy,saved);

  sensor(legacy,'right-work').x=1.53;
  assert.deepEqual(sensor(importScene(legacy),'right-work'),sensor(legacy,'right-work'));
  const explicit=importScene(legacy,{vehicle:{arm:{shoulderForward:.46}},sensors:legacy.sensors});
  assert.equal(explicit.vehicle.arm.shoulderForward,.46);
  assert.deepEqual(explicit.sensors,legacy.sensors);
  const measured=importScene({...legacy,provenance:{kind:'native'}});
  assert.equal(measured.vehicle.arm.shoulderForward,.46);
  assert.deepEqual(measured.sensors,legacy.sensors);
  legacy.vehicle.arm.mountX=.97;
  assert.equal(importScene(legacy).vehicle.arm.shoulderForward,.46);
});

test('ring cleaning interpolates the DT fixes and faces glass on both sides toward the road',()=>{
  const points=[p(100,200),p(126,200),p(152,204),p(178,212)];
  const mirrors=[{id:'left',x:120,y:204},{id:'right',x:141,y:198}];
  const input={geometry:{roads:[{id:'ring',role:'circumferential',points,width_m:4}],mirrors},
    heliohelix:{cleaningPose:{tilt:1.4,interpolateRing:true,facing:'road'},fieldContext:{roads:[
      {id:'ring',kind:'ring',ringId:'39',points:points.map(q=>p(q.x-100,q.y-200))},
      {id:'other',kind:'ring',ringId:'38',planned:true,points:[p(60,16),p(0,16)]}
    ],tower:p(0,250)},service:{stations:[],obstacleMirrors:[
      {id:'bg',width:5.8,height:3.5,x:30,y:13,cleaningRoadId:'other',azimuth:0,tilt:1},
      {id:'gap',width:5.8,height:3.5,x:20,y:3.7,cleaningRoadId:'other',azimuth:0,tilt:1}
    ]}}};
  const original=structuredClone(input);
  const s=importScene(input);
  assert.deepEqual(input,original);
  assert.deepEqual(s.fieldContext.roads[0].points,s.route);
  assert.ok(s.route.length>points.length);
  for(const a of points)assert.ok(s.route.some(q=>q.x===a.x-100&&q.y===a.y-200));
  assert.equal(s.mirrors.length,2);
  for(const [i,m] of s.mirrors.entries()) {
    assert.equal(m.x,mirrors[i].x-100);assert.equal(m.y,mirrors[i].y-200);
    assert.equal(m.tilt,1.4);
    const q=routePose(s.route,m.stationM),a=routePose(s.route,m.stationM-m.width/2),b=routePose(s.route,m.stationM+m.width/2);
    const nx=Math.cos(m.azimuth),ny=Math.sin(m.azimuth);
    assert.ok(nx*(q.x-m.x)+ny*(q.y-m.y)>0);
    assert.ok(Math.abs(nx*(b.x-a.x)+ny*(b.y-a.y))<1e-8);
  }
  const [bg,gap]=s.service.obstacleMirrors;
  assert.equal(bg.alignment.ringId,'38');assert.ok(Math.sin(bg.azimuth)>.99);
  assert.equal(gap.alignment.ringId,'39');assert.ok(Math.sin(gap.azimuth)<-.99);
  const explicit=importScene(input,{mirrorOverrides:{left:{azimuth:.75,tilt:.9}}});
  assert.equal(explicit.mirrors[0].azimuth,.75);
  assert.equal(explicit.mirrors[0].tilt,.9);
  assert.throws(()=>importScene(input,{cleaningPose:{tilt:NaN}}),/清洗姿态/);
});

function towerScene() {
  const obstacle={width:5.8,height:3.5,azimuth:0,tilt:1};
  return {geometry:{
    roads:[{id:'ring',role:'circumferential',points:[p(100,200),p(126,200),p(152,200)],width_m:4}],
    mirrors:[{id:'job',x:110,y:204}]
  },heliohelix:{
    cleaningPose:{tilt:1.4,interpolateRing:true},
    fieldContext:{tower:p(10,200),roads:[
      {id:'ring',kind:'ring',ringId:'39',points:[p(0,0),p(52,0)]},
      {id:'adjacent',kind:'ring',ringId:'38',points:[p(0,24),p(52,24)]}
    ]},
    service:{stations:[],obstacleMirrors:[
      {...obstacle,id:'same-row',x:18,y:3.8},
      {...obstacle,id:'next-row',x:27,y:28,cleaningRoadId:'adjacent'},
      {...obstacle,id:'unmatched',x:39,y:42}
    ]}
  }};
}

test('有塔默认作业镜朝路、周边镜朝塔，切换策略不改变镜位、作业里程和分配',()=>{
  const input=towerScene(),original=structuredClone(input);
  const mixed=importScene(input);
  assert.deepEqual(mixed.cleaningPose,{tilt:1.4,interpolateRing:true,facing:'mixed'});
  const tower=importScene(input,{cleaningPose:{...mixed.cleaningPose,facing:'tower'}});
  const road=importScene(input,{cleaningPose:{...mixed.cleaningPose,facing:'road'}});
  const all=s=>[...s.mirrors,...s.service.obstacleMirrors];
  const locations=s=>all(s).map(m=>[m.id,m.x,m.y,m.stationM,m.alignment]);
  assert.deepEqual(input,original);
  assert.deepEqual(locations(mixed),locations(tower));
  assert.deepEqual(locations(mixed),locations(road));
  assert.deepEqual(mixed.route,tower.route);
  assert.deepEqual(all(mixed).map(m=>m.facingSource),['road','tower','tower','tower']);
  assert.deepEqual(all(road).map(m=>m.facingSource),['road','road','road','tower']);
  assert.deepEqual(tower.mirrors.map(m=>m.id),['job']);
  const target=tower.fieldContext.tower;
  assert.ok(Math.abs(towerOffset(mixed.mirrors[0],target)-Math.PI)<1e-10);
  for(const m of [...all(tower),...mixed.service.obstacleMirrors,road.service.obstacleMirrors.at(-1)]) {
    const dx=target.x-m.x,dy=target.y-m.y;
    assert.equal(m.tilt,1.4);
    assert.ok(Math.cos(m.azimuth)*dx+Math.sin(m.azimuth)*dy>0);
    assert.ok(Math.abs(Math.sin(m.azimuth)*dx-Math.cos(m.azimuth)*dy)<1e-9);
    assert.ok(towerOffset(m,target)<1e-10);
  }
});

test('作业镜和周边镜的逐镜方位、倾角优先，偏角取最小水平夹角',()=>{
  const input=towerScene();
  input.heliohelix.cleaningPose.facing='tower';
  const s=importScene(input,{mirrorOverrides:{job:{azimuth:0},'same-row':{azimuth:1.2,tilt:.85},unmatched:{tilt:.94}}});
  assert.equal(s.mirrors[0].azimuth,0);
  assert.equal(s.mirrors[0].tilt,1.4);
  const [same,,unmatched]=s.service.obstacleMirrors;
  assert.equal(same.azimuth,1.2);
  assert.equal(same.tilt,.85);
  assert.equal(same.facingSource,'override');
  assert.equal(unmatched.tilt,.94);
  assert.ok(towerOffset(unmatched,s.fieldContext.tower)<1e-10);
  assert.ok(towerOffset({x:0,y:0,azimuth:-Math.PI+.01},p(-1,.01))<.021);
  assert.throws(()=>importScene(input,{mirrorOverrides:{'same-row':{azimuth:NaN}}}),/镜面姿态/);
});

test('无塔默认按镜道，拒绝无法计算的朝塔方位与无效朝向策略',()=>{
  const input=towerScene(),pose=input.heliohelix.cleaningPose;
  input.heliohelix.fieldContext.tower=p(10,4);
  assert.throws(()=>importScene(input,{cleaningPose:{...pose,facing:'tower'}}),/镜心与集热塔重合/);
  delete input.heliohelix.fieldContext.tower;
  const s=importScene(input);
  assert.equal(s.cleaningPose.facing,'road');
  assert.equal(s.service.obstacleMirrors.at(-1).azimuth,0);
  assert.equal(towerOffset(s.mirrors[0],null),null);
  for(const facing of ['tower','mixed'])
    assert.throws(()=>importScene(input,{cleaningPose:{...pose,facing}}),/需要集热塔坐标/);
  assert.throws(()=>importScene(input,{cleaningPose:{...pose,facing:'unknown'}}),/朝向策略/);
});
