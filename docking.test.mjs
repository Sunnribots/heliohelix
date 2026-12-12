import test from 'node:test';
import assert from 'node:assert/strict';
import {DockingTrial,normalizeDocking,parkingAlignment} from './docking.mjs';
import {buildServiceStations} from './dock-view.mjs';
import {createDemo} from './scene.mjs';
import {PerspectiveCamera,Scene,Texture,Vector3} from './vendor/three.module.min.js';
import {YardView} from './view.mjs';

const veh={length:8.8,width:2.5,chargePort:{x:.66,y:1.245,z:1.05,yaw:Math.PI/2},battery:{capacityKWh:240,initialSoc:.4}};
const origin={x:27,y:-17,z:2.4,yaw:1.9};
const trial=(options,vehicle=veh)=>new DockingTrial(vehicle,origin,options);
function waitFor(d,phase) {
  let state=d.snapshot();
  for(let i=0;i<1400 && state.phase!==phase && state.phase!=='fault';i++) state=d.step(.05);
  assert.equal(state.phase,phase,JSON.stringify(state));
  return state;
}

test('rotated service bay uses the actual socket transform and corrects a lateral entry offset',()=>{
  const d=trial({bayPose:{x:3.2,y:-1,z:.3,yaw:-.5}});
  const idle=d.step(10); assert.equal(idle.phase,'idle'); assert.equal(idle.powerKW,0);
  const start=d.start(), align=waitFor(d,'align');
  assert.ok(start.positionErrorM>5 && align.positionErrorM<2 && align.positionErrorM>.5);
  const settle=waitFor(d,'settle');
  assert.equal(settle.powerKW,0); assert.equal(settle.plugged,false); assert.equal(settle.speedMps,0);
  assert.ok(settle.positionErrorM<=d.config.positionToleranceM && settle.headingErrorRad<=d.config.headingToleranceRad);
  const connect=waitFor(d,'awaiting-connection'); assert.equal(connect.powerKW,0);
  const waiting=d.step(1e6); assert.equal(waiting.phase,'awaiting-connection'); assert.equal(waiting.plugFraction,0); assert.equal(waiting.storedKWh,96);
  const charging=d.confirmConnection(); assert.ok(charging.plugged); assert.equal(charging.powerKW,120);
  const before=charging.storedKWh, later=d.step(600);
  assert.ok(Math.abs(later.storedKWh-before-120*.94/6)<1e-8);
  const full=d.step(20*3600); assert.equal(full.phase,'full'); assert.equal(full.soc,1); assert.equal(full.powerKW,0);
  assert.equal(d.step(600).storedKWh,240);
});

test('exit cancels pending human connection or energized charging, retries preserve battery energy',()=>{
  const d=trial(); d.start(); waitFor(d,'awaiting-connection'); d.step(.4);
  const off=d.disconnect(); assert.equal(off.plugFraction,0); assert.equal(off.powerKW,0); assert.equal(d.step(25).phase,'disconnected');
  d.start(); waitFor(d,'awaiting-connection'); d.confirmConnection(); const energy=d.step(600).storedKWh;
  d.disconnect(); assert.equal(d.step(600).storedKWh,energy); const retried=d.start(); assert.equal(retried.storedKWh,energy); assert.equal(retried.deliveredKWh,0);
  assert.equal(d.start().phase,'approach');
});

test('standalone parking steers from relative bay measurements without moving the body to the reported pose',()=>{
  const d=trial(),other=trial();
  const start=d.start();other.start();
  const receiver=d.baySensor;
  const sample=receiver(start.pose,d.station.bay);
  assert.equal(sample.x,-6);assert.equal(sample.y,-.22);
  d.baySensor=(pose,bay)=>({...receiver(pose,bay),y:.22});
  const steered=d.step(.05),normal=other.step(.05);
  assert.ok(steered.pose.yaw<normal.pose.yaw);
  assert.ok(Math.abs(Math.hypot(steered.pose.x-start.pose.x,steered.pose.y-start.pose.y)-.05)<1e-9);
  d.baySensor=()=>null;
  const stopped=d.step(2);
  assert.equal(stopped.phase,'fault');assert.equal(stopped.speedMps,0);
  assert.deepEqual(stopped.pose,steered.pose);
});

