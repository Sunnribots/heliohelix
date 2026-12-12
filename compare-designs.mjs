// ECS batch entry point. Keep the source inside its field access boundary.
import {readFileSync} from 'node:fs';
import {importScene} from './scene.mjs';
import {designs} from './wash-design.mjs';
import {measureDesign} from './design-trial.mjs';

const [file,period='night',...names]=process.argv.slice(2);
if(!file || !['day','night'].includes(period) || names.some(k=>!Object.hasOwn(designs,k)))
  throw Error('用法 node compare-designs.mjs 场景文件 day|night [standard long tuned compact efficient]');
const scene=importScene(JSON.parse(readFileSync(file)));
const results=[];
for(const id of names.length?new Set(names):Object.keys(designs)){
  const row=measureDesign(scene,id,period);
  console.log(JSON.stringify(row));
  if(row.eligible)results.push(row);
}
const best=results.sort((a,b)=>a.timeS-b.timeS)[0];
console.log(JSON.stringify({fastestComplete:best?.design??null,timeS:best?.timeS??null}));
