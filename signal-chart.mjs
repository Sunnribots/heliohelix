import {cellCenter, RESOLUTION} from './engine.mjs';

const colours={blue:'#2466a4',green:'#137250',amber:'#a85a17',purple:'#83529b'};
const seconds=t=>t.toFixed(1)+' s';
const left=32,right=6;
const clamp=(n,min,max)=>Math.max(min,Math.min(max,n));

// Preserve the time cursor across appends and history compaction. A sample
// index alone would silently move the cursor to an unrelated observation.
function nearest(samples,time) {
  let a=0,b=samples.length-1;
  while(a<b) {
    const mid=(a+b)>>1;
    if(samples[mid].time<time)a=mid+1;
    else b=mid;
  }
  return a>0 && time-samples[a-1].time<samples[a].time-time?a-1:a;
}

function drawing(canvas) {
  const w=canvas.clientWidth,h=canvas.clientHeight,ratio=Math.min(window.devicePixelRatio||1,2);
  const width=Math.round(w*ratio),height=Math.round(h*ratio);
  if(canvas.width!==width || canvas.height!==height) {
    canvas.width=width;
    canvas.height=height;
  }
  const ctx=canvas.getContext('2d');
  ctx.setTransform(ratio,0,0,ratio,0,0);
  ctx.clearRect(0,0,w,h);
  ctx.font='11px system-ui, sans-serif';
  ctx.lineWidth=1;
  ctx.textAlign='left';
  ctx.textBaseline='middle';
  return {ctx,w,h};
}

function legend(parent,items) {
  parent.replaceChildren();
  return items.map(({label,colour,key})=>{
    const entry=document.createElement('span'),value=document.createElement('b');
    entry.style.setProperty('--series',colour);
    value.dataset.signal=key;
    entry.append(label,value);
    parent.append(entry);
    return value;
  });
}

const regions=[
  {key:'sensorCells',label:'传感器',colour:colours.blue},
  {key:'markerCells',label:'标记',colour:colours.amber},
  {key:'hitCells',label:'检出',colour:colours.green}
];
const plots=[
  {title:'闭环信号点数',unit:'点',series:[
    {key:'rawPoints',label:'回波',colour:colours.blue},
    {key:'usedPoints',label:'解算角点',colour:colours.green},
    {key:'targetPoints',label:'目标角点',colour:colours.amber}]},
  {title:'解析清晰度',unit:'%',max:100,series:[
    {key:'clarityPct',label:'模拟评分',colour:colours.green}]},
  {title:'检出门限裕量',unit:'dB',series:[
    {key:'marginDb',label:'平均值',colour:colours.purple}]},
  {title:'八叉树 · '+RESOLUTION+' m',unit:'格',series:regions}
];

// Keep the global marker count for context. A sensor filter only narrows
// the receiver's contribution to the fused estimates, never re-runs them.
function reading(frame,id) {
  if(!id || frame.gap)return frame;
  const sensor=frame.sensors?.find(s=>s.id===id);
  return {...sensor,sensorCells:sensor?.sensorKey?1:0,markerCells:frame.markerCells};
}

function plot(item,rows,current,start,end,time) {
  const {canvas,series,values,unit}=item;
  const {ctx,w,h}=drawing(canvas);
  const top=8,bottom=h-20,span=w-left-right;
  if(span<=0 || bottom<=top)return;
  const x=t=>left+span*(t-start)/(end-start||1);
  let peak=0;
  for(const row of rows)for(const {key} of series) {
    if(Number.isFinite(row.data[key]))peak=Math.max(peak,row.data[key]);
  }
  const step=10**Math.max(0,Math.floor(Math.log10(peak||1))-1);
  const max=item.max??Math.max(2,Math.ceil(peak/(2*step))*2*step);
  const y=v=>bottom-v/max*(bottom-top);
  ctx.fillStyle='#526961';
  ctx.strokeStyle='#dce6df';
  ctx.textAlign='right';
  for(const tick of [0,max/2,max]) {
    ctx.fillText(tick,left-6,y(tick),left-6);
    ctx.beginPath();
    ctx.moveTo(left,y(tick));ctx.lineTo(w-right,y(tick));ctx.stroke();
  }
  ctx.textAlign='left';
  ctx.fillText(seconds(start),left,h-7);
  if(end>start) {
    ctx.textAlign='right';
    ctx.fillText(seconds(end),w-right,h-7);
    if(span>235) {
      ctx.textAlign='center';
      ctx.fillText(seconds((start+end)/2),left+span/2,h-7);
    }
  }
  ctx.strokeStyle='#779087';
  ctx.beginPath();ctx.moveTo(x(time),top);ctx.lineTo(x(time),bottom);ctx.stroke();
  ctx.lineCap=ctx.lineJoin='round';
  let any=false;
  series.forEach(({key,colour},i)=>{
    const value=current[key],valid=Number.isFinite(value);
    values[i].textContent=valid?value.toFixed(unit==='点'||unit==='格'?0:1)+' '+unit:'—';
    ctx.strokeStyle=colour;
    ctx.lineWidth=1.8;
    ctx.beginPath();
    let previous=null;
    for(const row of rows) {
      const v=row.data[key];
      if(!Number.isFinite(v)){previous=null;continue;}
      const px=x(row.time),py=y(v);
      // Don't interpolate across missing readings or between simulation passes.
      if(!previous || previous.pass!==row.pass)ctx.moveTo(px-.5,py);
      else if(unit==='点'||unit==='格')ctx.lineTo(px,y(previous.data[key]));
      ctx.lineTo(px,py);
      previous=row;
      any=true;
    }
    ctx.stroke();
    if(valid) {
      ctx.fillStyle=colour;
      ctx.beginPath();ctx.arc(x(time),y(value),3,0,Math.PI*2);ctx.fill();
    }
  });
  if(!any) {
    ctx.fillStyle='#526961';
    ctx.textAlign='center';
    ctx.fillText('时段内无有效读数',left+span/2,(top+bottom)/2,span);
  }
}

