import * as THREE from './vendor/three.module.min.js';
import {truckScale,wheelTravel,bowTube,BOW_TUBE_RADIUS,CAB_REAR_X,waterInlet} from './truck.mjs';
import {armPose} from './arm-geometry.mjs';
import {groundHeight} from './scene.mjs';
import {buildServiceStations,shelterEnvelope} from './dock-view.mjs';
import {mountSwapPacks} from './swap-view.mjs';
import {markers} from './corner-echo.mjs';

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
  shell.name='cab-shell';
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

function waterTank(assembly,vehicle,p) {
  const tank=vehicle.tank;
  const unit=new THREE.Group();
  unit.name='rear-water-tank';
  unit.position.set(tank.x,tank.y,tank.z);
  unit.scale.set(tank.length/4.38,tank.width/2.28,tank.height/1.68);
  assembly.add(unit);
  // Elliptic barrel with shallow dished heads like the rear and side photographs.
  const profile=[[0,-2.19],[.72,-2.15],[.95,-2.08],[1,-1.98],[1,1.98],[.95,2.08],[.72,2.15],[0,2.19]];
  const shell=mesh(unit,new THREE.LatheGeometry(profile.map(([r,x])=>new THREE.Vector2(r,x)),48),p.ivory);
  shell.name='tank-shell';
  shell.rotation.z=Math.PI/2;
  shell.scale.set(1.14,1,.84);
  for(const x of [-1.65,1.65]) {
    const band=mesh(unit,new THREE.CylinderGeometry(1,1,.045,48),p.steel,x,0,0);
    band.rotation.z=Math.PI/2;band.scale.set(1.148,1,.847);
    box(unit,p.trim,.28,1.52,.16,x,0,-.80);
  }
  for(const y of [-.91,.91]) {
    rod(unit,p.ivory,V(-1.97,y,-.67),V(1.99,y,-.67),.085,12);
    // Low hand rail along the crown; three attachment feet and end returns.
    for(const x of [-1.65,0,1.65]) rod(unit,p.steel,V(x,y*.55,.72),V(x,y*.55,1.055),.02);
    rod(unit,p.steel,V(-1.65,y*.55,1.055),V(1.65,y*.55,1.055),.025);
  }
  // Keep a round opening even on a tank with an anisotropic scale. The
  // neck is hollow down to the barrel and the origin lies on its upper lip.
  const port=waterInlet(vehicle), inlet=new THREE.Group();
  inlet.name='tank-water-inlet';unit.add(inlet);
  inlet.position.set(port.x-tank.x,port.y-tank.y,port.z-tank.z).divide(unit.scale);
  inlet.scale.set(1,1,1).divide(unit.scale);
  const r=port.radiusM,d=port.insertionM;
  const neck=[[1.12,-5.7],[1.12,-.48],[1.36,-.48],[1.36,0],[1,0],[1,-1.35]];
  const ring=mesh(inlet,new THREE.LatheGeometry(neck.map(([a,b])=>new THREE.Vector2(a*r,b*d)),40),p.steel);
  ring.rotation.x=Math.PI/2;ring.name='inlet-neck';
  mesh(inlet,new THREE.RingGeometry(r,r*1.36,40),p.amber,0,0,.001);
  mesh(inlet,new THREE.CircleGeometry(r,40),p.inset,0,0,-1.35*d);
  const gasket=mesh(inlet,new THREE.TorusGeometry(1.15*r,.085*r,6,40),p.trim,0,0,-.55*d);
  gasket.name='inlet-gasket';
  // Access the front service area from the tank flank; keep the forward
  // dished head clear of the folded lift-cylinder sweep.
  for(const x of [1.31,1.73])
    tube(unit,p.steel,[V(x,.91,-.67),V(x,1.15,-.54),V(x,1.18,.48),V(x,.89,.78),V(x,.53,.79)],.025).name='tank-ladder-rail';
  for(const [y,z] of [[1.15,-.53],[1.17,-.28],[1.18,-.03],[1.18,.22],[1.18,.47]])
    rod(unit,p.steel,V(1.31,y,z),V(1.73,y,z),.021).name='tank-ladder-rung';
}

function wheelNode(assembly,w,p) {
  const knuckle=new THREE.Group(), spin=new THREE.Group();
  const side=Math.sign(w.y)||1,r=w.radius,d=w.width;
  knuckle.position.set(w.x,w.y,r);
  knuckle.name=w.id;
  knuckle.add(spin);assembly.add(knuckle);
  mesh(spin,new THREE.CylinderGeometry(r,r,d*.90,32),p.tire);
  for(const n of [-1,1]) {
    const ring=mesh(spin,new THREE.TorusGeometry(r*.81,r*.165,8,32),p.tire,0,n*d*.40,0);
    ring.rotation.x=Math.PI/2;
  }
  const face=side*(d*.50);
  mesh(spin,new THREE.CylinderGeometry(r*.61,r*.61,d*.08,28),p.rim,0,face,0);
  mesh(spin,new THREE.CylinderGeometry(r*.25,r*.25,d*.21,20),w.driven?p.trim:p.steel,0,face+side*.025,0);
  for(let j=0;j<8;j++){
    const a=j*Math.PI/4;
    mesh(spin,new THREE.CylinderGeometry(r*.048,r*.048,d*.10,6),p.steel,r*.40*Math.cos(a),face+side*.025,r*.40*Math.sin(a));
  }
  return {knuckle,spin};
}

function frontBows(body,p,inset) {
  // The front-on photo shows two high, outboard bowed probes with several stays,
  // rather than short loops hidden by the cab. The middle bracket carries the sensor.
  for(const side of [-1,1]){
    // Inset is in unscaled body coordinates. The cab anchors stay fixed.
    const anchor=(x,y,z)=>V(x,side*y,z), v=(x,y,z)=>anchor(x,y-inset,z);
    tube(body,p.steel,bowTube(side,undefined,inset).map(point=>V(point.x,point.y,point.z)),BOW_TUBE_RADIUS)
      .name=side>0?'left-bow':'right-bow';
    rod(body,p.trim,v(4.44,1.50,.81),v(4.44,1.53,1.70),.052);
    for(const z of [.86,1.03,3.53,3.69]) rod(body,p.amber,v(z>3?4.37:4.44,1.52,z),v(z>3?4.36:4.44,1.52,z+.095),.056);
    for (const [mountX,z,probeX] of [[3.96,1.17,4.44],[3.79,2.38,4.42],[3.61,3.34,4.39]]) {
      tube(body,p.steel,[anchor(mountX,1.08,z-.15),anchor(mountX+.12,1.26,z-.02),v(probeX,1.53,z)],.035);
      rod(body,p.trim,anchor(mountX-.24,1.05,z-.30),v(probeX,1.53,z),.023);
    }
    box(body,p.trim,.24,.19,.045,4.40,side*(1.46-inset),2.26);
    rod(body,p.trim,v(4.34,1.53,2.30),v(4.34,1.41,2.36),.026);
    box(body,p.frame,.31,.14,.20,4.36,side*(1.44-inset),.60);
  }
}

// Rendering only. Parent both ends of each beam to the cab so the lights
// follow steering and terrain without per-frame targets or shadow passes.
function nightLamps(body, p) {
  p.lamp.emissive.setHex(0xffedc6);
  p.tail.emissive.setHex(0xbb2215);
  function beam(origin, aim, color, intensity, distance, angle) {
    const light=new THREE.SpotLight(color,intensity,distance,angle,.68,2);
    light.position.copy(origin);
    light.target.position.copy(aim);
    body.add(light,light.target);
  }
  // Merge the two forward lamps into one pool of light on the track.
  beam(V(4.5,0,1.26),V(12,0,0),0xffe1b0,170,19,.46);
  for(const side of [-1,1]) {
    const x=CAB_REAR_X+.19;
    box(body,p.lamp,.26,.04,.065,x,side*1.19,3.395);
    beam(V(x,side*1.23,3.395),V(1,side*4.2,1.65),0xfff2d9,36,8,1.05);
  }
}

