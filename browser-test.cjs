'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const publicDemo=process.env.HELIOHELIX_PUBLIC==='1';
const base = new URL(publicDemo ? (process.env.HELIOHELIX_PUBLIC_URL || 'https://heliohelix.sunnribot.com/') : 'https://8.141.17.78/heliohelix/');
const toolRoot = process.env.BROWSER_TOOLS || process.env.MFOSOSS_BROWSER_TOOLS || '/opt/mfososs/diagnostics/browser-tools';
const puppeteer = require(path.join(toolRoot,'node_modules/puppeteer-core'));
const chromium = require(path.join(toolRoot,'node_modules/@sparticuz/chromium'));
const mime = {'.mjs':'text/javascript', '.js':'text/javascript', '.html':'text/html; charset=utf-8',
  '.css':'text/css', '.wasm':'application/wasm', '.json':'application/json', '.svg':'image/svg+xml',
  '.png':'image/png', '.woff2':'font/woff2', '.ico':'image/x-icon'};

async function stageIntercept(page, releaseRoot) {
  const root = fs.realpathSync(releaseRoot);
  await page.setRequestInterception(true);
  page.on('request', async req => {
    const url = new URL(req.url());
    if (url.protocol === 'data:' || url.protocol === 'blob:') return req.continue();
    if (url.pathname === '/favicon.ico') return req.respond({status:204});
    if (url.origin !== base.origin || !url.pathname.startsWith(base.pathname) || req.method() !== 'GET') return req.abort();
    const name = decodeURIComponent(url.pathname.slice(base.pathname.length)) || 'index.html';
    // Read installed legacy fixtures in place on ECS when they are not
    // being changed by this candidate. Never expose them to a public build.
    if(!publicDemo && process.env.READ_INSTALLED_FIELDS==='1' &&
        ['delingha.json','delingha-aisle.json','delingha-50mw.json'].includes(name)) {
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
    for (let i=0; i<rgba.length; i+=4) buckets.add(((rgba[i] >> 4) << 8) + ((rgba[i+1] >> 4) << 4) + (rgba[i+2] >> 4));
    const gl = document.querySelector('canvas').getContext('webgl2');
    return {colorBuckets:buckets.size,renderer:gl && gl.getParameter(gl.RENDERER)};
  },Buffer.from(bytes).toString('base64'));
  assert.ok(result.renderer,'WebGL2 context missing');
  assert.ok(result.colorBuckets >= 12,'Scene lacks geometry / colour variation: '+JSON.stringify(result));
  return result;
}

async function main() {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(),'heliohelix-browser-'));
  let browser;
  try {
    // The installed Sparticuz bundle supplies SwiftShader on headless ECS.
    const executablePath = process.env.CHROMIUM_EXECUTABLE || await chromium.executablePath();
    const args = chromium.args.filter(a => !['--single-process','--in-process-gpu','--disable-webgl','--disable-gpu'].includes(a));
    if (!args.some(a => a.startsWith('--use-angle='))) args.push('--use-gl=angle','--use-angle=swiftshader');
    args.push('--enable-webgl','--enable-unsafe-swiftshader');
    browser = await puppeteer.launch({executablePath,args,headless:true,userDataDir:temp,protocolTimeout:90000});
    const page = await browser.newPage();
    page.setDefaultTimeout(30000);
    const faults = [], failed = [];
    page.on('pageerror',err => faults.push(String(err)));
    const responses = new Map();
    page.on('response',r => responses.set(new URL(r.url()).pathname,r.status()));
    page.on('requestfailed',r => {if (r.resourceType() !== 'image') failed.push(r.url()+': '+r.failure()?.errorText);});
    if (process.env.STAGE_DIR) await stageIntercept(page,process.env.STAGE_DIR);
    await page.setViewport({width:880,height:854,deviceScaleFactor:1});
    const response=await page.goto(publicDemo?base.href:base.href+'?scene=factory',{waitUntil:'domcontentloaded'});
    assert.equal(response.status(),200);
    const result=await exerciseConsole(page,temp,responses);
    assert.deepEqual(faults,[]);
    assert.deepEqual(failed,[]);
    console.log(JSON.stringify({mode:process.env.STAGE_DIR?'staged':'https',url:page.url(),...result}));
  } finally {
    if (browser) await browser.close();
    fs.rmSync(temp,{recursive:true,force:true});
  }
}

