import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {importScene} from './scene.mjs';
import {normalizeArm} from './arm-geometry.mjs';
import {CleaningTrial,INTERACTIONS} from './interactions.mjs';
import {Engine} from './engine.mjs';

const field=process.env.HELIO_SINGLE_FIELD;
for(const extended of [false,true])test('50 MW 单环按序洗到工单末面 · '+(extended?'长行程对照':'原车'),{skip:!field},t=>{
  const scene=importScene(JSON.parse(readFileSync(field)));
  assert.equal(scene.vehicle.arm.strokeM,1.2);
  assert.equal(scene.road.width,4);
  assert.equal(scene.road.workSections[0].kind,'wash');
  if(extended)scene.vehicle.arm=normalizeArm({...scene.vehicle.arm,strokeM:1.8});
  scene.mission={mode:'find'};
  const engine=new Engine(scene);
  const trial=new CleaningTrial(scene,INTERACTIONS.map(s=>s.id).filter(id=>id!=='service'),{observer:engine.observer});
  const order=scene.mirrors.map(m=>m.id);
  assert.equal(order.length,18);
  let s=trial.snapshot(),peak=0;
  for(let n=0;n<9000 && !s.done;n++){
    const {x,y,yaw}=s.pose;
    s=trial.step(.1,engine.near(x,y).values());
    const dx=s.pose.x-x,dy=s.pose.y-y;
    assert.ok(dx*Math.cos(yaw)+dy*Math.sin(yaw)>=-1e-7,'禁止倒车补洗');
    peak=Math.max(peak,Math.hypot(dx,dy)*10);
    assert.ok(!s.bowHit);
  }
  assert.ok(s.done);
  assert.equal(s.armMode,'stowed');
  assert.ok(peak>(extended?2:2.5) && peak<=scene.vehicle.drive.cruiseMps+.01);
  assert.deepEqual(s.completedIds,order.slice(extended?0:2));
  assert.deepEqual(s.estimatedIds,s.completedIds);
  assert.deepEqual(s.missed.map(m=>m.id),extended?[]:order.slice(0,2));
  for(const m of s.missed)assert.match(m.reason,/全伸压刷上限/);
  t.diagnostic(JSON.stringify({seconds:+s.elapsedS.toFixed(1),peakMps:+peak.toFixed(2),washed:s.completedIds.length,areaM2:+s.cleanedAreaM2.toFixed(1)}));
});