export function chassis(config, shadow) {
  const assembly=new THREE.Group(), body=new THREE.Group();
  assembly.add(body);
  const v=config.vehicle, scale=truckScale(v);
  body.scale.set(scale.x,scale.y,scale.z);
  const p={
    frame:material(0x233237,.45),trim:material(0x454f51,.54),ivory:material(0xf1f2ed,.24,.42),
    steel:material(0xb1bab8,.58,.36),tire:material(0x25282a,.03,.89),rim:material(0x728184,.65,.42),
    glass:material(0x274552,.41,.24),amber:material(0xf8b43e,.23,.37),lamp:material(0xffefc9,.1),
    tail:material(0xb73430,.15),pack:material(0x33434a,.40),inset:material(0x162327,.15)
  };
  p.glass.side=THREE.DoubleSide;
  if(config.lighting?.period==='night')nightLamps(body,p);
  contactShadow(body,shadow,10.9,3.70);
  // Longitudinal frame members and crossmembers remain visible between the battery boxes.
  for(const y of [-.53,.53]) box(body,p.frame,8.99,.18,.41,-.11,y,1.00);
  for(const x of [-4.15,-3.20,-2.14,-1.20,-.2,1.12,2.02,3.14,4.06]) box(body,p.trim,.13,1.32,.26,x,0,.99);
  // Keep the equipment deck at the same height while clearing the cartridge
  // top and its service lift. Legacy bodies retain the original deck section.
  const deck=config.service?.swap ? .07 : .14;
  box(body,p.trim,6.33,2.36,deck,-1.35,0,1.41-deck/2);
  box(body,p.frame,.22,2.48,.28,-4.66,0,.85);
  for(const y of [-.89,.89]) {
    box(body,p.tail,.075,.46,.15,-4.795,y,1.03);
    box(body,p.amber,.08,.14,.14,-4.80,y*1.18,1.03);
  }
  waterTank(assembly,v,p);
  // Full-width louvred pump / hose cabinet abuts the rear of the tank.
  box(body,p.ivory,.59,2.31,1.65,-4.44,0,2.19);
  for(const side of [-1,1]) {
    box(body,p.trim,.43,.018,1.42,-4.44,side*1.16,2.19);
    for(let k=0;k<12;k++) box(body,p.ivory,.42,.039,.055,-4.44,side*1.18,1.58+k*.11);
  }
  box(body,p.inset,.035,1.90,1.28,-4.75,0,2.18);
  box(body,p.steel,.12,.72,.19,-4.79,0,1.64);
  box(body,p.trim,.11,.58,.40,-4.795,0,2.43);
  for(const y of [-.37,.37]) tube(body,p.trim,[V(-4.82,y,2.41),V(-4.82,y+.07,2.04),V(-4.82,y,1.71)],.035);
  // The wheel-truck has a high, nearly flat-fronted white cab with a wide dark windscreen.
  cabProfile(body,p.ivory,[[CAB_REAR_X,1.26],[4.32,1.26],[4.32,2.28],[4.08,3.37],[CAB_REAR_X+.03,3.37]],1.115);
  // The sloping front skin gains 20 mm from the extrusion bevel. Both windscreen
  // layers follow that slope with distinct stand-offs throughout their height.
  const frontSkin=z=>4.32-(z-2.28)*.24/(3.37-2.28);
  function windscreen(mat,low,high,halfWidth,offset) {
    const lower=frontSkin(low)+offset, upper=frontSkin(high)+offset;
    plate(body,mat,[[lower,-halfWidth,low],[lower,halfWidth,low],[upper,halfWidth,high],[upper,-halfWidth,high]]);
  }
  windscreen(p.inset,2.395,3.245,1.040,.029);
  windscreen(p.glass,2.43,3.215,1.015,.037);
  const roofRear=CAB_REAR_X-.01, roofFront=4.09;
  box(body,p.trim,roofFront-roofRear,2.36,.09,(roofRear+roofFront)/2,0,3.395).name='cab-roof';
  box(body,p.ivory,.47,2.42,.13,4.04,0,3.37);
  box(body,p.steel,.05,1.99,.42,4.345,0,1.99);
  for(let k=0;k<4;k++) box(body,p.inset,.06,1.83,.024,4.365,0,1.86+.086*k);
  box(body,p.ivory,.36,2.38,.34,4.25,0,1.15);
  box(body,p.frame,.26,2.53,.14,4.59,0,.73);
  for(let i=-5;i<=5;i++) {
    const stripe=box(body,p.amber,.018,.105,.15,4.728,i*.228,.73);stripe.rotation.x=-.36;
  }
  for(const side of [-1,1]) {
    // End caps are at ±(1.115 + .025 bevel thickness).
    const y=side*1.151, glassY=side*1.160;
    const windowRear=CAB_REAR_X+.23;
    plate(body,p.inset,[[windowRear,y,2.385],[4.09,y,2.385],[3.918,y,3.228],[windowRear,y,3.228]]);
    plate(body,p.glass,[[windowRear+.035,glassY,2.42],[4.052,glassY,2.42],[3.887,glassY,3.193],[windowRear+.035,glassY,3.193]]);
    box(body,p.frame,.22,.037,.043,windowRear+.05,y,2.22);
    box(body,p.steel,1.12,.24,.095,CAB_REAR_X+.40,side*1.06,1.04);
    box(body,p.inset,.075,.42,.20,4.415,side*.85,1.23);
    box(body,p.lamp,.082,.32,.106,4.428,side*.85,1.26);
    rod(body,p.trim,V(3.88,y,2.89),V(3.90,side*1.32,2.90),.028);
    box(body,p.trim,.14,.19,.36,3.90,side*1.33,2.74);
  }
  // The side-ranging heads are fastened to the rear door pillars. These two
  // small brackets are outside the glazing and move with their configured heads.
  for(const sensor of config.sensors??[]) {
    if(sensor.mount!=='cab-pillar')continue;
    const sign=Math.sign(sensor.y), bracket=new THREE.Group();
    bracket.name='rear-sensor-bracket-'+(sign>0?'left':'right');
    assembly.add(bracket);
    const wall=sign*1.137*scale.y, outer=sensor.y+sign*.075*scale.y;
    const ledge=sensor.z-.095-.014*scale.z;
    box(bracket,p.trim,.16*scale.x,.024*scale.y,.19*scale.z,sensor.x,wall,ledge+.056*scale.z);
    box(bracket,p.steel,.16*scale.x,Math.abs(outer-wall),.028*scale.z,sensor.x,(wall+outer)/2,ledge);
  }
  // Dark battery enclosures on both frame rails, between steering axle and tandem.
  if(config.service?.swap)assembly.userData.syncPacks=mountSwapPacks(assembly,v);
  else for(const [index,b] of (v.battery?.packs??[]).entries()){
    const side=Math.sign(b.y)||1;
    const pack=box(assembly,p.pack,b.length,b.width,b.height,b.x,b.y,b.z);
    pack.name='traction-battery-'+index;
    for(const dx of [-.36,.36]) box(assembly,p.trim,.05*scale.x,b.width+.012*scale.y,b.height+.022*scale.z,b.x+b.length*dx,b.y,b.z);
    box(assembly,p.amber,b.length*.30,.017*scale.y,.043*scale.z,b.x,b.y+side*b.width/2,b.z+b.height*.24);
  }
  if(v.chargePort && !config.service?.swap){
    const c=v.chargePort, socket=new THREE.Group();
    socket.name='charge-port';socket.position.set(c.x,c.y,c.z);socket.rotation.z=c.yaw;
    assembly.add(socket);
    // Orange rim surrounds the dark receptacle. Its face origin and normal are the dock datum.
    box(socket,p.frame,.066,.36*scale.y,.34*scale.z,-.043,0,0);
    for(const [size,depth,mat] of [[.129,-.032,p.amber],[.088,-.014,p.inset]]) {
      const cap=mesh(socket,new THREE.CylinderGeometry(size*scale.z,size*scale.z,.032,20),mat,depth,0,0);cap.rotation.z=Math.PI/2;
    }
    for(const [y,z] of [[-.035,.035],[.035,.035],[0,-.046]]) rod(socket,p.steel,V(-.025,y,z),V(0,y,z),.013,8);
  }
  frontBows(body,p,(v.bowInsetM??0)/scale.y);
  const byAxle=new Map();
  v.wheels.forEach(w=>{const peers=byAxle.get(w.x)??[];peers.push(w);byAxle.set(w.x,peers);});
  for(const [x,peers] of byAxle) {
    const ys=peers.map(w=>w.y),z=peers[0].radius;
    if(peers.length>1) rod(assembly,p.frame,V(x,Math.min(...ys),z),V(x,Math.max(...ys),z),.105*scale.z);
    if(peers.some(w=>w.driven)){
      const diff=mesh(assembly,new THREE.SphereGeometry(.21*scale.z,12,8),p.trim,x,0,z);
      diff.scale.set(1.16,1.28,.90);
    }
  }
  assembly.userData.wheelNodes=v.wheels.map(w=>wheelNode(assembly,w,p));
  return assembly;
}

// Traffic meshes are display-only. Ground truth places each actor; only
// received tracks get a coloured target marker. +X points forward, +Z up.
function workerNode(body,shadow) {
  const vest=material(0xff6514),trim=material(0xeafa8e),pants=material(0x263e57);
  const boot=material(0x232d33),skin=material(0xc6885d),helmet=material(0xffbf19);
  vest.emissive.setHex(0x702000);
  trim.emissive.setHex(0x757b20);
  helmet.emissive.setHex(0x684900);
  const pivot=(parent,x,y,z)=>{
    const joint=new THREE.Group();
    joint.position.set(x,y,z);parent.add(joint);return joint;
  };
  contactShadow(body,shadow,1.25,.96);
  const hips=pivot(body,0,0,.91),arms=[],legs=[];
  const middle=rod(hips,vest,V(0,0,.01),V(0,0,.53),.187,12);
  middle.scale.x=.73;
  for(const h of [.12,.20])rod(hips,trim,V(0,0,h),V(0,0,h+.034),.19,12).scale.x=.73;
  rod(hips,pants,V(0,0,.49),V(0,0,.62),.095);
  mesh(hips,new THREE.SphereGeometry(.125,12,10),skin,0,0,.68).scale.z=1.19;
  box(hips,boot,.035,.195,.048,.105,0,.708);
  rod(hips,helmet,V(.018,0,.737),V(.018,0,.756),.165,16);
  mesh(hips,new THREE.SphereGeometry(.141,16,8,0,TAU,0,Math.PI/2),helmet,0,0,.75)
    .rotation.x=Math.PI/2;
  for(const side of [-1,1]) {
    for(const x of [-.124,.124])box(hips,trim,.02,.047,.30,x,side*.083,.38);
    const upper=pivot(hips,0,side*.214,.48),elbow=pivot(upper,0,0,-.29);
    rod(upper,vest,V(0,0,0),V(0,0,-.30),.077);
    rod(upper,trim,V(0,0,-.18),V(0,0,-.22),.079);
    rod(elbow,vest,V(0,0,0),V(0,0,-.252),.063);
    mesh(elbow,new THREE.SphereGeometry(.064,8,6),boot,0,0,-.28).scale.z=1.4;
    elbow.rotation.y=-.32;
    arms.push(upper);
    const thigh=pivot(hips,0,side*.103,0),knee=pivot(thigh,0,0,-.408);
    rod(thigh,pants,V(0,0,.036),V(0,0,-.432),.097);
    rod(knee,pants,V(0,0,.019),V(0,0,-.417),.084);
    rod(knee,trim,V(0,0,-.252),V(0,0,-.29),.086);
    const foot=pivot(knee,0,0,-.41);
    box(foot,boot,.267,.153,.126,.05,0,-.028);
    legs.push({thigh,knee,foot});
  }
  return (distance,speed)=>{
    const phase=TAU*distance/1.38, amplitude=Math.min(1,Math.abs(speed)/1.15);
    const swing=Math.sin(phase)*amplitude;
    hips.position.z=.91-.035*swing*swing;
    legs.forEach(({thigh,knee,foot},i)=>{
      const dir=i?1:-1;
      const bend=.65*Math.max(0,dir*Math.cos(phase))*amplitude;
      thigh.rotation.y=-dir*.36*swing-bend*.55;
      knee.rotation.y=bend;
      foot.rotation.y=-thigh.rotation.y-bend;
      arms[i].rotation.y=dir*.36*swing;
    });
  };
}

