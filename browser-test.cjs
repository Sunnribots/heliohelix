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

async function setDistance(page,value) {
  await page.$eval('#distance', (el,v) => {
    el.value = String(v);
    el.dispatchEvent(new Event('input',{bubbles:true}));
    el.dispatchEvent(new Event('change',{bubbles:true}));
  }, value);
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
}

async function selectArmPose(page,pose) {
  assert.deepEqual(await page.select('#armPose',pose),[pose]);
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const text = await page.$eval('#armInfo',el => el.textContent.trim());
  assert.match(text,/\d/,'Arm pose needs a numeric readout: '+pose);
  return text;
}

async function assertArmPose(page,pose,text) {
  assert.equal(await page.$eval('#armPose',el => el.value),pose,'Arm pose selection changed');
  assert.equal(await page.$eval('#armInfo',el => el.textContent.trim()),text,'Arm pose readout changed');
}

async function readExtension(page) {
  return page.$eval('#armExtension',el=>({value:el.valueAsNumber,max:Number(el.max),disabled:el.disabled,
    readout:document.querySelector('#extensionValue').textContent.trim()}));
}

async function measureExtension(page,key) {
  await page.focus('#armExtension');
  await page.keyboard.press(key);
  await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
  return readExtension(page);
}

async function verifyTelescope(page) {
  await page.click('[data-preset="side"]');
  const zero=await measureExtension(page,'Home');
  assert.equal(zero.disabled,false);
  assert.equal(zero.value,0);
  assert.equal(zero.max,1.2);
  const position=await page.$eval('#distance',el=>el.value);
  const canvas=await page.$('#canvas canvas');
  const shot=async filename=>canvas.screenshot(filename?{path:filename}:{});
  const before=await shot(process.env.ARM_RETRACTED);
  const full=await measureExtension(page,'End');
  assert.equal(full.value,full.max);
  for(const [state,span] of [[zero,3.53],[full,4.73]]) {
    const numbers=(state.readout.match(/\d+(?:\.\d+)?/g)??[]).map(Number);
    assert.ok(numbers.includes(state.value) && numbers.includes(span),
      'Expected joint displacement and shoulder-to-wrist distance in '+state.readout);
  }
  assert.equal(await page.$eval('#distance',el=>el.value),position);
  assert.equal(await page.$eval('[data-preset="side"]',el=>el.getAttribute('aria-pressed')),'true');
  const after=await shot(process.env.ARM_EXTENDED);
  const changedPixels=await page.evaluate(async pair=>{
    const c=document.createElement('canvas'); c.width=320; c.height=160;
    const ctx=c.getContext('2d',{willReadFrequently:true}), frames=[];
    for(const encoded of pair) {
      const image=await createImageBitmap(new Blob([Uint8Array.from(atob(encoded),s=>s.charCodeAt(0))],{type:'image/png'}));
      ctx.drawImage(image,0,0,c.width,c.height); image.close();
      frames.push(ctx.getImageData(0,0,c.width,c.height).data);
    }
    let changed=0;
    for(let i=0;i<frames[0].length;i+=4) {
      if(Math.max(...[0,1,2].map(k=>Math.abs(frames[0][i+k]-frames[1][i+k])))>24) changed++;
    }
    return changed;
  },[before,after].map(bytes=>Buffer.from(bytes).toString('base64')));
  assert.ok(changedPixels>25,'Extending the boom must visibly move the WebGL geometry');
  await selectArmPose(page,'right-high');
  assert.equal((await readExtension(page)).value,full.value);
  await measureExtension(page,'Home');
  await selectArmPose(page,'stowed');
  await page.click('[data-preset="vehicle"]');
  return {retracted:zero.readout,extended:full.readout,changedPixels};
}

async function loadConfiguredVehicle(page) {
  await page.waitForFunction(()=>document.querySelector('#vehicleSetup').open && !document.querySelector('#loadVehicle').disabled);
  await page.click('#loadVehicle');
  await page.waitForFunction(()=>!document.querySelector('#vehicleSetup').open && !document.querySelector('#workbench').hidden);
}

