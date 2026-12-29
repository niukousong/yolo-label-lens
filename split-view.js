const sides = ['train', 'val'];
const title = {train: '训练集', val: '验证集'};
const badge = {conflict: '标注冲突', consistent: '标注一致', incomplete: '标注待核实', unavailable: '未选标注'};
const tabs = ['Exact', 'Conflict', 'Similar'];
const pageSize = 40;
const byId = id => document.getElementById(id);
const text = (id, value) => { byId(id).textContent = value; };
function node(tag, content) {
  const n = document.createElement(tag);
  if (content !== undefined) n.textContent = content;
  return n;
}

function picker(side, folder, labels, choose) {
  const input = node('input');
  if (folder && !('webkitdirectory' in input)) return document.createDocumentFragment();
  input.type = 'file';
  input.multiple = true;
  input.hidden = true;
  input.id = side + (labels ? 'Label' : '') + (folder ? 'Folder' : 'Files');
  if (folder) input.webkitdirectory = true;
  else input.accept = labels ? '.txt' : '.png,.jpg,.jpeg,.webp';
  const button = node('button', labels ? (folder ? '标注目录' : '选 TXT') : (folder ? '图片目录' : '选图片'));
  button.className = 'small';
  button.setAttribute('aria-label', title[side] + ' · ' + button.textContent);
  button.onclick = () => input.click();
  input.onchange = () => {
    const files = Array.from(input.files);
    input.value = '';
    if (files.length) choose(side, files, labels);
  };
  const item = document.createDocumentFragment();
  item.append(button, input);
  return item;
}

// Reuse the validation decode; do not keep thousands of large bitmaps in memory.
function makeValidator(describeImage) {
  const canvas = node('canvas');
  canvas.width = canvas.height = 16;
  const ctx = canvas.getContext('2d', {willReadFrequently: true});
  ctx.imageSmoothingQuality = 'high';
  return async file => {
    const header = new Uint8Array(await file.slice(0, 12).arrayBuffer());
    const tag = String.fromCharCode(...header);
    if (!tag.startsWith('\x89PNG\r\n\x1a\n') && !tag.startsWith('\xff\xd8\xff') &&
        !(tag.startsWith('RIFF') && tag.slice(8) === 'WEBP')) throw Error('不支持的格式');
    const bitmap = await createImageBitmap(file);
    try {
      if (bitmap.width * bitmap.height > 2000000 || Math.max(bitmap.width, bitmap.height) > 4096)
        throw Error('图片过大');
      ctx.fillStyle = 'white';
      ctx.fillRect(0, 0, 16, 16);
      ctx.drawImage(bitmap, 0, 0, 16, 16);
      return describeImage(ctx.getImageData(0, 0, 16, 16).data, bitmap.width, bitmap.height);
    } finally { bitmap.close(); }
  };
}

async function samples(fixture) {
  const save = (canvas, type = 'image/png') => new Promise((resolve, reject) =>
    canvas.toBlob(blob => blob ? resolve(blob) : reject(Error('无法生成合成图。')), type, .83));
  const good = fixture(), missing = fixture(true);
  const crop = node('canvas');
  crop.width = 500;
  crop.height = 300;
  const ctx = crop.getContext('2d');
  ctx.drawImage(good, -65, -60);
  const closeUp = save(crop);
  ctx.fillStyle = '#fff';
  ctx.fillRect(1, 1, 1, 1);
  const [detail, changed, full, fault, jpeg] = await Promise.all([
    closeUp, save(crop), save(good), save(missing), save(good, 'image/jpeg')
  ]);
  const png = (blob, name) => new File([blob], name + '.png', {type: 'image/png'});
  const txt = (name, rows) => new File([rows], name + '.txt', {type: 'text/plain'});
  const box = '0 0.27 0.36 0.206 0.32', second = '0 0.655 0.335 0.16 0.25';
  const chip = '0 0.41 0.52 0.412 0.64';
  return {
    files: {
      train: [png(full, 'pcb-014'), png(detail, 'chip-03'), png(fault, 'pcb-015'), png(full, 'spare-014')],
      val: [png(full, 'sample-72'), png(detail, 'test-06'), png(changed, 'chip-03'),
        new File([jpeg], 'board-export.jpg', {type: 'image/jpeg'})]
    },
    labels: {
      train: [txt('pcb-014', box + '\n' + second), txt('chip-03', chip), txt('spare-014', second + '\n' + box)],
      val: [txt('sample-72', '2' + box.slice(1) + '\n' + second), txt('test-06', chip)]
    }
  };
}

