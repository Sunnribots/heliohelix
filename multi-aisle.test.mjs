import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {chain,cut,blend,turnRadius} from './deploy/export-delingha-multi.cjs';
import {importScene,routeLength} from './scene.mjs';
import {Engine} from './engine.mjs';
import {SignalHistory} from './signal-history.mjs';
import {CleaningTrial,INTERACTIONS} from './interactions.mjs';
import {RoutePlanner,departureScene} from './service.mjs';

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

test('暂停续行保留当前状态，末段可启动循环，跨轮不再停在中间分段',()=>{
  const doc={geometry:{roads:[{id:'r',width_m:4,points:[{x:0,y:0},{x:24,y:0}]}],
    mirrors:[{id:'a',x:5,y:5,stationM:5},{id:'b',x:19,y:5,stationM:19}]},
    heliohelix:{continueAtM:12,finishAtExit:true,workSections:[{id:'w',fromM:0,kind:'wash',mirrorSide:'left'}]}};
  for(const gate of [0,24,-1,'9'])assert.throws(()=>importScene(doc,{continueAtM:gate}),/分段停车/);
  const scene=importScene(doc), trial=new CleaningTrial(scene,['navigation']);
  assert.equal(trial.scene.mirrors.length,1);
  const paused=trial.step(1,[]);
  assert.deepEqual(trial.resume(),paused);
  const stop=trial.step(10,[]);
  assert.ok(stop.done && stop.canContinue && Math.abs(stop.meters-12)<.03);
  assert.deepEqual(trial.resume().pose,stop.pose);
  assert.equal(trial.scene.mirrors.length,2);
  const end=trial.step(10,[]);
  assert.ok(end.done && end.canContinue && Math.abs(end.meters-24)<.03);
  assert.equal(end.continuation,'repeat');
  const again=trial.resume();
  assert.equal(again.pass,2);
  assert.equal(again.done,false);
  assert.equal(again.meters,0);
  assert.equal(again.elapsedS,end.elapsedS);
  let state=again,passedGate=false;
  for(let i=0;i<500;i++) {
    state=trial.step(.1);
    assert.ok(!state.done && state.meters>=0 && state.meters<=24);
    if(state.meters>13)passedGate=true;
  }
  assert.ok(passedGate && state.pass>=5);
  assert.equal(state.counts.navigation,again.counts.navigation+500);
  assert.ok(Math.abs(state.elapsedS-again.elapsedS-50)<1e-7);
});

// Site coordinates remain on the protected ECS and never enter Git.
test('南主干道接入新环依赖同场路口、正确行驶方向和扫掠净空', {skip:!process.env.HELIO_MULTI_FIELD},()=>{
  const scene=importScene(JSON.parse(readFileSync(process.env.HELIO_MULTI_FIELD)));
  const p=new RoutePlanner(scene),lane=scene.road.workSections[2];
  const station=scene.service.stations.find(s=>s.id==='planned-water-1');
  const exit=p.exit(station),home=p.ringEntry(exit,lane);
  assert.ok(home.distance<230 && home.resumeM===lane.fromM);
  const end=home.path.at(-1),goal=p.road(lane.fromM);
  assert.ok(Math.hypot(end.x-goal.x,end.y-goal.y)<1e-6);
  assert.equal(p.ringEntry(exit.map(v=>({...v,yaw:v.yaw+Math.PI})),lane),null);
  assert.equal(p.ringEntry(exit,{...lane,sourceIds:[]}),null);
  const checkpoint={pose:p.road(46),meters:46,entry:lane};
  const prior=p.plan({...checkpoint,entry:null},station);
  assert.ok(prior.home.distance>2000 && prior.home.resumeM==null);
  const obstacle=home.path.at(-50),clear=p.clear.bind(p);
  p.clear=v=>Math.hypot(v.x-obstacle.x,v.y-obstacle.y)>.18 && clear(v);
  assert.equal(p.ringEntry(exit,lane),null);
  assert.equal(p.plan(checkpoint,station).home.distance,prior.home.distance);
});

