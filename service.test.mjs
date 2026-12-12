import assert from 'node:assert/strict';
import test from 'node:test';
import {CleaningTrial,INTERACTIONS} from './interactions.mjs';
import {createDemo,importScene,routePose} from './scene.mjs';
import {Engine} from './engine.mjs';
import {RoutePlanner,relativeBayPose} from './service.mjs';

const all=INTERACTIONS.map(s=>s.id);
const distance=(a,b)=>Math.hypot(a.x-b.x,a.y-b.y);
function simulate(trial,until,observe=()=>{},limit=5000) {
  const engine=new Engine(trial.scene);
  let state=trial.snapshot();
  for(let n=0;n<limit&&!until(state);n++) {
    const previous=state;
    state=trial.step(.1,engine.near(trial.pose.x,trial.pose.y).values());
    if(['returning','outbound'].includes(previous.service.phase)) {
      const a=previous.pose,b=state.pose;
      assert.ok(previous.service.legLabel);
      assert.equal(state.meters,previous.meters,'离开作业线时保持清洗进度');
      assert.ok(distance(a,b)<=trial.scene.vehicle.drive.cruiseMps*.1+1e-6,'不得跨步跳转');
      assert.ok((b.x-a.x)*Math.cos(a.yaw)+(b.y-a.y)*Math.sin(a.yaw)>=-1e-8,'补给通道全程前行');
      assert.ok(Math.cos(b.yaw-a.yaw)>.999,'不得在转弯和接缝处翻转车头');
    }
    observe(state,previous);
    assert.notEqual(state.service?.phase,'blocked',state.service?.reason);
    if(state.done)break;
  }
  assert.ok(until(state),JSON.stringify({phase:state.phase,service:state.service,target:state.targetId,meters:state.meters}));
  return state;
}
const awaiting=s=>s.service.phase==='awaiting';
const atWork=s=>s.service.phase==='work';

test('空驶预算采用配置车速，补给在直道提速，弯道和进站保持低速',()=>{
  const scene=createDemo();
  scene.vehicle.drive.cruiseMps=2.6;
  scene.service={...scene.service,initialEnergyKWh:28,energyReserveKWh:28.8};
  const trial=new CleaningTrial(scene,['navigation','service']);
  const {budget}=trial.snapshot().service;
  const limit=scene.vehicle.drive.cruiseMps*(trial.models.navigation?.slowPct??100)/100;
  assert.equal(budget.mirrors,0);
  assert.ok(Math.abs(budget.seconds-budget.distanceM/limit)<1e-6);
  let peak=0,turned=false,docked=false;
  simulate(trial,awaiting,(s,prev)=>{
    if(prev.service.phase!=='outbound')return;
    const speed=distance(s.pose,prev.pose)/.1;
    peak=Math.max(peak,speed);
    if(Math.abs(s.pose.yaw-prev.pose.yaw)>.004){turned=true;assert.ok(speed<=1.401);}
    if(prev.service.remainingM<8){docked=true;assert.ok(speed<=1.401);}
  });
  assert.ok(turned && docked && peak>1.8 && peak<=2.601);
});

test('短距泊位观测在站位坐标系内量化，量程外无回波',()=>{
  const bay={x:150,y:-20,z:2,yaw:Math.PI/2};
  const r=relativeBayPose({x:150.0123,y:-19.9822,z:2.0042,yaw:bay.yaw+.0002},bay);
  assert.deepEqual([r.x,r.y,r.z],[.018,-.012,.004]);
  assert.ok(Math.abs(r.yaw-Math.PI/18000)<1e-10);
  assert.equal(relativeBayPose({...bay,x:156},bay),null);
});

test('实车停准后短距观测失效，禁止接通并立即中止正在进行的补给',()=>{
  for(const water of [false,true]) {
    const scene=createDemo();
    scene.service={...scene.service,autoConfirm:false,...(water?{initialWaterL:0}:{initialEnergyKWh:28,energyReserveKWh:28.8})};
    const trial=new CleaningTrial(scene,['navigation','service']);
    simulate(trial,awaiting);
    trial.service.baySensor=()=>null;
    assert.equal(trial.confirmService().service.phase,'awaiting');
    trial.service.baySensor=relativeBayPose;
    assert.equal(trial.confirmService().service.phase,water?'filling':'charging');
    const before=trial.advanceService(1).service;
    trial.service.baySensor=()=>null;
    const after=trial.advanceService(10).service;
    assert.equal(after.phase,'blocked');
    assert.equal(after.waterL,before.waterL);
    assert.equal(after.energyKWh,before.energyKWh);
    assert.equal(after.fillLPerS,0);
    assert.equal(after.powerKW,0);
  }
});

