'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const tools = process.env.BROWSER_TOOLS || process.env.MFOSOSS_BROWSER_TOOLS || '/opt/mfososs/diagnostics/browser-tools';
const puppeteer = require(path.join(tools,'node_modules/puppeteer-core'));
const chromium = require(path.join(tools,'node_modules/@sparticuz/chromium'));
const base = new URL('https://8.141.17.78/heliohelix/');
const api = new URL('fleet-run',base);
const directory = new URL('fleet-fields',base).href;
const normalProject='project-01',normalSite='project-01-site-1';
function isRun(url){
  const u=new URL(url);
  return u.origin===api.origin && u.pathname===api.pathname;
}
const mime = {'.mjs':'text/javascript','.css':'text/css','.html':'text/html; charset=utf-8','.svg':'image/svg+xml'};

// On ECS the candidate page talks to the candidate scheduler through its private socket.
function forward(url,method,body=''){
  return new Promise((resolve,reject)=>{
    const req=http.request({socketPath:process.env.FLEET_SOCKET,path:url.pathname.slice(base.pathname.length-1)+url.search,method,
      headers:{Cookie:'mfososs_session=fixture','Content-Type':'application/json','Content-Length':Buffer.byteLength(body)}},res=>{
      const chunks=[];
      res.on('data',chunk=>chunks.push(chunk));
      res.on('error',reject);
      res.on('end',()=>resolve({status:res.statusCode,contentType:'application/json',body:Buffer.concat(chunks)}));
    });
    req.setTimeout(90000,()=>req.destroy(new Error('ECS fleet-run timeout')));
    req.on('error',reject);
    req.end(body);
  });
}

async function intercept(page,errors){
  assert.ok(process.env.FLEET_SOCKET,'STAGE_DIR requires FLEET_SOCKET');
  const root=fs.realpathSync(process.env.STAGE_DIR);
  await page.setRequestInterception(true);
  page.on('request',async request=>{
    try{
      const u=new URL(request.url());
      if((u.href===directory && request.method()==='GET')||(isRun(u.href) && request.method()==='POST'))
        return await request.respond(await forward(u,request.method(),request.postData()));
      if(u.origin!==base.origin || request.method()!=='GET')return await request.abort();
      if(u.pathname==='/favicon.ico')return await request.respond({status:204});
      if(!u.pathname.startsWith(base.pathname))return await request.abort();
      const name=decodeURIComponent(u.pathname.slice(base.pathname.length));
      const font=name==='vendor/helio-cjk.woff2';
      const type=font?'font/woff2':mime[path.extname(name)];
      if(!type || (!font && path.basename(name)!==name))return await request.abort();
      const file=fs.realpathSync(path.join(root,name));
      if(path.dirname(file)!==(font?path.join(root,'vendor'):root))return await request.abort();
      await request.respond({status:200,contentType:type,body:fs.readFileSync(file)});
    }catch(err){
      errors.push(String(err));
      if(!request.isInterceptResolutionHandled())await request.abort();
    }
  });
}

async function inspectPicker(page,width){
  await page.setViewport({width,height:854,deviceScaleFactor:1});
  await page.evaluate(()=>document.fonts.ready.then(()=>null));
  const layout=await page.evaluate(()=>{
    const outside=['#projectSelect','#siteSelect','#startFleet','#editorLink','#editFleet'].filter(selector=>{
      const r=document.querySelector(selector).getBoundingClientRect();
      return !r.width||!r.height||r.left< -1||r.top< -1||r.right>innerWidth+1||r.bottom>innerHeight+1;
    });
    return {outside,scroll:document.documentElement.scrollWidth>innerWidth+1};
  });
  assert.deepEqual(layout,{outside:[],scroll:false},'Picker clipped at '+width);
}

