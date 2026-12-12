import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {buildNetwork} from './fleet-network.mjs';
import {fleetConfig,schedule} from './fleet.mjs';

// Eight lanes and a U-shaped main road. Everyone leaves by the same gate.
// The last lane uses a planning connection to exercise strict reachability.
function field(){
  const xy=(x,y)=>({x,y});
  const road=(id,points,ring)=>({id,key:id,ring,points,widthM:4,type:ring?'ring':'main',
    enabled:true,evidence:ring===8?'dt_ring_extension':'operator_confirmed'});
  const rows=Array.from({length:8},(_,i)=>20*i);
  const main=road('main',[...rows.map(y=>xy(0,y)).reverse(),xy(0,-20),xy(0,-40),xy(200,-40),
    ...rows.map(y=>xy(200,y))]);
  const rings=rows.map((y,i)=>road('r'+i,[xy(0,y),xy(200,y)],i+1));
  return {geometry_revision:1,tower:xy(100,-140),roads:[main,...rings],
    mirrors:rings.flatMap((r,i)=>Array.from({length:24},(_,j)=>({
      id:r.id+'/'+j,road:r.key,...xy(8+8*j,rows[i]+3)}))),
    stations:[{id:'swap',kind:'swap',...xy(0,-40)},{id:'water',kind:'water',fillLPerS:5,...xy(0,-20)}]};
}

const four={vehicles:4,manual:1,swapSites:1,swapBays:1,waterBays:1,spareSets:2};
const near=(a,b,tol=1e-6)=>assert.ok(Math.abs(a-b)<=tol,a+' ≠ '+b);
const sum=(rows,key)=>rows.reduce((n,r)=>n+r[key],0);

