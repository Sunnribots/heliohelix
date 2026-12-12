import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {buildNetwork} from './fleet-network.mjs';

const xy=(x,y)=>({x,y});
const key=p=>p.x+','+p.y;
function fixture() {
  const road=(id,points,ring=null)=>({id,key:id,enabled:true,widthM:4,points,
    ring,type:ring?'ring':'main',evidence:'operator_confirmed'});
  return {
    geometry_revision:1,tower:xy(50,100),
    stations:[
      {kind:'swap',id:'swap',...xy(0,-20)},
      {kind:'water',id:'water',fillLPerS:10,...xy(100,-20)}
    ],
    roads:[
      road('main',[xy(0,0),xy(0,-20),xy(100,-20),xy(100,0)]),
      road('east',[xy(50,0),xy(100,0)],'2'),
      road('west',[xy(0,0),xy(50,0)],'2')
    ],
    mirrors:[
      {id:'a',road:'west',...xy(20,3)},
      {id:'b',road:'east',...xy(65,3)},
      {id:'c',road:null,...xy(50,3)},
      {id:'d',road:'east',...xy(35,15)},
      {id:'e',road:'east',review:'blocked',...xy(80,2)},
      {id:'f',road:'west'}
    ]
  };
}

test('join ring seams, assign a mirror at the seam once and return via road vertices',()=>{
  const f=fixture(),n=buildNetwork(f);
  assert.equal(n.stats.total,6);
  assert.equal(n.stats.positioned,5);
  assert.equal(n.stats.reachable,3);
  assert.equal(n.stats.inferredMirrors,1);
  assert.equal(n.stats.beyondReach,1);
  assert.equal(n.stats.blocked,1);
  assert.equal(n.stats.traversalM,100);
  assert.equal(n.lanes.length,1);
  const [lane]=n.lanes;
  assert.equal(lane.reversible,true);
  assert.equal(n.distance(lane.to,lane.from),140);
  assert.equal(n.distance('missing',lane.to),Infinity);
  assert.equal(n.path(lane.to,'missing'),null);
  const p=n.path(lane.to,lane.from);
  assert.equal(p.points.length,4);
  assert.equal(key(p.points[0]),lane.to);
  assert.equal(key(p.points.at(-1)),lane.from);
  assert.deepEqual(n.path(lane.from,lane.to).points,p.points.slice().reverse());
  assert.deepEqual(lane.mirrorIds,lane.from==='0,0'?['a','c','b']:['b','c','a']);
  assert.deepEqual(lane.mirrorOffsetsM,lane.from==='0,0'?[20,50,65]:[35,50,80]);
  assert.equal(n.stations.find(s=>s.kind==='water').fillLPerS,10);
  f.mirrors.push({...f.mirrors[0]});
  assert.throws(()=>buildNetwork(f),/重复/);
});

test('a road gap, blocked section, absent return or insufficient turning space leaves the lane uncovered',()=>{
  for(const change of [
    f=>f.roads[1].points[0].x+=.1,
    f=>f.roads[1].enabled=false,
    f=>f.roads[1].widthM=2,
    f=>f.roads[0].oneWay=true,
    f=>f.stations[0].x+=.1
  ]){
    const f=fixture();change(f);
    assert.equal(buildNetwork(f).stats.reachable,0);
  }
  const n=buildNetwork(fixture(),{turnRadiusM:25});
  assert.equal(n.stats.turnRejected,1);
  assert.equal(n.stats.reachable,0);
});

test('directions and inference switches are honoured separately',()=>{
  const f=fixture();
  f.roads[2].oneWay=true;
  const [l]=buildNetwork(f).lanes;
  assert.equal(l.reversible,false);
  assert.equal(l.from,'0,0');
  assert.equal(buildNetwork(f,{allowInferred:false}).stats.reachable,2);
  f.roads[1].evidence='dt_ring_extension';
  assert.equal(buildNetwork(f,{allowInferred:false}).stats.reachable,0);
  assert.equal(buildNetwork(f).stats.reachable,3);
});

