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
const lidar=modelDefaults('nextMirror','lidar'),radar=modelDefaults('nextMirror','mmwave');

function read(settings,m=mirror) {
  const fields=new MirrorObservation([sensor]);
  const visible=fields.sense(pose,[m],1);
  return observeCorners(pose,visible,[m],fields,1,settings)[0];
}

test('历史角点配置沿用洁净默认值，玻璃、胶带、反射器工况独立校验',()=>{
  const resolve=nextMirror=>resolveModels({nextMirror}).nextMirror;
  for(const model of ['lidar','mmwave']) {
    const cfg=resolve({model});
    assert.equal(cfg.mirrorCleanPct,100);
    assert.equal(model==='lidar'?cfg.tapeClearPct:cfg.reflectorLossDb,model==='lidar'?100:0);
    assert.equal(resolve({model,mirrorCleanPct:76.5}).mirrorCleanPct,76.5);
    for(const mirrorCleanPct of [-1,100.1,null,NaN])assert.throws(()=>resolve({model,mirrorCleanPct}));
    const {mirrorCleanPct,tapeClearPct,reflectorLossDb,...legacy}=cfg;
    assert.deepEqual(read(legacy),read(cfg));
  }
  for(const tapeClearPct of [-.1,101,0.05])assert.throws(()=>resolve({...lidar,tapeClearPct}));
  for(const reflectorLossDb of [-1,61,Infinity])assert.throws(()=>resolve({...radar,reflectorLossDb}));
  assert.throws(()=>resolve({...lidar,reflectorLossDb:2}));
  assert.throws(()=>resolve({...radar,tapeClearPct:85}));
});

test('只改镜面洁净度不会暗中改变投影几何、回波或目标解算',()=>{
  for(const cfg of [lidar,radar]) {
    const clean=read(cfg);
    assert.equal(clean.corners,4);
    for(const mirrorCleanPct of [90,60,30,0]) {
      const dirty={...cfg,mirrorCleanPct};
      assert.deepEqual(markers(mirror,dirty),markers(mirror,cfg));
      assert.deepEqual(read(dirty),clean);
    }
  }
});

test('激光正背侧胶带按有效面积折减预计采样点，安装尺寸与测距零偏不变',()=>{
  for(const m of [mirror,{...mirror,azimuth:0},{...mirror,azimuth:Math.PI/2}]) {
    const clean=read(lidar,m),half=read({...lidar,tapeClearPct:50},m);
    assert.ok(clean.echoes>0);
    assert.equal(half.echoes,clean.echoes);
    for(const [i,r] of half.returns.entries()) {
      assert.equal(r.strength,clean.returns[i].strength/2);
      assert.equal(r.rangeM,clean.returns[i].rangeM);
    }
    assert.equal(read({...lidar,tapeClearPct:0},m).estimate,null);
  }
  assert.deepEqual(markers(mirror,{...lidar,tapeClearPct:0}),markers(mirror,lidar));
});

test('毫米波附加损耗按回波功率比进入检出门限，减弱至门限以下不再选镜',()=>{
  const clean=read(radar),loss=read({...radar,reflectorLossDb:10});
  assert.equal(loss.corners,4);
  for(const [i,r] of loss.returns.entries()) {
    assert.ok(Math.abs(r.strength-clean.returns[i].strength/10)<1e-10);
    assert.equal(r.rangeM,clean.returns[i].rangeM);
  }
  assert.equal(read({...radar,reflectorLossDb:12}).estimate,null);
  const scene=createDemo(),first=scene.mirrors[0];
  const select=nextMirror=>new CleaningTrial({...scene,models:{nextMirror}},['nextMirror']).step(.1,[first]).targetId;
  for(const cfg of [radar,lidar])assert.equal(select({...cfg,mirrorCleanPct:20}),first.id);
  assert.equal(select({...lidar,tapeClearPct:0}),null);
  assert.equal(select({...radar,reflectorLossDb:60}),null);
});

test('固定姿态对照统一窗口分母，无锁定时不虚构提前量',async()=>{
  const {referenceComparison}=await import('./soiling-reference.mjs');
  const scene=createDemo();
  const cases=[{model:'lidar'},{model:'lidar',mirrorCleanPct:40},{model:'lidar',tapeClearPct:0},
    {model:'mmwave'},{model:'mmwave',reflectorLossDb:60}];
  const [full,dust,off,mm,loss]=referenceComparison(scene,cases);
  assert.deepEqual({...full,mirrorCleanPct:40},dust);
  for(const r of [full,mm]) {
    assert.ok(r.stable>0 && r.medianLeadM>0 && r.medianLeadM>=r.p10LeadM);
    assert.equal(r.windowFrames,full.windowFrames);
    assert.ok(r.validPct>0 && r.validPct<=100);
  }
  for(const r of [off,loss]) {
    assert.equal(r.windowFrames,full.windowFrames);
    assert.equal(r.stable,0);assert.equal(r.validFrames,0);
    assert.equal(r.medianLeadM,null);
    assert.equal(r.p10LeadM,null);
  }
});

test('角标全失效的闭环试验保留全部任务作为分母，不将无跟踪统计为满分',async()=>{
  const {driveTrial}=await import('./soiling-study.mjs');
  const scene=createDemo(),r=driveTrial(scene,{model:'lidar',tapeClearPct:0});
  assert.equal(r.total,scene.mirrors.length);
  assert.equal(r.finished,true);
  assert.equal(r.locked,0);assert.equal(r.arrived,0);
  assert.equal(r.washed,0);assert.equal(r.contact,0);
  assert.equal(r.trackedPct,null);
});
