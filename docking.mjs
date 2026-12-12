import {armPose,armCapsules,counterweightCorners} from './arm-geometry.mjs';
import {bowTube,BOW_TUBE_RADIUS,truckScale} from './truck.mjs';
// Local axes are forward, left, up. The fixed plug and vehicle socket normals face each other.
const defaults = {
  entryDistanceM: 6, entryLateralM: -.22, entryYawRad: .035,
  alignDistanceM: 1.8, approachMps: 1, alignMps: .32, minTurnRadiusM: 5.5,
  positionToleranceM: .035, headingToleranceRad: Math.PI / 120, stoppedMps: .01,
  settleSeconds: .75, timeoutSeconds: 90,
  powerKW: 120, efficiency: .94
};
const angle = a => Math.abs(a)<=Math.PI ? a : Math.atan2(Math.sin(a),Math.cos(a));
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
    || config.positionToleranceM>=config.alignDistanceM || config.timeoutSeconds>3600) throw new Error('维护舱对接参数超出可用范围');
  config.bayPose=poseValue(config.bayPose??{x:0,y:0,z:0,yaw:0},'舱内停车位');
  config.stationPort=config.stationPort==null?null:poseValue(config.stationPort,'桩侧对接口');
  return config;
}

// bay is the installed parking pose (world metres); stationPort is expressed in that bay frame.
export function stationSocket(vehicle,bay,config) {
  const socket=poseValue(vehicle.chargePort,'车电口');
  return poseAt(poseValue(bay,'维保停车位'),config?.stationPort??{...socket,yaw:socket.yaw+Math.PI});
}
function alignment(socket,pose,port,c,speedMps) {
  const tip=poseAt(pose,socket);
  const positionErrorM=Math.hypot(tip.x-port.x,tip.y-port.y,tip.z-port.z);
  const headingErrorRad=Math.abs(angle(tip.yaw-port.yaw-Math.PI));
  return {positionErrorM,headingErrorRad,aligned:positionErrorM<=c.positionToleranceM &&
    headingErrorRad<=c.headingToleranceRad && Number.isFinite(speedMps) && Math.abs(speedMps)<=c.stoppedMps};
}
export function parkingAlignment(vehicle,vehiclePose,stationPose,docking,speedMps) {
  const config=normalizeDocking(docking);
  if(!config || !vehicle.chargePort) return {aligned:false,positionErrorM:Infinity,headingErrorRad:Infinity};
  return alignment(vehicle.chargePort,poseValue(vehiclePose,'车辆停车位'),stationSocket(vehicle,stationPose,config),config,speedMps);
}

// The standalone exercise starts 6 m outside the bay. Its approach receiver
// has an assumed 8 m range, 1 mm position bins and 0.01 degree heading bins.
function approachReceiver(pose,bay) {
  const dx=pose.x-bay.x,dy=pose.y-bay.y,dz=pose.z-bay.z;
  if(Math.hypot(dx,dy,dz)>8)return null;
  const c=Math.cos(bay.yaw),s=Math.sin(bay.yaw),mm=x=>Math.round(x*1000)/1000;
  return {x:mm(dx*c+dy*s),y:mm(dy*c-dx*s),z:mm(dz),
    yaw:Math.round(angle(pose.yaw-bay.yaw)*18000/Math.PI)*Math.PI/18000};
}

