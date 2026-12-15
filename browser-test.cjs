'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const publicDemo=process.env.HELIOHELIX_PUBLIC==='1';
const trafficOnly=process.env.HELIOHELIX_TRAFFIC==='1';
const swapOnly=process.env.HELIOHELIX_SWAP==='1';
const echoOnly=process.env.HELIOHELIX_ECHO==='1';
const entryOnly=process.env.HELIOHELIX_ENTRY==='1';
const missionOnly=process.env.HELIOHELIX_MISSION==='1';
const designOnly=process.env.HELIOHELIX_DESIGN==='1' && !publicDemo;
const singleOnly=designOnly || process.env.HELIOHELIX_SINGLE==='1' && !publicDemo;
const lightOnly=missionOnly || singleOnly || process.env.HELIOHELIX_LIGHT==='1';
const cornerOnly=lightOnly || entryOnly || process.env.HELIOHELIX_CORNERS==='1';
// Keep the same layout but reduce software WebGL work for repeated ECS checks.
const cornerScale=cornerOnly && !Object.keys(process.env).some(k=>k.endsWith('_SCREENSHOT')) ? .5:1;
const viewportOnly=process.env.HELIOHELIX_VIEWPORT==='1';
const base = new URL(publicDemo ? (process.env.HELIOHELIX_PUBLIC_URL || 'https://heliohelix.sunnribot.com/') : 'https://8.141.17.78/heliohelix/');
const toolRoot = process.env.BROWSER_TOOLS || process.env.MFOSOSS_BROWSER_TOOLS || '/opt/mfososs/diagnostics/browser-tools';
const puppeteer = require(path.join(toolRoot,'node_modules/puppeteer-core'));
const chromium = require(path.join(toolRoot,'node_modules/@sparticuz/chromium'));
const mime = {'.mjs':'text/javascript', '.js':'text/javascript', '.html':'text/html; charset=utf-8',
  '.css':'text/css', '.wasm':'application/wasm', '.json':'application/json', '.svg':'image/svg+xml',
  '.png':'image/png', '.woff2':'font/woff2', '.ico':'image/x-icon'};

async function stageIntercept(page, releaseRoot, fixtures=new Map()) {
  const root = fs.realpathSync(releaseRoot);
  await page.setRequestInterception(true);
  page.on('request', async req => {
    const url = new URL(req.url());
    if (url.protocol === 'data:' || url.protocol === 'blob:') return req.continue();
    if (url.pathname === '/favicon.ico') return req.respond({status:204});
    if (url.origin !== base.origin || !url.pathname.startsWith(base.pathname) || req.method() !== 'GET') return req.abort();
    const name = decodeURIComponent(url.pathname.slice(base.pathname.length)) || 'index.html';
    if(!publicDemo && name==='fleet-fields'){
      const directory=fixtures.get(name)??{projects:[{id:'project-01',name:'中控德令哈',sites:[
        {id:'project-01-site-1',name:'50 MW 镜场'},
        {id:'project-01-site-2',name:'待配置镜场'},
        {id:'project-01-site-3',name:'10 MW 镜场'}
      ]}]};
      const data=typeof directory==='function'?await directory(url):directory;
      const body=typeof data==='string'?fs.readFileSync(data):JSON.stringify(data);
      return req.respond({status:200,contentType:mime['.json'],body});
    }
    if(!publicDemo && name==='single-scene' && typeof fixtures.get(name)==='function'){
      const response=await fixtures.get(name)(url);
      return req.respond({status:response.status,contentType:mime['.json'],body:JSON.stringify(response.body)});
    }
    if(!publicDemo && name==='single-scene' && !fixtures.has(name))
      return req.respond({status:422,contentType:mime['.json'],body:JSON.stringify({
        error:'当前镜场暂不能进行单车推演',issues:['镜场缺少可用路网，请核对主干道与清洗作业道。']
      })});
    if(!publicDemo && fixtures.has(name))
      return req.respond({status:200,contentType:mime['.json'],body:fs.readFileSync(fixtures.get(name))});
    // Read installed legacy fixtures in place on ECS when they are not
    // being changed by this candidate. Never expose them to a public build.
    if(!publicDemo && process.env.READ_INSTALLED_FIELDS==='1' &&
        (['delingha.json','delingha-aisle.json','delingha-50mw.json'].includes(name) ||
          ((swapOnly||trafficOnly||echoOnly||viewportOnly||cornerOnly) && name==='delingha-multi.json' && !fs.existsSync(path.join(root,name))))) {
      return req.respond({status:200,contentType:mime['.json'],body:fs.readFileSync('/opt/heliohelix/current/private/'+name)});
    }
    const file = path.resolve(root, name);
    if (!file.startsWith(root + path.sep) || !mime[path.extname(file)] || !fs.existsSync(file))
      return req.respond({status:404,body:'Not found'});
    const source = fs.realpathSync(file);
    if (!source.startsWith(root + path.sep) || !fs.statSync(source).isFile()) return req.abort();
    return req.respond({status:200,contentType:mime[path.extname(file)],body:fs.readFileSync(source)});
  });
}

async function metrics(page) {
  return page.evaluate(() => Object.fromEntries(['loaded','overlap','interference','refresh'].map(id => {
    const text = document.getElementById(id)?.textContent?.replace(/[,，\s]/g,'') || '';
    const number = text.match(/-?\d+(?:\.\d+)?/);
    return [id,number ? +number[0] : null];
  })));
}

async function inspectCanvas(page) {
  const canvas = await page.$('canvas');
  assert.ok(canvas,'WebGL canvas missing');
  const bytes = await canvas.screenshot();
  const result = await page.evaluate(async encoded => {
    const image = await createImageBitmap(new Blob([Uint8Array.from(atob(encoded),c => c.charCodeAt(0))],{type:'image/png'}));
    const sample = document.createElement('canvas');
    sample.width = 128; sample.height = 96;
    const context = sample.getContext('2d');
    context.drawImage(image,0,0,sample.width,sample.height);
    image.close();
    const rgba = context.getImageData(0,0,sample.width,sample.height).data;
    const buckets = new Set();
    let luma=0;
    for (let i=0; i<rgba.length; i+=4) {
      buckets.add(((rgba[i] >> 4) << 8) + ((rgba[i+1] >> 4) << 4) + (rgba[i+2] >> 4));
      luma+=.2126*rgba[i]+.7152*rgba[i+1]+.0722*rgba[i+2];
    }
    const gl = document.querySelector('canvas').getContext('webgl2');
    return {colorBuckets:buckets.size,meanLuma:Math.round(luma/(rgba.length/4)),renderer:gl && gl.getParameter(gl.RENDERER)};
  },Buffer.from(bytes).toString('base64'));
  assert.ok(result.renderer,'WebGL2 context missing');
  assert.ok(result.colorBuckets >= 12,'Scene lacks geometry / colour variation: '+JSON.stringify(result));
  return result;
}

async function exerciseSingle(page) {
  await page.waitForFunction(()=>!document.querySelector('#loadVehicle').disabled);
  await checkFixedDesign(page);
  if(designOnly)assert.equal(await page.$eval('#period',el=>el.value),'night');
  await checkSensorDefaults(page);
  await choose(page,modules);
  await load(page,modules);
  assert.match(await page.$eval('#source',el=>el.textContent),/1\.90 m/);
  await page.click('#washView');
  await page.waitForSelector('.mirror-labels span',{visible:true});
  await page.click('#layersToggle');
  await page.click('#showMirrorLabels');
  assert.ok(await page.$eval('.mirror-labels',el=>el.hidden));
  await page.click('#showMirrorLabels');
  await page.click('#layersClose');
  for(let i=0;i<=18;i++){
    await page.click('#trialSeek');
    await page.waitForFunction(()=>!document.querySelector('#trialResume').hidden &&
      parseFloat(document.querySelector('#trialTime').textContent)>0,{polling:250,timeout:90000});
    const stage=await page.evaluate(()=>{
      const text=id=>document.getElementById(id).textContent;
      return {completed:parseInt(text('trialCompleted')),time:text('trialTime'),phase:text('trialPhase'),
        labels:Array.from(document.querySelectorAll('.mirror-labels span'),el=>el.textContent)};
    });
    console.log(JSON.stringify(stage));
    assert.equal(stage.completed,i);
    if(i<18){
      assert.match(stage.phase,/已到擦镜位/);
      const metric=key=>page.$eval('#controller-nextMirror [data-metric="'+key+'"]',el=>el.textContent);
      assert.equal(await metric('approachPct'),'100%');
      const actual=parseFloat(await metric('measuredStandoff')),target=parseFloat(await metric('entryStandoff'));
      assert.ok(actual>0 && Math.abs(actual-target)<.05,'靠镜入刷位反馈与规划偏差过大');
      if(designOnly && i===17)assert.ok(actual<4);
    }
    if(i===17 || i===18){
      const label='.mirror-labels [data-last="true"][data-state="'+(i===17?'active':'done')+'"]';
      await page.waitForSelector(label,{visible:true,timeout:5000});
      assert.match(await page.$eval(label,el=>el.textContent),/18 .*末面/);
      await page.setViewport({width:1512,height:854,deviceScaleFactor:1});
      await page.screenshot({path:path.resolve('..',i===17?'aisle.png':'terminal.png')});
    }
  }
  assert.ok(await page.$eval('#missedMirrors',el=>el.hidden));
  const stats=await page.evaluate(()=>['trialTime','trialArea','trialEfficiency','trialTransfers','trialSpeed'].map(id=>document.getElementById(id).textContent));
  assert.ok(Math.abs(parseFloat(stats[2])-365.4*3600/parseFloat(stats[0]))<.1);
  if(designOnly){
    assert.equal(parseInt(stats[3]),17);
    assert.ok(parseFloat(stats[0])<500);
    assert.match(stats[4],/km\/h/);
    await page.setViewport({width:390,height:844,deviceScaleFactor:1});
    assert.ok(await page.evaluate(()=>document.documentElement.scrollHeight<=innerHeight+1 && document.documentElement.scrollWidth<=innerWidth+1));
    await page.screenshot({path:path.resolve('..','mobile.png')});
  }
  return {checked:18,stats};
}

async function main() {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(),'heliohelix-browser-'));
  let browser,page;
  const faults = [], failed = [];
  try {
    // The installed Sparticuz bundle supplies SwiftShader on headless ECS.
    const executablePath = process.env.CHROMIUM_EXECUTABLE || await chromium.executablePath();
    const args = chromium.args.filter(a => !['--single-process','--in-process-gpu','--disable-webgl','--disable-gpu'].includes(a));
    if (!args.some(a => a.startsWith('--use-angle='))) args.push('--use-gl=angle','--use-angle=swiftshader');
    args.push('--enable-webgl','--enable-unsafe-swiftshader');
    browser = await puppeteer.launch({executablePath,args,headless:true,userDataDir:temp,protocolTimeout:lightOnly?90000:960000});
    page = await browser.newPage();
    page.setDefaultTimeout(60000);
    page.on('pageerror',err => faults.push(String(err)));
    const responses = new Map();
    page.on('response',r => responses.set(new URL(r.url()).pathname,r.status()));
    page.on('requestfailed',r => {if (r.resourceType() !== 'image') failed.push(r.url()+': '+r.failure()?.errorText);});
    if (process.env.STAGE_DIR) await stageIntercept(page,process.env.STAGE_DIR);
    await page.setViewport(swapOnly||trafficOnly?{width:1200,height:900,deviceScaleFactor:1}:lightOnly?{width:1120,height:740,deviceScaleFactor:.5}:
      {width:viewportOnly||cornerOnly?1512:880,height:854,deviceScaleFactor:cornerScale});
    const start=new URL(base);
    if(!publicDemo)start.search=(swapOnly||trafficOnly||echoOnly||viewportOnly||cornerOnly)?'?scene=delingha-multi&facing=tower':'?scene=factory';
    // Old bookmarks must no longer override the vehicle or mark lanes as clean.
    if(missionOnly && !publicDemo){start.searchParams.set('task','find');start.searchParams.set('washed','west-58');}
    if(singleOnly)start.search='?scene=delingha-50mw&facing=tower&arm='+(designOnly?'efficient&period=night':'long');
    if(!lightOnly && !trafficOnly && !swapOnly)start.searchParams.set('task','continuous');
    if((swapOnly||trafficOnly) && !publicDemo)start.searchParams.set('task','find');
    const response=await page.goto(start.href,{waitUntil:'domcontentloaded'});
    assert.equal(response.status(),200);
    await checkBrand(page);
    const result=swapOnly?await exerciseSwap(page):trafficOnly?await exerciseTraffic(page):singleOnly?await exerciseSingle(page):lightOnly?await exerciseLight(page,responses):entryOnly?await exerciseEntry(page):cornerOnly?await exerciseCorners(page,temp):viewportOnly?await exerciseViewport(page,responses):
      echoOnly?await exerciseEcho(page,responses):await exerciseConsole(page,temp,responses);
    assert.deepEqual(faults,[]);
    assert.deepEqual(failed,[]);
    console.log(JSON.stringify({mode:process.env.STAGE_DIR?'staged':'https',url:page.url(),...result}));
  } catch(error) {
    if(page && (trafficOnly || swapOnly)) {
      const read=page.evaluate(()=>{
        const state={background:document.hidden,contextLost:document.querySelector('#canvas canvas')?.getContext('webgl2')?.isContextLost()};
        for(const id of ['trialTime','trialPhase','trialWaiting','trialCompleted','trafficStatus','trialSpeed',
          'trialRun','trialResume','dockPhase','dockEnergy','swapStock','message']) {
          const el=document.getElementById(id);
          if(el)state[id]={text:el.textContent,hidden:el.hidden,...el.dataset};
        }
        return state;
      }).catch(e=>String(e));
      const state=await Promise.race([read,new Promise(resolve=>setTimeout(()=>resolve('Renderer unresponsive'),5000).unref())]);
      console.error(JSON.stringify({state,faults,failed}));
    }
    throw error;
  } finally {
    if (browser) await browser.close();
    fs.rmSync(temp,{recursive:true,force:true});
  }
}

