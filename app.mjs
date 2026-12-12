import {withWashDesign,designs} from './wash-design.mjs';
import {FieldMap} from './field-map.mjs';
import {Engine} from './engine.mjs';
import {CleaningTrial, INTERACTIONS, routeObstruction} from './interactions.mjs';
import {departureScene} from './service.mjs';
import {DockingTrial} from './docking.mjs';
import {DockView} from './dock-view.mjs';
import {YardView} from './view.mjs';
import {createDemo, importScene, routePose} from './scene.mjs';
import {createOccupancy} from './occupancy.mjs';
import {SceneTree} from './scene-tree.mjs';
import {resolveLighting,resolveModels} from './models.mjs';
import {ModelDialog} from './model-dialog.mjs';
import {ControlCards} from './control-cards.mjs';
import {SignalHistory} from './signal-history.mjs';
import {SignalChart} from './signal-chart.mjs';
import {FeedbackPanel} from './feedback-panel.mjs';
import {laneCatalog,missionConfig,LaneMission} from './mission.mjs';

const el=id=>document.getElementById(id);
const fmt=new Intl.NumberFormat('zh-CN');
const publicDemo=document.body.dataset.edition==='public';
const defaultScene=publicDemo?'factory':'delingha-multi';
el('fieldEntry').hidden=!publicDemo;
if(!publicDemo) {
  el('scene').prepend(
    new Option('德令哈 50 MW · 跨环连续清洗','delingha-multi'),
    new Option('德令哈 50 MW · 第 59 环 GPS 对照','delingha-50mw'),
    new Option('德令哈 10 MW · 第 39 环','delingha-aisle'),
    new Option('德令哈 10 MW · V31 规划线回放','delingha'));
}
const tree=new SceneTree();
const sceneModels=new Map();
const models=new ModelDialog({
  getContext:()=>({
    scene:config??pendingScene,name:sceneList.selectedOptions[0]?.textContent??'',
    models:config?.models??sceneModels.get(pendingSource)?.selected,loaded:!!config,
    busy:loading||preparing,docking:!!dockState,state:trialState
  }),
  save(id,settings) {
    if(loading||preparing||!pendingScene||dockState||(config && !selectedIds.includes(id)))
      throw Error('当前场景不可更改配置');
    const choices={...sceneModels.get(pendingSource).choices,[id]:settings};
    const selected=resolveModels({...pendingScene.models,...choices});
    if(trial) {
      if(!window.confirm('应用新模型需要复位，车辆将回到起点，清洗进度、耗时、水电和信号记录将被清除。确认复位并应用？'))return false;
      clearTrial();
      measure();
    }
    // The geometry, enabled controllers and camera stay loaded. Only a new
    // trial may consume the new snapshot, never an in-progress CleaningTrial.
    if(config) {
      config={...config,models:selected};
      if(id==='nextMirror')view.setCornerModel(selected.nextMirror);
    }
    sceneModels.set(pendingSource,{choices,selected});
    if(!importedFiles.has(pendingSource))saveModels(pendingSource,choices);
    if(config){updateTrialPanel();updateDockPanel();}
    return true;
  }
});
const cards=new ControlCards(el('controllerCards'),models,el('controllerTools'),()=>{
  showSignals(false);
  tree.showLayers(false);
  tree.showTree(false);
  tree.closeInspector();
});
tree.onOpen=()=>{cards.close();showSignals(false);};
let chart=null,drawnRevision=-1;
function updateSignals() {
  if(el('signalPanel').hidden)return;
  const history=trial?.signals;
  if(history && drawnRevision===history.revision)return;
  chart.update(history??{samples:[],model:null,sensors:config.sensors});
  drawnRevision=history?.revision??-1;
}
function showSignals(open) {
  el('signalPanel').hidden=!open;
  el('signalsToggle').setAttribute('aria-expanded',String(open));
  if(!open)return;
  tree.showLayers(false);
  tree.showTree(false);
  tree.closeInspector();
  cards.close();
  chart??=new SignalChart(el('signalPanel').querySelector('.signal-body'));
  drawnRevision=-1;
  updateSignals();
}
el('signalsToggle').onclick=()=>showSignals(el('signalPanel').hidden);
el('signalsClose').onclick=()=>{showSignals(false);el('signalsToggle').focus();};
document.addEventListener('keydown',e=>{
  if(e.key==='Escape' && !el('signalPanel').hidden && !document.querySelector('dialog[open]'))
    el('signalsClose').click();
});
cards.onActiveChange=drawCornerEcho;

function drawCornerEcho() {
  const echo=cards.active?.spec.id==='nextMirror'?trialState?.cornerEcho:null;
  view?.syncCornerEcho(echo,displaySensorMask);
}
const sceneInfo=el('sceneInfo');
document.addEventListener('pointerdown',e=>{
  if(sceneInfo.open && !sceneInfo.contains(e.target))sceneInfo.open=false;
});
sceneInfo.addEventListener('keydown',e=>{
  if(e.key==='Escape')sceneInfo.open=false;
});
const viewFlags=['showCells','showFrustums','onlyOverlap','showRadius','showRoads','showFacing','showMirrorLabels'];
const sceneRecipes=new Map();
const sceneFacings=new Map();
const scenePeriods=new Map();
const sceneMissions=new Map();
const feedback=new FeedbackPanel(el('openFeedback'),el('feedbackSummary'));
const sceneList=el('scene');
const builtins=[...sceneList.options];
const removed=new Set();
// Keep imported files in this tab only. Only built-in scene identifiers may
// be saved in browser preferences, never a project snapshot or a file name.
const importedFiles=new Map();
const deletionKey=id=>'heliohelix.'+document.body.dataset.edition+'.removed.'+id;
const modelKey=(source,version=2)=>'heliohelix.'+document.body.dataset.edition+'.models.v'+version+'.'+source;
function saveModels(source,choices) {
  // Store only deliberate overrides so changing one model never pins every default.
  try {
    localStorage.setItem(modelKey(source),JSON.stringify(choices));
    localStorage.removeItem(modelKey(source,1));
  } catch {sceneNotice('无法写入浏览器偏好，模型方案仅对本页有效。');}
}
function loadModels(source,scene,imported) {
  if(sceneModels.has(source))return;
  let choices={};
  if(!imported) {
    try {
      const current=localStorage.getItem(modelKey(source));
      const stored=current??localStorage.getItem(modelKey(source,1));
      if(stored) {
        const saved=JSON.parse(stored);
        resolveModels(saved);
        if(current===null) {
          // v1 expanded a single edit to a full snapshot. Its parameterless
          // defaults cannot be distinguished from explicit comparison runs.
          const defaults={navigation:'ideal',nextMirror:'instant',currentMirror:'all',
            armParallel:'exact',brushParallel:'exact',bow:'contact',ground:'standard',telescope:'servo',service:'scene'};
          for(const [id,model] of Object.entries(defaults))if(saved[id]?.model===model)delete saved[id];
          sceneNotice('已沿用上次调整的参数。旧版默认项已更新，理想模型可在「⋮」中重新选择。');
          saveModels(source,saved);
        }
        choices=saved;
      }
    } catch {sceneNotice('无法读取上次的模型方案，已使用场景默认值。');}
  }
  sceneModels.set(source,{choices,selected:resolveModels({...scene.models,...choices})});
}
const recipeKey=source=>source==='factory-small'?'factory':source;
const setupIntro='选择场景和交互后，加载清洗车辆。';
const phases={idle:'待命',approach:'驶入维护位',align:'校正车位',settle:'停车确认',
  'awaiting-connection':'已停稳，等待人工接电',connect:'人工接电中',charging:'充电中',full:'已充满',disconnected:'已断开',fault:'对接中止'};
