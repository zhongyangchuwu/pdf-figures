import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { InferenceSession, Tensor, env } from 'onnxruntime-node';
import { getDocument, VerbosityLevel, version as pdfjsVersion } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { checkPdfs, digest, fileHash, pinnedJson, readJson, repo, scoreInputs } from '../detection-v3/custody.mjs';

// For an isolated compile, set PDF_FIGURES_PARITY_MODULES=../../build/v4/parity/js/v4/.
const modules = new URL(process.env.PDF_FIGURES_PARITY_MODULES ?? '../../dist/v4/', import.meta.url);
const compiledSha256 = Object.fromEntries(['raster.js', 'preprocess.js', 'decode.js'].map(file =>
  [file, digest(readFileSync(new URL(file, modules)))]));
const { INPUT_SIZE: size, preprocessRgba } = await import(new URL('preprocess.js', modules));
const { renderInput } = await import(new URL('raster.js', modules));
const { decodeOutput } = await import(new URL('decode.js', modules));
const assets = name => fileURLToPath(new URL(`../../${name}/`, import.meta.resolve('pdfjs-dist/legacy/build/pdf.mjs')));
const loadOptions = {
  cMapUrl: assets('cmaps'), cMapPacked: true, standardFontDataUrl: assets('standard_fonts'),
  wasmUrl: assets('wasm'), disableFontFace: true, verbosity: VerbosityLevel.ERRORS,
};
const outDir = join(repo, 'build/v4/parity');
const receiptPath = join(repo, 'build/v31/dev-audit/receipt.local.json');
const oldRevision = 'poppler640-square-bicubic-rgb-v1';
const strategyKey = 'pdfjs640-square-bicubic-rgb-v1';
const oldEvidence = readJson(join(repo, 'build/v3-renderer-study/summary.json'));
const plane = size * size;
const round = value => Number(value.toFixed(6));
const input = () => new Float32Array(3 * plane);

function persistTensor(name, tensor) {
  const bytes = new Uint8Array(tensor.buffer, tensor.byteOffset, tensor.byteLength);
  const file = `tensors/${name}.f32`;
  writeFileSync(join(outDir, file), bytes);
  return { file, sha256: digest(bytes), values: tensor.length };
}

async function alternateRaster(page, factory, { square = false, factor = 1, fit = false, x = 0, y = 0,
  background = '#fff' } = {}) {
  const view = page.getViewport({ scale: 1 });
  const scale = factor * size / Math.max(view.width, view.height);
  const viewport = square ? view : page.getViewport({ scale });
  const width = square ? size : view.width >= view.height ? factor * size : Math.ceil(view.width * scale);
  const height = square ? size : view.height >= view.width ? factor * size : Math.ceil(view.height * scale);
  const holder = factory.create(width, height);
  try {
    await page.render({ canvas: holder.canvas, canvasContext: holder.context, viewport,
      transform: square || fit || x || y
        ? [square || fit ? width / viewport.width : 1, 0, 0,
          square || fit ? height / viewport.height : 1, x, y] : undefined,
      background }).promise;
    return { width, height, data: holder.context.getImageData(0, 0, width, height).data };
  } finally {
    factory.destroy(holder);
  }
}

async function renderAlternates(page, factory, target, options) {
  const { width, height, data } = await alternateRaster(page, factory, options);
  preprocessRgba(data, width, height, target);
}

function bilinearCenters({ data, width, height }, target) {
  // At the 640 longest-edge raster, only the short axis is resampled.
  assert(width === size || height === size);
  const horizontal = width !== size;
  const span = horizontal ? width : height;
  const positions = Array.from({ length: size }, (_, i) => {
    const center = Math.max(0, Math.min(span - 1, (i + 0.5) * span / size - 0.5));
    const first = Math.floor(center);
    return { first, second: Math.min(span - 1, first + 1), fraction: center - first };
  });
  const inverse255 = Math.fround(1 / 255);
  for (let y = 0; y < size; y++) {
    for (let x = 0, i = y * size; x < size; x++, i++) {
      const { first, second, fraction } = positions[horizontal ? x : y];
      const a = 4 * (horizontal ? y * width + first : first * width + x);
      const b = 4 * (horizontal ? y * width + second : second * width + x);
      for (let c = 0; c < 3; c++) {
        target[c * plane + i] = Math.round(data[a + c] * (1 - fraction) + data[b + c] * fraction) * inverse255;
      }
    }
  }
}

