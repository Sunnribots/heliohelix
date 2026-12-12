import assert from 'node:assert/strict';
import test from 'node:test';
import {createDemo,routePose} from './scene.mjs';

const distance=(a,b)=>Math.hypot(b.x-a.x,b.y-a.y);
const heading=(a,b)=>Math.atan2(b.y-a.y,b.x-a.x);

test('厂内两种布镜侧均可沿前进方向穿过补给位，绕行后切向驶入镜道',()=>{
  for(const mirrorSide of ['left','right']) {
    const scene=createDemo('large',[{id:'work',fromM:0,mirrorSide}]);
    for(const {access,exit,bay,roadStationM,returnStationM} of scene.service.stations) {
      const entry=routePose(scene.route,roadStationM), reentry=routePose(scene.route,returnStationM);
      assert.equal(returnStationM,0);
      assert.ok(distance(access[0],entry)<1e-6 && distance(exit.at(-1),reentry)<1e-6);
      assert.ok(distance(access.at(-1),bay)<1e-6 && distance(exit[0],bay)<1e-6);
      assert.ok(distance(exit[0],exit[1])>=12,'车尾完全驶出后才转向');
      for(const [a,b,yaw] of [[access[0],access[1],entry.yaw],[access.at(-2),bay,bay.yaw],
        [bay,exit[1],bay.yaw],[exit.at(-2),reentry,reentry.yaw]]) {
        assert.ok(Math.cos(heading(a,b)-yaw)>1-1e-8,'衔接处须同向');
      }
      const path=[...access,...exit.slice(1)];
      for(let i=1;i<path.length-1;i++) {
        const [a,b,c]=path.slice(i-1,i+2);
        const angle=heading(b,c)-heading(a,b);
        assert.ok(Math.cos(angle)>0,'不能在相邻路径段间折返');
        assert.ok(2*Math.abs(Math.sin(angle))*scene.vehicle.drive.minTurnRadiusM<=distance(a,c)+1e-6,
          '三个连续路径点的外接圆半径不能小于底盘转弯半径');
      }
    }
    const [,charger,water]=scene.service.stations;
    assert.deepEqual(charger.exit.slice(0,2),water.access.slice(-2),'充电后可沿直通车道进入第二补水位');
  }
});
