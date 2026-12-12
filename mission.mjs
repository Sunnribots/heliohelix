// A work order contains task IDs and lane addresses, never panel poses.
// Only the directed corridor exported by SOSSIM is traversable. Lines on
// the surrounding overview map are not evidence for an extra connection.
const length=(a,b)=>Math.hypot(a.x-b.x,a.y-b.y);
const label=s=>s.ringId==null?s.id:'第 '+s.ringId+' 环';
export function laneCatalog(scene) {
  const road=scene.road??{},end=scene.route.reduce((m,p,i)=>i?m+length(scene.route[i-1],p):0,0);
  const rows=road.workSections?.length?road.workSections:[{id:road.id??'作业镜道',fromM:0}];
  return rows.map((s,i)=>{
    const toM=rows[i+1]?.fromM??end;
    const ids=s.kind==='transit'?[]:scene.mirrors.filter(m=>m.workSection?m.workSection===s.id:
      rows.length===1 || (m.stationM>=s.fromM && (m.stationM<toM || i===rows.length-1 && m.stationM===toM))).map(m=>m.id);
    return {...s,toM,label:label(s),ids};
  });
}
export function missionConfig(input={},scene) {
  const {mode='continuous',washed=[],blocked=[],completedIds=[]}=input;
  if(!['continuous','find'].includes(mode) || typeof input!=='object'||Array.isArray(input))throw Error('未知作业调度方式');
  const rows=laneCatalog(scene);
  const checked=(values,valid)=>{
    if(!Array.isArray(values)||values.some(v=>!valid.has(v)))throw Error('工单中的镜道或镜号与场景不符');
    return Object.freeze([...new Set(values)]);
  };
  return Object.freeze({mode,washed:checked(washed,new Set(rows.filter(r=>r.ids.length).map(r=>r.id))),
    blocked:checked(blocked,new Set(rows.map(r=>r.id))),completedIds:checked(completedIds,new Set(scene.mirrors.map(m=>m.id)))});
}

// Reject an untraversable link even if the next rows happen to touch in XY.
function unavailable(scene,rows,blocked,start,end) {
  const {road,vehicle,route}=scene;
  if(road?.previewOnly)return '规划回放线未确认可作业';
  for(const s of rows) {
    if(s.toM<=start || s.fromM>=end)continue;
    if(blocked.has(s.id)||s.enabled===false || s.direction==='reverse')return s.label+' 禁行';
    if(s.kind==='transit' && Array.isArray(s.sourceIds) && !s.sourceIds.length)return s.label+' 缺少连接依据';
    const width=s.width??road?.width;
    if(!Number.isFinite(width)||width<vehicle.transportWidth)return s.label+' 通行净宽不足或未知';
  }
  let station=0;
  for(let i=1;i<route.length-1;i++){
    const a=route[i-1],b=route[i],c=route[i+1],ab=length(a,b),bc=length(b,c);
    station+=ab;
    if(station<start || station>end)continue;
    const twiceArea=Math.abs((b.x-a.x)*(c.y-a.y)-(b.y-a.y)*(c.x-a.x));
    const turn=(b.x-a.x)*(c.x-b.x)+(b.y-a.y)*(c.y-b.y);
    if(turn<0 || twiceArea*2*(vehicle.drive.minTurnRadiusM??6)>ab*bc*length(a,c)+1e-6)return '连接段转弯空间不足';
  }
  return null;
}

export class LaneMission {
  constructor(scene) {
    this.scene=scene;
    this.rows=laneCatalog(scene);
    const opt=missionConfig(scene.mission,scene);
    this.closed=new Set(opt.blocked);
    this.done=new Set(opt.completedIds);
    for(const row of this.rows)if(opt.washed.includes(row.id))for(const id of row.ids)this.done.add(id);
    this.tried=new Set();
    this.active=null;
  }
  find(meters) {
    const candidates=[],rejected=[];
    for(const row of this.rows) {
      if(!row.ids.length || this.tried.has(row.id))continue;
      const ids=row.ids.filter(id=>!this.done.has(id));
      if(!ids.length)continue;
      const reason=row.fromM<meters-.03?'入口已驶过':unavailable(this.scene,this.rows,this.closed,meters,row.toM);
      if(reason){rejected.push(row.label+' · '+reason);continue;}
      const via=this.rows.filter(s=>s.fromM<row.fromM && s.toM>meters).map(s=>s.label);
      candidates.push({...row,ids,via,distanceM:Math.max(0,row.fromM-meters)});
    }
    this.reason=rejected[0]??'当前通路没有待洗镜道';
    return candidates.sort((a,b)=>a.distanceM-b.distanceM || a.toM-b.toM)[0]??null;
  }
  select(meters) {
    this.active=this.find(meters);
    if(this.active)this.tried.add(this.active.id);
    return this.active;
  }
  summary(meters,finished) {
    const a=this.active;
    if(!a)return {reason:this.reason,label:'无可达任务',count:0,washed:0};
    return {id:a.id,ids:a.ids,label:a.label,fromM:a.fromM,toM:a.toM,count:a.ids.length,
      remainingM:Math.max(0,a.fromM-meters),via:a.via,washed:a.ids.filter(id=>finished.has(id)).length};
  }
}
