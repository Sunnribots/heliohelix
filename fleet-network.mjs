// Fleet-scale scheduling on a single DT site. Coordinates are east/north
// metres, snapped once to the export's centimetre precision. Only shared
// vertices and explicitly published DT aliases join. Never interpolate GPS gaps.
const len=(a,b)=>Math.hypot(a.x-b.x,a.y-b.y);
const key=p=>p.x+','+p.y;
const positioned=p=>Number.isFinite(p?.x)&&Number.isFinite(p?.y);
const group=(map,k,item)=>{if(!map.has(k))map.set(k,[]);map.get(k).push(item);};
const confirmed=new Set(['operator_confirmed','image_interpreted','surveyed','measured','verified']);
const main=r=>r.type==='main'||r.role==='main'||r.role==='junction';
const isRing=r=>r.type==='ring'&&r.ring!=null;
const isRow=r=>!main(r)&&!isRing(r)&&(r.type==='work'||r.type==='row'||r.role==='aisle'||r.role==='row');
const rowKey=r=>r.group??r.parent??r.key;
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
// Project parallel passes onto their common normal. Do not use along-row
// mirror spacing or radial spacing when there is no radial layout.
function rowPitch(rows) {
  const offsets=new Map();
  let heading;
  for(const r of rows){
    const a=r.points[0],b=r.points.at(-1);
    if(len(a,b)<1)continue;
    heading??=angle(a,b);
    if(Math.abs(Math.sin(angle(a,b)-heading))>.05)return null;
    const x=(a.x+b.x)/2,y=(a.y+b.y)/2;
    group(offsets,rowKey(r),y*Math.cos(heading)-x*Math.sin(heading));
  }
  const sorted=[...offsets.values()].map(middle).sort((a,b)=>a-b);
  const pitches=sorted.slice(1).map((v,i)=>v-sorted[i]).filter(d=>d>1);
  return middle(pitches)||null;
}
function extent(mirrors,rings,tower,rows) {
  const radii=new Map();
  if(tower)for(const road of rings)for(const p of road.points)group(radii,Number(road.ring),len(p,tower));
  const radius=new Map([...radii].map(([k,v])=>[k,middle(v)]));
  const pitches=[];
  for(const [i,r] of radius)if(radius.has(i-1))pitches.push(r-radius.get(i-1));
  const layout=rows.length?(rings.length?'mixed':'row'):'ring';
  const pitchM=layout==='row'?rowPitch(rows):layout==='ring'?middle(pitches.filter(p=>p>0))||null:null;
  const areaM2=footprint(mirrors);
  return {layout,areaM2,pitchM,estimatedM:pitchM?areaM2/pitchM:null,
    areaSource:'DT 镜心占用的 25 m 网格合计，扣除空格，边界为近似值',
    pitchSource:!pitchM?'本场作业间距缺少统一依据，请分区校核。':
      layout==='row'?'相邻 DT 平行作业道在法向上间隔的中位数，按单排作业':'相邻 DT 环道中位半径之差的中位数，按单排作业'};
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
  // Bound the distance/predecessor tree cache even on very large projects.
  const capacity=Math.max(1,Math.min(768,Math.floor(48*1024*1024/(12*points.length))));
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
    if(cache.size>=capacity)cache.delete(cache.keys().next().value);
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

// As in SOSSIM ringPasses, trace one continuous pass between two actual
// main-road gates. Straight passes may join only within a single DT path.
function workPasses(roads,g,reachable,tower,radius,stats,straight=false) {
  const groups=new Map(),lanes=[];
  for(const r of roads)group(groups,straight?rowKey(r):r.ring,r);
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
        for(let i=runs.length?1:0;i<ps.length;i++)points.push(ps[i]);
        runs.push(e);used.add(e.r);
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
      const sector=straight||!tower?null:['东','东北','北','西北','西','西南','南','东南'][(8+Math.round(angle(tower,centre)*4/Math.PI))%8];
      const lanePoints=fwd?points:reversed;
      const name=straight?'作业道 '+(first.r.label||ring):'第 '+ring+' 环'+(sector?' · '+sector+'段':'');
      lanes.push({id:(straight?'row-':'ring-')+ring+'-'+first.r.id,
        ring:straight?null:Number.isFinite(Number(ring))?Number(ring):ring,sector,
        label:name,points:lanePoints,from:key(lanePoints[0]),to:key(lanePoints.at(-1)),
        lengthM,reversible:fwd&&rev,sourceKeys:[...used].flatMap(r=>straight&&r.parent?[r.key,r.parent]:[r.key]),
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
  const occupied=new Set(mirrors.map(m=>cell(m.x,m.y)));
  for(const lane of lanes){
    owners.set(lane,[]);
    const keys=new Set(lane.sourceKeys);
    let startM=0;
    for(let i=1;i<lane.points.length;i++) {
      const a=lane.points[i-1],b=lane.points[i],d=len(a,b);
      const seg={lane,keys,a,b,d,startM};
      // A long diagonal row should not allocate a table for its entire
      // enclosing rectangle. Index only occupied bins along the segment.
      const steps=Math.ceil(d/64);
      for(let j=0;j<steps;j++){
        const x0=a.x+(b.x-a.x)*j/steps,y0=a.y+(b.y-a.y)*j/steps;
        const x1=a.x+(b.x-a.x)*(j+1)/steps,y1=a.y+(b.y-a.y)*(j+1)/steps;
        for(let x=Math.floor((Math.min(x0,x1)-reachM)/16);x<=Math.floor((Math.max(x0,x1)+reachM)/16);x++)
          for(let y=Math.floor((Math.min(y0,y1)-reachM)/16);y<=Math.floor((Math.max(y0,y1)+reachM)/16);y++){
            const k=x+','+y;
            if(occupied.has(k)&&index.get(k)?.at(-1)!==seg)group(index,k,seg);
          }
      }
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
      if(!direct&&(!allowInferred||linked&&(isRow(linked)||linked.ring!=null&&String(linked.ring)!==String(s.lane.ring))))continue;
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
function candidates(g,reachable,stations,mirrors,tower,limit=8,minimum=160) {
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
    if((tower&&len(p,tower)<100)||stations.some(s=>len(p,s)<35)||clearance(p)<12)continue;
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
    let top=null,score=minimum;
    for(const p of viable) {
      const d=Math.min(...[...stations,...out].filter(s=>s.kind==='swap').map(s=>len(p,s)));
      if(d>score){score=d;top=p;}
    }
    if(!top)break;
    let n=out.length+1;
    while(stations.some(s=>s.id==='swap-candidate-'+n)||out.some(s=>s.id==='swap-candidate-'+n))n++;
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
      if(!e.registered||(!isRing(r)&&!main(r)&&!isRow(r)))continue;
      const start=e.side==='from',p=start?r.points[0]:r.points.at(-1);
      if(key(p)===key(anchor))continue;
      if(!copies.has(r))copies.set(r,{...r,points:r.points.slice(),published:true});
      const points=copies.get(r).points;
      // Retain all measured vertices on wash passes and station nodes. The
      // arterial graph contracts sub-metre junction offsets at a single node,
      // avoiding false steering kinks when checking approach tangent length.
      if(isRing(r)||isRow(r)||stationNodes.has(key(p))) {
        if(start)points.unshift(anchor);else points.push(anchor);
      } else points[start?0:points.length-1]=anchor;
      changed=true;
    }
    if(changed)stats.publishedJunctions++;
  }
  return eligible.map(r=>copies.get(r)??r);
}

// Exact contacts on a long straight main-road segment need a graph vertex.
// Keep the DT polyline as drawn, and never bridge a near miss. Optional
// midpoint samples are planning-only options for a missing service bay.
function splitMain(roads,contacts,midpoints) {
  const bins=new Map();
  for(const p of contacts)group(bins,cell(p.x,p.y),p);
  return roads.map(r=>{
    const points=[r.points[0]];
    for(let i=1;i<r.points.length;i++){
      const a=r.points[i-1],b=r.points[i],dx=b.x-a.x,dy=b.y-a.y,d=len(a,b);
      const n=Math.ceil(d/16),cuts=new Map();
      for(let j=0;j<=n;j++){
        const x=a.x+dx*j/n,y=a.y+dy*j/n;
        for(let u=-1;u<=1;u++)for(let v=-1;v<=1;v++){
          for(const p of bins.get(cell(x+16*u,y+16*v))??[]){
            const t=((p.x-a.x)*dx+(p.y-a.y)*dy)/(d*d);
            if(t>0&&t<1&&Math.hypot(a.x+dx*t-p.x,a.y+dy*t-p.y)<1e-7)cuts.set(t,{x:p.x,y:p.y});
          }
        }
      }
      if(midpoints&&d>=36&&![...cuts.values()].some(p=>len(p,{x:a.x+dx/2,y:a.y+dy/2})<2))
        cuts.set(.5,{x:a.x+dx/2,y:a.y+dy/2});
      for(const [,p] of [...cuts].sort(([a],[b])=>a-b))points.push(p);
      points.push(b);
    }
    return {...r,points:clean(points)};
  });
}

// For sites with no usable depot choose a two-way component by work gates.
// Iterative Kosaraju keeps stack and memory bounded even on long polylines.
function workComponent(g,passes) {
  const marked=new Uint8Array(g.points.length),finish=[];
  const gates=new Set(passes.flatMap(r=>[key(r.points[0]),key(r.points.at(-1))]));
  for(let start=0;start<marked.length;start++)if(!marked[start]){
    const stack=[{node:start,i:0}];
    marked[start]=1;
    while(stack.length){
      const top=stack.at(-1),edge=g.next[top.node][top.i++];
      if(!edge){stack.pop();finish.push(top.node);}
      else if(!marked[edge.to]){marked[edge.to]=1;stack.push({node:edge.to,i:0});}
    }
  }
  let best=new Set(),score=0;
  while(finish.length){
    const start=finish.pop();
    if(!marked[start])continue;
    const component=new Set(),stack=[start];
    marked[start]=0;
    let count=0;
    while(stack.length){
      const node=stack.pop(),k=key(g.points[node]);
      component.add(k);
      if(gates.has(k))count++;
      for(const prev of g.back[node])if(marked[prev]){marked[prev]=0;stack.push(prev);}
    }
    if(count>score||count===score&&component.size>best.size){score=count;best=component;}
  }
  return best;
}

export function buildNetwork(field,{allowInferred=true,vehicleWidthM=3.17,turnRadiusM=6,reachM=6,prepare=false}={}) {
  const tower=positioned(field.tower)?field.tower:null,mirrors=field.mirrors.filter(positioned);
  if(new Set(field.mirrors.map(m=>m.id)).size!==field.mirrors.length)
    throw Error('场内镜号重复');
  const usable=field.roads.filter(r=>r.enabled&&r.widthM>=vehicleWidthM&&
    r.points.length>1&&r.points.every(positioned));
  const polylines=rows=>rows.map(r=>({...r,points:clean(r.points)})).filter(r=>r.points.length>1);
  const eligible=polylines(usable);
  const allRings=eligible.filter(isRing);
  // In mixed layouts some unnumbered links serve only to connect rings.
  // Only count a row alongside rings when it has an explicit mirror binding.
  const bound=new Set(mirrors.map(m=>m.road).filter(id=>id!=null));
  const row=r=>isRow(r)&&(!allRings.length||bound.has(r.key)||bound.has(r.parent));
  const roads=eligible.filter(r=>main(r)&&(allowInferred||confirmed.has(r.evidence)));
  const stats={publishedJunctions:0,total:field.mirrors.length,positioned:mirrors.length,reachable:0,turnRejected:0,blocked:0,
    inferredMirrors:0,unmatchedRoad:0,noThroughLane:0,beyondReach:0,ineligibleRoad:0,
    vehicleWidthM,turnRadiusM,reachM,allowInferred,revision:field.geometry_revision,
    ...extent(mirrors,allRings,tower,eligible.filter(row))};
  const routed=polylines(routingCopies(field,usable,stats));
  const rings=routed.filter(r=>isRing(r)&&(allowInferred||confirmed.has(r.evidence)||r.evidence==='design_per_mirror'));
  const rows=routed.filter(r=>row(r)&&(allowInferred||confirmed.has(r.evidence)||r.evidence==='design_per_mirror'));
  const mains=routed.filter(r=>main(r)&&(allowInferred||confirmed.has(r.evidence)));
  const points=new Set(mains.flatMap(r=>r.points.map(key)));
  const service=field.stations.filter(s=>['water','swap'].includes(s.kind));
  const workContacts=rows.length?[...rows,...rings]:[];
  // Raw snapshots require an explicit graph vertex. Only the on-demand
  // preparation step may insert a station lying exactly on an existing edge.
  const contacts=[...(prepare?service:[]),...workContacts.flatMap(r=>[r.points[0],r.points.at(-1)])]
    .filter(p=>!points.has(key(p)));
  const synthesize=prepare&&allowInferred;
  const missing=['swap','water'].some(kind=>!service.some(s=>s.kind===kind&&points.has(key(s))));
  const g=mainGraph(contacts.length||missing&&synthesize?splitMain(mains,contacts,missing&&synthesize):mains);
  const depot=service.find(s=>s.kind==='swap'&&g.ids.has(key(s)));
  const connected=depot?g.component(key(depot)):synthesize?workComponent(g,[...rings,...rows]):new Set();
  const stations=service.filter(s=>connected.has(key(s)))
    .map(s=>({...s,node:key(s),label:s.label||((s.kind==='swap'?'换电站 ':'补水点 ')+s.id),
      evidence:'本场 DT · '+(s.evidence||'来源待核实')}));
  stats.mainRoads=roads.length;
  stats.workRoads=rows.length+rings.length;
  stats.connectedNodes=connected.size;
  if(synthesize&&['swap','water'].some(kind=>!stations.some(s=>s.kind===kind))){
    const options=candidates(g,connected,stations,mirrors,tower,2,35);
    for(const kind of ['swap','water']){
      if(stations.some(s=>s.kind===kind))continue;
      // A small field can use the same road entrance for two different
      // simulated service bays. Their reservations and queues stay separate.
      const location=options.shift()||stations.find(s=>s.temporary);
      if(!location)continue;
      const {x,y,node}=location;
      let id='temporary-'+kind;
      while(stations.some(s=>s.id===id))id+='-1';
      stations.push({x,y,node,id,kind,temporary:true,label:kind==='swap'?'临时换电站':'临时补水点',
        evidence:'仿真临时位 · 按本场主路进出直段和镜心净空初筛，站坪待核实',
        ...(kind==='water'?{fillLPerS:5}:{})});
    }
  }
  const passes=workPasses(rings,g,connected,tower,turnRadiusM,stats)
    .concat(workPasses(rows,g,connected,tower,turnRadiusM,stats,true));
  const lanes=assign(passes,mirrors,field.roads,allowInferred,reachM,stats);
  lanes.sort((a,b)=>a.ring-b.ring||a.id.localeCompare(b.id));
  stats.reachable=lanes.reduce((s,l)=>s+l.mirrorIds.length,0);
  stats.uncovered=stats.total-stats.reachable;
  stats.traversalM=lanes.reduce((s,l)=>s+l.lengthM,0);
  stats.lanes=lanes.length;
  stats.rings=new Set(lanes.map(l=>l.ring).filter(id=>id!=null)).size;
  stats.rows=lanes.filter(l=>l.ring==null).length;
  const labels=new Map();
  for(const lane of lanes)group(labels,lane.label,lane);
  for(const group of labels.values())if(group.length>1)group.forEach((l,i)=>l.label+=' '+(i+1));
  const assigned=new Set(lanes.flatMap(l=>l.mirrorIds));
  stats.reachableAreaM2=footprint(mirrors.filter(m=>assigned.has(m.id)));
  stats.reachableEstimatedM=stats.pitchM?stats.reachableAreaM2/stats.pitchM:null;
  const title=[field.project_name,field.site_name].filter(Boolean).join(' · ');
  stats.source=(title?title+' · ':'')+'SOSSIM DT'+(stats.revision!=null?' V'+stats.revision:'')+'。'+
    (allowInferred?'含规划接续及 DT 发布的同名锚点推断连接（≤0.5 m，'+stats.publishedJunctions+' 处），按位置推断归道 '+stats.inferredMirrors+' 面。':'关闭推断接续，仅采用可核对的主路与已登记的作业道。')+
    '按车宽 '+vehicleWidthM+' m、路口转弯半径 '+turnRadiusM+' m、镜心距道 '+reachM+' m 初筛，未验证实车扫掠和逐镜接触。';
  const swapCandidates=allowInferred?candidates(g,connected,stations,mirrors,tower):[];
  const gapCells=new Map();
  for(const {x,y,id} of mirrors)if(!assigned.has(id)){
    const p={x:25*(Math.floor(x/25)+.5),y:25*(Math.floor(y/25)+.5)};
    const cell=key(p);
    if(!gapCells.has(cell))gapCells.set(cell,{...p,count:0});
    gapCells.get(cell).count++;
  }
  return {gapCells,lanes,stations,swapCandidates,roads,tower,stats,revision:stats.revision,path:g.path,distance:g.distance};
}
