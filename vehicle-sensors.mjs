// Transducers are the only layer that sees chassis and joint truth. The filter
// below can consume recorded transducer packets without a simulated chassis.
const rad=Math.PI/180;
const wrap=a=>Math.atan2(Math.sin(a),Math.cos(a));
const maxAgeMs=350;
const finite=Number.isFinite;
const joint=(value,bias=0)=>({
  // The mechanical zero switch is independent of the analogue offset.
  position:value?.position===0?0:Math.max(0,(value?.position??0)+bias),
  velocity:value?.velocity??0
});
const copy=value=>value==null?null:{...value};
function lag(last,goal,dt,ms) {
  if(!ms || Math.abs(last-goal)<1e-6)return goal;
  return last+(goal-last)*(-Math.expm1(-dt*1000/ms));
}

export class VehicleSensors {
  constructor(feedback={},replay=null) {
    this.cfg=feedback;
    this.replay=replay;
    this.history=[];
    this.odometerM=0;
    this.last=null;
    this.filtered=null;
    this.valve=null;
  }

  distance(commandM) {
    return commandM*(1-(this.cfg.speedSlipPct??0)/100);
  }

  // Slip changes the realized body increment, never the planned waypoints.
  drive(from,to,dt) {
    const target=this.steer(from,to,dt);
    const k=this.distance(1);
    if(k===1)return target;
    return {...target,x:from.x+(target.x-from.x)*k,y:from.y+(target.y-from.y)*k,
      yaw:from.yaw+wrap(target.yaw-from.yaw)*k};
  }

  // Realize the previewed turn with a first-order steering response.
  // Reintegrate the chord at the achieved heading, without dry steering.
  steer(from,to,dt) {
    const ms=this.cfg.steeringLagMs;
    if(!ms)return to;
    const ds=Math.hypot(to.x-from.x,to.y-from.y);
    if(!ds)return {...to,yaw:from.yaw,inner:this.inner??0};
    const k=lag(this.k??0,wrap(to.yaw-from.yaw)/ds,dt,ms);
    const yaw=from.yaw+k*ds,mid=(from.yaw+yaw)/2;
    this.k=k;
    this.inner=lag(this.inner??0,to.inner??0,dt,ms);
    return {...to,x:from.x+ds*Math.cos(mid),y:from.y+ds*Math.sin(mid),yaw,inner:this.inner};
  }

  hydraulic(command,angle,dt) {
    const ms=this.cfg.hydraulicLagMs;
    const prior=this.valve??{command:this.lastSlide??0,angle:this.lastSlew??0};
    this.valve={command:lag(prior.command,command,dt,ms),angle:lag(prior.angle,angle,dt,ms)};
    return {...this.valve};
  }

  // Isolate the load cell from the side range scanner. A finite mirror can
  // only press the roller where its edge is within the bristle radius.
  brushLoad(panel,plane,center,radius) {
    if(!panel)return this.contact(0);
    const project=a=>(center.x-panel.x)*a.x+(center.y-panel.y)*a.y+(center.z-panel.z)*a.z;
    const edge=Math.max(0,Math.abs(project(plane.u))-panel.width/2);
    const normal=project(plane.n);
    return this.contact(normal<0 || Math.abs(project(plane.v))>panel.height/2?0:Math.hypot(normal,edge)-radius);
  }

  load(forceN) {
    if(!finite(forceN) || this.cfg.forceLost)return {forceN:null,ok:false};
    return {forceN,ok:forceN>=12 && forceN<=220};
  }

  // Equivalent brush load derived from measured compression. The stiffness
  // and force window are study values, not a calibrated load cell.
  contact(gapM) {
    if(!finite(gapM)||this.cfg.forceLost)return {forceN:null,ok:false};
    return this.load(Math.max(0,4000*Math.max(0,-gapM)+(this.cfg.forceBiasN??0)));
  }

