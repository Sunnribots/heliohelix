import * as THREE from './vendor/three.module.min.js';
import {armPose} from './arm-geometry.mjs';

const TAU = 2 * Math.PI;
const Z = new THREE.Vector3(0, 0, 1);
const material = (color, metalness = 0.1, roughness = 0.65) =>
  new THREE.MeshStandardMaterial({color, metalness, roughness});
const V = (x, y, z) => new THREE.Vector3(x, y, z);

function mesh(group, geometry, mat, x = 0, y = 0, z = 0) {
  const node = new THREE.Mesh(geometry, mat);
  node.position.set(x, y, z);
  group.add(node);
  return node;
}

function box(group, mat, w, d, h, x, y, z) {
  return mesh(group, new THREE.BoxGeometry(w, d, h), mat, x, y, z);
}

function rod(group, mat, start, end, r, sides = 8) {
  const direction = end.clone().sub(start);
  const node = mesh(group, new THREE.CylinderGeometry(r, r, direction.length(), sides), mat);
  node.position.copy(start).add(end).multiplyScalar(0.5);
  node.quaternion.setFromUnitVectors(V(0, 1, 0), direction.normalize());
  return node;
}

function tube(group, mat, points, radius) {
  const curve = new THREE.CatmullRomCurve3(points);
  return mesh(group, new THREE.TubeGeometry(curve, 36, radius, 7, false), mat);
}

function line(group, points, mat, segments = false) {
  const geo = new THREE.BufferGeometry().setFromPoints(points);
  const obj = segments ? new THREE.LineSegments(geo, mat) : new THREE.Line(geo, mat);
  group.add(obj);
  return obj;
}

function plate(group, mat, points) {
  const vertices = [];
  for (let i = 1; i < points.length - 1; i++) {
    for (const point of [points[0], points[i], points[i + 1]]) vertices.push(...point);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(vertices, 3));
  geo.computeVertexNormals();
  return mesh(group, geo, mat);
}

function cabProfile(group, mat, profile, halfWidth) {
  const shape = new THREE.Shape();
  profile.forEach(([x, z], i) => i ? shape.lineTo(x, z) : shape.moveTo(x, z));
  shape.closePath();
  const shell = mesh(group, new THREE.ExtrudeGeometry(shape, {
    depth: halfWidth * 2, bevelEnabled: true, bevelThickness: .025, bevelSize: .02, bevelSegments: 1
  }), mat, 0, halfWidth, 0);
  shell.rotation.x = Math.PI / 2;
}

function shadowTexture() {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 64;
  const ctx = canvas.getContext('2d');
  const gradient = ctx.createRadialGradient(32, 32, 0, 32, 32, 31);
  gradient.addColorStop(0, 'rgba(17,31,33,.40)');
  gradient.addColorStop(.55, 'rgba(17,31,33,.22)');
  gradient.addColorStop(1, 'rgba(17,31,33,0)');
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, 64, 64);
  return new THREE.CanvasTexture(canvas);
}

function contactShadow(parent, tex, w, d, x = 0, y = 0) {
  return mesh(parent, new THREE.PlaneGeometry(w, d), new THREE.MeshBasicMaterial({
    map: tex, transparent: true, depthWrite: false
  }), x, y, .018);
}

