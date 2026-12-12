// The tree is a view of the loaded scene and its current 50 m neighbourhood.
import {DEFAULT_COUNTERWEIGHT} from './arm-geometry.mjs';
import {shelterEnvelope} from './docking.mjs';
import {routeLength} from './scene.mjs';
import {towerOffset} from './ring-geometry.mjs';
import {vehicleMassProperties} from './truck.mjs';

const byId = id => document.getElementById(id);
const metres = n => Number.isFinite(n) ? n.toFixed(2)+' m' : '—';
const degrees = n => Number.isFinite(n) ? (n*180/Math.PI).toFixed(1)+'°' : '—';
const coordinates = p => p && Number.isFinite(p.x) ? [p.x,p.y,p.z??0].map(v=>v.toFixed(2)).join(', ')+' m' : '—';
const dimensions = p => [p.length,p.width,p.height].map(n=>n.toFixed(2)).join(' × ')+' m';
const facingLabels={mixed:'作业镜朝路，周边镜朝塔',road:'按各自镜道朝路',tower:'全部朝塔'};
const facingSources={road:'镜道切向与作业侧',tower:'镜心指向集热塔',override:'逐镜指定方位',original:'沿用原方位'};
function meanTowerOffset(mirrors,tower) {
  const angles=mirrors.map(m=>towerOffset(m,tower)).filter(Number.isFinite);
  return angles.length?degrees(angles.reduce((a,b)=>a+b,0)/angles.length):'—';
}
function mirrorSectionRows(mirror,road,tower) {
  const sections=Array.isArray(road?.workSections)?road.workSections:[];
  const section=sections.find(row=>row?.id===mirror.workSection);
  const id=section?.id??mirror.workSection;
  const side=section?.mirrorSide??mirror.mirrorSide;
  const rows=[];
  if(mirror.facingSource)rows.push(['朝向依据',facingSources[mirror.facingSource]]);
  if(tower)rows.push(['相对塔偏角',degrees(towerOffset(mirror,tower))]);
  if(typeof id==='string' && id)rows.push(['所属作业段',id]);
  if(side==='right'||side==='left')rows.push(['作业侧（沿行车方向）',side==='right'?'右侧':'左侧']);
  if(Number.isFinite(mirror.stationM))rows.push(['作业里程',metres(mirror.stationM)]);
  if(mirror.alignment) {
    const {yaw,ringId,planned,distance}=mirror.alignment;
    const error=Math.asin(Math.abs(Math.cos(mirror.azimuth-yaw)));
    rows.push(['清洗通道',(ringId?'第 '+ringId+' 环':'镜道')+(planned?'（推算）':'')],
      ['镜心至中心线',metres(distance)],['镜面与道路夹角',degrees(error)],
      ['正面方向',Math.cos(mirror.azimuth-yaw+(mirror.alignment.side==='left'?1:-1)*Math.PI/2)>0?'朝向通道':'背向通道']);
  }
  return rows;
}

const armModes = {stowed:'上举收纳','left-low':'左侧下带','left-high':'左侧上带','right-low':'右侧下带','right-high':'右侧上带'};

function returnRows(station,service) {
  if(!station.exit?.length)return [];
  const configured=metres(routeLength(station.exit)),at=metres(station.returnStationM);
  const active=()=>{
    const s=service();
    return s?.stationId===station.id && s.returnPath?.length?s:null;
  };
  let points,distance;
  return [
    ['返程路线',()=>{
      const s=active();
      return s?'从泊位向前驶出，经主干道直达'+s.resumeLabel:
        '从泊位向前驶出，经规划路线汇入作业线，沿线回到镜道接续点';
    }],
    ['出站至汇入口',()=>{
      const path=active()?.returnPath;
      if(!path)return configured;
      if(points!==path){points=path;distance=metres(routeLength(path));}
      return distance;
    }],
    ['汇入作业线',()=>metres(active()?.resumeM??station.returnStationM)],
    ['备用原路',()=>active()?configured+' · 在 '+at+' 汇入':'—']
  ];
}

function element(tag,text) {
  const node=document.createElement(tag);
  if(text!==undefined)node.textContent=text;
  return node;
}

