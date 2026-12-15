// Only the workspace catalog can bind a trial to a project. User imports
// and local templates never supply authorization or a link to another field.
const el=id=>document.getElementById(id);
const reviewed='delingha-multi';
const builtins=new Map([[reviewed,'project-01-site-1'],['delingha-50mw','project-01-site-1'],
  ['delingha-aisle','project-01-site-3'],['delingha','project-01-site-3']]);
export const dynamicSource=id=>id?.startsWith('dt:');
export const fieldParams=(project_id,site)=>new URLSearchParams({...project_id&&{project_id},...site&&{site}});

export class FieldPicker {
  constructor(load) {
    this.load=load;
    this.projects=[];
    this.project=el('projectSelect');
    this.site=el('siteSelect');
    this.panel=el('projectPanel');
    this.panel.hidden=false;
    this.project.onchange=()=>{this.setSites();this.open();};
    this.site.onchange=()=>this.open();
    el('refreshFields').onclick=()=>this.refresh(this.project.value||this.wanted,this.site.value||this.wantedSite);
  }
  get field(){return this.projects.find(p=>p.id===this.project.value);}
  get scope(){return fieldParams(this.project.value,this.site.value);}
  setSites(site){
    const sites=this.field?.sites??[];
    this.site.replaceChildren(new Option(sites.length?'请选择镜场':'暂无镜场',''),...sites.map(s=>new Option(s.name,s.id)));
    this.site.value=site??sites[0]?.id??'';
    if(this.site.selectedIndex<0)this.site.value='';
  }
  lock(locked){
    this.project.disabled=!!(locked||this.loading||!this.projects.length);
    this.site.disabled=!!(locked||this.loading||!this.field?.sites.length);
    el('refreshFields').disabled=!!(locked||this.loading);
  }
  issue(message='',login=false){
    el('fieldProblem').hidden=!message;
    el('fieldIssue').textContent=message;
    el('projectLogin').hidden=!login;
    const link=el('projectEditor');
    link.hidden=login||!this.site.value;
    if(!link.hidden)link.href='/field-editor/?'+new URLSearchParams({project:this.project.value,site:this.site.value});
    else link.removeAttribute('href');
  }
  async refresh(project,site,source) {
    if(this.loading)return;
    this.wanted=project;this.wantedSite=site;
    this.issue();this.loading=true;this.lock(true);
    if(this.visited)await this.load(null);
    try {
      const res=await fetch('./fleet-fields',{credentials:'same-origin',cache:'no-store'});
      if(!res.ok)throw Object.assign(Error(),{status:res.status});
      const data=await res.json();
      this.projects=data.projects.filter(p=>p.id&&Array.isArray(p.sites));
    } catch(error) {
      this.projects=[];
      this.project.replaceChildren(new Option('无法读取项目',''));
      this.setSites();
      this.loading=false;
      this.lock(false);
      this.issue(error.status===401?'请登录工作台后刷新列表。':error.status===403?'当前账号没有项目推演权限。':'项目目录暂时不可用，请刷新列表。',error.status===401);
      return this.load(null);
    }
    this.loading=false;
    this.project.replaceChildren(new Option('选择项目',''),...this.projects.map(p=>new Option(p.name,p.id)));
    const builtin=builtins.get(source);
    const local=source&&!builtin&&!project&&!site;
    this.project.value=project??(local?'':site?this.projects.find(p=>p.sites.some(s=>s.id===site))?.id:
      builtin?'project-01':this.projects.find(p=>p.sites.length)?.id)??'';
    if(this.project.selectedIndex<0)this.project.value='';
    this.setSites(site??(!project?builtin:undefined));
    this.lock(false);
    if(local)return this.load(source);
    return this.open(source);
  }
  open(source){
    this.wanted=this.project.value;this.wantedSite=this.site.value;
    this.issue();
    if(!this.field||!this.site.value){
      this.issue(!this.projects.length?'当前账号没有可用的项目。':!this.field?'请选择可访问的项目。':
        !this.field.sites.length?'项目尚无可用镜场，请先在 DT 中登记。':'请选择本项目下的镜场。');
      return this.load(null);
    }
    const preset=this.project.value==='project-01' && builtins.get(source)===this.site.value?source:
      this.project.value==='project-01' && builtins.get(reviewed)===this.site.value?reviewed:null;
    return this.load(preset&&el('scene').querySelector('option[value="'+preset+'"]')?preset:'dt:'+this.scope);
  }
  reflect(source){
    if(dynamicSource(source))return;
    const site=builtins.get(source);
    this.project.value=site?'project-01':'';
    if(this.project.selectedIndex<0)this.project.value='';
    this.setSites(site);
    this.wanted=this.project.value;this.wantedSite=this.site.value;
    if(this.projects.length)this.issue();
  }
}

// Same local metre coordinates as the single-vehicle engine. Service loops
// can extend kilometres outside this work detail and belong on the live map.
export function routePlot(scene){
  const svg=el('routePlot');
  const points=scene.route.concat(scene.mirrors);
  const xs=points.map(p=>p.x),ys=points.map(p=>p.y);
  const min=values=>values.reduce((a,b)=>Math.min(a,b),Infinity);
  const max=values=>values.reduce((a,b)=>Math.max(a,b),-Infinity);
  const xmin=min(xs),xmax=max(xs),ymin=min(ys),ymax=max(ys);
  const k=Math.min(340/Math.max(1,xmax-xmin),94/Math.max(1,ymax-ymin));
  const xy=p=>[190+k*(p.x-(xmin+xmax)/2),64-k*(p.y-(ymin+ymax)/2)];
  const line=points=>points.map((p,i)=>(i?'L':'M')+xy(p).map(n=>n.toFixed(2)).join(' ')).join(' ');
  const add=(name,attrs)=>{
    const node=document.createElementNS(svg.namespaceURI,name);
    for(const [key,value] of Object.entries(attrs))node.setAttribute(key,value);
    svg.append(node);return node;
  };
  svg.replaceChildren();
  const d=line(scene.route);
  for(const [stroke,width] of [['#d8e7d9',9],['#237154',2.4]])
    add('path',{d,fill:'none',stroke,'stroke-width':width,'stroke-linejoin':'round','stroke-linecap':'round'});
  const marks=scene.mirrors.map(p=>{
    const dx=-Math.sin(p.azimuth)*p.width/2,dy=Math.cos(p.azimuth)*p.width/2;
    return line([{x:p.x-dx,y:p.y-dy},{x:p.x+dx,y:p.y+dy}]);
  });
  add('path',{d:marks.join(' '),fill:'none',stroke:'#326689','stroke-width':3.8});
  for(const [point,fill] of [[scene.route[0],'#237154'],[scene.route.at(-1),'#ec7628']]){
    const [cx,cy]=xy(point);add('circle',{cx,cy,r:5,fill,stroke:'#fff','stroke-width':2});
  }
}
