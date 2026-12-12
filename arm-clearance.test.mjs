import test from 'node:test';
import assert from 'node:assert/strict';
import {Box3,Matrix4,Vector3} from './vendor/three.module.min.js';
import {chassis,YardView} from './view.mjs';
import {createDemo} from './scene.mjs';
import {withWashDesign} from './wash-design.mjs';

function surfaces(object) {
  const nodes=[];
  object.traverse(node=>{if(node.isMesh)nodes.push(node);});
  return nodes;
}
function shape(node) {
  const box=new Box3().setFromObject(node,true);
  let points;
  return {box,vertices() {
    if(!points) {
      const src=node.geometry.attributes.position;
      points=Array.from({length:src.count},(_,i)=>new Vector3().fromBufferAttribute(src,i).applyMatrix4(node.matrixWorld));
    }
    return points;
  }};
}
function obstacleShapes(node) {
  if(node.isInstancedMesh) {
    // The cable chain folds over itself. Test each moving link in the current
    // frame, not the cached bounds of the whole chain at its initial stroke.
    const src=node.geometry.attributes.position, matrix=new Matrix4();
    return Array.from({length:node.count},(_,i)=>{
      node.getMatrixAt(i,matrix);
      matrix.premultiply(node.matrixWorld);
      const points=Array.from({length:src.count},(_,j)=>new Vector3().fromBufferAttribute(src,j).applyMatrix4(matrix));
      return {box:new Box3().setFromPoints(points),vertices:()=>points};
    });
  }
  if(node.geometry.type!=='TubeGeometry')return [shape(node)];
  // An unbroken convex hull would seal the open space inside a curved ladder
  // rail. Each neighbouring pair of rings encloses its own rendered faces.
  const {radialSegments,tubularSegments}=node.geometry.parameters;
  const stride=radialSegments+1, src=node.geometry.attributes.position;
  const rings=Array.from({length:tubularSegments+1},(_,ring)=>
    Array.from({length:stride},(_,j)=>new Vector3().fromBufferAttribute(src,ring*stride+j).applyMatrix4(node.matrixWorld)));
  return rings.slice(1).map((ring,i)=>{
    const points=[...rings[i],...ring];
    return {box:new Box3().setFromPoints(points),vertices:()=>points};
  });
}

const direction=(x,y,z)=>new Vector3(x,y,z).normalize();
const axes=[];
// Each tested plane gives a lower bound on the distance between the real
// meshes. Try diagonals when a pitched cylinder crosses the tank's AABB.
for(let x=0;x<=1;x++)for(let y=-1;y<=1;y++)for(let z=-1;z<=1;z++)
  if(x||y>0||y===0&&z>0)axes.push(direction(x,y,z));
for(let i=0;i<160;i++) {
  const h=(i+.5)/160,a=i*Math.PI*(3-Math.sqrt(5)),r=Math.sqrt(1-h*h);
  axes.push(direction(r*Math.cos(a),r*Math.sin(a),h));
}
function interval(points,n) {
  let lo=Infinity,hi=-Infinity;
  for(const p of points){const v=p.dot(n);lo=Math.min(lo,v);hi=Math.max(hi,v);}
  return [lo,hi];
}
function separated(a,b) {
  const aa=a.box,bb=b.box,epsilon=1e-6;
  if(['x','y','z'].some(k=>aa.min[k]>bb.max[k]+epsilon || bb.min[k]>aa.max[k]+epsilon))return true;
  for(const n of axes) {
    const [a0,a1]=interval(a.vertices(),n),[b0,b1]=interval(b.vertices(),n);
    if(Math.max(b0-a1,a0-b1)>epsilon)return true;
  }
  return false;
}

function clearanceBench(config) {
  const vehicle=chassis(config,null);
  vehicle.updateMatrixWorld(true);
  const names=['cab-shell','cab-roof','rear-water-tank','rear-sensor-bracket-left','rear-sensor-bracket-right'];
  const fixed=[];
  for(const name of names) {
    const object=vehicle.getObjectByName(name);
    assert.ok(object,name);
    for(const part of surfaces(object)) {
      for(const bounds of obstacleShapes(part))fixed.push({name:name+'/'+(part.name||part.geometry.type),bounds});
    }
  }
  const view=Object.assign(Object.create(YardView.prototype),{config,vehicle});
  return {vehicle,fixed,view};
}

