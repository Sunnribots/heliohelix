// The server owns bookings, lane assignments and energy. Replaying or seeking
// never requests a second assignment or modifies the returned time series.
const el=id=>document.getElementById(id);
const fmt=new Intl.NumberFormat('zh-CN');
const number=n=>Number.isFinite(n)?fmt.format(n):'—';
const fixed=(n,d=1)=>Number.isFinite(n)?n.toFixed(d):'—';
const clamp=(n,a,b)=>Math.min(b,Math.max(a,n));
const seconds=s=>Number.isFinite(s)?Math.max(0,Math.floor(s)):0;
const pad=n=>String(n).padStart(2,'0');
const time=t=>[Math.floor(seconds(t)/3600),Math.floor(seconds(t)/60)%60,seconds(t)%60].map(pad).join(':');
const text=(id,value)=>{const node=el(id);if(node.textContent!==String(value))node.textContent=value;};
const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[c]);
const label={transfer:'驶往镜道',service:'驶往补给站',wash:'清洗',worker:'人员避让',yield:'会车避让',
  stop:'停车等待',queue:'排队',water:'补水',swap:'换电',idle:'待命',done:'已结束'};
const canvas=el('fleetMap'),ctx=canvas.getContext('2d');
const settings=el('settings');
let run=null,now=0,playing=false,lastTick=0,lastRender=0,tab='cars',follow=null,focusStation=null;
let lanes,stations,events,frames,rows,manualIds,busy=false;
let showGaps=false,selectedGap=null;
const camera={cx:0,cy:0,z:1,fit:1,w:1,h:1};
const pinColor={water:'#1367a0',swap:'#955304'};
const vehicleColor=manual=>manual?'#b85812':'#185f99';
const hazard=kind=>['worker','yield','stop'].includes(kind);
const ids=['vehicles','manual','swapSites','swapBays','spareSets','waterBays','seed'];

function updateMode(){
  const n=el('vehicles').valueAsNumber,m=el('manual').valueAsNumber;
  const max=Math.min(4,Math.max(0,Math.floor((n-1)/2)));
  if(Number.isFinite(max))el('manual').max=max;
  text('modeNote',Number.isInteger(n)&&Number.isInteger(m)&&m<=max&&m>=0?
    '无人车 '+(n-m)+' 辆 · 人工车 '+m+' 辆。两类车辆共享工单与补给资源。':
    '人工车应少于车队半数，最多 4 辆。');
}
el('vehicles').oninput=el('manual').oninput=updateMode;
el('vehicles').onchange=()=>{
  const control=el('manual');
  if(control.valueAsNumber>Number(control.max))control.value=control.max;
  updateMode();
};
let gridPlan=null,previousConfig=null;
function clearPlan(){
  gridPlan=null;el('powerPlan').value='';el('clearPlan').hidden=true;
  text('planNote','内置演示 · 两个镜场合计分配 120 kW');
}
el('resetSettings').onclick=()=>{el('runForm').reset();clearPlan();updateMode();text('formError','');};
el('clearPlan').onclick=clearPlan;
el('powerPlan').onchange=async()=>{
  const file=el('powerPlan').files[0];
  if(!file)return;
  el('runFleet').disabled=true;
  try {
    if(file.size>120*1024)throw Error('配电计划超过 120 KiB，请按仿真时段分段导入。');
    const raw=await file.text();
    if(el('powerPlan').files[0]!==file)return;
    const parsed=JSON.parse(raw);
    if(!parsed?.source||!Array.isArray(parsed.fields))throw Error('请提供配电计划的来源 source 和镜场时序 fields。');
    gridPlan=parsed;
    const count=parsed.initialKWh?.length??parsed.ports;
    if(count)el('spareSets').value=count;
    el('clearPlan').hidden=false;
    text('planNote',parsed.source+' · '+parsed.fields.length+' 个镜场');text('formError','');
  }catch(error){clearPlan();text('formError',error.message);}
  finally{updateActions();}
};
const project=el('projectSelect'),site=el('siteSelect');
let projects=[],request=null;
const selectedProject=()=>projects.find(p=>String(p.id)===project.value);
const selectedSite=()=>selectedProject()?.sites.find(s=>String(s.id)===site.value);
const fieldName=()=>[selectedProject()?.name,selectedSite()?.name].filter(Boolean).join(' · ');

