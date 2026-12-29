// VisA pcb4 by Yang Zou, Jongheon Jeong, Latha Pemula, Dongqing Zhang, Onkar Dabeer.
// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// https://github.com/amazon-science/spot-diff · https://creativecommons.org/licenses/by/4.0/
// Original JPEGs. Adaptations: custom split, mask-derived boxes and UI overlays.
// Boxes here are annotations for the label audit ONLY. The comparator receives
// the two decoded photos, never these coordinates or the original masks.
export const boardClasses = ['缺件', '损伤', '多余物'];
const sources = [
  ['train', '0452', []],
  ['train', '049', [[0,287,414,200,204],[0,971,493,49,106]]],
  ['train', '005', [[1,635,688,88,51]]],
  ['val', '057', [[0,299,386,191,224],[0,684,290,55,123],[0,967,482,54,126]]],
  ['val', '0060', []],
  ['val', '083', [[2,561,447,59,103]]]
];
const embedded = null; // Replaced with JPEG bytes by build.mjs.

async function photo(id) {
  const name = id + '.JPG';
  let data;
  if (embedded) {
    data = Uint8Array.from(atob(embedded[id]), ch => ch.charCodeAt(0));
  } else {
    // Only known packaged demo assets, never a user-provided path.
    const response = await fetch('./samples/' + name, {credentials:'omit', redirect:'error'});
    if (!response.ok) throw Error('缺少实拍样本');
    data = await response.arrayBuffer();
  }
  return new File([data], name, {type:'image/jpeg'});
}

export async function boardSamples() {
  const files = {train:[], val:[]}, labels = {train:[], val:[]};
  const photos = await Promise.all(sources.map(([, id]) => photo(id)));
  for (const [i, [side, id, regions]] of sources.entries()) {
    const lines = regions.map(([cls,x,y,w,h]) =>
      [cls,(x+w/2)/1358,(y+h/2)/1104,w/1358,h/1104].join(' '));
    files[side].push(photos[i]);
    labels[side].push(new File([lines.join('\n')], id + '.txt', {type:'text/plain'}));
  }
  return {files, labels};
}

// A transparent location check AFTER running the comparator on an unannotated
// pair of photos. Only applicable when the VisA reference is known normal.
export function checkLocations(regions, expected, width, height) {
  const covered = new Set();
  let outside = 0;
  for (const box of regions) {
    const x = (box.x + box.w/2)/width, y = (box.y + box.h/2)/height;
    const index = expected.findIndex(b=>Math.abs(x-b.x)<=b.w/2 && Math.abs(y-b.y)<=b.h/2);
    if (index < 0) outside++;
    else covered.add(index);
  }
  return {expected:expected.length, covered:covered.size, outside};
}
