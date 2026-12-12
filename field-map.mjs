import {routePose} from './scene.mjs';

const ink='#214336',primary='#137150',trunk='#b26a32',glass='#2d659c';
const accessColor='#885788',exitColor='#007f95';
const font='12px HelioCJK, system-ui, sans-serif';

function path(points) {
  const line=new Path2D();
  line.moveTo(points[0].x,points[0].y);
  for(const p of points.slice(1))line.lineTo(p.x,p.y);
  return line;
}

function extendBounds(bounds,points) {
  for(const p of points) {
    bounds.left=Math.min(bounds.left,p.x);
    bounds.right=Math.max(bounds.right,p.x);
    bounds.bottom=Math.min(bounds.bottom,p.y);
    bounds.top=Math.max(bounds.top,p.y);
  }
  return bounds;
}

// Keep the source XY plane (east, north) for every road. Build each stroke
// once so a vehicle update only moves the map underneath the cursor.
function network(roads,route,roadId,tower,samples,stations) {
  const layers=[new Path2D(),new Path2D(),new Path2D(),new Path2D()];
  const rings=new Map();
  const bounds=extendBounds({left:Infinity,right:-Infinity,top:-Infinity,bottom:Infinity},route);
  for(const s of stations)extendBounds(bounds,s.access);
  extendBounds(bounds,stations.map(s=>s.bay));
  const accessBounds={...bounds};
  for(const s of stations)extendBounds(bounds,s.exit??[]);
  // A route overview should show the full supply journey but not zoom out
  // to fit a distant tower or a long background road.
  const workBounds={...bounds};
  if(tower)extendBounds(bounds,[tower]);
  extendBounds(bounds,samples);
  for(const road of roads) {
    extendBounds(bounds,road.points);
    const layer=(road.kind==='main'?2:0)+(road.planned?0:1);
    if(road.id!==roadId)layers[layer].addPath(path(road.points));
    if(!road.ringId || road.kind==='main')continue;
    if(!rings.has(road.ringId))rings.set(road.ringId,[]);
    const labels=rings.get(road.ringId);
    // Short intervals provide alternative label sites when adjacent rings
    // converge. Draw a single number per visible ring, including split arcs.
    for(let i=1;i<road.points.length;i++) {
      const a=road.points[i-1],b=road.points[i];
      const n=Math.min(80,Math.max(1,Math.ceil(Math.hypot(b.x-a.x,b.y-a.y)/10)));
      for(let j=0;j<n;j++)labels.push({x:a.x+(b.x-a.x)*j/n,y:a.y+(b.y-a.y)*j/n});
    }
  }
  layers.push(path(route));
  return {layers,rings,bounds,workBounds,accessBounds};
}

// Split the drive at the controller's XY chainages, even when a section
// begins between two source vertices. No shortcut across a curved exit.
function sectionPaths(route,sections) {
  const wash=new Path2D(),transit=new Path2D();
  let index=0,meters=0;
  const current=()=>sections[index]?.kind==='transit'?transit:wash;
  current().moveTo(route[0].x,route[0].y);
  for(let i=1;i<route.length;i++) {
    const a=route[i-1],b=route[i],len=Math.hypot(b.x-a.x,b.y-a.y);
    if(!len)continue;
    while(sections[index+1]?.fromM<=meters+len) {
      const t=(sections[index+1].fromM-meters)/len;
      const x=a.x+(b.x-a.x)*t,y=a.y+(b.y-a.y)*t;
      current().lineTo(x,y);
      index++;
      current().moveTo(x,y);
    }
    current().lineTo(b.x,b.y);
    meters+=len;
  }
  return {wash,transit};
}

function projection(pose,bounds,width,height,radius) {
  let x=pose.x,y=pose.y,scale=Math.min(width,height)/(2*radius);
  if(!radius) {
    x=(bounds.left+bounds.right)/2;
    y=(bounds.bottom+bounds.top)/2;
    scale=Math.min((width-48)/Math.max(1,bounds.right-bounds.left),
      (height-38)/Math.max(1,bounds.top-bounds.bottom));
  }
  const dx=width/2-x*scale,dy=height/2+y*scale;
  return {scale,dx,dy,project:p=>({x:dx+p.x*scale,y:dy-p.y*scale})};
}

function stroke(ctx,line,color,width,dash=[]) {
  ctx.strokeStyle=color;
  ctx.lineWidth=width;
  ctx.setLineDash(dash);
  ctx.stroke(line);
}

