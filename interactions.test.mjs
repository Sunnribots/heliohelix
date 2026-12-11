import test from 'node:test';
import assert from 'node:assert/strict';
import {CleaningTrial,INTERACTIONS} from './interactions.mjs';
import {createDemo} from './scene.mjs';
import {Engine} from './engine.mjs';

const all=INTERACTIONS.map(s=>s.id);
function advance(trial,engine,n,mask) {
  let state=trial.snapshot();
  for(let i=0;i<n && !state.done;i++){
    const {x,y}=trial.pose;
    state=trial.step(.1,engine.near(x,y).values(),mask);
  }
  return state;
}

for(const format of ['large','small'])test('完整接触、收臂及跨镜交接 · '+format,()=>{
  const scene=createDemo(format), engine=new Engine(scene);
  const trial=new CleaningTrial(scene,all);
  const visited=new Set();
  let sawApproach=false, sawContact=false, last=trial.snapshot(), retracting=false;
  for(let i=0;i<5000 && !last.done;i++) {
    const state=advance(trial,engine,1);
    if(state.targetId)visited.add(state.targetId);
    if(state.phase==='中闭环靠镜')sawApproach=true;
    if(state.gapM<0 && state.parallelErrorRad!==null && state.parallelErrorRad<.03)sawContact=true;
    if(state.phase==='收回清洗臂'){
      retracting=true;
      assert.deepEqual([state.pose.x,state.pose.y],[last.pose.x,last.pose.y]);
      assert.ok(state.armExtensionM<=last.armExtensionM);
    }
    assert.ok(state.cleanedAreaM2>=last.cleanedAreaM2-1e-10);
    assert.ok(state.armExtensionM<=scene.vehicle.arm.strokeM+1e-10);
    last=state;
  }
  assert.equal(last.phase,'本段镜面已洗完',JSON.stringify(last));
  assert.equal(last.armMode,'stowed');
  assert.ok(sawApproach && sawContact && retracting);
  assert.deepEqual([...visited].sort(),scene.mirrors.map(m=>m.id).sort());
  assert.equal(last.completedIds.length,scene.mirrors.length);
  assert.ok(Math.abs(last.cleanedAreaM2-scene.mirrors.reduce((sum,m)=>sum+m.width*m.height,0))<1e-8);
  assert.equal(trial.surfaces.size,0);
  assert.ok(last.swaths.every(s=>s.u0===0 && s.u1===1 && s.v0===0 && s.v1===1));
});

test('未选模块不读取领域、不写状态；缺少输入的模块显式等待',()=>{
  const scene=createDemo(), empty=new CleaningTrial(scene,[]), unavailable={
    [Symbol.iterator](){throw Error('不应查询镜面');}
  };
  assert.deepEqual(empty.step(.2,unavailable),empty.snapshot());
  const trial=new CleaningTrial(scene,['brushParallel']);
  const result=trial.step(.3,unavailable);
  assert.deepEqual(result.counts,{brushParallel:3});assert.ok(result.waiting.length);
  assert.equal(result.armMode,'stowed');assert.equal(result.cleanedAreaM2,0);
  assert.throws(()=>new CleaningTrial(scene,['unknown']),/未知交互/);
});

test('当前镜面感知单独启用可报告镜号，已展开的滚刷不会自行清洗',()=>{
  const scene=createDemo(), engine=new Engine(scene);
  const m=scene.mirrors[0], pose={x:m.x-1.48,y:0,z:0,yaw:0};
  const trial=new CleaningTrial(scene,['currentMirror'],{pose,armMode:'right-low'});
  const s=advance(trial,engine,3);
  assert.equal(s.observedId,m.id);
  assert.deepEqual(s.counts,{currentMirror:3});assert.equal(s.cleanedAreaM2,0);
  assert.equal(s.armControl,null);
  assert.equal(advance(trial,engine,1,0).observedId,null);
});

