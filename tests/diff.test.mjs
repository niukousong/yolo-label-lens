import test from "node:test";
import assert from "node:assert/strict";
import { compare } from "../diff.js";

function create(width, height, color = [120, 120, 120, 255]) {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < data.length; i += 4) data.set(color, i);
  return { data, width, height };
}

function rect(image, x, y, w, h, color = [0, 0, 0, 255]) {
  for (let v = y; v < y + h; v++) {
    for (let u = x; u < x + w; u++) image.data.set(color, 4 * (v * image.width + u));
  }
}

function scene(width = 100, height = 72) {
  const a = create(width, height);
  rect(a, 12, 7, 31, 13, [83, 38, 134, 255]);
  rect(a, 48, 42, 20, 18, [242, 129, 198, 255]);
  return a;
}

function shift(image, dx, dy, bias) {
  const { width, height } = image;
  const result = create(width, height, [255, 255, 255, 255]);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (x + dx < 0 || y + dy < 0 || x + dx >= width || y + dy >= height) continue;
      const i = 4 * (y * width + x);
      const j = 4 * ((y + dy) * width + x + dx);
      for (let k = 0; k < 3; k++) result.data[j + k] = image.data[i + k] + bias;
    }
  }
  return result;
}

const empty = { dx: 0, dy: 0, changedPixels: 0, boxes: [] };

test("相同及纯色图像优先选择零位移，最小图像也可检查", () => {
  assert.deepEqual(compare(scene(), scene()), empty);
  assert.deepEqual(compare(create(1, 1), create(1, 1)), empty);
  assert.deepEqual(compare(create(2, 20), create(2, 20)), empty);
  assert.deepEqual(compare(create(120, 80), create(120, 80, [135, 135, 135, 255])), empty);
});

test("正负平移及边界位移，补偿全局亮度，忽略非重叠边框", () => {
  const a = scene();
  for (const [dx, dy, bias] of [[4, -5, 20], [-6, 6, -12], [0, -3, 0], [6, 0, 19]]) {
    assert.deepEqual(compare(a, shift(a, dx, dy, bias), { threshold: 0, minArea: 1 }), {
      ...empty, dx, dy,
    });
  }
});

test("同时出现位移、亮度变化及局部缺陷时，返回待测图坐标", () => {
  const a = scene();
  const b = shift(a, 3, -2, 13);
  rect(b, 70, 24, 10, 9);
  rect(b, 78, 58, 2, 2);
  assert.deepEqual(compare(a, b), {
    dx: 3, dy: -2, changedPixels: 90,
    boxes: [{ x: 70, y: 24, w: 10, h: 9, area: 90 }],
  });
});

test("同亮度不同颜色也能对齐，单通道超阈值即可检出", () => {
  const a = create(100, 72, [120, 80, 80, 255]);
  rect(a, 40, 30, 8, 25, [80, 120, 80, 255]);
  const b = shift(a, 5, 2, 0);
  rect(b, 74, 6, 4, 4, [163, 80, 80, 255]);
  rect(b, 76, 24, 4, 4, [162, 80, 80, 255]);
  assert.deepEqual(compare(a, b, { minArea: 1, threshold: 42 }), {
    dx: 5, dy: 2, changedPixels: 16,
    boxes: [{ x: 74, y: 6, w: 4, h: 4, area: 16 }],
  });
});

test("对角像素连通，按实际差异像素数过滤而非矩形面积", () => {
  const a = create(20, 20), b = create(20, 20);
  for (let i = 0; i < 8; i++) rect(b, i, i, 1, 1);
  assert.deepEqual(compare(a, b, { minArea: 8 }).boxes, [{ x: 0, y: 0, w: 8, h: 8, area: 8 }]);
  assert.deepEqual(compare(a, b, { minArea: 9 }), empty);
});

test("边缘像素不越界，行末不会连到下一行开头", () => {
  const a = create(10, 10), b = create(10, 10);
  rect(b, 8, 0, 2, 2);
  rect(b, 0, 1, 1, 9);
  rect(b, 9, 9, 1, 1);
  assert.deepEqual(compare(a, b, { minArea: 1, maxShift: 0 }), {
    ...empty, changedPixels: 14,
    boxes: [
      { x: 8, y: 0, w: 2, h: 2, area: 4 },
      { x: 0, y: 1, w: 1, h: 9, area: 9 },
      { x: 9, y: 9, w: 1, h: 1, area: 1 },
    ],
  });
});

test("关闭平移后仍补偿亮度，保留几何偏差", () => {
  const a = scene();
  assert.deepEqual(compare(a, shift(a, 0, 0, 15), { maxShift: 0, threshold: 0 }), empty);
  const moved = compare(a, shift(a, 4, 0, 0), { maxShift: 0, minArea: 2 });
  assert.equal(moved.dx, 0);
  assert.ok(moved.changedPixels > 0);
});

test("透明像素按白底合成，输入数据保持不变", () => {
  const a = create(12, 12, [0, 111, 101, 0]);
  const b = create(12, 12, [255, 255, 255, 255]);
  const before = [a.data.slice(), b.data.slice()];
  assert.deepEqual(compare(a, b), empty);
  assert.deepEqual([a.data, b.data], before);
});

test("覆盖 1000 × 600 采样对齐路径并找出缺失零件", () => {
  const a = scene(1000, 600);
  rect(a, 300, 250, 230, 30);
  rect(a, 802, 470, 16, 10);
  const b = shift(a, -5, 4, -5);
  rect(b, 797, 474, 16, 10, [115, 115, 115, 255]);
  assert.deepEqual(compare(a, b), {
    dx: -5, dy: 4, changedPixels: 160,
    boxes: [{ x: 797, y: 474, w: 16, h: 10, area: 160 }],
  });
});

test("拒绝尺寸错配、无效 RGBA 数据及超限图像", () => {
  const a = create(10, 10);
  assert.throws(() => compare(a, create(20, 5)), RangeError);
  assert.throws(() => compare(a, { ...a, data: a.data.slice(1) }), TypeError);
  assert.throws(() => compare({ ...a, data: new Uint16Array(400) }, a), TypeError);
  for (const [width, height] of [[4097, 1], [1, 4097], [2000, 1001], [0, 3], [1.5, 4]]) {
    assert.throws(() => compare({ width, height }, a), RangeError);
  }
});

test("参数范围与极端碎片保护", () => {
  const a = create(150, 150), b = create(150, 150);
  for (const opts of [{ maxShift: 17 }, { maxShift: 0.1 }, { maxShift: -1 }, { minArea: 0 },
    { minArea: 1.1 }, { threshold: -1 }, { threshold: 256 }, { threshold: NaN }]) {
    assert.throws(() => compare(a, b, opts), RangeError);
  }
  for (let y = 0; y < 150; y += 2) {
    for (let x = 0; x < 150; x += 2) rect(b, x, y, 1, 1);
  }
  assert.throws(() => compare(a, b, { minArea: 1 }), /5000/);
  assert.deepEqual(compare(a, b, { minArea: 2 }), empty);
});