function chassis(config, shadow) {
  const assembly = new THREE.Group();
  const p = {
    frame: material(0x26393c, .45), trim: material(0x45585a, .55),
    ivory: material(0xe3e7df, .32, .4), amber: material(0xec993e, .28, .38),
    steel: material(0xa6ada8, .66, .36), tire: material(0x252b2c, .03, .83),
    rim: material(0x6b7979, .65, .42), glass: material(0x305360, .38, .21),
    lamp: material(0xffe6ab, .1), tail: material(0xb64e37, .16)
  };
  p.glass.side = THREE.DoubleSide;
  const normalized = new THREE.Group();
  assembly.add(normalized);
  const vehicle = config.vehicle;
  normalized.scale.set(vehicle.length / 6.4, vehicle.width / 2.5, vehicle.height / 2.85);
  contactShadow(normalized, shadow, 7.5, 3.5);
  box(normalized, p.frame, 5.78, 1.66, .34, -.12, 0, .72);
  box(normalized, p.ivory, 3.15, 2.17, .20, -1.01, 0, 1.15);
  box(normalized, p.trim, 1.9, 1.38, .56, -.80, 0, .90);
  // The central adaptation seat and rear stow lane occupy space on the wheeled
  // template. This tank envelope is a layout allowance, not a capacity claim.
  const hasArm = vehicle.arm !== null;
  const tankX=hasArm ? -1.43 : -1.22, tankZ=hasArm ? 1.50 : 1.87;
  const tankLength=hasArm ? 1.55 : 2.50, tankScaleZ=hasArm ? .60 : .89;
  const tank = mesh(normalized, new THREE.CylinderGeometry(.73,.73,tankLength,24), p.ivory, tankX,0,tankZ);
  tank.rotation.z = Math.PI / 2;
  tank.scale.set(1.15,1,tankScaleZ);
  for (const offset of [-.36,.36]) {
    const band = mesh(normalized,new THREE.CylinderGeometry(.743,.743,.095,24),p.steel,tankX+offset*tankLength,0,tankZ);
    band.rotation.z = Math.PI / 2;
    band.scale.set(1.15,1,tankScaleZ);
  }
  const crown=tankZ+.73*tankScaleZ;
  rod(normalized,p.trim,V(tankX,0,crown-.015),V(tankX,0,crown+.075),.20,16);
  const grilleX=hasArm ? -2.43 : -2.80, grilleY=hasArm ? -.67 : 0;
  box(normalized,p.frame,.49,hasArm ? .47 : .93,.60,grilleX,grilleY,1.33);
  for (let j=0;j<5;j++) box(normalized,p.trim,.035,hasArm ? .36 : .68,.033,grilleX-.255,grilleY,1.09+j*.1);
  for (const y of [-.94, .94]) box(normalized, p.tail, .08, .24, .12, -2.94, y, 1.05);

  cabProfile(normalized, p.ivory, [[.23,1.15],[1.94,1.15],[1.94,1.92],[1.53,2.73],[.29,2.73]], .88);
  plate(normalized, p.glass, [[1.918,-.78,1.99],[1.918,.78,1.99],[1.594,.78,2.628],[1.594,-.78,2.628]]);
  for (const side of [-1, 1]) {
    const y = side * .91;
    plate(normalized, p.glass, [[.40,y,1.99],[1.82,y,1.99],[1.49,y,2.62],[.40,y,2.62]]);
    box(normalized, p.frame, .15, .038, .03, .51, y, 1.83);
    box(normalized, p.amber, 1.51, .035, .078, 1.09, y, 1.51);
    box(normalized, p.steel, .82, .23, .075, .66, side * 1.01, 1.0);
    box(normalized, p.lamp, .06, .26, .105, 1.98, side*.67, 1.56);
  }
  box(normalized, p.trim, 1.35, 1.89, .07, .92, 0, 2.76);
  const wheels = vehicle.wheels;
  const wheelPositions = Array.isArray(wheels) && wheels.length && wheels.every(w => Number.isFinite(w.x) && Number.isFinite(w.y))
    ? wheels.map(w => [w.x / normalized.scale.x, w.y / normalized.scale.y]) :
    [[-1.94,-1.02],[-1.94,1.02],[1.35,-1.02],[1.35,1.02]];
  for (const [x,y] of wheelPositions) {
    const side = Math.sign(y);
    mesh(normalized, new THREE.CylinderGeometry(.54,.54,.36,24), p.tire, x, y, .54);
    mesh(normalized, new THREE.CylinderGeometry(.315,.315,.035,20), p.rim, x, y + side*.187, .54);
    mesh(normalized, new THREE.CylinderGeometry(.13,.13,.045,12), p.frame, x, y + side*.206, .54);
    for (let j=0;j<6;j++) {
      const a=j*Math.PI/3;
      mesh(normalized, new THREE.CylinderGeometry(.028,.028,.025,6), p.steel, x+.21*Math.cos(a), y+side*.213, .54+.21*Math.sin(a));
    }
  }

  // Each curved assembly has its own mounting fork and two connected rails.
  for (const side of [-1, 1]) {
    const mount = V(1.81,side*.68,1.02), fork = V(2.48,side*.72,1.23);
    rod(normalized,p.trim,mount,fork,.092);
    rod(normalized,p.steel,V(1.88,side*.66,.73),fork,.052);
    const rails = [];
    for (const dx of [-.11,.11]) {
      const points=[
        V(2.30+dx,side*.24,1.00), V(2.63+dx,side*.26,1.48),
        V(2.82+dx,side*.45,2.01), V(2.91+dx,side*.74,2.17),
        V(2.93+dx,side*1.03,1.96), V(2.87+dx,side*1.14,1.44),
        V(2.67+dx,side*1.13,1.07)
      ];
      tube(normalized,p.amber,points,.056);
      rails.push(points);
    }
    for (const i of [0,2,3,5,6]) rod(normalized,p.trim,rails[0][i],rails[1][i],.034);
    rod(normalized,p.trim,rails[0][0],rails[0][6],.046);
  }
  return assembly;
}


// A rigid box section with its long axis between two pins.
function section(group, mat, a, b, width, height, lateral) {
  const direction=b.clone().sub(a);
  const length=direction.length();
  if(length<1e-5) return;
  direction.normalize();
  const side=lateral.clone().addScaledVector(direction,-lateral.dot(direction)).normalize();
  const top=direction.clone().cross(side);
  const part=mesh(group,new THREE.BoxGeometry(length,width,height),mat);
  part.position.copy(a).lerp(b,.5);
  part.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(direction,side,top));
  return part;
}

