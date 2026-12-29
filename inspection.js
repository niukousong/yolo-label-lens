// Block comparisons in the common, registered sample grid. Invalid pixels
// are excluded from both the feature means and the reported support.
function brightness(a,b,valid) {
  const bins=new Uint32Array(511);
  const step=Math.max(1,Math.floor(valid.length/18000));
  let n=0;
  for (let p=0;p<valid.length;p+=step) {
    if (!valid[p]) continue;
    const i=4*p;
    bins[255+Math.round((b[i]+b[i+1]+b[i+2]-a[i]-a[i+1]-a[i+2])/3)]++;
    n++;
  }
  let sum=0;
  for (let i=0;i<bins.length;i++) if ((sum+=bins[i])>n/2) return Math.max(-64,Math.min(64,i-255));
  return 0;
}

function tiles(ref,sample,step,valid,spread,bias) {
  const {width:w,height:h,data:a}=ref,b=sample.data;
  const cols=Math.ceil(w/step),rows=Math.ceil(h/step),size=cols*rows;
  const left=new Float32Array(size*3),right=new Float32Array(size*3);
  const variation=new Float32Array(size),count=new Uint16Array(size);
  for (let k=0;k<size;k++) {
    const x0=(k%cols)*step,y0=Math.floor(k/cols)*step;
    const endX=Math.min(w,x0+step),endY=Math.min(h,y0+step);
    let n=0,r=0,g=0,z=0,u=0,v=0,t=0,mad=0;
    for (let y=y0;y<endY;y++) {
      for (let x=x0;x<endX;x++) {
        const p=y*w+x;
        if (!valid[p]) continue;
        const i=p*4;
        r+=a[i];g+=a[i+1];z+=a[i+2];
        u+=b[i];v+=b[i+1];t+=b[i+2];
        if (spread) mad+=spread[p];
        n++;
      }
    }
    if (n*2<(endY-y0)*(endX-x0)) continue;
    count[k]=n;
    variation[k]=mad/n;
    const l=(r+g+z)/3, s=(u+v+t)/3;
    left[3*k]=l/n+bias; left[3*k+1]=(r-l)/n; left[3*k+2]=(z-l)/n;
    right[3*k]=s/n; right[3*k+1]=(u-s)/n; right[3*k+2]=(t-s)/n;
  }
  return {left,right,variation,count,cols,rows};
}

// Allow a nearby alternative in either direction. A change can erase a
// feature present in the reference or introduce one in the test image.
function distance(a,b,i,j) {
  const dr=a[i+1]-b[j+1],db=a[i+2]-b[j+2];
  const color=Math.max(Math.abs(dr),Math.abs(db),Math.abs(dr+db));
  return Math.max(1.5*color,.56*Math.abs(a[i]-b[j]));
}

function localField(errors,count,cols,rows,limit) {
  // Integral of clipped errors. Average a ring around each cell, excluding
  // its own 3x3 footprint to avoid normalizing a small defect away.
  const stride=cols+1,table=new Float64Array(stride*(rows+1));
  const support=new Uint32Array(table.length);
  for (let y=0;y<rows;y++) {
    let total=0,n=0;
    for (let x=0;x<cols;x++) {
      if (count[y*cols+x]) {
        total+=Math.min(limit,errors[y*cols+x]);
        n++;
      }
      table[(y+1)*stride+x+1]=total+table[y*stride+x+1];
      support[(y+1)*stride+x+1]=n+support[y*stride+x+1];
    }
  }
  function region(data,x,y,r) {
    const l=Math.max(0,x-r),t=Math.max(0,y-r)*stride;
    const u=Math.min(cols,x+r+1),v=Math.min(rows,y+r+1)*stride;
    return data[v+u]-data[t+u]-data[v+l]+data[t+l];
  }
  return (x,y)=>{
    const n=region(support,x,y,5)-region(support,x,y,1);
    return (region(table,x,y,5)-region(table,x,y,1))/Math.max(1,n);
  };
}

function evidence(grid,threshold,adaptive) {
  const {left,right,variation,count,cols,rows}=grid;
  const scores=new Float32Array(count.length);
  for (let k=0;k<count.length;k++) {
    if (!count[k]) continue;
    const x=k%cols,y=Math.floor(k/cols);
    let forward=Infinity,backward=Infinity;
    for (let j=Math.max(0,y-1);j<=Math.min(rows-1,y+1);j++) {
      for (let i=Math.max(0,x-1);i<=Math.min(cols-1,x+1);i++) {
        const p=j*cols+i;
        if (!count[p]) continue;
        forward=Math.min(forward,distance(left,right,3*k,3*p));
        backward=Math.min(backward,distance(right,left,3*k,3*p));
      }
    }
    scores[k]=Math.max(forward,backward);
  }
  const field=adaptive&&localField(scores,count,cols,rows,threshold);
  let lo=Infinity,hi=0;
  for (let k=0;k<scores.length;k++) {
    if (!count[k]) continue;
    const cutoff=adaptive?Math.min(2*threshold,.79*threshold+
      .85*field(k%cols,Math.floor(k/cols))+1.1*variation[k]):threshold;
    lo=Math.min(lo,cutoff);hi=Math.max(hi,cutoff);
    scores[k]/=Math.max(.01,cutoff);
  }
  return {scores,cols,rows,count,lo:hi?lo:0,hi};
}

