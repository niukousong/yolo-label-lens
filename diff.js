/**
 * Offline visual comparison for two fixed-camera images. No model inference.
 * Handles small integer translations and a shared RGB offset, not rotation,
 * rescaling or local shadows. Most of the scene should be unchanged.
 */
const MAX_PIXELS = 2_000_000;
const MAX_SIDE = 4096;
const MAX_BOXES = 5000;

function validate(image) {
  const { width, height, data } = image ?? {};
  if (![width, height].every(n => Number.isInteger(n) && n > 0 && n <= MAX_SIDE) ||
      width * height > MAX_PIXELS) {
    throw new RangeError("图像单边须在 1 至 4096 像素之间，总像素不超过 200 万");
  }
  if (!(data instanceof Uint8ClampedArray) || data.length !== width * height * 4) {
    throw new TypeError("请传入尺寸与数据长度一致的 RGBA8 图像");
  }
}

// Compare visible colors on a white matte. Never change the caller's buffers.
function onWhite(data) {
  let copy;
  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3] === 255) continue;
    copy ??= data.slice();
    const opacity = data[i + 3] / 255;
    for (let k = i; k < i + 3; k++) copy[k] = 255 - (255 - data[k]) * opacity;
    copy[i + 3] = 255;
  }
  return copy ?? data;
}

function channelError(value, observed, bias) {
  return Math.abs(observed - Math.max(0, Math.min(255, value + bias)));
}

function distance(a, i, b, j, bias = 0) {
  return Math.max(
    channelError(a[i], b[j], bias),
    channelError(a[i + 1], b[j + 1], bias),
    channelError(a[i + 2], b[j + 2], bias),
  );
}

// One midpoint per cell estimates brightness without overweighting details.
// Also sample a strong reference edge per cell to catch narrow structures.
function anchors(a, width, height, mx, my) {
  const regular = [], edges = [];
  const step = Math.ceil(Math.sqrt((width - 2 * mx) * (height - 2 * my) / 6000));
  for (let y = my; y < height - my; y += step) {
    const bottom = Math.min(y + step, height - my);
    for (let x = mx; x < width - mx; x += step) {
      const right = Math.min(x + step, width - mx);
      const center = 4 * (Math.floor((y + bottom) / 2) * width + Math.floor((x + right) / 2));
      regular.push(center);
      if (step === 1 || (!mx && !my)) continue;
      let best = 12, edge = -1;
      for (let v = y; v < bottom; v++) {
        for (let u = x; u < right; u++) {
          const i = 4 * (v * width + u);
          const strength = Math.max(
            u ? distance(a, i, a, i - 4) : 0,
            v ? distance(a, i, a, i - 4 * width) : 0,
          );
          if (strength > best) { best = strength; edge = i; }
        }
      }
      if (edge >= 0 && edge !== center) edges.push(edge);
    }
  }
  return { regular, all: regular.concat(edges) };
}

function brightness(a, b, offset, regular, histogram) {
  histogram.fill(0);
  for (const i of regular) {
    const j = i + offset;
    const rgbSum = b[j] - a[i] + b[j + 1] - a[i + 1] + b[j + 2] - a[i + 2];
    histogram[255 + Math.round(rgbSum / 3)]++;
  }
  let count = 0;
  for (let i = 0; i < histogram.length; i++) {
    count += histogram[i];
    if (count > regular.length / 2) return Math.max(-64, Math.min(64, i - 255));
  }
}

