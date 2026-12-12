import test from 'node:test';
import assert from 'node:assert/strict';
import {CleaningTrial,INTERACTIONS} from './interactions.mjs';
import {createDemo} from './scene.mjs';
import {Engine} from './engine.mjs';

test('route-end misses preserve only evidence observed for the specific mirror',()=>{
  const scene=createDemo(), mirror={x:12,y:-4,z:2,width:4,height:2,azimuth:Math.PI/2,tilt:Math.PI/2};
  const skew={...mirror,id:'skew',azimuth:0}, narrow={...mirror,id:'narrow'}, unseen={...mirror,id:'unseen'};
  scene.provenance={kind:'native'};scene.road={width:2.5};scene.route=[{x:0,y:0},{x:26,y:0}];scene.vehicle.arm=null;
  scene.mirrors=[skew,narrow,unseen];
  const trial=new CleaningTrial(scene,['navigation']);
  trial.acquire([skew,narrow],0);
  const before=trial.snapshot();assert.deepEqual(before.missed,[]);
  assert.deepEqual(before.unreachable.map(r=>r.id),['skew','narrow']);
  assert.match(before.unreachable[0].reason,/长边.*夹角/);assert.match(before.unreachable[1].reason,/通行外宽/);
  for(let i=0;i<800&&!trial.done;i++)trial.step(.1,[]);
  const last=trial.snapshot();assert.equal(last.phase,'已到路段终点');
  assert.deepEqual(last.waiting,[]);
  assert.deepEqual(last.missed.map(row=>row.id),['skew','narrow','unseen']);
  assert.equal(last.missed[0].reason,before.unreachable[0].reason);
  assert.equal(last.missed[1].reason,before.unreachable[1].reason);
  assert.deepEqual(last.missed[2],{id:'unseen',reason:'本趟未获取可行靠镜轨迹',coverage:0});
});

test('fresh feasible acquisition and successful cleaning clear a temporary mirror-specific rejection',()=>{
  const scene=createDemo('small');scene.mirrors=scene.mirrors.slice(0,1);
  const mirror=scene.mirrors[0],trial=new CleaningTrial(scene,INTERACTIONS.filter(x=>x.id!=='service').map(x=>x.id));
  trial.acquire([{...mirror,azimuth:0}],0);
  assert.deepEqual(trial.snapshot().unreachable.map(x=>x.id),[mirror.id]);
  trial.acquire([mirror],0);assert.equal(trial.target,mirror.id);assert.deepEqual(trial.snapshot().unreachable,[]);
  const engine=new Engine(scene);
  for(let i=0;i<2000&&!trial.done;i++)trial.step(.1,engine.near(trial.pose.x,trial.pose.y).values());
  const last=trial.snapshot();assert.deepEqual(last.completedIds,[mirror.id]);assert.deepEqual(last.missed,[]);assert.deepEqual(last.unreachable,[]);
});
