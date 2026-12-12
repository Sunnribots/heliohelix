import test from 'node:test';
import assert from 'node:assert/strict';
import {normalizeStorage,SwapStorage} from './storage.mjs';

const close=(a,b)=>assert.ok(Math.abs(a-b)<1e-8,a+' ≠ '+b);
const source='测试分配计划 · 从仿真起点计秒';
const span=(fromS,toS,surplusKW)=>({fromS,toS,surplusKW});
const field=(id,...intervals)=>({id,intervals});
function balance(bank,initial) {
  const s=bank.snapshot();
  close(initial+s.receivedKWh+s.returnedKWh,s.storedKWh+s.issuedKWh+s.lossKWh);
  close(initial+s.chargedKWh+s.returnedKWh,s.storedKWh+s.issuedKWh);
  assert.ok(s.storedKWh>=0 && s.storedKWh<=s.capacityKWh);
}

test('默认一套双侧满包，演示来源可往返导入，交回余电计入库存',()=>{
  const config=normalizeStorage(),bank=new SwapStorage(config);
  assert.deepEqual(normalizeStorage(config),config);
  const first=bank.snapshot();
  assert.equal(first.demo,true);
  assert.match(first.source,/演示/);
  assert.equal(first.readySets,1);
  assert.equal(first.availableKW,120);
  assert.equal(first.inputKW,0);
  bank.step(1800);
  assert.equal(bank.snapshot().receivedKWh,0);
  assert.equal(bank.exchange(12),240);
  assert.equal(bank.ready,false);
  bank.step(3600);
  const half=bank.snapshot();
  close(half.receivedKWh,120);
  close(half.storedKWh,126);
  close(half.lossKWh,6);
  assert.equal(bank.exchange(24),null);
  assert.deepEqual(bank.snapshot(),half);
  bank.step(3600);
  assert.equal(bank.ready,true);
  assert.equal(bank.exchange(60),240);
  assert.equal(bank.snapshot().swaps,2);
  balance(bank,240);
});

test('只积分分配给该站的正余电，多场合流限功率，跨空窗及末尾无外推',()=>{
  const config={source,chargeKW:100,efficiency:.9,initialKWh:[0],fields:[
    field('A',span(0,1800,80),span(1800,3600,-70),span(5400,7200,30)),
    field('B',span(900,3600,60))
  ]};
  const bank=new SwapStorage(config),fast=new SwapStorage(normalizeStorage(config));
  assert.equal(bank.snapshot().demo,false);
  assert.equal(bank.snapshot().source,source);
  bank.step(900);
  assert.equal(bank.snapshot().availableKW,140);
  assert.equal(bank.snapshot().inputKW,100);
  bank.step(900);
  assert.equal(bank.snapshot().availableKW,60);
  bank.step(1800);
  assert.equal(bank.snapshot().availableKW,0);
  bank.step(5400);
  fast.step(9000);
  assert.deepEqual(bank.snapshot(),fast.snapshot());
  const s=bank.snapshot();
  close(s.receivedKWh,20+25+30+15);
  close(s.unusedKWh,10);
  close(s.storedKWh,81);
  assert.equal(s.availableKW,0);
  assert.equal(bank.ready,false);
  balance(bank,0);
});

test('多镜场配送分摊实际接收电量，前后时段不重复入账',()=>{
  const row={fromS:0,toS:3600,allocatedKW:90};
  const bank=new SwapStorage({source,initialKWh:[0],chargeKW:80,
    fields:[field('甲',row),field('乙',{...row,allocatedKW:30})]});
  const before=bank.snapshot();
  bank.step(5400);
  assert.deepEqual(bank.snapshot().feeds,[
    {id:'甲',allocatedKW:0,receivedKWh:60},{id:'乙',allocatedKW:0,receivedKWh:20}]);
  assert.equal(before.feeds[0].receivedKWh,0);
  close(bank.snapshot().unusedKWh,40);
  balance(bank,0);
  assert.throws(()=>normalizeStorage({source,fields:[field('甲',{...row,surplusKW:10})]}));
});

test('无供电时两套半满包无法拼成一次换电，空时序不会回退到演示电源',()=>{
  const bank=new SwapStorage({capacityKWh:480,initialKWh:[120,120],source,fields:[]});
  bank.step(1e6);
  assert.equal(bank.exchange(0),null);
  assert.equal(bank.snapshot().readySets,0);
  assert.equal(bank.snapshot().receivedKWh,0);
  assert.equal(bank.snapshot().storedKWh,240);
  balance(bank,240);
});

test('0.1 秒积分在分配时段末恰好满电，浮点舍入不应阻塞换电',()=>{
  const bank=new SwapStorage({initialKWh:[180],efficiency:1,source,fields:[field('A',span(0,1800,120))]});
  for(let i=0;i<17999;i++)bank.step(.1);
  assert.equal(bank.ready,false);
  bank.step(.1);
  assert.equal(bank.ready,true);
  bank.step(1);
  assert.equal(bank.snapshot().inputKW,0);
  assert.equal(bank.exchange(15),240);
  balance(bank,180);
});

test('SOSSIM 每位一套，回充取单口及全站上限，提前充满的服务位不再吸收余电',()=>{
  const station={kind:'swap',pack_kwh:80,swap_minutes:8,ports:2,rate:40,chargeKW:60,
    efficiency:1,source,fields:[field('A',span(0,36000,120))]};
  const bank=new SwapStorage(station,80);
  assert.equal(bank.snapshot().capacityKWh,160);
  assert.equal(bank.exchange(60),80);
  assert.equal(bank.exchange(0),80);
  assert.equal(bank.exchange(0),null);
  bank.step(3600);
  // First half-hour: 20 + 10 kWh. Remaining half-hour: one port at 40 kW.
  close(bank.snapshot().storedKWh,110);
  assert.equal(bank.snapshot().readySets,1);
  assert.equal(bank.snapshot().inputKW,40);
  bank.step(7200);
  const s=bank.snapshot();
  assert.equal(s.readySets,2);
  assert.equal(s.inputKW,0);
  close(s.receivedKWh,100);
  close(s.unusedKWh,260);
  balance(bank,160);
});

test('拒绝重复供电源、错误功率单位、时段重叠、容量不匹配与无效余电交接',()=>{
  const a=field('A',span(0,5,10));
  for(const input of [null,{kind:'electric'},{powerMW:50},{pack_kwh:80},{ports:0},
    {chargeKW:-1},{efficiency:1.1},{efficiency:0},{initialKWh:[250]},{initialKWh:[-4]},
    {capacityKWh:241},{capacityKWh:480,initialKWh:[120]},{source},{fields:[a]},
    {source,fields:[a,a]},{source,fields:[field('A',span(0,3,1),span(2,4,2))]},
    {source,fields:[field('A',span(2,2,4))]},{source,fields:[field('A',span(0,5,Infinity))]},
    {source,fields:[field('A',{fromS:0,toS:5,outputMW:50})]}])
    assert.throws(()=>normalizeStorage(input));
  const bank=new SwapStorage(),before=bank.snapshot();
  for(const bad of [-1,NaN,Infinity,241])assert.throws(()=>bank.exchange(bad));
  for(const bad of [-1,NaN,Infinity])assert.throws(()=>bank.step(bad));
  assert.deepEqual(bank.snapshot(),before);
});
