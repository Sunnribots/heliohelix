const metres = (n,digits=2) => Number.isFinite(n) ? n.toFixed(digits)+' m' : '—';
const mm = n => Number.isFinite(n) ? (1000*n).toFixed(0)+' mm' : '—';
const degrees = n => Number.isFinite(n) ? (n*180/Math.PI).toFixed(1)+'°' : '—';
const percent = n => Number.isFinite(n) ? (100*n).toFixed(0)+'%' : '—';
const cameraModes={off:'关闭',assist:'辅助校正',required:'必须匹配'};
const speed=n=>Number.isFinite(n)?n.toFixed(2)+' m/s':'—';
const force=n=>Number.isFinite(n)?n.toFixed(1)+' N':'—';
const position=p=>Number.isFinite(p?.x)&&Number.isFinite(p?.y)?[p.x,p.y].map(n=>n.toFixed(2)).join(', ')+' m':'—';
const modes = {stowed:'上举收纳','left-low':'左侧下带','left-high':'左侧上带','right-low':'右侧下带','right-high':'右侧上带'};
const transferStages = {withdraw:'停车缩回小臂',travel:'持臂移车',align:'停车对准下一镜',approach:'调姿后持臂靠镜'};

function jointHold({state,arm}) {
  const t=state?.transfer;
  if(!t || t.stage==='align') return '—';
  if(![t.heldBoomPitchRad,t.heldBoomYawRad,arm?.pitch,arm?.yaw].every(Number.isFinite)) return '待测';
  const yawError=Math.atan2(Math.sin(arm.yaw-t.heldBoomYawRad),Math.cos(arm.yaw-t.heldBoomYawRad));
  return Math.abs(arm.pitch-t.heldBoomPitchRad)<1e-6 && Math.abs(yawError)<1e-6 ? '俯仰、回转保持' : '关节角偏离';
}

const quantity=(value,capacity,unit)=>Number.isFinite(value)&&Number.isFinite(capacity)?value.toFixed(1)+' / '+capacity.toFixed(1)+' '+unit:'—';

