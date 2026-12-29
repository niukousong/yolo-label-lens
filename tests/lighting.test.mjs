import test from 'node:test';
import assert from 'node:assert/strict';
import {compensateLight} from '../lighting.js';
import {compare} from '../diff.js';

function frame(width=256,height=192) {
  const data=new Uint8ClampedArray(4*width*height);
  for (let y=0;y<height;y++) {
    for (let x=0;x<width;x++) {
      const gray=28+((Math.floor(x/24)*37+Math.floor(y/16)*59)%130);
      data.set([gray+8,gray,gray-5,255],4*(y*width+x));
    }
  }
  return {width,height,data};
}

function light(a,gain,bias,gx=0,gy=0,tiltX=0,tiltY=0) {
  const {width,height,data}=a, out=data.slice();
  for (let y=0;y<height;y++) {
    for (let x=0;x<width;x++) {
      const u=(x+.5)/width-.5, v=(y+.5)/height-.5;
      for (let c=0;c<3;c++) {
        const i=4*(y*width+x)+c;
        out[i]=(gain+u*tiltX+v*tiltY)*data[i]+bias+gx*u+gy*v;
      }
    }
  }
  return {width,height,data:out};
}

function meanError(a,b,mask) {
  let count=0,error=0;
  for (let i=0;i<a.data.length;i++) {
    if (i%4!==3 && (!mask || mask[i>>2])) {
      error+=Math.abs(a.data[i]-b.data[i]);
      count++;
    }
  }
  return error/count;
}

test('correct strong brightening and dimming without changing sources or alpha',()=>{
  const a=frame();
  for (const [gain,bias] of [[1.65,15],[.53,8]]) {
    const b=light(a,gain,bias), before=a.data.slice(), sample=b.data.slice();
    const {image,stats}=compensateLight(a,b);
    assert.equal(stats.applied,true);
    assert.ok(Math.abs(stats.gain-gain)<.01 && Math.abs(stats.offset-bias)<.6);
    assert.ok(stats.after<.02*stats.before && stats.support>=.99);
    assert.ok(meanError(image,b)<.1);
    assert.ok(image.data.every((v,i)=>i%4!==3||v===255));
    assert.deepEqual(a.data,before);
    assert.deepEqual(b.data,sample);
  }
});

test('smooth gain and offset gradients reduce photometric errors and false change regions',()=>{
  const a=frame();
  const b=light(a,1.12,6,65,-35,.16,-.12);
  const {image,stats}=compensateLight(a,b);
  assert.ok(stats.applied);
  assert.ok(Math.abs(stats.gradientX-81)<1);
  assert.ok(Math.abs(stats.gradientY+47)<1);
  assert.ok(meanError(image,b)<.02*meanError(a,b));
  const opts={threshold:18,minArea:120,maxShift:0};
  assert.ok(compare(a,b,opts).boxes.length>0);
  assert.equal(compare(image,b,opts).boxes.length,0);
});

test('a localized part change survives robust exposure fitting',()=>{
  const a=frame(), b=light(a,1.27,-2,32,-12);
  const unchanged=new Uint8Array(a.width*a.height).fill(1);
  for (let y=70;y<130;y++) {
    for (let x=60;x<124;x++) {
      b.data.set([230,14,46],4*(a.width*y+x));
      unchanged[a.width*y+x]=0;
    }
  }
  const {image,stats}=compensateLight(a,b);
  assert.ok(stats.applied);
  assert.ok(meanError(image,b,unchanged)<.5);
  const regions=compare(image,b,{threshold:42,minArea:120,maxShift:0});
  assert.deepEqual(regions.boxes,[{x:60,y:70,w:64,h:60,area:64*60}]);
});

test('excluded pixels neither inform the fit nor receive correction',()=>{
  const a=frame(), b=light(a,.8,20,31,12);
  const mask=new Uint8Array(a.width*a.height);
  for (let y=0;y<a.height;y++) {
    for (let x=0;x<a.width;x++) {
      const k=y*a.width+x;
      if (x>=23 && x<210) mask[k]=1;
      else b.data.set([170,170,170],4*k);
    }
  }
  const {image,stats}=compensateLight(a,b,mask);
  assert.equal(stats.applied,true);
  assert.ok(meanError(image,b,mask)<.2);
  assert.ok(image.data.every((c,i)=>mask[i>>2]||c===a.data[i]));
});

test('neutral frames and unsupported corrections are no-ops with finite diagnostics',()=>{
  const a=frame(), low=light(a,.04,90), flat=light(a,0,70);
  const cases=[
    [a,a], [a,light(a,1,1)], [a,light(a,1,1000)],
    [low,light(low,1,35)], [flat,light(flat,1,20)], [a,light(a,-1,216)],
    [a,light(a,.7,10),new Uint8Array(a.width*a.height)],
    [frame(3,3),light(frame(3,3),1,22)]
  ];
  for (const [u,v,mask] of cases) {
    const {image,stats}=compensateLight(u,v,mask);
    assert.equal(stats.applied,false);
    assert.deepEqual(image,u);
    assert.ok(Object.values(stats).every(v=>typeof v==='boolean'||Number.isFinite(v)));
  }
});

test('invalid buffer types, shapes, masks and image sizes fail before estimation',()=>{
  const a=frame(32,48);
  assert.throws(()=>compensateLight(a,frame(48,32)),RangeError);
  assert.throws(()=>compensateLight({...a,data:new Uint8Array(a.data.length)},a),RangeError);
  assert.throws(()=>compensateLight(a,a,new Uint8Array(0)),RangeError);
  assert.throws(()=>compensateLight(a,a,new Int32Array(a.width*a.height)),RangeError);
  assert.throws(()=>compensateLight(frame(4097,1),a),RangeError);
});