const coverageVariants = ['coverageEncodedControl', 'coverageSqrtAlpha', 'coverageSquaredAlpha', 'coverageLinearSrgb'];
const srgbToLinear = value => value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
const linearToSrgb = value => value <= 0.0031308 ? value * 12.92 : 1.055 * value ** (1 / 2.4) - 0.055;

function compositeCoverage(source, opaque, variant) {
  let grayPartialPixels = 0;
  for (let i = 0; i < source.length; i += 4) {
    const alpha = source[i + 3] / 255;
    const gray = source[i];
    // Use actual coverage from a transparent render rather than remapping midtone artwork.
    if (alpha > 0 && alpha < 1 && gray === source[i + 1] && gray === source[i + 2] && gray !== 255) {
      grayPartialPixels++;
      let composited;
      if (variant === 'coverageLinearSrgb') {
        composited = 255 * linearToSrgb(1 - alpha + alpha * srgbToLinear(gray / 255));
      } else {
        const coverage = variant === 'coverageSqrtAlpha' ? Math.sqrt(alpha) :
          variant === 'coverageSquaredAlpha' ? alpha * alpha : alpha;
        composited = 255 - coverage * (255 - gray);
      }
      opaque[i] = opaque[i + 1] = opaque[i + 2] = composited;
    } else {
      for (let c = 0; c < 3; c++) opaque[i + c] = 255 - alpha * (255 - source[i + c]);
    }
    opaque[i + 3] = 255;
  }
  return grayPartialPixels;
}

function popplerPixels(file, page) {
  const exec = (name, args) => execFileSync(name, args, {
    env: { ...process.env, LC_ALL: 'C' }, timeout: 5000, maxBuffer: 8e6, stdio: ['ignore', 'pipe', 'pipe'],
  });
  const ppm = exec('pdftoppm', ['-f', `${page}`, '-l', `${page}`, '-singlefile', '-cropbox', '-scale-to', `${size}`, file]);
  const header = /^P6\n(\d+) (\d+)\n255\n/u.exec(ppm.toString('ascii', 0, 100));
  assert(header);
  const width = Number(header[1]), height = Number(header[2]);
  assert.equal(ppm.length - header[0].length, 3 * width * height);
  const rgba = new Uint8ClampedArray(4 * width * height);
  for (let i = header[0].length, j = 0; i < ppm.length; i += 3, j += 4) {
    rgba[j] = ppm[i];
    rgba[j + 1] = ppm[i + 1];
    rgba[j + 2] = ppm[i + 2];
    rgba[j + 3] = 255;
  }
  const boxes = exec('pdfinfo', ['-box', '-f', `${page}`, '-l', `${page}`, file]).toString();
  const box = name => new RegExp(`^Page\\s+${page}\\s+${name}:\\s+(.+)$`, 'mu').exec(boxes)[1].trim().split(/\s+/u).map(Number);
  return { ppm, rgba, width, height, cropBox: box('CropBox'), mediaBox: box('MediaBox') };
}

function pythonTensor(ppm) {
  const result = execFileSync(process.env.PDF_FIGURES_V3_PYTHON || 'python3', ['-B', '-c', `
import io, sys
import numpy as np
from PIL import Image
with Image.open(io.BytesIO(sys.stdin.buffer.read())) as source:
    rgb = np.asarray(source.resize((${size}, ${size}), Image.Resampling.BICUBIC))
    tensor = np.multiply(rgb.transpose(2, 0, 1), np.float32(1 / 255), dtype=np.float32)
sys.stdout.buffer.write(tensor.astype('<f4', copy=False).tobytes())
`], { input: ppm, timeout: 5000, maxBuffer: 8e6 });
  return new Float32Array(result.buffer, result.byteOffset, result.byteLength / 4);
}

