import test from 'node:test';
import assert from 'node:assert/strict';
import {createDemo} from './scene.mjs';
import {SwapCycle} from './swap.mjs';

const bay={ready:true,aligned:true,speedMps:0,dxM:0,dyM:0,yawRad:0};
const vehicle=()=>createDemo().vehicle;
const waitFor=(cycle,phase,feedback=bay)=>{
  let s=cycle.snapshot();
  for(let i=0;i<1500 && !s.done && !s.fault && s.phase!==phase;i++)s=cycle.step(.05,feedback);
  assert.equal(s.phase,phase,s.fault??s.phase);
  return s;
};
const atHome=r=>Math.abs(r.x-r.homeX)<1e-8 && Math.abs(r.y-r.railY)<1e-8 && Math.abs(r.z-r.lowZ)<1e-8;
const pair=(s,id)=>s.robots.filter(r=>r.id===id);

test('双侧各一组 A/B 依次承托，旧包和新包的归属在各自锁止确认后切换',()=>{
  const cycle=new SwapCycle(vehicle());
  const phases=new Set();
  let s=cycle.snapshot();
  assert.equal(s.robots.length,4);
  assert.deepEqual(s.robots.map(r=>r.side).sort(),[-1,-1,1,1]);
  for(let i=0;i<1500 && !s.done;i++) {
    phases.add(s.phase);
    const prev=s;
    s=cycle.step(.05,bay);
    assert.equal(s.fault,null);
    for(const kind of ['old','new']) {
      const held=s.robots.filter(r=>r.load===kind);
      assert.equal(held.length+(s.onVehicle===kind?2:0),2);
    }
    if(s.active==='A')assert.ok(pair(s,'B').every(r=>atHome(r)&&r.load==='new'));
    if(s.active==='B')assert.ok(pair(s,'A').every(r=>atHome(r)&&r.load==='old'));
    if(s.phase==='a-unlock'||s.phase==='b-lock')assert.ok(s.alignmentErrorM<1e-8);
    if(prev.onVehicle!==s.onVehicle) {
      assert.equal(prev.phase,s.onVehicle?'b-lock':'a-unlock');
      assert.equal(s.fastener,s.onVehicle?1:0);
    }
    for(const [i,r] of s.robots.entries()) {
      const p=prev.robots[i];
      assert.ok(Math.abs(r.x-p.x)<=.8*.05+1e-8);
      assert.ok(Math.abs(r.y-p.y)<=.42*.05+1e-8);
      assert.ok(Math.abs(r.z-p.z)<=.12*.05+1e-8);
      if(Math.abs(r.y-p.y)>1e-8)assert.ok(Math.abs(r.z-r.lowZ)<1e-8);
    }
  }
  assert.ok(s.done);
  assert.ok(s.locked && s.onVehicle==='new' && s.robots.every(atHome));
  assert.deepEqual([...phases],['settle',...['a','b'].flatMap(id=>
    ['approach','align','insert','lift','support',id==='a'?'unlock':'lock','lower','retract','park']
      .map(action=>id+'-'+action)),'verify']);
  assert.deepEqual(cycle.step(60,null),s);
});

test('旋转停车位按每个包的安装坐标及偏航独立对准，支撑点在包底',()=>{
  const v=vehicle(),b={...bay,dxM:.087,dyM:-.062,yawRad:.021};
  v.battery.packs.reverse();
  v.battery.packs[0].x-=.15;
  v.battery.packs[0].height-=.08;
  const cycle=new SwapCycle(v);
  for(const phase of ['a-support','b-support']) {
    const s=waitFor(cycle,phase,b);
    for(const r of pair(s,s.active)) {
      const p=v.battery.packs[r.packIndex],c=Math.cos(b.yawRad),sn=Math.sin(b.yawRad);
      assert.equal(r.side,Math.sign(p.y));
      assert.ok(Math.abs(r.x-(b.dxM+p.x*c-p.y*sn))<1e-8);
      assert.ok(Math.abs(r.y-(b.dyM+p.x*sn+p.y*c))<1e-8);
      assert.ok(Math.abs(r.z-(p.z-p.height/2))<1e-8);
      assert.ok(Math.abs(r.yawRad-b.yawRad)<1e-8);
    }
  }
  waitFor(cycle,'done',b);
});

