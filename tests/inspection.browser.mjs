// Build Label-Lens.html first. This UI test draws deterministic test charts
// locally, including extra good frames, a missing part and a textureless pair.
import {strict as assert} from 'node:assert';
import {readFile} from 'node:fs/promises';
import {chromium} from 'playwright-core';

const browser=await chromium.launch({channel:'chrome',chromiumSandbox:true});
try {
  const page=await browser.newPage({viewport:{width:1360,height:930}});
  page.setDefaultTimeout(15000);
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  page.on('request',r=>{if (/^https?:/.test(r.url())) errors.push(r.url());});
  const at=id=>page.locator('#'+id), click=id=>at(id).click();
  const report=async()=>{
    const ready=page.waitForEvent('download');
    await click('report');
    const file=await ready;
    return JSON.parse(await readFile(await file.path(),'utf8'));
  };
  await page.goto(new URL('../Label-Lens.html#diff',import.meta.url).href);
  const frames=await page.evaluate(()=>['base','test','dim','bright','flat','small','different'].map(name=>{
    const c=document.createElement('canvas');
    c.width=name==='small'?160:320;c.height=240;
    const g=c.getContext('2d'), delta=name==='dim'?-7:name==='bright'?6:0;
    const gray=n=>'rgb('+[n+delta,n+delta,n+delta].join(',')+')';
    g.fillStyle=gray(36);g.fillRect(0,0,c.width,c.height);
    let seed=173;
    if (name!=='flat') for (let i=0;i<108;i++) {
      seed=(Math.imul(seed,1664525)+1013904223)>>>0;
      const level=36+Math.floor(seed*170/2**32);
      if (level>90) {
        g.fillStyle=gray(level);
        g.fillRect(9+26*(i%12),9+26*Math.floor(i/12),19,18);
      }
    }
    if (name==='test'||name==='different') {
      g.fillStyle='#ee3c13';
      g.fillRect(name==='test'?124:80,103,28,28);
    }
    return c.toDataURL().split(',')[1];
  }));
  const png=(i,name)=>({name:name+'.png',mimeType:'image/png',buffer:Buffer.from(frames[i],'base64')});
  const pair=async(a,b)=>{
    await click('open');
    await at('image').setInputFiles(png(a,'anchor'));
    await at('second').setInputFiles(png(b,'sample'));
    await click('run');
    await at('files').waitFor({state:'hidden'});
  };
  const extras=async(...indexes)=>{
    await at('templateFiles').setInputFiles(indexes.map((n,i)=>png(n,'extra_good_'+i)));
    await page.waitForFunction(()=>!document.querySelector('#loadTemplate').disabled);
  };
  const replace=async(i,name='replacement')=>{
    await at('sampleFile').setInputFiles(png(i,name));
    await page.waitForFunction(()=>!document.querySelector('#changeSample').disabled);
  };
  await pair(0,1);
  const original=await report();
  assert.equal(original.correction,undefined);
  assert.equal(original.structural,false);
  for (const option of ['multiscale','adaptive']) {
    await click(option);
    for (const key of ['diffRobust','alignPair']) {
      assert.equal(await at(key).isChecked(),true);
      assert.equal(await at(key).isDisabled(),true);
    }
    const trial=await report(), info=trial.correction.inspection;
    assert.ok(trial.structural&&info[option]&&info.applied,info.reason);
    assert.equal(info.template,null);
    assert.equal(trial.minArea,info.minArea);
    const status=await at('correctionStatus').innerText();
    if (option==='multiscale') {
      assert.equal(info.baseCutoff,trial.threshold*1.5);
      assert.ok(status.includes('固定阈值 '+info.baseCutoff));
    } else assert.match(status,/局部阈值 [0-9]/);
    await click(option);
    assert.deepEqual(await report(),original);
  }
  await extras(2);
  assert.match(await at('templateStatus').innerText(),/2–8/);
  await extras(2,5);
  assert.match(await at('templateStatus').innerText(),/尺寸/);
  await extras(2,1);
  assert.match(await at('templateStatus').innerText(),/待测图相同/);
  assert.equal(await at('templateControls').isVisible(),false);
  await extras(2,3,2);
  assert.equal(await at('useTemplate').isChecked(),true);
  const built=await report(), template=built.correction.inspection.template;
  assert.equal(template.used,3);
  assert.equal(template.supplied,4);
  assert.equal(template.rejected[0].index,3);
  assert.doesNotMatch(JSON.stringify(built),/extra_good_|spread|data:image|Uint8/);
  await click('all');
  assert.match(await at('legend').innerText(),/良品模板/);
  await extras(2,2);
  assert.match(await at('templateStatus').innerText(),/保留原模板/);
  assert.deepEqual(await report(),built);
  for (const i of [0,2,5]) {
    await replace(i);
    assert.match(await at('templateStatus').innerText(),i===5?/尺寸/:/良品相同/);
    assert.deepEqual(await report(),built);
  }
  await replace(6);
  const next=await report();
  assert.equal(next.image,'anchor.png  /  replacement.png');
  assert.deepEqual(next.correction.inspection.template,template);
  assert.doesNotMatch(JSON.stringify(next),/digest|extra_good_|sample\.png/i);
  await replace(1,'sample');
  assert.deepEqual(await report(),built);
  await click('multiscale');
  await click('adaptive');
  const combined=(await report()).correction.inspection;
  assert.ok(combined.multiscale&&combined.adaptive&&combined.applied);
  assert.deepEqual(combined.template,template);
  await at('range').fill('45');
  assert.deepEqual((await report()).correction.inspection.template,template);
  await at('range').fill('42');
  for (const width of [320,390,880,1024]) {
    await page.setViewportSize({width,height:730});
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'overflow at '+width);
    assert.equal(await at('jumpDetection').isVisible(),width<=880);
    if (width<=880) {
      await click('jumpDetection');
      const rect=await at('multiscale').boundingBox();
      assert.ok(rect.y>0&&rect.y+rect.height<730);
    }
  }
  await page.setViewportSize({width:1360,height:930});
  await click('resetCorrection');
  assert.deepEqual(await report(),original);
  await click('useTemplate');
  assert.deepEqual(await report(),built);
  const profile={version:1,model:'opencv-pinhole',width:320,height:240,fx:300,fy:300,
    cx:160,cy:120,distortion:[.05,0,0,0,0],views:10,rms:.3};
  await at('cameraFile').setInputFiles({name:'profile.json',mimeType:'application/json',
    buffer:Buffer.from(JSON.stringify(profile))});
  await at('applyCamera').check();
  assert.equal(await at('templateControls').isVisible(),false);
  assert.match(await at('templateStatus').innerText(),/重新添加/);
  await extras(2,3);
  const calibrated=(await report()).correction;
  assert.ok(calibrated.camera&&calibrated.inspection.applied);
  await click('forgetTemplate');
  assert.equal((await report()).correction.inspection,undefined);
  await extras(2,3);
  await pair(4,4);
  assert.equal(await at('templateControls').isVisible(),false);
  await extras(2,3);
  assert.match(await at('templateStatus').innerText(),/参考图与待测图相同/);
  await click('adaptive');
  assert.equal((await report()).correction.inspection.applied,false);
  assert.match(await at('correctionStatus').innerText(),/未生效/);
  assert.deepEqual(errors,[]);
  console.log('OK: independent and combined inspection, good-board checks, template reuse, reset, calibration, fallback, privacy and responsive layout');
} finally {await browser.close();}
