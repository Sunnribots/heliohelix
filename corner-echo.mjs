// Marker coordinates use the glass centre as origin. Local X spans the width,
// Y the height and Z points out of the glass, matching the rendered panel.
import {MIRROR_RADIUS,pointCellKey,prismCellKeys} from './engine.mjs';
import {localToWorld,vehicleFrame} from './truck.mjs';

const signs=[[-1,-1],[1,-1],[1,1],[-1,1]];
const rim=.0275, frameBack=-.125;
const dot=(a,b)=>a.x*b.x+a.y*b.y+a.z*b.z;
const diff=(a,b)=>({x:a.x-b.x,y:a.y-b.y,z:a.z-b.z});
const along=(a,b,t)=>({x:a.x+b.x*t,y:a.y+b.y*t,z:a.z+b.z*t});

export function markers(m,settings) {
  if(m.background || !['lidar','mmwave'].includes(settings?.model))return [];
  const result=[];
  for(const [corner,[i,j]] of signs.entries()) {
    if(settings.model==='mmwave') {
      const d=settings.diameterMm/1000;
      result.push({corner,face:'omni',x:i*(m.width/2+rim+d/2),y:j*m.height/2,z:-.06,
        width:d,height:d,depth:d,normal:null});
      continue;
    }
    const margin=Math.min(.04,m.height/8);
    for(const [face,size,z,sign] of [['front',settings.frontMm,.003,1],['back',settings.backMm,-.128,-1]]) {
      const d=Math.min(size/1000,m.width/2,m.height/2-margin);
      if(d>0)result.push({corner,face,x:i*(m.width-d)/2,y:j*((m.height-d)/2-margin),z,
        width:d,height:d,depth:.006,normal:{x:0,y:0,z:sign}});
    }
    const height=Math.min(settings.sideMm/1000,m.height/2),depth=settings.sideWidthMm/1000;
    if(height>0 && depth>0)result.push({corner,face:'side',x:i*(m.width/2+rim+.003),
      y:j*(m.height-height)/2,z:-.075,width:.006,height,depth,normal:{x:i,y:0,z:0}});
  }
  return result;
}

function axes(m) {
  const c=Math.cos(m.azimuth),s=Math.sin(m.azimuth),t=Math.sin(m.tilt),h=Math.cos(m.tilt);
  const u={x:-s,y:c,z:0},v={x:-c*h,y:-s*h,z:t},n={x:c*t,y:s*t,z:h};
  return {u,v,n};
}

function panel(m) {
  const {u,v,n}=axes(m);
  const w=m.width/2+rim,b=m.height/2+rim;
  return {m,u,v,n,slabs:[[u,-w,w],[v,-b,b],[n,frameBack,0]]};
}

function rotate({u,v,n},{x,y,z}) {
  return {x:x*u.x+y*v.x+z*n.x,y:x*u.y+y*v.y+z*n.y,z:x*u.z+y*v.z+z*n.z};
}

// Match the three 16-sided reflecting discs in fitCornerTargets, excluding
// their non-reflective mounting bracket. Axes are in panel coordinates.
const q=Math.SQRT1_2;
const discs=[
  [[0,1,0],[0,0,1],[1,0,0]],
  [[1,0,0],[0,-q,q],[0,q,q]],
  [[1,0,0],[0,q,q],[0,q,-q]]
];
const circle=Array.from({length:16},(_,i)=>[Math.cos(i*Math.PI/8),Math.sin(i*Math.PI/8)]);
const square=[[-1,-1],[1,-1],[1,1],[-1,1]];

// Called only on admission or a change of mirror geometry. The physical
// centre is the ray target; a configured range bias moves the measured
// point, never the marker or the cell in which that ray hit the marker.
export function markerCells(m,settings) {
  const p=panel(m);
  function vector([x,y,z]) {
    const v=rotate(p,{x,y,z});
    return [v.x,v.y,v.z];
  }
  return markers(m,settings).map(mark=>{
    const center=along(m,rotate(p,mark),1);
    const origin=[center.x,center.y,center.z];
    function prism(path,a,b,axis,w,h,depth) {
      const u=vector(a),v=vector(b);
      const polygon=path.map(([s,t])=>origin.map((c,i)=>c+(s*w*u[i]+t*h*v[i])/2));
      return prismCellKeys(polygon,vector(axis).map(c=>c*depth/2));
    }
    const {corner,face,width,height,depth}=mark;
    const keys=face==='omni'
      ? [...new Set(discs.flatMap(([a,b,axis])=>prism(circle,a,b,axis,width,width,.045*width)))]
      : prism(square,[1,0,0],[0,1,0],[0,0,1],width,height,depth);
    return {corner,face,centerKey:pointCellKey(center),keys};
  });
}

