import {buildNetwork} from './fleet-network.mjs';

const xy=p=>Number.isFinite(p?.x)&&Number.isFinite(p?.y);
const array=v=>Array.isArray(v)?v:[];
const invalid=(rows,key)=>rows.some(r=>r?.[key]==null||r[key]==='')||
  new Set(rows.map(r=>r[key])).size!==rows.length;

function missing(issues){
  const error=Error('当前镜场尚不能联合推演，请核对本场配置。');
  error.issues=issues;
  throw error;
}

// Resolve a single authorized site at launch time. All substitutions belong
// to this simulation only. Never write defaults into DT or reuse another site.
export function prepareField(field,{allowInferred=true,singleTruck=false}={}) {
  if(!field?.project_id||!field.site_id)missing(['未指定项目与镜场。']);
  const issues=[],preparation=[];
  const mirrors=array(field.mirrors),roads=array(field.roads),stations=array(field.stations);
  for(const records of [roads,mirrors,stations,field.tower?[field.tower]:[]]){
    if(records.some(r=>r?.site_id!=null&&r.site_id!==field.site_id||
      r?.project_id!=null&&r.project_id!==field.project_id))
      missing(['输入包含其他场区记录，请核对项目及镜场归属。']);
  }
  if(!mirrors.some(xy))issues.push('请在 DT 登记带有本场平面坐标的镜位。');
  else if(invalid(mirrors,'id'))issues.push('请补齐本场镜号并消除重复镜号。');
  if(!roads.length)issues.push('请在 DT 绘制本场主干道、清洗作业道和两端接续路口。');
  else if(invalid(roads,'key'))issues.push('请核对道路标识，避免缺号或重号。');
  if(issues.length)missing(issues);

  let widths=0,broken=0,flows=0;
  const local={...field,
    roads:roads.map(road=>{
      // A bad intermediate fix invalidates the polyline. Filtering just
      // its missing coordinates could bridge a GPS outage.
      if(!Array.isArray(road.points)||road.points.length<2||!road.points.every(xy)){
        broken++;return {...road,enabled:false};
      }
      const infer=allowInferred&&road.enabled&&road.widthM==null;
      if(infer)widths++;
      return {...road,id:road.id??road.key,widthM:infer?4:road.widthM};
    }),
    stations:singleTruck?[]:stations.filter(s=>xy(s)&&s.enabled!==false&&['swap','water'].includes(s.kind)).map(s=>{
      if(s.kind==='water'&&s.fillLPerS==null&&allowInferred){
        flows++;return {...s,fillLPerS:5};
      }
      return s;
    }).filter(s=>s.kind!=='water'||Number.isFinite(s.fillLPerS)&&s.fillLPerS>0)
  };
  if(invalid(local.stations,'id'))missing(['请核对换电站和补水点的编号，每个工位所属站点应有唯一标识。']);
  if(broken)preparation.push('已排除 '+broken+' 段坐标不完整的道路，未跨越断点。');
  if(widths)preparation.push(widths+' 段道路缺少宽度，本次按模板 4 m 试算。');
  if(flows)preparation.push(flows+' 个补水点未标流量，本次按 5 L/s 试算。');
  if(!xy(field.tower))preparation.push('本场未提供塔位，跳过塔位显示与塔周净空校核。');

  const network=buildNetwork(local,{allowInferred,prepare:true});
  const {stats}=network;
  const ledger=Number(field.ledger_count);
  if(Number.isSafeInteger(ledger)&&ledger>0&&ledger!==stats.total){
    preparation.push('台账 '+ledger+' 面，登记镜位 '+stats.total+' 面。仅清洗已定位镜位，请核对台账。');
    stats.total=Math.max(ledger,stats.total);
    stats.uncovered=stats.total-stats.reachable;
  }
  if(!stats.mainRoads)issues.push('请核对已启用主干道的来源、坐标和净宽，车辆要求至少 3.17 m。');
  if(!stats.workRoads)issues.push('请登记可通行的直排作业道或带编号的清洗环道。');
  if(!singleTruck&&!network.stations.some(s=>s.kind==='swap'))issues.push('请在可进出的主路上配置换电站，核实进出直段和镜面净空。');
  if(!singleTruck&&!network.stations.some(s=>s.kind==='water'))issues.push('请在同一连通路网配置带有效注水流量的补水点。');
  if(stats.mainRoads&&stats.workRoads&&(singleTruck||stats.connectedNodes)&&!stats.reachable){
    issues.push('没有可清洗的贯通镜道，请核对两端路口、单行方向、6 m 转弯空间及镜位与作业道的绑定。');
  }
  if(issues.length){
    if(!allowInferred)issues.push('当前关闭推断连接。允许规划试算后，可在符合条件的本场主路生成临时补给位。');
    missing(issues);
  }
  // Single-vehicle trials plan a through bay using the detailed vehicle geometry.
  if(singleTruck)return {network,preparation,roads:local.roads};
  const temporary=network.stations.filter(s=>s.temporary);
  for(const point of temporary)preparation.push('本场主路新增'+point.label+
    (point.kind==='water'?'，流量按 5 L/s 试算':'')+'。仅供本次推演，站坪及通行条件待核实。');
  if(temporary.length===2&&temporary[0].node===temporary[1].node)
    preparation.push('两个临时工位共用同一主路入口，排队分开计算。');
  const excluded=local.stations.length-network.stations.length+temporary.length;
  if(excluded>0)preparation.push(excluded+' 个原有补给点未接入本次通行路网。');
  return {network,preparation};
}