function error(expected, actual) {
  assert.equal(expected.length, actual.length);
  let total = 0, maxAbsError = 0, changed = 0, pixelsOver16 = 0;
  for (let i = 0; i < plane; i++) {
    let over16 = false;
    for (let c = 0; c < 3; c++) {
      const index = c * plane + i;
      const delta = Math.abs(expected[index] - actual[index]);
      maxAbsError = Math.max(maxAbsError, delta);
      total += delta;
      changed += Number(delta !== 0);
      over16 ||= delta * 255 > 16;
    }
    pixelsOver16 += Number(over16);
  }
  return { maxAbsError, meanAbsError: total / expected.length, changedValues: changed,
    mean8bitAbsError: round(total * 255 / expected.length), pixelsAnyChannelDeltaOver16: round(pixelsOver16 / plane) };
}

function iou(a, b) {
  const overlap = Math.max(0, Math.min(a[2], b[2]) - Math.max(a[0], b[0])) *
    Math.max(0, Math.min(a[3], b[3]) - Math.max(a[1], b[1]));
  return overlap / ((a[2] - a[0]) * (a[3] - a[1]) + (b[2] - b[0]) * (b[3] - b[1]) - overlap);
}

function compare(expected, actual) {
  const peers = expected.map(a => actual.flatMap((b, bi) => {
    const intersection = a.kind === b.kind ? iou(a.rect, b.rect) : 0;
    return intersection >= 0.5 ? [{ bi, intersection }] : [];
  }).sort((a, b) => b.intersection - a.intersection));
  const assignment = new Map();
  function match(ai, seen) {
    for (const { bi, intersection } of peers[ai]) {
      if (seen.has(bi)) continue;
      seen.add(bi);
      if (!assignment.has(bi) || match(assignment.get(bi).ai, seen)) {
        assignment.set(bi, { ai, intersection });
        return true;
      }
    }
    return false;
  }
  for (let ai = 0; ai < expected.length; ai++) match(ai, new Set());
  const matched = new Set([...assignment.values()].map(({ ai }) => ai));
  const matches = [...assignment].map(([bi, { ai, intersection }]) => ({
    expectedIndex: ai, actualIndex: bi, kind: expected[ai].kind, iou: round(intersection),
    expectedScore: expected[ai].score, actualScore: actual[bi].score,
  })).sort((a, b) => a.expectedIndex - b.expectedIndex);
  return { hits: matches.length, matches, missing: expected.filter((_, i) => !matched.has(i)),
    added: actual.filter((_, i) => !assignment.has(i)), detections: actual };
}

function redBounds(tensor, page) {
  let left = size, top = size, right = 0, bottom = 0;
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const i = y * size + x;
    if (tensor[i] > 0.8 && tensor[plane + i] < 0.4 && tensor[2 * plane + i] < 0.4) {
      left = Math.min(left, x); right = Math.max(right, x + 1);
      top = Math.min(top, y); bottom = Math.max(bottom, y + 1);
    }
  }
  assert(left < right && top < bottom);
  const rows = 8400;
  const output = new Float32Array(rows * 14);
  output[0] = (left + right) / 2; output[rows] = (top + bottom) / 2;
  output[2 * rows] = right - left; output[3 * rows] = bottom - top; output[7 * rows] = 1;
  return { pixels: [left, top, right, bottom], pdf: decodeOutput(output, page)[0].rect };
}

function syntheticPdf() {
  const rotations = [0, 90, 180, 270];
  const stream = '1 0 0 rg 47 87 50 64 re f\n';
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /MediaBox [-15 -30 240 320] /CropBox [20 40 220 300] /Kids [4 0 R 5 0 R 6 0 R 7 0 R] /Count 4 >>',
    `<< /Length ${stream.length} >>\nstream\n${stream}endstream`,
    ...rotations.map(rotation => `<< /Type /Page /Parent 2 0 R /UserUnit 2 /Rotate ${rotation} /Contents 3 0 R >>`),
  ];
  let pdf = '%PDF-1.6\n';
  const offsets = objects.map((object, index) => {
    const offset = pdf.length;
    pdf += `${index + 1} 0 obj\n${object}\nendobj\n`;
    return `${String(offset).padStart(10, '0')} 00000 n \n`;
  });
  return `${pdf}xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.join('')}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${pdf.length}\n%%EOF\n`;
}

async function withPdf(path, extra, callback) {
  const task = getDocument({ ...loadOptions, ...extra, data: Uint8Array.from(readFileSync(path)) });
  try { return await callback(await task.promise); } finally { await task.destroy(); }
}