test('lost bay or wheel feedback stops the standalone approach and charging, external service packets remain independent',()=>{
  for(const key of ['bayOffline','wheelLost']) {
    const feedback={[key]:true},d=new DockingTrial(veh,origin,{},feedback);
    const start=d.start(),stop=d.step(2);
    assert.equal(stop.phase,'fault');assert.deepEqual(stop.pose,start.pose);assert.equal(stop.speedMps,0);
    d.start();
    const packet={pose:origin,speedMps:0};
    assert.equal(d.step(2,packet).phase,'awaiting-connection');
    assert.equal(d.confirmConnection().phase,'charging');
    assert.ok(d.step(1,packet).deliveredKWh>0);
    d.disconnect();feedback[key]=false;d.start();
    waitFor(d,'awaiting-connection');
    const before=d.confirmConnection();assert.equal(before.phase,'charging');
    feedback[key]=true;
    const off=d.step(60);
    assert.equal(off.phase,'fault');assert.equal(off.powerKW,0);
    assert.equal(off.plugged,false);assert.equal(off.storedKWh,before.storedKWh);
  }
  const distant=trial({entryDistanceM:9});distant.start();
  assert.equal(distant.step(.1).phase,'fault');
});

test('moving, misoriented or vertically offset sockets cannot be energized',()=>{
  const high=trial({stationPort:{...veh.chargePort,z:1.45,yaw:-Math.PI/2}}); high.start();
  const rejected=high.step(45); assert.equal(rejected.phase,'fault'); assert.equal(rejected.plugged,false); assert.equal(rejected.storedKWh,96);
  const d=trial(); d.start(); waitFor(d,'settle'); const parked=d.snapshot().pose;
  assert.notEqual(d.step(5,{pose:parked,speedMps:.25}).phase,'charging');
  assert.equal(d.step(3,{pose:{...parked,yaw:parked.yaw+.18},speedMps:0}).powerKW,0);
  const docked=d.step(4,{pose:parked,speedMps:0}); assert.equal(docked.phase,'awaiting-connection'); assert.equal(d.confirmConnection().phase,'charging');
  const off=d.step(0,{pose:parked,speedMps:.05}); assert.equal(off.phase,'fault'); assert.equal(off.powerKW,0); assert.equal(off.plugged,false);
});

test('invalid configuration is rejected and full battery never draws current',()=>{
  assert.equal(normalizeDocking(null),null); assert.throws(()=>normalizeDocking({efficiency:1.4})); assert.throws(()=>normalizeDocking({entryYawRad:NaN}));
  assert.throws(()=>trial({}, {...veh,chargePort:null}));
  const d=trial({}, {...veh,battery:{...veh.battery,initialSoc:1}}); d.start();
  assert.equal(d.step(60).phase,'awaiting-connection'); assert.equal(d.confirmConnection().phase,'full'); assert.equal(d.snapshot().deliveredKWh,0); assert.equal(d.snapshot().powerKW,0);
});

test('an instantaneous moving sample resets the full stationary dwell before the operator can connect',()=>{
  const d=trial({settleSeconds:1}); d.start();const parked={pose:{...origin},speedMps:0};
  assert.equal(d.step(.8,parked).phase,'settle');assert.equal(d.confirmConnection().plugged,false);
  assert.equal(d.step(0,{...parked,speedMps:-.03}).phase,'align');
  assert.equal(d.step(.5,parked).phase,'settle');assert.equal(d.step(.49,parked).phase,'settle');
  assert.equal(d.step(.03,parked).phase,'awaiting-connection');assert.equal(d.step(600,parked).storedKWh,96);
  assert.equal(d.confirmConnection().phase,'charging');
  assert.ok(Math.abs(d.step(10,parked).deliveredKWh-120*.94*10/3600)<1e-10);
  assert.equal(d.step(0,{pose:{...origin,z:origin.z+.06},speedMps:0}).phase,'fault');
});

test('charging with a huge time step saturates, and externally observed charging fails closed on missing or invalid input',()=>{
  const parked={pose:origin,speedMps:0};
  for(const loss of ['missing','invalid']) {
    const d=trial(); d.start(); assert.equal(d.step(2,parked).phase,'awaiting-connection'); assert.equal(d.confirmConnection().phase,'charging');
    const before=d.snapshot().storedKWh;
    if(loss==='missing') d.step(10);
    else assert.throws(()=>d.step(0,{pose:origin,speedMps:NaN}));
    const s=d.snapshot(); assert.equal(s.phase,'fault'); assert.equal(s.powerKW,0); assert.equal(s.storedKWh,before);
  }
  const huge=trial(); huge.start(); assert.equal(huge.step(Number.MAX_VALUE).phase,'awaiting-connection'); huge.confirmConnection(); assert.equal(huge.step(Number.MAX_VALUE).storedKWh,240);
});

test('out-of-map local and transformed charging ports or entry positions fail at configuration time',()=>{
  assert.throws(()=>trial({stationPort:{x:Number.MAX_VALUE,y:0,yaw:0}}));
  assert.throws(()=>trial({entryDistanceM:Number.MAX_VALUE}));
  assert.throws(()=>new DockingTrial(veh,{x:16383,y:0,z:0,yaw:0},{bayPose:{x:2,y:0,yaw:0}}));
});

