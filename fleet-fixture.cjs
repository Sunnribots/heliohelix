// Browser test fixture only. No identity or database access. Never packaged.
const {createServer}=require('node:http');
const {readFileSync}=require('node:fs');
const {createHash}=require('node:crypto');
const projects=[
  {id:'project-01',name:'中控德令哈',sites:[
    {id:'project-01-site-1',name:'50 MW 镜场'},{id:'project-01-site-3',name:'10 MW 镜场'}]},
  {id:'project-test',name:'配置演练项目',sites:[{id:'site-incomplete',name:'待配置镜场'}]}
];
const expected=createHash('sha256').update('fixture').digest('hex');
const server=createServer((req,res)=>{
  function send(code,data){res.writeHead(code,{'content-type':'application/json'});res.end(JSON.stringify(data));}
  if(req.url==='/health')return send(200,{ok:true});
  if(req.headers['x-session-hash']!==expected)return send(401,{error:'未登录'});
  if(req.url==='/directory')return send(200,{projects});
  const q=new URL(req.url,'http://fixture.invalid').searchParams;
  const project=projects.find(p=>p.id===q.get('project_id'));
  const site=project?.sites.find(s=>s.id===q.get('site'));
  if(!site)return send(403,{error:'无权访问'});
  if(site.id==='site-incomplete')return send(422,{error:'配置待补充',issues:['镜场缺少可用路网']});
  if(site.id!=='project-01-site-1')return send(409,{error:'请勿提前计算未选镜场'});
  const f=JSON.parse(readFileSync(process.env.HELIO_FLEET_FIELD,'utf8'));
  send(200,{...f,project_name:project.name,site_name:site.name});
});
server.listen(process.argv[2]);
process.on('SIGTERM',()=>server.close());