function drawBoxes(ctx, boxes, area, color) {
  const {x, y, w, h} = area;
  ctx.lineWidth = 4;
  ctx.font = 'bold 20px monospace';
  ctx.strokeStyle = color;
  for (const b of boxes) {
    const left = x + (b.x - b.w / 2) * w, top = y + (b.y - b.h / 2) * h;
    ctx.fillStyle = color + '22';
    ctx.fillRect(left, top, b.w * w, b.h * h);
    ctx.strokeRect(left, top, b.w * w, b.h * h);
    const name = 'ID ' + b.classId, tw = ctx.measureText(name).width + 16;
    const tx = Math.min(left, ctx.canvas.width - tw), ty = Math.max(0, top - 28);
    ctx.fillStyle = color;
    ctx.fillRect(tx, ty, tw, 28);
    ctx.fillStyle = '#102629';
    ctx.fillText(name, tx + 8, ty + 21);
  }
}

function boxDetails(boxes) {
  const details = node('details');
  details.append(node('summary', '查看 ' + boxes.length + ' 条差异标注'));
  const list = node('ul');
  for (const b of boxes) {
    list.append(node('li', 'L' + b.line + ' · 类别 ' + b.classId + '　' + [b.x, b.y, b.w, b.h].join(' ')));
  }
  details.append(list);
  return details;
}

async function pixels(file) {
  const canvas = node('canvas'), bitmap = await createImageBitmap(file);
  try {
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(bitmap, 0, 0);
    return ctx.getImageData(0, 0, bitmap.width, bitmap.height);
  } finally { bitmap.close(); }
}

