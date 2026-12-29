import test from 'node:test';
import assert from 'node:assert/strict';
import {summarizeQuality} from '../quality.js';
import {analyzeLabels} from '../conflicts.js';
import {parseBox} from '../core.js';

const image = (index, width = 80, height = 100) => ({
  index, path: index + '.png', width, height, brightness: 120, contrast: 45, flags: []
});
const box = (classId, w = .1, h = .08) => ({classId, x: .45, y: .5, w, h});
const ok = (split, index, boxes = []) => ({split, index, status: 'ok', boxes});
const input = {
  images: {train: [image(0)], val: [image(0)]}, items: [ok('train', 0), ok('val', 0)],
  skipped: [], orphans: [], selected: {train: true, val: true}
};
const summarize = changes => summarizeQuality({...input, ...changes});

test('all valid TXT files contribute, including negatives and images outside duplicate groups', async () => {
  const images = {train: [image(0), image(1), image(2, 240, 320)], val: [image(0, 320, 240)]};
  const txt = (index, text) => new File([text], index + '.txt');
  const a = '7 .25 .5 .2 .3', b = '3 .55 .5 .16 .25';
  const labels = {train: [txt(0, a + '\n' + b), txt(1, a), txt(2, '')], val: [txt(0, b)]};
  const {items, orphans} = await analyzeLabels([], labels, {images, parseBox});
  const result = summarize({images, items, orphans});
  const side = {
    images: 3, skipped: 0, selected: true, valid: 3, empty: 1, missing: 0, invalid: 0,
    ambiguous: 0, unreadable: 0, orphans: 0, boxes: 3, tiny: 0, duplicates: 0, flagged: 0
  };
  assert.deepEqual(result, {
    train: side, val: {...side, images: 1, valid: 1, empty: 0, boxes: 1},
    classes: [
      {id: 3, train: 1, val: 1, trainImages: 1, valImages: 1},
      {id: 7, train: 2, val: 0, trainImages: 2, valImages: 0}
    ],
    resolutions: [
      {width: 80, height: 100, train: 2, val: 0},
      {width: 240, height: 320, train: 1, val: 0},
      {width: 320, height: 240, train: 0, val: 1}
    ],
    issues: [], complete: true
  });
  assert.deepEqual(JSON.parse(JSON.stringify(result)), result);
});

test('tiny boxes are strictly below eight pixels and duplicate extras retain their class counts', () => {
  const tiny = box(8, .099);
  const items = [
    ok('train', 0, [box(8), box(1), tiny, {...tiny, line: 2}, {...tiny}, box(1, .099), box(1, .2, .079)]),
    ok('val', 0, [tiny])
  ];
  const result = summarize({items});
  assert.equal(result.train.boxes, 7);
  assert.equal(result.train.tiny, 5);
  assert.equal(result.train.duplicates, 2);
  assert.equal(result.val.tiny, 1);
  assert.equal(result.val.duplicates, 0);
  assert.deepEqual(result.classes, [
    {id: 8, train: 4, val: 1, trainImages: 1, valImages: 1},
    {id: 1, train: 3, val: 0, trainImages: 1, valImages: 0}
  ]);
  assert.deepEqual(result.issues.map(i => [i.split, i.code]), [
    ['train', 'tiny'], ['train', 'duplicates'], ['val', 'tiny']
  ]);
  assert.equal(result.complete, true);
});

test('image-only audits count each flagged image once and report every signal', () => {
  const images = {
    train: [{...image(0), brightness: 15, contrast: 0, flags: ['dark', 'flat']}],
    val: [{...image(0), brightness: 248, contrast: 8, flags: ['bright', 'lowContrast']}]
  };
  const result = summarize({images, selected: {train: false, val: false}, items: []});
  assert.equal(result.train.flagged, 1);
  assert.equal(result.val.flagged, 1);
  assert.equal(result.train.missing + result.val.missing, 0);
  assert.equal(result.train.valid + result.val.valid, 0);
  assert.deepEqual(result.issues.map(i => i.code), ['dark', 'flat', 'bright', 'lowContrast']);
  assert.ok(result.issues.every(i => i.detail && !i.detail.includes('undefined')));
  assert.deepEqual(result.resolutions, [{width: 80, height: 100, train: 1, val: 1}]);
  assert.equal(result.complete, true);
});

test('one-sided labels, missing inputs and zero decoded images cannot certify a complete scan', () => {
  const partial = summarize({selected: {train: true, val: false},
    items: [ok('train', 0), {split: 'val', index: 0, status: 'unselected'}]});
  assert.equal(partial.complete, false);
  assert.equal(partial.val.missing, 0);
  assert.deepEqual(partial.issues, []);
  const absent = summarize({items: [ok('train', 0)]});
  assert.equal(absent.complete, false);
  assert.equal(absent.val.missing, 1);
  assert.equal(summarize({images: {train: [], val: [image(0)]}}).complete, false);
  assert.equal(summarize({images: {train: [], val: []}, items: [], selected: {train: false, val: false}}).complete, false);
});

test('invalid, missing, ambiguous and unreadable TXT are separate from empty files', () => {
  const images = {train: [0, 1, 2, 3, 4].map(i => image(i)), val: [image(0)]};
  const errors = ['invalid', 'missing', 'ambiguous', 'unreadable'].map((status, index) => ({
    split: 'train', index, status, reason: '第 1 行 · 格式错误',
    labelPath: index === 0 ? 'line/0.txt' : null, boxes: [box(77)]
  }));
  const result = summarize({images, items: [...errors, ok('train', 4), ok('val', 0)]});
  for (const item of errors) assert.equal(result.train[item.status], 1);
  assert.equal(result.train.valid, 1);
  assert.equal(result.train.empty, 1);
  assert.equal(result.train.boxes, 0);
  assert.equal(result.issues.length, 4);
  assert.match(result.issues[0].detail, /line\/0\.txt.*第 1 行/);
  assert.equal(result.complete, false);
});

test('orphan TXT prompts a review, a skipped image prevents completion and indices can have gaps', () => {
  const orphans = [{split: 'val', path: 'extra.txt'}];
  assert.equal(summarize({orphans}).complete, true);
  const result = summarize({
    orphans, skipped: [{split: 'train', path: '0.png', reason: '空文件'}],
    images: {train: [image(1, 160, 200)], val: [image(0)]},
    items: [ok('val', 0), ok('train', 1, [box(4, .05, .04)])]
  });
  assert.equal(result.train.skipped, 1);
  assert.equal(result.val.orphans, 1);
  assert.equal(result.train.images, 1);
  assert.equal(result.train.boxes, 1);
  assert.equal(result.train.tiny, 0);
  assert.deepEqual(result.issues.map(i => [i.path, i.code]), [['0.png', 'skipped'], ['extra.txt', 'orphan']]);
  assert.equal(result.complete, false);
});

test('summaries do not expose input records or mutate them across repeated scans', () => {
  const data = {...input,
    images: {train: [{...image(0), features: 'secret'}], val: [image(0)]},
    items: [{...ok('train', 0, [{...box(3), x: .123456}]), raw: 'secret'}, ok('val', 0)],
    orphans: [{split: 'train', path: 'extra.txt', file: 'secret'}]
  };
  const copy = structuredClone(data);
  const result = summarizeQuality(data);
  assert.deepEqual(summarizeQuality(data), result);
  assert.deepEqual(data, copy);
  assert.doesNotMatch(JSON.stringify(result), /secret|0\.123456|"features"|"raw"|"file"|"classId"/);
  assert.deepEqual(Object.keys(result.issues[0]).sort(), ['code', 'detail', 'path', 'split']);
});