function bristleSurface(group, a, b, radius) {
  const axis=b.clone().sub(a);
  const length=axis.length();
  const verts=[], colors=[], tris=[], bands=200, sectors=40;
  const dark=new THREE.Color(0x305351), bright=new THREE.Color(0x7aaba2), c=new THREE.Color();
  for(let i=0;i<=bands;i++) for(let j=0;j<=sectors;j++) {
    const t=i/bands, angle=TAU*j/sectors;
    // Two interleaved helical rows share one compact mesh.
    const ridge=(1+Math.cos(t*TAU*10+2*angle))/2;
    const r=radius*(.80+.20*ridge);
    verts.push(r*Math.cos(angle),(t-.5)*length,r*Math.sin(angle));
    c.copy(dark).lerp(bright,ridge*.9);
    colors.push(c.r,c.g,c.b);
    if(i<bands&&j<sectors) {
      const v=i*(sectors+1)+j, n=v+sectors+1;
      tris.push(v,n,v+1,v+1,n,n+1);
    }
  }
  const geo=new THREE.BufferGeometry();
  geo.setAttribute('position',new THREE.Float32BufferAttribute(verts,3));
  geo.setAttribute('color',new THREE.Float32BufferAttribute(colors,3));
  geo.setIndex(tris);
  geo.computeVertexNormals();
  const tool=mesh(group,geo,new THREE.MeshStandardMaterial({vertexColors:true,roughness:.9}));
  tool.position.copy(a).lerp(b,.5);
  tool.quaternion.setFromUnitVectors(V(0,1,0),axis.normalize());
}

// Pin positions and roller envelope come from armPose. Beam sections, cylinder
// diameter, hose routing, casing details and colours are visual approximations.
function workingArm(g) {
  const group=new THREE.Group();
  group.name='central-cleaning-arm';
  const v=p=>V(p.x,p.y,p.z);
  const base=v(g.base), p=v(g.shoulder), w=v(g.wrist);
  const a=v(g.brushA), b=v(g.brushB), center=v(g.brushCenter);
  const forward=w.clone().sub(p).normalize();
  const cross=Z.clone().cross(forward).normalize();
  const top=forward.clone().cross(cross).normalize();
  const flat=V(forward.x,forward.y,0).normalize();
  const offset=(at,dir,d)=>at.clone().addScaledVector(dir,d);
  const ivory=material(0xd7ddca,.25,.52), edge=material(0x75857d,.38),
    frame=material(0x40504c,.55), steel=material(0xb4bbb4,.68,.29),
    chain=material(0x2c3938,.16,.8), stripe=material(0xd99f50,.28),
    hose=material(0x263730,.04,.82);

  const roofZ=base.z;
  const deck=mesh(group,new THREE.BoxGeometry(.99,.91,.11),frame,base.x,base.y,roofZ);
  deck.name='adaptation-seat';
  rod(group,frame,offset(base,Z,.025),offset(base,Z,.14),.41,36);
  rod(group,edge,offset(base,Z,.14),offset(base,Z,.20),.38,36);
  for(let i=0;i<10;i++) {
    const a0=TAU*i/10, pin=V(base.x+.335*Math.cos(a0),base.y+.335*Math.sin(a0),base.z+.199);
    rod(group,steel,pin,offset(pin,Z,.035),.025,6);
  }

  // Two sides of the upper stand converge at the shoulder. The inboard lifting
  // cylinder below the boom spans from the stand to the first half of the beam.
  for (const sign of [-1,1]) {
    const lower=offset(offset(base,Z,.20),cross,sign*.27);
    const upper=offset(p,cross,sign*.13);
    section(group,ivory,lower,upper,.115,.29,flat);
    const rearLower=offset(lower,flat,-.23);
    section(group,edge,rearLower,offset(upper,Z,-.30),.075,.105,flat);
    for(const f of [.25,.65]) {
      const t=lower.clone().lerp(upper,f);
      rod(group,frame,t,offset(t,flat,-.13),.029,8);
    }
  }
  for(const s of [.35,.76]) {
    const ctr=offset(base,Z,.20).lerp(p,s);
    rod(group,edge,offset(ctr,cross,-.21),offset(ctr,cross,.21),.041);
  }

  section(group,ivory,p,w,.285,.250,cross);
  section(group,edge,offset(p,top,-.155),offset(p.clone().lerp(w,.95),top,-.155),.22,.057,cross);
  rod(group,steel,offset(p,cross,-.235),offset(p,cross,.235),.115,20);
  for(const sign of [-1,1]) {
    const bolt=offset(p,cross,sign*.234);
    rod(group,stripe,bolt,offset(bolt,cross,sign*.023),.056,9);
  }
  const lowerCylinder=offset(offset(base,Z,.64),flat,.18);
  const upperCylinder=offset(p.clone().lerp(w,.47),top,-.19);
  const midpoint=lowerCylinder.clone().lerp(upperCylinder,.61);
  rod(group,frame,lowerCylinder,midpoint,.090,14);
  rod(group,steel,midpoint,upperCylinder,.047,12);
  for(const pin of [lowerCylinder,upperCylinder]) rod(group,edge,offset(pin,cross,-.14),offset(pin,cross,.14),.065,14);

  const railPoint=(u,up,lat=.194)=>offset(offset(p.clone().lerp(w,u),top,up),cross,lat);
  const run=[railPoint(.15,.06),railPoint(.27,.105),railPoint(.61,.105),railPoint(.76,.09),
    railPoint(.79,.015),railPoint(.76,-.065),railPoint(.51,-.065)];
  tube(group,chain,run,.045);
  for(let i=0;i<17;i++) {
    const q=railPoint(.27+i*.027,.105);
    rod(group,edge,offset(q,cross,-.045),offset(q,cross,.048),.020,8);
  }
  tube(group,hose,[offset(base,cross,.31),offset(base.clone().lerp(p,.37),cross,.28),
    offset(p,cross,.23),railPoint(.07,.15),railPoint(.18,.065)],.034);
  rod(group,steel,offset(w,cross,-.19),offset(w,cross,.19),.095,16);

  const rollerAxis=b.clone().sub(a).normalize();
  const inward=w.clone().sub(center);
  inward.addScaledVector(rollerAxis,-inward.dot(rollerAxis)).normalize();
  const backing=g.brushRadius+.055, rear=offset(center,inward,backing);
  const backA=offset(a,inward,backing), backB=offset(b,inward,backing);
  if(w.distanceTo(rear)>.02) rod(group,frame,w,rear,.085,12);
  section(group,ivory,backA,backB,.10,.12,inward);
  for(const tip of [a,b]) {
    const socket=offset(tip,inward,backing);
    rod(group,edge,socket,tip,.048,10);
    rod(group,frame,offset(tip,rollerAxis,-.044),offset(tip,rollerAxis,.044),g.brushRadius*.77,20);
  }
  tube(group,hose,[railPoint(.86,.06),offset(w,top,.26),offset(w,cross,-.23),
    offset(rear,cross,-.11),rear],.028);
  bristleSurface(group,a,b,g.brushRadius);
  return group;
}

