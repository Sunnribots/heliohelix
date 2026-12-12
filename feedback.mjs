// One schema for imported scenes, the setup dialog and the controller.
export const channels=[
  ['camera','图像识别',['assist','required','off'],['雷达与图像互校','必须通过图像确认','关闭相机']],
  ['cameraExposure','相机曝光倍率',0,8,1],
  ['sunGlarePct','阳光眩光 %',0,100],['dustPct','扬尘 %',0,100],['mistPct','水雾 %',0,100],
  ['dewPct','结露 %',0,100],['frostPct','结霜 %',0,100],['lensDirtPct','镜头污染 %',0,100],
  ['mountYawDeg','安装偏航 °',-10,10],['speedSlipPct','轮胎滑移 %',0,90],
  ['steeringLagMs','转向响应 ms',0,2000],['wheelBiasPct','轮速偏差 %',-10,10],
  ['imuDriftDegS','陀螺漂移 °/s',-1,1],['encoderBiasMm','行程零偏 mm',-10,10],
  ['hydraulicLagMs','液压滞后 ms',0,2000],['forceBiasN','接触力偏差 N',-500,500],
  ['latencyMs','车载采样延迟 ms',0,2000],['waterBiasL','液位偏差 L',-10000,10000],['energyBiasKWh','电量偏差 kWh',-240,240],
  ['rtkLost','RTK 失锁'],['imuLost','IMU 中断'],['wheelLost','轮速中断'],['encoderLost','编码器中断'],
  ['forceLost','接触力中断'],['tagMismatch','角标错配'],['supplyOffline','水电仪表中断'],['bayOffline','泊位测距中断'],
  ['bowOffline','双弓中断'],['groundOffline','轮位高程中断'],['rangeOffline','作业侧测距中断']
];

export function resolveFeedback(input={}) {
  if(!input || typeof input!=='object' || Array.isArray(input))throw Error('传感器配置应为对象');
  for(const name of Object.keys(input))if(!channels.some(row=>row[0]===name))throw Error('未知反馈参数 '+name);
  const values={};
  for(const [key,label,lo,hi,initial] of channels) {
    const options=Array.isArray(lo),flag=lo===undefined;
    const v=Object.hasOwn(input,key)?input[key]:options?lo[0]:flag?false:initial??0;
    if(options?!lo.includes(v):flag?typeof v!=='boolean':!Number.isFinite(v)||v<lo||v>hi)throw Error(label+' 参数无效');
    values[key]=v;
  }
  return Object.freeze(values);
}

// Observations are emitted in the simulator's inertial coordinates. Rebase
// them via the sensor mount into the *estimated* navigation frame. Rendering
// and independent scoring retain their own physical frame.
export function transformPoint(point,from,to) {
  const yaw=to.yaw-from.yaw,c=Math.cos(yaw),s=Math.sin(yaw);
  const x=point.x-from.x,y=point.y-from.y;
  return {...point,x:to.x+x*c-y*s,y:to.y+x*s+y*c,z:point.z+to.z-from.z,
    ...(Number.isFinite(point.azimuth)?{azimuth:point.azimuth+yaw}:{})};
}

export function navigationFrame(packet,origin,estimate) {
  const map=p=>transformPoint(p,origin,estimate);
  return {...packet,visible:packet.visible.map(map),obstacles:packet.obstacles.map(map),work:packet.work.map(map),
    echoes:packet.echoes?.map(row=>({...row,estimate:row.estimate?map(row.estimate):null,
      returns:row.returns.map(hit=>({...hit,origin:map(hit.origin),point:map(hit.point)}))}))};
}
