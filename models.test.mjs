import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {MODEL_SPECS,modelDefaults,resolveModels} from './models.mjs';
import {CleaningTrial,INTERACTIONS} from './interactions.mjs';
import {Engine} from './engine.mjs';
import {createDemo,importScene,routePose} from './scene.mjs';
import {observeRtk} from './rtk.mjs';

const navigation={model:'multipath'};
const start=(scene,models,options={},ids=Object.keys(models))=>new CleaningTrial({...scene,models},ids,options);

test('每项控制器都有可验证的方案，场景只读快照与原始配置分离',()=>{
  const scene=createDemo();
  assert.deepEqual(Object.keys(MODEL_SPECS).sort(),INTERACTIONS.map(s=>s.id).sort());
  for(const [id,spec] of Object.entries(MODEL_SPECS)) {
    assert.ok(spec.options.length>=2);
    for(const option of spec.options) {
      const values=modelDefaults(id,option.id);
      assert.deepEqual(resolveModels({[id]:{model:option.id}})[id],values);
    }
  }
  for(const models of [{bogus:{}},{navigation:{model:'xxx'}},{navigation:{...navigation,amplitude:1}},
    {navigation:{...navigation,unknown:1}},{bow:{model:'margin',marginMm:1.2}},[]])
    assert.throws(()=>importScene({...scene,models}));
  const recipe={navigation:{...navigation,amplitude:.31}};
  const saved=importScene({...scene,heliohelix:{models:recipe}});
  assert.equal(importScene({template:'factory',models:recipe}).models.navigation.amplitude,.31);
  recipe.navigation.amplitude=.7;
  assert.equal(saved.models.navigation.amplitude,.31);
  assert.throws(()=>{saved.models.navigation.model='ideal';});
  const off=new CleaningTrial(saved,[]);
  assert.equal(off.needsNearbyMirrors,false);
  assert.equal(off.step(.1).rtk,null);
  assert.ok(new CleaningTrial(scene,['navigation']).step(.1).rtk.usable);
});

test('仅开大闭环也采样邻近镜面，观测改变循迹指令，不把定位误差当成真值位移',()=>{
  const scene=createDemo(),origin=routePose(scene.route,0);
  const near=[...new Engine(scene).near(origin.x,origin.y).values()];
  const model=start(scene,{navigation}),base=start(scene,{navigation:{model:'ideal'}});
  assert.ok(model.needsNearbyMirrors);
  const r=model.step(.1,near),ideal=base.step(.1,near);
  assert.ok(r.rtk.echoes>0 && r.rtk.errorM>0 && r.rtk.usable);
  assert.equal(r.rtk.observedX,origin.x+r.rtk.dx);
  assert.equal(r.rtk.observedY,origin.y+r.rtk.dy);
  assert.notEqual(r.pose.yaw,ideal.pose.yaw);
  assert.ok(Math.abs(Math.hypot(r.pose.x-origin.x,r.pose.y-origin.y)-Math.hypot(ideal.pose.x-origin.x,ideal.pose.y-origin.y))<1e-10);
  assert.deepEqual(model.resume(),r);
  const control=start(scene,{navigation:{...navigation,amplitude:0}}).step(.1,near);
  assert.equal(control.rtk.echoes,0);
  assert.equal(control.rtk.errorM,0);
  assert.deepEqual(control.pose,ideal.pose);
  const lost=start(scene,{navigation:{...navigation,maskDeg:85}});
  const startPose={...lost.pose},state=lost.step(.1,near);
  assert.deepEqual(state.pose,startPose);
  assert.equal(state.rtk.usable,false);
  assert.equal(state.rtk.errorM,null);
  assert.equal(state.rtk.observedX,null);
  assert.match(state.waiting.join(''),/直达信号不足/);
  const slow=start(scene,{navigation:{...navigation,maskDeg:30,minSat:15,slowPct:25}});
  const slowed=slow.step(2,near);
  assert.equal(slowed.rtk.speedScale,.25);
  assert.ok(slowed.meters<base.step(2,near).meters);
});