const modules=['navigation','nextMirror','bow','currentMirror','ground','telescope','armParallel','brushParallel'];
const trafficInputs={pedestrian:'#workers',meeting:'#manualTruck'};
const allModules=[...modules,'service',...Object.keys(trafficInputs)];
const cardSelector='#controllerCards article[data-module]';
const toolSelector='#controllerTools button[data-controller]';
const tool=id=>toolSelector+'[data-controller="'+id+'"]';
const card=id=>cardSelector+'[data-module="'+id+'"]';
const visible=(page,selector)=>page.evaluate(sel=>Boolean(document.querySelector(sel)?.getClientRects().length),selector);
async function checkBrand(page) {
  const result=await page.evaluate(async()=>{
    const full=document.querySelector('.mast .wordmark'),mark=document.querySelector('.stagebar .mark');
    const icon=document.querySelector('link[rel="icon"]');
    const visible=img=>img.getClientRects().length>0;
    const cutout=async img=>{
      await img.decode();
      const canvas=document.createElement('canvas');
      canvas.width=128;canvas.height=80;
      const ctx=canvas.getContext('2d');
      ctx.drawImage(img,0,0,128,80);
      const rgba=ctx.getImageData(0,0,128,80).data;
      let clear=0,orange=0,blue=0;
      for(let i=0;i<rgba.length;i+=4){
        if(!rgba[i+3])clear++;
        else if(rgba[i+3]>220 && rgba[i]-rgba[i+2]>100)orange++;
        else if(rgba[i+3]>220 && rgba[i+2]-rgba[i]>40)blue++;
      }
      return clear>500 && orange>500 && blue>500;
    };
    return {setup:visible(full)&&!visible(mark),icon:icon.href===mark.src && mark.src!==full.src,
      full:await cutout(full),mark:await cutout(mark)};
  });
  assert.deepEqual(result,{setup:true,icon:true,full:true,mark:true},'Expected transparent two-colour logos and the abbreviated favicon');
}
const cardIds=page=>page.$$eval(cardSelector,nodes=>nodes.map(node=>node.dataset.module));
const sensorDefaults={navigation:'multipath',nextMirror:'lidar',currentMirror:'gated',armParallel:'offset',brushParallel:'offset'};
async function checkSensorDefaults(page,root='#interactionOptions') {
  const models=await page.$$eval(root+' [data-model-name]',nodes=>Object.fromEntries(
    nodes.map(node=>[node.dataset.modelName,node.dataset.model])));
  for(const [id,model] of Object.entries(sensorDefaults))assert.equal(models[id],model,root+' '+id);
  return Object.fromEntries(Object.entries(models).filter(([name])=>!(name in trafficInputs)));
}

async function checkFixedDesign(page) {
  assert.equal(await page.$('#strokeMode,#washedRow,#washedLanes'),null);
  assert.match(await page.$eval('#strokeNote',el=>el.textContent),/1\.90 m.*3\.43 m.*5\.33 m.*外宽 3\.17 m.*415 mm/);
}

// Preserve the single-vehicle fixtures for the geometry and sensor regressions.
async function configureActors(page,ids) {
  await page.click('#environmentTab');
  if(!await visible(page,'#trafficRow'))return;
  for(const [id,selector] of Object.entries(trafficInputs)) {
    if(await page.$eval(selector,el=>el.checked)!==ids.includes(id))await page.click(selector);
  }
}

async function checkController(page,selected) {
  const expected=selected?[selected]:[];
  const state=await page.evaluate((tools,cards)=>({
    open:[...document.querySelectorAll(tools)].filter(el=>el.getAttribute('aria-expanded')==='true').map(el=>el.dataset.controller),
    shown:[...document.querySelectorAll(cards)].filter(el=>el.getClientRects().length).map(el=>el.dataset.module)
  }),toolSelector,cardSelector);
  assert.deepEqual(state,{open:expected,shown:expected});
}

async function showController(page,id) {
  if(!await visible(page,card(id)))await page.click(tool(id));
  await checkController(page,id);
}

async function exerciseSwap(page) {
  const scene=publicDemo?'factory':'delingha-multi';
  await page.waitForFunction(()=>!document.querySelector('#loadVehicle').disabled && document.querySelector('#swapDemo')?.disabled===false);
  assert.equal(await page.$eval('#scene',el=>el.value),scene);
  await page.click('#taskTab');
  assert.ok(await visible(page,'#swapDemo'));
  await page.evaluate(()=>{
    const files=new DataTransfer();
    const plan={source:'验收用配电时段',initialKWh:[20,50],fields:[
      {id:'场 A',intervals:[{fromS:0,toS:300,allocatedKW:70}]}
    ]};
    files.items.add(new File([JSON.stringify(plan)],'plan.json',{type:'application/json'}));
    const input=document.getElementById('storageFile');
    input.files=files.files;
    input.dispatchEvent(new Event('change',{bubbles:true}));
  });
  await page.waitForFunction(()=>document.querySelector('#storageNote').textContent.includes('满电 0 / 2'));
  await page.click('#storageReset');
  assert.match(await page.$eval('#storageNote',el=>el.textContent),/满电 1 \/ 1/);
  const trace=await checkDockSwap(page,'#swapDemo');
  return {scene,...trace};
}

async function checkDockSwap(page,startButton) {
  // Observe from before launch to catch even the short entry and departure
  // phases on the accelerated public and field demos.
  const monitor=await page.evaluateHandle(()=>{
    const el=id=>document.getElementById(id);
    const trace={phases:[],operations:[],capturing:false};
    const observer=new MutationObserver(()=>{
      const {phase,operation}=el('dockPhase').dataset;
      if(!phase || phase==='idle')return;
      if(phase!==trace.phases.at(-1))trace.phases.push(phase);
      if(operation && operation!==trace.operations.at(-1))trace.operations.push(operation);
      if(phase==='entry')trace.initial=el('dockEnergy').textContent;
      if(phase==='exit')trace.departure=el('dockEnergy').textContent;
      // Freeze the visible simulation while the new packs approach.
      if(!trace.capturing && phase==='swap' && ['b-insert','b-lift','b-support','b-lock'].includes(operation)) {
        trace.capturing=true;
        el('dockPause').click();
      }
    });
    observer.observe(el('dockPhase'),{attributes:true,attributeFilter:['data-phase','data-operation']});
    return {observer,trace};
  });
  try {
    await page.click(startButton);
    await page.waitForSelector('#dockLive',{visible:true});
    assert.ok(await page.$eval('#trialRun',el=>el.disabled));
    assert.ok(await visible(page,'#swapStock'));
    assert.equal(await visible(page,'#dockConnect'),false);
    await page.select('#dockRate','5');
    await page.waitForFunction(({trace})=>trace.capturing || trace.phases.includes('fault') || trace.phases.includes('complete'),
      {polling:100,timeout:210000},monitor);
    assert.match(await page.$eval('#dockPhase',el=>el.dataset.operation??''),/^b-/);
    assert.equal(await page.$eval('#dockPause',el=>el.textContent),'继续');
    assert.doesNotMatch(await page.$eval('#dockDetails',el=>el.textContent),/NaN|undefined/);
    if(swapOnly)await page.screenshot({path:path.resolve('..','swap.png')});
    await page.click('#dockPause');
    await page.waitForFunction(()=>['complete','fault'].includes(document.querySelector('#dockPhase').dataset.phase),
      {polling:200,timeout:210000});
    const trace=await monitor.evaluate(({trace})=>trace);
    assert.deepEqual(trace.phases,['entry','swap','exit','complete'],JSON.stringify(trace));
    const sequence=trace.operations.filter(v=>/^[ab]-/.test(v)).map(v=>v[0]).join('');
    assert.match(sequence,/^a+b+$/,JSON.stringify(trace));
    trace.energy=await page.$eval('#dockEnergy',el=>el.textContent);
    trace.stock=await page.$eval('#swapStock',el=>el.textContent);
    assert.match(trace.initial,/kWh/);
    for(const text of [trace.departure,trace.energy]) {
      assert.match(text,/kWh/);
      assert.match(text,/100(?:\.0+)?\s*%|240(?:\.0+)?\s*\/\s*240/);
    }
    assert.notEqual(trace.initial,trace.energy);
    assert.match(trace.stock,/kWh/);
    return trace;
  } finally {
    await monitor.evaluate(({observer})=>observer.disconnect());
    await monitor.dispose();
  }
}

// Exercise both encounters through the same controls as an operator. The
// observer catches short holds even when SwiftShader renders slowly on ECS.
async function exerciseTraffic(page) {
  await page.waitForFunction(()=>!document.querySelector('#loadVehicle').disabled);
  const scene=publicDemo?'factory':'delingha-multi';
  assert.equal(await page.$eval('#scene',el=>el.value),scene);
  assert.equal(await page.$('#washedRow,#washedLanes,#strokeMode'),null);
  if(!publicDemo)await checkFixedDesign(page);
  for(const selector of ['#environmentSetup #facingRow','#environmentSetup #periodRow',
    '#environmentSetup #trafficRow','#taskSetup #missionRow','#taskSetup #departureRow'])
    assert.ok(await page.$(selector),selector);
  await page.click('#taskTab');
  assert.ok(await visible(page,'#missionRow'));
  await page.click('#environmentTab');
  assert.equal(await page.$eval('#missionMode',el=>el.value),'find');
  const seed=await page.$eval('#trafficSeed',el=>el.valueAsNumber);
  assert.ok(Number.isInteger(seed) && seed>=1 && seed<=999999);
  for(const [id,selector] of Object.entries(trafficInputs)) {
    const state=()=>page.$eval('#interactionOptions input[value="'+id+'"]',el=>[el.checked,el.disabled]);
    assert.ok(await page.$eval(selector,el=>el.checked));
    assert.deepEqual(await state(),[true,false]);
    await page.click(selector);
    assert.deepEqual(await state(),[false,true]);
    await page.click(selector);
    assert.deepEqual(await state(),[true,false]);
  }
  await choose(page,allModules);
  const edit='#interactionOptions button[data-model-for="meeting"]';
  for(const [from,to] of [['priority','predictive'],['predictive','priority']]) {
    await page.click(edit);
    await page.waitForSelector('#modelDialog[open]',{visible:true});
    assert.equal(await page.$eval('#modelChoice',el=>el.value),from);
    assert.deepEqual(await page.select('#modelChoice',to),[to]);
    await page.click('#modelSave');
    await page.waitForSelector('#modelDialog',{hidden:true});
    assert.equal(await page.$eval('#interactionOptions [data-model-name="meeting"]',el=>el.dataset.model),to);
  }
  await page.evaluate(async()=>{
    await document.fonts.ready;
    document.querySelector('#setupControls').scrollTop=0;
    document.querySelector('#vehicleSetup .setup-body').scrollTop=0;
  });
  const capture=name=>page.screenshot({path:path.resolve('..','traffic-'+name+'.png')});
  await capture('setup');
  await load(page,allModules);
  await verifyLocked(page,allModules);
  for(const selector of [...Object.values(trafficInputs),'#trafficSeed','#interactionOptions input[value="pedestrian"]',
    '#interactionOptions input[value="meeting"]'])assert.ok(await page.$eval(selector,el=>el.disabled),selector);
  await page.select('#trialRate','10');
  const snapshot=()=>page.evaluate(()=>{
    const text=id=>document.getElementById(id).textContent;
    return {seconds:parseFloat(text('trialTime')),hold:document.getElementById('trafficStatus').dataset.hold,
      status:text('trafficStatus'),speed:text('trialSpeed'),washed:parseInt(text('trialCompleted')),phase:text('trialPhase')};
  });
  assert.ok(await visible(page,'#trafficView'));
  await page.click('#trafficView');
  const encounters=[];
  for(const [hold,id] of [['worker','pedestrian'],['manual','meeting']]) {
    await page.evaluate(hold=>{
      const status=document.getElementById('trafficStatus');
      const observer=new MutationObserver(()=>{
        if(status.dataset.hold!==hold)return;
        observer.disconnect();
        document.getElementById('trialRun').click();
      });
      observer.observe(document.getElementById('trialTime'),{childList:true});
    },hold);
    await page.click(encounters.length?'#trialResume':'#trialRun');
    await page.waitForFunction(()=>!document.querySelector('#trialResume').hidden,{polling:200,timeout:150000});
    const event=await snapshot();
    assert.equal(event.hold,hold,JSON.stringify(event));
    assert.equal(parseFloat(event.speed),0,JSON.stringify(event));
    assert.ok(await visible(page,'#trafficStatus'));
    await showController(page,id);
    assert.ok(parseInt(await page.$eval(card(id)+' [data-count]',el=>el.textContent))>0);
    event.decision=await page.$eval(card(id)+' [data-metric="trafficDecision"]',el=>el.textContent);
    event.range=await page.$eval(card(id)+' [data-metric="trackRange"]',el=>el.textContent);
    assert.ok(parseFloat(event.range)>=0,JSON.stringify(event));
    await capture(hold);
    encounters.push(event);
  }
  const last=encounters.at(-1);
  await page.click('#trialResume');
  await page.waitForFunction(before=>parseInt(document.querySelector('#trialCompleted').textContent)>before &&
    !['worker','manual'].includes(document.querySelector('#trafficStatus').dataset.hold),
    {polling:200,timeout:180000},last.washed);
  const resumed=await snapshot();
  assert.ok(resumed.seconds>last.seconds && resumed.washed>=1,JSON.stringify(resumed));
  return {scene,seed,encounters,resumed};
}