const model = join(repo, 'build/v4/vision/model.onnx');
const { frozen, frozenSha256, docs, documents } = await scoreInputs();
const selected = [0, 4, 7, 12]; // The four pages in v3-renderer-study, in the same order.
await checkPdfs(selected.map(i => documents[i]));
const receiptBytes = readFileSync(receiptPath);
const receipt = JSON.parse(receiptBytes);
assert.equal(receipt.inputs.dev47Sha256, frozenSha256);
assert.equal(receipt.inputs.modelSha256, frozen.modelSha256);
assert.equal(await fileHash(model), frozen.modelSha256);
const session = await InferenceSession.create(model, { executionProviders: ['cpu'], intraOpNumThreads: 2,
  logSeverityLevel: 3, extra: { session: { intra_op: { allow_spinning: '0' } } } });
async function infer(tensor, page) {
  const { output0 } = await session.run({ images: new Tensor('float32', tensor, [1, 3, size, size]) });
  assert.deepEqual(output0.dims, [1, 14, 8400]);
  assert(output0.data instanceof Float32Array);
  return decodeOutput(output0.data, page);
}

const report = { schema: 1, dataset: 'Dev47 (prior four renderer-study pages) + synthetic', runtime: env.versions.node,
  pdfjsVersion, compiledSha256, modelSha256: frozen.modelSha256, dev47Sha256: frozenSha256, receiptSha256: digest(receiptBytes),
  match: 'maximum-cardinality 1:1 by same class and PDF-unit IoU >= 0.5', selected: 'production', probes: [], synthetic: [] };