// Thresholds are relative to each block's local cutoff. With a good-board
// noise model, a compact core can survive without a large footprint. With
// only one view, insist on stronger neighbourhood and component support.
function regions(levels,step,width,height,valid,minArea,learned) {
  const {cols,rows,scores,count}=levels[0];
  const fineOnlyNoise=levels.length>1&&!learned;
  const requiredHigh=fineOnlyNoise?6:5,requiredLow=fineOnlyNoise?8:7;
  const confirmation=learned ? .90 : 1.1;
  const mask=new Uint8Array(scores.length);
  for (let k=0;k<scores.length;k++) {
    if (!count[k]) continue;
    const x=k%cols,y=Math.floor(k/cols);
    let high=0,low=0;
    for (let j=Math.max(0,y-1);j<=Math.min(rows-1,y+1);j++)
      for (let i=Math.max(0,x-1);i<=Math.min(cols-1,x+1);i++) {
        const z=scores[j*cols+i];
        if (z>=1) high++;
        if (z>=.65) low++;
      }
    const medium=levels[1],coarse=levels[2];
    const mid=medium?medium.scores[(y>>1)*medium.cols+(x>>1)]:scores[k];
    const broad=coarse?coarse.scores[(y>>2)*coarse.cols+(x>>2)]:0;
    const strong=scores[k]>=1 && high>=requiredHigh && low>=requiredLow &&
      (!medium || mid>=confirmation || broad>=confirmation ||
        (high>=7 && scores[k]>=(learned?1.65:2)));
    if (strong) mask[k]=2;
    else if ((scores[k]>=.65 && low>=3) || (mid>=1 && broad>=.85 && scores[k]>=.35)) mask[k]=1;
  }
  const queue=new Uint32Array(mask.length),boxes=[];
  let changedPixels=0;
  for (let k=0;k<mask.length;k++) {
    if (mask[k]!==2) continue;
    let used=1,seeds=1,area=0,x0=width,y0=height,x1=0,y1=0;
    queue[0]=k;mask[k]=0;
    for (let i=0;i<used;i++) {
      const p=queue[i],x=p%cols,y=Math.floor(p/cols);
      for (let v=y*step;v<Math.min(height,(y+1)*step);v++) {
        for (let u=x*step;u<Math.min(width,(x+1)*step);u++) if (valid[v*width+u]) {
          x0=Math.min(x0,u);x1=Math.max(x1,u);
          y0=Math.min(y0,v);y1=Math.max(y1,v);
          area++;
        }
      }
      for (let v=Math.max(0,y-1);v<=Math.min(rows-1,y+1);v++)
        for (let u=Math.max(0,x-1);u<=Math.min(cols-1,x+1);u++) {
          const q=v*cols+u;
          if (!mask[q]) continue;
          if (mask[q]===2) seeds++;
          queue[used++]=q;
          mask[q]=0;
        }
    }
    if (area<minArea || seeds<(learned?3:5) || seeds<used*(fineOnlyNoise ? .2 : .08)) continue;
    if (boxes.length>=5000) throw RangeError('变化区域超过 5000 个，请提高差异阈值。');
    boxes.push({x:x0,y:y0,w:x1-x0+1,h:y1-y0+1,area});
    changedPixels+=area;
  }
  boxes.sort((a,b)=>b.area-a.area);
  return {boxes,changedPixels};
}

export function detectChanges(ref,sample,{threshold=42,minArea=120,multiscale=false,adaptive=false,valid,spread}={}) {
  const {width,height}=ref;
  const n=width*height;
  if (![width,height].every(v=>Number.isInteger(v)&&v>0&&v<=4096) || n>2000000 ||
      ![ref,sample].every(f=>f.width===width && f.height===height &&
        f.data instanceof Uint8ClampedArray && f.data.length===4*n) ||
      !(valid instanceof Uint8Array) || valid.length!==n ||
      (spread!=null && (!(spread instanceof Uint8Array)||spread.length!==n)))
    throw RangeError('多尺度检测要求同尺寸 RGBA 图、有效区域和匹配的波动图。');
  if (!Number.isFinite(threshold)||threshold<0||threshold>255||!Number.isSafeInteger(minArea)||minArea<1)
    throw RangeError('检测阈值或最小面积不在范围内。');
  const normal=Math.max(2,Math.min(8,2*Math.ceil(Math.min(width,height)/256)));
  const scales=multiscale?[normal/2,normal,normal*2]:[normal];
  const bias=brightness(ref.data,sample.data,valid);
  // Fine cells are much more sensitive to single-view sensor and reflection
  // noise. Replace the fixed safety margin with measured variability only
  // when adaptive thresholds and the multi-view spread map are both present.
  const learned=!!(adaptive&&spread);
  const cutoff=multiscale&&!learned?1.5*threshold:threshold;
  const levels=scales.map(step=>evidence(tiles(ref,sample,step,valid,spread,bias),cutoff,adaptive));
  const area=multiscale?Math.ceil(minArea/4):minArea;
  const values=levels.map(l=>[Math.round(l.lo*10)/10,Math.round(l.hi*10)/10]);
  return {...regions(levels,scales[0],width,height,valid,area,learned),
    stats:{scales,minArea:area,thresholdRanges:values,baseCutoff:cutoff,brightnessOffset:bias}};
}