function fieldMessage(message,issues=[],error=false,signIn=false){
  text('fieldMessage',message);
  const list=el('fieldIssues');
  list.replaceChildren();
  for(const issue of issues){
    const item=document.createElement('li');
    item.textContent=issue;list.append(item);
  }
  list.hidden=!list.children.length;
  el('fieldStatus').hidden=!message&&!list.children.length;
  el('fieldStatus').classList.toggle('issue',error);
  el('signIn').hidden=!signIn;
}
function updateActions(){
  const available=!!selectedSite();
  project.disabled=busy||!projects.length;
  site.disabled=busy||!selectedProject()?.sites.length;
  site.title=selectedSite()?.name??'';
  project.title=selectedProject()?.name??'';
  el('refreshFields').disabled=busy;
  el('startFleet').disabled=busy||!available;
  el('editFleet').disabled=busy||!available;
  el('runFleet').disabled=busy||!available;
  el('configure').hidden=el('changeField').hidden=!run;
  el('editorLink').hidden=busy||!available;
  el('cancelPreparation').hidden=!request;
}
function updateSummary(){
  const n=el('vehicles').valueAsNumber,m=el('manual').valueAsNumber;
  const count=id=>el(id).value;
  text('fleetSummary','无人车 '+(n-m)+' 辆 · 人工车 '+m+' 辆 · 换电站 '+count('swapSites')+
    ' 处 · 每站 '+count('swapBays')+' 个工位、'+count('spareSets')+' 套备用电池');
}
function resetReplay(){
  playing=false;run=null;now=0;
  lanes=stations=frames=rows=events=manualIds=null;
  follow=focusStation=grabbed=shownAt=null;
  hits=[];filtered=[];toggleGaps(false);
  el('fleetReplay').hidden=true;
  el('fieldSetup').hidden=false;
  el('timeline').value=0;el('timeline').max=1;
  el('timeline').removeAttribute('aria-valuetext');
  el('siteLabel').title='';
  text('source','镜场数据');text('gaps','未覆盖');
  text('clock',time(0));
  for(const id of ['vehicleList','stationList','eventList','report','energy'])el(id).replaceChildren();
  for(const id of ['mapDetail','peer','counts','bookings','duration','laneCount','totalCount','siteLabel'])text(id,'');
  for(const id of ['doneCount','doneLanes','working','waiting'])text(id,'—');
  for(const id of ['mapInfo','peer','siteLabel','unfollow'])el(id).hidden=true;
  el('peer').onclick=null;
  el('ticks').width=canvas.width=1;
  document.title='HelioHelix · 车队联合推演';
  updateSummary();
}
function selectField(){
  const selected=selectedSite();
  const url=new URL(location.href);
  if(selectedProject())url.searchParams.set('project_id',project.value);
  else url.searchParams.delete('project_id');
  if(selected)url.searchParams.set('site',site.value);
  else url.searchParams.delete('site');
  history.replaceState(null,'',url);
  const scope=new URLSearchParams();
  if(selectedProject())scope.set('project_id',project.value);
  if(selected)scope.set('site',site.value);
  el('singleEntry').href=scope.size?'./?'+scope:'./';
  el('editorLink').href='/field-editor/?'+new URLSearchParams({project:project.value,site:site.value});
  text('startFleet','开始联合推演');
  updateActions();
  if(!selectedProject())fieldMessage('请选择有访问权限的项目。');
  else if(!selectedProject().sites.length)fieldMessage('当前项目暂无可选镜场，请切换项目或刷新列表。');
  else if(!selected)fieldMessage('请选择该项目下的镜场。');
  else fieldMessage('');
}
function setSites(wanted){
  const sites=selectedProject()?.sites??[];
  site.replaceChildren(new Option(sites.length?'请选择镜场':'暂无可选镜场',''),
    ...sites.map(s=>new Option(s.name,s.id)));
  site.value=wanted??sites[0]?.id??'';
  if(site.selectedIndex<0)site.value='';
  selectField();
}
async function loadFields(){
  if(busy)return;
  busy=true;updateActions();
  fieldMessage('正在读取项目与镜场目录…');
  const params=new URLSearchParams(location.search);
  try{
    const response=await fetch('./fleet-fields',{credentials:'same-origin',cache:'no-store'});
    if(response.status===401||response.status===403){
      projects=[];
      project.replaceChildren();site.replaceChildren();
      fieldMessage(response.status===401?'请登录工作台后刷新列表。':'当前账户没有访问镜场目录的权限。',[],true,true);
      return;
    }
    const data=await response.json();
    if(!response.ok||!Array.isArray(data?.projects))throw Error();
    projects=data.projects.map(p=>({...p,sites:Array.isArray(p.sites)?p.sites:[]}));
    const wanted=params.get('site');
    const chosen=params.get('project_id')??(wanted?projects.find(p=>p.sites.some(s=>String(s.id)===wanted)):
      projects.find(p=>p.sites.length)??projects[0])?.id;
    project.replaceChildren(new Option('请选择项目',''),...projects.map(p=>new Option(p.name,p.id)));
    project.value=chosen??'';
    if(project.selectedIndex<0)project.value='';
    setSites(wanted);
    if(!selectedSite())clearPlan();
    if(!projects.length)fieldMessage('当前账户暂无可选项目，请确认项目权限。');
    else if(wanted&&!selectedSite())fieldMessage('指定镜场不在可用目录中，请重新选择。',[],true);
  }catch{
    fieldMessage('镜场目录读取失败，请刷新列表。',[],true);
  }finally{busy=false;updateActions();}
}
project.onchange=()=>{clearPlan();setSites();};
site.onchange=()=>{clearPlan();selectField();};
el('refreshFields').onclick=loadFields;
el('changeField').onclick=()=>{
  resetReplay();selectField();project.focus();
};

function configure(){
  pause();text('formError','');
  previousConfig=configuration();
  text('settingsField',fieldName());
  text('runFleet',run?'计算并推演':'保存配置');
  settings.showModal();
}
el('configure').onclick=el('editFleet').onclick=configure;
function cancelSettings(){
  if(!previousConfig)return;
  fillConfig(previousConfig);
  clearPlan();
  if(previousConfig.storage){
    gridPlan=previousConfig.storage;
    el('clearPlan').hidden=false;
    text('planNote',gridPlan.source+' · '+gridPlan.fields.length+' 个镜场');
  }
  previousConfig=null;
}
el('cancel').onclick=()=>{cancelSettings();settings.close();};
settings.oncancel=cancelSettings;
settings.onclose=updateSummary;

