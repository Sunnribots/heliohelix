import test from 'node:test';
import assert from 'node:assert/strict';
import {CleaningTrial,INTERACTIONS} from './interactions.mjs';
import {createDemo,importScene} from './scene.mjs';
import {Engine} from './engine.mjs';
import {armPose} from './arm-geometry.mjs';
import {localToWorld,vehicleMassProperties} from './truck.mjs';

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
    if(!last.transfer && state.transfer) {
      const next=trial.plan.estimate;
      const measured=(state.sensors.pose.x-next.x)*Math.cos(next.azimuth)+(state.sensors.pose.y-next.y)*Math.sin(next.azimuth);
      assert.equal(state.targetId,next.id);
      assert.ok(Math.abs(state.measuredStandoffM-measured)<1e-8);
    }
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
  assert.equal(last.transferCount,9,'十面同侧镜之间应连续完成九次带臂换镜');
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
  const engine=new Engine(scene), observer=new CleaningTrial({...scene,models:{currentMirror:{model:'all'}}},['currentMirror']);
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
  const fallback=new CleaningTrial({...scene,mirrors:[unlabelled]},all);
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

test('跨环行驶仅在作业段锁定任务，连接道路收臂，末镜完成后驶出',()=>{
  const scene=createDemo('large',[{id:'first',fromM:0,mirrorSide:'right'},{id:'second',fromM:16,mirrorSide:'left'}]);
  scene.mirrors=scene.mirrors.slice(0,2);
  scene.road.finishAtExit=true;
  scene.road.workSections=[
    {kind:'wash',id:'first',fromM:0,mirrorSide:'right'},
    {kind:'transit',id:'main',fromM:11,mirrorSide:'right'},
    {kind:'wash',id:'second',fromM:16,mirrorSide:'left'},
    {kind:'transit',id:'exit',fromM:28,mirrorSide:'left'}
  ];
  const engine=new Engine(scene),trial=new CleaningTrial(scene,all),visited=new Set();
  let state=trial.snapshot();
  for(let i=0;i<3000&&!state.done;i++) {
    const previous=state;
    state=advance(trial,engine,1);
    visited.add(state.workSection);
    if(['main','exit'].includes(state.workSection)) {
      assert.equal(state.targetId,null);
      assert.equal(state.armMode,'stowed');
      assert.equal(previous.cleanedAreaM2,state.cleanedAreaM2);
      if(state.workSection==='exit')assert.equal(state.completedIds.length,2);
    }
    if(state.targetId)assert.equal(scene.mirrors.find(m=>m.id===state.targetId).workSection,state.workSection);
  }
  assert.deepEqual([...visited],['first','main','second','exit']);
  assert.ok(state.done && Math.abs(state.meters-trial.end)<.05);
  assert.equal(state.transferCount,0);
});

test('平行返程段虽然更接近车辆也不能跨越掉头区跳换定位里程',()=>{
  const scene=createDemo();
  scene.road.finishAtExit=true;
  scene.route=[{x:0,y:0},{x:15,y:0},{x:15,y:1},{x:0,y:1}];
  const trial=new CleaningTrial(scene,['navigation']);
  assert.equal(trial.station({x:8,y:.7},8),8);
  assert.equal(trial.station({x:8,y:.2},23),23);
});

test('弓杆上端按实车模型外廓检测，控制步跨过镜面前停车',()=>{
  const scene=createDemo(), trial=new CleaningTrial(scene,['bow','navigation']);
  const old={...trial.pose};
  const m={...scene.mirrors[0],id:'upper-edge',x:old.x+4.41,y:old.y+1.51,z:3.96,
    width:.25,height:.06,azimuth:Math.PI,tilt:Math.PI/2};
  trial.speed=1.8;
  const s=trial.step(.1,[m]);
  assert.match(s.bowHit,/左/);
  // The physical probe now trips within the tick. Neither teleport back to
  // the old pose nor commit the full 18 cm drive command.
  assert.ok(s.pose.x>old.x && s.pose.x<old.x+.18);
  assert.equal(s.sensors.obstacle,true);
  assert.deepEqual(trial.step(.2,[m]).pose,s.pose);
  assert.equal(trial.step(.1,[]).bowHit,null);
});

