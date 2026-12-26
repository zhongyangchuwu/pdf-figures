import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { checkPdfs, digest, identity, isEntry, pageKey, paperFile, pinnedJson, runPaths } from '../detection-v3/custody.mjs';
import { validateV3 } from '../detection-v3/score.mjs';
import { displayBox } from '../detection-v3/visual.mjs';
import { dpi, json, out, pngRender, scope, selection } from './dev30-sample.mjs';
import { truth } from './dev30-truth.mjs';

const runId = 'formal-v3-fidelity';
const receiptSha256 = '82aa44c743b3e00e4192ae1533b6a2600c18b33743e27542b40e11355a4a8b54';
const reviewIndexSha256 = 'c73c7689ee4af0544e620ac402023bff5112649e4e7ef3b5f3ad969aedf9bb54';
const truthSha256 = 'a5849d9d1616afa8f0c81b50a3cc6f209c818eeaf08323473934cc4617863f6f';
export const pins = { runId, receiptSha256, reviewIndexSha256, truthSha256 };

function approvedRecords({ docs, excluded }) {
  const { folder, seal } = runPaths(runId);
  const receipt = pinnedJson(join(folder, 'receipt.local.json'), receiptSha256);
  const released = pinnedJson(seal, receipt.sealSha256);
  const review = pinnedJson(join(folder, 'review-index.local.json'), reviewIndexSha256);
  for (const value of [receipt, released]) assert.deepEqual([value.schema, value.runId, value.phase], [1, runId, 'fresh-cli-no-cache']);
  assert.deepEqual([review.schema, review.runId, review.receiptSha256], [1, runId, receiptSha256]);
  assert.equal(receipt.interrupted, false);
  assert.equal(receipt.frozenSha256, released.frozenSha256);
  assert.deepEqual(released.documents, docs.map(identity));
  assert.deepEqual(receipt.papers.map(identity), released.documents);
  assert.deepEqual(review.papers.map(identity), released.documents);
  assert.equal(review.pages.length, excluded.length);
  assert.deepEqual(new Set(review.pages.map(p => pageKey(p.sha256, p.pageIndex))), new Set(excluded.map(p => pageKey(p.sha256, p.pageIndex))));
  const rawByPaper = receipt.papers.map((p, i) => {
    assert.deepEqual([p.status, p.code, p.signal, p.error], ['ok', 0, null, null]);
    assert.deepEqual([p.vision.cache, p.vision.inferredPages], ['off', p.page_count]);
    assert.deepEqual([review.papers[i].status, review.papers[i].raw], ['ok', p.stdout]);
    assert.equal(p.stdout.file, paperFile(i, 'figures.json'));
    assert.deepEqual(p, JSON.parse(readFileSync(join(folder, paperFile(i, 'receipt.json')))));
    const raw = pinnedJson(join(folder, p.stdout.file), p.stdout.sha256);
    validateV3(docs[i], raw);
    assert.equal(raw.length, p.nativeRecords);
    return Map.groupBy(raw.entries(), ([, record]) => record.pageIndex);
  });
  const paperBySha = new Map(docs.map((p, i) => [p.sha256, i]));
  for (const p of review.pages) assert.deepEqual(p.emitted, (rawByPaper[paperBySha.get(p.sha256)].get(p.pageIndex) ?? []).map(([id]) => id));
  return rawByPaper;
}

function pdfGeometry(path, pageIndex) {
  const page = String(pageIndex + 1);
  const info = execFileSync('pdfinfo', ['-f', page, '-l', page, '-box', path], { env: { ...process.env, LC_ALL: 'C' }, encoding: 'utf8', timeout: 5000 });
  const crop = /^Page\s+(?:\d+\s+)?CropBox:\s+([^\n]+)/mu.exec(info)?.[1].trim().split(/\s+/u).map(Number);
  const angle = /^Page\s+(?:\d+\s+)?rot:\s+(-?\d+)/mu.exec(info)?.[1];
  assert(crop && angle !== undefined, 'missing CropBox or /Rotate');
  return { crop, rotate: (Number(angle) % 360 + 360) % 360 };
}

export function pixelBounds(rect, [width, height], [sx, sy]) {
  const [l, t, r, b] = rect;
  assert(l < r && t < b && rect.every(Number.isFinite));
  const x = Math.max(0, Math.floor(l * sx)), y = Math.max(0, Math.floor(t * sy));
  const x2 = Math.min(width, Math.ceil(r * sx)), y2 = Math.min(height, Math.ceil(b * sy));
  const outside = l * sx < -0.1 || t * sy < -0.1 || r * sx > width + 0.1 || b * sy > height + 0.1;
  return { outside, pixels: x2 > x && y2 > y ? [x, y, x2 - x, y2 - y] : null };
}

