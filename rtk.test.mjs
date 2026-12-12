import test from 'node:test';
import assert from 'node:assert/strict';
import {observeRtk} from './rtk.mjs';
import {createDemo,routePose} from './scene.mjs';

const pose={x:0,y:0,z:0,yaw:0};
const params={antennaX:0,antennaY:0,antennaZ:3,maskDeg:0,skyRotationDeg:0,amplitude:.5,phaseDeg:0};
const sky=[[90,0],[0,0],[180,0],[0,90]].map(([azDeg,elDeg],id)=>({id,azDeg,elDeg}));
const wavelength=299792458/1575420000;
const mirror={id:'west',x:-42.25*wavelength/2,y:0,z:3,tilt:Math.PI/2,azimuth:0,width:1,height:1};
const near=(a,b)=>assert.ok(Math.abs(a-b)<1e-9,a+' vs '+b);

test('L1 单次反射的路径差、相位和带钟差的水平解符合解析值',()=>{
  const r=observeRtk(pose,[mirror],params,sky);
  assert.equal(r.usable,true);
  assert.equal(r.visible,4);
  assert.equal(r.echoes,1);
  const [east]=r.signals,[path]=east.returns;
  assert.equal(path.mirrorId,mirror.id);
  for(const key of ['x','y','z'])near(path.point[key],mirror[key]);
  near(path.delayM,42.25*wavelength);
  near(r.maxDelayM,path.delayM);
  const bias=wavelength*Math.atan(.5)/(2*Math.PI);
  near(east.phaseM,bias);
  near(r.peakPhaseM,bias);
  near(r.dx,-bias);
  near(r.dy,0);
  near(east.amplitude,Math.hypot(1,.5));
  near(observeRtk(pose,[mirror],{...params,phaseDeg:180},sky).dx,bias);
});

test('截止角、遮挡、深衰落和卫星几何退化分别影响可用性',()=>{
  const masked=observeRtk(pose,[mirror],{...params,maskDeg:10},sky);
  assert.equal(masked.signals.length,1);
  assert.equal(masked.usable,false);
  const blocked=observeRtk(pose,[{...mirror,x:4}],{...params,amplitude:0},sky);
  assert.equal(blocked.blocked,1);
  assert.equal(blocked.visible,3);
  assert.equal(blocked.usable,false);
  assert.equal(blocked.signals[0].phaseM,null);
  const dark=observeRtk(pose,[mirror],{...params,phaseDeg:90,amplitude:1},sky);
  assert.equal(dark.faded,1);
  assert.equal(dark.signals[0].used,false);
  assert.equal(dark.echoes,0);
  assert.equal(dark.usable,false);
  const singular=observeRtk(pose,[],params,sky.map(s=>({...s,elDeg:45})));
  assert.equal(singular.visible,4);
  assert.equal(singular.usable,false);
  assert.equal(singular.hdop,null);
  assert.equal(singular.dx,0);
  const narrow=observeRtk(pose,[],params,sky.map(s=>({...s,azDeg:s.azDeg*.01})));
  assert.ok(narrow.hdop>10 && !narrow.usable);
});

test('有限反射面、正面、入射和出射两段遮挡，单星相干叠加多条回波',()=>{
  const floor={...mirror,id:'base',x:3,z:0,tilt:0};
  const tilted=[{...sky[0],elDeg:45},...sky.slice(1)];
  const sample=mirrors=>observeRtk(pose,mirrors,params,tilted);
  const r=sample([floor]);
  assert.equal(r.echoes,1);
  near(r.maxDelayM,3*Math.SQRT2);
  for(const x of [1.5,4.5]) {
    const b=sample([floor,{...mirror,x,z:1.5}]);
    assert.equal(b.visible,4);
    assert.equal(b.echoes,0);
  }
  const side={...mirror,x:-1.2,z:4.2};
  const both=sample([floor,side]);
  const echoes=both.signals[0].returns;
  assert.equal(echoes.length,2);
  const a=2*Math.PI*3*Math.SQRT2/wavelength,b=2*Math.PI*1.2*Math.SQRT2/wavelength;
  near(both.signals[0].phaseM,Math.atan2(.5*(Math.sin(a)+Math.sin(b)),
    1+.5*(Math.cos(a)+Math.cos(b)))*wavelength/(2*Math.PI));
  for(const patch of [{y:.501},{z:3.501},{azimuth:Math.PI},{x:-50.01}]) {
    const out=observeRtk(pose,[{...mirror,...patch}],params,sky);
    assert.equal(out.echoes,0);
    assert.equal(out.peakPhaseM,0);
  }
});

test('车载天线随姿态变化，空场和零振幅为对照；厂内实际模板首帧产生回波',()=>{
  const rotated=observeRtk({...pose,yaw:Math.PI/2},[],{...params,antennaX:3,antennaY:1,skyRotationDeg:90});
  near(rotated.antenna.x,-1);
  near(rotated.antenna.y,3);
  near(rotated.signals[0].azDeg,96);
  near(rotated.dx,0);
  near(rotated.dy,0);
  const scene=createDemo(),start=routePose(scene.route,0);
  const cfg={...params,antennaX:3.2,antennaZ:3.55,maskDeg:10,amplitude:.45,phaseDeg:180};
  const r=observeRtk(start,scene.mirrors,cfg);
  assert.deepEqual(r,observeRtk(start,scene.mirrors,cfg));
  assert.ok(r.usable && r.echoes>0 && r.peakPhaseM>0 && Math.hypot(r.dx,r.dy)>0);
  const clean=observeRtk(start,scene.mirrors,{...cfg,amplitude:0});
  assert.equal(clean.echoes,0);
  assert.equal(clean.maxDelayM,0);
  near(clean.dx,0);
  near(clean.dy,0);
});
