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