function label(ctx,text,x,y,color) {
  ctx.lineWidth=3;
  ctx.strokeStyle='#f6f8f2';
  ctx.strokeText(text,x,y);
  ctx.fillStyle=color;
  ctx.fillText(text,x,y);
}

function numbers(ctx,rings,selected,project,w,h,reserved) {
  const ordered=[...rings].sort(([a],[b])=>Number(b===selected)-Number(a===selected));
  for(const [id,candidates] of ordered) {
    let best=null,margin=Infinity;
    for(const site of candidates) {
      const p=project(site);
      if(p.x<13 || p.x>w-13 || p.y<9 || p.y>h-9)continue;
      const score=Math.min(p.x,w-p.x,p.y,h-p.y);
      if(score>=margin || reserved.some(r=>Math.abs(p.x-r.x)<r.width && Math.abs(p.y-r.y)<r.height))continue;
      best=p;
      margin=score;
    }
    if(!best)continue;
    label(ctx,id,best.x,best.y,id===selected?primary:'#466258');
    reserved.push({...best,width:26,height:15});
  }
}

function arrow(ctx,x,y,angle,color,size=1) {
  ctx.save();
  ctx.translate(x,y);
  ctx.rotate(angle);
  ctx.scale(size,size);
  ctx.beginPath();
  ctx.moveTo(10,0);ctx.lineTo(-7,-6);ctx.lineTo(-4,0);ctx.lineTo(-7,6);ctx.closePath();
  ctx.lineWidth=3;ctx.strokeStyle='white';ctx.stroke();
  ctx.fillStyle=color;ctx.fill();
  ctx.restore();
}

function towerPin(ctx,position,vehicle,w,h) {
  const dx=position.x-vehicle.x,dy=position.y-vehicle.y;
  const visible=position.x>17 && position.x<w-17 && position.y>12 && position.y<h-12;
  if(!visible) {
    // Unlike the local follow view, the work overview is not car-centred.
    const k=Math.min(1,dx?(dx>0?w-14-vehicle.x:vehicle.x-14)/Math.abs(dx):Infinity,
      dy?(dy>0?h-14-vehicle.y:vehicle.y-14)/Math.abs(dy):Infinity);
    position={x:vehicle.x+dx*k,y:vehicle.y+dy*k};
    arrow(ctx,position.x,position.y,Math.atan2(dy,dx),trunk);
  } else {
    ctx.beginPath();
    ctx.arc(position.x,position.y,6,0,2*Math.PI);
    ctx.fillStyle=trunk;ctx.fill();
    ctx.strokeStyle='white';ctx.lineWidth=2;ctx.stroke();
  }
  const tx=position.x+(position.x<w/2?30:-30);
  label(ctx,'集热塔',tx,position.y,'#854515');
  return {...position,width:57,height:18};
}

// Walk along the directed exit, spacing arrows in screen pixels independently
// of the number of DT vertices. Short segments carry over to the next bend.
function returnArrows(ctx,points,project,w,h,reserved) {
  if(!points?.length)return;
  let a=project(points[0]),next=34;
  for(let i=1;i<points.length;i++) {
    const b=project(points[i]),dx=b.x-a.x,dy=b.y-a.y,span=Math.hypot(dx,dy);
    if(!span)continue;
    for(;next<=span;next+=88) {
      const x=a.x+dx*next/span,y=a.y+dy*next/span;
      if(x<8||y<8||x>w-8||y>h-8||reserved.some(r=>Math.abs(x-r.x)<r.width && Math.abs(y-r.y)<r.height))continue;
      arrow(ctx,x,y,Math.atan2(dy,dx),exitColor,.7);
      reserved.push({x,y,width:24,height:17});
    }
    next-=span;
    a=b;
  }
}

