import assert from 'node:assert/strict';
import test from 'node:test';
import {Engine, RESOLUTION} from './engine.mjs';

const panel = (id, x, y, z = 2) => ({id,x,y,z,width:2,height:2,azimuth:0,tilt:Math.PI/2});
const camera = (id, yaw = 0) => ({id,x:0,y:0,z:2,yaw,pitch:0,hfov:1,vfov:0.8,range:20});
const pose = {x:0,y:0,yaw:0};

test('50 metres inclusive, correct circle in negative coordinates, immediate unload', () => {
  const mirrors = [panel('west',-50,0),panel('edge',30,40),panel('past',0,50.001),panel('diagonal',40,40)];
  const e = new Engine({mirrors,sensors:[]});
  const f = e.step(pose);
  assert.deepEqual(f.mirrors.map(m => m.id).sort(), ['edge','west']);
  assert.equal(f.stats.added, 2);
  assert.ok(f.stats.voxelized > 0);
  const same = e.step(pose);
  assert.equal(same.stats.voxelized, 0);
  const after = e.step({x:-100.001,y:0});
  assert.equal(after.stats.removed, 2);
  assert.equal(after.stats.loaded, 0);
  assert.equal(after.cells.length, 0);
  assert.equal(e.query(-50,0,2).mirrorCount, 0);
});

test('ten-mirror yard admits only nearby surfaces while driving between work sections',async()=>{
  const {createDemo,routePose,routeLength}=await import('./scene.mjs');
  const {mirrors,route}=createDemo('large',[
    {id:'first',fromM:0,mirrorSide:'right'},{id:'second',fromM:80,mirrorSide:'left'}
  ]);
  const e=new Engine({mirrors,sensors:[]});
  const check=(station,ids,added,removed)=>{
    const sample=e.step(routePose(route,station));
    assert.deepEqual(sample.mirrors.map(m=>m.id).sort(),ids);
    assert.equal(sample.stats.added,added);
    assert.equal(sample.stats.removed,removed);
  };
  check(0,['HX-M01','HX-M02','HX-M03'],3,0);
  check(80,['HX-M03','HX-M04','HX-M05','HX-M06','HX-M07','HX-M08'],5,2);
  check(routeLength(route),['HX-M08','HX-M09','HX-M10'],2,5);
});

test('far metadata does not materialize until admitted; all in range are loaded', () => {
  const near = Array.from({length:24}, (_,i) => panel(i,2,i-12));
  const far = {...panel('far',100,100), get width() { throw Error('far geometry fetched'); }};
  const e = new Engine({mirrors:[...near,far],sensors:[]});
  assert.equal(e.step(pose).stats.loaded, near.length);
});

test('shared voxels retain distinct mirror IDs, native occupancy set transitions only', () => {
  const occupied = new Set();
  const native = {
    reset(r) {assert.equal(r,RESOLUTION);occupied.clear();},
    set(x,y,z,on) {
      const key = [x,y,z].join('/');
      assert.notEqual(occupied.has(key),on, 'only physical occupancy transitions should be sent');
      if (on) occupied.add(key); else occupied.delete(key);
    },
    has(x,y,z) {return occupied.has([x,y,z].join('/'));}
  };
  const e = new Engine({mirrors:[panel('a',8,0),panel('b',8,0)],sensors:[camera('front')],occupancy:native});
  const frame = e.step(pose);
  assert.equal(occupied.size,frame.stats.occupied);
  assert.ok(frame.stats.interference > 0);
  assert.deepEqual(e.query(8.1,0.1,2.1).mirrorIds, ['a','b']);
  assert.deepEqual(e.query(8.1,0.1,2.1,14).mirrorIds, ['a','b']);
  e.step({x:100,y:0});
  assert.equal(occupied.size,0);
});