export function mountSplits({scanSplits, fixture, download, parseBox, checkConflicts, compare,
  describeImage, findSimilar, compareBoxes, reviewPair, exportAudit}) {
  const empty = () => ({train: [], val: []});
  let files = empty(), labels = empty(), ignored = {train: 0, val: 0};
  let report, imageResults, controller, active, demoData, isDemo = false;
  let tab = 'Exact', page = 0, boxesVisible = true;
  const list = byId('splitGroups'), slider = byId('minScore');
  const canExport = () => !!report;
  const hasLabels = () => sides.some(side => labels[side].length > 0);
  function exportReport() {
    if (!report) return;
    const data = exportAudit(report, {threshold: +slider.value, ignored, sample: isDemo, labelsSelected: hasLabels()});
    download(new Blob([JSON.stringify(data, null, 2)], {type:'application/json'}), 'split-audit.json');
  }
  function status(message) {
    byId('splitEmpty').hidden = !message;
    text('splitEmpty', message);
  }
  function sources() {
    for (const side of sides) {
      const n = files[side].length, extra = ignored[side], txt = labels[side].length;
      text(side + 'Count', (n ? n + ' 张图' : '未选图片') + ' · ' + (txt ? txt + ' 份 TXT' : '标注可选') +
        (extra ? ' · 忽略 ' + extra + ' 项' : ''));
    }
    byId('splitSample').hidden = !isDemo;
    byId('clearSplits').disabled = !isDemo && !hasLabels() && !sides.some(s => files[s].length || ignored[s]);
    text('splitTip', isDemo ? '合成示例 · 选择自己的文件会清除两侧示例。标注目录应与图片目录的子路径对应。' :
      '两侧分别选图片，标注可另选同名 TXT 或对应标注目录。更换已有图片时会清空该侧旧标注。');
  }
  function clearPair() {
    active = null;
    byId('pairBar').hidden = byId('splitPreviews').hidden = byId('splitPaths').hidden = true;
    byId('splitPaths').replaceChildren();
    for (const side of sides) {
      const c = byId(side + 'Preview');
      c.getContext('2d').clearRect(0, 0, c.width, c.height);
    }
    status('');
  }
  function reset() {
    controller?.abort();
    controller = new AbortController();
    report = null;
    clearPair();
    tab = 'Exact';
    page = 0;
    for (const id of ['splitProgress','splitErrors','resultPages','similarSettings']) byId(id).hidden = true;
    byId('splitErrors').open = false;
    byId('skipList').replaceChildren();
    list.replaceChildren();
    if (!byId('splitView').hidden) byId('open').disabled = true;
    text('groupSummary', '待检查');
    text('splitNotice', '');
    text('helpTitle', '如何开始？');
    text('splitHelp', '选择两侧图片后自动检查。支持 PNG、JPEG、WebP，单张最多 12 MiB、200 万像素，合计最多 5000 张。');
    for (const key of tabs) {
      const button = byId('tab' + key);
      button.disabled = true;
      button.setAttribute('aria-pressed', key === tab);
      button.querySelector('strong').textContent = '—';
    }
    sources();
    return controller.signal;
  }
  async function preview(slot, item, boxes, token) {
    const file = files[item.split][item.index];
    const canvas = byId(slot + 'Preview'), ctx = canvas.getContext('2d');
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    text(slot + 'Tag', item.split.toUpperCase());
    try {
      const bitmap = await createImageBitmap(file);
      try {
        if (active !== token) return;
        const scale = Math.min(canvas.width / bitmap.width, canvas.height / bitmap.height);
        const w = bitmap.width * scale, h = bitmap.height * scale;
        const x = (canvas.width - w) / 2, y = (canvas.height - h) / 2;
        ctx.drawImage(bitmap, x, y, w, h);
        if (boxesVisible) drawBoxes(ctx, boxes, {x, y, w, h}, slot === 'train' ? '#64efc2' : '#ff995b');
        token.areas[slot] = {x, y, scale, width:bitmap.width, height:bitmap.height};
        const {train, val} = token.areas;
        if (!token.entry.review && train && val) {
          if (train.width === val.width && train.height === val.height) byId('toggleBoxes').hidden = false;
          else text('pairStatus', token.entry.group.score.toFixed(1) + ' 分 · 尺寸不同，仅并排预览');
        }
      } finally { bitmap.close(); }
    } catch {
      if (active === token) status('无法重新读取预览，请重新选择图片。');
    }
  }
  function showPair(entry, pair) {
    const {review, group} = entry;
    const token = {entry, pair, areas:{}};
    active = token;
    status('');
    byId('pairBar').hidden = byId('splitPreviews').hidden = byId('splitPaths').hidden = false;
    const [a, b] = pair;
    const comparable = review && a.status === 'ok' && b.status === 'ok';
    const delta = comparable ? compareBoxes(a.boxes, b.boxes) : {left: [], right: [], changes: []};
    let message;
    if (!review) message = '相似度 ' + group.score.toFixed(1) + ' 分 · 请人工确认';
    else if (!comparable) message = review.status === 'unavailable' ? '文件完全相同 · 可添加 TXT 对照标注' : '标注不全 · 当前两份无法比较';
    else if (!delta.changes.length) message = '当前两份标注一致 · 各 ' + a.count + ' 个框';
    else message = delta.changes.join(' · ') + '　' + a.count + ' / ' + b.count + ' 框';
    text('pairStatus', message);
    byId('pairStatus').classList.toggle('issue', !!delta.changes.length);
    const toggle = byId('toggleBoxes');
    toggle.hidden = !delta.changes.length;
    toggle.disabled = false;
    toggle.setAttribute('aria-pressed', !!review && boxesVisible);
    toggle.textContent = !review ? '定位变化' : boxesVisible ? '隐藏差异框' : '显示差异框';
    byId('splitPaths').replaceChildren(...pair.map((item, index) => {
      const column = node('div'), diff = index ? delta.right : delta.left;
      const side = item.split;
      const copies = review ? group[side].length : group[side + 'Copies'];
      column.append(node('strong', title[side] + (copies > 1 ? ' · 同图 ' + copies + ' 份' : '')));
      if (review && review.items.length > 2) {
        const select = node('select');
        select.setAttribute('aria-label', index ? '右侧对照文件' : '左侧对照文件');
        for (const [n, option] of review.items.entries()) {
          const prefix = option.variant ? 'V' + option.variant + ' · ' : '';
          const opt = node('option', prefix + title[option.split] + ' / ' + option.path);
          opt.value = n;
          opt.selected = option === item;
          opt.disabled = option === pair[1 - index];
          select.append(opt);
        }
        select.onchange = () => {
          const updated = pair.slice();
          updated[index] = review.items[+select.value];
          showPair(entry, updated);
          byId('splitPaths').children[index].querySelector('select').focus();
        };
        column.append(select);
      } else column.append(node('div', item.path));
      if (review && review.status !== 'unavailable') {
        const label = node('small', item.status === 'ok' ?
          item.labelPath + ' · ' + item.count + ' 框' : (item.labelPath ? item.labelPath + ' · ' : '') + item.reason);
        if (item.status !== 'ok') label.className = 'issue';
        column.append(label);
      }
      if (diff.length) column.append(boxDetails(diff));
      preview(sides[index], item, diff, token);
      return column;
    }));
  }

  function select(entry, button) {
    list.querySelector('[aria-pressed=true]')?.setAttribute('aria-pressed', 'false');
    button.setAttribute('aria-pressed', 'true');
    const pair = entry.review ? reviewPair(entry.review.items) :
      sides.map(split => ({split, ...entry.group[split][0]}));
    boxesVisible = true;
    showPair(entry, pair);
  }
  // Reuse the assembly comparison only on demand, always at original resolution.
  // These approximate regions are visual aids and never become label conflicts.
  async function locateChanges(token) {
    const toggle = byId('toggleBoxes');
    toggle.disabled = true;
    try {
      const images = await Promise.all(token.pair.map(item => pixels(files[item.split][item.index])));
      if (token !== active) return;
      const result = compare(images[0], images[1], {minArea: 120});
      for (const slot of sides) {
        const {x, y, scale} = token.areas[slot];
        const ctx = byId(slot + 'Preview').getContext('2d');
        ctx.lineWidth = 4;
        ctx.strokeStyle = slot === 'train' ? '#64efc2' : '#ff995b';
        for (const box of result.boxes) {
          const left = box.x - (slot === 'train' ? result.dx : 0);
          const top = box.y - (slot === 'train' ? result.dy : 0);
          ctx.strokeRect(x + left * scale, y + top * scale, box.w * scale, box.h * scale);
        }
      }
      text('pairStatus', result.boxes.length + ' 处变化 · 仅显示至少 120 像素的区域');
      toggle.textContent = '恢复原图';
      toggle.setAttribute('aria-pressed', 'true');
    } catch {
      if (token === active) text('pairStatus', '暂时无法定位变化，请并排核实。');
    } finally {
      if (token === active) toggle.disabled = false;
    }
  }
  byId('toggleBoxes').onclick = () => {
    if (!active) return;
    if (!active.entry.review) {
      if (byId('toggleBoxes').getAttribute('aria-pressed') === 'true') showPair(active.entry, active.pair);
      else locateChanges(active);
      return;
    }
    boxesVisible = !boxesVisible;
    showPair(active.entry, active.pair);
  };

  function render() {
    const {groups, skipped, counts, reviews, similar} = report;
    const ready = counts.train && counts.val;
    const exact = groups.map((group, i) => ({group, review: reviews[i], number: i + 1}));
    const conflicts = exact.filter(e => e.review.status === 'conflict');
    const incomplete = hasLabels() ? reviews.filter(r => r.incomplete).length : 0;
    const candidates = similar.pairs.filter(p => p.score >= +slider.value);
    const totals = [exact.length, hasLabels() ? conflicts.length : '—', candidates.length];
    const near = tab === 'Similar';
    if (!byId('splitView').hidden) byId('open').disabled = false;
    text('groupSummary', '已检查 ' + (counts.train + counts.val) + ' 张图');
    tabs.forEach((key, i) => {
      const button = byId('tab' + key);
      button.disabled = !ready;
      button.setAttribute('aria-pressed', key === tab);
      button.querySelector('strong').textContent = ready ? totals[i] : '—';
    });
    byId('similarSettings').hidden = !near;
    text('minReadout', (+slider.value).toFixed(1));
    if (near) {
      text('splitNotice', '已排除完全相同的组合，按分数降序排列。');
      text('helpTitle', '相似分数代表什么？');
      text('splitHelp', '比较缩略图的色彩、结构与宽高比。每张验证图最多保留 3 个候选，100 分也可能存在局部差异。' +
        (similar.truncated ? '85 分以上另有 ' + similar.truncated + ' 对未进入前三。' : ''));
    } else {
      text('splitNotice', incomplete ? incomplete + ' 组标注不完整，请在重复图组中检查。' :
        !hasLabels() ? '两侧分别添加 TXT 后，可检查重复图的标注冲突。' :
        '只对照完全重复的文件。行序和数字格式不影响结果。');
      text('helpTitle', '如何复核？');
      text('splitHelp', '先核对差异框的类别和位置。多份副本可切换文件，V1、V2 表示组内不同的标注版本。核实后再把同图归到同一集合。');
    }
    if (skipped.length && byId('splitErrors').hidden) {
      text('skipSummary', '检查不完整 · ' + skipped.length + ' 张已跳过');
      byId('splitErrors').hidden = false;
      byId('skipList').replaceChildren(...skipped.map(({split, path, reason}) =>
        node('li', title[split] + ' / ' + path + ' · ' + reason)));
    }
    const entries = near ? candidates.map(group => ({group})) : tab === 'Conflict' ? conflicts : exact;
    const pages = Math.ceil(entries.length / pageSize);
    page = Math.min(page, Math.max(0, pages - 1));
    byId('resultPages').hidden = pages <= 1;
    byId('prevGroups').disabled = !page;
    byId('nextGroups').disabled = page + 1 >= pages;
    text('pageNumber', (page + 1) + ' / ' + pages);
    list.replaceChildren();
    clearPair();
    if (!ready) return status('至少一侧没有可读取的图片，无法比较。请查看跳过原因。');
    if (!entries.length) {
      if (near) return status('当前分数下没有相似候选。可降低最低分查看。');
      if (tab === 'Conflict' && !hasLabels()) return status('请为两侧重复图选择对应的 YOLO 标注。');
      if (tab === 'Conflict' && exact.length)
        return status(incomplete ? '尚未发现冲突，但有标注未能核实。' : '所有重复组的标注一致。');
      return status(skipped.length ? '已检查的图片中没有跨集重复。请先处理跳过项。' :
        '已检查的图片中没有跨集重复。');
    }
    const shown = entries.slice(page * pageSize, (page + 1) * pageSize);
    for (const entry of shown) {
      const {group, number, review} = entry;
      const row = node('button');
      row.className = 'entry';
      row.setAttribute('aria-pressed', 'false');
      const tag = node('span', near ? group.score.toFixed(1) + ' 分' : '#' + String(number).padStart(2, '0'));
      const detail = node('small');
      if (near) detail.textContent = '对照 ' + group.train[0].path;
      else {
        const mark = node('b', badge[review.status] +
          (review.status === 'conflict' && review.incomplete ? '，部分缺失或无效' : ''));
        if (review.status === 'conflict' || review.status === 'incomplete') mark.className = 'issue';
        detail.append(mark, ' · 训练 ' + group.train.length + ' 份 / 验证 ' + group.val.length + ' 份');
      }
      row.append(tag, group.val[0].path, detail);
      row.onclick = () => select(entry, row);
      list.append(row);
    }
    list.scrollTop = 0;
    select(shown[0], list.firstElementChild);
  }
  for (const key of tabs) byId('tab' + key).onclick = () => {
    if (!report || key === tab) return;
    tab = key;
    page = 0;
    render();
  };
  slider.oninput = () => {
    if (!report) return;
    page = 0;
    render();
  };
  byId('prevGroups').onclick = () => { page--; render(); };
  byId('nextGroups').onclick = () => { page++; render(); };

  async function scan(signal) {
    const progress = byId('splitProgress'), meter = byId('scanMeter');
    progress.hidden = false;
    const update = name => (done, total) => {
      meter.max = total;
      meter.value = done;
      text('scanLabel', name + ' ' + done + ' / ' + total);
    };
    try {
      if (!imageResults) {
        const images = empty();
        update('读取图片')(0, files.train.length + files.val.length);
        const exact = await scanSplits(files.train, files.val, {
          signal, validate: makeValidator(describeImage), onProgress: update('读取图片'),
          onImage: (side, descriptor) => images[side].push(descriptor)
        });
        const similar = await findSimilar(images.train, images.val, {signal, onProgress: update('筛查相似图')});
        if (signal.aborted) return;
        imageResults = {...exact, similar};
      }
      const reviews = await checkConflicts(imageResults.groups, labels, {
        parseBox, signal, imageFiles: files, onProgress: update('检查标注')
      });
      if (signal.aborted) return;
      report = {...imageResults, reviews};
      render();
    } catch (error) {
      if (!signal.aborted) status(error.message);
    } finally {
      if (!signal.aborted) progress.hidden = true;
    }
  }
  function release() {
    files = empty();
    labels = empty();
    ignored = {train: 0, val: 0};
    imageResults = null;
    isDemo = false;
    slider.value = '95';
  }
  function choose(side, selected, isLabel) {
    if (isDemo) release();
    if (isLabel) {
      labels[side] = selected.filter(f => /\.txt$/i.test(f.name));
    } else {
      if (files[side].length) labels[side] = [];
      files[side] = selected.filter(f => /\.(png|jpe?g|webp)$/i.test(f.name));
      ignored[side] = selected.length - files[side].length;
      imageResults = null;
    }
    const signal = reset();
    if (isLabel && !labels[side].length) {
      text(side + 'Count', byId(side + 'Count').textContent + ' · 未找到 TXT');
    }
    if (!isLabel && !files[side].length) return status(title[side] + '没有支持的图片，请重新选择。');
    if (!files.train.length || !files.val.length) {
      return status('请继续选择' + (files.train.length ? '验证集' : '训练集') + '图片。');
    }
    scan(signal);
  }
  async function demo() {
    release();
    isDemo = true;
    const signal = reset();
    status('正在生成合成示例…');
    try {
      demoData ??= samples(fixture).catch(error => { demoData = null; throw error; });
      const sample = await demoData;
      if (signal.aborted) return;
      files = {...sample.files};
      labels = {...sample.labels};
      sources();
      status('');
      await scan(signal);
    } catch {
      if (!signal.aborted) status('示例生成失败，请选择本地图片。');
    }
  }
  for (const side of sides) {
    const area = node('section'), count = node('small'), buttons = node('div');
    count.id = side + 'Count';
    for (const isLabel of [false, true]) {
      buttons.append(picker(side, false, isLabel, choose), picker(side, true, isLabel, choose));
    }
    area.append(node('strong', title[side]), count, buttons);
    byId('splitSources').append(area);
  }
  byId('clearSplits').onclick = () => {
    release();
    reset();
    status('分别选择训练集和验证集中的图片。');
  };
  byId('stopScan').onclick = () => {
    reset();
    status('已停止检查。重新选择任意一侧即可再次检查。');
  };
  demo();
  return {demo, canExport, exportReport};
}
