import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createDemo,importScene,withSwapStations} from './scene.mjs';
import {SwapTrial,SwapVisit,relativeBayPose} from './swap-station.mjs';
import {SwapStorage} from './storage.mjs';
import {departureScene} from './service.mjs';
import {withWashDesign} from './wash-design.mjs';
import {CleaningTrial,INTERACTIONS} from './interactions.mjs';
import {Engine} from './engine.mjs';

const station=scene=>scene.service.stations.find(s=>s.kind==='battery');
const yard=storage=>withSwapStations(createDemo('large',undefined,{serviceDemo:true}),storage);
const distance=(a,b)=>Math.hypot(b.x-a.x,b.y-a.y);

test('导入换电站保留原有进出站路线和单口限额，旧电池位仍可充电',()=>{
  const {route,service}=createDemo();
  const doc={schema:'heliohelix.scene.v1',route,mirrors:[],service};
  const old=importScene(doc);
  assert.equal(old.service.swap,undefined);
  const converted=withSwapStations(old);
  assert.deepEqual(station(old).access,station(converted).access);
  assert.deepEqual(station(old).exit,station(converted).exit);
  assert.match(station(converted).label,/换电站/);
  const bay=station(doc);
  Object.assign(bay,{kind:'swap',ports:2,rate:50,pack_kwh:240});
  const scene=importScene(doc);
  assert.equal(scene.service.swap.storage.chargeKW,100);
  assert.equal(scene.service.swap.storage.ports,2);
  assert.equal(station(scene).id,station(old).id);
  bay.pack_kwh=180;
  assert.throws(()=>importScene(doc),/容量/);
});

test('独立换电演练通过旋转泊位，双侧锁止并清场后一次交割并前进出站',()=>{
  const scene=yard(),bay=station(scene),trial=new SwapTrial(scene,bay);
  let s=trial.start();
  const old=s.storedKWh,full=scene.vehicle.battery.capacityKWh,phases=new Set();
  assert.equal(s.phase,'entry');
  assert.ok(relativeBayPose(s.pose,bay.bay).x<0);
  for(let i=0;i<2000 && s.phase!=='complete';i++) {
    const p=s.pose;
    s=trial.step(.05);
    assert.notEqual(s.phase,'fault',s.label);
    assert.ok((s.pose.x-p.x)*Math.cos(p.yaw)+(s.pose.y-p.y)*Math.sin(p.yaw)>=-1e-8);
    assert.equal(s.plugged,false);
    if(s.phase==='swap') {
      phases.add(s.swap.phase);
      assert.equal(s.speedMps,0);
      assert.ok(distance(s.pose,bay.bay)<.01);
      assert.equal(s.storedKWh,old);
      assert.equal(s.storage.swaps,0);
    }
    if(s.phase==='exit') {
      assert.ok(s.swap.done && s.swap.locked && s.swap.onVehicle==='new');
      assert.ok(s.swap.robots.every(r=>Math.abs(r.y-r.railY)<1e-6 && Math.abs(r.x-r.homeX)<1e-6));
      assert.equal(s.storedKWh,full);
    }
  }
  for(const name of ['a-unlock','a-park','b-lock','b-park','verify'])assert.ok(phases.has(name),name);
  assert.equal(s.phase,'complete');
  assert.ok(distance(s.pose,bay.bay)>1);
  assert.equal(s.deliveredKWh,full-old);
  assert.equal(s.storage.swaps,1);
  assert.equal(s.storage.returnedKWh,old);
  assert.equal(s.storage.issuedKWh,full);
  assert.equal(trial.step(60).storage.swaps,1);
});

test('无整套满包则停车等待，调节余电补齐库存后自动换电',()=>{
  const scene=yard({initialKWh:[239],efficiency:1,source:'单测余电时段',
    fields:[{id:'yard',intervals:[{fromS:60,toS:120,surplusKW:120}]}]});
  const trial=new SwapTrial(scene,station(scene));
  trial.start();
  const wait=trial.step(45);
  assert.equal(wait.phase,'swap');
  assert.equal(wait.swap.phase,'wait-stock');
  assert.equal(wait.swap.elapsedS,0);
  assert.ok(wait.swap.locked && wait.swap.onVehicle==='old');
  assert.equal(wait.storage.readySets,0);
  assert.ok(wait.swap.robots.every(r=>!r.load));
  const charging=trial.step(30);
  assert.equal(charging.swap.phase,'wait-stock');
  assert.deepEqual(charging.pose,wait.pose);
  assert.deepEqual(charging.swap.robots,wait.swap.robots);
  assert.ok(charging.storage.storedKWh>239 && charging.storage.storedKWh<240);
  assert.equal(charging.storage.issuedKWh,0);
  const done=trial.step(140);
  assert.equal(done.phase,'complete',done.label);
  assert.equal(done.storage.swaps,1);
  assert.equal(done.storedKWh,240);
});