test('两侧回转及小臂全行程中配重、立架和举升油缸与驾驶室、水罐、测距托架之间保持实体间隙',()=>{
  const config=createDemo(),{vehicle,fixed,view}=clearanceBench(config);
  // The original left-hand, zero-stroke sweep crossed the front ladder rail
  // at 8% deployment. Include this measured failing pose explicitly.
  const deployments=[0,.05,.08,...Array.from({length:19},(_,i)=>(i+2)/20)];
  for(const mode of ['left-low','right-low','left-high','right-high']) {
    view.setArmPose(mode,0,{deployment:0});
    const turret=view.arm.getObjectByName('upper-slew-frame');
    const weight=view.arm.getObjectByName('counterweight-case');
    assert.ok(turret && weight,'包含回转架和实际配重箱');
    // Do not compare connected pairs, e.g. pin to its cylinder or counterweight
    // to its mounting. Compare against independent chassis obstacles only.
    const moving=[...surfaces(turret),...surfaces(view.arm.getObjectByName('arm-counterweight'))]
      .filter(n=>n.geometry.type!=='TubeGeometry');
    for(const stroke of [0,config.vehicle.arm.strokeM/2,config.vehicle.arm.strokeM]) {
      for(const deployment of deployments) {
        view.setArmPose(mode,stroke,{deployment});
        vehicle.updateMatrixWorld(true);
        const {shoulder,yaw}=view.armGeometry;
        const center=new Box3().setFromObject(weight,true).getCenter(new Vector3());
        assert.ok((center.x-shoulder.x)*Math.cos(yaw)+(center.y-shoulder.y)*Math.sin(yaw)<0,'配重在大臂的另一侧');
        for(const node of moving) {
          const body=shape(node);
          for(const part of fixed)assert.ok(separated(body,part.bounds),
            [mode,'deployment='+deployment,'stroke='+stroke,node.name||node.geometry.type,part.name].join(' '));
        }
      }
    }
  }
});

test('快速回零方案收纳、全缩回转、展开伸缩及锁臂回零时，小臂和刷头总成避开驾驶室、水罐及两侧测距托架',()=>{
  const config=withWashDesign(createDemo(),'efficient');
  const {vehicle,fixed,view}=clearanceBench(config);
  const {strokeM}=config.vehicle.arm;
  const hits=new Map();
  function check(mode,stroke,aim,stage) {
    view.setArmPose(mode,stroke,aim);
    vehicle.updateMatrixWorld(true);
    const {deployment,extensionM}=view.armGeometry;
    assert.equal(extensionM,stroke);
    assert.ok(deployment===1 || extensionM===0);
    for(const node of surfaces(view.arm)) {
      for(const body of obstacleShapes(node))for(const part of fixed) {
        if(separated(body,part.bounds))continue;
        const name=node.name || (node.parent.name || 'boom')+'/'+node.geometry.type;
        const pair=[mode,stage,name,part.name].join(' ');
        if(!hits.has(pair))hits.set(pair,{deployment,stroke});
      }
    }
  }
  check('stowed',0,null,'收纳');
  for(const mode of ['left-low','right-low','left-high','right-high']) {
    // Cover the complete sweep in both directions, including the original
    // front ladder rail interference at 8% deployment, with the slide home.
    for(let i=0;i<=100;i++)check(mode,0,{deployment:i/100},'回转');
    for(const name of ['upper-slew-frame','counterweight-case','boom-sleeve','sliding-boom','cleaning-head'])
      assert.ok(view.arm.getObjectByName(name),name);
    const steps=Math.ceil(strokeM/.05);
    for(let i=1;i<=steps;i++)check(mode,strokeM*(i/steps),{deployment:1},'伸出');
    // During same-side withdrawal the pitch is latched at the working pose.
    const held={deployment:1,boomPitch:view.armGeometry.pitch};
    for(let i=steps-1;i>=0;i--)check(mode,strokeM*(i/steps),held,'锁臂回零');
  }
  assert.deepEqual([...hits],[],'检测到间隙不足，按工位和部件列出首次干涉姿态');
});
