import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {Engine} from './engine.mjs';
import {createDemo,importScene} from './scene.mjs';
import {departureScene} from './service.mjs';
import {withWashDesign} from './wash-design.mjs';
import {resolveModels} from './models.mjs';
import {CleaningTrial,INTERACTIONS} from './interactions.mjs';
import {TrafficInterlock,trafficRadar} from './traffic.mjs';

const traffic={workers:true,manualTruck:true,seed:42};
const all=INTERACTIONS.map(m=>m.id);
const context={dt:.1,timeS:1,speedMps:0,armMode:'stowed',slideM:0,slewRad:0,wide:false};
const person={id:'P',kind:'worker',length:.6,width:.6,height:1.78,x:6,y:0,yaw:0,speedMps:0};
const models=resolveModels();
const origin={x:0,y:0,yaw:0};
const radar=(a=[],timeS=1)=>trafficRadar(origin,a,models,timeS);
const detector=(settings={})=>new TrafficInterlock(createDemo().vehicle,resolveModels(settings));

test('环境开关、场景导入、种子与控制选择隔离',()=>{
  const demo=importScene({template:'factory',traffic});
  assert.deepEqual(demo.traffic,traffic);
  assert.ok(Object.isFrozen(demo.traffic));
  assert.deepEqual(importScene({...demo,heliohelix:{traffic:{workers:true}}}).traffic,{...traffic,manualTruck:false});
  for(const bad of [{seed:1.5},{workers:'yes'},{seed:0},{seed:1e6},{unknown:true}])
    assert.throws(()=>importScene({...demo,traffic:bad}));
  const off=new CleaningTrial(demo,['navigation']);
  assert.equal(off.step(2).traffic,null);
  const run=seed=>new CleaningTrial({...demo,traffic:{...traffic,seed}},['pedestrian']).step(2).traffic;
  assert.deepEqual(run(42),run(42));
  assert.notDeepEqual(run(42).actors,run(41).actors);
  assert.equal(run(42).actors[0].kind,'worker');
});

test('人员雷达车体系、量程、横穿预判、制动包络和伸臂侧保护',()=>{
  const rotated=trafficRadar({...origin,yaw:Math.PI/2},[{...person,y:4},{...person,x:27}],models,1);
  assert.equal(rotated.detections.length,1);
  const {x,y}=rotated.detections[0];
  assert.ok(Math.abs(x-4)<.02 && Math.abs(y+6)<.02);
  const cross=radar([{...person,y:3.5,speedMps:1.4,yaw:-Math.PI/2}]);
  assert.equal(detector().update(cross,context).hold,null);
  assert.equal(detector({pedestrian:{model:'predictive'}}).update(cross,context).hold,'worker');
  const adjacent=radar([{...person,x:0,y:-4}]);
  assert.equal(detector().update(adjacent,context).hold,null);
  assert.equal(detector().update(adjacent,{...context,armMode:'right-low',slewRad:1.57}).hold,'worker');
  const far=radar([{...person,x:10}]);
  assert.equal(detector().update(far,context).hold,null);
  assert.equal(detector().update(far,{...context,speedMps:3}).hold,'worker');
});

test('无效或过期雷达帧保持停车，连续有效净空才允许续行',()=>{
  const d=detector();
  for(const frame of [null,radar([],0),{timeS:1,detections:[{}]}])
    assert.equal(d.update(frame,context).hold,'fault');
  assert.equal(d.update(radar([person]),context).hold,'worker');
  for(let i=0;i<15;i++)assert.equal(d.update(radar(),context).hold,'fault');
  const clear=radar([{...person,y:5}]);
  for(let i=1;i<10;i++)assert.equal(d.update(clear,context).hold,'fault');
  assert.equal(d.update(clear,context).hold,null);
  assert.equal(d.workerStops,1);
});

test('人工车让行策略由雷达轨迹驱动，人员优先，退让前禁止跟车',()=>{
  const car={id:'M',kind:'manual',length:7.4,width:2.5,x:12,y:0,yaw:Math.PI,speedMps:1.5};
  const predictive={meeting:{model:'predictive'}};
  for(const settings of [{},predictive]) {
    assert.equal(detector(settings).update(radar([car]),context).hold,'manual');
    assert.equal(detector(settings).update(radar([car,person]),context).hold,'worker');
  }
  const retreat=radar([{...car,x:20,speedMps:-1.5}]);
  assert.equal(detector().update(retreat,context).hold,'manual');
  const follow=detector(predictive).update(retreat,context);
  assert.equal(follow.hold,null);assert.ok(follow.speedLimitMps>0 && follow.speedLimitMps<=1);
});

