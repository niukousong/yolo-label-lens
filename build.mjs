// Build a standalone demo with Node alone. Keep the original ES modules intact.
import { readFile, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
const here = name => new URL(name, import.meta.url);
const source = async name => (await readFile(here(name),'utf8')).replace(/\r\n?/g,'\n');
const digest = text => "'sha256-" + createHash('sha256').update(text).digest('base64') + "'";

const template = await source('index.html');
const css = await source('style.css');
let main = await source('app.js');
for (const file of ['core.js', 'sample.js', 'diff.js', 'split.js',
  'conflicts.js', 'similarity.js', 'split-review.js', 'split-view.js']) {
  const code = await source(file);
  // Each leaf receives its dependencies through arguments.
  if (/^import\s/m.test(code)) throw Error('Standalone build expects a leaf module: '+file);
  const line = main.split('\n').find(s=>s.startsWith('import ') && s.endsWith("from './"+file+"';"));
  const bindings = line?.match(/^import (\{[\w, ]+\}) from /)?.[1];
  if (!bindings) throw Error('Unsupported import for '+file);
  const body = code.replace(/^export \{.*\};?$/gm,'').replace(/^export /gm,'');
  main = main.replace(line,()=> 'const '+bindings+' = (()=>{\n'+body+'\nreturn '+bindings+';\n})();');
}
if (/^import\s/m.test(main) || /<\/script/i.test(main) || /<\/style/i.test(css))
  throw Error('Check remaining imports and embedded tags');
const page = template
  .replace("default-src 'self';", "default-src 'none'; style-src "+digest(css)+"; script-src "+digest(main)+";")
  .replace('<link rel="stylesheet" href="style.css">',()=>'<style>'+css+'</style>')
  .replace('<script type="module" src="app.js"></script>',()=>'<script type="module">'+main+'</script>');
await writeFile(here('Label-Lens.html'),page);
console.log("Created Label-Lens.html");
