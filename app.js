import {audit, cleaned, included, reviewCounts, reviewChoices, parseBox} from './core.js';
import {fixture, names, labels} from './sample.js';
import {compare} from './diff.js';
import {inspectBoards, calibrationProfile, prepareTemplate} from './camera.js';
import {buildTemplate} from './template.js';
import {detectChanges} from './inspection.js';
import {regionFeatures, fitRanker, scoreRegion, validateRanker} from './learning.js';
import {reviewModels} from './review-models.js';
import {registerPair} from './registration.js';
import {compensateLight} from './lighting.js';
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
let isDiff=false, current, result, view, selected, all=false, overlay=true, reference=false;
const modes = {};
function example(){
  return {base:fixture(),sample:isDiff?fixture(true):null,raw:labels,names,filename:'control-board  ·  合成示例',value:isDiff?42:85};
}
const readPixels=c=>c.getContext('2d').getImageData(0,0,c.width,c.height);
const inspecting=input=>!!(input.multiscale||input.adaptive||input.useTemplate);
const structural=input=>inspecting(input)||!!input.structural;
const cameraFor=input=>input.applyCamera?input.profile:null;
const referenceName=()=>result.correction?.inspection?.applied&&current.useTemplate?'良品模板':'参考图';
// Restrict single-photo replacement to pictures outside the good-board pool.
// The template is the weak key so removal releases its in-memory digests.
const goodDigests=new WeakMap();
async function digestPixels(frame) {
  const digest=await globalThis.crypto.subtle.digest('SHA-256',frame.data);
  return new Uint8Array(digest).join(',');
}
function calculate(input) {
  if (!isDiff) {
    view=null;
    return audit(input.raw, input.names.split(/[,，]/).map(s=>s.trim()), input.value/100, input.decisions);
  }
  const left=readPixels(input.base),right=readPixels(input.sample);
  const pair=inspectBoards(left,right,{threshold:input.value,minArea:120,structural:structural(input),
    profile:cameraFor(input),registration:inspecting(input)||!!input.registration,lighting:input.lighting,
    multiscale:!!input.multiscale,adaptive:!!input.adaptive,template:input.useTemplate?input.template:null},
    {compare,registerPair,compensateLight,detectChanges});
  function render({data,width,height}) {
    const c=document.createElement('canvas');
    c.width=width;c.height=height;
    c.getContext('2d').putImageData(new ImageData(data,width,height),0,0);
    return c;
  }
  // All overlays and crops must use the same grid as the comparison.
  view={base:pair.reference===left?input.base:render(pair.reference),
    sample:pair.sample===right?input.sample:render(pair.sample),
    learning:prepareLearning(input,pair,left,right)};
  return pair.result;
}

