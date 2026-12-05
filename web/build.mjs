import { build } from 'esbuild';
import { cp, mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';

const root = new URL('./', import.meta.url);
const path = value => new URL(value, root);
await mkdir(path('dist/voice/'),{recursive:true});
const portablePiper={
  name:'piper-web-storage',
  setup(build) {
    build.onLoad({filter:/piper-tts-web\.js$/},async ({path})=>{
      let contents=await readFile(path,'utf8');
      const original='  let blob = await readBlob(url);';
      if(!contents.includes(original)) throw new Error('Unexpected Piper storage implementation.');
      // Cache Storage also supports installations where OPFS createWritable is unavailable.
      contents=contents.replace(original,`  const cache = await caches.open('readbox-vi-model-v1');
  const cached = await cache.match(url);
  if (cached) return cached.blob();
  let blob;`).replace('    await writeBlob(url, blob);',`    if (!blob.size) throw new Error('Tải mô hình AI thất bại.');
    await cache.put(url, new Response(blob));`).replace('  const res = await fetch(url);','  const res = await fetch(url);\n  if (!res.ok) throw new Error("Tải mô hình AI thất bại: " + res.status);').replace('ort.env.wasm.numThreads = navigator.hardwareConcurrency;','ort.env.wasm.numThreads = 1;');
      return {contents,loader:'js'};
    });
  },
};
await Promise.all([
  build({entryPoints:['src/app.js'],bundle:true,format:'esm',target:'safari16.4',outfile:'dist/assets/app.js',minify:true,legalComments:'linked'}),
  build({entryPoints:['src/voice-worker.js'],bundle:true,format:'iife',external:['fs','path'],plugins:[portablePiper],target:'safari16.4',outfile:'dist/assets/voice-worker.js',minify:true,legalComments:'linked'}),
  cp(path('node_modules/pdfjs-dist/legacy/build/pdf.worker.min.mjs'),path('dist/assets/pdf.worker.mjs')),
  cp(path('node_modules/pdfjs-dist/cmaps/'),path('dist/assets/cmaps/'),{recursive:true}),
  cp(path('node_modules/pdfjs-dist/standard_fonts/'),path('dist/assets/fonts/'),{recursive:true}),
  ...['ort-wasm-simd.wasm','ort-wasm.wasm'].map(file=>cp(path('node_modules/onnxruntime-web/dist/'+file),path('dist/voice/'+file))),
]);
// An installed app can still have the previous service worker until its next
// navigation. Version the HTML's assets so that worker cannot serve old markup code.
const shellAssets=['style.css','assets/app.js'];
let html=await readFile(path('dist/index.html'),'utf8');
for(const [index,asset] of shellAssets.entries()){
  const bytes=await readFile(path('dist/'+asset));
  const version=createHash('sha256').update(bytes).digest('hex').slice(0,12);
  shellAssets[index]=asset+'?v='+version;
  html=html.replace(new RegExp('(="./'+asset.replaceAll('.','[.]')+')(?:[?]v=[a-f0-9]+)?"'), '$1?v='+version+'"');
}
await writeFile(path('dist/index.html'),html);
const map=await readdir(path('dist/assets/cmaps/'));
const fonts=await readdir(path('dist/assets/fonts/'));
const shell=['./','index.html',...shellAssets,'manifest.webmanifest','assets/pdf.worker.mjs','assets/icon-192.png','assets/icon-512.png',
  ...map.filter(file=>file.endsWith('.bcmap')).map(file=>'assets/cmaps/'+file),...fonts.filter(file=>/\.(pfb|ttf)$/.test(file)).map(file=>'assets/fonts/'+file)];
const hash=createHash('sha256');
for(const item of shell.slice(1))hash.update(await readFile(path('dist/'+item.split('?')[0])));
const key='readbox-shell-'+hash.digest('hex').slice(0,12);
await writeFile(path('dist/sw.js'),`const SHELL=${JSON.stringify(key)};
const VOICE='readbox-voice-runtime-v1';
const FILES=${JSON.stringify(shell)};
self.addEventListener('install',e=>e.waitUntil((async()=>{
  const cache=await caches.open(SHELL);
  await Promise.all(FILES.map(url=>cache.add(new Request(url,{cache:'reload'}))));
  await self.skipWaiting();
})()));
self.addEventListener('activate',e=>e.waitUntil((async()=>{
  for (const key of await caches.keys()) if(key.startsWith('readbox-shell-')&&key!==SHELL)await caches.delete(key);
  await self.clients.claim();
})()));
self.addEventListener('fetch',e=>{
  const request=e.request;
  const url=new URL(request.url);
  if(request.method!=='GET'||url.origin!==self.location.origin)return;
  if(request.mode==='navigate'){
    e.respondWith(fetch(request).then(response=>{
      if(response.ok || response.status<500)return response;
      return caches.open(SHELL).then(cache=>cache.match('index.html')).then(cached=>cached||response);
    }).catch(async()=>await (await caches.open(SHELL)).match('index.html')||Response.error()));
    return;
  }
  e.respondWith((async()=>{
    const shell=await caches.open(SHELL);
    const asset=await shell.match(request);
    if(asset)return asset;
    const voice=await caches.open(VOICE);
    return await voice.match(request)||fetch(request);
  })());
});
`);
