import {cellCenter, RESOLUTION} from './engine.mjs';

const colours={blue:'#2466a4',green:'#137250',amber:'#a85a17',purple:'#83529b'};
const seconds=t=>t.toFixed(1)+' s';
const left=38,right=8;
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
  return items.map(({label,colour,key,dashed})=>{
    const entry=document.createElement('span'),value=document.createElement('b');
    entry.style.setProperty('--series',colour);
    if(dashed)entry.className='signal-dash';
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
  {title:'闭环信号点数',unit:'点',corner:true,step:true,series:[
    {key:'rawPoints',label:'回波',colour:colours.blue},
    {key:'usedPoints',label:'解算角点',colour:colours.green},
    {key:'targetPoints',label:'目标角点',colour:colours.amber}]},
  {title:'靠镜横距',unit:'m',digits:3,zoom:true,controller:'nextMirror',permit:true,series:[
    {key:'trueLateralM',label:'真值',colour:colours.green},
    {key:'lateralM',label:'估计',colour:colours.blue,dashed:true}]},
  {title:'小臂伸缩',unit:'m',digits:3,controller:'telescope',series:[
    {key:'armExtensionM',label:'实际',colour:colours.green},
    {key:'armTargetExtensionM',label:'指令',colour:colours.blue,dashed:true}]},
  {title:'刷头贴镜误差',unit:'mm',gap:true,controller:'telescope',series:[
    {key:'gapErrorMm',label:'真值偏差',colour:colours.green},
    {key:'measuredGapErrorMm',label:'测得偏差',colour:colours.blue,dashed:true}]},
  {title:'刷头平行度',unit:'°',digits:2,controller:'telescope',series:[
    {key:'parallelErrorRad',label:'夹角',colour:colours.purple,scale:180/Math.PI}]},
  {title:'解析清晰度',unit:'%',corner:true,max:100,series:[
    {key:'clarityPct',label:'模拟评分',colour:colours.green}]},
  {title:'检出门限裕量',unit:'dB',corner:true,series:[
    {key:'marginDb',label:'平均值',colour:colours.purple}]},
  {title:'八叉树 · '+RESOLUTION+' m',unit:'格',step:true,series:regions}
];

// Reuse the same time cursor and eight plot positions. The second view is
// always vehicle-wide, independent of the receiver selected for raw echoes.
const fusionPlots=[
  {title:'定位航向',unit:'°',digits:2,zoom:true,controller:'navigation',series:[
    {key:'imuYawRad',label:'IMU',colour:colours.purple,scale:180/Math.PI},
    {key:'fusedYawRad',label:'融合',colour:colours.blue,dashed:true,scale:180/Math.PI}]},
  {title:'行驶速度',unit:'m/s',digits:2,controller:'navigation',series:[
    {key:'speedMps',label:'测得',colour:colours.green}]},
  {title:'数据龄期',unit:'ms',digits:0,controller:'navigation',series:[
    {key:'sensorAgeMs',label:'延迟',colour:colours.amber}]},
  {title:'相机角标',unit:'个',step:true,controller:'nextMirror',series:[
    {key:'cameraDetected',label:'检出',colour:colours.green},
    {key:'cameraCorrections',label:'校正',colour:colours.blue,dashed:true}]},
  {title:'图像对比度',unit:'级',digits:0,max:255,controller:'nextMirror',series:[
    {key:'cameraContrast',label:'最高灰度差',colour:colours.purple}]},
  {title:'小臂行程',unit:'m',digits:3,controller:'telescope',series:[
    {key:'encoderM',label:'编码器',colour:colours.green},
    {key:'armTargetExtensionM',label:'指令',colour:colours.blue,dashed:true}]},
  {title:'伸缩速度',unit:'m/s',digits:3,controller:'telescope',series:[
    {key:'slideSpeedMps',label:'编码器',colour:colours.purple}]},
  {title:'刷头接触力',unit:'N',digits:1,controller:'telescope',series:[
    {key:'forceN',label:'测得',colour:colours.amber}]}
];

// A receiver filter only narrows the contribution to the fused estimates.
// Control, reference and feedback curves always use the vehicle-wide frame.
function reading(frame,id) {
  if(!id || frame.gap)return frame;
  const sensor=frame.sensors?.find(s=>s.id===id);
  return {...sensor,sensorCells:sensor?.sensorKey?1:0,markerCells:frame.markerCells};
}

function plot(item,rows,current,start,end,time,showPermit) {
  const {canvas,series,values,unit,controller}=item;
  const {ctx,w,h}=drawing(canvas);
  const top=7,bottom=h-7-(showPermit?6:0),span=w-left-right;
  if(span<=0 || bottom<=top)return;
  const x=t=>left+span*(t-start)/(end-start||1);
  if(item.permitText) {
    item.permitText.hidden=!showPermit;
    if(showPermit) {
      const granted=current.frame.currentPermit;
      item.permitText.textContent='近距许可 '+(granted==null?'—':granted?'有效':'未获准');
      item.permitText.style.color=granted==null?'':granted?colours.green:colours.amber;
      // The strip shares the distance chart's time scale. Retain a pixel
      // for single-tick losses and leave service and unlocked spans blank.
      for(const state of [true,false]) {
        ctx.fillStyle=state?colours.green:colours.amber;
        rows.forEach(({frame,time},i)=>{
          if(frame.currentPermit!==state)return;
          const px=x(time),next=x(rows[i+1]?.time??time);
          ctx.fillRect(px,h-5,Math.max(1,next-px),4);
        });
      }
    }
  }
  let high=-Infinity,low=Infinity;
  const source=controller?'frame':'data';
  for(const row of rows)for(const {key,scale=1} of series) {
    const value=row[source][key];
    if(!Number.isFinite(value))continue;
    high=Math.max(high,value*scale);
    low=Math.min(low,value*scale);
  }
  // Preserve the sign of brush errors and small corrections in metres.
  if(low===Infinity){low=0;high=1;}
  if(item.zoom) {
    // Expand the clearance trace around its measured range. Keep enough
    // headroom for a constant value and a one-millimetre correction.
    const pad=Math.max(.002,(high-low)*.06);
    low-=pad;high+=pad;
  } else {
    low=Math.min(0,low);high=Math.max(0,high);
  }
  const quantum=10**Math.max(item.step?0:-3,Math.floor(Math.log10(high-low||1))-1);
  const min=Math.floor(low/quantum)*quantum;
  const max=item.max??(high>low?Math.ceil(high/quantum)*quantum:1);
  if(item.gap) {
    const {gapM,measuredGapM,targetGapM}=current.frame;
    const mm=v=>Number.isFinite(v)?(v*1000).toFixed(1)+' mm':'—';
    item.gapText.textContent='设定 '+mm(targetGapM)+' · 测得 '+mm(measuredGapM)+' · 真值 '+mm(gapM);
  }
  const y=v=>bottom-(v-min)/(max-min)*(bottom-top);
  ctx.fillStyle='#526961';
  ctx.strokeStyle='#dce6df';
  ctx.textAlign='right';
  for(const tick of [min,max]) {
    ctx.fillText(String(+tick.toFixed(3)),left-6,y(tick),left-6);
    ctx.beginPath();
    ctx.moveTo(left,y(tick));ctx.lineTo(w-right,y(tick));ctx.stroke();
  }
  if(min<0 && max>0) {
    ctx.strokeStyle='#9caea5';
    ctx.beginPath();ctx.moveTo(left,y(0));ctx.lineTo(w-right,y(0));ctx.stroke();
  }
  ctx.strokeStyle='#e1eae4';
  for(let i=1;i<=3;i++) {
    const px=left+span*i/4;
    ctx.beginPath();ctx.moveTo(px,top);ctx.lineTo(px,bottom);ctx.stroke();
  }
  ctx.strokeStyle='#638476';
  ctx.beginPath();ctx.moveTo(x(time),0);ctx.lineTo(x(time),h);ctx.stroke();
  ctx.lineCap=ctx.lineJoin='round';
  let any=false;
  series.forEach(({key,colour,scale=1,dashed},i)=>{
    const raw=current[source][key],valid=Number.isFinite(raw);
    const label=valid?(raw*scale).toFixed(item.digits??(item.step?0:1))+' '+unit:'—';
    if(values[i].textContent!==label)values[i].textContent=label;
    ctx.strokeStyle=colour;
    ctx.lineWidth=dashed?1.7:1.5;
    ctx.setLineDash(dashed?[4,4]:[]);
    ctx.beginPath();
    let previous=null;
    for(const row of rows) {
      const v=row[source][key];
      if(!Number.isFinite(v)){previous=null;continue;}
      const px=x(row.time),py=y(v*scale);
      // No line should imply motion or measurements across a discontinuity.
      if(!previous || previous.frame.pass!==row.frame.pass || previous.frame.targetId!==row.frame.targetId ||
         item.gap && previous.frame.targetGapM!==row.frame.targetGapM)
        ctx.moveTo(px-.5,py);
      else if(item.step)ctx.lineTo(px,y(previous[source][key]*scale));
      ctx.lineTo(px,py);
      previous=row;
      any=true;
    }
    ctx.stroke();
    if(valid) {
      ctx.fillStyle=colour;
      ctx.beginPath();ctx.arc(x(time),y(raw*scale),dashed?2:2.8,0,Math.PI*2);ctx.fill();
    }
  });
  ctx.setLineDash([]);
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
    this.hover=null;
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
        <div class="signal-state"><span></span><button type="button" hidden>回看停采前</button><button type="button" data-signal-view aria-pressed="false">融合反馈</button></div>
        <div class="signal-plots"></div>
        <div class="signal-time-axis" aria-label="仿真时间（秒）"><span></span><span></span><span></span></div>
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
    this.view=find('[data-signal-view]');
    this.view.onclick=()=>{
      this.fusion=!this.fusion;
      this.view.setAttribute('aria-pressed',String(this.fusion));
      this.view.textContent=this.fusion?'回波反馈':'融合反馈';
      this.sensor.disabled=this.fusion;
      this.hover=null;
      this.setPlots(this.fusion?fusionPlots:plots);
      this.render();
    };
    this.note=find('.signal-note');
    this.graphs=find('.signal-plots');
    this.axis=find('.signal-time-axis');
    this.axis.style.paddingInline=left+'px '+right+'px';
    this.spatial=find('.signal-spatial');
    this.map=find('.signal-spatial canvas');
    this.faces=find('.signal-faces');
    this.address=find('.signal-spatial select');
    this.coords=find('.signal-spatial p');
    this.counts=legend(find('.signal-spatial .signal-legend'),regions.map(s=>({...s,key:'map-'+s.key})));
    this.setPlots=specs=>{
      this.graphs.replaceChildren();
      this.plots=specs.map(spec=>{
        const panel=document.createElement('section');
        panel.innerHTML='<div class="signal-heading"><h3></h3><div class="signal-legend"></div></div><canvas role="img"></canvas>';
        panel.querySelector('h3').textContent=spec.title;
        const canvas=panel.querySelector('canvas'),values=legend(panel.querySelector('.signal-legend'),spec.series);
        const gapText=spec.gap?document.createElement('small'):null;
        if(gapText)panel.querySelector('.signal-legend').prepend(gapText);
        const permitText=spec.permit?document.createElement('small'):null;
        if(permitText) {
          permitText.title='下方色带表示当前镜面观测许可，绿色有效，橙色未获准，空白为无目标或停采';
          panel.querySelector('.signal-legend').append(permitText);
        }
        canvas.setAttribute('aria-label',spec.title+'（'+spec.unit+'），横轴为仿真秒数');
        const atPointer=e=>{
          const part=clamp((e.offsetX-left)/(canvas.clientWidth-left-right),0,1);
          const time=this.start+part*(this.end-this.start);
          const i=nearest(this.samples,time);
          // A boundary of a long observation gap can lie beyond the visible window.
          if(this.samples[i].time<this.start)return this.samples[i+1]?.time??this.start;
          if(this.samples[i].time>this.end)return this.samples[i-1]?.time??this.end;
          return this.samples[i].time;
        };
        canvas.onpointermove=e=>{
          if(e.pointerType!=='mouse' || !this.samples.length)return;
          const next=atPointer(e);
          if(next===this.hover)return;
          this.hover=next;
          this.render();
        };
        canvas.onclick=e=>{
          if(!this.samples.length)return;
          this.hover=null;
          this.cursor=atPointer(e);
          this.render();
        };
        this.graphs.append(panel);
        return {...spec,panel,canvas,values,gapText,permitText};
      });
    };
    this.setPlots(plots);
    this.graphs.onpointerleave=()=>{
      if(this.hover===null)return;
      this.hover=null;
      this.render();
    };
    this.slider.oninput=()=>{
      this.hover=null;
      const sample=this.samples[this.slider.valueAsNumber];
      if(!sample)return;
      this.cursor=sample.time;
      this.render();
    };
    this.follow.onclick=()=>{this.hover=null;this.cursor=null;this.render();};
    this.toggle.onclick=()=>{
      this.spatial.hidden=!this.spatial.hidden;
      this.hover=null;
      this.graphs.hidden=this.axis.hidden=!this.spatial.hidden;
      this.range.hidden=!this.spatial.hidden;
      this.view.hidden=!this.spatial.hidden || !this.supported;
      this.sensor.disabled=this.spatial.hidden && !!this.fusion;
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
    if(!samples.length || samples.at(-1).time<this.latest || model!==this.model) {
      this.hover=this.cursor=this.start=null;
    }
    this.controllers=history.controllers;
    this.condition=history.condition;
    this.samples=samples;
    this.latest=samples.at(-1)?.time;
    this.model=model;
    const options=this.sensor.options;
    if(sensors.length!==options.length-1 || sensors.some((s,i)=>options[i+1].value!==s.id || options[i+1].text!==(s.label??s.id))) {
      this.sensor.replaceChildren(new Option('全部传感器',''),...sensors.map(s=>new Option(s.label??s.id,s.id)));
    }
    this.empty.hidden=samples.length>0;
    this.content.hidden=!samples.length;
    for(const control of [this.range,this.toggle])control.disabled=!samples.length;
    const supported=this.supported=!this.controllers||this.controllers.some(id=>['navigation','telescope','nextMirror'].includes(id));
    this.view.hidden=!supported||!this.spatial.hidden;
    if(this.fusion && !supported)this.view.onclick();
    this.sensor.disabled=!samples.length || this.spatial.hidden && !!this.fusion;
    this.render();
  }

  render() {
    if(!this.samples?.length || !this.container.clientWidth)return;
    const samples=this.samples,last=samples.length-1,first=samples[0].time,latest=samples[last].time;
    const focus=this.hover??this.cursor;
    const index=focus===null?last:nearest(samples,focus);
    const frame=samples[index],{time}=frame,id=this.fusion && this.spatial.hidden?'':this.sensor.value;
    const mode=frame.model??this.model,corner=mode==='lidar'||mode==='mmwave';
    const current=reading(frame,id);
    this.slider.max=String(last);
    this.slider.value=String(index);
    this.slider.setAttribute('aria-valuetext',seconds(time));
    this.follow.disabled=this.cursor===null;
    this.label.textContent=(this.hover!==null?'预览 ':this.cursor===null?'':'回看 ')+seconds(time);
    const modelName={lidar:'激光雷达 · 漫反射胶带',mmwave:'毫米波雷达 · 角反射器',
      instant:'单帧识别',confirmed:'连续回波确认'}[mode]??'未启用选镜靠镜';
    const status=frame.gap?'未采样':!corner?'未启用角点回波':
      current.rawPoints==null?'此传感器未采样':current.rawPoints===0?'无回波':
      '独立角点 '+current.distinctPoints+' 个';
    this.cursorTime=time;
    this.previous.hidden=!frame.gap || !samples.some(row=>!row.gap && row.time<time);
    const period=frame.lighting?.period;
    const light=period==='night'?'夜间':period==='day'?'白昼':'';
    const fault=frame.sensorFault||(frame.associationRejected?'角标关联异常':null);
    this.state.style.color=fault?colours.amber:'';
    this.state.textContent=[fault,'第 '+frame.pass+' 趟',light,modelName,status,frame.armMotionPhase,
      frame.targetId?'目标 '+frame.targetId:''].filter(Boolean).join(' · ');
    this.state.title=this.state.textContent;
    if(!this.spatial.hidden) {
      this.showCells(frame,current,id);
      return;
    }
    const range=Number(this.range.value);
    // Hovering inspects the current window without scrolling or pinning it.
    if(!range || this.cursor===null && this.hover===null) {
      this.start=range?Math.max(first,latest-range):first;
      this.end=latest;
    } else if(this.start==null || time<this.start || time>this.end || first>this.start) {
      this.start=Math.max(first,Math.min(latest-range,time-range/2));
      this.end=Math.min(latest,this.start+range);
    }
    const rows=[];
    for(const row of samples) {
      if(row.time>=this.start && row.time<=this.end)rows.push({time:row.time,frame:row,data:reading(row,id)});
    }
    const selected={frame,data:current};
    for(const item of this.plots) {
      const permit=item.permit && (this.controllers?.includes('currentMirror')??rows.some(r=>r.frame.currentPermit!=null));
      item.panel.hidden=!!(item.corner && !corner || item.controller && this.controllers && !this.controllers.includes(item.controller) && !permit);
      if(!item.panel.hidden)plot(item,rows,selected,this.start,this.end,time,permit);
    }
    const ticks=this.axis.children;
    ticks[0].textContent=seconds(this.start);
    ticks[1].textContent=this.end>this.start?seconds((this.start+this.end)/2):'';
    ticks[2].textContent=this.end>this.start?seconds(this.end):'';
    const loss=mode==='lidar' && light?' · 背景光损失 '+(period==='day'?frame.lighting.dayLossDb:0)+' dB':'';
    if(this.fusion) {
      const metric=(label,n,unit,digits=1)=>Number.isFinite(n)?label+' '+n.toFixed(digits)+' '+unit:'';
      this.note.textContent=[frame.gap?'镜面回波停采':'整车观测',
        Number.isFinite(frame.fusedX)&&Number.isFinite(frame.fusedY)?'融合坐标 '+frame.fusedX.toFixed(2)+', '+frame.fusedY.toFixed(2)+' m':'',
        metric('里程',frame.odometerM,'m'),metric('图块',frame.cameraFrames,'个',0),
        metric('液位',frame.measuredWaterL,'L'),metric('电量',frame.measuredEnergyKWh,'kWh'),
        metric('补给循迹误差',frame.trackingErrorM,'m',3)].filter(Boolean).join(' · ');
      return;
    }
    this.note.textContent=frame.gap?'补给或定位中断期间暂停采样，时序曲线在这里断开。':corner?
      this.condition+loss+'。悬浮预览，点击固定时刻。清晰度为仿真评分。':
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
