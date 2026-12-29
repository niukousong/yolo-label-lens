// Optional offline VisA comparison. Only numeric results go to stdout.
import {readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {chromium} from 'playwright-core';

import {first,second,decode,decodeTruth,hits} from './fixtures.mjs';
const review=process.argv[3]==='review';
const root=process.argv[2];
if (!root || !['first','second','review',undefined].includes(process.argv[3]))
  throw Error('Usage: node experiments/boards.mjs /path/to/VisA [first|second|review]');
const arms=['baseline','light','align','both'];
const params={structural:true,threshold:42,minArea:120};
const browser=await chromium.launch({channel:'chrome',chromiumSandbox:true});

async function runBoard(board,plan) {
  const read=async path=>(await readFile(join(root,board,'Data',path))).toString('base64');
  const page=await browser.newPage();
  try {
    for (const [name,fn] of [['diff','compare'],['camera','inspectBoards'],['registration','registerPair'],['lighting','compensateLight']]) {
      const source=(await readFile(new URL('../'+name+'.js',import.meta.url),'utf8')).replace(/^export /gm,'');
      await page.addScriptTag({content:'window.'+fn+'=(()=>{\n'+source+'\nreturn '+fn+';})();'});
    }
    await page.addScriptTag({content:'window.decode='+decode.toString()});
    await page.evaluate(async data=>{
      window.reference=await window.decode(data);
    },await read('Images/Normal/'+plan.ref+'.JPG'));
    const rows=[];
    for (const kind of ['normal','anomaly']) for (const id of plan[kind]) {
      const image=await read('Images/'+(kind==='normal'?'Normal':'Anomaly')+'/'+id+'.JPG');
      const outputs=await page.evaluate(async ({image,params,arms})=>{
        const sample=await window.decode(image);
        return arms.map(arm=>{
          const registration=arm==='align'||arm==='both', lighting=arm==='light'||arm==='both';
          const {result}=window.inspectBoards(window.reference,sample,{...params,registration,lighting},
            {compare:window.compare,registerPair:window.registerPair,compensateLight:window.compensateLight});
          return {arm,aligned:!!result.correction?.registration?.accepted,
            lit:!!result.correction?.lighting?.applied,boxes:result.boxes};
        });
      },{image,params,arms});
      // Decode the annotation only AFTER all four comparisons finish.
      const truth=kind==='normal'?[]:await page.evaluate(decodeTruth,await read('Masks/Anomaly/'+id+'.png'));
      rows.push({board,kind,id,truth,outputs,ref:plan.ref});
    }
    return rows;
  } finally { await page.close(); }
}

try {
  const plans=review?[first,second]:[process.argv[3]==='second'?second:first];
  const rows=[];
  for (const plan of plans)
    rows.push(...(await Promise.all(plan.boards.map(board=>runBoard(board,plan)))).flat());
  const results=rows.flatMap(({board,kind,id,truth,outputs})=>outputs.map(({arm,aligned,lit,boxes})=>({
    board,kind,id,arm,aligned:+aligned,lit:+lit,truth:truth.length,candidates:boxes.length,
    hit30:hits(truth,boxes,.3),hit50:hits(truth,boxes,.5)
  })));
  console.error('Chrome',browser.version(),params);
  for (const board of ['all',...plans[0].boards]) for (const arm of arms) {
    const data=results.filter(d=>d.arm===arm&&(board==='all'||d.board===board));
    const total=k=>data.reduce((n,d)=>n+d[k],0);
    const normal=data.filter(d=>d.kind==='normal');
    console.error(board,arm,JSON.stringify({
      aligned:total('aligned'),lit:total('lit'),normalAlerts:normal.filter(d=>d.candidates).length,
      normalBoxes:normal.reduce((n,d)=>n+d.candidates,0),truth:total('truth'),hit30:total('hit30'),
      fp30:total('candidates')-total('hit30'),fn30:total('truth')-total('hit30'),hit50:total('hit50'),
      noHit30:data.filter(d=>d.truth&&!d.hit30).length,empty:data.filter(d=>d.truth&&!d.candidates).length
    }));
  }
  if (review) {
    const {report}=await import('./review.mjs');
    console.log(await report(root,rows,results));
  } else {
    console.log(Object.keys(results[0]).join(','));
    for (const row of results) console.log(Object.values(row).join(','));
  }
} finally { await browser.close(); }