// Only display radar tracks, never the simulator's actor positions. Keep
// range and speed tied to the same track when several targets are present.
function nearestTrack(traffic,kind) {
  let nearest=null;
  for(const track of traffic?.detections??[]) {
    if(track.kind===kind && Number.isFinite(track.rangeM) && (!nearest || track.rangeM<nearest.rangeM))nearest=track;
  }
  return nearest;
}
function trafficDecision({state}) {
  const t=state?.traffic;
  if(!t)return '等待采样';
  if(t.hold)return t.reason||({worker:'人员入区，停车',manual:'会车停车让行',fault:'雷达异常，停车'})[t.hold];
  if(t.passing)return '减速错车';
  return t.workerStops || t.manualStops?'已解除停车限制':'正常放行';
}
const trafficFields=kind=>[
  ['trafficDecision','通行决策',trafficDecision],
  ['trackCount','雷达目标',({state})=>{
    const tracks=state?.traffic?.detections;
    return tracks?tracks.filter(t=>t.kind===kind).length+(kind==='worker'?' 人':' 辆'):'—';
  }],
  ['nearestTrack','最近目标',({state})=>nearestTrack(state?.traffic,kind)?.id??'—'],
  ['trackRange','目标距离',({state})=>metres(nearestTrack(state?.traffic,kind)?.rangeM)],
  ['trackSpeed','目标速度',({state})=>speed(nearestTrack(state?.traffic,kind)?.speedMps)],
  ['ownSpeed','本车测速',({state})=>speed(state?.sensors?.speedMps)]
];
const trafficDelay=['trafficDelay','人车避让总时长',({state})=>(state?.traffic?.delayS??0).toFixed(1)+' s'];
const exchange=({state,swap})=>swap??state?.service?.swap;
const storage=c=>exchange(c)?.storage??c.state?.service?.storage;
const swapScene=({config})=>!!config.service?.swap;
const activeSwap=c=>swapScene(c) && !!exchange(c);
const metric=(n,unit)=>Number.isFinite(n)?n.toFixed(1)+' '+unit:'—';
function supportFeedback(s) {
  const robots=s?.feedback?.robots;
  if(!robots)return '—';
  if(!s.active)return '归位 '+robots.filter(r=>r.parked).length+' / '+robots.length;
  const pair=robots.filter(r=>r.id===s.active);
  return s.active+' 组到位 '+pair.filter(r=>r.seated).length+' / 承托 '+pair.filter(r=>r.supported).length;
}
const swapFields=[
  ['swapPhase','换电阶段',c=>exchange(c)?.fault || exchange(c)?.label || '待命',swapScene],
  ['swapFeedback','泊位反馈',c=>{
    const f=exchange(c).feedback;
    return f?'第 '+f.seq+' 帧 · '+(f.aligned?'已对准':'未对准'):exchange(c).fault?'反馈无效':'等待采样';
  },activeSwap],
  ['swapSupport','双侧叉车反馈',c=>supportFeedback(exchange(c)),activeSwap],
  ['swapError','叉位纵差 / 高差',c=>mm(exchange(c).xErrorM)+' / '+mm(exchange(c).heightErrorM),activeSwap],
  ['swapLock','紧固反馈',c=>{
    const s=exchange(c),f=s.feedback;
    if(!f)return '—';
    if(f.robots.every(r=>r.locked))return '双侧锁止';
    if(f.robots.every(r=>r.released))return '双侧松开';
    return '紧固度 '+percent(f.fastener);
  },activeSwap],
  ['swapPacks','车载电池',c=>({old:'旧包在车',new:'新包在车'})[exchange(c).onVehicle]??'已卸下',activeSwap],
  ['storageStock','满电 / 总库存',c=>{
    const s=storage(c);
    return s?s.readySets+' / '+s.sets+' 套':'待采样';
  },swapScene],
  ['storageEnergy','站内储能',c=>quantity(storage(c)?.storedKWh,storage(c)?.capacityKWh,'kWh'),swapScene],
  ['storagePower','分配功率 / 取电',c=>metric(storage(c)?.availableKW,'kW')+' / '+metric(storage(c)?.inputKW,'kW'),swapScene],
  ['storageReceived','累计取电',c=>metric(storage(c)?.receivedKWh,'kWh'),swapScene],
  ['storageSource','配电来源',c=>{
    const supply=storage(c)??c.config.service.swap.storage;
    return supply?.source??'—';
  },swapScene],
  ['storageCharge','累计回充 / 损耗',c=>metric(storage(c)?.chargedKWh,'kWh')+' / '+metric(storage(c)?.lossKWh,'kWh'),swapScene],
  ['storageReturn','收回旧包余电',c=>metric(storage(c)?.returnedKWh,'kWh'),swapScene],
  ['swapCount','已换电',c=>(storage(c)?.swaps??0)+' 次',swapScene]
];
const definitions = {
  pedestrian: [
    ...trafficFields('worker'),
    ['guardLength','警戒区前 / 后',({state})=>{
      const z=state?.traffic?.zone;
      return z?metres(z.frontM)+' / '+metres(z.rearM):'—';
    }],
    ['guardWidth','警戒区左 / 右',({state})=>{
      const z=state?.traffic?.zone;
      return z?metres(z.leftM)+' / '+metres(z.rightM):'—';
    }],
    ['workerStops','人员触发停车',({state})=>(state?.traffic?.workerStops??0)+' 次'],
    trafficDelay
  ],
  meeting: [
    ...trafficFields('manual'),
    ['passingRoom','错车空间',({state})=>{
      const t=state?.traffic;
      return t?.wide==null?'—':t.wide?'可并行':'仅容单车';
    }],
    ['passingSpeed','会车限速',({state})=>speed(state?.traffic?.speedLimitMps)],
    ['manualStops','会车触发停车',({state})=>(state?.traffic?.manualStops??0)+' 次'],
    trafficDelay
  ],
  service: [
    ['meterEnergy','电量读数',({state,config})=>quantity(state?.service?.measuredEnergyKWh,config.vehicle.battery?.capacityKWh,'kWh')],
    ['meterWater','液位读数',({state,config})=>quantity(state?.service?.measuredWaterL,config.vehicle.tank?.capacityL,'L')],
    ['trackingError','补给循迹误差',({state})=>errorMm(state?.service?.trackingErrorM)],
    ['battery','电量真值',c=>{
      const {state,config}=c,b=config.vehicle.battery,s=exchange(c);
      if(s?.onVehicle===null)return '已卸包';
      if(s?.onVehicle==='new' && s.newKWh==null)return '等待复核';
      return quantity(s?.newKWh??s?.oldKWh??state?.service?.energyKWh??config.service?.initialEnergyKWh??b?.initialSoc*b?.capacityKWh,b?.capacityKWh,'kWh');
    }],
    ['water','余水真值',({state,config})=>quantity(state?.service?.waterL??config.service?.initialWaterL??config.vehicle.tank?.capacityL,config.vehicle.tank?.capacityL,'L')],
    ...swapFields,
    ['lane','核算镜道',({state})=>{
      const b=state?.service?.budget;
      return b?b.label+' · '+b.mirrors+' 面':'待起步';
    }],
    ['estimate','预计消耗',({state})=>{
      const b=state?.service?.budget;
      return b?b.waterL.toFixed(1)+' L / '+b.energyKWh.toFixed(2)+' kWh':'—';
    }],
    ['required','入道最低水电',({state})=>{
      const b=state?.service?.budget;
      return b?b.requiredWaterL.toFixed(1)+' L / '+b.requiredEnergyKWh.toFixed(2)+' kWh':'—';
    }],
    ['admission','入道决策',({state,config})=>{
      const s=state?.service;
      return !s?.budget?'—':s.phase==='blocked'?'停车等待':s.budget.admitted?'已放行':
        s.phase==='returning'?'返程后复核':s.kind==='battery'?(config.service?.swap?'先换电':'先充电'):s.kind==='water'?'先补水':'待核算';
    }],
    ['destination','补给位',({state,swap,config})=>{
      const name=state?.service?.stationLabel??(swap && config.service?.stations.find(s=>s.id===swap.stationId)?.label);
      return config.service?.swap?name?.replace(/充电(车巢|仓|站|位)?/g,'换电站')??'—':name??'—';
    }],
    ['servicePhase','补给状态',({state,swap})=>swap?.label??state?.service?.label??'待命'],
    ['serviceLeg','补给路段',({state})=>state?.service?.legLabel||'—'],
    ['rejoin','补给后接续',({state})=>state?.service?.resumeLabel??(state?.service?.stationId?'返回原接续点':'—')],
    ['odometer','累计行驶',({state})=>metres(state?.service?.odometerM??0,1)],
    ['distance','剩余路程',({state})=>metres(state?.service?.remainingM,1)],
    ['nozzle','横移 / 下探',({state})=>{
      const service=state?.service;
      return service?.kind==='water'?percent(service.nozzleAlignment)+' / '+percent(service.nozzleProgress):'—';
    }],
    ['waterFlow','注水流量',({state})=>(state?.service?.fillLPerS??0).toFixed(1)+' L/s'],
    ['waterAdded','累计补水',({state})=>(state?.service?.waterAddedL??0).toFixed(1)+' L'],
    ['completedStops','已补给',({state})=>(state?.service?.completedStops??0)+' 次']
  ],
  navigation: [
    ['section','当前路段',({state,config})=>{
      if(state?.service?.phase && state.service.phase!=='work')return state.service.legLabel || state.service.label || '补给中';
      const section=config.road?.workSections?.find(s=>s.id===state?.workSection);
      return section?.kind==='transit'?'换道通行':section?.ringId!=null?'第 '+section.ringId+' 环':section?.id??'—';
    }],
    ['meters','作业里程',({state})=>metres(state?.meters??0,1)],
    ['fusion','融合状态',({state})=>{
      const s=state?.sensors;
      return !s?'等待采样':s.reason||(s.usable?'有效':'无效');
    }],
    ['fix','融合坐标',({state})=>position(state?.sensors?.pose)],
    ['fusionYaw','融合航向',({state})=>degrees(state?.sensors?.pose?.yaw)],
    ['imuYaw','IMU 航向',({state})=>degrees(state?.sensors?.imuYawRad)],
    ['wheelOdometer','轮速里程',({state})=>metres(state?.sensors?.odometerM)],
    ['vehicleSpeed','测得车速',({state})=>speed(state?.sensors?.speedMps)],
    ['sensorAge','数据龄期',({state})=>Number.isFinite(state?.sensors?.ageMs)?Math.round(state.sensors.ageMs)+' ms':'—'],
    ['heading','航向真值',({pose})=>degrees(pose.yaw)],
    ['steering','前轮等效转角',({state})=>degrees(state?.steering?.frontRad??0)],
    ['position','坐标真值',({pose})=>[pose.x,pose.y].map(n=>n.toFixed(1)).join(', ')+' m']
  ],
  nextMirror: [
    ['target','目标镜面',({state})=>state?.targetId??'—'],
    ['approachPct','车身近靠比例',({config})=>config.models.nextMirror.approachPct+'%'],
    ['entryStandoff','入刷目标横距',({state})=>metres(state?.entryStandoffM,3)],
    ['measuredStandoff','车心横距反馈',({state})=>metres(state?.measuredStandoffM,3)],
    ['estimated','控制器判完',({state})=>(state?.estimatedIds?.length??0)+' 面'],
    ['completed','实刷完整覆盖',({state})=>(state?.completedIds.length??0)+' 面']
  ],
  bow: [
    ['contact','双弓触碰',({state})=>state?.bowHit??(state?'未触发':'—')]
  ],
  currentMirror: [
    ['observed','观测镜号',({state})=>state?.observedId??'—'],
    ['workSensor','测距来源',({state,config})=>config.sensors.find(s=>s.id===state?.workSensorId)?.label??'—'],
    ['workSamples','拟合回波',({state})=>(state?.workSamples??0)+' 点'],
    ['currentPermit','近距许可',({state})=>{
      const target=state?.targetId??state?.observedId;
      return target==null?'—':state.observedId===target?'有效':'未获准';
    }]
  ],
  ground: [
    ['surface','路面模型',({config})=>!config.terrain?'默认平地':config.terrain.kind==='height-grid'?'导入网格':'模拟砂土'],
    ['roughness','地面起伏',({state})=>mm(state?.groundRoughnessM)],
    ['pitch','车身俯仰',({state})=>degrees(state?.pose.pitch)],
    ['roll','车身侧倾',({state})=>degrees(state?.pose.roll)]
  ],
  telescope: [
    ['motion','作动阶段',({state})=>state?.armMotionPhase??'待命'],
    ['target','小臂指令伸出量',({state})=>metres(state?.armTargetExtensionM,3)],
    ['slidePosition','行程编码器',({state})=>metres(state?.sensors?.slide?.position,3)],
    ['slideVelocity','编码器速度',({state})=>speed(state?.sensors?.slide?.velocity)],
    ['brushForce','刷头接触力',({state})=>force(state?.forceN)],
    ['actual','小臂实际伸出量',({state,arm})=>{
      const extension=state?.armExtensionM??arm?.extensionM;
      return extension===0 ? '0.000 m（全缩）' : metres(extension,3);
    }],
    ['velocity','伸缩速度',({state})=>Number.isFinite(state?.armExtensionVelocityMps)?state.armExtensionVelocityMps.toFixed(2)+' m/s':'—'],
    ['deployment','展开进度',({state})=>percent(state?.armDeployment)],
    ['transfer','同侧接续',({state})=>state?.transfer?state.transfer.fromId+' → '+state.transfer.toId:(state?.transferCount??0)+' 次已完成'],
    ['transferStage','接续阶段',({state})=>transferStages[state?.transfer?.stage]??'—'],
    ['joints','俯仰 / 回转（车体）',({arm})=>arm?degrees(arm.pitch)+' / '+degrees(arm.yaw):'—'],
    ['jointHold','大臂锁定状态',jointHold],
    ['clearance','转场净空 / 下限',({state})=>state?.transfer?mm(state.transfer.clearanceM)+' / '+mm(state.transfer.minClearanceM):'—'],
    ['mode','作业侧位',({state,arm})=>modes[state?.armMode??arm?.mode]??'—']
  ],
  armParallel: [
    ['contactForce','接触力',({state})=>force(state?.forceN)],
    ['measuredGap','测得间隙',({state})=>errorMm(state?.measuredGapM)],
    ['gap','物理间隙真值',({state})=>errorMm(state?.gapM)],
    ['contact','接触保持',({state})=>Number.isFinite(state?.contactHeldS)?state.contactHeldS.toFixed(1)+' s':'—']
  ],
  brushParallel: [
    ['error','平面角误差',({state})=>degrees(state?.parallelErrorRad)],
    ['yaw','腕部偏航',({state})=>degrees(state?.armControl?.headYaw)],
    ['tilt','刷头倾角',({state})=>degrees(state?.armControl?.panelTilt)]
  ]
};

