import {test} from 'node:test';
import assert from 'node:assert/strict';
import {prepareField} from './fleet-prepare.mjs';
import {schedule} from './fleet.mjs';

const p=(x,y)=>({x,y});
const road=(key,type,points)=>({key,id:key,type,points,widthM:4,evidence:'operator_confirmed',enabled:true});
const input=()=>({
  project_id:'p2',site_id:'f4',project_name:'新项目',site_name:'四号场',geometry_revision:4,
  roads:[
    road('u','main',[p(0,50),p(0,-50),p(200,-50),p(200,50)]),
    road('a','work',[p(0,0),p(200,0)]),
    road('b','work',[p(0,20),p(200,20)])
  ],
  mirrors:[
    {id:'A1',road:'a',...p(50,3)},
    {id:'A2',road:'a',...p(85,3)},
    {id:'B1',road:'b',...p(60,23)}
  ]
});
const service=()=>[
  {id:'S',kind:'swap',label:'本场换电',...p(30,-50)},
  {id:'W',kind:'water',fillLPerS:8,...p(140,-50)}
];
const hasIssue=pattern=>e=>Array.isArray(e.issues)&&e.issues.some(i=>pattern.test(i));

test('直排新场按需准备，缺少塔位和补给点时使用本场连通主路，不修改原始数据',()=>{
  const f=input(),before=structuredClone(f);
  const {network:n,preparation}=prepareField(f);
  assert.deepEqual(f,before);
  assert.equal(n.tower,null);
  assert.equal(n.stats.layout,'row');
  assert.equal(n.stats.pitchM,20);
  assert.equal(n.stats.rings,0);
  assert.equal(n.stats.rows,2);
  assert.equal(n.stats.reachable,3);
  assert.match(n.stats.source,/新项目 · 四号场/);
  assert.ok(n.lanes.every(l=>l.ring===null&&!l.label.includes('环')));
  assert.equal(n.stations.length,2);
  for(const s of n.stations){
    assert.ok(s.temporary);
    assert.ok(n.path(s.node,n.lanes[0].from));
    assert.ok(n.path(n.lanes[0].to,s.node));
  }
  assert.ok(preparation.some(t=>t.includes('临时换电站')));
  assert.ok(preparation.some(t=>t.includes('临时补水点')));
  const result=schedule(n,{vehicles:2,swapSites:1});
  assert.equal(result.summary.washed,3);
  assert.equal(result.summary.duplicateCount,0);
  assert.throws(()=>prepareField(f,{allowInferred:false}),hasIssue(/换电站/));
});

test('真实站位优先，精确落在主路中间的进出口可接入，禁用推断不会增设候选位',()=>{
  const f=input();f.stations=service();
  const {network:n}=prepareField(f,{allowInferred:false});
  assert.equal(n.stations.length,2);
  assert.equal(n.stations[0].label,'本场换电');
  assert.equal(n.stations[1].fillLPerS,8);
  assert.equal(n.swapCandidates.length,0);
  assert.ok(n.stations.every(s=>!s.temporary));
  assert.equal(n.stats.traversalM,400);
  f.stations[0].y+=.03;
  assert.throws(()=>prepareField(f,{allowInferred:false}),hasIssue(/换电站/));
});

test('未标宽度和流量按选项处理，明确过窄的道路不能放宽',()=>{
  const f=input();f.stations=service();
  delete f.stations[1].fillLPerS;
  delete f.roads[1].widthM;
  f.roads[2].widthM=2;
  const {network:n,preparation}=prepareField(f);
  assert.equal(n.stats.reachable,2);
  assert.equal(n.stations[1].fillLPerS,5);
  assert.ok(preparation.some(t=>t.includes('4 m')));
  assert.throws(()=>prepareField(f,{allowInferred:false}),hasIssue(/流量/));
});

test('按原作业道标识接续被分段的直排道路，不跨真实断点',()=>{
  const f=input();f.stations=service();
  f.roads.splice(1,2,...[
    road('part1','work',[p(0,0),p(100,0)]),
    road('part2','work',[p(100,0),p(200,0)])
  ].map(r=>({...r,parent:'a'})));
  assert.equal(prepareField(f,{allowInferred:false}).network.stats.reachable,2);
  f.roads[1].points[1].x-=.1;
  assert.throws(()=>prepareField(f),hasIssue(/贯通镜道/));
  f.roads[0].points.splice(2,0,null);
  assert.throws(()=>prepareField(f),hasIssue(/主干道/));
});

test('缺少数据或跨场记录逐场报告，绝不退回默认工程',()=>{
  assert.throws(()=>prepareField({...input(),mirrors:[]}),hasIssue(/镜位/));
  assert.throws(()=>prepareField({...input(),roads:[]}),hasIssue(/主干道/));
  const {network:n2}=prepareField({...input(),ledger_count:10});
  assert.equal(n2.stats.total,10);
  assert.equal(n2.stats.positioned,3);
  assert.equal(n2.stats.uncovered,7);
  const f=input();f.mirrors[0].site_id='other';
  assert.throws(()=>prepareField(f),hasIssue(/其他场区/));
  const mixed=input();mixed.roads[2].type='ring';mixed.roads[2].ring='A-3';
  const n=prepareField(mixed).network;
  assert.equal(n.stats.layout,'mixed');
  assert.equal(n.stats.pitchM,null);
  assert.equal(n.stats.reachable,3);
  assert.equal(n.stats.rings,1);
  assert.ok(n.lanes.some(l=>l.label.includes('A-3')));
});
