import {SignalSampler} from './signal-sampler.mjs';

// Keep a bounded window in simulation time, independently of render cadence,
// chart visibility or playback speed. Every entry is one real control frame.
export const HISTORY_LIMIT=4096;
export class SignalHistory {
  constructor(sensors,settings) {
    this.sampler=new SignalSampler(sensors,settings);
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

  record(time,pass,pose,near,echoes,sensorMask,targetId) {
    const last=this.samples.at(-1);
    if(last && !last.gap && last.pass===pass && time-last.time<.5-1e-8)return;
    this.append({time,pass,...this.sampler.sample(pose,near,echoes,sensorMask,targetId)});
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
