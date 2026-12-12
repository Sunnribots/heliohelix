import test from 'node:test';
import assert from 'node:assert/strict';
import {modelDefaults,resolveModels} from './models.mjs';
import {MirrorObservation} from './engine.mjs';
import {markers,observeCorners} from './corner-echo.mjs';
import {CleaningTrial} from './interactions.mjs';
import {createDemo} from './scene.mjs';

const pose={x:0,y:0,z:0,yaw:0};
const sensor={id:'front',x:0,y:0,z:2.55,yaw:0,pitch:0,hfov:Math.PI/2,vfov:Math.PI/2,range:30};
const mirror={id:'M',x:10,y:0,z:2.55,width:5.8,height:3.5,azimuth:Math.PI,tilt:Math.PI/2};
const side={...mirror,azimuth:Math.PI/2};
const lidar=modelDefaults('nextMirror','lidar'),radar=modelDefaults('nextMirror','mmwave');
const close=(a,b)=>assert.ok(Math.abs(a-b)<.001,a+' vs '+b);

function observe(cfg,near=[mirror],sensors=[sensor],mask=(1<<sensors.length)-1) {
  const fields=new MirrorObservation(sensors);
  const visible=fields.sense(pose,near,mask);
  return observeCorners(pose,visible,near,fields,mask,cfg);
}

test('四个安装角共十二块胶带，正背相反，左右侧贴垂直于镜面法线',()=>{
  const tape=markers(mirror,lidar);
  assert.equal(tape.length,12);
  for(let i=0;i<4;i++) {
    const [front,back,edge]=tape.filter(x=>x.corner===i);
    assert.equal(front.normal.z,1);
    assert.equal(back.normal.z,-1);
    assert.equal(edge.normal.z,0);
    assert.equal(edge.normal.x,Math.sign(edge.x));
    assert.equal(Math.sign(edge.x),Math.sign(front.x));
    assert.equal(Math.sign(edge.y),Math.sign(front.y));
    assert.ok(edge.depth<=.1);
  }
  assert.equal(markers(mirror,{...lidar,sideWidthMm:0}).length,8);
  assert.equal(markers(mirror,{...lidar,frontMm:0,backMm:0}).length,4);
  assert.deepEqual(markers({...mirror,background:true},lidar),[]);
  assert.deepEqual(markers(mirror,{model:'instant'}),[]);
  assert.throws(()=>resolveModels({nextMirror:{...lidar,sideWidthMm:101}}));
  assert.throws(()=>resolveModels({nextMirror:{...radar,minCorners:5}}));
});

test('激光贴片按入射面、角采样间隔和尺寸检出，背面可测，近侧两角可提前定位',()=>{
  const [front]=observe(lidar);
  assert.equal(front.front,4);
  assert.equal(front.back+front.side,0);
  close(front.lateralM,10);
  const [back]=observe(lidar,[{...mirror,azimuth:0}]);
  assert.equal(back.back,4);
  assert.equal(back.front+back.side,0);
  close(back.lateralM,-10);
  assert.equal(observe({...lidar,frontMm:5})[0].estimate,null);
  assert.equal(observe({...lidar,resolutionDeg:2})[0].estimate,null);
  const approaching={...side,x:14,y:-4.5,tilt:1.2};
  const edges={...lidar,frontMm:0,backMm:0};
  const [result]=observe(edges,[approaching]);
  assert.equal(result.side,2);
  assert.equal(result.corners,2);
  assert.ok(Math.abs(result.lateralM-4.5)<.01);
  assert.ok(Math.abs(result.estimate.x-14)<.01);
  assert.equal(observe({...edges,sideMm:10},[approaching])[0].estimate,null);
  assert.equal(observe({...edges,sideWidthMm:1},[approaching])[0].estimate,null);
});