function pngAsset(file) {
  const bytes = readFileSync(join(out, file));
  assert(bytes.length >= 24 && bytes.subarray(0, 8).toString('hex') === '89504e470d0a1a0a' && bytes.toString('ascii', 12, 16) === 'IHDR', file);
  const size = [bytes.readUInt32BE(16), bytes.readUInt32BE(20)];
  assert(size.every(v => v > 0));
  return { file, size, sha256: digest(bytes) };
}

function evidencePage(p, doc, raw) {
  const source = pngAsset(`source/${p.key}.png`);
  const geometry = pdfGeometry(doc.path, p.pageIndex);
  const [, , w, h] = displayBox(geometry.crop, geometry);
  const scale = dpi / 72;
  assert(source.size.every((n, i) => Math.abs(n - [w, h][i] * scale) <= 1.1), `source raster size ${p.key}`);
  const folder = `assets/${p.key}`;
  mkdirSync(join(out, folder), { recursive: true });
  const saved = new Map();
  function render(name, rect, factor) {
    const extent = pixelBounds(rect, source.size, factor);
    if (!extent.pixels) return extent;
    const [x, y, w, h] = extent.pixels;
    const key = extent.pixels.join(':');
    let asset = saved.get(key);
    if (!asset) {
      const stem = `${folder}/${name}`;
      pngRender(doc.path, p.pageIndex, join(out, stem), ['-x', x, '-y', y, '-W', w, '-H', h].map(String));
      asset = pngAsset(`${stem}.png`);
      assert(asset.size.every((n, i) => Math.abs(n - extent.pixels[i + 2]) <= 1), `unusable raster crop ${stem}`);
      saved.set(key, asset);
    }
    return { ...extent, ...asset };
  }
  const original = (name, box) => render(name, box, source.size.map(n => n / 1000));
  const prediction = (name, box) => render(name, displayBox(box, geometry), [scale, scale]);
  const t = truth[p.key];
  const objects = t.objects.map(({ body, caption, notes, ...obj }, i) => ({ ...obj, body: original(`truth-${i}-body`, body),
    caption: original(`truth-${i}-caption`, caption), ...(notes && { notes: original(`truth-${i}-notes`, notes) }) }));
  const captionOnly = t.captionOnly.map(({ caption, ...obj }, i) => ({ ...obj, caption: original(`truth-caption-only-${i}`, caption) }));
  const records = raw.map(([id, r]) => ({ id, kind: r.kind, label: r.label, subpanels: r.subpanels.length,
    body: r.body && { image: prediction(`v3-${id}-body`, r.body.rect), parts: r.body.rects.map((b, i) => prediction(`v3-${id}-body-p${i}`, b)) },
    caption: { text: r.caption.text, image: prediction(`v3-${id}-caption`, r.caption.rect), parts: r.caption.parts.map((b, i) => ({
      text: b.text, image: prediction(`v3-${id}-caption-p${i}`, b.rect),
    })) },
  }));
  return { ...p, source, geometry, type: t.type, note: t.note, objects, captionOnly, records };
}

if (isEntry(import.meta.url)) {
  const [mode, ...extra] = process.argv.slice(2);
  assert(['seal-truth', 'evidence'].includes(mode) && !extra.length, 'usage: node dev30-evidence.mjs seal-truth|evidence');
  if (mode === 'seal-truth') {
    const contents = json({ sampleSha256: digest(readFileSync(join(out, 'sample.json'))), pages: truth });
    assert.equal(digest(contents), truthSha256, 'source-only truth changed');
    try {
      writeFileSync(join(out, 'truth-frozen.json'), contents, { flag: 'wx' });
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      assert.equal(readFileSync(join(out, 'truth-frozen.json'), 'utf8'), contents);
    }
    console.log(json({ truthSha256 }));
    process.exit(0);
  }
  const inputs = scope();
  const sample = selection(inputs);
  const sampleBytes = json(sample);
  assert.equal(readFileSync(join(out, 'sample.json'), 'utf8'), sampleBytes);
  assert.deepEqual(Object.keys(truth), sample.pages.map(p => p.key));
  const truthFile = pinnedJson(join(out, 'truth-frozen.json'), truthSha256);
  assert.deepEqual(truthFile, { sampleSha256: digest(sampleBytes), pages: truth });
  await checkPdfs(inputs.docs);
  const raw = approvedRecords(inputs);
  const pages = sample.pages.map(p => evidencePage(p, inputs.docs[p.paper], raw[p.paper].get(p.pageIndex) ?? []));
  const version = spawnSync('pdftoppm', ['-v'], { encoding: 'utf8', timeout: 5000 });
  assert.equal(version.status, 0);
  const renderer = `${version.stderr}${version.stdout}`.split('\n')[0];
  const evidence = json({ schema: 1, ...pins, sampleSha256: digest(sampleBytes), dpi, renderer, pages });
  writeFileSync(join(out, 'evidence.json'), evidence);
  console.log(json({ sha256: digest(evidence), pages: pages.length, records: pages.reduce((n, p) => n + p.records.length, 0) }));
}