let wasm, pendingScene=null, pendingSource=defaultScene, facingDoc=null, preparing=false, loading=false, sequence=0;
let departureMode='normal';
let missionPreview=null;
let config=null, engine, view, fieldMap, frame, occupancy, startPose, selectedIds=Object.freeze([]);
let selectedVoxel=null, displaySensorMask=0, activeIds=new Set();
let trial=null, trialState=null, trialTimer=null, trialClock=0, trialCarry=0, resumeNotice='';
let seeking=false,seekFrameS=0;
let dock=null, dockView=null, dockState=null, dockTimer=null, dockClock=0, savedPreset='vehicle';

function notify(message='') {
  el('message').textContent=message;
  el('message').hidden=!message;
}
function setPreset(mode) {
  view?.preset(mode);
  fieldMap?.focusStation(null);
  for(const button of document.querySelectorAll('[data-preset]')) {
    button.setAttribute('aria-pressed',String(button.dataset.preset===mode));
  }
}
function draw() {
  if(!frame || !view) return;
  const size=el('resolution').value;
  const shown=size==='all'?frame:{...frame,cells:frame.cells.filter(cell=>cell.size===Number(size))};
  const flags=Object.fromEntries(viewFlags.map(key=>[key,el(key).checked]));
  if(!dockState && view.stationViews) {
    const service=trialState?.service;
    for(const [id,stationView] of view.stationViews) {
      if(service?.stationId!==id){stationView.reset();continue;}
      stationView.update({...service,plugged:service.phase==='charging',
        powerKW:service.phase==='charging'?(service.powerKW??config.docking?.powerKW??0):0});
    }
  }
  view.update(shown,{...flags,follow:true,sensorMask:displaySensorMask,cleaning:trialState});
  drawCornerEcho();
}
function inspect() {
  if(!selectedVoxel) {
    el('query').textContent='点击场内体素，查看层级、传感器和镜号。';
    return;
  }
  const hit=engine.queryKey(selectedVoxel);
  const names=hit.sensorIds.map(id=>config.sensors.find(s=>s.id===id)?.label??id);
  el('query').textContent='节点 '+selectedVoxel+' · '+hit.size+' m ｜ '+(names.join('、')||'无传感器登记')+
    ' ｜ '+(hit.mirrorIds.join('、')||'无镜面登记')+(hit.armParts?.length?' ｜ '+hit.armParts.join('、'):'');
}
function recordActivity(label,ids) {
  if(!ids.length) return;
  const row=document.createElement('li');
  const loc=dockState?'维护位':(trialState?.meters??0).toFixed(1)+' m';
  row.textContent=loc+' · '+label+' '+ids.length+' 面 · '+ids.slice(0,4).join('、')+(ids.length>4?' 等':'');
  row.title=ids.join('、');
  el('events').prepend(row);
  if(el('events').children.length>20) el('events').lastElementChild.remove();
}
function measure(initialFrame) {
  const pose=dockState?.pose??trialState?.pose??startPose;
  const mode=trialState?.armMode??'stowed', extension=trialState?.armExtensionM??0;
  const aim=trialState?.armControl??null;
  view.setArmPose(mode,extension,aim);
  frame=initialFrame??engine.step(pose,{armMode:mode,armExtensionM:extension,armAim:aim});
  const s=frame.stats;
  el('armContact').textContent=config.vehicle.arm?'臂及滚刷与镜面同格 '+fmt.format(s.armMirror)+' 格（0.5 m 网格）':'';
  el('loaded').textContent=fmt.format(s.loaded);
  el('refresh').textContent=s.refreshMs.toFixed(2);
  el('overlap').textContent=fmt.format(s.overlap);
  el('interference').textContent=fmt.format(s.interference);
  el('timing').textContent='几何 '+s.geometryMs.toFixed(2)+' ms · 场域 '+s.registrationMs.toFixed(2)+' ms · '+fmt.format(s.cells)+' 活动体素';
  const now=new Set(frame.mirrors.map(m=>m.id));
  recordActivity('加载',[...now].filter(id=>!activeIds.has(id)));
  recordActivity('卸载',[...activeIds].filter(id=>!now.has(id)));
  activeIds=now;
  fieldMap.update(pose,frame.mirrors,trialState?.meters??0,trialState?.service);
  tree.update(frame,{pose,arm:view.armGeometry,meters:trialState?.meters??0,service:trialState?.service});
  inspect();
  draw();
}
function setSensors() {
  el('sensors').replaceChildren();
  displaySensorMask=(1<<config.sensors.length)-1;
  config.sensors.forEach((sensor,i)=>{
    const label=document.createElement('label'), check=document.createElement('input'), dot=document.createElement('i');
    check.type='checkbox'; check.checked=true; dot.style.background=sensor.color;
    check.onchange=()=>{
      if(check.checked) displaySensorMask|=1<<i;
      else displaySensorMask&=~(1<<i);
      draw();
    };
    label.append(check,dot,document.createTextNode(sensor.label));el('sensors').append(label);
  });
}
const picks=()=>Array.from(el('interactionOptions').querySelectorAll('input:checked'),input=>input.value);
const canWash=(scene,ids)=>!!scene?.vehicle.arm && !scene.road?.previewOnly &&
  ['navigation','nextMirror','currentMirror','telescope'].every(id=>ids.includes(id));