test('毫米波全向组合可从正前和侧面检出，镜框挡住远侧，外径和参考距离决定门限',()=>{
  const corners=markers(mirror,radar);
  assert.equal(corners.length,4);
  assert.ok(corners.every(p=>p.face==='omni' && !p.normal));
  const [direct]=observe(radar);
  assert.equal(direct.omni,4);
  close(direct.lateralM,10);
  const [parallel]=observe(radar,[side]);
  assert.equal(parallel.omni,2);
  assert.equal(parallel.estimate,null,'同侧两个共竖线角标无法解算方位');
  assert.equal(observe({...radar,diameterMm:30},[side])[0].estimate,null);
  assert.equal(observe({...radar,referenceRangeM:5},[side])[0].estimate,null);
});

test('两种回波都遵守已启用视锥、实际标记量程、50 m 窗口和背景遮挡',()=>{
  const near=[mirror,{...mirror,id:'BG',x:5,background:true}];
  const short={...sensor,range:10.1}; // The centre fits but the corners do not.
  const narrow={...sensor,hfov:.02,vfov:.02};
  for(const cfg of [lidar,radar]) {
    assert.deepEqual(observe(cfg,[mirror],[sensor],0),[]);
    assert.equal(observe(cfg,near)[0].echoes,0);
    assert.equal(observe(cfg,near).length,1);
    assert.equal(observe(cfg,[mirror],[short])[0].echoes,0);
    assert.equal(observe(cfg,[mirror],[narrow])[0].echoes,0);
    assert.deepEqual(observe(cfg,[{...mirror,x:50.001}],[{...sensor,x:45}]),[]);
    const [biased]=observe({...cfg,rangeBiasMm:50});
    close(biased.rangeM,observe(cfg)[0].rangeM+.05);
    assert.ok(biased.lateralM>10.04 && biased.lateralM<10.05);
  }
});

test('多个传感器重复看到同一对角标，独立角点计数仍为二',()=>{
  const receivers=[sensor,{...sensor,id:'overlap'}];
  const edges={...lidar,frontMm:0,backMm:0,minCorners:3};
  const [result]=observe(edges,[side],receivers);
  assert.equal(result.echoes,4);
  assert.equal(result.corners,2);
  assert.equal(result.estimate,null);
  const [only]=observe(edges,[side],receivers,2);
  assert.equal(only.echoes,2);
  assert.ok(only.returns.every(r=>r.sensorId==='overlap'));
});

test('厂内实装视锥的回波决定靠镜目标，角标全部失效时不退回单帧识别',()=>{
  const scene=createDemo(),first=scene.mirrors[0];
  const target=nextMirror=>new CleaningTrial({...scene,models:{nextMirror}},['nextMirror'])
    .step(.1,[first]).targetId;
  assert.equal(target(lidar),first.id);
  assert.equal(target(radar),first.id);
  assert.equal(target({...lidar,frontMm:0,backMm:0,sideMm:0}),null);
  assert.equal(target({...radar,referenceRangeM:.1}),null);
});

test('侧面先定位再靠镜，实际横距随量测零偏变化，非角点模式不计算角点',()=>{
  const scene=createDemo(),first=scene.mirrors[0];
  const sample=nextMirror=>{
    const trial=new CleaningTrial({...scene,models:{nextMirror}},['navigation','nextMirror']);
    const s=trial.step(.1,[first]);
    assert.equal(s.targetId,first.id);
    return {s,plan:trial.plan};
  };
  const clean=sample(lidar),biased=sample({...lidar,rangeBiasMm:50});
  assert.ok(clean.s.cornerLock.aheadM>5);
  assert.ok(clean.s.cornerEcho.returns.length>0);
  assert.ok(Math.abs(biased.plan.initialLateral-clean.plan.initialLateral)>.005);
  assert.ok(Math.hypot(biased.s.pose.x-scene.route[0].x,biased.s.pose.y-scene.route[0].y)<.02);
  assert.equal(sample({model:'instant'}).s.cornerEcho,null);
  assert.equal(new CleaningTrial({...scene,models:{nextMirror:lidar}},['navigation'])
    .step(.1,[first]).cornerEcho,null);
});
