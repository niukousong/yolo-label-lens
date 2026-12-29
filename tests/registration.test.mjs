import test from 'node:test';
import assert from 'node:assert/strict';
import {registerPair} from '../registration.js';

const identity = [1,0,0,0,1,0];
function frame(w,h,level) {
  const data = new Uint8ClampedArray(w*h*4);
  for (let y=0; y<h; y++) {
    for (let x=0; x<w; x++) {
      const i = 4*(x+y*w);
      data[i]=data[i+1]=data[i+2]=level(x,y);
      data[i+3]=255;
    }
  }
  return {width:w,height:h,data};
}

// Render the geometry directly in each camera pose. No test image is obtained
// by running the same transformation code used by the implementation.
function board(w,h,{dx=0,dy=0,angle=0,light=0,missing=false}={}) {
  const rad = angle*Math.PI/180, c=Math.cos(rad), s=Math.sin(rad);
  const cx=(w-1)/2, cy=(h-1)/2;
  let seed=123;
  const levels=Array.from({length:108},()=>{
    seed=(Math.imul(seed,1664525)+1013904223)>>>0;
    return 36+Math.floor(seed*170/2**32);
  });
  return frame(w,h,(x,y)=>{
    const X=x-dx-cx, Y=y-dy-cy;
    const u=12*(c*X+s*Y+cx)/w, v=9*(c*Y-s*X+cy)/h;
    const i=Math.floor(u), j=Math.floor(v), value=levels[i+12*j];
    const filled = u>.8 && v>.8 && u<11.2 && v<8.2 && u-i>.2 &&
      v-j>.25 && value>90 && !(missing && i<5 && j<5);
    return (filled?value:36)+light*(x/w+y/h)/2;
  });
}

function reject(a,b) {
  const result=registerPair(a,b);
  assert.equal(result.accepted,false);
  assert.deepEqual(result.matrix,identity);
  assert.ok(result.reason);
}

test('matrix maps reference centers to the sample under translation and clockwise rotation',()=>{
  const w=501,h=335,cx=(w-1)/2,cy=(h-1)/2;
  const a=board(w,h);
  for (const [dx,dy,angle] of [[-25,16,3.75],[25,-16,-5],[0,0,0]]) {
    const b=board(w,h,{dx,dy,angle,light:30,missing:true});
    const before=b.data.slice(), r=registerPair(a,b);
    assert.equal(r.accepted,true,r.reason);
    const [m,n,x,p,q,y]=r.matrix;
    assert.ok(Math.abs(m*q-n*p-1)<1e-10);
    const c=Math.cos(angle*Math.PI/180), s=Math.sin(angle*Math.PI/180);
    for (const [u,v] of [[0,0],[w-1,h-1],[cx,cy]]) {
      const ex=c*(u-cx)-s*(v-cy)+cx+dx, ey=s*(u-cx)+c*(v-cy)+cy+dy;
      assert.ok(Math.hypot(m*u+n*v+x-ex,p*u+q*v+y-ey)<1,'less than one pixel at corners and center');
    }
    assert.deepEqual(b.data,before);
  }
});

test('unchanged textured input stays fixed; rigid motion can exceed the six-pixel baseline',()=>{
  const a=board(321,255);
  assert.deepEqual(registerPair(a,a).matrix,identity);
  const shifted=board(321,255,{dx:14,dy:-11,light:45});
  assert.deepEqual(registerPair(a,shifted).matrix,[1,0,14,0,1,-11]);
});

test('rejects weak, one-directional and localized features',()=>{
  const a=board(200,150);
  for (const image of [frame(200,150,()=>127),frame(200,150,x=>x>90?240:20),
    frame(200,150,(x,y)=>x>72 && x<90 && y>50 && y<72 ? ((x^y)%7)*30 : 20)]) {
    reject(image,image);
    reject(a,image);
  }
});

test('periodic grids, excessive rotation and shifts outside the search range do not produce a transform',()=>{
  const grid=(x,y)=>((Math.floor(x/8)+Math.floor(y/8))&1)*220;
  reject(frame(512,384,grid),frame(512,384,(x,y)=>grid(x-6,y-3)));
  const a=board(501,335);
  reject(a,board(501,335,{angle:7}));
  reject(a,board(501,335,{dx:40}));
});

test('incompatible dimensions, invalid buffers, very narrow or tiny frames are handled safely',()=>{
  const a=board(40,44);
  assert.throws(()=>registerPair(a,board(41,44)),RangeError);
  assert.throws(()=>registerPair(a,{...a,data:a.data.subarray(4)}),TypeError);
  assert.throws(()=>registerPair({...a,width:4097},a),RangeError);
  for (const b of [board(31,31),board(460,48)]) reject(b,b);
});
