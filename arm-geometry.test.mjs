import test from 'node:test';
import assert from 'node:assert/strict';
import {ARM_MODES, armPose, normalizeArm} from './arm-geometry.mjs';
import {createDemo, importScene} from './scene.mjs';

const vehicle = {arm: normalizeArm()};
const distance = (a,b) => Math.hypot(a.x-b.x,a.y-b.y,a.z-b.z);
function close(actual, expected, tolerance = 1e-9) {
  assert.ok(Math.abs(actual-expected) <= tolerance, `${actual} differs from ${expected}`);
}
test('all five poses preserve the retracted pin distance, mount offset and roller dimensions', () => {
  for (const mode of ARM_MODES) {
    const p = armPose(vehicle,mode);
    close(distance(p.shoulder,p.wrist),3.530);
    close(distance(p.brushMount,p.wrist),.300);
    close(distance(p.brushCenter,p.brushMount),.340);
    close(distance(p.brushA,p.brushB),5.30);
    close(distance(p.shellA,p.shellB),5.56);
    close(distance(p.shellA,p.motorEnd),6.10);
    close(p.brushRadius,.150);
    close(p.shoulder.z,3.785);
    const n = {x:p.brushMount.x-p.wrist.x,y:p.brushMount.y-p.wrist.y,z:p.brushMount.z-p.wrist.z};
    close(p.axis.x*n.x+p.axis.y*n.y+p.axis.z*n.z,0);
  }
});
test('telescoping preserves rigid sleeve and tool dimensions while the pin distance and reach increase', () => {
  for (const mode of ARM_MODES) {
    const closed=armPose(vehicle,mode);
    for(const extension of [.60,1.20]) {
      const open=armPose(vehicle,mode,extension);
      close(open.pinDistanceM,3.530+extension);
      close(distance(open.shoulder,open.wrist),open.pinDistanceM);
      close(distance(open.shoulder,open.sleeveEnd),distance(closed.shoulder,closed.sleeveEnd));
      close(distance(open.sleeveEnd,open.wrist)-distance(closed.sleeveEnd,closed.wrist),extension);
      assert.ok(open.innerBoomRadius < open.boomRadius);
      close(distance(open.brushA,open.brushB),5.30);
      close(distance(open.shellA,open.motorEnd),6.10);
      if (mode==='stowed') {
        close(open.pitch,closed.pitch);
        close(distance(open.brushCenter,closed.brushCenter),extension);
      } else {
        close(open.brushA.z,closed.brushA.z);
        assert.ok(Math.abs(open.brushCenter.y)>Math.abs(closed.brushCenter.y));
      }
    }
  }
});
test('configurable end stops clamp commands; legacy tracked poses remain fixed', () => {
  const cfg=importScene(createDemo(),{vehicle:{arm:{strokeM:.45}}});
  close(armPose(cfg.vehicle,'left-low',.2).extensionM,.2);
  close(armPose(cfg.vehicle,'left-low',2).extensionM,.45);
  close(armPose(cfg.vehicle,'left-low',-1).extensionM,0);
  for(const strokeM of [NaN,Infinity,-.1,3,null]) assert.throws(()=>normalizeArm({strokeM}));
  assert.throws(()=>armPose(vehicle,'stowed',NaN),/位移/);
  const fixed=normalizeArm({reference:'SRB-GA-001 Rev C · C_01 / C_02 / C_03'});
  for(const arm of [fixed,normalizeArm({strokeM:0})]) {
    close(arm.strokeM,0);
    const p=armPose({arm},'left-high',1);
    close(distance(p.sleeveEnd,p.wrist),0);
    close(p.pinDistanceM,arm.pinLength);
  }
});
test('Rev C C_02 nominal low and high band endpoints match the rounded H/S table', () => {
  const tracked={arm:normalizeArm({reference:'SRB-GA-001 Rev C · C_01 / C_02 / C_03',
    mountX:0, shoulderForward:0,brushLength:2.8,lowCenterZ:2.155,highCenterZ:4.136})};
  const referenceHalfWidth=2.70/2; // S measured from the referenced track outer edge.
  const bands = [
    {band:'low',height:[.776,2.155,3.534],edge:[1.859,2.103,2.346],pitch:-26.6},
    {band:'high',height:[2.757,4.136,5.515],edge:[2.209,2.452,2.695],pitch:6.6}
  ];
  for (const {band,height,edge,pitch} of bands) {
    const right=armPose(tracked,'right-'+band),left=armPose(tracked,'left-'+band);
    for (const [i,name] of ['brushA','brushCenter','brushB'].entries()) {
      const p=right[name], q=left[name];
      close(p.z,height[i],.001);
      close(-p.y-referenceHalfWidth,edge[i],.0015);
      close(p.z,q.z); close(p.x,q.x); close(p.y,-q.y);
    }
    close(right.pitch * 180 / Math.PI,pitch,.1);
  }
});
test('wheeled photo stow raises the mast, holds the boom high and aligns the hood over the tank', () => {
  // Reproduce the quoted original vehicle photographs with its 5.30 m installed brush.
  const truck={...createDemo().vehicle,arm:normalizeArm()};
  const p=armPose(truck,'stowed'), tank=truck.tank;
  const front=tank.x+tank.length/2, rear=tank.x-tank.length/2;
  assert.ok(p.base.x > front && p.base.x < 1.85); // between tank front and cab rear
  assert.ok(p.shoulder.x > p.base.x && p.shoulder.x < 1.85);
  assert.ok(p.wrist.x < p.shoulder.x && p.wrist.z >= p.shoulder.z);
  assert.ok(p.brushCenter.z > p.wrist.z);
  close(p.axis.x,1);
  close(p.brushA.y,p.brushB.y); close(p.brushA.z,p.brushB.z);
  assert.ok(p.shellA.x < rear && p.motorEnd.x > front);
  assert.ok(p.shellA.x > -truck.length/2 && p.motorEnd.x < 1.85);
  assert.ok(p.brushCenter.x > tank.x);
  close((p.motorEnd.x-p.shellA.x)/tank.length,1.39,.005);
  const tankRailsZ=tank.z+tank.height/2+.25;
  assert.ok(Math.min(p.guardA.z,p.guardB.z)-p.guardRadius > tankRailsZ);
  assert.ok(Math.min(p.wrist.z,p.shoulder.z)-p.boomRadius > tankRailsZ);
});
test('long-brush work bands set the lower tip and remain reachable at zero extension', () => {
  for(const side of ['left','right']) for(const [band,tip] of [['low',.78],['high',1.53]]) {
    const p=armPose(vehicle,side+'-'+band);
    close(p.brushA.z,tip);
    assert.ok(p.guardA.z-p.guardRadius > .30);
    assert.ok(p.motorEnd.z > p.brushB.z);
    close(distance(p.wrist,p.shoulder),3.530);
  }
  assert.throws(()=>normalizeArm({lowCenterZ:2.155}),/地面/);
  assert.throws(()=>normalizeArm({guardLength:5.0}),/尺寸/);
  assert.throws(()=>normalizeArm({headLength:5.56}),/尺寸/);
});
test('previously exported factory arm picks up photo stow while other link settings survive', () => {
  const saved = {reference:'SRB-GA-001 Rev C · C_01 / C_02 / C_03',
    mountX:.1,stowPitch:-36*Math.PI/180,stowRoll:38*Math.PI/180};
  const arm = normalizeArm(saved);
  close(arm.mountX,.1);
  close(arm.stowPitch,normalizeArm().stowPitch);
  close(arm.stowRoll,0);
  for(const key of ['stowPitch','stowRoll']) close(normalizeArm({...saved,[key]:.1})[key],.1);
});
test('vehicle configurations allow optional arm omission, base relocation and validated overrides', () => {
  const demo=createDemo(),p=armPose(demo.vehicle);
  const cfg=importScene(demo,{vehicle:{arm:{mountX:.7,mountY:.4}}});
  const shifted=armPose(cfg.vehicle);
  close(shifted.wrist.x-p.wrist.x,.7-demo.vehicle.arm.mountX);
  close(shifted.wrist.y-p.wrist.y,.4-demo.vehicle.arm.mountY);
  assert.equal(armPose(importScene(demo,{vehicle:{arm:null}}).vehicle),null);
  assert.throws(()=>normalizeArm({pinLength:.001}),/可达/);
  assert.throws(()=>normalizeArm({brushDiameter:0}),/尺寸/);
  assert.throws(()=>armPose(vehicle,'unknown'),/工位/);
});