test('伸缩到机械端点但未建立预靠间隙时不能进入贴镜',()=>{
  const scene=createDemo(), engine=new Engine(scene), m=scene.mirrors[0];
  const ids=['currentMirror','telescope','armParallel','brushParallel'];
  for(const [sideDistance,expectedExtension] of [[2.8,0],[7.5,scene.vehicle.arm.strokeM]]) {
    const pose={x:m.x-1.48,y:m.y+sideDistance,z:0,yaw:0};
    const trial=new CleaningTrial(scene,ids,{pose,armMode:'right-low'});
    const state=advance(trial,engine,240);
    assert.equal(state.observedId,m.id);
    assert.equal(state.armExtensionM,expectedExtension);
    assert.ok(Math.abs(state.gapM-scene.vehicle.arm.servo.approachGapM)>.05);
    assert.ok(state.waiting.some(reason=>reason.includes('预靠间隙')));
    assert.equal(trial.standoffReached,false);
    assert.equal(trial.contactReady,false);
    assert.equal(state.cleanedAreaM2,0);
  }
});

test('定位往前推进但关闭所有传感器时不能生成靠镜目标或清洗面积',()=>{
  const scene=createDemo(), engine=new Engine(scene), trial=new CleaningTrial(scene,all);
  const state=advance(trial,engine,60,0);
  assert.ok(state.meters>2);
  assert.equal(state.targetId,null);assert.equal(state.observedId,null);assert.equal(state.cleanedAreaM2,0);
});

test('观察到后段镜面时继续循迹，跨入它的作业段才开始靠镜',()=>{
  const scene=createDemo('large',[
    {id:'entry',fromM:0,mirrorSide:'left'},
    {id:'wash',fromM:1,mirrorSide:'right'}
  ]);
  const m=scene.mirrors[0];
  assert.equal(m.workSection,'wash');
  scene.mirrors=[m];
  const engine=new Engine(scene), observer=new CleaningTrial(scene,['currentMirror']);
  assert.equal(advance(observer,engine,1).observedId,m.id,'传感器应在进入作业段前观察到此镜面');
  const trial=new CleaningTrial(scene,all);
  let state=trial.snapshot();
  for(let i=0;i<100 && !state.targetId;i++) {
    const prior=state.meters;
    state=advance(trial,engine,1);
    if(prior<1)assert.equal(state.targetId,null,'未跨入指定作业段就抢洗下一段镜面');
  }
  assert.ok(state.meters>=1);
  assert.equal(state.targetId,m.id);
  const unlabelled={...m}; delete unlabelled.workSection;
  const fallback=new CleaningTrial(scene,all);
  assert.equal(fallback.step(.1,[unlabelled]).targetId,m.id,'无逐镜段号时应保留几何靠镜');
});

test('双弓遇到非本段镜面也停车，屏蔽触碰侧后可以继续',()=>{
  const scene=createDemo('large',[{id:'here',fromM:0,mirrorSide:'right'},{id:'later',fromM:80,mirrorSide:'left'}]);
  const m={...scene.mirrors[0],x:0,y:1.41,z:1.8,azimuth:Math.PI,tilt:Math.PI/2,width:1,height:1,workSection:'later'};
  const trial=new CleaningTrial(scene,['bow','navigation','nextMirror'],{pose:{x:-4.42,y:0,z:0,yaw:0}});
  const before={...trial.pose}, s=trial.step(.1,[m]);
  assert.match(s.bowHit,/左/);assert.deepEqual(s.pose,before);
  const index=scene.sensors.findIndex(s=>s.id==='left');
  const resumed=trial.step(.1,[m],((1<<scene.sensors.length)-1)&~(1<<index));
  assert.equal(resumed.bowHit,null);assert.notEqual(resumed.pose.x,before.x);
});

test('弓杆上端按实车模型外廓检测，控制步跨过镜面前停车',()=>{
  const scene=createDemo(), trial=new CleaningTrial(scene,['bow','navigation']);
  const old={...trial.pose};
  const m={...scene.mirrors[0],id:'upper-edge',x:old.x+4.41,y:old.y+1.51,z:3.96,
    width:.25,height:.06,azimuth:Math.PI,tilt:Math.PI/2};
  trial.speed=1.8;
  const s=trial.step(.1,[m]);
  assert.match(s.bowHit,/左/);assert.deepEqual(s.pose,old);
});

