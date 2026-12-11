// The tree is a view of the loaded scene and its current 50 m neighbourhood.
import {DEFAULT_COUNTERWEIGHT} from './arm-geometry.mjs';
import {shelterEnvelope} from './docking.mjs';
import {vehicleMassProperties} from './truck.mjs';

const byId = id => document.getElementById(id);
const metres = n => Number.isFinite(n) ? n.toFixed(2)+' m' : '—';
const degrees = n => Number.isFinite(n) ? (n*180/Math.PI).toFixed(1)+'°' : '—';
const coordinates = p => p && Number.isFinite(p.x) ? [p.x,p.y,p.z??0].map(v=>v.toFixed(2)).join(', ')+' m' : '—';
const dimensions = p => [p.length,p.width,p.height].map(n=>n.toFixed(2)).join(' × ')+' m';
function mirrorSectionRows(mirror,road) {
  const sections=Array.isArray(road?.workSections)?road.workSections:[];
  const section=sections.find(row=>row?.id===mirror.workSection);
  const id=section?.id??mirror.workSection;
  const side=section?.mirrorSide??mirror.mirrorSide;
  const rows=[];
  if(typeof id==='string' && id)rows.push(['所属作业段',id]);
  if(side==='right'||side==='left')rows.push(['作业侧（沿行车方向）',side==='right'?'右侧':'左侧']);
  if(Number.isFinite(mirror.stationM))rows.push(['作业里程',metres(mirror.stationM)]);
  return rows;
}

const armModes = {stowed:'上举收纳','left-low':'左侧下带','left-high':'左侧上带','right-low':'右侧下带','right-high':'右侧上带'};

function element(tag,text) {
  const node=document.createElement(tag);
  if(text!==undefined)node.textContent=text;
  return node;
}

export class SceneTree {
  constructor() {
    this.narrow=window.matchMedia('(max-width:960px)');
    this.records=new Map();
    this.liveRows=[];
    byId('sceneTreeToggle').onclick=()=>this.showTree(true);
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
      if(e.key!=='Escape'||!this.config)return;
      if(!byId('layerTools').hidden){this.showLayers(false);byId('layersToggle').focus();}
      else if(this.selected)this.closeInspector(true);
      else if(this.narrow.matches&&!byId('treePanel').hidden){this.showTree(false);byId('sceneTreeToggle').focus();}
    });
    this.narrow.addEventListener('change',()=>{if(this.config)this.showTree(!this.narrow.matches);});
  }

  showTree(open) {
    byId('treePanel').hidden=!open;
    byId('sceneArea').classList.toggle('tree-open',open);
    byId('sceneTreeToggle').setAttribute('aria-expanded',String(open));
    if(open&&this.narrow.matches) {
      this.closeInspector();
      this.showLayers(false);
    }
  }

  showLayers(open) {
    if(open) {
      this.closeInspector();
      if(this.narrow.matches)this.showTree(false);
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
    const environment=this.group(tree,'镜场环境',true).branches;
    this.node(environment,'field','注册场域');
    this.node(environment,'route','作业通道',()=>[
      ['路段',config.road?.key||config.road?.id||'—'],
      ['路面',({unpaved:'未铺装',asphalt:'柏油',paved:'硬化'})[config.road?.surface]??(config.road?.surface||'未标注')],
      ['通道宽度',metres(config.road?.width)],['路径点',config.route.length+' 个']
    ]);
    this.mirrorList=this.group(environment,'附近定日镜',false);
    this.mirrorList.summary.id='nearMirrorsToggle';
    this.mirrorCount=element('span','0');this.mirrorCount.className='node-count';
    this.mirrorList.summary.append(this.mirrorCount);
    if(config.docking && v.battery && v.chargePort)this.node(environment,'dock','维护舱充电');
    if(config.service?.stations.length) {
      const facilities=this.group(environment,'补给设施',true).branches;
      const nest=shelterEnvelope(v,config.sensors);
      for(const station of config.service.stations) {
        this.node(facilities,'station:'+station.id,station.label??station.id,()=>[
          ['用途',station.kind==='battery'?'车巢充电位':'补水停车位'],
          ['接入通道里程',metres(station.roadStationM)],['停车中心',coordinates(station.bay)],
          ['停车朝向',degrees(station.bay.yaw)],['进出通道',station.access.length+' 个连接点'],
          ...(station.kind==='battery'?[
            ['车巢净长 × 净宽',metres(nest.length)+' × '+metres(nest.clearWidth)],
            ['门净宽 × 净高',metres(nest.doorWidth)+' × '+metres(nest.clearHeight)]
          ]:[]),
          ['位置依据',station.evidence??'场景配置'],
          ['作业状态',()=>this.telemetry.service?.stationId===station.id?
            (this.telemetry.service.label??'已调度'):'空闲']
        ]);
      }
    }
    const truck=this.group(tree,'清洗车辆',true).branches;
    this.node(truck,'vehicle','车体与底盘',()=>[
      ['长 × 宽 × 高',dimensions(v)],['车轮 / 驱动轮',v.wheels.length+' / '+v.wheels.filter(w=>w.driven).length],
      ['最小转弯半径',metres(v.drive?.minTurnRadiusM)],
      ['车辆坐标',()=>coordinates(this.telemetry.pose)],['航向',()=>degrees(this.telemetry.pose?.yaw)],
      ['路段里程',()=>metres(this.telemetry.meters)]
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
    if(v.battery)this.node(truck,'battery','动力电池',()=>[['额定容量',v.battery.capacityKWh+' kWh'],['电池包',v.battery.packs.length+' 组']]);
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
    this.showTree(!this.narrow.matches);
  }

  select(key) {
    const entry=this.records.get(key);
    if(!entry)return;
    this.closeInspector();
    this.showLayers(false);
    if(this.narrow.matches)this.showTree(false);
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
    byId('inspectorTitle').focus({preventScroll:true});
  }

  update(frame,telemetry={}) {
    if(!this.config || !frame)return;
    this.telemetry={...telemetry,pose:telemetry.pose??frame.pose};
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
          ...mirrorSectionRows(m,this.config.road)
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