function configureMission(source,scene,imported) {
  const lanes=laneCatalog(scene).filter(row=>row.ids.length);
  const selected=sceneMissions.get(source);
  let order=selected??missionConfig(scene.mission,scene);
  if(!selected) {
    const linked=!imported && source===(requested??defaultScene);
    const task=linked && params.get('task');
    const mode=['find','continuous'].includes(task)?task:scene.mission?.mode??'find';
    let washed=order.washed;
    if(linked && params.has('washed')) {
      const query=params.getAll('washed').flatMap(value=>value.split(',')).filter(Boolean);
      washed=lanes.filter(row=>query.includes(row.id)).map(row=>row.id);
      if(query.some(id=>!washed.includes(id)))sceneNotice('链接中的部分已洗镜道与本场景不匹配，已忽略。');
    }
    order=missionConfig({...order,mode,washed},scene);
    sceneMissions.set(source,order);
  }
  el('washedLanes').replaceChildren(...lanes.map(row=>{
    const label=document.createElement('label'),input=document.createElement('input');
    input.type='checkbox';input.value=row.id;input.checked=order.washed.includes(row.id);
    label.append(input,row.label+' · '+row.ids.length+' 面');
    return label;
  }));
}
function selectedMission(ids) {
  const order=sceneMissions.get(pendingSource);
  return canWash(pendingScene,ids) && el('washedLanes').childElementCount && order?.mode==='find'?
    order:missionConfig({mode:'continuous'},pendingScene);
}
function updateMission(ids,locked) {
  const mode=el('missionMode'),note=el('missionNote');
  const available=canWash(pendingScene,ids) && !!el('washedLanes').childElementCount;
  missionPreview=null;
  el('missionRow').hidden=!pendingScene || !!pendingScene.road?.previewOnly;
  mode.disabled=locked || !available;
  mode.value=available?sceneMissions.get(pendingSource).mode:'continuous';
  const find=mode.value==='find';
  el('washedRow').hidden=!find;
  for(const input of el('washedLanes').querySelectorAll('input'))input.disabled=locked || !find;
  if(find) {
    const planner=new LaneMission({...sceneForLoad(),mission:selectedMission(ids)});
    const lane=planner.select(0);
    missionPreview={...planner.summary(0,new Set()),following:lane?planner.find(lane.toM)?.label:null};
    note.textContent=lane?'目标 '+lane.label+' · 待洗 '+lane.ids.length+' 面 · 距入口 '+lane.distanceM.toFixed(1)+' m。勾选已洗镜道可跳过该道。':
      missionPreview.reason+'。请检查已洗记录或切换任务模式。';
  } else {
    note.textContent=available?'按场景原有顺序运行，忽略已洗镜道标记。':
      '自动选道需要作业镜、清洗臂和定位、靠镜、当前镜面感知、伸缩控制。';
  }
  note.dataset.blocked=String(find && !missionPreview.count);
}
el('missionMode').onchange=el('washedLanes').onchange=()=>{
  if(config || loading || preparing || !pendingScene || el('missionMode').disabled)return;
  const washed=Array.from(el('washedLanes').querySelectorAll('input:checked'),input=>input.value);
  const order=missionConfig({...sceneMissions.get(pendingSource),mode:el('missionMode').value,washed},pendingScene);
  sceneMissions.set(pendingSource,order);
  syncSceneUrl(pendingSource);
  updateSetup();
};
function configureOptions(recipe,scene=pendingScene) {
  if(recipe!==undefined && (!Array.isArray(recipe)||recipe.some(id=>!INTERACTIONS.some(option=>option.id===id)))) {
    throw Error('场景含有无法识别的交互模块，请核对 interactions 配置。');
  }
  const available=scene?.road?.previewOnly?
    INTERACTIONS.filter(option=>['navigation','bow','ground'].includes(option.id)):INTERACTIONS;
  const selected=new Set(recipe??available.filter(option=>option.id!=='service').map(option=>option.id));
  el('interactionOptions').replaceChildren();
  for(const option of available) {
    const input=document.createElement('input');
    input.type='checkbox';input.value=option.id;input.checked=selected.has(option.id);
    input.onchange=()=>{
      if(config){input.checked=selectedIds.includes(option.id);return;}
      if(loading) return;
      if(pendingScene) sceneRecipes.set(recipeKey(pendingSource),picks());
      updateSetup();
    };
    el('interactionOptions').append(models.option(option,input));
  }
}
// Always derive the departure snapshot from the original scene. Changing the
// facing reimports it, and switching back to the exercise restores its stocks.
const hasDepartureChoice=()=>!publicDemo && pendingSource==='delingha-multi' && !!pendingScene;
const designScene=source=>!publicDemo && (source==='delingha-50mw' || source==='delingha-multi');
const designAvailable=()=>designScene(pendingSource) && !!pendingScene;
function sceneForLoad(){
  const scene=hasDepartureChoice()?departureScene(pendingScene,departureMode):pendingScene;
  return designAvailable()?withWashDesign(scene,strokeMode):scene;
}
function showStrokeChoice() {
  el('strokeRow').hidden=!designAvailable();
  if(!designAvailable())return;
  const {vehicle:v,road}=sceneForLoad();
  const arm=v.arm,width=v.transportWidth;
  const dimensions='全缩销距 '+arm.pinLength.toFixed(2)+' m · 全伸 '+(arm.pinLength+arm.strokeM).toFixed(2)+
    ' m · 外宽 '+width.toFixed(2)+' m · 道宽 '+road.width.toFixed(2)+' m · 居中单侧余量 '+Math.round((road.width-width)*500)+' mm';
  const note={
    standard:'沿用原车模型，超出作业范围的镜面单独记录。',
    long:'只加长行程，保留原伺服响应。可切换「连续换镜」比较换镜时间。',
    tuned:'调整小臂位置和阻尼增益，保持原推力和速度限制。',
    compact:'在伺服调优基础上，双弓与探头每侧内移 30 mm。',
    efficient:'缩短全缩销距 100 mm 并调优伺服。换镜时小臂全缩，净空足够才保持大臂展开。'
  }[strokeMode];
  el('strokeNote').textContent=dimensions+'。'+note+(strokeMode==='standard'?'':' 仅供仿真，待实车校核。');
}
el('strokeMode').onchange=()=>{
  if(config || preparing || loading)return;
  strokeMode=el('strokeMode').value;
  sceneDesigns.set(pendingSource,strokeMode);
  showStrokeChoice();syncSceneUrl(pendingSource);updateSetup();
};
function departureStock({vehicle,service}) {
  const water=service.initialWaterL??vehicle.tank.capacityL;
  const energy=service.initialEnergyKWh??vehicle.battery.capacityKWh*vehicle.battery.initialSoc;
  return fmt.format(water)+' L · '+fmt.format(energy)+' kWh';
}
el('departureMode').onchange=event=>{
  if(!event.target.disabled && hasDepartureChoice())departureMode=event.target.value;
  updateSetup();
};
function selectedLighting() {
  const period=scenePeriods.get(pendingSource)??pendingScene?.lighting?.period;
  return resolveLighting({...pendingScene?.lighting,period});
}
function lightingNote({dayLossDb,lampKW}) {
  return '示例参数 · 白昼背景光噪声折算为 '+dayLossDb+' dB 的激光回波损失。夜间作业灯功率 '+lampKW+' kW，启用水电消耗后计入用电。';
}
el('period').onchange=event=>{
  if(!config && !loading && !preparing && pendingScene && ['day','night'].includes(event.target.value)) {
    scenePeriods.set(pendingSource,event.target.value);
    syncSceneUrl(pendingSource);
  }
  updateSetup();
};
function updateSetup() {
  const locked=!!config || loading;
  el('setupControls').hidden=!!config;
  for(const input of el('setupControls').querySelectorAll('input,select')) input.disabled=locked;
  const empty=!sceneList.options.length;
  sceneList.hidden=empty;
  el('vehicleSetup').hidden=empty;
  el('emptyScenes').hidden=!empty;
  el('deleteScene').disabled=locked || preparing || empty;
  el('restoreScenes').hidden=!removed.size;
  el('restoreScenes').disabled=locked || preparing;
  el('restoreScenes').textContent='恢复内置场景（'+removed.size+'）';
  el('strokeMode').disabled=locked || preparing || !designAvailable();
  el('mirrorFacing').disabled=locked || preparing || !facingDoc;
  const lighting=config?.lighting??selectedLighting();
  el('period').disabled=locked || preparing || !pendingScene;
  el('period').value=lighting.period;
  el('periodNote').textContent=lightingNote(lighting);
  models.setDisabled(locked||preparing||!pendingScene);
  feedback.setDisabled(locked||preparing||!pendingScene);
  const ids=picks();
  updateMission(ids,locked||preparing);
  el('loadVehicle').disabled=locked || !wasm || preparing || !pendingScene || missionPreview?.count===0;
  const departure=el('departureMode');
  el('departureRow').hidden=!hasDepartureChoice();
  departure.disabled=locked || preparing || !hasDepartureChoice() || !ids.includes('service');
  departure.value=departureMode;
  if(hasDepartureChoice()) {
    el('departureNote').textContent=!ids.includes('service')?'勾选「水电消耗与返站补给」后可选出车工况。':
      departureStock(sceneForLoad())+' · '+(departureMode==='exercise'?'以低余量出发，演练换环前返站补给。':
        '整道水电充足时，沿主干道直接转入下一环。');
  }
  const missing=INTERACTIONS.filter(s=>ids.includes(s.id)).flatMap(spec=>
    (spec.requires??[]).filter(req=>!ids.includes(req)).map(req=>spec.label+'需要'+INTERACTIONS.find(s=>s.id===req).label));
  el('setupSummary').textContent=ids.length+' / '+el('interactionOptions').childElementCount+' 项';
  el('setupNote').textContent=!wasm?'正在读取仿真内核…':loading?'正在加载车辆…':preparing?'正在准备场景…':!pendingScene?'请选择可用的场景。':
    missionPreview?.count===0?missionPreview.reason:missing.length?'缺少输入的控制器将等待。'+missing.join('；'):
    ids.length?'加载后锁定勾选项，待命时可通过卡片的「⋮」切换模型。':'本场景将仅展示几何模型。';
}
// Sampling latency can delay the first packet. Keep the clock running until
// a real fault is reported, including during accelerated playback.
const sensorFault=s=>s?.rtk?.usable===false ||
  (s?.sensors?.usable===false && s.sensors.reason!=='等待传感器首帧');