function audit(run){
  const {field,summary:s,vehicles,bookings,config:c,storage}=run;
  assert.equal(vehicles.length,c.vehicles);
  assert.equal(vehicles.filter(v=>v.manual).length,c.manual);
  assert.equal(s.duplicateCount,0);
  assert.equal(s.washed,sum(vehicles,'washed'));
  assert.equal(s.washed+s.unserved,field.stats.total);
  const lanes=new Map(field.lanes.map(l=>[l.id,l]));
  const completed=new Set();
  const services=[];
  let avoided=0,queued=0,waterUsed=0,workers=0;
  for(const v of vehicles){
    let prev,active=null,count=0;
    for(const row of v.segments){
      near(row.startS,prev?.endS??0);
      assert.ok(row.endS>row.startS);
      if(prev)assert.deepEqual(row.before,prev.after);
      const {kind,laneId,before,after}=row;
      assert.ok(after.energyKWh>=0 && after.energyKWh<=240);
      assert.ok(after.waterL>=0 && after.waterL<=10000);
      // A pedestrian hold is allowed inside a wash, a supply detour is not.
      if(active!==null){
        assert.equal(laneId,active);
        assert.ok(kind==='wash' || kind==='worker');
      }
      if(kind==='wash'){
        const lane=lanes.get(laneId);
        assert.equal(v.id,lane.vehicleId);
        assert.ok(!completed.has(laneId),'mirror lane washed more than once');
        const n=after.washed-before.washed;
        assert.ok(n>0);
        assert.equal(row.offsetsM.length,n);
        row.offsetsM.forEach((d,i,arr)=>assert.ok(d>=-1e-6&&d<=row.meters+1e-6&&(!i||arr[i-1]<=d)));
        count+=n;
        assert.ok(count<=lane.count);
        near(before.waterL-after.waterL,n*.8*5.8*3.5,.002);
        waterUsed+=before.waterL-after.waterL;
        active=laneId;
        if(count===lane.count){
          completed.add(laneId);active=null;count=0;
        }
      }else assert.equal(after.washed,before.washed);
      if(kind==='worker' || kind==='yield'){
        avoided+=row.endS-row.startS;
        if(kind==='worker'){
          workers++;
          assert.equal(active,laneId);
          assert.ok(row.workerFrom && row.workerTo);
        }else assert.ok(vehicles.some(other=>other.id===row.peer && other.id!==v.id));
      }
      if(kind==='queue')queued+=row.endS-row.startS;
      if(kind==='water' || kind==='swap')services.push({...row,vehicleId:v.id});
      prev=row;
    }
    assert.equal(active,null);
    assert.equal(prev?.after.washed??0,v.washed);
  }
  near(s.durationS,Math.max(0,...vehicles.map(v=>v.segments.at(-1)?.endS??0)));
  near(waterUsed,s.washed*.8*5.8*3.5,.01);
  assert.equal(s.workerStops,workers);
  near(s.avoidS,avoided);
  near(s.waitS,queued);
  assert.equal(completed.size,s.laneCount);
  near(sum(field.lanes.filter(l=>completed.has(l.id)),'lengthM'),s.workM);
  assert.equal(services.length,bookings.length);
  assert.equal(bookings.length,s.stops);
  assert.equal(bookings.filter(b=>b.kind==='swap').length,s.swaps);
  assert.equal(bookings.filter(b=>b.kind==='water').length,s.refills);
  const occupied=new Map();
  for(const b of bookings){
    assert.ok(b.reservedS<=b.arrivalS && b.arrivalS<=b.startS && b.startS<b.endS);
    near(b.waitS,b.startS-b.arrivalS);
    assert.ok(b.bay>=1 && b.bay<=(b.kind==='swap'?c.swapBays:c.waterBays));
    const bay=b.stationId+'/'+b.bay;
    assert.ok((occupied.get(bay)??0)<=b.startS,'overlapping bay '+bay);
    occupied.set(bay,b.endS);
    const i=services.findIndex(row=>row.vehicleId===b.vehicleId && row.stationId===b.stationId &&
      row.kind===b.kind && row.bay===b.bay && Math.abs(row.startS-b.startS)<1e-6);
    assert.ok(i>=0,'unmatched reservation');
    const [row]=services.splice(i,1);
    near(row.endS,b.endS);
    if(b.kind==='swap'){
      near(row.before.energyKWh,b.oldKWh,.001);
      assert.equal(row.after.energyKWh,b.newKWh);
    }else{
      near(row.before.waterL+b.litres,10000,.001);
      assert.equal(row.after.waterL,10000);
    }
  }
  assert.equal(storage.swaps,s.swaps);
  near(storage.issuedKWh,240*s.swaps);
  near(storage.receivedKWh,storage.chargedKWh+storage.lossKWh);
  for(const [id,b] of Object.entries(storage.byStation)){
    assert.equal(b.swaps,bookings.filter(job=>job.stationId===id && job.kind==='swap').length);
    assert.equal(b.sets,c.spareSets);
    for(const p of b.timeline){
      assert.ok(p.readySets>=0 && p.reservedSets>=0 && p.readySets+p.reservedSets<=c.spareSets);
      assert.ok(p.storedKWh>=0 && p.storedKWh<=b.capacityKWh+1e-6);
    }
    near(b.timeline.at(-1).at,s.durationS);
    assert.equal(b.reservedSets,0);
    near(b.storedKWh,b.timeline[0].storedKWh+b.returnedKWh+b.chargedKWh-b.issuedKWh);
  }
}

test('fleet size, minority of human drivers and resource bounds',()=>{
  assert.equal(fleetConfig({vehicles:2}).manual,0);
  for(const bad of [{manual:2},{vehicles:4.5},{spareSets:0},{swapSites:0},{swapBays:0},{waterBays:0},{workers:'off'}]){
    assert.throws(()=>fleetConfig({...four,...bad}));
  }
});