test('水电皆低先进入充电位，停稳接电、功率积分、最近水位人工补水后沿路返回',()=>{
  const scene=createDemo();
  scene.service={...scene.service,initialWaterL:0,waterReserveL:5,initialEnergyKWh:28,energyReserveKWh:28.8};
  const trial=new CleaningTrial(scene,all),interrupted={...trial.pose};
  assert.equal(trial.confirmService().service.energyKWh,28);
  const checkMotion=(s,previous)=>{
    assert.ok(distance(s.pose,previous.pose)<=scene.vehicle.drive.cruiseMps*.1+1e-6,'单步车辆不能瞬移');
    assert.equal(s.cleanedAreaM2,0,'补给期间不刷镜');
    if(['outbound','returning'].includes(s.service.phase))assert.equal(s.armMode,'stowed');
  };
  const parked=simulate(trial,awaiting,checkMotion),battery=scene.service.stations.find(v=>v.kind==='battery');
  assert.equal(parked.service.stationId,battery.id);
  assert.ok(distance(parked.pose,battery.bay)<.04);
  const before=parked.service.energyKWh;
  assert.equal(trial.advanceService(600).service.energyKWh,before);
  assert.equal(trial.step(10,[]).service.energyKWh,before);
  assert.equal(trial.confirmService().service.phase,'charging');
  const minute=trial.advanceService(60).service;
  assert.ok(Math.abs(minute.energyKWh-before-scene.docking.powerKW*scene.docking.efficiency/60)<1e-8);
  assert.ok(Math.abs(minute.chargeSeconds-60)<1e-7);
  const full=trial.advanceService(1e6);
  assert.equal(full.service.energyKWh,full.service.energyCapacityKWh);
  assert.equal(full.service.completedStops,1);
  assert.equal(full.service.kind,'water');
  assert.ok(distance(full.pose,battery.bay)<.04);
  const water=simulate(trial,awaiting,checkMotion);
  assert.equal(water.service.waterL,0);
  assert.equal(water.service.stationId,'yard-water-2','从电池站按实际接入线和主道里程选择最近水位');
  assert.ok(distance(water.pose,scene.service.stations.find(v=>v.id===water.service.stationId).bay)<.04);
  assert.equal(water.service.nozzleProgress,1);
  assert.equal(water.service.nozzleAlignment,1);
  assert.equal(trial.advanceService(60).service.waterL,0,'插入后未开阀时不进水');
  assert.equal(trial.confirmService().service.phase,'filling');
  const some=trial.advanceService(3);
  assert.equal(some.service.waterL,120);
  assert.equal(some.service.fillSeconds,3);
  assert.equal(some.service.fillLPerS,40);
  const filled=trial.advanceService(1e6);
  assert.equal(filled.service.waterL,filled.service.waterCapacityL);
  assert.equal(filled.service.fillSeconds,filled.service.waterCapacityL/40);
  assert.equal(filled.service.fillLPerS,0);
  assert.equal(filled.service.phase,'lifting');
  assert.equal(trial.confirmService().service.completedStops,1,'注满必须拔管归位后才能算完成');
  const released=simulate(trial,s=>s.service.phase==='returning',checkMotion);
  assert.equal(released.service.completedStops,2);
  assert.equal(released.service.nozzleProgress,0);
  assert.equal(released.service.nozzleAlignment,0);
  assert.equal(distance(released.pose,water.pose),0);
  const restored=simulate(trial,atWork,checkMotion);
  assert.ok(distance(restored.pose,interrupted)<1e-6);
  assert.ok(restored.service.odometerM>80);
});