test('only registered shared DT anchors within half a metre bridge ring endpoints in planning mode',()=>{
  const f=fixture();
  f.roads[1].points[0].x=50.5;
  f.publishedJunctions=[{name:'gate',x:50,y:0,ends:[
    {road:'east',side:'from',registered:true,gapM:.5},
    {road:'west',side:'to',registered:false,gapM:0}
  ]}];
  const before=structuredClone(f);
  const n=buildNetwork(f);
  assert.deepEqual(f,before);
  assert.equal(n.stats.publishedJunctions,1);
  assert.equal(n.stats.reachable,3);
  assert.ok(n.lanes[0].points.some(p=>p.x===50.5));
  assert.equal(buildNetwork(f,{allowInferred:false}).stats.reachable,0);
  for(const change of [
    j=>j.name='',
    j=>j.ends.pop(),
    j=>j.ends[0].registered=false,
    j=>j.ends[0].gapM=.50001,
    j=>j.x=45
  ]) {
    const candidate=structuredClone(f);
    change(candidate.publishedJunctions[0]);
    assert.equal(buildNetwork(candidate).stats.reachable,0);
  }
});

const privateField=process.env.HELIO_FLEET_FIELD;
test('ECS Delingha · complete unique ownership, connected stations, through lanes and independent mileage estimate',
  {skip:!privateField},()=>{
    const f=JSON.parse(readFileSync(privateField,'utf8'));
    assert.equal(f.site_id,'project-01-site-1');
    const n=buildNetwork(f),strict=buildNetwork(f,{allowInferred:false});
    const {stats,stations,swapCandidates,lanes}=n;
    if(f.publishedJunctions?.length) {
      assert.ok(stats.publishedJunctions>0);
      assert.equal(strict.stats.publishedJunctions,0);
      const direct=buildNetwork({...f,publishedJunctions:[]});
      const covered=new Set(lanes.flatMap(l=>l.mirrorIds));
      assert.equal(direct.lanes.flatMap(l=>l.mirrorIds).filter(id=>!covered.has(id)).length,0);
      assert.ok(stats.reachable>=direct.stats.reachable);
      assert.deepEqual(n.stations,direct.stations);
      assert.deepEqual(n.roads,direct.roads);
    }
    const depot=stations.find(s=>s.kind==='swap').node;
    assert.ok(stats.total>25000);
    assert.ok(stats.reachable>stats.total*.7);
    assert.ok(stats.reachable>=strict.stats.reachable);
    assert.ok(stats.traversalM>=strict.stats.traversalM);
    assert.ok(Math.abs(stats.traversalM/stats.reachableEstimatedM-1)<.25);
    assert.equal(stats.uncovered,stats.total-stats.positioned+stats.unmatchedRoad+stats.noThroughLane+
      stats.beyondReach+stats.blocked+stats.ineligibleRoad);
    assert.equal(new Set(lanes.flatMap(l=>l.mirrorIds)).size,stats.reachable);
    assert.equal(new Set(lanes.map(l=>l.id)).size,lanes.length);
    assert.equal(new Set(lanes.map(l=>l.label)).size,lanes.length);
    assert.ok(swapCandidates.length>1);
    assert.ok(stations.some(s=>s.kind==='water'&&s.fillLPerS>0));
    for(const s of [...stations,...swapCandidates]) {
      assert.ok(n.path(depot,s.node));
      assert.ok(n.path(s.node,depot));
      if(s.candidate)assert.ok(f.mirrors.every(m=>Math.hypot(m.x-s.x,m.y-s.y)>=12));
    }
    for(const lane of lanes) {
      assert.equal(key(lane.points[0]),lane.from);
      assert.equal(key(lane.points.at(-1)),lane.to);
      assert.ok(n.path(depot,lane.from));
      assert.ok(n.path(lane.to,depot));
      assert.ok(lane.mirrorOffsetsM.every((d,i)=>d>=0&&d<=lane.lengthM&&(!i||d>=lane.mirrorOffsetsM[i-1])));
    }
  });