async function selection(page,project,site){
  const state=await page.evaluate(()=>{
    const d=id=>document.getElementById(id);
    return {project:d('projectSelect').value,site:d('siteSelect').value,
      enabled:!d('startFleet').disabled && !d('fieldSetup').hidden && d('fleetReplay').hidden,
      editor:d('editorLink').href,url:location.href,
      clean:['vehicleList','stationList','eventList','report','energy','siteLabel'].every(id=>!d(id).textContent)
        && d('timeline').valueAsNumber===0 && d('doneCount').textContent==='—'};
  });
  assert.equal(state.project,project);
  assert.equal(state.site,site);
  assert.ok(state.enabled && state.clean,'Unexpected old field data or disabled picker');
  const editor=new URL(state.editor),url=new URL(state.url);
  assert.equal(editor.origin,base.origin);
  assert.equal(editor.pathname,'/field-editor/');
  assert.equal(editor.searchParams.get('project'),project);
  assert.equal(editor.searchParams.get('site'),site);
  assert.equal(url.searchParams.get('project_id'),project);
  assert.equal(url.searchParams.get('site'),site);
}

async function openPicker(page,submitted){
  await page.setViewport({width:880,height:854});
  const site=process.env.STAGE_DIR?'project-01-site-3':normalSite;
  const url=new URL('fleet.html',base);
  url.search=new URLSearchParams({project_id:normalProject,site});
  const [catalog]=await Promise.all([page.waitForResponse(r=>r.url()===directory),
    page.goto(url.href,{waitUntil:'domcontentloaded'})]);
  assert.equal(catalog.status(),200,'Failed to read fleet directory');
  await page.waitForSelector('#startFleet:enabled');
  await selection(page,normalProject,site);
  if(site!==normalSite)await page.select('#siteSelect',normalSite);
  await selection(page,normalProject,normalSite);
  await page.click('#editFleet');
  await page.waitForSelector('#settings[open]');
  await page.click('#runFleet');
  await page.waitForSelector('#settings:not([open])');
  for(const width of [390,880])await inspectPicker(page,width);
  await page.screenshot({path:'../picker.png'});
  assert.equal(submitted.length,0,'The picker calculated a site before explicit submission');
}

async function switchFields(page,submitted){
  await page.click('#changeField');
  await selection(page,normalProject,normalSite);
  await page.select('#projectSelect','project-test');
  await page.select('#siteSelect','site-incomplete');
  await selection(page,'project-test','site-incomplete');
  assert.equal(submitted.length,2,'Changing projects started a run');
  const [reply]=await Promise.all([page.waitForResponse(r=>isRun(r.url())),page.click('#startFleet')]);
  assert.equal(reply.status(),422,'An incomplete field must remain in the picker');
  await page.waitForSelector('#startFleet:enabled');
  assert.match(await page.$eval('#fieldStatus',el=>el.textContent),/镜场缺少可用路网/);
  await selection(page,'project-test','site-incomplete');
  assert.equal(submitted.length,3);
  assert.equal(submitted[2].project,'project-test');
  assert.equal(submitted[2].site,'site-incomplete');
  await page.select('#projectSelect',normalProject);
  await page.select('#siteSelect','project-01-site-3');
  await selection(page,normalProject,'project-01-site-3');
  await page.select('#siteSelect',normalSite);
  await selection(page,normalProject,normalSite);
  assert.ok(await page.$eval('#fieldStatus',el=>el.hidden),'Previous errors carried into new field');
  assert.equal(submitted.length,3,'Returning to the previous project should only update selection');
}

async function calculate(page,trigger){
  const [reply]=await Promise.all([page.waitForResponse(r=>isRun(r.url())),trigger()]);
  assert.equal(reply.status(),200,'fleet-run failed');
  const {summary,field,vehicles}=await reply.json();
  assert.equal(field.projectId,normalProject);
  assert.equal(field.siteId,normalSite);
  await page.waitForFunction(()=>!document.querySelector('#startFleet').disabled &&
    ((!document.querySelector('#fleetReplay').hidden && !document.querySelector('#startPause').disabled)
      || !document.querySelector('#fieldStatus').hidden));
  const state=await page.evaluate(()=>({
    message:document.querySelector('#fieldMessage').textContent,
    loaded:!document.querySelector('#fleetReplay').hidden && document.querySelector('#fieldSetup').hidden,
    selected:document.querySelector('#siteLabel').textContent,
    names:['projectSelect','siteSelect'].map(id=>document.getElementById(id).selectedOptions[0].textContent).join(' · '),
    cars:document.querySelectorAll('#vehicleList button[data-id]').length,
    human:document.querySelectorAll('#vehicleList .human').length
  }));
  assert.ok(state.loaded,state.message);
  assert.equal(state.selected,state.names);
  assert.equal(state.cars,vehicles.length);
  assert.equal(state.human,vehicles.filter(v=>v.manual).length);
  assert.ok(state.human>0 && state.human<state.cars/2);
  assert.ok(summary.washed>0 && summary.washed<=field.stats.total && summary.durationS>0);
  return {cars:state.cars,stations:field.stations.length,washed:summary.washed,lanes:summary.laneCount,durationS:summary.durationS};
}

