import {Engine} from './engine.mjs';
import {CleaningTrial, INTERACTIONS} from './interactions.mjs';
import {DockingTrial} from './docking.mjs';
import {DockView} from './dock-view.mjs';
import {driveStep} from './truck.mjs';
import {armPose} from './arm-geometry.mjs';
import {YardView} from './view.mjs';
import {createDemo, importScene, routePose, routeLength} from './scene.mjs';
import {createOccupancy} from './occupancy.mjs';

const el = id => document.getElementById(id);
const fmt = new Intl.NumberFormat('zh-CN');
const publicDemo=document.body.dataset.edition==='public';
const runLabel='▶ 连续移车';
if(!publicDemo) el('scene').add(new Option('德令哈中控 · SOSSIM','delingha'));
const viewFlags = ['showCells','showFrustums','onlyOverlap','showRadius'];
let config, engine, view, frame, occupancy, wasm, routeEnd, meters=0, timer, priorTime, speed=0;
let loadSequence=0, selectedVoxel=null;
let pendingScene=null, pendingSource='factory', readyToLoad=false, preparing=false;
const sceneRecipes=new Map();
const recipeKey=source=>source==='factory-small'?'factory':source;
let selectedIds=[], trial=null, trialState=null, trialTimer=null, trialTime=0;
let trialStart=null, trialClock=0, trialCarry=0;

let sensorMask=0, activeIds=new Set();
let armMode=el('armPose').value;
let armExtensionM=0, savedExtensionM=0;
let dock, dockView, dockState, dockTimer, dockClock, savedArmMode, savedPreset;
const phases = {idle:'待命', approach:'驶入维护位', align:'校正车位', settle:'停车确认',
  connect:'对准插枪', charging:'充电中', full:'已充满', disconnected:'已断开', fault:'对接中止'};