const modules=['navigation','nextMirror','bow','currentMirror','ground','telescope','armParallel','brushParallel'];
const cardSelector='#controllerCards article[data-module]';
const visible=(page,selector)=>page.evaluate(sel=>Boolean(document.querySelector(sel)?.getClientRects().length),selector);
const cardIds=page=>page.$$eval(cardSelector,nodes=>nodes.map(node=>node.dataset.module));

async function choose(page,ids) {
  await page.waitForSelector('#setupControls',{visible:true});
  const options=await page.$$eval('#interactionOptions input',nodes=>nodes.map(node=>node.value));
  assert.deepEqual([...options].sort(),[...modules,'service'].sort());
  for(const id of options) {
    const selector='#interactionOptions input[value="'+id+'"]';
    if(await page.$eval(selector,el=>el.checked)!==ids.includes(id)) await page.click(selector);
  }
}

async function load(page,ids) {
  await page.waitForFunction(()=>document.querySelector('#loadVehicle')?.disabled===false);
  await page.click('#loadVehicle');
  await page.waitForSelector('#canvas canvas',{visible:true});
  await page.waitForFunction(()=>!document.querySelector('#workbench').hidden &&
    !document.querySelector('#setupControls').getClientRects().length);
  assert.deepEqual((await cardIds(page)).sort(),[...ids].sort(),'Active cards must exactly match the committed configuration');
  for(const node of await page.$$(cardSelector)) {
    assert.ok(await node.$('[data-status]'));
    assert.ok(await node.$('[data-count]'));
    assert.ok(await node.$('[data-metric]'));
  }
}

