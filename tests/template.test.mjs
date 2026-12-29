import test from 'node:test';
import assert from 'node:assert/strict';
import {buildTemplate} from '../template.js';
import {registerPair} from '../registration.js';
import {prepareTemplate} from '../camera.js';

function frame(width,height,color,valid) {
  const data=new Uint8ClampedArray(width*height*4);
  for (let p=0;p<width*height;p++) {
    const value=typeof color==='function'?color(p%width,Math.floor(p/width)):color;
    const rgb=typeof value==='number'?[value,value,value]:value;
    data.set([...rgb,valid && !valid[p]?0:255],4*p);
  }
  return {width,height,data,valid:valid?Uint8Array.from(valid):undefined};
}
const pixel=value=>frame(1,1,value);

// Test the statistics in isolation, then the real camera pipeline below.
function warp(reference) {
  const mask=reference.valid??new Uint8Array(reference.width*reference.height).fill(1);
  return {reference,mask};
}

const identity={registerPair:()=>({accepted:true,matrix:[1,0,0,0,1,0]}),warp};

test('RGB median and robust spread keep the channels of each observation paired',()=>{
  const frames=[[10,40,90],[13,43,85],[255,0,255]].map(pixel);
  const before=structuredClone(frames);
  const {image,spread,stats}=buildTemplate(frames[0],frames.slice(1),identity);
  assert.deepEqual([...image.data],[13,40,90,255]);
  assert.deepEqual([...spread],[5]);
  assert.deepEqual(stats,{supplied:3,used:3,rejected:[],validFraction:1});
  image.data.fill(0);
  assert.deepEqual(frames,before);
});

test('an even number of captures requires strict majority and rounds half bytes up',()=>{
  const frames=[
    frame(5,1,10,[1,1,0,1,1]),frame(5,1,13,[1,1,1,1,0]),
    frame(5,1,16,[1,0,1,1,0]),frame(5,1,18,[0,0,1,1,0])
  ];
  const {image,spread,stats}=buildTemplate(frames[0],frames.slice(1),identity);
  assert.deepEqual([...image.valid],[1,0,0,1,0]);
  assert.equal(stats.validFraction,.4);
  assert.deepEqual([...image.data],[13,13,13,255, 0,0,0,0, 0,0,0,0, 15,15,15,255, 0,0,0,0]);
  assert.deepEqual([...spread],[3,0,0,3,0]);
});

test('exact duplicates and rejected poses cannot weight the template or leak file details',()=>{
  const a=pixel(33), b=pixel(41), c=pixel(54), bad=pixel(130);
  bad.path='not-for-export';
  let calls=0;
  const out=buildTemplate(a,[structuredClone(a),b,bad,b,c],{
    registerPair:(extra,anchor)=>{
      assert.equal(anchor,a);
      calls++;
      return extra===bad?{accepted:false,reason:'边缘匹配不足'}:identity.registerPair();
    },warp
  });
  assert.equal(calls,3);
  assert.deepEqual(out.stats,{supplied:6,used:3,validFraction:1,rejected:[
    {index:1,reason:'重复良品图'},{index:3,reason:'边缘匹配不足'},{index:4,reason:'重复良品图'}
  ]});
  assert.deepEqual([...out.image.data],[41,41,41,255]);
  assert.equal(out.spread[0],8);
});

test('all supported stack sizes and masks agree with a simple sorted median oracle',()=>{
  const median=values=>{
    const a=values.sort((a,b)=>a-b);
    return Math.round((a[Math.floor((a.length-1)/2)]+a[Math.floor(a.length/2)])/2);
  };
  let state=17;
  const random=()=>((state=Math.imul(state,1664525)+1013904223)>>>24);
  const frames=Array.from({length:9},(_,k)=>frame(19,7,()=>[random(),random(),random()],
    Array.from({length:133},()=>k===0 || random()>81)));
  for (let n=3;n<=9;n++) {
    const {image,spread}=buildTemplate(frames[0],frames.slice(1,n),identity);
    for (let p=0;p<133;p++) {
      const available=frames.slice(0,n).filter(f=>f.valid[p]);
      assert.equal(image.valid[p],+(available.length>n/2));
      if (!image.valid[p]) continue;
      const rgb=[0,1,2].map(c=>median(available.map(f=>f.data[4*p+c])));
      assert.deepEqual([...image.data.subarray(4*p,4*p+3)],rgb);
      assert.equal(spread[p],median(available.map(f=>
        Math.max(...rgb.map((v,c)=>Math.abs(v-f.data[4*p+c]))))));
    }
  }
});

test('real registration maps each shifted synthetic view onto the anchor',()=>{
  const board=(dx,dy)=>frame(256,192,(x,y)=>{
    const a=Math.floor((x-dx)/7),b=Math.floor((y-dy)/9);
    return (a*73+b*47+a*b*157)&255;
  });
  const anchor=board(0,0);
  const out=prepareTemplate(anchor,[board(3,-2),board(-4,1)],null,{registerPair,buildTemplate});
  assert.equal(out.stats.used,3);
  assert.ok(out.stats.validFraction>.99 && out.stats.validFraction<1);
  assert.ok(out.spread.every(v=>v===0));
  for (let p=0;p<out.image.valid.length;p++) if (out.image.valid[p])
    assert.equal(out.image.data[4*p],anchor.data[4*p]);
});

test('refuse malformed inputs, insufficient independent captures and missing support',()=>{
  const a=pixel(10), b=pixel(20), c=pixel(30);
  const transparent=pixel(10);
  transparent.data[3]=130;
  for (const extras of [null,[b],Array(9).fill(c)])
    assert.throws(()=>buildTemplate(a,extras,identity),RangeError);
  for (const invalid of [{...c,width:4097},{...c,width:1.2},{...c,height:3000000},
    {...c,data:new Uint8Array(4)},{...c,valid:new Uint8Array(0)},transparent]) {
    assert.throws(()=>buildTemplate(invalid,[b,c],identity));
  }
  assert.throws(()=>buildTemplate(a,[b,frame(2,1,30)],identity),/尺寸/);
  assert.throws(()=>buildTemplate(a,[b,a],identity),/至少 3 张/);
  assert.throws(()=>buildTemplate(a,[b,c],{registerPair:()=>({accepted:false}),warp}),/至少 3 张/);
  assert.throws(()=>buildTemplate(a,[b,c],{...identity,warp:()=>({reference:b,mask:new Uint8Array(0)})}),/尺寸/);
  assert.throws(()=>buildTemplate(a,[b,c],{...identity,warp:()=>({reference:b,mask:new Uint8Array(1)})}),/有效区域/);
});
