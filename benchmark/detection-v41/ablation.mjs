import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { getDocument, OPS, VerbosityLevel } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { calculate } from '../detection-audit/blind-evidence.mjs';
import { digest, fileHash, isEntry, pin, pinnedJson, repo, treeHash, writeJson } from '../detection-v3/custody.mjs';
import { blind1Review, loadBlindCandidate } from '../detection-v4/blind-final.mjs';
import { devInputs, model, precedent } from '../detection-v4/dev-inputs.mjs';
import { pdfAssets } from '../../build/v41/base/dist/pdf-assets.js';
import { documentRect } from '../../build/v41/base/dist/contracts.js';
import { extractPageFigures } from '../../build/v41/base/dist/index.js';
import { pdfFigureGeometry } from '../../build/v41/base/dist/pdf-figure-geometry.js';
import { createCpuDetector } from '../../build/v41/base/dist/v4/node.js';
import { proposePageV3, resolvePageV3 } from '../../build/v41/base/dist/v3/resolve.js';

export const previousFreeze = '30e5b0821833901b335f457de60006f3ff07b121dc71c67b90bdbb26ea8dc7b7';
export const previousReceipt = '8014754bc971d23666aa1bc3a40811b539408f2cf2017d2d2c0dfb1096e71b00';
export const base = join(repo, 'build/v41/base');
export const root = join(repo, 'build/v41/ablation');
const old = join(repo, 'build/v3/bodies/compiled');
const trackA = join(repo, 'build/v4');
const dist = join(base, 'dist');
const frozen = pinnedJson(join(trackA, 'blind1/freeze.json'), previousFreeze);

// Import only the already-built release, never a development detector. Only
// the historical caption module and final post-assignment margin are changed.
async function variants(dir) {
  assert.equal(treeHash(dist), frozen.fp.dist);
  assert.equal(treeHash(join(base, 'src')), frozen.fp.source);
  assert.equal(await fileHash(model), frozen.fp.modelSha256);
  pin(join(old, 'v3/captions.js'), '2b68426b2d874aba3141fdd385680ab666c593dd65f9949f81c740fdb213a82b');
  pin(join(old, 'v3/caption-label.js'), '2d6f3b92b998c2ffdf87407db2ce5d2439e46d6dcb06e2e5c96a191b11b7ab3a');
  for (const file of ['local-rules/text.js', 'local-rules/geometry.js', 'v3/caption-rotation.js']) {
    assert.equal(await fileHash(join(old, file)), await fileHash(join(dist, file)));
  }
  const source = join(dist, 'v3/resolve.js');
  const original = readFileSync(source, 'utf8');
  const seam = 'caption: captionCrop(page, candidate, body),';
  assert.equal(original.split(seam).length, 2);
  const tight = original.replace(seam, 'caption: { rect: candidate.rect, text: candidate.text, parts: candidate.parts },');
  const generated = {};
  for (const name of ['noMargin', 'v3Caption']) {
    const code = tight.replace(/from '(\.[^']+)'/gu, (_, spec) => {
      const url = spec === './captions.js' && name === 'v3Caption'
        ? pathToFileURL(join(old, 'v3/captions.js')) : new URL(spec, pathToFileURL(source));
      return `from '${url}'`;
    });
    const path = join(dir, `${name}.mjs`);
    writeFileSync(path, code, { flag: 'wx', mode: 0o600 });
    generated[name] = (await import(pathToFileURL(path))).resolvePageV3;
  }
  return generated;
}

export async function devControl() {
  const inputs = await devInputs();
  const before = precedent(inputs);
  const receipt = pinnedJson(join(trackA, 'dev-audit/receipt.local.json'), frozen.pins.receiptSha256);
  const documents = inputs.docs.map((doc, i) => {
    const paper = receipt.papers[i];
    assert.equal(paper.pdfSha256, doc.sha256);
    const load = p => pinnedJson(join(trackA, `dev-run-${receipt.runId}`, p.file), p.sha256);
    const extras = inputs.sample.pages.filter(p => p.paper === i).map(p => p.pageIndex);
    return { doc, path: inputs.documents[i].path, pages: [...new Set([...doc.completePages, ...extras])].sort((a,b) => a-b),
      id: `paper-${String(i).padStart(2, '0')}`, v3: before.v3[i], v4: load(paper.stdout), visual: load(paper.evidence) };
  });
  return { inputs, documents };
}