test('换电位传感器故障和独立净空否决均不能交割备包',()=>{
  const scene=yard(),bay=station(scene),reading=relativeBayPose(bay.bay,bay.bay);
  for(const clear of [true,false]) {
    const storage=new SwapStorage(scene.service.swap.storage,scene.vehicle.battery.capacityKWh);
    const visit=new SwapVisit(scene.vehicle,bay,storage,32,f=>f.phase==='b-lock'?null:f);
    const s=visit.step(90,reading,0,clear);
    assert.ok(s.fault && !s.done && s.newKWh===null);
    assert.equal(s.feedback,null);
    assert.equal(s.onVehicle,clear?null:'old');
    assert.deepEqual(visit.step(10,reading,0),s);
    assert.equal(storage.snapshot().swaps,0);
    assert.equal(storage.snapshot().readySets,1);
  }
  const visit=new SwapVisit(scene.vehicle,bay,new SwapStorage(scene.service.swap.storage),32);
  assert.equal(visit.snapshot().feedback,null);
  const done=visit.step(90,reading,0);
  assert.equal(done.feedback.phase,'verify');
  assert.ok(done.feedback.seq>0 && done.feedback.aligned && done.feedback.robots.length===4);
  assert.ok(done.feedback.robots.every(r=>r.parked && r.locked && !r.released));
  assert.ok(done.done && done.newKWh===scene.vehicle.battery.capacityKWh);
  assert.deepEqual(visit.step(90,reading,0),done);
  assert.equal(done.storage.swaps,1);
});

function runSupply(scene,expectedCleaned) {
  const engine=new Engine(scene);
  const trial=new CleaningTrial(scene,INTERACTIONS.map(m=>m.id),{observer:engine.observer});
  let s=trial.snapshot(),stopPose,swapped=false,filled=false,returned=false;
  const capacity=scene.vehicle.battery.capacityKWh;
  for(let i=0;i<40000 && !s.done;i++) {
    const before=s,{x,y,yaw}=before.pose;
    s=trial.step(.1,engine.near(x,y).values());
    const t=s.service;
    assert.notEqual(t.phase,'blocked',t.reason);
    assert.equal(t.chargeSeconds,0);
    assert.ok(!t.canConfirm && !t.canDisconnect);
    if(t.phase!=='work') {
      assert.equal(s.completedIds.length,expectedCleaned);
      assert.equal(s.armMode,'stowed');
      assert.equal(s.meters,before.meters);
      assert.ok((s.pose.x-x)*Math.cos(yaw)+(s.pose.y-y)*Math.sin(yaw)>=-1e-7);
      assert.ok(distance(before.pose,s.pose)<=scene.vehicle.drive.cruiseMps*.1+.001);
    }
    if(t.phase==='swap') {
      stopPose??=s.pose;
      assert.equal(t.stationId,station(scene).id);
      assert.equal(t.swap.fault,null);
      assert.equal(t.storage.swaps,0);
      assert.equal(distance(stopPose,s.pose),0);
    }
    if(before.service.phase==='swap' && t.phase!=='swap') {
      assert.ok(!swapped && stopPose);
      assert.equal(t.energyKWh,capacity);
      assert.equal(t.storage.swaps,1);
      assert.equal(t.storage.returnedKWh,before.service.swap.oldKWh);
      assert.equal(t.completedStops,1);
      swapped=true;
    }
    if(t.filling) {
      assert.ok(swapped && distance(stopPose,s.pose)>1);
      assert.equal(t.nozzleProgress,1);
      assert.equal(t.nozzleAlignment,1);
      filled=true;
    }
    if(t.phase==='returning') {
      assert.ok(filled);
      assert.equal(t.completedStops,2);
      assert.equal(t.nozzleProgress,0);
      assert.equal(t.waterL,t.waterCapacityL);
    }
    if(before.service.phase==='returning' && t.phase==='work') {
      assert.equal(s.meters,before.service.resumeM??before.meters);
      returned=true;
    }
    if(returned && s.completedIds.length>expectedCleaned)break;
    if(s.continuation==='extend'||s.continuation==='lane')s=trial.resume();
  }
  assert.ok(swapped && filled && returned,'未完成换电、补水和回道');
  assert.equal(s.service.storage.swaps,1);
  assert.equal(s.service.completedStops,2);
  assert.deepEqual(s.completedIds,scene.mirrors.slice(0,expectedCleaned+1).map(m=>m.id));
  return s;
}

test('厂内低水低电工单依次自动换电、注水，返回起点再清洗首面',()=>{
  const scene=yard();
  scene.service={...scene.service,initialWaterL:0,initialEnergyKWh:28,autoConfirm:true,fillLPerS:80};
  runSupply(scene,0);
});

test('德令哈 50 MW 连续换镜构型在第 58 环结束后换电补水，接续第 59 环首面',
  {skip:!process.env.HELIO_MULTI_FIELD},()=>{
    const original=importScene(JSON.parse(readFileSync(process.env.HELIO_MULTI_FIELD)));
    const scene=withSwapStations(withWashDesign(departureScene(original,'exercise'),'efficient'));
    assert.equal(scene.vehicle.arm.strokeM,1.9);
    assert.equal(scene.service.autoConfirm,true);
    assert.equal(runSupply(scene,5).workSection,'east-59');
  });
