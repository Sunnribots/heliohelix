const metres = (n,digits=2) => Number.isFinite(n) ? n.toFixed(digits)+' m' : '—';
const mm = n => Number.isFinite(n) ? (1000*n).toFixed(0)+' mm' : '—';
const degrees = n => Number.isFinite(n) ? (n*180/Math.PI).toFixed(1)+'°' : '—';
const percent = n => Number.isFinite(n) ? (100*n).toFixed(0)+'%' : '—';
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
const definitions = {
  service: [
    ['battery','电量',({state,config})=>quantity(state?.service?.energyKWh??config.service?.initialEnergyKWh??(config.vehicle.battery?.initialSoc*config.vehicle.battery?.capacityKWh),config.vehicle.battery?.capacityKWh,'kWh')],
    ['water','余水',({state,config})=>quantity(state?.service?.waterL??config.service?.initialWaterL??config.vehicle.tank?.capacityL,config.vehicle.tank?.capacityL,'L')],
    ['destination','补给位',({state})=>state?.service?.stationLabel??'—'],
    ['servicePhase','补给状态',({state})=>state?.service?.label??'待命'],
    ['serviceLeg','补给路段',({state})=>state?.service?.legLabel||'—'],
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
    ['heading','车辆航向',({pose})=>degrees(pose.yaw)],
    ['position','场景坐标',({pose})=>[pose.x,pose.y].map(n=>n.toFixed(1)).join(', ')+' m']
  ],
  nextMirror: [
    ['target','目标镜面',({state})=>state?.targetId??'—'],
    ['completed','已洗镜面',({state})=>(state?.completedIds.length??0)+' 面']
  ],
  bow: [
    ['contact','双弓触碰',({state})=>state?.bowHit??(state?'未触发':'—')]
  ],
  currentMirror: [
    ['observed','观测镜号',({state})=>state?.observedId??'—']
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
    ['gap','刷面净间隙',({state})=>mm(state?.gapM)],
    ['contact','接触保持',({state})=>Number.isFinite(state?.contactHeldS)?state.contactHeldS.toFixed(1)+' s':'—']
  ],
  brushParallel: [
    ['error','平面角误差',({state})=>degrees(state?.parallelErrorRad)],
    ['yaw','腕部偏航',({state})=>degrees(state?.armControl?.headYaw)],
    ['tilt','刷头倾角',({state})=>degrees(state?.armControl?.panelTilt)]
  ]
};

const errorMm=n=>Number.isFinite(n)?(1000*n).toFixed(1)+' mm':'—';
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

export class ControlCards {
  constructor(container,models) {
    this.container=container;
    this.models=models;
    this.cards=[];
  }
  load(specs) {
    this.reset();
    const selected=new Set(specs.map(spec=>spec.id));
    for(const spec of specs) {
      const article=element('article'), header=element('header'), status=element('span','待命');
      article.className='controller-card'; article.dataset.module=spec.id;
      status.dataset.status='';
      header.append(element('h3',spec.label),status);
      const list=element('dl');
      const metrics=[...definitions[spec.id]];
      if(this.models) {
        header.append(this.models.button(spec,true));
        article.append(header,this.models.summary(spec));
        if(spec.id==='navigation' && this.models.settings(spec.id).model!=='ideal')metrics.push(...rtkFields);
      } else article.append(header);
      const fields=metrics.map(([key,label,read])=>{
        const row=element('div'), value=element('dd');
        value.dataset.metric=key;
        row.append(element('dt',label),value); list.append(row);
        return {value,read};
      });
      const footer=element('footer'), count=element('output','0');
      count.dataset.count='';
      footer.append(element('span','迭代次数'),count);
      article.append(list,footer); this.container.append(article);
      this.cards.push({spec,fields,status,count,missing:spec.requires?.some(id=>!selected.has(id))});
    }
  }
  update(context) {
    const {state,running,docking}=context;
    this.models?.update(state);
    for(const {spec,fields,status,count,missing} of this.cards) {
      const iterations=state?.counts[spec.id]??0;
      let label='待命';
      if(docking) label='维护舱对接中';
      else if(missing) label='等待依赖';
      else if(state?.done) label='已结束';
      else if(state && !running) label='已暂停';
      else if(state) label='运行中';
      status.textContent=label;
      count.textContent=String(iterations);
      for(const {value,read} of fields) {
        const next=read(context);
        if(value.textContent!==next) value.textContent=next;
      }
    }
  }
  reset() {
    this.container.replaceChildren();
    this.cards=[];
  }
}
