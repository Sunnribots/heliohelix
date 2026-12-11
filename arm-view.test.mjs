import test from 'node:test';
import assert from 'node:assert/strict';
import {BoxGeometry,Color,Group,MeshBasicMaterial,Vector3} from './vendor/three.module.min.js';
import {YardView} from './view.mjs';
import {createDemo} from './scene.mjs';
import {armPose} from './arm-geometry.mjs';

const point=p=>new Vector3(p.x,p.y,p.z);

test('the fixed sleeve, sliding stock and tool keep their geometry and follow the solved pins',()=>{
  const config=createDemo();
  const view=Object.assign(Object.create(YardView.prototype),{config,vehicle:new Group()});
  for(const mode of ['stowed','left-low','right-high']) {
    view.setArmPose(mode,0);
    const arm=view.arm, home=view.armGeometry;
    const stock=arm.getObjectByName('sliding-boom');
    const sleeve=arm.getObjectByName('boom-sleeve');
    const head=arm.getObjectByName('cleaning-head');
    const resources=arm.children.slice();
    const innerTip=new Vector3(stock.geometry.parameters.width/2,0,0);
    const mouth=new Vector3(sleeve.geometry.parameters.width/2,0,0);
    for(const extension of [.72,config.vehicle.arm.strokeM,0]) {
      const aim=mode==='stowed' ? null : {panelTilt:1.2+extension*.07,centerZ:2.55,headYaw:extension*.3};
      view.setArmPose(mode,extension,aim);
      assert.equal(view.arm,arm);
      assert.equal(arm.getObjectByName('cleaning-head'),head);
      assert.equal(arm.getObjectByName('sliding-boom'),stock);
      assert.ok(resources.every((node,i)=>arm.children[i]===node));
      const g=view.armGeometry;
      assert.ok(stock.localToWorld(innerTip.clone()).distanceTo(point(g.wrist))<1e-7);
      assert.ok(sleeve.localToWorld(mouth.clone()).distanceTo(point(g.sleeveEnd))<1e-7);
      for(const pin of ['brushCenter','brushA','brushB','guardA','guardB','motorEnd'])
        assert.ok(head.localToWorld(point(home[pin])).distanceTo(point(g[pin]))<1e-7);
    }
  }
});

test('slewing keeps the shoulder axle, lift ram pins and hydraulic feed joints connected',()=>{
  const config=createDemo(),vehicle=new Group();
  vehicle.position.set(4,-3,.15);vehicle.rotation.set(.03,-.04,.62);
  const view=Object.assign(Object.create(YardView.prototype),{config,vehicle});
  const center=node=>node.getWorldPosition(new Vector3());
  const end=(node,y)=>node.localToWorld(new Vector3(0,y,0));
  const feedEnd=(node,t)=>node.localToWorld(node.geometry.parameters.path.getPoint(t));
  const same=(a,b,label)=>assert.ok(a.distanceTo(b)<1e-7,label);
  for(const mode of ['left-low','right-low']) {
    view.setArmPose(mode,0,{deployment:0});
    const get=name=>view.arm.getObjectByName(name);
    const deck=get('adaptation-seat'), deckCenter=center(deck);
    const turret=get('upper-slew-frame'),shoulder=get('shoulder-pin');
    const base=get('lift-base-pin'),sleeve=get('lift-sleeve-pin');
    const barrel=get('lift-barrel'),piston=get('lift-piston');
    const fixedFeed=get('mast-feed'),upperFeed=get('upper-feed'),sleeveFeed=get('sleeve-feed');
    const startingPin=center(base);
    for(const deployment of [.2,.55,.82,1,.45,0]) {
      const extension=deployment*.65,aim={deployment,panelTilt:1.17,centerZ:2.55,headYaw:.16};
      view.setArmPose(mode,extension,aim);
      const pose=armPose(config.vehicle,mode,extension,aim);
      const axis=new Vector3(-Math.sin(pose.yaw),Math.cos(pose.yaw),0);
      const pinTip=point(pose.shoulder).addScaledVector(axis,shoulder.geometry.parameters.height/2);
      same(center(deck),deckCenter,'chassis adapter must stay fixed');
      assert.equal(get('upper-slew-frame'),turret);
      same(center(shoulder),vehicle.localToWorld(point(pose.shoulder)),'axle centre must match the solved shoulder');
      same(end(shoulder,shoulder.geometry.parameters.height/2),vehicle.localToWorld(pinTip),'axle must follow boom azimuth');
      same(end(barrel,-.5),center(base),'barrel lower eye must follow the rotating lower pin');
      same(end(barrel,.5),end(piston,-.5),'piston must emerge from the barrel');
      same(end(piston,.5),center(sleeve),'piston eye must follow the sleeve pin');
      same(feedEnd(fixedFeed,1),feedEnd(upperFeed,0),'hydraulic swivel inlet');
      same(feedEnd(upperFeed,1),feedEnd(sleeveFeed,0),'shoulder hose union');
      if(deployment>.5) assert.ok(center(base).distanceTo(startingPin)>.04,'lower pin must swing with the turret');
    }
  }
});

test('sensor layer selection filters voxel display while retaining registered fields for inspection',()=>{
  const color=new Color(0x334433);
  const view=Object.assign(Object.create(YardView.prototype),{
    scene:new Group(),config:{sensors:[{},{}]},voxelGeo:new BoxGeometry(),voxelMat:new MeshBasicMaterial(),
    sensorColors:[color,color],overlapColor:color,surfaceColor:color,armSurfaceColor:color,emptyColor:color
  });
  const cell={x:0,y:0,z:0,size:.5,mask:3,armMask:0,mirrorCount:0};
  const mirror={...cell,x:1,mask:2,mirrorCount:1}, arm={...mirror,x:2,armMask:1};
  const fields=[cell,mirror,arm];
  view.syncVoxels(fields,{sensorMask:1,onlyOverlap:true});
  assert.deepEqual(view.drawnCells,[arm]);
  view.syncVoxels(fields,{sensorMask:0});
  assert.deepEqual(view.drawnCells,[mirror,arm]);
  view.syncVoxels(fields,{sensorMask:3,onlyOverlap:true});
  assert.deepEqual(view.drawnCells,fields);
  assert.deepEqual(fields.map(c=>c.mask),[3,2,2]);
  view.voxels.dispose();view.voxelGeo.dispose();view.voxelMat.dispose();
});
