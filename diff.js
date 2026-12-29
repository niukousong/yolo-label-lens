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

function align(a, b, width, height, maxShift, valid) {
  // Use the same interior reference samples for every candidate displacement.
  // Restrict the search on tiny images to keep at least 1/3 of each side.
  const mx = Math.min(maxShift, Math.floor(width / 3));
  const my = Math.min(maxShift, Math.floor(height / 3));
  let { regular, all } = anchors(a, width, height, mx, my);
  if (valid) {
    // Keep one common support for all shifts. Padding must not become a
    // registration target or vote in the exposure estimate.
    const interior=i=>{
      for (let y=-my;y<=my;y++) for (let x=-mx;x<=mx;x++)
        if (!valid[(i>>2)+y*width+x]) return false;
      return true;
    };
    regular=regular.filter(interior);
    all=all.filter(interior);
    if (!regular.length) return {dx:0,dy:0,bias:0};
  }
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

// Reduce the common field of view to block means. Keep chromatic deviations
// separate from brightness so neutral reflections have less influence.
function blocks(data, width, x0, y0, w, h, step, bias, valid, otherOffset) {
  const cols = Math.ceil(w / step), rows = Math.ceil(h / step);
  const result = new Float32Array(4 * cols * rows);
  let index = 0;
  for (let y = 0; y < h; y += step) {
    const bottom = Math.min(h, y + step);
    for (let x = 0; x < w; x += step) {
      const right = Math.min(w, x + step);
      let r = 0, g = 0, b = 0, n = 0;
      for (let v = y; v < bottom; v++) {
        let i = 4 * ((y0 + v) * width + x0 + x);
        for (let u = x; u < right; u++, i += 4) {
          if (valid && !(valid[i>>2] && valid[(i>>2)+otherOffset])) continue;
          n++;
          r += Math.max(0, Math.min(255, data[i] + bias));
          g += Math.max(0, Math.min(255, data[i + 1] + bias));
          b += Math.max(0, Math.min(255, data[i + 2] + bias));
        }
      }
      const mean = (r + g + b) / 3;
      if (!n) { result.fill(NaN,index,index+4); index+=4; continue; }
      result[index++] = (r - mean) / n;
      result[index++] = (g - mean) / n;
      result[index++] = (b - mean) / n;
      result[index++] = mean / n;
    }
  }
  return result;
}

function nearby(a, b, x, y, cols, rows, threshold) {
  const i = 4 * (y * cols + x);
  for (let v = Math.max(0, y - 1); v <= Math.min(rows - 1, y + 1); v++) {
    for (let u = Math.max(0, x - 1); u <= Math.min(cols - 1, x + 1); u++) {
      const j = 4 * (v * cols + u);
      const color = Math.max(Math.abs(a[i] - b[j]), Math.abs(a[i + 1] - b[j + 1]),
        Math.abs(a[i + 2] - b[j + 2]));
      const light = Math.abs(a[i + 3] - b[j + 3]);
      if (Math.min(255, Math.max(1.5 * color, 0.5 * light)) <= threshold) return true;
    }
  }
  return false;
}

// A single change can leave parallel strips where part of a surface still
// matches. Join nearby strips with substantial overlap along their long side.
function groupStrips(boxes) {
  const result = [];
  const parallel = (overlap, across, length) => overlap >= length / 2 && -across <= overlap / 3;
  for (const source of boxes) {
    let box = source;
    for (let i = result.length - 1; i >= 0; i--) {
      const other = result[i];
      const right = Math.max(box.x + box.w, other.x + other.w);
      const bottom = Math.max(box.y + box.h, other.y + other.h);
      const x = Math.min(box.x, other.x), y = Math.min(box.y, other.y);
      const overlapX = box.w + other.w - (right - x), overlapY = box.h + other.h - (bottom - y);
      if (!parallel(overlapY, overlapX, Math.min(box.h, other.h)) &&
          !parallel(overlapX, overlapY, Math.min(box.w, other.w))) continue;
      box = {x, y, w: right - x, h: bottom - y, area: box.area + other.area};
      result.splice(i, 1);
    }
    result.push(box);
  }
  return result.sort((a, b) => b.area - a.area);
}

function structuralMask(a, b, width, height, dx, dy, bias, threshold, mask, valid) {
  const x0 = Math.max(0, dx), y0 = Math.max(0, dy);
  const w = width - Math.abs(dx), h = height - Math.abs(dy);
  const step = Math.min(8, Math.ceil(Math.min(width, height) / 128));
  const cols = Math.ceil(w / step), rows = Math.ceil(h / step);
  const offset=dy*width+dx;
  const ref = blocks(a, width, x0 - dx, y0 - dy, w, h, step, bias, valid, offset);
  const test = blocks(b, width, x0, y0, w, h, step, 0, valid, -offset);
  const stride = cols + 2;
  const changed = new Uint8Array(stride * (rows + 2));
  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < cols; x++) {
      if (valid && !Number.isFinite(ref[4*(y*cols+x)]+test[4*(y*cols+x)])) continue;
      if (!nearby(ref, test, x, y, cols, rows, threshold) ||
          !nearby(test, ref, x, y, cols, rows, threshold)) changed[(y + 1) * stride + x + 1] = 1;
    }
  }

  // Retain only changed blocks belonging to an almost solid 3 × 3 patch.
  // Paint their actual footprint to clip the last partial row and column.
  const kept = new Uint8Array(changed.length);
  const offsets = [-stride - 1, -stride, -stride + 1, -1, 0, 1, stride - 1, stride, stride + 1];
  for (let i = 0; i < changed.length; i++) {
    if (!changed[i]) continue;
    let support = 0;
    for (const delta of offsets) support += changed[i + delta];
    if (support >= 8) for (const delta of offsets) kept[i + delta] = changed[i + delta];
  }
  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < cols; x++) {
      if (!kept[(y + 1) * stride + x + 1]) continue;
      for (let v = y * step; v < Math.min(h, (y + 1) * step); v++) {
        const start = (y0 + v + 1) * (width + 2) + x0 + x * step + 1;
        const n=Math.min(step,w-x*step);
        if (!valid) mask.fill(1,start,start+n);
        else for (let k=0;k<n;k++) {
          const p=(y0+v)*width+x0+x*step+k;
          if (valid[p] && valid[p-dy*width-dx]) mask[start+k]=1;
        }
      }
    }
  }
}

