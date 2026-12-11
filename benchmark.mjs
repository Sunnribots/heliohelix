import {readFile} from 'node:fs/promises';
import {performance} from 'node:perf_hooks';
import {Engine} from './engine.mjs';
import {routeLength, routePose, createDemo, importScene} from './scene.mjs';
import {createOccupancy} from './occupancy.mjs';

const scene=process.argv[2]?importScene(JSON.parse(await readFile(process.argv[2],'utf8'))):createDemo();
const occupancy=await createOccupancy(await readFile(new URL('./vendor/octomap.wasm',import.meta.url)));
const engine=new Engine({...scene,occupancy});
const catalog=new Map(scene.mirrors.map(m=>[m.id,m]));
for(const mirror of scene.service?.obstacleMirrors??[]){
  const id=mirror.id??('BG@'+mirror.x+','+mirror.y);
  if(!catalog.has(id))catalog.set(id,{...mirror,id});
}
const allMirrors=[...catalog.values()];
const length=routeLength(scene.route), times=[], counts=[];
let entered=0,left=0,initial=0,maxInterference=0,maxOverlap=0,maxArmMirror=0;
try{
  const n=Math.ceil(length);
  for(let i=0;i<=n;i++){
    const pose=routePose(scene.route,Math.min(i,length));
    const started=performance.now(), frame=engine.step(pose);
    const elapsed=performance.now()-started;
    if(i===0) initial=elapsed; else times.push(elapsed);
    const expected=allMirrors.filter(m=>Math.hypot(m.x-pose.x,m.y-pose.y)<=50);
    const ids=new Set(frame.mirrors.map(m=>m.id));
    if(ids.size!==expected.length||expected.some(m=>!ids.has(m.id)))throw Error('50 米镜位集合不匹配');
    entered+=frame.stats.added;left+=frame.stats.removed;
    maxOverlap=Math.max(maxOverlap,frame.stats.overlap);
    maxArmMirror=Math.max(maxArmMirror,frame.stats.armMirror);
    maxInterference=Math.max(maxInterference,frame.stats.interference);
    counts.push(ids.size);
  }
  times.sort((a,b)=>a-b);
  const ms=q=>+times[Math.ceil(times.length*q)-1].toFixed(2);
  console.log(JSON.stringify({scene:scene.name,steps:counts.length,routeM:+length.toFixed(2),
    mirrors:[Math.min(...counts),Math.max(...counts)],entered,left,maxOverlap,maxInterference,maxArmMirror,
    firstMs:+initial.toFixed(2),p50Ms:ms(.5),p95Ms:ms(.95),maxMs:ms(1)}));
}finally{occupancy.dispose();}
