import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {chain,cut,blend,turnRadius} from './deploy/export-delingha-multi.cjs';
import {importScene,routeLength} from './scene.mjs';
import {Engine} from './engine.mjs';
import {CleaningTrial,INTERACTIONS} from './interactions.mjs';
import {RoutePlanner} from './service.mjs';

test('跨环裁剪保留中间折点，不能接入断路、逆行、窄路或其他场区',()=>{
  const row={site_id:'project-01-site-1',width_m:4,enabled:true,points:[{x:1,y:2},{x:5,y:4}]};
  const next={...row,points:[{x:5,y:4},{x:10,y:9}]};
  assert.deepEqual(cut(chain([row,next]),3,9),[{x:3,y:3},{x:5,y:4},{x:9,y:8}]);
  for(const patch of [{site_id:'project-01-site-3'},{one_way:true},{width_m:3},{enabled:false},{points:row.points}])
    assert.throws(()=>chain([row,{...next,...patch}]));
  assert.ok(turnRadius(blend({x:0,y:0},{x:21,y:8},0,0))>=6);
  assert.ok(turnRadius(blend({x:0,y:0},{x:4,y:8},0,0))<6);
});

test('补给自动确认和流量校验，转场不分配任务镜',()=>{
  const doc={geometry:{roads:[{id:'r',width_m:4,points:[{x:0,y:0},{x:100,y:0}]}],
    mirrors:[{x:13,y:4,stationM:13,id:'one',workSection:'w'}]},
    heliohelix:{finishAtExit:true,workSections:[{id:'w',fromM:0,kind:'wash',mirrorSide:'left'},
      {id:'t',fromM:40,kind:'transit',mirrorSide:'left'}],service:{stations:[],autoConfirm:true,fillLPerS:5,chargeTargetSoc:.2}}};
  assert.equal(importScene(doc).service.fillLPerS,5);
  for(const patch of [{autoConfirm:'yes'},{fillLPerS:0},{chargeTargetSoc:2}])
    assert.throws(()=>importScene(doc,{service:{...doc.heliohelix.service,...patch}}));
  doc.geometry.mirrors[0].stationM=54;
  assert.throws(()=>importScene(doc),/作业镜/);
});

// Site coordinates remain on the protected ECS and never enter Git.
test('50 MW 连续两道、恢复断点、收臂换环，驶到出口', {skip:!process.env.HELIO_MULTI_FIELD},()=>{
  const doc=JSON.parse(readFileSync(process.env.HELIO_MULTI_FIELD));
  const scene=importScene(doc),planner=new RoutePlanner(scene),engine=new Engine(scene);
  const {stations}=scene.service;
  assert.equal(stations.filter(s=>s.kind==='battery').length,1);
  assert.ok(planner.aisle(0,planner.end).every(p=>planner.clear(p)));
  for(const s of stations)assert.ok(planner.spur(s).every(p=>planner.clear(p)));
  const trial=new CleaningTrial(scene,INTERACTIONS.map(i=>i.id),{observer:engine.observer});
  let s=trial.snapshot(),checkpoint,detourM=0,backs=0,ticks=0;
  const stages=new Set(),sections=new Set();
  for(;ticks<55000&&!s.done;ticks++) {
    const prev=s;
    const {x,y}=s.pose;
    s=trial.step(.1,engine.near(x,y).values());
    const state=s.service,dist=Math.hypot(s.pose.x-x,s.pose.y-y);
    assert.ok(dist<=.2,'出现车辆位姿跳变');
    assert.notEqual(state.phase,'blocked');
    if(state.phase!=='work') {
      checkpoint??=prev;
      stages.add(state.phase);
      assert.equal(s.meters,checkpoint.meters);
      if(state.phase==='filling') {
        assert.equal(state.nozzleProgress,1);assert.equal(state.nozzleAlignment,1);
        assert.equal(dist,0);assert.equal(state.fillLPerS,5);
      }
    } else if(checkpoint) {
      assert.ok(Math.hypot(s.pose.x-checkpoint.pose.x,s.pose.y-checkpoint.pose.y)<.001);
      assert.equal(s.meters,checkpoint.meters);
      detourM+=state.odometerM-checkpoint.service.odometerM;
      checkpoint=null;
    } else {
      sections.add(s.workSection);
      if(s.workSection==='south-crossing')assert.equal(s.armMode,'stowed');
      if(s.phase.includes('收臂后退')){assert.equal(s.armMode,'stowed');backs++;}
    }
  }
  assert.ok(s.done && Math.abs(s.meters-routeLength(scene.route))<.05);
  assert.deepEqual([...sections],scene.road.workSections.map(w=>w.id));
  assert.equal(s.service.completedStops,2);
  for(const phase of ['charging','centering','inserting','filling','lifting','parking','returning'])assert.ok(stages.has(phase),phase);
  assert.equal(s.completedIds.length,scene.mirrors.length);
  assert.equal(new Set(s.completedIds).size,16);
  assert.equal(s.missed.length,0);
  assert.ok(backs>0);
  console.log({ticks,routeM:s.meters,totalM:s.service.odometerM,detourM,mirrors:s.completedIds.length,
    area:s.cleanedAreaM2,fillL:s.service.waterAddedL,chargingS:s.service.chargeSeconds,fillS:s.service.fillSeconds});
});
