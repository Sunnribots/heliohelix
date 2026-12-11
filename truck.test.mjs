import test from 'node:test';
import assert from 'node:assert/strict';
import {createDemo,importScene} from './scene.mjs';
import {driveStep,wheelTravel} from './truck.mjs';

test('three driven axles, paired frame packs and the side port share the truck model',()=>{
  const v=createDemo().vehicle;
  const axles=[...new Set(v.wheels.map(w=>w.x))].sort((a,b)=>b-a);
  assert.equal(axles.length,3);
  assert.equal(v.wheels.length,6);
  for(const x of axles){
    const pair=v.wheels.filter(w=>w.x===x);
    assert.equal(pair.length,2);
    assert.equal(pair[0].y+pair[1].y,0);
    assert.ok(pair.every(w=>w.driven&&w.steers===(x===axles[0])));
  }
  assert.equal(v.battery.packs.length,2);
  assert.ok(v.battery.packs[0].y*v.battery.packs[1].y<0);
  for(const b of v.battery.packs){
    assert.ok(b.x-b.length/2>axles[1]+v.wheels[0].radius);
    assert.ok(b.x+b.length/2<axles[0]-v.wheels[0].radius);
  }
  const left=v.battery.packs.find(b=>b.y>0);
  assert.ok(Math.abs(left.y+left.width/2-v.chargePort.y)<.03);
  assert.equal(v.chargePort.yaw,Math.PI/2);
  assert.ok(v.tank.length>4 && v.tank.width>2 && v.tank.capacityL===10000);
});

test('six wheels integrate forward/reverse, negotiate different turn radii and share drive',()=>{
  const v=createDemo().vehicle,p={x:0,y:0,yaw:0},q={x:2,y:0,yaw:0};
  for(const [i,d] of wheelTravel(v,p,q).entries()){
    assert.ok(Math.abs(d.deltaAngle-2/v.wheels[i].radius)<1e-8);
    assert.equal(d.steer,0);
    assert.equal(d.driveShare,1/6);
  }
  const reverse=wheelTravel(v,q,p);
  assert.ok(reverse.every((w,i)=>Math.abs(w.deltaAngle+2/v.wheels[i].radius)<1e-8));
  const end={x:10*Math.sin(.2),y:10*(1-Math.cos(.2)),yaw:.2};
  const bend=wheelTravel(v,p,end);
  assert.ok(bend[0].deltaAngle<bend[1].deltaAngle && bend[0].steer>bend[1].steer);
  assert.equal(bend[2].steer,0);
  assert.ok(bend.every((w,i)=>Math.abs(w.deltaAngle+wheelTravel(v,end,p)[i].deltaAngle)<1e-8));
  const imported={wheels:v.wheels.map((w,i)=>({...w,driven:i<2}))};
  assert.deepEqual(wheelTravel(imported,p,q).map(w=>w.driveShare),[.5,.5,0,0,0,0]);
});

test('legacy dimensions and supplied wheel and sensor positions survive scene import',()=>{
  const demo=createDemo();
  const data={route:demo.route,mirrors:[],vehicle:{length:6.4,width:2.5,height:2.85,
    wheels:[{x:1,y:.8},{x:1,y:-.8},{x:-1,y:.8},{x:-1,y:-.8}]},sensors:[{...demo.sensors[0],x:2.2}]};
  const old=importScene(data);
  assert.deepEqual(old.vehicle.wheels.map(({x,y})=>({x,y})),data.vehicle.wheels);
  assert.equal(old.sensors[0].x,2.2);
  assert.equal(old.vehicle.width,2.5);
  const patched=importScene({...data,vehicle:{...data.vehicle,battery:{capacityKWh:300,initialSoc:.5}}},
    {vehicle:{battery:{initialSoc:.72}}});
  assert.equal(patched.vehicle.battery.capacityKWh,300);
  assert.equal(patched.vehicle.battery.initialSoc,.72);
  assert.equal(importScene({...data,vehicle:{...data.vehicle,battery:null}}).docking,null);
  assert.equal(importScene(data,{docking:null}).docking,null);
  assert.throws(()=>importScene({...data,vehicle:{battery:{initialSoc:1.2}}}),/荷电比例/);
  const fresh=importScene({route:demo.route,mirrors:[],vehicle:{length:6.4,width:2.5,height:2.85}});
  assert.ok(Math.abs(fresh.sensors[1].x-4.42*6.4/9.6)<1e-12);
});

test('available drive wheels determine launch, coast and speed-limited travel',()=>{
  const v=createDemo().vehicle;
  const six=driveStep(v,0,4,1);
  const two={...v,wheels:v.wheels.map((w,i)=>({...w,driven:i<2}))};
  const partial=driveStep(two,0,4,1);
  assert.ok(six.wheelTorqueNm.every(t=>Math.abs(t-3200)<1e-8));
  assert.ok(Math.abs(six.speedMps-3*partial.speedMps)<1e-8);
  assert.ok(Math.abs(six.distanceM-six.speedMps*.5)<1e-8);
  assert.ok(partial.wheelTorqueNm.slice(2).every(t=>t===0));
  const noDrive={...v,wheels:v.wheels.map(w=>({...w,driven:false}))};
  assert.equal(driveStep(noDrive,0,4,10).distanceM,0);
  const limited=driveStep(v,0,4,10), split=driveStep(v,six.speedMps,4,9);
  assert.equal(limited.speedMps,4);
  assert.ok(Math.abs(limited.distanceM-six.distanceM-split.distanceM)<1e-8);
  assert.equal(driveStep(v,4,4,1).distanceM,4);
  assert.ok(driveStep(v,4,4,1).wheelTorqueNm.every(t=>t===0));
});

test('reversal brakes before reverse drive and traction bound applies at low grip',()=>{
  const v=createDemo().vehicle;
  const stop=driveStep(v,2,-2,1);
  assert.equal(stop.speedMps,0);
  assert.equal(stop.distanceM,1);
  assert.equal(stop.driveForceN,0);
  assert.ok(driveStep(v,2,-2,2).speedMps<0);
  const icy={...v,drive:{...v.drive,grip:.025}};
  assert.ok(Math.abs(driveStep(icy,0,4,1).speedMps-.025*9.81)<1e-8);
  assert.throws(()=>driveStep(v,0,1,-1),/时间步长/);
});

test('known road widths must admit the stowed transport envelope including both front probes',()=>{
  const demo=createDemo(), span=demo.vehicle.transportWidth;
  assert.ok(Math.abs(span-3.17)<1e-8);
  const scene=width=>({geometry:{roads:[{id:'track',width_m:width,points:[{x:0,y:0},{x:9,y:0}]}],mirrors:[]}});
  assert.throws(()=>importScene(scene(span-.001),{roadId:'track'}),/路宽/);
  assert.equal(importScene(scene(span),{roadId:'track'}).road.id,'track');
  assert.equal(importScene(scene(undefined),{roadId:'track'}).road.width,undefined);
  const outside={...demo.sensors[0],y:2};
  assert.throws(()=>importScene(scene(span),{roadId:'track',sensors:[outside]}),/路宽/);
});
