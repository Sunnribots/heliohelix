// Repeatable one- or two-aisle comparison. Only aggregate metrics leave the run.
import {Engine} from './engine.mjs';
import {CleaningTrial,INTERACTIONS} from './interactions.mjs';
import {withWashDesign} from './wash-design.mjs';
import {departureScene} from './service.mjs';

export function measureDesign(source,design,period) {
  const multi=!!source.road.finishAtExit;
  const input=multi?departureScene(source,'normal'):source;
  const scene={...withWashDesign(input,design),lighting:{...source.lighting,period},mission:{mode:multi?'continuous':'find'}};
  const engine=new Engine(scene);
  const trial=new CleaningTrial(scene,INTERACTIONS.map(s=>s.id).filter(id=>multi || id!=='service'),{observer:engine.observer});
  const order=scene.mirrors.map(m=>m.id);
  const seconds={},arm=scene.vehicle.arm;
  // Evaluation only. Physical standoff never feeds the planner.
  const truth=new Map(scene.mirrors.map(m=>[m.id,m]));
  let washSamples=0,standoffSum=0,slideSum=0;
  let s=trial.snapshot(),reverse=0,bow=false,motionFault=false,peakM=0,forceN=0,peakSpeed=0,held=0;
  let peakSlideSpeed=0,peakAcceleration=0,slideM=0,travelM=0,minTransferGap=Infinity;
  for(let n=0;n<(multi?40000:9000)&&!s.done;n++){
    const prev=s,{x,y,yaw}=s.pose;
    s=trial.step(.1,engine.near(x,y).values());
    const dx=s.pose.x-x,dy=s.pose.y-y,d=Math.hypot(dx,dy);
    travelM+=d;
    peakSpeed=Math.max(peakSpeed,d*10);
    if(dx*Math.cos(yaw)+dy*Math.sin(yaw)<-1e-7)reverse++;
    bow||=!!s.bowHit;
    if(d>1e-6 && s.transfer){
      motionFault||=s.armExtensionM!==0 || s.armExtensionVelocityMps!==0;
      minTransferGap=Math.min(minTransferGap,s.transfer.clearanceM??-Infinity);
    }
    forceN=Math.max(forceN,s.forceN??0);
    slideM+=Math.abs(s.armExtensionM-prev.armExtensionM);
    peakM=Math.max(peakM,s.armExtensionM);
    peakSlideSpeed=Math.max(peakSlideSpeed,Math.abs(s.armExtensionVelocityMps));
    peakAcceleration=Math.max(peakAcceleration,Math.abs(s.armExtensionVelocityMps-prev.armExtensionVelocityMps)*10);
    if(s.phase==='沿镜面清洗' && truth.has(s.targetId)) {
      const panel=truth.get(s.targetId);
      standoffSum+=(s.pose.x-panel.x)*Math.cos(panel.azimuth)+(s.pose.y-panel.y)*Math.sin(panel.azimuth);
      slideSum+=s.armExtensionM;
      washSamples++;
    }
    seconds[s.phase]=(seconds[s.phase]??0)+1;
    // Stop a stalled candidate, never count a timed-out pass as complete.
    held=prev.phase===s.phase && prev.meters===s.meters?held+1:0;
    if((held>300 && (!s.service || s.service.phase==='work')) || s.service?.phase==='blocked')break;
    if(s.continuation==='extend')s=trial.resume();
  }
  const ordered=ids=>order.length===ids.length && order.every((id,i)=>ids[i]===id);
  const eligible=s.done && ordered(s.completedIds) && ordered(s.estimatedIds) && !s.missed.length &&
    s.armMode==='stowed' && !reverse && !bow && !motionFault && minTransferGap>=arm.servo.transferClearanceM;
  const round=n=>+n.toFixed(4);
  return {design,period,multi,eligible,done:s.done,completed:s.completedIds.length,assigned:order.length,
    missed:s.missed.map(row=>1+order.indexOf(row.id)),phase:s.phase,
    stops:s.service?.completedStops??0,widthM:scene.vehicle.transportWidth,laneM:scene.road.width,pinM:arm.pinLength,strokeM:arm.strokeM,
    meanStandoffM:washSamples?round(standoffSum/washSamples):null,
    meanWashExtensionM:washSamples?round(slideSum/washSamples):null,
    peakM:round(peakM),remainingM:round(arm.strokeM-peakM),peakSpeed:round(peakSpeed),
    peakSlideSpeed:round(peakSlideSpeed),peakAcceleration:round(peakAcceleration),peakForceN:round(forceN),
    reverse,bow,motionFault,transfers:s.transferCount,minTransferGapM:Number.isFinite(minTransferGap)?round(minTransferGap):null,
    travelM:round(travelM),slideM:round(slideM),timeS:round(s.elapsedS),areaM2:round(s.cleanedAreaM2),
    rate:round(s.cleanedAreaM2*3600/s.elapsedS),seconds:Object.fromEntries(Object.entries(seconds).map(([k,v])=>[k,v/10]))};
}
