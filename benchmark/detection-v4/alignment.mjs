import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { digest, isEntry, pin, pinnedJson, repo } from '../detection-v3/custody.mjs';
import { engineVersion, modelSha256 } from '../../dist/v4/index.js';
import { auditRoot } from './dev-inputs.mjs';

const base = join(repo, 'build/v4');

export function verifyAlignment(receiptSha256) {
  const dev = pinnedJson(join(auditRoot, 'receipt.local.json'), receiptSha256);
  const parityBytes = readFileSync(join(base, 'parity/summary.json'));
  const parity = JSON.parse(parityBytes);
  assert.equal(parity.dev47Sha256, dev.inputs.dev47Sha256);
  assert.equal(parity.modelSha256, modelSha256);
  for (const name of ['raster.js', 'preprocess.js', 'decode.js'])
    pin(join(repo, 'dist/v4', name), parity.compiledSha256[name]);
  const { production, popplerSamePixels, directSquare } = parity.totals;
  assert.deepEqual([parity.probes.length, popplerSamePixels.hits, popplerSamePixels.misses,
    popplerSamePixels.added, directSquare.hits], [4, 22, 0, 0, 19]);
  assert.deepEqual(parity.synthetic.map(p => p.rotation).sort((a, b) => a - b), [0, 90, 180, 270]);
  for (const p of parity.synthetic) {
    assert.equal(p.userUnit, 2);
    assert(p.maxPdfError <= 0.8);
    assert.equal(p.samePixelsPreprocessing.changedValues, 0);
  }
  const samePixels = [];
  for (const probe of parity.probes) {
    const { pillowNumpy, typescript, changedValues } = probe.samePixelsPreprocessing;
    assert.deepEqual([changedValues, typescript.values, pillowNumpy.values], [0, 3 * 640 * 640, 3 * 640 * 640]);
    assert.equal(typescript.sha256, pillowNumpy.sha256);
    for (const tensor of [pillowNumpy, typescript]) {
      assert.match(tensor.file, /^tensors\/[\w-]+\.f32$/u);
      assert.equal(pin(join(base, 'parity', tensor.file), tensor.sha256).length, tensor.values * 4);
    }
    const row = dev.papers.find(p => p.pdfSha256 === probe.pdfSha256);
    const pages = pinnedJson(join(base, `dev-run-${dev.runId}`, row.evidence.file), row.evidence.sha256);
    const observed = pages[probe.physicalPage - 1];
    assert.deepEqual(observed, probe.variants.production.detections, 'Dev CLI must serve the measured production strategy');
    samePixels.push({ case: probe.case, values: typescript.values, sha256: typescript.sha256 });
  }
  assert.equal(production.hits + production.misses, 22);
  assert(production.hits > directSquare.hits && production.misses <= 1, 'unresolved raster proposal loss');
  const wasmBytes = readFileSync(join(base, 'wasm/summary.json'));
  const wasm = JSON.parse(wasmBytes);
  assert.equal(wasm.modelSha256, modelSha256);
  assert.equal(wasm.engineVersion, engineVersion);
  const paper = dev.papers.find(p => p.pdfSha256 === wasm.docHash);
  assert.equal(wasm.pages, paper.pages);
  assert.equal(wasm.counts.length, paper.pages);
  assert.equal(wasm.threads, 1);
  assert.equal(wasm.runtime, parity.runtime);
  assert.equal(wasm.pdfjs, parity.pdfjsVersion);
  const { cpu, wasm: candidates, matching } = wasm.sameTensor;
  assert(cpu > 0 && candidates === cpu && matching.length === cpu && matching.every(x => x.iou > .95));
  return { paritySha256: digest(parityBytes), wasmSha256: digest(wasmBytes), samePixels,
    syntheticMaxError: Math.max(...parity.synthetic.map(p => p.maxPdfError)), strategy: parity.strategy,
    alternatives: parity.totals, wasm };
}

if (isEntry(import.meta.url)) console.log(JSON.stringify(verifyAlignment(process.argv[2]).strategy));