async function choose(page,ids) {
  await page.waitForSelector('#setupControls',{visible:true});
  await configureActors(page,ids);
  await page.click('#interactionTab');
  const options=await page.$$eval('#interactionOptions input',nodes=>nodes.map(node=>node.value));
  assert.deepEqual([...options].sort(),[...allModules].sort());
  for(const id of options) {
    const selector='#interactionOptions input[value="'+id+'"]';
    if(await page.$eval(selector,el=>el.checked)!==ids.includes(id)) await page.click(selector);
  }
}

async function load(page,ids) {
  await page.waitForFunction(()=>document.querySelector('#loadVehicle')?.disabled===false);
  await configureActors(page,ids);
  await page.click('#loadVehicle');
  await page.waitForFunction(()=>document.querySelector('#canvas canvas') || !document.querySelector('#message').hidden);
  if(!await page.$('#canvas canvas'))throw Error('Scene activation failed: '+await page.$eval('#message',el=>el.textContent));
  await page.waitForSelector('#canvas canvas',{visible:true});
  await page.waitForFunction(()=>!document.querySelector('#workbench').hidden &&
    !document.querySelector('#setupControls').getClientRects().length);
  assert.ok(await visible(page,'.stagebar .mark'));
  assert.ok(!await visible(page,'.mast .wordmark'));
  assert.deepEqual((await cardIds(page)).sort(),[...ids].sort(),'Active cards must exactly match the committed configuration');
  const tools=await page.$$eval(toolSelector,nodes=>nodes.map(node=>node.dataset.controller));
  assert.deepEqual(tools.sort(),[...ids].sort(),'Toolbar must exactly match enabled controllers');
  assert.equal(await page.$('#controllerTools :is([data-model-for],select,[aria-haspopup="dialog"],button:not([data-controller]))'),
    null,'The toolbar must only toggle cards, not offer separate model controls');
  const labels=await page.$$eval(toolSelector,nodes=>nodes.map(button=>{
    const id=button.dataset.controller;
    const small=button.querySelector('small[data-model-name="'+id+'"]');
    const summary=document.querySelector('#controllerCards [data-model-name="'+id+'"]');
    return small?.dataset.model && small.dataset.model===summary?.dataset.model &&
      small.textContent.trim() && small.textContent===summary.textContent ? id : null;
  }));
  assert.deepEqual(labels.sort(),[...ids].sort(),'Each tool must name its applied model');
  await checkController(page,null);
  for(const node of await page.$$(cardSelector)) {
    assert.ok(await node.$('[data-status]'));
    assert.ok(await node.$('[data-count]'));
    assert.ok(await node.$('[data-metric]'));
    const id=await node.evaluate(el=>el.dataset.module);
    assert.ok(await node.$('button[data-model-for="'+id+'"]'));
    assert.ok(await node.$('[data-model-name="'+id+'"][data-model]'));
  }
}

// Synthetic change events exercise the activation guards independently of disabled form controls.
async function verifyLocked(page,ids,provoke=false) {
  for(const selector of ['#scene','#period','#file','#interactionOptions input','#loadVehicle','#deleteScene','#restoreScenes']) {
    assert.equal(await visible(page,selector),false,'Configuration leaked into the active scene: '+selector);
  }
  assert.equal(await visible(page,'#exitScene'),true);
  assert.equal(await page.$('#distance,#prev,#next,#play,#repeat,#armPose,#armExtension'),null,'Open-loop actuator controls remain');
  if(provoke) {
    const stable=await page.evaluate(async ()=>{
      const original=document.querySelector('#canvas canvas');
      const source=document.querySelector('#sceneDescription').textContent;
      const select=document.querySelector('#scene'), check=document.querySelector('#interactionOptions input');
      const file=document.querySelector('#file'), load=document.querySelector('#loadVehicle');
      const transfer=new DataTransfer();
      transfer.items.add(new File([JSON.stringify({name:'未授权重载',route:[{x:0,y:0},{x:9,y:0}],mirrors:[]})],'changed.json',{type:'application/json'}));
      if(select){select.value=select.value==='factory'?'factory-small':'factory';select.dispatchEvent(new Event('change',{bubbles:true}));}
      if(check){check.checked=!check.checked;check.dispatchEvent(new Event('change',{bubbles:true}));}
      if(file){file.files=transfer.files;file.dispatchEvent(new Event('change',{bubbles:true}));}
      load?.dispatchEvent(new MouseEvent('click',{bubbles:true}));
      await new Promise(resolve=>setTimeout(resolve,150));
      return original===document.querySelector('#canvas canvas') && document.querySelector('#sceneDescription').textContent===source;
    });
    assert.ok(stable,'A stale configuration event replaced the running scene');
  }
  assert.deepEqual((await cardIds(page)).sort(),[...ids].sort());
}

async function unload(page) {
  await page.click('#exitScene');
  await page.waitForSelector('#setupControls',{visible:true});
  await page.waitForFunction(()=>!document.querySelector('#canvas canvas') && !document.querySelector('#loadVehicle').disabled);
  assert.equal(await visible(page,'#workbench'),false);
  assert.deepEqual(await cardIds(page),[],'Previous session card DOM survived unload');
  assert.equal(await page.$(toolSelector),null,'Toolbar buttons survived unload');
}

async function selectModel(page,value) {
  await page.click('#sceneTab');
  if(!await visible(page,'#scene'))await page.click('#otherTrials summary');
  await page.select('#scene',value);
  await page.waitForFunction(selected=>document.querySelector('#scene').value===selected &&
    !document.querySelector('#loadVehicle').disabled,{},value);
  assert.equal(new URL(page.url()).searchParams.get('scene')??(publicDemo?'factory':'delingha-multi'),value);
}

async function openNode(page,id) {
  const selector='[data-node="'+id+'"]';
  if(!await visible(page,selector)) await page.click('#sceneTreeToggle');
  await page.waitForSelector(selector,{visible:true});
  await page.click(selector);
  await page.waitForSelector('#inspector',{visible:true});
}

async function layoutMetrics(page) {
  const info=await page.evaluate(()=>{
    const canvas=document.querySelector('#canvas canvas').getBoundingClientRect();
    return {width:innerWidth,height:innerHeight,content:document.documentElement.scrollWidth,
      pageHeight:document.documentElement.scrollHeight,scrollY,
      canvasWidth:Math.round(canvas.width),canvasHeight:Math.round(canvas.height)};
  });
  assert.ok(info.content<=info.width+1 && info.pageHeight<=info.height+1 && info.scrollY===0,JSON.stringify(info));
  assert.ok(info.canvasWidth>=info.width*.73 && info.canvasHeight>=info.height*.40,JSON.stringify(info));
  return info;
}

async function checkLayers(page) {
  assert.equal(await visible(page,'#layerTools'),false);
  const before=await metrics(page);
  await page.click('#layersToggle');
  await page.waitForSelector('#layerTools',{visible:true});
  const placement=await page.evaluate(()=>{
    const viewport=document.querySelector('#viewport'), tools=document.querySelector('#layerTools');
    const a=viewport.getBoundingClientRect(), b=tools.getBoundingClientRect();
    return viewport.contains(tools) && b.left>=a.left-2 && b.right<=a.right+2 &&
      b.top>=a.top-2 && b.bottom<=a.bottom+2;
  });
  assert.ok(placement,'Layer controls must float inside the viewport');
  const resolutions=await page.$$eval('#resolution option',rows=>rows.map(el=>el.value));
  assert.ok(resolutions.includes('all') && resolutions.includes('0.5'));
  await page.select('#resolution','0.5');
  await page.click('#showCells');
  await page.click('#showFrustums');
  const sensors=await page.$$('#sensors input:checked');
  assert.ok(sensors.length>=3);
  for(const input of sensors) await input.click();
  assert.deepEqual(Object.fromEntries(Object.entries(await metrics(page)).filter(([key])=>key!=='refresh')),
    {loaded:before.loaded,overlap:before.overlap,interference:before.interference},'Layer display changed physical sensor registration');
  await page.click('#showCells');
  await page.click('#showFrustums');
  await page.click('#layersClose');
  assert.equal(await visible(page,'#layerTools'),false);
  return before;
}

async function runWash(page,ids,goal) {
  const samples=await page.evaluateHandle(()=>{
    const card=document.querySelector('#controllerCards [data-module="telescope"]');
    const sample=key=>card.querySelector('[data-metric="'+key+'"]').textContent.trim();
    const history={commands:new Set(),positions:new Set(),deployments:new Set(),velocity:false,lag:false,
      carryDistanceM:0,carrySamples:0,carryFault:null,heldJoints:null,previousCarry:null};
    const capture=()=>{
      if(!card.isConnected)return;
      for(const [set,key] of [[history.commands,'target'],[history.positions,'actual'],[history.deployments,'deployment']])set.add(sample(key));
      if(Math.abs(parseFloat(sample('target'))-parseFloat(sample('actual')))>.005)history.lag=true;
      const match=sample('velocity').match(/[-+−]?\d+(?:\.\d+)?/);
      if(match && Math.abs(Number(match[0].replace('−','-')))>0)history.velocity=true;
      const between=document.querySelector('#trialCompleted').title==='HX-M01';
      const firstTransfer=between && sample('transfer')==='HX-M01 → HX-M02';
      if(firstTransfer && sample('transferStage')==='停车缩回小臂' && history.heldJoints===null)
        history.heldJoints=sample('joints');
      if(!firstTransfer || sample('transferStage')!=='持臂移车'){history.previousCarry=null;return;}
      const joints=sample('joints'),hold=sample('jointHold'),actual=sample('actual');
      const [gap,limit]=sample('clearance').split(' / ').map(parseFloat);
      const [x,y]=document.querySelector('#controllerCards [data-module="navigation"] [data-metric="position"]').textContent.split(',').map(parseFloat);
      const area=document.querySelector('#trialArea').textContent.match(/累计\s*([\d.]+)/)?.[1];
      if(!history.carryFault && (actual!=='0.000 m（全缩）' || parseFloat(sample('target'))!==0 ||
        parseFloat(sample('velocity'))!==0 || parseFloat(sample('deployment'))!==100 ||
        hold!=='俯仰、回转保持' || joints!==history.heldJoints || !(limit>0 && gap>=limit) ||
        !Number.isFinite(x) || !Number.isFinite(y) || !area || history.previousCarry && area!==history.previousCarry.area)) {
        history.carryFault={actual,target:sample('target'),velocity:sample('velocity'),deployment:sample('deployment'),
          hold,joints,expectedJoints:history.heldJoints,gap,limit,x,y,area};
      }
      const previous=history.previousCarry;
      if(previous && (x!==previous.x || y!==previous.y)){
        history.carryDistanceM+=Math.hypot(x-previous.x,y-previous.y);
        history.carrySamples++;
      }
      history.previousCarry={x,y,area};
    };
    capture();
    const observer=new MutationObserver(capture);
    observer.observe(card,{subtree:true,childList:true,characterData:true});
    return {history,observer};
  });
  try {
    await page.select('#trialRate','10');
    await page.click('#trialRun');
    try {
      await page.waitForFunction(n=>parseInt(document.querySelector('#trialCompleted').textContent)>=n,
        {timeout:150000,polling:200},goal);
    } catch(error) {
      const state=await page.evaluate(()=>Object.fromEntries(['trialPhase','trialTime','trialWaiting','trialCompleted','trialArea','message'].map(id=>[id,document.getElementById(id).textContent])));
      throw new Error(error.message+' during closed-loop cleaning: '+JSON.stringify(state));
    }
    // The transport remains accessible while the viewport is rendering.
    await page.click('#trialRun');
    const paused=await page.$eval('#trialTime',el=>el.textContent);
    await new Promise(resolve=>setTimeout(resolve,250));
    assert.equal(await page.$eval('#trialTime',el=>el.textContent),paused);
    const completed=await page.$eval('#trialCompleted',el=>el.title.split('、').filter(Boolean));
    assert.ok(completed.length>=goal && new Set(completed).size===completed.length,JSON.stringify(completed));
    const trace=await samples.evaluate(({history})=>({commands:[...history.commands],positions:[...history.positions],deployments:[...history.deployments],moving:history.velocity,lag:history.lag,
      carryDistanceM:history.carryDistanceM,carrySamples:history.carrySamples,carryFault:history.carryFault,heldJoints:history.heldJoints}));
    assert.ok(trace.commands.length>1 && trace.positions.length>1 && trace.deployments.length>1 && trace.moving && trace.lag,
      'The controller must visibly command and advance the arm: '+JSON.stringify(trace));
    if(goal>=2) {
      assert.equal(trace.carryFault,null,'Invalid arm configuration during HX-M01 → HX-M02: '+JSON.stringify(trace.carryFault));
      assert.ok(trace.carrySamples>=2 && trace.carryDistanceM>1,
        'Expected chassis travel with zero slide stroke and both body-frame boom joints held: '+JSON.stringify(trace));
    }
    const counts=await page.$$eval(cardSelector,nodes=>nodes.map(node=>node.querySelector('[data-count]').textContent));
    assert.ok(counts.every(value=>Number((value.match(/[\d,，]+/)?.[0]??'0').replace(/[,，]/g,''))>0),JSON.stringify(counts));
    await verifyLocked(page,ids);
    assert.equal(await visible(page,'#trialRun'),false);
    assert.equal(await page.$eval('#trialResume',el=>el.textContent),'继续推演');
    await page.click('#trialResume');
    await page.waitForFunction(time=>parseFloat(document.querySelector('#trialTime').textContent)>time,{},parseFloat(paused));
    assert.equal(await visible(page,'#trialResume'),false);
    assert.equal(await page.$eval('#trialRun',el=>el.textContent),'暂停推演');
    assert.ok(await page.$eval('#trialCompleted',(el,ids)=>ids.every(id=>el.title.split('、').includes(id)),completed));
    await page.click('#trialRun');
    await page.click('#trialReset');
    assert.equal(await visible(page,'#trialRun'),true);
    assert.equal(await visible(page,'#trialResume'),false);
    await verifyLocked(page,ids);
    return {paused,completed,carryDistanceM:trace.carryDistanceM,carrySamples:trace.carrySamples,heldJoints:trace.heldJoints,telescopeStates:[trace.commands.length,trace.positions.length,trace.deployments.length]};
  } finally {
    await samples.evaluate(({observer})=>observer.disconnect());
    await samples.dispose();
  }
}

