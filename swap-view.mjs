import * as THREE from './vendor/three.module.min.js';
import {SwapCycle} from './swap.mjs';
import {shelterEnvelope} from './docking.mjs';

// Each vehicle or station owns its geometry. All dimensions in metres, station
// coordinates use the same forward, left, up frame as the parked truck.
const paint=color=>new THREE.MeshStandardMaterial({color,roughness:.62,metalness:.32});
const lamp=color=>new THREE.MeshBasicMaterial({color});
const sideName=side=>side>0?'left':'right';
function group(parent,name,x=0,y=0,z=0) {
  const g=new THREE.Group();
  g.name=name;g.position.set(x,y,z);parent.add(g);return g;
}
function parts() {
  const cube=new THREE.BoxGeometry(),drum=new THREE.CylinderGeometry(1,1,1,14);
  function part(parent,geometry,mat,x,y,z) {
    const node=new THREE.Mesh(geometry,mat);node.position.set(x,y,z);parent.add(node);return node;
  }
  function box(parent,mat,x,y,z,length,width,height) {
    const node=part(parent,cube,mat,x,y,z);node.scale.set(length,width,height);return node;
  }
  function roller(parent,mat,x,y,z,r,length,axis='x') {
    const node=part(parent,drum,mat,x,y,z);
    node.scale.set(r,length,r);
    if(axis==='x')node.rotation.z=Math.PI/2;
    if(axis==='z')node.rotation.x=Math.PI/2;
    return node;
  }
  return {box,roller,dark:paint(0x1d2c37),metal:paint(0x9daeb4),white:paint(0xe6efed),
    frame:paint(0x36515a),amber:paint(0xf59a25),blue:paint(0x0586ac)};
}

// The group origin is the centre of the pack. Identical shells are used on the
// vehicle and the moving forks so support changes preserve the contact datum.
function cartridge(parent,kit,p,name) {
  const {box,dark,frame,metal}=kit, {length:l,width:w,height:h}=p;
  const pack=group(parent,name),band=lamp(0xffaa31);
  box(pack,frame,0,0,0,l-.012,w-.016,h);
  for(const side of [-1,1]) {
    for(const s of [-1,1])box(pack,metal,s*l*.356,side*(w/2-.004),0,.055,.008,h*.98);
    box(pack,dark,0,side*(w/2-.004),0,l*.55,.008,h*.66);
    box(pack,band,0,side*w/2,h*.17,l*.48,.006,h*.12);
    for(const s of [-1,1])box(pack,metal,s*l*.18,side*w/2,-h*.11,l*.1,.01,h*.06);
    box(pack,dark,side*(l/2-.006),0,0,.012,w,h*.96);
  }
  box(pack,band,0,0,h/2,l*.56,w*.37,.004);
  return {pack,show(load) {
    pack.visible=!!load;
    band.color.setHex(load==='new'?0x12edab:0xffad34);
  }};
}

export function mountSwapPacks(vehicleNode,vehicle) {
  const kit=parts(),{box,roller,frame,metal,amber}=kit;
  const packs=[],latches=[],indicator=lamp(0x4ee9a4);
  for(const [i,p] of vehicle.battery.packs.entries()) {
    const side=Math.sign(p.y),bottom=p.z-p.height/2;
    const cradle=group(vehicleNode,'swap-rails-'+sideName(side),p.x,p.y,bottom);
    const battery=cartridge(vehicleNode,kit,p,'traction-battery-'+i);
    battery.pack.position.set(p.x,p.y,p.z);packs.push(battery);
    // End guides flank the entire vertical and lateral swept volume. A shelf
    // below the pack would block the 150 mm drop before withdrawal.
    for(const sign of [-1,1]) {
      const x=sign*(p.length/2+.091);
      box(cradle,frame,x,-side*.034,.20,.086,p.width+.12,.19);
      for(const s of [-1,0,1])roller(cradle,metal,x-sign*.062,s*p.width*.34,.20,.024,.164,'z');
      box(cradle,metal,x,side*(p.width/2+.031),.2,.102,.045,.184);
      const latch=group(cradle,'swap-latch',x,side*(p.width/2+.076),.2);
      box(latch,amber,0,0,.094,.081,.036,.205);
      box(latch,indicator,0,side*.021,.144,.06,.013,.06);
      latches.push({latch,sign});
    }
  }
  function sync(swap,storage) {
    const load=swap?swap.onVehicle:storage?.swaps?'new':'old';
    for(const battery of packs)battery.show(load);
    const progress=swap?.fastener??(swap?.locked===false?0:1);
    for(const {latch,sign} of latches)latch.rotation.y=-sign*progress*Math.PI/2;
    indicator.color.setHex(swap?.fault?0xff3a31:progress>=.999?0x4ee9a4:0xff9721);
  }
  sync();
  return sync;
}

