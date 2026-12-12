import assert from 'node:assert/strict';
import test from 'node:test';
import {createDemo,routePose,routeLength} from './scene.mjs';
import {ServiceController} from './service.mjs';

function fixture(scene=createDemo()) {
  scene.service={...scene.service,initialWaterL:0,waterReserveL:5};
  const service=new ServiceController(scene);
  const pose=routePose(scene.route,0);
  const trial={enabled:new Set(['navigation','service']),models:{},routeEnd:routeLength(scene.route),
    meters:0,pose,speed:0,armMode:'stowed',stow:()=>true,finished:new Set(),estimatedSurfaces:new Map(),
    instruments:{distance:d=>d,steer:(from,to)=>to},sensors:{pose:{...pose},obstacle:false,speedMps:0,odometerM:0}};
  service.prepare(trial);
  return {trial,service};
}

test('进道预算使用液位观测，断开传感器后保留实际库存并停车',()=>{
  const {trial,service}=fixture();
  service.waterL=service.waterCapacityL;
  service.scene.feedback={waterBiasL:-service.waterCapacityL};
  service.tick(trial,.1);
  assert.equal(service.phase,'outbound');
  assert.equal(service.kind,'water');
  assert.equal(service.snapshot().measuredWaterL,0);
  const start={...trial.pose};
  service.stockSensor=()=>null;
  service.tick(trial,.1);
  assert.equal(service.phase,'blocked');
  assert.equal(service.snapshot().stockValid,false);
  assert.equal(service.waterL,service.waterCapacityL);
  assert.deepEqual(trial.pose,start);
});

test('补给行驶遇到实时障碍、定位或轮速里程缺测均停车',()=>{
  for(const fault of [{pose:null},{obstacle:true},{speedMps:NaN},{odometerM:NaN}]) {
    const {trial,service}=fixture();
    service.tick(trial,.1);
    assert.equal(service.phase,'outbound');
    const start={...trial.pose};
    Object.assign(trial.sensors,fault);
    service.tick(trial,.1);
    assert.equal(service.phase,'blocked');
    assert.equal(trial.speed,0);
    assert.deepEqual(trial.pose,start);
  }
});

test('补给途中定位横偏触发减速，冻结轮里程后不能按指令继续滑行',()=>{
  const {trial,service}=fixture();
  service.tick(trial,.1);
  trial.sensors.pose.y+=.12;
  service.tick(trial,.1);
  assert.equal(service.phase,'outbound');
  assert.ok(trial.speed>0 && trial.speed<1);
  const moved={...trial.pose};
  trial.sensors.pose={...moved};
  trial.sensors.speedMps=trial.speed;
  service.tick(trial,.1);
  assert.equal(service.phase,'blocked');
  assert.deepEqual(trial.pose,moved);
});

test('选道调度仅为当前目标计洗镜水量，保留途经路程和车内余量',()=>{
  const {trial,service}=fixture(createDemo('large',[
    {id:'a',fromM:0,mirrorSide:'right'},{id:'b',fromM:16,mirrorSide:'right'}]));
  trial.enabled.add('currentMirror');
  trial.enabled.add('telescope');
  trial.mission={active:{id:'b'}};
  trial.workMirrorIds=new Set([service.scene.mirrors[1].id]);
  service.waterL=200;
  service.prepare(trial);
  assert.equal(service.budget.section,'b');
  assert.equal(service.budget.mirrors,1);
  assert.ok(service.budget.distanceM>=trial.routeEnd);
  assert.equal(service.waterL,200);
});

test('未知实体不提前改变补给选站，现场即使漏检也有独立的碰撞否决',()=>{
  for(const source of ['task','background']) {
    const scene=createDemo();
    const obstacle={...scene.mirrors[0],...routePose(scene.route,0),evidence:'simulation'};
    if(source==='task')scene.mirrors=[obstacle];
    else scene.service.obstacleMirrors=[{...obstacle,id:'unobserved'}];
    const {trial,service}=fixture(scene);
    service.tick(trial,.1);
    assert.equal(service.phase,'outbound');
    assert.equal(service.station.id,'yard-water-1');
    assert.ok(service.planner.clear(trial.pose));
    const initial={...trial.pose};
    service.tick(trial,.1);
    assert.equal(service.phase,'blocked');
    assert.match(service.reason,/实体/);
    assert.deepEqual(trial.pose,initial);
  }
});

test('有来源的导航约束阻断最近补水位出站线，调度可选另一条前向通路',()=>{
  const scene=createDemo(),[first,,last]=scene.service.stations;
  const {x,y}=first.exit[1];
  scene.service.navigationObstacles=[{x,y,yaw:0,width:.4,length:.4,evidence:'yard-survey'}];
  const {trial,service}=fixture(scene);
  service.tick(trial,.1);
  assert.equal(service.phase,'outbound');
  assert.equal(service.station.id,last.id);
});