test('task arrival keeps its world pose and SOC until explicit manual connection or battery replacement',()=>{
  const d=trial();const low=16.25;
  const entered=d.start({pose:{...origin},storedKWh:low});assert.deepEqual(entered.pose,origin);assert.equal(entered.storedKWh,low);
  assert.equal(d.confirmSwap().storedKWh,low);assert.equal(d.confirmConnection().plugged,false);
  const ready=d.step(40);assert.equal(ready.phase,'awaiting-connection');assert.equal(ready.storedKWh,low);
  const swapped=d.confirmSwap();assert.equal(swapped.storedKWh,240);assert.equal(swapped.plugged,false);assert.equal(swapped.deliveredKWh,0);
  d.disconnect();assert.throws(()=>d.start({pose:origin,storedKWh:241}));
});

test('task alignment uses installed bay normal, vehicle socket transform, and measured stop speed',()=>{
  const ok=parkingAlignment(veh,origin,origin,{},0);assert.equal(ok.aligned,true);assert.ok(ok.positionErrorM<1e-10);
  assert.equal(parkingAlignment(veh,origin,origin,{},.1).aligned,false);
  assert.equal(parkingAlignment(veh,origin,{...origin,yaw:origin.yaw+.2},{},0).aligned,false);
  assert.equal(parkingAlignment(veh,origin,origin,{stationPort:{...veh.chargePort,z:1.20,yaw:-Math.PI/2}},0).aligned,false);
});

test('vehicle-sized drive-through nest and multiple water stations are attached at their configured bays',()=>{
  const config=createDemo(), scene=new Scene();
  const stations=['battery','water','water'].map((kind,i)=>({id:kind+i,label:'试验位'+i,kind,
    bay:{x:i*28,y:9,z:.1*i,yaw:.34},access:[{x:i*28-12,y:7,z:0},{x:i*28,y:9,z:.1*i}]}));
  const views=buildServiceStations(scene,{...config,service:{stations}});
  assert.deepEqual([...views.keys()],['battery0','water1','water2']);
  assert.equal(scene.children.filter(g=>g.name.startsWith('补水位')).length,2);
  assert.equal(scene.children.filter(g=>g.name.startsWith('接入道路')).length,3);
  const dock=views.get('battery0'), group=dock.group,clear=group.userData.clearance;
  assert.ok(clear.length>=config.vehicle.length+4 && clear.vehicleTop>config.vehicle.height);
  assert.ok(clear.doorWidth>=clear.vehicleWidth+1.6 && clear.clearHeight>=clear.vehicleTop+1);
  for(const label of ['entry jamb','exit jamb','door lintel'])assert.equal(group.children.filter(c=>c.name===label).length,2);
  assert.equal(group.position.x,stations[0].bay.x);assert.equal(group.rotation.z,stations[0].bay.yaw);
  dock.update({phase:'charging',plugged:true,powerKW:120});assert.equal(dock.connected.visible,true);assert.equal(dock.stowed.visible,false);
  dock.reset();assert.equal(group.visible,true);assert.equal(dock.connected.visible,false);assert.equal(dock.stowed.visible,true);
  // Disposable simulation resources are owned by the stand-alone DockView; persistent station views reset in place.
  const assets=new Set(), freed=new Map();dock.lamp.map=new Texture();
  group.traverse(node=>{if(node.geometry)assets.add(node.geometry);if(node.material)assets.add(node.material);if(node.material?.map)assets.add(node.material.map);});
  for(const asset of assets)asset.addEventListener('dispose',()=>freed.set(asset,(freed.get(asset)??0)+1));
  dock.dispose();dock.dispose();assert.equal(scene.children.includes(group),false);assert.equal(freed.size,assets.size);
  assert.ok([...freed.values()].every(n=>n===1));
});


test('station focus frames both the parking facility and final access on narrow and wide screens',()=>{
  const config=createDemo(), station={id:'b',kind:'battery',bay:{x:29,y:40,z:1,yaw:0},access:[{x:-10,y:40,z:1},{x:29,y:40,z:1}]};
  for(const aspect of [.66,1.8]) {
    const camera=new PerspectiveCamera(41,aspect,.1,3500); camera.up.set(0,0,1);
    const view=Object.assign(Object.create(YardView.prototype),{config,stationViews:new Map(),target:new Vector3(),camera,
      scheduleRender(){},pose:{x:0,y:0,z:0,yaw:0}});
    view.focusServiceStation(station);camera.updateMatrixWorld();assert.equal(view.follow,false);
    for(const p of [[15,37,1],[15,43,1],[36,36,1],[36,44,7.2],[22,44,7.2]]) {
      const point=new Vector3(...p).project(camera);assert.ok(Math.abs(point.x)<1 && Math.abs(point.y)<1);
    }
    view.preset('top');assert.equal(view.follow,true);assert.equal(view.focusedStation,null);
  }
});