function sensorNode(sensor, frustumGroup) {
  const node = new THREE.Group();
  const center = V(sensor.x, sensor.y, sensor.z);
  const forward = V(Math.cos(sensor.pitch)*Math.cos(sensor.yaw),Math.cos(sensor.pitch)*Math.sin(sensor.yaw),Math.sin(sensor.pitch));
  const left = V(-Math.sin(sensor.yaw), Math.cos(sensor.yaw), 0);
  const up = forward.clone().cross(left);
  node.position.copy(center);
  node.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(forward, left, up));
  const c = new THREE.Color(sensor.color);
  box(node,material(0x223638),.19,.23,.19,0,0,0);
  box(node,material(c,.2,.25),.015,.15,.11,.102,0,0);
  const lineMat = new THREE.LineBasicMaterial({color:c,transparent:true,opacity:.64,depthWrite:false});
  if (sensor.hfov < Math.PI && sensor.vfov < Math.PI) {
    const corners=[];
    const end=center.clone().addScaledVector(forward,sensor.range);
    for (const [h,v] of [[-1,-1],[1,-1],[1,1],[-1,1]])
      corners.push(end.clone().addScaledVector(left,h*sensor.range*Math.tan(sensor.hfov/2)).addScaledVector(up,v*sensor.range*Math.tan(sensor.vfov/2)));
    line(frustumGroup,[...corners,corners[0]],lineMat);
    line(frustumGroup,corners.flatMap(p=>[center,p]),lineMat,true);
  } else {
    const rays=[];
    for (const sign of [-1,1]) {
      const ring=[];
      for(let i=0;i<=80;i++) {
        const a=(i/80-.5)*sensor.hfov, b=sign*sensor.vfov/2;
        ring.push(center.clone().addScaledVector(forward,Math.cos(b)*Math.cos(a)*sensor.range)
          .addScaledVector(left,Math.cos(b)*Math.sin(a)*sensor.range).addScaledVector(up,Math.sin(b)*sensor.range));
      }
      line(frustumGroup,ring,lineMat);
      for(let i=0;i<=80;i+=20) rays.push(center,ring[i]);
    }
    line(frustumGroup,rays,lineMat,true);
  }
  return node;
}

