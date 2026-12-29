const sides = ['train', 'val'];
const title = {train: '训练集', val: '验证集'};
const byId = id => document.getElementById(id);
const text = (id, value) => { byId(id).textContent = value; };
function node(tag, content) {
  const n = document.createElement(tag);
  if (content !== undefined) n.textContent = content;
  return n;
}

// Keep only supported image candidates. Never read labels or unrelated files.
function picker(side, folder, choose) {
  const input = node('input');
  if (folder && !('webkitdirectory' in input)) return document.createDocumentFragment();
  input.type = 'file';
  input.multiple = true;
  input.hidden = true;
  input.id = side + (folder ? 'Folder' : 'Files');
  if (folder) input.webkitdirectory = true;
  else input.accept = '.png,.jpg,.jpeg,.webp';
  const button = node('button', folder ? '选文件夹' : '选图片');
  button.className = 'small';
  button.setAttribute('aria-label', title[side] + ' · ' + button.textContent);
  button.onclick = () => input.click();
  input.onchange = () => {
    const files = Array.from(input.files);
    input.value = '';
    if (files.length) choose(side, files);
  };
  const item = document.createDocumentFragment();
  item.append(button, input);
  return item;
}

async function validate(file) {
  const header = new Uint8Array(await file.slice(0, 12).arrayBuffer());
  const tag = String.fromCharCode(...header);
  if (!tag.startsWith('\x89PNG\r\n\x1a\n') && !tag.startsWith('\xff\xd8\xff') &&
      !(tag.startsWith('RIFF') && tag.slice(8) === 'WEBP')) throw Error('不支持的格式');
  const bitmap = await createImageBitmap(file);
  try {
    if (bitmap.width * bitmap.height > 2000000 || Math.max(bitmap.width, bitmap.height) > 4096)
      throw Error('图片过大');
  } finally { bitmap.close(); }
}

async function samples(fixture) {
  const save = canvas => new Promise((resolve, reject) =>
    canvas.toBlob(blob => blob ? resolve(blob) : reject(Error('无法生成合成图。')), 'image/png'));
  const good = fixture(), missing = fixture(true);
  const crop = node('canvas');
  crop.width = 500;
  crop.height = 300;
  const ctx = crop.getContext('2d');
  ctx.drawImage(good, -65, -60);
  const closeUp = save(crop);
  ctx.fillStyle = '#fff';
  ctx.fillRect(1, 1, 1, 1);
  const [detail, changed, full, fault] = await Promise.all([closeUp, save(crop), save(good), save(missing)]);
  const png = (blob, name) => new File([blob], name + '.png', {type: 'image/png'});
  return {
    train: [png(full, 'pcb-014'), png(detail, 'chip-03'), png(fault, 'pcb-015'), png(full, 'spare-014')],
    val: [png(full, 'sample-72'), png(detail, 'test-06'), png(changed, 'chip-03')]
  };
}

