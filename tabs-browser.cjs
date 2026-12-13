'use strict';
const assert=require('node:assert/strict');
const path=require('node:path');
const fs=require('node:fs');
const os=require('node:os');
const {base,stageIntercept,chromium,puppeteer,unload,selectModel,verifyLocked}=require('./browser-test.cjs');

const tabs=['scene','environment','task','interaction'];
const ready=page=>page.waitForFunction(()=>!document.querySelector('#loadVehicle').disabled);
const read=(page,selector)=>page.$eval(selector,node=>node.value);

async function checkTab(page,name) {
  const state=await page.evaluate(async()=>{
    await document.fonts.ready;
    const query=selector=>document.querySelector(selector);
    const all=selector=>Array.from(document.querySelectorAll(selector));
    const visible=node=>node.getClientRects().length>0;
    const issues=[];
    const panel=all('#setupControls [role=tabpanel]').filter(visible);
    const controls=all('#setupTabs [role=tab]');
    const selected=controls.filter(tab=>tab.getAttribute('aria-selected')==='true');
    const active=selected[0];
    if(panel.length!==1 || selected.length!==1 || !active ||
        active.getAttribute('aria-controls')!==panel[0].id ||
        panel[0].getAttribute('aria-labelledby')!==active.id)issues.push('tab selection');
    if(controls.some(tab=>tab.tabIndex!==(tab===active?0:-1)))issues.push('focus order');
    const doc=document.documentElement;
    if(doc.scrollWidth>innerWidth+1 || doc.scrollHeight>innerHeight+1)issues.push('page scroll');
    const content=query('.setup-body');
    if(content.scrollWidth>content.clientWidth+1)issues.push('horizontal scroll');
    for(const el of [...controls,query('#loadVehicle'),query('#fleetEntry')]) {
      const r=el.getBoundingClientRect();
      if(!r.width||!r.height||r.left< -1||r.top< -1||r.right>innerWidth+1||r.bottom>innerHeight+1 ||
          !el.contains(document.elementFromPoint(r.left+r.width/2,r.top+r.height/2)))issues.push(el.id+' obscured');
    }
    return {name:active?.id,issues,width:innerWidth};
  });
  assert.equal(state.name,name+'Tab');
  assert.deepEqual(state.issues,[],JSON.stringify(state));
}

async function fleetScope(page,site){
  const link=await page.$eval('#fleetEntry',el=>({href:el.href,title:el.textContent.trim()}));
  assert.equal(link.title,'车队联合推演');
  const dest=new URL(link.href);
  assert.equal(dest.origin,base.origin);
  assert.equal(dest.pathname,base.pathname+'fleet.html');
  assert.deepEqual(Object.fromEntries(dest.searchParams),site?{project_id:'project-01',site}:{});
}

