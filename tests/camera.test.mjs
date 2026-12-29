import test from 'node:test';
import assert from 'node:assert/strict';
import {calibrationProfile, rectify, inspectBoards} from '../camera.js';
import {compare} from '../diff.js';
import {registerPair} from '../registration.js';
import {compensateLight} from '../lighting.js';

const algorithms={compare,registerPair,compensateLight};
const profile={model:'opencv-pinhole',version:1,width:128,height:96,
  fx:110,fy:110,cx:64,cy:48,distortion:[.5,0,0,0,0],views:10,rms:.4};

function frame({width,height},pixel) {
  const data=new Uint8ClampedArray(4*width*height);
  for (let y=0;y<height;y++) for (let x=0;x<width;x++) {
    const rgb=pixel(x,y), i=4*(y*width+x);
    data.set(rgb,i);
    data[i+3]=rgb[3]??255;
  }
  return {width,height,data};
}

function board(dx=0,dy=0) {
  return frame({width:256,height:192},(x,y)=>{
    if (dx && x>=96 && x<114 && y>=84 && y<96) return [240,20,30];
    const i=Math.floor((x-dx)/17), j=Math.floor((y-dy)/13);
    const level=60+Math.abs(31*i*i+23*j*j+15*i*j)%100+(dx ? 60*x/256-20 : 0);
    return [level,level,level];
  });
}

test('profile must match the exact camera resolution and pass bounded, non-folding checks',()=>{
  const check=value=>calibrationProfile(value,128,96);
  const clean=check({...profile,localPath:'discard-me'});
  assert.deepEqual(clean,profile);
  assert.notEqual(clean.distortion,profile.distortion);
  for (const fields of [{model:'fisheye'},{version:2},{width:127},{height:97},
    {fx:0},{fy:Infinity},{cx:128},{cy:-1},{views:7},{views:8.5},{views:121},
    {rms:-1},{rms:1.01},{distortion:[0,0,0,0]},{distortion:[0,0,null,0,0]}]) {
    assert.throws(()=>check({...profile,...fields}));
  }
  assert.throws(()=>check({...profile,distortion:[-2,0,0,0,0]}),/折叠/);
  assert.throws(()=>check({...profile,distortion:[4,0,0,0,0]}),/有效画面/);
});

test('rectify follows OpenCV coefficient order and interpolates at integer-centered pixels',()=>{
  const p={...profile,fx:64,fy:48,distortion:[.2,-.1,.01,-.025,.08]};
  const a=frame(p,(x,y)=>[x,2*y,x===98 && y===74?255:0]);
  const before=a.data.slice();
  const image=rectify(a,p);
  const at=(x,y)=>image.data.slice(4*(p.width*y+x),4*(p.width*y+x+1));
  // Normalized (.5,.5) projects to (97.44,73.92). The blue impulse
  // contributes 255 * .44 * .92, while red and green encode position.
  assert.deepEqual([...at(96,72)],[97,148,103,255]);
  assert.deepEqual([...at(p.cx,p.cy)],[64,96,0,255]);
  assert.equal(image.valid[p.cy*p.width+p.cx],1);
  assert.equal(image.valid[0],0);
  assert.equal(at(0,0)[3],0);
  assert.deepEqual(a.data,before);
  assert.throws(()=>rectify({...a,data:a.data.slice(4)},p),RangeError);
});

test('zero distortion retains the final row and column and composites alpha over white',()=>{
  const p={...profile,distortion:[0,0,0,0,0]};
  const a=frame(p,(x,y)=>x+y?[x,y,99]:[12,0,40,0]);
  const r=rectify(a,p);
  assert.ok(r.valid.every(v=>v===1));
  assert.deepEqual([...r.data.slice(0,4)],[255,255,255,255]);
  assert.deepEqual(r.data.slice(4),a.data.slice(4));
  assert.equal(a.data[3],0);
});

test('no opt-in uses the original images and comparison, without correction metadata',()=>{
  const a=frame(profile,()=>[71,80,90]);
  const b=frame(profile,(x,y)=>x<15 && y<20?[200,30,20]:[71,80,90]);
  for (const structural of [true,false]) {
    const options={threshold:27,minArea:9,structural};
    const view=inspectBoards(a,b,options,{compare});
    assert.equal(view.reference,a);
    assert.equal(view.sample,b);
    assert.deepEqual(view.result,compare(a,b,options));
    assert.equal(view.result.boxes.length,1);
  }
});

test('low-confidence registration and lighting keep the baseline including a real change',()=>{
  const a=frame(profile,()=>[85,85,85]);
  const b=frame(profile,(x,y)=>x<16 && y<12?[30,189,50]:[95,95,95]);
  const options={registration:true,structural:false,minArea:8};
  for (const lighting of [false,true]) {
    const {result:{correction,...rest},reference,sample}=inspectBoards(a,b,{...options,lighting},algorithms);
    assert.equal(correction.registration.accepted,false);
    if (lighting) assert.equal(correction.lighting.applied,false);
    assert.deepEqual(rest,compare(a,b,options));
    assert.equal(rest.changedPixels,192);
    assert.equal(reference,a);
    assert.equal(sample,b);
  }
});