test('自动演练根据功率补电并撤枪，水站按横移、下降、注水、拔管、归位顺序连续运行',()=>{
  const scene=createDemo();
  scene.service={...scene.service,initialEnergyKWh:28,energyReserveKWh:28.8,chargeTargetSoc:.125,
    initialWaterL:0,waterReserveL:5,fillLPerS:80,autoConfirm:true};
  const trial=new CleaningTrial(scene,['navigation','service']);
  const phases=new Set();
  const restored=simulate(trial,s=>atWork(s) && s.service.completedStops===2,(s,p)=>{
    const a=s.service,b=p.service;
    assert.ok(!a.canConfirm,'自动模式无需人工接电或开阀');
    if(a.kind==='water')phases.add(a.phase);
    if(a.nozzleAlignment>0 || a.nozzleProgress>0)assert.equal(distance(s.pose,p.pose),0);
    if(a.nozzleProgress>0)assert.equal(a.nozzleAlignment,1,'水平对准后方可下降');
    assert.ok(Math.abs(a.nozzleAlignment-b.nozzleAlignment)<.05);
    assert.ok(Math.abs(a.nozzleProgress-b.nozzleProgress)<.05);
    if(a.waterL>b.waterL) {
      assert.ok(b.filling && b.nozzleProgress===1);
      assert.ok(a.waterL-b.waterL<=8);
    }
    if(a.completedStops===1 && b.completedStops===0)assert.ok(Math.abs(a.energyKWh-30)<1e-7);
  });
  assert.deepEqual([...phases],['outbound','align','centering','inserting','filling','lifting','parking','returning']);
  assert.equal(restored.service.waterAddedL,scene.vehicle.tank.capacityL);
  assert.equal(restored.service.fillSeconds,scene.vehicle.tank.capacityL/80);
  assert.ok(restored.service.chargeSeconds>0);
  assert.ok(distance(restored.pose,routePose(scene.route,0))<1e-6);
});

test('水管下探过程和注水时持续校验车顶口实际位置，失准立即停阀并保持停车',()=>{
  for(const phase of ['inserting','filling']) {
    const scene=createDemo();
    scene.service={...scene.service,initialWaterL:0,autoConfirm:true};
    const trial=new CleaningTrial(scene,['navigation','service']);
    const parked=simulate(trial,s=>s.service.phase===phase && s.service.nozzleProgress>0);
    const partial=phase==='filling'?trial.advanceService(.5):parked;
    trial.pose={...trial.pose,roll:.02}; // A level body centre but a displaced tank mouth.
    const fault=trial.step(.1,[]);
    assert.equal(fault.service.phase,'blocked');
    assert.equal(fault.service.filling,false);
    assert.equal(fault.service.waterL,partial.service.waterL);
    assert.equal(trial.advanceService(120).service.waterL,partial.service.waterL);
    assert.equal(trial.confirmService().service.completedStops,0);
    const stopped=trial.step(2,[]);
    assert.equal(stopped.service.nozzleProgress,partial.service.nozzleProgress);
    assert.deepEqual(stopped.pose,fault.pose);
  }
});

test('初始余水高于储备但不足整道，出发前先补水，只扣实际刷洗的水',()=>{
  const scene=createDemo();
  scene.mirrors=scene.mirrors.slice(0,2);
  scene.service={...scene.service,initialWaterL:3,waterReserveL:2,initialEnergyKWh:180,waterLPerM2:1};
  const trial=new CleaningTrial(scene,all);
  const cut=simulate(trial,s=>!!s.service.kind);
  assert.equal(cut.cleanedAreaM2,0);
  assert.equal(cut.meters,0);
  assert.deepEqual(cut.completedIds,[]);
  assert.equal(cut.service.waterL,3);
  assert.equal(cut.service.budget.mirrors,2);
  assert.ok(cut.service.budget.requiredWaterL>3);
  const parked=simulate(trial,awaiting,(s,p)=>{
    assert.equal(s.cleanedAreaM2,0);
    if(distance(s.pose,p.pose)>1e-8)assert.ok(s.armMode==='stowed' && s.armExtensionM===0 && s.armDeployment===0);
  });
  assert.equal(parked.service.stationId,'yard-water-1');
  trial.confirmService();
  const resumed=simulate(trial,atWork);
  assert.ok(distance(resumed.pose,cut.pose)<1e-6);
  assert.equal(resumed.cleanedAreaM2,0);
  const end=simulate(trial,s=>s.done);
  const total=scene.mirrors.reduce((n,m)=>n+m.width*m.height,0);
  assert.deepEqual(end.completedIds,scene.mirrors.map(m=>m.id));
  assert.ok(Math.abs(end.cleanedAreaM2-total)<1e-8);
  assert.ok(Math.abs(end.service.waterL-(scene.vehicle.tank.capacityL-total))<1e-6);
});

