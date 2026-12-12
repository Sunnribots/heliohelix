const ink='#214336',primary='#137150',trunk='#b26a32',glass='#2d659c';
const font='12px HelioCJK, system-ui, sans-serif';

function path(points) {
  const line=new Path2D();
  line.moveTo(points[0].x,points[0].y);
  for(const p of points.slice(1))line.lineTo(p.x,p.y);
  return line;
}

// Keep the source XY plane (east, north) for every road. Build each stroke
// once so a vehicle update only moves the map underneath the cursor.
function network(roads,route,roadId,tower,samples) {
  const layers=[new Path2D(),new Path2D(),new Path2D(),new Path2D()];
  const rings=new Map();
  const bounds={left:Infinity,right:-Infinity,top:-Infinity,bottom:Infinity};
  function include(p) {
    bounds.left=Math.min(bounds.left,p.x);
    bounds.right=Math.max(bounds.right,p.x);
    bounds.bottom=Math.min(bounds.bottom,p.y);
    bounds.top=Math.max(bounds.top,p.y);
  }
  if(tower)include(tower);
  for(const p of route)include(p);
  for(const p of samples)include(p);
  for(const road of roads) {
    for(const p of road.points)include(p);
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
  return {layers,rings,bounds};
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

function arrow(ctx,x,y,angle,color) {
  ctx.save();
  ctx.translate(x,y);
  ctx.rotate(angle);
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
    const k=Math.min((w/2-14)/Math.abs(dx),(h/2-14)/Math.abs(dy));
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
    this.fixes=config.fieldContext.sourcePoints??[];
    this.continuation=new Path2D();
    for(const road of roads) {
      if(road.ringId===config.road.ringId && road.kind==='ring' && road.planned)
        this.continuation.addPath(path(road.points));
    }
    this.spurs=new Path2D();
    for(const station of config.service?.stations??[])this.spurs.addPath(path(station.access));
    this.ringId=roads.find(r=>r.id===config.road.id)?.ringId??config.road.ringId;
    this.network=network(roads,config.route,config.road.id,tower,this.samples);
    const panel=this.panel=document.createElement('section');
    panel.id='fieldMap';
    panel.setAttribute('aria-label','镜场路网');
    panel.innerHTML=`<header>
      <strong></strong>
      <select id="fieldMapRange" aria-label="地图范围" title="车辆周边范围"></select>
      <button type="button" id="fieldMapExpand" aria-pressed="false">放大</button>
      <button type="button" id="fieldMapToggle" aria-controls="fieldMapCanvas">收起</button>
    </header>
    <canvas id="fieldMapCanvas" role="img" aria-label="北向上。镜道旁标注环号，箭头指示车头，蓝色短线表示作业镜和正面朝向。"></canvas>
    <footer>${gps?'<span class="map-active">DT 设计中心线</span><span class="map-gps">实车 GPS</span>':
      '<span class="map-active map-detail">清洗插值线</span><span class="map-fix map-detail">DT 原始点</span>'}
      ${config.service?.stations.length?'<span class="map-spur map-detail">规划补给线</span>':''}
      <span>主干道</span><span class="map-planned">推算路段</span>
      <span class="map-mirror map-detail">作业镜</span><output></output></footer>`;
    parent.append(panel);
    const heading=panel.querySelector('strong');
    heading.textContent=this.ringId?'第 '+this.ringId+' 环':'周边路网';
    this.canvas=panel.querySelector('canvas');
    if(gps) {
      const details=gps.date+' 实车 GPS · '+this.samples.length+' 个采样点';
      panel.querySelector('.map-gps').title=details;
      this.canvas.setAttribute('aria-label',this.canvas.getAttribute('aria-label')+'绿色线为 DT 设计中心线，紫红实点为'+details+'。');
    }
    this.readout=panel.querySelector('output');
    this.readout.title=tower?.evidence==='image_interpreted'?'塔位由本场影像判读':tower?.label??'';
    const range=this.range=panel.querySelector('select');
    for(const m of new Set([50,100,radiusM].filter(m=>m<=radiusM)))range.add(new Option(m+' m',m));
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
      if(range.value==='0')resize(true);
      this.render();
    };
    collapse(parent.clientWidth<630 || parent.clientHeight<430);
    this.observer=new ResizeObserver(()=>this.render());
    this.observer.observe(this.canvas);
    document.fonts?.ready.then(()=>this.render());
  }
  update(pose,active) {
    if(!this.panel)return;
    this.pose=pose;
    this.active=active;
    this.render();
  }
  render() {
    if(!this.panel || !this.pose)return;
    const canvas=this.canvas,w=canvas.clientWidth,h=canvas.clientHeight;
    if(w<80 || h<60)return;
    const dpr=Math.min(devicePixelRatio || 1,2),width=Math.round(w*dpr),height=Math.round(h*dpr);
    if(canvas.width!==width || canvas.height!==height) {canvas.width=width;canvas.height=height;}
    const ctx=canvas.getContext('2d');
    ctx.setTransform(dpr,0,0,dpr,0,0);
    ctx.clearRect(0,0,w,h);
    const {layers,rings,bounds}=this.network;
    const {scale,dx,dy,project}=projection(this.pose,bounds,w,h,Number(this.range.value));
    ctx.save();
    ctx.translate(dx,dy);ctx.scale(scale,-scale);
    ctx.lineJoin='round';
    const dash=[4/scale,3/scale];
    stroke(ctx,layers[0],'#9cafa6',1.1/scale,dash);
    stroke(ctx,layers[1],'#91a69a',1.5/scale);
    stroke(ctx,layers[2],trunk,2.4/scale,dash);
    stroke(ctx,layers[3],trunk,2.6/scale);
    stroke(ctx,this.continuation,'#417062',2.1/scale,dash);
    stroke(ctx,this.spurs,'#885788',2/scale,dash);
    stroke(ctx,layers[4],primary,3.2/scale);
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
    if(this.panel.classList.contains('expanded') && this.fixes.length) {
      for(const [fix,name] of [[this.fixes[0],'起点'],[this.fixes.at(-1),'终点']]) {
        const p=project(fix);
        if(p.x<20||p.x>w-20||p.y<20||p.y>h-22)continue;
        label(ctx,name,p.x,p.y+16,primary);
        reserved.push({x:p.x,y:p.y+12,width:31,height:22});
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
