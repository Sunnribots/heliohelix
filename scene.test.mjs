import test from 'node:test';
import assert from 'node:assert/strict';
import createDemo, {importScene, routeLength, routePose} from './scene.mjs';

const road = (id, siteId, points, extra = {}) => ({id, site_id: siteId, points, width_m: 5, enabled: true, ...extra});
const p = (x, y) => ({x, y});
function snapshot() {
  return {
    baseline_id: 'test-frozen-layout',
    geometry_revision: 12,
    anchor: {latitude: 37, longitude: 97},
    geometry: {
      roads: [
        road('other', 'site-2', [p(10,10), p(100, 10)]),
        road('narrow', 'site-1', [p(10,20), p(20, 30)], {width_m: 1}),
        road('gap', 'site-1', [p(4, 0), null, p(12, 0)]),
        road('closed', 'site-1', [p(1, 1), p(2, 2)], {enabled: false}),
        road('ring-1', 'site-1', [p(100,200), p(100,220), p(130,220)], {key: 'arc', role:'aisle', one_way: true})
      ],
      mirrors: [{id:'M1', site_id:'site-1', x:105,y:210, road:'arc', evidence:'survey'},
        {id:'M2', site_id:'site-1', x:null,y:200}, {id:'M3', site_id:'site-2',x:105,y:209}]
    }
  };
}

test('factory route starts in a local, overlapping, sparsely populated mirror sector', () => {
  const a = createDemo(), b = createDemo();
  assert.equal(a.sensors.length, 3);
  assert.equal(a.provenance.kind, 'template');
  const activeAt = pose => a.mirrors.filter(m => Math.hypot(m.x-pose.x,m.y-pose.y) <= 50);
  const start = activeAt(routePose(a.route, 0)), finish = activeAt(routePose(a.route, routeLength(a.route)));
  assert.ok(start.length >= 2 && start.length < a.mirrors.length);
  assert.ok(finish.length >= 2);
  assert.ok(start.every(m => !finish.includes(m)));
  a.sensors[0].range = 5;
  assert.equal(b.sensors[0].range, 16);
});

test('frozen snapshot preserves identity, registration and one-way direction', () => {
  const config = importScene(snapshot(), {siteId:'site-1', mirrorOverrides:{M1:{tilt:0, width:6}}});
  assert.equal(config.road.id,'ring-1');
  assert.equal(config.road.oneWay,true);
  assert.equal(config.road.width,5);
  assert.deepEqual(config.route,[p(0,0),p(0,20),p(30,20)]);
  assert.deepEqual(config.provenance.origin,p(100,200));
  assert.equal(config.provenance.baselineId,'test-frozen-layout');
  assert.equal(config.provenance.geometryRevision,12);
  assert.equal(config.provenance.unpositioned,1);
  assert.deepEqual(config.mirrors.map(m => [m.id,m.x,m.y,m.tilt,m.width,m.evidence]),[['M1',5,10,0,6,'survey']]);
  assert.equal(config.mirrors[0].z,2.55);
});

test('geometry API response and wrapper both work; input stays unchanged', () => {
  const data = snapshot();
  const geometry = importScene(data.geometry,{siteId:'site-1'});
  const wrapped = importScene({snapshot:data,heliohelix:{roadId:'arc', sensors:[]}});
  assert.equal(geometry.mirrors[0].id,'M1');
  assert.equal(wrapped.sensors.length,0);
  assert.equal(wrapped.road.id,'ring-1');
  assert.deepEqual(data.geometry.roads.at(-1).points[0],p(100,200));
});

test('unusable roads and compact geometry fail rather than joining gaps or inventing IDs', () => {
  for (const roadId of ['gap','closed','narrow','missing']) assert.throws(() => importScene(snapshot(), {roadId}),/路段/);
  assert.throws(() => importScene({mirrors:[[0,0,'M']], roads:[]}),/canvas/);
});

test('route interpolation is clamped, handles repeated vertices and respects the heading at turns', () => {
  const route = [p(0,0),p(0,0),p(5,0),p(5,5)];
  assert.equal(routeLength(route),10);
  assert.deepEqual(routePose(route,-20), {x:0,y:0,z:0,yaw:0});
  assert.deepEqual(routePose(route,5), {x:5,y:0,z:0,yaw:Math.PI/2});
  assert.deepEqual(routePose(route,99), {x:5,y:5,z:0,yaw:Math.PI/2});
});

test('native configuration is round-trippable and enforces valid units and unique IDs', () => {
  const data = createDemo();
  const parsed = importScene(structuredClone(data));
  assert.deepEqual(parsed.mirrors,data.mirrors);
  assert.deepEqual(parsed.sensors,data.sensors);
  assert.deepEqual(parsed.route,data.route);
  assert.throws(() => importScene({...data,sensors:[{...data.sensors[0],hfov:90}]}),/视场角/);
  assert.throws(() => importScene({...data,mirrors:[data.mirrors[0],data.mirrors[0]]}),/重复/);
});

test('rejects extreme FOV, work volume, world positions and panel sizes before registration', () => {
  const demo = createDemo();
  const sensor = demo.sensors[0];
  assert.throws(() => importScene({...demo,sensors:[{...sensor,hfov:Math.PI*179/180}]}), /视场角/);
  assert.throws(() => importScene({...demo,sensors:[{...sensor,range:50,hfov:2.5,vfov:2.5}]}), /计算体积/);
  assert.throws(() => importScene({...demo,mirrors:[{...demo.mirrors[0],x:1e12}]}), /坐标范围/);
  assert.throws(() => importScene({...demo,mirrors:[{...demo.mirrors[0],height:1e9}]}), /尺寸或姿态/);
  assert.throws(() => importScene({...demo,route:[p(0,0),p(17000,0)]}), /路线/);
});