test('不可达水位不参与最近站选择；无回路、无站和无电时原地待援',()=>{
  const base=createDemo(),trialScene=()=>({...base,service:{...base.service,initialWaterL:0,waterReserveL:5}});
  const close=base.service.stations[0];
  const p=close.access.at(-1);
  const scene=trialScene();
  scene.mirrors=[{...base.mirrors[0],x:p.x,y:p.y}];
  // A surveyed closure is available to dispatch. Unknown physical objects
  // are tested separately at the feedback and mechanical-interlock boundary.
  scene.service.navigationObstacles=[{x:p.x,y:p.y,yaw:0,length:.5,width:.5,evidence:'yard-survey'}];
  const truck=new CleaningTrial(scene,['navigation','service']);
  assert.equal(truck.step(.1,[]).service.stationId,'yard-water-2','近水位的接入线被镜面封堵');
  const closed=trialScene();
  closed.service.stations=closed.service.stations.map(st=>st.id===close.id?{...st,enabled:false}:st);
  const imported=new CleaningTrial(importScene(closed),['navigation','service']);
  assert.equal(imported.step(.1,[]).service.stationId,'yard-water-2','关闭近水位的配置须经导入后依然生效');
  const oneway=trialScene();
  oneway.road={...oneway.road,oneWay:true};
  assert.equal(new CleaningTrial(oneway,['navigation','service']).step(.1,[]).service.phase,'outbound');
  for(const variant of ['missing-exits','reverse-exit','reverse-entry','no-stations','empty-battery']) {
    const scene=trialScene();
    if(variant==='missing-exits')scene.service.stations=scene.service.stations.map(({exit,returnStationM,...st})=>st);
    if(variant==='reverse-exit')scene.service.stations=scene.service.stations.map(st=>({...st,exit:[...st.access].reverse()}));
    if(variant==='reverse-entry')scene.service.stations=scene.service.stations.map(st=>({...st,entryReverse:true}));
    if(variant==='no-stations')scene.service.stations=[];
    if(variant==='empty-battery')scene.service.initialEnergyKWh=0;
    const trial=new CleaningTrial(scene,['navigation','service']);
    const s=trial.step(1,[]);
    assert.equal(s.service.phase,'blocked',variant);
    assert.ok(s.service.reason);
    assert.equal(s.service.canConfirm,false);
    assert.deepEqual(s.pose,routePose(scene.route,0));
    assert.equal(trial.confirmService().service.completedStops,0);
  }
});

test('充电中丢失停车反馈后保持已计电量，复位前不得继续充电；未勾选补给不参与调度',()=>{
  const scene=createDemo();
  scene.service={...scene.service,initialEnergyKWh:28,energyReserveKWh:28.8};
  assert.equal(new CleaningTrial(scene,['navigation']).step(.1,[]).service,null);
  const trial=new CleaningTrial(scene,['navigation','service']);
  simulate(trial,awaiting);trial.confirmService();
  const energy=trial.advanceService(3).service.energyKWh;
  trial.pose={...trial.pose,x:trial.pose.x+1};
  const s=trial.advanceService(60);
  assert.equal(s.service.phase,'blocked');
  assert.equal(s.service.energyKWh,energy);
  assert.equal(trial.confirmService().service.completedStops,0);
});

test('偏置充电桩按真实车电口终点驶入和向前驶出，人工确认前按配置位置门限验证',()=>{
  const scene=createDemo(),socket=scene.vehicle.chargePort;
  scene.service={...scene.service,initialEnergyKWh:28,energyReserveKWh:28.8};
  scene.docking={...scene.docking,positionToleranceM:.015,
    stationPort:{...socket,x:socket.x+.25,yaw:socket.yaw+Math.PI}};
  const battery=scene.service.stations.find(s=>s.kind==='battery'),trial=new CleaningTrial(scene,['navigation','service']);
  const initial={...trial.pose};
  const check=(s,prior)=>assert.ok(distance(s.pose,prior.pose)<=scene.vehicle.drive.cruiseMps*.1+1e-6);
  const parked=simulate(trial,awaiting,check);
  assert.ok(Math.abs(distance(parked.pose,battery.bay)-.25)<1e-5);
  const measured={...trial.pose};
  trial.pose={...trial.pose,x:trial.pose.x+.025};
  assert.equal(trial.confirmService().service.phase,'awaiting','门限外不能人为接通');
  trial.pose=measured;
  assert.equal(trial.confirmService().service.phase,'charging');
  assert.equal(trial.disconnectService().service.phase,'charging','尚未补充任何电量时不可提前返程');
  const charged=trial.advanceService(180).service;
  assert.ok(charged.canDisconnect && charged.energyKWh<charged.energyCapacityKWh);
  const released=trial.disconnectService();
  assert.equal(released.service.phase,'returning');
  assert.equal(released.phase,released.service.label);
  assert.equal(released.service.energyKWh,charged.energyKWh,'拔枪后保留当前实际电量');
  const resumed=simulate(trial,atWork,check);
  assert.ok(distance(resumed.pose,initial)<1e-6);
});


