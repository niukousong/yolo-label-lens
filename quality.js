const sides = ['train', 'val'];

function summary(images, selected) {
  return {
    images, skipped: 0, selected, valid: 0, empty: 0, missing: 0, invalid: 0,
    ambiguous: 0, unreadable: 0, orphans: 0, boxes: 0, tiny: 0, duplicates: 0, flagged: 0
  };
}

// A box contributes to its class even when it also triggers a size or
// duplication warning. Image coverage counts that class once per image.
function countBoxes(boxes, {width, height, path}, split, side, classes, issues) {
  const seen = new Set(), ids = new Set();
  let tiny = 0, duplicates = 0;
  for (const {classId: id, x, y, w, h} of boxes) {
    if (Math.min(w * width, h * height) < 8) tiny++;
    const key = [id, x, y, w, h].join(' ');
    if (seen.has(key)) duplicates++;
    seen.add(key);

    if (!classes.has(id)) classes.set(id, {id, train: 0, val: 0, trainImages: 0, valImages: 0});
    const row = classes.get(id);
    row[split]++;
    if (!ids.has(id)) row[split + 'Images']++;
    ids.add(id);
  }
  side.valid++;
  if (!boxes.length) side.empty++;
  side.boxes += boxes.length;
  side.tiny += tiny;
  side.duplicates += duplicates;
  if (tiny) issues.push({split, path, code: 'tiny', detail: tiny + ' 个框的短边小于 8 像素'});
  if (duplicates) issues.push({split, path, code: 'duplicates', detail: '同类同坐标的重复框多出 ' + duplicates + ' 个'});
}

function imageWarnings({path, flags, brightness, contrast}, split, side, issues) {
  if (!flags?.length) return;
  const descriptions = {
    dark: '画面偏暗，平均亮度 ' + brightness,
    bright: '画面偏亮，平均亮度 ' + brightness,
    flat: '画面亮度近乎一致，亮度标准差 ' + contrast,
    lowContrast: '对比度较低，亮度标准差 ' + contrast
  };
  side.flagged++;
  for (const code of flags) issues.push({split, path, code, detail: descriptions[code]});
}

// Keep reports independent of the working data. Only relative paths and
// diagnostics from the file readers are carried into issue descriptions.
export function summarizeQuality({images, items, orphans, skipped, selected}) {
  const classes = new Map(), resolutions = new Map(), issues = [], warnings = [];
  const stats = {}, byIndex = {train: new Map(), val: new Map()};
  for (const item of items) byIndex[item.split].set(item.index, item);
  for (const split of sides) {
    const side = summary(images[split].length, selected[split]);
    stats[split] = side;
    for (const image of images[split]) {
      const {index, path, width, height} = image;
      const size = width + 'x' + height;
      if (!resolutions.has(size)) resolutions.set(size, {width, height, train: 0, val: 0});
      resolutions.get(size)[split]++;
      imageWarnings(image, split, side, warnings);
      if (!side.selected) continue;

      // Raw image indices can have gaps when the decoder skipped an input.
      const item = byIndex[split].get(index);
      if (item?.status === 'unselected') continue;
      if (item?.status === 'ok') {
        countBoxes(item.boxes, image, split, side, classes, warnings);
      } else {
        const code = item?.status ?? 'missing';
        const reason = item?.reason || '未找到同路径标注';
        const detail = item?.labelPath ? item.labelPath + ' · ' + reason : reason;
        side[code]++;
        issues.push({split, path, code, detail});
      }
    }
  }
  for (const {split, path, reason} of skipped) {
    stats[split].skipped++;
    issues.push({split, path, code: 'skipped', detail: reason});
  }
  for (const {split, path} of orphans) {
    stats[split].orphans++;
    issues.push({split, path, code: 'orphan', detail: '所选图片中没有对应的图片文件'});
  }
  const byTotal = (a, b) => (b.train + b.val) - (a.train + a.val);
  const complete = selected.train === selected.val && sides.every(split => {
    const side = stats[split];
    return side.images > 0 && !side.skipped && (!side.selected || side.valid === side.images);
  });
  return {
    ...stats,
    classes: [...classes.values()].sort((a, b) => byTotal(a, b) || a.id - b.id),
    resolutions: [...resolutions.values()].sort((a, b) => byTotal(a, b) || a.width - b.width || a.height - b.height),
    issues: issues.concat(warnings),
    complete
  };
}