test('未知地面保留未知值，超过50米和背向镜面不可观测',()=>{
  const scene={...createDemo(),terrain:null}, trial=new CleaningTrial(scene,['currentMirror','ground']);
  const m=scene.mirrors[0], p=trial.pose;
  const far={...m,x:p.x+50.01,y:p.y,z:p.z+2};
  const back={...m,azimuth:m.azimuth+Math.PI};
  const s=trial.step(.1,[far,back]);
  assert.equal(s.observedId,null);assert.equal(s.groundRoughnessM,null);
  assert.ok(s.waiting.some(w=>w.includes('地形')));
});

test('刷头转动跟踪车镜航向差，依真实平面法向放行接触',()=>{
  const scene=createDemo(), engine=new Engine(scene), m=scene.mirrors[0];
  const pose={x:m.x-1.48,y:0,z:0,yaw:.22};
  const enabled=['currentMirror','telescope','armParallel'];
  const fixed=advance(new CleaningTrial(scene,enabled,{pose}),engine,220);
  const servo=advance(new CleaningTrial(scene,[...enabled,'brushParallel'],{pose}),engine,220);
  assert.equal(fixed.observedId,m.id);assert.equal(servo.observedId,m.id);
  assert.ok(fixed.parallelErrorRad>.15);assert.equal(fixed.cleanedAreaM2,0);
  assert.ok(servo.parallelErrorRad<.01);assert.ok(Math.abs(servo.armControl.headYaw)>.16);
});

test('受限转弯与缺少通行宽度的导入场景不会执行未经核实的靠镜机动',()=>{
  const scene=createDemo(), engine=new Engine(scene);
  const noTurn={...scene,vehicle:{...scene.vehicle,drive:{...scene.vehicle.drive,minTurnRadiusM:10000}}};
  const pose={...scene.route[0],y:-.9};
  const a=advance(new CleaningTrial(noTurn,['nextMirror'],{pose}),engine,1);
  assert.equal(a.targetId,null);assert.ok(a.waiting.some(s=>s.includes('转弯')));
  const imported={...scene,provenance:{kind:'sossim'},road:{}};
  const b=advance(new CleaningTrial(imported,['nextMirror']),engine,1);
  assert.equal(b.targetId,null);assert.ok(b.waiting.some(s=>s.includes('宽度')));
});

test('brush settles after inertial deployment and creep before a moving cleaning pass',()=>{
  const scene=createDemo(),engine=new Engine(scene);
  const trial=new CleaningTrial(scene,all), g=scene.vehicle.arm.servo;
  let prev=trial.snapshot(),slewing=false,lagged=false,creeping=false,stable=false,firstPaint=null;
  for(let step=0;step<1200 && !firstPaint;step++) {
    const s=advance(trial,engine,1);
    assert.ok(Math.abs(s.armExtensionVelocityMps-prev.armExtensionVelocityMps)<=.1*g.maxSlideForceN/g.slideMassKg+.0031);
    if(s.armDeployment>0 && s.armDeployment<1) {
      slewing=true;assert.equal(s.cleanedAreaM2,0);assert.equal(s.armExtensionM,0);
    }
    if(s.armTargetExtensionM-s.armExtensionM>.12)lagged=true;
    if(s.armMotionPhase==='低速贴镜')creeping=true;
    if(s.contactHeldS>0 && s.contactHeldS<g.contactHoldS){stable=true;assert.equal(s.cleanedAreaM2,0);}
    if(s.cleanedAreaM2>0){firstPaint=s;assert.ok(s.contactHeldS>=g.contactHoldS-1e-9);}
    prev=s;
  }
  assert.ok(firstPaint && slewing && lagged && creeping && stable);
});

test('both working sides are reachable across an explicit change of section',()=>{
  const scene=createDemo('large',[{id:'a',fromM:0,mirrorSide:'right'},{id:'b',fromM:80,mirrorSide:'left'}]);
  const engine=new Engine(scene),trial=new CleaningTrial(scene,all),sides=new Map();
  let s=trial.snapshot();
  for(let i=0;i<7000&&!s.done;i++) {
    s=advance(trial,engine,1);
    if(s.armMotionPhase==='稳定刷洗')sides.set(s.targetId,s.armMode);
  }
  assert.equal(s.completedIds.length,8);
  for(const m of scene.mirrors)assert.equal(sides.get(m.id),m.workSection==='a'?'right-low':'left-low');
});