function configuration(){
  const config=Object.fromEntries(ids.map(id=>[id,el(id).valueAsNumber]));
  config.allowInferred=el('allowInferred').checked;
  config.workers=el('workers').checked;
  config.exercise=el('exercise').value==='low';
  if(gridPlan)config.storage=gridPlan;
  return config;
}
function fillConfig(config){
  for(const key of ids)if(config[key]!=null)el(key).value=config[key];
  el('workers').checked=config.workers;el('allowInferred').checked=config.allowInferred;
  el('exercise').value=config.exercise?'low':'normal';updateMode();
}
el('runForm').onsubmit=event=>{
  event.preventDefault();
  previousConfig=null;
  settings.close();
  if(run)calculate(true);
};
el('startFleet').onclick=()=>{
  if(!el('runForm').checkValidity()){configure();el('runForm').reportValidity();return;}
  calculate(false);
};
el('cancelPreparation').onclick=()=>request?.abort();
async function calculate(start){
  if(busy||!selectedSite())return;
  const params=new URLSearchParams({project_id:project.value,site:site.value});
  const config=configuration();
  resetReplay();
  busy=true;request=new AbortController();
  updateActions();
  text('startFleet','准备中…');
  fieldMessage('正在准备「'+selectedSite().name+'」的镜道和补给点，并计算车队任务…');
  try{
    const reply=await fetch('./fleet-run?'+params,{method:'POST',credentials:'same-origin',cache:'no-store',
      signal:request.signal,headers:{'Content-Type':'application/json'},body:JSON.stringify(config)});
    const data=await reply.json().catch(()=>null);
    if(request.signal.aborted)return;
    if(reply.status===401||reply.status===403){
      fieldMessage(reply.status===401?'请登录工作台后重试。':'当前账户无权推演所选镜场，请刷新列表。',[],true,true);
      return;
    }
    if(!reply.ok||!data?.field){
      const incomplete=reply.status===422;
      const issues=Array.isArray(data?.issues)?data.issues.filter(item=>typeof item==='string'):[];
      if(incomplete)issues.push('可在 DT 中补充镜场配置，保存后返回此页重试。');
      fieldMessage(data?.error||(incomplete?'当前镜场配置不完整。':'未能获取推演数据，请重试。'),issues,true);
      return;
    }
    if(String(data.field.projectId)!==project.value||String(data.field.siteId)!==site.value){
      fieldMessage('返回的推演与所选镜场不符，请刷新镜场列表。',[],true);
      return;
    }
    el('fieldSetup').hidden=true;
    el('fleetReplay').hidden=false;
    el('siteLabel').hidden=false;
    text('siteLabel',fieldName());el('siteLabel').title=fieldName();
    document.title=fieldName()+' · 车队联合推演';
    resize();install(data);
    for(const id of ['rewind','finish','timeline','source','nextEvent'])el(id).disabled=false;
    if(start)play();
  }catch(error){
    resetReplay();
    if(!request.signal.aborted)fieldMessage('推演中断，请检查连接后重试。',[],true);
  }finally{
    if(request.signal.aborted)fieldMessage('已取消本次请求。');
    request=null;busy=false;updateActions();
    text('startFleet',run?'开始联合推演':'重试联合推演');
  }
}

