import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {CleaningTrial,continuousMissionScene,INTERACTIONS} from './interactions.mjs';
import {createDemo,importScene,routeLength,withSwapStations} from './scene.mjs';
import {Engine} from './engine.mjs';
import {withWashDesign} from './wash-design.mjs';

const all=INTERACTIONS.map(spec=>spec.id);

// The only clock input is step(). No service buttons, resume, replacing
// the trial, injecting poses, or replaying precomputed coverage.
function run(scene,cleanedBeforeSupply) {
  const engine=new Engine(scene);
  const trial=new CleaningTrial(scene,all,{observer:engine.observer});
  const phases=new Set(),operations=new Set();
  let s=trial.snapshot(),back=false;
  for(let n=0;n<45000 && !s.done;n++) {
    const prev=s,{x,y,yaw}=s.pose;
    s=trial.step(.1,engine.near(x,y).values());
    const t=s.service;
    assert.equal(s.pass,1);
    assert.notEqual(t.phase,'blocked',t.reason);
    assert.equal(t.canConfirm,false);
    assert.equal(t.chargeSeconds,0);
    assert.ok(t.odometerM>=prev.service.odometerM);
    assert.ok(s.cleanedAreaM2+1e-7>=prev.cleanedAreaM2);
    const dx=s.pose.x-x,dy=s.pose.y-y;
    assert.ok(Math.hypot(dx,dy)<=scene.vehicle.drive.cruiseMps*.1+.001);
    assert.ok(dx*Math.cos(yaw)+dy*Math.sin(yaw)>=-1e-7);
    if(t.phase!=='work') {
      assert.equal(s.armMode,'stowed');
      assert.equal(s.completedIds.length,cleanedBeforeSupply);
      assert.equal(s.meters,prev.meters);
      assert.equal(t.budget.mirrors,scene.mirrors.length-cleanedBeforeSupply);
      phases.add(t.phase);
      if(t.swap)operations.add(t.swap.phase);
      if(t.phase==='filling') {
        assert.equal(t.nozzleProgress,1);
        assert.equal(t.swapStops,1);
        assert.equal(t.waterStops,0);
      }
    } else if(prev.service.phase==='returning') {
      back=true;
      assert.equal(t.waterStops,1);
      assert.equal(s.meters,prev.service.resumeM??prev.meters);
      assert.deepEqual(s.completedIds,prev.completedIds);
    }
  }
  assert.ok(s.done && back,s.phase);
  assert.equal(s.continuation,'repeat');
  assert.ok(Math.abs(s.meters-routeLength(scene.route))<.05);
  assert.deepEqual(s.completedIds,scene.mirrors.map(m=>m.id));
  assert.deepEqual(s.missed,[]);
  assert.deepEqual([...phases],['outbound','align','swap','centering','inserting','filling','lifting','parking','returning']);
  for(const phase of ['a-unlock','a-park','b-lock','b-park','verify'])assert.ok(operations.has(phase),phase);
  assert.equal(s.service.completedStops,2);
  assert.equal(s.service.storage.swaps,1);
  assert.ok(s.service.waterAddedL>0);
  assert.equal(trial.step(.1).pass,1);
  console.log({mirrors:s.completedIds.length,areaM2:s.cleanedAreaM2,swaps:s.service.swapStops,
    refills:s.service.waterStops,seconds:s.elapsedS,pass:s.pass});
}

test('单镜道出车前自动换电和补水，按原镜道清洗并前进到出口',()=>{
  const base=createDemo('large',undefined,{serviceDemo:true});
  const scene=continuousMissionScene(base);
  assert.equal(scene.missionSupply.exercise,true);
  assert.ok(scene.service.swap && scene.service.autoConfirm);
  assert.equal(base.service.swap,undefined);
  assert.equal(base.service.autoConfirm,undefined);
  assert.equal(base.service.initialWaterL,503);
  run(scene,0);
});

test('候选泊位缺少出站路线时说明限制并按常规出车，禁用补给不产生补给状态',()=>{
  const scene=withSwapStations(createDemo('large',undefined,{serviceDemo:true}));
  for(const s of scene.service.stations)if(s.kind==='water')delete s.exit;
  const config=continuousMissionScene(scene);
  assert.equal(config.missionSupply.exercise,false);
  assert.match(config.missionSupply.reason,/回道/);
  const trial=new CleaningTrial(config,all);
  assert.equal(trial.snapshot().service.waterL,scene.vehicle.tank.capacityL);
  assert.equal(trial.step(.1).service.phase,'work');
  assert.equal(new CleaningTrial(config,['navigation']).step(.1).service,null);
});

test('连续自动选道保留全程漏洗记录，封闭第二段时不自动闯入',()=>{
  const scene=createDemo('large',[{id:'a',fromM:0,mirrorSide:'right'},{id:'b',fromM:16,mirrorSide:'right'}]);
  scene.mirrors=scene.mirrors.slice(0,2);
  for(const blocked of [[],['b']]){
    const config=continuousMissionScene({...scene,mission:{mode:'find',blocked}},{exercise:false});
    const trial=new CleaningTrial(config,all);
    let s=trial.snapshot();
    for(let n=0;n<4000&&!s.done;n++)s=trial.step(.1,[],0);
    assert.ok(s.done,s.phase);
    assert.equal(s.mission.id,blocked.length?'a':'b');
    assert.equal(s.service.completedStops,0);
    assert.deepEqual(s.missed.map(row=>row.id),scene.mirrors.slice(0,blocked.length?1:2).map(m=>m.id));
    assert.equal(s.totalWashes,0);
  }
});

for(const mode of ['continuous','find'])test('德令哈实景一次启动完成跨环、换电、补水、回道和续段 · '+mode,
  {skip:!process.env.HELIO_MULTI_FIELD},()=>{
    const doc=JSON.parse(readFileSync(process.env.HELIO_MULTI_FIELD));
    const original=importScene(doc,{cleaningPose:{...doc.heliohelix.cleaningPose,facing:'tower'}});
    const scene=continuousMissionScene({...withSwapStations(withWashDesign(original,'efficient')),
      mission:{mode},traffic:{workers:true,manualTruck:true,seed:42}});
    assert.equal(scene.service.initialWaterL,610);
    assert.equal(scene.service.initialEnergyKWh,33);
    assert.equal(scene.mirrors.length,23);
    assert.ok(original.road.continueAtM>0);
    assert.equal(scene.road.continueAtM,undefined);
    run(scene,5);
  });
