import * as THREE from './vendor/three.module.min.js';
import {stationSocket,shelterEnvelope} from './docking.mjs';
import {waterInlet} from './truck.mjs';
import {buildSwapStation} from './swap-view.mjs';
export {shelterEnvelope} from './docking.mjs';

const finish=(color,metalness=.25)=>new THREE.MeshStandardMaterial({color,metalness,roughness:.64});
const v=(x,y,z)=>new THREE.Vector3(x,y,z);
function mesh(parent,geometry,material,x=0,y=0,z=0) {
  const part=new THREE.Mesh(geometry,material); part.position.set(x,y,z); parent.add(part); return part;
}
function box(parent,mat,x,y,z,dx,dy,dz) {
  return mesh(parent,new THREE.BoxGeometry(dx,dy,dz),mat,x,y,z);
}
function cable(parent,material,points,radius) {
  return mesh(parent,new THREE.TubeGeometry(new THREE.CatmullRomCurve3(points.map(p=>v(...p))),22,radius,8,false),material);
}
function label(parent,text,x,y,z,size) {
  if(typeof document==='undefined') return;
  const canvas=document.createElement('canvas'); canvas.width=512;canvas.height=86;
  const ctx=canvas.getContext('2d'), font='bold 38px HelioCJK';
  const tex=new THREE.CanvasTexture(canvas);tex.colorSpace=THREE.SRGBColorSpace;
  const sprite=new THREE.Sprite(new THREE.SpriteMaterial({map:tex}));sprite.position.set(x,y,z);sprite.scale.set(size,size*86/512,1);parent.add(sprite);
  function draw() {
    ctx.fillStyle='#214a48';ctx.fillRect(0,0,512,86);
    ctx.font=font+', sans-serif';ctx.textAlign='center';ctx.textBaseline='middle';
    ctx.fillStyle='#f5f1dc';ctx.fillText(text,256,44,480);tex.needsUpdate=true;
  }
  draw();
  if(document.fonts && !document.fonts.check(font,text)) {
    document.fonts.load(font,text).then(()=>{if(sprite.parent)draw();},()=>{});
  }
}
function worldGroup(parent,pose) {
  const g=new THREE.Group();g.position.set(pose.x,pose.y,pose.z??0);g.rotation.z=pose.yaw;parent.add(g);return g;
}

function markings(floor,markings,clearLength,vehicleWidth) {
  for(const side of [-1,1]) {
    const y=side*(vehicleWidth/2+.26);
    box(floor,markings,0,y,.031,clearLength,.075,.016);
    for(const end of [-1,1])box(floor,markings,end*clearLength/2,y-side*.23,.031,.075,.48,.016);
  }
}
function shelter(floor,vehicle,sensors,title) {
  const dims=shelterEnvelope(vehicle,sensors);floor.userData.clearance=dims;
  const {length,clearWidth,doorWidth,clearHeight}=dims;
  const frame=finish(0x365354,.52),base=finish(0xaeb3a5,.02),paint=finish(0xe4b657),clad=finish(0xb8c9c2,.25);
  // Put the slab top on the parking plane so the wheel contact datum and docking socket stay consistent.
  box(floor,base,0,0,-.085,length+.8,clearWidth+.72,.17).name='floor';
  markings(floor,paint,Math.min(length-2,dims.vehicleLength+1.8),dims.vehicleWidth);
  for(const side of [-1,1]){
    const y=side*(clearWidth/2+.10);
    for(const x of [-length/2,0,length/2]) box(floor,frame,x,y,clearHeight/2,.2,.2,clearHeight);
    // Waist-height cladding leaves the plug, batteries and vehicle visible from outside.
    box(floor,clad,0,y,.47,length,.12,.90);
    box(floor,frame,0,y,clearHeight+.16,length+.28,.24,.32);
  }
  for(const end of [-1,1]){
    const x=end*length/2;
    for(const side of [-1,1]) {
      const y=side*(doorWidth/2+.09);
      box(floor,frame,x,y,clearHeight/2,.16,.18,clearHeight).name=end<0?'entry jamb':'exit jamb';
      for(let j=0;j<3;j++) box(floor,paint,x,y,.34+j*.40,.18,.195,.17);
    }
    box(floor,frame,x,0,clearHeight+.16,.20,clearWidth+.34,.32).name='door lintel';
    // Longitudinal chevrons identify entry and the forward exit for this parking orientation.
    for(const side of [-1,1]) {
      const stripe=box(floor,paint,x+end*.85,side*.21,.027,.70,.09,.018);stripe.rotation.z=-side*.61;
    }
  }
  const roof=finish(0xadc6c3,.17);roof.transparent=true;roof.opacity=.22;roof.depthWrite=false;
  box(floor,roof,0,0,clearHeight+.36,length+.64,clearWidth+.74,.08).name='roof';
  label(floor,title,0,-clearWidth/2,clearHeight+.69,3.8);
  return dims;
}
function disposeGroup(group) {
  group.removeFromParent(); const assets=new Set();
  group.traverse(node=>{if(node.geometry)assets.add(node.geometry);if(node.material) {assets.add(node.material);if(node.material.map)assets.add(node.material.map);}});
  for(const item of assets)item.dispose();
}