test('窄道人工车退让，宽直道侧向通过，单行道无对向车',()=>{
  for(const [width,oneWay] of [[4,false],[12,false],[12,true]]) {
    const scene=createDemo();
    scene.road={...scene.road,width,oneWay};
    scene.traffic={...traffic,workers:false};
    const trial=new CleaningTrial(scene,['navigation','meeting'],{meters:20});
    let saw=false,backed=false,passed=false,stopped=false,resumed=false;
    for(let i=0;i<450;i++) {
      const before=trial.meters,s=trial.step(.1),t=s.traffic,a=t.actors[0];
      if(t.hold) {stopped=true;assert.equal(s.meters,before);}
      if(stopped && !t.hold && s.meters>before)resumed=true;
      if(!a)continue;
      saw=true;backed||=a.speedMps<0;
      const dx=Math.abs(a.x-s.pose.x),dy=Math.abs(a.y-s.pose.y);
      if(dx<(scene.vehicle.length+a.length)/2) {
        assert.ok(dy>(scene.vehicle.transportWidth+a.width)/2);
        passed=true;
      }
    }
    assert.equal(saw,!oneWay);
    assert.equal(passed,width===12 && !oneWay);
    assert.equal(backed,width===4);
    assert.equal(resumed,!oneWay);
  }
});

test('擦镜中插入人员回波停行停刷，保留覆盖与水量，确认接触后继续同一面',()=>{
  const scene={...createDemo(),traffic:{...traffic,manualTruck:false}};
  const engine=new Engine(scene);
  let hazard=false;
  const trial=new CleaningTrial(scene,all,{observer:engine.observer,
    trafficReceiver:f=>radar([hazard?person:{...person,y:8}],f.timeS)});
  const next=()=>trial.step(.1,engine.near(trial.pose.x,trial.pose.y).values());
  let s=trial.snapshot();
  for(let i=0;i<900 && s.cleanedAreaM2<1;i++)s=next();
  assert.ok(s.cleanedAreaM2>=1 && !s.completedIds.length,s.phase);
  const start=s;
  hazard=true;
  for(let i=0;i<20;i++) {
    s=next();assert.equal(s.traffic.hold,'worker');
    assert.deepEqual(s.pose,start.pose);
    assert.equal(s.targetId,start.targetId);
    assert.equal(s.armExtensionM,start.armExtensionM);
    assert.equal(s.armDeployment,start.armDeployment);
    assert.equal(s.cleanedAreaM2,start.cleanedAreaM2);
    assert.equal(s.service.waterL,start.service.waterL);
    assert.equal(trial.speed,0);
  }
  hazard=false;
  for(let i=0;i<600 && !s.completedIds.length;i++)s=next();
  assert.ok(s.completedIds.includes(start.targetId),s.phase);
  assert.equal(s.traffic.workerStops,1);
});

for(const model of ['priority','predictive'])test('50 MW 朝塔 · 第 58 环与第 59 环 · '+model,
  {skip:!process.env.HELIO_MULTI_FIELD},()=>{
    const doc=JSON.parse(readFileSync(process.env.HELIO_MULTI_FIELD));
    const base=importScene(doc,{cleaningPose:{...doc.heliohelix.cleaningPose,facing:'tower'}});
    const scene={...withWashDesign(departureScene(base,'normal'),'efficient'),traffic,
      mission:{mode:'find'},models:{meeting:{model}}};
    const engine=new Engine(scene),trial=new CleaningTrial(scene,all,{observer:engine.observer});
    let s=trial.snapshot(),minGap=Infinity;
    for(const count of [5,23]) {
      if(s.done)s=trial.resume();
      for(let n=0;n<12500 && !s.done;n++) {
        const before=s;
        s=trial.step(.1,engine.near(s.pose.x,s.pose.y).values());
        if(s.traffic?.hold) {
          assert.equal(s.cleanedAreaM2,before.cleanedAreaM2);
          assert.equal(s.meters,before.meters);
        }
        for(const a of s.traffic?.actors??[])if(a.kind==='manual') {
          const gap=Math.hypot(s.pose.x-a.x,s.pose.y-a.y)-(a.length+scene.vehicle.length)/2;
          minGap=Math.min(minGap,gap);assert.ok(gap>2,'人工车间隔不足');
        }
      }
      assert.ok(s.done,s.phase);
      assert.equal(s.completedIds.length,count,JSON.stringify(s.missed));
    }
    const {workerStops,manualStops,delayS}=s.traffic;
    assert.ok(workerStops>0 && manualStops>=2 && delayS>0);
    console.log({model,workerStops,manualStops,delayS:delayS.toFixed(1),minGap:minGap.toFixed(2),totalS:s.elapsedS.toFixed(1),mirrors:s.completedIds.length});
  });