const errorMm=n=>Number.isFinite(n)?(1000*n).toFixed(1)+' mm':'—';
const cornerFields=[
  ['lighting','背景光损失',({config})=>{
    const lighting=config.lighting;
    return !lighting?'—':lighting.period==='day'?'白昼 · '+lighting.dayLossDb+' dB':'夜间 · 0 dB';
  },'lidar'],
  ['cameraMode','视觉模式',({state,config})=>cameraModes[state?.camera?.mode??config.feedback?.camera??'off']],
  ['cameraHits','图像角点 / 图块',({state})=>{
    const c=state?.camera;
    return c && c.mode!=='off'?c.detected+' / '+c.frames:'—';
  }],
  ['cameraContrast','最高灰度差',({state})=>state?.camera?.frames?String(state.camera.contrast):'—'],
  ['cameraCorrections','视觉校正',({state})=>state?.camera?.frames?state.camera.corrections+' 次':'—'],
  ['association','角标关联',({state})=>{
    const e=state?.cornerEcho;
    if(!e || !e.echoes)return '—';
    if(e.associationRejected)return '错码或几何冲突';
    if(e.estimate)return '通过';
    return state.camera?.mode==='required' && !e.corners?'缺少图像匹配':'有效角点不足';
  }],
  ['echoMirror','回波镜号',({state})=>state?.cornerEcho?.mirrorId??'—'],
  ['cornerCount','有效角点 / 门限',({state,config})=>(state?.cornerEcho?.corners??0)+' / '+config.models.nextMirror.minCorners],
  ['cornerFaces','正 / 背 / 侧回波',({state})=>{
    const e=state?.cornerEcho;
    return e?[e.front,e.back,e.side].join(' / ')+' 条':'—';
  },'lidar'],
  ['cornerOmni','全向反射回波',({state})=>(state?.cornerEcho?.omni??0)+' 条','mmwave'],
  ['cornerRange','最近角标距离',({state})=>metres(state?.cornerEcho?.rangeM,3)],
  ['cornerFit','估算方位 / 倾角',({state})=>{
    const e=state?.cornerEcho;
    return !e?.echoes?'—':e.estimate?degrees(e.estimate.azimuth)+' / '+degrees(e.estimate.tilt):'解算条件不足';
  }],
  ['cornerLateral','镜面横距',({state})=>metres(state?.cornerEcho?.lateralM,3)],
  ['lockAhead','锁定时前向距离',({state})=>metres(state?.cornerLock?.aheadM)],
  ['lockSide','锁定时侧贴回波',({state})=>state?.cornerLock?state.cornerLock.side+' 条':'—','lidar']
];
const rtkFields=[
  ['echoes','镜面回波',({state})=>state?.rtk?state.rtk.echoes+' 条':'—'],
  ['errorM','水平误差',({state})=>errorMm(state?.rtk?.errorM)],
  ['peakErrorM','峰值误差',({state})=>errorMm(state?.rtk?.peakErrorM)],
  ['mode','定位反馈',({state})=>state?.rtk?.mode??'等待采样']
];

