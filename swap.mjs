// Bay frame: +x forward, +y left, +z up, metres. A robot's position is
// the centre of the top of its forks (the bottom face of a carried pack).
const defaults={railMps:.8,forkMps:.42,liftMps:.12,fastenS:2,settleS:.75,confirmS:.35,timeoutS:120};
const lowerM=.15, clearanceM=.05, toleranceM=.003, tickS=.05;
const actions=[
  ['approach','沿轨接近'],['align','微调叉位'],['insert','进叉'],['lift','升叉'],
  ['support','确认承托'],['fasten',''],['lower','降叉'],['retract','退叉'],['park','退回待机位']
];
const sequence=[
  {phase:'settle',label:'确认停车与备电'},
  ...['A','B'].flatMap(id=>actions.map(([action,label])=>{
    if(action==='fasten') {
      action=id==='A'?'unlock':'lock';
      label=id==='A'?'松开紧固件':'旋紧紧固件';
    }
    return {phase:id.toLowerCase()+'-'+action,label:'双侧叉车 '+id+' · '+label,active:id,action};
  })),
  {phase:'verify',label:'复核双侧锁止与净空'},
  {phase:'done',label:'换电完成，允许离开'}
];

function layout(vehicle) {
  const packs=vehicle?.battery?.packs;
  if(packs?.length!==2 || ![1,-1].every(side=>packs.some(p=>p?.y*side>0)))
    throw Error('自动换电需要左右各一个电池包');
  const {wheels,length,width,transportWidth=width}=vehicle;
  if(![length,width,transportWidth].every(v=>Number.isFinite(v)&&v>0) || !Array.isArray(wheels) ||
     wheels.some(w=>!w || ![w.x,w.y,w.radius,w.width].every(Number.isFinite)||w.radius<=0||w.width<=0))
    throw Error('换电轨道缺少有效车身或轮位数据');
  const outside=Math.max(transportWidth/2,width/2,...wheels.map(w=>Math.abs(w.y)+w.width/2));
  const robots=[];
  for(const [packIndex,p] of packs.entries()) {
    if(![p.x,p.y,p.z,p.length,p.width,p.height].every(Number.isFinite) ||
       Math.min(p.length,p.width,p.height)<=0 || Math.abs(p.y)<=p.width/2 ||
       p.z-p.height/2-lowerM<.16 || Math.abs(p.y)+p.width/2>outside)
      throw Error('电池包尺寸或升降净空不足');
    const side=Math.sign(p.y),same=wheels.filter(w=>w.y*side>0);
    // In the vehicle frame insertion is normal to the pack face. Sweep
    // its full length between the closest tyre edges, including clearance.
    const aft=Math.max(...same.filter(w=>w.x<p.x).map(w=>w.x+w.radius));
    const fore=Math.min(...same.filter(w=>w.x>=p.x).map(w=>w.x-w.radius));
    if(!Number.isFinite(aft)||!Number.isFinite(fore) ||
       p.x-p.length/2<aft+clearanceM || p.x+p.length/2>fore-clearanceM)
      throw Error('车轮之间的换电通道不足');
    const railY=side*(outside+p.width/2+.32),lowZ=p.z-p.height/2-lowerM;
    for(const id of ['A','B']) {
      const homeX=p.x+(id==='A'?1:-1)*(p.length+.60);
      if(Math.abs(homeX)+p.length/2>Math.max(7,length/2+2)-.20 ||
         Math.abs(railY)+.80>Math.max(3.6,outside+1.8))throw Error('换电轨道超出车巢可用范围');
      robots.push({id,side,packIndex,homeX,railY,lowZ,x:homeX,y:railY,z:lowZ,yawRad:0,
        load:id==='A'?null:'new'});
    }
  }
  return {robots,outside,length,packs:packs.map(p=>({...p}))};
}

function targets(geometry,frame) {
  const {dxM,dyM,yawRad}=frame,c=Math.cos(yawRad),s=Math.sin(yawRad);
  const envelope=geometry.outside*c+Math.abs(s)*geometry.length/2+Math.abs(dyM);
  return geometry.robots.map(r=>{
    const p=geometry.packs[r.packIndex];
    const x=dxM+c*p.x-s*p.y,y=dyM+s*p.x+c*p.y;
    if(Math.abs(r.railY)-envelope-(p.width*c+p.length*Math.abs(s))/2<clearanceM)
      throw Error('停车偏差导致换电轨道净空不足');
    // A small longitudinal correction while extending follows the measured
    // truck normal, keeping the pack in the gap between axles.
    return {x,y,z:p.z-p.height/2,yawRad,railX:x-(r.railY-y)*Math.tan(yawRad)};
  });
}

