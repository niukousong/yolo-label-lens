// Good-board template in anchor coordinates. Register each view independently
// so an error in one pose cannot move or reorient the other reference frames.
function validate(frame,width,height) {
  const {data,valid}=frame??{};
  if (frame?.width!==width || frame?.height!==height)
    throw RangeError('所有良品图必须与参考图尺寸一致。');
  if (!(data instanceof Uint8ClampedArray) || data.length!==4*width*height ||
      (valid!=null && (!(valid instanceof Uint8Array) || valid.length!==width*height)))
    throw TypeError('良品图需要正确的 RGBA8 像素与有效区域。');
  for (let p=0;p<width*height;p++) {
    if (data[4*p+3]!==255 && (!valid || valid[p]))
      throw TypeError('良品图有效区域中存在透明像素。');
  }
}

function sameFrame(a,b) {
  if (a===b) return true;
  for (let p=0;p<a.data.length/4;p++) {
    const aValid=!a.valid || !!a.valid[p], bValid=!b.valid || !!b.valid[p];
    if (aValid!==bValid) return false;
    if (!aValid) continue;
    const i=4*p;
    if (a.data[i]!==b.data[i] || a.data[i+1]!==b.data[i+1] || a.data[i+2]!==b.data[i+2])
      return false;
  }
  return true;
}

// Insertion sort on at most nine values. Even medians round to the nearest
// byte, ties up. Only the prefix filled by valid observations participates.
function median(values,n) {
  for (let i=1;i<n;i++) {
    const v=values[i];
    let j=i;
    while (j>0 && values[j-1]>v) {
      values[j]=values[j-1];
      j--;
    }
    values[j]=v;
  }
  const mid=n>>1;
  return n%2 ? values[mid] : Math.round((values[mid-1]+values[mid])/2);
}

// Extras are additional known-good captures only. Rejection indices start
// at 1 for extras[0]. Neither the test image nor any annotations are inputs.
export function buildTemplate(anchor,extras,{registerPair,warp}) {
  if (!Array.isArray(extras) || extras.length<2 || extras.length>8)
    throw RangeError('请选择 2 到 8 张附加良品图，连同参考图共 3 到 9 张。');
  const {width,height}=anchor??{};
  if (!Number.isInteger(width) || !Number.isInteger(height) || width<1 || height<1 ||
      Math.max(width,height)>4096 || width*height>2000000)
    throw RangeError('良品图最多 200 万像素，长边最多 4096 像素。');
  validate(anchor,width,height);
  for (const extra of extras) validate(extra,width,height);

  const frames=[anchor.data], masks=[anchor.valid], seen=[anchor], rejected=[];
  for (const [i,extra] of extras.entries()) {
    const index=i+1;
    if (seen.some(frame=>sameFrame(frame,extra))) {
      rejected.push({index,reason:'重复良品图'});
      continue;
    }
    seen.push(extra);
    const pose=registerPair(extra,anchor);
    if (!pose.accepted) {
      rejected.push({index,reason:pose.reason||'配准未通过'});
      continue;
    }
    const {reference,mask}=warp(extra,anchor,pose.matrix);
    if (!(mask instanceof Uint8Array) || mask.length!==width*height ||
        !(reference.data instanceof Uint8ClampedArray) || reference.data.length!==4*width*height)
      throw TypeError('配准后的良品图与有效区域尺寸不符。');
    frames.push(reference.data);
    masks.push(mask);
  }
  const used=frames.length;
  if (used<3)
    throw Error('去重与配准后只剩 '+used+' 张可用良品图（含参考图），请补足至少 3 张不同视图。');

  const size=width*height;
  const data=new Uint8ClampedArray(size*4), valid=new Uint8Array(size), spread=new Uint8Array(size);
  const rgb=new Uint8Array(3*used), scratch=new Uint8Array(used);
  let pixels=0;
  for (let p=0;p<size;p++) {
    if (anchor.valid && !anchor.valid[p]) continue;
    const i=4*p;
    let n=0;
    for (let k=0;k<used;k++) {
      if (masks[k] && !masks[k][p]) continue;
      const frame=frames[k];
      rgb[3*n]=frame[i];
      rgb[3*n+1]=frame[i+1];
      rgb[3*n+2]=frame[i+2];
      n++;
    }
    if (n<=used/2) continue;
    valid[p]=1;
    pixels++;
    data[i+3]=255;
    for (let c=0;c<3;c++) {
      for (let j=0;j<n;j++) scratch[j]=rgb[3*j+c];
      data[i+c]=median(scratch,n);
    }
    // Deviation of each original RGB triple from the quantized median pixel.
    // Use the strongest channel so a variation in hue survives averaging.
    for (let j=0;j<n;j++) {
      scratch[j]=Math.max(Math.abs(rgb[3*j]-data[i]),Math.abs(rgb[3*j+1]-data[i+1]),
        Math.abs(rgb[3*j+2]-data[i+2]));
    }
    spread[p]=median(scratch,n);
  }
  if (!pixels) throw Error('没有多数良品共同覆盖的有效区域，请检查机位与标定参数。');
  return {image:{width,height,data,valid},spread,
    stats:{supplied:1+extras.length,used,rejected,validFraction:pixels/size}};
}
