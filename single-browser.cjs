'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {base,stageIntercept,chromium,puppeteer,unload}=require('./browser-test.cjs');

const project='project-01',site='project-01-site-1';
const other='project-test',missing='site-incomplete';
const widths=[390,880,1512];
const fixtures=new Map([
  ['fleet-fields',()=>({projects:[
    {id:other,name:'配置演练项目',sites:[{id:missing,name:'待配置镜场'},{id:'straight',name:'直排镜场'}]},
    {id:project,name:'中控德令哈',sites:[{id:site,name:'50 MW 镜场'}]}
  ]})],
  ['single-scene',async url=>{
    if(url.searchParams.get('site')!=='straight')return {status:422,body:{issues:['镜场缺少可用路网']}};
    const {singleScene}=await import('./single-scene.mjs');
    const p=(x,y)=>({x,y});
    const road=(key,type,points)=>({id:key,key,type,points,enabled:true,evidence:'operator_confirmed',widthM:4});
    const doc=singleScene({schema:'heliohelix.fleet.v1',project_id:other,site_id:'straight',project_name:'配置演练项目',site_name:'直排镜场',
      roads:[road('main','main',[p(0,30),p(0,0),p(0,-30),p(100,-30),p(100,0),p(100,30)]),
        road('pass','work',[p(0,0),p(100,0)])],
      mirrors:[25,38,51].map(x=>({id:'M'+x,road:'pass',...p(x,-4.5),evidence:'surveyed'}))});
    return {status:200,body:doc};
  }],
  ['delingha-multi.json',process.env.HELIO_MULTI_FIELD||'/opt/heliohelix/current/private/delingha-multi.json']
]);

async function ready(page){
  await page.waitForSelector('#startMission:enabled',{visible:true});
  await page.waitForSelector('#missionPreview',{visible:true});
  await page.waitForFunction(()=>document.querySelector('#routePlot').childElementCount>0);
  assert.equal(await page.$eval('#projectSelect',e=>e.value),project);
  assert.equal(await page.$eval('#siteSelect',e=>e.value),site);
  assert.equal(await page.$eval('#fieldProblem',e=>e.hidden),true);
  const fleet=new URL(await page.$eval('#fleetEntry',e=>e.href));
  assert.equal(fleet.origin,base.origin);
  assert.equal(fleet.pathname,base.pathname+'fleet.html');
  assert.equal(fleet.searchParams.get('project_id'),project);
  assert.equal(fleet.searchParams.get('site'),site);
}

async function layout(page,width){
  await page.setViewport({width,height:854,deviceScaleFactor:1});
  const issues=await page.evaluate(async()=>{
    await document.fonts.ready;
    const errors=[];
    const root=document.documentElement,body=document.querySelector('.setup-body');
    if(root.scrollWidth>innerWidth+1||root.scrollHeight>innerHeight+1)errors.push('page overflow');
    if(body.scrollWidth>body.clientWidth+1)errors.push('horizontal scroll');
    for(const id of ['projectSelect','siteSelect','startMission','fleetEntry']){
      const node=document.getElementById(id),r=node.getBoundingClientRect();
      if(node.disabled||!r.width||!r.height||r.left< -1||r.top< -1||r.right>innerWidth+1||r.bottom>innerHeight+1||
         !node.contains(document.elementFromPoint(r.left+r.width/2,r.top+r.height/2)))errors.push(id);
    }
    return errors;
  });
  assert.deepEqual(issues,[],'Clipped or inaccessible controls at '+width+' px: '+issues.join(', '));
}

async function run(page){
  await page.click('#startMission');
  await page.waitForFunction(()=>document.querySelector('#canvas canvas')||!document.getElementById('message').hidden,{polling:150,timeout:90000});
  assert.equal(await page.$eval('#message',node=>node.textContent),'');
  await page.waitForSelector('#canvas canvas',{visible:true});
  await page.waitForSelector('#missionLive',{visible:true});
  const pauseAfter=async seconds=>{
    await page.waitForFunction(t=>parseFloat(document.querySelector('#trialTime').textContent)>t&&
      document.querySelector('#trialRun').classList.contains('playing'),{polling:150},seconds);
    await page.click('#trialRun');
    await page.waitForSelector('#trialResume:enabled',{visible:true});
    const readout=await page.$eval('#missionLive',e=>e.textContent);
    for(const item of [/\d\s*kWh/i,/\d\s*L/,/换电/,/补水/])assert.match(readout,item);
    assert.match(await page.$eval('#trialPhase',e=>e.textContent),/暂停/);
    return {seconds:await page.$eval('#trialTime',e=>parseFloat(e.textContent)),readout};
  };
  const first=await pauseAfter(0);
  if(process.env.SINGLE_CAPTURE)await page.screenshot({path:'../single-run.png'});
  await page.click('#trialResume');
  const second=await pauseAfter(first.seconds);
  assert.ok(second.seconds>first.seconds,'The same trial must progress after resuming');
  await unload(page);
  await ready(page);
  return second;
}

