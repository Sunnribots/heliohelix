import {SignalSampler} from './signal-sampler.mjs';

// Keep a bounded window in simulation time, independently of render cadence,
// chart visibility or playback speed. Every entry is one real control frame.
export const HISTORY_LIMIT=4096;
export class SignalHistory {
  constructor(sensors,settings,controllers) {
    this.controllers=controllers?[...controllers]:undefined;
    this.sampler=new SignalSampler(sensors,settings);
    this.condition=settings?.model==='lidar'?'镜面洁净度 '+(settings.mirrorCleanPct??100)+'% · 胶带有效面积 '+(settings.tapeClearPct??100)+'%':
      settings?.model==='mmwave'?'镜面洁净度 '+(settings.mirrorCleanPct??100)+'% · 反射器损耗 '+(settings.reflectorLossDb??0)+' dB':'';
    this.model=this.sampler.model;
    this.sensors=sensors.map(({id,label})=>({id,label:label??id}));
    this.samples=[];
    this.revision=0;
  }

  append(frame) {
    if(this.samples.length>=HISTORY_LIMIT)this.samples.shift();
    this.samples.push(frame);
    this.revision++;
  }

  record(time,pass,pose,near,echoes,sensorMask,targetId=null,observedId) {
    const last=this.samples.at(-1);
    const echo=targetId==null?null:echoes?.find(row=>row.mirrorId===targetId);
    const currentPermit=observedId===undefined || targetId==null?null:observedId===targetId;
    // Retain the exact tick of a new lock, loss or reacquisition, including
    // brief side sensor outages between the normal half-second samples.
    if(last && !last.gap && last.pass===pass && last.targetId===targetId &&
       last.currentPermit===currentPermit &&
       (last.lateralM!=null)===(echo?.lateralM!=null) && time-last.time<.5-1e-8)return;
    // Both offsets refer to the very same acquisition pose, even on a tick
    // where the vehicle moves or switches to the next target after washing.
    const mirror=targetId==null?null:near.find(m=>m.id===targetId);
    const trueLateralM=mirror?(pose.x-mirror.x)*Math.cos(mirror.azimuth)+
      (pose.y-mirror.y)*Math.sin(mirror.azimuth):null;
    this.append({time,pass,observedId:observedId??null,currentPermit,trueLateralM,lateralM:echo?.lateralM??null,
      ...this.sampler.sample(pose,near,echoes,sensorMask,targetId)});
  }

  // Append this integration step's commands and actuator outputs only to its
  // own observation. Never copy a previous command into a gap or a past frame.
  feedback(trial) {
    const row=this.samples.at(-1);
    if(!row || row.gap || row.time!==trial.elapsedS || row.pass!==trial.pass)return;
    const arm=trial.enabled.has('telescope') && trial.scene.vehicle.arm;
    const valid=arm && trial.targetGapM!=null && trial.gap!=null && trial.current!=null && trial.current===row.targetId;
    const measured=valid && Number.isFinite(trial.measuredGapM);
    Object.assign(row,{
      lighting:trial.lighting,
      armMotionPhase:arm?trial.armMotionPhase:null,
      armTargetExtensionM:arm?trial.armTargetExtensionM:null,
      armExtensionM:arm?trial.armExtensionM:null,
      targetGapM:valid?trial.targetGapM:null,gapM:valid?trial.gap:null,
      gapErrorMm:valid?(trial.gap-trial.targetGapM)*1000:null,
      measuredGapM:measured?trial.measuredGapM:null,
      measuredGapErrorMm:measured?(trial.measuredGapM-trial.targetGapM)*1000:null,
      parallelErrorRad:valid?trial.angle:null
    });
  }

  // Preserve both edges of each interval when the mirror observer was off.
  // A long charging session must not evict the last stretch of actual signals.
  gap(time,pass) {
    const last=this.samples.at(-1);
    if(last && time<=last.time+1e-8)return;
    if(last?.gap && last.pass===pass && this.samples.at(-2)?.gap) {
      if(time-last.time<.5-1e-8)return;
      this.samples.pop();
    }
    this.append({time,pass,gap:true,sensors:[]});
  }
}