for(const mode of ['normal','exercise'])test('50 MW 换环直达下一擦镜位 · '+mode,{skip:!process.env.HELIO_MULTI_FIELD},()=>{
  const original=importScene(JSON.parse(readFileSync(process.env.HELIO_MULTI_FIELD)));
  const scene=departureScene(original,mode),engine=new Engine(scene),low=mode==='exercise';
  const trial=new CleaningTrial(scene,INTERACTIONS.map(i=>i.id),{observer:engine.observer});
  let s=trial.snapshot(),last,next,returnM,join;
  assert.equal(original.service.initialWaterL,610);
  assert.equal(original.service.initialEnergyKWh,33);
  assert.equal(s.service.waterL,low?610:scene.vehicle.tank.capacityL);
  assert.equal(s.service.energyKWh,low?33:scene.vehicle.battery.capacityKWh*scene.vehicle.battery.initialSoc);
  for(let i=0;i<40000 && !s.done;i++){
    const prev=s,{x,y,yaw}=s.pose;
    s=trial.step(.1,engine.near(x,y).values());
    const dx=s.pose.x-x,dy=s.pose.y-y,d=Math.hypot(dx,dy);
    assert.ok(d<=scene.vehicle.drive.cruiseMps*.1+.001 && dx*Math.cos(yaw)+dy*Math.sin(yaw)>=-1e-7,'禁止跳位或倒车');
    for(const [k,angle] of s.steering.wheelRad.entries())
      assert.ok(Math.abs(angle-prev.steering.wheelRad[k])<=Math.min(d*20,2.4)*Math.PI/180+1e-8);
    assert.notEqual(s.service.phase,'blocked');
    if(s.completedIds.length===5) {
      last??=s;
      // The tick that completes the last panel can still say "washing".
      // Measure until the first contact pass on the next ring.
      if(s.workSection===scene.road.workSections[2].id && s.phase==='沿镜面清洗' &&
         s.targetId && !s.completedIds.includes(s.targetId))next??=s;
    }
    if(s.service.phase!=='work') {
      assert.equal(s.completedIds.length,5);
      assert.equal(s.armMode,'stowed');
      assert.equal(s.meters,prev.meters);
      assert.equal(s.service.budget.mirrors,18);
      if(s.service.phase==='returning' && returnM==null) {
        returnM=s.service.remainingM;
        assert.ok(s.service.returnPath.length>0);
        assert.equal(s.service.resumeM,scene.road.workSections[2].fromM);
      }
    } else if(prev.service.phase==='returning') {
      join=s.meters;
      assert.equal(join,prev.service.resumeM);
      assert.equal(s.workSection,'east-59');
    }
    if(s.continuation==='extend')s=trial.resume();
  }
  assert.ok(s.done && s.completedIds.length===23 && !s.missed.length);
  assert.deepEqual(s.completedIds,scene.mirrors.map(m=>m.id),'两条镜道均需按工单洗至末面');
  assert.equal(s.service.completedStops,low?2:0);
  if(low)assert.ok(returnM<230 && join>last.meters);
  const gapM=next.service.odometerM-last.service.odometerM;
  assert.ok(gapM>0 && gapM<(low?460:50),'换环至下一擦镜位行驶 '+gapM+' m');
  assert.ok(s.service.odometerM<(low?660:250));
  console.log({mode,gapM,gapS:next.elapsedS-last.elapsedS,returnM,totalM:s.service.odometerM,washes:s.totalWashes});
});