export class SceneTree {
  constructor() {
    this.onOpen=()=>{};
    this.records=new Map();
    this.liveRows=[];
    byId('sceneTreeToggle').onclick=()=>this.showTree(byId('treePanel').hidden);
    byId('treeBack').onclick=()=>{
      const button=this.records.get(this.selected)?.button;
      this.showTree(true);
      button?.focus();
    };
    byId('treeClose').onclick=()=>{this.showTree(false);byId('sceneTreeToggle').focus();};
    byId('layersToggle').onclick=()=>this.showLayers(byId('layerTools').hidden);
    byId('layersClose').onclick=()=>{this.showLayers(false);byId('layersToggle').focus();};
    byId('inspectorClose').onclick=()=>this.closeInspector(true);
    byId('componentTree').onclick=e=>{
      const item=e.target.closest('button[data-node]');
      if(item)this.select(item.dataset.node);
    };
    document.addEventListener('pointerdown',e=>{
      if(!byId('layerTools').hidden&&!e.target.closest('#layerTools,#layersToggle'))this.showLayers(false);
    });
    document.addEventListener('keydown',e=>{
      if(e.key!=='Escape'||!this.config||document.querySelector('dialog[open]'))return;
      if(!byId('layerTools').hidden){this.showLayers(false);byId('layersToggle').focus();}
      else if(this.selected)this.closeInspector(true);
      else if(!byId('treePanel').hidden){this.showTree(false);byId('sceneTreeToggle').focus();}
    });
  }

  showTree(open) {
    byId('treePanel').hidden=!open;
    byId('sceneTreeToggle').setAttribute('aria-expanded',String(open));
    if(open) {
      this.onOpen();
      this.closeInspector();
      this.showLayers(false);
    }
  }

  showLayers(open) {
    if(open) {
      this.onOpen();
      this.closeInspector();
      this.showTree(false);
    }
    byId('layerTools').hidden=!open;
    byId('layersToggle').setAttribute('aria-expanded',String(open));
  }

  closeInspector(restoreFocus=false) {
    const old=this.records.get(this.selected);
    old?.button.removeAttribute('aria-current');
    this.selected=null;
    this.liveRows=[];
    byId('inspector').hidden=true;
    if(restoreFocus) {
      if(byId('treePanel').hidden)byId('sceneTreeToggle').focus();
      else old?.button.focus();
    }
  }

  reset() {
    this.closeInspector();
    this.showLayers(false);
    this.showTree(false);
    byId('componentTree').replaceChildren();
    byId('nodeDetails').replaceChildren();
    this.records.clear();
    this.config=null;
    this.taskMirrorIds=null;
    this.mirrorList=null;
    this.activeMirrors=[];
    this.trafficList=null;
    this.activeActors=new Set();
    this.telemetry={};
  }

  group(parent,title,open) {
    const group=element('details'), summary=element('summary',title), branches=element('div');
    group.open=open;
    branches.className='branches';
    group.append(summary,branches);
    parent.append(group);
    return {branches,summary};
  }

  node(parent,key,label,rows=()=>[]) {
    const button=element('button',label);
    button.type='button';button.dataset.node=key;
    button.setAttribute('aria-controls','inspector');
    parent.append(button);
    this.records.set(key,{button,label,rows});
  }

