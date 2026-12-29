import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { scanSplits } from '../split.js';

// Synthetic byte sequences stand in for files. Image decoding is a UI callback.
const sample = (name, bytes = 'abc') => new File([bytes], name);
const nested = (name, path) => Object.defineProperty(sample(name), 'webkitRelativePath', {value: path});

test('a renamed copy is detected by full content and the report round-trips through JSON', async () => {
  const train = [sample('元件.png')], val = [sample('copy.png')];
  const result = await scanSplits(train, val);
  assert.deepEqual(JSON.parse(JSON.stringify(result)), {
    mode: 'splits', algorithm: 'SHA-256',
    counts: {train: 1, val: 1, affectedTrain: 1, affectedVal: 1, skipped: 0},
    groups: [{
      hash: createHash('sha256').update('abc').digest('hex'), bytes: 3,
      train: [{index: 0, path: '元件.png'}], val: [{index: 0, path: 'copy.png'}]
    }],
    skipped: []
  });
  assert.equal(await train[0].text(), 'abc');
});

test('same name and size with one changed byte, or duplicates within a split, do not match', async () => {
  const train = [sample('same.png'), sample('t.png')];
  const val = [sample('same.png', 'abd'), sample('v.png', 'abd')];
  const {groups, counts} = await scanSplits(train, val);
  assert.deepEqual(groups, []);
  assert.deepEqual(counts, {train: 2, val: 2, affectedTrain: 0, affectedVal: 0, skipped: 0});
});

test('many-to-many matches are grouped once, in first training occurrence order', async () => {
  const train = ['A', 'B', 'C', 'A'].map(b => sample(b, b));
  const val = ['B', 'A', 'A', 'A'].map(b => sample(b, b));
  const {groups, counts} = await scanSplits(train, val);
  assert.deepEqual(counts, {train: 4, val: 4, affectedTrain: 3, affectedVal: 4, skipped: 0});
  assert.deepEqual(groups.map(g => [g.train.map(t => t.index), g.val.map(v => v.index)]),
    [[[0, 3], [1, 2, 3]], [[1], [0]]]);
});

test('relative paths retain subfolders without disclosing picker roots or absolute paths', async () => {
  const train = [nested('x.png', 'private/line1/x.png'), nested('x.png', 'private/line2/x.png')];
  const val = [nested('y.png', 'private\\line3\\y.png'), nested('z.png', '/private/z.png'),
    nested('w.png', 'C:\\private\\w.png'), nested('p.png', 'private/../p.png')];
  const result = await scanSplits(train, val);
  assert.doesNotMatch(JSON.stringify(result), /private/);
  assert.deepEqual(result.groups[0].train.map(f => f.path), ['line1/x.png', 'line2/x.png']);
  assert.deepEqual(result.groups[0].val.map(f => f.path), ['line3/y.png', 'z.png', 'w.png', 'p.png']);
});

test('oversize, empty, unreadable, truncated and invalid files never become matches', async () => {
  const train = [sample('empty', ''), {name: 'big', size: 12 * 1024 * 1024 + 1},
    {name: 'bad', size: 4, arrayBuffer: async () => {throw Error('private IO error')}},
    {name: 'short', size: 4, arrayBuffer: async () => new ArrayBuffer(1)}, sample('ok')];
  const progress = [], checked = [];
  const report = await scanSplits(train, [sample('invalid'), sample('copy')], {
    async validate(file) {
      checked.push(file.name);
      if (file.name === 'invalid') throw Error('private decoder error');
    },
    onProgress: (n, total) => progress.push([n, total])
  });
  assert.deepEqual(checked, ['bad', 'short', 'ok', 'invalid', 'copy']);
  assert.deepEqual(progress, Array.from({length: 7}, (_, i) => [i + 1, 7]));
  assert.deepEqual(report.counts, {train: 1, val: 1, affectedTrain: 1, affectedVal: 1, skipped: 5});
  assert.deepEqual(report.skipped.map(s => [s.split, s.index]), [
    ['train', 0], ['train', 1], ['train', 2], ['train', 3], ['val', 0]
  ]);
  assert.ok(report.skipped.every(s => s.reason));
  assert.doesNotMatch(JSON.stringify(report), /private/);
  assert.deepEqual(report.groups[0].train, [{index: 4, path: 'ok'}]);
  assert.deepEqual(report.groups[0].val, [{index: 1, path: 'copy'}]);
});

test('a split with no readable images reports zero successful scans and explicit skips', async () => {
  const report = await scanSplits([sample('empty.png', '')], [sample('full.png')]);
  assert.deepEqual(report.counts, {train: 0, val: 1, affectedTrain: 0, affectedVal: 0, skipped: 1});
  assert.equal(report.groups.length, 0);
});

test('at least one input per split and the combined 5000-file limit are enforced', async () => {
  const empty = sample('empty.png', '');
  await assert.rejects(scanSplits([], [empty]), /至少/);
  await assert.rejects(scanSplits([empty], []), /至少/);
  await assert.rejects(scanSplits(Array(5000).fill(empty), [empty]), /5000/);
  const report = await scanSplits(Array(4999).fill(empty), [empty]);
  assert.equal(report.skipped.length, 5000);
});

test('cancellation before or during a scan discards results and prevents subsequent reads', async () => {
  const train = [sample('a')], val = [sample('b')];
  const controller = new AbortController();
  const {signal} = controller;
  const seen = [];
  await assert.rejects(scanSplits(train, val, {
    signal, validate: async file => seen.push(file.name), onProgress: () => controller.abort()
  }), {name: 'AbortError'});
  await assert.rejects(scanSplits(train, val, {signal}), {name: 'AbortError'});
  assert.deepEqual(seen, ['a']);
});
