// The solver can only use Unix sockets. No database credentials, global
// field snapshot or project-agnostic cache. Every run rechecks visibility.
import http from 'node:http';
import {chmodSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {gzipSync} from 'node:zlib';
import {singleScene} from './single-scene.mjs';
import {prepareField} from './fleet-prepare.mjs';
import {fleetConfig,schedule} from './fleet.mjs';

const [, , reader,socket] = process.argv;
if(!socket?.includes('/')||!reader?.includes('/'))throw Error('需要 Unix 套接字路径');
function fetchSource(path,token){
  return new Promise((resolve,reject)=>{
    const headers=token?{'X-Session-Hash':createHash('sha256').update(token).digest('hex')}:{};
    const req=http.get({socketPath:reader,path,headers,agent:false},res=>{
      const chunks=[];
      let size=0;
      res.on('error',reject);
      res.on('data',chunk=>{
        size+=chunk.length;
        if(size>96*1024*1024)res.destroy(Error('Field too large'));
        else chunks.push(chunk);
      });
      res.on('end',()=>{
        try{resolve({status:res.statusCode,data:JSON.parse(Buffer.concat(chunks).toString())});}
        catch{reject(Error('Invalid DT response'));}
      });
    });
    req.on('error',reject);
    req.setTimeout(180000,()=>req.destroy(Error('DT timeout')));
  });
}

const limit=128*1024;
const server=http.createServer({requestTimeout:30000,headersTimeout:15000},async (req,res)=>{
  res.setHeader('Content-Type','application/json; charset=utf-8');
  res.setHeader('Cache-Control','private, no-store');
  function send(status,payload){
    res.statusCode=status;
    const body=JSON.stringify(payload);
    if(body.length>4096&&req.headers['accept-encoding']?.split(',').some(s=>s.trim()==='gzip')){
      res.setHeader('Content-Encoding','gzip');
      res.end(gzipSync(body,{level:3}));
    }else res.end(body);
  }
  const fail=(code,error,issues)=>send(code,{error,issues});
  const url=new URL(req.url,'http://fleet.invalid');
  const list=req.method==='GET'&&url.pathname==='/fleet-fields';
  const single=req.method==='GET'&&url.pathname==='/single-scene';
  const health=req.method==='GET'&&req.url==='/health';
  if(!health&&!list&&!single&&!(req.method==='POST'&&url.pathname==='/fleet-run'))return fail(404,'未知调度请求');
  const token=req.headers.cookie?.split(';').map(s=>s.trim()).find(s=>s.startsWith('mfososs_session='))?.slice(16);
  if(!health&&!token)return fail(401,'请先登录工作台');
  const project=url.searchParams.get('project_id'),site=url.searchParams.get('site');
  let config;
  if(!list&&!health){
    if(!project||!site||project.length>256||site.length>256||
      url.searchParams.getAll('project_id').length!==1||url.searchParams.getAll('site').length!==1)
      return fail(400,'请选择项目和镜场');
  }
  if(!list&&!health&&!single){
    if(req.headers['content-type']?.split(';')[0].trim().toLowerCase()!=='application/json')
      return fail(415,'仅支持 JSON 配置');
    try{
      const chunks=[];
      let size=0;
      for await(const data of req){
        size+=data.length;
        if(size>limit)return fail(413,'配置超过 128 KiB');
        chunks.push(data);
      }
      config=fleetConfig(JSON.parse(Buffer.concat(chunks).toString('utf8')));
    }catch(error){return fail(400,error instanceof SyntaxError?'配置格式无效':error.message);}
  }
  const path=health?'/health':list?'/directory':'/field?'+new URLSearchParams({project_id:project,site});
  let response;
  try{response=await fetchSource(path,token);}
  catch{return fail(503,'DT 镜场服务暂时不可用，请稍后重试');}
  const {status,data}=response;
  if(status!==200)return fail(status,data.error,data.issues);
  if(list||health)return send(200,data);
  if(data.schema!=='heliohelix.fleet.v1'||data.project_id!==project||data.site_id!==site)
    return fail(409,'镜场范围已变更，请重新选择');
  try{
    if(single)return send(200,singleScene(data));
    const {network,preparation}=prepareField(data,{allowInferred:config.allowInferred});
    const result=schedule(network,config);
    Object.assign(result.field,{projectId:project,siteId:site,projectName:data.project_name,
      siteName:data.site_name,preparation});
    send(200,result);
  }catch(error){
    if(Array.isArray(error.issues))return fail(422,single?'当前镜场暂不能进行单车推演':error.message,error.issues);
    console.error('Fleet calculation failed',error.name);
    fail(500,'调度计算未完成，请核对路网与资源配置');
  }
});
server.listen(socket,()=>chmodSync(socket,0o660));
process.on('SIGTERM',()=>server.close());
