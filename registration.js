// Rigid registration of two views of a planar object. Pixel centers start at
// (0,0). Estimates pose only; interpolation of the source is left to the caller.
// Reject weak, ambiguous or out-of-range fits instead of extrapolating a pose.
const DEG = Math.PI / 180;
const rejected = reason => ({accepted:false, matrix:[1,0,0,0,1,0], reason});

function pyramid({data, width, height, valid}) {
  let gray = new Float32Array(width * height);
  for (let i=0; i<gray.length; i++) {
    const j=4*i;
    gray[i] = (77*data[j] + 150*data[j+1] + 29*data[j+2]) / 256;
  }
  // A rectification border is not a feature of the board. NaN propagates
  // through averaging, excluding any coarse pixel with an invalid source.
  if (valid) for (let i=0; i<gray.length; i++) if (!valid[i]) gray[i]=NaN;
  const levels = [{gray,width,height}];
  while (Math.max(width,height)>144 && Math.min(width,height)>=60) {
    const w = width>>1, h = height>>1;
    const next = new Float32Array(w*h);
    for (let y=0; y<h; y++) {
      for (let x=0; x<w; x++) {
        const i = 2*(y*width+x);
        next[y*w+x] = .25*(gray[i]+gray[i+1]+gray[i+width]+gray[i+width+1]);
      }
    }
    gray = next;
    width = w;
    height = h;
    levels.push({gray,width,height});
  }
  return levels;
}

// Signed Sobel gradients suppress brightness offsets. A smooth magnitude cap
// limits the influence of specular highlights and very strong edges.
function gradients({gray:g,width:w,height:h}) {
  const gx = new Float32Array(w*h), gy = new Float32Array(w*h);
  for (let y=1; y<h-1; y++) {
    for (let i=y*w+1; i<(y+1)*w-1; i++) {
      const a = g[i+w+1]-g[i-w-1], b = g[i+w-1]-g[i-w+1];
      const x = a-b+2*(g[i+1]-g[i-1]), v = a+b+2*(g[i+w]-g[i-w]);
      if (!Number.isFinite(g[i]+x+v)) continue; // whole 3 × 3 stencil must be valid
      const scale = 1/Math.sqrt(x*x+v*v+80*80);
      gx[i] = x*scale;
      gy[i] = v*scale;
    }
  }
  return {gx,gy,w,h};
}

// One strong edge per tile keeps the search cost bounded. Require edges in
// two directions: a single line cannot constrain translation along the line.
function anchors({gx,gy,w,h},cx,cy, threshold=.94) {
  const step = Math.ceil(Math.sqrt(w*h/1800));
  const points = [];
  let xx=0, xy=0, yy=0;
  let left=w, top=h, right=0, bottom=0;
  for (let y=1; y<h-1; y+=step) {
    const endY = Math.min(y+step,h-1);
    for (let x=1; x<w-1; x+=step) {
      const endX = Math.min(x+step,w-1);
      let peak=threshold, best=0;
      for (let v=y; v<endY; v++) {
        for (let i=v*w+x; i<v*w+endX; i++) {
          const power = gx[i]*gx[i]+gy[i]*gy[i];
          if (power>peak) { peak=power; best=i; }
        }
      }
      if (!best) continue;
      const a=gx[best], b=gy[best];
      const px=best%w, py=Math.floor(best/w);
      points.push(px-cx, py-cy, a, b);
      left=Math.min(left,px);
      right=Math.max(right,px);
      top=Math.min(top,py);
      bottom=Math.max(bottom,py);
      xx+=a*a;
      xy+=a*b;
      yy+=b*b;
    }
  }
  if (points.length<4*48 && threshold>.53) return anchors({gx,gy,w,h},cx,cy,.53);
  if (points.length<4*24 || right-left<w*.2 || bottom-top<h*.2 ||
      xx*yy-xy*xy<.035*(xx+yy)**2) return null;
  return Float32Array.from(points);
}

function score(points, {gx,gy,w,h}, tx,ty,c,s) {
  let match=0;
  for (let i=0; i<points.length; i+=4) {
    const x=points[i], y=points[i+1];
    const u=c*x-s*y+tx, v=s*x+c*y+ty;
    if (u<1 || v<1 || u>=w-2 || v>=h-2) continue;
    const j=(v|0)*w+(u|0), fx=u-(u|0), fy=v-(v|0);
    const p=(1-fx)*(1-fy), q=fx*(1-fy), r=(1-fx)*fy, t=fx*fy;
    const a=p*gx[j]+q*gx[j+1]+r*gx[j+w]+t*gx[j+w+1];
    const b=p*gy[j]+q*gy[j+1]+r*gy[j+w]+t*gy[j+w+1];
    const dx=points[i+2], dy=points[i+3];
    match+=(c*dx-s*dy)*a+(s*dx+c*dy)*b;
  }
  return 4*match/points.length;
}

