// Reuse the exact two photo lists, browser decoder and IoU evaluator from boards.mjs.
import {readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {chromium} from 'playwright-core';
import {first,second,decode,decodeTruth,hits,matchedRegions} from './fixtures.mjs';

const extras=["0009","0114","0219","0324","0429","0534","0639","0744"];
const features=process.argv.includes('--features');
const arms=features?['align','combined']:['align','local','multi','template','combined'];
const transfer={
  boards:first.boards,ref:'0241',
  normal:["0018","0081","0144","0207","0270","0333","0396","0459","0522","0585","0648","0711"],
  anomaly:["002","012","018","029","038","044","053","054","059","068","082","095"]
};
const root=process.argv[2],batch=process.argv[3];
if (!root || !['first','second','transfer'].includes(batch))
  throw Error('Usage: node experiments/inspection.mjs /path/to/VisA first|second|transfer [--details|--features]');
const plan={first,second,transfer}[batch];
const ids=[...extras,...[first,second,transfer].flatMap(p=>[p.ref,...p.normal,...p.anomaly])];
if (new Set(ids).size!==ids.length) throw Error('References, templates and test IDs must be disjoint');

const browser=await chromium.launch({channel:'chrome',chromiumSandbox:true});
async function run(board) {
  const path=join(root,board,'Data');
  const read=async file=>(await readFile(join(path,file))).toString('base64');
  const good=id=>read('Images/Normal/'+id+'.JPG');
  const page=await browser.newPage();
  try {
    for (const [name,methods] of Object.entries({camera:'inspectBoards,prepareTemplate',registration:'registerPair',
      template:'buildTemplate',inspection:'detectChanges',diff:'compare',...(features?{learning:'regionFeatures'}:{})})) {
      const source=(await readFile(new URL('../'+name+'.js',import.meta.url),'utf8')).replace(/^export /gm,'');
      await page.addScriptTag({content:'Object.assign(window,(()=>{\n'+source+'\nreturn {'+methods+'};})());'});
    }
    await page.addScriptTag({content:'window.decode='+decode.toString()});
    const templateStats=await page.evaluate(async ({anchor,views})=>{
      window.reference=await window.decode(anchor);
      const extra=await Promise.all(views.map(photo=>window.decode(photo)));
      window.model=window.prepareTemplate(window.reference,extra,null,window);
      return window.model.stats;
    },{anchor:await good(plan.ref),views:await Promise.all(extras.map(good))});
    console.error(board,'template',templateStats.used,'rejected',templateStats.rejected.map(v=>v.index));
    const rows=[];
    for (const kind of ['normal','anomaly']) for (const id of plan[kind]) {
      const image=kind==='normal'?await good(id):await read('Images/Anomaly/'+id+'.JPG');
      const outputs=await page.evaluate(async ({image,arms,features})=>{
        const sample=await window.decode(image);
        // Cache only identical raw-frame pose and baseline calls for this one photo.
        let pose,baseline;
        const methods={
          compare:(a,b,p)=>a===window.reference && b===sample?
            (baseline??=window.compare(a,b,p)):window.compare(a,b,p),
          registerPair:(a,b)=>(pose??=window.registerPair(a,b)),detectChanges:window.detectChanges
        };
        return arms.map(arm=>{
          const combined=arm==='combined';
          const pair=window.inspectBoards(window.reference,sample,{
            structural:true,registration:true,minArea:120,threshold:42,
            multiscale:combined||arm==='multi',adaptive:combined||arm==='local',
            template:combined||arm==='template'?window.model:null
          },methods);
          const {result}=pair,c=result.correction;
          const vectors=features&&combined&&c.inspection.applied?
            result.boxes.map(box=>window.regionFeatures(pair.reference,pair.sample,box)):undefined;
          return {arm,aligned:+c.registration.accepted,
            used:c.inspection?.applied&&c.inspection.template?c.inspection.template.used:1,boxes:result.boxes,vectors};
        });
      },{image,arms,features});
      const truth=kind==='normal'?[]:await page.evaluate(decodeTruth,await read('Masks/Anomaly/'+id+'.png'));
      rows.push({board,kind,id,truth,outputs,ref:plan.ref});
    }
    return rows;
  } finally {await page.close();}
}

try {
  const rows=(await Promise.all(plan.boards.map(run))).flat();
  const results=rows.flatMap(({board,kind,id,truth,outputs})=>outputs.map(({arm,aligned,used,boxes})=>({
    board,kind,id,arm,aligned,used,truth:truth.length,candidates:boxes.length,
    hit30:hits(truth,boxes,.30),hit50:hits(truth,boxes,.50)
  })));
  console.error('Chrome',browser.version(),batch);
  for (const arm of arms) {
    const armRows=results.filter(r=>r.arm===arm),normal=armRows.filter(r=>!r.truth);
    const total=k=>armRows.reduce((sum,r)=>sum+r[k],0);
    console.error(arm,'normal alerts, boxes | hit30, fp30, hit50 | empty, no hit',
      normal.filter(r=>r.candidates).length,normal.reduce((s,r)=>s+r.candidates,0),
      total('hit30'),total('candidates')-total('hit30'),total('hit50'),
      armRows.filter(r=>r.truth&&!r.candidates).length,armRows.filter(r=>r.truth&&!r.hit30).length);
  }
  if (features) {
    const data=rows.map(({board,kind,id,truth,outputs})=>{
      // VisA id2class_map. No class labels or filenames enter regionFeatures.
      const missing=board==='pcb4'?3:4;
      const {aligned,boxes,vectors}=outputs.at(-1);
      const labels=boxes.map(()=>'background');
      for (const [i,j] of matchedRegions(truth,boxes,.3))
        labels[j]=truth[i].label===missing?'missing':'other';
      return {board,kind,id,aligned,truth:truth.length,missing:truth.filter(b=>b.label===missing).length,
        proposals:vectors?.map((features,i)=>({features,label:labels[i],area:boxes[i].area}))??[]};
    });
    console.log(JSON.stringify({batch,data,results}));
  } else if (process.argv.includes('--details')) console.log(JSON.stringify({rows,results}));
  else {
    console.log(Object.keys(results[0]).join(','));
    for (const row of results) console.log(Object.values(row).join(','));
  }
} finally {await browser.close();}
