import test from 'node:test';
import assert from 'node:assert/strict';
import {createDemo,importScene} from './scene.mjs';
import {CleaningTrial} from './interactions.mjs';
import {resolveLighting,resolveModels} from './models.mjs';
import {receiveMirrors,fitSurface} from './sensor-frame.mjs';
import {SignalHistory} from './signal-history.mjs';

const ids=['nextMirror','currentMirror','telescope','armParallel','brushParallel'];
function fixture() {
  const scene=createDemo();
  scene.mirrors=scene.mirrors.slice(0,1);
  return scene;
}
function advance(trial,ready,limit=700) {
  let s=trial.snapshot();
  for(let i=0;i<limit && !ready(s);i++)s=trial.step(.1,trial.scene.mirrors);
  assert.ok(ready(s),s.phase+' / '+s.armMotionPhase);
  return s;
}

test('默认全部由观测控制，理想对照只随显式选择启用，昼夜配置随场景校验',()=>{
  const modes=resolveModels();
  assert.deepEqual(['navigation','nextMirror','currentMirror','armParallel','brushParallel'].map(id=>modes[id].model),
    ['multipath','lidar','gated','offset','offset']);
  assert.equal(resolveModels({navigation:{model:'ideal'}}).navigation.model,'ideal');
  const night=importScene({template:'factory',lighting:{period:'night',lampKW:.5}});
  assert.equal(night.lighting.period,'night');
  assert.equal(resolveLighting().period,'day');
  for(const bad of [{period:'other'},{dayLossDb:-1},{lampKW:Infinity}])
    assert.throws(()=>importScene({...night,lighting:bad}));
  const day=new CleaningTrial({...night,lighting:resolveLighting()},['navigation','service']);
  const dark=new CleaningTrial(night,['navigation','service']);
  const b=day.service.budget;
  assert.ok(Math.abs(dark.service.budget.energyKWh-b.energyKWh-b.seconds*.5/3600)<1e-9);
  day.step(1,[]);dark.step(1,[]);
  assert.ok(Math.abs(day.service.energyKWh-dark.service.energyKWh-.5/3600)<1e-9);
});

test('受控光照改变激光检出裕量，同位置的毫米波不因光照改变',()=>{
  const scene=fixture();
  function read(period,model,dayLossDb=1.5) {
    const t=new CleaningTrial({...scene,lighting:{period,dayLossDb},models:{nextMirror:{model}}},ids);
    return t.step(.1,scene.mirrors).cornerEcho;
  }
  const day=read('day','lidar'),night=read('night','lidar');
  const a=day.returns[0],b=night.returns.find(p=>p.corner===a.corner && p.face===a.face && p.sensorId===a.sensorId);
  assert.ok(Math.abs(10*Math.log10(b.strength/a.strength)-1.5)<1e-8);
  assert.equal(read('day','lidar',60).estimate,null);
  assert.deepEqual(read('day','mmwave'),read('night','mmwave'));
});

test('靠镜中断开感知即停车，遮掉侧测距时即使角标有回波也不能沿镜作业，恢复后须重新建立接触',()=>{
  const scene=fixture(),signals=new SignalHistory(scene.sensors,resolveModels().nextMirror,ids);
  const trial=new CleaningTrial(scene,ids,{signals});
  const first=trial.step(.1,scene.mirrors);
  assert.ok(first.targetId);
  const stop=trial.step(.1,scene.mirrors,0);
  assert.equal(stop.targetId,first.targetId);assert.deepEqual(stop.pose,first.pose);
  assert.ok(first.measuredStandoffM>0 && first.entryStandoffM>0);
  assert.equal(stop.measuredStandoffM,null,'无本帧回波时不可显示旧车镜横距');
  assert.equal(stop.observedId,null);assert.equal(stop.cornerEcho,null);
  const contact=advance(trial,s=>s.cleanedAreaM2>0 && s.cleanedAreaM2<5);
  assert.equal(contact.workSensorId,'right-work');assert.ok(contact.workSamples>=3);
  const mask=31 & ~(1<<scene.sensors.findIndex(s=>s.id==='right-work'));
  const lost=trial.step(.1,scene.mirrors,mask);
  assert.equal(lost.measuredStandoffM,null);
  assert.equal(lost.observedId,null);assert.equal(lost.contactHeldS,0);assert.equal(lost.measuredGapM,null);
  assert.equal(signals.samples.at(-1).currentPermit,false);
  assert.deepEqual(lost.pose,contact.pose);assert.equal(lost.cleanedAreaM2,contact.cleanedAreaM2);
  assert.equal(trial.step(.5,scene.mirrors,mask).estimatedAreaM2,contact.estimatedAreaM2);
  const recover=trial.step(.1,scene.mirrors);
  assert.equal(recover.cleanedAreaM2,contact.cleanedAreaM2);
  assert.equal(signals.samples.at(-1).currentPermit,true);
  assert.equal(advance(trial,s=>s.done).completedIds.length,1);
});