async function checkSceneList(page,fixture) {
  const options=()=>page.$$eval('#scene option',nodes=>nodes.map(n=>n.value));
  const selected=()=>page.$eval('#scene',el=>el.value);
  const ready=()=>page.waitForFunction(()=>!document.querySelector('#loadVehicle').disabled);
  const remove=async(cancel=false)=>{
    const old=await selected();
    if(!await visible(page,'#deleteScene'))await page.click('#otherTrials summary');
    await page.click('#deleteScene');
    await page.waitForSelector('#deleteDialog[open]');
    assert.match(await page.$eval('#deleteTitle',e=>e.textContent),/删除「.+」/);
    if(cancel) {
      await page.keyboard.press('Escape');
      await page.waitForSelector('#deleteDialog',{hidden:true});
      assert.equal(await selected(),old);
      return;
    }
    await page.click('#confirmDelete');
    await page.waitForFunction(id=>![...document.querySelector('#scene').options].some(o=>o.value===id),{},old);
    if((await options()).length)await ready();
  };
  // The unsuccessful file read above must have left the valid import selected.
  assert.equal(await selected(),'import');
  await selectModel(page,'factory');
  await page.select('#scene','import');
  await ready();
  assert.equal(new URL(page.url()).searchParams.has('scene'),false);
  await remove();
  assert.equal(await visible(page,'#restoreScenes'),false);
  const builtin=await options();
  await selectModel(page,'factory-service');
  await remove(true);
  await remove();
  const link=new URL('?scene=factory-service&embed=1&facing=tower#view',base);
  await page.goto(link.href,{waitUntil:'domcontentloaded'});
  await ready();
  assert.deepEqual(await options(),builtin.filter(id=>id!=='factory-service'));
  assert.match(await page.$eval('#sceneNotice',e=>e.textContent),/已从此浏览器删除/);
  assert.notEqual(new URL(page.url()).searchParams.get('scene'),'factory-service');
  assert.equal(new URL(page.url()).searchParams.get('embed'),'1');
  assert.equal(new URL(page.url()).hash,'#view');
  for(const id of await options())await remove();
  assert.equal(await visible(page,'#emptyScenes'),true);
  assert.equal(await page.$eval('#loadVehicle',el=>el.disabled),true);
  assert.equal(new URL(page.url()).searchParams.has('scene'),false);
  assert.equal(new URL(page.url()).searchParams.has('facing'),false);
  await page.click('#sceneTab');
  await (await page.$('#file')).uploadFile(fixture);
  await ready();
  assert.deepEqual(await options(),['import']);
  await remove();
  await page.click('#restoreScenes');
  await ready();
  assert.deepEqual(await options(),builtin);
  assert.equal(await selected(),builtin[0]);
  await page.reload({waitUntil:'domcontentloaded'});
  await ready();
  assert.deepEqual(await options(),builtin);
  assert.equal(await visible(page,'#restoreScenes'),false);
}

// Exercise the right-hand strip with real pointer events. A hidden controller
// keeps receiving telemetry, but only the requested one may occupy the view.
async function exerciseViewport(page,responses) {
  const scene=publicDemo?'factory':'delingha-multi',ids=[...modules,'service'];
  const frames=()=>page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));
  const fit=async selected=>{
    await frames();
    await checkController(page,selected);
    const size=await layoutMetrics(page);
    const issues=await page.evaluate((button,panel,models)=>{
      const problems=[];
      const bounds=selector=>{
        const el=document.querySelector(selector),r=el.getBoundingClientRect();
        if(!r.width || !r.height || r.top< -1 || r.left< -1 || r.right>innerWidth+1 || r.bottom>innerHeight+1)
          problems.push(selector+' clipped');
        return r;
      };
      const view=bounds('#canvas canvas'),tools=bounds('#toolRail');
      if(tools.left<view.left+view.width*.60)problems.push('tools not on right');
      for(const target of document.querySelectorAll(models)) {
        const tag=target.querySelector('small'),r=tag.getBoundingClientRect();
        if(!r.width || !r.height || r.left<tools.left-1 || r.right>tools.right+1 ||
          r.top<tools.top-1 || r.bottom>tools.bottom+1 || tag.scrollWidth>tag.clientWidth+1 ||
          tag.scrollHeight>tag.clientHeight+1 || !target.contains(document.elementFromPoint(r.left+r.width/2,r.top+r.height/2)))
          problems.push(target.dataset.controller+' model label clipped or obscured');
      }
      const play=document.querySelector('#trialRun').hidden?'#trialResume':'#trialRun';
      for(const selector of [button,'#exitScene','#trialRate','#trialReset',play]) {
        const r=bounds(selector);
        const target=document.querySelector(selector);
        if(!target.disabled && !target.contains(document.elementFromPoint(r.left+r.width/2,r.top+r.height/2)))
          problems.push(selector+' obscured');
      }
      if(panel) {
        bounds(panel+' button[data-model-for]');
        const r=bounds('#controllerCards');
        if(r.right>tools.left+1)problems.push('card covers toolbar');
      }
      return problems;
    },tool(selected??'navigation'),selected?card(selected):null,toolSelector);
    assert.deepEqual(issues,[],JSON.stringify({size,selected,issues}));
    return size;
  };
  await page.waitForFunction(()=>!document.querySelector('#loadVehicle').disabled);
  assert.equal(await page.$eval('#scene',el=>el.value),scene);
  assert.equal(responses.get(base.pathname+'delingha-multi.json'),publicDemo?undefined:200);
  await choose(page,ids);
  await load(page,ids);
  await verifyLocked(page,ids);
  await page.evaluate(()=>document.fonts.ready);
  const canvas=await page.$('#canvas canvas');
  const checkNavigation=async model=>{
    assert.ok(await canvas.evaluate(el=>el===document.querySelector('#canvas canvas')),'Changing model reloaded WebGL');
    const expected=model==='ideal'?'轮速惯导递推':'RTK 镜面多径';
    for(const parent of [tool('navigation'),card('navigation')]) {
      const current=await page.$eval(parent+' [data-model-name="navigation"]',el=>[el.dataset.model,el.textContent.trim()]);
      assert.deepEqual(current,[model,expected]);
    }
  };
  const toggleByLabel=async selected=>{
    await page.click(tool('navigation')+' small[data-model-name="navigation"]');
    assert.equal(await visible(page,'#modelDialog'),false,'Model labels must only toggle the card');
    await checkController(page,selected);
  };
  const editNavigation=async (from,to,started)=>{
    await showController(page,'navigation');
    await page.click(card('navigation')+' button[data-model-for="navigation"]');
    await page.waitForSelector('#modelDialog[open]',{visible:true});
    assert.equal(await visible(page,'#modelLock'),started);
    assert.deepEqual(await page.$eval('#modelChoice',el=>[el.disabled,el.value]),[false,from]);
    await page.select('#modelChoice',to);
    await checkNavigation(from);
  };
  await toggleByLabel('navigation');
  await checkSensorDefaults(page,'#controllerTools');
  // The old ideal baseline is now an explicit opt-in comparison.
  await editNavigation('multipath','ideal',false);
  await page.click('#modelSave');
  await page.waitForSelector('#modelDialog',{hidden:true});
  await checkNavigation('ideal');
  await editNavigation('ideal','multipath',false);
  assert.equal(await page.$eval('#modelDialog [data-parameter="amplitude"]',el=>el.disabled),false);
  if(process.env.SELECTOR_SCREENSHOT)await page.screenshot({path:process.env.SELECTOR_SCREENSHOT});
  await page.click('#modelSave');
  await page.waitForSelector('#modelDialog',{hidden:true});
  await checkNavigation('multipath');
  await toggleByLabel(null);
  const desktop=await fit(null);
  if(process.env.VIEWPORT_SCREENSHOT)await page.screenshot({path:process.env.VIEWPORT_SCREENSHOT});
  for(const id of ids)await showController(page,id);
  assert.deepEqual(await fit('service'),desktop,'Opening a tool resized the scene');
  await page.click(tool('service'));
  await checkController(page,null);

  await page.select('#trialRate','5');
  await page.click('#trialRun');
  await showController(page,'navigation');
  const clock=()=>page.$eval('#trialTime',el=>parseFloat(el.textContent));
  const advance=t=>page.waitForFunction(time=>parseFloat(document.querySelector('#trialTime').textContent)>time,{},t);
  await advance(1);
  await fit('navigation');
  const echoRow=card('navigation')+' [data-metric="echoes"]';
  assert.ok(await visible(page,echoRow));
  assert.match(await page.$eval(echoRow,el=>el.textContent),/\d/);
  const start=await clock();
  await showController(page,'telescope');
  await advance(Math.max(12,start));
  await page.click('#trialRun');
  const paused=await clock();
  await fit('telescope');
  if(process.env.VIEWPORT_CARD_SCREENSHOT)await page.screenshot({path:process.env.VIEWPORT_CARD_SCREENSHOT});
  await page.click(card('telescope')+' [data-model-for="telescope"]');
  await page.waitForSelector('#modelDialog[open]',{visible:true});
  assert.ok(await visible(page,'#modelLock'));
  assert.equal(await page.$eval('#modelChoice',el=>el.disabled),false);
  await page.keyboard.press('Escape');
  await page.waitForSelector('#modelDialog',{hidden:true});
  await checkController(page,'telescope');
  await page.keyboard.press('Escape');
  await checkController(page,null);
  assert.equal(await page.evaluate(()=>document.activeElement.dataset.controller),'telescope');
  assert.equal(await clock(),paused);
  await editNavigation('multipath','ideal',true);
  await page.click('#modelCancel');
  await checkNavigation('multipath');
  assert.equal(await clock(),paused);
  await page.click('#trialResume');
  await advance(paused);
  await page.click('#trialRun');
  await showController(page,'service');
  await page.click('#layersToggle');
  await page.waitForSelector('#layerTools',{visible:true});
  await checkController(page,null);
  await page.click('#layersClose');
  await openNode(page,'field');
  assert.ok(await visible(page,'#loaded'));
  assert.equal(await visible(page,'#treePanel'),false);
  await page.click('#treeBack');
  await page.waitForSelector('#treePanel',{visible:true});
  await page.click('#treeClose');
  if(!publicDemo) {
    if(!await visible(page,'#fieldMapCanvas'))await page.click('#fieldMapToggle');
    await page.click('#fieldMapExpand');
    await page.waitForSelector('#fieldMap.expanded',{visible:true});
    await page.click('#fieldMapExpand');
  }

  const layouts=[desktop];
  for(const [width,height] of [[880,854],[390,844]]) {
    await page.setViewport({width,height,deviceScaleFactor:1});
    const collapsed=await fit(null);
    await showController(page,'service');
    assert.deepEqual(await fit('service'),collapsed);
    if(width===390 && process.env.VIEWPORT_MOBILE_SCREENSHOT)
      await page.screenshot({path:process.env.VIEWPORT_MOBILE_SCREENSHOT});
    await page.click(tool('service'));
    await checkController(page,null);
    layouts.push(collapsed);
  }
  const beforeReset=await clock();
  await editNavigation('multipath','ideal',true);
  for(const accept of [false,true]) {
    let kind;
    const respond=dialog=>{
      kind=dialog.type();
      return accept?dialog.accept():dialog.dismiss();
    };
    page.once('dialog',respond);
    // A synchronous click returns after the native confirmation was answered.
    try {await page.$eval('#modelSave',button=>button.click());}
    finally {page.off('dialog',respond);}
    assert.equal(kind,'confirm','A started trial requires explicit reset confirmation');
    if(!accept) {
      assert.ok(await visible(page,'#modelDialog'));
      await checkNavigation('multipath');
      assert.equal(await clock(),beforeReset);
    }
  }
  await page.waitForSelector('#modelDialog',{hidden:true});
  await checkNavigation('ideal');
  assert.equal(await clock(),0);
  assert.ok(await visible(page,'#trialRun'));
  await showController(page,'navigation');
  assert.equal(await visible(page,echoRow),false);
  await unload(page);
  const subset=['navigation','ground'];
  await choose(page,subset);
  await load(page,subset);
  await showController(page,'ground');
  await fit('ground');
  await page.click(card('ground')+' button.close');
  await checkController(page,null);
  await unload(page);
  return {scene,tools:ids.length,subset,paused,layouts};
}