test('invalid lens borders cannot masquerade as registration features',()=>{
  const a=rectify(frame(profile,()=>[65,65,65]),profile);
  const b=rectify(frame(profile,()=>[120,120,120]),profile);
  assert.equal(registerPair(a,b).accepted,false);
  assert.throws(()=>registerPair(a,{...b,valid:b.valid.slice(1)}),TypeError);
  const left=board(), right=board(12,-8);
  for (const img of [left,right]) {
    img.valid=Uint8Array.from({length:img.width*img.height},(_,i)=>i%img.width>=18 && i>=18*img.width);
  }
  assert.deepEqual(registerPair(left,right).matrix,[1,0,12,0,1,-8]);
});

test('invalid borders stay excluded even when the baseline compensates global brightness',()=>{
  const a=frame(profile,()=>[65,65,65]);
  const b=frame(profile,()=>[120,120,120]);
  const valid=rectify(a,profile).valid;
  const fraction=valid.reduce((a,b)=>a+b,0)/valid.length;
  for (const structural of [true,false]) {
    const options={profile,threshold:15,minArea:1,structural};
    const {result}=inspectBoards(a,b,options,algorithms);
    assert.equal(result.correction.coordinates,'rectified-sample');
    assert.equal(result.correction.validFraction,fraction);
    assert.equal(result.changedPixels,0);
  }
});

test('pixel and block comparison both clip reported areas to the common valid mask',()=>{
  const a=frame({width:256,height:192},()=>[60,60,60]);
  const b=frame(a,(x,y)=> x<20 || (x>=44 && x<68 && y>=34 && y<54) ? [220,10,10] : [60,60,60]);
  const valid=Uint8Array.from({length:a.width*a.height},(_,i)=>i%a.width>=20);
  // The hole falls inside the defect at two positions, once per shifted view.
  valid[45*a.width+55]=0;
  for (const structural of [true,false]) {
    const result=compare(a,b,{threshold:12,minArea:1,valid,structural,fixedShift:{dx:2,dy:-4}});
    assert.deepEqual(result.boxes,[{x:44,y:34,w:24,h:20,area:478}]);
  }
  assert.throws(()=>compare(a,b,{valid:valid.slice(1)}),RangeError);
});

test('partially masked blocks average only pixels valid in both views after translation',()=>{
  const a=frame({width:256,height:192},()=>[60,60,60]);
  const b=frame(a,(x,y)=>x%2===0 && y%2===1 ? [220,10,10] : [60,60,60]);
  // Red samples shift onto invalid reference pixels. Averaging each image
  // over its own mask would turn these unpaired samples into false alarms.
  const valid=Uint8Array.from({length:a.width*a.height},(_,i)=>
    !(i%2===1 && Math.floor(i/a.width)%2===1));
  for (const structural of [true,false]) {
    const options={threshold:12,minArea:1,valid,structural,fixedShift:{dx:1,dy:0}};
    assert.equal(compare(a,b,options).changedPixels,0);
    assert.equal(compare(b,a,{...options,fixedShift:{dx:-1,dy:0}}).changedPixels,0);
  }
});

test('registration plus light fitting and light alone preserve a defect in sample coordinates',()=>{
  const a=board();
  for (const [dx,dy,registration] of [[12,-8,true],[-3,4,false]]) {
    const b=board(dx,dy), before=b.data.slice();
    const options={threshold:15,minArea:40,structural:false,registration,lighting:true};
    const {result}=inspectBoards(a,b,options,algorithms);
    const {correction:r}=result;
    assert.equal(r.coordinates,'sample');
    assert.equal(r.lighting.applied,true);
    assert.ok(Math.abs(r.lighting.gradientX-60)<1);
    assert.equal(r.validFraction,(256-Math.abs(dx))*(192-Math.abs(dy))/(256*192));
    if (registration) {
      assert.equal(r.registration.accepted,true);
      assert.deepEqual(r.matrix,[1,0,dx,0,1,dy]);
    }
    assert.deepEqual([result.dx,result.dy],registration?[0,0]:[dx,dy]);
    assert.deepEqual(result.boxes,[{x:96,y:84,w:18,h:12,area:216}]);
    assert.ok(compare(a,b,options).changedPixels>result.changedPixels);
    assert.deepEqual(b.data,before);
  }
});

test('fixedShift respects overlap, skips a second brightness offset and rejects unsafe indices',()=>{
  const a=frame({width:8,height:6},()=>[60,60,60]);
  const b=frame(a,()=>[80,80,80]);
  const options={threshold:10,minArea:1};
  assert.equal(compare(a,b,options).changedPixels,0);
  const result=compare(a,b,{...options,fixedShift:{dx:2,dy:-1}});
  assert.deepEqual(result.boxes,[{x:2,y:0,w:6,h:5,area:30}]);
  for (const fixedShift of [{dx:7,dy:0},{dx:0,dy:-6},{dx:.5,dy:0},{dy:1}])
    assert.throws(()=>compare(a,b,{fixedShift}),RangeError);
});
