import test from 'node:test';
import assert from 'node:assert/strict';
import {Engine,MirrorObservation,cellCenter,pointCellKey} from './engine.mjs';
import {observeCorners,markerCells} from './corner-echo.mjs';
import {modelDefaults} from './models.mjs';
import {SignalSampler} from './signal-sampler.mjs';

const pose={x:0,y:0,z:0,yaw:0};
const front={id:'F',x:0,y:0,z:2.55,yaw:0,pitch:0,hfov:Math.PI/2,vfov:Math.PI/2,range:30};
const mirror={id:'M',x:10,y:0,z:2.55,width:5.8,height:3.5,azimuth:Math.PI,tilt:Math.PI/2};
const lidar=modelDefaults('nextMirror','lidar'),radar=modelDefaults('nextMirror','mmwave');
const close=(a,b)=>assert.ok(Math.abs(a-b)<1e-9,a+' vs '+b);

function sample(settings,near=[mirror],sensors=[front],mask=(1<<sensors.length)-1) {
  const observer=new MirrorObservation(sensors),visible=observer.sense(pose,near,mask);
  const rows=observeCorners(pose,visible,near,observer,mask,settings);
  return {rows,frame:new SignalSampler(sensors,settings).sample(pose,near,rows,mask)};
}

test('传感器按车辆姿态进入与引擎一致的 0.5 m 叶格，停用角标时保留安装点',()=>{
  const s={...front,x:2,y:1},vehicle={...pose,x:-3.1,y:.1,yaw:Math.PI/2};
  const engine=new Engine({mirrors:[],sensors:[s]});
  engine.step(vehicle);
  for(const settings of [undefined,{model:'instant'},{model:'confirmed'}]) {
    const data=new SignalSampler([s],settings).sample(vehicle,[mirror],null);
    assert.equal(data.sensorCells,1);
    const key=data.sensors[0].sensorKey;
    assert.equal(key,engine.query(-4.1,2.1,2.55).key);
    assert.deepEqual(cellCenter(key),{x:-4.25,y:2.25,z:2.75});
    assert.equal(pointCellKey(cellCenter(key)),key);
    assert.equal(data.markerCells,0);
    assert.equal(data.rawPoints,null);
    assert.equal(data.sensors[0].usedPoints,null);
    assert.equal(data.clarityPct,null);
  }
});

test('标记按真实尺寸跨格，正背侧及全向分开，命中格与测距偏移无关',()=>{
  const cfg={...lidar,frontMm:500,backMm:0,sideMm:0,rangeBiasMm:100};
  const marks=markerCells(mirror,cfg);
  assert.equal(marks.length,4);
  assert.ok(marks.every(m=>m.keys.length>1 && m.keys.includes(m.centerKey)));
  const {rows,frame}=sample(cfg);
  assert.equal(frame.markerCells,frame.frontCells);
  assert.equal(frame.backCells+frame.sideCells+frame.omniCells,0);
  assert.equal(frame.hitCells,4);
  assert.deepEqual(new Set(frame.hitKeys),new Set(marks.map(m=>m.centerKey)));
  assert.ok(rows[0].returns.every(r=>!frame.hitKeys.includes(pointCellKey(r.point))));
  const all=sample(lidar).frame;
  assert.ok(all.frontCells>0 && all.frontCells<frame.frontCells && all.backCells>0 && all.sideCells>0);
  const omni=sample(radar).frame;
  assert.equal(omni.markerCells,omni.omniCells);
  assert.equal(omni.frontCells+omni.backCells+omni.sideCells,0);
  assert.ok(omni.hitCells>0 && omni.hitKeys.every(k=>omni.markerKeys.includes(k)));
});

test('50 m 内按镜心加载、去重并复用，越界卸载不改变历史帧，背景镜不贴标',()=>{
  const sampler=new SignalSampler([front],lidar);
  const edge={...mirror,x:30,y:40},outside={...edge,y:40.001,get width(){throw Error('读取远镜');}};
  const initial=sampler.sample(pose,[edge]);
  assert.ok(initial.markerCells>0);
  const same=sampler.sample(pose,[{...edge},{...mirror,id:'BG',background:true}]);
  assert.equal(same.markerKeys,initial.markerKeys);
  const duplicate=sampler.sample(pose,[edge,{...edge,id:'B'}]);
  assert.equal(duplicate.markerCells,initial.markerCells);
  const tilted=sampler.sample(pose,[{...edge,tilt:.3}]);
  assert.notDeepEqual(tilted.markerKeys,initial.markerKeys);
  const empty=sampler.sample(pose,[outside]);
  assert.equal(empty.markerCells,0);
  assert.equal(sampler.registered.size,0);
  assert.ok(initial.markerKeys.length>0);
});

test('多传感器融合按角点去重，未达确认数时有信号但未解算，无回波质量为空',()=>{
  const receivers=[front,{...front,id:'B'}],near=[{...mirror,azimuth:Math.PI/2,tilt:1.2}];
  const edges={...lidar,frontMm:0,backMm:0};
  const {frame}=sample(edges,near,receivers);
  assert.equal(frame.sensors.length,2);
  assert.equal(frame.sensorCells,1);
  assert.equal(frame.rawPoints,4);
  assert.equal(frame.distinctPoints,2);
  assert.equal(frame.usedPoints,2);
  assert.equal(frame.hitCells,2);
  assert.ok(frame.sensors.every(s=>s.rawPoints===2 && s.usedPoints===2 && s.hitCells===2));
  const rejected=sample({...edges,minCorners:3},near,receivers,2).frame;
  assert.equal(rejected.sensors[0].id,'B');
  assert.equal(rejected.rawPoints,2);
  assert.equal(rejected.usedPoints,0);
  assert.equal(rejected.clarityPct,0);
  const off=sample(edges,near,receivers,0).frame;
  assert.ok(off.markerCells>0);
  assert.equal(off.sensorCells+off.rawPoints+off.hitCells,0);
  assert.equal(off.clarityPct,null);
  assert.equal(off.marginDb,null);
});

test('两种模型均按检出门限比统计平均裕量和清晰度，背景遮挡时不沿用上帧信号',()=>{
  for(const cfg of [lidar,radar]) {
    const {frame,rows}=sample(cfg);
    const ratios=rows[0].returns.map(r=>r.strength);
    const mean=f=>ratios.reduce((sum,r)=>sum+f(r),0)/ratios.length;
    assert.equal(frame.usedPoints,4);
    close(frame.strengthRatio,mean(r=>r));
    close(frame.marginDb,mean(r=>10*Math.log10(r)));
    close(frame.clarityPct,mean(r=>100*r/(1+r)));
    const sampler=new SignalSampler([front],cfg);
    sampler.sample(pose,[mirror],rows);
    const near=[mirror,{...mirror,id:'BG',x:5,background:true}];
    const blocked=sampler.sample(pose,near,sample(cfg,near).rows);
    assert.equal(blocked.rawPoints,0);
    assert.equal(blocked.strengthRatio,null);
    assert.equal(blocked.clarityPct,null);
  }
});