function element(tag,text) {
  const node=document.createElement(tag);
  if(text!==undefined) node.textContent=text;
  return node;
}

// Compact labels are for the tool rail. The card, accessible name and
// tooltip always use the full interaction name from the loaded scene.
const tools={
  pedestrian:['人员雷达','M12 3a2 2 0 1 1 0 4 2 2 0 1 1 0-4M8 21l3-6 1-6-4 2-1 3m5-5 2 4 3 1m-6 1 4 2v4M5 6q-5 5-1 11M19 6q5 5 1 11'],
  meeting:['会车避让','M4 8h16l-4-4m4 12H4l4 4M3 11v2m6-2v2m6-2v2m6-2v2'],
  navigation:['定位行走','M12 2v3m0 14v3M2 12h3m14 0h3 M20 12a8 8 0 1 1-16 0 8 8 0 1 1 16 0 M9 15l3-7 3 7-3-1z'],
  nextMirror:['选镜靠镜','M3 18h7l-3-3m3 3-3 3M4 11l2-7h15l-3 11h-5m-1-11-2 7M5 9h14'],
  bow:['双弓探障','M4 19V9q0-4 4-4h1m11 14V9q0-4-4-4h-1M2 19h20M12 6v6m0 3v.3'],
  currentMirror:['当前镜面','M3 8V4h4m10 0h4v4m0 8v4h-4M7 20H3v-4M8 8h10l-2 8H6z'],
  ground:['地面起伏','M2 18l5-3 5 3 5-3 5 3M4 11h16M6 8l3-3h6l3 3M6 10v2m12-2v2'],
  telescope:['清洗臂','M3 21h9M5 18l4-8 3 1-3 7zM9 7a2 2 0 1 1 4 0 2 2 0 1 1-4 0M13 6l6 4m-7-1 6 4m2-6-2 10m4-9-2 10'],
  armParallel:['臂距调节','M3 4v16M21 4v16M6 12h12m-9-3-3 3 3 3m6-6 3 3-3 3'],
  brushParallel:['刷头调姿','M6 18 11 3m-2 16L14 4m1 16 5-15M2 4v6l4-4m-4 4c0-4 2-6 4-7'],
  service:['水电补给','M8 3C6 7 2 11 2 15a6 6 0 0 0 11 3M16 4l-5 8h5l-1 8 7-11h-6z']
};

