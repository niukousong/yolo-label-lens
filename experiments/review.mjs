// Build a self-contained local review of the two fixed VisA splits.
// Eight illustrative cases, selected after scoring. All photos are unmodified.
import {readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {createHash} from 'node:crypto';

const examples=[
  ['pcb4','060','配准找回部分区域'],
  ['pcb1','0140','正常板误报减少'],
  ['pcb2','0289','正常板消除错位'],
  ['pcb3','033','配准后失去匹配'],
  ['pcb2','086','异常板无候选'],
  ['pcb2','027','光照补偿增加干扰'],
  ['pcb4','001','光照补偿失去匹配'],
  ['pcb4','094','光照补偿增加匹配']
];

function display(cases,stats,inspection) {
  const $=id=>document.getElementById(id);
  let index=0;
  const buttons=cases.map((item,i)=>{
    const button=document.createElement('button');
    button.textContent=item.board.toUpperCase()+' / '+item.id+'　'+item.note;
    button.onclick=()=>{index=i;render();};
    $('cases').append(button);
    return button;
  });
  function paint(id,item,result,reference) {
    const canvas=$(id),ctx=canvas.getContext('2d');
    const img=new Image();
    const ticket=canvas.ticket=(canvas.ticket||0)+1;
    img.onload=()=>{
      if(ticket!==canvas.ticket)return;
      canvas.width=img.naturalWidth;canvas.height=img.naturalHeight;
      ctx.drawImage(img,0,0);
      if (reference) return;
      const mark=(boxes,color,dashed)=>{
        ctx.strokeStyle=color;ctx.lineWidth=dashed?5:4;
        ctx.setLineDash(dashed?[13,7]:[]);
        for(const b of boxes)ctx.strokeRect(b.x,b.y,b.w,b.h);
      };
      if($('proposals').checked)mark(result.boxes,'#ff8e44',false);
      if($('truth').checked)mark(item.truth,'#3affc7',true);
    };
    img.src='data:image/jpeg;base64,'+(reference?item.reference:item.sample);
  }
  function render(){
    const item=cases[index], arm=$('arm').value;
    buttons.forEach((b,i)=>b.setAttribute('aria-pressed',i===index));
    const base=item.outputs[0],now=item.outputs.find(r=>r.arm===arm);
    const summary=r=>r.boxes.length+' 个候选'+(item.truth.length?' · 匹配 '+r.hits+' / '+item.truth.length:' · 正常板');
    const ref=$('reference').checked;
    $('caption').textContent=item.board.toUpperCase()+'　参考 '+item.ref+'.JPG　待测 '+item.id+'.JPG';
    $('leftText').textContent=ref?'同型号正常参考板':(inspection?'只开配准　':'原比对　')+summary(base);
    $('rightText').textContent=$('arm').selectedOptions[0].textContent+'　'+summary(now);
    $('status').textContent=[
      arm!=='light'?(now.aligned?'已配准':'配准未通过，沿用基础平移'):'',
      inspection?(now.used>1?'模板采用 '+now.used+' 张良品':'单张参考') :
        arm!=='align'?(now.lit?'光照已补偿':'光照未调整'):'',
      item.truth.length&&!now.boxes.length?'异常图没有候选，请核查原图':''
    ].filter(Boolean).join('　·　');
    paint('left',item,base,ref);paint('right',item,now,false);
    for (const row of document.querySelectorAll('tbody tr')) row.classList.toggle('current',row.dataset.arm===arm);
  }
  const methods=inspection?
    [['align','只开配准'],['local','局部阈值'],['multi','多尺度'],['template','良品模板'],['combined','三项组合']]:
    [['baseline','原比对'],['light','只开光照补偿'],['align','只开配准'],['both','配准与光照补偿']];
  function summary(){
    $('numbers').replaceChildren();
    const batch=$('batch').value;
    const scope=stats.filter(s=>batch?s.batch===batch:s.batch!=='transfer');
    for (const [arm,title] of methods) {
      const data=scope.filter(s=>s.arm===arm);
      const sum=k=>data.reduce((n,s)=>n+s[k],0);
      const normal=data.filter(s=>!s.truth),anomaly=data.filter(s=>s.truth);
      const tr=$('numbers').insertRow();
      tr.dataset.arm=arm;
      for(const value of [title,normal.filter(s=>s.candidates).length+' / '+normal.length,
        normal.reduce((n,s)=>n+s.candidates,0),anomaly.filter(s=>!s.candidates).length+' / '+anomaly.length,
        sum('hit30')+' / '+sum('truth'),sum('candidates')-sum('hit30'),sum('truth')-sum('hit30')])
        tr.insertCell().textContent=value;
    }
    render();
  }
  for(const id of ['arm','reference','truth','proposals']) $(id).onchange=render;
  $('batch').onchange=summary;
  summary();
}

export async function report(root,rows,results,selection=null,learning=null) {
  const inspection=!!selection;
  const cases=[];
  for (const [board,id,note] of selection??examples) {
    const {ref,kind,truth,outputs}=rows.find(r=>r.board===board&&r.id===id);
    const photo=async (folder,name)=>{
      const bytes=await readFile(join(root,board,'Data','Images',folder,name+'.JPG'));
      if(bytes[0]!==255||bytes[1]!==216) throw Error('Expected VisA JPEG');
      return bytes.toString('base64');
    };
    const stats=results.filter(r=>r.board===board&&r.id===id);
    cases.push({board,id,ref,note,truth,reference:await photo('Normal',ref),
      sample:await photo(kind==='normal'?'Normal':'Anomaly',id),
      outputs:outputs.map(r=>({...r,hits:stats.find(s=>s.arm===r.arm).hit30}))});
  }
  const safe=data=>JSON.stringify(data).replaceAll('<','\\u003c');
  const script='('+display.toString()+')('+safe(cases)+','+safe(results)+','+inspection+');';
  const hash=createHash('sha256').update(script).digest('base64');
  return `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; script-src 'sha256-${hash}'">
<title>Label Lens · 实拍电路板校正对照</title>
<style>
*{box-sizing:border-box}body{margin:0;background:#eff4f1;color:#123136;font:15px/1.6 system-ui,sans-serif}
header{background:#102c30;color:#f4fffa;padding:14px 4%;font-weight:700;letter-spacing:.5px}header span{color:#83e2c0;margin-left:20px}
main{width:min(1200px,94%);margin:24px auto}h1{font-size:clamp(23px,3vw,32px);margin:0}h2{font-size:18px;margin:0}
section{border:1px solid #d0dfdc;border-radius:14px;background:white;margin:18px 0;padding:20px}p{margin:7px 0;color:#4a686b}
a{color:#086c60}.scroll{overflow:auto}table{width:100%;border-collapse:collapse;white-space:nowrap;text-align:right;font-variant-numeric:tabular-nums}
td,th{padding:8px 12px;border-bottom:1px solid #e0eae7}td:first-child,th:first-child{text-align:left}th{font-size:13px;color:#4a686b}
.current{background:#def4ec;color:#086354;font-weight:600}#cases,.images{display:grid;grid-template-columns:repeat(4,1fr);gap:8px;margin:12px 0}
button,select{border:1px solid #c5d8d4;border-radius:7px;padding:9px 8px;background:white;color:#204143;cursor:pointer;font:inherit;font-size:13px}
button:hover{border-color:#086c60}button[aria-pressed=true]{background:#086c60;color:white}.row{display:flex;flex-wrap:wrap;align-items:center;gap:8px 18px}
label{font-size:14px;cursor:pointer}input{accent-color:#086c60}.images{grid-template-columns:repeat(2,minmax(0,1fr));gap:14px}
figure{border-radius:10px;overflow:hidden;background:#102c30;color:white;margin:0}figcaption{padding:10px 14px;font-weight:600}
canvas{width:100%;display:block}#caption,footer{font-size:13px;color:#4a686b}#status{color:#9c441a;font-weight:600}
@media(max-width:960px){#cases{grid-template-columns:repeat(2,1fr)}}@media(max-width:640px){section{padding:12px}.images{grid-template-columns:1fr}button{font-size:12px}header span{display:none}}
</style></head><body><header>LABEL LENS <span>工业视觉　/　实拍复核</span></header><main>
<h1>${inspection?'多尺度、良品模板与局部阈值的实拍对照':'配准减少了误报，漏检仍需逐图核对'}</h1>
<p>4 种 VisA 电路板 · 8 张正常参考图 · 256 张待测图 · ${inspection?'另选 32 张良品建立模板。第一批用于调试，第二批固定参数复测。请分别检查两批误报。':'两批分开取样。相机内参未知，本页只比较配准和光照补偿。'}</p>
<section><div class="row"><h2>按方法对照</h2><select aria-label="统计批次" id="batch" ${inspection?'':'hidden'}><option value="">两批合计</option><option value="first">第一批 · 调试</option><option value="second">第二批 · 复测</option>${learning?'<option value="transfer">新增 96 张 · 迁移评估</option>':''}</select></div>
<div class="scroll"><table><thead><tr><th>方法</th><th>正常图误报</th><th>正常图误报框</th><th>异常图无候选</th><th>区域匹配</th><th>未匹配候选</th><th>未匹配标注</th></tr></thead>
<tbody id="numbers"></tbody></table></div>
<p>实拍模式，基础阈值 42，最小面积 120 px²${inspection?'，多尺度下为 30 px²':''}。按交并比 ≥ 0.30 一对一匹配。标注由掩码连通区域转换，可能包含微小碎片。框数与物理缺陷数不同。</p></section>
${learning?`<section><h2>学习排序能让第一个框更有用吗？</h2>
<p>新增 ${learning.total} 张照片，${learning.aligned} 张通过配准。以下分母仅统计已产生至少一个匹配候选的照片。留出板型时，只用另外三种板型训练排序器，目标板仍需良品模板。</p>
<div class="scroll"><table><thead><tr><th>首框命中</th><th>面积优先</th><th>留出板型训练</th><th>全部板型训练</th></tr></thead><tbody>
${learning.metrics.map(({name,n,first})=>'<tr><td>'+name+'</td>'+first.map(k=>'<td>'+k+' / '+n+'</td>').join('')+'</tr>').join('')}
</tbody></table></div><p>排序不会补回漏掉的框。默认按面积复核，两个学习预设可用现场反馈重新训练。</p></section>`:''}
<section><h2>逐图复核</h2><p>以下 ${cases.length} 例在统计后从两批中选取，用于说明成功与失败情形。左右默认显示同一张待测原片，只切换叠加框。</p>
<div id="cases"></div><div class="row">
<select aria-label="右图比对方法" id="arm">${inspection?
  '<option value="combined">三项组合</option><option value="local">局部阈值</option><option value="multi">多尺度</option><option value="template">良品模板</option>':
  '<option value="align">只开配准</option><option value="light">只开光照补偿</option><option value="both">配准与光照补偿</option>'}</select>
<label><input id="proposals" type="checkbox" checked> 橙色实线 · 候选</label>
<label><input id="truth" type="checkbox" checked> 绿色虚线 · 公开标注</label>
<label><input id="reference" type="checkbox"> 左图换成参考板</label>
</div><div class="images"><figure><figcaption id="leftText"></figcaption><canvas id="left"></canvas></figure>
<figure><figcaption id="rightText"></figcaption><canvas id="right"></canvas></figure></div>
<div class="row"><span id="caption"></span><span id="status" role="status"></span></div></section>
<footer>照片与掩码来自 <a href="https://github.com/amazon-science/spot-diff">VisA</a>，Yang Zou、Jongheon Jeong、Latha Pemula、Dongqing Zhang、Onkar Dabeer。© Amazon.com, Inc. or its affiliates.
<a href="https://creativecommons.org/licenses/by/4.0/">CC BY 4.0</a> · 自选样本，掩码转框，叠加检测结果。
<a href="https://github.com/niukousong/yolo-label-lens/tree/main/experiments">复现方法与逐图记录</a></footer>
</main><script>${script}</script></body></html>`;
}