function lastIndex(list,value,key) {
  let lo=0,hi=list.length;
  while(lo<hi){const m=(lo+hi)>>1;if(list[m][key]<=value)lo=m+1;else hi=m;}
  return lo-1;
}
const latest=(list,key='at')=>list?.length?list[lastIndex(list,now,key)]:undefined;
function route(points=[]){
  const path=new Path2D();
  const lengths=[0];
  for(let i=0;i<points.length;i++){
    const p=points[i];
    if(!i)path.moveTo(p.x,-p.y);
    else {
      const q=points[i-1];
      path.lineTo(p.x,-p.y);lengths.push(lengths.at(-1)+Math.hypot(p.x-q.x,p.y-q.y));
    }
  }
  return {path,lengths,length:lengths.at(-1),points};
}
function sample(line,fraction){
  const {points,lengths,length}=line;
  if(!length)return points[0];
  const distance=fraction*length;
  let i=1;
  while(i<points.length-1 && lengths[i]<distance)i++;
  const a=points[i-1],b=points[i],t=(distance-lengths[i-1])/(lengths[i]-lengths[i-1]||1);
  return {x:a.x+(b.x-a.x)*t,y:a.y+(b.y-a.y)*t};
}
const getName=s=>stations.get(s.stationId)?.label??lanes.get(s.laneId)?.label??'';
const listRows=items=>'<dl class="details">'+items.map(([k,v])=>'<div><dt>'+esc(k)+'</dt><dd>'+esc(v)+'</dd></div>').join('')+'</dl>';
function install(data){
  run=data;now=0;follow=focusStation=null;
  el('stationList').replaceChildren();
  const {field,summary,config}=run;
  field.revision??=field.stats.revision;
  lanes=new Map(field.lanes.map(l=>[l.id,{...l,shape:route(l.points),finishedS:Infinity}]));
  const counter={swap:0,water:0};
  stations=new Map(field.stations.map(s=>[s.id,{...s,bookings:[],code:(s.kind==='swap'?'换':'水')+ ++counter[s.kind]}]));
  field.gaps??=[];
  el('gaps').disabled=!field.gaps.length;
  text('gaps','未覆盖 '+number(field.gaps.reduce((n,g)=>n+g.count,0))+' 面');
  toggleGaps(false);
  for(const b of run.bookings)stations.get(b.stationId)?.bookings.push(b);
  field.lines=field.roads.map(r=>route(r.points));
  manualIds=new Set(run.vehicles.filter(v=>v.manual).map(v=>v.id));
  events=[];
  for(const v of run.vehicles)for(const s of v.segments){
    if(s.kind==='wash' && lanes.has(s.laneId)){
      const l=lanes.get(s.laneId);
      s.byPosition=Number.isFinite(s.meters)&&Array.isArray(s.offsetsM)&&
        s.offsetsM.every((m,i,a)=>Number.isFinite(m)&&(!i||m>=a[i-1]));
      l.cleaned=(l.cleaned||0)+(s.after.washed-s.before.washed);
      if(l.cleaned>=l.count)l.finishedS=s.endS;
    }
    events.push({id:v.id,segment:s,startS:s.startS,kind:s.kind});
  }
  events.sort((a,b)=>a.startS-b.startS);
  run.finishTimes=[...lanes.values()].map(l=>({at:l.finishedS})).sort((a,b)=>a.at-b.at);
  el('timeline').max=summary.durationS||1;
  text('duration',time(summary.durationS));
  text('laneCount','/ '+number(lanes.size));
  text('totalCount','/ '+number(field.stats.total));
  text('source','DT '+(field.revision??'')+' · '+(config.allowInferred?'含推断连接':'关闭推断连接'));
  text('counts','无人 '+(run.vehicles.length-manualIds.size)+' · 人工 '+manualIds.size);
  el('vehicleList').innerHTML=run.vehicles.map(v=>
    '<button class="car" aria-pressed="false" data-id="'+esc(v.id)+'"><span class="row-head"><b class="type '+
    (v.manual?'human':'auto')+'">'+esc(v.id)+' · '+(v.manual?'人工':'无人')+'</b><span class="status"></span></span>'+
    '<span class="sub"></span><span class="stock"><span><span class="waterText"></span><meter class="water" min="0" max="10000"></meter></span>'+
    '<span><span class="batteryText"></span><meter min="0" max="240"></meter></span></span></button>').join('');
  rows=[...el('vehicleList').children].map((card,i)=>{
    card.onclick=()=>selectVehicle(run.vehicles[i].id);
    return {card,status:card.querySelector('.status'),sub:card.querySelector('.sub'),water:card.querySelector('.waterText'),
      energy:card.querySelector('.batteryText'),meters:card.querySelectorAll('meter')};
  });
  fillConfig(config);
  makeReport();home();selectTab('cars');el('filter').value='';changeFilter();
  redrawTicks();refresh();
}
// Mirror centres are sorted along this particular travel direction. A truck
// can cross several offsets in one rendered frame, including co-located ones.
function passed(offsets,distance){
  let lo=0,hi=offsets.length;
  while(lo<hi){
    const i=(lo+hi)>>1;
    if(offsets[i]<=distance)lo=i+1;else hi=i;
  }
  return lo;
}
function atVehicle(v){
  const i=Math.max(0,lastIndex(v.segments,now,'startS'));
  const s=v.segments[i];
  if(!s)return {id:v.id,manual:v.manual,kind:'idle',point:v.point,washed:0,energyKWh:null,waterL:null};
  const t=clamp((now-s.startS)/(s.endS-s.startS||1),0,1);
  const kind=now<s.startS?'idle':now>=s.endS?'done':s.kind;
  if(!s.line)s.line=route(s.points);
  const point=sample(s.line,t);
  const read=key=>s.before[key]+t*(s.after[key]-s.before[key]);
  return {id:v.id,manual:v.manual,kind,waterL:read('waterL'),energyKWh:kind==='swap'?s.before.energyKWh:read('energyKWh'),
    washed:t===1?s.after.washed:s.byPosition?s.before.washed+passed(s.offsetsM,t*s.meters):Math.floor(read('washed')+1e-8),
    point,segment:s,t};
}
function refresh(){
  if(!run)return;
  frames=run.vehicles.map(atVehicle);
  const washed=frames.reduce((n,f)=>n+f.washed,0);
  text('doneCount',number(washed));
  text('doneLanes',number(lastIndex(run.finishTimes,now,'at')+1));
  text('working',frames.filter(f=>f.kind==='wash').length);
  text('waiting',frames.filter(f=>f.kind==='queue').length);
  text('clock',time(now));el('timeline').value=now;
  el('timeline').setAttribute('aria-valuetext',time(now));
  text('startPause',playing?'暂停':now>=run.summary.durationS?'重播':now?'继续推演':'开始推演');
  el('startPause').classList.toggle('playing',playing);
  el('startPause').disabled=!run.summary.durationS;
  el('unfollow').hidden=follow===null;
  if(follow!==null)text('unfollow',follow+' · 取消跟车 ×');
  const active=frames.find(f=>f.id===follow);
  const peer=active?.kind==='yield'?frames.find(f=>f.id===active.segment.peer):null;
  el('mapInfo').hidden=!(peer||selectedGap);
  el('peer').hidden=!peer;
  if(peer){
    const name=f=>f.id+(f.manual?'（人工）':'（无人）');
    text('mapDetail',name(active)+' 等待 '+name(peer)+' 通过 · 剩余 '+time(Math.ceil(active.segment.endS-now)));
    text('peer','定位 '+peer.id);
    el('peer').onclick=()=>{selectVehicle(peer.id);selectTab('cars');};
  }else if(selectedGap){
    text('mapDetail','未覆盖 '+number(selectedGap.count)+' 面 · 25 m 网格中心 ('+fixed(selectedGap.x)+', '+fixed(selectedGap.y)+') m');
  }
  if(tab==='cars')frames.forEach((f,i)=>{
    const r=rows[i];
    r.card.setAttribute('aria-pressed',String(follow===f.id));
    r.card.classList.toggle('peer',peer?.id===f.id);
    r.status.className='status'+(hazard(f.kind)?' alert':['queue','water','swap'].includes(f.kind)?' hot':'');
    r.status.textContent=label[f.kind]??f.kind;
    const where=f.kind==='yield'?f.segment.reason:f.segment && f.kind!=='done'?getName(f.segment):'';
    r.sub.textContent=(where?where+' · ':'')+'已洗 '+number(f.washed)+' 面';
    r.water.textContent='水 '+fixed(f.waterL,0)+' L';r.energy.textContent='电 '+fixed(f.energyKWh)+' kWh';
    r.meters[0].value=f.waterL??0;r.meters[1].value=f.energyKWh??0;
  });
  if(tab==='stations')showStations();
  if(tab==='events')showEvents();
  draw();
}
function selectTab(name){
  tab=name;
  for(const b of document.querySelectorAll('nav button')){
    const selected=b.dataset.tab===name;
    b.setAttribute('aria-pressed',String(selected));
    el(b.dataset.tab).hidden=!selected;
  }
  refresh();
}
for(const b of document.querySelectorAll('nav button'))b.onclick=()=>selectTab(b.dataset.tab);
el('source').onclick=()=>selectTab('result');
function selectVehicle(id){
  follow=follow===id?null:id;
  focusStation=selectedGap=null;
  if(follow!==null)camera.z=Math.max(camera.z,4);
  refresh();
}
el('unfollow').onclick=()=>{follow=null;refresh();};

