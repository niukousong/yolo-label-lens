// Position-independent descriptors for *registered* pairs. The model never
// receives filenames, box centers, image content or per-board color profiles.
const dimensions=14, minScale=.025, maxRows=50000;
const clamp=(x,limit)=>Math.min(limit,Math.max(-limit,x));

function checkFrame(frame) {
  const {width,height,data,valid}=frame??{};
  if (!Number.isInteger(width)||!Number.isInteger(height)||width<1||height<1||
      Math.max(width,height)>4096||width*height>2_000_000||
      !(data instanceof Uint8ClampedArray)||data.length!==4*width*height||
      (valid!=null&&(!(valid instanceof Uint8Array)||valid.length!==width*height)))
    throw TypeError('区域排序需要尺寸正确的 RGBA8 图像与有效区域。');
}

function luminance(data,i) {
  return (77*data[i]+150*data[i+1]+29*data[i+2])/(256*255);
}

function moments() {
  return {count:0,ref:0,test:0,rr:0,tt:0,diff:0,square:0,chroma:0,
    edges:0,refEdge:0,testEdge:0,disagreement:0};
}

export function regionFeatures(reference,sample,box) {
  checkFrame(reference);
  checkFrame(sample);
  const {width,height,data:a}=reference, b=sample.data;
  if (sample.width!==width || sample.height!==height)
    throw RangeError('排序前请将两张图对齐到同一尺寸。');
  const {x,y,w,h,area}=box??{};
  if (![x,y,w,h,area].every(Number.isSafeInteger)||x<0||y<0||w<1||h<1||
      x+w>width||y+h>height||area<1||area>w*h)
    throw RangeError('候选框范围或面积无效。');

  const inner=moments(), halo=moments();
  const good=p=>(!reference.valid||reference.valid[p])&&(!sample.valid||sample.valid[p])&&
    a[4*p+3]===255&&b[4*p+3]===255;
  function edge(p,ra,rb) {
    if (!good(p)) return;
    const u=luminance(a,p*4)-ra, v=luminance(b,p*4)-rb;
    inner.refEdge+=Math.abs(u);
    inner.testEdge+=Math.abs(v);
    inner.disagreement+=Math.abs(u-v);
    inner.edges++;
  }

  // One 32×32 grid and four disjoint 16×16 context strips at most. Weight
  // the strips by sampled area so narrow borders do not dominate the halo.
  function patch(m,left,top,right,bottom,limit) {
    const dx=right-left,dy=bottom-top;
    if (dx<=0||dy<=0) return;
    const nx=Math.min(dx,limit),ny=Math.min(dy,limit),weight=dx*dy/(nx*ny);
    for (let j=0;j<ny;j++) {
      const v=top+Math.floor((j+.5)*dy/ny);
      for (let k=0;k<nx;k++) {
        const u=left+Math.floor((k+.5)*dx/nx),p=v*width+u,i=4*p;
        if (!good(p)) continue;
        const ra=luminance(a,i),rb=luminance(b,i);
        const r=b[i]-a[i],g=b[i+1]-a[i+1],blue=b[i+2]-a[i+2];
        const d=Math.max(Math.abs(r),Math.abs(g),Math.abs(blue))/255;
        m.count+=weight;
        m.ref+=weight*ra;
        m.test+=weight*rb;
        m.diff+=weight*d;
        if (m===halo) continue;
        m.rr+=weight*ra*ra;
        m.tt+=weight*rb*rb;
        m.square+=weight*d*d;
        m.chroma+=weight*(Math.max(r,g,blue)-Math.min(r,g,blue))/510;
        if (u+1<width) edge(p+1,ra,rb);
        if (v+1<height) edge(p+width,ra,rb);
      }
    }
  }
  patch(inner,x,y,x+w,y+h,32);
  const pad=Math.max(3,Math.ceil(Math.min(w,h)/4));
  const left=Math.max(0,x-pad),right=Math.min(width,x+w+pad);
  patch(halo,left,Math.max(0,y-pad),right,y,16);
  patch(halo,left,y+h,right,Math.min(height,y+h+pad),16);
  patch(halo,left,y,x,y+h,16);
  patch(halo,x+w,y,right,y+h,16);

  const n=inner.count||1, e=inner.edges||1;
  const ref=inner.ref/n,test=inner.test/n,d=inner.diff/n;
  const refStd=Math.sqrt(Math.max(0,inner.rr/n-ref*ref));
  const testStd=Math.sqrt(Math.max(0,inner.tt/n-test*test));
  const re=inner.refEdge/e,te=inner.testEdge/e;
  const outer=halo.count?halo.diff/halo.count:d;
  const isolation=inner.count?(d-outer)/(d+outer+.03):0;
  const separation=halo.count&&inner.count?
    Math.abs(ref-halo.ref/halo.count)-Math.abs(test-halo.test/halo.count):0;
  return [
    (w*h/(width*height))**.25, Math.min(w,h)/Math.max(w,h), area/(w*h),
    d, d/(Math.sqrt(inner.square/n)+.02), inner.chroma/n, test-ref,
    re, (re-te)/(re+te+.04), inner.disagreement/e/(re+te+.04),
    refStd, refStd-testStd, isolation, separation
  ].map(v=>clamp(v,1));
}