test('actual FOV, overlapping fields and multiresolution hierarchy refresh with vehicle pose', () => {
  const e = new Engine({mirrors:[],sensors:[camera('a'),camera('b',0.1)]});
  const f = e.step(pose);
  assert.ok(f.stats.overlap > 0);
  for (const depth of [14,15,16]) assert.ok(f.stats.depthCounts[depth] > 0);
  const point = e.query(4,0.2,2);
  assert.equal(point.mask,3);
  assert.equal(point.size,0.5);
  assert.deepEqual(e.queryKey(point.key),point);
  assert.throws(() => e.queryKey('16/281474976710656'),RangeError);
  assert.deepEqual(e.query(4,0.2,2,10).sensorIds,['a','b']);
  assert.equal(e.query(-6,0,2).mask,0);
  assert.equal(e.query(8,0,11).mask,0);
  const off = e.step(pose,{sensorMask:2});
  assert.equal(off.stats.overlap,0);
  assert.deepEqual(e.query(4,0.2,2).sensorIds,['b']);
  e.step({...pose,yaw:Math.PI});
  assert.equal(e.query(6,0.2,2).mask,0);
  assert.equal(e.query(-6,0.2,2).mask,3);
});

test('0.5 m occupied surfaces differ for horizontal and vertical panels', () => {
  const e = new Engine({mirrors:[panel('vertical',0,0), {...panel('flat',10,0),tilt:0}],sensors:[]});
  e.step(pose);
  assert.equal(e.query(0.1,0.1,2.6).mirrorCount,1);
  assert.equal(e.query(10.1,0.1,2.6).mirrorCount,0);
  assert.equal(e.query(10.6,0.1,2.1).mirrorCount,1);
});

test('arm volumes register at leaves and ancestors independently of sensors and native mirror occupancy', async () => {
  const {armPose, normalizeArm} = await import('./arm-geometry.mjs');
  const {readFile} = await import('node:fs/promises');
  const {createOccupancy} = await import('./occupancy.mjs');
  const native = await createOccupancy(await readFile(new URL('./vendor/octomap.wasm',import.meta.url)));
  const vehicle = {arm:normalizeArm()};
  const brush = armPose(vehicle,'right-low').brushCenter;
  const mirror = panel('brush-test',brush.x,brush.y,brush.z);
  try {
    const e = new Engine({vehicle,mirrors:[mirror],sensors:[],occupancy:native});
    const right = e.step(pose,{armMode:'right-low'});
    assert.equal(right.stats.loaded,1);
    assert.ok(right.stats.armCells > 0 && right.stats.armMirror > 0);
    assert.equal(right.stats.interference,0,'Sensor intersections should stay at zero');
    assert.ok(right.cells.filter(cell => cell.armMask).every(cell => cell.depth === 16));
    const voxel = e.query(brush.x,brush.y,brush.z);
    assert.deepEqual(voxel.mirrorIds,['brush-test']);
    assert.equal(voxel.armMask & 4,4);
    assert.ok(e.queryKey(voxel.key).armParts.includes('刷头'));
    assert.deepEqual(e.query(brush.x,brush.y,brush.z,0).armParts,['立柱','固定臂架','刷头','伸缩内臂','配重']);
    assert.equal(voxel.mask,0);
    const left = e.step(pose,{armMode:'left-low'});
    assert.equal(left.stats.armMirror,0);
    assert.equal(left.stats.voxelized,0);
    assert.equal(e.queryKey(voxel.key).armMask,0);
    assert.ok(e.query(brush.x,-brush.y,brush.z).armParts.includes('刷头'));
    const moved = e.step({x:100,y:-10,z:2,yaw:Math.PI/2},{armMode:'right-low'});
    assert.equal(moved.stats.removed,1);
    assert.equal(moved.stats.armMirror,0);
    assert.equal(moved.stats.occupied,0);
    assert.equal(e.query(brush.x,-brush.y,brush.z).armMask,0);
    assert.ok(e.query(100-brush.y,-10+brush.x,2+brush.z).armParts.includes('刷头'));
    assert.equal(native.has(100-brush.y,-10+brush.x,2+brush.z),false,'Arm must not enter mirror occupancy');
  } finally {native.dispose();}
});

test('explicitly armless vehicle has no physical registrations and preserves sensor mask', () => {
  const e = new Engine({vehicle:{arm:null},mirrors:[],sensors:[camera('only-sensor')]});
  const frame = e.step(pose);
  assert.equal(frame.stats.armCells,0);
  assert.equal(frame.stats.armMirror,0);
  assert.ok(frame.cells.every(cell => !cell.armMask));
  const node = e.query(3,0.1,2);
  assert.deepEqual(node.sensorIds,['only-sensor']);
  assert.deepEqual(node.armParts,[]);
});

