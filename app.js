import {audit, cleaned, included, reviewCounts, reviewChoices, parseBox} from './core.js';
import {fixture, names, labels} from './sample.js';
import {compare} from './diff.js';
import {scanSplits} from './split.js';
import {describeImage, findSimilar} from './similarity.js';
import {analyzeLabels} from './conflicts.js';
import {boardSamples, boardClasses, checkLocations} from './visa.js';
import {measureImage, imageRules} from './image-quality.js';
import {summarizeQuality} from './quality.js';
import {qualityMarkup, qualityDocument} from './quality-report.js';
import {compareBoxes, reviewPair, exportAudit} from './split-review.js';
import {mountSplits} from './split-view.js';

const el=id=>document.getElementById(id);
const canvas=el('overview'), g=canvas.getContext('2d');
const set=(id,txt)=>{el(id).textContent=txt};
const colors={ok:'#64efc2',warn:'#ff995b'};
let isDiff=false, current, result, selected, all=false, overlay=true, reference=false;
const modes = {};
function example(){
  return {base:fixture(),sample:isDiff?fixture(true):null,raw:labels,names,filename:'control-board  ·  合成示例',value:isDiff?42:85};
}
const readPixels=c=>c.getContext('2d').getImageData(0,0,c.width,c.height);
function calculate(input) {
  return isDiff ? compare(readPixels(input.base),readPixels(input.sample),{threshold:input.value,minArea:120,structural:!!input.structural}) :
    audit(input.raw, input.names.split(/[,，]/).map(s=>s.trim()), input.value/100, input.decisions);
}
function load(input) {
  const r=calculate(input);
  result=r;current=input;modes[isDiff]=input;
  selected=isDiff?(r.boxes.length?1:null):(r.rows.find(pending)?.line??r.issues[0]?.line??null);
  overlay=true;reference=false;all=false;
  set('alert','');set('name',input.filename);
  set('size',input.base.width+' × '+input.base.height+' px');
  el('diffRobust').checked=!!input.structural;
  if(isDiff)set('note',(input.structural?'实拍模式 · 按局部色彩变化复核，可能漏掉细小变化':'逐像素比对 · 最少 120 个变化像素')+
    (input.visa?' · VisA，Zou 等，CC BY 4.0，已叠加检测框':'')+' · 仅为可见外观提示');
  if(isDiff && Math.max(Math.abs(result.dx),Math.abs(result.dy))===6)
    set('alert','平移估计已到 ±6 像素搜索边界。请先核实机位和样件朝向，避免把错位当作器件变化。');
  Object.assign(el('range'),{min:isDiff?5:10,max:isDiff?200:100,value:input.value});
  update();
}
let splitView, openingPair=0;
async function inspectFiles(left,right,structural,visa,isCurrent) {
  const ticket=++openingPair;
  const [base,sample]=await Promise.all([image(left),image(right)]);
  if(ticket!==openingPair||!isCurrent())return;
  modes.true={base,sample,structural,visa,value:42,raw:'',names:'',filename:left.name+'  /  '+right.name};
  mode('diff');
}
async function inspectLabel(file,label,isCurrent) {
  const ticket=++openingPair;
  const [base,raw]=await Promise.all([image(file),label.text()]);
  if(ticket!==openingPair||!isCurrent()) return;
  modes.false={base,raw,names:boardClasses.join(','),filename:file.name+' · VisA 公开标注',value:85,visa:true};
  mode('labels');
}
function mode(id) {
  openingPair++;
  for(const key of ['labels','diff','splits','quality'])el(key).setAttribute('aria-pressed',id===key);
  const quality=id==='quality',split=id==='splits'||quality;
  el('singleView').hidden=split;
  el('splitView').hidden=!split;
  el('diffOption').hidden=id!=='diff';
  el('saveHTML').hidden=!quality;
  el('open').classList.toggle('primary',!quality);
  set('alert','');
  if(split){
    set('headline',quality?'数据集质量报告':'训练集与验证集查重');
    set('intro',quality?'检查全部图片与匹配标注，按优先级列出复核建议。':'比对重复图的标注，筛查相似画面。点击「精细比对」可放大查看局部变化。');
    set('open',quality?'下载 JSON':'导出查重报告');
    set('note','原件只读 · JSON 含文件名与相对路径 · 结果供人工复核');
    splitView??=mountSplits({scanSplits, fixture, download, parseBox, analyzeLabels, compare, inspectFiles, inspectLabel,
      boardSamples, boardClasses, checkLocations, measureImage, imageRules, summarizeQuality, qualityMarkup, qualityDocument,
      describeImage, findSimilar, compareBoxes, reviewPair, exportAudit});
    splitView.setQuality(quality);
    el('open').disabled=!splitView.canExport();
    return;
  }
  el('open').disabled=false;
  const diff=id==='diff';
  isDiff=diff;
  set('headline',diff?'参考图比对':'检测框标注复核');
  set('intro',diff?'对齐两张同尺寸图片，定位装配变化。点击差异区域，切换参考图复核。':'并排核对重叠框，决定哪些标注进入训练集。越界与类别错误请编辑原文。');
  set('open',diff?'导入两张图':'导入或编辑标注');
  set('threshold',diff?'颜色差异阈值':'同类框重叠阈值  ·  IoU');
  set('save',diff?'保存对比图':'导出标注');
  set('note',diff?'固定视角 · 平移补偿 ±6 px · 保留至少 120 像素的连通区域 · 结果需人工确认':'YOLO 五列格式 · 待复核行不会导出。修改阈值、导入新数据或更改原文会清空复核决定。');
  load(modes[diff]??example());
}
function metric(label,num) {
  const d=document.createElement('div'),b=document.createElement('strong');
  b.textContent=num;d.append(label,b);return d;
}
function entry(index,info,desc,good) {
  const btn=document.createElement('button'),tag=document.createElement('span');
  btn.className=good?'entry good':'entry';
  btn.dataset.index=index;
  btn.setAttribute('aria-pressed',index===selected);
  tag.textContent=(isDiff?'#':'L')+String(index).padStart(2,'0');
  const detail=document.createElement('small');detail.textContent=desc;
  btn.append(tag,info,detail);
  btn.onclick=()=>selectEntry(index);
  return btn;
}
const pending=r=>r.issues.length&&!r.decision;
const lineTag=n=>'L'+String(n).padStart(2,'0');
function revealSelection(){
  const panel=el('entries'), btn=panel.querySelector('[aria-pressed=true]');
  if(!btn)return;
  const top=btn.getBoundingClientRect().top-panel.getBoundingClientRect().top;
  if(top<0||top+btn.offsetHeight>panel.clientHeight)panel.scrollTop+=top;
}
function selectEntry(index){
  selected=index;reference=false;overlay=true;
  const panel=el('entries');
  panel.querySelector('[aria-pressed=true]')?.setAttribute('aria-pressed','false');
  panel.querySelector(`[data-index="${index}"]`)?.setAttribute('aria-pressed','true');
  revealSelection();draw();
}
function nextPending(){
  return result.rows.find(r=>r.line>selected&&pending(r))??result.rows.find(pending);
}
el('next').onclick=()=>{
  const next=nextPending();
  if(next)selectEntry(next.line);
};
const types={duplicate:'疑似重复',bounds:'超出边界',class:'未知类别',number:'坐标无效',format:'格式错误',size:'尺寸无效'};
function list() {
  const panel=el('entries');
  const items=isDiff?result.boxes.map((b,i)=>entry(i+1,(current.structural?'估计变化面积':'变化区域')+'  ·  '+b.area+' px²',
    '左上角 ('+b.x+', '+b.y+')　尺寸 '+b.w+' × '+b.h,false)):
    result.rows.filter(r=>all||r.issues.length).map(r=>entry(r.line,
      r.decision==='keep'?'人工保留':r.decision==='exclude'?'已排除重复框':
        r.issues.length?r.issues.map(i=>types[i.code]).join(' / '):'通过检查',
      r.issues.map(i=>i.message).join('，')||r.raw,included(r)));
  panel.replaceChildren(...items);
  if(!items.length){
    const p=document.createElement('p');
    p.textContent=isDiff?'当前阈值下没有可见差异。':(result.rows.length?'未发现异常标注。':'没有标注行，请导入或粘贴五列文本。');
    panel.append(p);
  }
  panel.scrollTop=0;
  revealSelection();
  set('queue',isDiff?'差异区域':all?'全部标注':'复核记录');
}
function update(){
  set('value',isDiff?current.value:(current.value/100).toFixed(2));
  el('summary').hidden=isDiff;
  el('next').hidden=isDiff;
  if(isDiff){
    el('metrics').replaceChildren(metric('水平偏移',result.dx),metric('垂直偏移',result.dy),metric('变化区域',result.boxes.length));
  }else{
    const counts=reviewCounts(result);
    el('metrics').replaceChildren(metric('标注行数',counts.total),metric('将导出',counts.exported),metric('待复核',counts.pending));
    el('save').disabled=!counts.exported;
    el('next').disabled=!counts.pending;
    set('summary',`人工保留 ${counts.kept} 行　·　排除重复 ${counts.excluded} 行　·　待查 ${counts.pending} 行`);
  }
  if(isDiff)el('save').disabled=false;
  list();draw();
}
function drawCrop(id,row,other,color){
  const c=el(id),ctx=c.getContext('2d'),src=current.base;
  const w=src.width,h=src.height;
  // Both panels share one viewport. Even a one-pixel displacement stays visible.
  const midX=(row.x+other.x)*w/2,midY=(row.y+other.y)*h/2;
  const spanX=(Math.abs(row.x-other.x)+Math.max(row.w,other.w))*w;
  const spanY=(Math.abs(row.y-other.y)+Math.max(row.h,other.h))*h;
  const zoom=.8*Math.min(c.width/Math.max(1,spanX),c.height/Math.max(1,spanY));
  const x=c.width/2-midX*zoom,y=c.height/2-midY*zoom;
  ctx.fillStyle='#102629';ctx.fillRect(0,0,c.width,c.height);
  ctx.imageSmoothingEnabled=zoom<3;
  ctx.drawImage(src,x,y,w*zoom,h*zoom);
  if(overlay){
    ctx.strokeStyle=color;ctx.lineWidth=4;
    ctx.strokeRect(x+(row.x-row.w/2)*w*zoom,y+(row.y-row.h/2)*h*zoom,row.w*w*zoom,row.h*h*zoom);
  }
}
function selectedDuplicate(){
  if(isDiff)return;
  return result.rows.find(r=>r.line===selected&&r.issues[0]?.code==='duplicate');
}
function reviewPanel(){
  if(isDiff){
    const box=result.boxes[selected-1];
    el('review').hidden=!box;
    if(!box)return;
    for(const [id,src,offsetX,offsetY] of [['peer',current.base,result.dx,result.dy],['match',current.sample,0,0]]){
      const c=el(id), ctx=c.getContext('2d');
      const zoom=Math.min(c.width/(box.w+54),c.height/(box.h+54));
      ctx.fillStyle='#102629';ctx.fillRect(0,0,c.width,c.height);
      ctx.drawImage(src,c.width/2-(box.x+box.w/2-offsetX)*zoom,c.height/2-(box.y+box.h/2-offsetY)*zoom,src.width*zoom,src.height*zoom);
    }
    set('peerTag','参考图');set('matchTag','待测图');
    set('pairName','区域 #'+selected+' · '+box.w+' × '+box.h+' px');
    set('hint','同一位置、同一比例。先排查反光与偏移，再核实器件外观。');
    el('review').querySelector('.actions').hidden=true;
    el('undo').hidden=true;
    return;
  }
  el('review').querySelector('.actions').hidden=false;
  const row=selectedDuplicate();
  el('review').hidden=!row;
  if(!row)return;
  const {peerLine,iou}=row.issues[0],peer=result.rows.find(r=>r.line===peerLine);
  drawCrop('peer',peer,row,colors.ok);
  drawCrop('match',row,peer,colors.warn);
  set('peerTag',lineTag(peerLine));set('matchTag',lineTag(row.line));
  set('pairName',`重叠对照 · IoU ${iou.toFixed(3)}`);
  set('exclude',`仅留 ${lineTag(peerLine)}`);
  el('undo').hidden=!row.decision;
  el('keep').setAttribute('aria-pressed',row.decision==='keep');
  el('exclude').setAttribute('aria-pressed',row.decision==='exclude');
  set('hint',row.decision==='keep'?'已保留两个框，后续标注已重新检查。':
    row.decision==='exclude'?`已排除 ${lineTag(row.line)}，原文件不变。`:
    '同一目标只留一个框。两个目标相互遮挡时可都保留。');
}
function decide(action){
  const row=selectedDuplicate();
  if(!row)return;
  const choices=reviewChoices(result);
  if(action)choices.set(row.line,{peerLine:row.issues[0].peerLine,action});
  else choices.delete(row.line);
  result=calculate({...current,decisions:choices});
  current.decisions=reviewChoices(result);
  update();
}
el('keep').onclick=()=>decide('keep');
el('exclude').onclick=()=>decide('exclude');
el('undo').onclick=()=>decide(null);
function draw() {
  const src=isDiff&&!reference?current.sample:current.base;
  const w=src.width,h=src.height;
  canvas.width=w;canvas.height=h;g.drawImage(src,0,0);
  set('all',isDiff?(reference?'查看待测图':'查看参考图'):(all?'仅看问题':'查看全部'));
  set('overlay',overlay?'隐藏标记':'显示标记');
  el('legend').innerHTML=isDiff?'<b><i></i>'+(reference?'参考图':'待测图')+'</b><b><i class="warn"></i>变化区域</b>':
    '<b><i></i>将导出</b><b><i class="warn"></i>不导出</b>';
  reviewPanel();
  if(!overlay)return;
  const scale=Math.max(.4,Math.min(w/1000,h/600));
  function mark(x,y,bw,bh,idx,bad) {
    const active=selected===idx;
    const a=Math.max(0,x),b=Math.max(0,y),right=Math.min(w,x+bw),bottom=Math.min(h,y+bh);
    if(!(right>a&&bottom>b))return;
    const color=bad?colors.warn:colors.ok;
    g.strokeStyle=color;g.lineWidth=(active?4:2)*scale;
    if(active){g.fillStyle=color+'35';g.fillRect(a,b,right-a,bottom-b)}
    g.setLineDash(bad&&!active?[8*scale,4*scale]:[]);
    g.strokeRect(a,b,right-a,bottom-b);g.setLineDash([]);
    const txt=(isDiff?'#':'L')+String(idx).padStart(2,'0');
    g.font='bold '+Math.round(17*scale)+'px monospace';
    const tw=g.measureText(txt).width+14*scale;
    const tx=Math.max(0,Math.min(w-tw,a)),ty=Math.max(0,b-25*scale);
    g.fillStyle=color;g.fillRect(tx,ty,tw,25*scale);g.fillStyle='#0b282a';
    g.fillText(txt,tx+7*scale,ty+18*scale);
  }
  if(isDiff){
    result.boxes.forEach((b,i)=>mark(b.x-4-(reference?result.dx:0),b.y-4-(reference?result.dy:0),b.w+8,b.h+8,i+1,true));
  }else{
    const ordered=[...result.rows].sort((a,b)=>Number(a.line===selected)-Number(b.line===selected));
    for(const r of ordered){
      if([r.x,r.y,r.w,r.h].some(v=>v===null)||r.w<=0||r.h<=0) continue;
      mark((r.x-r.w/2)*w,(r.y-r.h/2)*h,r.w*w,r.h*h,r.line,!included(r));
    }
  }
}
async function image(file) {
  if(!file||!['image/png','image/jpeg','image/webp'].includes(file.type)||file.size>12*1024*1024)
    throw Error('请选择不超过 12 MB 的 PNG、JPEG 或 WebP 图片。');
  const src=await createImageBitmap(file);
  try{
    if(src.width*src.height>2000000||Math.max(src.width,src.height)>4096)
      throw Error('图片最多 200 万像素，长边不超过 4096 像素。');
    const c=document.createElement('canvas');c.width=src.width;c.height=src.height;
    c.getContext('2d').drawImage(src,0,0);return c;
  }finally{src.close()}
}
el('open').onclick=()=>{
  if(!el('splitView').hidden)return splitView.exportReport();
  el('form').reset();set('error','');el('run').disabled=false;
  el('yolo').hidden=isDiff;el('pair').hidden=!isDiff;
  el('classes').disabled=isDiff;el('classes').value=current.names;
  el('image').required=isDiff;el('second').required=isDiff;
  el('raw').value=current.raw;
  set('dialogTitle',isDiff?'导入同尺寸图片':'导入或修改标注');
  set('instructions',isDiff?'固定视角，图片不超过 200 万像素。仅校正少量平移和整体亮度。':'保留当前图可直接编辑标注。换图时请同时加载对应的 TXT 和类别表。');
  set('imageLabel',isDiff?'参考图':'图片（可选，最多 200 万像素）');
  el('files').showModal();
  if(!isDiff&&selected){
    const lines=current.raw.split(/\r\n?|\n/), start=lines.slice(0,selected-1).reduce((a,s)=>a+s.length+1,0);
    el('raw').focus();el('raw').setSelectionRange(start,start+lines[selected-1].length);
  }
};
el('cancel').onclick=()=>el('files').close();
el('file').onchange=async()=>{
  const f=el('file').files[0];if(!f)return;
  el('run').disabled=true;set('error','');
  try{
    if(f.size>8000000)throw Error('标注文件过大');
    const text=await f.text();if(el('file').files[0]===f)el('raw').value=text;
  }catch{set('error','无法读取标注，请检查文件大小或手动粘贴文本。')}
  finally{el('run').disabled=false}
};
el('form').onsubmit=async e=>{
  e.preventDefault();el('run').disabled=true;
  try{
    const f=el('image').files[0],s=el('second').files[0];
    const input={...current,names:el('classes').value,raw:el('raw').value};
    if(f||el('file').files.length||input.raw!==current.raw||input.names!==current.names)delete input.decisions;
    if(f){
      if(!isDiff&&input.raw===current.raw&&!el('file').files.length)throw Error('更换图片时，请选择对应标注文件或修改原始标注。');
      input.base=await image(f);input.filename=f.name;
    }
    if(isDiff){input.sample=await image(s);input.filename=f.name+'  /  '+s.name;input.visa=false}
    if(!el('files').open)return;
    load(input);el('files').close();
  }catch(err){set('error',err.message)}
  finally{el('run').disabled=false}
};
function download(data,filename) {
  const a=document.createElement('a');
  a.href=typeof data==='string'?data:URL.createObjectURL(data);
  a.download=filename;
  document.body.append(a);
  a.click();
  a.remove();
  if(typeof data!=='string')setTimeout(()=>URL.revokeObjectURL(a.href),3000);
}
el('save').onclick=()=>{
  // Trigger the download inside the user's click, even for consecutive exports.
  if(isDiff)download(canvas.toDataURL('image/png'),'comparison.png');
  else download(new Blob([cleaned(result)],{type:'text/plain'}),'reviewed.txt');
};
el('report').onclick=()=>{
  const report={mode:isDiff?'compare':'yolo',image:current.filename,
    width:current.base.width,height:current.base.height,
    ...(isDiff?{threshold:current.value,minArea:120,maxShift:6,structural:!!current.structural}:{iou:current.value/100,
      classes:current.names.split(/[,，]/).map(s=>s.trim()),review:reviewCounts(result),
      exportedLines:result.rows.filter(included).map(row=>row.line)}),...result};
  download(new Blob([JSON.stringify(report,null,2)],{type:'application/json'}),'report.json');
};
for(const id of ['labels','diff','splits','quality'])el(id).onclick=()=>mode(id);
el('seeQuality').onclick=()=>mode('quality');
el('diffRobust').onchange=()=>load({...current,structural:el('diffRobust').checked});
el('demo').onclick=()=>el('splitView').hidden?load(example()):splitView.demo();
el('overlay').onclick=()=>{overlay=!overlay;draw()};
el('all').onclick=()=>{
  if(isDiff){reference=!reference;draw()}
  else{all=!all;if(!all)selected=result.issues[0]?.line??null;update()}
};
el('range').oninput=()=>set('value',isDiff?el('range').value:(el('range').value/100).toFixed(2));
el('range').onchange=()=>{
  try{load({...current,value:Number(el('range').value),decisions:undefined})}
  catch(err){set('alert',err.message);el('range').value=current.value;update()}
};
mode(['#labels','#quality','#diff'].includes(location.hash)?location.hash.slice(1):'splits');
