// Local axes are forward, left, up. The fixed plug and vehicle socket normals face each other.
const defaults = {
  entryDistanceM: 6, entryLateralM: -.22, entryYawRad: .035,
  alignDistanceM: 1.8, approachMps: 1, alignMps: .32, minTurnRadiusM: 5.5,
  positionToleranceM: .035, headingToleranceRad: Math.PI / 120, stoppedMps: .01,
  settleSeconds: .75, insertionSeconds: 1.2, timeoutSeconds: 90,
  powerKW: 120, efficiency: .94, strokeM: .32
};
const angle = a => Math.atan2(Math.sin(a), Math.cos(a));
const clamp = (value,min,max) => Math.min(max,Math.max(min,value));
function poseAt(frame, local) {
  const c=Math.cos(frame.yaw), s=Math.sin(frame.yaw);
  return {x:frame.x+c*local.x-s*local.y, y:frame.y+s*local.x+c*local.y,
    z:frame.z+local.z, yaw:angle(frame.yaw+local.yaw)};
}
const inMap = p => [p.x,p.y,p.z??0].every(n=>Number.isFinite(n) && Math.abs(n)<16384);
function poseValue(value, label) {
  if (!value || !inMap(value) || !Number.isFinite(value.yaw)) {
    throw new Error(label+'坐标或朝向无效');
  }
  return {x:value.x,y:value.y,z:value.z??0,yaw:angle(value.yaw)};
}
export function normalizeDocking(options) {
  if(options===null) return null;
  if(options!==undefined && (!options || Array.isArray(options) || typeof options!=='object')) throw new Error('维护舱配置应为对象');
  const config={...defaults,...options};
  for(const key of Object.keys(defaults)) {
    const signed = key==='entryLateralM' || key==='entryYawRad';
    if(!Number.isFinite(config[key]) || (!signed && config[key]<=0)) throw new Error('维护舱参数无效 '+key);
  }
  if(config.efficiency>1 || config.powerKW*config.efficiency/3600===0 || config.entryDistanceM>=16384 || Math.abs(config.entryLateralM)>=16384
    || config.headingToleranceRad>=Math.PI/2 || Math.abs(config.entryYawRad)>=Math.PI/2
    || config.alignDistanceM>=config.entryDistanceM || config.alignMps>config.approachMps || config.stoppedMps>=config.alignMps
    || config.positionToleranceM>=config.alignDistanceM || config.strokeM>3 || config.timeoutSeconds>3600) throw new Error('维护舱对接参数超出可用范围');
  config.bayPose=poseValue(config.bayPose??{x:0,y:0,z:0,yaw:0},'舱内停车位');
  config.stationPort=config.stationPort==null?null:poseValue(config.stationPort,'桩侧对接口');
  return config;
}

