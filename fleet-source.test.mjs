import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {existsSync,mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import http from 'node:http';
import adapter from './deploy/fleet-source.cjs';

const hash=createHash('sha256').update('operator-test').digest('hex');
const selection={project_id:'p-other',site:'row1'};
function fixture(){
  const calls=[],tx=[];
  const identity={projects:[{id:'p-other',name:'直排试验场',hidden_site_ids:['hidden']} ]};
  const xy=(x,y)=>({x,y});
  const road=(key,type,points)=>({key,id:key,site_id:'row1',work_path_type:type,width_m:4,points,enabled:true});
  const snapshot={
    project:{id:'p-other',name:'直排试验场'},geometry_revision:2,
    fields:[{id:'row1',name:'直排'},{id:'hidden'}],
    geometry:{roads:[road('u','main',[xy(0,50),xy(0,-50),xy(200,-50),xy(200,50)]),
      road('b','work',[xy(0,20),xy(200,20)]),{site_id:'hidden',key:'secret'}],
      mirrors:[{id:'m',site_id:'row1',road:'b',x:60,y:24.5},
        {id:'other',site_id:'hidden',x:60,y:24.5}],
      water:[{site_id:'hidden',kind:'water',enabled:true,x:70,y:0}]},
    energy:[{site_id:'hidden',kind:'swap',enabled:true,x:60,y:0}]
  };
  const source={
    session:(_,h)=>h===hash?{id:'operator'}:null,
    projects:()=>identity,
    readProjectSnapshot(store,auth,q,opts){
      assert.equal(auth,identity);
      assert.equal(q.get('project_id'),'p-other');
      assert.equal(opts.preview,true);
      calls.push(q.toString());return snapshot;
    }
  };
  const store={db:{exec:s=>tx.push(s)},sites(id){
    assert.equal(id,'p-other');
    return [{id:'row1',name:'直排'},{id:'hidden',name:'不可见'}];
  }};
  return {source,store,identity,calls,tx,snapshot};
}

test('目录只读已授权镜场名称，不提前拉几何，执行时重新核对归属',()=>{
  const {store,source,calls,identity,tx}=fixture();
  const read=choice=>adapter.read(store,source,hash,choice);
  assert.deepEqual(read(),{projects:[{id:'p-other',name:'直排试验场',sites:[{id:'row1',name:'直排'}]}]});
  assert.throws(()=>read({...selection,site:'hidden'}),{status:404});
  assert.throws(()=>read({...selection,project_id:'p1'}),{status:403});
  identity.projects[0].hidden_site_ids.push('row1');
  assert.throws(()=>read(selection),{status:404});
  assert.equal(calls.length,0);
  assert.deepEqual(tx,Array(4).fill(['BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY','ROLLBACK']).flat());
});

test('单场导出不夹带其他场区镜位、设施与路段，未提供塔位时保留空值',()=>{
  const {source,store,tx}=fixture();
  const data=adapter.read(store,source,hash,selection);
  assert.equal(data.tower,null);
  assert.equal(data.stations.length,0);
  assert.deepEqual(data.mirrors.map(s=>s.id),['m']);
  assert.deepEqual(data.roads.map(s=>s.key),['u','b']);
  source.readProjectSnapshot=()=>{throw Error('broken');};
  assert.throws(()=>adapter.read(store,source,hash,selection),/broken/);
  assert.equal(tx.at(-1),'ROLLBACK');
});

test('双服务仅对选中镜场计算，允许现场临时补位，修复缺项可重试',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'helio-fields-'));
  const db=join(dir,'reader.sock'),socketPath=join(dir,'scheduler.sock');
  const {store,source,calls,snapshot}=fixture();
  const reader=adapter.serve(store,source,db);
  const child=spawn(process.execPath,['fleet-server.mjs',db,socketPath],{stdio:'inherit'});
  const query=(path,method='GET',body={},token='operator-test')=>new Promise((resolve,reject)=>{
    const req=http.request({socketPath,path,method,headers:{'content-type':'application/json',
      cookie:'mfososs_session='+token}},res=>{
      const chunks=[];
      res.on('data',c=>chunks.push(c));
      res.on('end',()=>resolve({status:res.statusCode,...JSON.parse(Buffer.concat(chunks).toString())}));
    });
    req.on('error',reject);
    req.end(method==='POST'?JSON.stringify(body):undefined);
  });
  try{
    for(let i=0;i<120&&!existsSync(socketPath);i++)await delay(50);
    assert.equal((await query('/fleet-fields','GET',{},'expired')).status,401);
    assert.equal((await query('/fleet-fields')).projects[0].sites.length,1);
    assert.equal((await query('/fleet-run','POST')).status,400);
    assert.equal((await query('/fleet-run?project_id=p-other&site=hidden','POST')).status,404);
    const trial='/single-scene?'+new URLSearchParams(selection);
    assert.equal((await query(trial,'GET',{},'expired')).status,401);
    assert.equal((await query(trial+'&site=row1')).status,400);
    assert.equal((await query('/single-scene?project_id=p-other&site=hidden')).status,404);
    assert.equal((await query('/single-scene?project_id=wrong&site=row1')).status,403);
    assert.equal(calls.length,0);
    const single=await query(trial);
    assert.equal(single.status,200,JSON.stringify(single.issues));
    assert.equal(single.site_id,'row1');
    assert.equal(single.project.id,'p-other');
    assert.deepEqual(single.geometry.mirrors.map(m=>m.id),['m']);
    assert.deepEqual(single.heliohelix.service.obstacleMirrors,[]);
    assert.equal(calls.length,1);
    const run='/fleet-run?'+new URLSearchParams(selection);
    const first=await query(run,'POST',{allowInferred:false});
    assert.equal(first.status,422);
    assert.ok(first.issues.length);
    const second=await query(run,'POST',{});
    assert.equal(second.status,200);
    assert.equal(second.field.siteId,selection.site);
    assert.equal(second.field.projectId,selection.project_id);
    assert.equal(second.summary.washed,1);
    assert.ok(second.field.preparation.some(t=>t.includes('临时')));
    snapshot.geometry.roads=[];
    assert.equal((await query(run,'POST')).status,422);
    const incomplete=await query(trial);
    assert.equal(incomplete.status,422);
    assert.ok(incomplete.issues.length);
    assert.equal(calls.length,5);
  }finally{
    if(child.exitCode===null){const exit=once(child,'exit');child.kill();await exit;}
    await new Promise(resolve=>reader.close(resolve));
    rmSync(dir,{recursive:true,force:true});
  }
});
