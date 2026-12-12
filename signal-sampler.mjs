// Passive instrumentation of observeCorners. Sampling never traces a new ray,
// rebuilds the field, changes the controller or inserts markers into occupancy.
import {MIRROR_RADIUS,pointCellKey} from './engine.mjs';
import {markerCells} from './corner-echo.mjs';
import {vehicleFrame,localToWorld} from './truck.mjs';

const geometry=['x','y','z','width','height','azimuth','tilt'];

function register(m,settings) {
  const centers=[{},{},{},{}],cells=markerCells(m,settings);
  for(const {corner,face,centerKey} of cells)centers[corner][face]=centerKey;
  return {mirror:{...m},centers,cells};
}

// A cell can contain multiple faces and even multiple markers. Face counts
// are separate sets, hence their sum is not necessarily the union size.
function inventory(registered) {
  const keys=new Set(),faces={front:new Set(),back:new Set(),side:new Set(),omni:new Set()};
  for(const {cells} of registered.values()) {
    for(const mark of cells)for(const key of mark.keys) {
      keys.add(key);
      faces[mark.face].add(key);
    }
  }
  return {markerKeys:[...keys],markerCells:keys.size,frontCells:faces.front.size,
    backCells:faces.back.size,sideCells:faces.side.size,omniCells:faces.omni.size};
}

class Returns {
  constructor() {
    this.hits=new Set();
    this.raw=0;this.distinct=0;this.used=0;this.target=0;this.rejected=0;
    this.strength=0;this.margin=0;this.quality=0;
  }
  add(row,hit,key,targetId) {
    if(key)this.hits.add(key);
    this.raw++;
    // Each row groups all returns on one mirror. The solver averages all
    // echoes of a corner before using that independent point in an estimate.
    if(this.row!==row){this.row=row;this.seen=0;this.solved=0;}
    const known=Number.isInteger(hit.corner)&&hit.corner>=0&&hit.corner<4;
    const bit=known?1<<hit.corner:0;
    if(!known || hit.accepted===false)this.rejected++;
    if(bit && !(this.seen&bit)){this.seen|=bit;this.distinct++;}
    // A rejected receiver cannot claim a point solved by another receiver.
    if(row.estimate && bit && hit.accepted!==false && !(this.solved&bit)) {
      this.solved|=bit;
      this.used++;
      if(row.mirrorId===targetId)this.target++;
    }
    // Ratio to the detector threshold: expected samples / minSamples for
    // tape, relative received power for radar. This is not a measured SNR.
    const r=hit.strength;
    this.strength+=r;
    this.margin+=10*Math.log10(r);
    this.quality+=r/(1+r);
  }
  summary(enabled) {
    const n=this.raw;
    return {hitKeys:[...this.hits],hitCells:this.hits.size,
      rawPoints:enabled?n:null,distinctPoints:enabled?this.distinct:null,usedPoints:enabled?this.used:null,
      targetPoints:enabled?this.target:null,rejectedPoints:enabled?this.rejected:null,
      strengthRatio:n?this.strength/n:null,marginDb:n?this.margin/n:null,
      // Diagnostic 0–100 index: solved fraction times mean response score
      // (50% at threshold). No returns means no quality observation.
      clarityPct:n?100*(this.used/Math.max(1,this.distinct))*(this.quality/n):null};
  }
}

export class SignalSampler {
  constructor(sensors,settings) {
    this.sensors=sensors;
    this.settings=settings;
    this.model=settings?.model??null;
    this.enabled=this.model==='lidar'||this.model==='mmwave';
    this.registered=new Map();
    this.inventory=inventory(this.registered);
  }

  admit(pose,near) {
    const active=new Set();
    let changed=false;
    for(const m of near) {
      if(m.background || (m.x-pose.x)**2+(m.y-pose.y)**2>MIRROR_RADIUS**2)continue;
      active.add(m.id);
      const prev=this.registered.get(m.id);
      if(prev && geometry.every(k=>prev.mirror[k]===m[k]))continue;
      this.registered.set(m.id,register(m,this.settings));
      changed=true;
    }
    for(const id of this.registered.keys())if(!active.has(id)) {
      this.registered.delete(id);
      changed=true;
    }
    // Share the immutable cell list across frames until the window changes.
    if(changed)this.inventory=inventory(this.registered);
  }

  // Mask bit i enables the same mounted receiver as in MirrorObservation.
  sample(pose,near=[],echoes=[],sensorMask=(1<<this.sensors.length)-1,targetId=null) {
    if(this.enabled)this.admit(pose,near);
    const frame=vehicleFrame(pose),sensorKeys=new Set(),all=new Returns();
    const receivers=this.sensors.map((sensor,i)=>{
      if(!(sensorMask&(1<<i)))return null;
      const sensorKey=pointCellKey(localToWorld(sensor,pose,frame));
      if(sensorKey)sensorKeys.add(sensorKey);
      return {id:sensor.id,label:sensor.label??sensor.id,sensorKey,points:new Returns()};
    });
    for(const row of echoes??[]) {
      const entry=this.registered.get(row.mirrorId);
      if(!entry)continue;
      for(const hit of row.returns) {
        const receiver=receivers[hit.sensorIndex];
        if(!receiver)continue;
        const key=entry.centers[hit.corner]?.[hit.face];
        all.add(row,hit,key,targetId);
        receiver.points.add(row,hit,key,targetId);
      }
    }
    const sensors=receivers.filter(Boolean).map(({points,...s})=>({...s,...points.summary(this.enabled)}));
    return {model:this.model,targetId,sensors,sensorKeys:[...sensorKeys],sensorCells:sensorKeys.size,
      ...this.inventory,...all.summary(this.enabled)};
  }
}