const distance=(a,b)=>Math.hypot(a.x-b.x,a.y-b.y,a.z-b.z);
const seated=(r,p)=>!!p && distance(r,p)<=toleranceM && Math.abs(r.yawRad-p.yawRad)<=.001;
const parked=r=>Math.hypot(r.x-r.homeX,r.y-r.railY,r.z-r.lowZ)<=toleranceM && Math.abs(r.yawRad)<=.001;
const near=(a,b)=>Math.abs(a-b)<1e-8;
function move(axis,key,sample,target,limit) {
  const error=target-sample[key];
  if(near(error,0))return true;
  axis[key]+=Math.max(-limit,Math.min(limit,error));
  return false;
}

// One cycle consumes a reserved pair of charged packs. The caller commits
// inventory and energy only after done. A fault latches the current geometry
// and ownership, including any pack still supported by a fork.
export class SwapCycle {
  constructor(vehicle,{receiver=frame=>frame,...options}={}) {
    this.settings={...defaults,...options};
    for(const key of Object.keys(defaults))
      if(!(this.settings[key]>0 && Number.isFinite(this.settings[key])))throw Error('换电参数无效 '+key);
    this.receiver=receiver;
    this.elapsedS=0;this.phaseS=0;this.index=0;this.sampleId=0;
    this.fastener=1;this.onVehicle='old';this.fault=null;this.robots=[];
    try {
      this.geometry=layout(vehicle);
      this.robots=this.geometry.robots;
    } catch(error) {this.fault=error.message;}
  }
  get stage(){return sequence[this.index];}
  get done(){return this.stage.phase==='done' && !this.fault;}
  advance(){this.index++;this.phaseS=0;}
  // Switches and encoders are separate from the stage program. A test
  // receiver can drop a packet or alter individual feedback channels.
  observe(bay) {
    const robots=this.robots.map((r,i)=>{
      const contact=seated(r,this.goals?.[i]);
      return {id:r.id,side:r.side,x:r.x,y:r.y,z:r.z,yawRad:r.yawRad,load:r.load,
        seated:contact,supported:!!r.load || (contact && this.onVehicle!==null),parked:parked(r),
        locked:this.fastener===1,released:this.fastener===0};
    });
    const raw={...bay,seq:++this.sampleId,phase:this.stage.phase,fastener:this.fastener,robots};
    const f=this.receiver({...raw,robots:robots.map(r=>({...r}))});
    if(!f || f.seq!==this.sampleId || f.phase!==this.stage.phase || !Array.isArray(f.robots) ||
       f.robots.length!==4 || !near(f.fastener,this.fastener) || !Number.isFinite(f.fastener))
      throw Error('换电机器人反馈缺失或过期');
    if(f.aligned!==true || bay?.aligned!==true || ![f.speedMps,f.dxM,f.dyM,f.yawRad].every(Number.isFinite) ||
       Math.abs(f.speedMps)>.01 || Math.abs(f.dxM)>.10 || Math.abs(f.dyM)>.10 || Math.abs(f.yawRad)>Math.PI/120 ||
       !['dxM','dyM','speedMps','yawRad'].every(key=>near(f[key],bay[key])))
      throw Error('车辆未停稳或换电对位失效');
    if(f.ready!==true || bay.ready!==true)throw Error('双侧备电未就绪');
    if(this.reference && (Math.hypot(f.dxM-this.reference.x,f.dyM-this.reference.y)>toleranceM ||
       Math.abs(f.yawRad-this.reference.yawRad)>.001))throw Error('换电期间车辆移位');
    for(const [i,actual] of robots.entries()) {
      const r=f.robots[i];
      if(!r || !['id','side','load','supported','seated','parked','locked','released'].every(k=>r[k]===actual[k]) ||
         ![r.x,r.y,r.z,r.yawRad].every(Number.isFinite) || distance(r,actual)>toleranceM ||
         Math.abs(r.yawRad-actual.yawRad)>.001)throw Error('换电叉位、承托或锁止反馈异常');
    }
    // Preserve the last validated observation for the instrument panel.
    // Commanded positions can already belong to the following control step.
    this.feedback=Object.freeze({seq:f.seq,phase:f.phase,aligned:f.aligned,fastener:f.fastener,
      robots:Object.freeze(f.robots.map(({id,side,supported,seated,parked,locked,released})=>
        Object.freeze({id,side,supported,seated,parked,locked,released})))});
    return f;
  }
  tick(dt,bay) {
    const f=this.observe(bay),c=this.settings;
    const {phase,active,action}=this.stage;
    this.phaseS+=dt;
    if(phase==='settle') {
      if(this.phaseS+1e-9>=c.settleS) {
        this.goals=targets(this.geometry,f);
        this.reference={x:f.dxM,y:f.dyM,yawRad:f.yawRad};
        this.advance();
      }
      return;
    }
    const pair=f.robots.filter(r=>r.id===active);
    if(f.robots.some(r=>r.id!==active && !r.parked))throw Error('另一组叉车尚未退出通道');
    if(phase==='verify') {
      if(this.onVehicle!=='new' || f.robots.some(r=>!r.locked || r.load!==(r.id==='A'?'old':null)))
        throw Error('换电结束复核失败');
      if(this.phaseS+1e-9>=c.confirmS)this.advance();
      return;
    }
    const removing=active==='A';
    if(action==='support' || action==='unlock' || action==='lock') {
      if(!pair.every(r=>r.seated && r.supported))throw Error('双侧叉车未完成承托');
      if(action==='support') {
        if(this.phaseS+1e-9>=c.confirmS)this.advance();
        return;
      }
      const endpoint=removing?0:1;
      const confirmed=pair.every(r=>removing?r.released:r.locked);
      if(!confirmed) {
        this.fastener=removing?Math.max(0,f.fastener-dt/c.fastenS):Math.min(1,f.fastener+dt/c.fastenS);
        if(near(this.fastener,endpoint))this.fastener=endpoint;
        return;
      }
      for(const r of this.robots)if(r.id===active)r.load=removing?'old':null;
      this.onVehicle=removing?null:'new';
      this.advance();
      return;
    }
    // Never translate along the rail with an extended fork. When lowering
    // or withdrawing, require the new owner to have taken both loads.
    const leaving=['lower','retract','park'].includes(action);
    const carrying=removing===leaving;
    const expectedLoad=carrying?(removing?'old':'new'):null;
    if(!pair.every(r=>r.load===expectedLoad && (carrying?r.released:r.locked)))
      throw Error('电池承托与紧固状态不一致');
    // Check both sides before issuing either motion command.
    const vertical=action==='lift'||action==='lower',lateral=action==='insert'||action==='retract';
    for(const [i,sample] of f.robots.entries()) {
      if(sample.id!==active)continue;
      const r=this.robots[i];
      if(!vertical && !near(sample.z,r.lowZ))throw Error('叉面未降至通行高度');
      if(!vertical && !lateral && !near(sample.y,r.railY))throw Error('进叉机构尚未收回');
    }
    const arrived=f.robots.map((sample,i)=>{
      if(sample.id!==active)return true;
      const r=this.robots[i],goal=this.goals[i],pack=this.geometry.packs[r.packIndex];
      if(vertical)
        return move(r,'z',sample,action==='lift'?goal.z:r.lowZ,c.liftMps*dt);
      if(lateral) {
        const ok=move(r,'y',sample,action==='insert'?goal.y:r.railY,c.forkMps*dt);
        r.x=goal.x-(r.y-goal.y)*Math.tan(goal.yawRad);
        return ok;
      }
      const targetX=action==='approach'?pack.x+(removing ? .12 : -.12):action==='align'?goal.railX:r.homeX;
      const xReady=move(r,'x',sample,targetX,c.railMps*dt);
      const yawReady=move(r,'yawRad',sample,action==='align'?goal.yawRad:0,.10*dt);
      return xReady && yawReady;
    });
    if(arrived.every(Boolean))this.advance();
  }
  step(dt,bay) {
    if(!Number.isFinite(dt)||dt<0)throw new RangeError('换电步长应为非负有限秒数');
    let remaining=dt;
    while(remaining>1e-10 && !this.done && !this.fault) {
      const interval=Math.min(tickS,remaining);
      this.elapsedS+=interval;remaining-=interval;
      try {
        if(this.elapsedS>this.settings.timeoutS)throw Error('自动换电超时');
        this.tick(interval,bay);
      } catch(error) {this.fault=error?.message || '换电传感器反馈无效';}
    }
    return this.snapshot();
  }
  snapshot() {
    const {active=null,phase,label}=this.stage;
    const pair=this.robots.flatMap((r,i)=>r.id===active?[[r,this.goals[i]]]:[]);
    return {phase:this.fault?'fault':phase,label:this.fault?'换电停止':label,done:this.done,
      feedback:this.fault?null:this.feedback??null,
      fault:this.fault,elapsedS:this.elapsedS,locked:this.fastener===1 && this.onVehicle!==null,
      onVehicle:this.onVehicle,fastener:this.fastener,active,
      alignmentErrorM:pair.length?Math.max(...pair.map(([r,p])=>distance(r,p))):null,
      xErrorM:pair.length?Math.max(...pair.map(([r,p])=>Math.abs(r.x-p.x))):null,
      heightErrorM:pair.length?Math.max(...pair.map(([r,p])=>Math.abs(r.z-p.z))):null,
      robots:this.robots.map(r=>({...r}))};
  }
}