function updateTrialPanel() {
  const s=trialState,service=s?.service;
  const onDetour=service && service.phase!=='work';
  const moving=service?.phase==='outbound'||service?.phase==='returning';
  const run=el('trialRun'),resume=el('trialResume'),stopped=!!trial && !trialTimer;
  const transferFocus=document.activeElement===(stopped?run:resume);
  run.closest('.trial-actions').hidden=!selectedIds.length;
  run.hidden=stopped;
  resume.hidden=!stopped;
  const lane=s?.mission??missionPreview;
  const nextLane=s?.continuation==='lane'?(s.nextLane??trial.mission?.find(s.meters)):null;
  const resumeText=nextLane?'继续推演 · '+nextLane.label:'继续推演';
  if(resume.textContent!==resumeText)resume.textContent=resumeText;
  run.disabled=!config || !selectedIds.length || !!dockState || stopped;
  resume.disabled=!stopped || !!dockState;
  if(transferFocus)(stopped?resume:run).focus({preventScroll:true});
  const tasks=lane?null:trial?.scene.mirrors??config.mirrors.filter(m=>!config.road.continueAtM || m.stationM<config.road.continueAtM);
  const finished=s?.completedIds??[];
  const completed=lane?finished.filter(id=>lane.ids?.includes(id)):finished;
  const preview=config?.road?.previewOnly;
  const multi=config?.road?.finishAtExit;
  const section=config?.road?.workSections?.findLast(part=>part.fromM<=(s?.meters??0));
  el('trialTitle').textContent=preview?'规划线几何回放':onDetour?'补给调度':multi?
    (section?.ringId?'第 '+section.ringId+' 环':'主干道转场'):'镜间清洗推演';
  const progress=el('routeProgress');
  progress.hidden=!multi && !lane;
  if(lane) {
    let summary='目标 '+lane.label+' · '+lane.count+' 面';
    if(designAvailable() && strokeMode!=='standard')summary+=' · '+designs[strokeMode].label+' '+config.vehicle.arm.strokeM.toFixed(2)+' m';
    if(lane.remainingM>0)summary+=' · 距入口 '+lane.remainingM.toFixed(1)+' m';
    if(nextLane)summary+=' → 下一条 '+nextLane.label;
    else if(!s && lane.following)summary+=' → 可接续 '+lane.following;
    if(service)summary+=' · 补给 '+service.completedStops+' 次';
    if(onDetour && service.resumeLabel)summary+=' · 接续 '+service.resumeLabel;
    if(summary!==progress.textContent)progress.textContent=summary;
  } else if(multi) {
    const done=new Set(s?.completedIds);
    const parts=config.road.workSections.filter(p=>p.kind==='wash').map(p=>{
      const mirrors=tasks.filter(m=>m.workSection===p.id);
      if(!mirrors.length)return null;
      return '第 '+p.ringId+' 环 '+mirrors.filter(m=>done.has(m.id)).length+'/'+mirrors.length;
    }).filter(Boolean);
    let summary=parts.join('　→　')+(service?'　·　补给 '+service.completedStops+' 次':'');
    if(onDetour)summary+=service.resumeLabel?'　·　接续 '+service.resumeLabel:'　·　镜道接续点 '+s.meters.toFixed(1)+' m';
    if(s?.continuation==='extend' && config.mirrors.length>tasks.length)summary+='　·　点击「继续推演」沿当前环道接续清洗 '+(config.mirrors.length-tasks.length)+' 面';
    if(summary!==progress.textContent)progress.textContent=summary;
  }
  run.classList.toggle('playing',!!trialTimer);
  run.textContent=trialTimer?'暂停推演':preview?'运行几何回放':'运行镜道推演';
  el('trialReset').disabled=!s;
  const seek=el('trialSeek');
  seek.hidden=!canWash(config,selectedIds);
  seek.disabled=!!dockState || !!s?.done || service?.phase==='blocked' || !!service?.canConfirm || sensorFault(s);
  seek.textContent=seeking?'取消快进':'快进到擦镜位';
  el('trialRate').disabled=seeking;
  const stage=moving && service.legLabel?service.legLabel:s?.phase;
  el('trialPhase').dataset.servicePhase=service?.phase??'';
  const blocked=service?.phase==='blocked';
  const phase=dockState?'维护舱对接中':s?(seeking?'快进 · '+stage:trialTimer||s.done||blocked?stage:
    s.atWashEntry?'已到擦镜位 · 已暂停':'已暂停 · '+stage):
    selectedIds.length?'待命 · '+selectedIds.length+' 项控制':'几何展示';
  if(el('trialPhase').textContent!==phase) el('trialPhase').textContent=phase;
  const pass=el('passProgress');
  pass.hidden=!(nextLane || s?.pass>1 || s?.continuation==='repeat');
  const replay=nextLane?'点击「继续推演」前往'+nextLane.label+'，保留本趟水电和记录。':
    s?.continuation==='repeat'?'点击「继续推演」从场景起点循环复演，保留余量和历史。':
    s?.pass>1?'循环复演第 '+s.pass+' 趟'+(selectedIds.includes('telescope')?' · 累计清洗 '+s.totalWashes+' 面次':''):'';
  if(pass.textContent!==replay)pass.textContent=replay;
  el('trialLive').hidden=!s;
  el('trialCompleted').parentElement.hidden=!selectedIds.includes('telescope');
  el('trialArea').hidden=!selectedIds.includes('telescope');
  el('trialCompleted').textContent=completed.length+' / '+(lane?lane.count:tasks.length)+' 面';
  el('trialCompleted').title=completed.join('、');
  el('trialTime').textContent=(s?.elapsedS??0).toFixed(1)+' s';
  el('trialArea').textContent=((s?.coverage??0)*100).toFixed(1)+'% · 累计 '+(s?.totalAreaM2??0).toFixed(2)+' m²';
  const efficiency=el('trialEfficiency'),speed=el('trialSpeed'),reading=s?.sensors;
  const transfers=el('trialTransfers');
  transfers.parentElement.hidden=!selectedIds.includes('telescope') || !selectedIds.includes('nextMirror');
  transfers.textContent=(s?.transferCount??0)+' 次';
  efficiency.parentElement.hidden=!selectedIds.includes('telescope');
  efficiency.textContent=!s?.elapsedS?'待计时':Number.isFinite(s.totalAreaM2)?
    (s.totalAreaM2*3600/s.elapsedS).toFixed(1)+' m²/h':'无数据';
  speed.parentElement.hidden=!selectedIds.includes('navigation') && !selectedIds.includes('nextMirror');
  speed.textContent=!s?.elapsedS||reading?.reason==='等待传感器首帧'?'待采样':
    reading?.usable && Number.isFinite(reading.speedMps)?(reading.speedMps*3.6).toFixed(1)+' km/h':'无信号';
  const waiting=s?.waiting?.join(' · ') || (s?.sensors?.usable===false && s.sensors.reason) ||
    (blocked && service.reason) || resumeNotice || lane?.reason || '';
  const notice=el('trialWaiting');
  if(notice.textContent!==waiting)notice.textContent=waiting;
  notice.hidden=!waiting;
  const missed=el('missedMirrors');
  const rows=s?.done && selectedIds.includes('telescope')?s.missed:[];
  if(rows?.length && missed.hidden) {
    missed.querySelector('summary').textContent='本趟未洗 '+rows.length+' 面 · 查看原因';
    missed.querySelector('ul').replaceChildren(...rows.map(row=>{
      const item=document.createElement('li');
      const index=config.mirrors.findIndex(m=>m.id===row.id);
      item.textContent='第 '+(index+1)+' 面 · '+row.reason+' · 已刷 '+(100*row.coverage).toFixed(1)+'%';
      item.title=row.id;
      return item;
    }));
  }
  missed.hidden=!rows?.length;
  if(missed.hidden)missed.open=false;
  const awaiting=service?.canConfirm===true, charging=service?.phase==='charging', filling=service?.phase==='filling';
  el('serviceActions').hidden=!moving && !awaiting && !charging && !filling;
  el('serviceConfirm').hidden=!awaiting;
  el('serviceConfirm').textContent=service?.kind==='water'?'人工确认注水':'人工接电';
  el('serviceAdvance').hidden=!charging && !filling;
  el('serviceAdvance').textContent=filling?'注水 60 仿真秒':'充电 10 仿真分钟';
  el('serviceDisconnect').hidden=!service?.canDisconnect;
  const prompt=el('servicePrompt');
  if(moving) {
    const station=service.stationLabel??'补给位';
    const journey=service.phase==='returning'?'从'+station+(service.resumeLabel?'直达'+service.resumeLabel:'返回镜道接续点'):'前往'+station;
    prompt.setAttribute('aria-live','off');
    prompt.textContent=journey+(Number.isFinite(service.remainingM)?' · 剩余 '+service.remainingM.toFixed(1)+' m':'');
  } else {
    prompt.removeAttribute('aria-live');
    prompt.textContent=awaiting || charging || filling ?
      (service.stationLabel??'补给位')+' · '+(charging?'正在充电':filling?'正在注水 · '+service.waterL.toFixed(0)+' L':service.kind==='water'?'注水管已插入，等待开阀':'已对位停稳，等待接电'):'';
  }
  updateSignals();
  cards.update({config,state:s,running:!!trialTimer,docking:!!dockState,pose:dockState?.pose??s?.pose??startPose,arm:view?.armGeometry});
}
function updateDockPanel() {
  const s=dockState??dock?.snapshot(), phase=dockState?.phase??'idle';
  el('dockPhase').dataset.phase=phase;
  el('dockPhase').textContent=dock?phases[phase]:'未配置';
  el('dockConnect').hidden=phase!=='awaiting-connection';
  el('dockEnergy').textContent=dock?'电池 '+(100*s.soc).toFixed(1)+'% · '+s.storedKWh.toFixed(1)+' / '+config.vehicle.battery.capacityKWh+' kWh':'当前场景未配置充电对接。';
  el('dockStart').disabled=!dock || !!trialState;
  el('dockStart').hidden=!!dockState;el('dockLive').hidden=!dockState;
  el('dockExit').hidden=!dockState;el('dockCamera').hidden=!dockState;el('dockBoost').hidden=phase!=='charging';
  el('dockExit').textContent=s?.plugged?'断电撤枪并退出':'退出试验';
  if(!dockState) return;
  el('dockError').textContent=(s.positionErrorM*1000).toFixed(0)+' mm';
  el('dockAngle').textContent=(s.headingErrorRad*180/Math.PI).toFixed(1)+'°';
  el('dockPower').textContent=s.powerKW.toFixed(1)+' kW';
  el('dockAdded').textContent=s.deliveredKWh.toFixed(2)+' kWh';
}
function stopTrialClock() {
  clearInterval(trialTimer);trialTimer=null;
  if(seeking)trialCarry=0;
  seeking=false;
}
function refreshTrial() {
  if(trialState.done || sensorFault(trialState) || trialState.service?.phase==='blocked') {
    stopTrialClock();
    trialCarry=0;
  }
  seekFrameS=trialState.elapsedS;
  measure();updateTrialPanel();
}
function nearServiceStop(state) {
  // Include the departing bay when a truck goes straight from charging to water.
  return state.service.remainingM<=14 || config.service.stations.some(({bay})=>
    Math.hypot(state.pose.x-bay.x,state.pose.y-bay.y)<=14);
}
function tickTrial() {
  if(!trial || !trialState) return;
  const now=performance.now();
  // Accelerate long resource transfers but keep each manoeuvre observable.
  // The controller integration interval stays fixed even at high playback rates.
  const adaptive=el('trialRate').value==='tour';
  const phase=trialState.service?.phase??'work',leg=trialState.service?.legLabel;
  const moving=phase==='outbound' || phase==='returning';
  const rate=!adaptive?Number(el('trialRate').value):['charging','filling'].includes(phase)?300:
    ['centering','inserting','lifting','parking','align'].includes(phase)?1:
    moving?(nearServiceStop(trialState)?3:60):8;
  // Seek runs the same control steps as playback. Bound the work per UI
  // tick so the user can still cancel, including during long filling stops.
  if(seeking)trialCarry=120;
  else trialCarry+=Math.min(.35,(now-trialClock)/1000)*rate;
  trialClock=now;
  let changed=false;
  while(trialCarry>=.1 && !trialState.done) {
    const {x,y}=trialState.pose;
    const neighbours=trial.needsNearbyMirrors?engine.near(x,y).values():[];
    const wasAtEntry=trialState.atWashEntry,pass=trialState.pass;
    trialState=trial.step(.1,neighbours);
    trialCarry-=.1;changed=true;
    if(sensorFault(trialState) || trialState.service?.phase==='blocked')break;
    if(seeking) {
      const s=trialState;
      if((s.atWashEntry && !wasAtEntry) || s.pass!==pass || s.bowHit || s.waiting.some(reason=>reason!=='等待传感器首帧') ||
         s.phase==='等待重新感知目标镜' || s.phase==='刷面覆盖不足') {
        stopTrialClock();
        break;
      }
      // Manual connections and disconnections still require the operator.
      if(s.service?.canConfirm || s.service?.canDisconnect && !s.service.autoConfirm) {
        seeking=false;trialCarry=0;break;
      }
      if(performance.now()-now>=45)break;
      continue;
    }
    if(adaptive && ((trialState.service?.phase??'work')!==phase || trialState.service?.legLabel!==leg ||
        (moving && rate>3 && nearServiceStop(trialState)))) {
      trialCarry=0;break;
    }
  }
  // Avoid rebuilding the WebGL scene for every small seek batch on slower
  // renderers. Keep the live readouts current and force a frame at each stop.
  if(!changed)return;
  if(seeking && !trialState.done && !sensorFault(trialState) && trialState.service?.phase!=='blocked' &&
     (trialState.service?.phase??'work')===phase && trialState.elapsedS-seekFrameS<12)updateTrialPanel();
  else refreshTrial();
}
function startTrialClock() {
  resumeNotice='';
  trialClock=performance.now();
  trialTimer=setInterval(()=>{
    try {tickTrial();}
    catch(error){stopTrialClock();resumeNotice='推演已暂停。'+error.message;updateTrialPanel();}
  },100);
  // A stopped receiver is re-evaluated on the next simulation tick.
  if(sensorFault(trialState))updateTrialPanel();
  else refreshTrial();
  updateDockPanel();
}
function createTrial() {
  const signals=new SignalHistory(config.sensors,selectedIds.includes('nextMirror')?config.models.nextMirror:null,selectedIds);
  trial=new CleaningTrial(config,selectedIds,{pose:startPose,observer:engine.observer,signals});
  trialState=trial.snapshot();
}
el('trialSeek').onclick=()=>{
  if(!config || el('trialSeek').hidden || el('trialSeek').disabled)return;
  if(!trial)createTrial();
  seeking=!seeking;trialCarry=0;trialClock=performance.now();
  if(!trialTimer)startTrialClock();
  else refreshTrial();
};
el('trialRun').onclick=()=>{
  if(!config || !selectedIds.length || dockState)return;
  if(trialTimer){stopTrialClock();refreshTrial();return;}
  if(trial)return;
  createTrial();
  startTrialClock();
};
el('trialResume').onclick=()=>{
  if(!trial || trialTimer || dockState)return;
  // The existing trial owns the coverage grid, resources and the interrupted route.
  try {
    trialState=trial.resume();
    if(trialState.service?.phase==='blocked') {
      resumeNotice='补给通道仍受阻，车辆保持停车。';
      refreshTrial();
      return;
    }
    startTrialClock();
  } catch(error) {
    stopTrialClock();
    resumeNotice='未能继续推演。'+error.message;
    updateTrialPanel();
  }
};
el('stationFocus').onclick=()=>{
  const station=config?.service?.stations.find(s=>tree.selected==='station:'+s.id);
  if(!station)return;
  tree.closeInspector();
  view.focusServiceStation(station);
  fieldMap.focusStation(station.id);
  for(const button of document.querySelectorAll('[data-preset]'))button.setAttribute('aria-pressed','false');
};
el('serviceConfirm').onclick=()=>{
  if(!trialState?.service?.canConfirm || !trial)return;
  trialState=trial.confirmService();
  refreshTrial();
};
el('serviceDisconnect').onclick=()=>{
  if(!trialState?.service?.canDisconnect || !trial)return;
  trialState=trial.disconnectService();
  refreshTrial();
};
el('serviceAdvance').onclick=()=>{
  const mode=trialState?.service?.phase;
  if(!trial || !['charging','filling'].includes(mode))return;
  trialState=trial.advanceService(mode==='charging'?600:60);
  refreshTrial();
};
function clearTrial() {
  stopTrialClock();trial=null;trialState=null;trialCarry=0;resumeNotice='';
  drawnRevision=-1;
  chart?.update({samples:[],model:null,sensors:[]});
}
el('trialReset').onclick=()=>{
  if(!config || !trial || dockState) return;
  clearTrial();measure();updateTrialPanel();updateDockPanel();
};
function tickDock(dt) {
  if(!dockState) return;
  const before=dockState.pose;
  dockState=dock.step(dt);dockView.update(dockState);
  const after=dockState.pose;
  if(before.x!==after.x || before.y!==after.y || before.z!==after.z || before.yaw!==after.yaw) measure();
  else view.scheduleRender();
  updateDockPanel();
  if(['full','fault','disconnected'].includes(dockState.phase)) clearInterval(dockTimer);
}
function startDockClock() {
  clearInterval(dockTimer);dockClock=performance.now();
  dockTimer=setInterval(()=>{
    const now=performance.now(),dt=(now-dockClock)/1000;
    dockClock=now;tickDock(dt*Number(el('dockRate').value));
  },125);
}
el('dockStart').onclick=()=>{
  if(!config || !dock || dockState || trial) return;
  savedPreset=document.querySelector('[data-preset][aria-pressed="true"]')?.dataset.preset??'vehicle';
  dockState=dock.start();
  const nest=config.service?.stations.find(s=>s.kind==='battery');
  dockView=view.stationViews?.get(nest?.id)??new DockView(view.scene,dock.station);
  dockView.update(dockState);measure();setPreset('dock');updateDockPanel();updateTrialPanel();startDockClock();
};
function disconnectDock() {
  clearInterval(dockTimer);dockTimer=null;
  if(dockState) dock.disconnect();
  if(dockView) {
    if(view?.stationViews && [...view.stationViews.values()].includes(dockView))dockView.reset();
    else dockView.dispose();
  }
  dockView=null;dockState=null;
}
el('dockExit').onclick=()=>{
  if(!dockState) return;
  disconnectDock();measure();setPreset(savedPreset);updateDockPanel();updateTrialPanel();
};
el('dockConnect').onclick=()=>{
  if(dockState?.phase!=='awaiting-connection')return;
  dockState=dock.confirmConnection();dockView.update(dockState);view.scheduleRender();updateDockPanel();
};
el('dockBoost').onclick=()=>{if(dockState?.phase==='charging')tickDock(600);};
function releaseScene() {
  showSignals(false);
  chart?.destroy();chart=null;
  clearTrial();disconnectDock();dock=null;selectedVoxel=null;activeIds.clear();
  fieldMap?.dispose();fieldMap=null;
  view?.dispose();view=null;occupancy?.dispose();occupancy=null;
  engine=null;frame=null;config=null;startPose=null;selectedIds=Object.freeze([]);
  tree.reset();cards.reset();el('sensors').replaceChildren();el('events').replaceChildren();
  el('workbench').hidden=true;
  sceneInfo.open=false;
}
async function activate(next,ids) {
  const backend=await createOccupancy(wasm);
  occupancy=backend;
  startPose=routePose(next.route,0);
  engine=new Engine({...next,occupancy:backend});
  const initialFrame=engine.step(startPose,{armMode:'stowed'});
  if(next.vehicle.chargePort && next.vehicle.battery && next.docking!==null) {
    const nest=next.service?.stations.find(s=>s.kind==='battery');
    dock=new DockingTrial(next.vehicle,nest?.bay??startPose,nest?
      {...next.docking,bayPose:{x:0,y:0,z:0,yaw:0}}:next.docking,next.feedback);
  }
  config=next;selectedIds=Object.freeze(ids.slice());
  el('signalsToggle').hidden=!selectedIds.length;
  el('workbench').hidden=false;
  el('setupControls').hidden=true;
  view=new YardView(el('canvas'),config);
  view.setCornerModel(selectedIds.includes('nextMirror')?config.models.nextMirror:null);
  view.onPick=cell=>{
    selectedVoxel=cell?.key??null;
    inspect();
  };
  tree.load(config);
  el('washView').hidden=!config.fieldContext;
  el('fieldLayers').hidden=!config.fieldContext;
  fieldMap=new FieldMap(el('viewport'),config);
  cards.load(INTERACTIONS.filter(spec=>selectedIds.includes(spec.id)));
  el('resolution').value='all';
  for(const id of viewFlags) el(id).checked=el(id).defaultChecked;
  el('tourRate').hidden=!next.road?.finishAtExit;
  el('trialRate').value=next.road?.finishAtExit?'tour':'1';el('dockRate').value='1';
  setSensors();
  const v=config.vehicle,driven=v.wheels.filter(w=>w.driven).length;
  let source=pendingSource==='delingha-multi'?multiSource(config):config.source;
  if(hasDepartureChoice() && ids.includes('service'))
    source+=' · '+el('departureMode').selectedOptions[0].textContent+' · '+departureStock(config);
  if(designAvailable())source+=' · '+designs[strokeMode].label+' · 小臂行程 '+v.arm.strokeM.toFixed(2)+' m · '+el('strokeNote').textContent;
  if(config.road?.previewOnly) {
    const hit=routeObstruction(v,startPose,initialFrame.mirrors);
    source='规划线几何回放 · '+(hit?'按当前镜面模型，起点车身净空不足':'未核验全程净空');
    if(pendingSource==='delingha')source+=' · 清洗请选德令哈 50 MW 镜道';
  } else if(facingDoc) {
    source+=' · '+el('mirrorFacing').selectedOptions[0].textContent;
    const count=backToLane(config);
    if(count)source+=' · '+count+' 面作业镜背向通道';
  }
  el('source').textContent=config.name+' · '+v.wheels.length+'×'+driven+' · '+source;
  el('sceneLabel').textContent=sceneList.selectedOptions[0]?.textContent??config.name;
  const periodName=config.lighting.period==='night'?'夜间':'白昼';
  el('periodLabel').dataset.period=config.lighting.period;
  el('periodLabel').textContent=periodName;
  sceneInfo.querySelector('summary').setAttribute('aria-label',periodName+' · 当前场景与数据来源');
  el('sceneDescription').textContent=el('source').textContent+' · '+periodName+'。'+lightingNote(config.lighting)+
    ' 传感器与反馈 · '+el('feedbackSummary').textContent+'。';
  sceneInfo.open=!!config.road?.previewOnly;
  measure(initialFrame);setPreset(config.fieldContext?'wash':'vehicle');updateTrialPanel();updateDockPanel();
  el('sceneTreeToggle').focus({preventScroll:true});
  notify();
}
el('loadVehicle').onclick=async()=>{
  if(config || loading || !pendingScene || !wasm || preparing || missionPreview?.count===0) return;
  loading=true;updateSetup();
  try {
    const ids=picks();
    await activate({...sceneForLoad(),lighting:selectedLighting(),models:sceneModels.get(pendingSource).selected,
      feedback:feedback.settings,mission:selectedMission(ids)},ids);
  }
  catch(error){releaseScene();notify(error.message);}
  finally {loading=false;updateSetup();}
};
el('exitScene').onclick=()=>{
  if(!config || loading) return;
  const previous=selectedIds;
  ++sequence;releaseScene();notify();
  el('source').textContent=setupIntro;
  el('scene').value=pendingSource;
  configureOptions(previous);updateSetup();
  el('vehicleSetup').open=true;el('loadVehicle').focus();
};
function syncSceneUrl(source) {
  const url=new URL(location.href);
  // A local file cannot be restored from a link. Never leave another scene's
  // identifier in the address bar after switching to an import.
  if(!source || importedFiles.has(source))url.searchParams.delete('scene');
  else if(!publicDemo||source!=='factory'||url.searchParams.has('scene'))url.searchParams.set('scene',source);
  if(source && !importedFiles.has(source) && facingDoc)url.searchParams.set('facing',pendingScene.cleaningPose.facing);
  else url.searchParams.delete('facing');
  if(source && !importedFiles.has(source) && scenePeriods.has(source))url.searchParams.set('period',scenePeriods.get(source));
  else url.searchParams.delete('period');
  if(designScene(source) && strokeMode!=='standard')url.searchParams.set('arm',strokeMode);
  else url.searchParams.delete('arm');
  const order=source && !importedFiles.has(source) && sceneMissions.get(source);
  if(order && (order.mode==='continuous' || order.washed.length || url.searchParams.has('task')))url.searchParams.set('task',order.mode);
  else url.searchParams.delete('task');
  if(order?.mode==='find' && order.washed.length)url.searchParams.set('washed',order.washed.join(','));
  else url.searchParams.delete('washed');
  if(url.href!==location.href)history.replaceState(history.state,'',url);
}
function backToLane(scene) {
  return scene.mirrors.filter(({alignment,azimuth})=>alignment &&
    Math.cos(azimuth-alignment.yaw+(alignment.side==='left'?1:-1)*Math.PI/2)<=0).length;
}
function showFacingChoice() {
  el('facingRow').hidden=!facingDoc;
  if(!facingDoc)return;
  const facing=pendingScene.cleaningPose.facing;
  el('mirrorFacing').value=facing;
  sceneFacings.set(pendingSource,facing);
  const count=backToLane(pendingScene);
  const note=el('facingNote');
  note.dataset.blocked=String(count>0);
  const guidance=facing==='mixed'?'作业镜朝路，周边镜朝塔。':
    facing==='tower'?'反射面按镜心到塔位的水平方向设置。':'镜面沿各自通道排列，未匹配镜道时朝塔。';
  note.textContent=guidance+'仅调整水平方位，保留倾角和逐镜设置。'+
    (count?count+' 面作业镜背向通道，无法从本侧清洗。'+(facing==='tower'?'清洗可选混合模式。':''):'');
}
el('mirrorFacing').onchange=event=>{
  if(!facingDoc || config || loading || preparing) {
    event.target.value=pendingScene?.cleaningPose?.facing??'mixed';
    return;
  }
  try {
    const cleaningPose={...pendingScene.cleaningPose,facing:event.target.value};
    pendingScene=importScene(facingDoc,{cleaningPose});
    showFacingChoice();updateSetup();syncSceneUrl(pendingSource);notify();
  } catch(error) {
    event.target.value=pendingScene.cleaningPose.facing;
    notify(error.message);
  }
};
function multiSource(scene) {
  const stations=scene.service.stations.filter(s=>s.enabled!==false && s.reachable!==false);
  const water=stations.filter(s=>s.kind==='water'),power=stations.filter(s=>s.kind==='battery');
  const planned=water.filter(s=>s.evidence?.includes('候选')).length;
  const {lengthMeters,extraMeters}=scene.provenance.slice;
  const continuation=extraMeters?' · 续段 '+extraMeters.toFixed(1)+' m，两段共 '+(lengthMeters+extraMeters).toFixed(1)+' m':'';
  return scene.source+continuation+' · 规划充电仓 '+power.length+' 处，补水点 '+water.length+' 处'+
    (planned?'，其中新增 '+planned+' 处为仿真候选':'');
}
async function prepareScene(source,file,requestedFacing) {
  if(config || loading) return;
  const seq=++sequence;
  preparing=true;updateSetup();el('vehicleSetup').open=true;notify();
  try {
    let next,doc;
    file??=importedFiles.get(source);
    if(file){
      if(file.size>64*1024*1024) throw Error('场景文件超过 64 MiB，请选择镜场或路段切片。');
      doc=JSON.parse(await file.text());
    } else if(['delingha','delingha-aisle','delingha-50mw','delingha-multi'].includes(source) && !publicDemo){
      notify('正在读取德令哈中控冻结路段…');
      const response=await fetch('./'+source+'.json',{credentials:'same-origin',cache:'no-store'});
      if(response.status===401||response.status===403) throw Error('请先登录厂内工作台，并确认账户具有德令哈中控镜场的访问权限。');
      if(!response.ok) throw Error('德令哈冻结切片暂时无法读取（'+response.status+'）');
      doc=await response.json();
      // The legacy built-in 10 MW slice cannot support the low-stock exercise
      // until a forward exit is documented. Never override an imported file.
      const service=doc.heliohelix?.service;
      if(source==='delingha-aisle' && service && !service.stations?.some(s=>s.exit?.length)) {
        delete service.initialWaterL;
        delete service.initialEnergyKWh;
      }
    } else if(source==='factory-service') {
      next=createDemo('large',undefined,{serviceDemo:true});
    } else if(source==='factory-side-change') {
      next=createDemo('large',[
        {id:'厂内前段',fromM:0,mirrorSide:'right'},
        {id:'厂内后段',fromM:80,mirrorSide:'left'}
      ]);
      next.name='厂内非铺装试验道 · 分段换侧';
    } else next=createDemo(source==='factory-small'?'small':'large');
    if(seq!==sequence || config || loading) return;
    if(!next)next=importScene(doc);
    const adjustable=next.cleaningPose && next.fieldContext?.tower;
    const facing=requestedFacing??sceneFacings.get(source);
    if(adjustable && facing!==next.cleaningPose.facing && ['mixed','tower','road'].includes(facing)) {
      next=importScene(doc,{cleaningPose:{...next.cleaningPose,facing}});
    }
    loadModels(source,next,!!file);
    const restored=sceneRecipes.get(recipeKey(source));
    const withService=['factory-service','delingha-aisle','delingha-multi'].includes(source) ||
      source==='delingha-50mw' && next.service?.stations.length;
    configureMission(source,next,!!file);
    configureOptions(restored??next.interactions??(withService?INTERACTIONS.map(spec=>spec.id):undefined),next);
    feedback.load(source,next.feedback);
    if(file && !importedFiles.has(source)) {
      importedFiles.set(source,file);
      sceneList.add(new Option('导入 · '+file.name,source));
    }
    pendingScene=next;pendingSource=source;el('scene').value=source;
    strokeMode=sceneDesigns.get(source)??'standard';
    el('strokeMode').value=strokeMode;
    showStrokeChoice();
    facingDoc=adjustable?doc:null;
    showFacingChoice();
    if(source==='factory'||source==='factory-small'||source==='factory-side-change') {
      const m=next.mirrors[0],arm=next.vehicle.arm;
      const spacingM=next.mirrors[1].stationM-m.stationM;
      el('mirrorFit').textContent=next.mirrors.length+' 面镜 · 沿线路中心里程每 '+spacingM+' m 一面 · 镜面 '+m.width.toFixed(2)+' × '+m.height.toFixed(2)+' m · 有效刷长 '+arm.brushLength.toFixed(2)+' m · 沿镜面高度上下各余 '+((arm.brushLength-m.height)/2).toFixed(2)+' m（模板配置）。';
      if(source==='factory-side-change') el('mirrorFit').append(' 按行车方向，0 至 80 m 路段在右侧作业，80 m 起在左侧作业。');
    } else if(source==='factory-service') {
      el('mirrorFit').textContent='厂内补给演练 · 10 面镜。整道水电不足时先补给，停稳后人工确认接电或开阀，注水管自动对准并插入罐顶。';
    } else if(next.road?.previewOnly) {
      const label=source==='delingha'?'SOSSIM · DT V'+next.provenance.geometryRevision+' 规划线':next.name;
      el('mirrorFit').textContent=label+'。周边 '+(next.service?.obstacleMirrors?.length??0)+' 面镜仅用于感知与避障。回放不代表实车可通行。';
      if(source==='delingha')el('mirrorFit').append('清洗请选择「德令哈 50 MW 镜道」。');
    } else if(source==='delingha-multi') {
      const {mirrorsInSlice,extraMirrors}=next.provenance.slice;
      const continuation=extraMirrors?'，完成后可点击「继续推演」沿第 59 环再洗 '+extraMirrors+' 面':'';
      el('mirrorFit').textContent=multiSource(next)+'。连续推演首段 '+mirrorsInSlice+' 面作业镜'+continuation+'。启用补给后，入道前核算整道水电（含续洗段），不足时返站。';
    } else if(source==='delingha-aisle'||source==='delingha-50mw') {
      el('mirrorFit').textContent=next.name+' · '+next.mirrors.length+' 面作业镜 · '+next.source;
      if(source==='delingha-50mw')el('mirrorFit').append('。视口按工单顺序编号，无编号的背景镜仅参与感知和避障');
      if(!next.service?.stations.length)el('mirrorFit').append('。本段未配置补给支路及泊位。');
      else if(source==='delingha-aisle' && !next.service.stations.some(s=>s.exit?.length))
        el('mirrorFit').append('。补给站缺少前进出站路线，本段按车辆常规水电库存起步。');
    } else el('mirrorFit').textContent=next.name+' · '+next.source+(next.vehicle.arm?' · 有效刷长 '+next.vehicle.arm.brushLength.toFixed(2)+' m':'');
    syncSceneUrl(source);
    notify();
  } catch(error) {
    if(seq===sequence){el('scene').value=pendingSource;notify(error.message);}
  } finally {
    if(seq===sequence){preparing=false;updateSetup();}
  }
}
function sceneNotice(text='') {
  el('sceneNotice').textContent=text;
  el('sceneNotice').hidden=!text;
}
function saveRemoval(id,deleted) {
  try {
    if(deleted)localStorage.setItem(deletionKey(id),'1');
    else localStorage.removeItem(deletionKey(id));
  } catch {
    sceneNotice('浏览器未能保存列表变更，本次操作仅在当前页面有效。');
  }
}
function selectRemaining(preferred,requestedFacing,requestedPeriod) {
  const available=[...sceneList.options].some(option=>option.value===preferred);
  pendingSource=available?preferred:(sceneList.options[0]?.value??'');
  sceneList.value=pendingSource;
  pendingScene=null;
  facingDoc=null;
  el('facingRow').hidden=true;
  el('mirrorFit').textContent='';
  el('interactionOptions').replaceChildren();
  if(pendingSource && ['day','night'].includes(requestedPeriod))scenePeriods.set(pendingSource,requestedPeriod);
  if(pendingSource)return prepareScene(pendingSource,null,available?requestedFacing:null);
  syncSceneUrl('');
  notify();
  updateSetup();
}
const deleteDialog=el('deleteDialog');
el('deleteScene').onclick=()=>{
  if(config || loading || preparing || !sceneList.value)return;
  deleteDialog.dataset.scene=sceneList.value;
  deleteDialog.returnValue='';
  el('deleteTitle').textContent='删除「'+sceneList.selectedOptions[0].text+'」？';
  el('deleteNote').textContent=importedFiles.has(sceneList.value)?
    '将从当前列表移除。原文件会保留，之后可以重新导入。':
    '仅从此浏览器的试验场景列表删除，可随时恢复。共享场景和镜场数据会保留。';
  deleteDialog.showModal();
};
deleteDialog.onclose=()=>{
  const id=deleteDialog.dataset.scene;
  if(deleteDialog.returnValue!=='delete' || config || loading || preparing || sceneList.value!==id)return;
  sceneNotice();
  const index=sceneList.selectedIndex;
  if(!importedFiles.delete(id)) {
    removed.add(id);
    saveRemoval(id,true);
  }
  sceneList.remove(index);
  sceneFacings.delete(id);
  scenePeriods.delete(id);
  sceneMissions.delete(id);
  feedback.saved.delete(id);
  if(id==='delingha-multi')departureMode='normal';
  sceneModels.delete(id);
  try {
    localStorage.removeItem(modelKey(id));
    localStorage.removeItem(modelKey(id,1));
  } catch {}
  if(![...sceneList.options].some(o=>recipeKey(o.value)===recipeKey(id)))sceneRecipes.delete(recipeKey(id));
  const next=sceneList.options[index]??sceneList.options[index-1];
  syncSceneUrl('');
  selectRemaining(next?.value);
  (next?sceneList:el('restoreScenes')).focus();
};
el('restoreScenes').onclick=()=>{
  if(config || loading || preparing || !removed.size)return;
  sceneNotice();
  for(const id of removed)saveRemoval(id,false);
  removed.clear();
  sceneList.prepend(...builtins);
  if(!pendingSource)selectRemaining(defaultScene);
  else {
    sceneList.value=pendingSource;
    updateSetup();
  }
  sceneList.focus();
};
sceneList.onchange=event=>{
  if(config || loading || !event.target.value){sceneList.value=pendingSource;return;}
  sceneNotice();
  prepareScene(event.target.value);
};
el('file').onchange=event=>{
  const file=event.target.files[0];event.target.value='';
  if(!file || config || loading)return;
  sceneNotice();
  let id='import';
  for(let i=2;importedFiles.has(id);i++)id='import-'+i;
  prepareScene(id,file);
};
document.addEventListener('visibilitychange',()=>{
  if(document.hidden){stopTrialClock();if(trialState)refreshTrial();else if(config)updateTrialPanel();clearInterval(dockTimer);}
  else if(dockState && !['full','fault','disconnected'].includes(dockState.phase)) startDockClock();
});
for(const id of [...viewFlags,'resolution']) el(id).onchange=draw;
for(const button of document.querySelectorAll('[data-preset]')) button.onclick=()=>setPreset(button.dataset.preset);
const params=new URLSearchParams(location.search),requested=params.get('scene');
const sceneDesigns=new Map();
let strokeMode='standard';
if(designScene(requested) && Object.hasOwn(designs,params.get('arm')))sceneDesigns.set(requested,params.get('arm'));
try {
  for(const option of builtins)if(localStorage.getItem(deletionKey(option.value))==='1') {
    removed.add(option.value);
    option.remove();
  }
} catch {} // Some embedded browsers disable local storage.
if(removed.has(requested))sceneNotice('链接中的场景已从此浏览器删除。可点击「恢复内置场景」找回。');
await selectRemaining(requested??defaultScene,params.get('facing'),params.get('period'));
try {
  const response=await fetch('./vendor/octomap.wasm');
  if(!response.ok) throw Error('三维内核加载失败（'+response.status+'）');
  wasm=await response.arrayBuffer();updateSetup();
} catch(error){notify(error.message);}
