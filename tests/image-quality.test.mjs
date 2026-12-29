import test from 'node:test';
import assert from 'node:assert/strict';
import {imageRules, measureImage} from '../image-quality.js';

function thumbnail(a, b = a) {
  const rgba = new Uint8ClampedArray(64 * 64 * 4);
  const color = value => Array.isArray(value) ? [...value, 255] : [value, value, value, 255];
  const first = color(a), second = color(b);
  for (let i = 0; i < rgba.length; i += 4) rgba.set(i < rgba.length / 2 ? first : second, i);
  return rgba;
}

test('dark and bright limits are inclusive and independent of contrast', () => {
  assert.deepEqual(imageRules, {dark:25, bright:230, flat:2, lowContrast:10});
  assert.deepEqual(measureImage(thumbnail(0)), {brightness:0, contrast:0, flags:['dark', 'flat']});
  assert.deepEqual(measureImage(thumbnail(255)), {brightness:255, contrast:0, flags:['bright', 'flat']});
  assert.deepEqual(measureImage(thumbnail(0, 50)).flags, ['dark']);
  assert.deepEqual(measureImage(thumbnail(0, 51)).flags, []);
  assert.deepEqual(measureImage(thumbnail(205, 255)).flags, ['bright']);
  assert.deepEqual(measureImage(thumbnail(204, 255)).flags, []);
});

test('flat and weak-contrast flags are mutually exclusive at both cutoffs', () => {
  assert.deepEqual(measureImage(thumbnail(102, 106)), {brightness:104, contrast:2, flags:['flat']});
  assert.deepEqual(measureImage(thumbnail(102, 107)).flags, ['lowContrast']);
  assert.deepEqual(measureImage(thumbnail(230, 250)).flags, ['bright', 'lowContrast']);
  assert.deepEqual(measureImage(thumbnail(100, 121)).flags, []);
});

test('weighted luma and population deviation are reported to one decimal', () => {
  const colors = thumbnail([255, 0, 0], [0, 255, 0]);
  assert.deepEqual(measureImage(colors), {brightness:113, contrast:36.7, flags:[]});
  assert.deepEqual(measureImage(thumbnail(0, 255)), {brightness:127.5, contrast:127.5, flags:[]});
});

test('flags follow rounded metrics even at sub-decimal brightness differences', () => {
  const pixels = thumbnail(25);
  pixels[0] = 255;
  assert.deepEqual(measureImage(pixels), {brightness:25, contrast:1.1, flags:['dark', 'flat']});
  for (let i = 1; i < 4; i++) pixels[4 * i] = 255;
  assert.deepEqual(measureImage(pixels), {brightness:25.1, contrast:2.1, flags:['lowContrast']});
});

test('other thumbnail sizes, non-clamped input and missing data are rejected', () => {
  for (const bad of [undefined, null, new Uint8ClampedArray(16 * 16 * 4), new Uint8Array(64 * 64 * 4)])
    assert.throws(() => measureImage(bad), /64 × 64/);
});
