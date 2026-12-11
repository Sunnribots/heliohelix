import test from 'node:test';
import assert from 'node:assert/strict';
import {ARM_MODES, armPose, normalizeArm} from './arm-geometry.mjs';
import {createDemo, importScene} from './scene.mjs';

const vehicle = {arm: normalizeArm()};
const distance = (a,b) => Math.hypot(a.x-b.x,a.y-b.y,a.z-b.z);
function close(actual, expected, tolerance = 1e-9) {
  assert.ok(Math.abs(actual-expected) <= tolerance, `${actual} differs from ${expected}`);
}
test('all five poses preserve shoulder/wrist pin distance, offset and roller dimensions', () => {
  for (const mode of ARM_MODES) {
    const p = armPose(vehicle,mode);
    close(distance(p.shoulder,p.wrist),3.530);
    close(distance(p.brushCenter,p.wrist),.300);
    close(distance(p.brushA,p.brushB),2.8);
    close(p.brushRadius,.150);
    close(p.shoulder.z,3.785);
    const n = {x:p.brushCenter.x-p.wrist.x,y:p.brushCenter.y-p.wrist.y,z:p.brushCenter.z-p.wrist.z};
    close(p.axis.x*n.x+p.axis.y*n.y+p.axis.z*n.z,0);
  }
});
test('Rev C C_02 nominal low and high band endpoints match the rounded H/S table', () => {
  const referenceHalfWidth=2.70/2; // S measured from the referenced track outer edge.
  const bands = [
    {band:'low',height:[.776,2.155,3.534],edge:[1.859,2.103,2.346],pitch:-26.6},
    {band:'high',height:[2.757,4.136,5.515],edge:[2.209,2.452,2.695],pitch:6.6}
  ];
  for (const {band,height,edge,pitch} of bands) {
    const right=armPose(vehicle,'right-'+band),left=armPose(vehicle,'left-'+band);
    for (const [i,name] of ['brushA','brushCenter','brushB'].entries()) {
      const p=right[name], q=left[name];
      close(p.z,height[i],.001);
      close(-p.y-referenceHalfWidth,edge[i],.0015);
      close(p.z,q.z); close(p.x,q.x); close(p.y,-q.y);
    }
    close(right.pitch * 180 / Math.PI,pitch,.1);
  }
});
test('C_01 stowed arm points aft; roller is transverse at 38 degrees', () => {
  const p = armPose(vehicle,'stowed');
  assert.ok(p.wrist.x < p.shoulder.x && p.brushCenter.x < p.wrist.x);
  close(p.pitch * 180 / Math.PI,-36);
  close(Math.asin(p.axis.z) * 180 / Math.PI,38);
  close(p.brushA.x,p.brushB.x);
  const zRadius = p.brushRadius * Math.sqrt(1-p.axis.z**2);
  close(p.brushA.z-zRadius,.73,.01);
  close(p.brushB.z+zRadius,2.69,.01);
});
test('vehicle configurations allow optional arm omission, base relocation and validated overrides', () => {
  const demo=createDemo(),p=armPose(demo.vehicle);
  const cfg=importScene(demo,{vehicle:{arm:{mountX:.7,mountY:.4}}});
  const shifted=armPose(cfg.vehicle);
  close(shifted.wrist.x-p.wrist.x,.7); close(shifted.wrist.y-p.wrist.y,.4);
  assert.equal(armPose(importScene(demo,{vehicle:{arm:null}}).vehicle),null);
  assert.throws(()=>normalizeArm({pinLength:.001}),/可达/);
  assert.throws(()=>normalizeArm({brushDiameter:0}),/尺寸/);
  assert.throws(()=>armPose(vehicle,'unknown'),/工位/);
});
