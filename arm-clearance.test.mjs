import test from 'node:test';
import assert from 'node:assert/strict';
import {Box3,Vector3} from './vendor/three.module.min.js';
import {chassis,YardView} from './view.mjs';
import {createDemo} from './scene.mjs';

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

test('两侧回转及小臂全行程中配重、立架和举升油缸与驾驶室、水罐、测距托架之间保持实体间隙',()=>{
  const config=createDemo(),vehicle=chassis(config,null);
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
