// Fleet-scale scheduling on the Delingha DT. Coordinates are east/north
// metres, snapped once to the export's centimetre precision. Only shared
// vertices and explicitly published DT aliases join. Never interpolate GPS gaps.
const len=(a,b)=>Math.hypot(a.x-b.x,a.y-b.y);
const key=p=>p.x+','+p.y;
const positioned=p=>Number.isFinite(p?.x)&&Number.isFinite(p?.y);
const group=(map,k,item)=>{if(!map.has(k))map.set(k,[]);map.get(k).push(item);};
const confirmed=new Set(['operator_confirmed','image_interpreted','surveyed','measured','verified']);
const main=r=>r.type==='main'||r.role==='main'||r.role==='junction';
const isRing=r=>r.type==='ring'&&r.ring!=null;
const clean=points=>points.filter((p,i)=>!i||key(p)!==key(points[i-1]));
const metres=points=>points.reduce((s,p,i)=>s+(i?len(points[i-1],p):0),0);
const angle=(a,b)=>Math.atan2(b.y-a.y,b.x-a.x);
const wrap=x=>Math.atan2(Math.sin(x),Math.cos(x));
const middle=nums=>nums.sort((a,b)=>a-b)[Math.floor(nums.length/2)]??0;

// Mirror-centre footprint estimate independent of road lengths: count occupied
// 25 m cells only. No credits for empty cells (tower, voids, perimeter). Compare
// to the median radial pitch of adjacent DT work rings, not along-row spacing.
function footprint(mirrors) {
  return new Set(mirrors.map(p=>Math.floor(p.x/25)+','+Math.floor(p.y/25))).size*625;
}
function extent(mirrors,rings,tower) {
  const radii=new Map();
  for(const road of rings)for(const p of road.points)group(radii,Number(road.ring),len(p,tower));
  const radius=new Map([...radii].map(([k,v])=>[k,middle(v)]));
  const pitches=[];
  for(const [i,r] of radius)if(radius.has(i-1))pitches.push(r-radius.get(i-1));
  const pitchM=middle(pitches.filter(p=>p>0));
  const areaM2=footprint(mirrors);
  return {areaM2,pitchM,estimatedM:pitchM?areaM2/pitchM:null,
    areaSource:'DT 镜心占用的 25 m 网格合计，扣除空格，边界为近似值',
    pitchSource:'相邻 DT 环道中位半径之差的中位数，按单排作业'};
}

// Numeric IDs keep a per-origin shortest-path tree compact. The scheduler can
// score thousands of offers without reconstructing their actual routes.
function mainGraph(roads) {
  const ids=new Map(),points=[],next=[],back=[];
  function add(p) {
    const k=key(p);
    if(!ids.has(k)){ids.set(k,points.length);points.push(p);next.push([]);back.push([]);}
    return ids.get(k);
  }
  const connect=(a,b,d)=>{next[a].push({to:b,d});back[b].push(a);};
  for(const r of roads) {
    let a=add(r.points[0]);
    for(const p of r.points.slice(1)) {
      const b=add(p);
      if(a!==b){
        const d=len(points[a],p);
        connect(a,b,d);
        if(!r.oneWay)connect(b,a,d);
      }
      a=b;
    }
  }
  const cache=new Map();
  function shortest(source) {
    if(cache.has(source))return cache.get(source);
    const start=ids.get(source);
    if(start===undefined)return null;
    const d=new Float64Array(points.length).fill(Infinity),prev=new Int32Array(points.length).fill(-1);
    // The road network consists mostly of long chains with a small intersection
    // frontier. Select the closest tentative label, never Euclidean shortcuts.
    const open=new Set([start]);d[start]=0;
    while(open.size) {
      let u=-1;
      for(const i of open)if(u===-1||d[i]<d[u])u=i;
      open.delete(u);
      for(const {to,d:cost} of next[u])if(d[u]+cost<d[to]) {
        d[to]=d[u]+cost;prev[to]=u;open.add(to);
      }
    }
    if(cache.size>=768)cache.delete(cache.keys().next().value);
    cache.set(source,{d,prev});return {d,prev};
  }
  function distance(a,b) {return shortest(a)?.d[ids.get(b)]??Infinity;}
  function path(a,b) {
    const lengthM=distance(a,b);
    if(!Number.isFinite(lengthM))return null;
    const {prev}=shortest(a),legs=[];
    for(let n=ids.get(b);n>=0;n=prev[n])legs.push(points[n]);
    return {lengthM,points:legs.reverse()};
  }
  function component(origin) {
    const start=ids.get(origin),backward=new Set();
    if(start===undefined)return backward;
    backward.add(start);
    for(const v of backward)for(const u of back[v])backward.add(u);
    const reach=shortest(origin);
    return new Set([...backward].filter(i=>Number.isFinite(reach.d[i])).map(i=>key(points[i])));
  }
  return {next,back,points,ids,path,distance,component};
}

