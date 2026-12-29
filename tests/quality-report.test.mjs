import test from 'node:test';
import assert from 'node:assert/strict';
import {imageRules} from '../image-quality.js';
import {summarizeQuality} from '../quality.js';
import {qualityDocument, qualityMarkup} from '../quality-report.js';
import {exportAudit} from '../split-review.js';

const image = (index, extra = {}) => ({index, path: 'board-' + index + '.png', width: 800,
  height: 600, brightness: 115, contrast: 40, flags: [], ...extra});
const box = classId => ({classId, x: .123456, y: .5, w: .15, h: .1});
const ok = (split, index, boxes = [box(0)]) => ({split, index, status: 'ok', boxes});
function snapshot({
  images = {train: [image(0)], val: [image(0)]},
  items = [ok('train', 0), ok('val', 0)], selected = {train: true, val: true},
  skipped = [], orphans = [], groups = [], reviews = [], pairs = [], inspections = [], source = 'local'
} = {}) {
  const quality = summarizeQuality({images, items, skipped, orphans, selected});
  quality.imageRules = imageRules;
  const counts = {train: images.train.length, val: images.val.length, skipped: skipped.length};
  const data = exportAudit({
    mode: 'splits', algorithm: 'SHA-256', counts, groups, reviews, skipped, similar: {pairs, truncated: 0}
  }, {threshold: 94.5, ignored: {train: 0, val: 0}, sample: source !== 'local',
    labelsSelected: selected.train || selected.val});
  return {...data, complete: data.complete && quality.complete, source, quality, inspections,
    createdAt: '2026-01-02T03:04:05.000Z'};
}

function withPaths() {
  const marker = '<img src="bad">&';
  const pair = {
    train: [{index: 0, path: 'private-train/' + marker + '.png'}],
    val: [{index: 0, path: 'private-val/board.png'}]
  };
  return snapshot({
    images: {train: [image(0, {path: 'private-image/' + marker})], val: [image(0)]},
    items: [{split: 'train', index: 0, status: 'invalid', labelPath: 'private-label/a.txt',
      reason: 'private-reason/' + marker}, ok('val', 0)],
    skipped: [{split: 'val', index: 1, path: 'private-skip.png', reason: 'private-skip-reason'}],
    orphans: [{split: 'val', path: 'private-orphan.txt'}],
    groups: [{...pair, hash: 'internal-digest', bytes: 1234}],
    reviews: [{items: [{...ok('val', 0), labelPath: 'private-review.txt', reason: 'private-review-note'}],
      status: 'incomplete', variants: 1, incomplete: true}],
    pairs: [{...pair, score: 98.6, trainCopies: 1, valCopies: 1}],
    inspections: [{train: 'private-inspection/' + marker, val: 'private-sample.png',
      score: 98.6, structural: true, regions: 4, dx: 2, dy: -1}]
  });
}

