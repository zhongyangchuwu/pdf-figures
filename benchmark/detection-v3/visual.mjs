import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { checkPdfs, contained, digest, frozenInputs, isEntry, pageKey, paperFile, pin, pinnedJson, repo, runPaths, sha, writeJson } from './custody.mjs';
import { publish, visualRoot } from './visual-report.mjs';

const baseline = join(repo, 'build/zotero-figure');
const build = join(repo, 'build');
const scores = ['0.5', '0.75'];
const streams = ['body', 'caption', 'pair'];
const dpi = 144;
const pngSignature = Buffer.from('89504e470d0a1a0a', 'hex');
const options = { env: { ...process.env, LC_ALL: 'C' }, timeout: 8000, stdio: ['ignore', 'pipe', 'pipe'] };
function pngSize(bytes) {
  assert(bytes.length >= 24 && bytes.subarray(0, 8).equals(pngSignature) && bytes.toString('ascii', 12, 16) === 'IHDR', 'not a PNG');
  return [bytes.readUInt32BE(16), bytes.readUInt32BE(20)];
}

// A strict, page-local transform: user coordinates are unrotated PDF points;
// displayed coordinates are measured from the crop box in reading orientation.
export function displayBox(rect, { crop: [x0, y0, x1, y1], rotate }) {
  assert(Array.isArray(rect) && rect.length === 4 && rect.every(Number.isFinite), 'invalid PDF rectangle');
  const [l, b, r, t] = rect;
  assert(l < r && b < t, 'empty PDF rectangle');
  switch (rotate) {
    case 0: return [l - x0, y1 - t, r - x0, y1 - b];
    case 90: return [b - y0, l - x0, t - y0, r - x0];
    case 180: return [x1 - r, b - y0, x1 - l, t - y0];
    case 270: return [y1 - t, x1 - r, y1 - b, x1 - l];
    default: throw Error(`Unsupported rotation ${rotate}`);
  }
}

function pageGeometry(document, pageIndex) {
  const page = pageIndex + 1;
  const info = execFileSync('pdfinfo', ['-f', String(page), '-l', String(page), '-box', document.path], { ...options, encoding: 'utf8' });
  const rotation = /^Page\s+(?:\d+\s+)?rot:\s+(-?\d+)/m.exec(info);
  const box = /^Page\s+(?:\d+\s+)?CropBox:\s+([^\n]+)/m.exec(info);
  assert(rotation && box, 'missing CropBox or /Rotate');
  const crop = box[1].trim().split(/\s+/).map(Number);
  const rotate = (Number(rotation[1]) % 360 + 360) % 360;
  const [, , width, height] = displayBox(crop, { crop, rotate });
  return { crop, rotate, points: [width, height] };
}

function inspectPng(root, stage, path, png, expected, ref) {
  const source = realpathSync(png.path);
  assert.equal(source, png.path, 'symlinked archived image');
  assert(contained(root, source), 'archived PNG outside allowed root');
  const bytes = pin(source, png.sha256);
  const size = pngSize(bytes);
  if (expected) assert.deepEqual(size, expected, 'frozen source size');
  writeFileSync(join(stage, path), bytes, { flag: 'wx' });
  return { ref, file: path, sha256: png.sha256, size };
}

function renderer(stage, document, pageIndex, geometry, alias) {
  const clips = new Map();
  const [pageW, pageH] = geometry.points;
  const page = pageIndex + 1;
  const pointsPerPixel = 72 / dpi;
  return (name, rect = null) => {
    const ref = rect === null ? 'v3-original-raster' : 'v3-emitted-raster';
    const display = rect ? displayBox(rect, geometry) : [0, 0, pageW, pageH];
    const [left, top, right, bottom] = display;
    const clipped = [Math.max(left, 0), Math.max(top, 0), Math.min(right, pageW), Math.min(bottom, pageH)];
    const outside = left < -0.01 || top < -0.01 || right > pageW + 0.01 || bottom > pageH + 0.01;
    const extent = { ref, rect, outside };
    if (clipped[0] >= clipped[2] || clipped[1] >= clipped[3]) return { ...extent, unavailable: '框完全超出 PDF CropBox' };
    const [x, y] = clipped.slice(0, 2).map(p => Math.floor(p / pointsPerPixel));
    const [x2, y2] = clipped.slice(2).map(p => Math.ceil(p / pointsPerPixel));
    const pixels = [x, y, x2 - x, y2 - y];
    const key = `${ref}:${pixels.join(',')}`;
    if (clips.has(key)) return { ...clips.get(key), ...extent };
    const file = `assets/${alias}/${name}.png`;
    const prefix = join(stage, file.slice(0, -4));
    const flags = rect ? ['-x', x, '-y', y, '-W', pixels[2], '-H', pixels[3]] : [];
    try {
      execFileSync('pdftoppm', ['-f', page, '-l', page, '-r', dpi, '-cropbox', '-png', '-singlefile', ...flags, document.path, prefix].map(String), options);
      const bytes = readFileSync(join(stage, file));
      const size = pngSize(bytes);
      // Archived CropBox is expressed to hundredths of a pt. Allow one pixel of
      // renderer rounding, but do not silently accept a blank or misplaced slice.
      assert(size.every((v, i) => v > 0 && Math.abs(v - pixels[i + 2]) <= 1), `incompatible raster dimensions ${size}, requested ${pixels.slice(2)}`);
      const asset = { file, sha256: digest(bytes), size, pixels };
      clips.set(key, asset);
      return { ...asset, ...extent };
    } catch (error) {
      rmSync(join(stage, file), { force: true });
      return { ...extent, unavailable: String(error.stderr?.toString().trim() || error.message).slice(0, 500) };
    }
  };
}