function renderMap(canvas,cells,selected) {
  const {ctx,w,h}=drawing(canvas);
  if(w<=36 || h<=42)return;
  let loX=Infinity,hiX=-Infinity,loY=Infinity,hiY=-Infinity;
  for(const {x,y} of cells) {
    loX=Math.min(loX,x);hiX=Math.max(hiX,x);
    loY=Math.min(loY,y);hiY=Math.max(hiY,y);
  }
  const scale=Math.min((w-36)/Math.max(10,hiX-loX),(h-42)/Math.max(10,hiY-loY));
  const grid=scale>=12?1:scale>=3?5:10;
  const cx=w/2-(hiX+loX)*scale/2,cy=h/2+(hiY+loY)*scale/2;
  ctx.fillStyle='#dbe6dc';
  for(let x=cx%(grid*scale);x<w;x+=grid*scale)ctx.fillRect(x,0,1,h);
  for(let y=cy%(grid*scale);y<h;y+=grid*scale)ctx.fillRect(0,y,w,1);
  // Sensors and returns draw on top of marker footprints at the same XY.
  for(let i=cells.length-1;i>=0;i--) {
    const cell=cells[i];
    const x=cx+cell.x*scale,y=cy-cell.y*scale,size=Math.max(3,RESOLUTION*scale);
    cell.px=x;cell.py=y;
    ctx.fillStyle=cell.colour;
    ctx.fillRect(x-size/2,y-size/2,size,size);
  }
  const chosen=cells[selected];
  ctx.strokeStyle='#172d28';
  ctx.lineWidth=1.5;
  ctx.beginPath();ctx.arc(chosen.px,chosen.py,Math.max(6,scale*RESOLUTION),0,Math.PI*2);ctx.stroke();
  ctx.fillStyle='#355a46';
  ctx.fillText('↑ Y',8,12);
  ctx.fillRect(9,h-12,grid*scale,2);
  ctx.fillText(grid+' m',15+grid*scale,h-11);
  ctx.textAlign='right';
  ctx.fillText('X →',w-9,h-11);
}

