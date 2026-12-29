// Optional offline UI test. Build the standalone page before running this file.
import {strict as assert} from 'node:assert';
import {mkdtemp, mkdir, writeFile, readFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {chromium} from 'playwright-core';

const browser = await chromium.launch({channel:'chrome', chromiumSandbox:true});
const temp = await mkdtemp(join(tmpdir(), 'lens-test-'));
try {
  const page = await browser.newPage({viewport: {width:1360, height:860}});
  const errors = [];
  page.on('pageerror', err => errors.push(err.message));
  page.on('request', request => {
    if (/^https?:/.test(request.url())) errors.push('Unexpected network request');
  });
  page.setDefaultTimeout(8000);
  const $ = selector => page.locator(selector);
  const click = id => $('#' + id).click();
  const result = async () => {
    const download = page.waitForEvent('download');
    await click('open');
    const file = await download;
    assert.equal(file.suggestedFilename(), 'split-audit.json');
    return JSON.parse(await readFile(await file.path(), 'utf8'));
  };
  const ready = () => page.waitForFunction(() => !document.querySelector('#open').disabled);
  const select = async (id, files) => {
    await $('#' + id).setInputFiles(files);
    await ready();
  };
  const rows = $('#splitGroups .entry');
  await page.goto(new URL('../Label-Lens.html#splits', import.meta.url).href);
  await click('swapSample');
  await ready();
  const demo = await result();
  assert.equal(demo.groups.length, 2);
  assert.equal(demo.annotations.conflicts, 1);
  assert.equal(demo.annotations.groups[0].variants, 2);
  assert.equal(demo.annotations.groups[1].status, 'consistent');
  assert.equal(demo.quality.train.boxes, 5);
  assert.equal(demo.quality.val.boxes, 3);
  assert.equal(demo.quality.issues.filter(i=>i.code==='missing').length, 3);
  assert.equal(demo.complete, false);
  assert.doesNotMatch(JSON.stringify(demo), /"boxes":\[|"(pattern|features|raw|classId|x|y|w|h)"/);
  await click('tabConflict');
  assert.equal(await rows.count(), 1);
  assert.match(await $('#pairStatus').innerText(), /同框类别不同/);
  await click('toggleBoxes');
  assert.equal(await $('#toggleBoxes').getAttribute('aria-pressed'), 'false');
  await $('#splitPaths select').last().selectOption('1');
  assert.match(await $('#pairStatus').innerText(), /一致/);
  await $('#splitPaths select').last().selectOption('2');
  assert.match(await $('#pairStatus').innerText(), /类别不同/);
  await $('#splitPaths summary').first().click();
  assert.match(await $('#splitPaths').innerText(), /L1 · 类别 0/);

  await click('tabSimilar');
  const candidates = demo.similarity.pairs;
  const jpeg = candidates.findIndex(p => p.val[0].path === 'board-export.jpg' && p.train[0].path === 'pcb-014.png');
  const fault = candidates.findIndex(p => p.val[0].path === 'sample-72.png' && p.train[0].path === 'pcb-015.png');
  assert.ok(jpeg >= 0 && fault >= 0);
  assert.equal(await rows.count(), candidates.length);
  await rows.nth(fault).click();
  await click('toggleBoxes');
  await page.waitForFunction(() => document.querySelector('#pairStatus').textContent.includes('2 处变化'));
  await click('toggleBoxes');
  await $('#minScore').fill('100');
  const narrow = await result();
  assert.equal(narrow.similarity.threshold, 100);
  assert.ok(narrow.similarity.pairs.every(p => p.score === 100));
  assert.ok(narrow.similarity.pairs.length < candidates.length);
  assert.equal(narrow.similarity.pairs.length, await rows.count());
  assert.equal(narrow.groups.length, 2);
  await $('#minScore').fill('85');
  assert.ok(await rows.count() >= candidates.length);
  for (const width of [320,390,768,1024]) {
    await page.setViewportSize({width,height:840});
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), 0);
  }
  await page.setViewportSize({width:1360,height:860});

  // Two different directory roots and names. Same bytes, same relative subfolder.
  const data = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 32;
    canvas.getContext('2d').fillRect(2, 2, 20, 10);
    return canvas.toDataURL().split(',')[1];
  });
  const root = (side, type) => join(temp, side, type);
  const label = '0 .3 .4 .2 .2', extra = '1 .7 .7 .1 .1';
  const put = async (side, type, name, bytes) => {
    const dir = join(root(side, type), 'batch');
    await mkdir(dir, {recursive:true});
    await writeFile(join(dir, name), bytes);
  };
  await put('train','images','a.png',Buffer.from(data, 'base64'));
  await put('val','images','b.png',Buffer.from(data, 'base64'));
  await put('train','labels','a.txt',label + '\n' + extra);
  await put('val','labels','b.txt',extra + '\n' + label);
  await $('#trainFolder').setInputFiles(root('train','images'));
  assert.ok(await $('#open').isDisabled());
  await select('valFolder', root('val','images'));
  assert.equal((await result()).annotations.enabled, false);
  await select('trainLabelFolder', root('train','labels'));
  assert.equal((await result()).complete, false);
  await select('valLabelFolder', root('val','labels'));
  const equal = await result();
  assert.equal(equal.annotations.groups[0].status, 'consistent');
  assert.equal(equal.annotations.groups[0].items[0].labelPath, 'batch/a.txt');
  assert.ok(!JSON.stringify(equal).includes(temp));
  for (const [raw, expected] of [
    [label, '框数不同'], ['', '框数不同'], ['0 .4 .4 .2 .2\n' + extra, '位置或大小不同'],
    ['3 .3 .4 .2 .2\n' + extra, '同框类别不同']
  ]) {
    await put('val','labels','b.txt',raw);
    await select('valLabelFolder',root('val','labels'));
    assert.equal((await result()).annotations.conflicts, 1);
    assert.ok((await $('#pairStatus').innerText()).includes(expected));
  }
  await put('val','labels','b.txt','invalid');
  await select('valLabelFolder',root('val','labels'));
  const broken = await result();
  assert.equal(broken.complete, false);
  assert.equal(broken.annotations.conflicts, 0);
  assert.equal(broken.annotations.groups[0].items[1].status, 'invalid');
  await select('valFolder',root('val','images'));
  assert.equal((await result()).annotations.groups[0].items[1].status, 'missing');
  await click('clearSplits');
  assert.ok(await $('#open').isDisabled());
  assert.deepEqual(errors, []);
  console.log('OK: offline conflicts, similarity, localization, threshold, responsive layout, folder matching and JSON');
} finally {
  await browser.close();
  await rm(temp, {recursive: true, force: true});
}