function groupedCases(geometry) {
  const result = new Map();
  for (const t of scores) for (const paper of geometry) for (const row of paper.perThreshold[t].cases) {
    if (!result.has(row.label.key)) result.set(row.label.key, {});
    result.get(row.label.key)[t] = Object.fromEntries(streams.map(s => [s, row[s]]));
  }
  return result;
}

function v3Assets(id, record, render) {
  const crop = (key, rect) => render(`v3-${id}-${key}`, rect);
  return {
    id, kind: record.kind, label: record.label, caption: { ...record.caption, image: crop('caption', record.caption.rect),
      parts: record.caption.parts.map((p, i) => ({ ...p, image: crop(`caption-${i}`, p.rect) })) },
    body: record.body && { image: crop('body', record.body.rect), parts: record.body.rects.map((r, i) => crop(`body-${i}`, r)) },
    subpanels: record.subpanels.map(({ label, rect }, i) => ({ label, image: crop(`panel-${i}`, rect) })),
  };
}

function pluginAssets(stage, alias, objects, authorizedRoot) {
  return objects.map((obj, i) => {
    if (!obj.png) return { ...obj, image: { unavailable: '封存插件未披露实发 PNG' } };
    if (obj.reviewAsset) assert.deepEqual(obj.reviewAsset, { status: 'verified', ...obj.png }, 'plugin PNG evidence differs from the frozen review');
    const image = inspectPng(authorizedRoot, stage, `assets/${alias}/plugin-${i}.png`, obj.png, null, 'zotero-figure-emitted-png');
    return { id: obj.id, kind: obj.kind, image, captions: obj.captions, body_parts: obj.body_parts };
  });
}

function targetRow(witness, target, ref, plugin, native, v2, pageRecords, pageIndex) {
  assert.deepEqual([target.key, target.label, target.kind], [witness.targetKey, witness.printed, ref.kind]);
  assert.equal(ref.pageIndex, pageIndex);
  for (const threshold of scores) for (const stream of streams) {
    const hit = target.assignments[threshold][stream];
    if (!hit) continue;
    const { output } = hit;
    assert.equal(output.pageIndex, pageIndex);
    if (stream !== 'caption') assert(pageRecords.get(output.object)?.body, 'body match does not name an emitted body');
    if (stream !== 'body') assert(pageRecords.has(output.caption), 'caption match does not name an emitted caption');
    if (stream === 'pair') assert.equal(output.object, output.caption, 'v3 same-output mismatch');
  }
  const tags = [...new Set([...witness.tags, ...target.tags])];
  const changes = [];
  for (const threshold of scores) for (const stream of streams) {
    const passed = Boolean(target.assignments[threshold][stream]);
    for (const [name, other] of [['插件', plugin[threshold][stream]], ['旧原生', native[threshold][stream]], ['v2', v2[threshold][stream]]]) {
      if (passed !== Boolean(other)) changes.push(`${name} ${stream}@${threshold} ${passed ? '+' : '−'}`);
    }
  }
  return { ...target, tags, changes, ref, paperObservation: witness.paperObservation, plugin };
}

function archivedPluginAudit(root, packetsSha256) {
  const signoff = pinnedJson(join(root, 'signoff.json'), '23fa42f739c0e3982adb120e95c35a90b2b258464cab010226517dd100b12452');
  const evidence = pinnedJson(join(root, 'evidence.json'), signoff.evidenceSha256);
  assert.equal(evidence.packetsSha256, packetsSha256, 'archived hand review is for different plugin outputs');
  const read = (filename, hash) => {
    const [header, ...lines] = pin(join(root, filename), hash).toString('utf8').trimEnd().split(/\r?\n/u);
    const columns = header.split('\t');
    const rows = lines.map(line => {
      const items = line.split('\t');
      assert.equal(items.length, columns.length, `malformed archived ledger ${filename}`);
      return Object.fromEntries(columns.map((k, i) => [k, items[i]]));
    }).filter(r => r.lane === 'plugin');
    const entries = new Map(rows.map(r => [JSON.stringify([r.page, r.target]), r]));
    assert.equal(entries.size, rows.length);
    return entries;
  };
  const targets = read('targets.tsv', signoff.targetsSha256);
  const languages = read('languages.tsv', signoff.languagesSha256);
  return { targets, languages, hashes: { targets: signoff.targetsSha256, languages: signoff.languagesSha256 } };
}