// A planning check of tangent space, not a swept-volume certification. Walk
// along each actual arm of the junction for enough unobstructed chord length.
function approaches(g,node,outgoing,reachable) {
  const origin=g.ids.get(node),p=g.points[origin],ends=[];
  function follow(prev,n,heading,travel,depth) {
    if(!reachable.has(key(g.points[n])))return;
    const d=len(g.points[prev],g.points[n]);
    if(travel+d>=20 || depth>=10) {ends.push(g.points[n]);return;}
    const ahead=outgoing?g.next[n].map(e=>e.to):g.back[n];
    let extended=false;
    for(const v of ahead)if(v!==prev&&Math.abs(wrap(angle(g.points[n],g.points[v])-heading))<.28){
      extended=true;follow(n,v,heading,travel+d,depth+1);
    }
    if(!extended)ends.push(g.points[n]);
  }
  const adj=outgoing?g.next[origin].map(e=>e.to):g.back[origin];
  for(const v of adj)follow(origin,v,angle(p,g.points[v]),0,0);
  return ends;
}
function canTurn(g,points,exit,reachable,radius) {
  const end=points[0],look=points.find(p=>len(p,end)>=10)??points.at(-1);
  return approaches(g,key(end),exit,reachable).some(arm=>{
    const delta=Math.abs(wrap(angle(arm,end)-angle(end,look)));
    return delta<Math.PI-.01&&radius*Math.tan(delta/2)<=Math.min(len(arm,end),len(look,end));
  });
}

// As in SOSSIM ringPasses, trace one whole ring section between consecutive
// main-road gates, suppressing DT drawing seams inside the same ring.
function ringPasses(rings,g,reachable,tower,radius,stats) {
  const groups=new Map(),lanes=[];
  for(const r of rings)group(groups,r.ring,r);
  for(const [ring,parts] of groups) {
    const links=new Map(),seen=new Set();
    for(const r of parts) {
      const a=key(r.points[0]),b=key(r.points.at(-1));
      if(a===b)continue;
      group(links,a,{r,rev:false,to:b});group(links,b,{r,rev:true,to:a});
    }
    for(const [from,edges] of links)if(reachable.has(from))for(const first of edges) {
      if(seen.has(first.r))continue;
      const runs=[],used=new Set(),points=[];
      let e=first;
      while(e&&!used.has(e.r)&&!seen.has(e.r)) {
        const ps=e.rev?e.r.points.slice().reverse():e.r.points;
        points.push(...ps.slice(runs.length?1:0));runs.push(e);used.add(e.r);
        if(reachable.has(e.to))break;
        const choices=links.get(e.to).filter(c=>!used.has(c.r));
        e=choices.length===1?choices[0]:null;
      }
      const to=runs.at(-1).to;
      if(!reachable.has(to)||from===to)continue;
      for(const r of used)seen.add(r);
      const lengthM=metres(points);
      if(lengthM<12)continue;
      const reversed=points.slice().reverse();
      const fwd=runs.every(e=>!e.rev||!e.r.oneWay)&&canTurn(g,points,false,reachable,radius)&&canTurn(g,reversed,true,reachable,radius);
      const rev=runs.every(e=>e.rev||!e.r.oneWay)&&canTurn(g,reversed,false,reachable,radius)&&canTurn(g,points,true,reachable,radius);
      if(!fwd&&!rev){stats.turnRejected++;continue;}
      const centre=points[Math.floor(points.length/2)];
      const sector=['东','东北','北','西北','西','西南','南','东南'][(8+Math.round(angle(tower,centre)*4/Math.PI))%8];
      const lanePoints=fwd?points:reversed;
      lanes.push({id:'ring-'+ring+'-'+first.r.id,ring:Number(ring),sector,
        label:'第 '+ring+' 环 · '+sector+'段',points:lanePoints,from:key(lanePoints[0]),to:key(lanePoints.at(-1)),
        lengthM,reversible:fwd&&rev,sourceKeys:[...used].map(r=>r.key),
        inferred:[...used].some(r=>r.published||(!confirmed.has(r.evidence)&&r.evidence!=='design_per_mirror')),
        mirrorIds:[],mirrorOffsetsM:[]});
    }
  }
  return lanes;
}