function manualTruckNode(body,shadow) {
  const white=material(0xf4f2e7),dark=material(0x25313a),metal=material(0x9da9b0,.4);
  const glass=material(0x214252,.2,.25),orange=material(0xfaa126),brush=material(0x265c66);
  const lamp=new THREE.MeshBasicMaterial({color:0xffefb3});
  const tail=new THREE.MeshBasicMaterial({color:0xf6482a});
  orange.emissive.setHex(0x682400);
  const wheels=[];
  contactShadow(body,shadow,8.7,3.7);
  box(body,dark,7.14,1.65,.40,0,0,.86);
  box(body,white,5.02,2.32,.16,-1.12,0,1.16);
  cabProfile(body,white,[[1.55,1.11],[3.53,1.11],[3.53,1.97],[3.34,2.92],[1.55,2.92]],1.085);
  box(body,glass,.06,2.06,.83,3.474,0,2.40).rotation.y=-.197;
  box(body,orange,2.08,2.24,.27,2.54,0,1.72);
  box(body,white,1.98,2.28,.11,2.49,0,2.99);
  box(body,dark,.19,2.37,.25,3.605,0,.94);
  for(const h of [1.2,1.33,1.46])box(body,dark,.05,1.35,.08,3.58,0,h);
  for(const side of [-1,1]) {
    box(body,glass,1.49,.036,.79,2.55,side*1.12,2.41);
    box(body,dark,.24,.04,.06,1.92,side*1.126,1.92);
    box(body,dark,.14,.12,.32,3.31,side*1.19,2.36);
    box(body,lamp,.065,.43,.15,3.594,side*.88,1.27);
    box(body,tail,.06,.45,.15,-3.65,side*.86,1.15);
    rod(body,orange,V(2.58,side*.76,3.05),V(2.58,side*.76,3.265),.12,12);
    for(const x of [-2.68,-1.43,2.57]){
      const spin=new THREE.Group();
      spin.position.set(x,side*.97,.51);body.add(spin);wheels.push(spin);
      mesh(spin,new THREE.CylinderGeometry(.51,.51,.38,24),dark);
      mesh(spin,new THREE.CylinderGeometry(.31,.31,.08,20),metal,0,side*.18,0);
      box(spin,dark,.29,.1,.14,0,side*.2,0);
    }
  }
  // Elliptic tank, safety stripes, pump guard and stowed cylindrical roller.
  const shell=rod(body,white,V(-3.1,0,1.99),V(1.07,0,1.99),1.06,28);
  shell.scale.z=.71;
  for(const x of [-2.73,.65])rod(body,metal,V(x,0,1.99),V(x+.075,0,1.99),1.08,28).scale.z=.71;
  for(const side of [-1,1])box(body,orange,4.13,.038,.22,-1,side*1.075,1.99);
  box(body,orange,.44,2.17,1.31,-3.36,0,1.93);
  for(let i=0;i<5;i++)box(body,dark,.04,1.73,.075,-3.584,0,1.53+i*.2);
  box(body,dark,.28,.47,1.78,1.27,0,2.12);
  box(body,metal,4.13,.25,.15,-.72,0,2.88);
  rod(body,brush,V(-3,0,3.12),V(.91,0,3.12),.18,18);
  for(let i=0;i<9;i++)rod(body,orange,V(-2.92+i*.45,0,3.12),V(-2.87+i*.45,0,3.12),.182,18);
  return distance=>{for(const wheel of wheels)wheel.rotation.y=distance/.51;};
}