function notify(message='') {
  el('message').textContent=message;
  el('message').hidden=!message;
}
function stop() {
  clearInterval(timer);
  timer=null;
  speed=0;
  el('play').textContent=runLabel;
}
function draw() {
  const size=el('resolution').value;
  const shown=size==='all'?frame:{...frame,cells:frame.cells.filter(cell=>cell.size===Number(size))};
  const flags=Object.fromEntries(viewFlags.map(key=>[key,el(key).checked]));
  view.update(shown,{...flags,follow:true,sensorMask,cleaning:trialState});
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
  frame=initialFrame ?? engine.step(dockState?.pose ?? trialState?.pose ?? routePose(config.route,meters),
    {sensorMask,armMode,armExtensionM,armAim:trialState?.armControl});
  const s=frame.stats;
  el('armContact').textContent=config.vehicle.arm?'臂及滚刷与镜面同格 '+fmt.format(s.armMirror)+' 格（0.5 m 网格）':'';
  el('loaded').textContent=fmt.format(s.loaded);
  el('refresh').textContent=s.refreshMs.toFixed(2);
  el('overlap').textContent=fmt.format(s.overlap);
  el('interference').textContent=fmt.format(s.interference);
  el('timing').textContent='几何 '+s.geometryMs.toFixed(2)+' ms · 场域 '+s.registrationMs.toFixed(2)+' ms · '+fmt.format(s.cells)+' 活动体素';
  el('distanceText').textContent=dockState?'维护舱对接中':meters.toFixed(1)+' / '+routeEnd.toFixed(1)+' m';
  el('distance').value=String(meters);
  el('prev').disabled=!!(dockState || trialState) || meters<=0;
  el('next').disabled=!!(dockState || trialState) || meters>=routeEnd;
  const now=new Set(frame.mirrors.map(m=>m.id));
  const entered=[...now].filter(id=>!activeIds.has(id));
  const left=[...activeIds].filter(id=>!now.has(id));
  function log(label,ids) {
    if (!ids.length) return;
    const li=document.createElement('li');
    li.textContent=(dockState?'维护位':meters.toFixed(1)+' m')+' · '+label+' '+ids.length+' 面 · '+ids.slice(0,4).join('、')+(ids.length>4?' 等':'');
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
const picks = () => [...el('interactionOptions').querySelectorAll('input:checked')].map(input => input.value);
function configureOptions(recipe) {
  if(recipe !== undefined && (!Array.isArray(recipe) || recipe.some(id=>!INTERACTIONS.some(option=>option.id===id))))
    throw Error('场景含有无法识别的交互模块，请核对 interactions 配置。');
  const selected=new Set(recipe ?? INTERACTIONS.map(option=>option.id));
  el('interactionOptions').replaceChildren();
  for(const option of INTERACTIONS) {
    const label=document.createElement('label'), input=document.createElement('input');
    input.type='checkbox'; input.value=option.id; input.checked=selected.has(option.id);
    input.onchange=()=>{
      if(pendingScene) sceneRecipes.set(recipeKey(pendingSource),picks());
      updateSetup();
    };
    label.append(input,document.createTextNode(option.label));
    el('interactionOptions').append(label);
  }
  updateSetup();
}
function updateSetup() {
  const ids=picks();
  const missing=INTERACTIONS.filter(option=>ids.includes(option.id)).flatMap(option=>
    (option.requires ?? []).filter(dep=>!ids.includes(dep)).map(dep=>
      option.label+'需要'+(INTERACTIONS.find(item=>item.id===dep)?.label ?? dep)));
  el('setupSummary').textContent=ids.length+' / '+INTERACTIONS.length+' 项';
  el('loadVehicle').disabled=!readyToLoad || preparing || !pendingScene;
  el('setupNote').textContent=!readyToLoad?'正在读取仿真内核…':preparing?'正在准备场景…':!pendingScene?'请选择可用的场景。':
    missing.length?'缺少输入时，相应模块将等待。'+missing.join('；'):
    ids.length?'勾选的交互将在运行推演时逐步计算。':'仅加载几何构型，可手动移车和调臂。';
}
function pauseTrial() {
  clearInterval(trialTimer); trialTimer=null;
  if(trialState) updateTrialPanel();
}
function updateTrialPanel() {
  const s=trialState;
  el('trialRun').disabled=!config || !selectedIds.length || !!dockState || !!s?.done;
  el('trialRun').textContent=trialTimer?'暂停推演':s && !s.done?'继续推演':'运行镜道推演';
  el('trialReset').disabled=!s;
  const phase=s ? (trialTimer || s.done ? s.phase : '已暂停 · '+s.phase) :
    selectedIds.length?'待命 · '+selectedIds.length+' 项交互':'手动试验';
  if(el('trialPhase').textContent!==phase) el('trialPhase').textContent=phase;
  el('trialLive').hidden=!s;
  if(!s) return;
  el('trialTarget').textContent=s.targetId ?? '—';
  el('trialObserved').textContent=s.observedId ?? '—';
  el('trialCompleted').textContent=s.completedIds.length+' 面';
  el('trialCompleted').title=s.completedIds.join('、');
  el('trialGap').textContent=s.gapM==null?'—':(s.gapM*1000).toFixed(0)+' mm';
  el('trialAngle').textContent=s.parallelErrorRad==null?'—':(s.parallelErrorRad*180/Math.PI).toFixed(1)+'°';
  el('trialBow').textContent=selectedIds.includes('bow')?(s.bowHit ?? '无触镜'):'未启用';
  el('trialGround').textContent=s.groundRoughnessM==null?'—':(s.groundRoughnessM*1000).toFixed(0)+' mm';
  el('trialTime').textContent=trialTime.toFixed(1)+' s';
  el('trialCoverage').value=s.coverage;
  el('trialArea').textContent=(s.coverage*100).toFixed(1)+'% · 累计 '+s.cleanedAreaM2.toFixed(2)+' m²';
  el('trialVehiclePose').textContent='场景坐标 ('+s.pose.x.toFixed(2)+', '+s.pose.y.toFixed(2)+', '+(s.pose.z ?? 0).toFixed(2)+') m · 航向 '+(s.pose.yaw*180/Math.PI).toFixed(1)+'°';
  const rows=[...el('trialIterations').children];
  selectedIds.forEach((id,i)=>{rows[i].lastElementChild.textContent=fmt.format(s.counts[id] ?? 0);});
  el('trialWaiting').textContent=s.waiting.join(' · ');
  el('trialWaiting').hidden=!s.waiting.length;
}
function showTrialState() {
  meters=trialState.meters;
  armMode=trialState.armMode;
  armExtensionM=trialState.armExtensionM;
  el('armPose').value=armMode;
  updateArm(); measure(); updateTrialPanel(); updateDockPanel();
}
function tickTrial() {
  const now=performance.now();
  // Keep physics in fixed tenths of a second at every playback rate.
  trialCarry+=Math.min(.35,(now-trialClock)/1000)*Number(el('trialRate').value);
  trialClock=now;
  let changed=false;
  while(trialCarry>=.1 && !trialState.done) {
    const {x,y}=trialState.pose;
    const neighbours=trial.needsNearbyMirrors?engine.near(x,y).values():[];
    trialState=trial.step(.1,neighbours,sensorMask);
    trialCarry-=.1; trialTime+=.1; changed=true;
  }
  if(trialState.done) pauseTrial();
  if(changed) showTrialState();
}
el('trialRun').onclick=()=>{
  if(trialTimer){pauseTrial();return;}
  if(!config || !selectedIds.length || dockState) return;
  stop();
  if(!trial) {
    trialStart={pose:routePose(config.route,meters),meters,armMode,armExtensionM};
    trial=new CleaningTrial(config,selectedIds,{...trialStart,observer:engine.observer});
    trialState=trial.snapshot();
  }
  trialClock=performance.now();
  trialTimer=setInterval(()=>{
    try {tickTrial();}
    catch(error) {pauseTrial();notify('推演已暂停。'+error.message);}
  },100);
  showTrialState();
};
el('trialReset').onclick=()=>{
  pauseTrial();
  if(!trialStart) return;
  ({meters,armMode,armExtensionM}=trialStart);
  trial=null; trialState=null; trialStart=null; trialTime=0;trialCarry=0;
  el('armPose').value=armMode;
  updateArm(); measure(); updateTrialPanel(); updateDockPanel();
};
async function activate(next, ids, seq) {
  const backend=await createOccupancy(wasm);
  let nextEngine, initialFrame, nextDock;
  const initialArm = dockState ? savedArmMode : trialStart?.armMode ?? armMode;
  try {
    nextEngine=new Engine({...next,occupancy:backend});
    const start=routePose(next.route,0);
    initialFrame=nextEngine.step(start,{armMode:initialArm});
    if(next.vehicle.chargePort && next.vehicle.battery && next.docking!==null)
      nextDock=new DockingTrial(next.vehicle,start,next.docking);
  } catch(error) {backend.dispose();throw error;}
  if(seq!==loadSequence){backend.dispose();return;}
  stop(); pauseTrial();
  trial=null; trialState=null; trialStart=null; trialTime=0; trialCarry=0; selectedIds=ids;
  clearInterval(dockTimer);
  dockView?.dispose(); dockView=null; dockState=null; dock=nextDock;
  armMode=initialArm; armExtensionM=0; el('armPose').value=armMode;
  view?.dispose(); occupancy?.dispose();
  config=next; engine=nextEngine; occupancy=backend;
  el('workbench').hidden=false; el('loadLog').hidden=false;
  view=new YardView(el('canvas'),config);
  view.onPick=cell=>{selectedVoxel=cell?.key??null;inspect();};
  selectedVoxel=null; meters=0; activeIds=new Set();
  el('trialIterations').replaceChildren(...selectedIds.map(id=>{
    const row=document.createElement('div'), key=document.createElement('dt'), value=document.createElement('dd');
    row.dataset.module=id;
    key.textContent=INTERACTIONS.find(option=>option.id===id).label;
    value.textContent='0';
    row.append(key,value);
    return row;
  }));
  routeEnd=routeLength(config.route);
  el('distance').max=String(routeEnd);
  el('events').replaceChildren();
  setSensors();
  const v=config.vehicle, driven=v.wheels.filter(wheel=>wheel.driven).length;
  el('source').textContent=config.name+' · '+v.wheels.length+'×'+driven+' · 车身 '+v.length+' × '+v.width+' × '+v.height+' m · 通行外宽 '+v.transportWidth.toFixed(2)+' m · 水箱 '+fmt.format(v.tank.capacityL)+' L · '+config.source;
  el('resolution').value='all';
  updateArm();
  measure(initialFrame);
  setPreset('vehicle');
  updateDockPanel(); updateTrialPanel();
  el('vehicleSetup').open=false;
  el('trialTitle').focus({preventScroll:true});
  notify();
}
async function prepareScene(source,file) {
  const seq=++loadSequence;
  stop();pauseTrial();
  preparing=true; updateSetup(); el('vehicleSetup').open=true;
  notify();
  try {
    let next;
    if(source==='import'){
      if(!file) throw Error('请选择要加载的场景文件。');
      if(file.size>64*1024*1024) throw Error('场景文件超过 64 MiB，请选择镜场或路段切片。');
      next=importScene(JSON.parse(await file.text()));
    } else if(source==='delingha' && !publicDemo){
      notify('正在读取德令哈中控冻结路段…');
      const response=await fetch('./delingha.json',{credentials:'same-origin',cache:'no-store'});
      if(response.status===401||response.status===403) throw Error('请先登录厂内工作台，并确认账户具有德令哈中控镜场的访问权限。');
      if(!response.ok) throw Error('德令哈冻结切片暂时无法读取（'+response.status+'）');
      next=importScene(await response.json());
    } else next=createDemo(source==='factory-small'?'small':'large');
    if(seq!==loadSequence) return;
    if(source==='import' && !el('scene').querySelector('option[value="import"]')) el('scene').add(new Option('导入的场景','import'));
    const restored=source==='import'?undefined:sceneRecipes.get(recipeKey(source));
    configureOptions(restored ?? next.interactions);
    pendingScene=next; pendingSource=source;
    el('scene').value=source;
    if(source==='factory' || source==='factory-small') {
      const m=next.mirrors[0], arm=next.vehicle.arm;
      el('mirrorFit').textContent='镜面 '+m.width.toFixed(2)+' × '+m.height.toFixed(2)+' m · 有效刷长 '+arm.brushLength.toFixed(2)+' m · 沿镜面高度上下各余 '+((arm.brushLength-m.height)/2).toFixed(2)+' m（模板配置）。';
    } else el('mirrorFit').textContent=next.name+' · '+next.source+(next.vehicle.arm?' · 有效刷长 '+next.vehicle.arm.brushLength.toFixed(2)+' m':'');
    notify();
  } catch(error) {
    if(seq===loadSequence){el('scene').value=pendingSource; notify(error.message);}
  }
  if(seq===loadSequence){preparing=false;updateSetup();}
}
el('loadVehicle').onclick=async()=>{
  if(!pendingScene || !readyToLoad || preparing) return;
  const seq=++loadSequence;
  el('loadVehicle').disabled=true;
  try {await activate(pendingScene,picks(),seq);}
  catch(error) {if(seq===loadSequence) notify(error.message);}
  finally {if(seq===loadSequence)updateSetup();}
};
function updateArm() {
  const arm=config.vehicle.arm ? armPose(config.vehicle,armMode,armExtensionM,trialState?.armControl) : null;
  el('armPose').disabled=!arm || !!(dockState || trialState);
  view.setArmPose(armMode,armExtensionM,trialState?.armControl);
  const slider=el('armExtension');
  slider.max=String(arm?.strokeM??0);
  slider.value=String(arm?.extensionM??0);
  slider.disabled=!arm?.strokeM || !!(dockState || trialState);
  el('extensionRow').hidden=!arm;
  if(!arm){el('armInfo').textContent='此构型未配置清洗臂';el('extensionValue').textContent='';return;}
  const length=arm.pinDistanceM.toFixed(3)+' m';
  const travel=arm.strokeM ? '行程 '+arm.extensionM.toFixed(2)+' / '+arm.strokeM.toFixed(2)+' m' : '固定臂';
  el('extensionValue').textContent=travel+' · 肩腕 '+length;
  slider.setAttribute('aria-valuetext',el('extensionValue').textContent);
  el('armInfo').textContent='有效刷长 '+arm.brushLength.toFixed(2)+' m · 总成 '+arm.headLength.toFixed(2)+' m · 腕高 '+arm.wrist.z.toFixed(2)+' m';
}
function setPreset(mode) {
  view?.preset(mode);
  for(const b of document.querySelectorAll('[data-preset]')) b.setAttribute('aria-pressed',String(b.dataset.preset===mode));
}
function updateDockPanel() {
  const s=dockState ?? dock?.snapshot();
  const phase=dockState?.phase ?? 'idle';
  el('dockPhase').dataset.phase=phase;
  el('dockPhase').textContent=dock ? phases[phase] : '未配置';
  el('dockEnergy').textContent=dock
    ? '电池 '+(100*s.soc).toFixed(1)+'% · '+s.storedKWh.toFixed(1)+' / '+config.vehicle.battery.capacityKWh+' kWh'
    : '当前车辆或场景未配置充电对接。';
  el('dockStart').disabled=!dock || !!trialState;
  el('dockStart').hidden=!!dockState;
  el('dockLive').hidden=!dockState; el('dockExit').hidden=!dockState; el('dockCamera').hidden=!dockState;
  el('dockBoost').hidden=phase!=='charging';
  el('dockExit').textContent=s?.plugged?'断电撤枪并退出':'退出试验';
  el('distance').disabled=!!(dockState || trialState); el('play').disabled=!!(dockState || trialState);
  el('trialRun').disabled=!selectedIds.length || !!dockState || !!trialState?.done;
  if(!dockState)return;
  el('dockError').textContent=(s.positionErrorM*1000).toFixed(0)+' mm';
  el('dockAngle').textContent=(s.headingErrorRad*180/Math.PI).toFixed(1)+'°';
  el('dockPower').textContent=s.powerKW.toFixed(1)+' kW';
  el('dockAdded').textContent=s.deliveredKWh.toFixed(2)+' kWh';
}
function tickDock(dt) {
  const before=dockState.pose;
  dockState=dock.step(dt);
  dockView.update(dockState);
  const after=dockState.pose;
  if(before.x!==after.x || before.y!==after.y || before.z!==after.z || before.yaw!==after.yaw) measure();
  else view.scheduleRender();
  updateDockPanel();
  if(['full','fault','disconnected'].includes(dockState.phase)) clearInterval(dockTimer);
}
function startDockClock() {
  clearInterval(dockTimer);
  dockClock=performance.now();
  dockTimer=setInterval(()=>{
    const now=performance.now(), dt=(now-dockClock)/1000;
    dockClock=now;
    tickDock(dt*Number(el('dockRate').value));
  },125);
}
el('dockStart').onclick=()=>{
  if(!dock || dockState || trialState)return;
  stop();
  savedArmMode=armMode; savedExtensionM=armExtensionM;
  savedPreset=document.querySelector('[data-preset][aria-pressed="true"]')?.dataset.preset ?? 'vehicle';
  dockState=dock.start();
  dockView=new DockView(view.scene,dock.station);
  armMode='stowed'; armExtensionM=0; el('armPose').value=armMode;
  updateArm(); dockView.update(dockState); measure(); setPreset('dock'); updateDockPanel();
  startDockClock();
};
el('dockExit').onclick=()=>{
  if(!dockState)return;
  clearInterval(dockTimer);
  dock.disconnect(); dockView.dispose(); dockView=null; dockState=null;
  armMode=savedArmMode; armExtensionM=savedExtensionM; el('armPose').value=armMode;
  updateArm(); measure(); setPreset(savedPreset); updateDockPanel();
};
el('dockBoost').onclick=()=>{if(dockState?.phase==='charging')tickDock(600);};
el('armPose').onchange=event=>{
  armMode=event.target.value;
  if(!view) return;
  stop();updateArm();measure();
};
el('armExtension').oninput=event=>{
  if(!view || event.target.disabled)return;
  armExtensionM=event.target.valueAsNumber;
  stop();updateArm();measure();
};
el('play').onclick=()=>{
  if(timer){stop();return;}
  if(meters>=routeEnd)move(0);
  priorTime=performance.now();
  el('play').textContent='Ⅱ 暂停';
  timer=setInterval(()=>{
    const now=performance.now(),elapsed=(now-priorTime)/1000;
    priorTime=now;
    const step=driveStep(config.vehicle,speed,4,elapsed);
    speed=step.speedMps;
    move(meters+step.distanceM);
    if(speed===0 && step.distanceM===0){stop();return;}
    if(meters>=routeEnd)stop();
  },125);
};
el('prev').onclick=()=>{stop();move(meters-1);};
el('next').onclick=()=>{stop();move(meters+1);};
el('repeat').onclick=()=>{stop();measure();};
el('distance').oninput=e=>{stop();move(Number(e.target.value));};
el('vehicleSetup').ontoggle=()=>{if(el('vehicleSetup').open){stop();pauseTrial();}};
el('scene').onchange=e=>{
  if(e.target.value==='import'){el('file').click(); el('scene').value=pendingSource; return;}
  prepareScene(e.target.value);
};
el('file').onchange=e=>{const file=e.target.files[0]; e.target.value='';if(file)prepareScene('import',file);};
document.addEventListener('visibilitychange',()=>{
  if(document.hidden){stop();pauseTrial();clearInterval(dockTimer);}
  else if(dockState && !['full','fault','disconnected'].includes(dockState.phase)) startDockClock();
});
for(const id of [...viewFlags,'resolution']) el(id).onchange=()=>{if(frame)draw();};
for(const btn of document.querySelectorAll('[data-preset]'))btn.onclick=()=>setPreset(btn.dataset.preset);
configureOptions();
await prepareScene('factory');
try {
  const response=await fetch('./vendor/octomap.wasm');
  if(!response.ok) throw Error('三维内核加载失败（'+response.status+'）');
  wasm=await response.arrayBuffer();
  readyToLoad=true; updateSetup();
} catch(error) {notify(error.message);}
