export const first = {
  "ref": "0007",
  "normal": [
    "0011", "0054", "0097", "0140", "0183", "0226", "0269", "0312", "0355", "0398", "0441", "0484", "0527", "0570", "0613", "0656"
  ],
  "anomaly": [
    "003", "009", "015", "021", "027", "033", "039", "045", "050", "056", "060", "064", "070", "076", "087", "096"
  ],
  "boards": [
    "pcb1", "pcb2", "pcb3", "pcb4"
  ]
};
export const second = {
  "ref": "0321",
  "normal": [
    "0031", "0074", "0117", "0160", "0203", "0246", "0289", "0332", "0375", "0418", "0461", "0504", "0547", "0590", "0633", "0676"
  ],
  "anomaly": [
    "001", "007", "013", "019", "025", "031", "037", "047", "051", "055", "061", "067", "072", "079", "086", "094"
  ],
  "boards": [
    "pcb1", "pcb2", "pcb3", "pcb4"
  ]
};

export async function decode(data,type='jpeg') {
  const bytes=Uint8Array.from(atob(data),c=>c.charCodeAt(0));
  const img=await createImageBitmap(new Blob([bytes],{type:'image/'+type}));
  const canvas=document.createElement('canvas');
  canvas.width=img.width;
  canvas.height=img.height;
  const ctx=canvas.getContext('2d');
  ctx.drawImage(img,0,0);
  img.close();
  return ctx.getImageData(0,0,canvas.width,canvas.height);
}

export async function decodeTruth(png) {
  const {width:w,height:h,data}=await window.decode(png,'png');
  if (w!==window.reference.width||h!==window.reference.height) throw Error('Mask resolution mismatch');
  const boxes=[];
  for (let i=0;i<w*h;i++) {
    const label=data[i*4];
    if (!label) continue;
    data[i*4]=0;
    let x=w,y=h,r=0,b=0;
    const stack=[i];
    while (stack.length) {
      const p=stack.pop(), u=p%w, v=Math.floor(p/w);
      x=Math.min(x,u); y=Math.min(y,v); r=Math.max(r,u); b=Math.max(b,v);
      for (let j=Math.max(0,v-1);j<=Math.min(h-1,v+1);j++)
        for (let k=Math.max(0,u-1);k<=Math.min(w-1,u+1);k++) {
          const q=j*w+k;
          if (data[4*q]===label) {data[4*q]=0; stack.push(q);}
        }
    }
    boxes.push({x,y,w:r-x+1,h:b-y+1,label});
  }
  if (!boxes.length) throw Error('Empty anomaly mask');
  return boxes;
}

export function matchedRegions(truth,boxes,cutoff) {
  const pairs=[];
  for (const [i,a] of truth.entries()) for (const [j,b] of boxes.entries()) {
    const w=Math.min(a.x+a.w,b.x+b.w)-Math.max(a.x,b.x);
    const h=Math.min(a.y+a.h,b.y+b.h)-Math.max(a.y,b.y);
    if (w<=0||h<=0) continue;
    const iou=w*h/(a.w*a.h+b.w*b.h-w*h);
    if (iou>=cutoff) pairs.push({i,j,iou});
  }
  pairs.sort((a,b)=>b.iou-a.iou);
  const matched=new Map(), taken=new Set();
  for (const {i,j} of pairs) if (!matched.has(i)&&!taken.has(j)) {
    matched.set(i,j); taken.add(j);
  }
  return matched;
}

export function hits(truth,boxes,cutoff) {
  return matchedRegions(truth,boxes,cutoff).size;
}