test('缺省路面按平地推演，超过50米和背向镜面不可观测',()=>{
  const scene={...createDemo(),terrain:null}, trial=new CleaningTrial(scene,['currentMirror','ground']);
  const m=scene.mirrors[0], p=trial.pose;
  const far={...m,x:p.x+50.01,y:p.y,z:p.z+2};
  const back={...m,azimuth:m.azimuth+Math.PI};
  const s=trial.step(.1,[far,back]);
  assert.equal(s.observedId,null);assert.equal(s.groundRoughnessM,0);
  assert.deepEqual(s.waiting,[]);
});

test('导入路面缺测时保留未知状态，仅在启用地面控制时检查',()=>{
  const scene=createDemo();
  scene.terrain={kind:'height-grid',originX:-100,originY:-100,spacingM:200,heights:[[0,0],[0,null]]};
  const gap=new CleaningTrial(scene,['ground']).step(.1);
  assert.equal(gap.groundRoughnessM,null);
  assert.match(gap.waiting.join(''),/轮位.*不完整/);
  assert.deepEqual(new CleaningTrial(scene,['navigation']).step(.1).waiting,[]);
});

test('未配置路面时同侧相邻镜仍可按净空约束持臂接续',()=>{
  const scene=createDemo();
  delete scene.terrain;
  scene.mirrors=scene.mirrors.slice(0,2);
  const trial=new CleaningTrial(scene,all.filter(id=>id!=='service'));
  const s=advance(trial,new Engine(scene),1800);
  assert.equal(s.completedIds.length,2);
  assert.equal(s.transferCount,1);
  assert.deepEqual(s.waiting,[]);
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
  const moving=new CleaningTrial(noTurn,['navigation','nextMirror'],{pose});
  const searching=advance(moving,engine,1);
  assert.deepEqual(searching.waiting,[]);
  assert.ok(searching.unreachable.some(row=>row.reason.includes('最小转弯半径为 10000 m')));
  assert.equal(searching.phase,'沿线寻找下一面镜');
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

test('identical torque command slews more slowly with ballast or with its centre of mass farther from the axis',()=>{
  const demo=createDemo(),base=demo.vehicle.arm.counterweight;
  const absent=importScene(demo,{vehicle:{arm:{counterweight:null}}});
  const farther=importScene(demo,{vehicle:{arm:{counterweight:{...base,offset:{...base.offset,x:base.offset.x-.20}}}}});
  const mirror=demo.mirrors[0],pose={x:mirror.x-1.48,y:0,z:0,yaw:0};
  const displacement=scene=>{
    const trial=new CleaningTrial(scene,['currentMirror','telescope'],{pose});
    const state=trial.step(.1,[scene.mirrors[0]]);
    assert.equal(state.observedId,mirror.id);
    assert.equal(state.armExtensionM,0);
    return state.armDeployment;
  };
  const angles=[absent,demo,farther].map(displacement);
  assert.ok(angles[0]>angles[1] && angles[1]>angles[2] && angles[2]>0,JSON.stringify(angles));
  // During the first 0.1 s all three actuators are torque-limited; angular
  // displacement therefore scales inversely with the integrated inertia.
  const impulses=[absent,demo,farther].map((scene,i)=>angles[i]*vehicleMassProperties(scene.vehicle).slewInertiaKgM2);
  assert.ok(impulses.every(value=>Math.abs(value-impulses[0])<1e-8));
});

// Independently bound clearance to the finite reflective rectangle. Distance
// to a rectangle changes by at most the distance travelled along the brush
// axis, so subtracting half the sample spacing gives a conservative bound.
function brushClearance(vehicle,state,mirror) {
  const g=armPose(vehicle,state.armMode,state.armExtensionM,state.armControl);
  const a=localToWorld(g.brushA,state.pose), b=localToWorld(g.brushB,state.pose);
  const c=Math.cos(mirror.azimuth), s=Math.sin(mirror.azimuth);
  const h=Math.cos(mirror.tilt), v=Math.sin(mirror.tilt);
  const samples=Math.ceil(g.brushLength/.025);
  let nearest=Infinity;
  for(let i=0;i<=samples;i++) {
    const t=i/samples;
    const dx=a.x+(b.x-a.x)*t-mirror.x,dy=a.y+(b.y-a.y)*t-mirror.y,dz=a.z+(b.z-a.z)*t-mirror.z;
    const horizontal=c*dx+s*dy;
    const u=-s*dx+c*dy, height=-h*horizontal+v*dz, normal=v*horizontal+h*dz;
    const du=Math.max(0,Math.abs(u)-mirror.width/2);
    const dv=Math.max(0,Math.abs(height)-mirror.height/2);
    nearest=Math.min(nearest,Math.hypot(du,dv,normal));
  }
  return nearest-g.brushRadius-g.brushLength/(2*samples);
}

test('同段五镜连续带净空换镜；跨段换侧和末镜完全收臂',()=>{
  const scene=createDemo('large',[{id:'a',fromM:0,mirrorSide:'right'},{id:'b',fromM:80,mirrorSide:'left'}]);
  const engine=new Engine(scene),trial=new CleaningTrial(scene,all);
  const mirrors=scene.mirrors,byId=new Map(mirrors.map(m=>[m.id,m]));
  assert.deepEqual(mirrors.map(m=>m.stationM),[7,23,39,55,71,87,103,119,135,151]);
  assert.deepEqual(mirrors.map(m=>m.workSection),['a','a','a','a','a','b','b','b','b','b']);
  const pairs=mirrors.slice(1).flatMap((m,i)=>m.workSection===mirrors[i].workSection?[[mirrors[i].id,m.id]]:[]);
  const movingPairs=new Map(),washing=new Map();
  let parkedBetweenSides=false,fixedSleeve=null,previous=trial.snapshot();
  for(let i=0;i<9000 && !previous.done;i++) {
    const current=advance(trial,engine,1);
    const travel=Math.hypot(current.pose.x-previous.pose.x,current.pose.y-previous.pose.y);
    if(current.completedIds.length===5 && current.armMode==='stowed' && current.armDeployment<1e-6 &&
        current.armExtensionM<1e-6)parkedBetweenSides=true;
    if(current.cleanedAreaM2>previous.cleanedAreaM2+1e-8) {
      const m=byId.get(current.observedId);
      assert.ok(m,'覆盖必须来自当前感知到的镜面');
      assert.equal(current.armMode,m.workSection==='a'?'right-low':'left-low');
      if(m.workSection==='b')assert.ok(parkedBetweenSides,'开始左侧作业前需完成收纳');
      washing.set(m.id,(washing.get(m.id)??0)+current.cleanedAreaM2-previous.cleanedAreaM2);
    }
    const handoff=current.transfer;
    if(handoff?.stage==='withdraw' || handoff?.stage==='travel') {
      const sleeve=armPose(scene.vehicle,current.armMode,current.armExtensionM,current.armControl).sleeveEnd;
      if(!previous.transfer)fixedSleeve=sleeve;
      assert.ok(Math.hypot(sleeve.x-fixedSleeve.x,sleeve.y-fixedSleeve.y,sleeve.z-fixedSleeve.z)<1e-7,
        '左右作业段经过起伏地面时须保持大臂相对车架姿态 '+handoff.fromId);
      if(handoff.stage==='withdraw')assert.ok(travel<1e-8,'全缩前不得移动车辆');
    }
    if(handoff?.stage==='approach') {
      const sleeve=armPose(scene.vehicle,current.armMode,current.armExtensionM,current.armControl).sleeveEnd;
      if(previous.transfer?.stage!=='approach')fixedSleeve=sleeve;
      assert.ok(Math.hypot(sleeve.x-fixedSleeve.x,sleeve.y-fixedSleeve.y,sleeve.z-fixedSleeve.z)<1e-7,
        '停车调姿后的短距靠镜须保持新姿态');
      assert.equal(current.armExtensionM,0);
      assert.equal(current.armExtensionVelocityMps,0);
      assert.ok(handoff.clearanceM>=handoff.minClearanceM);
    }
    if((handoff?.stage==='travel' || handoff?.stage==='approach') && travel>1e-6) {
      const from=byId.get(handoff.fromId),to=byId.get(handoff.toId);
      assert.ok(from && to && current.completedIds.includes(from.id));
      assert.equal(mirrors.indexOf(to),mirrors.indexOf(from)+1);
      assert.equal(to.workSection,from.workSection);
      assert.ok(current.armDeployment>.95 && current.armMode!=='stowed','在镜间保持侧向展开');
      assert.equal(current.armExtensionM,0,'车辆移向下一面前小臂须已全缩');
      assert.equal(current.armExtensionVelocityMps,0,'转场中伸缩机构须已静止');
      assert.ok(handoff.clearanceM>0 && handoff.clearanceM+1e-6>=handoff.minClearanceM,'接续净空须满足控制器设定');
      for(const mirror of [from,to]) {
        assert.ok(brushClearance(scene.vehicle,current,mirror)>0,'滚刷与镜面实体之间应有净空 '+mirror.id);
      }
      assert.ok(Math.abs(current.cleanedAreaM2-previous.cleanedAreaM2)<1e-8,'过渡途中不能计入刷洗面积');
      const key=from.id+'→'+to.id;
      movingPairs.set(key,(movingPairs.get(key)??0)+travel);
    }
    previous=current;
  }
  assert.equal(previous.done,true,previous.phase);
  assert.deepEqual(previous.completedIds,mirrors.map(m=>m.id));
  assert.equal(previous.transferCount,pairs.length);
  for(const [from,to] of pairs)assert.ok(movingPairs.get(from+'→'+to)>1,'缺少实际带净空驶往下一面的过程 '+from+'→'+to);
  for(const m of mirrors)assert.ok(Math.abs((washing.get(m.id)??0)-m.width*m.height)<1e-6,'镜面未重新完成实际接触覆盖 '+m.id);
  assert.ok(parkedBetweenSides);
  assert.equal(previous.armMode,'stowed');
  assert.equal(previous.armDeployment,0);assert.equal(previous.armExtensionM,0);
});

test('洗完停车全缩小臂，保持肩臂实际俯仰和回转移车，到达第二面后恢复贴镜',()=>{
  const scene=createDemo();
  scene.mirrors=scene.mirrors.slice(0,2);
  scene.terrain.amplitudeM=0;
  const [first,second]=scene.mirrors;
  const engine=new Engine(scene),trial=new CleaningTrial(scene,all);
  const geometry=state=>armPose(scene.vehicle,state.armMode,state.armExtensionM,state.armControl);
  const distance=(a,b)=>Math.hypot(a.x-b.x,a.y-b.y,a.z-b.z);
  let previous=trial.snapshot(),workingArm=null,workingPose=null;
  let sawWithdrawal=false,heldDistance=0,sawAlignment=false,sawSecondContact=false;
  for(let i=0;i<2400 && !previous.done;i++) {
    const state=advance(trial,engine,1);
    const handoff=state.transfer;
    if(handoff) {
      assert.equal(handoff.fromId,first.id);
      assert.equal(handoff.toId,second.id);
      if(!workingArm) {
        assert.equal(handoff.stage,'withdraw');
        assert.equal(previous.observedId,first.id);
        assert.ok(previous.gapM<0 && previous.contactHeldS>=scene.vehicle.arm.servo.contactHoldS-1e-8);
        // The last valid range update can trim the boom before latching it.
        // Compare all subsequent poses against the actual latch tick.
        workingArm=geometry(state);
        workingPose=previous.pose;
        assert.ok(workingArm.extensionM>.02,'上一面的实际清洗姿态应有非零伸出行程');
      }
      const arm=geometry(state);
      // The physical sleeve mouth is fixed on the outer boom in chassis
      // coordinates. Together with the shoulder it measures both pivot angles.
      assert.ok(distance(arm.shoulder,workingArm.shoulder)<1e-8);
      if(handoff.stage==='withdraw' || handoff.stage==='travel') {
        assert.ok(distance(arm.sleeveEnd,workingArm.sleeveEnd)<1e-7,'缩臂和行驶期间，大臂相对车架不得偏转或升降');
      }
      assert.ok(Math.abs(distance(arm.shoulder,arm.wrist)-scene.vehicle.arm.pinLength-state.armExtensionM)<1e-8);
      if(handoff.stage==='withdraw') {
        assert.ok(distance(state.pose,workingPose)<1e-8 && Math.abs(state.pose.yaw-workingPose.yaw)<1e-8,'缩回阶段必须保持原车位');
        if(state.armExtensionVelocityMps<-.005 && state.armExtensionM<workingArm.extensionM-.01)sawWithdrawal=true;
      }
      if(handoff.stage==='travel') {
        assert.ok(sawWithdrawal,'实际缩臂后才允许启动车辆');
        assert.equal(state.armExtensionM,0);
        assert.equal(state.armExtensionVelocityMps,0);
        assert.ok(Math.abs(distance(arm.shoulder,arm.wrist)-scene.vehicle.arm.pinLength)<1e-8,'腕销已到机械零位');
        assert.ok(handoff.clearanceM>=handoff.minClearanceM);
        assert.equal(state.cleanedAreaM2,previous.cleanedAreaM2);
        heldDistance+=distance(previous.pose,state.pose);
      }
      if(handoff.stage==='align') {
        assert.ok(heldDistance>1);
        assert.ok(distance(state.pose,previous.pose)<1e-8);
        assert.equal(state.armExtensionM,0);
        assert.equal(state.armExtensionVelocityMps,0);
        assert.equal(state.cleanedAreaM2,previous.cleanedAreaM2);
        if(distance(arm.sleeveEnd,workingArm.sleeveEnd)>.001)sawAlignment=true;
      }
    }
    if(state.observedId===second.id && state.cleanedAreaM2>previous.cleanedAreaM2+1e-7 && state.gapM<0 &&
        state.armExtensionM>.02 && state.contactHeldS>=scene.vehicle.arm.servo.contactHoldS-1e-8) {
      assert.ok(heldDistance>1,'重新贴镜前应已完成实际转场');
      sawSecondContact=true;
    }
    previous=state;
  }
  assert.ok(sawWithdrawal && sawAlignment && sawSecondContact);
  assert.equal(previous.transferCount,1);
  assert.deepEqual(previous.completedIds,[first.id,second.id]);
  assert.ok(Math.abs(previous.cleanedAreaM2-first.width*first.height-second.width*second.height)<1e-6);
  assert.ok(previous.done);
});

test('同侧接续途中目标失去观测时停车收臂，恢复感知后重新刷洗',()=>{
  const scene=createDemo();
  scene.mirrors=scene.mirrors.slice(0,2);
  const engine=new Engine(scene),trial=new CleaningTrial(scene,all);
  let state=trial.snapshot();
  for(let i=0;i<2400;i++) {
    const previous=state;
    state=advance(trial,engine,1);
    if(state.transfer?.stage==='travel' && Math.hypot(state.pose.x-previous.pose.x,state.pose.y-previous.pose.y)>.005)break;
  }
  assert.equal(state.transfer?.stage,'travel','应在两镜之间行驶后注入观测丢失');
  assert.deepEqual(state.completedIds,[scene.mirrors[0].id]);
  const start={...state.pose},areaAtLoss=state.cleanedAreaM2;
  for(let i=0;i<450;i++) {
    state=advance(trial,engine,1,0);
    assert.ok(Math.hypot(state.pose.x-start.x,state.pose.y-start.y)<1e-5,'目标丢失后停车');
    assert.equal(state.cleanedAreaM2,areaAtLoss,'丢失目标时不得增加覆盖');
    if(state.armMode==='stowed' && state.armDeployment===0 && state.armExtensionM===0)break;
  }
  assert.equal(state.armMode,'stowed');assert.equal(state.armDeployment,0);assert.equal(state.armExtensionM,0);
  assert.equal(state.done,false);
  state=advance(trial,engine,2200);
  assert.equal(state.done,true,state.phase);
  assert.deepEqual(state.completedIds,scene.mirrors.map(m=>m.id));
  assert.ok(Math.abs(state.cleanedAreaM2-scene.mirrors.reduce((area,m)=>area+m.width*m.height,0))<1e-6);
});

for(const [name,limits] of [
  ['超过接续间距',{transferMaxSpacingM:12}],
  ['转场净空不足',{transferClearanceM:2}]
])test(name+'的可见邻镜在收纳后单独进场',()=>{
  const scene=createDemo();
  scene.mirrors=scene.mirrors.slice(0,2);
  Object.assign(scene.vehicle.arm.servo,limits);
  const engine=new Engine(scene),trial=new CleaningTrial(scene,all);
  let state=trial.snapshot(),parked=false;
  for(let i=0;i<2600 && !state.done;i++) {
    state=advance(trial,engine,1);
    assert.equal(state.transfer,null);
    if(state.completedIds.length===1 && state.armMode==='stowed' && state.armExtensionM===0 && state.armDeployment===0)parked=true;
    if(state.completedIds.length===2)assert.ok(parked);
  }
  assert.ok(state.done);
  assert.deepEqual(state.completedIds,scene.mirrors.map(m=>m.id));
  assert.equal(state.transferCount,0);
});

for(const sameRoad of [true,false])test(sameRoad
  ?'无段号和里程的 SOSSIM 镜面可按道路投影接续，只启用感知靠镜和伸缩'
  :'导入镜面引用另一条道路时不能持臂接续',()=>{
  const first=createDemo().mirrors[0];
  const road={id:'road-001',key:'wash-A',site_id:'field',role:'aisle',width_m:14,
    points:[{x:500,y:300},{x:550,y:300}]};
  const mirrors=[7,23].map((station,i)=>({id:'import-'+i,site_id:road.site_id,
    road:i===0 || sameRoad?road.key:'wash-B',x:500+station,y:300+first.y,z:first.z,
    width:first.width,height:first.height,azimuth:first.azimuth,tilt:80*Math.PI/180}));
  const scene=importScene({geometry:{roads:[road],mirrors}},{
    roadId:road.id,vehicle:{arm:{brushFit:{mirrorId:mirrors[0].id,edgeMarginM:.1}}}
  });
  assert.equal(scene.provenance.kind,'sossim');
  assert.ok(scene.mirrors.every(m=>m.stationM===undefined && m.workSection===undefined));
  const enabled=['nextMirror','currentMirror','telescope'];
  const trial=new CleaningTrial(scene,enabled),engine=new Engine(scene);
  let state=trial.snapshot(),heldDistance=0,parked=false;
  for(let i=0;i<2400 && !state.done;i++) {
    const previous=state;
    state=advance(trial,engine,1);
    if(!sameRoad)assert.equal(state.transfer,null);
    if(state.completedIds.length===1 && state.armMode==='stowed' &&
        state.armDeployment===0 && state.armExtensionM===0)parked=true;
    if(state.transfer?.stage==='travel') {
      assert.equal(state.armDeployment,1);
      assert.equal(state.armExtensionM,0);
      assert.equal(state.armExtensionVelocityMps,0);
      assert.ok(state.transfer.clearanceM>=state.transfer.minClearanceM);
      assert.deepEqual(state.completedIds,[mirrors[0].id]);
      heldDistance+=Math.hypot(state.pose.x-previous.pose.x,state.pose.y-previous.pose.y);
    }
  }
  assert.deepEqual(Object.keys(state.counts).sort(),[...enabled].sort());
  assert.ok(state.done,state.phase);
  assert.deepEqual(state.completedIds,mirrors.map(m=>m.id));
  assert.ok(Math.abs(state.cleanedAreaM2-2*first.width*first.height)<1e-6);
  assert.equal(state.transferCount,sameRoad?1:0);
  if(sameRoad)assert.ok(heldDistance>1,'两面无里程标记的镜子之间应实际保持展开行驶');
  assert.equal(parked,!sameRoad);
});

test('背景镜能被传感器登记和双弓拦车，但任意作业组合均不能选为目标或计入覆盖',()=>{
  const scene=createDemo(),x=scene.route[0].x;
  scene.mirrors=scene.mirrors.slice(-1);
  const m={id:'mapped-only',x:x+4.42,y:1.41,z:1.8,width:1,height:1,azimuth:Math.PI,tilt:Math.PI/2};
  scene.service={...scene.service,obstacleMirrors:[m]};
  const e=new Engine(scene),near=[...e.near(x,0).values()];
  assert.deepEqual(near.map(m=>m.id),['mapped-only']);
  const bow=new CleaningTrial(scene,['navigation','bow','nextMirror','currentMirror','telescope']);
  const stopped=bow.step(.1,near);
  assert.match(stopped.bowHit,/mapped-only/);assert.equal(stopped.pose.x,x);
  for(const ids of [['currentMirror'],['nextMirror','currentMirror','telescope']]) {
    const trial=new CleaningTrial(scene,ids),state=trial.step(1,near);
    assert.equal(state.targetId,null);assert.equal(state.observedId,null);
    assert.equal(state.cleanedAreaM2,0);assert.deepEqual(state.completedIds,[]);
  }
});

test('可见作业镜前方的背景镜能封堵靠镜线路，车身包络触障前停车',()=>{
  const scene=createDemo(),job=scene.mirrors[0],x=scene.route[0].x;
  scene.mirrors=[job];
  scene.service={...scene.service,obstacleMirrors:[{...job,id:'blocked-entry',x:x+5.4,y:0,azimuth:Math.PI,tilt:Math.PI/2}]};
  const trial=new CleaningTrial(scene,['navigation','nextMirror']),e=new Engine(scene);
  const state=advance(trial,e,100);
  assert.equal(state.targetId,null);assert.equal(state.cleanedAreaM2,0);
  assert.ok(state.waiting.some(text=>text.includes('blocked-entry')));
  assert.ok(state.pose.x<x+1);
});

function narrowMappedAisle(lateral){
  const demo=createDemo(),m={...demo.mirrors[0],x:0,y:-lateral,stationM:30};
  return importScene({...demo,provenance:{kind:'native'},route:[{x:-30,y:0},{x:30,y:0}],
    road:{id:'mapped',width:4},mirrors:[m],terrain:{...demo.terrain,amplitudeM:0},service:{stations:[]}});
}

test('左右侧的近靠比例仅改变受约束的车位，长行程作为余量',()=>{
  for(const model of ['lidar','mmwave','instant','confirmed']) {
    const scene=narrowMappedAisle(4.65);
    const pose={...scene.route[0],z:0,yaw:0};
    for(const side of [-1,1]) {
      const m={...scene.mirrors[0],y:side*4.65,azimuth:-side*Math.PI/2};
      const planned=approachPct=>{
        const t=new CleaningTrial({...scene,models:{nextMirror:{model,approachPct}}},['nextMirror']);
        const {plan}=t.planApproach(m,0,pose);
        assert.equal(plan.side,side);
        assert.ok(plan.desired>=plan.minOffset && plan.desired<=plan.maxOffset);
        assert.ok(!t.canApproach(m,plan));
        return plan.desired;
      };
      const base=planned(0),mid=planned(50),near=planned(100);
      assert.ok(Math.abs(base-4.65)<1e-8 && near<mid && mid<base);
      assert.ok(Math.abs(mid-(base+near)/2)<1e-8);
      assert.ok(base-near>.25 && base-near<=(scene.road.width-scene.vehicle.transportWidth)/2);
      assert.throws(()=>planned(101),/近靠比例/);
    }
  }
});

test('四米通道中从完整刷洗行程选取工位，保留预靠间隙与实体车身扫掠',()=>{
  const scene=narrowMappedAisle(3.65),engine=new Engine(scene);
  const trial=new CleaningTrial(scene,all.filter(id=>id!=='service'));
  let state=trial.snapshot(),minGap=Infinity,sawPrecontact=false;
  for(let i=0;i<1800 && !state.done;i++) {
    state=advance(trial,engine,1);
    const {y,yaw}=state.pose;
    minGap=Math.min(minGap,scene.road.width/2-Math.abs(y)-scene.vehicle.length/2*Math.abs(Math.sin(yaw))-
      scene.vehicle.transportWidth/2*Math.abs(Math.cos(yaw)));
    if(trial.standoffReached && Math.abs(state.gapM-scene.vehicle.arm.servo.approachGapM)<.015)sawPrecontact=true;
  }
  assert.deepEqual(state.completedIds,[scene.mirrors[0].id],JSON.stringify(state.unreachable));
  assert.ok(Math.abs(state.cleanedAreaM2-20.3)<1e-8);
  assert.ok(sawPrecontact);
  assert.ok(minGap>=-1e-6,'前后车角不能压出已知通道');
});

test('车身中心符合四米通道但横摆导致端部越界时拒绝靠镜',()=>{
  const scene=narrowMappedAisle(4.2),trial=new CleaningTrial(scene,['nextMirror']);
  const m=scene.mirrors[0];
  // The centreline cubic moves less than 0.18 m sideways. The front/rear
  // overhang at the initial heading exceeds the 0.415 m available envelope.
  const p={start:-12,entry:0,exit:3,runway:12,initialSlope:.10,
    initialLateral:4.2,desired:4.2,tangent:{x:1,y:0},front:{x:0,y:1}};
  assert.match(trial.canApproach(m,p),/通道/);
});

test('全伸仍不可达的镜面保留零覆盖和量化差额',()=>{
  const scene=narrowMappedAisle(5.9),engine=new Engine(scene);
  const trial=new CleaningTrial(scene,all.filter(id=>id!=='service'));
  const end=advance(trial,engine,1200);
  assert.equal(end.done,true);assert.equal(end.cleanedAreaM2,0);
  assert.deepEqual(end.completedIds,[]);
  assert.ok(end.unreachable.some(r=>r.id===scene.mirrors[0].id && /全伸压刷上限.*尚差/.test(r.reason)),JSON.stringify(end.unreachable));
});

test('朝塔密排环道提前调整横距，连续正向刷洗且不越出通道',()=>{
  const demo=createDemo(),radius=500;
  const position=(station,r=radius)=>({x:r*Math.sin(station/radius),y:radius-r*Math.cos(station/radius)});
  const mirrors=[4.68,5.20,4.75,5.28].map((distance,i)=>{
    const stationM=16+7*i;
    return {...demo.mirrors[i],...position(stationM,radius+distance),stationM,workSection:'ring',
      facingSource:'tower',azimuth:Math.PI/2+stationM/radius,z:2.5,tilt:80*Math.PI/180};
  });
  const scene=importScene({...demo,provenance:{kind:'native'},mirrors,
    route:Array.from({length:16},(_,i)=>position(4*i)),terrain:{...demo.terrain,amplitudeM:0},
    road:{id:'arc',width:4,workSections:[{id:'ring',fromM:0,kind:'wash',mirrorSide:'right'}]},
    fieldContext:{tower:{x:0,y:radius},roads:[]},service:{stations:[]}});
  const engine=new Engine(scene),trial=new CleaningTrial(scene,all.filter(id=>id!=='service'));
  let state=trial.snapshot(),bending=false;
  for(let i=0;i<2400 && !state.done;i++) {
    const {x,y,yaw}=state.pose;
    state=advance(trial,engine,1);
    const dx=state.pose.x-x,dy=state.pose.y-y;
    assert.ok(dx*Math.cos(yaw)+dy*Math.sin(yaw)>=-1e-8,'车身纵向位移不可为负');
    assert.ok(Math.hypot(dx,dy)<=scene.vehicle.drive.cruiseMps*.1+.001,'不可跳变车位');
    if(trial.plan?.stage!=='wash')continue;
    bending ||= trial.plan.washBend>0;
    for(const d of [-scene.vehicle.length/2,0,scene.vehicle.length/2]) {
      const r=Math.hypot(state.pose.x+d*Math.cos(state.pose.yaw),state.pose.y-radius+d*Math.sin(state.pose.yaw));
      assert.ok(Math.abs(r-radius)<=(scene.road.width-scene.vehicle.transportWidth)/2);
    }
  }
  assert.ok(state.done && bending);
  assert.deepEqual(state.completedIds,mirrors.map(m=>m.id),JSON.stringify(state.missed));
  assert.ok(Math.abs(state.cleanedAreaM2-mirrors.reduce((area,m)=>area+m.width*m.height,0))<1e-8);
});