// HELIOHELIX_LIGHT=1 uses the same scene and first wash entry twice. The
// fresh profile gives the day baseline, the night reload simulates an upgrade.
async function exerciseLight(page,responses) {
  const scene=publicDemo?'factory':'delingha-multi',ids=[...modules,'service'],results={};
  for(const period of missionOnly?['day']:['day','night']) {
    const night=period==='night';
    if(night) {
      await unload(page);
      await page.evaluate(source=>{
        const prefix='heliohelix.'+document.body.dataset.edition+'.models.';
        localStorage.removeItem(prefix+'v2.'+source);
        localStorage.setItem(prefix+'v1.'+source,JSON.stringify({
          navigation:{model:'ideal'},nextMirror:{model:'instant'},currentMirror:{model:'all'},
          armParallel:{model:'exact'},brushParallel:{model:'exact'},bow:{model:'margin',marginMm:84},
          ground:{model:'standard'},telescope:{model:'servo'},service:{model:'scene'}
        }));
      },scene);
      await page.click('#environmentTab');
      await page.select('#period','night');
      assert.equal(new URL(page.url()).searchParams.get('period'),'night');
      assert.equal((await page.reload({waitUntil:'domcontentloaded'})).status(),200);
    }
    await page.waitForFunction(()=>!document.querySelector('#loadVehicle').disabled);
    assert.equal(await page.$eval('#scene',el=>el.value),scene);
    if(!publicDemo)await checkFixedDesign(page);
    assert.equal(responses.get(base.pathname+'delingha-multi.json'),publicDemo?undefined:200);
    assert.deepEqual(await page.$eval('#period',el=>[el.value,el.disabled]),[period,false]);
    await page.click('#interactionTab');
    let models=await checkSensorDefaults(page);
    if(!night){
      await page.click('#interactionOptions button[data-model-for="nextMirror"]');
      const ratio='#modelDialog [data-parameter="approachPct"]';
      await page.waitForSelector(ratio,{visible:true});
      assert.equal(await page.$eval(ratio,el=>el.valueAsNumber),100);
      await page.$eval(ratio,el=>{el.value='50';el.dispatchEvent(new Event('input'));});
      await page.select('#modelChoice','mmwave');
      assert.equal(await page.$eval(ratio,el=>el.valueAsNumber),50);
      await page.click('#modelCancel');
      await page.waitForSelector('#modelDialog',{hidden:true});
    }
    if(night) {
      assert.equal(models.bow,'margin','Migration discarded a non-default sensor setting');
      assert.deepEqual(await page.evaluate(source=>{
        const prefix='heliohelix.'+document.body.dataset.edition+'.models.';
        return [localStorage.getItem(prefix+'v1.'+source),JSON.parse(localStorage.getItem(prefix+'v2.'+source))];
      },scene),[null,{bow:{model:'margin',marginMm:84}}]);
      await page.click('#interactionOptions button[data-model-for="bow"]');
      assert.equal(await page.$eval('#modelDialog [data-parameter="marginMm"]',el=>el.valueAsNumber),84);
      // Compare the two periods with identical sensors and trigger margins.
      await page.select('#modelChoice',results.day.models.bow);
      await page.click('#modelSave');
      await page.waitForSelector('#modelDialog',{hidden:true});
      models=await checkSensorDefaults(page);
      assert.deepEqual(models,results.day.models);
    }
    await choose(page,ids);
    assert.equal(await page.$eval('#missionMode',el=>el.value),'find');
    if(missionOnly && !publicDemo) {
      assert.match(await page.$eval('#missionNote',el=>el.textContent),/58 环.*5 面/);
    }
    await page.click('#openFeedback');
    await page.waitForSelector('#feedbackDialog[open]');
    await page.click('[data-preset-feedback="range"]');
    assert.ok(await page.$eval('[data-feedback="rangeOffline"]',el=>el.checked));
    await page.click('#feedbackDefaults');
    await page.click('#feedbackSave');
    await page.waitForSelector('#feedbackDialog',{hidden:true});
    await load(page,ids);
    for(const id of ['period','missionMode','openFeedback'])assert.ok(await page.$eval('#'+id,el=>el.disabled),id);
    assert.match(await page.$eval('#periodLabel',el=>el.textContent),night?/夜间/:/白昼/);
    assert.deepEqual(await checkSensorDefaults(page,'#controllerTools'),models);
    await page.click('#trialSeek');
    await page.waitForFunction(()=>!document.querySelector('#trialResume').hidden &&
      parseFloat(document.querySelector('#trialTime').textContent)>0,{polling:200,timeout:90000});
    const state=await page.evaluate(()=>{
      const text=id=>document.getElementById(id).textContent;
      const metric=key=>document.querySelector('[data-metric="'+key+'"]').textContent;
      return {phase:text('trialPhase'),time:parseFloat(text('trialTime')),completed:parseInt(text('trialCompleted')),
        mirror:metric('observed'),echo:metric('echoMirror'),lockM:parseFloat(metric('lockAhead')),
        peakError:metric('peakErrorM'),budget:metric('estimate')};
    });
    assert.match(state.phase,/已到擦镜位/,JSON.stringify(state));
    assert.equal(state.completed,0);
    assert.equal(await page.$eval('[data-metric="approachPct"]',el=>el.textContent),'100%');
    assert.ok(state.lockM>0 && state.mirror!=='—' && state.mirror===state.echo,JSON.stringify(state));
    assert.match(state.peakError,/\d/);
    const {meanLuma}=await inspectCanvas(page);
    await page.screenshot({path:path.resolve('..',period+'.png')});
    results[period]={...state,meanLuma,models};
    if(missionOnly) {
      const progress=await page.$eval('#routeProgress',el=>el.textContent);
      if(!publicDemo)assert.match(progress,/58 环.*5 面/);
      // Stop on a frame with actual contact and nonzero measured coverage.
      // Drive the same resume control as the operator.
      await page.select('#trialRate','10');
      await page.evaluate(()=>{
        const area=document.querySelector('#trialArea');
        const observer=new MutationObserver(()=>{
          if(parseFloat(area.textContent)<25)return;
          observer.disconnect();
          document.querySelector('#trialRun').click();
        });
        observer.observe(area,{childList:true});
      });
      await page.click('#trialResume');
      await page.waitForFunction(()=>parseFloat(document.querySelector('#trialArea').textContent)>=25 &&
        !document.querySelector('#trialResume').hidden,{polling:250,timeout:90000});
      state.wiping=await page.$eval('#trialArea',el=>el.textContent);
      await page.setViewport({width:1512,height:854,deviceScaleFactor:1});
      await page.click(tool('navigation'));
      await page.screenshot({path:path.resolve('..','mission.png')});
      await page.click('#signalsToggle');
      await page.click('[data-signal-view]');
      assert.equal(await page.$eval('[data-signal-view]',el=>el.getAttribute('aria-pressed')),'true');
      await page.screenshot({path:path.resolve('..','fusion.png')});
      return {scene,progress,...state};
    }
  }
  assert.equal(results.day.mirror,results.night.mirror);
  assert.ok(results.night.meanLuma<results.day.meanLuma,JSON.stringify(results));
  return {scene,...results};
}

async function exerciseEntry(page) {
  const ids=[...modules,'service'],results=[];
  await page.waitForFunction(()=>!document.querySelector('#loadVehicle').disabled);
  await choose(page,ids);
  await page.click('#taskTab');
  assert.equal(await visible(page,'#departureRow'),!publicDemo);
  if(!publicDemo) {
    assert.equal(await page.$eval('#departureMode',el=>el.value),'exercise');
    await page.select('#departureMode','normal');
    assert.match(await page.$eval('#departureNote',el=>el.textContent),/10,000 L.*96 kWh/);
    if(process.env.SETUP_SCREENSHOT)await page.screenshot({path:process.env.SETUP_SCREENSHOT});
  }
  for(const mode of publicDemo?['factory']:['normal','exercise']){
    if(mode==='exercise'){
      await page.click('#taskTab');
      await page.select('#departureMode','exercise');
      await page.click('#environmentTab');
      await page.select('#mirrorFacing','road');
      await page.select('#mirrorFacing','tower');
      assert.match(await page.$eval('#departureNote',el=>el.textContent),/610 L.*33 kWh/);
    }
    await load(page,ids);
    assert.ok(await page.$eval('#departureMode',el=>el.disabled));
    const rate=await page.$eval('#trialRate',el=>el.value);
    await page.setViewport({width:390,height:844,deviceScaleFactor:.5});
    assert.ok(await page.$eval('.trial-actions',el=>el.scrollWidth<=el.clientWidth+1));
    await page.setViewport({width:1512,height:854,deviceScaleFactor:cornerScale});
    const trace=await page.evaluateHandle(()=>{
      const result={direct:false};
      const watch=new MutationObserver(()=>{
        if(document.querySelector('#routeProgress').textContent.includes('接续 第 59 环入口'))result.direct=true;
      });
      watch.observe(document.querySelector('#routeProgress'),{childList:true});
      return {result,watch};
    });
    let previous=0;
    for(let k=0;k<(publicDemo?2:6);k++){
      await page.click('#trialSeek');
      await page.waitForFunction(time=>parseFloat(document.querySelector('#trialTime').textContent)>time &&
        !document.querySelector('#trialResume').hidden,{polling:100,timeout:180000},previous);
      const state=await page.evaluate(()=>{
        const text=id=>document.getElementById(id).textContent;
        const read=key=>parseFloat(document.querySelector('[data-metric="'+key+'"]').textContent);
        return {phase:text('trialPhase'),time:parseFloat(text('trialTime')),completed:parseInt(text('trialCompleted')),
          stops:read('completedStops'),odometer:read('odometer'),rate:document.querySelector('#trialRate').value};
      });
      console.log('arrival',mode,k+1,state.time,state.odometer,state.stops,state.phase);
      assert.match(state.phase,/已到擦镜位/,JSON.stringify(state));
      assert.equal(state.rate,rate);
      assert.equal(state.completed,k);
      assert.equal(state.stops,k===5 && mode==='exercise'?2:0);
      previous=state.time;
      if(!publicDemo && k===5) {
        assert.ok(state.odometer<(mode==='normal'?95:495),JSON.stringify(state));
        assert.match(await page.$eval('#trialTitle',el=>el.textContent),/59 环/);
        if(mode==='exercise' && process.env.ENTRY_SCREENSHOT) {
          await showController(page,'service');
          await page.screenshot({path:process.env.ENTRY_SCREENSHOT});
        }
      }
      if(k===(publicDemo?1:5))results.push({mode,...state});
    }
    assert.equal(await trace.evaluate(({result,watch})=>{watch.disconnect();return result.direct;}),mode==='exercise');
    await trace.dispose();
    await page.click('#trialResume');
    await page.waitForFunction(time=>parseFloat(document.querySelector('#trialTime').textContent)>time,{},previous);
    await page.click('#trialRun');
    await page.click('#trialReset');
    await unload(page);
  }
  await choose(page,['navigation']);
  await load(page,['navigation']);
  assert.equal(await visible(page,'#trialSeek'),false);
  return {results};
}

// Exercise both measured approaches through the same dialog an operator uses.
async function exerciseCorners(page,temp) {
  const ids=[...modules,'service'];
  await page.waitForFunction(()=>!document.querySelector('#loadVehicle').disabled);
  await choose(page,ids);
  await load(page,ids);
  const value=key=>page.$eval('[data-metric="'+key+'"]',el=>el.textContent);
  const result={};
  for(const model of ['lidar','mmwave']) {
    await showController(page,'nextMirror');
    await page.click(card('nextMirror')+' button[data-model-for]');
    await page.waitForSelector('#modelDialog[open]');
    const initial=await page.$eval('#modelChoice',el=>el.value);
    await page.select('#modelChoice',model);
    const keys=model==='lidar'?['frontMm','backMm','sideMm','sideWidthMm','tapeClearPct']:['diameterMm','referenceRangeM','reflectorLossDb'];
    keys.push('mirrorCleanPct');
    if(model==='lidar') {
      const condition='[data-parameter="mirrorCleanPct"]';
      await page.$eval(condition,el=>{el.value='80';el.dispatchEvent(new Event('input'));});
      await page.select('#modelChoice','mmwave');
      assert.equal(await page.$eval(condition,el=>el.valueAsNumber),80);
      await page.select('#modelChoice','lidar');
      await page.$eval(condition,el=>{el.value='100';el.dispatchEvent(new Event('input'));});
    }
    for(const key of keys)assert.ok(await visible(page,'[data-parameter="'+key+'"]'));
    if(model==='lidar' && process.env.TAPE_SCREENSHOT)await page.screenshot({path:process.env.TAPE_SCREENSHOT});
    await page.click(initial===model?'#modelCancel':'#modelSave');
    await page.waitForSelector('#modelDialog',{hidden:true});
    assert.equal(await page.$eval(tool('nextMirror')+' small',el=>el.dataset.model),model);
    await page.select('#trialRate','1');
    await page.click('#trialRun');
    await page.waitForFunction(()=>parseFloat(document.querySelector('[data-metric="lockAhead"]').textContent)>0);
    await page.click('#trialRun');
    const ahead=parseFloat(await value('lockAhead'));
    assert.ok(ahead>(publicDemo?5:10));
    if(model==='lidar' && !publicDemo)assert.ok(parseFloat(await value('lockSide'))>0);
    assert.equal(await visible(page,'[data-metric="cornerFaces"]'),model==='lidar');
    assert.equal(await visible(page,'[data-metric="cornerOmni"]'),model==='mmwave');
    assert.ok(parseFloat(await value('cornerLateral'))>0);
    const capture=process.env[model.toUpperCase()+'_SCREENSHOT'];
    if(capture)await page.screenshot({path:capture});
    await showController(page,'service');
    assert.equal(await value('admission'),'已放行');
    if(!publicDemo)assert.match(await value('lane'),/58 环.*5 面/);
    result[model]={ahead,lateral:await value('cornerLateral'),corners:await value('cornerCount'),lane:await value('lane'),need:await value('required')};
    if(model==='lidar' && process.env.BUDGET_SCREENSHOT)await page.screenshot({path:process.env.BUDGET_SCREENSHOT});
    result[model].history=await checkSignalHistory(page,model);
    await page.click('#trialReset');
    assert.ok(await visible(page,'.signal-empty'));
    await page.keyboard.press('Escape');
    assert.equal(await visible(page,'#signalPanel'),false);
  }
  await unload(page);
  // A short, open test aisle reaches its endpoint even on a software renderer.
  const replay=path.join(temp,'repeat.json');
  fs.writeFileSync(replay,JSON.stringify({
    geometry:{roads:[{id:'r',width_m:5,points:[{x:0,y:0},{x:28,y:0}]}],
      mirrors:[{id:'wall',x:15,y:6,stationM:15}]}
  }));
  await page.click('#sceneTab');
  await (await page.$('#file')).uploadFile(replay);
  await page.waitForFunction(()=>document.querySelector('#scene').value==='import');
  await page.setViewport({width:880,height:720,deviceScaleFactor:.5});
  await checkStoppedTrial(page,['navigation']);
  return result;
}