function rasterVersion() {
  const version = spawnSync('pdftoppm', ['-v'], { ...options, encoding: 'utf8' });
  if (version.error) throw version.error;
  assert.equal(version.status, 0, 'pdftoppm version failed');
  return (version.stdout || version.stderr).split('\n', 1)[0];
}

async function prepare(stage, runId, receiptSha256, indexSha256, extra, extraSha) {
  const { folder } = runPaths(runId);
  const { frozen, frozenSha256, documents } = frozenInputs();
  const receipt = pinnedJson(join(folder, 'receipt.local.json'), receiptSha256);
  const review = pinnedJson(join(folder, 'review-index.local.json'), indexSha256);
  assert.deepEqual([receipt.runId, receipt.frozenSha256, review.schema, review.runId, review.receiptSha256],
    [runId, frozenSha256, 1, runId, receiptSha256]);
  const packetRoot = join(baseline, 'review', frozen.paperPacketsRun);
  const packets = pinnedJson(join(packetRoot, 'packets.json'), frozen.paperPacketsSha256);
  const archived = archivedPluginAudit(packetRoot, frozen.paperPacketsSha256);
  assert.deepEqual([archived.targets.size, archived.languages.size], [frozen.counts.targets, frozen.counts.bilingualReference]);
  const reference = pinnedJson(join(baseline, 'score/reference.local.json'), frozen.labelsSha256);
  const refs = new Map(reference.documents.flatMap(d => d.checks.map(t => [t.key, t])));
  const pluginGeometry = pinnedJson(join(baseline, 'score/plugin.first.geometry.local.json'), frozen.pluginFirstGeometrySha256);
  const pluginCases = groupedCases(pluginGeometry.papers);
  const nativeCases = groupedCases(pinnedJson(join(baseline, 'score/native.geometry.local.json'), frozen.nativeGeometrySha256).modes.cold);
  const v2Summary = pinnedJson(join(baseline, 'recovery/candidate-v2/comparison.local.json'), frozen.nativeV2ComparisonSha256);
  const v2Cases = new Map(v2Summary.cases.map(c => [JSON.stringify([c.page, c.target, String(c.threshold)]), c.candidate]));
  const plugin = pinnedJson(join(baseline, 'score/plugin.first.normalized.local.json'), pluginGeometry.normSha256);
  const pluginRoot = realpathSync(join(plugin.run, 'outputs/first'));
  assert(contained(join(baseline, 'run'), pluginRoot), 'plugin assets must be the frozen first-run outputs');
  const originalsRoot = realpathSync(resolve(repo, '../figure-lab/Adoption/Review/bases'));
  assert.deepEqual(review.papers.map(({ id, sha256, page_count }) => [id, sha256, page_count]), documents.map(d => [d.id, d.sha256, d.page_count]));
  const docs = new Map(documents.map(d => [d.sha256, d]));
  const cli = new Map(review.papers.map((p, i) => {
    const source = receipt.papers[i];
    assert.deepEqual([p.id, p.sha256, p.page_count, p.status], [source.id, source.sha256, source.page_count, source.status]);
    if (p.status !== 'ok') { assert.equal(p.raw, null); return [p.sha256, new Map()]; }
    assert.deepEqual(p.raw, source.stdout);
    assert.equal(p.raw.file, paperFile(i, 'figures.json'));
    return [p.sha256, Map.groupBy(pinnedJson(join(folder, p.raw.file), p.raw.sha256).entries(), ([id, row]) => row.pageIndex)];
  }));
  const pluginDocs = new Map(plugin.documents.map(p => [p.sha256, p]));
  const papers = new Map(review.papers.map(p => [p.sha256, p]));
  assert.equal(review.pages.length, frozen.counts.scoredPages);
  assert.deepEqual(new Set(review.pages.map(p => p.alias)), new Set(Object.keys(packets)));
  assert.deepEqual(new Set(review.pages.flatMap(p => p.targets.map(t => t.key))), new Set(refs.keys()));
  assert.equal(review.pages.reduce((n, p) => n + p.targets.length, 0), refs.size);
  const used = new Set(review.pages.map(p => pageKey(p.sha256, p.pageIndex)));
  const extras = extra ? pinnedJson(extra, extraSha) : [];
  assert(Array.isArray(extras), 'expected authorized supplementary page array');
  const supplementary = extras.map(({ sha256, pageIndex, reason }, i) => {
    const doc = docs.get(sha256);
    assert(doc && Number.isInteger(pageIndex) && pageIndex >= 0 && pageIndex < doc.page_count && typeof reason === 'string' && reason.trim(), 'invalid supplementary page');
    const key = pageKey(sha256, pageIndex);
    assert(!used.has(key), 'supplementary page already selected');
    used.add(key);
    return { alias: `X${String(i + 1).padStart(2, '0')}`, sha256, pageIndex, reason };
  });
  await checkPdfs(documents, false);
  const pages = [...review.pages, ...supplementary].map(p => {
    const { alias, sha256, pageIndex, reason } = p;
    const witness = packets[alias];
    if (witness) assert.deepEqual([witness.sha256, witness.pageIndex], [sha256, pageIndex]);
    const document = docs.get(sha256);
    const byPage = new Map(cli.get(sha256).get(pageIndex) ?? []);
    if (witness) assert.deepEqual([...byPage.keys()], p.emitted);
    const targets = (p.targets ?? []).map(t => {
      const key = JSON.stringify([alias, t.label]);
      const row = targetRow(witness.targets.find(w => w.targetKey === t.key), t, refs.get(t.key),
        pluginCases.get(t.key), nativeCases.get(t.key), Object.fromEntries(scores.map(th => [th, v2Cases.get(JSON.stringify([alias, t.label, th]))])), byPage, pageIndex);
      const pluginAudit = archived.targets.get(key);
      const pluginLanguages = archived.languages.get(key) ?? null;
      assert(pluginAudit && row.ref.bilingual === Boolean(pluginLanguages), 'archived plugin audit has different witnesses');
      return { ...row, pluginAudit, pluginLanguages };
    });
    mkdirSync(join(stage, 'assets', alias), { recursive: true });
    const geometry = witness?.paperCrop ?? pageGeometry(document, pageIndex);
    const render = renderer(stage, document, pageIndex, geometry, alias);
    const original = witness ? inspectPng(originalsRoot, stage, `assets/${alias}/original.png`,
      { path: witness.paperImage, sha256: witness.paperImageSha256 }, geometry.pixels, 'frozen-original-page') : render('original');
    const pluginDoc = pluginDocs.get(sha256);
    const objects = witness?.plugin.objects ?? [...pluginDoc.objects, ...pluginDoc.review_only_objects].filter(o => o.page === pageIndex);
    const status = p.status ?? (papers.get(sha256).status === 'ok' ? byPage.size ? 'ok' : 'empty' : papers.get(sha256).status);
    return { alias, sha256, pageIndex, status, reason, geometry, original, targets,
      paperUncertainty: witness?.paperUncertainty, pluginStatus: pluginDoc.pages[pageIndex].status,
      plugin: pluginAssets(stage, alias, objects, pluginRoot), v3: [...byPage].map(([id, record]) => v3Assets(id, record, render)) };
  });
  return { schema: 1, runId, receiptSha256, indexSha256, extraSha: extraSha ?? null, counts: frozen.counts,
    packetsSha256: frozen.paperPacketsSha256, labelsSha256: frozen.labelsSha256, pluginGeometrySha256: frozen.pluginFirstGeometrySha256,
    dpi, renderer: rasterVersion(), archivedPluginAudit: archived.hashes, pages };
}