export class DockView {
  constructor(scene,station,sensors=[]) {
    this.group=worldGroup(scene,station.bay);this.group.name='车巢 · '+(station.label??'人工接电');
    const vehicle=station.vehicle??{length:station.length,width:station.width,height:3.45};
    shelter(this.group,vehicle,sensors,station.label??'维护车巢');
    // The charger pedestal stands outside the travelling envelope. Its hand lead terminates at the measured socket.
    const {bay,port}=station, c=Math.cos(bay.yaw),s=Math.sin(bay.yaw),dx=port.x-bay.x,dy=port.y-bay.y;
    this.head=worldGroup(this.group,{x:c*dx+s*dy,y:-s*dx+c*dy,z:port.z-(bay.z??0),yaw:port.yaw-bay.yaw});
    const housing=finish(0xc9d5ca),dark=finish(0x304549),rubber=finish(0x202b2e),orange=finish(0xd88d47);
    const setback=1.48, floorZ=-this.head.position.z;
    box(this.head,dark,-setback,0,floorZ+.07,.88,.77,.14);
    box(this.head,housing,-setback,0,floorZ+.96,.56,.70,1.70);
    box(this.head,dark,-setback+.29,0,floorZ+1.34,.05,.50,.49);
    this.lamp=finish(0xd39b4f);
    box(this.head,this.lamp,-setback+.32,0,floorZ+1.48,.025,.34,.065);
    this.stowed=new THREE.Group();this.connected=new THREE.Group();this.head.add(this.stowed,this.connected);
    const feed=[-setback+.28,.21,floorZ+1.15], low=floorZ+.42;
    cable(this.stowed,rubber,[feed,[-setback+.40,.24,low],[-setback+.46,-.12,low+.03],[-setback+.37,-.18,floorZ+1.03]],.037);
    box(this.stowed,orange,-setback+.37,-.18,floorZ+1.12,.12,.12,.24);
    cable(this.connected,rubber,[feed,[-setback+.52,.24,low],[-.57,-.05,low+.04],[-.19,0,-.055]],.037);
    box(this.connected,orange,-.10,0,0,.20,.13,.15);
    this.reset();
  }
  reset(){this.update({plugged:false,powerKW:0,phase:'idle'});}
  update(state){
    this.stowed.visible=!state.plugged;this.connected.visible=!!state.plugged;
    const color=state.powerKW>0?0x52bd89:state.phase==='fault'?0xcf634f:0xdeae5b;
    this.lamp.color.setHex(color);this.lamp.emissive.setHex(color);this.lamp.emissiveIntensity=.34;
  }
  dispose(){if(this.disposed)return;this.disposed=true;disposeGroup(this.group);this.group.clear();}
}