export class SignalChart {
  constructor(container) {
    this.container=container;
    this.cursor=null;
    container.innerHTML=`
      <div class="signal-filters">
        <select aria-label="传感器"><option value="">全部传感器</option></select>
        <select aria-label="时段">
          <option value="30">30 秒</option>
          <option value="120" selected>2 分钟</option>
          <option value="600">10 分钟</option>
          <option value="0">全部记录</option>
        </select>
        <button type="button" aria-pressed="false">八叉树</button>
      </div>
      <p class="signal-empty">启动镜道推演后，可在这里查看信号记录。</p>
      <div class="signal-history" hidden>
        <div class="signal-seek">
          <b></b>
          <input type="range" aria-label="回看仿真时间" min="0" step="1">
          <button type="button">跟随最新</button>
        </div>
        <div class="signal-state"><span></span><button type="button" hidden>回看停采前</button></div>
        <div class="signal-plots"></div>
        <div class="signal-spatial" hidden>
          <div class="signal-heading"><h3>八叉树 · XY 俯视</h3><span>第 16 层 · ${RESOLUTION} m</span></div>
          <div class="signal-legend"></div>
          <div class="signal-faces"></div>
          <canvas role="img" aria-label="传感器、回波标记和检出体素的俯视投影"></canvas>
          <select aria-label="体素编号"></select>
          <p></p>
        </div>
        <p class="signal-note"></p>
      </div>`;
    const find=selector=>container.querySelector(selector);
    this.sensor=find('[aria-label="传感器"]');
    this.range=find('[aria-label="时段"]');
    this.toggle=find('.signal-filters button');
    this.empty=find('.signal-empty');
    this.content=find('.signal-history');
    this.label=find('.signal-seek b');
    this.slider=find('.signal-seek input');
    this.follow=find('.signal-seek button');
    this.state=find('.signal-state span');
    this.previous=find('.signal-state button');
    this.previous.onclick=()=>{
      this.cursor=this.samples.findLast(row=>!row.gap && row.time<this.cursorTime)?.time??null;
      this.start=null;
      this.render();
    };
    this.note=find('.signal-note');
    this.graphs=find('.signal-plots');
    this.spatial=find('.signal-spatial');
    this.map=find('.signal-spatial canvas');
    this.faces=find('.signal-faces');
    this.address=find('.signal-spatial select');
    this.coords=find('.signal-spatial p');
    this.counts=legend(find('.signal-spatial .signal-legend'),regions.map(s=>({...s,key:'map-'+s.key})));
    this.plots=plots.map(spec=>{
      const panel=document.createElement('section');
      panel.innerHTML='<div class="signal-heading"><h3></h3><div class="signal-legend"></div></div><canvas role="img"></canvas>';
      panel.querySelector('h3').textContent=spec.title;
      const canvas=panel.querySelector('canvas'),values=legend(panel.querySelector('.signal-legend'),spec.series);
      canvas.setAttribute('aria-label',spec.title+'（'+spec.unit+'），横轴为仿真秒数');
      canvas.onclick=e=>{
        const part=clamp((e.offsetX-left)/(canvas.clientWidth-left-right),0,1);
        this.cursor=this.start+part*(this.end-this.start);
        this.render();
      };
      this.graphs.append(panel);
      return {...spec,panel,canvas,values};
    });
    this.slider.oninput=()=>{
      const sample=this.samples[this.slider.valueAsNumber];
      if(!sample)return;
      this.cursor=sample.time;
      this.render();
    };
    this.follow.onclick=()=>{this.cursor=null;this.render();};
    this.toggle.onclick=()=>{
      this.spatial.hidden=!this.spatial.hidden;
      this.graphs.hidden=!this.spatial.hidden;
      this.range.hidden=!this.spatial.hidden;
      this.toggle.setAttribute('aria-pressed',String(!this.spatial.hidden));
      this.toggle.textContent=this.spatial.hidden?'八叉树':'时序曲线';
      this.render();
    };
    this.sensor.onchange=()=>this.render();
    this.range.onchange=()=>{this.start=null;this.render();};
    this.address.onchange=()=>{
      this.cursor=this.samples[this.slider.valueAsNumber]?.time??null;
      this.render();
    };
    this.map.onclick=e=>{
      if(!this.cells.length)return;
      const distance=c=>Math.hypot(c.px-e.offsetX,c.py-e.offsetY);
      const cell=this.cells.reduce((a,b)=>distance(b)<distance(a)?b:a);
      this.address.selectedIndex=this.cells.indexOf(cell);
      this.address.onchange();
    };
    this.resize=new ResizeObserver(()=>this.render());
    this.resize.observe(container);
  }

  destroy() {
    this.resize.disconnect();
    this.container.replaceChildren();
  }

  update(history) {
    const {samples,model,sensors}=history;
    if(!samples.length || samples.at(-1).time<this.latest || model!==this.model)this.cursor=null;
    this.samples=samples;
    this.latest=samples.at(-1)?.time;
    this.model=model;
    const options=this.sensor.options;
    if(sensors.length!==options.length-1 || sensors.some((s,i)=>options[i+1].value!==s.id || options[i+1].text!==(s.label??s.id))) {
      this.sensor.replaceChildren(new Option('全部传感器',''),...sensors.map(s=>new Option(s.label??s.id,s.id)));
    }
    this.empty.hidden=samples.length>0;
    this.content.hidden=!samples.length;
    for(const control of [this.sensor,this.range,this.toggle])control.disabled=!samples.length;
    this.render();
  }

