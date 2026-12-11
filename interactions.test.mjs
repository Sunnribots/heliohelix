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

test('定位往前推进但关闭所有传感器时不能生成靠镜目标或清洗面积',()=>{
  const scene=createDemo(), engine=new Engine(scene), trial=new CleaningTrial(scene,all);
  const state=advance(trial,engine,60,0);
  assert.ok(state.meters>2);
  assert.equal(state.targetId,null);assert.equal(state.observedId,null);assert.equal(state.cleanedAreaM2,0);
});

test('双弓有限面碰镜时停车，屏蔽触碰侧后可以继续',()=>{
  const scene=createDemo(), m={...scene.mirrors[0],x:0,y:1.41,z:1.8,azimuth:Math.PI,tilt:Math.PI/2,width:1,height:1};
  const trial=new CleaningTrial(scene,['bow','navigation'],{pose:{x:-4.42,y:0,z:0,yaw:0}});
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
  const fixed=advance(new CleaningTrial(scene,enabled,{pose}),engine,40);
  const servo=advance(new CleaningTrial(scene,[...enabled,'brushParallel'],{pose}),engine,40);
  assert.equal(fixed.observedId,m.id);assert.equal(servo.observedId,m.id);
  assert.ok(fixed.parallelErrorRad>.15);assert.equal(fixed.cleanedAreaM2,0);
  assert.ok(servo.parallelErrorRad<.01);assert.ok(Math.abs(servo.armControl.headYaw)>.16);
});

test('受限转弯与缺少通行宽度的导入场景不会执行未经核实的靠镜机动',()=>{
  const scene=createDemo(), engine=new Engine(scene);
  const noTurn={...scene,vehicle:{...scene.vehicle,drive:{...scene.vehicle.drive,minTurnRadiusM:10000}}};
  const a=advance(new CleaningTrial(noTurn,['nextMirror']),engine,1);
  assert.equal(a.targetId,null);assert.ok(a.waiting.some(s=>s.includes('转弯')));
  const imported={...scene,provenance:{kind:'sossim'},road:{}};
  const b=advance(new CleaningTrial(imported,['nextMirror']),engine,1);
  assert.equal(b.targetId,null);assert.ok(b.waiting.some(s=>s.includes('宽度')));
});
