import test from 'node:test';
import assert from 'node:assert/strict';
import {BoxGeometry,CylinderGeometry,Group,Matrix4,MeshBasicMaterial,Vector3} from './vendor/three.module.min.js';
import {YardView} from './view.mjs';
import {markers} from './corner-echo.mjs';
import {modelDefaults} from './models.mjs';

function mirrorView() {
  const mirrorAssets={
    unitCube:new BoxGeometry(),disk:new CylinderGeometry(),post:new CylinderGeometry(),
    tape:new MeshBasicMaterial(),reflector:new MeshBasicMaterial(),face:new MeshBasicMaterial()
  };
  return Object.assign(Object.create(YardView.prototype),{
    config:{},mirrorAssets,sharedMirrorAssets:new Set(Object.values(mirrorAssets)),
    mirrors:new Map(),mirrorGroup:new Group(),scheduleRender(){}
  });
}

const mirror={id:'M1',x:2,y:3,z:2.5,azimuth:.7,tilt:1.1,width:5.8,height:3.5};

test('激光雷达正背侧角贴与感知模型共用尺寸及镜面坐标，切换时保留镜面和已洗区域',()=>{
  const view=mirrorView(),settings=modelDefaults('nextMirror','lidar');
  view.syncMirrors([mirror,{...mirror,id:'BG',background:true}],{
    swaths:[{mirrorId:mirror.id,u0:0,u1:.25,v0:0,v1:1}]
  });
  const data=view.mirrors.get(mirror.id).userData;
  assert.ok(!data.targets);
  const washed=data.washed.children[0];
  view.setCornerModel(settings);
  assert.ok(!view.mirrors.get('BG').userData.targets);
  assert.equal(data.targets.count,12);
  assert.equal(data.targets.parent,data.face.parent);
  const matrix=new Matrix4();
  for(const [index,patch] of markers(mirror,settings).entries()) {
    data.targets.getMatrixAt(index,matrix);
    const size=new Vector3().setFromMatrixScale(matrix);
    assert.ok(size.distanceTo(new Vector3(patch.width,patch.height,patch.depth))<1e-6);
    const pos=new Vector3().setFromMatrixPosition(matrix);
    assert.ok(pos.distanceTo(new Vector3(patch.x,patch.y,patch.z))<1e-6);
  }
  let disposed=0;
  data.targets.addEventListener('dispose',()=>disposed++);
  view.setCornerModel({...settings,sideMm:0});
  assert.equal(disposed,1);
  assert.equal(data.targets.count,8);
  view.setCornerModel(null);
  assert.ok(!data.targets);
  assert.equal(data.washed.children[0],washed);
  view.syncMirrors([]);
});

test('毫米波四角反射器随镜面进出加载，卸载时释放实例并保留共享资源',()=>{
  const view=mirrorView(),settings=modelDefaults('nextMirror','mmwave');
  view.setCornerModel(settings);
  view.syncMirrors([mirror]);
  const targets=view.mirrors.get(mirror.id).userData.targets;
  assert.equal(targets.count,4*4);
  for(const [i,point] of markers(mirror,settings).entries()) {
    for(let j=0;j<3;j++) {
      const matrix=new Matrix4();
      targets.getMatrixAt(i*4+j,matrix);
      const center=new Vector3().setFromMatrixPosition(matrix);
      assert.ok(center.distanceTo(new Vector3(point.x,point.y,point.z))<1e-6);
    }
  }
  let disposed=0,sharedDisposed=0;
  targets.addEventListener('dispose',()=>disposed++);
  targets.geometry.addEventListener('dispose',()=>sharedDisposed++);
  view.syncMirrors([mirror]);
  assert.equal(view.mirrors.get(mirror.id).userData.targets,targets);
  view.syncMirrors([]);
  assert.equal(disposed,1);
  assert.equal(sharedDisposed,0);
  assert.equal(view.mirrorGroup.children.length,0);
});

test('仅显示已加载镜面和已勾选传感器的回波线，关闭卡片后隐藏',()=>{
  const view=mirrorView();
  view.config.sensors=[{},{}];
  view.sensorColors=[{r:1,g:0,b:0},{r:0,g:1,b:0}];
  view.scene=new Group();
  view.syncMirrors([mirror],{});
  const echo={mirrorId:mirror.id,returns:[0,1].map(sensorIndex=>({sensorIndex,
    origin:{x:0,y:0,z:2},point:{x:2,y:3,z:1}}))};
  view.syncCornerEcho(echo,1);
  assert.equal(view.echoLines.geometry.drawRange.count,2);
  view.syncCornerEcho(echo,3);
  assert.equal(view.echoLines.geometry.drawRange.count,4);
  view.syncCornerEcho(null,3);
  assert.ok(!view.echoLines.visible);
  view.syncMirrors([],{});
  view.syncCornerEcho(echo,3);
  assert.ok(!view.echoLines.visible);
});