test('vehicle and side presets keep the full raised working head in desktop and mobile views',async()=>{
  const {YardView}=await import('./view.mjs');
  const {PerspectiveCamera,Vector3}=await import('./vendor/three.module.min.js');
  const config=createDemo(), pose={x:8,y:17,z:2,yaw:.6};
  for(const aspect of [2,.82]) for(const preset of ['vehicle','side']) {
    const camera=new PerspectiveCamera(41,aspect,.12,3500);
    camera.up.set(0,0,1);
    const view=Object.assign(Object.create(YardView.prototype),{config,pose,camera,
      target:new Vector3(),container:{clientWidth:800*aspect,clientHeight:800},scheduleRender(){}});
    for(const mode of ARM_MODES.filter(m=>m!=='stowed')) {
      const g=armPose(config.vehicle,mode);
      view.armMode=mode; view.armGeometry=g; view.preset(preset);
      camera.updateMatrixWorld();
      for(const p of [g.shellA,g.motorEnd,g.brushA,g.brushB]) {
        const screen=new Vector3(p.x,p.y,p.z).applyAxisAngle(camera.up,pose.yaw)
          .add(new Vector3(pose.x,pose.y,pose.z)).project(camera);
        assert.ok(Math.abs(screen.x)<1 && Math.abs(screen.y)<1 && Math.abs(screen.z)<1,
          [aspect,preset,mode,screen.toArray()].join(' '));
      }
    }
  }
});