// Python produces little-endian bytes and Node exposes the native Float32Array view.
assert.equal(new Uint8Array(Uint32Array.of(1).buffer)[0], 1, 'parity tensors require a little-endian host');
mkdirSync(join(outDir, 'tensors'), { recursive: true });
report.tensorFormat = { encoding: 'float32-le', shape: [1, 3, size, size], relativeTo: 'summary.json' };
try {
  for (const [i, index] of selected.entries()) {
    const doc = documents[index];
    const physicalPage = docs[index].completePages[0] + 1;
    const old = oldEvidence.probes[i + 1];
    assert.equal(old.physicalPage, physicalPage);
    const cachePath = join(repo, 'build/v3/vision/cache', oldRevision, frozen.modelSha256, `${doc.sha256}.json`);
    const { pdfSha256, cacheSha256 } = receipt.papers[index];
    assert.equal(pdfSha256, doc.sha256);
    const cache = pinnedJson(cachePath, cacheSha256);
    assert.deepEqual(cache.key, [doc.sha256, frozen.modelSha256, oldRevision]);
    const reference = cache.pages[physicalPage - 1];
    assert.equal(reference.length, old.poppler);
    const { ppm, rgba, width, height, cropBox, mediaBox } = popplerPixels(doc.path, physicalPage);
    const py = pythonTensor(ppm);
    const ts = input();
    preprocessRgba(rgba, width, height, ts);
    const probe = { case: old.case, paperIndex: index, physicalPage, pdfSha256, cacheSha256, reference,
      geometry: { cropBox, mediaBox, popplerRaster: [width, height] },
      samePixelsPreprocessing: {
        ...error(py, ts),
        pillowNumpy: persistTensor(`${old.case}-pillow-numpy`, py),
        typescript: persistTensor(`${old.case}-typescript`, ts),
      },
      variants: {},
    };
    await withPdf(doc.path, {}, async pdf => {
      const page = await pdf.getPage(physicalPage);
      Object.assign(probe.geometry, { pdfjsView: page.view, userUnit: page.userUnit, rotation: page.rotate });
      for (const [name, render] of [
        ['popplerSamePixels', async () => {}],
        ['directSquare', (...args) => renderAlternates(...args, { square: true })],
        ['production', renderInput],
        ['native2x', (...args) => renderAlternates(...args, { factor: 2 })],
        ['integerExtent', (...args) => renderAlternates(...args, { fit: true })],
        ['halfPixelEarlier', (...args) => renderAlternates(...args, { x: -0.5, y: -0.5 })],
        ['halfPixelLater', (...args) => renderAlternates(...args, { x: 0.5, y: 0.5 })],
        ['native1_5x', (...args) => renderAlternates(...args, { factor: 1.5 })],
        ['halfPixelLeft', (...args) => renderAlternates(...args, { x: -0.5 })],
        ['halfPixelUp', (...args) => renderAlternates(...args, { y: -0.5 })],
        ['native1_125x', (...args) => renderAlternates(...args, { factor: 1.125 })],
      ]) {
        await render(page, pdf.canvasFactory, ts);
        probe.variants[name] = { rasterError: error(py, ts), ...compare(reference, await infer(ts, page)) };
      }
      const opaque = await alternateRaster(page, pdf.canvasFactory);
      bilinearCenters(opaque, ts);
      probe.variants.bilinearCenters = { rasterError: error(py, ts), ...compare(reference, await infer(ts, page)) };
      const transparent = await alternateRaster(page, pdf.canvasFactory, { background: 'rgba(0,0,0,0)' });
      assert.deepEqual([opaque.width, opaque.height], [transparent.width, transparent.height]);
      for (const name of coverageVariants) {
        const grayPartialPixels = compositeCoverage(transparent.data, opaque.data, name);
        preprocessRgba(opaque.data, opaque.width, opaque.height, ts);
        probe.variants[name] = { grayPartialPixels, rasterError: error(py, ts), ...compare(reference, await infer(ts, page)) };
      }
    });
    for (const [name, extra] of [
      ['systemFonts', { useSystemFonts: true }],
      ['fontFace', { disableFontFace: false }],
      ['withoutCMaps', { cMapUrl: undefined }],
    ]) {
      await withPdf(doc.path, extra, async pdf => {
        const page = await pdf.getPage(physicalPage);
        await renderInput(page, pdf.canvasFactory, ts);
        probe.variants[name] = { rasterError: error(py, ts), ...compare(reference, await infer(ts, page)) };
      });
    }
    report.probes.push(probe);
  }
  const synthetic = join(outDir, 'rotated-crop.pdf');
  writeFileSync(synthetic, syntheticPdf());
  await withPdf(synthetic, {}, async pdf => {
    for (let physicalPage = 1; physicalPage <= pdf.numPages; physicalPage++) {
      const page = await pdf.getPage(physicalPage);
      const { ppm, rgba, width, height, cropBox, mediaBox } = popplerPixels(synthetic, physicalPage);
      const py = pythonTensor(ppm);
      const ts = input();
      preprocessRgba(rgba, width, height, ts);
      const samePixelsPreprocessing = error(py, ts);
      const expected = [47, 87, 97, 151];
      const reference = redBounds(py, page);
      await renderInput(page, pdf.canvasFactory, ts);
      const actual = redBounds(ts, page);
      const maxPdfError = Math.max(...actual.pdf.map((x, i) => Math.abs(x - expected[i])));
      assert(maxPdfError <= 0.8);
      report.synthetic.push({ physicalPage, rotation: page.rotate, userUnit: page.userUnit, cropBox, mediaBox,
        popplerRaster: [width, height], expected, reference, actual, maxPdfError, iou: round(iou(actual.pdf, expected)),
        samePixelsPreprocessing, rasterError: error(py, ts) });
    }
  });
} finally {
  await session.release();
}
report.totals = Object.fromEntries(Object.keys(report.probes[0].variants).map(name => {
  const rows = report.probes.map(probe => probe.variants[name]);
  const sum = values => values.reduce((total, value) => total + value, 0);
  const ious = rows.flatMap(row => row.matches.map(entry => entry.iou));
  return [name, { hits: sum(rows.map(row => row.hits)), misses: sum(rows.map(row => row.missing.length)),
    added: sum(rows.map(row => row.added.length)), meanIou: ious.length ? round(sum(ious) / ious.length) : null,
    minIou: ious.length ? Math.min(...ious) : null }];
}));
report.strategy = {
  key: strategyKey,
  variant: report.selected,
  ...report.totals[report.selected],
  pages: report.probes.map(probe => {
    const { hits, missing, added, matches } = probe.variants[report.selected];
    return { case: probe.case, paperIndex: probe.paperIndex, physicalPage: probe.physicalPage, hits,
      misses: missing.length, added: added.length, matchedIoUs: matches.map(({ iou }) => iou) };
  }),
};
writeFileSync(join(outDir, 'summary.json'), `${JSON.stringify(report, null, 2)}\n`);
console.log(JSON.stringify(report.totals, null, 2));