// Clip the ray up to the marker against the finite glass/frame envelopes.
// Include the target's own frame, which can obscure its far radar corners.
function blocks({m,slabs},origin,ray) {
  const p=diff(origin,m);
  let enter=0,leave=1;
  for(const [axis,low,high] of slabs) {
    const from=dot(p,axis),delta=dot(ray,axis);
    if(Math.abs(delta)<1e-10) {
      if(from<low || from>high)return false;
    } else {
      const a=(low-from)/delta,b=(high-from)/delta;
      enter=Math.max(enter,Math.min(a,b));
      leave=Math.min(leave,Math.max(a,b));
      if(enter>leave)return false;
    }
  }
  return true;
}

function response(mark,normal,ray,range,settings) {
  if(mark.face==='omni') {
    // Ideal multi-aspect package. Relative monostatic power scales as RCS/R^4.
    // Assume geometrically similar elements at one frequency with RCS ~ d^4.
    // https://www.osti.gov/servlets/purl/929123#page=9
    const limit=settings.referenceRangeM*settings.diameterMm/120;
    return (limit/range)**4;
  }
  // Expected hits on one diffuse patch under uniform angular sampling.
  // Projected area approximates the small patch solid angle times range^2.
  const incidence=Math.max(0,-dot(normal,ray)/range);
  const area=mark.height*(mark.face==='side'?mark.depth:mark.width);
  const spacing=range*Math.tan(settings.resolutionDeg*Math.PI/180);
  return area*incidence/(spacing**2*settings.minSamples);
}

// Least-squares pose of a two-axis heliostat. Only the mounting pattern and
// marker identities are known. Give each corner one vote even when several
// receivers or patches on that corner supplied returns.
function solvePose({id,width,height},samples,byCorner) {
  let local={x:0,y:0,z:0},world={x:0,y:0,z:0};
  for(const row of samples) {
    row.weight=1/(byCorner.size*byCorner.get(row.mark.corner));
    local=along(local,row.mark,row.weight);
    world=along(world,row.point,row.weight);
  }
  // Eliminate translation by centring. Local X is horizontal. A tilt t
  // rotates (Y,Z) into radial -Y cos(t)+Z sin(t) and up Y sin(t)+Z cos(t).
  // At fixed tilt the remaining horizontal rotation has a closed-form fit.
  let xx=0,xy=0,yx=0,yy=0,yz=0,zx=0,zy=0,zz=0;
  let tiltSpread=0;
  for(const {weight:w,mark,point} of samples) {
    const a=diff(mark,local),b=diff(point,world);
    xx+=w*a.x*b.x;xy+=w*a.x*b.y;
    yx+=w*a.y*b.x;yy+=w*a.y*b.y;yz+=w*a.y*b.z;
    zx+=w*a.z*b.x;zy+=w*a.z*b.y;zz+=w*a.z*b.z;
    tiltSpread+=w*(a.y*a.y+a.z*a.z);
  }
  // A horizontal pair cannot measure pitch. A vertical pair with no
  // horizontal baseline cannot measure azimuth. Require 1 cm RMS leverage
  // for the 1 mm range quantizer instead of filling gaps from the scene.
  if(tiltSpread<.01**2)return null;
  const score=t=>{
    const s=Math.sin(t),c=Math.cos(t);
    return Math.hypot(xy-yx*c+zx*s,-xx-yy*c+zy*s)+yz*s+zz*c;
  };
  // Maximise centred correlation on the mechanical tilt interval. Bracket
  // first, then refine to a fraction of a milliradian without an angle prior.
  const step=Math.PI/16;
  let best=0,peak=score(0);
  for(let i=1;i<=8;i++) {
    const value=score(i*step);
    if(value>peak){peak=value;best=i;}
  }
  let lo=Math.max(0,best-1)*step,hi=Math.min(8,best+1)*step;
  for(let i=0;i<30;i++) {
    const third=(hi-lo)/3;
    if(score(lo+third)<score(hi-third))lo+=third;
    else hi-=third;
  }
  const tilt=(lo+hi)/2,s=Math.sin(tilt),c=Math.cos(tilt);
  const u=xy-yx*c+zx*s,v=-xx-yy*c+zy*s;
  if(Math.hypot(u,v)<.01**2)return null;
  const azimuth=Math.atan2(v,u);
  const center=diff(world,rotate(axes({azimuth,tilt}),local));
  return {id,width,height,azimuth,tilt,...center};
}

