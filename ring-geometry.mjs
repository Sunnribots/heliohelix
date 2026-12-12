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

export function alignFieldMirrors(mirrors,background,field,active,tilt,overrides={}) {
  const roads=new Map(field.roads.map(r=>[r.id,r]));
  const tasks=mirrors.map(m=>{
    const aligned=faceRoad(m,active,tilt);
    const override=overrides[m.id];
    const result={...aligned,stationM:aligned.alignment.station};
    if(override?.azimuth!=null)result.azimuth=override.azimuth;
    if(override?.tilt!=null)result.tilt=override.tilt;
    return result;
  });
  // On the edge of two mapped corridors a planning arc can be closer than
  // the operator's link. Keep the whole bordering row, including non-targets,
  // facing the selected lane. A mirror never becomes a task through this rule.
  const rowBand=tasks.reduce((d,m)=>Math.max(d,m.alignment.distance),0);
  const obstacles=background.map(m=>{
    const local=faceRoad(m,active,tilt);
    if(local.alignment.distance<=rowBand)return local;
    const road=roads.get(m.cleaningRoadId);
    if(road && road.kind!=='main')return faceRoad(m,road,tilt);
    if(!field.tower)return m;
    // For an outer row without a mapped lane only an outward radial pose can be inferred.
    return {...m,tilt,azimuth:Math.atan2(m.y-field.tower.y,m.x-field.tower.x),radialEstimate:true};
  });
  return {tasks,obstacles};
}
