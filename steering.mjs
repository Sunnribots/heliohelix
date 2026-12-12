// Low-speed, centre-path kinematics. Angles and rate limits here are simulation
// defaults, not measured parameters of the six-wheel truck.
export const steeringRate={radPerM:20*Math.PI/180,radPerS:24*Math.PI/180};
const clamp=(n,max)=>Math.max(-max,Math.min(max,n));

export class RollingSteering {
  constructor(vehicle) {
    this.wheels=vehicle.wheels;
    const steered=this.wheels.filter(w=>w.steers);
    // Same body reference and lever arms as truck.wheelTravel. Limit the
    // innermost turn angle so each of the two knuckles stays within the rate.
    this.arm=Math.max(.01,...steered.map(w=>Math.abs(w.x)));
    this.track=Math.max(0,...steered.map(w=>Math.abs(w.y)));
    this.maxK=1/Math.max(vehicle.drive.minTurnRadiusM,this.track+.01);
    this.inner=0;
  }
  curvature(angle=this.inner) {
    const t=Math.tan(angle);
    return t/(this.arm+this.track*Math.abs(t));
  }
  limit(k,distance,seconds) {
    k=clamp(k,this.maxK);
    const desired=Math.atan2(this.arm*k,1-this.track*Math.abs(k));
    const change=Math.min(steeringRate.radPerM*distance,steeringRate.radPerS*seconds);
    return this.inner+clamp(desired-this.inner,change);
  }
  // A chord to a look-ahead point subtends twice its heading error at the
  // centre of the arc. Use the achieved, slew-limited curvature for the pose.
  preview(pose,fix,target,distance,seconds) {
    const dx=target.x-fix.x,dy=target.y-fix.y;
    const cross=dy*Math.cos(pose.yaw)-dx*Math.sin(pose.yaw);
    const k=2*cross/Math.max(.01,dx*dx+dy*dy);
    // The odometer and the steering check see the displacement chord.
    // Bound steering by the shortest possible chord at this step's arc
    // length, even when rolling out of a tight turn with a large wheel angle.
    const half=distance*this.maxK/2;
    const chordFloor=half<1e-7?distance:distance*Math.sin(half)/half;
    const inner=this.limit(k,chordFloor,seconds);
    const turn=distance*this.curvature((this.inner+inner)/2);
    const mid=pose.yaw+turn/2;
    const chord=Math.abs(turn)<1e-7?distance:distance*Math.sin(turn/2)/(turn/2);
    return {x:pose.x+Math.cos(mid)*chord,y:pose.y+Math.sin(mid)*chord,yaw:pose.yaw+turn,inner};
  }
  // Only commit after all sweep checks. The wash strip and supply corridors
  // prescribe the centre path; follow their local curvature at control rate.
  advance(from,to,seconds) {
    const ds=Math.hypot(to.x-from.x,to.y-from.y);
    if(ds<1e-8)return;
    const da=Math.atan2(Math.sin(to.yaw-from.yaw),Math.cos(to.yaw-from.yaw));
    this.inner=to.inner??this.limit(da/ds,ds,seconds);
  }
  snapshot() {
    const k=this.curvature();
    const wheelRad=this.wheels.map(w=>w.steers?Math.atan2(k*w.x,1-k*w.y):0);
    return {frontRad:Math.atan(k*this.arm),wheelRad};
  }
}

// Replace a cubic approach by a quintic with the same end positions and
// tangents, matching departure and wash curvature at the two stops. Check
// the extrema of its second derivative, not just equally spaced samples.
export function smoothRunIn(p,initialCurvature) {
  const L=p.runway;
  if(L<.2)return null;
  const q=p.initialSlope,r=p.washSlope??0,change=p.desired-p.initialLateral;
  const start=-p.side*initialCurvature*(1+q*q)**1.5;
  const b=.5*L*L*start;
  const end=.5*L*L*(p.washBend??0);
  const c=10*change-L*(6*q+4*r)-3*b+end;
  const d=-15*change+L*(8*q+7*r)+3*b-2*end;
  const e=6*change-L*(3*q+3*r)-b+end;
  const extrema=[0,1];
  // h'''(t) / 6 = c + 4*d*t + 10*e*t².
  const A=10*e,B=4*d,disc=B*B-4*A*c;
  if(Math.abs(A)<1e-12) {
    if(Math.abs(B)>1e-12)extrema.push(-c/B);
  } else if(disc>=0) {
    const stable=-.5*(B+(B<0?-1:1)*Math.sqrt(disc));
    if(stable)extrema.push(stable/A,c/stable);
  }
  const peak=Math.max(...extrema.filter(t=>t>=0 && t<=1)
    .map(t=>Math.abs(2*b+t*(6*c+t*(12*d+t*20*e)))))/(L*L);
  return {b,c,d,e,peak};
}