  measure({timeS,pose,speedMps=0,rtk,slide,slew,armControl,steering,navigation=true,armEnabled=true}) {
    const cfg=this.cfg,previous=this.last;
    const mid=previous?previous.yaw+wrap(pose.yaw-previous.yaw)/2:pose.yaw;
    const dx=previous?pose.x-previous.x:0,dy=previous?pose.y-previous.y:0;
    const chord=Math.hypot(dx,dy);
    const direction=(dx*Math.cos(mid)+dy*Math.sin(mid))<0?-1:1;
    const scale=(1+(cfg.wheelBiasPct??0)/100)/this.distance(1);
    const wheelDistanceM=direction*chord*scale;
    // The IMU integrates a constant gyro bias over simulation time.
    const imuYawRad=pose.yaw+(cfg.imuDriftDegS??0)*rad*timeS;
    const reason=navigation && cfg.imuLost?'IMU 信号丢失':
      navigation && cfg.wheelLost?'轮速信号丢失':
      navigation && rtk && (cfg.rtkLost || !rtk.usable)?'RTK 定位不可用':
      armEnabled && cfg.encoderLost?'机械臂编码器信号丢失':null;
    this.origin??={x:pose.x,y:pose.y};
    this.last={x:pose.x,y:pose.y,yaw:pose.yaw};
    return {timeS,reason,imuYawRad,wheelDistanceM,speedMps:speedMps*(1+(cfg.wheelBiasPct??0)/100),
      // Without satellite fixes only the initial dispatch point is known.
      origin:this.filtered?null:{...this.origin},
      fix:rtk && navigation?{x:rtk.observedX,y:rtk.observedY}:null,
      z:pose.z??0,pitch:pose.pitch??0,roll:pose.roll??0,roughnessM:pose.roughnessM,
      slide:joint(slide,(cfg.encoderBiasMm??0)/1000),slew:joint(slew),armControl:copy(armControl),
      steering:steering?{...steering,wheelRad:steering.wheelRad?.slice()}:null};
  }

  sample(input) {
    const {timeS}=input;
    const raw=this.replay?this.replay(timeS):this.measure(input);
    const invalid=reason=>({usable:false,reason,raw,pose:null,speedMps:0,wheelDistanceM:0,
      odometerM:this.odometerM,ageMs:null,slide:null,slew:null,armControl:null,steering:null});
    const reject=reason=>{
      this.history.length=0;this.frame=null;
      return invalid(reason);
    };
    if(!raw || !finite(raw.timeS) || raw.timeS>timeS+1e-8)return reject('传感器数据缺失');
    if(raw.reason)return reject(raw.reason);
    const latency=(this.cfg.latencyMs??0)/1000;
    const cutoff=timeS-latency;
    // Reject backwards time and duplicate telemetry instead of applying one
    // encoder increment twice. The last delayed observation is held between ticks.
    if(this.received!=null && raw.timeS<=this.received)return reject('传感器时间戳未更新');
    this.received=raw.timeS;
    const validJoint=j=>j && finite(j.position) && finite(j.velocity);
    if(![raw.imuYawRad,raw.wheelDistanceM,raw.speedMps,raw.z,raw.pitch,raw.roll].every(finite) ||
       !validJoint(raw.slide) || !validJoint(raw.slew) ||
       raw.fix && ![raw.fix.x,raw.fix.y].every(finite))return reject('传感器读数无效');
    this.history.push(raw);
    let distance=0;
    while(this.history.length && this.history[0].timeS<=cutoff+1e-8) {
      const frame=this.history.shift(),last=this.filtered;
      let x,y;
      if(!last) {
        const seed=frame.fix??frame.origin;
        if(!seed || !finite(seed.x) || !finite(seed.y))return reject('缺少初始定位');
        ({x,y}=seed);
      } else {
        // Wheel increment over the sample chord, rotated using the two IMU
        // headings. RTK innovation corrects accumulated drift and wheel slip.
        const mid=last.yaw+wrap(frame.imuYawRad-last.yaw)/2;
        x=last.x+Math.cos(mid)*frame.wheelDistanceM;
        y=last.y+Math.sin(mid)*frame.wheelDistanceM;
        if(frame.fix) {
          x+=.85*(frame.fix.x-x);
          y+=.85*(frame.fix.y-y);
        }
      }
      distance+=frame.wheelDistanceM;
      this.odometerM+=Math.abs(frame.wheelDistanceM);
      this.filtered={x,y,yaw:frame.imuYawRad,z:frame.z,pitch:frame.pitch,roll:frame.roll,roughnessM:frame.roughnessM};
      this.frame=frame;
    }
    const frame=this.frame;
    if(!frame)return invalid('等待传感器首帧');
    const ageMs=Math.max(0,(timeS-frame.timeS)*1000);
    if(ageMs>maxAgeMs+1e-6)return {...invalid('传感器数据超时'),ageMs};
    this.lastSlide=frame.slide.position;
    this.lastSlew=frame.slew.position;
    return {usable:true,reason:null,raw,ageMs,pose:{...this.filtered},speedMps:frame.speedMps,
      imuYawRad:frame.imuYawRad,wheelDistanceM:distance,odometerM:this.odometerM,
      slide:copy(frame.slide),slew:copy(frame.slew),armControl:copy(frame.armControl),steering:copy(frame.steering)};
  }
}
