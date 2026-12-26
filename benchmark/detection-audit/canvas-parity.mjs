import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { getDocument, VerbosityLevel } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { checkPdfs, repo, scoreInputs } from '../detection-v3/custody.mjs';

const dir=join(repo,'build/v3-renderer-study');
mkdirSync(dir,{recursive:true});
const {docs,documents}=await scoreInputs();
await checkPdfs(documents);
const source=import.meta.resolve('pdfjs-dist/legacy/build/pdf.mjs');
const assets=name=>fileURLToPath(new URL(`../../${name}/`,source));
const pick=[{path:join(repo,'build/v3/vision/smoke-rot90.pdf'), page:0}, ...[0,4,7,12].flatMap(i=>
  docs[i].completePages.slice(0,1).map(page=>({path:documents[i].path,page})))];
const cases=[];
for (const [i,{path,page}] of pick.entries()){
  const task=getDocument({data:Uint8Array.from(readFileSync(path)),cMapUrl:assets('cmaps'),cMapPacked:true,
    standardFontDataUrl:assets('standard_fonts'),wasmUrl:assets('wasm'),disableFontFace:true,verbosity:VerbosityLevel.ERRORS});
  try{
    const pdf=await task.promise;
    const p=await pdf.getPage(page+1);
    const viewport=p.getViewport({scale:1});
    const holder=pdf.canvasFactory.create(640,640);
    try{
      await p.render({canvas:holder.canvas,canvasContext:holder.context,viewport,
        transform:[640/viewport.width,0,0,640/viewport.height,0,0],background:'rgb(255,255,255)'}).promise;
      const pixels=holder.context.getImageData(0,0,640,640).data;
      assert.equal(pixels.length,640*640*4);
      const rgba=join(dir,`r${i}.rgba`);
      writeFileSync(rgba,pixels);
      cases.push({path,page:page+1,rgba,rotation:p.rotate});
    } finally { pdf.canvasFactory.destroy(holder); }
  } finally { await task.destroy(); }
}
const report=execFileSync(process.env.PDF_FIGURES_V3_PYTHON||'python3',['-B',new URL('canvas-parity.py',import.meta.url).pathname],{
  input:JSON.stringify(cases),timeout:20000,encoding:'utf8'});
writeFileSync(join(dir,'summary.json'),report);
console.log(report.trim());