function vector(a,lo,hi) {
  if (!Array.isArray(a)||a.length!==dimensions) throw TypeError('区域排序向量维度无效。');
  const out=[];
  for (let i=0;i<dimensions;i++) {
    const x=a[i];
    if (!Number.isFinite(x)||x<lo||x>hi) throw RangeError('区域排序参数超出范围。');
    out.push(x);
  }
  return out;
}

const isTask=task=>task==='general'||task==='missing';
function counts(positive,negative) {
  if (![positive,negative].every(n=>Number.isSafeInteger(n)&&n>=3)||positive+negative>maxRows)
    throw RangeError('每类至少需要 3 个正例和 3 个负例，总数最多 50000 个。');
}

// Explicit allowlist, including defensive copies of every numeric array.
export function validateRanker(value) {
  const {version,model,task,positive,negative,mean,scale,weights,bias}=value??{};
  if (version!==1||model!=='region-logit'||!isTask(task))
    throw Error('请使用 v1 区域排序模型。');
  counts(positive,negative);
  if (!Number.isFinite(bias)||Math.abs(bias)>8) throw Error('排序模型截距无效。');
  return {version,model,task,positive,negative,mean:vector(mean,-1,1),
    scale:vector(scale,minScale,1),weights:vector(weights,-8,8),bias};
}

const sigmoid=s=>1/(1+Math.exp(-s));
const standard=(x,mean,scale)=>clamp((x-mean)/scale,4);

// Class-balanced L2 logistic regression. The signal is review priority,
// not a calibrated probability of a physical fault. Neither task filters boxes.
export function fitRanker(rows,task) {
  if (!isTask(task)) throw Error('请选择通用或缺件排序任务。');
  if (!Array.isArray(rows)||rows.length>maxRows) throw RangeError('排序样本列表无效或过长。');
  const n=rows.length;
  const a=new Float64Array(n*dimensions), labels=new Uint8Array(n);
  let positive=0;
  for (let i=0;i<n;i++) {
    const {features,label}=rows[i]??{};
    if (!['missing','other','background'].includes(label)) throw Error('未知的区域排序标签。');
    labels[i]=+(task==='general'?label!=='background':label==='missing');
    positive+=labels[i];
    a.set(vector(features,-1,1),i*dimensions);
  }
  const negative=n-positive;
  counts(positive,negative);
  const mass=Float64Array.from(labels,y=>.5/(y?positive:negative));
  const mean=[],scale=[],weights=new Array(dimensions).fill(0);
  for (let j=0;j<dimensions;j++) {
    let m=0,v=0;
    for (let i=0;i<n;i++) m+=mass[i]*a[i*dimensions+j];
    m=clamp(m,1);
    for (let i=0;i<n;i++) v+=mass[i]*(a[i*dimensions+j]-m)**2;
    const s=Math.min(1,Math.max(minScale,Math.sqrt(v)));
    mean.push(m);
    scale.push(s);
    for (let i=0;i<n;i++) a[i*dimensions+j]=standard(a[i*dimensions+j],m,s);
  }

  // Weighted mean squared length <= dimensions after standardization.
  // Sigmoid slope <= 1/4, giving a conservative fixed full-batch step.
  const lambda=.15,step=1/(.25*(dimensions+1)+lambda);
  const gradient=new Float64Array(dimensions);
  let bias=0;
  for (let t=0;t<120;t++) {
    gradient.fill(0);
    let db=0;
    for (let i=0;i<n;i++) {
      let s=bias;
      const offset=i*dimensions;
      for (let j=0;j<dimensions;j++) s+=a[offset+j]*weights[j];
      const error=mass[i]*(sigmoid(s)-labels[i]);
      db+=error;
      for (let j=0;j<dimensions;j++) gradient[j]+=error*a[offset+j];
    }
    bias-=step*db;
    let change=Math.abs(db);
    for (let j=0;j<dimensions;j++) {
      const g=gradient[j]+lambda*weights[j];
      weights[j]-=step*g;
      change=Math.max(change,Math.abs(g));
    }
    if (change<1e-7) break;
  }
  return validateRanker({version:1,model:'region-logit',task,positive,negative,mean,scale,weights,bias});
}

export function scoreRegion(model,features) {
  const {mean,scale,weights,bias}=validateRanker(model);
  const values=vector(features,-1,1);
  let score=bias;
  for (let i=0;i<dimensions;i++) score+=weights[i]*standard(values[i],mean[i],scale[i]);
  return sigmoid(score);
}