test('50 MW 洗完第 58 环再补给，预算包含第 59 环续洗段，收臂换环后驶到出口', {skip:!process.env.HELIO_MULTI_FIELD},()=>{
  const doc=JSON.parse(readFileSync(process.env.HELIO_MULTI_FIELD));
  const scene=importScene(doc),planner=new RoutePlanner(scene),engine=new Engine(scene);
  const {stations}=scene.service;
  assert.equal(stations.filter(s=>s.kind==='battery').length,1);
  assert.equal(stations.filter(s=>s.kind==='water').length,3);
  assert.ok(planner.aisle(0,planner.end).every(p=>planner.clear(p)));
  const check={pose:planner.road(29),meters:29};
  const charger=stations.find(s=>s.kind==='battery');
  for(const st of stations) {
    assert.ok(planner.spur(st)?.every(p=>planner.clear(p)),st.label+'进站');
    assert.ok(planner.exit(st)?.every(p=>planner.clear(p)),st.label+'出站');
    const plan=planner.plan(check,st);
    assert.ok(plan && plan.home.distance>0,st.label+'往返');
    assert.equal(planner.plan(check,{...st,exit:undefined}),null);
    if(st.id.startsWith('planned-water-')) {
      const link=planner.plan(check,st,charger);
      assert.ok(link && link.distance<plan.distance,'充电后直行转补水');
    }
  }
  const signals=new SignalHistory(scene.sensors,scene.models?.nextMirror);
  const trial=new CleaningTrial(scene,INTERACTIONS.map(i=>i.id),{observer:engine.observer,signals});
  let s=trial.snapshot(),checkpoint,detourM=0,backs=0,ticks=0;
  const stages=new Set(),sections=new Set(),stops=new Set();
  const reverse={wash:0,service:0};
  for(;ticks<80000&&!s.done;ticks++) {
    const prev=s;
    const {x,y}=s.pose;
    s=trial.step(.1,engine.near(x,y).values());
    const state=s.service,dist=Math.hypot(s.pose.x-x,s.pose.y-y);
    assert.ok(dist<=scene.vehicle.drive.cruiseMps*.1+.001,'出现车辆位姿跳变');
    for(const [i,angle] of s.steering.wheelRad.entries()) {
      const bound=Math.min(dist*20,2.4)*Math.PI/180;
      assert.ok(Math.abs(angle-prev.steering.wheelRad[i])<=bound+1e-8,'轮角变化超过滚动或时间限幅');
    }
    if(ticks===0) {
      assert.equal(state.budget.mirrors,5);
      assert.ok(Math.abs(state.budget.waterL-81.2)<1e-8);
      if(trial.models.nextMirror.model==='lidar') {
        assert.ok(s.cornerLock.aheadM>10);
        assert.ok(s.cornerLock.side>0);
      }
    }
    assert.notEqual(state.phase,'blocked',state.reason);
    const projection=(s.pose.x-x)*Math.cos(prev.pose.yaw)+(s.pose.y-y)*Math.sin(prev.pose.yaw);
    if(projection< -1e-7) {
      reverse[state.phase==='work'?'wash':'service']-=projection;
      backs++;
    }
    if(state.stationId)stops.add(state.stationId);
    if(state.phase==='work'&&prev.service.phase==='work')assert.ok(s.meters>=prev.meters-1e-7);
    if(dist>.001)assert.ok(Math.cos(s.pose.yaw-prev.pose.yaw)>.99,'车头方向跳变');
    if(state.phase!=='work') {
      if(!checkpoint) {
        assert.equal(prev.completedIds.length,5);
        assert.ok(Math.abs(prev.cleanedAreaM2-5*5.8*3.5)<1e-7);
        assert.equal(prev.targetId,null);
        assert.equal(prev.armMode,'stowed');
        assert.equal(prev.workSection,scene.road.workSections[0].id);
        assert.ok(prev.service.waterL>prev.service.waterReserveL && prev.service.energyKWh>prev.service.energyReserveKWh);
        assert.ok(prev.service.waterL<state.budget.requiredWaterL && prev.service.energyKWh<state.budget.requiredEnergyKWh);
        assert.equal(state.budget.mirrors,18);
        assert.equal(state.budget.admitted,false);
        console.log('进下一镜道前补给',prev.meters,prev.service.waterL,prev.service.energyKWh,state.budget);
        checkpoint=prev;
      }
      stages.add(state.phase);
      assert.equal(s.meters,checkpoint.meters);
      if(state.phase==='filling') {
        assert.equal(state.nozzleProgress,1);assert.equal(state.nozzleAlignment,1);
        assert.equal(dist,0);assert.equal(state.fillLPerS,5);
      }
    } else if(checkpoint) {
      assert.ok(Math.hypot(s.pose.x-checkpoint.pose.x,s.pose.y-checkpoint.pose.y)<.001);
      assert.equal(s.meters,checkpoint.meters);
      assert.equal(s.cleanedAreaM2,checkpoint.cleanedAreaM2);
      assert.deepEqual(s.completedIds,checkpoint.completedIds);
      assert.ok(Math.cos(s.pose.yaw-checkpoint.pose.yaw)>.999999);
      detourM+=state.odometerM-checkpoint.service.odometerM;
      checkpoint=null;
    } else {
      sections.add(s.workSection);
      if(s.workSection==='south-crossing')assert.equal(s.armMode,'stowed');
    }
  }
  assert.ok(s.done && Math.abs(s.meters-scene.road.continueAtM)<.05);
  assert.deepEqual([...sections],scene.road.workSections.map(w=>w.id));
  assert.equal(s.service.completedStops,2);
  for(const phase of ['charging','centering','inserting','filling','lifting','parking','returning'])assert.ok(stages.has(phase),phase);
  assert.equal(s.completedIds.length,doc.scene_slice.mirrorsInSlice);
  assert.equal(new Set(s.completedIds).size,16);
  assert.equal(s.missed.length,0);
  assert.equal(backs,0,JSON.stringify(reverse));
  assert.deepEqual([...stops],[charger.id,'planned-water-1']);
  console.log({ticks,reverse,routeM:s.meters,totalM:s.service.odometerM,detourM,mirrors:s.completedIds.length,
    area:s.cleanedAreaM2,fillL:s.service.waterAddedL,chargingS:s.service.chargeSeconds,fillS:s.service.fillSeconds});
  assert.ok(s.canContinue);
  const stop=s;
  s=trial.resume();
  assert.equal(s.done,false);
  for(const key of ['pose','meters','completedIds','cleanedAreaM2','service','counts'])assert.deepEqual(s[key],stop[key],key);
  for(let i=0;i<9000&&!s.done;i++) {
    const {x,y,yaw}=s.pose,meters=s.meters;
    s=trial.step(.1,engine.near(x,y).values());
    assert.ok(s.meters>=meters-1e-7);
    assert.ok((s.pose.x-x)*Math.cos(yaw)+(s.pose.y-y)*Math.sin(yaw)>=-1e-7);
    assert.ok(Math.hypot(s.pose.x-x,s.pose.y-y)<=scene.vehicle.drive.cruiseMps*.1+.001);
  }
  console.log({resumed:s.meters,completed:s.completedIds.length,missed:s.missed.map(m=>m.reason),area:s.cleanedAreaM2});
  assert.ok(s.done && Math.abs(s.meters-routeLength(scene.route))<.05);
  assert.ok(s.meters>stop.meters && s.canContinue && s.continuation==='repeat');
  assert.equal(s.completedIds.length,scene.mirrors.length);
  assert.equal(s.service.completedStops,2);
  assert.equal(s.missed.length,0);
  const replay=trial.resume();
  assert.ok(!replay.done && replay.pass===2 && replay.meters===0);
  assert.equal(replay.totalWashes,s.completedIds.length);
  assert.equal(replay.completedIds.length,0);
  assert.equal(replay.totalAreaM2,s.cleanedAreaM2);
  assert.equal(replay.elapsedS,s.elapsedS);
  assert.deepEqual(replay.counts,s.counts);
  for(const key of ['energyKWh','waterL','chargeSeconds','waterAddedL','odometerM','completedStops'])
    assert.equal(replay.service[key],s.service[key],key);
  assert.equal(replay.service.budget.section,scene.road.workSections[0].id);
  assert.equal(replay.service.budget.mirrors,5);
  let next=replay;
  for(let i=0;i<60000 && next.pass===2 && next.service.phase!=='blocked';i++)
    next=trial.step(.1,engine.near(next.pose.x,next.pose.y).values());
  assert.equal(next.pass,3,next.service.reason??next.phase);
  assert.equal(next.totalWashes,2*scene.mirrors.length);
  assert.ok(Math.abs(next.totalAreaM2-2*s.cleanedAreaM2)<.001);
  assert.ok(signals.samples.some(r=>r.gap));
  for(const pass of [1,2])assert.ok(signals.samples.some(r=>r.pass===pass && r.usedPoints>0 && r.clarityPct>0));
  console.log({pass:next.pass,washes:next.totalWashes,time:next.elapsedS,stops:next.service.completedStops,
    frames:signals.samples.length,withReturns:signals.samples.filter(r=>r.rawPoints>0).length});
  // Remove the proposed western connection. Keep the same initial stocks,
  // mirror assignments and inlet positions. No implicit reverse-path fallback.
  const closed={...scene,service:{...scene.service,stations:stations.map(({exit,returnStationM,...rest})=>rest)}};
  const engine2=new Engine(closed);
  const blocked=new CleaningTrial(closed,INTERACTIONS.map(i=>i.id),{observer:engine2.observer});
  let state=blocked.snapshot();
  for(let i=0;i<2000&&state.service.phase!=='blocked';i++)
    state=blocked.step(.1,engine2.near(state.pose.x,state.pose.y).values());
  assert.equal(state.service.phase,'blocked');
  assert.equal(state.completedIds.length,5);
  const retry=blocked.resume();
  assert.deepEqual(retry.pose,state.pose);
  assert.equal(retry.service.phase,'blocked');
  console.log({withoutReturnM:state.service.odometerM,withoutReturnCompleted:state.completedIds.length});
});