test('水量仅够第一道，整面收臂后经主干道补给，返回接续第二道',()=>{
  const scene=createDemo('large',[{id:'a',fromM:0,mirrorSide:'right'},{id:'b',fromM:16,mirrorSide:'right'}]);
  scene.mirrors=scene.mirrors.slice(0,2);
  scene.service={...scene.service,initialWaterL:24,waterReserveL:2,waterLPerM2:1,autoConfirm:true,fillLPerS:100};
  const trial=new CleaningTrial(scene,all);
  const cut=simulate(trial,s=>!!s.service.kind);
  assert.deepEqual(cut.completedIds,[scene.mirrors[0].id]);
  assert.equal(cut.service.budget.section,'b');
  assert.equal(cut.cleanedAreaM2,scene.mirrors[0].width*scene.mirrors[0].height);
  assert.equal(cut.armMode,'stowed');
  assert.equal(cut.targetId,null);
  const legs=new Set();
  const resumed=simulate(trial,atWork,(s,p)=>{
    if(s.service.phase==='returning')legs.add(s.service.legLabel);
    assert.equal(s.cleanedAreaM2,cut.cleanedAreaM2);
    assert.equal(s.meters,cut.meters);
  });
  // A measured stop can be offset from the mapped centreline and need a final blend.
  assert.deepEqual([...legs],['前进驶出补给位','沿主干道行驶','重新驶入作业环道','回到镜道接续点']);
  assert.ok(distance(resumed.pose,cut.pose)<1e-6);
  assert.ok(Math.cos(resumed.pose.yaw-cut.pose.yaw)>1-1e-8);
  assert.equal(resumed.service.completedStops,1);
  assert.deepEqual(simulate(trial,s=>s.done).completedIds,scene.mirrors.map(m=>m.id));
});

test('补给规划拒绝倒退去已过入口，拒绝被阻断的回路，支持无共享路段时绕行转站',()=>{
  const scene=createDemo(),[first,charger,last]=scene.service.stations;
  const checkpoint={pose:routePose(scene.route,32),meters:32};
  const planner=new RoutePlanner(scene);
  assert.equal(planner.plan(checkpoint,first),null);
  assert.ok(planner.plan(checkpoint,last));
  const next=planner.plan(checkpoint,last,charger),alternative=planner.plan(checkpoint,first,charger);
  assert.ok(Math.abs(next.distance-distance(charger.bay,last.bay))<1e-6);
  assert.ok(alternative.distance>next.distance);
  assert.ok(alternative.path.some(p=>distance(p,scene.route[0])<1e-6));
  const origin={pose:routePose(scene.route,0),meters:0};
  const obstruction={...scene.mirrors[0],...first.exit[1]};
  const blocked=new RoutePlanner({...scene,mirrors:[obstruction]});
  assert.ok(blocked.spur(first).every(p=>blocked.clear(p)));
  assert.equal(blocked.plan(origin,first),null,'出站路径被挡，不得发车');
  assert.ok(blocked.plan(origin,last));
});

test('无可达水位时保持停车，恢复通行后可从原断点或充电泊位重新调度',()=>{
  for(const batteryFirst of [false,true]) {
    const scene=createDemo();
    scene.service={...scene.service,initialWaterL:0,initialEnergyKWh:batteryFirst?20:180};
    const water=scene.service.stations.filter(st=>st.kind==='water');
    for(const st of water)st.enabled=false;
    const trial=new CleaningTrial(scene,['navigation','service']);
    if(batteryFirst) {
      simulate(trial,awaiting);
      trial.confirmService();
      trial.advanceService(1e6);
    } else trial.step(.1,[]);
    const stopped=trial.snapshot();
    assert.equal(stopped.service.phase,'blocked');
    assert.equal(stopped.service.canRetry,true);
    assert.equal(trial.service.retry(trial),false);
    assert.match(trial.service.reason,/补水位/);
    assert.deepEqual(trial.pose,stopped.pose);
    for(const st of water)st.enabled=true;
    trial.pose={...stopped.pose,x:stopped.pose.x+.25};
    assert.equal(trial.service.retry(trial),false,'离开断点后不能瞬移或重新派车');
    trial.pose={...stopped.pose};
    assert.equal(trial.service.retry(trial),true);
    assert.equal(trial.service.snapshot().canRetry,false);
    const parked=simulate(trial,awaiting);
    assert.equal(parked.service.stationId,batteryFirst?'yard-water-2':'yard-water-1');
  }
});