function measure(p,pose,panels,receivers,settings,retained) {
  const m=p.m,byCorner=new Map(),counts={front:0,back:0,side:0,omni:0},returns=[],samples=[];
  let rangeM=null;
  for(const mark of markers(m,settings)) {
    const offset=rotate(p,mark),actual=along(m,offset,1);
    const normal=mark.normal && rotate(p,mark.normal);
    for(const {sensor,origin,contains,index} of receivers) {
      if(!contains(actual.x,actual.y,actual.z,0))continue;
      const ray=diff(actual,origin),range=Math.hypot(ray.x,ray.y,ray.z);
      if(range<=1e-8 || range>sensor.range)continue;
      const strength=response(mark,normal,ray,range,settings)*retained;
      if(strength<1 || panels.some(other=>blocks(other,origin,ray)))continue;
      // One-millimetre range bins for this study. Bearing and receiver
      // extrinsics are still assumed known, independently of the range bias.
      const measured=Math.round(1000*range+settings.rangeBiasMm)/1000;
      if(measured<=0)continue;
      const point=along(origin,ray,measured/range);
      returns.push({corner:mark.corner,face:mark.face,sensorId:sensor.id,sensorIndex:index,rangeM:measured,strength,point,origin});
      counts[mark.face]++;
      rangeM=rangeM===null?measured:Math.min(measured,rangeM);
      byCorner.set(mark.corner,(byCorner.get(mark.corner)??0)+1);
      samples.push({mark,point});
    }
  }
  const estimate=byCorner.size>=settings.minCorners?solvePose(m,samples,byCorner):null;
  const lateralM=estimate?(pose.x-estimate.x)*Math.cos(estimate.azimuth)+(pose.y-estimate.y)*Math.sin(estimate.azimuth):null;
  return {mirrorId:m.id,corners:byCorner.size,echoes:returns.length,...counts,rangeM,lateralM,estimate,returns};
}

// With one live marker the translation residual is observable under the
// previously measured orientation. It cannot initialize a track or authorize
// contact. Reject unmatched returns rather than extrapolating through silence.
export function markerResidual(estimate,echo,settings) {
  if(!estimate || estimate.id!==echo?.mirrorId || !echo.returns.length)return null;
  const shape=markers(estimate,settings),basis=axes(estimate);
  let worst=0;
  for(const hit of echo.returns) {
    const mark=shape.find(m=>m.corner===hit.corner && m.face===hit.face);
    if(!mark)return null;
    const delta=diff(hit.point,along(estimate,rotate(basis,mark),1));
    worst=Math.max(worst,Math.hypot(delta.x,delta.y,delta.z));
  }
  return worst;
}

// 'visible' is the OctoMap broad phase. The narrow phase tests actual marker
// centres against the same mounted fields. Nearby background mirrors only occlude.
export function observeCorners(pose,visible,near,observer,sensorMask,settings,lighting) {
  if(!['lidar','mmwave'].includes(settings?.model) || !visible.length || !sensorMask)return [];
  const frame=vehicleFrame(pose),receivers=[];
  for(const [i,contains] of observer.fields(pose,sensorMask).entries()) {
    if(!contains)continue;
    const sensor=observer.sensors[i];
    receivers.push({sensor,index:i,origin:localToWorld(sensor,pose,frame),contains});
  }
  // The receiver looks at separate markers. Glass cleanliness is a scenario
  // label until measurements relate it to usable tape area or radar power.
  // Scale the expected count or received power before thresholding only.
  // A daylight penalty represents a higher optical detection threshold.
  // No lighting argument means a controlled reference without background loss.
  const opticalLoss=lighting?.period==='day'?lighting.dayLossDb??0:0;
  const retained=settings.model==='lidar'?(settings.tapeClearPct??100)/100*10**(-opticalLoss/10):
    10**(-(settings.reflectorLossDb??0)/10);
  const ids=new Set(visible.map(m=>m.id));
  const panels=near.filter(m=>(m.x-pose.x)**2+(m.y-pose.y)**2<=MIRROR_RADIUS**2).map(panel);
  return panels.filter(({m})=>!m.background && ids.has(m.id)).map(p=>measure(p,pose,panels,receivers,settings,retained));
}
