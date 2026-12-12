import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {laneCatalog,missionConfig,LaneMission} from './mission.mjs';
import {createDemo,importScene,routeLength} from './scene.mjs';
import {Engine} from './engine.mjs';
import {CleaningTrial,INTERACTIONS} from './interactions.mjs';
import {departureScene} from './service.mjs';

function yard() {
  const scene=createDemo('large',[
    {id:'a',fromM:0,mirrorSide:'right'},
    {id:'b',fromM:16,mirrorSide:'right'}
  ]);
  scene.mirrors=scene.mirrors.slice(0,2);
  scene.mission={mode:'find'};
  return scene;
}

function fixture(scene) {
  const engine=new Engine(scene);
  const trial=new CleaningTrial(scene,INTERACTIONS.map(i=>i.id),{observer:engine.observer});
  const run=(limit,allowed)=>{
    let s=trial.snapshot();
    for(let i=0;i<limit && !s.done;i++) {
      s=trial.step(.1,engine.near(s.pose.x,s.pose.y).values());
      if(s.targetId!=null)assert.ok(allowed.has(s.targetId),'不可把沿途背景镜列为清洗目标');
      assert.notEqual(s.service.phase,'blocked',s.service.reason);
    }
    assert.ok(s.done,s.phase);
    return s;
  };
  return {trial,run};
}

test('工单按作业道和所属镜号校验，去重并保留未完成的镜面',()=>{
  const scene=yard(),[a,b]=scene.mirrors.map(m=>m.id);
  const rows=laneCatalog(scene);
  assert.deepEqual(rows.map(r=>[r.id,r.fromM,r.toM,r.ids]),[
    ['a',0,16,[a]],['b',16,routeLength(scene.route),[b]]
  ]);
  const config=missionConfig({mode:'find',completedIds:[a,a]},scene);
  assert.deepEqual(config.completedIds,[a]);
  assert.equal(new LaneMission({...scene,mission:config}).select(0).id,'b');
  for(const patch of [{mode:'other'},{washed:['unknown']},{blocked:['unknown']},{completedIds:['unknown']},{washed:'a'}])
    assert.throws(()=>missionConfig(patch,scene));
  assert.equal(new LaneMission({...scene,mission:{mode:'find',washed:['a','b']}}).select(0),null);
});

test('从当前位置选择最近可达作业道，保留沿途转场且不穿过禁行或窄路',()=>{
  const scene=yard();
  scene.road.workSections.splice(1,0,{id:'link',fromM:12,kind:'transit',sourceIds:['junction']});
  const mission=new LaneMission(scene);
  assert.equal(mission.select(0).id,'a');
  const next=mission.select(10);
  assert.equal(next.id,'b');
  assert.equal(next.distanceM,6);
  assert.ok(next.via.includes('link'));
  assert.equal(mission.find(10),null);
  assert.throws(()=>missionConfig({washed:['link']},scene));
  for(const patch of [{width:.1},{sourceIds:[]},{direction:'reverse'},{enabled:false}]) {
    const copy=structuredClone(scene);
    Object.assign(copy.road.workSections[1],patch);
    copy.mission.washed=['a'];
    assert.equal(new LaneMission(copy).select(0),null);
  }
});

test('首项任务结束后继续至下一条镜道，保留原车位置、已洗记录和余量',()=>{
  const scene=yard(),[a,b]=scene.mirrors.map(m=>m.id);
  const {trial,run}=fixture(scene);
  const first=run(2000,new Set([a]));
  assert.deepEqual(first.completedIds,[a]);
  assert.equal(first.continuation,'lane');
  const second=trial.resume();
  assert.equal(second.done,false);
  assert.equal(second.mission.id,'b');
  assert.deepEqual(second.pose,first.pose);
  assert.deepEqual(second.completedIds,[a]);
  assert.equal(second.elapsedS,first.elapsedS);
  assert.equal(second.pass,first.pass);
  for(const key of ['waterL','energyKWh','odometerM'])assert.equal(second.service[key],first.service[key]);
  assert.equal(second.service.budget.mirrors,1);
  const end=run(2000,new Set([b]));
  assert.deepEqual(end.completedIds,[a,b]);
  assert.equal(end.mission.washed,1);
});

// Only the protected field fixture supplies locations and mirror identifiers.
test('德令哈 50 MW 第 58 环已洗，沿南主干道只洗第 59 环 18 面，封路时不发车',
  {skip:!process.env.HELIO_MULTI_FIELD},()=>{
    const source=importScene(JSON.parse(readFileSync(process.env.HELIO_MULTI_FIELD,'utf8')));
    const scene=departureScene(source,'normal');
    scene.mission={mode:'find',washed:['west-58']};
    const expected=new Set(scene.mirrors.filter(m=>m.workSection==='east-59').map(m=>m.id));
    assert.equal(expected.size,18);
    const closed=fixture({...scene,mission:{...scene.mission,blocked:['south-crossing']}}).trial;
    const stop=closed.step(.1,[]);
    assert.equal(stop.done,true);
    assert.equal(stop.meters,0);
    assert.equal(stop.mission.count,0);
    assert.equal(stop.completedIds.length,0);
    const {trial,run}=fixture(scene);
    const start=trial.snapshot();
    assert.equal(start.mission.id,'east-59');
    assert.equal(start.service.budget.mirrors,18);
    assert.ok(start.mission.via.includes('south-crossing'));
    const end=run(24000,expected);
    assert.deepEqual(new Set(end.estimatedIds),expected);
    assert.deepEqual(new Set(end.completedIds),expected);
    assert.equal(end.mission.washed,18);
    assert.equal(end.totalWashes,18);
    assert.deepEqual(end.missed,[]);
  });
