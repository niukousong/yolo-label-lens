// Shared, script-free report body. Only explicitly selected fields enter HTML.
// All file paths, diagnostics and operator notes must cross the same text boundary.
const escape = value => String(value).replace(/[&<>"']/g, c =>
  ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[c]);
const groupNames = {train:'训练集', val:'验证集'};
const kinds = {
  skipped:'跳过图片', invalid:'标注无效', unreadable:'无法读取', ambiguous:'配对不唯一',
  missing:'未找到标注', orphan:'孤立 TXT', tiny:'极小框', duplicates:'重复框',
  dark:'偏暗', bright:'偏亮', flat:'亮度近乎一致', lowContrast:'低对比度'
};
const fieldNames = {batch:'批次或工单',station:'工位或相机',lighting:'光源与曝光',conditions:'条件与备注'};
const sum = (q,k) => q.train[k] + q.val[k];
const ratio = (a,b) => b ? (100*a/b).toFixed(1).replace(/\.0$/,'')+'%' : '—';
const card = (title,value,detail) =>
  `<div><span>${title}</span><strong>${value}</strong><small>${detail}</small></div>`;
const table = (titles,rows) =>
  `<table><thead><tr>${titles.map(t=>'<th scope="col">'+t+'</th>').join('')}</tr></thead><tbody>${rows.join('')}</tbody></table>`;
const row = cells => '<tr>'+cells.map(c=>'<td>'+c+'</td>').join('')+'</tr>';
const panel = (title,body,meta='') =>
  `<section class="paper q-panel"><div class="q-heading"><h2>${title}</h2><span>${meta}</span></div>${body}</section>`;
const tail = (n,limit) => n>limit ? '<p>这里列出前 '+limit+' 项。完整数据见 JSON 报告。</p>' : '';

function suggestions(data) {
  const {quality:q,annotations:a,groups,similarity:s} = data;
  const tasks = [];
  const unread = sum(q,'invalid')+sum(q,'ambiguous')+sum(q,'unreadable');
  const partial = !q.train.selected || !q.val.selected;
  if (sum(q,'skipped')) tasks.push('重新导入 '+sum(q,'skipped')+' 张跳过的图片，确认格式、大小和解码结果。');
  if (unread) tasks.push('先修复 '+unread+' 份无法核对的标注。整份无效的 TXT 不参与类别统计。');
  if (a.conflicts) tasks.push('核对 '+a.conflicts+' 组同图冲突，统一类别和框位置后再划分数据。');
  const limit=data.inspections.filter(v=>v.atShiftLimit).length;
  if (limit) tasks.push(limit+' 对照片的平移估计达到 ±6 像素搜索边界。请先复查机位和样件朝向。');
  if (groups.length) tasks.push('将 '+groups.length+' 组完全重复的图片与对应标注归到同一侧，避免跨集泄漏。');
  if (partial) tasks.push('补选'+(!q.train.selected&&!q.val.selected?'两侧':!q.train.selected?'训练侧':'验证侧')+'的 TXT 才能核对完整类别分布。');
  if (sum(q,'missing')) tasks.push('确认 '+sum(q,'missing')+' 张未配对图片是否为背景样本，再决定是否补标。');
  if (sum(q,'orphans')) tasks.push('核对 '+sum(q,'orphans')+' 份孤立 TXT 的子目录、文件名及图片是否齐全。');
  const oneSide=q.classes.filter(c=>!c.train||!c.val).length;
  if (oneSide && !partial) tasks.push('已核实的框中，'+oneSide+' 个类别只出现在一侧。核对划分与类别表，避免漏掉验证场景。');
  if (sum(q,'tiny')+sum(q,'duplicates')) tasks.push('回看极小框和完全重复的标注行，结合原图确认是否需要修正。');
  if (sum(q,'flagged')) tasks.push('抽查 '+sum(q,'flagged')+' 张亮度或对比度异常的图，检查曝光、背景和补光。');
  if (s.pairs.length) tasks.push('逐对核对 '+s.pairs.length+' 对相似候选。相同工位拍到的不同样件也可能高度相似。');
  if (!tasks.length) tasks.push('当前规则未发现需优先处理的项目，仍建议抽查类别语义、漏标和拍摄条件。');
  return '<ol>'+tasks.map(t=>'<li>'+t+'</li>').join('')+'</ol>';
}

function distribution(q) {
  const max = q.classes[0]?.train+q.classes[0]?.val;
  const rows = q.classes.slice(0,200).map(c=>{
    const name = q.classNames?.[c.id];
    const total = c.train+c.val;
    const train = Math.round(c.train/max*160), val = Math.round(c.val/max*160);
    const bar = `<svg role="img" aria-label="训练 ${c.train}，验证 ${c.val}" viewBox="0 0 160 10"><rect width="160" height="10" fill="#edf2f2"/><rect width="${train}" height="10" fill="#087466"/><rect x="${train}" width="${val}" height="10" fill="#df823f"/></svg>`;
    return row(['ID '+c.id+(name?' · '+escape(name):''),bar,
      q.train.selected?c.train+' / '+c.trainImages:'—',q.val.selected?c.val+' / '+c.valImages:'—',
      ratio(total,sum(q,'boxes'))]);
  });
  return panel('类别分布', rows.length ?
    table(['类别','<span class="q-key">训练</span> / <span class="q-key val">验证</span>','训练','验证','占比'],rows)+tail(q.classes.length,200)+
    '<p>两侧数字为框数 / 图片数，占比按有效标注的总框数计算。重复框保留计数。</p>' :
    '<p>暂无可统计的框。仅统计可配对且整份通过格式检查的五列 YOLO 标注。</p>', q.classes.length+' 类');
}

function inventory(q) {
  const rows = [
    ['可读图片',s=>s.images],['有效 TXT / 空 TXT',s=>s.valid+' / '+s.empty],
    ['未找到 / 无效或歧义',s=>s.missing+' / '+(s.invalid+s.unreadable+s.ambiguous)],
    ['孤立 TXT',s=>s.orphans],['极小框 / 重复框',s=>s.tiny+' / '+s.duplicates],
    ['亮度或对比度异常',s=>s.flagged],['跳过图片',s=>s.skipped]
  ].map(([key,fn],i)=>row([key,...[q.train,q.val].map(s=>!s.selected&&i>=1&&i<=4?'—':fn(s))]));
  const sizes=q.resolutions.slice(0,3).map(r=>r.width+' × '+r.height+'（'+(r.train+r.val)+' 张）');
  return panel('图片与标注',table(['检查项','训练集','验证集'],rows)+
    '<p>'+(sizes.length?'常见尺寸　'+sizes.join('、'):'无可读图片')+'</p>',q.resolutions.length+' 种尺寸');
}

function issueList(issues, interactive, reveal) {
  if (!issues.length) return '';
  const counts=new Map();
  for (const {code} of issues) counts.set(code,(counts.get(code)||0)+1);
  const summary = [...counts].map(([code,n])=>kinds[code]+' '+n).join('　');
  if (!reveal) return panel('待查明细','<p>'+summary+'</p>',issues.length+' 条 · 文件信息已隐藏');
  // Bound rendering while retaining a sample of each issue type for filtering.
  const seen=new Map(), rows=[];
  for (const {split,path,code,detail} of issues) {
    if ((seen.get(code)||0)>=100) continue;
    seen.set(code,(seen.get(code)||0)+1);
    rows.push(`<tr data-kind="${escape(code)}"><td>${kinds[code]}</td><td>${groupNames[split]} / <bdi>${escape(path)}</bdi></td><td>${escape(detail)}</td></tr>`);
  }
  const select=interactive?'<select id="qFilter" aria-label="筛选待查明细"><option value="">全部 '+issues.length+' 条</option>'+
    [...counts].map(([code,n])=>'<option value="'+escape(code)+'">'+kinds[code]+' · '+n+'</option>').join('')+'</select>':issues.length+' 条';
  return panel('待查明细','<div class="q-scroll">'+table(['提示','文件','检查结果'],rows)+'</div>'+
    (rows.length<issues.length?'<p>每类最多展示前 100 条，完整明细见 JSON。</p>':''),select);
}

function checks(data,reveal) {
  const {similarity:s,inspections,annotations,groups}=data;
  const lines = inspections.slice(0,30).map((v,i)=>row([
    reveal?escape(v.train)+' → '+escape(v.val):'比对 '+(i+1),
    v.structural?'实拍':'像素',v.score.toFixed(1),v.regions+' 处']));
  let html = '<p>完全重复 '+groups.length+' 组　·　标注冲突 '+(annotations.enabled?annotations.conflicts+' 组':'未检查')+
    '　·　相似候选 '+s.pairs.length+' 对（≥ '+s.threshold+' 分）</p>';
  if (lines.length) html+=table(['已比对样本','模式','相似分','变化区域'],lines)+tail(inspections.length,30);
  if (reveal && (groups.length||s.pairs.length)) {
    const pairs = groups.slice(0,50).map((g,i)=>row(['重复 #'+(i+1),escape(g.train[0].path),escape(g.val[0].path)]));
    for (const p of s.pairs.slice(0,50)) pairs.push(row([p.score.toFixed(1)+' 分',escape(p.train[0].path),escape(p.val[0].path)]));
    html+='<details><summary>查看重复组与相似候选代表文件</summary>'+table(['结果','训练集','验证集'],pairs)+
      '<p>各列出前 50 项，每组每侧取一份代表。全部记录见 JSON。</p></details>';
  }
  if (data.source==='VisA-pcb4') {
    for (const [i,v] of inspections.slice(0,30).entries()) {
      if (!v.locations) continue;
      const {expected,covered,outside}=v.locations;
      html+='<p>比对 '+(i+1)+' · '+(expected ? expected+' 个公开标注框中，'+covered+' 个包含变化中心，框外另有 '+outside+' 处。' :
        '两张正常样本，检出 '+outside+' 处变化。')+'仅核对位置。</p>';
    }
  }
  return panel('跨集复核',html, '已比对 '+inspections.length+' 对');
}

export function qualityMarkup(data, {interactive=true,reveal=true}={}) {
  const {quality:q} = data;
  const total=sum(q,'images'), valid=sum(q,'valid'), selected=q.train.selected||q.val.selected;
  const source=data.source==='VisA-pcb4'?'VisA PCB4 · 实拍样本':data.sample?'合成示例':'本地数据';
  const date = escape(new Date(data.createdAt).toISOString().slice(0,16).replace('T',' ')+' UTC');
  const state=!data.complete?'检查不完整':selected?'检查完成':'仅检查图片';
  const cards = card('可读图片',total,'训练 '+q.train.images+'　验证 '+q.val.images)+
    card('有效标注覆盖率',selected?ratio(valid,total):'—',selected?valid+' 份有效 TXT / '+total+' 张图':'未选择标注')+
    card('检测框',selected?sum(q,'boxes'):'—',selected?q.classes.length+' 个类别　'+sum(q,'empty')+' 份空标注':'未检查')+
    card('相似候选',data.similarity.pairs.length,'跨集重复 '+data.groups.length+' 组');
  const {dark,bright,flat,lowContrast}=q.imageRules;
  return `<div class="q-meta"><strong>${source}　·　${state}</strong><span>${date}</span></div>
    <div class="paper q-cards">${cards}</div>
    <div class="q-columns">${distribution(q)}${inventory(q)}</div>
    <div class="q-columns">${panel('建议处理顺序',suggestions(data))}${checks(data,reveal)}</div>
    ${issueList(q.issues,interactive,reveal)}
    <div class="q-notes"><p>有效覆盖率按所有可读图片计算，空 TXT 有效，缺文件可能是背景样本。极小框短边小于 8 px。相似候选按验证图去重，每张保留前 3 对。</p>
    <p>白底 64 × 64 缩略图，平均亮度 ≤ ${dark} 或 ≥ ${bright} 时提示。亮度标准差 ≤ ${flat} 提示近乎一致，≤ ${lowContrast} 提示低对比度。</p>
    <p>仅检查可见外观与标注。反光、偏移均可能造成差异。温升、焊接导通与电磁干扰需要另行实测。</p></div>`;
}

// Shareable reports contain no scripts, external assets, source images or annotations.
export function qualityDocument(data, context=null) {
  const entries=context?Object.keys(fieldNames).filter(k=>context[k])
    .map(k=>row([fieldNames[k],escape(context[k])])):[];
  const notes=entries.length?panel('现场记录',table(['项目','填写内容'],entries),'由操作者提供'):'';
  const credit=data.source==='VisA-pcb4'?' · VisA / Zou 等，© Amazon.com, Inc. or its affiliates，CC BY 4.0。掩码转框，重新分组。来源 https://github.com/amazon-science/spot-diff · https://creativecommons.org/licenses/by/4.0/':'';
  const share=context?'含相对路径，分享前请检查现场记录':'已隐藏文件路径和现场记录';
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Label Lens · 数据集质量报告</title>
<style>
*{box-sizing:border-box}body{max-width:1060px;margin:auto;padding:30px;color:#153238;background:white;font:14px/1.6 system-ui,sans-serif;overflow-wrap:anywhere}
header,.q-meta,.q-heading{display:flex;align-items:center;justify-content:space-between;gap:7px;flex-wrap:wrap}header{border-bottom:3px solid #087466}header strong{font-size:22px;color:#087466}h1{font-size:22px}h2{margin:0;font-size:16px}
.q-meta{padding:12px 0}.q-cards,.q-columns{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:16px}.q-cards{grid-template-columns:repeat(4,1fr);background:#f1f8f5}.paper{padding:16px;border:1px solid #ccdcd9;border-radius:9px;margin-bottom:14px}
.q-cards strong{display:block;color:#087466;font-size:26px}small,.q-heading span,p,.q-meta span,footer{color:#4c686d;font-size:13px}p{margin:6px 0}.q-key{color:#087466}.q-key.val{color:#a5460d}
table{border-collapse:collapse;width:100%;margin-top:9px;table-layout:fixed;font-size:13px}th,td{text-align:left;padding:6px 3px;border-bottom:1px solid #e0e9e7}th{color:#4c686d}svg{width:90%}li{margin:5px 0}ol{padding-left:20px}footer{margin-top:12px;border-top:1px solid #ddd;padding-top:7px}summary{cursor:pointer;color:#087466}
@media(max-width:730px){body{padding:12px}.q-columns{display:block}.q-cards{grid-template-columns:repeat(2,1fr)}}
@page{size:A4;margin:12mm}@media print{body{padding:0;font-size:10pt}small,.q-heading span,p,.q-meta span,footer,table{font-size:8pt}.paper{padding:8px;margin-bottom:8px}.q-columns{display:grid;gap:9px}.q-cards{grid-template-columns:repeat(4,1fr)}.q-cards strong{font-size:16pt}th,td{padding:3px}.q-heading,h2,thead{break-after:avoid}tr,.q-cards,.q-panel{break-inside:avoid}summary{display:none}svg{print-color-adjust:exact}}
</style></head><body><header><strong>Label Lens</strong><h1>数据集质量报告</h1></header>
${qualityMarkup(data,{interactive:false,reveal:!!context})}${notes}
<footer>${share} · 浏览器本地生成${credit}</footer></body></html>`;
}
