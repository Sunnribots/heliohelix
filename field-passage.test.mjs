import test from 'node:test';
import assert from 'node:assert/strict';
import {passage} from './deploy/export-delingha-50mw.cjs';
import {roadLegs} from './deploy/export-delingha-aisle.cjs';
import {importScene} from './scene.mjs';

// Artificial straight segment with the sample count and timing of the
// reviewed passage. Neither vehicle IDs nor field coordinates are fixtures.
const legs=roadLegs([{x:0,y:0},{x:100,y:0},{x:200,y:0},{x:600,y:0}]);
const samples=()=>Array.from({length:24},(_,i)=>({
  x:5+i*21,y:i%2?1:-.5,segment:2,mapping:'test',
  at:new Date(Date.parse('2026-11-24T09:38:38.000Z')+Math.round(i*218/23)*1000).toISOString()
}));

test('截取实车定位覆盖的 DT 区间，保留中间折点，定位点只含相对坐标',()=>{
  const {dt,gps}=passage(samples(),legs);
  assert.deepEqual(dt.map(p=>p.x),[5,100,200,215]);
  assert.equal(gps.fromM,5);assert.equal(gps.toM,215);
  assert.equal(gps.points.length,11);
  assert.deepEqual(gps.points[1],{x:21,y:1});
  assert.equal(gps.medianOffsetM,.5);assert.equal(gps.maxOffsetM,1);
  const doc={geometry:{roads:[{id:'road',points:dt,width_m:4}],mirrors:[]},
    heliohelix:{fieldContext:{roads:[{id:'road',kind:'ring',points:dt}],gps}}};
  const scene=importScene(doc);
  assert.equal(scene.route.length,4);
  assert.deepEqual(scene.fieldContext.gps,gps);
  assert.notEqual(scene.fieldContext.gps.points,gps.points);
  for(const bad of [{date:'2026-02-29'},{points:[{x:1,y:null}]},{maxOffsetM:.1},{toM:gps.fromM}]) {
    doc.heliohelix.fieldContext.gps={...gps,...bad};
    assert.throws(()=>importScene(doc),/GPS/);
  }
});

test('逐段校核定位样本，不跨换绑、断点、停车、折返或偏出所选道路的样本取线',()=>{
  for(const patch of [{mapping:'different'},{segment:3},{at:samples()[8].at},{x:0},{x:samples()[8].x},{y:3}]) {
    const points=samples();
    Object.assign(points[9],patch);
    assert.equal(passage(points,legs),null);
  }
  assert.equal(passage(samples().slice(1),legs),null);
});