function routeRibbon(scene, route, width) {
  const verts = [];
  const centerDash = [];
  const perimeter = [];
  let chainage = 0;
  for (let i=1;i<route.length;i++) {
    const a = V(route[i-1].x,route[i-1].y,0), b = V(route[i].x,route[i].y,0);
    const delta=b.clone().sub(a), len=delta.length();
    if (len<.01) continue;
    const d=delta.multiplyScalar(1/len), n=V(-d.y,d.x,0);
    const corners=[a.clone().addScaledVector(n,-width/2),b.clone().addScaledVector(n,-width/2),
      b.clone().addScaledVector(n,width/2),a.clone().addScaledVector(n,width/2)];
    for(const j of [0,1,2,0,2,3]) verts.push(corners[j].x,corners[j].y,.015);
    for (const sign of [-1,1]) {
      const off=n.clone().multiplyScalar(sign*(width/2-.2));
      perimeter.push(a.clone().add(off).setZ(.036),b.clone().add(off).setZ(.036));
    }
    for(let t=Math.floor(chainage/5)*5;t<chainage+len;t+=5) {
      const u=Math.max(0,t-chainage),v=Math.min(len,t+1.7-chainage);
      if(v>u) centerDash.push(a.clone().addScaledVector(d,u).setZ(.037),a.clone().addScaledVector(d,v).setZ(.037));
    }
    chainage+=len;
  }
  const geometry=new THREE.BufferGeometry();
  geometry.setAttribute('position',new THREE.Float32BufferAttribute(verts,3));
  geometry.computeVertexNormals();
  mesh(scene,geometry,material(0x627278,.02));
  line(scene,centerDash,new THREE.LineBasicMaterial({color:0xe1dfc8}),true);
  line(scene,perimeter,new THREE.LineBasicMaterial({color:0xb9c7c5}),true);
}

function buildShed(scene,p) {
  const group = new THREE.Group();
  scene.add(group);
  group.position.set(p.x,p.y,0);
  if (Number.isFinite(p.yaw)) group.rotation.z=p.yaw;
  const concrete=material(0xa7aca2), wall=material(0x839490,.27), beams=material(0x465a59,.32);
  box(group, concrete,8.5,6.2,.15,0,0,.08);
  for(const y of [-2.65,2.65]) {
    box(group, wall,6.5,.17,3.45,-.45,y,1.88);
    for(let x=-3.55;x<3;x+=.45) box(group,beams,.038,.21,3.36,x,y,1.85);
  }
  box(group, wall,.18,5.4,3.5,-3.65,0,1.9);
  box(group, beams,7.64,5.98,.20,-.35,0,3.71);
  for(const y of [-2.7,2.7]) box(group,material(0xd3a357),.22,.22,2.3,3.05,y,1.15);
}

function mirrorNode(m, cache) {
  const group=new THREE.Group();
  group.position.set(m.x,m.y,0);
  const c=Math.cos(m.azimuth),s=Math.sin(m.azimuth),ct=Math.cos(m.tilt),st=Math.sin(m.tilt);
  const center=V(0,0,m.z);
  const panel=new THREE.Group();
  panel.position.copy(center);
  panel.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(V(-s,c,0),V(-c*ct,-s*ct,st),V(c*st,s*st,ct)));
  const w=m.width,h=m.height;
  group.add(panel);
  mesh(panel,cache.unitCube,cache.frame).scale.set(w+.055,h+.055,.10);
  const face=mesh(panel,cache.unitCube,cache.face,0,0,.065);
  face.scale.set(w,h,.025);
  const cols=Math.max(1,Math.round(w/1.5)), rows=Math.max(1,Math.round(h/1.5));
  const joints=[];
  for(let i=1;i<cols;i++) joints.push(V(-w/2+i*w/cols,-h/2,.081),V(-w/2+i*w/cols,h/2,.081));
  for(let i=1;i<rows;i++) joints.push(V(-w/2,-h/2+i*h/rows,.081),V(w/2,-h/2+i*h/rows,.081));
  line(panel,joints,cache.joint,true);
  const pole=mesh(group,cache.post,cache.frame,0,0,Math.max(.02,m.z*.5));
  pole.scale.set(1,1,Math.max(.04,m.z));
  const footing=mesh(group,cache.unitCube,cache.foot,0,0,.09);
  footing.scale.set(.67,.67,.18);
  return group;
}

function disposeTree(root, keep = new Set()) {
  const resources=new Set();
  root.traverse(o=>{
    if(o.isInstancedMesh) o.dispose();
    if(o.geometry) resources.add(o.geometry);
    if(o.material) for(const m of Array.isArray(o.material)?o.material:[o.material]) {
      resources.add(m);
      if(m.map) resources.add(m.map);
    }
  });
  for(const item of resources) if(!keep.has(item)) item.dispose();
}

function voxelMaterial() {
  return new THREE.ShaderMaterial({
    transparent:true,depthWrite:false,extensions:{derivatives:true},
    vertexShader:`
      varying vec3 p; varying vec3 tint;
      void main() {
        p=position;
        tint=instanceColor;
        gl_Position=projectionMatrix*modelViewMatrix*instanceMatrix*vec4(position,1.0);
      }`,
    fragmentShader:`
      varying vec3 p; varying vec3 tint;
      void main() {
        vec3 b=0.5-abs(p);
        vec3 a=smoothstep(vec3(0.0),max(fwidth(b)*1.2,vec3(.006)),b);
        float edge=1.0-max(min(a.x,a.y),min(max(a.x,a.y),a.z));
        // Short corner ticks expose cell size while cutting through a dense
        // registration volume. Keep the rest of each edge faint.
        float nearCorner=1.0-smoothstep(.085,.17,max(max(b.x,b.y),b.z));
        float alpha=.002+edge*mix(.042,.22,nearCorner);
        gl_FragColor=vec4(tint,alpha);
        #include <colorspace_fragment>
      }`
  });
}

