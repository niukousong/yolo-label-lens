import test from 'node:test';
import assert from 'node:assert/strict';
import {fitRanker, regionFeatures, scoreRegion, validateRanker} from '../learning.js';

const box={x:24,y:16,w:20,h:24,area:480};
function board(kind,b=box,brightness=0) {
  const width=80,height=64,data=new Uint8ClampedArray(4*width*height);
  for (let y=0;y<height;y++) for (let x=0;x<width;x++) {
    const dx=x-b.x,dy=y-b.y,inside=dx>=0&&dy>=0&&dx<b.w&&dy<b.h;
    let g=155;
    if (inside&&kind!=='missing')
      g=kind==='other'?((dx^dy)%2?225:110):((dx+dy)%5?45:90);
    g+=brightness;
    data.set([g,g,g,255],4*(y*width+x));
  }
  return {width,height,data};
}
function examples(offset=0) {
  const ref=board('ref',box,offset);
  return ['missing','other','background'].map(label=>({
    label,features:regionFeatures(ref,board(label,box,offset),box),filename:'not-for-export'
  }));
}
const data=[...examples(-10),...examples(),...examples(10)];

test('features follow a moved patch and its context without retaining coordinates or input data',()=>{
  const ref=board('ref'),sample=board('missing'),before=structuredClone([ref,sample]);
  const f=regionFeatures(ref,sample,box);
  const moved={...box,x:13,y:24};
  assert.deepEqual(f,regionFeatures(board('ref',moved),board('missing',moved),moved));
  assert.equal(f.length,14);
  assert.ok(f.every(x=>Number.isFinite(x)&&Math.abs(x)<=1));
  assert.deepEqual([ref,sample],before);
  // Shared changes in uniform board color do not leak the color of the board.
  assert.deepEqual(regionFeatures(sample,sample,box).map(v=>+v.toFixed(6)),
    regionFeatures(board('missing',box,20),board('missing',box,20),box).map(v=>+v.toFixed(6)));
  assert.ok(f[8]>0);
  assert.ok(regionFeatures(sample,ref,box)[8]<0);
  assert.ok(f[12]>regionFeatures(ref,board('missing',box,40),box)[12]);
});

test('invalid pixels cannot change descriptor values, including halo and gradient samples',()=>{
  const ref=board('ref'),sample=board('other');
  sample.valid=new Uint8Array(sample.width*sample.height).fill(1);
  for (let p=0;p<sample.valid.length;p+=3) sample.valid[p]=0;
  const features=regionFeatures(ref,sample,box);
  for (let p=0;p<sample.valid.length;p+=3) sample.data.set([255,0,33,255],4*p);
  assert.deepEqual(regionFeatures(ref,sample,box),features);
  sample.valid.fill(0);
  for (const b of [{x:0,y:0,w:80,h:64,area:10},{x:79,y:63,w:1,h:1,area:1}])
    assert.ok(regionFeatures(ref,sample,b).every(Number.isFinite));
});

test('both tasks are deterministic, keep their training sets intact and prioritize different defects',()=>{
  const before=structuredClone(data);
  const general=fitRanker(data,'general'), specialist=fitRanker(data,'missing');
  assert.deepEqual([general.positive,general.negative,specialist.positive,specialist.negative],[6,3,3,6]);
  assert.deepEqual(general,fitRanker(data,'general'));
  assert.deepEqual(before,data);
  assert.doesNotMatch(JSON.stringify(general),/not-for-export|filename|features/);
  const scores=m=>examples(4).map(row=>scoreRegion(m,row.features));
  const [missing,other,background]=scores(general);
  assert.ok(missing>background&&other>background);
  const [a,b,c]=scores(specialist);
  assert.ok(a>b&&a>c);
  assert.ok([missing,other,background,a,b,c].every(s=>s>=0&&s<=1));
  assert.deepEqual(scores(validateRanker(JSON.parse(JSON.stringify(specialist)))),scores(specialist));
});

test('balanced training handles constant features, class imbalance and extreme valid values',()=>{
  const features=Array(14).fill(1);
  const rows=Array.from({length:503},(_,i)=>({label:i<3?'missing':'background',features}));
  const model=fitRanker(rows,'missing');
  assert.ok(Math.abs(scoreRegion(model,features)-.5)<1e-10);
  assert.ok(model.scale.every(v=>v>0));
  const changed=rows.map(r=>r.label==='missing'?{...r,features:Array(14).fill(-1)}:r);
  const m=fitRanker(changed,'general');
  assert.ok(scoreRegion(m,changed[0].features)>scoreRegion(m,features));
});

test('import keeps numeric model fields only and rejects malformed or unsafe values',()=>{
  const model=fitRanker(data,'general');
  model.mean.secret='drop';
  const safe=validateRanker({...model,filename:'private',path:'private',pixels:[23]});
  assert.deepEqual(Object.keys(safe).sort(),
    ['version','model','task','mean','scale','weights','positive','negative','bias'].sort());
  assert.ok(!('secret' in safe.mean));
  assert.notEqual(safe.weights,model.weights);
  for (const change of [{model:'other'},{version:2},{task:'other'},{positive:2},{negative:3.1},
    {positive:50000},{mean:Array(14)},{mean:Array(14).fill(1.1)},{scale:Array(14).fill(0)},
    {weights:[1]},{weights:Array(14).fill(Infinity)},{bias:1e8},{bias:'1'}])
    assert.throws(()=>validateRanker({...model,...change}));
  assert.throws(()=>scoreRegion(safe,Array(14).fill(NaN)));
  assert.throws(()=>scoreRegion(safe,Array(15).fill(0)));
});

test('insufficient examples, unknown labels, invalid frames and boxes fail explicitly',()=>{
  for (const rows of [[],data.slice(0,6),Array(50001),[...data,{...data[0],label:'unknown'}],
    [...data,{...data[0],features:[0]}]]) assert.throws(()=>fitRanker(rows,'missing'));
  assert.throws(()=>fitRanker(data,'unlisted'));
  const frame=board('ref');
  for (const change of [{width:81},{height:0},{valid:new Uint8Array(4)},{data:new Uint8Array(0)}])
    assert.throws(()=>regionFeatures(frame,{...frame,...change},box));
  for (const change of [{x:-1},{y:50},{w:0},{h:1.5},{area:0},{area:481}])
    assert.throws(()=>regionFeatures(frame,frame,{...box,...change}));
});
