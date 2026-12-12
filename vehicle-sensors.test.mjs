import test from 'node:test';
import assert from 'node:assert/strict';
import {VehicleSensors} from './vehicle-sensors.mjs';

const frame=(timeS,x,extra={})=>({timeS,pose:{x,y:2,z:0,yaw:0},speedMps:.5,
  slide:{position:.1,velocity:.05},slew:{position:1,velocity:.1},...extra});
const rtk=x=>({rtk:{usable:true,observedX:x,observedY:2}});
const close=(a,b)=>assert.ok(Math.abs(a-b)<1e-8,a+' vs '+b);

test('无星时按调度起点、里程和 IMU 推算，RTK 仅按其观测值校正',()=>{
  const odom=new VehicleSensors({wheelBiasPct:5,imuDriftDegS:.5});
  odom.sample(frame(0,0));
  const s=odom.sample(frame(1,1));
  close(s.wheelDistanceM,1.05);close(s.odometerM,1.05);
  close(s.pose.x,1.05*Math.cos(Math.PI/720));
  close(s.pose.y,2+1.05*Math.sin(Math.PI/720));
  close(s.imuYawRad,Math.PI/360);
  const fused=new VehicleSensors({wheelBiasPct:5});
  fused.sample(frame(0,0,rtk(0)));
  close(fused.sample(frame(1,1,rtk(.95))).pose.x,.965);
  const back=fused.sample(frame(2,0,rtk(0)));
  close(back.wheelDistanceM,-1.05);close(back.odometerM,2.10);
});

test('记录后回放可重建所有滤波输出，无效或重复的遥测不能推进状态',()=>{
  const source=new VehicleSensors({encoderBiasMm:3}),records=new Map();
  for(const t of [0,.1,.2]) {
    const input=frame(t,t,rtk(t+.003));
    const s=source.sample(input);
    close(s.slide.position,.103);
    input.slide.position=1;
    records.set(t,s);
  }
  const replay=new VehicleSensors({},t=>records.get(t)?.raw);
  for(const [t,s] of records)assert.deepEqual(replay.sample({timeS:t}),s);
  assert.equal(replay.sample({timeS:.2}).usable,false);
  assert.equal(replay.sample({timeS:.3}).usable,false);
  assert.equal(new VehicleSensors().sample(frame(0,0,rtk(null))).usable,false);
});

test('RTK、轮速、IMU 或编码器故障阻止对应控制，未启用的通道不会卡住其他模块',()=>{
  for(const lost of ['wheelLost','imuLost','encoderLost','rtkLost']) {
    const sensor=new VehicleSensors({[lost]:true});
    const first=sensor.sample(frame(0,0,rtk(0)));
    assert.ok(!first.usable && first.reason && !first.pose);
    const second=sensor.sample(frame(.1,0,{armEnabled:false,navigation:false}));
    assert.ok(second.usable);
  }
});

test('冷启动等待延时缓冲，过期数据停车',()=>{
  const stream=new VehicleSensors({latencyMs:200});
  assert.equal(stream.sample(frame(0,1)).usable,false);
  assert.equal(stream.sample(frame(.1,1)).usable,false);
  const s=stream.sample(frame(.2,1.2));
  assert.ok(s.usable);close(s.ageMs,200);close(s.pose.x,1);
  close(stream.sample(frame(.3,1.5)).pose.x,1);
  close(stream.sample(frame(.4,2)).pose.x,1.2);
  const slow=new VehicleSensors({latencyMs:500});
  slow.sample(frame(0,1));
  const stale=slow.sample(frame(.5,2));
  assert.equal(stale.usable,false);assert.match(stale.reason,/超时/);
});

test('打滑减少实际位移，转向和液压以独立时间常数跟随，力信号中断禁止接触',()=>{
  const sensor=new VehicleSensors({speedSlipPct:10,steeringLagMs:200,hydraulicLagMs:150});
  close(sensor.distance(2),1.8);
  const a={x:0,y:0,yaw:0},b={x:1,y:0,yaw:.1,inner:.15};
  const moved=sensor.steer(a,b,.1);
  assert.ok(moved.yaw>0 && moved.yaw<b.yaw && moved.inner>0 && moved.inner<b.inner);
  close(Math.hypot(moved.x,moved.y),1);
  const cmd=sensor.hydraulic(1,1,.1);
  assert.ok(cmd.command>0 && cmd.command<1 && cmd.angle<1);
  assert.ok(sensor.hydraulic(1,1,.1).command>cmd.command);
  assert.deepEqual(sensor.contact(-.025),{forceN:100,ok:true});
  assert.equal(sensor.contact(.02).ok,false);
  assert.equal(sensor.contact(-.06).ok,false);
  assert.equal(new VehicleSensors({forceBiasN:150}).contact(-.025).ok,false);
  assert.deepEqual(new VehicleSensors({forceLost:true}).contact(-.025),{forceN:null,ok:false});
});