// Session state contains one numeric feature vector per reviewed region.
// Scores reorder a derived index only. Detection results never acquire labels,
// image fingerprints, learned parameters, or automatically discarded boxes.
const feedback=new Map(),customModels=new Map();
const feedbackButtons={missing:'markMissing',other:'markOther',background:'markFalse'};
const task=()=>el('rankTask').value;
const activeModel=()=>customModels.get(task())?.model??reviewModels[task()];
function prepareLearning(input,pair,left,right) {
  const c=pair.result.correction;
  if (!input.multiscale||!input.adaptive||!input.useTemplate||input.lighting||
      !c?.registration?.accepted||!c.inspection?.applied||!c.inspection.template)return null;
  const learning={features:pair.result.boxes.map(b=>regionFeatures(pair.reference,pair.sample,b))};
  // Hash original decoded pixels, not filenames or resampled previews. An
  // unchanged pair and rectangle should get one vote even after re-import.
  if (learning.features.length&&globalThis.crypto?.subtle?.digest) {
    Promise.all([digestPixels(left),digestPixels(right)]).then(([a,b])=>{
      if(view?.learning!==learning)return;
      learning.pair=[left.width,left.height,a,b].join('/');
      showLearner();
    }).catch(()=>{
      if(view?.learning===learning)rankMessage('图片去重失败，本次无法记录反馈。',true);
    });
  }
  return learning;
}
function feedbackKey() {
  const pair=view?.learning?.pair,box=result.boxes?.[selected-1];
  return pair&&box?[pair,box.x,box.y,box.w,box.h].join('/'):null;
}
function rankMessage(text,warn=false) {
  set('rankMessage',text);
  el('rankMessage').classList.toggle('caution',warn);
}
function showLearner() {
  if(!isDiff)return;
  const learning=view.learning,custom=customModels.get(task()),model=activeModel();
  const key=feedbackKey(),label=feedback.get(key)?.label;
  const missingOnly=task()==='missing';
  el('rankOpt').hidden=!learning;
  el('feedbackControls').hidden=!learning||!selected;
  set('rankSummary',(custom?.source??'预设')+' · '+el('rankTask').selectedOptions[0].textContent+
    (learning?.order?' · 排序中':''));
  set('rankGuide',learning?(custom?'分数只决定复核顺序，所有候选均保留。':
    '分数仅用于排序。新板型测试未优于按面积排序，建议先核对现场样本。'):
    '请启用多尺度、局部阈值和良品模板，关闭光照补偿。配准成功后可排序和标记。');
  if(learning&&selected) {
    set('feedbackSelection','#'+String(selected).padStart(2,'0')+'　'+
      (label?'已标记为'+el(feedbackButtons[label]).textContent:key?'请核实后标记':
        globalThis.crypto?.subtle?'正在核对图像…':'当前环境不支持图片去重，无法记录反馈。'));
    for (const [kind,id] of Object.entries(feedbackButtons)) {
      el(id).disabled=!key;
      el(id).setAttribute('aria-pressed',label===kind);
    }
    el('undoFeedback').disabled=!label;
  }
  let positive=0;
  for(const row of feedback.values())
    if(missingOnly?row.label==='missing':row.label!=='background')positive++;
  const negative=feedback.size-positive;
  set('feedbackCounts','本次反馈　正例 '+positive+'　负例 '+negative);
  set('trainGuide',(missingOnly?'仅缺件为正例':'缺件和其他异常为正例')+'，各需至少 3 个正例和负例。');
  el('trainRanker').disabled=positive<3||negative<3;
  el('saveRanker').disabled=!custom;
  el('clearFeedback').disabled=!feedback.size;
  el('restoreRankers').disabled=!customModels.size;
  el('rankTask').title='当前模型 · 正例 '+model.positive+' · 负例 '+model.negative;
}
function orderCandidates() {
  const learning=view.learning;
  if(!learning)el('rankEnabled').checked=false;
  else if(el('rankEnabled').checked) {
    const model=activeModel();
    const scores=learning.features.map(row=>scoreRegion(model,row));
    learning.scores=scores;
    learning.order=Array.from(scores.keys()).sort((a,b)=>scores[b]-scores[a]||a-b);
  } else {
    learning.scores=learning.order=null;
  }
  selected=result.boxes.length?(learning?.order?.[0]??0)+1:null;
  showLearner();
}
function rerank() {
  orderCandidates();
  reference=false;
  list();draw();
}
function markFeedback(label) {
  const key=feedbackKey();
  if (!key)return;
  if (!label) feedback.delete(key);
  else {
    if (!feedback.has(key)&&feedback.size>=50000)return rankMessage('本次已有 50,000 条反馈。',true);
    feedback.set(key,{label,features:view.learning.features[selected-1]});
  }
  rankMessage('');
  showLearner();
}
for(const [kind,id] of Object.entries(feedbackButtons))el(id).onclick=()=>markFeedback(kind);
el('undoFeedback').onclick=()=>markFeedback(null);
el('rankEnabled').onchange=el('rankTask').onchange=()=>{rankMessage('');rerank();};
el('trainRanker').onclick=()=>{
  try {
    const model=validateRanker(fitRanker([...feedback.values()],task()));
    customModels.set(task(),{model,source:'本机训练'});
    rerank();
    rankMessage('已训练当前任务。请在未参与训练的其他照片上验证排序。');
  } catch(err) {rankMessage(err.message,true);}
};
el('clearFeedback').onclick=()=>{
  feedback.clear();
  showLearner();
  rankMessage('本次反馈已清空，当前模型保持不变。');
};
el('restoreRankers').onclick=()=>{
  customModels.clear();
  el('rankEnabled').checked=false;
  rerank();
  rankMessage('已恢复两项预设，保留本次反馈。');
};
el('saveRanker').onclick=()=>{
  if(customModels.has(task()))
    download(new Blob([JSON.stringify(activeModel(),null,2)],{type:'application/json'}),'ranker-'+task()+'.json');
};
el('loadRanker').onclick=()=>el('rankFile').click();
el('rankFile').onchange=async()=>{
  const field=el('rankFile'),file=field.files[0],target=current,ticket=openingPair;
  field.value='';
  if (!file)return;
  el('loadRanker').disabled=true;
  try {
    if (file.size>32768)throw Error('模型 JSON 不能超过 32 KiB。');
    const raw=await file.text();
    if(target!==current||ticket!==openingPair)return;
    const model=validateRanker(JSON.parse(raw));
    customModels.set(model.task,{model,source:'导入模型'});
    el('rankTask').value=model.task;
    rerank();
    rankMessage('模型已导入，请在自己的样本上核对排序。');
  } catch(err) {
    if(target===current&&ticket===openingPair)
      rankMessage((err instanceof SyntaxError?'无法解析模型 JSON。':err.message)+' 现有模型保留。',true);
  } finally {el('loadRanker').disabled=false;}
};
function templateStatus(message,caution=false) {
  set('templateStatus',message);
  el('templateStatus').classList.toggle('caution',caution);
}
function showCorrection() {
  const {profile,registration,lighting,applyCamera,template}=current, c=result.correction;
  const active=inspecting(current);
  // These are dependencies, not permanent changes to the user's settings.
  el('diffRobust').checked=structural(current);
  el('alignPair').checked=active||!!registration;
  el('diffRobust').disabled=el('alignPair').disabled=active;
  el('multiscale').checked=!!current.multiscale;
  el('adaptive').checked=!!current.adaptive;
  set('threshold',current.adaptive||current.multiscale?'基础差异阈值':'颜色差异阈值');
  el('templateControls').hidden=!template;
  el('useTemplate').checked=!!current.useTemplate;
  set('loadTemplate',template?'更换良品':'添加良品');
  if (template) {
    const {used,supplied,rejected}=template.stats;
    const skipped=rejected.map(item=>'第 '+item.index+' 张'+item.reason);
    const reuse=goodDigests.has(template);
    el('changeSample').disabled=!reuse;
    templateStatus('含参考图，共采用 '+used+' / '+supplied+' 张'+
      (skipped.length?'。已跳过额外照片中的'+skipped.join('、'):'')+
      (reuse?'':'。当前环境无法核对重复图，请用支持 Web Crypto 的离线浏览器更换待测图。'),
      !!skipped.length||!reuse);
  } else templateStatus('另选 2–8 张良品，与当前参考图共同建模。');
  el('adjustLight').checked=!!lighting;
  el('cameraControls').hidden=!profile;
  el('applyCamera').checked=!!applyCamera;
  el('resetCorrection').disabled=!c&&!active;
  set('cameraInfo',profile?profile.width+' × '+profile.height+' px · '+profile.views+' 张 · RMS '+profile.rms.toFixed(3)+' px\n仅用于当前图对，请核对相机与镜头。':'');
  const panel=el('correctionStatus');
  if (!c) {
    panel.textContent='基础比对 · 平移 ±6 px 与整体亮度修正。校正选项仅影响当前精细比对。';
    return;
  }
  const header=document.createElement('strong');
  header.textContent='候选区域　原 '+c.baselineRegions+' 处 → 当前 '+result.boxes.length+' 处';
  const pose=c.registration,light=c.lighting,inspection=c.inspection,lines=[];
  if (c.camera) lines.push('已去畸变 · 报告使用校正后的待测图坐标');
  if (pose) lines.push(pose.accepted?'已配准 · 旋转 '+pose.angleDeg.toFixed(2)+'°':
    '配准回退 · '+pose.reason+'，沿用基础平移');
  if (light) lines.push(light.applied?'光照已补偿 · 灰度残差 '+light.before.toFixed(1)+' → '+light.after.toFixed(1):
    '光照未调整 · 证据不足或改善有限');
  if (inspection?.applied) {
    const terms=[];
    if (inspection.multiscale) terms.push('尺度 '+inspection.scales.join(' / ')+' px');
    if (inspection.adaptive) {
      const values=inspection.thresholdRanges?.flat();
      terms.push(values?.length?'局部阈值 '+Math.min(...values)+'–'+Math.max(...values):'局部阈值');
    }
    else if (inspection.multiscale) terms.push('固定阈值 '+inspection.baseCutoff);
    if (inspection.template) terms.push('良品模板');
    lines.push(terms.join(' · '));
  }
  if (c.validFraction!=null) lines.push('共同比对区域 '+(100*c.validFraction).toFixed(1)+'% · 请复核边缘');
  panel.replaceChildren(header,lines.join('\n'));
  if (inspection&&!inspection.applied) {
    const warning=document.createElement('strong');
    warning.className='caution';
    warning.textContent='检测选项未生效 · '+(inspection.reason||'请检查机位和参考图');
    panel.append(warning);
  }
  if (c.baselineRegions && !result.boxes.length) {
    const warning=document.createElement('strong');
    warning.className='caution';
    warning.textContent='校正后候选全部消失，请恢复原比对，核查有无漏检。';
    panel.append(warning);
  }
}
function adjust(options) {
  const next={...current,...options};
  const invalidate=current.template&&cameraFor(next)!==cameraFor(current);
  if (invalidate) {delete next.template;delete next.useTemplate;}
  try {
    load(next);
    if (invalidate) templateStatus('去畸变设置已更改，请重新添加良品建模。',true);
  }
  catch (err) { showCorrection(); set('alert',err.message); }
}
function load(input) {
  const r=calculate(input);
  result=r;current=input;modes[isDiff]=input;
  if(isDiff){rankMessage('');orderCandidates();}
  else selected=r.rows.find(pending)?.line??r.issues[0]?.line??null;
  overlay=true;reference=false;all=false;
  set('alert','');set('name',input.filename);
  set('size',input.base.width+' × '+input.base.height+' px');
  if(isDiff)showCorrection();
  if(isDiff)set('note',(structural(input)?'实拍模式 · 按局部色彩变化复核，可能漏掉细小变化':'逐像素比对 · 最少 120 个变化像素')+
    (r.correction?.inspection?.applied?' · 最小变化面积 '+r.correction.inspection.minArea+' px²':'')+
    (input.visa?' · VisA，Zou 等，CC BY 4.0，已叠加检测框':
      input.referenceVisa?' · 参考图来自 VisA，Zou 等，CC BY 4.0，已叠加检测框':'')+' · 仅为可见外观提示');
  const matrix=r.correction?.matrix;
  if(isDiff && !r.correction?.registration?.accepted && Math.max(Math.abs(matrix?.[2]??r.dx),Math.abs(matrix?.[5]??r.dy))===6)
    set('alert','平移估计已到 ±6 像素搜索边界。请先核实机位和样件朝向，避免把错位当作器件变化。');
  Object.assign(el('range'),{min:isDiff?5:10,max:isDiff?200:100,value:input.value});
  update();
}
let splitView, openingPair=0;
async function inspectFiles(left,right,structural,visa,isCurrent) {
  const ticket=++openingPair;
  const [base,sample]=await Promise.all([image(left),image(right)]);
  if(ticket!==openingPair||!isCurrent())return;
  modes.true={base,sample,structural,visa,value:42,raw:'',names:'',anchorName:left.name,filename:left.name+'  /  '+right.name};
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
  el('learningPanel').hidden=id!=='diff';
  el('jumpDetection').hidden=id!=='diff';
  el('saveHTML').hidden=!quality;
  el('open').classList.toggle('primary',!quality);
  set('alert','');
  if(split){
    set('headline',quality?'数据集质量报告':'训练集与验证集查重');
    set('intro',quality?'检查全部图片与匹配标注，按优先级列出复核建议。':'比对重复图的标注，筛查相似画面。点「精细比对」可校正机位、添加良品模板和试用多尺度检测。');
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
  set('intro',diff?'点选候选区域，放大核对两张照片。候选减少时也要检查有无遗漏。':'并排核对重叠框，决定哪些标注进入训练集。越界与类别错误请编辑原文。');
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
  if(isDiff)showLearner();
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
  const learning=view?.learning;
  const items=isDiff?result.boxes.map((_,position)=>{
    const i=learning?.order?.[position]??position,b=result.boxes[i];
    const btn=entry(i+1,(structural(current)?'估计变化面积':'变化区域')+'  ·  '+b.area+' px²',
      '左上角 ('+b.x+', '+b.y+')　尺寸 '+b.w+' × '+b.h,false);
    if (learning?.scores) {
      const tag=document.createElement('strong');
      btn.dataset.score=learning.scores[i];
      tag.textContent='排序分 '+learning.scores[i].toFixed(3);
      btn.lastChild.before(tag);
    }
    return btn;
  }):
    result.rows.filter(r=>all||r.issues.length).map(r=>entry(r.line,
      r.decision==='keep'?'人工保留':r.decision==='exclude'?'已排除重复框':
        r.issues.length?r.issues.map(i=>types[i.code]).join(' / '):'通过检查',
      r.issues.map(i=>i.message).join('，')||r.raw,included(r)));
  panel.replaceChildren(...items);
  if(!items.length){
    const p=document.createElement('p');
    p.textContent=isDiff?'当前阈值下未检出候选区域，仍需人工复核。':(result.rows.length?'未发现异常标注。':'没有标注行，请导入或粘贴五列文本。');
    panel.append(p);
  }
  panel.scrollTop=0;
  revealSelection();
  set('queue',isDiff?(learning?.order?'优先复核':'差异区域'):all?'全部标注':'复核记录');
}
function update(){
  set('value',isDiff?current.value:(current.value/100).toFixed(2));
  el('summary').hidden=isDiff;
  el('next').hidden=isDiff;
  if(isDiff){
    const c=result.correction,p=c?.registration;
    const dx=p?.accepted?p.dx.toFixed(1):c?.matrix?.[2]??result.dx;
    const dy=p?.accepted?p.dy.toFixed(1):c?.matrix?.[5]??result.dy;
    el('metrics').replaceChildren(metric('水平偏移',dx),metric('垂直偏移',dy),metric('变化区域',result.boxes.length));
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
    for(const [id,src,offsetX,offsetY] of [['peer',view.base,result.dx,result.dy],['match',view.sample,0,0]]){
      const c=el(id), ctx=c.getContext('2d');
      const zoom=Math.min(c.width/(box.w+54),c.height/(box.h+54));
      ctx.fillStyle='#102629';ctx.fillRect(0,0,c.width,c.height);
      ctx.drawImage(src,c.width/2-(box.x+box.w/2-offsetX)*zoom,c.height/2-(box.y+box.h/2-offsetY)*zoom,src.width*zoom,src.height*zoom);
    }
    set('peerTag',referenceName());set('matchTag','待测图');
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
  const src=isDiff?(reference?view.base:view.sample):current.base;
  const w=src.width,h=src.height;
  canvas.width=w;canvas.height=h;g.drawImage(src,0,0);
  set('all',isDiff?(reference?'查看待测图':'查看'+referenceName()):(all?'仅看问题':'查看全部'));
  set('overlay',overlay?'隐藏标记':'显示标记');
  el('legend').innerHTML=isDiff?'<b><i></i>'+(reference?referenceName():'待测图')+'</b><b><i class="warn"></i>变化区域</b>':
    '<b><i></i>将导出</b><b><i class="warn"></i>不导出</b>';
  reviewPanel();
  if(!overlay)return;
  const scale=Math.max(.4,Math.min(w/1000,h/600));
  const enhanced=result.correction?.inspection?.applied;
  const badges=[],occupied=[];
  function caption({a,b,right,bottom,txt,color}) {
    g.font='bold '+Math.round(17*scale)+'px monospace';
    const tw=g.measureText(txt).width+14*scale, th=25*scale;
    // Small nearby candidates can share a corner. Try the other corners
    // before omitting a badge. The selected one gets first choice.
    const origins=enhanced?[[a,b-th],[right-tw,b-th],[a,bottom],[right-tw,bottom]]:[[a,b-th]];
    for(const [x,y] of origins) {
      const tx=Math.max(0,Math.min(w-tw,x)),ty=Math.max(0,Math.min(h-th,y));
      if(enhanced) {
        if(occupied.some(r=>ty<r.y+th&&r.y<ty+th&&tx<r.end&&r.x<tx+tw))continue;
        occupied.push({x:tx,y:ty,end:tx+tw});
      }
      g.fillStyle=color;g.fillRect(tx,ty,tw,th);g.fillStyle='#0b282a';
      g.fillText(txt,tx+7*scale,ty+18*scale);
      break;
    }
  }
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
    const badge={a,b,right,bottom,txt,color};
    if(!enhanced)caption(badge);
    else if(active)badges.unshift(badge);
    else badges.push(badge);
  }
  if(isDiff){
    result.boxes.forEach((b,i)=>mark(b.x-4-(reference?result.dx:0),b.y-4-(reference?result.dy:0),b.w+8,b.h+8,i+1,true));
    badges.forEach(caption);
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
  set('instructions',isDiff?'同一机位、同尺寸，单张不超过 200 万像素。更换图对将清除镜头参数和良品模板。':'保留当前图可直接编辑标注。换图时请同时加载对应的 TXT 和类别表。');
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
    if(isDiff){
      input.sample=await image(s);input.filename=f.name+'  /  '+s.name;input.visa=false;
      input.anchorName=f.name;input.referenceVisa=false;
      delete input.profile;delete input.applyCamera;
      delete input.template;delete input.useTemplate;
    }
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
    ...(isDiff?{threshold:current.value,minArea:result.correction?.inspection?.applied?result.correction.inspection.minArea:120,
      maxShift:6,structural:structural(current)}:{iou:current.value/100,
      classes:current.names.split(/[,，]/).map(s=>s.trim()),review:reviewCounts(result),
      exportedLines:result.rows.filter(included).map(row=>row.line)}),...result};
  download(new Blob([JSON.stringify(report,null,2)],{type:'application/json'}),'report.json');
};
for(const id of ['labels','diff','splits','quality'])el(id).onclick=()=>mode(id);
el('seeQuality').onclick=()=>mode('quality');
el('jumpDetection').onclick=()=>{
  el('multiscale').focus({preventScroll:true});
  el('diffOption').scrollIntoView({block:'start'});
};
el('diffRobust').onchange=()=>adjust({structural:el('diffRobust').checked});
el('alignPair').onchange=()=>adjust({registration:el('alignPair').checked});
el('adjustLight').onchange=()=>adjust({lighting:el('adjustLight').checked});
el('applyCamera').onchange=()=>adjust({applyCamera:el('applyCamera').checked});
el('forgetCamera').onclick=()=>adjust({profile:null,applyCamera:false});
el('resetCorrection').onclick=()=>adjust({registration:false,lighting:false,applyCamera:false,
  multiscale:false,adaptive:false,useTemplate:false});
el('multiscale').onchange=()=>adjust({multiscale:el('multiscale').checked});
el('adaptive').onchange=()=>adjust({adaptive:el('adaptive').checked});
el('useTemplate').onchange=()=>adjust({useTemplate:el('useTemplate').checked});
el('forgetTemplate').onclick=()=>adjust({template:null,useTemplate:false});
el('changeSample').onclick=()=>el('sampleFile').click();
el('sampleFile').onchange=async()=>{
  const field=el('sampleFile'),file=field.files[0],target=current,ticket=openingPair;
  const live=()=>target===current&&ticket===openingPair;
  field.value='';
  if (!file||!goodDigests.has(target.template))return;
  el('changeSample').disabled=true;
  try {
    const sample=await image(file);
    if (!live())return;
    if (sample.width!==target.base.width||sample.height!==target.base.height)
      throw Error('待测图与模板尺寸不一致。');
    const digest=await digestPixels(readPixels(sample));
    if (!live())return;
    if (goodDigests.get(target.template).has(digest))throw Error('待测图与已提交的良品相同，请更换。');
    const anchorName=target.anchorName??target.filename;
    load({...target,sample,anchorName,filename:anchorName+'  /  '+file.name,
      visa:false,referenceVisa:target.visa||target.referenceVisa});
  } catch(err) {
    if (live()) templateStatus(err.message+' 保留原待测图。',true);
  } finally { el('changeSample').disabled=!goodDigests.has(current.template); }
};
el('loadTemplate').onclick=()=>el('templateFiles').click();
el('templateFiles').onchange=async()=>{
  const field=el('templateFiles'),files=Array.from(field.files);
  const target=current, ticket=openingPair;
  const live=()=>target===current&&ticket===openingPair;
  field.value='';
  if (!files.length)return;
  el('loadTemplate').disabled=true;
  try {
    if (files.length<2||files.length>8) throw Error('请一次选择 2–8 张额外良品照片。');
    const extras=[],sample=readPixels(target.sample),anchor=readPixels(target.base);
    const isSample=frame=>frame.data.every((v,j)=>v===sample.data[j]);
    if (isSample(anchor))throw Error('参考图与待测图相同，请更换后重试。');
    for(const [i,file] of files.entries()) {
      templateStatus('读取良品照片 '+(i+1)+' / '+files.length+'…');
      const frame=await image(file);
      if(!live())return;
      if(frame.width!==sample.width||frame.height!==sample.height)
        throw Error('第 '+(i+1)+' 张良品与参考图尺寸不一致。');
      const pixels=readPixels(frame);
      frame.width=frame.height=0;
      if(isSample(pixels))
        throw Error('第 '+(i+1)+' 张良品与待测图相同，请移除后重试。');
      extras.push(pixels);
    }
    templateStatus('正在配准良品并建立模板…');
    const hashes=new Set();
    if (globalThis.crypto?.subtle?.digest) {
      for (const frame of [anchor,...extras]) {
        if(!live())return;
        hashes.add(await digestPixels(frame));
      }
    }
    await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
    if(!live())return;
    const template=prepareTemplate(anchor,extras,cameraFor(target),{buildTemplate,registerPair});
    if (hashes.size) goodDigests.set(template,hashes);
    load({...target,template,useTemplate:true});
  } catch(err) {
    if(live()) templateStatus(err.message+(target.template?' 保留原模板。':' 当前比对保持不变。'),true);
  } finally { el('loadTemplate').disabled=false; }
};
el('loadCamera').onclick=()=>el('cameraFile').click();
el('cameraFile').onchange=async()=>{
  const field=el('cameraFile'), file=field.files[0], target=current, ticket=openingPair;
  field.value='';
  if(!file)return;
  try {
    if(file.size>16384)throw Error('标定文件应为 16 KiB 以内的 JSON。');
    const text=await file.text();
    if(target!==current||ticket!==openingPair)return;
    const profile=calibrationProfile(JSON.parse(text),current.base.width,current.base.height);
    adjust({profile,applyCamera:false});
  } catch(err) {
    if(target===current&&ticket===openingPair)
      set('alert',(err instanceof SyntaxError?'无法解析标定 JSON。':err.message)+' 当前比对保持不变。');
  }
};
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
