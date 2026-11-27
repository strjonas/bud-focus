import {build} from 'esbuild';
import {cp,mkdir,readFile,writeFile} from 'node:fs/promises';
await mkdir('apps/chrome/dist',{recursive:true});
await cp('apps/chrome/public','apps/chrome/dist',{recursive:true});
await build({entryPoints:['apps/chrome/src/background.ts','apps/chrome/src/content.ts','apps/chrome/src/blocked.ts','apps/chrome/src/popup.ts'],outdir:'apps/chrome/dist',bundle:true,format:'esm',target:'chrome120',minify:true});
// A fresh build stamp lets an installed unpacked copy notice this rebuild and
// reload itself (see reloadIfRebuilt in background.ts).
const manifest=JSON.parse(await readFile('apps/chrome/dist/manifest.json','utf8'));
manifest.version=JSON.parse(await readFile('package.json','utf8')).version;
manifest.version_name=manifest.version+' build '+new Date().toISOString().replace(/[-:]/g,'').slice(0,15);
await writeFile('apps/chrome/dist/manifest.json',JSON.stringify(manifest,null,2)+'\n');
