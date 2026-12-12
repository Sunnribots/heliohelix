// Local east/north metres. A DT arc may contain only a few sampled vertices.
// Interpolate its direction on either side of each vertex, keeping every fix.
const span=(a,b)=>Math.hypot(b.x-a.x,b.y-a.y);
const delta=(a,b)=>Math.atan2(Math.sin(a-b),Math.cos(a-b));

export function interpolateRing(points) {
  const fixes=points.filter((p,i)=>!i||span(p,points[i-1])>1e-6);
  if(fixes.length<3)return fixes;
  const legs=fixes.slice(1).map((b,i)=>{
    const a=fixes[i];
    return {length:span(a,b),yaw:Math.atan2(b.y-a.y,b.x-a.x)};
  });
  const bearings=fixes.map((_,i)=>{
    const before=legs[Math.max(0,i-1)],after=legs[Math.min(i,legs.length-1)];
    if(!i)return after.yaw-delta(legs[1].yaw,after.yaw)*after.length/(after.length+legs[1].length);
    if(i===legs.length)return before.yaw+delta(before.yaw,legs[i-2].yaw)*before.length/(before.length+legs[i-2].length);
    return before.yaw+delta(after.yaw,before.yaw)*before.length/(before.length+after.length);
  });
  const result=[fixes[0]];
  for(const [i,leg] of legs.entries()) {
    const a=fixes[i],b=fixes[i+1];
    const n=Math.min(512,Math.ceil(leg.length/.75));
    // A junction or a switchback is not part of a continuous ring.
    if(Math.abs(delta(bearings[i],leg.yaw))<.35 && Math.abs(delta(bearings[i+1],leg.yaw))<.35) {
      for(let j=1;j<n;j++) {
        const t=j/n,h=t*t*(3-2*t),u=leg.length*t*(1-t)**2,v=-leg.length*t*t*(1-t);
        const coordinate=(key,f)=>a[key]+(b[key]-a[key])*h+u*f(bearings[i])+v*f(bearings[i+1]);
        const p={x:coordinate('x',Math.cos),y:coordinate('y',Math.sin)};
        if(a.z!=null||b.z!=null)p.z=(a.z??0)*(1-t)+(b.z??0)*t;
        result.push(p);
      }
    }
    result.push(b);
  }
  return result;
}

function nearest(m,points) {
  let best,station=0;
  for(let i=1;i<points.length;i++) {
    const a=points[i-1],b=points[i],length=span(a,b);
    if(!length)continue;
    const ux=(b.x-a.x)/length,uy=(b.y-a.y)/length;
    const t=Math.max(0,Math.min(length,(m.x-a.x)*ux+(m.y-a.y)*uy));
    const p={x:a.x+t*ux,y:a.y+t*uy},distance=span(m,p);
    if(!best || distance<best.distance)best={p,distance,station:station+t};
    station+=length;
  }
  return best;
}

function at(points,s) {
  if(s<=0)return points[0];
  for(let i=1;i<points.length;i++) {
    const a=points[i-1],b=points[i],d=span(a,b);
    if(d && s<=d)return {x:a.x+(b.x-a.x)*s/d,y:a.y+(b.y-a.y)*s/d};
    s-=d;
  }
  return points.at(-1);
}

// The glass width follows the local tangent over one panel, and the front
// normal points back toward its lane, independent of the stored travel direction.
export function faceRoad(m,road,tilt) {
  const {p,station,distance}=nearest(m,road.points);
  const a=at(road.points,station-m.width/2),b=at(road.points,station+m.width/2);
  const yaw=Math.atan2(b.y-a.y,b.x-a.x);
  const side=(m.y-p.y)*Math.cos(yaw)-(m.x-p.x)*Math.sin(yaw);
  return {...m,azimuth:yaw-(side<0?-1:1)*Math.PI/2,tilt,cleaningRoadId:road.id,
    alignment:{ringId:road.ringId,planned:road.planned,yaw,distance,station,side:side>0?'left':'right'}};
}

// Horizontal bearing from the mirror centre to the tower in local east/north
// coordinates. The tower footprint alone supplies no elevation or sun vector.
function towerBearing(m,tower) {
  if(!tower || span(m,tower)<1e-8)return null;
  return Math.atan2(tower.y-m.y,tower.x-m.x);
}

export function towerOffset(m,tower) {
  const bearing=towerBearing(m,tower);
  return bearing===null?null:Math.abs(delta(m.azimuth,bearing));
}

export function alignFieldMirrors(mirrors,background,field,active,tilt,overrides={},facing='road') {
  const roads=new Map(field.roads.map(r=>[r.id,r]));
  // Keep the road projection even in tower mode. A pose change must not
  // change the vehicle route, wash assignments or station along the route.
  function orient(m,toTower) {
    const override=m.id!=null && Object.hasOwn(overrides??{},m.id)?overrides[m.id]:null;
    if((override?.azimuth!==undefined && !Number.isFinite(override.azimuth)) ||
      (override?.tilt!==undefined && !Number.isFinite(override.tilt)))throw Error('镜面姿态无效：'+m.id);
    const facingSource=override?.azimuth!=null?'override':toTower?'tower':m.alignment?'road':'original';
    const azimuth=override?.azimuth??(toTower?towerBearing(m,field.tower):m.azimuth);
    if(azimuth===null)throw Error('镜心与集热塔重合，无法确定朝塔方位：'+(m.id??'周边镜'));
    return {...m,facingSource,azimuth,tilt:override?.tilt??(toTower?tilt:m.tilt),
      ...(toTower && !m.alignment?{radialEstimate:true}:{})};
  }
  const tasks=mirrors.map(m=>{
    const aligned=faceRoad(m,active,tilt);
    return orient({...aligned,stationM:aligned.alignment.station},facing==='tower');
  });
  // On the edge of two mapped corridors a planning arc can be closer than
  // the operator's link. Keep the whole bordering row, including non-targets,
  // associated with the selected lane. Association never creates a wash job.
  const rowBand=tasks.reduce((d,m)=>Math.max(d,m.alignment.distance),0);
  const obstacles=background.map(m=>{
    const local=faceRoad(m,active,tilt);
    const road=roads.get(m.cleaningRoadId);
    const aligned=local.alignment.distance<=rowBand?local:road && road.kind!=='main'?faceRoad(m,road,tilt):null;
    return orient(aligned??m,facing!=='road'||(!aligned && !!field.tower));
  });
  return {tasks,obstacles};
}