async function viewport(page,width,height){
  await page.setViewport({width,height,deviceScaleFactor:1});
  const layout=await page.evaluate(async()=>{
    await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
    const doc=document.documentElement;
    const map=document.querySelector('#fleetMap');
    const colors=new Set();
    const ctx=map.getContext('2d');
    const px=new Uint32Array(ctx.getImageData(0,0,map.width,map.height).data.buffer);
    for(let i=0;i<px.length;i+=29)colors.add(px[i]);
    const clipped=['#configure','#fleetMap','#timeline','#startPause','#nextEvent','#finish','nav'].filter(selector=>{
      const r=document.querySelector(selector).getBoundingClientRect();
      return !r.width || !r.height || r.left< -1 || r.top< -1 || r.right>innerWidth+1 || r.bottom>innerHeight+1;
    });
    return {width:doc.scrollWidth,height:doc.scrollHeight,colors:colors.size,clipped};
  });
  assert.ok(layout.width<=width+1 && layout.height<=height+1,JSON.stringify({width,height,layout}));
  assert.deepEqual(layout.clipped,[],'Controls clipped at '+width+' × '+height);
  assert.ok(layout.colors>8,'Empty fleet map');
}

async function jump(page,kind){
  await page.select('#jumpKind',kind);
  await page.click('#nextEvent');
  const current=await page.evaluate(()=>({
    tab:document.querySelector('nav [aria-pressed=true]').dataset.tab,
    paused:!document.querySelector('#startPause').classList.contains('playing'),
    car:document.querySelector('#vehicleList [aria-pressed=true] .status')?.textContent,
    following:!document.querySelector('#unfollow').hidden,
    waiting:Number(document.querySelector('#waiting').textContent),
    stations:document.querySelectorAll('#stationList .station').length,
    detail:document.querySelector('#stationList').textContent,
    energy:document.querySelector('#energy').textContent
  }));
  assert.ok(current.paused && current.following,'Missing event '+kind);
  if(kind==='wash' || kind==='obstacle' || kind==='manual'){
    assert.equal(current.tab,'cars');
    assert.match(current.car,kind==='wash'?/清洗/:/避让|等待/);
  }else{
    assert.equal(current.tab,'stations');
    assert.match(current.detail,({queue:/排队/,water:/补水/,swap:/换电/})[kind]);
    assert.match(current.energy,/\d+(\.\d+)? kWh/);
    if(kind==='queue')assert.ok(current.waiting>0);
  }
  return current;
}

async function finish(page,run){
  await page.click('#finish');
  const report=await page.evaluate(()=>{
    const count=id=>Number(document.getElementById(id).textContent.replace(/[,，\s]/g,''));
    return {washed:count('doneCount'),lanes:count('doneLanes'),
      atEnd:document.querySelector('#clock').textContent===document.querySelector('#duration').textContent,
      visible:!document.querySelector('#result').hidden,details:document.querySelector('#report').textContent};
  });
  assert.ok(report.visible && report.atEnd);
  assert.equal(report.washed,run.washed);
  assert.equal(report.lanes,run.lanes);
  assert.doesNotMatch(report.details,/NaN|undefined|Infinity/);
}