function forklift(floor,kit,p,home,label) {
  const {box,roller,dark,metal,white}=kit;
  const {side,railY,id}=home,code=id+'-'+sideName(side);
  const color=id==='A'?kit.amber:kit.blue;
  const machine=group(floor,'swap-robot-'+code);
  const base=group(machine,'base',0,railY+side*.46,0);
  const separation=p.length*.256;
  box(base,dark,0,-side*.14,.18,p.length*.78,.71,.20);
  box(base,color,0,-side*.14,.304,p.length*.80,.747,.105);
  box(base,color,0,side*.05,.58,p.length*.46,.22,.46);
  box(base,dark,0,side*.05,.817,p.length*.39,.19,.045);
  box(base,white,0,side*.17,.63,p.length*.32,.04,.061);
  const status=lamp(0x63fbe6);
  for(const sign of [-1,1]) {
    const x=sign*separation;
    for(const rail of [-.36,.08])roller(base,dark,x,side*rail,.139,.113,.146,'y');
    box(base,dark,x,0,.76,.117,.12,.93);
    box(base,metal,x,-side*.067,.76,.055,.023,.927);
    box(base,status,x,0,1.25,.122,.13,.053);
  }
  box(base,color,0,0,1.153,separation*2,.11,.118);
  label(base,id+(id==='A'?' · 卸电':' · 装电'),0,0,1.48,1.49);
  const carriage=group(base,'lift');
  box(carriage,metal,0,-side*.094,-.059,separation*2+.23,.075,.117);
  const support=group(machine,'swap-fork-'+code);
  const slides=[];
  for(const sign of [-1,1]) {
    const x=sign*separation;
    // The top face of each tine coincides with the solver's support plane.
    box(support,metal,x,0,-.034,.127,p.width-.036,.068);
    box(support,color,x,-side*(p.width/2-.046),-.037,.13,.052,.067);
    const shaft=box(support,dark,x,0,-.092,.145,1,.061);
    slides.push(shaft);
  }
  const cargo=cartridge(support,kit,p,'swap-load-'+code);
  cargo.pack.position.z=p.height/2;
  return r=>{
    machine.visible=!!r;
    if(!r)return;
    machine.position.x=r.x;
    carriage.position.z=r.z;
    support.position.set(0,r.y,r.z);
    support.rotation.z=r.yawRad??0;
    const length=Math.abs(r.y-base.position.y)-.1;
    for(const shaft of slides) {
      shaft.position.y=side*length/2;
      shaft.scale.y=length;
    }
    cargo.show(r.load);
    status.color.setHex(r.load==='new'?0x2af899:r.load==='old'?0xffb12e:0xb6ebff);
  };
}

function energyCabinet(floor,kit,x,y,label) {
  const {box,dark,white,metal,frame}=kit;
  const rack=group(floor,'storage-'+sideName(y),x,y,0);
  box(rack,frame,0,0,.10,2.07,.94,.20);
  box(rack,white,0,0,1.24,1.99,.87,2.12);
  box(rack,frame,0,0,2.30,2.025,.91,.085);
  const led=lamp(0x4eedb4), level=[];
  for(const face of [-1,1]) {
    box(rack,dark,.32,face*.44,1.27,1.13,.028,1.73);
    for(let i=0;i<5;i++) {
      box(rack,metal,.32,face*.459,.608+i*.33,1.03,.04,.258);
      box(rack,led,.71,face*.485,.606+i*.33,.103,.012,.044);
    }
    box(rack,dark,-.603,face*.445,1.59,.437,.031,.54);
    level.push(box(rack,led,-.603,face*.468,1.68,.316,.012,.14));
    for(let i=0;i<5;i++)box(rack,frame,-.603,face*.45,.50+i*.09,.4,.044,.036);
  }
  label(rack,'储能柜',0,0,2.62,2);
  return storage=>{
    led.color.setHex(storage?.readySets===0?0xffb839:0x4eedb4);
    const fraction=storage?.capacityKWh?storage.storedKWh/storage.capacityKWh:1;
    for(const bar of level) {
      bar.scale.x=.316*fraction;
      bar.position.x=-.761+bar.scale.x/2;
    }
  };
}