function showStations(){
  const active=run.bookings.filter(b=>(b.reservedS??b.arrivalS)<=now && now<b.endS);
  text('bookings','预约在途 '+active.filter(b=>b.arrivalS>now).length+' · 在位 '+active.filter(b=>b.startS<=now).length);
  const {storage,config}=run,bank=latest(storage?.timeline);
  const totalSwap=[...stations.values()].filter(s=>s.kind==='swap').length;
  const allocated=bank?.availableKW??Object.values(storage.byStation??{}).reduce((sum,s)=>sum+(latest(s.timeline)?.availableKW??0),0);
  el('energy').innerHTML='<h3>换电站合计 · 启用 '+totalSwap+' / '+config.swapSites+' 站</h3>'+
    listRows([['可用满电 / 已预留',number(bank?.readySets)+' / '+number(bank?.reservedSets)+' 套'],
      ['储能快照',fixed(bank?.storedKWh)+' / '+number(storage?.capacityKWh)+' kWh'],
      ['分配 / 实际取电',fixed(allocated)+' / '+fixed(bank?.inputKW)+' kW'],
      ['已换电',number(bank?.swaps)+' 次']])+
    '<p class="note">'+esc(storage?.source??'')+' · 快照 '+time(bank?.at)+'</p>';
  for(const s of stations.values()){
    const queue=active.filter(b=>b.stationId===s.id).sort((a,b)=>a.arrivalS-b.arrivalS);
    const service=queue.filter(b=>b.startS<=now);
    const waiting=queue.filter(b=>b.arrivalS<=now && b.startS>now);
    const incoming=queue.length-service.length-waiting.length;
    const swap=s.kind==='swap',count=swap?config.swapBays:config.waterBays;
    const stock=latest(storage?.byStation?.[s.id]?.timeline);
    if(!s.card){
      s.card=document.createElement('div');s.card.className='station';
      s.card.innerHTML='<div class="row-head"><h3><span class="siteCode '+s.kind+'Site">'+s.code+'</span>'+esc(s.label)+'</h3><button>定位</button></div><div class="stationInfo"></div>';
      s.card.querySelector('button').onclick=()=>locateStation(s);
      el('stationList').append(s.card);
    }
    s.card.classList.toggle('active',focusStation===s.id);
    const details=queue.map(b=>{
      const where=b.arrivalS>now?'预约 · '+time(b.arrivalS)+' 抵达':b.startS>now?'排队 · '+time(b.startS)+' 入位':
        (swap?'换电':'补水')+' · '+time(b.endS)+' 离位';
      const low=b.stockWaitS>0 && now>=b.arrivalS && now<b.startS;
      return '<li><b>'+esc(b.vehicleId)+'</b> · '+b.bay+' 号位 · '+where+(low?' · 含待电':'')+'</li>';
    }).join('');
    const info='<div class="sub">'+service.length+' / '+count+' 工位 · 预约 '+incoming+' · 排队 '+waiting.length+
      (stock?'<br>可用满电 '+stock.readySets+' 套 · 预留 '+stock.reservedSets+' 套':'')+'</div>'+
      (details?'<ul>'+details+'</ul>':'')+'<p class="note">'+esc(s.evidence??(s.planned?'仿真规划位':'场景点位'))+'</p>';
    if(s.html!==info){s.card.querySelector('.stationInfo').innerHTML=info;s.html=info;}
  }
}
function makeReport(){
  const {field,config,summary:s,storage}=run;
  const stats=field.stats,total=stats.total;
  const unlocated=total-stats.positioned,unreachable=stats.positioned-stats.reachable;
  const percent=total?fixed(100*s.washed/total,2)+'%':'—';
  const km=m=>Number.isFinite(m)?fixed(m/1000,2)+' km':'—';
  const box=(title,body)=>'<article class="reportBox"><h3>'+title+'</h3>'+body+'</article>';
  const note=t=>'<p class="note">'+esc(t)+'</p>';
  el('report').innerHTML=box('本次推演终值','<b>'+number(s.washed)+' / '+number(total)+' 面</b>'+
    listRows([['全场覆盖率',percent],['完成镜道',number(s.laneCount)+' 条'],
      [s.unserved?'已推演时长':'首扫用时',time(s.durationS)],['未覆盖',number(s.unserved)+' 面'],
      ['未定位',number(unlocated)+' 面'],['无可用路线',number(unreachable)+' 面'],
      ['可达未洗',number(Math.max(0,stats.reachable-s.washed))+' 面'],
      ['重复清洗',number(s.duplicateCount)+' 面']])+
    (s.reason?note(s.reason):''))+
    box('镜位与路线',listRows([['无贯通镜道',number(stats.noThroughLane)+' 面'],
      ['道路未匹配',number(stats.unmatchedRoad)+' 面'],['超出作业范围',number(stats.beyondReach)+' 面'],
      ['道路停用或过窄',number(stats.ineligibleRoad)+' 面'],['已按位置推断归道',number(stats.inferredMirrors)+' 面']])+
      note('地图上点击“未覆盖”可查看未能归入镜道的镜位。未定位镜面不入图。'))+
    box('全车队行驶与补给',listRows([['累计车辆工时',fixed(s.vehicleHours,2)+' h'],
      ['作业里程',km(s.workM)],['转场里程',km(s.transferM)],
      ['补给里程',km(s.serviceM)],['换电 / 补水',number(s.swaps)+' / '+number(s.refills)+' 次'],
      ['累计排队',time(s.waitS)],['其中等电',time(s.stockWaitS)],
      ['人员避让',number(s.workerStops)+' 次'],['人工车冲突',number(s.manualStops)+' 次'],
      ['无人车路段等待',number(s.roadStops)+' 次']]))+
    box('站端能源结算',listRows([['发出满包',fixed(storage?.issuedKWh)+' kWh'],
      ['收回旧包余电',fixed(storage?.returnedKWh)+' kWh'],['回充入包',fixed(storage?.chargedKWh)+' kWh'],
      ['回充损耗',fixed(storage?.lossKWh)+' kWh']])+note(storage?.source??''))+
    (stats.areaM2?box('全场遍历里程校核',listRows([
      ['布镜区域',fixed(stats.areaM2/1e6,3)+' km²'],['作业趟间距',Number.isFinite(stats.pitchM)?fixed(stats.pitchM,2)+' m':'—'],
      ['全场面积 ÷ 间距',km(stats.estimatedM)],
      ['可达布镜区域',fixed(stats.reachableAreaM2/1e6,3)+' km²'],
      ['可达面积 ÷ 间距',km(stats.reachableEstimatedM)],
      ['可达镜道总长',km(stats.traversalM)]])+
      note(stats.areaSource)+' '+note(stats.pitchSource)+
      note('可达区域按同一组镜位计算布镜面积与镜道总长。作业里程只计实际完成的镜道，另列转场和补给。')):'')+
    (Array.isArray(field.preparation)&&field.preparation.length?box('本场推演准备',field.preparation.map(note).join('')):'')+
    box('数据与适用范围',note([field.projectName,field.siteName].filter(Boolean).join(' · ')+' · SOSSIM DT '+(field.revision??'')+'。'+
      (config.allowInferred?'已启用推断连接。':'已关闭推断连接。'))+
      note('全场采用镜道工时和沿路调度模型估算，按工单进度插值回放。站点、通行净空与避让行为需实车复核。')+
      note('定位镜面 '+number(stats.positioned)+' 面，其中路线可达 '+number(stats.reachable)+' 面。')+
      (typeof stats.source==='string'?note(stats.source):''));
}
let filtered=[],shownAt=null;
function eventMatches(e,kind){
  if(kind==='manual')return e.kind==='yield'&&e.segment.reason?.includes('人工车');
  return !kind || (kind==='obstacle'?hazard(e.kind):e.kind===kind);
}
function changeFilter(){
  if(!run)return;
  filtered=events.filter(e=>eventMatches(e,el('filter').value));shownAt=null;showEvents();
}
function showEvents(){
  const pivot=lastIndex(filtered,now,'startS');
  if(el('events').hidden)return;
  if(shownAt===pivot)return;
  shownAt=pivot;
  const list=el('eventList');
  const from=Math.max(0,pivot-20),to=Math.min(filtered.length,pivot+7);
  const around=filtered.slice(from,to);
  list.replaceChildren();
  if(!around.length){list.textContent='本次推演没有此类事件。';return;}
  for(const e of around){
    const s=e.segment,b=document.createElement('button');
    b.className='event'+(e.startS<=now && now<s.endS?' next':'');
    b.innerHTML='<time>'+time(s.startS)+'</time><span><b>'+esc(e.id)+' · '+esc(label[e.kind]??e.kind)+'</b><br>'+
      esc([getName(s),s.reason].filter(Boolean).join(' · '))+' '+time(s.endS-s.startS)+'</span>';
    b.onclick=()=>goEvent(e);
    list.append(b);
  }
  // Keep the last occurrence visible even in the short mobile inspector.
  const chosen=list.children[Math.max(0,pivot-from)];
  if(chosen)el('events').scrollTop=Math.max(0,chosen.offsetTop-list.offsetTop-55);
}
function goEvent(e){
  pause();
  now=e.startS;
  follow=e.id;focusStation=selectedGap=null;
  camera.z=Math.max(e.kind==='worker'?18:3,camera.z);
  if(e.kind==='yield'&&e.segment.peer){
    const peer=run.vehicles.find(v=>v.id===e.segment.peer);
    const a=e.segment.points[0],b=peer&&atVehicle(peer).point;
    if(a&&b)camera.z=clamp(Math.min((camera.w-100)/(Math.abs(a.x-b.x)+20),
      (camera.h-180)/(Math.abs(a.y-b.y)+20))/camera.fit,.8,14);
  }
  refresh();
}
el('nextEvent').onclick=()=>{
  const kind=el('jumpKind').value;
  const list=events.filter(e=>eventMatches(e,kind));
  const e=list.find(e=>e.startS>now+.001)??list[0];
  if(e){
    goEvent(e);
    selectTab(['water','swap','queue'].includes(kind)?'stations':'cars');
    if(tab==='stations')stations.get(e.segment.stationId)?.card?.scrollIntoView({block:'nearest'});
    if(tab==='cars')rows.find(r=>r.card.dataset.id===String(e.id))?.card.scrollIntoView({block:'nearest'});
  }else{
    selectTab('events');el('filter').value=kind;changeFilter();
  }
};
el('filter').append(...[...el('jumpKind').options].map(o=>new Option(o.text,o.value)),new Option('转场','transfer'),new Option('前往补给','service'));
el('filter').onchange=changeFilter;

