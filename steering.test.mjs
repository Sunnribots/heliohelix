import test from 'node:test';
import assert from 'node:assert/strict';
import {RollingSteering,smoothRunIn,steeringRate} from './steering.mjs';
import {createDemo} from './scene.mjs';
import {Engine} from './engine.mjs';
import {CleaningTrial,INTERACTIONS} from './interactions.mjs';

test('前瞻循迹从零速滚动起步，转向按里程和时间双限幅，静止保持轮角',()=>{
  const scene=createDemo(),trial=new CleaningTrial(scene,['navigation'],{pose:{y:.5}});
  const start=trial.snapshot(),first=trial.step(.1);
  const ds=Math.hypot(first.pose.x-start.pose.x,first.pose.y-start.pose.y);
  assert.ok(ds>0 && ds<.02);
  assert.ok(first.steering.frontRad<0);
  assert.ok(Math.abs(first.pose.yaw)<ds/scene.vehicle.drive.minTurnRadiusM/10);
  for(const rad of first.steering.wheelRad)assert.ok(Math.abs(rad)<=steeringRate.radPerM*ds+1e-8);
  assert.ok(first.steering.wheelRad.slice(2).every(rad=>rad===0));
  const steer=new RollingSteering(scene.vehicle);
  steer.advance(start.pose,{...start.pose,x:start.pose.x+1,yaw:.1},.1);
  const stopped=steer.snapshot();
  assert.ok(stopped.frontRad>0);
  for(const angle of stopped.wheelRad)assert.ok(angle<=.1*steeringRate.radPerS+1e-10);
  steer.advance(first.pose,{...first.pose,yaw:1},10);
  assert.deepEqual(steer.snapshot(),stopped);
});

test('转出路口时按实际位移限幅回正，原地不动轮',()=>{
  const {vehicle}=createDemo(),wheel=new RollingSteering(vehicle);
  const a={x:0,y:0,yaw:0};
  wheel.advance(a,{x:3,y:0,yaw:-.48},2);
  for(const d of [0,.04,.08,.11,.14]){
    const before=wheel.snapshot(),b=wheel.preview(a,a,{x:5,y:0},d,.1);
    wheel.advance(a,b,.1);
    const limit=Math.min(Math.hypot(b.x,b.y)*steeringRate.radPerM,steeringRate.radPerS*.1);
    for(const [i,v] of wheel.snapshot().wheelRad.entries())assert.ok(Math.abs(v-before.wheelRad[i])<=limit+1e-12);
  }
});

test('五次靠镜曲线衔接离开和到达时的切向与曲率，极值包含段内峰值',()=>{
  const p={runway:8,initialSlope:.05,washSlope:.01,washBend:.002,initialLateral:4.2,desired:4.5,side:1};
  const {b,c,d,e,peak}=smoothRunIn(p,.01);
  const near=(n,target)=>assert.ok(Math.abs(n-target)<1e-9);
  near(b+c+d+e+p.runway*p.initialSlope,p.desired-p.initialLateral);
  near((2*b+3*c+4*d+5*e)/p.runway,p.washSlope-p.initialSlope);
  near(2*b/p.runway**2,-.01*(1+p.initialSlope**2)**1.5);
  near((2*b+6*c+12*d+20*e)/p.runway**2,p.washBend);
  for(let j=0;j<=100;j++){
    const t=j/100;
    assert.ok(Math.abs(2*b+6*c*t+12*d*t*t+20*e*t**3)/p.runway**2<=peak+1e-10);
  }
});

test('连续洗镜、停稳退刷、重新起步，每轮角变化仅由实际滚动产生',()=>{
  const scene=createDemo(),engine=new Engine(scene);
  scene.mirrors=scene.mirrors.slice(0,3);
  const trial=new CleaningTrial(scene,INTERACTIONS.map(row=>row.id).filter(id=>id!=='service'));
  let prev=trial.snapshot(),hold=false,starts=0,smooth=false;
  for(let i=0;i<2000&&!prev.done;i++) {
    const s=trial.step(.1,engine.near(prev.pose.x,prev.pose.y).values());
    const ds=Math.hypot(s.pose.x-prev.pose.x,s.pose.y-prev.pose.y);
    smooth ||= !!trial.plan?.smooth;
    if(!ds)hold=true;
    else if(hold){starts++;hold=false;}
    for(const [j,angle] of s.steering.wheelRad.entries()) {
      const bound=Math.min(ds*steeringRate.radPerM,.1*steeringRate.radPerS);
      assert.ok(Math.abs(angle-prev.steering.wheelRad[j])<=bound+1e-8);
    }
    prev=s;
  }
  assert.ok(prev.done && smooth && starts>=3);
  assert.equal(prev.completedIds.length,3);
});
