import test from 'node:test';
import assert from 'node:assert/strict';
import {compare} from '../diff.js';

const structural = {structural: true, minArea: 120, threshold: 42};
const none = {dx: 0, dy: 0, boxes: [], changedPixels: 0};

function rect(image, x, y, w, h, rgb) {
  const color = [...rgb, 255];
  for (let v = y; v < y + h; v++) {
    for (let u = x; u < x + w; u++) image.data.set(color, 4 * (v * image.width + u));
  }
  return image;
}

function create(width = 120, height = 100, value = 80) {
  const data = new Uint8ClampedArray(width * height * 4);
  return rect({width, height, data}, 0, 0, width, height, [value, value, value]);
}

test('structural mode compensates global translation and brightness in sample coordinates', () => {
  const board = (dx, dy, bias) => {
    const image = create(120, 100, 80 + bias);
    rect(image, 12 + dx, 15 + dy, 25, 20, [40 + bias, 50 + bias, 175 + bias]);
    return rect(image, 65 + dx, 43 + dy, 33, 26, [170 + bias, 190 + bias, 150 + bias]);
  };
  const a = board(0, 0, 0), b = board(4, -3, 12);
  assert.deepEqual(compare(a, b, structural), {...none, dx:4, dy:-3});
  rect(b, 23, 60, 12, 10, [230, 230, 230]);
  const before = b.data.slice();
  const result = compare(a, b, structural);
  assert.deepEqual(result, {dx:4, dy:-3, changedPixels:120, boxes:[{x:23, y:60, w:12, h:10, area:120}]});
  assert.deepEqual(b.data, before);
  assert.deepEqual(compare(a, b, {...structural, minArea:121}), {...none, dx:4, dy:-3});
});

test('a one-cell local shift, thin glint and neutral intensity change are suppressed', () => {
  const a = create(), b = create();
  rect(a, 15, 24, 20, 20, [210, 210, 210]);
  rect(b, 16, 24, 20, 20, [210, 210, 210]);
  rect(b, 80, 2, 1, 78, [250, 250, 250]);
  rect(b, 50, 66, 20, 15, [155, 155, 155]);
  const options = {maxShift:0, minArea:1};
  const baseline = compare(a, b, options);
  assert.ok(baseline.boxes.length >= 3);
  assert.deepEqual(compare(a, b, {...options, structural:false}), baseline);
  assert.deepEqual(compare(a, b, {...options, structural:true}), none);
});

test('mutual matching finds added and removed regions even when the mean brightness is unchanged', () => {
  const a = create(), b = create();
  rect(a, 10, 10, 12, 12, [110, 65, 65]);
  rect(b, 78, 67, 16, 14, [50, 95, 95]);
  const options = {...structural, maxShift:0};
  const result = compare(a, b, options);
  assert.deepEqual(result.boxes, [
    {x:78, y:67, w:16, h:14, area:224},
    {x:10, y:10, w:12, h:12, area:144}
  ]);
  assert.equal(result.changedPixels, 368);
  assert.deepEqual(compare(b, a, options), result);
  assert.deepEqual(compare(a, b, {...options, threshold:45}), none);
  rect(a, 30, 10, 20, 20, [255, 0, 0]);
  rect(b, 30, 10, 20, 20, [0, 255, 255]);
  assert.deepEqual(compare(a, b, {...options, threshold:255}), none);
});

test('grouped parallel strips exclude the gap from covered area and keep separate distant changes', () => {
  const a = create(), b = create();
  for (const x of [10, 24, 82]) rect(b, x, 20, 8, 24, [0, 25, 225]);
  assert.deepEqual(compare(a, b, structural), {
    dx:0, dy:0, changedPixels:576,
    boxes:[{x:10, y:20, w:22, h:24, area:384}, {x:82, y:20, w:8, h:24, area:192}]
  });
});

test('a large frame clips partial blocks at the image edge and tiny images have no coherent patch', () => {
  const a = create(969, 907), b = create(969, 907);
  rect(b, 928, 856, 41, 51, [220, 20, 200]);
  const result = compare(a, b, {...structural, maxShift:0});
  assert.deepEqual(result.boxes, [{x:928, y:856, w:41, h:51, area:41 * 51}]);
  assert.equal(result.changedPixels, 41 * 51);
  assert.deepEqual(compare(create(1, 1), create(1, 1, 240), {...structural, minArea:1}), none);
  assert.throws(() => compare(a, b, {structural:'false'}), TypeError);
});
