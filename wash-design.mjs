import {normalizeArm} from './arm-geometry.mjs';
import {withBowInset} from './truck.mjs';

// Every comparison starts from the unmodified, normalized import. The lane
// and individual panel locations are fixed inputs, never design variables.
export const designs=Object.freeze({
  standard:{label:'原车模型',response:1},
  long:{label:'长行程试验',strokeM:1.8,response:1},
  tuned:{label:'伺服调优',strokeM:1.8,response:2},
  efficient:{label:'连续换镜',pinM:3.43,strokeM:1.90,response:2},
  compact:{label:'双弓内移对照',strokeM:1.8,response:2,insetM:.03}
});

export function withWashDesign(source,id) {
  if(!Object.hasOwn(designs,id))throw Error('未知清洗车方案');
  if(id==='standard')return source;
  const design=designs[id];
  const scene=design.insetM?withBowInset(source,design.insetM):source;
  const base=scene.vehicle.arm;
  if(!base)throw Error('清洗方案需要安装清洗臂');
  const servo={...base.servo};
  // Tune the simulated position loop with the same damping ratio. Use a
  // conservative upper bound so deceleration starts at least one integrator
  // step before the acceleration-limited braking distance. Do not alter
  // hydraulic lag, mass, force caps, velocity limits or force feedback.
  const speed=servo.maxSlideSpeedMps;
  const stopM=speed**2*servo.slideMassKg/(2*servo.maxSlideForceN)+speed*.02;
  const bound=speed*servo.slideDampingNsPm/(servo.slideStiffnessNpm*stopM);
  const response=Math.max(1,Math.min(design.response,bound));
  servo.slideStiffnessNpm*=response**2;
  servo.slideDampingNsPm*=response;
  const arm=normalizeArm({...base,pinLength:design.pinM??base.pinLength,strokeM:design.strokeM,servo});
  return {...scene,vehicle:{...scene.vehicle,arm}};
}