function pause(){
  playing=false;refresh();
}
function play(){
  if(!run?.summary.durationS || playing)return;
  if(now>=run.summary.durationS)now=0;
  playing=true;lastTick=performance.now();
  refresh();
}
function animate(stamp){
  requestAnimationFrame(animate);
  if(!playing || document.hidden || settings.open || stamp-lastRender<50)return;
  const duration=run.summary.durationS;
  now=clamp(now+Math.max(0,Math.min(.4,(stamp-lastTick)/1000))*Number(el('speed').value),0,duration);
  lastRender=lastTick=stamp;
  if(now>=duration)playing=false;
  refresh();
}
requestAnimationFrame(animate);
document.addEventListener('visibilitychange',()=>{lastTick=performance.now();});
el('startPause').onclick=()=>playing?pause():play();
el('timeline').oninput=e=>{playing=false;now=e.target.valueAsNumber;refresh();};
el('rewind').onclick=()=>{now=0;pause();home();selectTab('cars');};
el('finish').onclick=()=>{now=run.summary.durationS;pause();home();selectTab('result');};
function redrawTicks(){
  if(!run)return;
  const target=el('ticks'),chart=target.getContext('2d');
  target.width=target.clientWidth*2;target.height=12;
  for(const e of events){
    const color=hazard(e.kind)?'#a43627':e.kind==='queue'?'#c58517':pinColor[e.kind];
    if(!color)continue;
    chart.fillStyle=color;
    chart.fillRect(Math.floor(e.startS*target.width/run.summary.durationS),0,2,10);
  }
}