const cell=(x,y)=>Math.floor(x/16)+','+Math.floor(y/16);
function assign(lanes,mirrors,roads,allowInferred,reachM,stats) {
  const index=new Map(),byRoad=new Map(roads.map(r=>[r.key,r])),owners=new Map();
  const admitted=new Set(lanes.flatMap(l=>l.sourceKeys));
  for(const lane of lanes){
    owners.set(lane,[]);
    const keys=new Set(lane.sourceKeys);
    let startM=0;
    for(let i=1;i<lane.points.length;i++) {
      const a=lane.points[i-1],b=lane.points[i],d=len(a,b);
      const seg={lane,keys,a,b,d,startM};
      for(let x=Math.floor((Math.min(a.x,b.x)-reachM)/16);x<=Math.floor((Math.max(a.x,b.x)+reachM)/16);x++)
        for(let y=Math.floor((Math.min(a.y,b.y)-reachM)/16);y<=Math.floor((Math.max(a.y,b.y)+reachM)/16);y++)group(index,x+','+y,seg);
      startM+=d;
    }
  }
  for(const m of mirrors) {
    if(m.review==='blocked'){stats.blocked++;continue;}
    const linked=byRoad.get(m.road);
    if(linked&&(!linked.enabled||linked.widthM<stats.vehicleWidthM)){stats.ineligibleRoad++;continue;}
    let best=null;
    for(const s of index.get(cell(m.x,m.y))??[]) {
      const direct=s.keys.has(m.road);
      if(!direct&&(!allowInferred||linked&&linked.ring!=null&&Number(linked.ring)!==s.lane.ring))continue;
      const {a,b,d}=s,dx=b.x-a.x,dy=b.y-a.y;
      const t=Math.max(0,Math.min(1,((m.x-a.x)*dx+(m.y-a.y)*dy)/(d*d)));
      const gap=Math.hypot(m.x-a.x-t*dx,m.y-a.y-t*dy);
      if(gap>reachM)continue;
      const score=gap+(direct?0:reachM+1);
      if(!best||score<best.score)best={s,score,gap,direct,at:s.startM+t*d};
    }
    if(!best) {
      if(!linked)stats.unmatchedRoad++;
      else if(!admitted.has(m.road))stats.noThroughLane++;
      else stats.beyondReach++;
      continue;
    }
    if(!best.direct)stats.inferredMirrors++;
    owners.get(best.s.lane).push({id:m.id,at:best.at});
  }
  for(const [lane,matches] of owners) {
    matches.sort((a,b)=>a.at-b.at);
    lane.mirrorIds=matches.map(m=>m.id);
    lane.mirrorOffsetsM=matches.map(m=>m.at);
  }
  return lanes.filter(l=>l.mirrorIds.length);
}