test('long hood ends and end motor enter and leave the brush registry with the vehicle', async () => {
  const {armPose,normalizeArm}=await import('./arm-geometry.mjs');
  const vehicle={arm:normalizeArm()}, p=armPose(vehicle,'stowed');
  const e=new Engine({vehicle,mirrors:[],sensors:[]});
  e.step(pose,{armMode:'stowed'});
  for(const end of [p.brushA,p.brushB,p.shellA,p.motorEnd]) {
    const cell=e.query(end.x,end.y,end.z);
    assert.ok(cell.armParts.includes('刷头'));
    assert.equal(cell.depth,16);
  }
  e.step({x:10,y:10,yaw:0},{armMode:'stowed'});
  for(const end of [p.shellA,p.motorEnd]) {
    assert.equal(e.query(end.x,end.y,end.z).armMask,0);
    assert.ok(e.query(end.x+10,end.y+10,end.z).armParts.includes('刷头'));
  }
});

test('same-pose extension moves brush registrations and contact without reloading the mirror', async () => {
  const {armPose,normalizeArm}=await import('./arm-geometry.mjs');
  const {readFile}=await import('node:fs/promises');
  const {createOccupancy}=await import('./occupancy.mjs');
  const native=await createOccupancy(await readFile(new URL('./vendor/octomap.wasm',import.meta.url)));
  try {
    const vehicle={arm:normalizeArm()}, mode='left-low';
    const g=armPose(vehicle,mode,1.20), tip=g.brushB;
    const mirror={id:'near-extended-tip',...tip,width:.08,height:.08,azimuth:Math.PI/2,tilt:Math.PI/2};
    const e=new Engine({vehicle,mirrors:[mirror],sensors:[],occupancy:native});
    const queryTip=()=>e.query(tip.x,tip.y,tip.z);
    const retracted=e.step(pose,{armMode:mode});
    assert.equal(retracted.stats.armMirror,0);
    assert.equal(queryTip().armMask,0);
    const full=e.step(pose,{armMode:mode,armExtensionM:1.20});
    assert.equal(full.stats.voxelized,0);
    assert.ok(full.stats.armMirror>0);
    assert.ok(queryTip().armParts.includes('刷头'));
    const inner={};
    for(const axis of ['x','y','z']) inner[axis]=.35*g.sleeveEnd[axis]+.65*g.wrist[axis];
    assert.ok(e.query(inner.x,inner.y,inner.z).armParts.includes('伸缩内臂'));
    const atLimit=e.armCache.index;
    e.step(pose,{armMode:mode,armExtensionM:20});
    assert.equal(e.armCache.index,atLimit);
    const back=e.step(pose,{armMode:mode,armExtensionM:-1});
    assert.equal(back.stats.armMirror,0);
    assert.deepEqual(queryTip().armParts,[]);
    assert.deepEqual(queryTip().mirrorIds,[mirror.id]);
  } finally {native.dispose();}
});

test('fixed arm has no sliding-section registrations and ignores extension commands', async () => {
  const {normalizeArm}=await import('./arm-geometry.mjs');
  const vehicle={arm:normalizeArm({strokeM:0})};
  const engine=new Engine({vehicle,mirrors:[],sensors:[]});
  const before=engine.step(pose,{armMode:'stowed'});
  assert.ok(before.stats.armCells>0);
  const after=engine.step(pose,{armMode:'stowed',armExtensionM:1.2});
  assert.deepEqual(after.cells,before.cells);
  assert.deepEqual(engine.query(0,0,0,0).armParts,['立柱','固定臂架','刷头','配重']);
});

test('wrist yaw and chassis inclination refresh the registered head and sensor directions',async()=>{
  const {createDemo}=await import('./scene.mjs');
  const {localToWorld}=await import('./truck.mjs');
  const {armPose}=await import('./arm-geometry.mjs');
  const {vehicle}=createDemo();
  const engine=new Engine({vehicle,mirrors:[],sensors:[camera('front')]});
  const armMode='right-low',armExtensionM=.8,aim={panelTilt:1.1,centerZ:2.6};
  engine.step(pose,{armMode,armExtensionM,armAim:aim});
  const first=engine.armCache.index;
  const armAim={...aim,headYaw:.5};
  engine.step(pose,{armMode,armExtensionM,armAim});
  assert.notEqual(engine.armCache.index,first);
  const tilted={...pose,roll:.20,pitch:.25};
  engine.step(tilted,{armMode,armExtensionM,armAim});
  const arm=armPose(vehicle,armMode,armExtensionM,armAim);
  const tip=localToWorld(arm.brushB,tilted);
  assert.ok(engine.query(tip.x,tip.y,tip.z).armParts.includes('刷头'));
  const axis=localToWorld({x:15,y:0,z:2},tilted);
  assert.deepEqual(engine.query(axis.x,axis.y,axis.z).sensorIds,['front']);
});

