import test from 'node:test';
import assert from 'node:assert/strict';
import {parseBox} from '../core.js';
import {checkConflicts} from '../conflicts.js';

const object = '0 .25 .50 .20 .30';
const second = '21 .7 .7 .3 .3';
const image = (path, index) => ({path, index});
const group = {train: [image('a.png', 0)], val: [image('b.jpg', 0)]};
function txt(path, content = object) {
  const file = new File([content], path.split('/').at(-1));
  return path.includes('/') ? Object.defineProperty(file, 'webkitRelativePath', {value: path}) : file;
}
async function check(train, val, entry = group, options = {}) {
  const [result] = await checkConflicts([entry], {train, val}, {parseBox, ...options});
  return result;
}

test('box order, whitespace, BOM, line endings and numeric spelling do not cause conflicts', async () => {
  const result = await check([txt('a.txt', '\uFEFF\r' + object + '\r\n' + second)],
    [txt('b.TXT', second + '\n\n 0\t2.5e-1 0.5  .2 0.3\n')]);
  assert.equal(result.status, 'consistent');
  assert.equal(result.incomplete, false);
  assert.equal(result.variants, 1);
  assert.deepEqual(result.items.map(i => i.variant), [1, 1]);
  assert.deepEqual(result.items[0].boxes.map(b => b.line), [2, 3]);
  assert.deepEqual(result.items[1].boxes[1], {classId: 0, x: .25, y: .5, w: .2, h: .3, line: 3});
  assert.ok(!JSON.stringify(result).includes(object));
});

test('all copies count, including class changes, moved boxes and additional identical rows', async () => {
  const entry = {
    train: ['a.png', 'b.png', 'c.png'].map(image),
    val: ['d.jpg', 'e.webp', 'f.jpg'].map(image)
  };
  const result = await check([txt('a.txt'), txt('b.txt', object.replace(/^0/, '1')), txt('c.txt')],
    [txt('d.txt', object.replace('.25', '.26')), txt('e.txt', object + '\n' + object), txt('f.txt')], entry);
  assert.equal(result.status, 'conflict');
  assert.equal(result.incomplete, false);
  assert.equal(result.variants, 4);
  assert.deepEqual(result.items.map(i => [i.index, i.variant, i.count]),
    [[0, 1, 1], [1, 2, 1], [2, 1, 1], [0, 3, 1], [1, 4, 2], [2, 1, 1]]);
});

test('empty TXT denotes a negative sample, missing TXT never does', async () => {
  const empty = txt('a.txt', '');
  const result = await check([empty], [txt('b.txt', '  \n\t')]);
  assert.equal(result.status, 'consistent');
  assert.equal(result.items[0].count, 0);
  assert.equal((await check([empty], [txt('b.txt')])).status, 'conflict');
  const missing = await check([empty], []);
  assert.equal(missing.status, 'incomplete');
  assert.equal(missing.items[1].status, 'missing');
  assert.equal(missing.items[1].count, null);
  assert.equal(missing.items[1].variant, null);
  assert.equal((await check([], [])).status, 'unavailable');
});

test('known conflicting versions remain visible even with missing copies', async () => {
  const entry = {...group, train: ['missing.png', 'a.png'].map(image)};
  const result = await check([txt('a.txt')], [txt('b.txt', second)], entry);
  assert.equal(result.incomplete, true);
  assert.equal(result.status, 'conflict');
  assert.deepEqual(result.items.map(i => i.variant), [null, 1, 2]);
});

test('subfolders and stems must match exactly, with no root disclosure or basename guessing', async () => {
  const entry = {train: ['line.1/a.1.png', 'line.2/a.1.png'].map(image), val: group.val};
  const result = await check([txt('root/line.1/a.1.txt'), txt('root/other/a.1.txt', second),
    txt('root/line.2/A.1.txt'), txt('/root/line.2/a.1.txt'), txt('root/../a.1.txt')],
    [txt('root/b.txt')], entry);
  assert.equal(result.status, 'incomplete');
  assert.deepEqual(result.items.map(i => i.labelPath), ['line.1/a.1.txt', null, 'b.txt']);
  assert.ok(!JSON.stringify(result).includes('root'));
});

test('duplicate TXT, colliding image stems and unmatched files are not read', async () => {
  let reads = 0;
  const file = name => ({name, size: 5, async arrayBuffer() { reads++; throw Error(); }});
  const a = await check([file('a.txt'), file('a.TXT')], [file('other.txt')]);
  assert.deepEqual(a.items.map(i => i.status), ['ambiguous', 'missing']);
  const b = await check([file('a.txt')], [], group, {
    imageFiles: {train: [file('a.png'), file('a.jpg')], val: [file('b.jpg')]}
  });
  assert.equal(b.items[0].status, 'ambiguous');
  assert.equal(reads, 0);
});

test('invalid, oversized and unreadable files cannot be compared or leak raw data', async () => {
  for (const content of ['-1 .5 .5 .5 .5', '3 .1 .1 .9 .9', '1 0 0', 'foo', new Uint8Array([255]),
    (object + '\n').repeat(5001), ' '.repeat(2 * 1024 * 1024 + 1)]) {
    const item = (await check([txt('a.txt', content)], [txt('b.txt')])).items[0];
    assert.equal(item.status, 'invalid');
    assert.equal(item.boxes.length, 0);
    assert.equal(item.variant, null);
  }
  const bad = {name:'a.txt', size: 9, async arrayBuffer() { throw Error('sensitive content'); }};
  const result = await check([bad], [txt('b.txt', object + '\r\n\r\nsensitive content')]);
  assert.equal(result.items[0].status, 'unreadable');
  assert.match(result.items[1].reason, /第 3 行/);
  assert.doesNotMatch(JSON.stringify(result), /sensitive content/);
});

test('progress and cancellation respect group boundaries and abort an in-flight read', async () => {
  const controller = new AbortController();
  const options = {signal: controller.signal, onProgress(done, total) {
    assert.deepEqual([done, total], [1, 1]);
    controller.abort();
  }};
  await assert.rejects(check([], [], group, options), {name: 'AbortError'});
  await assert.rejects(check([], [], group, options), {name: 'AbortError'});
  const next = new AbortController();
  const file = {name: 'a.txt', size: 0, async arrayBuffer() {
    next.abort();
    return new ArrayBuffer(0);
  }};
  await assert.rejects(check([file], [], group, {signal: next.signal}), {name: 'AbortError'});
});
