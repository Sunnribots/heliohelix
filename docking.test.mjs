import test from 'node:test';
import assert from 'node:assert/strict';
import {DockingTrial,normalizeDocking} from './docking.mjs';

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
  const connect=waitFor(d,'connect'); assert.equal(connect.powerKW,0);
  const inserting=d.step(.35); assert.ok(inserting.plugFraction>0 && inserting.plugFraction<1 && !inserting.plugged);
  const charging=waitFor(d,'charging'); assert.ok(charging.plugged); assert.equal(charging.powerKW,120);
  const before=charging.storedKWh, later=d.step(600);
  assert.ok(Math.abs(later.storedKWh-before-120*.94/6)<1e-8);
  const full=d.step(20*3600); assert.equal(full.phase,'full'); assert.equal(full.soc,1); assert.equal(full.powerKW,0);
  assert.equal(d.step(600).storedKWh,240);
});

test('unplug cancels insertion or energized charging, retries preserve battery energy',()=>{
  const d=trial(); d.start(); waitFor(d,'connect'); d.step(.4);
  const off=d.disconnect(); assert.equal(off.plugFraction,0); assert.equal(off.powerKW,0); assert.equal(d.step(25).phase,'disconnected');
  d.start(); waitFor(d,'charging'); const energy=d.step(600).storedKWh;
  d.disconnect(); assert.equal(d.step(600).storedKWh,energy); const retried=d.start(); assert.equal(retried.storedKWh,energy); assert.equal(retried.deliveredKWh,0);
  assert.equal(d.start().phase,'approach');
});

test('moving, misoriented or vertically offset sockets cannot be energized',()=>{
  const high=trial({stationPort:{...veh.chargePort,z:1.45,yaw:-Math.PI/2}}); high.start();
  const rejected=high.step(45); assert.equal(rejected.phase,'fault'); assert.equal(rejected.plugged,false); assert.equal(rejected.storedKWh,96);
  const d=trial(); d.start(); waitFor(d,'settle'); const parked=d.snapshot().pose;
  assert.notEqual(d.step(5,{pose:parked,speedMps:.25}).phase,'charging');
  assert.equal(d.step(3,{pose:{...parked,yaw:parked.yaw+.18},speedMps:0}).powerKW,0);
  const docked=d.step(4,{pose:parked,speedMps:0}); assert.equal(docked.phase,'charging');
  const off=d.step(0,{pose:parked,speedMps:.05}); assert.equal(off.phase,'fault'); assert.equal(off.powerKW,0); assert.equal(off.plugged,false);
});

test('invalid configuration is rejected and full battery never draws current',()=>{
  assert.equal(normalizeDocking(null),null); assert.throws(()=>normalizeDocking({efficiency:1.4})); assert.throws(()=>normalizeDocking({entryYawRad:NaN}));
  assert.throws(()=>trial({}, {...veh,chargePort:null}));
  const d=trial({}, {...veh,battery:{...veh.battery,initialSoc:1}}); d.start();
  assert.equal(d.step(60).phase,'full'); assert.equal(d.snapshot().deliveredKWh,0); assert.equal(d.snapshot().powerKW,0);
});

test('an instantaneous moving sample resets the full stationary dwell and charge starts exactly after insertion',()=>{
  const d=trial({settleSeconds:1,insertionSeconds:2}); d.start();
  const parked={pose:{...origin},speedMps:0};
  assert.equal(d.step(.8,parked).phase,'settle');
  assert.equal(d.step(0,{...parked,speedMps:-.03}).phase,'align');
  assert.equal(d.step(.5,parked).phase,'settle');
  assert.equal(d.step(.49,parked).phase,'settle');
  const early=d.step(.03,parked); assert.equal(early.phase,'connect');
  assert.ok(Math.abs(early.plugFraction-.01)<1e-9); assert.equal(early.storedKWh,96);
  const charged=d.step(11.98,parked); assert.equal(charged.phase,'charging');
  assert.ok(Math.abs(charged.deliveredKWh-120*.94*10/3600)<1e-10);
  assert.equal(d.step(0,{pose:{...origin,z:origin.z+.06},speedMps:0}).phase,'fault');
});

test('charging with a huge time step saturates, and externally observed charging fails closed on missing or invalid input',()=>{
  const parked={pose:origin,speedMps:0};
  for(const loss of ['missing','invalid']) {
    const d=trial(); d.start(); assert.equal(d.step(2,parked).phase,'charging');
    const before=d.snapshot().storedKWh;
    if(loss==='missing') d.step(10);
    else assert.throws(()=>d.step(0,{pose:origin,speedMps:NaN}));
    const s=d.snapshot(); assert.equal(s.phase,'fault'); assert.equal(s.powerKW,0); assert.equal(s.storedKWh,before);
  }
  const huge=trial(); huge.start(); assert.equal(huge.step(Number.MAX_VALUE).storedKWh,240);
});

test('out-of-map local and transformed charging ports or entry positions fail at configuration time',()=>{
  assert.throws(()=>trial({stationPort:{x:Number.MAX_VALUE,y:0,yaw:0}}));
  assert.throws(()=>trial({entryDistanceM:Number.MAX_VALUE}));
  assert.throws(()=>new DockingTrial(veh,{x:16383,y:0,z:0,yaw:0},{bayPose:{x:2,y:0,yaw:0}}));
});
