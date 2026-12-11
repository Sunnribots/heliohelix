import * as THREE from './vendor/three.module.min.js';

function finish(color,metalness=.25) {
  return new THREE.MeshStandardMaterial({color,metalness,roughness:.55});
}
function box(parent,mat,x,y,z,dx,dy,dz) {
  const part=new THREE.Mesh(new THREE.BoxGeometry(dx,dy,dz),mat);
  part.position.set(x,y,z); parent.add(part); return part;
}
function shaft(parent,mat,x,z,radius,length) {
  const part=new THREE.Mesh(new THREE.CylinderGeometry(radius,radius,length,20),mat);
  part.rotation.z=Math.PI/2; part.position.set(x,0,z); parent.add(part); return part;
}

export class DockView {
  constructor(scene,station) {
    this.group=new THREE.Group(); this.group.name='维护舱充电位'; scene.add(this.group);
    const {bay,port,strokeM}=station;
    const markings=finish(0xd1b264,0), steel=finish(0x415354,.5), shell=finish(0xd0d7c9), dark=finish(0x344249), copper=finish(0xd98b4c,.55);
    const floor=new THREE.Group(); floor.position.set(bay.x,bay.y,bay.z); floor.rotation.z=bay.yaw; this.group.add(floor);
    const laneLength=station.length+2, laneWidth=station.width+1.3;
    for(const side of [-1,1]) {
      box(floor,markings,0,side*laneWidth/2,.04,laneLength,.075,.018);
      for(const end of [-1,1]) box(floor,markings,end*laneLength/2,side*(laneWidth/2-.20),.04,.075,.46,.018);
    }
    // The top of the actuator lies exactly on the mating plane at full extension.
    this.head=new THREE.Group(); this.head.position.set(port.x,port.y,port.z);
    this.head.rotation.z=port.yaw; this.group.add(this.head);
    this.stroke=strokeM;
    const centerX=-strokeM-.38, aboveFloor=port.z-bay.z;
    const footZ=-aboveFloor+.07;
    box(this.head,steel,centerX,0,footZ,.90,.91,.13);
    const bodyHeight=Math.max(.40,aboveFloor+.55);
    box(this.head,shell,centerX,0,footZ+.065+bodyHeight/2,.53,.72,bodyHeight);
    box(this.head,dark,centerX+.28,0,.02,.06,.47,.42);
    shaft(this.head,steel,-strokeM-.06,0,.14,.23);
    this.slider=new THREE.Group(); this.head.add(this.slider);
    shaft(this.slider,steel,-strokeM/2-.08,0,.064,strokeM+.09);
    shaft(this.slider,copper,-.05,0,.10,.10);
    this.lamp=finish(0xd79e47,.05);
    box(this.head,this.lamp,centerX+.28,0,.35,.04,.31,.055);
    // Side chevrons identify the plug carriage even when the face is next to the truck.
    for(const side of [-1,1]) {
      box(this.head,dark,centerX,side*.365,.06,.34,.018,.36);
      for(let i=0;i<3;i++) box(this.head,markings,centerX-.105+i*.095,side*.378,.06,.038,.014,.19);
    }
    this.slider.position.x=-strokeM;
  }
  update(state) {
    this.group.visible=state.phase!=='idle';
    this.slider.position.x=-this.stroke*(1-state.plugFraction);
    const color=state.powerKW>0?0x53be89:state.phase==='fault'?0xd6654e:0xe7ad55;
    this.lamp.color.setHex(color); this.lamp.emissive.setHex(color); this.lamp.emissiveIntensity=.32;
  }
  dispose() {
    this.group.removeFromParent();
    const materials=new Set();
    this.group.traverse(node=>{if(node.geometry) node.geometry.dispose(); if(node.material) materials.add(node.material);});
    for(const mat of materials) mat.dispose();
  }
}