export function buildSwapStation(floor,config,label) {
  const v=config.vehicle;
  const dim=shelterEnvelope(v,config.sensors);
  const initial=new SwapCycle(v).snapshot();
  const stock=config.service.swap.storage;
  const standby=stock?.initialKWh && {
    storedKWh:stock.initialKWh.reduce((sum,n)=>sum+n,0),capacityKWh:stock.capacityKWh,
    readySets:stock.initialKWh.filter(n=>n===v.battery.capacityKWh).length
  };
  const kit=parts(),{box,amber,white,frame,metal}=kit;
  const length=dim.length, width=Math.max(8.2,dim.clearWidth+.4);
  const span=length/2-.24, sideRail=width/2-.105;
  floor.userData.clearance={...dim,clearWidth:width-.4};
  box(floor,paint(0x9aaba7),0,0,-.08,length,width,.16).name='floor';
  // Keep the central working window open on both sides of the truck. The
  // longitudinal AGV tracks lie beyond the vehicle's full transport width.
  const indicators=lamp(0x65fcc2),cabinets=[];
  const wheelEdge=Math.max(...v.wheels.map(w=>Math.abs(w.y)+w.width/2));
  for(const side of [-1,1]) {
    const y=side*(wheelEdge+.25);
    box(floor,amber,0,y,.034,length-.48,.075,.018);
    for(const axle of new Set(v.wheels.map(w=>w.x))) {
      box(floor,frame,axle,y,.058,.92,.104,.073).name='wheel-guide';
      box(floor,amber,axle,y,.1,.57,.106,.018);
      box(floor,white,axle,y-side*.224,.041,.065,.33,.018);
    }
    const robot=initial.robots.find(r=>r.side===side);
    if(robot) {
      const railY=robot.railY;
      box(floor,frame,0,railY+side*.32,.016,length-1.95,.85,.027);
      for(const d of [.10,.54])box(floor,metal,0,railY+side*d,.041,length-2,.076,.044);
    }
    cabinets.push(energyCabinet(floor,kit,-span+1.56,side*(width/2-.49),label));
    for(const edge of [-1,1]) {
      const x=edge*span;
      box(floor,frame,x,side*sideRail,dim.clearHeight/2,.19,.19,dim.clearHeight);
      for(let i=0;i<3;i++)box(floor,amber,x,side*sideRail,.4+i*.33,.196,.196,.154);
      box(floor,indicators,x,side*(sideRail-.105),2.54,.187,.039,.91);
      box(floor,white,x,side*.163,.039,.53,.066,.017).rotation.z=-side*.58;
    }
    box(floor,frame,side*span,0,dim.clearHeight,.21,width,.225);
    box(floor,indicators,side*span,0,dim.clearHeight-.123,.125,2.4,.026);
    box(floor,frame,0,side*sideRail,dim.clearHeight,2*span,.141,.23);
  }
  label(floor,'双侧换电',-span,0,dim.clearHeight+.46,3.62);
  const machines=initial.robots.map(home=>({
    home,move:forklift(floor,kit,v.battery.packs[home.packIndex],home,label)
  }));
  function update({swap,storage=swap?.storage}={}) {
    const robots=swap?.robots??initial.robots;
    storage??=standby;
    for(const {home,move} of machines) {
      const r=robots.find(a=>a.side===home.side && a.id===home.id);
      move(storage?.readySets===0 && r?.load==='new'?{...r,load:null}:r);
    }
    for(const setStatus of cabinets)setStatus(storage);
    indicators.color.setHex(swap?.fault?0xf14539:swap&&!swap.done?0xffb430:0x65fcc2);
  }
  const reset=()=>update();
  reset();
  return {group:floor,update,reset};
}
