import test from 'node:test';
import assert from 'node:assert/strict';
import {createDemo,importScene} from './scene.mjs';
import {cruiseTarget,driveStep,wheelTravel,vehicleMassProperties,waterInlet,localToWorld,withBowInset} from './truck.mjs';
import {CleaningTrial} from './interactions.mjs';
import {shelterEnvelope} from './docking.mjs';
import {armPose,DEFAULT_COUNTERWEIGHT} from './arm-geometry.mjs';
import {Box3,Scene,Vector3} from './vendor/three.module.min.js';
import {chassis,workingArm} from './view.mjs';
import {buildServiceStations} from './dock-view.mjs';

test('垂直注水口与收纳臂相互避让，横移、下探和复位均按泊位坐标更新',()=>{
  const original=createDemo();
  for(const config of [original,importScene(original,{vehicle:{tank:{length:3.88,width:2.15,height:1.54}}})]) {
    const vehicle=config.vehicle,port=waterInlet(vehicle);
    const body=chassis(config,null),arm=workingArm(armPose(vehicle)),scene=new Scene();
    body.add(arm);scene.add(body);
    const mouth=body.getObjectByName('tank-water-inlet');
    assert.ok(port.clear && port.radiusM>port.nozzleRadiusM+.035);
    assert.ok(port.z>vehicle.tank.z+vehicle.tank.height/2);
    const bounds=new Box3().setFromObject(arm,true);
    assert.ok(bounds.max.y+.04<new Box3().setFromObject(mouth,true).min.y);
    assert.ok(port.retractedHeightM>bounds.max.z+.1);
    assert.equal(waterInlet({...vehicle,arm:{...vehicle.arm,mountY:port.y}}).clear,false);
    const bay={x:10,y:21,z:1.5,yaw:.91};
    body.position.set(bay.x,bay.y,bay.z);body.rotation.z=bay.yaw;
    const station={id:'water',kind:'water',label:'顶部注水',bay};
    const view=buildServiceStations(scene,{...config,service:{stations:[station]}}).get(station.id);
    const tip=view.group.getObjectByName('water-nozzle-tip');
    const expected=p=>new Vector3().copy(localToWorld(p,bay));
    const check=(node,p)=>assert.ok(node.getWorldPosition(new Vector3()).distanceTo(expected(p))<1e-7);
    const home={...port,y:port.y+port.alignmentTravelM,z:port.retractedHeightM};
    check(mouth,port);check(tip,home);
    for(const f of [.2,.7,1]) {
      view.update({nozzleAlignment:f});
      check(tip,{...home,y:home.y-port.alignmentTravelM*f});
    }
    for(const f of [.25,.8,1,.5,0]) {
      view.update({nozzleAlignment:1,nozzleProgress:f,filling:f===1});
      check(tip,{...port,z:home.z*(1-f)+(port.z-port.insertionM)*f});
    }
    view.reset();check(tip,home);check(mouth,port);
  }
});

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