async function main(){
  assert.ok(process.env.STAGE_DIR,'Set STAGE_DIR to the candidate assets on ECS');
  assert.equal(base.origin,'https://8.141.17.78');
  const multi=process.env.HELIO_MULTI_FIELD||'/opt/heliohelix/current/private/delingha-multi.json';
  const fixture=(name,input)=>[name,input||path.join(path.dirname(multi),name)];
  const fixtures=new Map([
    ['delingha-multi.json',multi],
    fixture('delingha-50mw.json',process.env.HELIO_SINGLE_FIELD),
    fixture('delingha-aisle.json',process.env.HELIO_AISLE_FIELD),
    fixture('delingha.json',process.env.HELIO_PREVIEW_FIELD)
  ].filter(([,file])=>fs.existsSync(file)));
  const profile=fs.mkdtempSync(path.join(os.tmpdir(),'heliohelix-tabs-'));
  const errors=[];
  let browser;
  try{
    const args=chromium.args.filter(a=>!['--single-process','--in-process-gpu','--disable-webgl','--disable-gpu'].includes(a));
    if(!args.some(a=>a.startsWith('--use-angle=')))args.push('--use-gl=angle','--use-angle=swiftshader');
    args.push('--enable-webgl','--enable-unsafe-swiftshader');
    const executablePath=process.env.CHROMIUM_EXECUTABLE||await chromium.executablePath();
    browser=await puppeteer.launch({executablePath,args,headless:true,userDataDir:profile,protocolTimeout:120000});
    const page=await browser.newPage();
    page.setDefaultTimeout(90000);
    page.on('pageerror',error=>errors.push(String(error)));
    page.on('requestfailed',r=>errors.push(r.url()+' '+r.failure()?.errorText));
    await stageIntercept(page,process.env.STAGE_DIR,fixtures);
    const resize=width=>page.setViewport({width,height:854,deviceScaleFactor:1});
    await resize(880);
    const response=await page.goto(new URL('?scene=delingha-multi&facing=tower&task=find',base).href,{waitUntil:'domcontentloaded'});
    assert.equal(response.status(),200);
    await ready(page);
    assert.equal(await read(page,'#scene'),'delingha-multi');
    await checkTab(page,'scene');
    await fleetScope(page,'project-01-site-1');
    assert.equal(await page.$$eval('#sceneMetrics dd',els=>els.filter(e=>parseFloat(e.textContent)>0).length),4);
    await page.screenshot({path:'../tabs.png'});
    await page.focus('#sceneTab');
    for(const [key,name] of [['ArrowLeft','interaction'],['Home','scene'],['End','interaction'],['ArrowRight','scene'],['ArrowRight','environment']]){
      await page.keyboard.press(key);
      await checkTab(page,name);
      assert.equal(await page.evaluate(()=>document.activeElement.id),name+'Tab');
    }
    await page.select('#period','night');
    await page.click('#workers');
    await page.click('#taskTab');
    await page.select('#departureMode','exercise');
    await page.click('#interactionTab');
    const ground='#interactionOptions input[value="ground"]';
    assert.equal(await page.$eval(ground,e=>e.checked),true);
    await page.click(ground);
    for(const width of [390,880,1512]){
      await resize(width);
      for(const tab of tabs){
        await page.click('#'+tab+'Tab');
        await checkTab(page,tab);
      }
    }
    assert.equal(await page.$eval(ground,e=>e.checked),false);
    assert.equal(await page.$eval('#interactionOptions input[value="pedestrian"]',e=>e.disabled&&!e.checked),true);
    assert.equal(await read(page,'#period'),'night');
    assert.equal(await read(page,'#departureMode'),'exercise');
    await page.click(ground);
    await page.click('#environmentTab');
    await page.click('#workers');
    await page.click('#interactionTab');
    await page.screenshot({path:'../vehicle.png'});
    const ids=await page.$$eval('#interactionOptions input:checked',els=>els.map(e=>e.value));
    await page.click('#sceneTab');
    await page.click('#loadVehicle');
    await page.waitForSelector('#canvas canvas',{visible:true});
    await page.waitForSelector('#exitScene',{visible:true});
    await verifyLocked(page,ids);
    assert.match(await page.$eval('#periodLabel',e=>e.textContent),/夜间/);
    await unload(page);
    await checkTab(page,'scene');
    assert.equal(await read(page,'#departureMode'),'exercise');
    if(fixtures.has('delingha-aisle.json')){
      await selectModel(page,'delingha-aisle');
      await fleetScope(page,'project-01-site-3');
    }
    if(fixtures.has('delingha.json')){
      await selectModel(page,'delingha');
      assert.equal(await page.$eval('#taskTab',e=>e.hidden),true);
      await page.click('#environmentTab');
      await page.keyboard.press('ArrowRight');
      assert.equal(await page.evaluate(()=>document.activeElement.id),'interactionTab');
    }
    await selectModel(page,'delingha-50mw');
    await fleetScope(page,'project-01-site-1');
    await selectModel(page,'factory');
    await fleetScope(page,null);
    assert.deepEqual(errors,[]);
    console.log(JSON.stringify({tabs,widths:[390,880,1512],loaded:ids.length,scenes:[...fixtures.keys(),'factory']}));
  }finally{
    if(browser)await browser.close();
    fs.rmSync(profile,{recursive:true,force:true});
  }
}
main().catch(error=>{console.error(error);process.exitCode=1;});
