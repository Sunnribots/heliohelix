// Simulator boundary. Only the emitter receives the neighbourhood and physical pose.
// Control sees range returns, decoded marker IDs and task annotations. A visible
// OctoMap cell alone grants neither a mirror pose nor permission to wash.
import {localToWorld,vehicleFrame} from './truck.mjs';
import {bearing,environment,transmission} from './optical-feedback.mjs';
import {observeCorners} from './corner-echo.mjs';

const sub=(a,b)=>({x:a.x-b.x,y:a.y-b.y,z:a.z-b.z});
const add=(a,d,t)=>({x:a.x+t*d.x,y:a.y+t*d.y,z:a.z+t*d.z});
const dot=(a,b)=>a.x*b.x+a.y*b.y+a.z*b.z;
const cross=(a,b)=>({x:a.y*b.z-a.z*b.y,y:a.z*b.x-a.x*b.z,z:a.x*b.y-a.y*b.x});
const norm=a=>Math.hypot(a.x,a.y,a.z);

function panel(m) {
  const c=Math.cos(m.azimuth),s=Math.sin(m.azimuth),h=Math.cos(m.tilt),t=Math.sin(m.tilt);
  return {m,u:{x:-s,y:c,z:0},v:{x:-c*h,y:-s*h,z:t},n:{x:c*t,y:s*t,z:h}};
}
function occludes({m,u,v,n},origin,ray) {
  const d=dot(ray,n);
  if(Math.abs(d)<1e-9)return false;
  const t=dot(sub(m,origin),n)/d;
  if(t<=0||t>=1)return false;
  const hit=sub(add(origin,ray,t),m);
  return Math.abs(dot(hit,u))<=m.width/2 && Math.abs(dot(hit,v))<=m.height/2;
}

// A sparse surface scanner. The sampling lattice is a quadrature on the
// reflector, not a set of known landmarks. Drop misses and quantize the
// slant range before fitting. The decoder never sees lattice indices.
function sample(p,panels,{origin,contains,range},resolution,env,up) {
  const {m,u,v}=p,points=[];
  for(let i=-2;i<=2;i++)for(let j=-2;j<=2;j++) {
    const q=add(add(m,u,m.width*i/4),v,m.height*j/4);
    const ray=sub(q,origin),d=norm(ray);
    if(!d || d>range || !contains(q.x,q.y,q.z,0))continue;
    if(panels.some(other=>other!==p && occludes(other,origin,ray)))continue;
    // The independent side range heads are optical. Only keep returns
    // above the simulated range-dependent receiver threshold.
    if(transmission(env,d)*range<d)continue;
    points.push(add(origin,bearing(ray,up,env),Math.round(d/resolution)*resolution/d));
  }
  return points;
}

// Stable three-point fit using the largest baseline and largest triangle.
// The in-plane origin is propagated from the decoded corners when available.
// Untracked scans use only the visible patch, with the installed panel size.
export function fitSurface(points,origin,dimensions,anchor) {
  if(points.length<3)return null;
  const a=points[0];
  let b=null,span=0;
  for(const p of points) {
    const d=sub(p,a),len=dot(d,d);
    if(len>span){b=d;span=len;}
  }
  if(!b)return null;
  let n,area=0;
  for(const p of points) {
    const v=cross(b,sub(p,a)),size=norm(v);
    if(size>area){area=size;n=v;}
  }
  if(area<.05*Math.sqrt(span))return null;
  const sign=dot(n,sub(origin,a))<0?-1:1;
  n={x:n.x*sign/area,y:n.y*sign/area,z:n.z*sign/area};
  const mean=points.reduce((s,p)=>add(s,p,1/points.length),{x:0,y:0,z:0});
  const center=anchor?add(anchor,n,dot(sub(mean,anchor),n)):mean;
  const {id,width,height}=dimensions;
  return {id,width,height,...center,azimuth:Math.atan2(n.y,n.x),tilt:Math.atan2(Math.hypot(n.x,n.y),n.z),samples:points.length};
}

export function receiveMirrors({pose,near,observer,mask,models,lighting,anchor,target,feedback}) {
  const env=environment(feedback,lighting);
  const camera={mode:env.mode,frames:0,detected:0,contrast:0,corrections:0,accepted:false};
  const result={echoes:null,visible:[],work:[],obstacles:[],camera};
  if(!observer || !mask)return result;
  const broad=observer.sense(pose,near,mask);
  const corners=['lidar','mmwave'].includes(models.nextMirror?.model);
  if(corners) {
    // Keep optical telemetry separate. Daylight changes the image contrast
    // but does not alter the standalone millimetre-wave radar measurement.
    const rows=observeCorners(pose,broad,near,observer,mask,models.nextMirror,lighting,feedback);
    result.echoes=rows.map(({camera:c,...echo})=>{
      camera.frames+=c.frames;
      camera.detected+=c.detected;
      camera.corrections+=c.corrections;
      camera.contrast=Math.max(camera.contrast,c.contrast);
      camera.accepted ||= c.accepted;
      return echo;
    });
  }
  if(!broad.length)return result;
  const cfg=models.currentMirror,frame=vehicleFrame(pose);
  const receivers=[];
  for(const [i,contains] of observer.fields(pose,mask).entries()) {
    if(!contains)continue;
    const sensor=observer.sensors[i],{id,range}=sensor;
    const work=sensor.role==='work' || id==='left-work' || id==='right-work';
    receivers.push({origin:localToWorld(sensor,pose,frame),contains,id,range,work});
  }
  const panels=broad.map(panel);
  for(const p of panels) {
    const {m,n}=p;
    const candidate=!m.background && models.nextMirror && !corners;
    const work=cfg && !m.background && (target==null || target===m.id);
    if(!candidate && !work && !m.background)continue;
    for(const r of receivers) {
      const front=dot(sub(r.origin,m),n)>0;
      const side=work && front && (cfg.model==='all'||r.work);
      if(!m.background && (env.mismatch || (!side && !(candidate && front))))continue;
      const points=sample(p,panels,r,(cfg?.resolutionMm??1)/1000,env,frame.up);
      const reading=fitSurface(points,r.origin,m,m.id===anchor?.id?anchor:null);
      if(!reading) {
        // A single return still marks an occupied cell. It cannot support
        // a plane fit, and must not silently disappear as an obstacle.
        if(m.background && points.length)result.obstacles.push({...points.reduce((best,q)=>
          Math.hypot(q.x-pose.x,q.y-pose.y)<Math.hypot(best.x-pose.x,best.y-pose.y)?q:best),id:m.id,
          width:.5,height:.5,tilt:Math.PI/2,azimuth:0,sensorId:r.id});
        continue;
      }
      reading.sensorId=r.id;
      if(m.background)result.obstacles.push(reading);
      else {
        if(candidate && front)result.visible.push(reading);
        if(side && Math.hypot(pose.x-reading.x,pose.y-reading.y)<=(cfg.rangeM??Infinity))
          result.work.push(reading);
      }
    }
  }
  // Retain the closest patch per detected obstruction. Peripheral returns
  // from a second head must not replace the obstacle directly ahead.
  result.obstacles.sort((a,b)=>Math.hypot(b.x-pose.x,b.y-pose.y)-Math.hypot(a.x-pose.x,a.y-pose.y));
  return result;
}