function controllerTool(spec,models) {
  const button=element('button'),[name,path]=tools[spec.id];
  button.type='button';
  button.className='viewport-tool';
  button.dataset.controller=spec.id;
  button.title=spec.label;
  button.setAttribute('aria-label',spec.label);
  button.setAttribute('aria-expanded','false');
  button.setAttribute('aria-controls','controller-'+spec.id);
  button.innerHTML='<svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="'+path+'"/></svg>';
  const model=element('small');
  model.id='tool-model-'+spec.id;
  model.dataset.modelName=spec.id;
  models.describe(model,spec.id);
  button.setAttribute('aria-describedby',model.id);
  button.append(element('span',name),model);
  return button;
}

export class ControlCards {
  constructor(container,models,rail,openPanel) {
    this.container=container;
    this.models=models;
    this.rail=rail;
    this.openPanel=openPanel;
    this.cards=[];
    document.addEventListener('keydown',e=>{
      if(e.key==='Escape' && this.active && !document.querySelector('dialog[open]'))this.close(true);
    });
  }

  close(restoreFocus=false) {
    if(!this.active)return;
    const {article,tool}=this.active;
    article.hidden=this.container.hidden=true;
    tool.setAttribute('aria-expanded','false');
    this.active=null;
    this.onActiveChange?.();
    if(restoreFocus)tool.focus({preventScroll:true});
  }

