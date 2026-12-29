// Optional offline VisA comparison. Only numeric results go to stdout.
import {readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {chromium} from 'playwright-core';

const first = {
  "ref": "0007",
  "normal": [
    "0011", "0054", "0097", "0140", "0183", "0226", "0269", "0312", "0355", "0398", "0441", "0484", "0527", "0570", "0613", "0656"
  ],
  "anomaly": [
    "003", "009", "015", "021", "027", "033", "039", "045", "050", "056", "060", "064", "070", "076", "087", "096"
  ],
  "boards": [
    "pcb1", "pcb2", "pcb3", "pcb4"
  ]
};
const second = {
  "ref": "0321",
  "normal": [
    "0031", "0074", "0117", "0160", "0203", "0246", "0289", "0332", "0375", "0418", "0461", "0504", "0547", "0590", "0633", "0676"
  ],
  "anomaly": [
    "001", "007", "013", "019", "025", "031", "037", "047", "051", "055", "061", "067", "072", "079", "086", "094"
  ],
  "boards": [
    "pcb1", "pcb2", "pcb3", "pcb4"
  ]
};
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
    await page.evaluate(async data=>{
      window.decode=async (data,type='jpeg')=>{
        const bytes=Uint8Array.from(atob(data),c=>c.charCodeAt(0));
        const img=await createImageBitmap(new Blob([bytes],{type:'image/'+type}));
        const canvas=document.createElement('canvas');
        canvas.width=img.width;
        canvas.height=img.height;
        const ctx=canvas.getContext('2d');
        ctx.drawImage(img,0,0);
        img.close();
        return ctx.getImageData(0,0,canvas.width,canvas.height);
      };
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
      const truth=kind==='normal'?[]:await page.evaluate(async png=>{
        const {width:w,height:h,data}=await window.decode(png,'png');
        if (w!==window.reference.width||h!==window.reference.height) throw Error('Mask resolution mismatch');
        const boxes=[];
        for (let i=0;i<w*h;i++) {
          const label=data[i*4];
          if (!label) continue;
          data[i*4]=0;
          let x=w,y=h,r=0,b=0;
          const stack=[i];
          while (stack.length) {
            const p=stack.pop(), u=p%w, v=Math.floor(p/w);
            x=Math.min(x,u); y=Math.min(y,v); r=Math.max(r,u); b=Math.max(b,v);
            for (let j=Math.max(0,v-1);j<=Math.min(h-1,v+1);j++)
              for (let k=Math.max(0,u-1);k<=Math.min(w-1,u+1);k++) {
                const q=j*w+k;
                if (data[4*q]===label) {data[4*q]=0; stack.push(q);}
              }
          }
          boxes.push({x,y,w:r-x+1,h:b-y+1});
        }
        if (!boxes.length) throw Error('Empty anomaly mask');
        return boxes;
      },await read('Masks/Anomaly/'+id+'.png'));
      rows.push({board,kind,id,truth,outputs,ref:plan.ref});
    }
    return rows;
  } finally { await page.close(); }
}

function hits(truth,boxes,cutoff) {
  const pairs=[];
  for (const [i,a] of truth.entries()) for (const [j,b] of boxes.entries()) {
    const w=Math.min(a.x+a.w,b.x+b.w)-Math.max(a.x,b.x);
    const h=Math.min(a.y+a.h,b.y+b.h)-Math.max(a.y,b.y);
    if (w<=0||h<=0) continue;
    const iou=w*h/(a.w*a.h+b.w*b.h-w*h);
    if (iou>=cutoff) pairs.push({i,j,iou});
  }
  pairs.sort((a,b)=>b.iou-a.iou);
  const matched=new Set(), taken=new Set();
  for (const {i,j} of pairs) if (!matched.has(i)&&!taken.has(j)) {
    matched.add(i); taken.add(j);
  }
  return matched.size;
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
