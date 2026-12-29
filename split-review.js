// Match identical rows first. Repeated boxes are counted, not collapsed.
function subtract(left, right, key) {
  const remaining = new Map();
  for (const box of right) {
    const k = key(box);
    remaining.set(k, (remaining.get(k) ?? 0) + 1);
  }
  return left.filter(box => {
    const k = key(box), count = remaining.get(k);
    if (!count) return true;
    remaining.set(k, count - 1);
    return false;
  });
}

export function compareBoxes(a, b) {
  const position = row => [row.x, row.y, row.w, row.h].join(' ');
  const key = row => row.classId + ' ' + position(row);
  const left = subtract(a, b, key), right = subtract(b, a, key);
  const unmatched = subtract(left, right, position);
  const changes = [];
  if (unmatched.length < left.length) changes.push('同框类别不同');
  if (a.length !== b.length) changes.push('框数不同');
  if (unmatched.length && right.length > left.length - unmatched.length) changes.push('框位置或大小不同');
  return {left, right, changes};
}

// Prefer a genuine cross-split disagreement. If only one side has labels,
// still make differing copies within that side visible and name both sources.
export function reviewPair(items) {
  const train = items.filter(i => i.split === 'train');
  const val = items.filter(i => i.split === 'val');
  const valid = i => i.status === 'ok';
  const a = train.find(valid), b = val.find(valid);
  if (a && b) {
    const other = val.find(i => valid(i) && i.variant !== a.variant);
    if (other) return [a, other];
    return [train.find(i => valid(i) && i.variant !== b.variant) ?? a, b];
  }
  const first = a ?? b;
  const other = first && items.find(i => valid(i) && i.variant !== first.variant);
  if (other) return [first, other];
  return [a ?? train[0], b ?? val[0]];
}

// Export counts and source paths only. No box coordinates, feature vectors,
// file objects, thumbnails or raw annotations are included.
export function exportAudit(report, options) {
  const {reviews, similar, mode, algorithm, counts, skipped} = report;
  const {threshold, ignored, sample, labelsSelected} = options;
  const paths = files => files.map(({index, path}) => ({index, path}));
  const groups = (labelsSelected ? reviews : []).map(({items, status, variants, incomplete}, index) => ({
    group: index + 1, status, variants, incomplete,
    items: items.map(({split, index, path, labelPath, status, variant, count, reason}) =>
      ({split, index, path, labelPath, status, variant, count, reason}))
  }));
  const incomplete = groups.filter(group => group.incomplete).length;
  return {
    mode, algorithm, counts, sample, ignored,
    groups: report.groups.map(({hash, bytes, train, val}) => ({hash, bytes, train: paths(train), val: paths(val)})),
    skipped: skipped.map(({split, index, path, reason}) => ({split, index, path, reason})),
    complete: !skipped.length && !incomplete,
    annotations: {
      enabled: labelsSelected,
      conflicts: groups.filter(group => group.status === 'conflict').length,
      incomplete, groups
    },
    similarity: {
      method: 'rgb16-pattern-v1', threshold, limitPerValidationImage: 3,
      omittedAt85: similar.truncated,
      pairs: similar.pairs.filter(pair => pair.score >= threshold)
        .map(({train, val, score, trainCopies, valCopies}) =>
          ({train: paths(train), val: paths(val), score, trainCopies, valCopies}))
    }
  };
}