test('连续可见、近距门限和双弓余量分别影响选镜、作业与触碰判定',()=>{
  const scene=createDemo(),near=[...new Engine(scene).near(0,0).values()];
  const reader=start(scene,{nextMirror:{model:'confirmed',frames:3}});
  assert.equal(reader.step(.2,near).targetId,null);
  reader.step(.1,[]);
  assert.equal(reader.step(.2,near).targetId,null);
  assert.equal(reader.step(.1,near).targetId,scene.mirrors[0].id);
  const m=scene.mirrors[0],opts={pose:{x:m.x-1.48,y:0,z:0,yaw:0}};
  assert.equal(start(scene,{currentMirror:{model:'gated',rangeM:1}},opts).step(.1,near).observedId,null);
  assert.equal(start(scene,{currentMirror:{model:'all'}},opts).step(.1,near).observedId,m.id);
  const panel={...m,x:.14,y:1.41,z:1.8,azimuth:Math.PI,tilt:Math.PI/2,width:1,height:1};
  const initial={pose:{x:-4.42,y:0,z:0,yaw:0}};
  assert.equal(start(scene,{bow:{model:'contact'}},initial).step(.1,[panel]).bowHit,null);
  assert.match(start(scene,{bow:{model:'margin',marginMm:160}},initial).step(.1,[panel]).bowHit,/左/);
});

test('路面反馈与补给储备参数接入控制器，库存保持实际初始值',()=>{
  const scene=createDemo();
  const ride=gain=>start(scene,{ground:{model:'adaptive',gain},navigation:{model:'ideal'}}).step(3).meters;
  assert.ok(ride(0)>ride(40));
  const enabled=start(scene,{service:{model:'percent',waterPct:20,energyPct:10},navigation:{model:'ideal'}});
  const s=enabled.snapshot().service;
  assert.equal(s.waterReserveL,s.waterCapacityL*.2);
  assert.equal(s.energyReserveKWh,s.energyCapacityKWh*.1);
  assert.equal(s.waterL,s.waterCapacityL);
});

test('伺服限速、测距零偏与法向角偏差作用在指令端，保留几何接触检验',()=>{
  const scene=createDemo(),m=scene.mirrors[0];
  const options={pose:{x:m.x-1.48,y:0,z:0,yaw:0},armMode:'right-low'};
  const driver=extra=>start(scene,{...extra},options,['currentMirror','telescope','armParallel','brushParallel']);
  const slow=driver({telescope:{model:'limited',speedPct:20}}),base=driver({}),biased=driver({
    armParallel:{model:'offset',biasMm:6},brushParallel:{model:'offset',yawDeg:2,tiltDeg:0}});
  const rows=[m];
  assert.ok(slow.step(.5,rows).armExtensionM<base.step(.5,rows).armExtensionM);
  const normal=base.step(9.5,rows),skew=biased.step(10,rows);
  assert.ok(skew.parallelErrorRad>.025);
  assert.ok(Math.abs(skew.armTargetExtensionM-normal.armTargetExtensionM)>.001);
  assert.equal(skew.cleanedAreaM2,0);
});

test('德令哈首段同一路线、天线和星空下的回波对照',{skip:!process.env.HELIO_MULTI_FIELD},()=>{
  const scene=importScene(JSON.parse(readFileSync(process.env.HELIO_MULTI_FIELD)));
  const engine=new Engine(scene),end=scene.road.continueAtM;
  const config=modelDefaults('navigation','multipath');
  for(const opts of [{},{amplitude:0},{maskDeg:20},{antennaZ:4.1},{antennaZ:2.5}]) {
    const errors=[];
    let count=0,reflected=0,occluded=0;
    for(let m=0;m<=end;m+=.25) {
      const p=routePose(scene.route,m),near=engine.near(p.x,p.y);
      const s=observeRtk(p,near.values(),{...config,...opts});
      count++;
      if(s.echoes)reflected++;
      if(s.blocked)occluded++;
      if(s.usable)errors.push(1000*Math.hypot(s.dx,s.dy));
    }
    errors.sort((a,b)=>a-b);
    console.log({opts,count,reflected,occluded,usable:errors.length,
      p95mm:errors[Math.ceil(.95*errors.length)-1],maxMm:errors.at(-1)});
    if(opts.amplitude===0)assert.equal(errors.at(-1),0);
    if(!Object.keys(opts).length)assert.ok(reflected>0 && errors.at(-1)>0);
  }
});
