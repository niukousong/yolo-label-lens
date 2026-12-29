// Match a registered reference to the sample without fitting individual parts.
// Global planes for gain & offset are shared by R, G and B. They cannot follow
// small defects or a sharp shadow. All quantities refer to decoded 8-bit RGB.
const level = 100;
const terms = 6;
const round = x => Math.round(x * 1000) / 1000;

function validate({width, height, data} = {}) {
  if (![width, height].every(v=>Number.isInteger(v) && v>0 && v<=4096) ||
      width*height>2_000_000 || !(data instanceof Uint8ClampedArray) || data.length!==4*width*height)
    throw RangeError('光照补偿需要有效的 RGBA8 图像，最多 200 万像素，长边最多 4096 像素。');
}

function observations(a,b,mask) {
  const {width:w,height:h}=a;
  const step=Math.ceil(Math.sqrt(w*h/14000));
  const rows=[];
  // Slight deterministic jitter avoids sampling just one phase of a regular grid.
  let state=17, total=0;
  const pick = range => ((state=Math.imul(1664525,state)+1013904223>>>0)/4294967296*range)|0;
  for (let y=0;y<h;y+=step) {
    for (let x=0;x<w;x+=step) {
      total++;
      const u=x+pick(Math.min(w-x,step)), v=y+pick(Math.min(h-y,step));
      const index=v*w+u;
      if (mask && !mask[index]) continue;
      const i=4*index;
      let left=0, right=0, clipped=false;
      for (let c=i;c<i+3;c++) {
        const r=a.data[c], s=b.data[c];
        if (r<3 || s<3 || r>252 || s>252) clipped=true;
        left+=r;
        right+=s;
      }
      if (clipped) continue;
      const px=(u+.5)/w-.5, py=(v+.5)/h-.5;
      const t=left/(3*level)-1;
      rows.push({f:[1,px,py,t,t*px,t*py],delta:(right-left)/3});
    }
  }
  return {rows,total};
}

function predict(row,p) {
  let value=0;
  for (let i=0;i<terms;i++) value+=p[i]*row.f[i];
  return value;
}

function fit(rows,previous,scale) {
  const normal=Array.from({length:terms},()=>new Float64Array(terms+1));
  let used=0;
  for (const row of rows) {
    const {f,delta}=row;
    const t=previous ? (predict(row,previous)-delta)/scale : 0;
    const weight=1/(1+t*t);
    used+=weight;
    for (let i=0;i<terms;i++) {
      const a=normal[i], v=weight*f[i];
      for (let j=0;j<terms;j++) a[j]+=v*f[j];
      a[terms]+=v*delta;
    }
  }
  // Mild preference for a global gain, especially in nearly uniform corners.
  normal[4][4]+=used*.0002;
  normal[5][5]+=used*.0002;
  // Solve the small normal equations by triangular elimination. A small pivot
  // means exposure and the spatial gradient cannot be separated reliably.
  for (let i=0;i<terms;i++) {
    const a=normal[i];
    // Require at least 10 gray levels of residual contrast independent of x,y.
    if (a[i]<(i===3 ? .01 : .0005)*used) return null;
    for (let j=i+1;j<terms;j++) {
      const b=normal[j], m=b[i]/a[i];
      for (let k=i;k<=terms;k++) b[k]-=m*a[k];
    }
  }
  const p=new Float64Array(terms);
  for (let i=terms-1;i>=0;i--) {
    let v=normal[i][terms];
    for (let j=i+1;j<terms;j++) v-=p[j]*normal[i][j];
    p[i]=v/normal[i][i];
  }
  return p;
}

export function compensateLight(reference,sample,mask) {
  validate(reference);
  validate(sample);
  const {width,height,data}=reference;
  if (width!==sample.width || height!==sample.height ||
      (mask!=null && (!(mask instanceof Uint8Array) || mask.length!==width*height)))
    throw RangeError('光照补偿要求图像与有效区域掩码尺寸一致。');
  const image={width,height,data:data.slice()};
  const stats={applied:false,gain:1,offset:0,gradientX:0,gradientY:0,before:0,after:0,support:0};
  const result={image,stats};
  const {rows,total}=observations(reference,sample,mask);
  if (rows.length<120 || rows.length<total*.3) return result;

  const training=[],validation=[];
  rows.forEach((row,i)=>(i%5 ? training : validation).push(row));
  let p=null;
  for (const scale of [40,24,12,8,6]) {
    p=fit(training,p,scale);
    if (!p) return result;
  }
  const gain=1+p[3]/level, offset=p[0]-p[3];
  const tiltX=p[1]-p[4], tiltY=p[2]-p[5];
  const gainSpan=(Math.abs(p[4])+Math.abs(p[5]))/(2*level);
  if (gain-gainSpan<.35 || gain+gainSpan>2.4 || Math.abs(offset)>.4*255 ||
      Math.abs(offset)+.5*(Math.abs(tiltX)+Math.abs(tiltY))>135) return result;

  // Reserve every fifth observation to check support away from the fit. Capped
  // absolute error prevents a few large defect residuals from driving acceptance.
  let before=0, after=0, support=0;
  for (const row of validation) {
    const error=Math.abs(row.delta-predict(row,p));
    before+=Math.min(40,Math.abs(row.delta));
    after+=Math.min(40,error);
    if (error<=16) support++;
  }
  const n=validation.length;
  stats.before=stats.after=round(before/n);
  stats.support=round(support/n);
  // Require a practical margin of at least two 8-bit levels as well as a
  // relative improvement. Marginal corrections may amplify local reflections.
  if (support<.68*n || after>.90*before || before-after<2*n) return result;

  Object.assign(stats,{applied:true,gain:round(gain),offset:round(offset),
    gradientX:round(p[1]),gradientY:round(p[2]),after:round(after/n)});
  for (let y=0;y<height;y++) {
    const py=(y+.5)/height-.5;
    for (let x=0;x<width;x++) {
      const k=y*width+x;
      if (mask && !mask[k]) continue;
      const px=(x+.5)/width-.5;
      const factor=gain+(p[4]*px+p[5]*py)/level;
      const bias=offset+tiltX*px+tiltY*py;
      for (let c=4*k;c<4*k+3;c++) image.data[c]=factor*data[c]+bias;
    }
  }
  return result;
}