function trafficView(scene,vehicle,shadow) {
  const root=new THREE.Group(),footprint=new THREE.Group();
  root.name='traffic';footprint.name='radar-guard';vehicle.add(footprint);scene.add(root);
  footprint.visible=false;
  const guard=new THREE.MeshBasicMaterial({color:0xf69326,transparent:true,opacity:.13,depthWrite:false});
  mesh(footprint,new THREE.PlaneGeometry(1,1),guard);
  const corners=[V(-.5,-.5,0),V(.5,-.5,0),V(.5,.5,0),V(-.5,.5,0)];
  const edge=new THREE.LineBasicMaterial({color:0xf69326});
  line(footprint,[...corners,corners[0]],edge);
  // Reuse actor assemblies up to the simultaneous high-water mark. Hidden
  // slots stay in the scene graph for disposal with the main scene.
  const slots={worker:[],manual:[]};
  function allocate(worker) {
    const node=new THREE.Group(),cue=new THREE.Group();
    root.add(node);node.add(cue);
    const highlight=new THREE.MeshBasicMaterial();
    if(worker)mesh(cue,new THREE.RingGeometry(.49,.56,32),highlight,0,0,.055);
    else for(const x of [-1,1])for(const y of [-1,1]){
      box(cue,highlight,.92,.077,.025,x*3.47,y*1.42,.067);
      box(cue,highlight,.077,.68,.025,x*3.89,y*1.12,.067);
    }
    const pin=mesh(cue,new THREE.OctahedronGeometry(.149),highlight,0,0,worker?2.18:3.75);
    pin.scale.z=1.45;
    return {node,cue,highlight,motion:worker?workerNode(node,shadow):manualTruckNode(node,shadow)};
  }
  return (cleaning,showFrustums)=>{
    const traffic=cleaning?.traffic,z=traffic?.zone;
    root.visible=!!traffic;
    footprint.visible=!!z && (showFrustums || !!traffic.detections?.length || !!traffic.hold);
    if(!traffic)return;
    for(const pool of Object.values(slots))for(const slot of pool)slot.node.visible=false;
    const count={worker:0,manual:0};
    for(const actor of traffic.actors??[]) {
      const kind=actor.kind,worker=kind==='worker';
      const slot=slots[kind][count[kind]++]??=allocate(worker);
      const {node,cue,highlight}=slot;
      node.name='traffic:'+actor.id;
      node.visible=true;
      node.position.set(actor.x,actor.y,actor.z??0);
      node.rotation.z=actor.yaw??0;
      const baseWidth=worker ? .6 : 2.5, baseHeight=worker?1.78:3.3;
      const width=(actor.width??baseWidth)/baseWidth;
      node.scale.set(worker?width:(actor.length??7.4)/7.4,width,(actor.height??baseHeight)/baseHeight);
      const dt=cleaning.elapsedS-slot.time;
      const speed=actor.speedMps??0;
      slot.distance=slot.id===actor.id && slot.pass===cleaning.pass && dt>=0?
        slot.distance+speed*dt:0;
      slot.id=actor.id;slot.pass=cleaning.pass;slot.time=cleaning.elapsedS;
      slot.motion(slot.distance,speed);
      const danger=traffic.hazardId===actor.id;
      cue.visible=danger||!!traffic.detections?.some(r=>r.id===actor.id);
      highlight.color.setHex(danger?0xff4137:0x00dbce);
    }
    if(!footprint.visible)return;
    // Local edges span [-rear, front] in X and [-right, left] in Y.
    const left=z.leftM??z.halfWidthM,right=z.rightM??z.halfWidthM;
    footprint.scale.set(z.frontM+z.rearM,left+right,1);
    footprint.position.set((z.frontM-z.rearM)/2,(left-right)/2,.054);
    guard.color.setHex(traffic.hold?0xff352a:0xf69326);edge.color.copy(guard.color);
  };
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
  const dark=new THREE.Color(0x2c3538), bright=new THREE.Color(0x657175), c=new THREE.Color();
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
export function workingArm(g) {
  const group=new THREE.Group();
  group.name='central-cleaning-arm';
  const v=p=>V(p.x,p.y,p.z);
  const base=v(g.base), p=v(g.shoulder), w=v(g.wrist);
  const a=v(g.brushA), b=v(g.brushB);
  const forward=w.clone().sub(p).normalize();
  const cross=V(-Math.sin(g.yaw),Math.cos(g.yaw),0);
  const top=forward.clone().cross(cross).normalize();
  const offset=(at,dir,d)=>at.clone().addScaledVector(dir,d);
  const ivory=material(0xe9e7dd,.22,.5), edge=material(0x858c8c,.40),
    frame=material(0x394042,.48), steel=material(0xbec6c9,.46,.3),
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

  // The adapter has a fixed horizontal offset between its deck mount and
  // shoulder. The mast carries a bearing directly under that solved shoulder.
  const standHeight=p.z-base.z;
  const bearing=V(p.x,p.y,base.z+.36*standHeight);
  section(group,ivory,offset(base,Z,.20),bearing,.42,.34,V(0,1,0));
  rod(group,frame,offset(bearing,Z,-.06),bearing,.30,32);
  const turret=new THREE.Group();
  turret.name='upper-slew-frame';turret.position.copy(bearing);group.add(turret);
  // The casing, service plate and fasteners all fit inside the ballast OBB.
  // Its own vehicle-frame pose is supplied by the shared kinematic model.
  let ballast=null;
  if(g.counterweight) {
    ballast=new THREE.Group();
    ballast.name='arm-counterweight';group.add(ballast);
    const {length,width,height}=g.counterweight.size;
    ballast.scale.set(length,width,height);
    ballast.userData.massKg=g.counterweight.massKg;
    const outline=new THREE.Shape();
    outline.moveTo(-.482,-.43);outline.lineTo(-.43,-.50);outline.lineTo(.46,-.50);
    outline.lineTo(.50,-.46);outline.lineTo(.50,.46);outline.lineTo(.46,.50);
    outline.lineTo(-.43,.50);outline.lineTo(-.482,.43);outline.closePath();
    const casting=mesh(ballast,new THREE.ExtrudeGeometry(outline,{depth:.95,bevelEnabled:false}),ivory,0,0,-.45);
    casting.name='counterweight-case';
    box(ballast,frame,.85,.91,.055,.01,0,-.4675).name='counterweight-base';
    box(ballast,edge,.013,.84,.74,-.487,0,.015);
    box(ballast,ivory,.007,.81,.71,-.496,0,.015);
    for(const y of [-.33,.33])for(const z of [-.25,.28])
      rod(ballast,steel,V(-.493,y,z),V(-.500,y,z),.018,6);
    for(const side of [-1,1])
      box(ballast,frame,.10,.012,.036,-.27,side*.494,.31);
  }
  const tx=V(1,0,0),ty=V(0,1,0),shoulder=V(0,0,p.z-bearing.z);
  const foot=V(-.09,0,.11);
  rod(turret,edge,V(0,0,0),V(0,0,.11),.29,32);
  for(const sign of [-1,1]) {
    const lower=offset(foot,ty,sign*.22), upper=offset(shoulder,ty,sign*.13);
    section(turret,ivory,lower,upper,.115,.29,tx);
    const rearLower=offset(lower,tx,-.13);
    section(turret,edge,rearLower,offset(upper,Z,-.25),.075,.105,tx);
    for(const f of [.25,.65]) {
      const t=lower.clone().lerp(upper,f);
      rod(turret,frame,t,offset(t,tx,-.10),.029,8);
    }
  }
  for(const t of [.35,.76]) {
    const ctr=foot.clone().lerp(shoulder,t);
    rod(turret,edge,offset(ctr,ty,-.21),offset(ctr,ty,.21),.041);
  }

  // Local +X runs along the shoulder/wrist pin axis. All telescoping hardware
  // follows the same fixed sleeve mouth as the registration model.
  const boom=new THREE.Group(), slider=new THREE.Group();
  group.add(boom); boom.add(slider);
  boom.position.copy(p);
  const closedLength=g.pinDistanceM-g.extensionM, sleeveLength=p.distanceTo(v(g.sleeveEnd));
  box(boom,ivory,sleeveLength,.35,.28,sleeveLength/2,0,0).name='boom-sleeve';
  box(boom,edge,sleeveLength,.26,.045,sleeveLength/2,0,-.15);
  if(g.strokeM>0) {
    const insertLength=closedLength-sleeveLength+g.strokeM+.10*closedLength;
    box(slider,steel,insertLength,.245,.194,-insertLength/2,0,0).name='sliding-boom';
    // The four guide plates leave the mouth of the box open around the insert.
    for(const sign of [-1,1]) {
      box(boom,frame,.16,.050,.31,sleeveLength-.075,sign*.174,0);
      box(boom,frame,.16,.315,.043,sleeveLength-.075,0,sign*.139);
      box(boom,edge,.013,.317,.032,sleeveLength+.009,0,sign*.120);
    }
    box(slider,edge,.12,.27,.215,-.13,0,0);
  }
  rod(slider,steel,V(0,-.19,0),V(0,.19,0),.095,16);
  rod(turret,steel,offset(shoulder,ty,-.235),offset(shoulder,ty,.235),.115,20).name='shoulder-pin';
  for(const sign of [-1,1]) {
    const bolt=offset(shoulder,ty,sign*.234);
    rod(turret,stripe,bolt,offset(bolt,ty,sign*.023),.056,9);
  }

  // The lift cylinder attaches to a fixed point on the OUTER sleeve.
  // Mount the cylinder clevis higher on the rotating yoke and pin the rod
  // to the inboard sleeve. This clears the tank while retaining leverage on
  // the fixed boom rather than loading the telescoping insert.
  const liftBase=V(.12,0,.36);
  for(const side of [-1,1])
    section(turret,edge,V(0,side*.12,.16),V(liftBase.x,side*.12,liftBase.z),.055,.10,ty).name='lift-base-clevis';
  const liftBarrel=mesh(turret,new THREE.CylinderGeometry(.090,.090,1,14),frame);
  const liftRod=mesh(turret,new THREE.CylinderGeometry(.047,.047,1,12),steel);
  liftBarrel.name='lift-barrel';liftRod.name='lift-piston';
  const cylinderY=V(0,1,0);
  rod(turret,edge,offset(liftBase,ty,-.14),offset(liftBase,ty,.14),.065,14).name='lift-base-pin';
  const liftPin=V(sleeveLength*.36,0,-.187);
  rod(boom,edge,liftPin.clone().add(V(0,-.14,0)),liftPin.clone().add(V(0,.14,0)),.065,14).name='lift-sleeve-pin';
  const updateCylinder=(node,start,end)=>{
    const direction=end.clone().sub(start);
    node.scale.y=direction.length();
    node.position.copy(start).lerp(end,.5);
    node.quaternion.setFromUnitVectors(cylinderY,direction.normalize());
  };

  // A fixed-length cable carrier folds back upon itself on the side of the boom.
  // Its bend travels half the wrist displacement, paying out chain at the moving end.
  const chainY=-.235, bendRadius=.105, fixedAnchor=sleeveLength*.82;
  const tipSetback=Math.min(.24,closedLength*.07);
  const homeBend=fixedAnchor-.14*sleeveLength-g.strokeM*.5;
  const chainLength=fixedAnchor+closedLength-tipSetback-2*homeBend+Math.PI*bendRadius;
  const count=Math.max(8,Math.ceil(chainLength/.075)), pitch=chainLength/count;
  const links=new THREE.InstancedMesh(new THREE.BoxGeometry(pitch*.92,.090,.064),chain,count);
  links.instanceMatrix.setUsage(THREE.DynamicDrawUsage); links.frustumCulled=false;
  boom.add(links);
  const linkPose=new THREE.Object3D();
  // Rotary unions end on their respective bearing and pin axes. The
  // fixed and rotating feeds stay joined as the boom slews and lifts.
  const union=V(0,0,.085),upperTap=offset(shoulder,ty,chainY);
  tube(group,hose,[offset(base,V(0,1,0),-.25),offset(base.clone().lerp(bearing,.48),V(0,1,0),-.23),
    offset(bearing,Z,-.15),bearing.clone().add(union)],.036).name='mast-feed';
  tube(turret,hose,[union,offset(foot,ty,-.25),offset(foot.clone().lerp(shoulder,.6),ty,-.27),upperTap],.036).name='upper-feed';
  tube(boom,hose,[V(0,chainY,0),V(.38,chainY,-.12),V(fixedAnchor,chainY,-bendRadius)],.03).name='sleeve-feed';
  tube(slider,hose,[V(-tipSetback,chainY,bendRadius),V(-.12,chainY,.12),V(0,-.19,0),V(0,0,0)],.031);
  const updateChain=(ext)=>{
    const bend=homeBend+ext/2, lowerRun=fixedAnchor-bend;
    for(let i=0;i<count;i++) {
      const t=(i+.5)*pitch;
      let x,z,angle;
      if(t<=lowerRun) {x=fixedAnchor-t; z=-bendRadius; angle=Math.PI;}
      else if(t<=lowerRun+Math.PI*bendRadius) {
        const arclength=(t-lowerRun)/bendRadius;
        x=bend-bendRadius*Math.sin(arclength); z=-bendRadius*Math.cos(arclength); angle=Math.PI-arclength;
      } else {x=bend+t-lowerRun-Math.PI*bendRadius; z=bendRadius; angle=0;}
      linkPose.position.set(x,chainY,z); linkPose.rotation.y=-angle; linkPose.updateMatrix();
      links.setMatrixAt(i,linkPose.matrix);
    }
    links.instanceMatrix.needsUpdate=true;
  };

  const head=new THREE.Group();
  head.name='cleaning-head'; group.add(head);
  const rollerAxis=v(g.axis), inward=v(g.inward), side=rollerAxis.clone().cross(inward);
  const initialHead=new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(rollerAxis,inward,side)).invert();
  const radius=g.brushRadius, backing=radius*1.14, rear=offset(v(g.brushMount),inward,backing);
  const endA=v(g.shellA), endB=v(g.shellB);
  const backA=offset(endA,inward,backing), backB=offset(endB,inward,backing);
  if(w.distanceTo(rear)>.02) rod(head,frame,w,rear,.085,12);
  section(head,steel,backA,backB,3.2*radius,.15*radius,side);
  // The narrow end-on profile and long folded-metal hood are visible in all four photos.
  for(const sign of [-1,1]) {
    const sideA=offset(offset(endA,side,sign*1.55*radius),inward,.55*radius);
    const sideB=offset(offset(endB,side,sign*1.55*radius),inward,.55*radius);
    section(head,steel,sideA,sideB,.10*radius,1.18*radius,side);
  }
  for(const [tip,inset] of [[endA,1],[endB,-1]]) {
    const plateCenter=offset(offset(tip,rollerAxis,inset*.10*radius),inward,.42*radius);
    section(head,edge,offset(plateCenter,rollerAxis,-.10*radius),offset(plateCenter,rollerAxis,.10*radius),
      3.17*radius,1.44*radius,side);
  }
  const railA=offset(offset(endA,side,1.93*radius),inward,-.13*radius);
  const railB=offset(offset(endB,side,1.93*radius),inward,-.13*radius);
  rod(head,steel,railA,railB,.070*radius,10);
  const nozzles=Math.max(3,Math.ceil(g.guardLength/.70));
  for(let i=0;i<nozzles;i++) {
    const t=(i+.5)/nozzles;
    const nozzle=railA.clone().lerp(railB,t);
    rod(head,edge,offset(nozzle,side,-.49*radius),nozzle,.11*radius,8);
    rod(head,stripe,nozzle,offset(nozzle,inward,-.16*radius),.12*radius,8);
  }
  const motorEnd=v(g.motorEnd);
  rod(head,frame,endB,motorEnd,.76*radius,16);
  for(const t of [.15,.27,.39,.51,.63,.75,.87]) {
    const rib=endB.clone().lerp(motorEnd,t);
    rod(head,edge,rib,offset(rib,rollerAxis,Math.min(radius*.08,(g.headLength-g.guardLength)*.05)),radius*.86,16);
  }
  tube(head,hose,[w,offset(w,top,.22).addScaledVector(cross,-.17),
    offset(rear,cross,-.11),rear],.028);
  bristleSurface(head,a,b,g.brushRadius);
  function setExtension(pose) {
    const newWrist=v(pose.wrist), axis=newWrist.clone().sub(p).normalize();
    // Use horizontal azimuth even at the vertical limit of a custom arm.
    const lateral=V(-Math.sin(pose.yaw),Math.cos(pose.yaw),0);
    turret.rotation.z=pose.yaw;
    if(ballast) {
      const {center,axes}=pose.counterweight;
      ballast.position.copy(v(center));
      ballast.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(...axes.map(v)));
    }
    boom.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(axis,lateral,axis.clone().cross(lateral)));
    slider.position.x=pose.pinDistanceM;
    const headAxis=v(pose.axis),headNormal=v(pose.inward);
    head.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(headAxis,headNormal,headAxis.clone().cross(headNormal))).multiply(initialHead);
    head.position.copy(newWrist).sub(w.clone().applyQuaternion(head.quaternion));
    // Solve in the upper frame; its lower pin is stationary in these coordinates.
    const liftEnd=liftPin.clone().applyQuaternion(boom.quaternion).add(p).sub(bearing).applyAxisAngle(Z,-pose.yaw);
    const lineLength=liftBase.distanceTo(liftEnd);
    const barrelLength=Math.min(Math.max(.1,(p.z-base.z)*.41),lineLength*.9);
    const rodStart=liftBase.clone().lerp(liftEnd,barrelLength/Math.max(lineLength,1e-8));
    updateCylinder(liftBarrel,liftBase,rodStart); updateCylinder(liftRod,rodStart,liftEnd);
    updateChain(pose.extensionM);
  }
  group.userData.setExtension=setExtension;
  setExtension(g);
  return group;
}