test('未停稳、对位丢失、备电缺失时不启动，进行中移位立即保持原姿态',()=>{
  for(const invalid of [null,{...bay,ready:false},{...bay,aligned:false},{...bay,speedMps:.02},
    {...bay,dxM:.11},{...bay,dyM:-.11},{...bay,yawRad:.04},{...bay,speedMps:NaN}]) {
    const cycle=new SwapCycle(vehicle()),s=cycle.step(1,invalid);
    assert.ok(s.fault && s.robots.every(atHome) && s.onVehicle==='old' && !s.done);
    assert.deepEqual(cycle.step(80,bay),s);
  }
  const cycle=new SwapCycle(vehicle()),before=waitFor(cycle,'a-retract');
  const s=cycle.step(.1,{...bay,dxM:.01});
  assert.ok(s.fault && !s.done && !s.locked && !s.onVehicle);
  assert.deepEqual(s.robots,before.robots);
});

test('缺帧、旧帧、错位、单侧承托及紧固反馈故障均停止，未确认时不交包',()=>{
  for(const [phase,inject] of [
    ['a-approach',()=>null],
    ['a-align',f=>{f.seq--;return f;}],
    ['a-insert',f=>{f.robots[0].y+=.1;return f;}],
    ['a-unlock',f=>{f.robots.find(r=>r.id==='A').supported=false;return f;}],
    ['b-lock',f=>{delete f.robots.find(r=>r.id==='B').locked;return f;}],
    ['verify',f=>{f.robots.pop();return f;}]
  ]) {
    const cycle=new SwapCycle(vehicle(),{receiver:f=>f.phase===phase?inject(f):f});
    const before=waitFor(cycle,phase);
    const s=cycle.step(.05,bay);
    assert.ok(s.fault && !s.done,phase);
    assert.equal(s.onVehicle,before.onVehicle);
    assert.equal(s.fastener,before.fastener);
    assert.deepEqual(s.robots,before.robots);
    assert.deepEqual(cycle.step(120,bay),s);
  }
});

test('不合规包位、轮间空间不足和同侧双包禁止启动',()=>{
  for(const edit of [
    v=>v.battery=null,
    v=>v.battery.packs.pop(),
    v=>v.battery.packs[1].y=.9,
    v=>v.battery.packs[0].length=4.5,
    v=>v.battery.packs[1].z=.35,
    v=>v.wheels.find(w=>w.y<0&&w.x>0).x=2.2
  ]) {
    const v=vehicle();edit(v);
    const s=new SwapCycle(v).step(90,bay);
    assert.ok(s.fault && !s.done && s.robots.length===0);
  }
});

test('零时间步可暂停，分步和整段推进一致，限时或无效配置不会放行',()=>{
  const cycle=new SwapCycle(vehicle());
  const before=cycle.step(8,bay);
  assert.deepEqual(cycle.step(0,null),before);
  const after=cycle.step(75,bay);
  const coarse=new SwapCycle(vehicle()).step(83,bay);
  assert.ok(after.done && coarse.done);
  assert.ok(after.robots.every(atHome) && coarse.robots.every(atHome));
  assert.ok(Math.abs(after.elapsedS-coarse.elapsedS)<1e-8);
  assert.ok(new SwapCycle(vehicle(),{timeoutS:2}).step(5,bay).fault);
  assert.throws(()=>new SwapCycle(vehicle(),{fastenS:0}));
  assert.throws(()=>new SwapCycle(vehicle()).step(-1,bay));
});
