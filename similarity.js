const pixels = 16 * 16;
const floor = 85;
const perImage = 3;

// Input is already composited on white. Retain no full-resolution image data.
export function describeImage(rgba, width, height) {
  if (!(rgba instanceof Uint8ClampedArray) || rgba.length !== pixels * 4 ||
      !Number.isSafeInteger(width) || width < 1 || !Number.isSafeInteger(height) || height < 1)
    throw Error('请提供 16 × 16 的 RGBA 缩略图和正确的原图尺寸。');

  const mean = [0, 0, 0], pattern = new Uint8Array(pixels * 3);
  let energy = 0;
  for (let i = 0; i < pixels; i++) {
    for (let c = 0; c < 3; c++) {
      const v = rgba[4 * i + c];
      pattern[3 * i + c] = v;
      mean[c] += v / pixels;
      energy += v * v;
    }
  }
  for (const m of mean) energy -= pixels * m * m;
  return {aspect: width / height, mean, pattern, energy};
}

function similarity(a, b) {
  const ratio = Math.min(a.aspect, b.aspect) / Math.max(a.aspect, b.aspect);
  const r = a.mean[0] - b.mean[0], g = a.mean[1] - b.mean[1], blue = a.mean[2] - b.mean[2];
  const gap = Math.max(Math.abs(r), Math.abs(g), Math.abs(blue));
  const energy = a.energy + b.energy;
  // Nearly solid images lack distinctive patterns, so require a closer color match.
  const flat = energy < 2 * 4 ** 2 * pixels * 3;
  const base = 100 * ratio - gap * (flat ? 1 : 60 / 255);
  if (base < floor - 0.05) return 0;

  // Relative squared error of centered RGB. A noise floor limits the effect of
  // compression artifacts. Early exit cannot exclude a rounded score of 85.0.
  const weight = 50 / (energy + 9 ** 2 * pixels * 3);
  const limit = (base - floor + 0.05) / weight;
  // Subtract mean shifts once to keep the hot loop on compact byte arrays.
  const x = a.pattern, y = b.pattern;
  const shift = pixels * (r * r + g * g + blue * blue);
  let error = 0;
  for (let i = 0; i < pixels * 3; i++) {
    const delta = x[i] - y[i];
    error += delta * delta;
    if (error > limit + shift) return 0;
  }
  return Math.round((base - (error - shift) * weight) * 10) / 10;
}

function representatives(files) {
  const groups = new Map();
  for (const {hash, features, path, index} of files) {
    const prior = groups.get(hash);
    if (prior) prior.copies++;
    else groups.set(hash, {hash, features, file: {path, index}, copies: 1});
  }
  return [...groups.values()];
}

function checkCancelled(signal) {
  if (signal?.aborted) throw new DOMException('已取消检查。', 'AbortError');
}

// Compare across splits only. Keep the top three in first-seen order on ties;
// the public result contains paths and scores, not image descriptors.
export async function findSimilar(train, val, {signal, onProgress} = {}) {
  checkCancelled(signal);
  if (train.length + val.length > 5000) throw Error('训练集和验证集合计最多 5000 个文件。');
  const source = representatives(train), queries = representatives(val), pairs = [];
  let truncated = 0, done = 0, compared = 0, lastYield = performance.now();
  for (const query of queries) {
    const best = [];
    for (const candidate of source) {
      if (++compared % 256 === 0 && performance.now() - lastYield >= 12) {
        await new Promise(resolve => setTimeout(resolve, 0));
        checkCancelled(signal);
        lastYield = performance.now();
      }
      if (candidate.hash === query.hash) continue;
      const score = similarity(candidate.features, query.features);
      if (score < floor) continue;
      if (best.length === perImage) {
        truncated++;
        if (score <= best[perImage - 1].score) continue;
        best.pop();
      }
      let pos = best.length;
      while (pos && score > best[pos - 1].score) pos--;
      best.splice(pos, 0, {score, train: [candidate.file], val: [query.file],
        trainCopies: candidate.copies, valCopies: query.copies});
    }
    pairs.push(...best);
    onProgress?.(++done, queries.length);
    checkCancelled(signal);
  }
  pairs.sort((a, b) => b.score - a.score);
  return {pairs, truncated};
}