  render() {
    if(!this.samples?.length || !this.container.clientWidth)return;
    const samples=this.samples,last=samples.length-1,first=samples[0].time,latest=samples[last].time;
    const index=this.cursor===null?last:nearest(samples,this.cursor);
    const frame=samples[index],{time}=frame,id=this.sensor.value;
    const mode=frame.model??this.model,corner=mode==='lidar'||mode==='mmwave';
    const current=reading(frame,id);
    this.slider.max=String(last);
    this.slider.value=String(index);
    this.slider.setAttribute('aria-valuetext',seconds(time));
    this.follow.disabled=this.cursor===null;
    this.label.textContent=(this.cursor===null?'':'回看 ')+seconds(time);
    const modelName={lidar:'激光雷达 · 漫反射胶带',mmwave:'毫米波雷达 · 角反射器',
      instant:'单帧识别',confirmed:'连续回波确认'}[mode]??'未启用选镜靠镜';
    const status=frame.gap?'未采样':!corner?'未启用角点回波':
      current.rawPoints==null?'此传感器未采样':current.rawPoints===0?'无回波':
      '独立角点 '+current.distinctPoints+' 个';
    this.cursorTime=time;
    this.previous.hidden=!frame.gap || !samples.some(row=>!row.gap && row.time<time);
    this.state.textContent='第 '+frame.pass+' 趟 · '+modelName+' · '+status+
      (frame.targetId?' · 目标 '+frame.targetId:'');
    if(!this.spatial.hidden) {
      this.showCells(frame,current,id);
      return;
    }
    const range=Number(this.range.value);
    if(!range || this.cursor===null) {
      this.start=range?Math.max(first,latest-range):first;
      this.end=latest;
    } else if(this.start==null || time<this.start || time>this.end || first>this.start) {
      this.start=Math.max(first,Math.min(latest-range,time-range/2));
      this.end=Math.min(latest,this.start+range);
    }
    const rows=[];
    for(const row of samples) {
      if(row.time>=this.start && row.time<=this.end)rows.push({time:row.time,pass:row.pass,data:reading(row,id)});
    }
    for(const item of this.plots) {
      item.panel.hidden=!corner && item.series!==regions;
      if(!item.panel.hidden)plot(item,rows,current,this.start,this.end,time);
    }
    this.note.textContent=frame.gap?'补给或定位中断期间暂停采样，时序曲线在这里断开。':corner?
      '点击曲线回看同一时刻。清晰度由角点解算比例和回波强度估计，裕量相对检出门限计算，均非实测信噪比。':
      '在「选镜靠镜」中选择激光雷达或毫米波雷达模型，可记录标记、角点回波和解析清晰度。';
  }

  showCells(frame,current,id) {
    const receivers=(frame.sensors??[]).filter(s=>(!id||s.id===id)&&s.sensorKey);
    const map=new Map();
    const add=(key,layer,label)=>{
      if(!map.has(key))map.set(key,{key,colour:regions[layer].colour,label,...cellCenter(key)});
    };
    for(const sensor of receivers)add(sensor.sensorKey,0,sensor.label??sensor.id);
    for(const key of current.hitKeys??[])add(key,2,'检出');
    for(const key of frame.markerKeys??[])add(key,1,'标记');
    this.cells=Array.from(map.values());
    regions.forEach(({key},i)=>this.counts[i].textContent=current[key]==null?'—':current[key]+' 格');
    this.faces.textContent=frame.model==='lidar'?
      '胶带占格 · 正面 '+frame.frontCells+' / 背面 '+frame.backCells+' / 侧面 '+frame.sideCells+'（可重叠）':
      frame.model==='mmwave'?'全向角反射器 · '+frame.omniCells+' 格':'';
    this.note.textContent=frame.gap?'该时刻没有采样。':
      '标记统计车身 50 m 内作业镜的全部标记。点击投影查看格心，同一投影下的不同高度可通过编号切换。';
    this.map.hidden=this.address.hidden=this.coords.hidden=!this.cells.length;
    if(!this.cells.length)return;
    const selected=this.address.value;
    const options=this.address.options;
    if(options.length>this.cells.length)options.length=this.cells.length;
    this.cells.forEach(({label,key},i)=>{
      if(options[i]?.value!==key || options[i].text!==label+' · '+key) {
        options[i]=new Option(label+' · '+key,key);
      }
    });
    if(map.has(selected))this.address.value=selected;
    else this.address.selectedIndex=0;
    this.drawCell();
  }

  drawCell() {
    const index=this.address.selectedIndex,cell=this.cells[index];
    renderMap(this.map,this.cells,index);
    this.coords.textContent='格心 XYZ（m）  '+[cell.x,cell.y,cell.z].map(v=>v.toFixed(2)).join(' / ');
  }
}