test('两道水电都充足时不因单面换镜而调度，预算与实际库存分开记账',()=>{
  const scene=createDemo('large',[{id:'a',fromM:0,mirrorSide:'right'},{id:'b',fromM:16,mirrorSide:'right'}]);
  scene.mirrors=scene.mirrors.slice(0,2);
  const trial=new CleaningTrial(scene,all),start=trial.snapshot().service;
  const budgets=new Set();
  const end=simulate(trial,s=>s.done,s=>{
    assert.equal(s.service.phase,'work');
    budgets.add(s.service.budget.section);
    assert.ok(Math.abs(start.waterL-s.service.waterL-(scene.service.waterLPerM2??.8)*s.estimatedAreaM2)<1e-6);
  });
  assert.equal(end.completedIds.length,2);
  assert.equal(end.service.completedStops,0);
  assert.deepEqual([...budgets],['a','b']);
});

test('整道超过满载能力时不发车，不反复返站，纯行驶不预扣洗镜水量',()=>{
  for(const resource of [{waterLPerM2:80},{washKWhPerM2:2}]) {
    const scene=createDemo();
    Object.assign(scene.service,resource,{initialWaterL:9000,initialEnergyKWh:220});
    const trial=new CleaningTrial(scene,all);
    const s=trial.step(.3,scene.mirrors);
    assert.equal(s.service.phase,'blocked');
    assert.match(s.service.reason,/满载/);
    assert.equal(s.meters,0);
    assert.equal(s.service.completedStops,0);
    const drive=new CleaningTrial(scene,['navigation','service']).step(.2,[]);
    assert.ok(drive.meters>0);
    assert.equal(drive.service.budget.waterL,0);
    assert.equal(drive.service.waterL,9000);
  }
});

test('低电但未触及储备时预充，过低的目标电量也须覆盖整道及返程',()=>{
  const scene=createDemo();
  scene.mirrors=scene.mirrors.slice(0,2);
  Object.assign(scene.service,{initialEnergyKWh:29,chargeTargetSoc:.121,autoConfirm:true});
  const trial=new CleaningTrial(scene,all);
  const first=trial.step(.1,scene.mirrors);
  assert.equal(first.service.kind,'battery');
  assert.ok(first.service.energyKWh>first.service.energyReserveKWh);
  assert.ok(first.service.energyKWh<first.service.budget.requiredEnergyKWh);
  const atBay=simulate(trial,s=>s.service.phase==='charging');
  assert.ok(atBay.service.energyKWh<atBay.service.budget.requiredEnergyKWh);
  trial.advanceService(1200);
  const arrived=simulate(trial,atWork);
  assert.ok(arrived.service.energyKWh>=arrived.service.budget.requiredEnergyKWh);
  const end=simulate(trial,s=>s.done);
  assert.equal(end.service.completedStops,1);
  assert.equal(end.completedIds.length,2);
  assert.ok(end.service.energyKWh>=end.service.energyReserveKWh);
});

test('入道后意外跌入储备不弃洗，若物理库存耗尽则原地停机',()=>{
  const scene=createDemo(),trial=new CleaningTrial(scene,all);
  simulate(trial,s=>s.cleanedAreaM2>1);
  trial.service.waterL=100;
  const s=simulate(trial,s=>s.completedIds.length===1);
  assert.equal(s.service.phase,'work');
  assert.equal(s.service.completedStops,0);
  trial.service.waterL=0;
  const engine=new Engine(scene);
  let state=s;
  for(let i=0;i<900 && state.service.phase==='work';i++)
    state=trial.step(.1,engine.near(state.pose.x,state.pose.y).values());
  assert.equal(state.service.phase,'blocked');
  assert.match(state.service.reason,/耗尽/);
  assert.equal(state.service.stationId,null);
  assert.deepEqual(trial.step(1,[]).pose,state.pose);
});