async function setInteractions(page,ids) {
  if(!await page.$eval('#vehicleSetup',el=>el.open)) await page.click('#vehicleSetup summary');
  for(const input of await page.$$('#interactionOptions input')) {
    const option=await input.evaluate(e=>({id:e.value,checked:e.checked}));
    if(option.checked!==ids.includes(option.id)) await input.click();
  }
}

async function verifyInteractions(page) {
  const options=await page.$$eval('#interactionOptions input',inputs=>inputs.map(el=>el.value));
  assert.equal(new Set(options).size,8);
  await setInteractions(page,[]);
  await loadConfiguredVehicle(page);
  assert.equal(await page.$eval('#trialRun',el=>el.disabled),true);
  assert.equal(await page.$eval('#play',el=>el.disabled),false);
  await setInteractions(page,['armParallel']);
  await loadConfiguredVehicle(page);
  await page.click('#trialRun');
  await page.waitForFunction(()=>parseFloat(document.querySelector('#trialTime').textContent)>.1);
  assert.equal(await page.$eval('#trialWaiting',el=>el.hidden),false);
  assert.deepEqual(await page.$$eval('#trialIterations div',rows=>rows.map(row=>row.dataset.module)),['armParallel']);
  assert.equal(await page.$eval('#distance',el=>el.valueAsNumber),0);
  assert.equal(await page.$eval('#trialCoverage',el=>el.value),0);
  await page.click('#trialReset');
  await setInteractions(page,options);
  await page.select('#scene','factory-small');
  await loadConfiguredVehicle(page);
  assert.match(await page.$eval('#armInfo',el=>el.textContent),/有效刷长 1\.40 m/);
  await page.select('#scene','factory');
  await loadConfiguredVehicle(page);
  await page.select('#trialRate','10');
  await page.click('#trialRun');
  // Exercise actual WebGL UI state fed by the same fixed-step controller as the OctoMap.
  await page.waitForFunction(()=>parseFloat(document.querySelector('#trialCompleted').textContent)>=2,{timeout:120000});
  await page.click('#trialRun');
  const paused=await page.$eval('#trialTime',el=>el.textContent);
  await new Promise(resolve=>setTimeout(resolve,250));
  assert.equal(await page.$eval('#trialTime',el=>el.textContent),paused);
  const mirrors=await page.$eval('#trialCompleted',el=>el.title.split('、'));
  assert.equal(new Set(mirrors).size,mirrors.length);
  assert.ok(mirrors.length>=2);
  assert.equal(await page.$eval('#distance',el=>el.disabled),true);
  assert.match(await page.$eval('#trialArea',el=>el.textContent),/累计 [1-9]\d*\.\d+ m²/);
  await page.click('#trialReset');
  assert.equal(await page.$eval('#distance',el=>el.disabled),false);
  assert.equal(await page.$eval('#distance',el=>el.valueAsNumber),0);
  return {mirrors,paused};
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
    await page.setViewport({width:1440,height:900,deviceScaleFactor:1});
    const response = await page.goto(base.href,{waitUntil:'domcontentloaded'});
    assert.equal(response.status(),200);
    await page.waitForFunction(()=>document.querySelectorAll('#interactionOptions input:checked').length===8);
    assert.equal(await page.$('#canvas canvas'),null,'Vehicle is configured before allocating the 3-D scene');
    await loadConfiguredVehicle(page);
    await page.waitForFunction(() => Number(document.getElementById('loaded')?.textContent?.replace(/[^\d.]/g,'')) > 0)
      .catch(e => {throw new Error(e.message+'; page=' + page.url() + '; faults='+JSON.stringify(faults)+'; resources='+JSON.stringify([...responses]));});
    const initial = await metrics(page);
    assert.ok(initial.loaded > 0 && initial.overlap > 0 && initial.refresh !== null && initial.refresh >= 0,JSON.stringify(initial));
    assert.ok([...responses].some(([name,code]) => name.endsWith('.wasm') && [200,304].includes(code)), 'No successful WASM load');
    await page.evaluate(() => document.fonts.ready);
    const desktop = await inspectCanvas(page);
    if(publicDemo) {
      assert.equal(await page.$eval('body',el=>el.dataset.edition),'public');
      assert.deepEqual(await page.$$eval('#scene option',options=>options.map(el=>el.value)),['factory','factory-small']);
      assert.match(await page.$eval('#trialRun',el=>el.textContent),/运行镜道推演/);
      assert.match(await page.title(),/系统建模/);
      assert.ok(!responses.has(base.pathname+'delingha.json'));
    }
    if (process.env.SCREENSHOT) await page.screenshot({path:process.env.SCREENSHOT});
    assert.equal(await page.$eval('#armPose', el => el.value),'stowed');
    assert.match(await page.$eval('#source', el => el.textContent), /6×6/);
    assert.equal(await page.$eval('[data-preset="vehicle"]', el => el.getAttribute('aria-pressed')),'true');
    if(process.env.TRUCK_FRONT) await (await page.$('#canvas')).screenshot({path:process.env.TRUCK_FRONT});
    if(process.env.TRUCK_SIDE) {
      await page.click('[data-preset="side"]');
      await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
      await (await page.$('#canvas')).screenshot({path:process.env.TRUCK_SIDE});
      await page.click('[data-preset="vehicle"]');
    }
    assert.match(await page.$eval('#armInfo',el=>el.textContent),/有效刷长 3\.70 m · 总成/);
    const interactions=await verifyInteractions(page);
    const telescope=await verifyTelescope(page);
    const poseIds = ['stowed','right-low','right-high','left-low','left-high'];
    const listedPoses = await page.$$eval('#armPose option',options => options.map(o => o.value));
    assert.deepEqual(listedPoses.sort(),[...poseIds].sort());
    const armReadouts = {};
    for (const pose of poseIds) armReadouts[pose] = await selectArmPose(page,pose);
    if(process.env.TRUCK_BRUSH) {
      await page.select('#armPose','left-low');
      await page.click('[data-preset="vehicle"]');
      await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
      await (await page.$('#canvas')).screenshot({path:process.env.TRUCK_BRUSH});
    }
    for (const side of ['left','right']) {
      const angles = pose => armReadouts[pose].match(/[-+−]?\d+(?:\.\d+)?/g);
      assert.notDeepEqual(angles(side+'-low'),angles(side+'-high'),'Upper and lower arm positions need distinct readouts');
    }
    if (process.env.VEHICLE_SCREENSHOT || process.env.STOW_SCREENSHOT) {
      await page.click('[data-preset="vehicle"]');
      const showCells = await page.$eval('#showCells',el => el.checked);
      if (showCells) await page.click('#showCells');
      if (process.env.VEHICLE_SCREENSHOT) {
        await selectArmPose(page,'right-low');
        await page.screenshot({path:process.env.VEHICLE_SCREENSHOT});
      }
      if (process.env.STOW_SCREENSHOT) {
        await selectArmPose(page,'stowed');
        await page.screenshot({path:process.env.STOW_SCREENSHOT});
      }
      if (showCells) await page.click('#showCells');
      await page.click('[data-preset="overview"]');
    }
    await selectArmPose(page,'left-high');
    const sensors = await page.$$('#sensors input[type="checkbox"]');
    assert.ok(sensors.length >= 2, 'Expected independently switchable sensor layers');
    const toggleSensors = async enabled => {
      for (let i=0; i<sensors.length; i++) {
        const input = (await page.$$('#sensors input[type="checkbox"]'))[i];
        if (await input.evaluate(el => el.checked) !== enabled) await input.click();
      }
    };
    await toggleSensors(false);
    await page.waitForFunction(() => Number(document.querySelector('#overlap').textContent) === 0
      && Number(document.querySelector('#interference').textContent) === 0);
    await toggleSensors(true);
    await page.waitForFunction(() => Number(document.querySelector('#overlap').textContent.replace(/[,，]/g,'')) > 0);
    if (process.env.STAGE_DIR && !publicDemo) {
      await measureExtension(page,'End');
      await page.select('#scene','delingha');
      await loadConfiguredVehicle(page);
      await page.waitForFunction(() => /SOSSIM|中控/.test(document.querySelector('#source').textContent));
      assert.equal(responses.get(base.pathname + 'delingha.json'),200,'Staged SOSSIM field snapshot was not loaded');
      assert.equal((await readExtension(page)).value,0);
      await page.select('#scene','factory');
      await loadConfiguredVehicle(page);
      await page.waitForFunction(() => !/SOSSIM|中控/.test(document.querySelector('#source').textContent)
        && Number(document.querySelector('#overlap').textContent.replace(/[,，]/g,'')) > 0);
      await assertArmPose(page,'left-high',armReadouts['left-high']);
    }
    await setDistance(page,7);
    const preDock=await measureExtension(page,'End');
    const preDockPose=await page.$eval('#armInfo',el=>el.textContent.trim());
    await page.click('#dockStart');
    await page.waitForFunction(()=>document.querySelector('#dockPhase').dataset.phase==='approach');
    assert.equal(await page.$eval('#armPose',el=>el.value),'stowed');
    const dockExtension=await readExtension(page);
    assert.equal(dockExtension.value,0);
    assert.equal(dockExtension.disabled,true);
    assert.equal(await page.$eval('#distance',el=>el.disabled),true);
    assert.equal(await page.$eval('#dockBoost',el=>el.hidden),true);
    await page.select('#dockRate','5');
    await page.waitForFunction(()=>document.querySelector('#dockPhase').dataset.phase==='charging');
    await page.select('#dockRate','1');
    assert.match(await page.$eval('#dockPower',el=>el.textContent),/120.0 kW/);
    assert.ok(parseFloat(await page.$eval('#dockError',el=>el.textContent))<=35);
    assert.ok(parseFloat(await page.$eval('#dockAngle',el=>el.textContent))<=1.5);
    const readAdded=async()=>parseFloat(await page.$eval('#dockAdded',el=>el.textContent));
    const beforeBoost=await readAdded();
    await page.click('#dockBoost');
    const afterBoost=await readAdded();
    assert.ok(Math.abs(afterBoost-beforeBoost-18.8)<.15,'Charging should add 18.8 kWh in ten simulated minutes');
    if(process.env.TRUCK_CHARGING) {
      await page.evaluate(()=>scrollTo(0,0));
      await page.screenshot({path:process.env.TRUCK_CHARGING});
    }
    await page.click('#dockExit');
    assert.equal(await page.$eval('#dockPhase',el=>el.dataset.phase),'idle');
    assert.equal(await page.$eval('#distance',el=>el.disabled),false);
    assert.equal(await page.$eval('#distance',el=>el.value),'7');
    await assertArmPose(page,'left-high',preDockPose);
    assert.deepEqual(await readExtension(page),preDock);
    await measureExtension(page,'Home');
    await page.click('#dockStart');
    assert.equal(await readAdded(),0);
    await page.click('#dockExit');
    await page.click('#showCells');
    await page.click('#showFrustums');
    const initialDistance = await page.$eval('#distance',el => Number(el.value));
    await page.click('#next');
    await page.waitForFunction(previous => Number(document.querySelector('#distance').value) !== previous,{},initialDistance);
    await assertArmPose(page,'left-high',armReadouts['left-high']);
    await page.click('#play');
    const playing = await page.$eval('#distance',el => Number(el.value));
    await page.waitForFunction(previous => Number(document.querySelector('#distance').value) !== previous,{},playing);
    await page.click('#play');
    for (const preset of await page.$$('[data-preset]:not([hidden])')) await preset.click();
    assert.ok(await page.$$eval('[data-preset]',buttons => buttons.length >= 2));
    const resolution = await page.$eval('#resolution',el => ({current:el.value,values:[...el.options].map(o => o.value)}));
    assert.ok(resolution.values.length >= 2,'Need at least two resolution settings');
    await page.select('#resolution',resolution.values.find(v => v !== resolution.current));
    await page.select('#resolution',resolution.current);
    const max = await page.$eval('#distance',el => Number(el.max));
    await setDistance(page,0);
    const beforeEvents = await page.$eval('#events',el => el.textContent);
    await setDistance(page,max);
    const afterEvents = await page.$eval('#events',el => el.textContent);
    assert.notEqual(afterEvents,beforeEvents,'Loading log stayed the same after jumping across field');
    assert.match(afterEvents,/卸载|移出|退出/);
    const end = await metrics(page);
    let peak = Math.max(initial.interference,end.interference);
    for (let i=0; !peak && i<=10; i++) {
      await setDistance(page,max*i/10);
      peak = Math.max(peak,(await metrics(page)).interference);
    }
    assert.ok(peak > 0,'No sensor/heliostat co-registration on the route');
    const fixture = path.join(temp,'sossim.json');
    fs.writeFileSync(fixture,JSON.stringify({heliohelix:{interactions:['ground']},project:{id:'demo-test',name:'导入测试'},baseline_id:'test',
      geometry:{roads:[{id:'r',key:'r',points:[{x:12,y:8},{x:100,y:8}],width_m:8}],
        mirrors:[{id:'m-one',x:20,y:9,road:'r'},{id:'m-far',x:112,y:12,road:'r'}]}}));
    await (await page.$('#file')).uploadFile(fixture);
    await loadConfiguredVehicle(page);
    await page.waitForFunction(() => Number(document.getElementById('loaded').textContent.replace(/[^\d.]/g,'')) === 1
      && document.body.innerText.includes('SOSSIM'));
    assert.equal((await metrics(page)).loaded,1);
    assert.deepEqual(await page.$$eval('#interactionOptions input:checked',rows=>rows.map(el=>el.value)),['ground']);
    assert.equal(await page.$eval('#armPose',el=>el.value),'left-high');
    await measureExtension(page,'End');
    const fixedFixture=path.join(temp,'fixed-arm.json');
    fs.writeFileSync(fixedFixture,JSON.stringify({name:'固定臂验收',interactions:[],vehicle:{
      arm:{reference:'SRB-GA-001 Rev C · C_01 / C_02 / C_03',pinLength:3.53}},
      route:[{x:0,y:0},{x:20,y:0}],mirrors:[{id:'fixed-arm-panel',x:5,y:4}]}));
    await (await page.$('#file')).uploadFile(fixedFixture);
    await loadConfiguredVehicle(page);
    await page.waitForFunction(()=>document.querySelector('#source').textContent.includes('固定臂验收'));
    const fixed=await readExtension(page);
    assert.equal(await page.$eval('#trialRun',el=>el.disabled),true);
    assert.equal(fixed.value,0);
    assert.equal(fixed.disabled,true);
    const badFixture=path.join(temp,'invalid.json');
    fs.writeFileSync(badFixture,'{');
    await (await page.$('#file')).uploadFile(badFixture);
    await page.waitForFunction(()=>!document.querySelector('#message').hidden && !document.querySelector('#loadVehicle').disabled);
    assert.equal(await page.$eval('#scene',el=>el.value),'import');
    assert.match(await page.$eval('#source',el=>el.textContent),/固定臂验收/);
    await page.select('#scene','factory');
    await loadConfiguredVehicle(page);
    await page.waitForFunction(()=>!document.querySelector('#armExtension').disabled &&
      document.querySelector('#source').textContent.includes('厂内试验镜道'));
    await page.setViewport({width:390,height:844,deviceScaleFactor:1,isMobile:true,hasTouch:true});
    // Changing mobile emulation can reload the document and return to the picker.
    await page.waitForSelector('#loadVehicle');
    if(await page.$eval('#workbench',el=>el.hidden)) await loadConfiguredVehicle(page);
    await page.waitForFunction(() => document.querySelector('#canvas canvas')
      && Number(document.getElementById('loaded')?.textContent?.replace(/[^\d.]/g,'')) > 0);
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    const layout = await page.evaluate(() => ({docWidth:document.documentElement.scrollWidth,width:innerWidth,
      canvasWidth:document.querySelector('canvas').getBoundingClientRect().width}));
    assert.ok(layout.docWidth <= 391 && layout.width <= 391 && layout.canvasWidth >= 230,JSON.stringify(layout));
    const mobile = await inspectCanvas(page);
    assert.deepEqual(faults,[]);
    assert.deepEqual(failed,[]);
    console.log(JSON.stringify({mode:process.env.STAGE_DIR?'staged':'https',url:page.url(),initial,end,peak,armReadouts,interactions,telescope,desktop,mobile,layout}));
  } finally {
    if (browser) await browser.close();
    fs.rmSync(temp,{recursive:true,force:true});
  }
}
main().catch(e => {console.error(e.stack);process.exitCode=1;});