function stationPins(ctx,stations,activeId,project,w,h,reserved,swap) {
  // Give the selected berth first choice, keeping the car and tower readable.
  const candidates=[[0,0],[0,-26],[0,26],[30,0],[-30,0],[30,-26],[-30,26],[-30,-26],[30,26],[0,-50],[0,50]];
  for(const station of stations) {
    const p=project(station.bay);
    if(p.x<0 || p.x>w || p.y<0 || p.y>h)continue;
    const active=station.id===activeId,water=station.kind==='water',color=water?'#116795':'#935318';
    const pin=candidates.map(([dx,dy])=>({x:p.x+dx,y:p.y+dy})).find(({x,y})=>
      x>=15 && x<=w-15 && y>=15 && y<=h-15 &&
      !reserved.some(r=>Math.abs(x-r.x)<r.width && Math.abs(y-r.y)<r.height));
    if(!pin)continue;
    ctx.beginPath();
    ctx.moveTo(p.x,p.y);
    ctx.lineTo(pin.x,pin.y);
    ctx.strokeStyle=color;ctx.lineWidth=1.5;ctx.stroke();
    if(active) {
      ctx.beginPath();
      ctx.arc(pin.x,pin.y,13,0,2*Math.PI);
      ctx.strokeStyle=ink;ctx.lineWidth=2;ctx.stroke();
    }
    ctx.beginPath();
    ctx.arc(pin.x,pin.y,active?11:9,0,2*Math.PI);
    ctx.fillStyle=color;ctx.fill();
    ctx.strokeStyle='#fff';ctx.lineWidth=2;ctx.stroke();
    ctx.fillStyle='#fff';ctx.fillText(water?'水':swap?'换':'电',pin.x,pin.y);
    reserved.push({...pin,width:26,height:24});
  }
}

function checkpointPin(ctx,{x,y},w,h,reserved,text='接续点') {
  if(x<15 || x>w-15 || y<10 || y>h-10)return;
  ctx.beginPath();ctx.arc(x,y,4,0,2*Math.PI);
  ctx.fillStyle=primary;ctx.fill();ctx.strokeStyle='white';ctx.lineWidth=1.5;ctx.stroke();
  reserved.push({x,y,width:16,height:12});
  const half=ctx.measureText(text).width/2+4;
  const tx=Math.max(half,Math.min(w-half,x));
  const ty=[y-18,y+18].find(py=>py>=9 && py<=h-9 &&
    !reserved.some(r=>Math.abs(tx-r.x)<r.width+half && Math.abs(py-r.y)<r.height));
  if(ty===undefined)return;
  label(ctx,text,tx,ty,primary);
  reserved.push({x:tx,y:ty,width:half+10,height:17});
}

function serviceTitle(service,swap) {
  if(!service || service.phase==='work')return '';
  if(service.phase==='returning')return service.resumeLabel?'驶向'+service.resumeLabel:'返回作业';
  if(service.phase==='blocked')return '补给受阻';
  if(!service.kind)return '准备补给';
  const water=service.kind==='water';
  if(service.phase==='outbound')return water?'去补水':swap?'去换电':'去充电';
  if(service.phase==='filling')return '注水中';
  if(service.phase==='charging')return '充电中';
  if(service.phase==='swap')return service.swap?.phase==='wait-stock'?'等待备电':'换电中';
  return water?'补水位':swap?'换电位':'充电位';
}

function mirrors(ctx,items,project,scale) {
  for(const m of items) {
    const {x,y}=project(m),c=Math.cos(m.azimuth),s=Math.sin(m.azimuth);
    const half=m.width*scale/2, tick=Math.min(5,half*.85);
    ctx.beginPath();
    ctx.moveTo(x-s*half,y-c*half);
    ctx.lineTo(x+s*half,y+c*half);
    if(tick>1) {
      ctx.moveTo(x,y);
      ctx.lineTo(x+tick*c,y-tick*s);
    }
    ctx.strokeStyle=m.background?'#778a8b':glass;
    ctx.lineWidth=m.background?1.25:2.2;
    ctx.stroke();
  }
}

// Independent pixel-sized dots in the same local frame as the DT line.
// Leave gaps unconnected, even when samples are far apart.
function gpsDots(ctx,samples,project,w,h,scale,reserved) {
  const radius=Math.max(1.7,Math.min(3,scale*1.3));
  ctx.fillStyle='#b51466';
  ctx.lineWidth=1;
  ctx.strokeStyle='#fff';
  const occupied=new Set();
  for(const sample of samples) {
    const {x,y}=project(sample);
    if(x<-4 || y<-4 || x>w+4 || y>h+4)continue;
    ctx.beginPath();
    ctx.arc(x,y,radius,0,Math.PI*2);
    ctx.fill();
    ctx.stroke();
    // Keep ring labels off the GPS dots without scanning every sample
    // for every label candidate on high-frequency recordings.
    const cell=Math.floor(x/10)+','+Math.floor(y/10);
    if(!occupied.has(cell)) {
      occupied.add(cell);
      reserved.push({x,y,width:20,height:15});
    }
  }
}