function waterPoint(parent,station,vehicle,sensors) {
  const group=worldGroup(parent,station.bay);group.name='补水位 · '+station.label;
  const size=shelterEnvelope(vehicle,sensors), y=size.vehicleWidth/2+1.40;
  const base=finish(0xadb5a6),teal=finish(0x397980,.42),grey=finish(0x546965),paint=finish(0xe1b962),hose=finish(0x334d52);
  box(group,base,0,0,-.059,size.vehicleLength+2,size.vehicleWidth+4,.12);
  markings(group,paint,size.vehicleLength+1,size.vehicleWidth);
  box(group,grey,-.65,y,.17,2.65,1.05,.34);
  const tank=mesh(group,new THREE.CylinderGeometry(.84,.84,2.45,24),teal,-.75,y,1.20);tank.rotation.z=Math.PI/2;
  box(group,grey,.95,y,.76,.66,.78,1.52);
  cable(group,hose,[[.98,y-.38,1.10],[1.10,y-.49,.39],[1.38,y-.48,.37],[1.34,y-.40,1.15]],.054);
  label(group,station.label,0,y,2.45,3.2);
  // The gantry is cantilevered from the pump cabinet so it does not add
  // any ground obstacles outside the footprint used by the route planner.
  const port=waterInlet(vehicle);
  const {x,retractedHeightM:parkZ,alignmentTravelM:travel,insertionM, radiusM:r}=port;
  const stroke=parkZ-port.z+insertionM, stages=3, overlap=.13;
  const sleeveLength=stroke/stages+overlap, railZ=parkZ+sleeveLength+2.3*insertionM+.20;
  group.userData.clearance={...size,clearHeight:railZ+.24};
  const steel=finish(0xced8d7,.7),lamp=finish(0xd49b43);
  const postX=.95;
  box(group,grey,postX,y,(railZ+1.52)/2,.23,.23,railZ-1.52);
  box(group,grey,(postX+x)/2,y,railZ,Math.abs(postX-x)+.28,.26,.26);
  const startY=Math.max(y,port.y+travel);
  box(group,teal,x,(startY+port.y)/2,railZ,.25,startY-port.y+.56,.26).name='water-gantry';
  for(const end of [port.y-.25,startY+.25])box(group,paint,x,end,railZ,.29,.06,.34);
  cable(group,teal,[[postX+.16,y,1.52],[postX+.16,y,railZ-.18],[postX,y,railZ+.18],
    [x+.2,y,railZ+.18],[x,y,railZ]],.055);
  const carriage=new THREE.Group();
  carriage.name='water-carriage';group.add(carriage);
  box(carriage,grey,0,0,railZ-.15,.44,.38,.17);
  box(carriage,paint,0,0,railZ-.24,.37,.31,.065);
  function pipe(parent,mat,radius,height,baseZ) {
    const node=mesh(parent,new THREE.CylinderGeometry(radius,radius,height,24,1,true),mat,0,0,baseZ+height/2);
    node.rotation.x=Math.PI/2;return node;
  }
  const sleeves=[];
  for(let i=0;i<=stages;i++) {
    const sleeve=new THREE.Group();sleeve.name='water-sleeve-'+i;carriage.add(sleeve);
    const radius=r*(.97-.14*i);
    pipe(sleeve,i===0?teal:steel,radius,sleeveLength,0);
    pipe(sleeve,grey,radius+.008,.04,0);
    sleeves.push(sleeve);
  }
  const nozzle=new THREE.Group();nozzle.name='water-nozzle-tip';carriage.add(nozzle);
  pipe(nozzle,steel,port.nozzleRadiusM,1.72*insertionM,0);
  pipe(nozzle,grey,r*.85,.22*insertionM,1.35*insertionM);
  pipe(nozzle,lamp,r*.78,.60*insertionM,1.57*insertionM);
  function update({nozzleAlignment=0,nozzleProgress=0,filling=false,phase}) {
    carriage.position.set(x,port.y+travel*(1-nozzleAlignment),0);
    const drop=stroke*nozzleProgress;
    for(const [i,sleeve] of sleeves.entries()) {
      sleeve.position.z=parkZ+2.3*insertionM-i*(drop+.18*insertionM)/stages;
    }
    nozzle.position.z=parkZ-drop;
    const color=filling?0x1deaff:phase==='blocked'?0xdf5440:0xd49b43;
    lamp.color.setHex(color);lamp.emissive.setHex(color);lamp.emissiveIntensity=filling ? .94 : .22;
  }
  const reset=()=>update({});
  reset();
  return {group,update,reset};
}

function accessRoad(parent,p,name,width,ground) {
  if(!p || p.length<2)return;
  const mat=finish(0xb3b09c,.02);
  // Join the outside corners of adjacent segments, avoiding overlapping coplanar rectangles around bends.
  const vertices=[],indices=[];
  for(let i=0;i<p.length;i++){
    const a=p[Math.max(0,i-1)], b=p[i], c=p[Math.min(i+1,p.length-1)];
    const prev=v(b.x-a.x,b.y-a.y,0).normalize(), next=v(c.x-b.x,c.y-b.y,0).normalize();
    if(i===0)prev.copy(next);if(i===p.length-1)next.copy(prev);
    const lateral=v(-prev.y-next.y,prev.x+next.x,0).normalize();
    const half=width/(2*Math.max(.5,lateral.dot(v(-prev.y,prev.x,0))));
    for(const sign of [-1,1]) {
      const x=b.x+sign*half*lateral.x,y=b.y+sign*half*lateral.y;
      vertices.push(x,y,(ground?.(x,y)??b.z??0)+.018);
    }
    if(i) {const n=2*i;indices.push(n-2,n,n-1,n-1,n,n+1);}
  }
  const geom=new THREE.BufferGeometry();geom.setAttribute('position',new THREE.Float32BufferAttribute(vertices,3));geom.setIndex(indices);geom.computeVertexNormals();
  mesh(parent,geom,mat).name=name;
}

export function buildServiceStations(scene,config,ground) {
  const views=new Map();
  for(const station of config.service?.stations??[]) {
    const width=config.road?.width??6;
    accessRoad(scene,station.access,'接入道路 · '+station.label,width,ground);
    accessRoad(scene,station.exit,'出站道路 · '+station.label,width,ground);
    if(station.kind==='water')views.set(station.id,waterPoint(scene,station,config.vehicle,config.sensors));
    else if(station.kind==='battery' && config.service.swap) {
      const group=worldGroup(scene,station.bay);
      group.name='换电站 · '+station.label;
      const view=buildSwapStation(group,config,label);
      views.set(station.id,{...view,dispose:()=>{disposeGroup(group);group.clear();}});
    }
    else if(station.kind==='battery' && config.vehicle.chargePort) {
      const port=stationSocket(config.vehicle,station.bay,config.docking);
      views.set(station.id,new DockView(scene,{...station,port,vehicle:config.vehicle},config.sensors));
    }
  }
  return views;
}