// Additional station locations are planning candidates only. Screen a straight
// main-road approach and exit plus a conservative 8.2 x 14 m bay envelope
// with 3.4 m of extra radial clearance for full mirror half-diagonals.
function candidates(g,reachable,stations,mirrors,tower,limit=8) {
  const bins=new Map(),out=[];
  for(const m of mirrors)group(bins,cell(m.x,m.y),m);
  function clearance(p) {
    let d=Infinity;
    for(let i=-1;i<=1;i++)for(let j=-1;j<=1;j++)
      for(const m of bins.get(cell(p.x+i*16,p.y+j*16))??[])d=Math.min(d,len(p,m));
    return Math.min(d,16);
  }
  const viable=[];
  for(const node of reachable) {
    const p=g.points[g.ids.get(node)];
    if(len(p,tower)<100||stations.some(s=>len(p,s)<35)||clearance(p)<12)continue;
    const before=approaches(g,node,false,reachable),after=approaches(g,node,true,reachable);
    function clear(a) {
      if(len(p,a)<16)return false;
      const heading=angle(p,a);
      for(let t=2;t<=16;t+=2)
        if(clearance({x:p.x+t*Math.cos(heading),y:p.y+t*Math.sin(heading)})<8)return false;
      return true;
    }
    if(!before.some(a=>clear(a)&&after.some(b=>Math.abs(wrap(angle(a,p)-angle(p,b)))<.12&&clear(b))))continue;
    viable.push({...p,node});
  }
  while(out.length<limit&&viable.length) {
    let top=null,score=160;
    for(const p of viable) {
      const d=Math.min(...[...stations,...out].filter(s=>s.kind==='swap').map(s=>len(p,s)));
      if(d>score){score=d;top=p;}
    }
    if(!top)break;
    const n=out.length+1;
    out.push({...top,id:'swap-candidate-'+n,label:'换电候选位 '+n,kind:'swap',
      evidence:'仿真候选 · 主路双向接续与镜心净空初筛，实际路幅及站坪待核实',candidate:true});
  }
  return out;
}

// The exporter groups named DT endpoints by their published millimetre
// routing anchor. Apply the limit to the original (unrounded) offsets. Keep
// map polylines intact, and never create a junction from proximity alone.
function routingCopies(field,eligible,stats) {
  if(!stats.allowInferred)return eligible;
  const byRoad=new Map(eligible.map(r=>[r.key,r]));
  const stationNodes=new Set(field.stations.map(key));
  const copies=new Map();
  for(const junction of field.publishedJunctions??[]) {
    if(!junction.name||!positioned(junction))continue;
    const ends=junction.ends.filter(e=>{
      const r=byRoad.get(e.road);
      if(!r||!['from','to'].includes(e.side)||!(e.gapM>=0&&e.gapM<=.5))return false;
      const p=e.side==='from'?r.points[0]:r.points.at(-1);
      // Two points rounded independently to centimetres may differ by 1.42 cm.
      return Math.abs(len(p,junction)-e.gapM)<.015;
    });
    if(!ends.some(e=>e.registered)||new Set(ends.map(e=>e.road)).size<2)continue;
    const anchor={x:junction.x,y:junction.y};
    let changed=false;
    for(const e of ends) {
      const r=byRoad.get(e.road);
      if(!e.registered||(!isRing(r)&&!main(r)))continue;
      const start=e.side==='from',p=start?r.points[0]:r.points.at(-1);
      if(key(p)===key(anchor))continue;
      if(!copies.has(r))copies.set(r,{...r,points:r.points.slice(),published:true});
      const points=copies.get(r).points;
      // Retain all measured vertices on wash passes and station nodes. The
      // arterial graph contracts sub-metre junction offsets at a single node,
      // avoiding false steering kinks when checking approach tangent length.
      if(isRing(r)||stationNodes.has(key(p))) {
        if(start)points.unshift(anchor);else points.push(anchor);
      } else points[start?0:points.length-1]=anchor;
      changed=true;
    }
    if(changed)stats.publishedJunctions++;
  }
  return eligible.map(r=>copies.get(r)??r);
}

