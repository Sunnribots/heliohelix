import test from 'node:test';
import assert from 'node:assert/strict';
import {MirrorObservation} from './engine.mjs';
import {modelDefaults} from './models.mjs';
import {markerResidual} from './corner-echo.mjs';
import {receiveMirrors} from './sensor-frame.mjs';
import {decodePatch} from './optical-feedback.mjs';

const pose={x:0,y:0,z:0,yaw:0};
const sensor={id:'front',role:'work',x:0,y:0,z:2,yaw:0,pitch:0,hfov:Math.PI/2,vfov:Math.PI/2,range:25};
const panel={id:'test-panel',x:8,y:0,z:2,width:4.8,height:3.2,azimuth:Math.PI,tilt:1.3};
const observer=new MirrorObservation([sensor]);
function read(feedback={},model='lidar',period='day',mask=1) {
  return receiveMirrors({pose,near:[panel],observer,mask,lighting:{period,dayLossDb:1.5},feedback,
    models:{nextMirror:modelDefaults('nextMirror',model),currentMirror:modelDefaults('currentMirror','gated')}});
}

test('相机只根据图像灰度定位标记，饱和、黑场和单个噪点不予确认',()=>{
  const pixels=new Uint8Array(121);
  assert.equal(decodePatch(pixels).detected,false);
  pixels.fill(255);
  assert.equal(decodePatch(pixels).detected,false);
  pixels.fill(20);pixels[62]=200;
  assert.equal(decodePatch(pixels).detected,false);
  pixels[61]=pixels[63]=200;
  const result=decodePatch(pixels);
  assert.ok(result.detected && result.dx===2 && result.dy===0 && result.contrast===180);
});

test('图像要求模式必须有可用灰度特征，过曝和黑场不得凭雷达角标建锁或短距跟踪',()=>{
  const mode={camera:'required'},nominal=read(mode);
  assert.ok(nominal.camera.detected>=2 && nominal.camera.accepted);
  const lock=nominal.echoes[0].estimate;
  assert.ok(lock);
  for(const fault of [{cameraExposure:0},{sunGlarePct:100}]) {
    const packet=read({...mode,...fault});
    const row=packet.echoes[0];
    assert.ok(row.returns.length>0);
    assert.equal(row.estimate,null);
    assert.equal(packet.camera.accepted,false);
    assert.equal(markerResidual(lock,row,modelDefaults('nextMirror','lidar')),null);
  }
  const night=read({...mode,sunGlarePct:100},'lidar','night');
  assert.ok(night.camera.accepted && night.camera.contrast<nominal.camera.contrast);
  assert.equal(read(mode,'lidar','day',0).camera.frames,0);
});

test('相机辅助遵从实测偏差修正方位，视野退化时保留原测距头回波',()=>{
  const base=read({camera:'off'}),assist=read({camera:'assist'});
  assert.deepEqual(assist.echoes[0].estimate,base.echoes[0].estimate);
  assert.deepEqual(read({camera:'assist',cameraExposure:0}).echoes[0].estimate,base.echoes[0].estimate);
  const mountYawDeg=.2,shift=read({mountYawDeg,camera:'off'}),corrected=read({mountYawDeg,camera:'assist'});
  assert.ok(corrected.camera.corrections>0);
  assert.ok(Math.abs(corrected.echoes[0].estimate.y)<Math.abs(shift.echoes[0].estimate.y));
});

test('扬尘、雾、霜、露与镜头污染独立改变接收量，角标错码时无法生成作业许可',()=>{
  const clean=read(),radar=read({},'mmwave');
  for(const key of ['dustPct','mistPct','frostPct','dewPct','lensDirtPct']) {
    const packet=read({[key]:20});
    assert.ok(packet.echoes[0].returns[0].strength<clean.echoes[0].returns[0].strength,key);
  }
  const blind=read({lensDirtPct:100});
  assert.equal(blind.echoes[0].estimate,null);
  assert.equal(blind.work.length,0);
  assert.ok(clean.work.length>0);
  assert.deepEqual(read({lensDirtPct:100},'mmwave').echoes[0].estimate,radar.echoes[0].estimate);
  assert.ok(read({frostPct:20},'mmwave').echoes[0].returns[0].strength<radar.echoes[0].returns[0].strength);
  const mismatch=read({tagMismatch:true});
  assert.ok(mismatch.echoes[0].associationRejected && mismatch.echoes[0].returns.length>0);
  assert.equal(mismatch.echoes[0].estimate,null);
  assert.equal(mismatch.work.length,0);
});
