// Single-frequency carrier multipath experiment, in the local ENU frame.
// A clean base, resolved ambiguities and an otherwise perfect receiver are
// assumed. This computes a position perturbation, not a receiver fix status.
import {localToWorld} from './truck.mjs';
import {MIRROR_RADIUS} from './engine.mjs';

const tau=2*Math.PI, radians=Math.PI/180, wavelength=299792458/1575420000;
const epsilon=1e-8;
const dot=(a,b)=>a.x*b.x+a.y*b.y+a.z*b.z;
const diff=(a,b)=>({x:a.x-b.x,y:a.y-b.y,z:a.z-b.z});

// Fixed test sky, not a field almanac. Azimuth increases clockwise from north.
// Low-elevation samples make the effects of changing the mask easy to inspect.
const testSky=[
  [6,19],[36,14],[73,11],[114,18],[154,12],[199,17],[242,13],[282,20],[331,15],
  [23,38],[84,31],[159,46],[216,32],[270,40],[313,28],[54,61],[173,57],[260,72],[358,81]
].map(([azDeg,elDeg],i)=>({id:'S'+(i+1),azDeg,elDeg}));

function plane(m,antenna) {
  // The same finite rectangle and front normal as the OctoMap mirror leaves.
  const c=Math.cos(m.azimuth),s=Math.sin(m.azimuth),t=Math.sin(m.tilt),h=Math.cos(m.tilt);
  const n={x:c*t,y:s*t,z:h},u={x:-s,y:c,z:0},v={x:-c*h,y:-s*h,z:t};
  return {m,n,u,v,height:dot(diff(antenna,m),n)};
}

function onPanel(p,{m,u,v}) {
  const offset=diff(p,m);
  return Math.abs(dot(offset,u))<=m.width/2+epsilon && Math.abs(dot(offset,v))<=m.height/2+epsilon;
}

function along(p,d,t) {
  return {x:p.x+t*d.x,y:p.y+t*d.y,z:p.z+t*d.z};
}

// Either face can occult a ray. The open segment excludes the bounce itself.
function blocked(origin,d,panels,until=Infinity,reflector=null) {
  for(const panel of panels) {
    if(panel===reflector)continue;
    const cos=dot(d,panel.n);
    if(Math.abs(cos)<epsilon)continue;
    const t=dot(diff(panel.m,origin),panel.n)/cos;
    if(t>epsilon && t<until-epsilon && onPanel(along(origin,d,t),panel))return true;
  }
  return false;
}

function reflection(antenna,los,panel,panels) {
  const {height,n,m}=panel;
  const cos=dot(n,los);
  if(height<=epsilon || cos<=epsilon)return null;
  // Intersect a ray from the virtual antenna (antenna - 2*height*n)
  // towards the satellite with the panel. With a plane incident wave the
  // excess path is |AP| - (P-A)·los = 2*height*cos, even on a tilted panel.
  const ray={x:los.x-2*cos*n.x,y:los.y-2*cos*n.y,z:los.z-2*cos*n.z};
  const range=height/cos,point=along(antenna,ray,range);
  if(!onPanel(point,panel) || blocked(antenna,ray,panels,range,panel) ||
    blocked(point,los,panels,Infinity,panel))return null;
  return {mirrorId:m.id,point,delayM:2*height*cos};
}

// Linearized range residuals: [-east, -north, -up, clock] * [dx,dy,dz,c*dt].
// Reduce the 4x4 normal matrix augmented by the RHS and the first two
// identity columns, so HDOP comes from the very same satellite geometry.
function solve(rows) {
  const a=Array.from({length:4},()=>Array(7).fill(0));
  for(const {los,phaseM} of rows) {
    const g=[-los.x,-los.y,-los.z,1];
    for(let i=0;i<4;i++) {
      for(let j=0;j<4;j++)a[i][j]+=g[i]*g[j];
      a[i][4]+=g[i]*phaseM;
    }
  }
  a[0][5]=a[1][6]=1;
  for(let j=0;j<4;j++) {
    let pivot=j;
    for(let i=j+1;i<4;i++)if(Math.abs(a[i][j])>Math.abs(a[pivot][j]))pivot=i;
    if(Math.abs(a[pivot][j])<1e-10)return null;
    [a[pivot],a[j]]=[a[j],a[pivot]];
    const scale=a[j][j];
    for(let k=j;k<7;k++)a[j][k]/=scale;
    for(let i=0;i<4;i++)if(i!==j) {
      const factor=a[i][j];
      for(let k=j;k<7;k++)a[i][k]-=factor*a[j][k];
    }
  }
  return {dx:a[0][4],dy:a[1][4],hdop:Math.sqrt(a[0][5]+a[1][6])};
}

// amplitude is the effective reflected/direct voltage ratio per specular
// return, including receiver rejection. phaseDeg denotes additional phase lag.
// These two parameters cannot be inferred from visible-light reflectivity.
// Phasor model: https://doi.org/10.1029/2007RS003652
export function observeRtk(pose,mirrors,params,sky=testSky) {
  const {antennaX,antennaY,antennaZ,maskDeg,skyRotationDeg,amplitude,phaseDeg}=params;
  const antenna=localToWorld({x:antennaX,y:antennaY,z:antennaZ},pose);
  const panels=[];
  for(const m of mirrors) {
    if((m.x-pose.x)**2+(m.y-pose.y)**2<=MIRROR_RADIUS**2)panels.push(plane(m,antenna));
  }
  const signals=[],rows=[];
  let blockedCount=0,faded=0,echoes=0,maxDelayM=0,peakPhaseM=0;
  for(const sat of sky) {
    if(sat.elDeg<maskDeg)continue;
    const azDeg=((sat.azDeg+skyRotationDeg)%360+360)%360;
    const a=azDeg*radians,e=sat.elDeg*radians;
    const los={x:Math.sin(a)*Math.cos(e),y:Math.cos(a)*Math.cos(e),z:Math.sin(e)};
    const signal={id:sat.id,azDeg,elDeg:sat.elDeg,blocked:blocked(antenna,los,panels),
      used:false,amplitude:null,phaseM:null,returns:[]};
    signals.push(signal);
    if(signal.blocked){blockedCount++;continue;} // Reject NLOS-only signals.
    let real=1,imag=0;
    if(amplitude>0)for(const panel of panels) {
      const bounce=reflection(antenna,los,panel,panels);
      if(!bounce)continue;
      const lag=tau*bounce.delayM/wavelength+phaseDeg*radians;
      real+=amplitude*Math.cos(lag);
      imag+=amplitude*Math.sin(lag);
      signal.returns.push(bounce);
    }
    signal.amplitude=Math.hypot(real,imag);
    // A 20 dB fade and HDOP above 10 are simulation gates only.
    if(signal.amplitude<.1){faded++;continue;}
    signal.used=true;
    signal.phaseM=Math.atan2(imag,real)*wavelength/tau;
    rows.push({los,phaseM:signal.phaseM});
    peakPhaseM=Math.max(peakPhaseM,Math.abs(signal.phaseM));
    echoes+=signal.returns.length;
    for(const bounce of signal.returns)maxDelayM=Math.max(maxDelayM,bounce.delayM);
  }
  const solution=rows.length>=4?solve(rows):null;
  const reason=rows.length<4?'直达信号不足':!solution?'卫星几何退化':
    solution.hdop>10?'水平几何精度不足':null;
  return {antenna,signals,visible:rows.length,blocked:blockedCount,faded,echoes,maxDelayM,peakPhaseM,
    usable:!reason,reason,hdop:solution?.hdop??null,dx:reason?0:solution.dx,dy:reason?0:solution.dy};
}
