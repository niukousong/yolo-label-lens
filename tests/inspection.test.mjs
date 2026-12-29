import test from 'node:test';
import assert from 'node:assert/strict';
import {compare} from '../diff.js';
import {inspectBoards,prepareTemplate} from '../camera.js';
import {detectChanges} from '../inspection.js';
import {buildTemplate} from '../template.js';
import {compensateLight} from '../lighting.js';
import {registerPair} from '../registration.js';

const w=192,n=w*w;
function sheet(level=88) {
  const data=new Uint8ClampedArray(n*4).fill(level);
  for (let i=3;i<data.length;i+=4) data[i]=255;
  return {width:w,height:w,data};
}
function paint(image,x,y,side,color) {
  for (let v=y;v<y+side;v++) for (let u=x;u<x+side;u++) image.data.set(color,4*(v*w+u));
}
const valid=new Uint8Array(n).fill(1);
const tools={compare,buildTemplate,compensateLight,detectChanges,registerPair};
const pose={accepted:true,dx:0,dy:0,angleDeg:0,reason:'',matrix:[1,0,0,0,1,0]};
const fixed={...tools,registerPair:()=>pose};
const active={multiscale:true,adaptive:true,threshold:42,minArea:120};
const profile={version:1,model:'opencv-pinhole',width:w,height:w,
  fx:160,fy:160,cx:96,cy:96,views:10,rms:.2,distortion:[.1,0,0,0,0]};

test('fine defects retain the sample coordinate grid and isolated specks are suppressed',()=>{
  const a=sheet(),b=sheet();
  paint(b,80,70,6,[240,24,25]);
  paint(b,98,40,1,[255,0,0]);
  paint(b,149,115,16,[20,15,240]);
  const original=b.data.slice();
  const fine=detectChanges(a,b,{valid,multiscale:true});
  assert.deepEqual(fine.stats.scales,[1,2,4]);
  assert.equal(fine.stats.minArea,30);
  assert.equal(fine.stats.baseCutoff,63);
  assert.deepEqual(fine.boxes,[{x:149,y:115,w:16,h:16,area:256},{x:80,y:70,w:6,h:6,area:36}]);
  assert.equal(fine.changedPixels,292);
  assert.equal(detectChanges(a,b,{valid,adaptive:true}).boxes.length,1);
  assert.deepEqual(b.data,original);
});

test('two identical changes get different cutoffs when only one location varies across good boards',()=>{
  const a=sheet(),b=sheet(),spread=new Uint8Array(n);
  for (const x of [40,120]) paint(b,x,80,20,[145,88,88]);
  for (let y=80;y<100;y++) spread.fill(32,y*w+40,y*w+60);
  for (const multiscale of [true,false]) {
    const r=detectChanges(a,b,{valid,spread,multiscale,adaptive:true});
    assert.deepEqual(r.boxes,[{x:120,y:80,w:20,h:20,area:400}]);
    assert.ok(r.stats.thresholdRanges.every(([lo,hi])=>lo<42&&hi>42));
  }
  assert.equal(detectChanges(a,b,{valid,adaptive:true}).boxes.length,2);
});

test('local ring responds to neighbouring changes even without a template',()=>{
  const a=sheet(),b=sheet();
  paint(b,50,40,32,[255,15,15]);
  const {stats}=detectChanges(a,b,{valid,adaptive:true});
  const [[lo,hi]]=stats.thresholdRanges;
  assert.ok(lo<42&&hi>42);
  assert.deepEqual(detectChanges(a,sheet(117),{valid,...active}).boxes,[]);
});

test('invalid margins, masked illumination and incomplete edge cells never contribute area',()=>{
  const a=sheet(),b=sheet(),mask=valid.slice();
  paint(b,0,0,32,[240,20,20]);
  for (let y=0;y<w;y++) mask.fill(0,w*y,w*y+32);
  paint(b,180,180,12,[240,20,20]);
  mask[n-1]=0;
  const r=detectChanges(a,b,{...active,valid:mask});
  assert.deepEqual(r.boxes,[{x:180,y:180,w:12,h:12,area:143}]);
  assert.equal(r.changedPixels,143);
  assert.deepEqual(detectChanges(a,b,{...active,valid:new Uint8Array(n)}).boxes,[]);
});

test('reject oversized or mismatched data, invalid thresholds and inconsistent masks',()=>{
  const a=sheet();
  for (const params of [{threshold:NaN},{minArea:-1},{valid:valid.subarray(1)},
    {spread:new Float32Array(n)},{spread:valid.subarray(2)}])
    assert.throws(()=>detectChanges(a,a,{valid,...params}),RangeError);
  assert.throws(()=>detectChanges(a,{...a,height:w-1},{valid}),RangeError);
  assert.throws(()=>detectChanges({...a,width:5000},a,{valid}),RangeError);
});

test('cache bound to exact anchor and lens, reusable for new samples, JSON omits buffers',()=>{
  const a=sheet(),b=sheet(),extra=[sheet(91),sheet(86)];
  const template=prepareTemplate(a,extra,profile,fixed);
  const options={...active,template,profile,lighting:true};
  const inspect=(left,sample,opts=options)=>inspectBoards(left,sample,opts,fixed).result;
  const clean=inspect(sheet(),b);
  assert.equal(clean.boxes.length,0);
  paint(b,84,84,22,[20,216,225]);
  const result=inspect(sheet(),b);
  assert.equal(result.boxes.length,1);
  assert.equal(result.correction.coordinates,'rectified-sample');
  assert.equal(result.correction.inspection.template.used,3);
  assert.ok(result.correction.inspection.applied);
  assert.doesNotMatch(JSON.stringify(result),/"(data|image|valid|spread|anchor)"\s*:/);
  assert.throws(()=>inspect(a,b,{...options,profile:null}),/模板/);
  assert.throws(()=>inspect(a,b,{...options,profile:{...profile,fx:166}}),/模板/);
  a.data[0]++;
  assert.throws(()=>inspect(a,b),/参考图/);
});

test('weak registration falls back to the exact previous result without fabricating a template detection',()=>{
  const left=sheet(),right=sheet();
  paint(right,68,72,25,[240,0,0]);
  const template=prepareTemplate(left,[sheet(82),sheet(90)],null,fixed);
  const trial=inspectBoards(left,right,{...active,template},tools).result;
  const baseline=inspectBoards(left,right,{registration:true},tools).result;
  assert.equal(trial.correction.inspection.applied,false);
  assert.ok(trial.correction.inspection.reason);
  assert.deepEqual(trial.boxes,baseline.boxes);
  assert.equal(trial.changedPixels,baseline.changedPixels);
});

test('actual template plus registration align a shifted board without moving defect boxes',()=>{
  function board(dx,d) {
    const a=sheet();
    for (let y=0;y<w;y++) for (let x=0;x<w;x++) {
      const i=Math.floor((x-dx)/14),j=Math.floor(y/11);
      const gray=55+Math.abs(29*i*i+31*j*j+7*i*j)%130+d;
      a.data.set([gray,gray,gray],4*(y*w+x));
    }
    return a;
  }
  const left=board(0,0),right=board(5,0);
  const template=prepareTemplate(left,[board(-3,4),board(3,-4)],null,tools);
  paint(right,82,78,20,[255,0,0]);
  const {result}=inspectBoards(left,right,{...active,template},tools);
  assert.equal(result.correction.inspection.applied,true);
  assert.equal(result.correction.registration.dx,5);
  assert.deepEqual(result.boxes,[{x:82,y:78,w:20,h:20,area:400}]);
});
