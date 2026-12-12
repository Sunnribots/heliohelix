import test from 'node:test';
import assert from 'node:assert/strict';
import {createDemo} from './scene.mjs';
import {FleetDepot} from './fleet-depot.mjs';

const vehicle=createDemo().vehicle;
const stations=[{id:'A',kind:'swap'}, {id:'W1',kind:'water',fillLPerS:5}, {id:'W2',kind:'water',fillLPerS:10}];
const depot=overrides=>new FleetDepot({stations,vehicle,swapBays:2,waterBays:1,spareSets:2,...overrides});
const old=(vehicleId,arrivalS=0,oldKWh=60)=>({vehicleId,stationId:'A',arrivalS,oldKWh});
const fill=(vehicleId,arrivalS=0,stationId='W1')=>({vehicleId,stationId,arrivalS,litres:500});
const near=(n,want)=>assert.ok(Math.abs(n-want)<1e-7,n+' vs '+want);
const power=(initialKWh,intervals)=>({source:'调度测试',efficiency:1,chargeKW:120,initialKWh,
  fields:[{id:'site',intervals}]});

test('并行换电各占一套，交接前不计旧包，预约不提前透支实时时点',()=>{
  const d=depot();
  const first=d.reserve(old('1',10)),second=d.reserve(old('2',10,120));
  assert.deepEqual([first.bay,second.bay],[1,2]);
  assert.equal(first.startS,10);
  assert.equal(second.startS,10);
  assert.equal(first.endS,second.endS);
  assert.ok(first.endS-first.startS>30);
  const empty=d.finish(9);
  assert.equal(empty.readySets,2);
  assert.equal(empty.reservedSets,0);
  assert.equal(empty.storedKWh,480);
  const held=d.finish(first.endS-.01);
  assert.equal(held.readySets,0);
  assert.equal(held.reservedSets,2);
  assert.equal(held.swaps,0);
  assert.equal(held.receivedKWh,0);
  assert.equal(held.returnedKWh,0);
  const done=d.finish(first.endS);
  assert.equal(done.swaps,2);
  assert.equal(done.reservedSets,0);
  assert.equal(done.readySets,0);
  assert.equal(done.storedKWh,180);
  assert.equal(done.returnedKWh,180);
  assert.equal(done.issuedKWh,480);
  assert.equal(done.inputKW,120);
  assert.deepEqual(done.timeline.map(x=>x.at),[0,10,first.endS]);
  assert.deepEqual(d.finish(9),empty);
});

test('相同到站时刻按提交顺序，有工位无电池时等库存，时变配电跨断电窗口',()=>{
  const storage=power([240],[
    {fromS:100,toS:190,allocatedKW:120},
    {fromS:400,toS:560,allocatedKW:60}
  ]);
  const d=depot({spareSets:1,storage});
  const a=d.reserve(old('A',0,235));
  assert.ok(a.endS<100);
  assert.equal(d.estimate('A',900),900);
  near(d.estimate('A',0),520);
  near(d.estimate('A',1),520);
  const b=d.reserve(old('B'));
  near(b.startS,520);
  near(b.stockWaitS,520);
  assert.equal(b.bayWaitS,0);
  assert.equal(b.bay,2);
  near(d.finish(200).storedKWh,238);
  assert.equal(d.finish(399).swaps,1);
  assert.equal(d.finish(520).reservedSets,1);
  assert.equal(d.reserve(old('C',1)),null);
  assert.equal(d.estimate('A',1000),Infinity);
  const s=d.finish(1000);
  assert.equal(s.swaps,2);
  near(s.storedKWh,240+s.returnedKWh+s.chargedKWh-s.issuedKWh);
  near(s.receivedKWh+s.unusedKWh,120*90/3600+60*160/3600);
  assert.ok(s.timeline.every((p,i)=>!i||p.at>s.timeline[i-1].at));
  assert.equal(s.timeline.at(-1).at,1000);
});

test('多套半电不能拼成满包，停电或无工位返回不可约，补水仍可进行',()=>{
  const d=depot({storage:power([120,120],[])});
  assert.equal(d.estimate('A',0),Infinity);
  assert.equal(d.reserve(old('1')),null);
  assert.equal(d.reserve(fill('1')).startS,0);
  for(const config of [{swapBays:0},{spareSets:0},{storage:{chargeKW:0,initialKWh:[0,240-1]}}]) {
    const off=depot(config);
    assert.equal(off.reserve(old('1')),null);
    assert.equal(off.finish(100).swaps,0);
  }
  assert.equal(depot({waterBays:0}).reserve(fill('1')),null);
});

test('换电工位串行，补水点分队列，选站预测不会占用工位',()=>{
  const d=depot({swapBays:1,waterBays:2});
  const a=d.reserve(old('A')),b=d.reserve(old('B'));
  assert.equal(a.endS,b.startS);
  assert.equal(b.bayWaitS,a.endS);
  assert.equal(b.stockWaitS,0);
  assert.equal(d.estimate('W1',4000),4000);
  const w=d.reserve(fill('C')),v=d.reserve(fill('D')),x=d.reserve(fill('E'));
  assert.deepEqual([w.bay,v.bay,x.bay],[1,2,1]);
  assert.deepEqual([w.startS,v.startS,x.startS],[0,0,w.endS]);
  assert.equal(d.estimate('W2',1),1);
  assert.equal(d.estimate('W1',1),v.endS);
  const fast=d.reserve(fill('F',1,'W2'));
  near((w.endS-w.startS)-(fast.endS-fast.startS),50);
  assert.equal(d.finish(2).reservedSets,1);
  assert.throws(()=>d.reserve(fill('C',2,'W2')),/重叠/);
  assert.throws(()=>d.reserve(fill('G',0,'W1')),/依次/);
});

test('独立换电站不可从其他站借库存，未来预估不会改变已发生的能量平衡',()=>{
  const a=depot({stations:stations.slice(0,1),spareSets:1});
  const b=depot({stations:stations.slice(0,1),spareSets:1});
  const first=a.reserve(old('A',0,80));
  const before=a.finish(first.endS+10);
  assert.equal(b.finish(first.endS+10).readySets,1);
  const readyAt=first.endS+160*3600/(120*.95);
  near(a.estimate('A',1),readyAt);
  assert.equal(a.estimate('A',20000),20000);
  near(a.reserve(old('B',1)).startS,readyAt);
  assert.deepEqual(a.finish(first.endS+10),before);
  const end=a.finish(20000);
  assert.equal(end.readySets,1);
  assert.equal(end.swaps,2);
  near(end.storedKWh,240+end.returnedKWh+end.chargedKWh-end.issuedKWh);
  near(end.receivedKWh,end.chargedKWh+end.lossKWh);
});

test('选站预估扣除在途车辆占用，未到站时不抢占库存和工位',()=>{
  const d=depot({swapBays:1,spareSets:1});
  const swaps=[old('first',5,30),old('later',50000,30)];
  const forecast=d.estimate('A',10,swaps);
  assert.ok(forecast>10+d.swapS);
  assert.equal(d.estimate('A',10),10);
  assert.equal(d.finish(0).readySets,1);
  d.reserve(swaps[0]);
  near(d.reserve(old('second',10)).startS,forecast);
  const fills=[fill('w1',100),fill('w2',200)];
  const water=d.estimate('W1',201,fills);
  assert.equal(d.estimate('W1',201),201);
  for(const a of fills)d.reserve(a);
  near(d.reserve(fill('third',201)).startS,water);
});
