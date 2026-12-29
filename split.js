const algorithm = 'SHA-256';

function reportPath(file) {
  const name = String(file?.name || '').split(/[\\/]/).pop() || '未命名';
  const parts = String(file?.webkitRelativePath || '').split(/[\\/]/);
  // Folder pickers prepend the selected root. Only report paths inside it.
  if (parts.length < 2 || parts.at(-1) !== name ||
      parts.some(p => !p || p === '.' || p === '..' || /^[a-z]:/i.test(p))) {
    return name;
  }
  return parts.slice(1).join('/');
}

function checkCancelled(signal) {
  if (signal?.aborted) throw new DOMException('已取消检查。', 'AbortError');
}

async function fingerprint(file, validate, signal) {
  if (!Number.isSafeInteger(file?.size) || file.size < 0) return {reason: '无法读取文件大小'};
  if (!file.size) return {reason: '空文件'};
  if (file.size > 12 * 1024 * 1024) return {reason: '文件超过 12 MiB'};
  let features;
  if (validate) {
    try {
      features = await validate(file);
    } catch {
      return {reason: '图片格式、尺寸或解码检查未通过'};
    }
  }
  checkCancelled(signal);
  let bytes;
  try {
    bytes = await file.arrayBuffer();
  } catch {
    return {reason: '文件读取失败'};
  }
  checkCancelled(signal);
  if (bytes?.byteLength !== file.size) return {reason: '文件读取不完整'};
  const digest = await globalThis.crypto.subtle.digest(algorithm, bytes);
  return {features, hash: Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('')};
}

// Only keep file references in the caller. Process one buffer at a time and
// represent a many-to-many match as one group, never a list of pairings.
export async function scanSplits(train, val, {signal, onProgress, validate, onImage} = {}) {
  checkCancelled(signal);
  if (!Array.isArray(train) || !Array.isArray(val) || !train.length || !val.length)
    throw Error('请为训练集和验证集各选择至少一张图片。');
  const total = train.length + val.length;
  if (total > 5000) throw Error('训练集和验证集合计最多 5000 个文件。');
  if (typeof globalThis.crypto?.subtle?.digest !== 'function')
    throw Error('当前环境不支持 Web Crypto，请用新版浏览器打开离线文件或从 localhost 运行。');

  const byHash = new Map(), skipped = [];
  const counts = {train: 0, val: 0, affectedTrain: 0, affectedVal: 0, skipped: 0};
  let done = 0;
  for (const [split, files] of [['train', train], ['val', val]]) {
    for (const [index, file] of files.entries()) {
      const path = reportPath(file);
      const {hash, reason, features} = await fingerprint(file, validate, signal);
      checkCancelled(signal);
      if (reason) {
        skipped.push({split, index, path, reason});
        counts.skipped++;
      } else {
        counts[split]++;
        onImage?.(split, {index, path, hash, features});
        if (split === 'train' && !byHash.has(hash))
          byHash.set(hash, {hash, bytes: file.size, train: [], val: []});
        byHash.get(hash)?.[split].push({index, path});
      }
      onProgress?.(++done, total);
      checkCancelled(signal);
    }
  }
  const groups = [];
  for (const group of byHash.values()) {
    if (!group.val.length) continue;
    counts.affectedTrain += group.train.length;
    counts.affectedVal += group.val.length;
    groups.push(group);
  }
  return {mode: 'splits', algorithm, counts, groups, skipped};
}