// Bound the vehicle in its actual stowed configuration, including the arm guard, counterweight and tall probe tips.
export function shelterEnvelope(vehicle,sensors=[]) {
  const l=vehicle.length,w=vehicle.width,h=vehicle.height??3.45;
  let xmin=-l/2,xmax=l/2,halfWidth=w/2,top=h;
  function include({x,y,z},r=0) {xmin=Math.min(xmin,x-r);xmax=Math.max(xmax,x+r);halfWidth=Math.max(halfWidth,Math.abs(y)+r);top=Math.max(top,z+r);}
  const scale=truckScale({...vehicle,height:h});
  for(const sign of [-1,1]) for(const point of bowTube(sign,scale,vehicle.bowInsetM)) include(point,BOW_TUBE_RADIUS*Math.max(scale.x,scale.y,scale.z)+.035);
  const arm=armPose(vehicle,'stowed');
  if(arm) {
    for(const [a,b,r] of armCapsules(arm)){include(a,r);include(b,r);}
    if(arm.counterweight) for(const corner of counterweightCorners(arm.counterweight)) include(corner);
  }
  for(const sensor of sensors) include(sensor,.19);
  const parts=[vehicle.tank,...(vehicle.battery?.packs??[])].filter(Boolean);
  for(const part of parts) {
    include({x:part.x-part.length/2,y:Math.abs(part.y)+part.width/2,z:part.z+part.height/2});
    include({x:part.x+part.length/2,y:part.y,z:part.z});
  }
  for(const wheel of vehicle.wheels??[]) include({x:wheel.x,y:Math.abs(wheel.y)+wheel.width/2,z:wheel.radius*2});
  const vehicleWidth=2*halfWidth, length=2*Math.max(-xmin,xmax);
  return {length:Math.max(14,length+4),clearWidth:Math.max(7.2,vehicleWidth+3.6),
    doorWidth:Math.max(5.6,vehicleWidth+1.6),clearHeight:Math.max(5.8,top+1.0),vehicleWidth,vehicleTop:top,vehicleLength:length};
}
export class DockingTrial {
  constructor(vehicle, routeStart, options, feedback={}) {
    this.config=normalizeDocking(options);
    this.feedback=feedback;
    this.baySensor=approachReceiver;
    if(!this.config || !vehicle.battery || !vehicle.chargePort) throw new Error('此构型未配置电池、车电口或维护舱');
    this.socket=poseValue(vehicle.chargePort,'车电口');
    const {capacityKWh,initialSoc}=vehicle.battery;
    if(!Number.isFinite(capacityKWh) || capacityKWh<=0 || !Number.isFinite(initialSoc) || initialSoc<0 || initialSoc>1) throw new Error('动力电池容量或初始电量无效');
    this.capacity=capacityKWh;
    this.stored=capacityKWh*initialSoc;
    this.sessionStartKWh=this.stored;
    const anchor=poseValue(routeStart,'路线起点'), bay=poseAt(anchor,this.config.bayPose);
    const port=stationSocket(vehicle,bay,this.config);
    // Resolve the desired axle/body pose from the fixed plug and configured socket, keeping the floor height fixed.
    const yaw=angle(port.yaw+Math.PI-this.socket.yaw), tip=poseAt({x:0,y:0,z:0,yaw},this.socket);
    this.target={x:port.x-tip.x,y:port.y-tip.y,z:bay.z,yaw};
    this.station={bay,port,vehicle,length:vehicle.length,width:vehicle.width};
    this.entry=poseAt(bay,{x:-this.config.entryDistanceM,y:this.config.entryLateralM,z:0,yaw:this.config.entryYawRad});
    if(![bay,port,this.target,this.entry].every(inMap)) throw new Error('维护舱、进舱点或桩口超出本地八叉树范围');
    this.pose={...this.entry};
    this.externalFeedback=false;
    this.phase='idle'; this.speed=0; this.plug=0; this.elapsed=0; this.phaseTime=0;
  }
  start({pose=this.entry,storedKWh=this.stored}={}) {
    if(!['idle','fault','disconnected'].includes(this.phase)) return this.snapshot();
    const initial=poseValue(pose,'实际进舱车位');
    if(!Number.isFinite(storedKWh)||storedKWh<0||storedKWh>this.capacity) throw new RangeError('实际入舱电量无效');
    this.stored=storedKWh; this.sessionStartKWh=this.stored; this.externalFeedback=false;
    this.pose=initial; this.speed=0; this.plug=0; this.elapsed=0; this.transition('approach');
    return this.snapshot();
  }
  disconnect() {
    this.speed=0; this.plug=0; this.transition('disconnected');
    return this.snapshot();
  }
  transition(phase) { this.phase=phase; this.phaseTime=0; }
  errors() { return alignment(this.socket,this.pose,this.station.port,this.config,this.speed); }
  reading() {
    // ServiceController already supplies its own measured pose and wheel speed.
    if(this.externalFeedback)return {pose:this.pose,speedMps:this.speed};
    if(this.feedback.bayOffline || this.feedback.wheelLost)return null;
    const bay=this.station.bay,r=this.baySensor?.(this.pose,bay);
    if(!r || ![r.x,r.y,r.z,r.yaw,this.speed].every(Number.isFinite))return null;
    return {pose:poseAt(bay,r),speedMps:Math.round(this.speed*1000)/1000};
  }
  canMate(frame=this.reading()) {
    // A physical mismatch may veto a measured alignment, never authorize it.
    return !!frame && alignment(this.socket,frame.pose,this.station.port,this.config,frame.speedMps).aligned &&
      this.errors().aligned;
  }
  confirmConnection() {
    if(this.phase==='awaiting-connection' && this.canMate()) {
      this.plug=1; this.transition(this.stored>=this.capacity?'full':'charging');
    }
    return this.snapshot();
  }
  confirmSwap() {
    if(this.phase==='awaiting-connection' && this.canMate()) {
      this.stored=this.capacity; this.sessionStartKWh=this.stored; this.transition('full');
    }
    return this.snapshot();
  }
  fail() { this.speed=0; this.plug=0; this.transition('fault'); }
  drive(dt,external) {
    const frame=this.reading();
    if(!frame){this.fail();return;}
    const c=this.config, goal=this.target, p=frame.pose, cs=Math.cos(goal.yaw), sn=Math.sin(goal.yaw);
    const dx=(goal.x-p.x)*cs+(goal.y-p.y)*sn, lateral=-(p.x-goal.x)*sn+(p.y-goal.y)*cs;
    if(dx<=c.alignDistanceM && this.phase==='approach') this.transition('align');
    if(dx<=Math.min(.008,c.positionToleranceM/4)) {
      if(!external) this.speed=0;
      // Wait for the next wheel sample to confirm the stop command.
      if(Math.abs(frame.speedMps)>c.stoppedMps)return;
      if(this.canMate(frame)) this.transition('settle');
      else if(!external) this.fail();
      return;
    }
    if(external) return;
    const heading=angle(p.yaw-goal.yaw);
    if(Math.abs(heading)>=Math.PI/2){this.fail();return;}
    // Terminal cubic from measured lateral error and heading to the port. Recompute the first curvature
    // each tick; bound it by the minimum turn radius and integrate only forward wheel motion.
    const slope=Math.tan(heading);
    // Inside one lateral bin, avoid amplifying rounding noise by 1 / dx².
    const command=dx<.18 && Math.abs(lateral)<=.0011 ? -heading/dx :
      (-6*lateral/(dx*dx)-4*slope/dx)/(1+slope*slope)**1.5;
    const curvature=clamp(command,-1/c.minTurnRadiusM,1/c.minTurnRadiusM);
    this.speed=Math.min(this.phase==='align'?c.alignMps:c.approachMps,dx/(dt*Math.max(.1,Math.cos(heading))));
    this.advance(this.speed*dt,curvature);
  }
  advance(distance,curvature) {
    const p=this.pose;
    const turn=distance*curvature, mid=p.yaw+turn/2;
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
    const frame=this.reading();
    if(!frame && !['idle','fault','disconnected'].includes(this.phase))this.fail();
    if(!this.canMate(frame)) {
      if(this.phase==='settle') this.transition('align');
      else if(['awaiting-connection','charging','full'].includes(this.phase)) this.fail();
    } else if(observation && (this.phase==='approach'||this.phase==='align')) this.transition('settle');
    let left=dt;
    while(left>0) {
      if(['idle','disconnected','fault','full','awaiting-connection'].includes(this.phase)) break;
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
        const remaining=this.config.settleSeconds-this.phaseTime;
        used=Math.min(left,budget,remaining);
        this.phaseTime+=used;
        if(used>=remaining) this.transition('awaiting-connection');
      }
      left-=used;
      this.elapsed+=used;
    }
    return this.snapshot();
  }
  snapshot() {
    const errors=this.errors();
    return {phase:this.phase,pose:{...this.pose},station:this.station,...errors,aligned:this.phase!=='fault' && errors.aligned,speedMps:this.speed,
      plugged:this.plug===1,plugFraction:this.plug,soc:this.stored/this.capacity,storedKWh:this.stored,
      deliveredKWh:this.stored-this.sessionStartKWh,powerKW:this.phase==='charging'?this.config.powerKW:0};
  }
}