/**
 * dx/dy translate the reference into the sample. Only overlapping pixels count.
 * By default a pixel differs if ANY compensated channel exceeds threshold.
 * Structural mode estimates the area of coherent blocks and can miss fine defects.
 * Coordinates are zero-based sample pixels. Area is the retained pixel count,
 * not the bounding rectangle's area. Reject more than 5,000 retained regions.
 */
export function compare(reference, sample, { maxShift = 6, threshold = 42, minArea = 90, structural = false, fixedShift, valid } = {}) {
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
  if (typeof structural !== "boolean") throw new TypeError("结构比对选项须为布尔值");
  if (valid!=null && (!(valid instanceof Uint8Array) || valid.length!==width*height))
    throw RangeError('有效区域与图像尺寸不符。');
  const a = onWhite(reference.data), b = onWhite(sample.data);
  // A photometrically matched reference already has its exposure corrected.
  // Preserve the measured displacement and block grid for a fair comparison.
  if (fixedShift && (!Number.isInteger(fixedShift.dx) || !Number.isInteger(fixedShift.dy) ||
      Math.abs(fixedShift.dx)>maxShift || Math.abs(fixedShift.dy)>maxShift ||
      Math.abs(fixedShift.dx)>=width || Math.abs(fixedShift.dy)>=height))
    throw RangeError('已知平移量超限。');
  const { dx, dy, bias } = fixedShift ? {dx:fixedShift.dx,dy:fixedShift.dy,bias:0} :
    align(a, b, width, height, maxShift, valid);
  const stride = width + 2;
  const mask = new Uint8Array(stride * (height + 2));
  if (structural) {
    structuralMask(a, b, width, height, dx, dy, bias, threshold, mask, valid);
    const {boxes, changedPixels} = components(mask, stride, minArea);
    return {dx, dy, boxes: groupStrips(boxes), changedPixels};
  }
  const startX = Math.max(0, dx), endX = Math.min(width, width + dx);
  const startY = Math.max(0, dy), endY = Math.min(height, height + dy);
  const offset = 4 * (dy * width + dx);
  for (let y = startY; y < endY; y++) {
    let j = 4 * (y * width + startX);
    let k = (y + 1) * stride + startX + 1;
    for (let x = startX; x < endX; x++, j += 4, k++) {
      if (valid && !(valid[j>>2] && valid[(j-offset)>>2])) continue;
      if (distance(a, j - offset, b, j, bias) > threshold) mask[k] = 1;
    }
  }
  return { dx, dy, ...components(mask, stride, minArea) };
}
