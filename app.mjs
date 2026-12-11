import {Engine} from './engine.mjs';
import {armPose} from './arm-geometry.mjs';
import {YardView} from './view.mjs';
import {createDemo, importScene, routePose, routeLength} from './scene.mjs';
import {createOccupancy} from './occupancy.mjs';

const el = id => document.getElementById(id);
const fmt = new Intl.NumberFormat('zh-CN');
const viewFlags = ['showCells','showFrustums','onlyOverlap','showRadius'];
let config, engine, view, frame, occupancy, wasm, routeEnd, meters=0, timer, priorTime;
let selectedSource='factory', loadSequence=0, selectedVoxel=null;
let sensorMask=0, activeIds=new Set();
let armMode=el('armPose').value;
function notify(message='') {
  el('message').textContent=message;
  el('message').hidden=!message;
}
function stop() {
  clearInterval(timer);
  timer=null;
  el('play').textContent='▶ 连续移车';
}
function draw() {
  const size=el('resolution').value;
  const shown=size==='all'?frame:{...frame,cells:frame.cells.filter(cell=>cell.size===Number(size))};
  const flags=Object.fromEntries(viewFlags.map(key=>[key,el(key).checked]));
  view.update(shown,{...flags,follow:true,sensorMask});
}
function inspect() {
  if (!selectedVoxel) {
    el('query').textContent='点击场内体素，查看层级、传感器和镜号。';
    return;
  }
  const hit=engine.queryKey(selectedVoxel);
  const sensorNames=hit.sensorIds.map(id=>config.sensors.find(sensor=>sensor.id===id)?.label ?? id);
  el('query').textContent='节点 '+selectedVoxel+' · '+hit.size+' m ｜ '+(sensorNames.join('、') || '无传感器登记')+' ｜ '+(hit.mirrorIds.join('、') || '无镜面登记')+(hit.armParts?.length?' ｜ '+hit.armParts.join('、'):'');
}
function measure(initialFrame) {
  frame=initialFrame ?? engine.step(routePose(config.route,meters),{sensorMask,armMode});
  const s=frame.stats;
  el('armContact').textContent=config.vehicle.arm?'臂及滚刷与镜面同格 '+fmt.format(s.armMirror)+' 格（0.5 m 网格）':'';
  el('loaded').textContent=fmt.format(s.loaded);
  el('refresh').textContent=s.refreshMs.toFixed(2);
  el('overlap').textContent=fmt.format(s.overlap);
  el('interference').textContent=fmt.format(s.interference);
  el('timing').textContent='几何 '+s.geometryMs.toFixed(2)+' ms · 场域 '+s.registrationMs.toFixed(2)+' ms · '+fmt.format(s.cells)+' 活动体素';
  el('distanceText').textContent=meters.toFixed(1)+' / '+routeEnd.toFixed(1)+' m';
  el('distance').value=String(meters);
  el('prev').disabled=meters<=0;
  el('next').disabled=meters>=routeEnd;
  const now=new Set(frame.mirrors.map(m=>m.id));
  const entered=[...now].filter(id=>!activeIds.has(id));
  const left=[...activeIds].filter(id=>!now.has(id));
  function log(label,ids) {
    if (!ids.length) return;
    const li=document.createElement('li');
    li.textContent=meters.toFixed(1)+' m · '+label+' '+ids.length+' 面 · '+ids.slice(0,4).join('、')+(ids.length>4?' 等':'');
    li.title=ids.join('、');
    el('events').prepend(li);
    if (el('events').children.length>20) el('events').lastElementChild.remove();
  }
  log('加载',entered);
  log('卸载',left);
  activeIds=now;
  inspect();
  draw();
}
function move(next) {
  meters=Math.max(0,Math.min(routeEnd,next));
  measure();
}
function setSensors() {
  el('sensors').replaceChildren();
  sensorMask=(1<<config.sensors.length)-1;
  config.sensors.forEach((s,i)=>{
    const label=document.createElement('label'), check=document.createElement('input'), dot=document.createElement('i');
    check.type='checkbox';check.checked=true;dot.style.background=s.color;
    check.addEventListener('change',()=>{
      if(check.checked) sensorMask|=(1<<i); else sensorMask&=~(1<<i);
      measure();
    });
    label.append(check,dot,document.createTextNode(s.label));
    el('sensors').append(label);
  });
}
async function activate(next, source, seq) {
  const backend=await createOccupancy(wasm);
  let nextEngine, initialFrame;
  try {
    nextEngine=new Engine({...next,occupancy:backend});
    initialFrame=nextEngine.step(routePose(next.route,0),{armMode});
  } catch(error) {backend.dispose();throw error;}
  if(seq!==loadSequence){backend.dispose();return;}
  stop();
  view?.dispose(); occupancy?.dispose();
  config=next; engine=nextEngine; occupancy=backend;
  view=new YardView(el('canvas'),config);
  view.onPick=cell=>{selectedVoxel=cell?.key??null;inspect();};
  selectedVoxel=null; meters=0; activeIds=new Set();
  routeEnd=routeLength(config.route);
  el('distance').max=String(routeEnd);
  el('events').replaceChildren();
  setSensors();
  if(source==='import'&&!el('scene').querySelector('option[value="import"]')) el('scene').add(new Option('导入的场景','import'));
  selectedSource=source; el('scene').value=source;
  el('source').textContent=config.name+' · '+config.source+' · 车身 '+config.vehicle.length+' × '+config.vehicle.width+' × '+config.vehicle.height+' m';
  el('resolution').value='all';
  for (const b of document.querySelectorAll('[data-preset]')) b.setAttribute('aria-pressed',String(b.dataset.preset==='overview'));
  updateArm();
  measure(initialFrame);
  view.preset('overview');
  notify();
}
async function changeSource(source,file) {
  const seq=++loadSequence;
  stop();
  try {
    let next;
    if(source==='import'){
      if(!file){el('file').click();el('scene').value=selectedSource;return;}
      if(file.size>64*1024*1024) throw Error('场景文件超过 64 MiB，请选择镜场或路段切片。');
      next=importScene(JSON.parse(await file.text()));
    } else if(source==='delingha'){
      notify('正在读取德令哈中控冻结路段…');
      const response=await fetch('./delingha.json',{credentials:'same-origin',cache:'no-store'});
      if(response.status===401||response.status===403) throw Error('请先登录厂内工作台，并确认账户具有德令哈中控镜场的访问权限。');
      if(!response.ok) throw Error('德令哈冻结切片暂时无法读取（'+response.status+'）');
      next=importScene(await response.json());
    } else next=createDemo();
    await activate(next,source,seq);
  } catch(error) {
    if(seq===loadSequence){el('scene').value=selectedSource;notify(error.message);}
  }
}
function updateArm() {
  const arm=config.vehicle.arm ? armPose(config.vehicle,armMode) : null;
  el('armPose').disabled=!arm;
  view.setArmPose(armMode);
  if(!arm){el('armInfo').textContent='此构型未配置清洗臂';return;}
  const length=Math.hypot(arm.wrist.x-arm.shoulder.x,arm.wrist.y-arm.shoulder.y,arm.wrist.z-arm.shoulder.z);
  el('armInfo').textContent='肩腕 '+length.toFixed(3)+' m · 腕高 '+arm.wrist.z.toFixed(2)+' m · 刷径 '+(arm.brushRadius*2).toFixed(2)+' m';
}
el('armPose').onchange=event=>{
  armMode=event.target.value;
  if(!view) return;
  stop();updateArm();measure();
};
el('play').onclick=()=>{
  if(timer){stop();return;}
  if(meters>=routeEnd)move(0);
  priorTime=performance.now();
  el('play').textContent='Ⅱ 暂停';
  timer=setInterval(()=>{
    const now=performance.now(),elapsed=(now-priorTime)/1000;
    priorTime=now;move(meters+elapsed*4);
    if(meters>=routeEnd)stop();
  },125);
};
el('prev').onclick=()=>{stop();move(meters-1);};
el('next').onclick=()=>{stop();move(meters+1);};
el('repeat').onclick=()=>{stop();measure();};
el('distance').oninput=e=>{stop();move(Number(e.target.value));};
el('scene').onchange=e=>changeSource(e.target.value);
el('file').onchange=e=>{const file=e.target.files[0]; e.target.value='';if(file)changeSource('import',file);};
document.addEventListener('visibilitychange',()=>{if(document.hidden)stop();});
for(const id of [...viewFlags,'resolution']) el(id).onchange=()=>{if(frame)draw();};
for(const btn of document.querySelectorAll('[data-preset]'))btn.onclick=()=>{
  view?.preset(btn.dataset.preset);
  for(const b of document.querySelectorAll('[data-preset]')) b.setAttribute('aria-pressed',String(b===btn));
};
try {
  const response=await fetch('./vendor/octomap.wasm');
  if(!response.ok) throw Error('三维内核加载失败（'+response.status+'）');
  wasm=await response.arrayBuffer();
  await changeSource('factory');
} catch(error) {notify(error.message);}