export function buildNetwork(field,{allowInferred=true,vehicleWidthM=3.17,turnRadiusM=6,reachM=6}={}) {
  const tower=field.tower,mirrors=field.mirrors.filter(positioned);
  if(!positioned(tower)||new Set(field.mirrors.map(m=>m.id)).size!==field.mirrors.length)
    throw Error('塔位无效或场内镜号重复');
  const usable=field.roads.filter(r=>r.enabled&&r.widthM>=vehicleWidthM&&
    r.points.length>1&&r.points.every(positioned));
  const polylines=rows=>rows.map(r=>({...r,points:clean(r.points)})).filter(r=>r.points.length>1);
  const eligible=polylines(usable);
  const allRings=eligible.filter(isRing);
  const roads=eligible.filter(r=>main(r)&&(allowInferred||confirmed.has(r.evidence)));
  const stats={publishedJunctions:0,total:field.mirrors.length,positioned:mirrors.length,reachable:0,turnRejected:0,blocked:0,
    inferredMirrors:0,unmatchedRoad:0,noThroughLane:0,beyondReach:0,ineligibleRoad:0,
    vehicleWidthM,turnRadiusM,reachM,allowInferred,revision:field.geometry_revision,
    ...extent(mirrors,allRings,tower)};
  const routed=polylines(routingCopies(field,usable,stats));
  const rings=routed.filter(r=>isRing(r)&&(allowInferred||confirmed.has(r.evidence)||r.evidence==='design_per_mirror'));
  const g=mainGraph(routed.filter(r=>main(r)&&(allowInferred||confirmed.has(r.evidence))));
  const depot=field.stations.find(s=>s.kind==='swap'&&g.ids.has(key(s)));
  const connected=depot?g.component(key(depot)):new Set();
  const stations=field.stations.filter(s=>['water','swap'].includes(s.kind)&&connected.has(key(s)))
    .map(s=>({...s,node:key(s),label:s.kind==='swap'?'南侧换电站（规划）':s.label,
      evidence:'本场 DT 规划点 · '+s.evidence}));
  const passes=ringPasses(rings,g,connected,tower,turnRadiusM,stats);
  const lanes=assign(passes,mirrors,field.roads,allowInferred,reachM,stats);
  lanes.sort((a,b)=>a.ring-b.ring||a.id.localeCompare(b.id));
  stats.reachable=lanes.reduce((s,l)=>s+l.mirrorIds.length,0);
  stats.uncovered=stats.total-stats.reachable;
  stats.traversalM=lanes.reduce((s,l)=>s+l.lengthM,0);
  stats.lanes=lanes.length;
  stats.rings=new Set(lanes.map(l=>l.ring)).size;
  const labels=new Map();
  for(const lane of lanes)group(labels,lane.label,lane);
  for(const group of labels.values())if(group.length>1)group.forEach((l,i)=>l.label+=' '+(i+1));
  const assigned=new Set(lanes.flatMap(l=>l.mirrorIds));
  stats.reachableAreaM2=footprint(mirrors.filter(m=>assigned.has(m.id)));
  stats.reachableEstimatedM=stats.pitchM?stats.reachableAreaM2/stats.pitchM:null;
  stats.source='德令哈 50 MW · SOSSIM DT V'+stats.revision+'。'+
    (allowInferred?'含规划接续及 DT 发布的同名锚点推断连接（≤0.5 m，'+stats.publishedJunctions+' 处），按位置推断归道 '+stats.inferredMirrors+' 面。':'关闭推断接续，保留设计环道。')+
    '按车宽 '+vehicleWidthM+' m、路口转弯半径 '+turnRadiusM+' m、镜心距道 '+reachM+' m 初筛，未验证实车扫掠和逐镜接触。';
  const swapCandidates=candidates(g,connected,stations,mirrors,tower);
  const gapCells=new Map();
  for(const {x,y,id} of mirrors)if(!assigned.has(id)){
    const p={x:25*(Math.floor(x/25)+.5),y:25*(Math.floor(y/25)+.5)};
    const cell=key(p);
    if(!gapCells.has(cell))gapCells.set(cell,{...p,count:0});
    gapCells.get(cell).count++;
  }
  return {gapCells,lanes,stations,swapCandidates,roads,tower,stats,revision:stats.revision,path:g.path,distance:g.distance};
}