export class FieldMap {
  constructor(parent,config) {
    if(!config.fieldContext)return;
    const {roads,tower,radiusM,gps}=config.fieldContext;
    this.tower=tower;
    this.samples=gps?.points??[];
    this.multi=config.road.finishAtExit===true;
    this.sections=this.multi?config.road.workSections??[]:[];
    this.fixes=this.multi?[]:(config.fieldContext.sourcePoints??[]);
    this.endpoints=this.multi?config.route:this.fixes;
    if(this.multi)this.paths=sectionPaths(config.route,this.sections);
    this.continuation=new Path2D();
    for(const road of roads) {
      if(!this.multi && road.ringId===config.road.ringId && road.kind==='ring' && road.planned)
        this.continuation.addPath(path(road.points));
    }
    this.swap=!!config.service?.swap;
    this.stations=(config.service?.stations??[]).filter(s=>s.enabled!==false && s.reachable!==false)
      .map(s=>this.swap && s.kind==='battery'?{...s,label:(s.label??s.id).replace(/充电(车巢|仓|站|位)?/g,'换电站')}:s);
    this.spurs=this.stations.map(station=>({station,access:path(station.access),exit:station.exit?.length?path(station.exit):null}));
    const hasReturn=this.spurs.some(s=>s.exit);
    this.route=config.route;
    this.ringId=roads.find(r=>r.id===config.road.id)?.ringId??config.road.ringId;
    this.network=network(roads,config.route,this.multi?null:config.road.id,tower,this.samples,this.stations);
    const panel=this.panel=document.createElement('section');
    panel.id='fieldMap';
    panel.classList.toggle('multi',this.multi);
    panel.classList.toggle('has-return',hasReturn);
    panel.setAttribute('aria-label','镜场路网');
    panel.innerHTML=`<header>
      <strong></strong>
      <select id="fieldMapRange" aria-label="地图范围" title="车辆周边范围"></select>
      <button type="button" id="fieldMapExpand" aria-pressed="false">放大</button>
      <button type="button" id="fieldMapToggle" aria-controls="fieldMapCanvas">收起</button>
    </header>
    <canvas id="fieldMapCanvas" role="img" aria-label="北向上。镜道旁标注环号，箭头指示车头，蓝色短线表示作业镜和正面朝向。"></canvas>
    <footer>${this.multi?'<span class="map-active">仿真作业路径</span><span class="map-transit">转场</span>':
      gps?'<span class="map-active">DT 设计中心线</span>':
      '<span class="map-active map-detail">清洗插值线</span><span class="map-fix map-detail">DT 原始点</span>'}
      ${gps?'<span class="map-gps">实车 GPS</span>':''}
      ${(this.multi||this.swap) && this.stations.some(s=>s.kind==='water')?'<span class="map-water">补水位</span>':''}
      ${(this.multi||this.swap) && this.stations.some(s=>s.kind==='battery')?
        this.swap?'<span class="map-charge map-swap">换电位</span>':'<span class="map-charge">充电位</span>':''}
      ${hasReturn?'<span class="map-spur">进站</span><span class="map-exit">返程</span>':
        this.stations.length?'<span class="map-spur map-detail">规划补给线</span>':''}
      <span>主干道</span><span class="map-planned">推算路段</span>
      <span class="map-mirror map-detail">作业镜</span><output></output></footer>`;
    parent.append(panel);
    const heading=this.heading=panel.querySelector('strong');
    heading.textContent=this.ringId?'第 '+this.ringId+' 环':'周边路网';
    this.canvas=panel.querySelector('canvas');
    const lineLabel=this.multi?'绿色线为仿真作业路径，蓝紫色虚线为转场。':
      gps?'绿色线为 DT 设计中心线。':'绿色线为清洗插值线。';
    const serviceLabel=(hasReturn?'紫色虚线进站，青色箭头指向出站返程方向。':'')+
      (this.swap?'棕色换字标注双侧换电位。':'');
    this.canvas.setAttribute('aria-label',this.canvas.getAttribute('aria-label')+lineLabel+serviceLabel);
    if(gps) {
      const details=gps.date+' 实车 GPS · '+this.samples.length+' 个采样点';
      panel.querySelector('.map-gps').title=details;
      this.canvas.setAttribute('aria-label',this.canvas.getAttribute('aria-label')+'紫红实点为'+details+'。');
    }
    this.readout=panel.querySelector('output');
    this.readout.title=tower?.evidence==='image_interpreted'?'塔位由本场影像判读':tower?.label??'';
    const range=this.range=panel.querySelector('select');
    for(const m of new Set([50,100,radiusM].filter(m=>m<=radiusM)))range.add(new Option(m+' m',m));
    if(this.multi)range.add(new Option('作业总览','route'));
    range.add(new Option(tower?'含塔总览':'路网总览','0'));
    range.value=String(Math.min(100,radiusM));
    const toggle=panel.querySelector('#fieldMapToggle'),expand=panel.querySelector('#fieldMapExpand');
    const collapse=closed=>{
      panel.classList.toggle('collapsed',closed);
      toggle.setAttribute('aria-expanded',String(!closed));
      toggle.textContent=closed?'镜场图':'收起';
    };
    const resize=large=>{
      panel.classList.toggle('expanded',large);
      expand.setAttribute('aria-pressed',String(large));
      expand.textContent=large?'缩小':'放大';
    };
    toggle.onclick=()=>collapse(!panel.classList.contains('collapsed'));
    expand.onclick=()=>resize(!panel.classList.contains('expanded'));
    range.onchange=()=>{
      if(range.value==='0' || range.value==='route')resize(true);
      this.render();
    };
    collapse(parent.clientWidth<630 || parent.clientHeight<430);
    this.observer=new ResizeObserver(()=>this.render());
    this.observer.observe(this.canvas);
    document.fonts?.ready.then(()=>this.render());
  }
  focusStation(id) {
    if(!this.panel || !this.multi || (!id && !this.focusId))return;
    if(id) {
      // Show the selected station even when it is far outside the vehicle's local window.
      if(!this.focusId)this.previousRange=this.range.value;
      this.range.value='route';
    } else if(this.focusId && this.range.value==='route')this.range.value=this.previousRange;
    this.focusId=id;
    this.render();
  }
  update(pose,active,meters=0,service=null) {
    if(!this.panel)return;
    this.pose=pose;
    this.active=active;
    if(this.multi||this.swap) {
      const section=this.sections.findLast(s=>s.fromM<=meters);
      this.stationId=service?.stationId;
      this.checkpoint=this.stationId?routePose(this.route,service.resumeM??meters):null;
      this.resumeLabel=service?.resumeLabel??undefined;
      // Reuse the itinerary selected by the controller. Including fallback
      // exits in the active overview would shrink a short turn to a few pixels.
      const points=service?.returnPath;
      if(!points?.length)this.direct=null;
      else if(points!==this.direct?.points)this.direct={
        points,line:path(points),bounds:extendBounds({...this.network.accessBounds},points)
      };
      this.detail=service?.swap?.label || service?.legLabel || service?.stationLabel || '';
      if(this.swap && service?.kind==='battery')this.detail=this.detail.replace(/充电(车巢|仓|站|位)?/g,'换电站');
      if(this.multi)this.ringId=section?.kind==='wash' && section.ringId!=null?String(section.ringId):null;
      const phase=serviceTitle(service,this.swap);
      this.title=phase || (this.ringId?'第 '+this.ringId+' 环':section?.kind==='transit'?'转场':'作业道');
    }
    this.render();
  }
  render() {
    if(!this.panel || !this.pose)return;
    const stationId=this.focusId??this.stationId;
    const selected=this.spurs.find(s=>s.station.id===stationId);
    const direct=selected && stationId===this.stationId?this.direct:null;
    if(this.multi||this.swap) {
      const name=this.focusId && selected?.station.label;
      const title=name || this.title,detail=name || this.detail;
      if(title!==this.heading.textContent)this.heading.textContent=title;
      if(detail!==this.heading.title)this.heading.title=detail;
    }
    const canvas=this.canvas,w=canvas.clientWidth,h=canvas.clientHeight;
    if(w<80 || h<60)return;
    const dpr=Math.min(devicePixelRatio || 1,2),width=Math.round(w*dpr),height=Math.round(h*dpr);
    if(canvas.width!==width || canvas.height!==height) {canvas.width=width;canvas.height=height;}
    const ctx=canvas.getContext('2d');
    ctx.setTransform(dpr,0,0,dpr,0,0);
    ctx.clearRect(0,0,w,h);
    const {layers,rings,bounds,workBounds}=this.network;
    const routeView=this.range.value==='route';
    const {scale,dx,dy,project}=projection(this.pose,routeView?(direct?.bounds??workBounds):bounds,w,h,routeView?0:Number(this.range.value));
    ctx.save();
    ctx.translate(dx,dy);ctx.scale(scale,-scale);
    ctx.lineJoin='round';
    const dash=[4/scale,3/scale];
    stroke(ctx,layers[0],'#9cafa6',1.1/scale,dash);
    stroke(ctx,layers[1],'#91a69a',1.5/scale);
    stroke(ctx,layers[2],trunk,2.4/scale,dash);
    stroke(ctx,layers[3],trunk,2.6/scale);
    stroke(ctx,this.continuation,'#417062',2.1/scale,dash);
    ctx.globalAlpha=selected ? .34 : .9;
    if(!direct)for(const spur of this.spurs)if(spur!==selected && spur.exit)stroke(ctx,spur.exit,exitColor,2.5/scale);
    for(const spur of this.spurs)if(spur!==selected)stroke(ctx,spur.access,accessColor,2/scale,dash);
    ctx.globalAlpha=1;
    if(this.multi) {
      stroke(ctx,this.paths.wash,primary,3.2/scale);
      stroke(ctx,this.paths.transit,'#5752af',3.2/scale,[7/scale,3/scale]);
    } else stroke(ctx,layers[4],primary,3.2/scale);
    if(selected) {
      stroke(ctx,selected.access,accessColor,3/scale,[6/scale,4/scale]);
      const exit=direct?.line??selected.exit;
      if(exit)stroke(ctx,exit,exitColor,3.6/scale);
    }
    ctx.restore();
    // The design vertices lie on the green line. Suppress their white
    // circles when measured points are available at the same scale.
    if(!this.samples.length)for(const fix of this.fixes) {
      const p=project(fix);
      ctx.beginPath();
      ctx.arc(p.x,p.y,3.4,0,Math.PI*2);
      ctx.fillStyle='#fff';ctx.fill();
      ctx.strokeStyle=primary;ctx.lineWidth=1.7;ctx.stroke();
    }
    mirrors(ctx,this.active,project,scale);
    ctx.font=font;
    ctx.textAlign='center';ctx.textBaseline='middle';
    const car=project(this.pose);
    const reserved=[{...car,width:23,height:16},{x:14,y:14,width:20,height:20},{x:34,y:h-10,width:46,height:18}];
    if(this.samples.length)gpsDots(ctx,this.samples,project,w,h,scale,reserved);
    if(this.tower) {
      reserved.push(towerPin(ctx,project(this.tower),car,w,h));
      const distance=Math.round(Math.hypot(this.tower.x-this.pose.x,this.tower.y-this.pose.y));
      const text='距塔约 '+distance+' m';
      if(text!==this.readout.textContent)this.readout.textContent=text;
    }
    if(this.multi||this.swap) {
      const ordered=selected?[selected.station,...this.stations.filter(s=>s!==selected.station)]:this.stations;
      stationPins(ctx,ordered,stationId,project,w,h,reserved,this.swap);
      if(this.checkpoint)checkpointPin(ctx,project(this.checkpoint),w,h,reserved,this.resumeLabel);
      if(selected)returnArrows(ctx,direct?.points??selected.station.exit,project,w,h,reserved);
      else for(const station of ordered)returnArrows(ctx,station.exit,project,w,h,reserved);
    }
    if(this.panel.classList.contains('expanded') && this.endpoints.length) {
      for(const [fix,name] of [[this.endpoints[0],'起点'],[this.endpoints.at(-1),'终点']]) {
        const p=project(fix);
        if(p.x<20||p.x>w-20||p.y<8||p.y>h-8)continue;
        const y=[p.y+18,p.y-18].find(y=>y>8 && y<h-8 &&
          !reserved.some(r=>Math.abs(r.x-p.x)<r.width && Math.abs(r.y-y)<r.height));
        if(y===undefined)continue;
        label(ctx,name,p.x,y,primary);
        reserved.push({x:p.x,y,width:31,height:19});
      }
    }
    numbers(ctx,rings,this.ringId,project,w,h,reserved);
    arrow(ctx,car.x,car.y,-this.pose.yaw,ink);
    label(ctx,'北',14,14,ink);
    const meters=[1,2,5,10,20,50,100,200,500].filter(n=>n*scale<60).at(-1)??1;
    const edge=12+meters*scale;
    ctx.beginPath();
    ctx.moveTo(12,h-11);ctx.lineTo(12,h-7);ctx.lineTo(edge,h-7);ctx.lineTo(edge,h-11);
    ctx.strokeStyle=ink;ctx.lineWidth=1.5;ctx.stroke();
    label(ctx,meters+' m',(12+edge)/2,h-18,ink);
  }
  dispose() {
    this.observer?.disconnect();
    this.panel?.remove();
    this.panel=null;
  }
}