  toggle(card) {
    const same=card===this.active;
    this.close();
    if(same)return;
    this.openPanel();
    this.active=card;
    this.container.hidden=card.article.hidden=false;
    card.article.scrollTop=0;
    card.tool.setAttribute('aria-expanded','true');
    this.onActiveChange?.();
  }
  load(specs) {
    this.reset();
    const selected=new Set(specs.map(spec=>spec.id));
    for(const spec of specs) {
      const article=element('article'), header=element('header'), status=element('span','待命');
      article.className='controller-card'; article.dataset.module=spec.id;
      const tool=controllerTool(spec,this.models);
      this.rail.append(tool);
      article.id='controller-'+spec.id;
      article.hidden=true;
      article.setAttribute('aria-label',spec.label);
      status.dataset.status='';
      header.append(element('h3',spec.label),status);
      const list=element('dl');
      const metrics=[...definitions[spec.id]];
      header.append(this.models.button(spec,true));
      article.append(header,this.models.summary(spec));
      if(spec.id==='navigation')metrics.push(...rtkFields);
      if(spec.id==='nextMirror')metrics.push(...cornerFields);
      const close=element('button','×');
      close.className='close';
      close.type='button';
      close.setAttribute('aria-label','关闭交互卡片');
      close.onclick=()=>this.close(true);
      header.append(close);
      const fields=metrics.map(([key,label,read,model],index)=>{
        const row=element('div'), value=element('dd');
        value.dataset.metric=key;
        row.append(element('dt',label),value); list.append(row);
        const only=index<definitions[spec.id].length?null:
          spec.id==='navigation'?['multipath']:model?[model]:['lidar','mmwave'];
        return {value,read,only,when:typeof model==='function'?model:null};
      });
      const footer=element('footer'), count=element('output','0');
      count.dataset.count='';
      footer.append(element('span','迭代次数'),count);
      article.append(list,footer); this.container.append(article);
      const card={spec,article,tool,fields,status,count,missing:spec.requires?.some(id=>!selected.has(id))};
      tool.onclick=()=>this.toggle(card);
      this.cards.push(card);
    }
  }
  update(context) {
    const {state,running,docking}=context;
    this.models.update(state);
    for(const {spec,fields,status,count,missing} of this.cards) {
      const iterations=state?.counts[spec.id]??0;
      let label='待命';
      if(docking) label=swapScene(context)?'换电试验':'维护舱对接中';
      else if(missing) label='等待依赖';
      else if(state?.done) label='已结束';
      else if(state && !running) label='已暂停';
      else if(state) label='运行中';
      if(status.textContent!==label)status.textContent=label;
      count.textContent=String(iterations);
      const model=context.config.models[spec.id].model;
      for(const {value,read,only,when} of fields) {
        if(only || when) {
          const visible=when?when(context):only.includes(model);
          if(value.parentElement.hidden===visible)value.parentElement.hidden=!visible;
          if(!visible)continue;
        }
        const next=read(context);
        if(value.textContent!==next) value.textContent=next;
      }
    }
  }
  reset() {
    this.close();
    this.rail.replaceChildren();
    this.container.replaceChildren();
    this.cards=[];
  }
}