async function main(){
  const profile=fs.mkdtempSync(path.join(os.tmpdir(),'heliohelix-fleet-'));
  const errors=[],submitted=[];
  let browser;
  try{
    const executablePath=process.env.CHROMIUM_EXECUTABLE || await chromium.executablePath();
    const args=chromium.args.filter(a=>!['--single-process','--in-process-gpu'].includes(a));
    browser=await puppeteer.launch({executablePath,args,headless:true,userDataDir:profile,protocolTimeout:120000});
    const page=await browser.newPage();
    page.setDefaultTimeout(100000);
    page.on('pageerror',error=>errors.push(String(error)));
    page.on('requestfailed',r=>errors.push(r.url()+' '+r.failure()?.errorText));
    page.on('request',r=>{
      if(!isRun(r.url())||r.method()!=='POST')return;
      const query=new URL(r.url()).searchParams;
      submitted.push({project:query.get('project_id'),site:query.get('site'),config:JSON.parse(r.postData())});
    });
    if(process.env.STAGE_DIR)await intercept(page,errors);
    else if(process.env.FLEET_COOKIE){
      for(const part of process.env.FLEET_COOKIE.split(/;\s*/)){
        const i=part.indexOf('=');
        assert.ok(i>0,'Invalid cookie');
        await page.setCookie({name:part.slice(0,i),value:part.slice(i+1),url:base.href,secure:true});
      }
    }
    await page.setViewport({width:1512,height:854});
    await openPicker(page,submitted);
    await page.setViewport({width:1512,height:854});
    const normal=await calculate(page,()=>page.click('#startFleet'));
    await page.click('#startPause');
    await page.waitForFunction(()=>document.querySelector('#timeline').valueAsNumber>0);
    await page.click('#startPause');
    assert.equal(await page.$eval('#startPause',el=>el.classList.contains('playing')),false);
    await page.click('#vehicleList button[data-id]');
    await page.waitForSelector('#unfollow',{visible:true});
    await page.click('#unfollow');
    await page.click('#zoomIn');
    await page.click('#home');
    await jump(page,'wash');
    await jump(page,'obstacle');
    await jump(page,'manual');
    assert.match(await page.$eval('#mapDetail',e=>e.textContent),/人工/);
    await page.click('#gaps');
    assert.equal(await page.$eval('#gaps',e=>e.getAttribute('aria-pressed')),'true');
    await page.click('#gaps');
    await page.click('#home');
    await page.$eval('#timeline',el=>{
      el.value=Number(el.max)*0.35;
      el.dispatchEvent(new Event('input',{bubbles:true}));
    });
    assert.ok(await page.$eval('#doneCount',el=>Number(el.textContent.replace(/[,，\s]/g,''))>0));
    for(const width of [390,880,1512])await viewport(page,width,854);
    await page.screenshot({path:'../fleet.png'});
    await page.click('button[data-tab=events]');
    await page.select('#filter','wash');
    await page.click('#eventList button');
    await page.click('button[data-tab=stations]');
    assert.equal(await page.$$eval('#stationList .station',nodes=>nodes.length),normal.stations);
    await finish(page,normal);
    await page.click('#rewind');
    assert.equal(await page.$eval('#timeline',el=>el.valueAsNumber),0);
    await page.click('#configure');
    const values={vehicles:4,manual:1,swapSites:1,swapBays:1,spareSets:2,waterBays:1};
    for(const [key,value] of Object.entries(values)){
      await page.$eval('#'+key,(el,n)=>{
        el.value=n;
        for(const event of ['input','change'])el.dispatchEvent(new Event(event,{bubbles:true}));
      },value);
    }
    await page.select('#exercise','low');
    const exercise=await calculate(page,()=>page.click('#runFleet'));
    assert.equal(exercise.cars,4);
    assert.equal(submitted.length,2,'Replaying should not recalculate the schedule');
    for(const item of submitted){
      assert.equal(item.project,normalProject);
      assert.equal(item.site,normalSite);
    }
    for(const [key,value] of Object.entries({...values,exercise:true}))assert.equal(submitted[1].config[key],value,key);
    await jump(page,'swap');
    await jump(page,'water');
    await page.click('#rewind');
    const queue=await jump(page,'queue');
    assert.equal(queue.stations,exercise.stations);
    await viewport(page,1512,854);
    await page.screenshot({path:'../fleet-queue.png'});
    await finish(page,exercise);
    if(process.env.STAGE_DIR)await switchFields(page,submitted);
    assert.deepEqual(errors,[]);
    console.log(JSON.stringify({picker:true,normal,exercise,queue:queue.waiting,submissions:submitted.map(x=>x.site)}));
  }finally{
    if(browser)await browser.close();
    fs.rmSync(profile,{recursive:true,force:true});
  }
}

main().catch(error=>{console.error(error);process.exitCode=1;});