export function mountSplits({scanSplits, fixture, download}) {
  let files = {train: [], val: []}, ignored = {train: 0, val: 0};
  let report, controller, active, demoData, isDemo = false;
  const list = byId('splitGroups');
  const canExport = () => !!report;
  function exportReport() {
    if (!report) return;
    const data = {...report, sample: isDemo, ignored, complete: report.skipped.length === 0};
    download(new Blob([JSON.stringify(data, null, 2)], {type:'application/json'}), 'split-audit.json');
  }
  function status(message) {
    byId('splitEmpty').hidden = !message;
    text('splitEmpty', message);
  }
  function summary() {
    const counts = report?.counts;
    const ready = counts && counts.train && counts.val;
    const values = [
      ['已检查', counts ? counts.train + counts.val : '—'],
      ['涉及训练图', ready ? counts.affectedTrain : '—'],
      ['涉及验证图', ready ? counts.affectedVal : '—']
    ];
    byId('splitMetrics').replaceChildren(...values.map(([label, value]) => {
      const item = node('div', label);
      item.append(node('strong', value));
      return item;
    }));
    text('groupSummary', ready ? report.groups.length + ' 组' : '待检查');
    if (!byId('splitView').hidden) byId('open').disabled = !report;
    for (const side of sides) {
      const n = files[side].length, extra = ignored[side];
      text(side + 'Count', (n ? n + ' 张' : '未选择') + (extra ? ' · 忽略 ' + extra + ' 项' : ''));
    }
    byId('splitSample').hidden = !isDemo;
    byId('clearSplits').disabled = !isDemo && !sides.some(s => files[s].length || ignored[s]);
    text('splitTip', isDemo ? '示例中两张 chip-03.png 只差一个像素。选择任意一侧会同时清除两边示例。' :
      '选择图片或图片目录，选齐两侧后自动检查。支持 PNG、JPEG、WebP，单张 ≤ 12 MiB、200 万像素，合计 ≤ 5000 张。');
  }
  function reset() {
    controller?.abort();
    controller = new AbortController();
    report = active = null;
    byId('splitPreviews').hidden = byId('splitPaths').hidden = true;
    byId('splitProgress').hidden = byId('splitErrors').hidden = true;
    byId('splitErrors').open = false;
    byId('skipList').replaceChildren();
    byId('splitPaths').replaceChildren();
    list.replaceChildren();
    for (const side of sides) byId(side + 'Preview').width = 600;
    status('');
    summary();
    return controller.signal;
  }
  async function preview(side, group) {
    const file = files[side][group[side][0].index];
    const canvas = byId(side + 'Preview'), ctx = canvas.getContext('2d');
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    try {
      const bitmap = await createImageBitmap(file);
      try {
        if (active !== group) return;
        const scale = Math.min(canvas.width / bitmap.width, canvas.height / bitmap.height);
        const w = bitmap.width * scale, h = bitmap.height * scale;
        ctx.drawImage(bitmap, (canvas.width - w) / 2, (canvas.height - h) / 2, w, h);
      } finally { bitmap.close(); }
    } catch {
      if (active === group) status('无法重新读取预览，请重新选择图片。');
    }
  }
  function select(group, button) {
    active = group;
    list.querySelector('[aria-pressed=true]')?.setAttribute('aria-pressed', 'false');
    button.setAttribute('aria-pressed', 'true');
    status('');
    byId('splitPreviews').hidden = byId('splitPaths').hidden = false;
    byId('splitPaths').replaceChildren(...sides.map(side => {
      const column = node('div'), paths = node('ul');
      column.append(node('strong', title[side] + ' · ' + group[side].length + ' 份'), paths);
      for (const f of group[side]) paths.append(node('li', f.path));
      preview(side, group);
      return column;
    }));
  }
  function render() {
    const {groups, skipped, counts} = report;
    summary();
    if (skipped.length) {
      text('skipSummary', '检查不完整 · ' + skipped.length + ' 张已跳过');
      byId('splitErrors').hidden = false;
      byId('skipList').replaceChildren(...skipped.map(({split, path, reason}) =>
        node('li', title[split] + ' / ' + path + ' · ' + reason)));
    }
    if (!counts.train || !counts.val) {
      status('至少一侧没有可读取的图片，无法比较。请查看跳过原因。');
      return;
    }
    if (!groups.length) {
      status(skipped.length ? '已检查的图片中没有跨集重复。请先处理跳过项。' :
        '已检查的图片中没有跨集重复。');
      return;
    }
    const rows = groups.map((group, i) => {
      const row = node('button');
      row.className = 'entry';
      row.setAttribute('aria-pressed', 'false');
      row.append(node('span', '#' + String(i + 1).padStart(2, '0')), group.val[0].path,
        node('small', '训练集 ' + group.train.length + ' 份　·　验证集 ' + group.val.length + ' 份'));
      row.onclick = () => select(group, row);
      return row;
    });
    list.replaceChildren(...rows);
    list.scrollTop = 0;
    select(groups[0], rows[0]);
  }
  async function scan(signal) {
    const progress = byId('splitProgress'), meter = byId('scanMeter');
    progress.hidden = false;
    const onProgress = (done, total) => {
      meter.max = total;
      meter.value = done;
      text('scanLabel', '正在检查 ' + done + ' / ' + total);
    };
    onProgress(0, files.train.length + files.val.length);
    try {
      const result = await scanSplits(files.train, files.val, {validate, onProgress, signal});
      if (signal.aborted) return;
      report = result;
      render();
    } catch (error) {
      if (!signal.aborted) status(error.message);
    } finally {
      if (!signal.aborted) progress.hidden = true;
    }
  }
  function choose(side, selected) {
    if (isDemo) files = {train: [], val: []};
    isDemo = false;
    files[side] = selected.filter(f => /\.(png|jpe?g|webp)$/i.test(f.name));
    ignored[side] = selected.length - files[side].length;
    const signal = reset();
    if (!files[side].length) return status(title[side] + '没有支持的图片，请重新选择。');
    if (!files.train.length || !files.val.length) {
      return status('请继续选择' + (files.train.length ? '验证集' : '训练集') + '图片。');
    }
    scan(signal);
  }
  async function demo() {
    files = {train: [], val: []};
    ignored = {train: 0, val: 0};
    isDemo = true;
    const signal = reset();
    status('正在生成合成示例…');
    try {
      // Cache only synthetic files. A reload still runs the actual scanner.
      demoData ??= samples(fixture).catch(error => { demoData = null; throw error; });
      const sample = await demoData;
      if (signal.aborted) return;
      files = {...sample};
      summary();
      status('');
      await scan(signal);
    } catch {
      if (!signal.aborted) status('示例生成失败，请选择本地图片。');
    }
  }
  for (const side of sides) {
    const area = node('section'), count = node('small'), buttons = node('div');
    count.id = side + 'Count';
    buttons.append(picker(side, false, choose), picker(side, true, choose));
    area.append(node('strong', title[side]), count, buttons);
    byId('splitSources').append(area);
  }
  byId('clearSplits').onclick = () => {
    files = {train: [], val: []};
    ignored = {train: 0, val: 0};
    isDemo = false;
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
