import test from 'node:test';
import assert from 'node:assert/strict';
import {parseBox} from '../core.js';
import {scanSplits} from '../split.js';
import {checkConflicts} from '../conflicts.js';
import {describeImage, findSimilar} from '../similarity.js';
import {compareBoxes, reviewPair, exportAudit} from '../split-review.js';

const a = {classId: 1, x: .2, y: .5, w: .2, h: .3, line: 1};
const b = {...a, classId: 2, x: .7, line: 2};
const duplicate = {...a, line: 3};

test('row order and line numbers do not matter, but duplicate boxes count separately', () => {
  assert.deepEqual(compareBoxes([a, b], [b, duplicate]), {left: [], right: [], changes: []});
  const extra = compareBoxes([a, b, duplicate], [b, a]);
  assert.deepEqual(extra, {left: [duplicate], right: [], changes: ['框数不同']});
  assert.deepEqual(compareBoxes([], [a, a]), {left: [], right: [a, a], changes: ['框数不同']});
});

test('class changes are distinguished from geometry changes after subtracting shared boxes', () => {
  const changed = {...a, classId: 3}, moved = {...b, w: .3};
  assert.deepEqual(compareBoxes([a, duplicate], [a, changed]),
    {left: [duplicate], right: [changed], changes: ['同框类别不同']});
  const result = compareBoxes([a, b, duplicate], [changed, moved]);
  assert.deepEqual(result.left, [a, b, duplicate]);
  assert.deepEqual(result.right, [changed, moved]);
  assert.deepEqual(new Set(result.changes), new Set(['同框类别不同', '框数不同', '框位置或大小不同']));
});

const item = (split, variant) => ({split, variant, status: variant ? 'ok' : 'missing'});
const tr = item('train', 1), tr2 = item('train', 2);
const va = item('val', 1), va2 = item('val', 2);
const noTrain = item('train', null), noVal = item('val', null);

test('review prefers a cross-split disagreement over an earlier equal or missing match', () => {
  assert.deepEqual(reviewPair([noTrain, tr, tr2, noVal, va, va2]), [tr, va2]);
  assert.deepEqual(reviewPair([tr, tr2, va]), [tr2, va]);
  assert.deepEqual(reviewPair([tr, va]), [tr, va]);
});

test('when one side lacks labels, show two valid conflicting copies or fall back to the images', () => {
  assert.deepEqual(reviewPair([noTrain, va, va2]), [va, va2]);
  assert.deepEqual(reviewPair([tr, tr2, noVal]), [tr, tr2]);
  assert.deepEqual(reviewPair([tr, noVal]), [tr, noVal]);
  assert.deepEqual(reviewPair([noTrain, noVal]), [noTrain, noVal]);
});

const options = {threshold: 95, ignored: {train: 1, val: 0}, sample: false, labelsSelected: true};
const file = (name, bytes) => new File([bytes], name);

test('end-to-end export omits boxes, annotation text, image bytes and feature vectors', async () => {
  const source = 'synthetic image bytes';
  const train = [file('one.png', source)], val = [file('two.png', source), file('three.png', 'different')];
  const features = {train: [], val: []};
  const exact = await scanSplits(train, val, {
    validate: () => describeImage(new Uint8ClampedArray(16 * 16 * 4).fill(73), 80, 80),
    onImage: (side, entry) => features[side].push(entry)
  });
  const similar = await findSimilar(features.train, features.val);
  const raw = '95 0.12345 .3 .2 .2';
  const reviews = await checkConflicts(exact.groups, {
    train: [file('one.txt', raw)], val: [file('two.txt', '')]
  }, {parseBox});
  const exported = exportAudit({...exact, reviews, similar}, options);
  const json = JSON.stringify(exported);
  assert.doesNotMatch(json, /"(boxes|features|raw|pattern|file|classId)"|0\.12345|synthetic image bytes/);
  assert.equal(exported.complete, true);
  assert.equal(exported.annotations.conflicts, 1);
  assert.equal(exported.annotations.groups[0].group, 1);
  assert.equal(exported.annotations.groups[0].items[0].labelPath, 'one.txt');
  assert.equal(exported.similarity.pairs[0].val[0].path, 'three.png');
  assert.equal(reviews[0].items[0].boxes[0].classId, 95);
});

test('the inclusive display threshold filters only exported pairs and preserves the omission count', () => {
  const pairs = [99.5, 95, 94.9, 85].map(score => ({score, train: [], val: [], trainCopies: 1, valCopies: 1}));
  const report = {groups: [], skipped: [], reviews: [], similar: {pairs, truncated: 7}};
  const similarity = exportAudit(report, options).similarity;
  assert.equal(similarity.threshold, 95);
  assert.equal(similarity.omittedAt85, 7);
  assert.deepEqual(similarity.pairs.map(p => p.score), [99.5, 95]);
  assert.equal(exportAudit(report, {...options, threshold: 85}).similarity.pairs.length, 4);
});

test('no labels selected leaves the image audit complete, whereas missing labels or skipped images do not', async () => {
  const exact = await scanSplits([file('a.png', 'x')], [file('b.png', 'x')]);
  const report = {...exact, similar: {pairs: [], truncated: 0}};
  report.reviews = await checkConflicts(exact.groups, {train: [], val: []}, {parseBox});
  const disabled = exportAudit(report, {...options, labelsSelected: false});
  assert.equal(disabled.complete, true);
  assert.deepEqual(disabled.annotations, {enabled: false, conflicts: 0, incomplete: 0, groups: []});
  report.reviews = await checkConflicts(exact.groups, {train: [file('a.txt', '')], val: []}, {parseBox});
  const missing = exportAudit(report, options);
  assert.equal(missing.annotations.incomplete, 1);
  assert.equal(missing.complete, false);
  const skipped = {...report, skipped: [{split: 'val', index: 1, path: 'bad.png', reason: '空文件'}]};
  assert.equal(exportAudit(skipped, {...options, labelsSelected: false}).complete, false);
});