  load(config) {
    this.reset();
    this.config=config;
    this.taskMirrorIds=new Set(config.mirrors.map(m=>m.id));
    const tree=byId('componentTree'), v=config.vehicle;
    const gps=config.fieldContext?.gps,design=config.road?.evidence==='design_per_mirror';
    const environment=this.group(tree,'镜场环境',true).branches;
    this.node(environment,'field','注册场域');
    this.node(environment,'route',config.road?.previewOnly?'规划通道':'作业通道',()=>[
      ...(config.road?.previewOnly?[
        ['通道依据','DT 规划线，仅供几何回放'],
        ['路径长度',metres(routeLength(config.route))],
        ['周边镜位',(config.service?.obstacleMirrors?.length??0)+' 面，未分配清洗任务']
      ]:[]),
      ...(config.fieldContext?.sourcePoints?[
        ['数据来源',config.provenance.geometryRevision==null?'SOSSIM · DT':'SOSSIM · DT V'+config.provenance.geometryRevision],
        ...(config.road.ringId?[['环道编号','第 '+config.road.ringId+' 环']]:[]),
        ['通道依据',config.road.finishAtExit?'DT 设计环道，跨环转向按模型规划':design?'DT 按镜位设计的中心线':
          config.road.editorLink&&config.road.evidence==='operator_confirmed'?'人工编辑并复核的环道段':config.road.evidence],
        ...(gps?[
          ['原 DT 路段里程',metres(gps.fromM)+' 至 '+metres(gps.toM)],
          ['实车 GPS',gps.date+' · '+gps.points.length+' 点'],
          ['横向偏差中位数',metres(gps.medianOffsetM)],
          ['最大横向偏差',metres(gps.maxOffsetM)],
          ['对照方式','紫红点为实车定位，偏差按点至原 DT 中心线的距离计算']
        ]:[]),
        ...(config.road.finishAtExit?[
          ['换环说明','沿 DT 西段经过南侧主干道路口，转入东段。接续曲线待实车核验'],
          ['最小规划半径',metres(config.provenance.slice?.minRadiusM)],
          ...config.road.workSections.map((s,i)=>[s.kind==='wash'?'第 '+s.ringId+' 环':'转场',
            metres(s.fromM)+' 至 '+metres(config.road.workSections[i+1]?.fromM??routeLength(config.route))])
        ]:[]),
        [config.road.finishAtExit?'仿真路线':'原始路径',config.fieldContext.sourcePoints.length+' 点 · '+metres(config.fieldContext.sourceLengthM)],
        ['推演路径',(config.fieldContext.interpolated?'复核点间曲线插值 · ':design?'DT 设计中心线 · ':'')+metres(routeLength(config.route))],
        ...(config.provenance.slice?.connections?[
          ['起点接续',config.provenance.slice.connections.start],
          ['终点接续',config.provenance.slice.connections.end],
          ...(!gps?[['行驶依据','DT 人工补接线，缺少实车轨迹']]:[])
        ]:[]),
        ...(config.service?.stations.length?[['补给支路','仿真规划，未现场核验']]:[]),
        ...(config.provenance.snapshotId?[['快照编号',config.provenance.snapshotId]]:[])
      ]:[]),
      ['路段',config.road?.key||config.road?.id||'—'],
      ['路面',({unpaved:'未铺装',asphalt:'柏油',paved:'硬化'})[config.road?.surface]??(config.road?.surface||'未标注')],
      ['通道宽度',metres(config.road?.width)],['路径点',config.route.length+' 个']
    ]);
    if(config.fieldContext) {
      const {roads,tower}=config.fieldContext;
      this.node(environment,'network','周边路网与集热塔',()=>[
        ['作业环道',config.road.finishAtExit?()=>{
          const s=config.road.workSections.findLast(p=>p.fromM<=this.telemetry.meters);
          return s?.ringId?'第 '+s.ringId+' 环':'转场';
        }:config.road.ringId?'第 '+config.road.ringId+' 环':'—'],
        ...(config.cleaningPose?[['朝向策略',facingLabels[config.cleaningPose.facing]]]:[]),
        ['切片路段',roads.length+' 段，含 '+roads.filter(r=>r.planned).length+' 段推算线'],
        ['线型',design?'绿色为 DT 设计中心线，虚线为推算线':'实线为复核或影像线，虚线为推算线'],
        ...(gps?[['实车 GPS',gps.date+' · '+gps.points.length+' 个紫红实点']]:[]),
        ['主干道','橙色 · '+roads.filter(r=>r.kind==='main').length+' 段'],
        ...(config.service?.stations.some(s=>s.exit?.length)?[
          ['补给路线','紫色虚线进站，青色箭头指向出站返程方向'],
          ['当前补给路段',()=>this.telemetry.service?.legLabel||'—']
        ]:[]),
        ...(tower?[
          ['集热塔坐标',coordinates(tower)],
          ['塔位依据',tower.evidence==='image_interpreted'?'本场影像判读':tower.evidence],
          ['作业镜平均对塔偏角',meanTowerOffset(config.mirrors,tower)],
          ['周边镜平均对塔偏角',meanTowerOffset(config.service?.obstacleMirrors??[],tower)],
          ['当前距塔',()=>metres(Math.hypot(tower.x-this.telemetry.pose.x,tower.y-this.telemetry.pose.y))]
        ]:[])
      ]);
    }
    if(config.traffic?.workers || config.traffic?.manualTruck) {
      this.trafficList=this.group(environment,'人员与人工清洗车',true);
      this.trafficList.summary.id='trafficToggle';
      this.trafficList.count=element('span','0');
      this.trafficList.count.className='node-count';
      this.trafficList.summary.append(this.trafficList.count);
    }
    this.mirrorList=this.group(environment,'附近定日镜',false);
    this.mirrorList.summary.id='nearMirrorsToggle';
    this.mirrorCount=element('span','0');this.mirrorCount.className='node-count';
    this.mirrorList.summary.append(this.mirrorCount);
    const swap=config.service?.swap;
    const cycle=()=>this.telemetry.swap??this.telemetry.service?.swap;
    const storage=()=>cycle()?.storage??this.telemetry.service?.storage;
    if(swap)this.node(environment,'dock','双侧换电站 · 对接试验');
    else if(config.docking && v.battery && v.chargePort)this.node(environment,'dock','维护舱充电');
    if(config.service?.stations.length) {
      const facilities=this.group(environment,'补给设施',true).branches;
      const nest=shelterEnvelope(v,config.sensors);
      for(const station of config.service.stations) {
        const exchange=station.kind==='battery' && swap;
        const current=()=>cycle()?.stationId===station.id?cycle():null;
        const name=station.label??station.id;
        const title=exchange?name.replace(/充电(车巢|仓|站|位)?/g,'换电站'):name;
        this.node(facilities,'station:'+station.id,title,()=>[
          ['用途',exchange?'双侧换电站':station.kind==='battery'?'车巢充电位':'补水停车位'],
          ['驶离作业线',metres(station.roadStationM)],['进站距离',metres(routeLength(station.access))],
          ['停车中心',coordinates(station.bay)],['停车朝向',degrees(station.bay.yaw)],
          ...returnRows(station,()=>this.telemetry.service),
          ...(station.kind==='battery'?[
            ['车巢净长 × 净宽',metres(nest.length)+' × '+metres(exchange?Math.max(7.8,nest.clearWidth):nest.clearWidth)],
            ...(exchange?[['门架净高',metres(nest.clearHeight)]]:[['门净宽 × 净高',metres(nest.doorWidth)+' × '+metres(nest.clearHeight)]])
          ]:[]),
          ...(station.kind==='water'?[['注水位置','水箱顶部，停稳后降管'],['流量',(config.service.fillLPerS??40)+' L/s']]:exchange?[
            ['双侧轨道','A 组卸下旧包，B 组安装备包'],
            ['换电阶段',()=>current()?.fault || current()?.label || '待命'],
            ['紧固机构',()=>current()?.fault?'换电故障':current()?.locked?'双侧锁止':current()?'未锁止':'—'],
            ['储能容量',(swap.storage?.capacityKWh??v.battery.capacityKWh)+' kWh'],
            ['余电来源',swap.storage?.source??'场景配置'],
            ['回充功率上限',(swap.storage?.chargeKW??0)+' kW'],
            ['备包库存',()=>storage()?storage().readySets+' / '+storage().sets+' 套':'待采样'],
            ['当前回充功率',()=>Number.isFinite(storage()?.inputKW)?storage().inputKW.toFixed(1)+' kW':'待采样']
          ]:
            [['充电功率',(config.docking?.powerKW??0)+' kW']]),
          ['位置依据',station.evidence??'场景配置'],
          ['作业状态',()=>current()?.label || (this.telemetry.service?.stationId===station.id?
            (this.telemetry.service.legLabel || this.telemetry.service.label || '已调度'):'空闲')]
        ]);
      }
    }
    const truck=this.group(tree,'清洗车辆',true).branches;
    this.node(truck,'vehicle','车体与底盘',()=>[
      ['长 × 宽 × 高',dimensions(v)],['车轮 / 驱动轮',v.wheels.length+' / '+v.wheels.filter(w=>w.driven).length],
      ['最小转弯半径',metres(v.drive?.minTurnRadiusM)],
      ['车辆坐标',()=>coordinates(this.telemetry.pose)],['航向',()=>degrees(this.telemetry.pose?.yaw)],
      ['作业里程',()=>metres(this.telemetry.meters)]
    ]);
    if(v.arm)this.node(truck,'arm','清洗臂与刷头',()=>[
      ['有效刷长',metres(v.arm.brushLength)],['最大伸缩行程',metres(v.arm.strokeM)],
      ['臂姿',()=>armModes[this.telemetry.arm?.mode]??'—'],['当前伸出量',()=>metres(this.telemetry.arm?.extensionM)],
      ['肩腕距离',()=>metres(this.telemetry.arm?.pinDistanceM)]
    ]);
    if(v.arm?.counterweight)this.node(truck,'counterweight','回转配重',()=>{
      const weight=v.arm.counterweight;
      const properties=()=>vehicleMassProperties(v,this.telemetry.arm??undefined);
      const loadShare=axis=>{
        const force=properties().counterweight?.[axis];
        return Number.isFinite(force)?(force/1000).toFixed(2)+' kN':'—';
      };
      return [
        ...(weight===DEFAULT_COUNTERWEIGHT?[['参数依据','原车照片估计，质量待称重']]:[]),
        ['配置质量',weight.massKg+' kg'],['长 × 宽 × 高',dimensions(weight.size)],
        ['安装中心（回转架坐标）',coordinates(weight.offset)],
        ['重心（车体坐标）',()=>coordinates(this.telemetry.arm?.counterweight?.centerOfMass)],
        ['配重对回转轴的惯量',()=>properties().counterweight.slewInertiaKgM2.toFixed(1)+' kg·m²'],
        ['含配重工作质量',()=>properties().operatingMassKg.toLocaleString()+' kg'],
        ['水平地面前轴增载',()=>loadShare('frontAxleGroupN')],['后双轴组增载',()=>loadShare('rearAxleGroupN')]
      ];
    });
    if(v.tank)this.node(truck,'tank','水箱',()=>[['水箱容量',v.tank.capacityL.toLocaleString()+' L'],['长 × 宽 × 高',dimensions(v.tank)]]);
    if(v.battery)this.node(truck,'battery','动力电池',()=>[
      ['额定容量',v.battery.capacityKWh+' kWh'],['电池包',v.battery.packs.length+' 组'],
      ...(swap?[
        ['换电方式','双侧卸装，左右同步'],
        ['在车电池',()=>cycle()?.onVehicle===null?'已卸下':cycle()?.onVehicle==='new'?'新包在车':'在车'],
        ...v.battery.packs.map(p=>[p.y>0?'左包安装中心':'右包安装中心',coordinates(p)])
      ]:[])
    ]);
    if(config.sensors.length) {
      const sensors=this.group(truck,'传感器',false).branches;
      for(const s of config.sensors)this.node(sensors,'sensor:'+s.id,s.label??s.id,()=>[
        ['编号',s.id],['车体安装坐标',coordinates(s)],['水平 / 俯仰朝向',degrees(s.yaw)+' / '+degrees(s.pitch)],
        ['水平 / 垂直视场',degrees(s.hfov)+' / '+degrees(s.vfov)],['量程',metres(s.range)]
      ]);
    }
    if(config.actors?.length) {
      const groups=new Map();
      for(const actor of config.actors) {
        const name=({person:'人员',personnel:'人员',vehicle:'其他车辆'})[actor.kind]??'其他对象';
        if(!groups.has(name))groups.set(name,this.group(tree,name,true).branches);
        this.node(groups.get(name),'actor:'+actor.id,actor.label||actor.id,()=>[['编号',actor.id],['类型',name==='其他对象'?actor.kind:name]]);
      }
    }
  }