function sensorNode(sensor, frustumGroup) {
  const node = new THREE.Group();
  const center = V(sensor.x, sensor.y, sensor.z);
  const forward = V(Math.cos(sensor.pitch)*Math.cos(sensor.yaw),Math.cos(sensor.pitch)*Math.sin(sensor.yaw),Math.sin(sensor.pitch));
  const left = V(-Math.sin(sensor.yaw), Math.cos(sensor.yaw), 0);
  const up = forward.clone().cross(left);
  node.position.copy(center);
  node.name='sensor-'+sensor.id;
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

// Nominal aisle on dirt is a compacted surface. Tire tracks and surface colour
// follow the same synthetic height function used to sample the six wheel contacts.
function routeRibbon(scene,config) {
  const route=config.route, width=config.road?.width ?? 6;
  const paved=['asphalt','paved'].includes(config.road?.surface);
  const verts=[],colors=[];
  const strips=paved ? [-.5,.5] : [-.5,-.24,-.16,.16,.24,.5];
  const surface=['#b6a58a','#aa997c','#bbab8e','#aa997c','#b6a58a'].map(c=>new THREE.Color(c));
  const pavedColor=new THREE.Color(0x758181);
  for(let i=1;i<route.length;i++) {
    const a=route[i-1],b=route[i],dx=b.x-a.x,dy=b.y-a.y,length=Math.hypot(dx,dy);
    if(length<.01) continue;
    const count=Math.min(4096,Math.ceil(length/1.2));
    const point=(t,s)=>{
      const x=a.x+t*dx-s*width*dy/length, y=a.y+t*dy+s*width*dx/length;
      const level=groundHeight(config,x,y);
      return level===null ? null : [x,y,level+.013];
    };
    for(let n=0;n<count;n++) for(let k=0;k<strips.length-1;k++) {
      const lo=strips[k],hi=strips[k+1], from=n/count, to=(n+1)/count;
      const corners=[point(from,lo),point(to,lo),point(to,hi),point(from,hi)];
      if(corners.some(p=>p===null)) continue;
      const color=paved ? pavedColor : surface[k];
      for(const j of [0,1,2,0,2,3]) {
        verts.push(...corners[j]); colors.push(color.r,color.g,color.b);
      }
    }
  }
  const geo=new THREE.BufferGeometry();
  geo.setAttribute('position',new THREE.Float32BufferAttribute(verts,3));
  geo.setAttribute('color',new THREE.Float32BufferAttribute(colors,3));
  geo.computeVertexNormals();
  mesh(scene,geo,new THREE.MeshStandardMaterial({vertexColors:true,roughness:.99}));
}

function buildGround(scene,config,x0,y0) {
  const grid=config.terrain;
  if(grid?.kind==='height-grid') {
    // Sample the same bilinear patches at their corners, edge midpoints and centre.
    // A gap in the survey is also a gap in the rendered surface.
    const rows=grid.heights.length,cols=grid.heights[0].length;
    const verts=[],indices=[];
    const stride=2*cols-1;
    for(let j=0;j<2*rows-1;j++) for(let i=0;i<stride;i++) {
      const x=grid.originX+i*grid.spacingM/2,y=grid.originY+j*grid.spacingM/2;
      const z=groundHeight(config,x,y);
      verts.push(x,y,z??0);
      if(i===0 || j===0) continue;
      const bx=Math.floor((i-1)/2),by=Math.floor((j-1)/2);
      if([grid.heights[by][bx],grid.heights[by][bx+1],grid.heights[by+1][bx],grid.heights[by+1][bx+1]].includes(null))continue;
      const k=j*stride+i;
      indices.push(k-stride-1,k-stride,k,k-stride-1,k,k-1);
    }
    const geo=new THREE.BufferGeometry();
    geo.setAttribute('position',new THREE.Float32BufferAttribute(verts,3));
    geo.setIndex(indices); geo.computeVertexNormals();
    mesh(scene,geo,material(0xc2b396,0,1));
    routeRibbon(scene,config);
    return;
  }
  mesh(scene,new THREE.PlaneGeometry(4400,4400),material(0xb6a78f,0,1),x0,y0,-.65).renderOrder=-10;
  // Fixed vertex budget, independent of field size. Imported, unmeasured terrain is level.
  const size=config.terrain?.kind==='synthetic-dirt'?350:4400;
  const segments=size===350?240:1;
  const terrain=new THREE.PlaneGeometry(size,size,segments,segments);
  const positions=terrain.attributes.position;
  const colors=new Float32Array(positions.count*3);
  const base=new THREE.Color('#c2b396');
  for(let i=0;i<positions.count;i++) {
    const x=positions.getX(i)+x0,y=positions.getY(i)+y0;
    const variation=1+.025*(Math.sin(x*1.3+y*.8)+Math.cos(x*.7-y*1.4));
    positions.setZ(i,groundHeight(config,x,y)-.008);
    colors[i*3]=base.r*variation; colors[i*3+1]=base.g*variation; colors[i*3+2]=base.b*variation;
  }
  terrain.setAttribute('color',new THREE.BufferAttribute(colors,3));
  terrain.computeVertexNormals();
  mesh(scene,terrain,new THREE.MeshStandardMaterial({vertexColors:true,roughness:1}),x0,y0,0);
  routeRibbon(scene,config);
}

// These are orientation cues only. Neighbouring links have no effect on the
// selected vehicle route, the task list or the 50 m geometry window.
function fieldRoads(config) {
  const group=new THREE.Group();
  const layers=[[],[],[],[]],links=[];
  const onRouteEnd=p=>[config.route[0],config.route.at(-1)].some(q=>Math.hypot(p.x-q.x,p.y-q.y)<.02);
  for(const road of config.fieldContext.roads) {
    if(road.id===config.road.id)continue;
    // Show the complete adjoining DT links at the recorded width. The dotted
    // centreline identifies their planning status even where the roads meet.
    const adjoining=road.points.some(onRouteEnd) && Number.isFinite(road.widthM) && road.widthM>0;
    const points=layers[(road.kind==='main'?2:0)+(road.planned?1:0)];
    for(let i=1;i<road.points.length;i++) {
      const a=road.points[i-1],b=road.points[i];
      const za=groundHeight(config,a.x,a.y),zb=groundHeight(config,b.x,b.y);
      if(za==null||zb==null)continue;
      points.push(V(a.x,a.y,za+.032),V(b.x,b.y,zb+.032));
      const length=Math.hypot(b.x-a.x,b.y-a.y);
      if(!adjoining||length<.001)continue;
      const half=road.widthM/(2*length),dx=(a.y-b.y)*half,dy=(b.x-a.x)*half;
      const corners=[[a.x+dx,a.y+dy,za+.005],[a.x-dx,a.y-dy,za+.005],
        [b.x-dx,b.y-dy,zb+.005],[b.x+dx,b.y+dy,zb+.005]];
      for(const j of [0,1,2,0,2,3])links.push(...corners[j]);
    }
  }
  if(links.length) {
    const surface=new THREE.BufferGeometry();
    surface.setAttribute('position',new THREE.Float32BufferAttribute(links,3));
    const color=config.lighting?.period==='night'?0x42556a:0xb3a589;
    mesh(group,surface,new THREE.MeshBasicMaterial({color,transparent:true,opacity:.5,depthWrite:false}));
  }
  layers.forEach((points,i)=>{
    if(!points.length)return;
    const options={color:i>=2?0xa6602e:0x455e55,transparent:true,opacity:i>=2 ? .82 : .44};
    const mat=i%2?new THREE.LineDashedMaterial({...options,dashSize:1.6,gapSize:1.15}):new THREE.LineBasicMaterial(options);
    line(group,points,mat,true).computeLineDistances();
  });
  return group;
}

function mirrorNode(m, cache,footZ) {
  const group=new THREE.Group();
  group.position.set(m.x,m.y,0);
  const c=Math.cos(m.azimuth),s=Math.sin(m.azimuth),ct=Math.cos(m.tilt),st=Math.sin(m.tilt);
  const center=V(0,0,m.z);
  const panel=new THREE.Group();
  panel.position.copy(center);
  panel.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(V(-s,c,0),V(-c*ct,-s*ct,st),V(c*st,s*st,ct)));
  const w=m.width,h=m.height;
  group.add(panel);
  mesh(panel,cache.unitCube,cache.frame,0,0,-.075).scale.set(w+.055,h+.055,.10);
  const face=mesh(panel,cache.unitCube,cache.face,0,0,-.0125);
  face.scale.set(w,h,.025);
  const cols=Math.min(50,Math.max(1,m.cols??Math.round(w/1.5))), rows=Math.min(50,Math.max(1,m.rows??Math.round(h/1.5)));
  const joints=[];
  for(let i=1;i<cols;i++) joints.push(V(-w/2+i*w/cols,-h/2,.008),V(-w/2+i*w/cols,h/2,.008));
  for(let i=1;i<rows;i++) joints.push(V(-w/2,-h/2+i*h/rows,.008),V(w/2,-h/2+i*h/rows,.008));
  line(panel,joints,cache.joint,true);
  // End the pedestal behind the glass and meet the pivot with a short bracket.
  const standOff=(m.alignment || m.radialEstimate) ? .24 : 0;
  const poleHeight=Math.max(.04,m.z-footZ-standOff);
  const pole=mesh(group,cache.post,cache.frame,-c*standOff,-s*standOff,footZ+poleHeight*.5);
  if(standOff) {
    const pivot=V(-c*st*.16,-s*st*.16,m.z-ct*.16);
    rod(group,cache.frame,V(-c*standOff,-s*standOff,footZ+poleHeight),pivot,.085);
  }
  pole.scale.set(1,1,poleHeight);
  const footing=mesh(group,cache.unitCube,cache.foot,-c*standOff,-s*standOff,footZ+.09);
  footing.scale.set(.67,.67,.18);
  // The road-facing edge is blue. The braces sit on the back of the glass.
  if(m.alignment||m.radialEstimate) {
    const x=w*.48,y=h*.48;
    line(panel,[V(-x,-y,-.13),V(x,y,-.13),V(x,-y,-.13),V(-x,y,-.13)],cache.brace,true);
    if(!m.background)mesh(panel,cache.unitCube,cache.edge,0,h/2,.012).scale.set(w,.065,.045);
  }
  const washed=new THREE.Group();
  panel.add(washed);
  let arrow;
  if(m.alignment && !m.background) {
    arrow=new THREE.Group();
    arrow.rotation.z=m.azimuth;
    arrow.position.z=footZ+.065;
    mesh(arrow,cache.unitCube,cache.direction,1,0,0).scale.set(1.05,.085,.012);
    for(const sign of [-1,1]) {
      const tip=mesh(arrow,cache.unitCube,cache.direction,1.37,sign*.15,0);
      tip.scale.set(.51,.09,.014);tip.rotation.z=-sign*.65;
    }
    group.add(arrow);
  }
  group.userData={washed,face,width:w,height:h,arrow,panel,mirror:m};
  return group;
}

