'use strict';
// Private socket reader in the MFOSOSS runtime. Never forward session cookies,
// user details or a whole project's geometry to the scheduler.
const {resolve}=require('node:path');
const {createServer}=require('node:http');
const {chmodSync}=require('node:fs');
const {makeField}=require('./export-fleet.cjs');

function failure(status,message){throw Object.assign(Error(message),{status});}
function directory(store,identity,projectId){
  const projects=identity.projects.filter(p=>!projectId||p.id===projectId).map(p=>{
    const hidden=new Set(p.hidden_site_ids||[]);
    const sites=store.sites(p.id).filter(s=>!hidden.has(s.id)).map(({id,name})=>({id,name}));
    return {id:p.id,name:p.name,sites};
  });
  return {projects};
}

function read(store,source,sessionHash,selection){
  if(!/^[a-f0-9]{64}$/.test(sessionHash||''))failure(401,'请登录工作台');
  store.db.exec('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
  try{
    const user=source.session(store,sessionHash);
    if(!user)failure(401,'请重新登录工作台');
    const identity=source.projects(store,user);
    if(!selection)return directory(store,identity);
    const {project_id,site}=selection;
    const project=directory(store,identity,project_id).projects.find(p=>p.id===project_id);
    if(!project)failure(403,'没有当前项目的访问权限');
    const field=project.sites.find(s=>s.id===site);
    if(!field)failure(404,'此项目中没有可访问的所选镜场');
    const snapshot=source.readProjectSnapshot(store,identity,
      new URLSearchParams({project_id,scope:'project'}),{preview:true});
    const data=makeField(snapshot,project_id,site);
    return {...data,project_name:project.name,site_name:field.name};
  }finally{store.db.exec('ROLLBACK');}
}

function serve(store,source,socket){
  const server=createServer((req,res)=>{
    function send(code,payload){
      res.writeHead(code,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'private, no-store'});
      res.end(JSON.stringify(payload));
    }
    try{
      const u=new URL(req.url,'http://fleet.invalid');
      if(req.method!=='GET')return send(405,{error:'只读接口'});
      if(req.url==='/health'){
        store.get('SELECT 1 AS ready');
        return send(200,{ok:true});
      }
      const list=req.url==='/directory';
      if(!list && (u.pathname!=='/field'||!u.searchParams.get('project_id')||!u.searchParams.get('site')))
        return send(400,{error:'请选择项目和镜场'});
      const selection=list?null:{project_id:u.searchParams.get('project_id'),site:u.searchParams.get('site')};
      send(200,read(store,source,req.headers['x-session-hash'],selection));
    }catch(error){
      const status=error.status;
      if([401,403,404].includes(status))return send(status,{error:'请核对登录状态和当前镜场的访问权限'});
      if([400,409,422].includes(status))return send(422,{error:'当前镜场配置待补充',issues:[error.message]});
      console.error('Fleet data lookup failed',error.name);
      send(503,{error:'读取 DT 版本失败，请稍后重试'});
    }
  });
  server.listen(socket,()=>chmodSync(socket,0o660));
  return server;
}

module.exports={read,directory,serve};
if(require.main===module){
  const socket=process.argv[2];
  if(!socket?.startsWith('/'))throw Error('Missing Unix socket');
  process.env.MFOSOSS_PG_CONFIG='/etc/mfososs/postgres.json';
  const {Store}=require(resolve('lib/store'));
  const source=require(resolve('lib/sossim-source'));
  const store=new Store('postgresql');
  const server=serve(store,source,socket);
  process.on('SIGTERM',()=>server.close(()=>store.db.close()));
}
