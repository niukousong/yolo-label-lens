// Pair each annotated component across the two methods, preserving fixed IDs.
import {readFile} from 'node:fs/promises';
import {first,second,matchedRegions} from './fixtures.mjs';
import {report} from './review.mjs';

const [root,one,two,mode]=process.argv.slice(2);
if (!root || !one || !two || (mode&&!['--csv','--validation'].includes(mode)))
  throw Error('Usage: node experiments/paired.mjs /path/to/VisA first.json second.json [--csv|--validation]');

const examples=[
  ['pcb3','060','新增两个匹配'],
  ['pcb2','061','新增两个匹配'],
  ['pcb4','076','新增两个匹配'],
  ['pcb1','086','异常图找回匹配'],
  ['pcb3','0226','正常图消除误报'],
  ['pcb2','0074','正常图消除误报'],
  ['pcb4','0418','正常图新增误报'],
  ['pcb2','013','异常图无候选'],
  ['pcb2','076','少匹配一个区域'],
  ['pcb2','079','少匹配一个区域'],
  ['pcb4','060','少匹配一个区域'],
  ['pcb4','001','少匹配一个区域']
];

const rows=[],results=[],csv=['batch,board,id,region,x,y,w,h,align,combined,outcome'];
for (const [batch,plan,path] of [['first',first,one],['second',second,two]]) {
  const {rows:images}=JSON.parse(await readFile(path,'utf8'));
  const expected=new Set(plan.boards.flatMap(board=>[...plan.normal,...plan.anomaly].map(id=>board+'/'+id)));
  for (const image of images) {
    const {board,kind,id,ref,truth,outputs}=image;
    if (typeof id!=='string' || !expected.delete(board+'/'+id) || !plan.boards.includes(board) ||
        ref!==plan.ref || !plan[kind]?.includes(id) || (kind==='normal')!==(truth.length===0) ||
        outputs.map(r=>r.arm).join(',')!=='align,local,multi,template,combined')
      throw Error('Unexpected photo or arm order');
    const matches={};
    for (const {arm,aligned,used,boxes} of outputs) {
      matches[arm]=matchedRegions(truth,boxes,.3);
      results.push({batch,board,kind,id,arm,aligned,used,truth:truth.length,
        candidates:boxes.length,hit30:matches[arm].size,hit50:matchedRegions(truth,boxes,.5).size});
    }
    for (const [i,{x,y,w,h}] of truth.entries()) {
      if (![x,y,w,h].every(v=>Number.isSafeInteger(v)&&v>=0)) throw Error('Invalid mask box');
      const a=+matches.align.has(i),b=+matches.combined.has(i);
      const outcome=a?(b?'retained':'lost'):(b?'gained':'missed');
      csv.push([batch,board,id,i+1,x,y,w,h,a,b,outcome].join(','));
    }
    rows.push(image);
  }
  if (expected.size) throw Error('Incomplete photo list');
}
// Optionally include the published transfer run, kept separate from the 256 trials.
async function records(file) {
  const [header,...lines]=(await readFile(new URL(file,import.meta.url),'utf8')).trim().split(/\r?\n/);
  const keys=header.split(',');
  return lines.map(line=>Object.fromEntries(line.split(',').map((v,i)=>
    [keys[i],['board','id','arm','kind'].includes(keys[i])?v:Number(v)])));
}
let learning=null;
if (mode==='--validation') {
  const test=await records('transfer.csv'),trials=await records('transfer-detection.csv');
  if (test.length!==96||trials.length!==480) throw Error('Incomplete transfer results');
  for (const r of trials) results.push({...r,batch:'transfer'});
  const metrics=['General','Missing'].map((suffix,i)=>({
    name:i?'PCBA 缺件':'通用外观',
    n:test.filter(r=>r['area'+suffix]>0).length,
    first:['area','otherBoards','allBoards'].map(k=>test.filter(r=>r[k+suffix]===1).length)
  }));
  learning={metrics,total:test.length,aligned:test.filter(r=>r.aligned).length};
}
console.log(mode==='--csv'?csv.join('\n'):await report(root,rows,results,examples,learning));