test('shared entrance, single lane owner and deterministic human-vehicle conflicts',()=>{
  const n=buildNetwork(field());
  const cfg={...four,workers:false};
  const a=schedule(n,cfg);
  audit(a);
  assert.equal(a.summary.washed,8*24);
  assert.equal(a.summary.laneCount,8);
  assert.equal(a.summary.workerStops,0);
  assert.ok(a.summary.manualStops>0 && a.summary.roadStops>0);
  assert.ok(a.vehicles.every(v=>v.washed>0));
  assert.deepEqual(schedule(n,cfg).vehicles,a.vehicles);
  // An overlapping candidate must not give duplicate credit for a shared ID.
  n.lanes[1].mirrorIds.push(n.lanes[0].mirrorIds[0]);
  const overlap=schedule(n,cfg);
  audit(overlap);
  assert.equal(overlap.summary.washed,8*24);
});

test('low departure reserves both resources, queues for bays and depleted stock before lane entry',()=>{
  const n=buildNetwork(field());
  const run=schedule(n,{...four,exercise:true});
  audit(run);
  assert.equal(run.summary.washed,n.stats.total);
  assert.ok(run.summary.stockWaitS>0);
  for(const kind of ['water','swap']){
    assert.ok(run.bookings.some(b=>b.kind===kind && b.waitS>0));
  }
  for(const v of run.vehicles){
    const firstWash=v.segments.findIndex(row=>row.kind==='wash');
    if(firstWash<0)continue;
    const before=v.segments.slice(0,firstWash);
    for(const kind of ['swap','water'])assert.ok(before.some(s=>s.kind===kind));
  }
  const parallel=schedule(n,{...four,exercise:true,spareSets:4,swapBays:2,waterBays:2});
  audit(parallel);
  assert.ok(parallel.bookings.some(b=>b.kind==='swap' && b.bay===2));
  assert.ok(parallel.bookings.some(b=>b.kind==='water' && b.bay===2));
  assert.ok(parallel.summary.waitS<run.summary.waitS);
});

test('missing roads, power and inventory leave tasks incomplete without inventing bypasses',()=>{
  const n=buildNetwork(field(),{allowInferred:false});
  const strict=schedule(n,{...four,allowInferred:false});
  audit(strict);
  assert.equal(strict.summary.washed,7*24);
  assert.equal(strict.summary.unserved,24);
  const outage=schedule(n,{...four,exercise:true,storage:{source:'测试停电',initialKWh:[0,0],fields:[]}});
  audit(outage);
  assert.equal(outage.summary.washed,0);
  assert.equal(outage.summary.swaps,0);
  assert.ok(outage.summary.reason);
  const broken=field();
  broken.stations=[];
  const missing=schedule(buildNetwork(broken),four);
  audit(missing);
  assert.equal(missing.summary.washed,0);
  assert.equal(missing.summary.unserved,8*24);
});

const source=process.env.HELIO_FLEET_FIELD;
test('ECS Delingha 50 MW · whole-field dispatch, exclusive ownership and replenishment', {skip:!source},t=>{
  const input=JSON.parse(readFileSync(source,'utf8'));
  assert.equal(input.site_id,'project-01-site-1');
  for(const allowInferred of [true,false]){
    const n=buildNetwork(input,{allowInferred});
    const run=schedule(n,{allowInferred});
    audit(run);
    const s=run.summary;
    assert.equal(s.washed,n.stats.reachable);
    assert.equal(sum(run.field.gaps,'count'),n.stats.positioned-n.stats.reachable);
    near(s.workM,n.stats.traversalM);
    if(allowInferred){
      assert.ok(s.swaps>0 && s.refills>0 && s.workerStops>0 && s.manualStops>0);
      assert.ok(s.waitS>0);
    }
    t.diagnostic(JSON.stringify({allowInferred,washed:s.washed,unserved:s.unserved,lanes:s.laneCount,
      durationS:s.durationS,workM:s.workM,transferM:s.transferM,serviceM:s.serviceM,
      swaps:s.swaps,water:s.refills,waitS:s.waitS,workerStops:s.workerStops,manualStops:s.manualStops}));
  }
});
