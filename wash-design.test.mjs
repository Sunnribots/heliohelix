import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createDemo,importScene} from './scene.mjs';
import {withWashDesign} from './wash-design.mjs';
import {measureDesign} from './design-trial.mjs';

test('比较方案共用工单和道路，缩短全缩销距后保持全伸长度和执行器上限',()=>{
  const ref=createDemo(),prior=structuredClone(ref);
  const base=withWashDesign(ref,'long'),opt=withWashDesign(ref,'efficient');
  const a=base.vehicle.arm,b=opt.vehicle.arm;
  assert.deepEqual(ref,prior);
  assert.equal(withWashDesign(ref,'standard'),ref);
  assert.equal(opt.mirrors,ref.mirrors);
  assert.equal(opt.road,ref.road);
  assert.equal(opt.route,ref.route);
  assert.equal(opt.sensors,ref.sensors);
  assert.ok(Math.abs(a.pinLength+a.strokeM-b.pinLength-b.strokeM)<1e-8);
  assert.equal(b.pinLength,3.43);
  assert.equal(b.strokeM,1.9);
  assert.equal(opt.vehicle.transportWidth,base.vehicle.transportWidth);
  assert.deepEqual(b.servo,{...a.servo,slideStiffnessNpm:a.servo.slideStiffnessNpm*4,
    slideDampingNsPm:a.servo.slideDampingNsPm*2});
  assert.equal(withWashDesign(ref,'compact').vehicle.transportWidth,3.11);
  const slow=createDemo();
  slow.vehicle.arm.servo.maxSlideForceN=35;
  assert.deepEqual(withWashDesign(slow,'efficient').vehicle.arm.servo,slow.vehicle.arm.servo);
  assert.throws(()=>withWashDesign(ref,'unknown'));
});

const file=process.env.HELIO_SINGLE_FIELD;
for(const period of ['day','night'])test('第 59 环连续换镜 · '+period,{skip:!file},t=>{
  const scene=importScene(JSON.parse(readFileSync(file)));
  const r=measureDesign(scene,'efficient',period);
  t.diagnostic(JSON.stringify(r));
  assert.ok(r.eligible);
  assert.equal(r.completed,18);
  assert.equal(r.transfers,17);
  assert.ok(r.remainingM>0);
  assert.ok(r.meanStandoffM>3.7 && r.meanStandoffM<4.35 && r.meanWashExtensionM<.73);
  assert.ok(r.minTransferGapM>=scene.vehicle.arm.servo.transferClearanceM);
  assert.ok(r.peakSlideSpeed<=scene.vehicle.arm.servo.maxSlideSpeedMps);
  assert.ok(r.peakForceN<=220 && r.peakForceN>0);
  assert.ok(r.peakAcceleration<=scene.vehicle.arm.servo.maxSlideForceN/scene.vehicle.arm.servo.slideMassKg+.001);
  assert.ok(r.areaM2===365.4 && r.timeS<500);
});
