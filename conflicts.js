const sides = ['train', 'val'];
const MiB = 1024 * 1024;

function cancelIfNeeded(signal) {
  if (signal?.aborted) throw new DOMException('已取消检查。', 'AbortError');
}

// Match paths relative to the two independently chosen roots. Never fall back
// to a basename when a supplied subdirectory is different or malformed.
function relativePath(file) {
  const name = file.name;
  if (!name || /[\\/]/.test(name)) return null;
  if (!file.webkitRelativePath) return name;
  const parts = file.webkitRelativePath.split(/[\\/]/);
  if (parts.length < 2 || parts.at(-1) !== name ||
      parts.some(p => !p || p === '.' || p === '..' || /^[a-z]:/i.test(p))) return null;
  return parts.slice(1).join('/');
}

const stem = path => path.replace(/\.[^./]+$/, '');

function makeIndex(images, files) {
  const seen = new Set(), ambiguous = new Set(), matches = new Map();
  const orphans = [];
  for (const path of images) {
    if (!path) continue;
    const key = stem(path);
    if (seen.has(key)) ambiguous.add(key);
    seen.add(key);
  }
  for (const file of files) {
    const path = relativePath(file);
    if (!path || !/\.txt$/i.test(path)) continue;
    const key = stem(path);
    if (!seen.has(key)) {
      orphans.push(path);
      continue;
    }
    if (matches.has(key)) ambiguous.add(key);
    matches.set(key, {file, path});
  }
  return {ambiguous, matches, orphans};
}

async function readBoxes(file, parseBox, budget, signal) {
  const invalid = reason => ({status: 'invalid', reason});
  const unreadable = {status: 'unreadable', reason: '标注文件读取失败'};
  if (!Number.isSafeInteger(file.size) || file.size < 0) return unreadable;
  if (file.size > 2 * MiB) return invalid('单份标注超过 2 MiB');
  if (file.size > budget.bytes) return invalid('待检查标注总量超过 32 MiB');
  budget.bytes -= file.size;
  let bytes;
  try {
    bytes = await file.arrayBuffer();
  } catch {
    return unreadable;
  }
  cancelIfNeeded(signal);
  if (bytes?.byteLength !== file.size) return unreadable;
  let text;
  try {
    text = new TextDecoder('utf-8', {fatal: true}).decode(bytes);
  } catch {
    return invalid('标注不是有效的 UTF-8 文本');
  }
  const boxes = [];
  let line = 0;
  for (const match of text.matchAll(/[^\r\n]*(?:\r\n?|\n|$)/g)) {
    line++;
    const raw = match[0].trim();
    if (!raw) continue;
    if (boxes.length >= 5000) return invalid('单份标注超过 5000 行');
    if (boxes.length >= budget.boxes) return invalid('标注总量超过 20 万个框');
    const {classId, x, y, w, h, issues} = parseBox(raw, line);
    if (issues.length) return invalid('第 ' + line + ' 行 · ' + issues[0].message);
    boxes.push({classId, x, y, w, h, line});
  }
  budget.boxes -= boxes.length;
  return {status: 'ok', count: boxes.length, boxes};
}

// Keep duplicate boxes and compare parsed numbers, not strings or row order.
function signature(boxes) {
  return boxes.map(b => [b.classId, b.x, b.y, b.w, b.h].join(' ')).sort().join('\n');
}

async function inspect(groups, labels, {signal, parseBox, onProgress, imageFiles}, images) {
  cancelIfNeeded(signal);
  const indexes = {}, orphans = [];
  const supplied = sides.some(side => labels[side].length);
  for (const side of sides) {
    if (images && labels[side].length > 5000) throw RangeError('每侧最多选择 5000 份 TXT 标注。');
    // A skipped or unreadable image still owns its stem. Never read its label
    // as another image's annotation or report it as an orphan.
    const paths = imageFiles ? imageFiles[side].map(relativePath) :
      (images ? images[side] : groups.flatMap(group => group[side])).map(image => image.path);
    indexes[side] = makeIndex(paths, labels[side]);
    for (const path of indexes[side].orphans) orphans.push({split: side, path});
  }
  const budget = {bytes: 32 * MiB, boxes: 200000};
  const checked = {train: new Map(), val: new Map()};
  const total = images && images.train.length + images.val.length;
  let done = 0;
  async function read(split, {index, path}) {
    cancelIfNeeded(signal);
    if (images && checked[split].has(index)) return checked[split].get(index);
    const {matches, ambiguous} = indexes[split];
    const key = stem(path), match = matches.get(key);
    const item = {split, index, path, labelPath: null, status: 'missing',
      reason: labels[split].length ? '未找到同路径标注' : '未选择标注',
      variant: null, count: null, boxes: []};
    if (match) {
      if (ambiguous.has(key) || (imageFiles && relativePath(imageFiles[split][index]) !== path)) {
        item.status = 'ambiguous';
        item.reason = '同路径图片或标注无法唯一配对';
      } else {
        item.labelPath = match.path;
        item.reason = '';
        Object.assign(item, await readBoxes(match.file, parseBox, budget, signal));
        cancelIfNeeded(signal);
      }
    }
    if (images) {
      checked[split].set(index, item);
      onProgress?.(++done, total);
      cancelIfNeeded(signal);
    }
    return item;
  }

  // Spend the shared budget on duplicate groups first, in the same order as
  // the original conflict-only audit. Reuse those reads for the full dataset.
  const reviews = [];
  for (const group of groups) {
    const versions = new Map(), items = [];
    for (const split of sides) {
      for (const image of group[split]) {
        const item = await read(split, image);
        items.push(item);
        if (item.status !== 'ok') continue;
        const content = signature(item.boxes);
        if (!versions.has(content)) versions.set(content, versions.size + 1);
        item.variant = versions.get(content);
      }
    }
    const incomplete = items.some(item => item.status !== 'ok');
    const status = !supplied ? 'unavailable' : versions.size > 1 ? 'conflict' :
      incomplete ? 'incomplete' : 'consistent';
    reviews.push({status, incomplete, variants: versions.size, items});
    if (!images) onProgress?.(reviews.length, groups.length);
    cancelIfNeeded(signal);
  }
  const items = [];
  if (images) {
    for (const split of sides) {
      for (const image of images[split]) {
        const item = await read(split, image);
        items.push(labels[split].length ? item : {...item, status: 'unselected'});
      }
    }
  }
  cancelIfNeeded(signal);
  return {reviews, items, orphans};
}

// images contains only successfully decoded images, each retaining its
// original split-local index in imageFiles. Progress counts decoded images.
export async function analyzeLabels(groups, labels, options) {
  return inspect(groups, labels, options, options.images);
}

export async function checkConflicts(groups, labels, options = {}) {
  return (await inspect(groups, labels, options)).reviews;
}
