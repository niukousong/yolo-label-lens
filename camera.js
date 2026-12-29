// Brown–Conrady pinhole model. Pixel centers are at integer coordinates.
// The calibration map takes an undistorted destination to the original sensor.
function validateFrame({width, height, data}) {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width<1 || height<1 ||
      Math.max(width,height)>4096 || width*height>2000000 ||
      !(data instanceof Uint8ClampedArray) || data.length!==4*width*height)
    throw RangeError('需要尺寸正确的 RGBA 图像，最多 200 万像素，长边最多 4096。');
}

// Reject implausible or folded mappings. Mirror the CLI's grid diagnostic.
export function calibrationProfile(value, width, height) {
  const {model,version,fx,fy,cx,cy,distortion,rms,views} = value ?? {};
  if (version!==1 || model!=='opencv-pinhole') throw Error('请导入标定工具生成的 v1 针孔相机 JSON。');
  if (value.width!==width || value.height!==height) throw Error('标定分辨率与当前照片不一致，请勿缩放或裁剪后套用。');
  const side=Math.max(width,height);
  if (!Number.isInteger(width) || !Number.isInteger(height) || width<1 || height<1 ||
      side>4096 || width*height>2000000 || !Array.isArray(distortion) || distortion.length!==5 ||
      ![fx,fy,cx,cy,rms,...distortion].every(Number.isFinite) ||
      fx<=side*.2 || fy<=side*.2 || fx>=side*5 || fy>=side*5 ||
      cx<=0 || cy<=0 || cx>=width || cy>=height || !Number.isInteger(views) ||
      views<8 || views>120 || rms<0 || rms>1)
    throw Error('标定参数无效，或有效视图不足、重投影误差过高。');
  const [k1,k2,p1,p2,k3]=distortion;
  let inside=0;
  for (let j=0;j<=64;j++) for (let i=0;i<=64;i++) {
    const x=((width-1)*i/64-cx)/fx, y=((height-1)*j/64-cy)/fy;
    const r=x*x+y*y, f=1+r*(k1+r*(k2+r*k3)), g=2*(k1+r*(2*k2+3*r*k3));
    const xx=f+x*x*g+2*p1*y+6*p2*x, yy=f+y*y*g+6*p1*y+2*p2*x;
    const xy=x*y*g+2*p1*x+2*p2*y;
    if (!(xx>0 && xx*yy-xy*xy>.05) || !Number.isFinite(xx+yy))
      throw Error('畸变映射折叠或接近退化，请重新拍摄标定板。');
    const u=fx*(x*f+2*p1*x*y+p2*(r+2*x*x))+cx;
    const v=fy*(y*f+2*p2*x*y+p1*(r+2*y*y))+cy;
    if (u>=-.001 && v>=-.001 && u<=width-.999 && v<=height-.999) inside++;
  }
  if (inside<.6*65*65) throw Error('校正后有效画面不足 60%，请核实相机与镜头参数。');
  return {version,model,width,height,fx,fy,cx,cy,distortion:[...distortion],rms,views};
}

function opaque(frame) {
  validateFrame(frame);
  const src=frame.data;
  let copy;
  for (let i=0;i<src.length;i+=4) {
    if (src[i+3]===255) continue;
    copy ??= src.slice();
    for (let c=i;c<i+3;c++) copy[c]=255+(src[c]-255)*src[i+3]/255;
    copy[i+3]=255;
  }
  return copy ? {...frame,width:frame.width,height:frame.height,data:copy} : frame;
}

function writePixel(out,i,src,w,h,u,v,valid) {
  if (u< -1e-7 || v< -1e-7 || u>w-1+1e-7 || v>h-1+1e-7) return false;
  u=Math.min(w-1,Math.max(0,u)); v=Math.min(h-1,Math.max(0,v));
  const x=Math.floor(u), y=Math.floor(v), dx=u-x, dy=v-y;
  const a=y*w+x, b=x===w-1?a:a+1, c=y===h-1?a:a+w, d=c+b-a;
  if (valid && (!valid[a] || (dx && !valid[b]) || (dy && !valid[c]) || (dx && dy && !valid[d]))) return false;
  for (let k=0;k<3;k++)
    out[i+k]=(1-dy)*((1-dx)*src[4*a+k]+dx*src[4*b+k])+dy*((1-dx)*src[4*c+k]+dx*src[4*d+k]);
  out[i+3]=255;
  return true;
}