export async function releasedControl() {
  const { specs, a } = await calculate(blind1Review);
  const control = loadBlindCandidate(specs, previousReceipt, previousFreeze);
  assert.deepEqual([specs.length, specs.reduce((n,d) => n+d.page_count, 0)], [62,2672]);
  return specs.map((doc,i) => ({doc, path: doc.path, id: doc.id, pages: doc.completePages, v3: a[i].records, v4: control[i].records}));
}

async function collect(doc, engines, detector, dir, smoke) {
  const path = join(dir, `${doc.id}.json`);
  const pages = [];
  const bytes = pin(doc.path, doc.doc.sha256);
  const task = getDocument({ data: new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength), ...pdfAssets, verbosity: VerbosityLevel.ERRORS });
  try {
    const pdf = await task.promise;
    for (const pageIndex of doc.pages) {
      const page = await pdf.getPage(pageIndex+1);
      try {
        const [text, operators] = await Promise.all([page.getTextContent(), page.getOperatorList()]);
        const input = {pageIndex, viewBox:documentRect(page.view), ...pdfFigureGeometry(text, operators, OPS)};
        const native = extractPageFigures(input);
        const visual = doc.visual?.[pageIndex] ?? await detector.detect(page, pdf.canvasFactory);
        const args = [input,visual,native];
        const control = resolvePageV3(...args);
        const v4 = doc.v4.filter(r => r.pageIndex === pageIndex);
        const reproduces = JSON.stringify(control) === JSON.stringify(v4);
        const noMargin = engines.noMargin(...args);
        const v3Caption = engines.v3Caption(...args);
        const { proposals, captions, groups } = proposePageV3(...args);
        const options = proposals.map(({captionIndex, caption, body, score}) => ({captionIndex,
          variant:captions.indexOf(caption), body:body.rect, source:body.source, confidence:body.confidence, score}));
        pages.push({pageIndex, reproduces, input, visual, native, captions, groups, options,
          v3:doc.v3.filter(r => r.pageIndex===pageIndex), v4, ...(!reproduces ? {control} : {}), noMargin, v3Caption});
      } finally { page.cleanup(); }
      if (smoke) break;
    }
  } finally { await task.destroy(); }
  const data = JSON.stringify(pages);
  writeFileSync(path, data, {flag:'wx',mode:0o600});
  return { id:doc.id, pdf:doc.doc.sha256, pages:pages.length, reproduced:pages.filter(p=>p.reproduces).length, sha256:digest(data) };
}

async function main(mode) {
  assert(['smoke', 'collect'].includes(mode));
  const smoke = mode === 'smoke';
  const dir = smoke ? join(repo, 'build/v41/smoke') : root;
  const { documents } = await devControl();
  mkdirSync(dir, {mode:0o700});
  const engines = await variants(dir);
  const detector = await createCpuDetector(model);
  const results = [];
  try {
    for (const doc of smoke ? documents.slice(0,1) : documents) {
      const row = await collect(smoke ? {...doc,visual:null} : doc, engines, detector, dir, smoke);
      results.push(row);
      console.log(JSON.stringify(row));
    }
    if (!smoke) for (const doc of await releasedControl()) {
      const row = await collect(doc, engines, detector, dir, false);
      results.push(row);
      console.log(JSON.stringify(row));
    }
  } finally { await detector.release(); }
  console.log(writeJson(join(dir,'receipt.json'), {previousFreeze,previousReceipt,results}));
}
if (isEntry(import.meta.url)) await main(process.argv[2]);
