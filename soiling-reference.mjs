import {Engine} from './engine.mjs';
import {routeLength,routePose,terrainPose} from './scene.mjs';
import {modelDefaults,resolveLighting} from './models.mjs';
import {observeCorners} from './corner-echo.mjs';

const stepM=.10, confirmationFrames=3;

function target(scene,mirror) {
  const {stationM,azimuth,width}=mirror;
  if(!Number.isFinite(stationM))throw Error('参考试验需要任务镜里程 '+mirror.id);
  const section=scene.road?.workSections?.findLast(s=>s.fromM<=stationM);
  const gate=scene.road?.continueAtM;
  const from=Math.max(section?.fromM??0,gate<=stationM?gate:0);
  const arm=scene.vehicle.arm;
  // Same forward tangent and shoulder-at-leading-edge stop as approachPlan.
  const yaw=routePose(scene.route,stationM).yaw;
  const c=Math.cos(azimuth),s=Math.sin(azimuth),sign=Math.sign(c*Math.sin(yaw)-s*Math.cos(yaw));
  const entry=-width/2-(arm?arm.mountX+arm.shoulderForward:0);
  return {from,frames:0,last:-2,runway:pose=>
    entry-sign*((pose.y-mirror.y)*c-(pose.x-mirror.x)*s)};
}

function front(pose,m) {
  const lateral=(pose.x-m.x)*Math.cos(m.azimuth)+(pose.y-m.y)*Math.sin(m.azimuth);
  return lateral*Math.sin(m.tilt)+(pose.z-m.z)*Math.cos(m.tilt)>=-.1;
}

function quantile(sorted,q) {
  if(!sorted.length)return null;
  const i=(sorted.length-1)*q,lo=Math.floor(i);
  return sorted[lo]+(sorted[Math.ceil(i)]-sorted[lo])*(i-lo);
}

// One centreline sweep for every scenario. Each frame represents 0.10 m of
// travel, not elapsed time in the closed-loop run. No pose is generated during
// a stop or service detour. Only task mirrors unlocked on this section compete.
// An independent corner estimate must be available on three successive frames.
// Report the lead remaining at confirmation, never at the first unconfirmed hit.
// The last 3 m denominator includes dropouts and mirrors without a stable lock.
export function referenceComparison(scene,scenarios) {
  const engine=new Engine(scene);
  const lighting=resolveLighting(scene.lighting);
  const mask=(1<<scene.sensors.length)-1;
  const targets=new Map(scene.mirrors.map(m=>[m.id,target(scene,m)]));
  const runs=scenarios.map(scenario=>{
    if(!['lidar','mmwave'].includes(scenario.model))throw Error('参考试验只支持角标回波模型');
    const settings={...modelDefaults('nextMirror',scenario.model),...scenario};
    return {scenario,settings,streaks:new Map(),leads:new Map(),validFrames:0};
  });
  let windowFrames=0,evaluable=0;
  const end=routeLength(scene.route);
  for(let k=0;k*stepM<end;k++) {
    const station=k*stepM;
    const pose=terrainPose(scene,routePose(scene.route,station));
    const near=[...engine.near(pose.x,pose.y).values()];
    const leads=new Map();
    for(const m of near) {
      const t=targets.get(m.id);
      if(!t || station<t.from || station>m.stationM)continue;
      const remaining=t.runway(pose);
      if(remaining<=1e-8)continue;
      if(t.last!==k-1)t.frames=0;
      t.last=k;
      if(++t.frames===confirmationFrames && !t.evaluable){t.evaluable=true;evaluable++;}
      leads.set(m.id,remaining);
      if(remaining<=3+1e-8)windowFrames++;
    }
    // Keep all nearby surfaces for occlusion even if outside the work section.
    const visible=engine.observer.sense(pose,near,mask).filter(m=>leads.has(m.id));
    for(const run of runs) {
      const echoes=observeCorners(pose,visible,near,engine.observer,mask,run.settings,lighting);
      const next=new Map();
      for(const row of echoes) {
        if(!row.estimate || !front(pose,row.estimate))continue;
        const remaining=leads.get(row.mirrorId);
        if(remaining<=3+1e-8)run.validFrames++;
        const streak=(run.streaks.get(row.mirrorId)??0)+1;
        next.set(row.mirrorId,streak);
        if(streak===confirmationFrames && !run.leads.has(row.mirrorId))
          run.leads.set(row.mirrorId,remaining);
      }
      run.streaks=next;
    }
  }
  return runs.map(({scenario,leads,validFrames})=>{
    const distances=[...leads.values()].sort((a,b)=>a-b);
    return {...scenario,total:targets.size,evaluable,stable:distances.length,
      windowFrames,validFrames,validPct:windowFrames?100*validFrames/windowFrames:null,
      medianLeadM:quantile(distances,.5),p10LeadM:quantile(distances,.1)};
  });
}