// A rectified pair uses the original intrinsic matrix as its output matrix.
export function rectify(frame, profile) {
  const {width,height,data}=opaque(frame);
  const {fx,fy,cx,cy,distortion}=calibrationProfile(profile,width,height);
  const [k1,k2,p1,p2,k3]=distortion;
  const out=new Uint8ClampedArray(data.length), valid=new Uint8Array(width*height);
  for (let j=0;j<height;j++) {
    const y=(j-cy)/fy;
    for (let i=0;i<width;i++) {
      const x=(i-cx)/fx, r=x*x+y*y;
      const f=1+r*(k1+r*(k2+r*k3));
      const u=fx*(x*f+2*p1*x*y+p2*(r+2*x*x))+cx;
      const v=fy*(y*f+2*p2*x*y+p1*(r+2*y*y))+cy;
      const p=j*width+i;
      valid[p]=writePixel(out,4*p,data,width,height,u,v);
    }
  }
  return {width,height,data:out,valid};
}

// Inverse resampling keeps the sample in place. Invalid border pixels are
// excluded from the light fit and made identical in the two comparison frames.
function overlap(ref,sample,matrix) {
  const {width,height}=sample;
  const [a,b,c,d,e,f]=matrix, det=a*e-b*d;
  if (!matrix.every(Number.isFinite) || Math.abs(det-1)>.001) throw Error('配准矩阵无效。');
  const left=new Uint8ClampedArray(ref.data.length), right=sample.data.slice();
  const mask=new Uint8Array(width*height);
  let pixels=0;
  for (let y=0;y<height;y++) for (let x=0;x<width;x++) {
    const u=((x-c)*e-(y-f)*b)/det, v=((y-f)*a-(x-c)*d)/det;
    const p=y*width+x, i=4*p;
    if ((!sample.valid || sample.valid[p]) && writePixel(left,i,ref.data,width,height,u,v,ref.valid)) {
      mask[p]=1;
      pixels++;
    } else {
      for (let k=i;k<i+3;k++) left[k]=right[k]=44;
      left[i+3]=right[i+3]=255;
    }
  }
  if (pixels<.5*mask.length) throw Error('共同有效画面不足一半，请核实两张照片和标定参数。');
  return {reference:{width,height,data:left},sample:{width,height,data:right},mask,fraction:pixels/mask.length};
}

// Keep the old comparator byte-for-byte unchanged when no correction is used.
// No calibration grid, image buffer or file path is included in result.
export function inspectBoards(left,right,options,algorithms) {
  const {compare,registerPair,compensateLight}=algorithms;
  const {profile,registration=false,lighting=false,structural=true,threshold=42,minArea=120}=options;
  const params={threshold,minArea,structural};
  const baseline=compare(left,right,params);
  const plain={reference:left,sample:right,result:baseline};
  if (!profile && !registration && !lighting) return plain;
  const ref=profile ? rectify(left,profile) : opaque(left);
  const sample=profile ? rectify(right,profile) : opaque(right);
  const pose=registration ? registerPair(ref,sample) : null;
  const correction={baselineRegions:baseline.boxes.length,registration:pose,lighting:null,
    coordinates:profile?'rectified-sample':'sample',camera:profile?calibrationProfile(profile,left.width,left.height):null};
  const translated=profile && !pose?.accepted ? compare(ref,sample,{...params,valid:ref.valid}) : baseline;
  // For a rejected registration use the original alignment. With no other
  // active correction we can reuse the original result without resampling.
  if (!pose?.accepted && !profile && !lighting)
    return {...plain,result:{...baseline,correction}};
  const {dx,dy}=translated;
  const matrix=pose?.accepted ? pose.matrix : [1,0,dx,0,1,dy];
  const pair=overlap(ref,sample,matrix);
  const light=lighting ? compensateLight(pair.reference,pair.sample,pair.mask) : null;
  correction.lighting=light?.stats ?? null;
  if (!pose?.accepted && !profile && !light?.stats.applied)
    return {...plain,result:{...baseline,correction}};
  const reference=light?.image ?? pair.reference;
  correction.validFraction=pair.fraction;
  if (!pose?.accepted && !profile) {
    // Restore the original reference grid after estimating the light field
    // in sample coordinates. Keep the same block origins as the baseline.
    const restored={width:ref.width,height:ref.height,data:ref.data.slice()};
    const offset=4*(dy*ref.width+dx);
    for (let p=0;p<pair.mask.length;p++) if (pair.mask[p]) {
      const i=4*p;
      for (let k=i;k<i+3;k++) restored.data[k-offset]=reference.data[k];
    }
    const result=compare(restored,sample,{...params,fixedShift:{dx,dy}});
    return {reference:restored,sample,result:{...result,correction}};
  }
  correction.matrix=matrix;
  const result=compare(reference,pair.sample,{...params,maxShift:0,valid:pair.mask,
    fixedShift:light?.stats.applied ? {dx:0,dy:0} : undefined});
  return {reference,sample:pair.sample,result:{...result,correction}};
}