// Keep targets in the same rotating panel frame used by the receiver. Each
// admitted mirror adds at most one draw call, including its four brackets.
function fitCornerTargets({userData:data},settings,cache) {
  if(data.targets) {
    data.panel.remove(data.targets);
    data.targets.dispose();
    data.targets=null;
  }
  if(!settings)return;
  const points=markers(data.mirror,settings);
  if(!points.length)return;
  const radar=settings.model==='mmwave';
  const targets=radar
    ? new THREE.InstancedMesh(cache.disk,cache.reflector,4*points.length)
    : new THREE.InstancedMesh(cache.unitCube,cache.tape,points.length);
  targets.name=radar?'mmwave-corner-reflectors':'lidar-corner-tape';
  const matrix=new THREE.Matrix4(),scale=new THREE.Vector3(),color=new THREE.Color();
  let index=0;
  const part=tint=>{
    targets.setMatrixAt(index,matrix);
    if(tint!==undefined)targets.setColorAt(index,color.setHex(tint));
    index++;
  };
  for(const {x,y,z,width,height,depth} of points) {
    if(!radar) {
      matrix.makeScale(width,height,depth).setPosition(x,y,z);
      part();
      continue;
    }
    // Three perpendicular metal discs form eight open trihedral corners.
    const d=width;
    scale.set(d,.045*d,d);
    matrix.makeRotationZ(Math.PI/2).scale(scale).setPosition(x,y,z);
    part(0xc3f0ff);
    matrix.makeRotationX(Math.PI/4).scale(scale).setPosition(x,y,z);
    part(0xf8fbff);
    matrix.makeRotationX(-Math.PI/4).scale(scale).setPosition(x,y,z);
    part(0x79c3dd);
    const edge=Math.sign(x)*data.width/2;
    scale.set(.14*d,Math.abs(x-edge),.14*d);
    matrix.makeRotationZ(Math.PI/2).scale(scale).setPosition((x+edge)/2,y,z);
    part(0x3b5058);
  }
  data.panel.add(targets);
  data.targets=targets;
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
    const night=config.lighting?.period==='night';
    const sky=night?0x152641:0xd5e2e4;
    this.scene.background=new THREE.Color(sky);
    this.scene.fog=new THREE.FogExp2(sky,night ? .007 : .005);
    this.camera=new THREE.PerspectiveCamera(41,1,.12,3500);
    this.camera.up.copy(Z);
    this.renderer=new THREE.WebGLRenderer({antialias:true,alpha:false,powerPreference:'high-performance'});
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1,1.75));
    this.renderer.outputColorSpace=THREE.SRGBColorSpace;
    this.renderer.setClearColor(sky);
    const canvas=this.renderer.domElement;
    canvas.style.cssText='display:block;width:100%;height:100%;touch-action:none;cursor:grab;';
    canvas.setAttribute('aria-label','厂内三维场景，可拖动旋转、滚轮缩放，按住 Shift 拖动平移');
    container.append(canvas);
    // Numbers belong to the source work order. Only admitted meshes can
    // supply projected positions, and the annotation pool never enters WebGL.
    this.mirrorLabels=document.createElement('div');
    this.mirrorLabels.className='mirror-labels';
    this.mirrorLabels.setAttribute('aria-hidden','true');
    container.append(this.mirrorLabels);
    this.mirrorNumbers=new Map();
    this.lastInLane=new Map();
    const washed=new Set(config.mission?.washed),done=new Set(config.mission?.completedIds);
    config.mirrors.forEach((m,i)=>{
      const lane=m.workSection??config.road?.workSections?.findLast(s=>s.fromM<=m.stationM)?.id??config.road?.id??'作业镜道';
      const prior=this.mirrorNumbers.get(this.lastInLane.get(lane));
      this.mirrorNumbers.set(m.id,{number:i+1,lane,stationM:m.stationM,done:done.has(m.id)||washed.has(lane)});
      // Imported orders can be out of station order. Keep their numbering
      // but mark the last physical panel in each lane.
      if(!Number.isFinite(prior?.stationM) || m.stationM>=prior.stationM)this.lastInLane.set(lane,m.id);
    });
    const light=new THREE.DirectionalLight(night?0x9dc4ff:0xfff3d6,night ? .60 : 2.0);
    light.position.set(-30,-45,65);
    const skylight=night ? new THREE.HemisphereLight(0x92b6f2,0x536480,.72)
      : new THREE.HemisphereLight(0xeaf5ff,0x9daba5,2.05);
    skylight.position.set(0,0,1);
    const fill=new THREE.DirectionalLight(night?0xaacfff:0xd9edff,night ? .30 : 1.05);
    fill.position.set(25,12,24);
    this.scene.add(light,skylight,fill);
    this.route=config.route;
    this.pose={x:this.route[0].x,y:this.route[0].y,z:0,yaw:0};
    const shadow=shadowTexture();
    this.vehicle=chassis(config,shadow);
    this.scene.add(this.vehicle);
    this.syncTraffic=trafficView(this.scene,this.vehicle,shadow);
    this.armMode=null;
    this.setArmPose('stowed');
    this.frustums=new THREE.Group();
    this.vehicle.add(this.frustums);
    for (const sensor of config.sensors) {
      const coverage=new THREE.Group();
      this.frustums.add(coverage);
      this.vehicle.add(sensorNode(sensor,coverage));
    }

    const x0=this.pose.x,y0=this.pose.y;
    buildGround(this.scene,config,x0,y0);
    if(config.fieldContext) {
      this.contextLines=fieldRoads(config);
      this.scene.add(this.contextLines);
    }
    this.stationViews=buildServiceStations(this.scene,config,(x,y)=>groundHeight(config,x,y));
    this.swapStations=config.service?.swap?config.service.stations.filter(s=>s.kind==='battery'):[];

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
      tape:new THREE.MeshStandardMaterial({color:0xffcd35,roughness:.92,emissive:0x402300}),
      disk:new THREE.CylinderGeometry(.5,.5,1,16),reflector:material(0xffffff,.38,.3),
      washedFace:material(0x83c5d8,.52,.19),targetFace:material(0xafb4aa,.26,.44),swath:new THREE.PlaneGeometry(1,1),
      face:material(0x759caa,.20,.37),frame:material(0x66797a,.42),foot:material(0x9b9c91),
      edge:new THREE.MeshBasicMaterial({color:0x72e1ec}),direction:new THREE.MeshBasicMaterial({color:0x186f7e}),
      brace:new THREE.LineBasicMaterial({color:0x364d50}),
      joint:new THREE.LineBasicMaterial({color:night?0x6f8a9b:0xbacdd0}), post,unitCube:new THREE.BoxGeometry(1,1,1)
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

  setArmPose(mode,extensionM=0,aim=null) {
    const g=armPose(this.config.vehicle,mode,extensionM,aim);
    if(g && this.armMode===mode && this.arm) {
      if(this.armGeometry.deployment===g.deployment && this.armGeometry.extensionM===g.extensionM && this.armGeometry.axis.z===g.axis.z && this.armGeometry.headYaw===g.headYaw && this.armGeometry.brushCenter.z===g.brushCenter.z) return;
      this.arm.userData.setExtension(g);
    } else {
      if(this.arm) {this.vehicle.remove(this.arm);disposeTree(this.arm);}
      this.arm=g?workingArm(g):null;
      if(this.arm) this.vehicle.add(this.arm);
    }
    this.armMode=mode;
    this.armGeometry=g;
    if(this.presetMode==='vehicle' || this.presetMode==='side') this.preset(this.presetMode);
    else if(this.camera && this.target) this.scheduleRender();
  }

  resize() {
    const width=this.container.clientWidth, height=this.container.clientHeight;
    if(width<1 || height<1) return;
    this.renderer.setSize(width,height,false);
    this.camera.aspect=width/height;
    this.camera.updateProjectionMatrix();
    if(this.presetMode==='vehicle' || this.presetMode==='side') this.preset(this.presetMode);
    else if(['wash','traffic','swap'].includes(this.presetMode)) this.preset(this.presetMode);
    else if(this.presetMode==='service-station') this.focusServiceStation(this.focusedStation);
    else this.scheduleRender();
  }

  preset(mode) {
    const pose=this.pose;
    this.presetMode=mode; this.focusedStation=null; this.follow=true;
    this.target.set(pose.x,pose.y,(pose.z || 0)+.8);
    if((mode==='swap' || (this.swapFocus && (mode==='vehicle' || mode==='wash'))) && this.swapStations?.length) {
      const station=this.swapStations.find(s=>s.id===this.swapFocus?.stationId)??this.swapStations[0];
      const bay=station.bay, pack=this.config.vehicle.battery.packs[0];
      const visiting=this.swapFocus && !this.swapFocus.done && Math.hypot(pose.x-bay.x,pose.y-bay.y)<.45;
      const aspect=Math.max(.33,this.camera.aspect);
      // Sight down the open side between the end portals. Frame both transfer
      // units and the rails during the hand-off, then follow the forward exit.
      const dx=visiting?pack.x:this.swapFocus?(pose.x-bay.x)*Math.cos(bay.yaw)+(pose.y-bay.y)*Math.sin(bay.yaw):0;
      const dy=visiting?1.53:0;
      this.target.set(bay.x+dx*Math.cos(bay.yaw)-dy*Math.sin(bay.yaw),
        bay.y+dx*Math.sin(bay.yaw)+dy*Math.cos(bay.yaw),(bay.z??0)+(visiting?1.2:1.74));
      this.azimuth=bay.yaw+(visiting?1.20:.98);
      this.elevation=visiting ? .43 : .64;
      this.distance=visiting?Math.max(12.5,17/aspect):Math.max(19,21/aspect);
      if(this.swapFocus && aspect>1) {
        // Keep both forks visible beside the equipment inspector.
        const shift=visiting?1.55:2.45;
        this.target.x-=Math.sin(this.azimuth)*shift;
        this.target.y+=Math.cos(this.azimuth)*shift;
      }
    } else if(this.inletFocus && (mode==='wash' || mode==='vehicle')) {
      const port=waterInlet(this.config.vehicle), y=port.y+.28*port.alignmentTravelM;
      this.target.set(pose.x+port.x*Math.cos(pose.yaw)-y*Math.sin(pose.yaw),
        pose.y+port.x*Math.sin(pose.yaw)+y*Math.cos(pose.yaw),(pose.z??0)+(port.z+port.retractedHeightM)/2);
      this.azimuth=pose.yaw+2.62;this.elevation=.43;
      this.distance=Math.max(7.2,4.2/this.camera.aspect,4*(port.retractedHeightM-port.z));
    } else if(mode==='vehicle' || mode==='side') {
      const length=this.config.vehicle.length;
      const aspect=this.container.clientWidth/Math.max(1,this.container.clientHeight);
      const breadth=Math.max(length,this.config.vehicle.width+3);
      this.distance=Math.max(11.8,length*1.24,breadth*1.57/Math.max(.40,aspect));
      // From the left the socket, battery and three axles are visible. The
      // second angle also shows the rear equipment cabinet behind the tank.
      this.elevation=mode==='side' ? .13 : .22;
      this.azimuth=pose.yaw+(mode==='side' ? 1.93 : .78);
      this.target.z=(pose.z||0)+this.config.vehicle.height*.59;
      if(this.armGeometry && this.armMode!=='stowed') this.fitWorkingHead(mode,aspect);
    } else if(mode==='traffic') {
      // Look down the lane and leave space at the right for the radar card.
      // Aim from the local track, never a hidden actor's world coordinates.
      const track=this.trafficTrack;
      const forward=(track?.x??11)*.5;
      const span=Math.abs(forward)*2+this.config.vehicle.length;
      const aspect=this.camera.aspect;
      const across=(track?.y??0)*.5-Math.min(span*.095,3);
      this.target.set(pose.x+forward*Math.cos(pose.yaw)-across*Math.sin(pose.yaw),
        pose.y+forward*Math.sin(pose.yaw)+across*Math.cos(pose.yaw),(pose.z??0)+1.4);
      this.azimuth=pose.yaw+Math.PI+.17;
      this.elevation=.88;
      this.distance=Math.max(span*1.55,16/Math.max(.33,aspect));
    } else if(mode==='wash') {
      const section=this.config.road.workSections?.findLast(row=>row.fromM<=(this.workMeters??0));
      const side=section?.mirrorSide==='right'?-1:1;
      // View from across the aisle. Looking from the tool side would hide the
      // front under the backing frame just when the roller makes contact.
      this.azimuth=pose.yaw-side*2.23;
      this.elevation=.65;
      this.distance=Math.max(20,22/Math.max(.3,this.camera.aspect));
      // Centre the chassis and working side together. Keep a stable aim
      // through arm deployment and leave the bottom edge for playback.
      const forward=this.camera.aspect<.85 ? .25 : 1.1, across=side*1.6;
      this.target.set(pose.x+forward*Math.cos(pose.yaw)-across*Math.sin(pose.yaw),
        pose.y+forward*Math.sin(pose.yaw)+across*Math.cos(pose.yaw),(pose.z??0)+1.65);
    } else if(mode==='dock') {
      const port=this.config.vehicle.chargePort;
      const x=port?.x ?? .75, y=port?.y ?? this.config.vehicle.width/2;
      const portSide=Math.sign(y) || 1;
      this.target.x+=x*Math.cos(pose.yaw)-y*Math.sin(pose.yaw);
      this.target.y+=x*Math.sin(pose.yaw)+y*Math.cos(pose.yaw);
      this.target.z=(pose.z||0)+(port?.z ?? 1.04)+.28;
      this.azimuth=pose.yaw+portSide*.72;
      this.elevation=.25;
      this.distance=Math.max(6.1,this.config.vehicle.width*2.65);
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

  focusServiceStation(station) {
    if(!station?.bay)return;
    this.focusedStation=station;this.follow=false;this.presetMode='service-station';
    const bay=station.bay, dim=this.stationViews.get(station.id)?.group.userData.clearance??shelterEnvelope(this.config.vehicle,this.config.sensors);
    const isNest=station.kind==='battery', halfX=(isNest?dim.length+1:dim.vehicleLength+2)/2;
    const halfY=(isNest?dim.clearWidth+1:dim.vehicleWidth+4)/2, cs=Math.cos(bay.yaw),sn=Math.sin(bay.yaw);
    const extent=new THREE.Box3();
    for(const x of [-halfX,halfX])for(const y of [-halfY,halfY])for(const z of [0,dim.clearHeight+1])
      extent.expandByPoint(V(bay.x+x*cs-y*sn,bay.y+x*sn+y*cs,(bay.z??0)+z));
    // Keep the berth central even when both paths run for hundreds of metres.
    const roadHalf=(this.config.road?.width??6)/2;
    for(const [path,step] of [[station.access,-1],[station.exit,1]]) {
      if(!path?.length)continue;
      let remaining=station.exit?.length?10:14;
      for(let i=step===1?0:path.length-1;path[i+step] && remaining>0;i+=step) {
        const b=path[i],a=path[i+step],span=Math.hypot(a.x-b.x,a.y-b.y);
        if(!span)continue;
        const t=Math.min(1,remaining/span),x=b.x+(a.x-b.x)*t,y=b.y+(a.y-b.y)*t,z=(b.z??0)+((a.z??0)-(b.z??0))*t;
        extent.expandByPoint(V(x-roadHalf,y-roadHalf,z));extent.expandByPoint(V(x+roadHalf,y+roadHalf,z));
        remaining-=span*t;
      }
    }
    extent.getCenter(this.target);this.azimuth=bay.yaw+2.36;this.elevation=.62;
    const right=V(-Math.sin(this.azimuth),Math.cos(this.azimuth),0);
    const toward=V(Math.cos(this.azimuth)*Math.cos(this.elevation),Math.sin(this.azimuth)*Math.cos(this.elevation),Math.sin(this.elevation));
    const up=toward.clone().cross(right),tanV=Math.tan(this.camera.fov*Math.PI/360),tanH=tanV*Math.max(.1,this.camera.aspect);
    this.distance=1;
    for(const x of [extent.min.x,extent.max.x])for(const y of [extent.min.y,extent.max.y])for(const z of [extent.min.z,extent.max.z]) {
      const p=V(x,y,z).sub(this.target);
      this.distance=Math.max(this.distance,p.dot(toward)+1.12*Math.max(Math.abs(p.dot(right))/tanH,Math.abs(p.dot(up))/tanV));
    }
    this.updateCamera();
  }

  fitWorkingHead(mode,aspect) {
    const g=this.armGeometry, v=this.config.vehicle, pose=this.pose;
    const side=this.armMode.startsWith('right')?-1:1;
    const angle=(mode==='side'?1.93:.78)*side, elev=this.elevation;
    const extent=new THREE.Box3(V(-v.length/2,-v.transportWidth/2,0),V(v.length/2,v.transportWidth/2,v.height));
    for(const p of [g.shoulder,g.shellA,g.shellB,g.motorEnd]) {
      const center=V(p.x,p.y,p.z), r=g.guardRadius;
      extent.expandByPoint(center.clone().addScalar(r));
      extent.expandByPoint(center.clone().addScalar(-r));
    }
    const middle=extent.getCenter(V()), c=Math.cos(pose.yaw), s=Math.sin(pose.yaw);
    this.target.set(pose.x+c*middle.x-s*middle.y,pose.y+s*middle.x+c*middle.y,(pose.z||0)+middle.z);
    this.azimuth=pose.yaw+angle;
    const towardCamera=V(Math.cos(angle)*Math.cos(elev),Math.sin(angle)*Math.cos(elev),Math.sin(elev));
    const right=V(-Math.sin(angle),Math.cos(angle),0), up=towardCamera.clone().cross(right);
    const tanV=Math.tan(this.camera.fov*Math.PI/360), tanH=tanV*Math.max(.1,aspect);
    // Every corner must fit both dimensions after perspective projection, including the nearer end of the raised head.
    for(const x of [extent.min.x,extent.max.x]) for(const y of [extent.min.y,extent.max.y]) for(const z of [extent.min.z,extent.max.z]) {
      const corner=V(x,y,z).sub(middle);
      const size=Math.max(Math.abs(corner.dot(right))/tanH,Math.abs(corner.dot(up))/tanV);
      this.distance=Math.max(this.distance,corner.dot(towardCamera)+1.12*size);
    }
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
      this.presetMode=null;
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
      if(dx || dy) this.presetMode=null;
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

  setCornerModel(settings) {
    const next=settings?.model==='lidar'||settings?.model==='mmwave'?settings:null;
    if(this.cornerModel===next)return;
    this.cornerModel=next;
    for(const node of this.mirrors.values())fitCornerTargets(node,next,this.mirrorAssets);
    this.scheduleRender();
  }

  // Only the selected mirror's received paths are drawn. The display mask
  // never changes the observations used by the controller.
  syncCornerEcho(echo,mask) {
    if(!echo?.returns.length || !this.mirrors.has(echo.mirrorId)) {
      if(this.echoLines?.visible){this.echoLines.visible=false;this.scheduleRender();}
      return;
    }
    if(!this.echoLines) {
      // At most 12 tags per panel and one segment per tag/receiver pair.
      const geometry=new THREE.BufferGeometry(),capacity=12*this.config.sensors.length*2;
      for(const key of ['position','color'])geometry.setAttribute(key,
        new THREE.BufferAttribute(new Float32Array(capacity*3),3).setUsage(THREE.DynamicDrawUsage));
      this.echoLines=new THREE.LineSegments(geometry,new THREE.LineBasicMaterial({
        vertexColors:true,transparent:true,opacity:.88,depthWrite:false
      }));
      this.echoLines.frustumCulled=false;
      this.scene.add(this.echoLines);
    }
    const {geometry}=this.echoLines,{position,color}=geometry.attributes;
    let n=0;
    for(const ray of echo.returns) {
      if(!(mask & (1<<ray.sensorIndex)))continue;
      const tint=this.sensorColors[ray.sensorIndex];
      for(const p of [ray.origin,ray.point]) {
        position.setXYZ(n,p.x,p.y,p.z);
        color.setXYZ(n++,tint.r,tint.g,tint.b);
      }
    }
    this.echoLines.visible=n>0;
    geometry.setDrawRange(0,n);
    position.needsUpdate=color.needsUpdate=true;
    this.scheduleRender();
  }

  syncMirrors(items,cleaning) {
    const ids=new Set(items.map(m=>m.id));
    for(const [id,node] of this.mirrors) if(!ids.has(id)) {
      this.mirrorGroup.remove(node);
      disposeTree(node,this.sharedMirrorAssets);
      this.mirrors.delete(id);
    }
    for (const m of items) if(!this.mirrors.has(m.id)) {
      const node=mirrorNode(m,this.mirrorAssets,groundHeight(this.config,m.x,m.y)??0);
      fitCornerTargets(node,this.cornerModel,this.mirrorAssets);
      this.mirrors.set(m.id,node);
      this.mirrorGroup.add(node);
    }
    const visibleCounts=new Map();
    for(const strip of cleaning?.swaths??[]) {
      const data=this.mirrors.get(strip.mirrorId)?.userData;
      if(!data) continue;
      const i=visibleCounts.get(strip.mirrorId)??0;
      const piece=data.washed.children[i]??mesh(data.washed,this.mirrorAssets.swath,this.mirrorAssets.washedFace);
      piece.visible=true;
      piece.position.set(data.width*((strip.u1+strip.u0)/2-.5),data.height*((strip.v1+strip.v0)/2-.5),.004);
      piece.scale.set(data.width*(strip.u1-strip.u0),data.height*(strip.v1-strip.v0),1);
      visibleCounts.set(strip.mirrorId,i+1);
    }
    for(const [id,{userData:data}] of this.mirrors) {
      data.face.material=cleaning?.targetId===id ? this.mirrorAssets.targetFace : this.mirrorAssets.face;
      for(let i=visibleCounts.get(id)??0;i<data.washed.children.length;i++) data.washed.children[i].visible=false;
    }
  }

  syncVoxels(cells,options) {
    if(options.showCells===false) {
      if(this.voxels) this.voxels.visible=false;
      return;
    }
    const matrix=new THREE.Matrix4(), colors=this.sensorColors;
    const visibleSensors=options.sensorMask ?? ((1 << this.config.sensors.length)-1);
    const list=cells.filter(cell=>{
      const mask=cell.mask & visibleSensors;
      if(options.onlyOverlap) return Boolean((mask & (mask-1)) || (cell.mirrorCount && (mask || cell.armMask)));
      return Boolean(mask || cell.mirrorCount || cell.armMask);
    });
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
      const mask=c.mask & visibleSensors, many=Boolean(mask & (mask-1)), index=31-Math.clz32(mask);
      const color=c.mirrorCount && c.armMask ? this.armSurfaceColor
        : c.mirrorCount && mask ? this.surfaceColor
        : many ? this.overlapColor : colors[index] || this.emptyColor;
      this.voxels.setColorAt(i,color);
    }
    this.voxels.instanceMatrix.needsUpdate=true;
    this.voxels.instanceColor.needsUpdate=true;
    this.voxels.boundingSphere=null;
  }

  update(frame,options={}) {
    const next=frame.pose, previous=this.pose;
    if(options.follow!==false && this.follow!==false) {
      this.target.x+=next.x-previous.x;
      this.target.y+=next.y-previous.y;
      this.target.z+=(next.z||0)-(previous.z||0);
    }
    this.pose={...next};
    // Resets and replay boundaries do not generate road or wheel travel.
    if(this.hadTrial && (!options.cleaning || this.lastPass!==options.cleaning.pass)) {
      this.lastWheelPose=null;
      for(const {knuckle,spin} of this.vehicle.userData.wheelNodes) {
        knuckle.rotation.z=0;spin.rotation.y=0;
      }
    }
    this.lastPass=options.cleaning?.pass;
    this.hadTrial=!!options.cleaning;
    if(this.lastWheelPose && (next.x!==this.lastWheelPose.x || next.y!==this.lastWheelPose.y || next.yaw!==this.lastWheelPose.yaw)) {
      const motion=wheelTravel(this.config.vehicle,this.lastWheelPose,next);
      this.vehicle.userData.wheelNodes.forEach(({knuckle,spin},i)=>{
        knuckle.rotation.z=options.cleaning?.steering?.wheelRad[i]??motion[i].steer;
        spin.rotation.y=(spin.rotation.y+motion[i].deltaAngle)%TAU;
        knuckle.userData.driveShare=motion[i].driveShare;
      });
    }
    this.lastWheelPose={...next};
    this.vehicle.position.set(next.x,next.y,next.z||0);
    this.vehicle.rotation.set(next.roll??0,-(next.pitch??0),next.yaw,'ZYX');
    const service=options.cleaning?.service,wasSwapping=!!this.swapFocus;
    this.swapFocus=options.swap??service?.swap;
    this.vehicle.userData.syncPacks?.(this.swapFocus,service?.storage);
    for(const station of this.swapStations) {
      const swap=this.swapFocus?.stationId===station.id?this.swapFocus:null;
      this.stationViews.get(station.id).update({swap,storage:swap?.storage??service?.storage});
    }
    this.ring.position.set(next.x,next.y,next.z||0);
    this.ring.visible=options.showRadius!==false;
    this.frustums.visible=options.showFrustums!==false;
    this.syncTraffic(options.cleaning,this.frustums.visible);
    const enabled=options.sensorMask ?? ((1 << this.config.sensors.length)-1);
    this.frustums.children.forEach((coverage,i)=>{coverage.visible=Boolean(enabled & (1 << i));});
    this.mirrorGroup.visible=options.showMirrors!==false;
    this.mirrorLabels.hidden=!this.mirrorGroup.visible || options.showMirrorLabels===false;
    this.activeMirror=options.cleaning?.targetId;
    this.doneMirrors=new Set(options.cleaning?.completedIds);
    this.missedMirrors=new Set(options.cleaning?.missed?.map(row=>row.id));
    this.syncMirrors(frame.mirrors,options.cleaning);
    if(this.contextLines) {
      this.contextLines.visible=options.showRoads!==false;
      for(const {userData} of this.mirrors.values())if(userData.arrow)userData.arrow.visible=options.showFacing!==false;
    }
    this.syncVoxels(frame.cells,options);
    this.workMeters=options.cleaning?.meters;
    // Auto-frame the inlet during docking only in the follow cameras.
    // Manual orbit, overhead and station overview keep their chosen framing.
    const previousFocus=this.inletFocus;
    this.inletFocus=service?.kind==='water' && (service.phase==='align'||service.phase==='centering'||
      service.phase==='parking'||service.nozzleAlignment>0);
    const traffic=options.cleaning?.traffic;
    this.trafficTrack=traffic?.detections.find(t=>t.id===traffic.hazardId)??traffic?.detections[0];
    if(['traffic','wash','swap'].includes(this.presetMode) || this.presetMode==='vehicle' &&
      (this.swapFocus || wasSwapping || this.inletFocus!==previousFocus))this.preset(this.presetMode);
    else this.updateCamera();
  }

  drawMirrorLabels() {
    const layer=this.mirrorLabels;
    if(layer.hidden)return;
    const w=this.container.clientWidth,h=this.container.clientHeight;
    const candidates=[],placed=[];
    for(const [id,node] of this.mirrors) {
      const meta=this.mirrorNumbers.get(id),{mirror,panel}=node.userData;
      if(!meta || mirror.background)continue;
      const distance=Math.hypot(this.pose.x-mirror.x,this.pose.y-mirror.y);
      if(distance>50)continue;
      const p=V(0,mirror.height/2,0).applyMatrix4(panel.matrixWorld).project(this.camera);
      if(p.z< -1 || p.z>1)continue;
      const x=Math.round((p.x+1)*w/2),y=Math.round((1-p.y)*h/2)-7;
      const last=this.lastInLane.get(meta.lane)===id,number=String(meta.number).padStart(2,'0');
      const half=(last?53:39)+Math.max(0,number.length-2)*4;
      if(x<half || x>w-half || y<24 || y>h-7)continue;
      const passed=this.workMeters>meta.stationM+mirror.width/2;
      const state=meta.done || this.doneMirrors?.has(id)?'done':this.missedMirrors?.has(id)?'missed':
        id===this.activeMirror?'active':passed?'missed':'pending';
      const priority=state==='active'?0:last?1:state==='missed'?2:3;
      candidates.push({id,x,y,half,state,last,number,priority,distance});
    }
    candidates.sort((a,b)=>a.priority-b.priority || a.distance-b.distance);
    for(const row of candidates) {
      const {id,x,y,half,state,last,number}=row;
      if(placed.some(p=>Math.abs(x-p.x)<half+p.half && Math.abs(y-p.y)<32))continue;
      const label=layer.children[placed.length]??layer.appendChild(document.createElement('span'));
      const text=number+' · '+(state==='active'?'当前':state==='done'?'已洗':state==='missed'?'未洗':'待洗')+(last?' 末面':'');
      if(label.textContent!==text) {
        label.textContent=text;
        label.dataset.mirrorId=id;
        label.dataset.state=state;
        label.dataset.last=String(last);
      }
      label.style.left=x+'px';label.style.top=y+'px';
      placed.push(row);
      if(placed.length>=(w<700?3:5))break;
    }
    while(layer.childElementCount>placed.length)layer.lastElementChild.remove();
  }

  scheduleRender() {
    if(this.raf || this.disposed) return;
    this.raf=requestAnimationFrame(()=>{
      this.raf=0;
      if(!this.disposed) {
        this.renderer.render(this.scene,this.camera);
        this.drawMirrorLabels();
      }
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
    this.mirrorLabels.remove();
    this.mirrors.clear();
    this.syncTraffic=null;
    this.stationViews.clear(); this.focusedStation=null;
    this.scene.clear();
  }
}
