// Exercise the offline feedback loop on generated charts, entirely in memory.
import {strict as assert} from 'node:assert';
import {readFile} from 'node:fs/promises';
import {chromium} from 'playwright-core';

const browser=await chromium.launch({channel:'chrome',chromiumSandbox:true});
try {
  const page=await browser.newPage({viewport:{width:1360,height:940}});
  page.setDefaultTimeout(15000);
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  page.on('request',r=>{if (/^https?:/.test(r.url())) errors.push(r.url());});
  const at=id=>page.locator('#'+id),click=id=>at(id).click();
  const save=async (id,name)=>{
    const ready=page.waitForEvent('download');
    await click(id);
    const file=await ready;
    assert.equal(file.suggestedFilename(),name);
    return JSON.parse(await readFile(await file.path(),'utf8'));
  };
  await page.goto(new URL('../Label-Lens.html#diff',import.meta.url).href);
  const charts=await page.evaluate(()=>{
    const chart=name=>{
      const c=document.createElement('canvas');
      c.width=384;c.height=288;
      const g=c.getContext('2d'),offset=name==='dim'?-4:name==='bright'?4:0;
      const gray=n=>'rgb('+[n+offset,n+offset,n+offset].join(',')+')';
      g.fillStyle=gray(36);g.fillRect(0,0,c.width,c.height);
      let seed=173;
      for(let i=0;i<108;i++){
        seed=(Math.imul(seed,1664525)+1013904223)>>>0;
        const level=36+Math.floor(seed*170/2**32);
        if(level>90) {
          g.fillStyle=gray(level);
          g.fillRect(7+32*(i%12),6+32*Math.floor(i/12),20,20);
        }
      }
      if(name==='a'||name==='b')for(let i=0;i<4;i++) {
        const size=19+i*3;
        g.fillStyle='rgb('+[241-i*10,36+i*5,14].join(',')+')';
        g.fillRect(30+i*86,(name==='a'?39:180)+10*(i%2),size,size);
      }
      return c.toDataURL().split(',')[1];
    };
    return Object.fromEntries(['base','dim','bright','a','b'].map(n=>[n,chart(n)]));
  });
  const photo=(name,file=name)=>({name:file+'.png',mimeType:'image/png',buffer:Buffer.from(charts[name],'base64')});
  const replace=async (name,file)=>{
    await at('sampleFile').setInputFiles(photo(name,file));
    await page.waitForFunction(()=>!document.querySelector('#changeSample').disabled&&
      !document.querySelector('#markMissing').disabled);
  };
  const mark=async (index,action)=>{
    await page.locator('#entries [data-index="'+index+'"]').click();
    await click(action);
  };
  const counts=async (a,b)=>assert.equal(await at('feedbackCounts').textContent(),'本次反馈　正例 '+a+'　负例 '+b);
  const upload=async raw=>{
    await at('rankFile').setInputFiles({name:'rank.json',mimeType:'application/json',buffer:Buffer.from(raw)});
    await page.waitForFunction(()=>!document.querySelector('#loadRanker').disabled);
  };
  await click('open');
  await at('image').setInputFiles(photo('base'));
  await at('second').setInputFiles(photo('a'));
  await click('run');
  await at('files').waitFor({state:'hidden'});
  await page.locator('#learningPanel summary').click();
  assert.equal(await at('rankEnabled').isVisible(),false);
  await click('multiscale');
  await click('adaptive');
  assert.equal(await at('rankEnabled').isVisible(),false);
  await at('templateFiles').setInputFiles([photo('dim'),photo('bright')]);
  await at('rankEnabled').waitFor();
  assert.equal(await at('rankEnabled').isChecked(),false);
  await click('adjustLight');
  assert.equal(await at('rankEnabled').isVisible(),false);
  await click('adjustLight');
  const original=await save('report','report.json');
  assert.equal(original.boxes.length,4);
  await click('rankEnabled');
  const assertOrder=async()=>{
    const rows=await page.locator('#entries .entry[data-score]').evaluateAll(items=>
      items.map(btn=>({id:+btn.dataset.index,score:+btn.dataset.score})));
    assert.deepEqual(rows.map(r=>r.id).sort(),[1,2,3,4]);
    assert.ok(rows.every(({score},i)=>score>=0&&score<=1&&(!i||score<=rows[i-1].score)));
    assert.equal(await page.locator('#entries [aria-pressed=true]').getAttribute('data-index'),String(rows[0].id));
  };
  await assertOrder();
  assert.deepEqual(await save('report','report.json'),original);
  await mark(1,'markMissing');
  await mark(1,'markFalse');
  await counts(0,1);
  await click('undoFeedback');
  await counts(0,0);
  await mark(1,'markMissing');
  await mark(2,'markOther');
  await mark(3,'markFalse');
  await mark(4,'markFalse');
  await counts(2,2);
  assert.ok(await at('trainRanker').isDisabled());
  await at('rankTask').selectOption('missing');
  await counts(1,3);
  await replace('b','a'); // Same name, different decoded pixels.
  await mark(1,'markMissing');
  await mark(2,'markMissing');
  await mark(3,'markFalse');
  await counts(3,4);
  await replace('a','renamed'); // Same pixels, different name.
  await mark(1,'markMissing');
  await counts(3,4);
  await click('trainRanker');
  await assertOrder();
  const local=await save('saveRanker','ranker-missing.json');
  assert.equal(local.task,'missing');
  assert.equal(local.positive,3);
  assert.equal(local.negative,4);
  assert.doesNotMatch(JSON.stringify(local),/\.png|features|feedback|digest/);
  await at('rankTask').selectOption('general');
  await counts(4,3);
  await click('trainRanker');
  assert.equal((await save('saveRanker','ranker-general.json')).positive,4);
  await click('restoreRankers');
  assert.ok(await at('saveRanker').isDisabled());
  await upload(JSON.stringify({...local,notes:'DO_NOT_EXPORT'}));
  assert.equal(await at('rankTask').inputValue(),'missing');
  assert.deepEqual(await save('saveRanker','ranker-missing.json'),local);
  for(const bad of ['{',' '.repeat(32769),JSON.stringify({...local,weights:[]})]) {
    await upload(bad);
    assert.match(await at('rankMessage').innerText(),/现有模型保留/);
    assert.deepEqual(await save('saveRanker','ranker-missing.json'),local);
  }
  await click('rankEnabled');
  await assertOrder();
  const final=await save('report','report.json');
  assert.deepEqual(final.boxes,original.boxes);
  assert.doesNotMatch(JSON.stringify(final),/feedback|weights|digest|features/);
  await page.setViewportSize({width:320,height:690});
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  await click('clearFeedback');
  await counts(0,0);
  assert.deepEqual(await save('saveRanker','ranker-missing.json'),local);
  await mark(1,'markMissing');
  await page.reload();
  await page.locator('#learningPanel').waitFor();
  await counts(0,0);
  assert.ok(await at('saveRanker').isDisabled());
  assert.deepEqual(errors,[]);
  console.log('OK: offline candidate ranking, stable IDs, frame-level deduplication, independent tasks, local model round-trip and reset');
} finally {await browser.close();}