  select(key) {
    const entry=this.records.get(key);
    if(!entry)return;
    this.closeInspector();
    this.showLayers(false);
    this.onOpen();
    this.showTree(false);
    this.selected=key;
    entry.button.setAttribute('aria-current','true');
    byId('inspectorTitle').textContent=entry.label;
    byId('fieldDetails').hidden=key!=='field';
    byId('dockDetails').hidden=key!=='dock';
    byId('stationFocus').hidden=!key.startsWith('station:');
    const dl=byId('nodeDetails');
    dl.replaceChildren();
    for(const [name,value] of entry.rows()) {
      const row=element('div'), dd=element('dd');
      if(typeof value==='function'){dd.textContent=value();this.liveRows.push({dd,value});}
      else dd.textContent=value;
      row.append(element('dt',name),dd);dl.append(row);
    }
    byId('inspector').hidden=false;
    byId('inspector').scrollTop=0;
    byId('inspectorTitle').focus({preventScroll:true});
  }

  updateTraffic(actors=[]) {
    if(this.activeActors.size===actors.length && actors.every(a=>this.activeActors.has(a.id)))return;
    const ids=new Set(actors.map(a=>a.id));
    for(const id of this.activeActors) {
      if(ids.has(id))continue;
      const key='traffic:'+id;
      if(this.selected===key)this.closeInspector(true);
      this.records.get(key)?.button.remove();
      this.records.delete(key);
    }
    for(const {id,kind} of actors) {
      if(this.activeActors.has(id))continue;
      const label=(kind==='worker'?'工作人员 ':'人工清洗车 ')+id;
      const actor=()=>this.telemetry.traffic?.actors?.find(a=>a.id===id);
      const track=()=>this.telemetry.traffic?.detections?.find(r=>r.id===id);
      this.node(this.trafficList.branches,'traffic:'+id,label,()=>[
        ['场景坐标',()=>coordinates(actor())],
        ['航向',()=>degrees(actor()?.yaw)],
        ['速度',()=>Number.isFinite(actor()?.speedMps)?actor().speedMps.toFixed(2)+' m/s':'—'],
        ['雷达测距',()=>metres(track()?.rangeM)],
        ['识别状态',()=>this.telemetry.traffic?.hazardId===id?'触发停车':track()?'已识别':'未探测'],
        ['长 × 宽 × 高',()=>[actor()?.length,actor()?.width,actor()?.height].every(Number.isFinite)?dimensions(actor()):'—']
      ]);
    }
    this.activeActors=ids;
    this.trafficList.count.textContent=String(ids.size);
  }

