import {test} from 'node:test';
import assert from 'node:assert/strict';
import {singleScene} from './single-scene.mjs';
import {importScene} from './scene.mjs';
import {Engine} from './engine.mjs';
import {CleaningTrial,INTERACTIONS} from './interactions.mjs';
import {continuousMissionScene} from './service.mjs';
import {withWashDesign} from './wash-design.mjs';

const p=(x,y)=>({x:x+500,y:y+1300});
function field(){
  const road=(key,type,points)=>({id:key,key,type,points,enabled:true,evidence:'operator_confirmed',widthM:4});
  return {schema:'heliohelix.fleet.v1',project_id:'p2',site_id:'north',project_name:'试验项目',site_name:'北区',
    roads:[road('main','main',[p(0,30),p(0,0),p(0,-30),p(100,-30),p(100,0),p(100,30)]),
      road('pass','work',[p(0,0),p(100,0)])],
    mirrors:[25,38,51].map(x=>({id:'M'+x,road:'pass',...p(x,-4.5),evidence:'surveyed'}))};
}

test('本场直排镜道保留现场镜号与绝对坐标，双侧换电、补水、进道和清洗使用同一辆车',()=>{
  const data=field(),before=structuredClone(data);
  const doc=singleScene(data);
  assert.deepEqual(data,before);
  assert.equal(doc.project.id,data.project_id);
  assert.equal(doc.site_id,data.site_id);
  assert.deepEqual(doc.geometry.roads[0].points.slice(1),data.roads[1].points);
  for(const {id,x,y} of doc.geometry.mirrors)assert.ok(data.mirrors.some(m=>id===m.id&&x===m.x&&y===m.y));
  const scene=continuousMissionScene(withWashDesign(importScene(doc),'efficient'));
  assert.match(scene.source,/虚拟布局/);
  assert.match(scene.source,/北区/);
  assert.equal(scene.missionSupply.exercise,true,scene.missionSupply.reason);
  assert.equal(scene.mirrors.length,3);
  assert.ok(scene.service.stations.every(s=>s.siteId===data.site_id && s.roadId===scene.road.id));
  const trial=new CleaningTrial(scene,INTERACTIONS.map(i=>i.id));
  const engine=new Engine(scene),orders=new Set();
  let s=trial.snapshot();
  for(let i=0;i<10000&&!s.done;i++){
    const {x,y}=trial.pose;
    s=trial.step(.1,engine.near(x,y).values());
    if(s.service?.stationId)orders.add(s.service.stationId);
    assert.notEqual(s.service.phase,'blocked',s.service.reason);
    if(s.targetId)assert.equal(s.service.completedStops,2);
  }
  assert.deepEqual([...orders],['virtual-swap','virtual-water']);
  assert.equal(s.done,true,s.phase);
  assert.equal(s.completedIds.length,3,JSON.stringify(s.missed));
});

test('单向清洗环沿登记道路、原图方向及本场塔位切片，未选镜保留在背景',()=>{
  const input=field();
  Object.assign(input.roads[1],{type:'ring',ring:'58',oneWay:true,points:[p(0,0),p(50,1),p(100,0)]});
  input.tower=p(45,-330);
  input.mirrors.push({id:'background',...p(43,5.5),road:'pass'});
  const doc=singleScene(input),scene=importScene(doc);
  assert.deepEqual(doc.geometry.roads[0].points.slice(1),input.roads[1].points);
  assert.equal(scene.road.oneWay,true);
  assert.equal(scene.road.workSections.at(-1).ringId,'58');
  assert.deepEqual(scene.service.obstacleMirrors.map(m=>m.id),['background']);
  assert.equal(scene.fieldContext.tower.x+scene.provenance.origin.x,input.tower.x);
});

test('缺少本场连接、跨场镜位或镜面净空不足时不生成替代线路',()=>{
  const data=field();
  data.roads[1].points[0].x+=.1;
  assert.throws(()=>singleScene(data),e=>e.issues?.some(i=>i.includes('贯通')));
  const foreign=field();
  foreign.mirrors[1].site_id='foreign';
  assert.throws(()=>singleScene(foreign),e=>e.issues?.some(i=>i.includes('其他场区')));
  const blocked=field();
  blocked.mirrors.push({id:'block',...p(37,0),review:'blocked'});
  assert.throws(()=>singleScene(blocked),e=>e.issues?.some(i=>i.includes('净空')));
});