test('wrist tracks requested face tilt and centre while the telescopic pin geometry stays rigid',()=>{
  const truck=createDemo().vehicle;
  for(const side of ['left','right']) {
    const pose=armPose(truck,side+'-low',.32,{panelTilt:1.02,centerZ:2.48});
    close(pose.brushCenter.z,2.48);
    close(pose.axis.z,Math.sin(1.02));
    close(distance(pose.brushA,pose.brushB),3.70);
    close(distance(pose.shoulder,pose.wrist),truck.arm.pinLength+.32);
    const rotated=armPose(truck,side+'-low',.32,{panelTilt:1.02,centerZ:2.48,headYaw:.32});
    close(rotated.headYaw,.32);
    assert.ok(Math.abs(rotated.inward.x)>.2);
    close(distance(rotated.brushCenter,rotated.brushMount),truck.arm.mountLead);
    close(distance(rotated.brushA,rotated.brushB),3.70);
    const limited=armPose(truck,side+'-low',.32,{panelTilt:1.02,centerZ:200});
    assert.ok(limited.brushCenter.z < 10);
    close(distance(limited.shoulder,limited.wrist),truck.arm.pinLength+.32);
  }
});

test('a configured ballast stays rigid on the upper carriage while the slide and boom pitch change',()=>{
  const config=normalizeArm({counterweight:{massKg:520,comOffset:{y:.15}}});
  const pose=(mode,extension,extra)=>armPose({arm:config},mode,extension,extra);
  const stowed=pose('stowed',0),left=pose('left-low',0),extended=pose('left-high',1.2);
  assert.deepEqual(extended.counterweight,left.counterweight);
  assert.equal(left.counterweight.massKg,520);
  assert.ok(Math.abs(left.counterweight.center.y+.47)<1e-9);
  assert.ok(Math.abs(stowed.counterweight.center.x-stowed.shoulder.x-.47)<1e-9);
  assert.ok(Math.abs(left.counterweight.centerOfMass.x-left.counterweight.center.x+.15)<1e-9);
  assert.equal(armPose({arm:normalizeArm({counterweight:null})}).counterweight,null);
  for(const invalid of [{massKg:-1},{size:{height:0}},{comOffset:{x:1}},{offset:null}])
    assert.throws(()=>normalizeArm({counterweight:invalid}),/配重/);
});