async function main([runId, receiptSha256, indexSha256, ...args]) {
  const usage = 'usage: node benchmark/detection-v3/visual.mjs <run-id> <authorized receipt sha> <authorized review-index sha> [--out <name>] [--extra <page list> <sha>]';
  assert(sha(receiptSha256) && sha(indexSha256), usage);
  let extra, extraSha, outputName;
  for (let i = 0; i < args.length;) {
    if (args[i] === '--out' && !outputName) { outputName = args[i + 1]; assert(outputName, usage); i += 2; }
    else if (args[i] === '--extra' && !extra) {
      [extra, extraSha] = args.slice(i + 1, i + 3);
      assert(extra && sha(extraSha), usage);
      i += 3;
    } else throw Error(usage);
  }
  const output = visualRoot(outputName);
  assert(!existsSync(output), 'visual audit output already exists');
  const stage = mkdtempSync(join(build, '.v3-visual-audit-'));
  try {
    const manifest = await prepare(stage, runId, receiptSha256, indexSha256, extra, extraSha);
    const manifestSha = writeJson(join(stage, 'assets', 'manifest.local.json'), manifest);
    publish(stage, manifest, manifestSha);
    renameSync(stage, output);
    console.log(JSON.stringify({ index: join(output, 'index.html'), manifestSha, pages: manifest.pages.length }));
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
}

if (isEntry(import.meta.url)) await main(process.argv.slice(2));
