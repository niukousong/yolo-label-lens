// Optional end-to-end check. No external services or preinstalled model required.
import {strict as assert} from 'node:assert';
import {readFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {chromium} from 'playwright-core';

const browser = await chromium.launch({channel:'chrome', chromiumSandbox:true});
try {
  const page = await browser.newPage({viewport:{width:1360,height:900}});
  const errors = [];
  page.on('pageerror', e=>errors.push(e.message));
  page.on('request', r=>{ if (/^https?:/.test(r.url())) errors.push(r.url()); });
  page.setDefaultTimeout(10000);
  const at = id=>page.locator('#'+id);
  const click = id=>at(id).click();
  const save = async (id, name)=>{
    const promise = page.waitForEvent('download');
    await click(id);
    const file = await promise;
    assert.equal(file.suggestedFilename(),name);
    return readFile(await file.path(),'utf8');
  };
  const audit = async ()=>JSON.parse(await save('open','split-audit.json'));
  const html = ()=>save('saveHTML','label-lens-report.html');
  const wait = ()=>page.waitForFunction(()=>!document.getElementById('open').disabled);
  const located = ()=>page.waitForFunction(()=>document.querySelector('#toggleBoxes').getAttribute('aria-pressed')==='true' &&
    document.querySelector('#pairStatus').textContent.includes('处变化'));
  const open = new URL('../Label-Lens.html', import.meta.url).href;
  await page.goto(open);
  await located();
  const initial = await audit();
  assert.equal(initial.source,'VisA-pcb4');
  assert.equal(initial.complete,true);
  assert.deepEqual(initial.quality.classes.map(x=>[x.id,x.train,x.val]),[[0,2,3],[1,1,0],[2,0,1]]);
  assert.deepEqual(initial.quality.resolutions,[{width:1358,height:1104,train:3,val:3}]);
  const first = initial.inspections[0];
  assert.equal(first.train,'0452.JPG');
  assert.equal(first.val,'057.JPG');
  assert.equal(first.structural,true);
  assert.equal(first.locations.expected,3);
  assert.ok(first.locations.covered>=2);
  assert.equal(await page.locator('#pairCrops canvas').count(),6);
  await page.locator('.sample-label').last().click();
  await at('overview').waitFor();
  const annotation=JSON.parse(await save('report','report.json'));
  assert.equal(annotation.rows.length,3);
  assert.equal(annotation.issues.length,0);
  await click('splits');
  await click('inspectPair');
  await at('diffOption').waitFor();
  const fine = JSON.parse(await save('report','report.json'));
  assert.equal(fine.structural,true);
  assert.equal(fine.boxes.length,first.regions);
  await click('splits');
  await click('pairRobust');
  await located();
  const raw = (await audit()).inspections[0];
  assert.ok(!raw.structural && raw.regions>first.regions);
  await click('pairRobust');
  await located();
  await at('minScore').fill('85');
  await located();
  const normal = page.locator('#splitGroups .entry').filter({hasText:'0060.JPG'}).filter({hasText:'0452.JPG'});
  await normal.click();
  await located();
  const control = (await audit()).inspections.find(i=>i.val==='0060.JPG' && i.train==='0452.JPG');
  assert.equal(control.locations.expected,0);
  assert.equal(control.regions,control.locations.outside);
  console.log('VisA 0452 → 057',first,'pixel mode',raw.regions,'0452 → 0060 control',control.regions);
  await click('seeQuality');
  await at('fieldNotes').locator('summary').click();
  await at('batch').fill('batch-ABC');
  await at('station').fill('<img src=x>');
  const share = await html();
  assert.doesNotMatch(share,/batch-ABC|0452\.JPG|<img|<script|FileSystem/);
  assert.match(share,/VisA/);
  await click('includeDetails');
  const details = await html();
  assert.match(details,/batch-ABC/);
  assert.match(details,/&lt;img src=x&gt;/);
  assert.match(details,/0452\.JPG/);
  assert.doesNotMatch(JSON.stringify(await audit()),/batch-ABC/);
  assert.doesNotMatch(details,/<img|<script/);

  // Exercise the independent two-photo workflow on every other board. Expected
  // rectangles are used only for this post-hoc diagnostic, not for inference.
  const cases = {
    '0060': [], '005': [[635,688,88,51]], '049': [[287,414,200,204],[971,493,49,106]],
    '057': [[299,386,191,224],[684,290,55,123],[967,482,54,126]], '083': [[561,447,59,103]]
  };
  const sample = id=>fileURLToPath(new URL('../samples/'+id+'.JPG',import.meta.url));
  await click('diff');
  for (const [id,truth] of Object.entries(cases)) {
    await click('open');
    await at('image').setInputFiles(sample('0452'));
    await at('second').setInputFiles(sample(id));
    await click('run');
    await at('files').waitFor({state:'hidden'});
    const result=JSON.parse(await save('report','report.json'));
    assert.equal(result.structural,true);
    assert.equal(await at('alert').isVisible(),Math.max(Math.abs(result.dx),Math.abs(result.dy))===6);
    const hits=new Set();
    let outside=0;
    for (const b of result.boxes) {
      const cx=b.x+b.w/2, cy=b.y+b.h/2;
      const match=truth.findIndex(([x,y,w,h])=>x<=cx && cx<=x+w && y<=cy && cy<=y+h);
      if (match===-1) outside++;
      else hits.add(match);
    }
    console.log(id, {expected:truth.length, detected:result.boxes.length, covered:hits.size, outside});
    if (id==='057') assert.deepEqual(first.locations,{expected:3,covered:hits.size,outside});
    if (id==='0060') assert.equal(result.boxes.length,control.regions);
  }
  await click('quality');
  // Replace demo with unique, non-overlapping images. Check annotation and
  // photometric analysis beyond duplicate groups, with synthetic user data.
  const make = async (name,color)=>{
    const b64=await page.evaluate(c=>{
      const t=document.createElement('canvas'); t.width=t.height=32;
      const ctx=t.getContext('2d');ctx.fillStyle=c;ctx.fillRect(0,0,32,32);
      return t.toDataURL().split(',')[1];
    },color);
    return {name,mimeType:'image/png',buffer:Buffer.from(b64,'base64')};
  };
  const txt=(name,body)=>({name,mimeType:'text/plain',buffer:Buffer.from(body)});
  await at('trainFiles').setInputFiles([await make('alpha.png','black'),await make('secret.png','red')]);
  assert.ok(await at('saveHTML').isDisabled());
  assert.equal(await at('batch').inputValue(),'');
  assert.equal(await at('includeDetails').isChecked(),false);
  await at('valFiles').setInputFiles([await make('beta.png','white')]);
  await wait();
  assert.equal((await audit()).annotations.enabled,false);
  const line='1 .5 .5 .1 .4';
  await at('trainLabelFiles').setInputFiles([txt('alpha.txt',line+'\n'+line),txt('orphan.txt','')]);
  await wait();
  await at('valLabelFiles').setInputFiles([txt('beta.txt','0 .3 .2 1 1')]);
  await wait();
  const current = await audit();
  assert.equal(current.source,'local');
  assert.equal(current.complete,false);
  assert.equal(current.groups.length,0);
  assert.deepEqual(current.inspections,[]);
  for (const code of ['invalid','dark','bright','flat','orphan','missing','duplicates','tiny']) {
    assert.ok(current.quality.issues.some(i=>i.code===code), code);
  }
  const safe = await html();
  assert.doesNotMatch(safe,/alpha|beta|secret|orphan\.txt|VisA/);
  await at('qFilter').selectOption('missing');
  assert.equal(await page.locator('[data-kind]:visible').count(),1);
  for(const width of [320,390,768,881,1024]){
    await page.setViewportSize({width,height:840});
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth),0);
  }
  await click('clearSplits');
  assert.equal(await at('qualityBody').innerText(),'');
  assert.ok(await at('saveHTML').isDisabled());
  await page.goto(open+'#quality');
  await page.reload();
  await wait();
  assert.ok(await at('qualityBody').isVisible());
  assert.deepEqual(errors,[]);
  console.log('OK: real samples, controls, field notes, HTML privacy, unique files, warnings, reset, layout');
} finally {
  await browser.close();
}
