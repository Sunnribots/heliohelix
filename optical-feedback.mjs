// Deterministic sensitivity scenarios. Coefficients, monochrome imager,
// illumination and thresholds are simulation settings pending calibration.
const clamp=(v,lo,hi)=>Math.min(hi,Math.max(lo,v));
const pct=v=>clamp((v??0)/100,0,1);
const dot=(a,b)=>a.x*b.x+a.y*b.y+a.z*b.z;
const cross=(a,b)=>({x:a.y*b.z-a.z*b.y,y:a.z*b.x-a.x*b.z,z:a.x*b.y-a.y*b.x});
const gain=(a,b,k,h)=>({x:a.x*k+b.x*h,y:a.y*k+b.y*h,z:a.z*k+b.z*h});

export function environment(f={},lighting={}) {
  const fog=pct(f.mistPct),dust=pct(f.dustPct),frost=pct(f.frostPct),dew=pct(f.dewPct);
  const night=lighting.period==='night',glare=night?0:pct(f.sunGlarePct);
  const offset=(f.mountYawDeg??0)*Math.PI/180;
  const trans=(1-pct(f.lensDirtPct))*(1-frost)*(1-.85*dew);
  // Normalize simulated lamp output to the default lighting configuration.
  // A switched-off lamp leaves only the low ambient night contribution.
  return {mode:f.camera??'off',night,glare,exposure:f.cameraExposure??1,lamp:(lighting.lampKW??.24)/.24,
    trans,extinction:.10*dust+.19*fog,radar:10**(-(.3*fog+3*dew+6*frost)/10),
    mismatch:f.tagMismatch===true,cos:Math.cos(offset),sin:Math.sin(offset)};
}

// One-way optical throughput. Active optical sensing requires two passes.
export function transmission(env,range) {
  return env.extinction?env.trans*Math.exp(-range*env.extinction):env.trans;
}

// A yaw calibration error in a range head rotates its measured bearing.
// Keep the independent camera calibrated for correspondence checks.
export function bearing(ray,axis,env) {
  if(!env.sin)return ray;
  const v=gain(ray,cross(axis,ray),env.cos,env.sin);
  return gain(v,axis,1,(1-env.cos)*dot(axis,ray));
}

export function imager(sensor,frame) {
  const {yaw,pitch}=sensor;
  const along=gain(frame.forward,frame.left,Math.cos(yaw),Math.sin(yaw));
  const left=gain(frame.forward,frame.left,-Math.sin(yaw),Math.cos(yaw));
  const forward=gain(along,frame.up,Math.cos(pitch),Math.sin(pitch));
  const up=cross(forward,left);
  const fx=640/Math.tan(sensor.hfov/2),fy=360/Math.tan(sensor.vfov/2);
  function project(ray) {
    const depth=dot(ray,forward);
    return depth<=0?null:{x:640-fx*dot(ray,left)/depth,y:360-fy*dot(ray,up)/depth,depth};
  }
  function unproject(x,y,range) {
    const v=gain(gain(forward,left,1,(640-x)/fx),up,1,(360-y)/fy);
    const scale=range/Math.hypot(v.x,v.y,v.z);
    return {x:v.x*scale,y:v.y*scale,z:v.z*scale};
  }
  return {project,unproject,focal:Math.sqrt(fx*fy),pixels:new Uint8Array(121)};
}

// Decode an 11 x 11 grayscale crop using only pixels. Estimate the
// background on the perimeter and seek an unsaturated local contrast peak.
export function decodePatch(pixels) {
  let background=0;
  for(let i=0;i<11;i++)background+=pixels[i]+pixels[110+i];
  for(let i=1;i<10;i++)background+=pixels[i*11]+pixels[i*11+10];
  background/=40;
  let contrast=0,x=0,y=0,sum=0,count=0;
  for(let j=1;j<10;j++)for(let i=1;i<10;i++) {
    const v=pixels[j*11+i]-background;
    contrast=Math.max(contrast,v);
    if(v<22)continue;
    x+=v*(i-5);y+=v*(j-5);sum+=v;count++;
  }
  return {contrast:Math.round(contrast),detected:count>=3 && contrast>=36,
    dx:sum?x/sum:0,dy:sum?y/sum:0};
}

// The physical ray paints the image. The measured ray chooses its search
// window. Only the position decoded from this crop may correct the bearing.
export function imageMatch(camera,env,ray,measured,range,size,incidence,viewNormal) {
  const center=camera.project(ray),expected=ray===measured?center:camera.project(measured);
  if(!center || !expected)return {detected:false,contrast:0};
  const x=Math.round(expected.x),y=Math.round(expected.y),pixels=camera.pixels;
  const radius=Math.min(3.4,.5*camera.focal*size*Math.sqrt(incidence)/center.depth);
  const through=transmission(env,range);
  const illumination=env.night ? .025+.85*env.lamp/(1+(range/13)**2):1;
  const glint=env.glare*(.75+.25*Math.abs(dot(viewNormal,ray))/range);
  const veil=45*(1-through)+310*glint;
  const base=(veil+illumination*30*through)*env.exposure;
  const amplitude=illumination*192*through*env.exposure;
  // Reject a uniformly saturated or dark image without rescanning a crop.
  if(base>=255 || !amplitude)return {detected:false,contrast:0};
  pixels.fill(Math.round(base));
  const span=radius+.5;
  const x0=Math.max(x-5,0,Math.ceil(center.x-span)),x1=Math.min(x+5,1279,Math.floor(center.x+span));
  const y0=Math.max(y-5,0,Math.ceil(center.y-span)),y1=Math.min(y+5,719,Math.floor(center.y+span));
  if(x1<x0 || y1<y0)return {detected:false,contrast:0};
  for(let v=y0;v<=y1;v++)for(let u=x0;u<=x1;u++) {
    const dx=u-center.x,dy=v-center.y;
    const coverage=clamp(span-Math.sqrt(dx*dx+dy*dy),0,1);
    pixels[(v-y+5)*11+u-x+5]=clamp(Math.round(base+amplitude*coverage),0,255);
  }
  const match=decodePatch(pixels);
  if(match.detected && x>=5 && x<1275 && y>=5 && y<715 && Math.hypot(match.dx,match.dy)>1) {
    // Correct only a multi-pixel displacement. Keep subpixel range bearings.
    match.corrected=camera.unproject(x+match.dx,y+match.dy,range);
  }
  return match;
}
