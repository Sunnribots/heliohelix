import test from 'node:test';
import assert from 'node:assert/strict';
import {Group,Vector3} from './vendor/three.module.min.js';
import {YardView} from './view.mjs';
import {createDemo} from './scene.mjs';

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
