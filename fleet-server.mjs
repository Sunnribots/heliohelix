// Private Unix socket. Nginx checks the project and site on every request.
// The solver reads one immutable export and has no database credentials.
import http from 'node:http';
import {chmodSync, readFileSync} from 'node:fs';
import {gzipSync} from 'node:zlib';
import {buildNetwork} from './fleet-network.mjs';
import {fleetConfig,schedule} from './fleet.mjs';

const [, , filename,socket] = process.argv;
if (!socket || /^\d+$/.test(socket)) throw Error('需要 Unix 套接字路径');
const field=JSON.parse(readFileSync(filename,'utf8'));
if(field.schema!=='heliohelix.fleet.v1'||field.site_id!=='project-01-site-1'||field.project_id!=='project-01')
  throw Error('镜场快照不属于德令哈 50 MW');
const networks=new Map();
const limit=128*1024;
const server=http.createServer({requestTimeout:30000,headersTimeout:15000},async (req,res)=>{
  res.setHeader('Content-Type','application/json; charset=utf-8');
  res.setHeader('Cache-Control','private, no-store');
  const fail=(code,error)=>{res.statusCode=code;res.end(JSON.stringify({error}));};
  if(req.method!=='POST'||req.url!=='/fleet-run')return fail(404,'未知调度请求');
  if(req.headers['content-type']?.split(';')[0].trim().toLowerCase()!=='application/json')
    return fail(415,'仅支持 JSON 配置');
  let config;
  try{
    const chunks=[];
    let size=0;
    for await(const data of req){
      size+=data.length;
      if(size>limit)return fail(413,'配置超过 128 KiB');
      chunks.push(data);
    }
    config=fleetConfig(JSON.parse(Buffer.concat(chunks).toString('utf8')));
  }catch(error){
    return fail(400,error instanceof SyntaxError?'配置格式无效':error.message);
  }
  try{
    const {allowInferred}=config;
    if(!networks.has(allowInferred))networks.set(allowInferred,buildNetwork(field,{allowInferred}));
    const body=JSON.stringify(schedule(networks.get(allowInferred),config));
    if(req.headers['accept-encoding']?.split(',').some(s=>s.trim()==='gzip')){
      res.setHeader('Content-Encoding','gzip');
      res.end(gzipSync(body,{level:3}));
    } else res.end(body);
  }catch(error){
    console.error(error.stack);
    fail(500,'调度计算未完成，请核对路网与资源配置');
  }
});
server.listen(socket,()=>chmodSync(socket,0o660));
process.on('SIGTERM',()=>server.close());
