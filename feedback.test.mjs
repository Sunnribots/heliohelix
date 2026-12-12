import assert from 'node:assert/strict';
import test from 'node:test';
import {createDemo,importScene} from './scene.mjs';
import {CleaningTrial,INTERACTIONS} from './interactions.mjs';
import {receiveMirrors} from './sensor-frame.mjs';
import {SignalHistory} from './signal-history.mjs';
import {resolveModels} from './models.mjs';
import {resolveFeedback} from './feedback.mjs';

const controls=INTERACTIONS.map(c=>c.id);
function yard(feedback={}) {
  const scene=createDemo();
  scene.mirrors=scene.mirrors.slice(0,1);
  scene.feedback=feedback;
  scene.mission={mode:'find'};
  return scene;
}

test('配置拒绝未定义的回馈通道、无来源的路障和越界的量程',()=>{
  assert.throws(()=>resolveFeedback({imaginary:true}));
  assert.throws(()=>resolveFeedback({wheelLost:1}));
  assert.throws(()=>resolveFeedback({latencyMs:Infinity}));
  const imported=importScene({template:'factory',feedback:{imuLost:true}});
  assert.ok(imported.feedback.imuLost);
  const block={x:1,y:1,yaw:0,length:2,width:1};
  const load=r=>importScene({...imported,service:{...imported.service,navigationObstacles:[r]}});
  assert.throws(()=>load(block),/导航障碍/);
  const valid={...block,evidence:'演练工单'};
  assert.deepEqual(load(valid).service.navigationObstacles,[valid]);
});

test('行驶和机械臂控制使用同一帧，关键通道中断不推进任务，未启用的通道不阻塞',()=>{
  for(const key of ['rtkLost','imuLost','encoderLost','wheelLost','bowOffline','groundOffline']){
    const cfg=yard({[key]:true}),t=new CleaningTrial(cfg,controls);
    const initial=t.snapshot(),s=t.step(.2,cfg.mirrors);
    assert.equal(s.sensors.usable,false,key);
    assert.equal(s.meters,0);
    for(const axis of ['x','y','yaw'])assert.equal(s.pose[axis],initial.pose[axis],key);
    assert.equal(s.targetId,null);
    assert.equal(s.estimatedAreaM2,0);
    assert.equal(s.cleanedAreaM2,0);
    assert.ok(s.waiting.length);
  }
  const cfg=yard({encoderLost:true,groundOffline:true,bowOffline:true});
  assert.ok(new CleaningTrial(cfg,['navigation']).step(.3,cfg.mirrors).meters>0);
});

test('工单不能生成回波或接触许可，角标错配、侧距中断、力中断均无有效覆盖',()=>{
  for(const key of ['tagMismatch','rangeOffline','forceLost']) {
    const scene=yard({[key]:true});
    const t=new CleaningTrial(scene,controls);
    let s=t.snapshot(),locked=false;
    for(let i=0;i<200 && !s.done;i++) {
      s=t.step(.1,scene.mirrors);
      locked ||= !!s.targetId;
      assert.equal(s.estimatedAreaM2,0);
      assert.equal(s.cleanedAreaM2,0);
      assert.equal(s.armDeployment,0);
      if(s.waiting.length && key!=='tagMismatch')break;
    }
    assert.equal(locked,key!=='tagMismatch',key);
    if(locked)assert.match(s.waiting.join(''),/中断/);
  }
});

test('轮速记录未确认位移时禁止继续按规划里程前进，缺帧不能回退至实体位置',()=>{
  const scene=yard(),source=new CleaningTrial(scene,['navigation']);
  const first=source.step(.1,scene.mirrors).sensors.raw;
  const t=new CleaningTrial(scene,['navigation'],{replay:timeS=>timeS>.21?null:{...first,timeS}});
  const start=t.step(.1,scene.mirrors);
  assert.ok(start.meters>0);
  const stopped=t.step(.1,scene.mirrors);
  assert.deepEqual(stopped.pose,start.pose);
  assert.match(stopped.sensors.reason,/轮速/);
  const offline=t.step(.1,scene.mirrors);
  assert.equal(offline.sensors.usable,false);
  assert.equal(offline.sensors.pose,null);
  assert.deepEqual(offline.pose,stopped.pose);
});

test('有一帧时延时按观测时间匹配轮速，持续零读数不得继续行驶',()=>{
  const scene=yard({latencyMs:100});
  const source=new CleaningTrial(yard(),['navigation']);
  const frame=source.step(.1,scene.mirrors).sensors.raw;
  const t=new CleaningTrial(scene,['navigation'],{replay:timeS=>({...frame,timeS})});
  assert.equal(t.step(.1,scene.mirrors).sensors.reason,'等待传感器首帧');
  assert.ok(t.step(.1,scene.mirrors).sensors.usable);
  assert.ok(t.step(.1,scene.mirrors).sensors.usable);
  const s=t.step(.1,scene.mirrors);
  assert.equal(s.sensors.usable,false);
  assert.match(s.sensors.reason,/轮速/);
});

test('回波误报近距离但实体悬空时，刷压通道独立否决接触',()=>{
  const scene=yard(),reference=scene.mirrors;
  const actual=reference.map(m=>({...m,y:m.y-.30}));
  const t=new CleaningTrial({...scene,mirrors:actual},['nextMirror','currentMirror','telescope','armParallel','brushParallel'],
    {receiver:args=>receiveMirrors({...args,near:reference})});
  let s=t.snapshot();
  for(let i=0;i<240;i++)s=t.step(.1,actual);
  assert.ok(s.measuredGapM<-.01 && s.gapM>.1);
  assert.equal(s.forceN,0);
  assert.equal(s.contactHeldS,0);
  assert.equal(s.estimatedAreaM2,0);
  assert.equal(s.cleanedAreaM2,0);
});

test('融合、回波、行程和接触力记录共享仿真时间，缺测产生断点',()=>{
  const scene=yard();
  const signals=new SignalHistory(scene.sensors,resolveModels().nextMirror,controls);
  const t=new CleaningTrial(scene,controls,{signals});
  let s=t.snapshot();
  for(let i=0;i<500;i++){
    s=t.step(.1,scene.mirrors);
    if(s.cleanedAreaM2>0 && signals.samples.at(-1)?.time===s.elapsedS)break;
  }
  assert.ok(s.cleanedAreaM2>0);
  const rows=signals.samples,contact=rows.at(-1);
  assert.ok(rows.some(r=>r.cameraDetected>0 && r.usedPoints>0));
  assert.equal(contact.time,s.elapsedS);
  assert.equal(contact.encoderM,s.sensors.slide.position);
  assert.ok(contact.forceN>0);
  assert.equal(contact.fusedX,s.sensors.pose.x);
  t.instruments.replay=()=>null;
  const lost=t.step(.1,scene.mirrors);
  assert.equal(lost.cleanedAreaM2,s.cleanedAreaM2);
  assert.equal(rows.at(-1).gap,true);
});