async function missingField(page){
  const [response]=await Promise.all([
    page.waitForResponse(r=>new URL(r.url()).pathname===base.pathname+'single-scene'),
    page.select('#projectSelect',other)
  ]);
  assert.equal(response.status(),422);
  const query=new URL(response.url()).searchParams;
  assert.equal(query.get('project_id'),other);
  assert.equal(query.get('site'),missing);
  await page.waitForSelector('#fieldIssue',{visible:true});
  assert.match(await page.$eval('#fieldIssue',e=>e.textContent),/镜场缺少可用路网/);
  assert.equal(await page.$eval('#siteSelect',e=>e.value),missing);
  await page.waitForSelector('#projectEditor',{visible:true});
  const editor=new URL(await page.$eval('#projectEditor',e=>e.href));
  assert.equal(editor.origin,base.origin);
  assert.equal(editor.pathname,'/field-editor/');
  assert.equal(editor.searchParams.get('project'),other);
  assert.equal(editor.searchParams.get('site'),missing);
  const stale=await page.evaluate(()=>['startMission','loadVehicle','missionPreview','workbench'].filter(id=>{
    const node=document.getElementById(id);
    return !node.disabled&&node.getClientRects().length;
  }));
  assert.deepEqual(stale,[],'Incomplete project retained controls or geometry from the last trial');
  await page.select('#siteSelect','straight');
  await page.waitForSelector('#startMission:enabled',{visible:true});
  assert.equal(await page.$eval('#setupMirrors',e=>e.textContent),'3 面');
  assert.match(await page.$eval('#planSteps',e=>e.textContent),/虚拟换电.*自动补水/);
  assert.match(await page.$eval('#mirrorFit',e=>e.textContent),/虚拟布局/);
  assert.equal(new URL(page.url()).searchParams.get('site'),'straight');
  assert.equal(new URL(page.url()).searchParams.has('scene'),false);
  await page.click('#taskTab');
  await page.select('#departureMode','normal');
  assert.match(await page.$eval('#planSteps',e=>e.textContent),/按需补给/);
  await page.click('#sceneTab');
  await page.select('#projectSelect',project);
  await ready(page);
  assert.equal(await page.$eval('#departureMode',e=>e.value),'exercise');
}

async function main(){
  assert.ok(process.env.STAGE_DIR,'Set STAGE_DIR to the candidate assets on ECS');
  assert.equal(base.origin,'https://8.141.17.78');
  assert.ok(fs.existsSync(fixtures.get('delingha-multi.json')),'Missing authorized multi-aisle fixture');
  const profile=fs.mkdtempSync(path.join(os.tmpdir(),'heliohelix-single-'));
  const errors=[],loaded=[];
  let browser;
  try{
    const args=chromium.args.filter(a=>!['--single-process','--in-process-gpu','--disable-webgl','--disable-gpu'].includes(a));
    if(!args.some(a=>a.startsWith('--use-angle=')))args.push('--use-gl=angle','--use-angle=swiftshader');
    args.push('--enable-webgl','--enable-unsafe-swiftshader');
    const executablePath=process.env.CHROMIUM_EXECUTABLE||await chromium.executablePath();
    browser=await puppeteer.launch({executablePath,args,headless:true,userDataDir:profile,protocolTimeout:120000});
    const page=await browser.newPage();
    page.setDefaultTimeout(120000);
    page.on('pageerror',e=>{console.error(e);errors.push(String(e));});
    page.on('requestfailed',r=>errors.push(r.url()+' '+r.failure()?.errorText));
    page.on('response',r=>{
      const name=new URL(r.url()).pathname.split('/').pop();
      if(name.endsWith('.json')||name==='fleet-fields'||name==='single-scene')loaded.push([name,r.status()]);
    });
    await stageIntercept(page,process.env.STAGE_DIR,fixtures);
    const entry=new URL('?project_id='+project,base);
    assert.equal((await page.goto(entry.href,{waitUntil:'domcontentloaded'})).status(),200);
    await ready(page);
    assert.deepEqual(loaded,[['fleet-fields',200],['delingha-multi.json',200]]);
    for(const width of widths)await layout(page,width);
    await layout(page,880);
    if(process.env.SINGLE_CAPTURE)await page.screenshot({path:'../single-setup.png'});
    await page.setViewport({width:880,height:854,deviceScaleFactor:.5});
    // Allow the compositor to apply the new pixel ratio before clicking.
    await page.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>done()))));
    await ready(page);
    const paused=await run(page);
    await missingField(page);
    assert.deepEqual(errors,[]);
    console.log(JSON.stringify({project,site,widths,paused,loaded,recovered:true}));
  }finally{
    try{if(browser)await browser.close();}
    finally{fs.rmSync(profile,{recursive:true,force:true});}
  }
}
main().catch(error=>{console.error(error);process.exitCode=1;});