async function checkSignalHistory(page,model) {
  // Record with the panel closed. Inspect an actual earlier frame after pause.
  await page.select('#trialRate','10');
  await page.click('#trialResume');
  await page.waitForFunction(()=>parseFloat(document.querySelector('#trialTime').textContent)>24);
  await page.click('#trialRun');
  await page.click('#signalsToggle');
  await checkController(page,null);
  const seek='.signal-seek input',toggle='.signal-filters button';
  const count=await page.$eval(seek,el=>Number(el.max)+1);
  assert.ok(count>=48);
  assert.equal(await page.$$eval('.signal-plots canvas',nodes=>nodes.filter(n=>n.clientWidth>100 && n.clientHeight>30).length),8);
  assert.equal(await visible(page,'.signal-time-axis'),true);
  assert.match(await page.$eval('.signal-note',el=>el.textContent),model==='lidar'?/胶带有效面积/:/反射器损耗/);
  await page.$eval(seek,el=>{el.value='0';el.dispatchEvent(new Event('input'));});
  assert.match(await page.$eval('.signal-seek b',el=>el.textContent),/回看 0.1 s/);
  const values=await page.$$eval('.signal-plots [data-signal]',els=>
    Object.fromEntries(els.map(el=>[el.dataset.signal,parseFloat(el.textContent)])));
  assert.ok(values.rawPoints>=values.usedPoints && values.usedPoints>=values.targetPoints && values.targetPoints>0);
  assert.ok(values.clarityPct>0 && values.clarityPct<=100 && values.marginDb>=0);
  assert.ok(values.lateralM>0 && Math.abs(values.lateralM-values.trueLateralM)<.002);
  assert.equal(values.armExtensionM,0);
  assert.equal(await page.$eval('[data-signal="measuredGapErrorMm"]',el=>el.textContent),'—');
  assert.ok(values.sensorCells>0 && values.markerCells>=values.hitCells && values.hitCells>0);
  await page.select('[aria-label="时段"]','0');
  const receiver='.signal-filters select[aria-label="传感器"]';
  await page.select(receiver,await page.$eval(receiver,el=>el.options[1].value));
  assert.equal(await page.$eval('[data-signal="sensorCells"]',el=>parseFloat(el.textContent)),1);
  await page.select(receiver,'');
  await page.hover('.signal-plots canvas');
  assert.match(await page.$eval('.signal-seek b',el=>el.textContent),/预览/);
  await page.click('.signal-plots canvas');
  assert.match(await page.$eval('.signal-seek b',el=>el.textContent),/回看/);
  await page.mouse.move(10,10);
  const servo=await page.$eval(seek,el=>{
    const get=key=>parseFloat(document.querySelector('[data-signal="'+key+'"]').textContent);
    let lag=false;
    for(let i=1;i<=Number(el.max);i++) {
      el.value=String(i);el.dispatchEvent(new Event('input'));
      if(get('armTargetExtensionM')-get('armExtensionM')>.015)lag=true;
      const error=get('measuredGapErrorMm');
      if(lag && Math.abs(error)<2 && get('armExtensionM')>.01 && get('parallelErrorRad')<1 &&
        document.querySelector('.signal-state').textContent.includes('稳定刷洗'))return {lag,error};
    }
    return null;
  });
  assert.ok(servo,'Missing command lag or settled brush contact');
  if(model==='lidar' && process.env.SIGNAL_SCREENSHOT)await page.screenshot({path:process.env.SIGNAL_SCREENSHOT});
  await page.click(toggle);
  assert.ok(await visible(page,'.signal-spatial canvas'));
  assert.match(await page.$eval('.signal-faces',el=>el.textContent),model==='lidar'?/正面.*背面.*侧面/:/全向角反射器/);
  assert.match(await page.$eval('.signal-spatial select',el=>el.value),/^16\//);
  await page.click('.signal-spatial canvas');
  assert.match(await page.$eval('.signal-spatial p',el=>el.textContent),/格心 XYZ/);
  if(model==='mmwave' && process.env.VOXEL_SCREENSHOT)await page.screenshot({path:process.env.VOXEL_SCREENSHOT});
  await page.click(toggle);
  await page.click('.signal-seek button');
  assert.equal(await page.$eval(seek,el=>el.value===el.max),true);
  await page.setViewport({width:390,height:854,deviceScaleFactor:1});
  assert.ok(await page.$eval('#signalPanel',el=>el.getBoundingClientRect().left>=0 &&
    el.scrollWidth<=el.clientWidth+1 && document.documentElement.scrollHeight<=innerHeight));
  await page.setViewport({width:1512,height:854,deviceScaleFactor:cornerScale});
  await page.click('#sceneTreeToggle');
  assert.equal(await visible(page,'#signalPanel'),false);
  await page.click('#signalsToggle');
  assert.equal(await visible(page,'#treePanel'),false);
  return {count,...values};
}

// HELIOHELIX_ECHO=1 covers model selection and the first GNSS epochs without
// driving the entire service route. Exercise the same UI as the full test.
async function exerciseEcho(page,responses) {
  const scene=publicDemo?'factory':'delingha-multi';
  const ids=[...modules,'service'];
  const choice='#modelChoice',amp='#modelDialog input[data-parameter="amplitude"]';
  const selected=(id,loaded=false)=>page.$eval((loaded?'#controllerCards':'#interactionOptions')+
    ' [data-model-name="'+id+'"]',el=>el.dataset.model);
  const open=async(id,loaded=false)=>{
    if(loaded)await showController(page,id);
    else await page.click('#interactionTab');
    const button=(loaded?'#controllerCards':'#interactionOptions')+' button[data-model-for="'+id+'"]';
    await page.click(button);
    await page.waitForSelector('#modelDialog[open]',{visible:true});
    const state=await page.$eval(choice,el=>({
      value:el.value,models:Array.from(el.options,o=>o.value),disabled:el.disabled
    }));
    assert.equal(state.disabled,false);
    assert.ok(state.models.length>=2,id+' must offer a model comparison');
    assert.equal(state.value,await selected(id,loaded));
    assert.ok(await page.evaluate(()=>['modelTitle','modelScene','modelSensor','modelDomain','modelFeedback']
      .every(key=>document.getElementById(key).textContent.trim())),id+' lacks sensor, domain or feedback details');
    assert.ok(await visible(page,'#modelSave'));
    assert.equal(await visible(page,'#modelLock'),loaded && await visible(page,'#trialLive'));
    return state;
  };
  const close=async(save=false)=>{
    if(save)await page.click('#modelSave');
    else await page.keyboard.press('Escape');
    await page.waitForSelector('#modelDialog',{hidden:true});
  };
  const amplitude=value=>page.$eval(amp,(input,v)=>{
    input.value=String(v);
    input.dispatchEvent(new Event('input',{bubbles:true}));
    input.dispatchEvent(new Event('change',{bubbles:true}));
  },value);
  await page.waitForFunction(()=>!document.querySelector('#loadVehicle').disabled);
  assert.equal(await page.$eval('#scene',el=>el.value),scene);
  assert.equal(responses.get(base.pathname+'delingha-multi.json'),publicDemo?undefined:200);
  await choose(page,ids);
  const names=await page.$$eval('#interactionOptions button[data-model-for]',rows=>rows.map(el=>el.dataset.modelFor));
  assert.deepEqual(names.sort(),[...allModules].sort());

  // Editing a draft and pressing Escape must preserve the model and checkbox.
  await checkSensorDefaults(page);
  assert.equal((await open('navigation')).value,'multipath');
  await page.select(choice,'ideal');
  await close();
  assert.equal(await selected('navigation'),'multipath');
  assert.ok(await page.$eval('#interactionOptions input[value="navigation"]',el=>el.checked));
  await open('navigation');
  await page.select(choice,'multipath');
  await amplitude(1.5);
  await page.click('#modelSave');
  assert.ok(await visible(page,'#modelDialog'),'Out-of-range reflection amplitude was accepted');
  assert.ok(await visible(page,'#modelError'));
  await amplitude(.55);
  if(process.env.ECHO_SETUP_SCREENSHOT)await page.screenshot({path:process.env.ECHO_SETUP_SCREENSHOT});
  await close(true);
  const bow=await open('bow');
  const other=bow.models.find(id=>id!==bow.value);
  await page.select(choice,other);
  await close(true);
  assert.equal(await selected('navigation'),'multipath');
  assert.equal(await selected('bow'),other);

  await selectModel(page,'factory-small');
  await checkSensorDefaults(page);
  assert.equal(await selected('bow'),bow.value);
  await page.setViewport({width:390,height:844,deviceScaleFactor:1});
  await open('navigation');
  await page.select(choice,'multipath');
  assert.ok(await page.$eval('#modelDialog',el=>{
    const r=el.getBoundingClientRect();
    return r.left>=0 && r.right<=innerWidth+1 && r.top>=0 && r.bottom<=innerHeight+1 && el.scrollWidth<=el.clientWidth+1;
  }),'Dialog overflows at mobile width');
  await close();
  await page.setViewport({width:880,height:854,deviceScaleFactor:1});
  await selectModel(page,scene);
  assert.equal(await selected('navigation'),'multipath');
  assert.equal(await selected('bow'),other);
  await load(page,ids);
  await verifyLocked(page,ids);
  for(const id of ids.filter(id=>id!=='navigation')) {
    await open(id,true);
    await close();
  }
  assert.equal(await selected('bow',true),other);
  const nav=cardSelector+'[data-module="navigation"]';
  await page.select('#trialRate','5');
  await page.click('#trialRun');
  await page.waitForFunction(selector=>{
    const card=document.querySelector(selector);
    const seconds=parseFloat(document.querySelector('#trialTime').textContent);
    const echoes=parseFloat(card.querySelector('[data-metric="echoes"]').textContent);
    return seconds>=4 && (echoes>0 || seconds>=15);
  },{},nav);
  await page.click('#trialRun');
  const telemetry=await page.$eval(nav,card=>Object.fromEntries(['mode','echoes','errorM','peakErrorM'].map(
    key=>[key,card.querySelector('[data-metric="'+key+'"]').textContent])));
  assert.match(telemetry.echoes,/\d/);
  assert.match(telemetry.peakErrorM,/\d/);
  assert.ok(telemetry.mode && telemetry.mode!=='—');
  await showController(page,'navigation');
  if(process.env.ECHO_CARDS_SCREENSHOT)await page.screenshot({path:process.env.ECHO_CARDS_SCREENSHOT});
  assert.equal((await open('navigation',true)).value,'multipath');
  assert.equal(await page.$eval(amp,el=>el.valueAsNumber),.55);
  assert.ok(await page.$$eval('#modelDialog input[data-parameter]',els=>els.length && els.every(el=>!el.disabled)));
  assert.ok(await visible(page,'#modelTelemetry'));
  const observation=key=>page.$eval('#modelTelemetry [data-observation="'+key+'"]',el=>el.textContent);
  const epochs=await observation('echoEpochs');
  const [reflected,total]=epochs.split('/').map(Number);
  assert.ok(total>0 && reflected>=0 && reflected<=total,'No RTK epochs evaluated');
  assert.ok(parseFloat(await observation('visible'))>0,'No satellite geometry evaluated');
  assert.equal(parseFloat(await observation('peakErrorM')),parseFloat(telemetry.peakErrorM));
  if(parseFloat(telemetry.echoes)>0) {
    assert.ok(reflected>0);
    assert.ok(parseFloat(await observation('maxDelayM'))>0);
    assert.ok(await visible(page,'#modelReturns tbody tr'));
  }
  if(process.env.ECHO_SCREENSHOT)await page.screenshot({path:process.env.ECHO_SCREENSHOT});
  await close();
  await unload(page);
  assert.equal(await selected('navigation'),'multipath');
  // A sky above the highest sample must stop the truck. A retry samples
  // again without advancing the vehicle or switching to ideal positioning.
  await open('navigation');
  await page.$eval('#modelDialog input[data-parameter="maskDeg"]',el=>el.value='85');
  await close(true);
  await choose(page,['navigation']);
  await load(page,['navigation']);
  await page.click('#trialRun');
  const stopped=()=>page.waitForFunction(()=>!document.querySelector('#trialResume').hidden &&
    document.querySelector('#trialWaiting').textContent.includes('直达信号不足'));
  await stopped();
  const count=()=>page.$eval('#trialTime',el=>parseFloat(el.textContent));
  const before=await count();
  await page.click('#trialResume');
  await page.waitForFunction(t=>parseFloat(document.querySelector('#trialTime').textContent)>t,{},before);
  await stopped();
  assert.equal(await page.$eval(nav+' [data-metric="meters"]',el=>parseFloat(el.textContent)),0);
  await unload(page);
  return {scene,models:ids.length,telemetry,epochs};
}

async function exerciseConsole(page,temp,responses) {
  await page.waitForFunction(()=>!document.querySelector('#loadVehicle').disabled);
  assert.deepEqual(await page.$$eval('#interactionOptions input:checked',rows=>rows.map(el=>el.value).sort()),
    [...modules,...Object.keys(trafficInputs)].sort());
  assert.equal(await page.$('#canvas canvas'),null);
  assert.deepEqual(await cardIds(page),[]);
  if(publicDemo){
    assert.deepEqual(await page.$$eval('#scene option',opts=>opts.map(el=>el.value)),['factory','factory-small','factory-service','factory-side-change']);
    assert.match(await page.title(),/系统建模/);
    assert.match(await page.$eval('#fieldEntry',el=>el.href),/scene=delingha-multi/);
  }
  await load(page,modules);
  await verifyLocked(page,modules,true);
  await page.evaluate(()=>document.fonts.ready);
  assert.ok([...responses].some(([name,status])=>name.endsWith('.wasm') && [200,304].includes(status)));
  assert.equal(await visible(page,'#inspector'),false);
  const desktop=await layoutMetrics(page), rendered=await inspectCanvas(page);
  assert.equal(await page.$('[data-node^="actor:"]'),null,'The template should only list configured assets');
  await page.click('[data-preset="side"]');
  assert.equal(await page.$eval('[data-preset="side"]',el=>el.getAttribute('aria-pressed')),'true');
  await page.click('[data-preset="vehicle"]');
  if(process.env.SCREENSHOT) await page.screenshot({path:process.env.SCREENSHOT});
  await openNode(page,'counterweight');
  const ballast=await page.$eval('#nodeDetails',el=>el.textContent);
  assert.match(ballast,/450 kg/);
  assert.match(ballast,/138.4 kg·m²/);
  await page.click('#inspectorClose');
  await openNode(page,'field');
  assert.equal(await visible(page,'#loaded'),true);
  assert.equal(await visible(page,'#dockStart'),false);
  await page.click('#inspectorClose');
  const registration=await checkLayers(page);
  assert.ok(registration.loaded>0 && registration.overlap>0);
  const washing=await runWash(page,modules,2);
  await openNode(page,'dock');
  assert.equal(await visible(page,'#loaded'),false);
  await checkDockSwap(page,'#dockStart');
  await page.click('#dockExit');
  await page.click('#inspectorClose');
  await unload(page);

  const reduced=modules.filter(id=>id!=='ground');
  await selectModel(page,'factory-small');
  await page.waitForFunction(()=>document.querySelector('#mirrorFit').textContent.includes('1.40'));
  await choose(page,reduced);
  await load(page,reduced);
  const subset=await runWash(page,reduced,1);
  await unload(page);

  await choose(page,['armParallel']);
  await load(page,['armParallel']);
  await page.click('#trialRun');
  await page.waitForFunction(()=>parseFloat(document.querySelector('#trialTime').textContent)>.1);
  assert.equal(await visible(page,'#trialWaiting'),true);
  assert.match(await page.$eval(card('armParallel'),el=>el.textContent),/缺少|等待/);
  // Exit from a running trial exercises timer disposal.
  await unload(page);

  await selectModel(page,'factory-side-change');
  await page.waitForFunction(()=>{
    const text=document.querySelector('#mirrorFit').textContent;
    return text.includes('80 m 起在左侧作业') && text.includes('10 面镜') && text.includes('16 m');
  });
  await choose(page,[]);
  await load(page,[]);
  assert.ok(!await visible(page,'#trialRun') || await page.$eval('#trialRun',el=>el.disabled));
  if(!await visible(page,'#nearMirrorsToggle'))await page.click('#sceneTreeToggle');
  await page.click('#nearMirrorsToggle');
  await openNode(page,'mirror:HX-M01');
  const firstMirror=await page.$eval('#nodeDetails',el=>el.textContent);
  assert.match(firstMirror,/所属作业段厂内前段/);
  assert.match(firstMirror,/作业侧（沿行车方向）右侧/);
  await page.click('#inspectorClose');
  await unload(page);

  await selectModel(page,'factory-service');
  await load(page,[...modules,'service']);
  const stations=await page.$$eval('[data-node^="station:"]',nodes=>nodes.map(n=>n.textContent));
  assert.ok(stations.length>=3,'One nest and alternative water stops must be visible');
  await page.select('#trialRate','10');
  await page.click('#trialRun');
  await page.waitForSelector('#serviceConfirm',{visible:true,timeout:150000});
  const firstService=await page.$eval('#serviceConfirm',el=>el.textContent);
  assert.match(firstService,/人工.*水/);
  await page.click('#serviceConfirm');
  await unload(page);

  const fixture=path.join(temp,'sossim.json');
  fs.writeFileSync(fixture,JSON.stringify({heliohelix:{interactions:['ground'],service:{stations:[],initialWaterL:0},actors:[{id:'crew-01',kind:'person',label:'镜场作业员'},{id:'truck-02',kind:'vehicle',label:'清洗车 02'}]},project:{id:'demo-test',name:'导入测试'},baseline_id:'test',
    geometry:{roads:[{id:'r',key:'r',points:[{x:12,y:8},{x:100,y:8}],width_m:8}],
      mirrors:[{id:'m-one',x:20,y:9,road:'r'},{id:'m-far',x:112,y:12,road:'r'}]}}));
  await page.click('#sceneTab');
  await (await page.$('#file')).uploadFile(fixture);
  await page.waitForFunction(()=>document.querySelector('#scene').value==='import');
  assert.equal(new URL(page.url()).searchParams.has('scene'),false);
  await load(page,['ground']);
  assert.equal(await page.$eval('[data-metric="surface"]',el=>el.textContent),'默认平地');
  // A legacy imported scene without a swap station still uses its charge port.
  await openNode(page,'dock');
  await page.click('#dockStart');
  await page.select('#dockRate','60');
  await page.waitForFunction(()=>document.querySelector('#dockPhase').dataset.phase==='awaiting-connection');
  assert.equal(parseFloat(await page.$eval('#dockPower',el=>el.textContent)),0);
  await page.click('#dockConnect');
  await page.waitForFunction(()=>document.querySelector('#dockPhase').dataset.phase==='charging');
  assert.ok(await page.$eval('#trialRun',el=>el.disabled));
  await page.select('#dockRate','1');
  assert.ok(parseFloat(await page.$eval('#dockError',el=>el.textContent))<=35);
  assert.match(await page.$eval('#dockPower',el=>el.textContent),/120.0 kW/);
  const energy=()=>page.$eval('#dockAdded',el=>parseFloat(el.textContent));
  const before=await energy();
  await page.click('#dockBoost');
  assert.ok(Math.abs((await energy())-before-18.8)<.16);
  await page.click('#dockExit');
  await page.click('#inspectorClose');
  await page.click('#trialRun');
  await page.waitForFunction(()=>document.querySelector('[data-metric="roughness"]').textContent==='0 mm');
  assert.equal(await visible(page,'#trialWaiting'),false);
  await page.click('#trialRun');
  assert.equal((await metrics(page)).loaded,1);
  await openNode(page,'actor:crew-01');
  assert.equal(await page.$eval('#inspectorTitle',el=>el.textContent),'镜场作业员');
  assert.match(await page.$eval('#nodeDetails',el=>el.textContent),/crew-01/);
  await page.click('#inspectorClose');
  await openNode(page,'actor:truck-02');
  assert.equal(await page.$eval('#inspectorTitle',el=>el.textContent),'清洗车 02');
  await page.click('#inspectorClose');
  await unload(page);
  await checkStoppedTrial(page,['navigation','service'],/补水位|补给通道/);
  await checkStoppedTrial(page,['navigation']);
  const badFixture=path.join(temp,'invalid.json');
  fs.writeFileSync(badFixture,'{');
  await page.click('#sceneTab');
  await (await page.$('#file')).uploadFile(badFixture);
  await page.waitForFunction(()=>!document.querySelector('#message').hidden);
  assert.equal(await visible(page,'#workbench'),false);
  if(publicDemo || process.env.STAGE_DIR)await checkSceneList(page,fixture);

  if(process.env.STAGE_DIR && !publicDemo) {
    await checkField50(page,responses);
    const linked=new URL(base.href);
    linked.search='?scene=delingha-aisle&embed=1';
    linked.hash='view';
    await page.goto(linked.href,{waitUntil:'domcontentloaded'});
    await page.waitForFunction(()=>!document.querySelector('#loadVehicle').disabled);
    assert.equal(await page.$eval('#scene',el=>el.value),'delingha-aisle');
    await page.click('#environmentTab');
    await page.select('#mirrorFacing','tower');
    assert.match(await page.$eval('#facingNote',el=>el.textContent),/12 面作业镜背向通道/);
    await page.select('#mirrorFacing','mixed');
    await selectModel(page,'delingha');
    assert.equal(new URL(page.url()).searchParams.get('embed'),'1');
    assert.equal(new URL(page.url()).hash,'#view');
    await page.waitForFunction(()=>/SOSSIM|中控/.test(document.querySelector('#mirrorFit').textContent));
    const configured=await page.$$eval('#interactionOptions input:checked',rows=>rows.map(el=>el.value));
    assert.deepEqual(configured,['navigation','bow','ground']);
    assert.match(await page.$eval('#mirrorFit',el=>el.textContent),/周边 82 面镜.*50 MW/);
    await page.click('#environmentTab');
    assert.equal(await visible(page,'#facingRow'),false);
    assert.equal(new URL(page.url()).searchParams.has('facing'),false);
    await load(page,configured);
    assert.equal(responses.get(base.pathname+'delingha.json'),200);
    assert.equal(await page.$eval('#trialTitle',el=>el.textContent),'规划线几何回放');
    assert.match(await page.$eval('#sceneDescription',el=>el.textContent),/起点车身净空不足/);
    await page.select('#trialRate','10');
    await page.click('#trialRun');
    await page.waitForFunction(()=>document.querySelector('#trialPhase').textContent==='已到路段终点',{timeout:90000});
    assert.equal(await page.$eval('[data-metric="meters"]',el=>el.textContent),'79.8 m');
    assert.equal(await page.$eval('[data-metric="surface"]',el=>el.textContent),'默认平地');
    for(const id of ['#trialWaiting','#trialCompleted','#missedMirrors'])assert.equal(await visible(page,id),false);
    await unload(page);
    await selectModel(page,'delingha-aisle');
    await page.waitForFunction(()=>document.querySelector('#mirrorFit').textContent.includes('面作业镜'));
    await load(page,[...modules,'service']);
    assert.equal(responses.get(base.pathname+'delingha-aisle.json'),200);
    assert.equal(await page.$eval('#trialTitle',el=>el.textContent),'镜间清洗推演');
    assert.equal(await page.$eval('#trialCompleted',el=>el.textContent),'0 / 12 面');
    assert.ok(await page.$eval('[data-metric="water"]',el=>parseFloat(el.textContent)>520));
    assert.ok(await page.$eval('[data-metric="battery"]',el=>parseFloat(el.textContent)>29.2));
    assert.equal(await page.$eval('[data-metric="surface"]',el=>el.textContent),'默认平地');
    assert.equal(await page.$eval('#washView',e=>e.getAttribute('aria-pressed')),'true');
    if(!await visible(page,'#fieldMapCanvas'))await page.click('#fieldMapToggle');
    await page.select('#fieldMapRange','0');
    await page.waitForFunction(()=>document.querySelector('#fieldMap').classList.contains('expanded'));
    assert.match(await page.$eval('#fieldMap',el=>el.textContent),/第 39 环/);
    await page.click('#fieldMapToggle');
    await openNode(page,'route');
    assert.match(await page.$eval('#nodeDetails',el=>el.textContent),/5 点 · 147.95 m/);
    await page.click('#inspectorClose');
    assert.ok(await page.$$eval('[data-node^="station:"]',nodes=>nodes.length)>=2);
    await unload(page);
  }
  if(publicDemo)for(const name of ['delingha.json','delingha-aisle.json','delingha-50mw.json','delingha-multi.json'])assert.ok(!responses.has(base.pathname+name));

  await page.setViewport({width:390,height:854,deviceScaleFactor:1,isMobile:true,hasTouch:true});
  await page.waitForSelector('#loadVehicle');
  await selectModel(page,'factory');
  await choose(page,['navigation']);
  await load(page,['navigation']);
  const mobile=await layoutMetrics(page);
  await openNode(page,'field');
  assert.equal(await visible(page,'#loaded'),true);
  await page.click('#inspectorClose');
  await page.click('#layersToggle');
  assert.equal(await visible(page,'#resolution'),true);
  await page.click('#layersToggle');
  if(process.env.MOBILE_SCREENSHOT) await page.screenshot({path:process.env.MOBILE_SCREENSHOT});
  return {desktop,mobile,rendered,registration,washing,subset};
}
async function checkStoppedTrial(page,ids,reason) {
  await choose(page,ids);
  await load(page,ids);
  await page.select('#trialRate','10');
  await page.click('#trialRun');
  await page.waitForSelector('#trialResume',{visible:true,timeout:60000});
  assert.equal(await visible(page,'#trialRun'),false);
  const snapshot=()=>page.evaluate(()=>['#trialTime','[data-metric="meters"]','[data-metric="position"]']
    .map(sel=>document.querySelector(sel).textContent));
  const before=await snapshot();
  if(ids.includes('service')) {
    assert.equal(await page.$eval('#trialPhase',e=>e.dataset.servicePhase),'blocked');
    assert.match(await page.$eval('#trialWaiting',e=>e.textContent),reason);
  } else assert.equal(await page.$eval('#trialPhase',e=>e.textContent),'已到路段终点');
  await page.click('#trialResume');
  if(ids.includes('service')) {
    await new Promise(resolve=>setTimeout(resolve,250));
    assert.equal(await visible(page,'#trialResume'),true);
    assert.match(await page.$eval('#trialWaiting',e=>e.textContent),reason);
    assert.deepEqual(await snapshot(),before);
  } else {
    await page.waitForFunction(t=>parseFloat(document.querySelector('#trialTime').textContent)>t &&
      document.querySelector('#passProgress').textContent.includes('第 2 趟'),{},parseFloat(before[0]));
    assert.equal(await visible(page,'#trialRun'),true);
    assert.ok(parseFloat((await snapshot())[1])<parseFloat(before[1]));
    await page.click('#trialRun');
    await page.click('#signalsToggle');
    assert.equal(await visible(page,'.signal-history'),true);
    assert.match(await page.$eval('.signal-state',el=>el.textContent),/第 2 趟/);
    await page.$eval('.signal-seek input',el=>{el.value='0';el.dispatchEvent(new Event('input'));});
    assert.match(await page.$eval('.signal-state',el=>el.textContent),/第 1 趟/);
    await page.click('#trialResume');
    await page.waitForFunction(()=>document.querySelector('#passProgress').textContent.includes('第 3 趟'),{timeout:90000});
    assert.match(await page.$eval('.signal-state',el=>el.textContent),/第 1 趟/);
    await page.click('.signal-seek button');
    await page.waitForFunction(()=>document.querySelector('.signal-state').textContent.includes('第 3 趟'));
  }
  await unload(page);
}
async function checkSupplyMap(page) {
  const stations=await page.$$eval('[data-node^="station:"]',nodes=>nodes.map(n=>[n.dataset.node,n.textContent]));
  assert.equal(stations.length,4);
  if(!await visible(page,'#fieldMapCanvas'))await page.click('#fieldMapToggle');
  const original=await page.$eval('#fieldMapRange',el=>el.value);
  let water=0,power=0,candidates=0;
  for(const [key,label] of stations) {
    await openNode(page,key);
    const details=await page.$eval('#nodeDetails',el=>Object.fromEntries(
      [...el.querySelectorAll('dt')].map(dt=>[dt.textContent,dt.nextElementSibling.textContent])));
    if(details['用途']==='补水停车位')water++;
    if(/换电/.test(details['用途']))power++;
    if(details['位置依据'].includes('候选'))candidates++;
    assert.ok(parseFloat(details['进站距离'])>0 && parseFloat(details['出站至汇入口'])>0);
    assert.ok(parseFloat(details['汇入作业线'])>=0);
    assert.match(details['返程路线'],/向前驶出.*镜道接续点/);
    await page.click('#stationFocus');
    assert.equal(await page.$eval('#fieldMapRange',el=>el.value),'route');
    assert.equal(await page.$eval('#fieldMap strong',el=>el.textContent),label);
    await page.click('#washView');
    assert.equal(await page.$eval('#fieldMapRange',el=>el.value),original);
  }
  assert.deepEqual({power,water,candidates},{power:1,water:3,candidates:2});
  await page.select('#fieldMapRange','route');
  await page.waitForSelector('#fieldMap.has-return.expanded .map-exit',{visible:true});
  assert.equal(await page.$eval('#fieldMap .map-spur',el=>el.textContent),'进站');
  assert.equal(await page.$eval('#fieldMap .map-exit',el=>el.textContent),'返程');
  if(process.env.MULTI_SCREENSHOT)await page.screenshot({path:process.env.MULTI_SCREENSHOT});
  await page.click('#fieldMapExpand');
  await page.select('#fieldMapRange',original);
}

// Observe the actual rendered controller values through one complete detour.
// Only state changes and relative motion are reported, never field positions.
async function checkSupplyReturn(page) {
  const monitor=await page.evaluateHandle(()=>{
    const text=id=>document.getElementById(id).textContent;
    const metric=key=>document.querySelector('[data-metric="'+key+'"]').textContent;
    const trace={stages:[],legs:[],forwardM:0,resumed:false,error:null};
    let checkpoint,prev;
    const position=()=>metric('position').split(',').map(parseFloat);
    const capture=()=>{
      if(trace.error||trace.resumed)return;
      const stage=document.querySelector('#trialPhase').dataset.servicePhase;
      if(!stage)return;
      if(stage!==trace.stages.at(-1))trace.stages.push(stage);
      if(stage==='blocked'||text('message')){trace.error='Service interrupted';return;}
      if(stage==='work') {
        if(trace.legs.length) {
          if(parseFloat(metric('meters'))<=parseFloat(checkpoint) || !text('trialTitle').includes('59 环') ||
              text('routeProgress').includes('接续 第'))trace.error='Failed to rejoin next ring';
          trace.resumed=true;
        }
        return;
      }
      if(text('trialCompleted')!=='5 / 16 面' || !metric('lane').includes('第 59 环'))
        trace.error='Service must start between rings';
      checkpoint??=metric('meters');
      if(metric('meters')!==checkpoint || stage==='returning' && !text('routeProgress').includes('接续 第 59 环入口'))
        trace.error='Task chainage drifted during supply';
      if(stage!=='outbound' && stage!=='returning')return;
      const leg=metric('serviceLeg');
      if(leg==='—' || leg!==text('trialPhase') || leg!==metric('section') ||
          !text('servicePrompt').includes('剩余 '+metric('distance')))trace.error='Missing service telemetry';
      if(stage!=='returning')return;
      if(trace.legs.at(-1)!==leg)trace.legs.push(leg);
      if(leg==='前进驶出补给位') {
        const [x,y]=position(),yaw=parseFloat(metric('heading'))*Math.PI/180;
        if(prev) {
          const forward=(x-prev.x)*Math.cos(prev.yaw)+(y-prev.y)*Math.sin(prev.yaw);
          if(forward<-.2)trace.error='Vehicle reversed out of the bay';
          trace.forwardM+=forward;
        }
        prev={x,y,yaw};
      }
    };
    const observer=new MutationObserver(capture);
    observer.observe(document.querySelector('#trialLive'),{subtree:true,childList:true});
    return {observer,trace};
  });
  try {
    await page.click('#trialRun');
    try {
      await page.waitForFunction(({trace})=>trace.resumed || trace.error,{polling:200,timeout:900000},monitor);
    } catch(error) {
      const trace=await monitor.evaluate(({trace})=>trace);
      const time=await page.$eval('#trialTime',el=>el.textContent);
      throw new Error(error.message+' at '+time+' '+JSON.stringify(trace));
    }
    const trace=await monitor.evaluate(({trace})=>trace);
    assert.equal(trace.error,null,JSON.stringify(trace));
    assert.ok(trace.stages.includes('outbound') && trace.stages.includes('returning') &&
      trace.stages.includes('filling') && trace.stages.includes('swap'),JSON.stringify(trace));
    assert.ok(trace.forwardM>8,JSON.stringify(trace));
    assert.deepEqual(trace.legs.slice(0,3),['前进驶出补给位','沿主干道行驶','转入第 59 环入口']);
    await page.waitForSelector('#trialResume',{visible:true,timeout:480000});
    assert.equal(await visible(page,'#trialRun'),false);
    assert.equal(await visible(page,'#serviceActions'),false);
    assert.equal(await page.$eval('#trialCompleted',el=>el.textContent),'16 / 16 面');
    assert.match(await page.$eval('#routeProgress',el=>el.textContent),/继续推演.*接续清洗 [1-9]/);
    if(process.env.RESUME_SCREENSHOT)await page.screenshot({path:process.env.RESUME_SCREENSHOT});
    const stoppedTime=await page.$eval('#trialTime',el=>parseFloat(el.textContent));
    await page.click('#trialResume');
    await page.waitForFunction(time=>parseFloat(document.querySelector('#trialTime').textContent)>time,{},stoppedTime);
    assert.equal(await page.$eval('#trialCompleted',el=>el.textContent),'16 / 23 面');
    await page.waitForSelector('#trialResume',{visible:true,timeout:150000});
    assert.equal(await page.$eval('#trialCompleted',el=>el.textContent),'23 / 23 面');
    assert.equal(await visible(page,'#missedMirrors'),false);
    await page.click('#trialReset');
    assert.equal(await page.$eval('#trialCompleted',el=>el.textContent),'0 / 16 面');
  } finally {
    await monitor.evaluate(({observer})=>observer.disconnect());
    await monitor.dispose();
  }
}
async function checkField50(page,responses) {
  await page.goto(base.href,{waitUntil:'domcontentloaded'});
  await page.waitForFunction(()=>!document.querySelector('#loadVehicle').disabled);
  assert.equal(await page.$eval('#scene',el=>el.value),'delingha-multi');
  assert.equal(responses.get(base.pathname+'delingha-multi.json'),200);
  const fit=await page.$eval('#mirrorFit',el=>el.textContent);
  assert.match(fit,/第 58 环.*第 59 环.*DT.*通行线.*推算/);
  assert.match(fit,/换电站 1 处.*补水点 3 处.*新增 2 处为仿真候选/);
  assert.match(fit,/全部 23 面作业镜.*接续段自动衔接/);
  await page.click('#taskTab');
  await page.select('#missionMode','continuous');
  if(process.env.MULTI_SETUP)await page.screenshot({path:process.env.MULTI_SETUP});
  await page.select('#departureMode','exercise');
  await load(page,[...modules,'service']);
  assert.equal(await page.$eval('#trialRate',el=>el.value),'tour');
  assert.match(await page.$eval('#sceneDescription',e=>e.textContent),/通行线.*推算.*新增 2 处为仿真候选/);
  assert.match(await page.$eval('#routeProgress',e=>e.textContent),/第 58 环.*第 59 环/);
  await checkSupplyMap(page);
  await checkSupplyReturn(page);
  await unload(page);
  await selectModel(page,'delingha-50mw');
  assert.equal(responses.get(base.pathname+'delingha-50mw.json'),200);
  assert.equal(await page.$eval('#scene',el=>el.value),'delingha-50mw');
  assert.match(await page.$eval('#mirrorFit',el=>el.textContent),/18 面作业镜.*第 59 环.*实车 GPS 10 点/);
  await page.click('#environmentTab');
  assert.ok(await visible(page,'#facingRow'));
  assert.equal(await page.$eval('#mirrorFacing',el=>el.value),'tower');
  await choose(page,['navigation','ground']);
  await page.click('#environmentTab');
  for(const mode of ['road','mixed','tower']) {
    await page.select('#mirrorFacing',mode);
    assert.equal(new URL(page.url()).searchParams.get('facing'),mode);
    assert.deepEqual(await page.$$eval('#interactionOptions input:checked',rows=>rows.map(el=>el.value)),['navigation','ground']);
    assert.doesNotMatch(await page.$eval('#facingNote',el=>el.textContent),/背向通道/);
  }
  await choose(page,modules);
  if(process.env.SETUP_SCREENSHOT)await page.screenshot({path:process.env.SETUP_SCREENSHOT});
  await load(page,modules);
  assert.ok(await page.$eval('#mirrorFacing',el=>el.disabled));
  assert.equal(await page.$eval('#trialCompleted',el=>el.textContent),'0 / 18 面');
  await layoutMetrics(page);
  assert.match(await page.$eval('#fieldMap',el=>el.textContent),/第 59 环/);
  assert.equal(await page.$eval('#fieldMap .map-gps',el=>el.textContent),'实车 GPS');
  if(!await visible(page,'#fieldMapCanvas'))await page.click('#fieldMapToggle');
  if(process.env.FIELD_SCREENSHOT)await page.screenshot({path:process.env.FIELD_SCREENSHOT});
  await page.click('#fieldMapExpand');
  await page.select('#fieldMapRange','0');
  await page.waitForFunction(()=>document.querySelector('#fieldMap').classList.contains('expanded'));
  await page.click('#fieldMapToggle');
  await openNode(page,'route');
  const details=await page.$eval('#nodeDetails',el=>el.textContent);
  assert.match(details,/2026-11-24 · 10 点/);
  assert.match(details,/215.87 m/);
  assert.match(details,/0.92 m/);
  await page.click('#inspectorClose');
  await openNode(page,'network');
  assert.match(await page.$eval('#nodeDetails',el=>el.textContent),/全部朝塔.*作业镜平均对塔偏角0.0°.*周边镜平均对塔偏角0.0°/);
  await page.click('#inspectorClose');
  await unload(page);
  assert.equal(await page.$eval('#mirrorFacing',el=>el.value),'tower');
}
module.exports={stageIntercept,chromium,puppeteer,base,unload,selectModel,verifyLocked};
if(require.main===module)main().catch(error=>{console.error(error.stack);process.exitCode=1;});
