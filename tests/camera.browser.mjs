// Exercise the standalone UI, using local demo boards and generated test pixels.
import {strict as assert} from 'node:assert';
import {readFile} from 'node:fs/promises';
import {chromium} from 'playwright-core';

const browser=await chromium.launch({channel:'chrome',chromiumSandbox:true});
try {
  const page=await browser.newPage({viewport:{width:1360,height:930}});
  const errors=[];
  page.on('pageerror', e=>errors.push(e.message));
  page.on('request', r=>{if (/^https?:/.test(r.url())) errors.push(r.url());});
  page.setDefaultTimeout(12000);
  const at=id=>page.locator('#'+id), click=id=>at(id).click();
  const report=async()=>{
    const download=page.waitForEvent('download');
    await click('report');
    const file=await download;
    assert.equal(file.suggestedFilename(),'report.json');
    return JSON.parse(await readFile(await file.path(),'utf8'));
  };
  const upload=data=>at('cameraFile').setInputFiles({
    name:'params.json',mimeType:'application/json',buffer:Buffer.from(data)
  });
  const ready=()=>page.waitForFunction(()=>document.querySelector('#cameraControls').hidden===false);
  await page.goto(new URL('../Label-Lens.html',import.meta.url).href);
  await page.waitForFunction(()=>document.querySelector('#pairStatus').textContent.includes('处变化'));
  await click('inspectPair');
  await at('diffOption').waitFor();
  const original=await report();
  assert.equal(original.correction,undefined);
  assert.equal(original.structural,true);
  await click('alignPair');
  await click('adjustLight');
  const enhanced=await report();
  assert.equal(enhanced.correction.baselineRegions,original.boxes.length);
  assert.equal(enhanced.correction.registration.accepted,true);
  assert.equal(enhanced.correction.coordinates,'sample');
  assert.equal(typeof enhanced.correction.lighting.applied,'boolean');
  assert.ok(enhanced.correction.validFraction>.9);
  assert.equal(enhanced.dx,0);
  await click('all');
  await click('overlay');
  await click('resetCorrection');
  assert.deepEqual(await report(),original);

  // A synthetic test profile exercises the UI only, not a calibration of VisA.
  const profile={model:'opencv-pinhole',version:1,width:original.width,height:original.height,
    fx:1300,fy:1300,cx:original.width/2,cy:original.height/2,
    distortion:[.25,-.01,.0001,0,0],views:12,rms:.25,notes:'DO_NOT_EXPORT'};
  await upload('{');
  await page.waitForFunction(()=>document.querySelector('#alert').textContent.includes('无法解析'));
  await upload(JSON.stringify({...profile,width:640}));
  await page.waitForFunction(()=>document.querySelector('#alert').textContent.includes('分辨率'));
  assert.equal(await at('cameraControls').isVisible(),false);
  await upload(JSON.stringify(profile));
  await ready();
  assert.equal(await at('applyCamera').isChecked(),false);
  assert.deepEqual(await report(),original);
  await click('applyCamera');
  const corrected=await report();
  assert.equal(corrected.correction.coordinates,'rectified-sample');
  assert.equal(corrected.correction.camera.views,12);
  assert.ok(corrected.correction.validFraction<1);
  assert.doesNotMatch(JSON.stringify(corrected),/DO_NOT_EXPORT|params\.json|data:image|Uint8/);
  for (const w of [320,390,880,1024]) {
    await page.setViewportSize({width:w,height:730});
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'overflow at '+w);
  }
  await page.setViewportSize({width:1360,height:930});
  await click('forgetCamera');
  assert.deepEqual(await report(),original);
  await upload(JSON.stringify(profile));
  await ready();
  await click('applyCamera');

  const frames=await page.evaluate(()=>[0,1].map(bright=>{
    const c=document.createElement('canvas');
    c.width=256;c.height=192;
    const ctx=c.getContext('2d'), pixels=ctx.createImageData(c.width,c.height);
    for (let y=0;y<192;y++) for (let x=0;x<256;x++) {
      const g=76+((Math.floor(x/24)*37+Math.floor(y/16)*59)%90)+bright*(x/2-64);
      pixels.data.set([g+8,g,g-5,255],4*(y*256+x));
    }
    ctx.putImageData(pixels,0,0);
    return c.toDataURL().split(',')[1];
  }));
  await click('open');
  for (const [i,id] of ['image','second'].entries())
    await at(id).setInputFiles({name:id+'.png',mimeType:'image/png',buffer:Buffer.from(frames[i],'base64')});
  await click('run');
  await at('files').waitFor({state:'hidden'});
  assert.equal(await at('cameraControls').isVisible(),false);
  assert.equal((await report()).correction,undefined);
  await click('diffRobust');
  const before=await report();
  assert.ok(before.boxes.length>0);
  await click('adjustLight');
  const after=await report();
  assert.ok(after.correction.lighting.applied);
  assert.equal(after.boxes.length,0);
  assert.match(await at('correctionStatus').innerText(),/核查有无漏检/);
  await click('resetCorrection');
  assert.deepEqual(await report(),before);
  assert.deepEqual(errors,[]);
  console.log('OK: standalone corrections, profile validation and reset, report coordinates, lighting, warning, responsive layout');
} finally {await browser.close();}
