import { getDocument, GlobalWorkerOptions, OPS, VerbosityLevel, version } from '/pdfjs/legacy/build/pdf.mjs';
import { analyzeDocument, createWasmDetector, modelSha256 } from '/dist/v4/index.js';
import { decodeOutput } from '/dist/v4/decode.js';
import { iou } from '/dist/v3/body-geometry.js';
import * as ort from 'onnxruntime-web/wasm';

const status = document.querySelector('pre');
const root = new URL('/ort/', location.href).href;
const bytes = async path => new Uint8Array(await (await fetch(path)).arrayBuffer());

async function run() {
  const [pdfBytes, model, reference, tensor] = await Promise.all([
    bytes('/sample.pdf'), bytes('/model.onnx'), fetch('/reference.json').then(r => r.json()), bytes('/tensor'),
  ]);
  const hash = await crypto.subtle.digest('SHA-256', pdfBytes);
  const docHash = Array.from(new Uint8Array(hash), v => v.toString(16).padStart(2, '0')).join('');
  if (docHash !== reference.docHash) throw new Error('PDF hash mismatch');
  GlobalWorkerOptions.workerSrc = '/pdfjs/legacy/build/pdf.worker.mjs';
  const asset = name => new URL(`/pdfjs/${name}/`, location.href).href;
  const task = getDocument({ data: pdfBytes, cMapUrl: asset('cmaps'), cMapPacked: true,
    standardFontDataUrl: asset('standard_fonts'), wasmUrl: asset('wasm'), disableFontFace: true,
    verbosity: VerbosityLevel.ERRORS });
  try {
    const pdf = await task.promise;
    const sample = await pdf.getPage(reference.page);
    // Hold the raster fixed to isolate backend drift from browser Canvas differences.
    ort.env.wasm.numThreads = 1;
    ort.env.wasm.wasmPaths = root;
    const session = await ort.InferenceSession.create(model, { executionProviders: ['wasm'], logSeverityLevel: 3 });
    const { output0 } = await session.run({ images: new ort.Tensor('float32', new Float32Array(tensor.buffer), [1, 3, 640, 640]) });
    const decoded = decodeOutput(output0.data, sample);
    output0.dispose();
    await session.release();
    const remaining = new Set(decoded);
    const matching = reference.cpu.map(candidate => {
      let best = 0, picked;
      for (const other of remaining) {
        if (candidate.kind !== other.kind) continue;
        const overlap = iou(candidate.rect, other.rect);
        if (overlap > best) { best = overlap; picked = other; }
      }
      if (picked) remaining.delete(picked);
      return { kind: candidate.kind, iou: best, scoreDelta: picked ? picked.score - candidate.score : null };
    });
    const start = performance.now();
    const detector = await createWasmDetector(model, root);
    try {
      const counts = [];
      const { records, index, visionSeconds } = await analyzeDocument(pdf, OPS, detector, docHash, {
        onVisualPage: (i, detections) => {
          counts.push(detections.length);
          status.textContent = `WASM · ${i + 1} / ${pdf.numPages}`;
        },
      });
      return { environment: navigator.userAgent, crossOriginIsolated, runtime: ort.env.versions.web,
        threads: ort.env.wasm.numThreads, pdfjs: version, docHash, modelSha256, engineVersion: index.engineVersion,
        samplePage: reference.page, inputSha256: reference.inputSha256, sameTensor: { cpu: reference.cpu.length,
          wasm: decoded.length, matching }, pages: index.pages.length, counts, records: records.length,
        items: index.items.length, mentions: index.items.reduce((n, i) => n + i.mentions.length, 0),
        visionSeconds, seconds: (performance.now() - start) / 1000 };
    } finally { await detector.release(); }
  } finally { await task.destroy(); }
}

try {
  const result = await run();
  const reply = await fetch('/result', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(result) });
  if (!reply.ok) throw new Error(await reply.text());
  status.textContent = JSON.stringify(result, null, 2);
  status.dataset.result = 'ok';
} catch (error) {
  status.textContent = String(error.stack ?? error);
  status.dataset.result = 'failed';
}