test('control observations use the displayed registered leaf, share geometry and evict outside 50 m',()=>{
  const sensors=[{...camera('narrow'),hfov:.03,vfov:.04,range:10},camera('rear',Math.PI)];
  // The physical centre sits beyond this narrow sensor's cone; its registered
  // half-metre leaf touches the sense field. An offset plane in the next leaves does not.
  const grazed={...panel('grazed',6,.22,2.1),width:.04,height:.04};
  const missed={...grazed,id:'missed',y:1.22};
  const far={...grazed,id:'far',x:51,get width(){throw Error('unloaded geometry read');}};
  const engine=new Engine({mirrors:[grazed,missed,far],sensors});
  const objects=[grazed,missed,far];
  assert.deepEqual(engine.observer.sense(pose,objects,1),[grazed]);
  const frame=engine.step(pose,{sensorMask:1});
  assert.equal(engine.active.get('grazed')[16],engine.observer.leaves.get('grazed'));
  const registered=new Set(frame.cells.filter(c=>c.mask&&c.mirrorCount).flatMap(c=>engine.queryKey(c.key).mirrorIds));
  assert.deepEqual([...registered],['grazed']);
  assert.deepEqual(engine.observer.sense(pose,objects,2),[]);
  engine.observer.sense({...pose,x:-60},objects,1);
  assert.equal(engine.observer.leaves.size,0);
});

test('counterweight registration follows carriage yaw, including wholesale removal',async()=>{
  const {armPose,normalizeArm}=await import('./arm-geometry.mjs');
  const vehicle={arm:normalizeArm({counterweight:{offset:{x:-2}}})};
  const centre=mode=>armPose(vehicle,mode).counterweight.center;
  const occupied=(engine,p)=>Boolean(engine.query(p.x,p.y,p.z).armMask&16);
  const engine=new Engine({vehicle,mirrors:[],sensors:[]});
  engine.step(pose,{armMode:'stowed'});
  assert.equal(occupied(engine,centre('stowed')),true);
  engine.step(pose,{armMode:'right-low'});
  assert.equal(occupied(engine,centre('stowed')),false);
  assert.equal(occupied(engine,centre('right-low')),true);
  const without=new Engine({vehicle:{arm:normalizeArm({counterweight:null})},mirrors:[],sensors:[]});
  without.step(pose);
  assert.equal(without.query(0,0,0,0).armMask&16,0);
});

test('50米内非作业镜与作业镜共享感知、体素与渲染清单，旧足迹离开后卸载且重新加载使用稳定镜号',()=>{
  const job=panel('job',90,0,2);
  const {id,x,y,width,height,tilt,azimuth}=panel('old',8,0);
  const legacy={x,y,width,height,tilt,azimuth};
  const explicit=panel('physical-obstacle',9,0,3);
  const config={mirrors:[job],sensors:[camera('front')],service:{obstacleMirrors:[legacy,explicit]}};
  const engine=new Engine(config),frame=engine.step(pose);
  assert.equal(frame.stats.loaded,2);
  assert.equal(config.mirrors.length,1);
  const bg=frame.mirrors.find(m=>m.x===8);
  assert.ok(bg.id && bg.background && bg.cols>=1 && bg.rows>=1);
  assert.equal(bg.z,2);
  assert.ok(engine.observer.sense(pose,frame.mirrors).some(m=>m.id===bg.id));
  const cell=engine.query(8.1,.1,2.1);
  assert.deepEqual(cell.mirrorIds,[bg.id]);assert.deepEqual(cell.sensorIds,['front']);
  assert.equal(engine.step({x:60,y:0}).stats.removed,2);
  assert.equal(engine.query(8.1,.1,2.1).mirrorCount,0);
  assert.ok(engine.step(pose).mirrors.some(m=>m.id===bg.id));
  const differentOrder=new Engine({...config,service:{obstacleMirrors:[explicit,legacy]}});
  assert.ok(differentOrder.near(0,0).has(bg.id));
});
