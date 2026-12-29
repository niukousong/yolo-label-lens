import test from 'node:test';
import assert from 'node:assert/strict';
import {describeImage, findSimilar} from '../similarity.js';

function thumbnail(value, width = 640, height = 480) {
  const data = Uint8ClampedArray.from({length: 1024}, (_, i) => {
    if (i % 4 === 3) return 255;
    return typeof value === 'number' ? value : value(i >> 2, i % 4);
  });
  return describeImage(data, width, height);
}
const file = (hash, features, index = 0) => ({index, path: hash + index + '.jpg', hash, features});
const pattern = (i, c) => 30 + (31 * i + c * 27) % 165;

test('same scene at a smaller resolution with mild exposure and quantization changes', async () => {
  const full = thumbnail(pattern);
  const small = thumbnail((i,c) => Math.round(pattern(i,c) / 8) * 8 + 12, 320, 240);
  const {pairs} = await findSimilar([file('a', full)], [file('b', small)]);
  assert.equal(pairs.length, 1);
  const {score} = pairs[0];
  assert.ok(score >= 95 && score < 100);
  assert.equal(Math.round(score * 10), score * 10);
  assert.doesNotMatch(JSON.stringify(pairs), /pattern|features|energy|mean/);
});

test('identical file hash is excluded, different bytes with the same thumbnail are reviewable', async () => {
  const f = thumbnail(pattern), original = file('a', f);
  const result = await findSimilar([original, file('a', f, 1)], [original, file('b', f, 2), file('b', f, 3)]);
  assert.deepEqual(result, {
    pairs: [{score: 100, train: [{index: 0, path: 'a0.jpg'}], val: [{index: 2, path: 'b2.jpg'}],
      trainCopies: 2, valCopies: 2}],
    truncated: 0
  });
});

test('reject unrelated solids, mismatched aspect ratios and rearranged patterns', async () => {
  const stripes = thumbnail(i => i % 2 ? 240 : 20);
  const inverse = thumbnail(i => i % 2 ? 20 : 240);
  const tall = thumbnail(i => i % 2 ? 240 : 20, 480, 640);
  const red = thumbnail((i,c) => c === 0 ? 255 : 0);
  const green = thumbnail((i,c) => c === 1 ? 255 : 0);
  const result = await findSimilar([file('stripes', stripes), file('red', red)],
    [file('tall', tall), file('negative', inverse), file('green', green)]);
  assert.deepEqual(result, {pairs: [], truncated: 0});
});

test('85 is inclusive, with stable top three per validation image and global ranking', async () => {
  const train = [115, 113, 113, 113, 110, 116].map((v,i) => file('t' + i, thumbnail(v), i));
  const val = [95, 100].map((v,i) => file('v' + i, thumbnail(v), i));
  const progress = [];
  const {pairs, truncated} = await findSimilar(train, val, {onProgress: (...p) => progress.push(p)});
  assert.equal(truncated, 2);
  assert.deepEqual(pairs.map(p => [p.train[0].index, p.val[0].index, p.score]),
    [[4,1,90], [1,1,87], [2,1,87], [4,0,85]]);
  assert.deepEqual(progress, [[1,2], [2,2]]);
});

test('cancellation before scanning or from a progress handler returns no partial report', async () => {
  const controller = new AbortController(), item = file('x', thumbnail(120));
  const {signal} = controller;
  let steps = 0;
  await assert.rejects(findSimilar([item], [item, file('y', thumbnail(110))], {
    signal, onProgress() { steps++; controller.abort(); }
  }), {name:'AbortError'});
  assert.equal(steps, 1);
  await assert.rejects(findSimilar([], [], {signal}), {name:'AbortError'});
});

test('descriptor dimensions, batch limits and empty splits', async () => {
  assert.throws(() => describeImage(new Uint8ClampedArray(4), 1, 1), /16/);
  assert.throws(() => thumbnail(pattern, 0, 1), /尺寸/);
  const item = file('a', thumbnail(pattern));
  await assert.rejects(findSimilar(Array(5000).fill(item), [item]), /5000/);
  assert.deepEqual(await findSimilar([], [item]), {pairs: [], truncated: 0});
  assert.deepEqual(await findSimilar([item], []), {pairs: [], truncated: 0});
});