test('作业头缺失和退化点集不能退回真值，镜道上存在目标也不得放臂',()=>{
  const scene=fixture();
  const points=[{x:1,y:0,z:0},{x:1,y:0,z:1},{x:1,y:0,z:2}];
  assert.equal(fitSurface(points,{x:0,y:0,z:0},scene.mirrors[0]),null);
  scene.sensors=scene.sensors.filter(s=>s.id!=='right-work');
  const t=new CleaningTrial(scene,ids);
  for(let i=0;i<220;i++)t.step(.1,scene.mirrors);
  const s=t.snapshot();
  assert.ok(s.targetId);assert.equal(s.observedId,null);assert.equal(s.armDeployment,0);assert.equal(s.cleanedAreaM2,0);
});

test('固定角标、测距和接触力输入，改变仿真实体位置只能影响独立验收，不能改变驾驶、伺服或判完指令',()=>{
  const scene=fixture(),source=scene.mirrors;
  const trial=new CleaningTrial(scene,ids);
  const displaced=source.map(m=>({...m,y:m.y-.3,azimuth:m.azimuth+.01}));
  const other=new CleaningTrial({...scene,mirrors:displaced},ids,{forceReceiver:()=>trial.forceN,receiver:args=>receiveMirrors({...args,near:source})});
  let a,b;
  for(let i=0;i<700 && !trial.done;i++){
    a=trial.step(.1,source);b=other.step(.1,displaced);
    for(const key of ['pose','armMode','armControl','armTargetExtensionM','measuredStandoffM','entryStandoffM','measuredGapM','phase','estimatedIds','estimatedAreaM2'])
      assert.deepEqual(b[key],a[key],key);
  }
  assert.ok(a.done && b.done && a.completedIds.length===1 && b.estimatedIds.length===1);
  assert.equal(b.completedIds.length,0);assert.equal(b.cleanedAreaM2,0);
});

test('已锁定的毫米波目标可用单角回波短距跟踪，不能凭单角建锁、越过限程或放臂',()=>{
  const scene={...fixture(),models:{nextMirror:{model:'mmwave'}}};
  let mode='weak',hit;
  const trial=new CleaningTrial(scene,ids,{receiver:args=>{
    const p=receiveMirrors(args);
    if(mode==='full'){hit=p.echoes[0].returns[0];return p;}
    const echo=p.echoes[0],one=hit??echo.returns[0];
    const point=mode==='outlier'?{...one.point,x:one.point.x+.2}:one.point;
    return {...p,work:[],echoes:[{...echo,estimate:null,corners:1,returns:[{...one,point}]}]};
  }});
  const step=()=>trial.step(.1,scene.mirrors);
  assert.equal(step().targetId,null);
  mode='full';
  const locked=step();
  assert.ok(locked.targetId);
  mode='outlier';
  assert.deepEqual(step().pose,locked.pose);
  mode='weak';
  assert.equal(step().phase,'角标短距跟踪');
  const stop=advance(trial,s=>s.phase==='等待重新感知目标镜');
  const distance=Math.hypot(stop.pose.x-locked.pose.x,stop.pose.y-locked.pose.y);
  assert.ok(distance>0 && distance<=2.501);
  assert.equal(stop.armDeployment,0);
  assert.equal(stop.cleanedAreaM2,0);
  assert.deepEqual(step().pose,stop.pose);
});