export class YardView {
  constructor(container, config) {
    this.container=container;
    this.config=config;
    this.scene=new THREE.Scene();
    this.scene.background=new THREE.Color(0xd5e2e4);
    this.scene.fog=new THREE.FogExp2(0xd5e2e4,.005);
    this.camera=new THREE.PerspectiveCamera(41,1,.12,3500);
    this.camera.up.copy(Z);
    this.renderer=new THREE.WebGLRenderer({antialias:true,alpha:false,powerPreference:'high-performance'});
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1,1.75));
    this.renderer.outputColorSpace=THREE.SRGBColorSpace;
    this.renderer.setClearColor(0xd5e2e4);
    const canvas=this.renderer.domElement;
    canvas.style.cssText='display:block;width:100%;height:100%;touch-action:none;cursor:grab;';
    canvas.setAttribute('aria-label','厂内三维场景，可拖动旋转、滚轮缩放，按住 Shift 拖动平移');
    container.append(canvas);
    const light=new THREE.DirectionalLight(0xfff3d6,2.0);
    light.position.set(-30,-45,65);
    const skylight=new THREE.HemisphereLight(0xeaf5ff,0x9daba5,2.05);
    skylight.position.set(0,0,1);
    const fill=new THREE.DirectionalLight(0xd9edff,1.05);
    fill.position.set(25,12,24);
    this.scene.add(light,skylight,fill);
    this.route=config.route;
    this.pose={x:this.route[0].x,y:this.route[0].y,z:0,yaw:0};
    const shadow=shadowTexture();
    this.vehicle=chassis(config,shadow);
    this.scene.add(this.vehicle);
    this.armMode=null;
    this.setArmPose('right-low');
    this.frustums=new THREE.Group();
    this.vehicle.add(this.frustums);
    for (const sensor of config.sensors) {
      const coverage=new THREE.Group();
      this.frustums.add(coverage);
      this.vehicle.add(sensorNode(sensor,coverage));
    }

    const x0=this.pose.x,y0=this.pose.y;
    const plane=mesh(this.scene,new THREE.PlaneGeometry(4400,4400),material(0xa2afae,0,.97),x0,y0,-.012);
    plane.renderOrder=-10;
    const grid=new THREE.GridHelper(500,100,0x718281,0x7f9290);
    grid.rotation.x=Math.PI/2;
    grid.position.set(x0,y0,.002);
    grid.material.transparent=true;
    grid.material.opacity=.48;
    this.scene.add(grid);
    routeRibbon(this.scene,this.route,config.road?.width ?? 6);
    if(config.provenance?.kind==='template') buildShed(this.scene,{x:x0-9,y:y0-11});
    else if(config.dock && Number.isFinite(config.dock.x) && Number.isFinite(config.dock.y)) buildShed(this.scene,config.dock);

    const ringPoints=[];
    for(let i=0;i<150;i++) {
      const a=TAU*i/150, b=TAU*(i+.53)/150;
      ringPoints.push(V(50*Math.cos(a),50*Math.sin(a),.06),V(50*Math.cos(b),50*Math.sin(b),.06));
    }
    this.ring=line(this.scene,ringPoints,new THREE.LineBasicMaterial({color:0x4a7674,transparent:true,opacity:.59}),true);
    this.mirrors=new Map();
    this.mirrorGroup=new THREE.Group();
    this.scene.add(this.mirrorGroup);
    const post=new THREE.CylinderGeometry(.115,.14,1,10);
    post.rotateX(Math.PI/2);
    this.mirrorAssets={
      face:material(0x7da4b3,.38,.25),frame:material(0x66797a,.42),foot:material(0x9b9c91),
      joint:new THREE.LineBasicMaterial({color:0xbacdd0}), post,unitCube:new THREE.BoxGeometry(1,1,1)
    };
    this.sharedMirrorAssets=new Set(Object.values(this.mirrorAssets));
    this.voxelGeo=new THREE.BoxGeometry(1,1,1);
    this.voxelMat=voxelMaterial();
    this.overlapColor=new THREE.Color('#f3ab42');
    this.surfaceColor=new THREE.Color('#eb775b');
    this.armSurfaceColor=new THREE.Color('#ce377a');
    this.emptyColor=new THREE.Color('#839ca9');
    this.sensorColors=config.sensors.map(s=>new THREE.Color(s.color));
    this.target=V(x0,y0,1);
    this.pointerState=new Map();
    this.follow=true;
    this.inputScope=new AbortController();
    this.bind(canvas);
    this.ro=new ResizeObserver(()=>this.resize());
    this.ro.observe(container);
    this.preset('overview');
    this.resize();
  }

  setArmPose(mode) {
    if(this.armMode===mode) return;
    const g=armPose(this.config.vehicle,mode);
    const next=g?workingArm(g):null;
    if(this.arm) {
      this.vehicle.remove(this.arm);
      disposeTree(this.arm);
    }
    this.arm=next;
    this.armMode=mode;
    if(next) this.vehicle.add(next);
    if(this.camera && this.target) this.scheduleRender();
  }

  resize() {
    const width=this.container.clientWidth, height=this.container.clientHeight;
    if(width<1 || height<1) return;
    this.renderer.setSize(width,height,false);
    this.camera.aspect=width/height;
    this.camera.updateProjectionMatrix();
    this.scheduleRender();
  }

  preset(mode) {
    const pose=this.pose;
    this.target.set(pose.x,pose.y,mode==='vehicle'?1.35:.8);
    if(mode==='vehicle') {
      this.distance=this.arm?14.6:12.5;
      this.elevation=this.arm ? .33 : .34;
      this.azimuth=pose.yaw+(this.arm?-2.46:-.78);
      if(this.arm) {
        this.target.y-=.70*Math.cos(pose.yaw);
        this.target.x+=.70*Math.sin(pose.yaw);
        this.target.z+=.60;
      }
    } else if(mode==='top') {
      this.distance=80;
      this.elevation=Math.PI/2-.001;
      this.azimuth=-Math.PI/2;
    } else {
      // Look across the corridor from behind the front assemblies, so both
      // the vehicle and the volumes in front of it remain readable.
      this.distance=18.2;
      this.elevation=.44;
      this.azimuth=pose.yaw-(this.arm?2.43:1.97);
      this.target.x+=(this.arm ? .9:2.3)*Math.cos(pose.yaw)-.6*Math.sin(pose.yaw);
      this.target.y+=(this.arm ? .9:2.3)*Math.sin(pose.yaw)+.6*Math.cos(pose.yaw);
      this.target.z+=this.arm?1.0:.46;
    }
    this.updateCamera();
  }

  updateCamera() {
    const horizontal=Math.cos(this.elevation)*this.distance;
    this.camera.position.set(
      this.target.x+horizontal*Math.cos(this.azimuth),
      this.target.y+horizontal*Math.sin(this.azimuth),
      this.target.z+Math.sin(this.elevation)*this.distance
    );
    this.camera.lookAt(this.target);
    this.scheduleRender();
  }

  pan(dx,dy) {
    const k=this.distance*2*Math.tan(this.camera.fov*Math.PI/360)/Math.max(1,this.container.clientHeight);
    this.target.x+=k*(dx*Math.sin(this.azimuth)-dy*Math.cos(this.azimuth)*Math.sin(this.elevation));
    this.target.y+=k*(-dx*Math.cos(this.azimuth)-dy*Math.sin(this.azimuth)*Math.sin(this.elevation));
  }

  zoom(scale) {
    this.distance=THREE.MathUtils.clamp(this.distance*scale,3.6,320);
  }

  bind(canvas) {
    const opts={signal:this.inputScope.signal};
    canvas.addEventListener('contextmenu',e=>e.preventDefault(),opts);
    canvas.addEventListener('wheel',e=>{
      e.preventDefault(); this.zoom(Math.exp(THREE.MathUtils.clamp(e.deltaY*(e.deltaMode===1?.026:.0012),-.65,.65)));this.updateCamera();
    },{...opts,passive:false});
    canvas.addEventListener('pointerdown',e=>{
      canvas.setPointerCapture(e.pointerId);
      this.pointerState.set(e.pointerId,{x:e.clientX,y:e.clientY,button:e.button,travel:0});
      if(this.pointerState.size>1) for(const p of this.pointerState.values()) p.travel=8;
      canvas.style.cursor='grabbing';
    },opts);
    canvas.addEventListener('pointermove',e=>{
      const p=this.pointerState.get(e.pointerId);
      if(!p) return;
      const dx=e.clientX-p.x,dy=e.clientY-p.y;
      const other=[...this.pointerState.entries()].find(([id])=>id!==e.pointerId)?.[1];
      if(other) {
        const before=Math.hypot(p.x-other.x,p.y-other.y),after=Math.hypot(e.clientX-other.x,e.clientY-other.y);
        if(before>2 && after>2) this.zoom(before/after);
        this.pan(dx*.5,dy*.5);
      } else if(p.button===2 || p.button===1 || e.shiftKey) {
        this.pan(dx,dy);
      } else {
        this.azimuth-=dx*.008;
        this.elevation=THREE.MathUtils.clamp(this.elevation+dy*.007,.04,Math.PI/2-.001);
      }
      p.travel+=Math.abs(dx)+Math.abs(dy);
      p.x=e.clientX;p.y=e.clientY;
      this.updateCamera();
    },opts);
    const release=e=>{
      const p=this.pointerState.get(e.pointerId);
      if(!p) return;
      if(e.type==='pointerup' && p.travel<5 && p.button===0 && this.onPick) this.pick(e.clientX,e.clientY);
      this.pointerState.delete(e.pointerId);
      canvas.style.cursor=this.pointerState.size?'grabbing':'grab';
    };
    canvas.addEventListener('pointerup',release,opts);
    canvas.addEventListener('pointercancel',release,opts);
  }

  pick(x,y) {
    const bounds=this.renderer.domElement.getBoundingClientRect(), r=new THREE.Raycaster();
    if(!(bounds.width>0 && bounds.height>0)) return;
    this.camera.updateMatrixWorld();
    this.voxels?.updateMatrixWorld();
    r.setFromCamera(new THREE.Vector2((x-bounds.left)/bounds.width*2-1,-(y-bounds.top)/bounds.height*2+1),this.camera);
    if(this.voxels?.visible) {
      const hit=r.intersectObject(this.voxels,false)[0];
      if(hit?.instanceId!=null) return this.onPick(this.drawnCells[hit.instanceId]);
    }
    this.onPick(null);
  }

  syncMirrors(items) {
    const ids=new Set(items.map(m=>m.id));
    for(const [id,node] of this.mirrors) if(!ids.has(id)) {
      this.mirrorGroup.remove(node);
      disposeTree(node,this.sharedMirrorAssets);
      this.mirrors.delete(id);
    }
    for (const m of items) if(!this.mirrors.has(m.id)) {
      const node=mirrorNode(m,this.mirrorAssets);
      this.mirrors.set(m.id,node);
      this.mirrorGroup.add(node);
    }
  }

  syncVoxels(cells,options) {
    if(options.showCells===false) {
      if(this.voxels) this.voxels.visible=false;
      return;
    }
    const matrix=new THREE.Matrix4(), colors=this.sensorColors;
    const only=Boolean(options.onlyOverlap);
    const list=only?cells.filter(c=>Boolean(c.mask&(c.mask-1)) || ((c.mask || c.armMask) && c.mirrorCount)):cells;
    this.drawnCells=list;
    if(!list.length) {if(this.voxels) this.voxels.visible=false;return;}
    if(!this.voxels || this.voxels.instanceMatrix.count<list.length) {
      if(this.voxels) {this.scene.remove(this.voxels); this.voxels.dispose();}
      const count=2**Math.ceil(Math.log2(Math.max(16,list.length)));
      this.voxels=new THREE.InstancedMesh(this.voxelGeo,this.voxelMat,count);
      this.voxels.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      this.voxels.frustumCulled=false;
      this.voxels.renderOrder=1;
      this.scene.add(this.voxels);
    }
    this.voxels.count=list.length;
    this.voxels.visible=true;
    for(let i=0;i<list.length;i++) {
      const c=list[i], size=c.size*.97;
      matrix.makeScale(size,size,size).setPosition(c.x,c.y,c.z);
      this.voxels.setMatrixAt(i,matrix);
      const many=Boolean(c.mask&(c.mask-1)), index=31-Math.clz32(c.mask);
      const color=c.mirrorCount && c.armMask ? this.armSurfaceColor
        : c.mirrorCount && c.mask ? this.surfaceColor
        : many ? this.overlapColor : colors[index] || this.emptyColor;
      this.voxels.setColorAt(i,color);
    }
    this.voxels.instanceMatrix.needsUpdate=true;
    this.voxels.instanceColor.needsUpdate=true;
    this.voxels.boundingSphere=null;
  }

  update(frame,options={}) {
    const next=frame.pose, previous=this.pose;
    if(options.follow!==false) {
      this.target.x+=next.x-previous.x;
      this.target.y+=next.y-previous.y;
      this.target.z+=(next.z||0)-(previous.z||0);
    }
    this.pose={...next};
    this.vehicle.position.set(next.x,next.y,next.z||0);
    this.vehicle.rotation.z=next.yaw;
    this.ring.position.set(next.x,next.y,next.z||0);
    this.ring.visible=options.showRadius!==false;
    this.frustums.visible=options.showFrustums!==false;
    const enabled=options.sensorMask ?? ((1 << this.config.sensors.length)-1);
    this.frustums.children.forEach((coverage,i)=>{coverage.visible=Boolean(enabled & (1 << i));});
    this.mirrorGroup.visible=options.showMirrors!==false;
    this.syncMirrors(frame.mirrors);
    this.syncVoxels(frame.cells,options);
    this.updateCamera();
  }

  scheduleRender() {
    if(this.raf || this.disposed) return;
    this.raf=requestAnimationFrame(()=>{
      this.raf=0;
      if(!this.disposed) this.renderer.render(this.scene,this.camera);
    });
  }

  dispose() {
    if(this.disposed) return;
    this.disposed=true;
    cancelAnimationFrame(this.raf);
    this.ro.disconnect();
    this.inputScope.abort();
    this.pointerState.clear();
    this.drawnCells=[];
    this.onPick=null;
    disposeTree(this.scene,this.sharedMirrorAssets);
    for(const item of this.sharedMirrorAssets) item.dispose();
    if(!this.voxels) {this.voxelGeo.dispose();this.voxelMat.dispose();}
    this.renderer.dispose();
    this.renderer.forceContextLoss();
    this.renderer.domElement.remove();
    this.mirrors.clear();
    this.scene.clear();
  }
}