function checkStatic(html) {
  assert.match(html, /^<!doctype html>/i);
  assert.match(html, /default-src 'none'/);
  assert.doesNotMatch(html, /<\/?(?:script|iframe|form|input|select|img|link|object)\b|data:image\//i);
  assert.doesNotMatch(html, /internal-|0\.123456|NaN|Infinity|undefined/);
}

test('default document redacts paths and diagnostic text while retaining useful evidence', () => {
  const data = withPaths();
  const html = qualityDocument(data);
  checkStatic(html);
  assert.doesNotMatch(html, /private-|\.png|\.txt\b/);
  assert.match(html, /98\.6/);
  assert.match(html, /4 处/);
  assert.match(html, /94\.5/);
  assert.match(html, /标注无效/);
  assert.match(html, /2026-01-02/);
  assert.equal(qualityDocument(data, null), html);
});

test('opt-in document escapes file names, diagnostics, class names and approved form fields', () => {
  const data = withPaths();
  data.quality.classNames = ['IC </td><img src="bad">'];
  data.quality.raw = 'internal-raw';
  data.inspections[0].metadata = 'internal-camera';
  const context = {
    batch: 'B<1>&"A"', station: "O'Neil", lighting: '环形灯',
    conditions: '</td><script>test()</script>', extra: 'internal-extra'
  };
  const html = qualityDocument(data, context);
  checkStatic(html);
  for (const key of ['image', 'label', 'reason', 'skip', 'orphan', 'inspection', 'train', 'val'])
    assert.ok(html.includes('private-' + key), key);
  assert.match(html, /B&lt;1&gt;&amp;&quot;A&quot;/);
  assert.match(html, /O&#39;Neil/);
  assert.match(html, /环形灯/);
  assert.match(html, /&lt;script&gt;test\(\)&lt;\/script&gt;/);
  assert.match(html, /IC &lt;\/td&gt;&lt;img/);
  assert.match(html, /private-reason\/&lt;img/);
  assert.doesNotMatch(qualityDocument(data), /private-|环形灯|Neil|internal-/);
});

test('interactive filtering caps each issue type independently and leaves the JSON data intact', () => {
  const orphans = Array.from({length: 101}, (_, i) => ({split: 'train', path: 'lost-' + i + '.txt'}));
  const data = snapshot({orphans, skipped: [{split: 'val', path: 'bad.png', reason: '空文件'}]});
  const markup = qualityMarkup(data);
  assert.match(markup, /id="qFilter"/);
  assert.equal(markup.match(/data-kind="orphan"/g).length, 100);
  assert.doesNotMatch(markup, /lost-100\.txt/);
  assert.match(markup, /bad\.png/);
  assert.match(markup, /JSON/);
  assert.equal(data.quality.issues.length, 102);
});

test('class distribution caps rendered rows but keeps the full class count', () => {
  const data = snapshot({items: [ok('train', 0, Array.from({length: 201}, (_, id) => box(id))), ok('val', 0)]});
  const html = qualityDocument(data);
  checkStatic(html);
  assert.match(html, /201 (个类别|类)/);
  assert.match(html, /ID 199\b/);
  assert.doesNotMatch(html, /ID 200\b/);
  assert.match(html, /JSON/);
  assert.equal(data.quality.classes.length, 201);
});

test('one-sided labels request the missing side rather than infer class absence', () => {
  for (const missing of ['train', 'val']) {
    const selected = {train: missing !== 'train', val: missing !== 'val'};
    const html = qualityDocument(snapshot({selected, items: [ok(missing === 'train' ? 'val' : 'train', 0)]}));
    checkStatic(html);
    assert.match(html, /不完整/);
    assert.ok(html.includes(missing === 'train' ? '训练侧' : '验证侧'));
    assert.doesNotMatch(html, /类别只出现在一侧/);
  }
});

test('zero readable images and image-only scans distinguish unavailable metrics from a clean audit', () => {
  const html = qualityDocument(snapshot({images: {train: [], val: []}, items: [],
    skipped: [{split: 'train', path: 'bad.png', reason: '空文件'}]}));
  checkStatic(html);
  assert.match(html, /不完整/);
  assert.match(html, /跳过/);
  assert.doesNotMatch(html, />100%<\/strong>/);
  const images = qualityDocument(snapshot({items: [], selected: {train: false, val: false}}));
  checkStatic(images);
  assert.match(images, /仅检查图片/);
  assert.match(images, /未检查/);
});

test('recommendations address conflicts, orphan labels, class gaps and image anomalies', () => {
  const pair = {train: [{index: 0, path: 'a.png'}], val: [{index: 0, path: 'b.png'}]};
  const tiny = {...box(1), w: .002};
  const data = snapshot({
    images: {train: [image(0, {flags: ['dark'], brightness: 0})], val: [image(0), image(1)]},
    items: [ok('train', 0, [tiny, tiny]), ok('val', 0), {split: 'val', index: 1, status: 'missing'}],
    orphans: [{split: 'train', path: 'stray.txt'}],
    groups: [{...pair, hash: 'internal-hash', bytes: 42}],
    reviews: [{status: 'conflict', variants: 2, incomplete: false, items: []}],
    pairs: [{...pair, score: 97.7, trainCopies: 1, valCopies: 1}]
  });
  const html = qualityDocument(data);
  checkStatic(html);
  const actions = html.match(/<ol>([\s\S]*?)<\/ol>/)[1];
  for (const hint of ['冲突', '重复', '孤立', '背景', '类别', '极小框', '曝光', '相似'])
    assert.ok(actions.includes(hint), hint);
});

test('clean results still call for sampling and real sample reports keep attribution', () => {
  const html = qualityDocument(snapshot());
  checkStatic(html);
  assert.match(html, /抽查/);
  assert.doesNotMatch(html, /保证通过|无需复核|零缺陷|绝对安全|验收合格/);
  const sample = qualityDocument(snapshot({source: 'VisA-pcb4'}));
  checkStatic(sample);
  assert.match(sample, /VisA/);
  assert.match(sample, /CC BY 4\.0/);
});