  update(frame,telemetry={}) {
    if(!this.config || !frame)return;
    this.telemetry={...telemetry,pose:telemetry.pose??frame.pose};
    if(this.trafficList)this.updateTraffic(telemetry.traffic?.actors);
    const mirrors=frame.mirrors;
    if(mirrors.length!==this.activeMirrors.length || mirrors.some((m,i)=>m.id!==this.activeMirrors[i].id)) {
      const ids=new Set(mirrors.map(m=>'mirror:'+m.id));
      if(this.selected?.startsWith('mirror:')&&!ids.has(this.selected))this.closeInspector(true);
      for(const m of this.activeMirrors) {
        const key='mirror:'+m.id;
        if(!ids.has(key)){this.records.get(key)?.button.remove();this.records.delete(key);}
      }
      for(const m of mirrors) {
        const key='mirror:'+m.id;
        if(!this.records.has(key))this.node(this.mirrorList.branches,key,m.id,()=>[
          ['本趟用途',this.taskMirrorIds.has(m.id)?'作业镜面':'周边感知与避障'],
          ['长 × 高',m.width.toFixed(2)+' × '+m.height.toFixed(2)+' m'],['镜心坐标',coordinates(m)],
          ['方位 / 倾角',degrees(m.azimuth)+' / '+degrees(m.tilt)],
          ...mirrorSectionRows(m,this.config.road,this.config.fieldContext?.tower)
        ]);
      }
      this.activeMirrors=mirrors;
      this.mirrorCount.textContent=String(mirrors.length);
    }
    for(const {dd,value} of this.liveRows) {
      const text=value();
      if(dd.textContent!==text)dd.textContent=text;
    }
  }
}