function search(points, target, cx, cy, pose, nx, ny, nr, step, da, coarse=false) {
  let best={score:-Infinity};
  const candidates=coarse ? [] : null;
  for (let k=-nr; k<=nr; k++) {
    const angle=pose.angle+k*da, c=Math.cos(angle), s=Math.sin(angle);
    for (let y=-ny; y<=ny; y++) {
      for (let x=-nx; x<=nx; x++) {
        const dx=pose.dx+x*step, dy=pose.dy+y*step;
        const value = score(points,target,cx+dx,cy+dy,c,s);
        if (coarse) candidates.push({dx,dy,score:value});
        if (value>best.score) best={dx,dy,angle,score:value};
      }
    }
  }
  // A remote peak almost as strong as the winner is typical of repeating
  // patterns. A subpixel refinement cannot resolve that ambiguity.
  if (coarse && candidates.some(p=>p.score>=best.score-.04 &&
      (p.dx-best.dx)**2+(p.dy-best.dy)**2>=9)) return null;
  return best;
}

// Validate the entire overlap, independently of the sparse edge locations.
// This catches cases where a repeated grid aligns one component pitch away.
function agreement(ref, sample, [a,b,c,d,e,f]) {
  const {width:w,height:h}=ref;
  const step=Math.ceil(Math.sqrt(w*h/20000));
  let sumX=0,sumY=0,xx=0,xy=0,yy=0,n=0;
  for (let y=0; y<h; y+=step) {
    for (let x=0; x<w; x+=step) {
      const u=Math.round(a*x+b*y+c), v=Math.round(d*x+e*y+f);
      if (u<0 || v<0 || u>=w || v>=h) continue;
      const p=ref.gray[y*w+x], q=sample.gray[v*w+u];
      if (!Number.isFinite(p+q)) continue;
      sumX+=p;
      sumY+=q;
      xx+=p*p;
      xy+=p*q;
      yy+=q*q;
      n++;
    }
  }
  const variance=(n*xx-sumX*sumX)*(n*yy-sumY*sumY);
  return variance>0 ? (n*xy-sumX*sumY)/Math.sqrt(variance) : 0;
}

export function registerPair(reference, sample) {
  for (const {width:w,height:h,data,valid} of [reference,sample]) {
    if (!Number.isInteger(w) || !Number.isInteger(h) || w<1 || h<1 || w>4096 || h>4096 || w*h>2000000)
      throw RangeError('配准图像尺寸无效或超限。');
    if (!(data instanceof Uint8ClampedArray) || data.length!==4*w*h)
      throw TypeError('配准需要与尺寸匹配的 RGBA8 图像。');
    if (valid!=null && (!(valid instanceof Uint8Array) || valid.length!==w*h))
      throw TypeError('配准的有效区域掩码尺寸不一致。');
  }
  const {width,height}=reference;
  if (width!==sample.width || height!==sample.height) throw RangeError('配准图像尺寸必须相同。');
  const size=Math.max(width,height);
  if (Math.min(width,height)<32 || Math.min(width,height)*5<size) return rejected('画幅过小或过窄');
  const ref=pyramid(reference), test=pyramid(sample);
  let pose={dx:0,dy:0,angle:0}, support=0, quality=0;
  for (let level=ref.length-1; level>=0; level--) {
    const scale=2**level;
    // The original image center is preserved even if a pyramid level drops
    // a final odd row or column during averaging.
    const cx=(width/scale-1)/2, cy=(height/scale-1)/2;
    const points=anchors(gradients(ref[level]),cx,cy);
    if (!points) return rejected('缺少多方向边缘');
    const target=gradients(test[level]);
    const da=Math.min(DEG,2*scale/size);
    if (level===ref.length-1) {
      pose=search(points,target,cx,cy,pose,Math.ceil(.06*width/scale),
        Math.ceil(.06*height/scale),Math.ceil(6*DEG/da),1,da,true);
      if (!pose) return rejected('存在多个近似位移解');
    } else {
      pose=search(points,target,cx,cy,{...pose,dx:pose.dx*2,dy:pose.dy*2},2,2,2,1,da);
    }
    if (level===0) {
      for (const step of [.5,.25,.125])
        pose=search(points,target,cx,cy,pose,2,2,2,step,da*step);
    }
    if (level<=2) quality=Math.max(quality,pose.score);
    support=points.length/4;
  }
  const {dx,dy,angle}=pose;
  if (quality<.4 || pose.score<.18) return rejected('边缘匹配不足');
  if (Math.abs(dx)>.06*width || Math.abs(dy)>.06*height || Math.abs(angle)>5.5*DEG)
    return rejected('位移或转角超限');
  const c=Math.cos(angle), s=Math.sin(angle), x=(width-1)/2, y=(height-1)/2;
  const matrix=[c,-s||0,dx+(1-c)*x+s*y,s||0,c,dy+(1-c)*y-s*x];
  if (agreement(ref[0],test[0],matrix)<.42) return rejected('重叠区域亮度分布不一致');
  return {accepted:true,matrix,reason:'',dx,dy,angleDeg:angle/DEG,score:pose.score,support};
}