function align(a, b, width, height, maxShift) {
  // Use the same interior reference samples for every candidate displacement.
  // Restrict the search on tiny images to keep at least 1/3 of each side.
  const mx = Math.min(maxShift, Math.floor(width / 3));
  const my = Math.min(maxShift, Math.floor(height / 3));
  const { regular, all } = anchors(a, width, height, mx, my);
  const histogram = new Uint32Array(511);
  if ((!mx && !my) || all.every(i => distance(a, i, a, all[0]) === 0)) {
    return { dx: 0, dy: 0, bias: brightness(a, b, 0, regular, histogram) };
  }
  let best = Infinity, result;
  for (let dy = -my; dy <= my; dy++) {
    for (let dx = -mx; dx <= mx; dx++) {
      const offset = 4 * (dy * width + dx);
      const bias = brightness(a, b, offset, regular, histogram);
      let loss = 0;
      for (const i of all) {
        // Limit a local defect's influence on the registration.
        loss += Math.min(64, distance(a, i, b, i + offset, bias));
      }
      if (loss < best || (loss === best && dx ** 2 + dy ** 2 < result.dx ** 2 + result.dy ** 2)) {
        best = loss;
        result = { dx: dx || 0, dy: dy || 0, bias };
      }
    }
  }
  return result;
}

function components(mask, stride, minArea) {
  const boxes = [];
  let changedPixels = 0;
  const queue = new Uint32Array(mask.length);
  // A one-pixel zero border makes every 8-neighbor lookup safe.
  const neighbors = [-stride - 1, -stride, -stride + 1, -1, 1, stride - 1, stride, stride + 1];
  for (let start = 0; start < mask.length; start++) {
    if (!mask[start]) continue;
    let left = stride, right = 0, top = mask.length, bottom = 0;
    let area = 1;
    queue[0] = start;
    mask[start] = 0;
    for (let head = 0; head < area; head++) {
      const i = queue[head], x = i % stride, y = Math.floor(i / stride);
      left = Math.min(left, x);
      right = Math.max(right, x);
      top = Math.min(top, y);
      bottom = Math.max(bottom, y);
      for (const delta of neighbors) {
        const next = i + delta;
        if (!mask[next]) continue;
        queue[area++] = next;
        mask[next] = 0;
      }
    }
    if (area < minArea) continue;
    if (boxes.length === MAX_BOXES) {
      throw new RangeError("变化区域超过 5000 个，请提高差异阈值或最小面积");
    }
    boxes.push({ x: left - 1, y: top - 1, w: right - left + 1, h: bottom - top + 1, area });
    changedPixels += area;
  }
  return { boxes, changedPixels };
}

/**
 * dx/dy translate the reference into the sample. Only overlapping pixels count.
 * A pixel differs if ANY compensated channel exceeds threshold (strict >).
 * Coordinates are zero-based sample pixels. Area is the retained pixel count,
 * not the bounding rectangle's area. Reject more than 5,000 retained regions.
 */
export function compare(reference, sample, { maxShift = 6, threshold = 42, minArea = 90 } = {}) {
  validate(reference);
  validate(sample);
  const { width, height } = reference;
  if (width !== sample.width || height !== sample.height) {
    throw new RangeError("参考图与待测图的宽高必须一致");
  }
  if (!Number.isInteger(maxShift) || maxShift < 0 || maxShift > 16) {
    throw new RangeError("最大位移须为 0 至 16 的整数");
  }
  if (!Number.isFinite(threshold) || threshold < 0 || threshold > 255) {
    throw new RangeError("差异阈值须在 0 至 255 之间");
  }
  if (!Number.isSafeInteger(minArea) || minArea < 1) {
    throw new RangeError("最小面积须为正整数");
  }
  const a = onWhite(reference.data), b = onWhite(sample.data);
  const { dx, dy, bias } = align(a, b, width, height, maxShift);
  const stride = width + 2;
  const mask = new Uint8Array(stride * (height + 2));
  const startX = Math.max(0, dx), endX = Math.min(width, width + dx);
  const startY = Math.max(0, dy), endY = Math.min(height, height + dy);
  const offset = 4 * (dy * width + dx);
  for (let y = startY; y < endY; y++) {
    let j = 4 * (y * width + startX);
    let k = (y + 1) * stride + startX + 1;
    for (let x = startX; x < endX; x++, j += 4, k++) {
      if (distance(a, j - offset, b, j, bias) > threshold) mask[k] = 1;
    }
  }
  return { dx, dy, ...components(mask, stride, minArea) };
}