export class DockingTrial {
  constructor(vehicle, routeStart, options) {
    this.config=normalizeDocking(options);
    if(!this.config || !vehicle.battery || !vehicle.chargePort) throw new Error('此构型未配置电池、车电口或维护舱');
    this.socket=poseValue(vehicle.chargePort,'车电口');
    const {capacityKWh,initialSoc}=vehicle.battery;
    if(!Number.isFinite(capacityKWh) || capacityKWh<=0 || !Number.isFinite(initialSoc) || initialSoc<0 || initialSoc>1) throw new Error('动力电池容量或初始电量无效');
    this.capacity=capacityKWh;
    this.stored=capacityKWh*initialSoc;
    this.sessionStartKWh=this.stored;
    const anchor=poseValue(routeStart,'路线起点'), bay=poseAt(anchor,this.config.bayPose);
    const port=poseAt(bay,this.config.stationPort??{...this.socket,yaw:this.socket.yaw+Math.PI});
    // Resolve the desired axle/body pose from the fixed plug and configured socket, keeping the floor height fixed.
    const yaw=angle(port.yaw+Math.PI-this.socket.yaw), tip=poseAt({x:0,y:0,z:0,yaw},this.socket);
    this.target={x:port.x-tip.x,y:port.y-tip.y,z:bay.z,yaw};
    this.station={bay,port,strokeM:this.config.strokeM,length:vehicle.length,width:vehicle.width};
    this.entry=poseAt(bay,{x:-this.config.entryDistanceM,y:this.config.entryLateralM,z:0,yaw:this.config.entryYawRad});
    if(![bay,port,this.target,this.entry].every(inMap)) throw new Error('维护舱、进舱点或桩口超出本地八叉树范围');
    this.pose={...this.entry};
    this.externalFeedback=false;
    this.phase='idle'; this.speed=0; this.plug=0; this.elapsed=0; this.phaseTime=0;
  }
  start() {
    if(!['idle','fault','disconnected'].includes(this.phase)) return this.snapshot();
    this.sessionStartKWh=this.stored; this.externalFeedback=false;
    this.pose={...this.entry}; this.speed=0; this.plug=0; this.elapsed=0; this.transition('approach');
    return this.snapshot();
  }
  disconnect() {
    this.speed=0; this.plug=0; this.transition('disconnected');
    return this.snapshot();
  }
  transition(phase) { this.phase=phase; this.phaseTime=0; }
  errors() {
    const socket=poseAt(this.pose,this.socket), plug=this.station.port;
    return {positionErrorM:Math.hypot(socket.x-plug.x,socket.y-plug.y,socket.z-plug.z),
      headingErrorRad:Math.abs(angle(socket.yaw-plug.yaw-Math.PI))};
  }
  canMate() {
    const {positionErrorM,headingErrorRad}=this.errors(), c=this.config;
    return positionErrorM<=c.positionToleranceM && headingErrorRad<=c.headingToleranceRad && Math.abs(this.speed)<=c.stoppedMps;
  }
  fail() { this.speed=0; this.plug=0; this.transition('fault'); }
  drive(dt,external) {
    const c=this.config, goal=this.target, p=this.pose, cs=Math.cos(goal.yaw), sn=Math.sin(goal.yaw);
    const dx=(goal.x-p.x)*cs+(goal.y-p.y)*sn, lateral=-(p.x-goal.x)*sn+(p.y-goal.y)*cs;
    if(dx<=c.alignDistanceM && this.phase==='approach') this.transition('align');
    if(dx<=Math.min(.008,c.positionToleranceM/4)) {
      if(!external) this.speed=0;
      if(this.canMate()) this.transition('settle');
      else if(!external) this.fail();
      return;
    }
    if(external) return;
    const heading=angle(p.yaw-goal.yaw);
    if(Math.abs(heading)>=Math.PI/2){this.fail();return;}
    // Terminal cubic from measured lateral error and heading to the port. Recompute the first curvature
    // each tick; bound it by the minimum turn radius and integrate only forward wheel motion.
    const slope=Math.tan(heading), curvature=clamp((-6*lateral/(dx*dx)-4*slope/dx)/(1+slope*slope)**1.5,-1/c.minTurnRadiusM,1/c.minTurnRadiusM);
    this.speed=Math.min(this.phase==='align'?c.alignMps:c.approachMps,dx/(dt*Math.max(.1,Math.cos(heading))));
    const distance=this.speed*dt, turn=distance*curvature, mid=p.yaw+turn/2;
    const next={x:p.x+distance*Math.cos(mid),y:p.y+distance*Math.sin(mid),z:p.z,yaw:angle(p.yaw+turn)};
    if(inMap(next) && Number.isFinite(next.yaw)) this.pose=next;
    else this.fail();
  }
  step(dt,observation) {
    if(!Number.isFinite(dt)||dt<0) throw new Error('对接仿真步长应为非负有限秒数');
    if(observation) {
      try {
        const pose=poseValue(observation.pose,'车位反馈');
        if(!Number.isFinite(observation.speedMps)) throw new Error('车速反馈无效');
        this.pose=pose; this.speed=observation.speedMps; this.externalFeedback=true;
      } catch(error) { this.fail(); throw error; }
    } else if(this.externalFeedback && dt>0 && !['idle','fault','disconnected'].includes(this.phase)) {
      // External observations apply to the supplied interval. Never silently return to synthetic motion on loss of feedback.
      this.fail();
    }
    if(!this.canMate()) {
      if(this.phase==='settle') this.transition('align');
      else if(['connect','charging','full'].includes(this.phase)) this.fail();
    } else if(observation && (this.phase==='approach'||this.phase==='align')) this.transition('settle');
    let left=dt;
    while(left>0) {
      if(['idle','disconnected','fault','full'].includes(this.phase)) break;
      if(this.phase==='charging') {
        const rate=this.config.powerKW*this.config.efficiency/3600;
        const remaining=this.capacity-this.stored;
        this.stored=left>=remaining/rate?this.capacity:Math.min(this.capacity,this.stored+rate*left);
        if(this.stored>=this.capacity) this.transition('full');
        break;
      }
      const budget=this.config.timeoutSeconds-this.elapsed;
      if(budget<=0) {this.fail();break;}
      let used;
      if(this.phase==='approach'||this.phase==='align') {
        used=Math.min(left,budget,observation?Infinity:.05);
        this.drive(used,!!observation);
      } else {
        // Split exactly at settling and insertion boundaries: partial ticks must not discard charging time.
        const settling=this.phase==='settle', duration=settling?this.config.settleSeconds:this.config.insertionSeconds;
        const remaining=duration-this.phaseTime;
        used=Math.min(left,budget,remaining);
        this.phaseTime+=used;
        if(!settling) this.plug=Math.min(1,this.phaseTime/duration);
        if(used>=remaining) {
          if(settling) this.transition('connect');
          else {this.plug=1; this.transition(this.stored>=this.capacity?'full':'charging');}
        }
      }
      left-=used;
      this.elapsed+=used;
    }
    return this.snapshot();
  }
  snapshot() {
    return {phase:this.phase,pose:{...this.pose},station:this.station,...this.errors(),speedMps:this.speed,
      plugged:this.plug===1,plugFraction:this.plug,soc:this.stored/this.capacity,storedKWh:this.stored,
      deliveredKWh:this.stored-this.sessionStartKWh,powerKW:this.phase==='charging'?this.config.powerKW:0};
  }
}