test('空驶提速后按前瞻弯角、制动能力及观测入点降速',()=>{
  const original=createDemo(),v=original.vehicle;
  assert.equal(v.drive.cruiseMps,3);
  assert.equal(cruiseTarget(v),3);
  const configured=drive=>importScene(original,{vehicle:{drive}}).vehicle;
  assert.equal(cruiseTarget(configured({cruiseMps:2.2})),2.2);
  for(const cruiseMps of [0,-1,'3',Infinity,NaN])assert.throws(()=>configured({cruiseMps}));
  const intoBend=theta=>cruiseTarget(v,{turnRad:theta});
  assert.ok(intoBend(0)>intoBend(.15) && intoBend(.15)>intoBend(.3));
  assert.equal(intoBend(.3),intoBend(-.3));
  assert.equal(cruiseTarget(v,{mirrorM:5}),1.5);
  assert.ok(cruiseTarget(v,{mirrorM:6})<cruiseTarget(v,{mirrorM:10}));
  const terminal={remainingM:1};
  assert.ok(cruiseTarget(configured({grip:.05}),terminal)<cruiseTarget(v,terminal));
  assert.equal(cruiseTarget(v,{remainingM:0}),0);
  const speed=cruiseTarget(v,terminal);
  assert.ok(speed*.1+speed**2/(2*v.drive.brakeDecelMps2)<=1+1e-10);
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

test('reference operating mass includes the standard counterweight exactly once',()=>{
  const demo=createDemo(),standard=demo.vehicle,weight=DEFAULT_COUNTERWEIGHT.massKg;
  const bare=importScene(demo,{vehicle:{arm:{counterweight:null}}}).vehicle;
  const modified=importScene(demo,{vehicle:{arm:{counterweight:{...DEFAULT_COUNTERWEIGHT,massKg:weight*2}}}}).vehicle;
  assert.deepEqual([standard,bare,modified].map(v=>vehicleMassProperties(v).operatingMassKg),
    [26000,26000-weight,26000+weight]);
  assert.equal(vehicleMassProperties(bare).counterweight,null);
  assert.equal(vehicleMassProperties(bare).slewInertiaKgM2,bare.arm.servo.slewInertiaKgM2);
  assert.ok(driveStep(bare,0,5,.5).speedMps>driveStep(standard,0,5,.5).speedMps);
  const measuredBare=importScene(demo,{vehicle:{drive:{massKg:23500,referenceCounterweightMassKg:0}}}).vehicle;
  assert.equal(vehicleMassProperties(measuredBare).operatingMassKg,23500+weight);
  assert.throws(()=>importScene(demo,{vehicle:{drive:{referenceCounterweightMassKg:26000}}}),/基准配重/);
});

test('legacy as-fitted masses survive import, component overrides and export round trips',()=>{
  const old=(massKg,arm)=>({route:[{x:0,y:0},{x:10,y:0}],mirrors:[],vehicle:{drive:{massKg},arm}});
  for(const [mass,arm] of [[210,undefined],[450,{}],[190,null],[9200,null],[9800,{counterweight:null}]]) {
    const scene=importScene(old(mass,arm));
    assert.equal(scene.vehicle.drive.referenceCounterweightMassKg,0);
    assert.equal(vehicleMassProperties(scene.vehicle).counterweight,null);
    assert.equal(vehicleMassProperties(scene.vehicle).operatingMassKg,mass);
    assert.equal(vehicleMassProperties(importScene(scene).vehicle).operatingMassKg,mass);
  }
  const refit=importScene(old(9200,null),{vehicle:{arm:{counterweight:{massKg:200}}}});
  assert.equal(vehicleMassProperties(refit.vehicle).operatingMassKg,9400);
  const standard=importScene(old(26000,{}),{vehicle:{arm:{counterweight:null}}});
  assert.equal(vehicleMassProperties(standard.vehicle).operatingMassKg,26000-DEFAULT_COUNTERWEIGHT.massKg);
  const rated=importScene({route:standard.route,mirrors:[],vehicle:{arm:{counterweight:null}}});
  assert.equal(vehicleMassProperties(rated.vehicle).operatingMassKg,26000-DEFAULT_COUNTERWEIGHT.massKg);
});

test('driveStep accepts bare legacy drive and wheel data without counting a fitted box twice',()=>{
  const drive={massKg:200,grip:1,maxWheelTorqueNm:20,brakeDecelMps2:2};
  const wheels=[{radius:.5,driven:true},{radius:.5,driven:true}];
  for(const arm of [undefined,null,{counterweight:{massKg:50}}]) {
    const result=driveStep({drive,wheels,arm},0,2,1);
    assert.equal(result.speedMps,.4);
    assert.equal(result.distanceM,.2);
  }
});

test('counterweight follows slew and redistributes static axle reaction at constant vertical-axis inertia',()=>{
  const demo=createDemo(),v=demo.vehicle;
  const stow=armPose(v),side=armPose(v,'left-low',0,{deployment:1});
  const a=vehicleMassProperties(v,stow),b=vehicleMassProperties(v,side);
  const w=a.counterweight,{massKg}=w;
  const {size}=stow.counterweight;
  const close=(actual,expected)=>assert.ok(Math.abs(actual-expected)<1e-8,actual+' vs '+expected);
  close(w.centroidalInertiaKgM2,massKg*(size.length**2+size.width**2)/12);
  close(w.parallelAxisInertiaKgM2,massKg*((w.centerOfMass.x-stow.shoulder.x)**2+(w.centerOfMass.y-stow.shoulder.y)**2));
  close(a.slewInertiaKgM2,v.arm.servo.slewInertiaKgM2+w.centroidalInertiaKgM2+w.parallelAxisInertiaKgM2);
  close(a.slewInertiaKgM2,b.slewInertiaKgM2);
  assert.ok(Math.abs(w.centerOfMass.y-b.counterweight.centerOfMass.y)>.1);
  assert.ok(Math.abs(w.frontAxleGroupN-b.counterweight.frontAxleGroupN)>1);
  const [front,middle,rear]=[...new Set(v.wheels.map(wheel=>wheel.x))].sort((x,y)=>y-x);
  for(const {counterweight:c} of [a,b]) {
    close(c.frontAxleGroupN+c.rearAxleGroupN,massKg*9.81);
    close(c.frontAxleGroupN*front+c.rearAxleGroupN*(middle+rear)/2,9.81*massKg*c.centerOfMass.x);
  }
  const changed=importScene(demo,{vehicle:{arm:{counterweight:{...v.arm.counterweight,
    comOffset:{...v.arm.counterweight.comOffset,x:.10}}}}}).vehicle;
  const displaced=vehicleMassProperties(changed).counterweight;
  close(displaced.centroidalInertiaKgM2,w.centroidalInertiaKgM2);
  assert.notEqual(displaced.slewInertiaKgM2,w.slewInertiaKgM2);
});

test('双弓单侧绝对内移，同步挂点、车宽、三维弓管和车巢外廓',()=>{
  const scene=createDemo(),inset=withBowInset(scene,.03);
  const close=(a,b)=>assert.ok(Math.abs(a-b)<1e-6,a+' vs '+b);
  close(scene.vehicle.transportWidth,3.17);
  close(inset.vehicle.transportWidth,3.11);
  assert.equal(inset.vehicle.width,scene.vehicle.width);
  assert.deepEqual(withBowInset(inset,.03),inset);
  assert.deepEqual(withBowInset(inset).sensors,scene.sensors);
  assert.deepEqual(importScene(inset).sensors,inset.sensors);
  const width=s=>shelterEnvelope(s.vehicle,s.sensors).vehicleWidth;
  close(width(scene)-width(inset),.06);
  const original=chassis(scene,null),updated=chassis(inset,null);
  for(const id of ['left','right']) {
    const centerY=body=>new Box3().setFromObject(body.getObjectByName(id+'-bow'),true).getCenter(new Vector3()).y;
    const sign=id==='left'?1:-1;
    close(centerY(original)-centerY(updated),sign*.03);
    close(inset.sensors.find(s=>s.id===id).y,sign*1.38);
  }
  const custom={...scene.sensors.find(s=>s.id==='left'),y:1.75};
  const adapted=withBowInset({...scene,sensors:[custom]},.03);
  assert.equal(adapted.sensors[0].y,1.75);
  assert.ok(adapted.vehicle.transportWidth>3.17);
  for(const invalid of [-.001,.031,Infinity,NaN,'0'])assert.throws(()=>withBowInset(scene,invalid),/内移/);
});

test('双弓内移改变实际接触边界，保留杆径及原触碰模型',()=>{
  const scene={...createDemo(),models:{bow:{model:'contact'}}};
  const inset=withBowInset(scene,.03);
  for(const sign of [-1,1]) {
    const hit=(config,edge)=>new CleaningTrial(config,['bow'],{pose:{x:-4.42,y:0,z:0,yaw:0}}).step(.1,[
      {...scene.mirrors[0],x:0,y:sign*(edge+.5),z:2.38,azimuth:Math.PI,tilt:Math.PI/2,width:1,height:.5}
    ]).bowHit;
    const side=sign>0?/左/:/右/;
    assert.match(hit(scene,1.56),side);
    assert.equal(hit(inset,1.56),null);
    assert.match(hit(inset,1.54),side);
  }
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
