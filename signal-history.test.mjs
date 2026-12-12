import test from 'node:test';
import assert from 'node:assert/strict';
import {SignalHistory,HISTORY_LIMIT} from './signal-history.mjs';
import {createDemo} from './scene.mjs';
import {CleaningTrial} from './interactions.mjs';
import {modelDefaults} from './models.mjs';
import {Engine} from './engine.mjs';

test('回波图复用原始回波，不改变选镜、轨迹或角点解算结果，暂停和续行不清空记录',()=>{
  for(const mode of ['lidar','mmwave']) {
    const settings=modelDefaults('nextMirror',mode);
    const scene={...createDemo(),models:{nextMirror:settings}};
    const signals=new SignalHistory(scene.sensors,settings),engine=new Engine(scene);
    const ids=['navigation','nextMirror'];
    const trial=new CleaningTrial(scene,ids,{signals}),baseline=new CleaningTrial(scene,ids);
    for(let i=0;i<31;i++) {
      const near=[...engine.near(trial.pose.x,trial.pose.y).values()];
      const state=trial.step(.1,near);
      assert.deepEqual(state,baseline.step(.1,near));
      if(i===0) {
        const sample=signals.samples[0];
        assert.ok(sample.rawPoints>=state.cornerEcho.returns.length);
        assert.ok(sample.usedPoints>=state.cornerEcho.corners && sample.sensorCells>0 && sample.hitCells>0);
        assert.equal(sample.targetId,state.targetId);
        assert.equal(sample.targetPoints,state.cornerEcho.corners);
        assert.ok(sample.targetPoints>0 && sample.targetPoints<=sample.usedPoints);
        assert.ok(sample.clarityPct>0 && sample.clarityPct<=100);
      }
      if(i===15) {
        assert.deepEqual(trial.resume(),state);
        assert.deepEqual(trial.step(0),state);
      }
    }
    assert.deepEqual(signals.samples.map(r=>Math.round(10*r.time)),[1,6,11,16,21,26,31]);
  }
});

test('服务中断和多趟交界保留真实时间，长时记录有界',()=>{
  const history=new SignalHistory([],null);
  const frame=(time,pass=1)=>history.record(time,pass,{x:0,y:0,z:0,yaw:0},[],null,0);
  frame(.1);frame(.2);
  for(let i=2;i<20000;i++)history.gap(i,1);
  assert.deepEqual(history.samples.map(r=>[r.time,!!r.gap]),[[.1,false],[2,true],[19999,true]]);
  frame(20000);frame(20000.1,2);
  assert.equal(history.samples.at(-1).pass,2);
  for(let i=0;i<HISTORY_LIMIT+2;i++)frame(20001+i,2);
  assert.equal(history.samples.length,HISTORY_LIMIT);
  assert.equal(history.samples[0].time,20003);
  assert.equal(history.samples.at(-1).time,20002+HISTORY_LIMIT);
});
