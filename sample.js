// A deterministic PCB fixture. No photographs or network requests are needed.
export const labels = `0 0.270 0.360 0.206 0.320
0 0.655 0.335 0.160 0.250
0 0.677 0.725 0.166 0.155
1 0.119 0.730 0.094 0.157
1 0.242 0.730 0.094 0.157
1 0.365 0.730 0.094 0.157
0 0.278 0.362 0.205 0.321
2 0.955 0.500 0.114 0.420
7 0.462 0.130 0.071 0.078`;
export const names = '芯片, 电容, 接插件';
export function fixture(fault = false) {
  const c = document.createElement('canvas');
  c.width = 1000; c.height = 600;
  const g = c.getContext('2d');
  function box(x,y,w,h,col,r=0) {
    g.fillStyle=col;
    g.beginPath(); g.roundRect(x,y,w,h,r); g.fill();
  }
  function circle(x,y,r,col) {
    g.beginPath();g.fillStyle=col;g.arc(x,y,r,0,2*Math.PI);g.fill();
  }
  function ink(x,y,str,size=12,color='#badbd0') {
    g.fillStyle=color;g.font='bold '+size+'px monospace';g.fillText(str,x,y);
  }
  function grad(x,y,w,h,...cols) {
    const z=g.createLinearGradient(x,y,x+w,y+h);
    cols.forEach((col,i)=>z.addColorStop(i/(cols.length-1),col));
    return z;
  }
  function metal(x,y,w,h) {
    box(x,y,w,h,grad(x,y,w,h,'#687569','#c1cabe','#fff6dd','#95a599','#596461'),1);
  }
  function shadow(fn) {
    g.save();g.shadowColor='#001514cc';g.shadowOffsetX=4;g.shadowOffsetY=6;g.shadowBlur=6;fn();g.restore();
  }
  box(0,0,1000,600,grad(0,0,800,600,'#226258','#0c483f','#155342','#123b37'));
  let seed=5132;
  const rand=()=>((seed=(1664525*seed+1013904223)>>>0)/4294967296);
  // Fan-out copper traces, vias and plated through holes.
  for (let i=0;i<62;i++) {
    const a=Math.floor(rand()*1050)-70,b=Math.floor(rand()*670)-30;
    const dir=rand()>.5?1:-1;
    for(let p=0;p<6;p++){
      g.beginPath();g.moveTo(a,b+p*5);g.lineTo(a+75-p*2,b+p*5);
      g.lineTo(a+125-p*2,b+dir*50+p*5);g.lineTo(a+232,b+dir*50+p*5);
      g.strokeStyle=i%2?'#4d9c7969':'#012d2769';g.lineWidth=2;g.stroke();
    }
  }
  for(let i=0;i<310;i++) {
    const x=rand()*1000,y=rand()*600;
    circle(x,y,2.5,'#85a984');circle(x,y,1.65,'#082e28');
  }
  for(const x of [43,953])for(const y of [40,558]){
    circle(x,y,24,'#809c82');circle(x,y,22,'#d2ad69');circle(x,y,17,'#827044');
    circle(x,y,14,'#091c1d');circle(x-3,y-3,11,'#0b2723');
  }
  function smd(x,y,n,rot=false) {
    g.save();g.translate(x,y);if(rot)g.rotate(Math.PI/2);
    for(let i=0;i<n;i++){
      const left=1+i*19;
      metal(left,0,11,23);
      box(left,4,11,15,i%3?'#182323':'#bf9463',1);
      box(left+2,4,7,1,'#ffffff4a');
    }g.restore();
  }
  smd(94,52,12);smd(139,142,8,true);smd(407,188,6,true);
  smd(462,151,9,true);smd(570,70,10);smd(840,103,16,true);
  smd(543,173,5,true);smd(630,327,7);smd(600,511,8);
  smd(817,449,5,true);smd(132,533,12);smd(465,428,3,true);
  for(let i=0;i<16;i++)for(let j=0;j<2;j++){
    const x=526+i*22,y=554+j*18;
    box(x-7,y-7,14,14,'#b5914c',2);circle(x,y,5,'#ffd88b');circle(x,y,3,'#15322c');
  }
  function chip(x,y,w,h,id,missing=false) {
    const left=x-w/2,t=y-h/2;
    for(let ix=left+14;ix<x+w/2-8;ix+=8) {
      metal(ix,t-14,4,20);metal(ix,t+h-6,4,20);
    }
    for(let iy=t+14;iy<y+h/2-8;iy+=8) {
      metal(left-14,iy,20,4);metal(left+w-6,iy,20,4);
    }
    if(missing)return;
    shadow(()=>box(left,t,w,h,'#101b1b',7));
    box(left+3,t+2,w-6,h-6,grad(left,t,w,h,'#424c50','#262d32','#161d21'),6);
    circle(left+14,t+13,4,'#0e1918');circle(left+14,t+15,3,'#182120');
    ink(left+18,y-3,id,Math.min(19,Math.floor(w/8)),'#98a7a2');
    ink(left+18,y+15,'LENS   4R',11,'#758280');
  }
  chip(270,216,165,150,'VX 2048');
  chip(655,201,123,114,'MC 357',fault);
  chip(677,435,126,58,'IO 100');
  for (const x of [119,242,365]) {
    const y=438;
    box(x-30,y-31,60,62,'#b3b6a8',3);metal(x-37,y-9,74,18);
    if(fault&&x===242)continue;
    shadow(()=>circle(x,y,40,'#142828'));circle(x,y,35,'#606a6a');
    circle(x,y,33,grad(x-25,y-25,56,56,'#a5b3ac','#f5f3de','#949f9d','#d3dac8'));
    ink(x-16,y-1,'220',16,'#535d60');ink(x-14,y+13,'16V',12,'#394746');
  }
  shadow(()=>box(904,182,104,236,'#ae813f',7));
  box(908,187,95,225,'#e6b65b',6);
  for(let i=0;i<10;i++){
    const y=198+i*21;
    box(918,y,82,14,'#855023',2);metal(925,y+3,71,8);metal(880,y+1,30,10);
  }
  metal(434,60,55,36);box(443,60,37,36,'#181f21',2);ink(449,82,'103',13);
  ink(77,116,'U01');ink(422,115,'R14');ink(576,309,'U02');ink(870,458,'J3');
  ink(88,509,'C04');ink(215,509,'C05');ink(340,509,'C06');
  ink(80,580,'LL  /  CONTROL    REV.02',14);ink(815,54,'PCB  ·  A01',14);
  return c;
}