function toggleGaps(visible){
  showGaps=visible;
  selectedGap=null;
  el('gapLegend').hidden=!visible;
  el('gaps').setAttribute('aria-pressed',String(visible));
}
el('gaps').onclick=()=>{
  toggleGaps(!showGaps);
  if(showGaps)home();else refresh();
};
const scale=()=>camera.z*camera.fit;
const screen=p=>({x:(p.x-camera.cx)*scale()+camera.w/2,y:(camera.cy-p.y)*scale()+camera.h/2});
const onMap=p=>p.x>=-12 && p.y>=-12 && p.x<=camera.w+12 && p.y<=camera.h+12;
function home(){
  if(!run)return;
  let x1=Infinity,x2=-Infinity,y1=Infinity,y2=-Infinity;
  const add=p=>{
    if(!p||!Number.isFinite(p.x)||!Number.isFinite(p.y))return;
    x1=Math.min(x1,p.x);x2=Math.max(x2,p.x);y1=Math.min(y1,p.y);y2=Math.max(y2,p.y);
  };
  run.field.lines.forEach(r=>r.points.forEach(add));
  lanes.forEach(l=>l.points.forEach(add));stations.forEach(add);add(run.field.tower);
  run.field.gaps.forEach(add);
  if(!Number.isFinite(x1)){x1=y1=-500;x2=y2=500;}
  camera.cx=(x1+x2)/2;camera.cy=(y1+y2)/2;camera.z=1;
  camera.fit=Math.max(.001,Math.min(Math.max(1,camera.w-68)/Math.max(x2-x1,10),
    Math.max(1,camera.h-104)/Math.max(y2-y1,10)));
  follow=focusStation=selectedGap=null;
  refresh();
}
function locateStation(s){
  follow=selectedGap=null;focusStation=s.id;camera.cx=s.x;camera.cy=s.y;camera.z=4;
  selectTab('stations');
  s.card?.scrollIntoView({block:'nearest'});
}
function zoom(factor,px=camera.w/2,py=camera.h/2){
  if(!run)return;
  const old=scale();
  camera.z=clamp(camera.z*factor,.8,48);
  camera.cx+=(px-camera.w/2)*(1/old-1/scale());
  camera.cy-=(py-camera.h/2)*(1/old-1/scale());
  draw();
}
el('zoomIn').onclick=()=>zoom(1.5);el('zoomOut').onclick=()=>zoom(1/1.5);
el('home').onclick=home;
canvas.onwheel=e=>{e.preventDefault();zoom(e.deltaY<0?1.2:1/1.2,e.offsetX,e.offsetY);};
let grabbed=null,hits=[];
canvas.onpointerdown=e=>{
  if(!run)return;
  canvas.setPointerCapture(e.pointerId);
  grabbed={x:e.offsetX,y:e.offsetY,cx:camera.cx,cy:camera.cy};
};
canvas.onpointermove=e=>{
  if(!grabbed)return;
  const dx=e.offsetX-grabbed.x,dy=e.offsetY-grabbed.y;
  if(Math.hypot(dx,dy)<4 && !grabbed.moved)return;
  follow=focusStation=selectedGap=null;grabbed.moved=true;
  camera.cx=grabbed.cx-dx/scale();camera.cy=grabbed.cy+dy/scale();refresh();
};
canvas.onpointercancel=()=>{grabbed=null;};
canvas.onpointerup=e=>{
  if(!grabbed)return;
  const moved=grabbed.moved;grabbed=null;
  if(moved)return;
  const hit=hits.findLast(h=>Math.hypot(e.offsetX-h.x,e.offsetY-h.y)<15);
  if(!hit){
    if(showGaps){
      const x=camera.cx+(e.offsetX-camera.w/2)/scale(),y=camera.cy-(e.offsetY-camera.h/2)/scale();
      selectedGap=run.field.gaps.find(g=>Math.abs(g.x-x)<=12.5&&Math.abs(g.y-y)<=12.5);
      if(selectedGap){
        follow=focusStation=null;
        camera.cx=selectedGap.x;camera.cy=selectedGap.y;camera.z=Math.max(6,camera.z);
      }
      refresh();
    }
    return;
  }
  if(hit.station){locateStation(hit.station);return;}
  selectTab('cars');selectVehicle(hit.id);
  rows.find(r=>r.card.dataset.id===String(hit.id))?.card.scrollIntoView({block:'nearest'});
};
function stroke(line,color,width,dashes=[]){
  ctx.lineWidth=width/scale();ctx.strokeStyle=color;
  ctx.setLineDash(dashes.map(n=>n/scale()));ctx.stroke(line.path);
}
function circle(x,y,r,color,border='#fff'){
  ctx.beginPath();ctx.arc(x,y,r,0,2*Math.PI);ctx.fillStyle=color;ctx.fill();
  if(border){ctx.lineWidth=1.8;ctx.strokeStyle=border;ctx.stroke();}
}
function badge(x,y,name,bg,fg='#fff'){
  ctx.font='600 11px HelioCJK, sans-serif';
  const w=ctx.measureText(name).width+13;
  ctx.beginPath();ctx.roundRect(x-w/2,y-10,w,20,5);ctx.fillStyle=bg;ctx.fill();
  ctx.fillStyle=fg;ctx.fillText(name,x,y+.5);
}
function draw(){
  if(!run || !frames)return;
  const selected=frames.find(f=>f.id===follow);
  const peer=selected?.kind==='yield'?frames.find(f=>f.id===selected.segment.peer):null;
  if(selected?.point){
    const other=peer?.point??selected.point;
    camera.cx=(selected.point.x+other.x)/2;camera.cy=(selected.point.y+other.y)/2;
  }
  const {w,h,cx,cy}=camera,k=scale();
  ctx.clearRect(0,0,w,h);ctx.save();ctx.translate(w/2-cx*k,h/2+cy*k);ctx.scale(k,k);
  ctx.lineJoin=ctx.lineCap='round';
  const unit=10**Math.floor(Math.log10(170/k));
  const step=unit*(unit*k<55?5:1);
  ctx.strokeStyle='#dce3d8';ctx.lineWidth=.7/k;
  ctx.beginPath();
  const xmin=cx-w/(2*k),xmax=cx+w/(2*k),ymin=-cy-h/(2*k),ymax=-cy+h/(2*k);
  for(let x=Math.ceil(xmin/step)*step;x<=xmax;x+=step){ctx.moveTo(x,ymin);ctx.lineTo(x,ymax);}
  for(let y=Math.ceil(ymin/step)*step;y<=ymax;y+=step){ctx.moveTo(xmin,y);ctx.lineTo(xmax,y);}
  ctx.stroke();
  for(const line of run.field.lines)stroke(line,'#ab9373',Math.max(1.8,Math.min(6,k*4)));
  for(const l of lanes.values())stroke(l.shape,l.finishedS<=now?'#379679':'#adbfb7',Math.max(.9,Math.min(4,k*2)));
  for(const f of frames){
    const s=f.segment;
    if(!s || f.kind==='done')continue;
    const l=lanes.get(s.laneId);
    if(l)stroke(l.shape,f.kind==='wash'?'#dc8014':'#bb8838',Math.max(2,f.id===follow?4:2.5),f.kind==='transfer'?[5,4]:[]);
    if(f.id===follow&&s.line?.length)stroke(s.line,vehicleColor(f.manual),2,[5,4]);
  }
  ctx.restore();
  if(showGaps){
    const side=Math.max(2,25*k);
    ctx.save();ctx.textAlign='center';ctx.textBaseline='middle';ctx.font='600 11px HelioCJK, sans-serif';
    for(const g of run.field.gaps){
      const p=screen(g),x=p.x-side/2,y=p.y-side/2;
      if(x>w||y>h||x+side<0||y+side<0)continue;
      ctx.fillStyle='#ad2e63';ctx.globalAlpha=Math.min(.78,.28+.055*g.count);ctx.fillRect(x,y,side,side);
      ctx.globalAlpha=1;
      if(side>=18||g===selectedGap){
        ctx.strokeStyle=g===selectedGap?'#5a0732':'#ffe6f2';ctx.lineWidth=g===selectedGap?2:1;
        ctx.strokeRect(x,y,side,side);
        ctx.fillStyle=g.count>=5?'#fff':'#530a29';ctx.fillText(number(g.count),p.x,p.y);
      }
    }
    ctx.restore();
  }
  ctx.textBaseline='middle';ctx.textAlign='center';ctx.font='600 11px HelioCJK, sans-serif';
  hits=[];
  if(run.field.tower){
    const p=screen(run.field.tower);
    circle(p.x,p.y,7,'#223e34');badge(p.x,p.y+19,'集热塔','#ffffffeb','#1c4236');
  }
  const anchors=[];
  for(const s of stations.values()){
    const p=screen(s);if(!onMap(p))continue;
    const color=pinColor[s.kind];
    const min=ctx.measureText(s.code).width/2+10;
    let x=clamp(p.x+(p.x<w/2?-37:37),min,w-min),y=clamp(p.y-15,15,h-15);
    for(let i=0;i<12 && anchors.some(a=>Math.abs(x-a.x)<min+a.min && Math.abs(y-a.y)<22);i++){
      y+=23;if(y>h-20){y=Math.max(15,p.y-45);x=clamp(w/2>p.x?x+42:x-42,min,w-min);}
    }
    anchors.push({x,y,min});
    ctx.beginPath();ctx.strokeStyle=color;ctx.lineWidth=1.5;ctx.moveTo(p.x,p.y);ctx.lineTo(x,y);ctx.stroke();
    if(s.id===focusStation)circle(p.x,p.y,17,'#ffffff9c',color);
    circle(p.x,p.y,6,color);
    badge(x,y,s.code,color);
    hits.push({...p,station:s},{x,y,station:s});
  }
  for(const f of frames.slice().sort((a,b)=>(a.id===follow)-(b.id===follow))){
    if(!f.point)continue;
    const p=screen(f.point);
    if(!onMap(p))continue;
    const hot=hazard(f.kind),color=hot?'#a43627':vehicleColor(f.manual);
    if(f.id===follow || f===peer || hot)circle(p.x,p.y,14,'#ffffffa6',color);
    circle(p.x,p.y,6,color);
    const s=f.segment;
    if(f.kind==='worker'&&s.workerFrom&&s.workerTo){
      const a=s.workerFrom,b=s.workerTo,t=f.t;
      const q=screen({x:a.x+(b.x-a.x)*t,y:a.y+(b.y-a.y)*t});
      circle(q.x,q.y,4,'#fc912f');
    }
    // Keep labels apart when several trucks occupy the same approach.
    const name=String(f.id)+(hot?' 停':'');
    const min=ctx.measureText(name).width/2+10;
    let x=clamp(p.x,min,w-min),y=clamp(p.y-22,14,h-14);
    for(let i=0;i<24 && anchors.some(a=>Math.abs(x-a.x)<min+a.min&&Math.abs(y-a.y)<22);i++){
      y+=23;
      if(y>h-20||y>p.y+60){x+=min*2+4;if(x>w-min)x=clamp(p.x-(1+Math.floor(i/4))*(2*min+4),min,w-min);y=Math.max(14,p.y-45);}
    }
    anchors.push({x,y,min});
    ctx.strokeStyle=color;ctx.lineWidth=1;ctx.beginPath();ctx.moveTo(p.x,p.y);ctx.lineTo(x,y);ctx.stroke();
    badge(x,y,name,color);
    hits.push({...p,id:f.id},{x,y,id:f.id});
  }
  const width=unit*k*(unit*k<26?5:1);
  ctx.fillStyle='#345a49';ctx.textAlign='right';
  ctx.fillText(Math.round(width/k)+' m',w-15,h-66);
  ctx.fillRect(w-15-width,h-57,width,1.5);
  ctx.textAlign='center';ctx.fillText('北',w-32,135);
}
function resize(){
  const ratio=Math.min(devicePixelRatio||1,2);
  camera.w=canvas.clientWidth;camera.h=canvas.clientHeight;
  canvas.width=Math.max(1,camera.w*ratio);canvas.height=Math.max(1,camera.h*ratio);
  ctx.setTransform(ratio,0,0,ratio,0,0);
  if(!run)return;
  if(camera.z===1 && follow===null)home();else draw();redrawTicks();
}
new ResizeObserver(resize).observe(canvas);
resize();clearPlan();updateMode();updateSummary();loadFields();