// Synthetic change events exercise the activation guards independently of disabled form controls.
async function verifyLocked(page,ids,provoke=false) {
  for(const selector of ['#scene','#file','#interactionOptions input','#loadVehicle','#deleteScene','#restoreScenes']) {
    assert.equal(await visible(page,selector),false,'Configuration leaked into the active scene: '+selector);
  }
  assert.equal(await visible(page,'#exitScene'),true);
  assert.equal(await page.$('#distance,#prev,#next,#play,#repeat,#armPose,#armExtension'),null,'Open-loop actuator controls remain');
  if(provoke) {
    const stable=await page.evaluate(async ()=>{
      const original=document.querySelector('#canvas canvas');
      const source=document.querySelector('#source').textContent;
      const select=document.querySelector('#scene'), check=document.querySelector('#interactionOptions input');
      const file=document.querySelector('#file'), load=document.querySelector('#loadVehicle');
      const transfer=new DataTransfer();
      transfer.items.add(new File([JSON.stringify({name:'未授权重载',route:[{x:0,y:0},{x:9,y:0}],mirrors:[]})],'changed.json',{type:'application/json'}));
      if(select){select.value=select.value==='factory'?'factory-small':'factory';select.dispatchEvent(new Event('change',{bubbles:true}));}
      if(check){check.checked=!check.checked;check.dispatchEvent(new Event('change',{bubbles:true}));}
      if(file){file.files=transfer.files;file.dispatchEvent(new Event('change',{bubbles:true}));}
      load?.dispatchEvent(new MouseEvent('click',{bubbles:true}));
      await new Promise(resolve=>setTimeout(resolve,150));
      return original===document.querySelector('#canvas canvas') && document.querySelector('#source').textContent===source;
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
}

async function selectModel(page,value) {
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
      canvasWidth:Math.round(canvas.width),canvasHeight:Math.round(canvas.height)};
  });
  assert.ok(info.content<=info.width+1,JSON.stringify(info));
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
    const card=document.querySelector('[data-module="telescope"]');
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
      const [x,y]=document.querySelector('[data-module="navigation"] [data-metric="position"]').textContent.split(',').map(parseFloat);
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
    // Pause without scrolling far away from a 3-D canvas that is still updating.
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
    await page.click('#trialReset');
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

async function exerciseConsole(page,temp,responses) {
  await page.waitForFunction(()=>document.querySelectorAll('#interactionOptions input:checked').length===8);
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
  assert.match(await page.$eval('[data-module="armParallel"]',el=>el.textContent),/缺少|等待/);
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
  assert.match(firstService,/人工/);
  await page.click('#serviceConfirm');
  if(firstService==='人工接电') {
    await page.waitForSelector('#serviceAdvance',{visible:true});
    await page.click('#serviceAdvance');
  }
  await unload(page);

  const fixture=path.join(temp,'sossim.json');
  fs.writeFileSync(fixture,JSON.stringify({heliohelix:{interactions:['ground'],actors:[{id:'crew-01',kind:'person',label:'镜场作业员'},{id:'truck-02',kind:'vehicle',label:'清洗车 02'}]},project:{id:'demo-test',name:'导入测试'},baseline_id:'test',
    geometry:{roads:[{id:'r',key:'r',points:[{x:12,y:8},{x:100,y:8}],width_m:8}],
      mirrors:[{id:'m-one',x:20,y:9,road:'r'},{id:'m-far',x:112,y:12,road:'r'}]}}));
  await (await page.$('#file')).uploadFile(fixture);
  await page.waitForFunction(()=>document.querySelector('#scene').value==='import');
  assert.equal(new URL(page.url()).searchParams.has('scene'),false);
  await load(page,['ground']);
  assert.equal(await page.$eval('[data-metric="surface"]',el=>el.textContent),'默认平地');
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
  const badFixture=path.join(temp,'invalid.json');
  fs.writeFileSync(badFixture,'{');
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
    assert.equal(await visible(page,'#facingRow'),false);
    assert.equal(new URL(page.url()).searchParams.has('facing'),false);
    await load(page,configured);
    assert.equal(responses.get(base.pathname+'delingha.json'),200);
    assert.equal(await page.$eval('#trialTitle',el=>el.textContent),'规划线几何回放');
    assert.match(await page.$eval('#source',el=>el.textContent),/起点车身净空不足/);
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
async function checkField50(page,responses) {
  await page.goto(base.href,{waitUntil:'domcontentloaded'});
  await page.waitForFunction(()=>!document.querySelector('#loadVehicle').disabled);
  assert.equal(await page.$eval('#scene',el=>el.value),'delingha-multi');
  assert.equal(responses.get(base.pathname+'delingha-multi.json'),200);
  assert.match(await page.$eval('#mirrorFit',el=>el.textContent),/第 58 环.*第 59 环/);
  if(process.env.MULTI_SETUP)await page.screenshot({path:process.env.MULTI_SETUP});
  await load(page,[...modules,'service']);
  assert.equal(await page.$eval('#trialRate',el=>el.value),'tour');
  assert.equal(await page.$$eval('[data-node^="station:"]',els=>els.length),2);
  assert.match(await page.$eval('#routeProgress',e=>e.textContent),/第 58 环.*第 59 环/);
  if(!await visible(page,'#fieldMapCanvas'))await page.click('#fieldMapToggle');
  await page.select('#fieldMapRange','route');
  if(process.env.MULTI_SCREENSHOT)await page.screenshot({path:process.env.MULTI_SCREENSHOT});
  await unload(page);
  await selectModel(page,'delingha-50mw');
  assert.equal(responses.get(base.pathname+'delingha-50mw.json'),200);
  assert.equal(await page.$eval('#scene',el=>el.value),'delingha-50mw');
  assert.match(await page.$eval('#mirrorFit',el=>el.textContent),/18 面作业镜.*第 59 环.*实车 GPS 10 点/);
  assert.ok(await visible(page,'#facingRow'));
  assert.equal(await page.$eval('#mirrorFacing',el=>el.value),'tower');
  await choose(page,['navigation','ground']);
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
main().catch(error=>{console.error(error.stack);process.exitCode=1;});
