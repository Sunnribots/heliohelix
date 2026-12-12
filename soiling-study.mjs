// ECS diagnostic. No coordinates, mirror IDs or raw protected input are exported.
import {readFileSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
import {Engine} from './engine.mjs';
import {CleaningTrial,INTERACTIONS} from './interactions.mjs';
import {importScene} from './scene.mjs';

// Negative controls vary the mirror alone. Stress runs reduce the individual
// receiver's link budget, without mapping glass reflectance to marker loss.
export const scenarios=[
  ...[100,80,60,40].flatMap(mirrorCleanPct=>[
    {model:'lidar',mirrorCleanPct,tapeClearPct:100},
    {model:'mmwave',mirrorCleanPct,reflectorLossDb:0}]),
  ...[3,6,10,13,20,30].flatMap(reflectorLossDb=>[
    {model:'lidar',mirrorCleanPct:80,tapeClearPct:Math.round(1000*10**(-reflectorLossDb/10))/10},
    {model:'mmwave',mirrorCleanPct:80,reflectorLossDb}])
];

export function driveTrial(scene,settings) {
  const config={...scene,models:{...scene.models,nextMirror:settings}};
  // Same vehicle and whole route, no unrelated service journeys.
  const engine=new Engine(config);
  const ids=INTERACTIONS.map(i=>i.id).filter(id=>id!=='service');
  const trial=new CleaningTrial(config,ids,{observer:engine.observer});
  const locked=new Set(),arrived=new Set(),contact=new Set();
  let s=trial.snapshot(),seen=0,total=0,lost=0,longest=0,stopped=0;
  for(let i=0;i<18000;i++) {
    const {x,y}=s.pose,prior=s.targetId;
    const approach=prior!=null && trial.plan?.stage==='approach';
    s=trial.step(.1,engine.near(x,y).values());
    if(s.targetId!=null) {
      locked.add(s.targetId);
      if(trial.plan?.stage==='wash')arrived.add(s.targetId);
      if(trial.contactReady && s.targetId===s.observedId && s.gapM!=null)contact.add(s.targetId);
    }
    // Include temporarily lost samples in the denominator. Do not count
    // repeated measurements of a stopped vehicle after the loss interlock.
    if(approach && lost<16) {
      total++;
      if(s.cornerEcho?.mirrorId===prior && s.cornerEcho.estimate){seen++;lost=0;}
      else longest=Math.max(longest,++lost);
    } else if(!approach)lost=0;
    if(s.done) {
      if(s.continuation==='extend'){s=trial.resume();continue;}
      break;
    }
    stopped=Math.hypot(s.pose.x-x,s.pose.y-y)<1e-8?stopped+1:0;
    if(stopped>=300)break;
  }
  return {...settings,total:scene.mirrors.length,locked:locked.size,arrived:arrived.size,
    contact:contact.size,washed:s.completedIds.length,trackedFrames:seen,approachFrames:total,
    trackedPct:total?+(100*seen/total).toFixed(2):null,maxLostS:longest/10,
    elapsedS:+s.elapsedS.toFixed(1),finished:s.done,phase:s.phase};
}

if(process.argv[1] && pathToFileURL(process.argv[1]).href===import.meta.url) {
  const scene=importScene(JSON.parse(readFileSync(process.env.HELIO_MULTI_FIELD,'utf8')));
  const modes=process.argv.slice(2);
  if(modes.includes('--reference')) {
    const {referenceComparison}=await import('./soiling-reference.mjs');
    for(const row of referenceComparison(scene,scenarios))console.log(JSON.stringify(row));
  } else {
    for(const [i,scenario] of scenarios.entries()) {
      if(modes.length && !modes.includes(String(i)))continue;
      console.log(JSON.stringify(driveTrial(scene,scenario)));
    }
  }
}
