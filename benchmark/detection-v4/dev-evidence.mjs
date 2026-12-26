import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { pixelBounds } from '../detection-audit/dev30-evidence.mjs';
import { dpi, json, pngRender } from '../detection-audit/dev30-sample.mjs';
import { contained, digest, pageKey, pin } from '../detection-v3/custody.mjs';
import { displayBox } from '../detection-v3/visual.mjs';
import { assertWritableArtifact, auditRoot } from './dev-inputs.mjs';

const H = value => String(value ?? '').replace(/[&<>"']/gu, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const pngRE = /^(?:dev30|dev47)\/[\w-]+\/[\w-]+\.png$/u;
const pngSig = '89504e470d0a1a0a';

function image(file, bytes) {
  assert(pngRE.test(file), 'PNG evidence escaped its page folder');
  assert(bytes.length >= 24 && bytes.subarray(0, 8).toString('hex') === pngSig && bytes.toString('ascii', 12, 16) === 'IHDR');
  const size = [bytes.readUInt32BE(16), bytes.readUInt32BE(20)];
  assert(size.every(n => n > 0), file);
  return { file, size, sha256: digest(bytes) };
}

function renderer(root, folder, doc, pageIndex, historical, priorAudit) {
  const dir = join(root, folder);
  mkdirSync(dirname(dir), { recursive: true });
  assert.equal(realpathSync(dirname(dir)), dirname(dir), 'audit cohort must be local and unredirected');
  mkdirSync(dir, { recursive: true });
  assert.equal(realpathSync(dir), dir, 'audit directory must be local and unredirected');
  const png = `${folder}/source.png`;
  const page = String(pageIndex + 1);
  let source, geometry;
  const importImage = (name, bytes) => {
    const file = `${folder}/${name}.png`;
    const asset = image(file, bytes);
    const path = join(root, file);
    assertWritableArtifact(path);
    writeFileSync(path, bytes);
    return asset;
  };
  if (historical) {
    assert(/^source\/paper-\d+-p\d+\.png$/u.test(historical.source.file));
    source = importImage('source', pin(join(priorAudit, historical.source.file), historical.source.sha256));
    geometry = historical.geometry;
  } else {
    const info = execFileSync('pdfinfo', ['-f', page, '-l', page, '-box', doc.path], {
      env: { ...process.env, LC_ALL: 'C' }, encoding: 'utf8', timeout: 5000 });
    const box = /^Page\s+(?:\d+\s+)?CropBox:\s+([^\n]+)/mu.exec(info);
    const angle = /^Page\s+(?:\d+\s+)?rot:\s+(-?\d+)/mu.exec(info);
    assert(box && angle, 'missing CropBox or /Rotate');
    geometry = { crop: box[1].trim().split(/\s+/u).map(Number), rotate: (Number(angle[1]) % 360 + 360) % 360 };
    assertWritableArtifact(join(root, png));
    pngRender(doc.path, pageIndex, join(dir, 'source'));
    source = image(png, readFileSync(join(root, png)));
  }
  const scale = dpi / 72;
  const [, , width, height] = displayBox(geometry.crop, geometry);
  assert(source.size.every((v, i) => Math.abs(v - [width, height][i] * scale) <= 1.1), 'wrong rendered page dimensions');
  const saved = new Map();
  function render(name, rect, truthOnly = false) {
    const extent = pixelBounds(truthOnly ? rect : displayBox(rect, geometry), source.size,
      truthOnly ? source.size.map(n => n / 1000) : [scale, scale]);
    if (!extent.pixels) return { rect, ...extent };
    const key = extent.pixels.join(':');
    let asset = saved.get(key);
    if (!asset) {
      const [x, y, w, h] = extent.pixels;
      const file = `${folder}/${name}.png`;
      assertWritableArtifact(join(root, file));
      pngRender(doc.path, pageIndex, join(dir, name), ['-x', x, '-y', y, '-W', w, '-H', h].map(String));
      asset = image(file, readFileSync(join(root, file)));
      assert(asset.size.every((v, i) => Math.abs(v - extent.pixels[i + 2]) <= 1), file);
      saved.set(key, asset);
    }
    return { rect, ...extent, ...asset };
  }
  return { source, geometry, render, importImage };
}

const cropParts = (parts, key, render) => parts.map((p, i) => ({ text: p.text, image: render(`${key}-${i}`, p.rect) }));

function recordEvidence([id, raw], lane, render) {
  const name = `${lane}-${id}`;
  return { id, kind: raw.kind, label: raw.label,
    body: raw.body && { image: render(`${name}-body`, raw.body.rect),
      parts: raw.body.rects.map((rect, i) => render(`${name}-body-part-${i}`, rect)) },
    caption: { text: raw.caption.text, image: render(`${name}-caption`, raw.caption.rect),
      parts: cropParts(raw.caption.parts ?? [raw.caption], `${name}-caption-part`, render) },
    footnotes: cropParts(raw.footnotes ?? [], `${name}-note`, render),
    subpanels: raw.subpanels?.length ?? 0 };
}

function comparisonLane(records, root, folder, view) {
  const files = new Map();
  const importCrop = crop => {
    if (!crop?.file) return crop;
    assert(pngRE.test(crop.file) && dirname(crop.file) === folder, 'comparison crop must be on the same Dev page');
    if (!files.has(crop.file)) {
      const path = join(root, crop.file);
      assert.equal(realpathSync(path), path, 'comparison crop is redirected');
      const asset = view.importImage(`prior-${crop.file.slice(folder.length + 1, -4)}`, pin(path, crop.sha256));
      assert.deepEqual(asset.size, crop.size);
      files.set(crop.file, asset);
    }
    return { ...crop, ...files.get(crop.file) };
  };
  const endpoint = part => ({ ...part, image: importCrop(part.image) });
  return records.map(r => ({ ...r,
    body: r.body && { image: importCrop(r.body.image), parts: r.body.parts.map(importCrop) },
    caption: { ...endpoint(r.caption), parts: r.caption.parts.map(endpoint) }, footnotes: r.footnotes.map(endpoint) }));
}

function pluginEvidence(doc, pageIndex, pluginRoot, render) {
  const entries = [...doc.objects, ...doc.review_only_objects].filter(o => o.page === pageIndex);
  return { pageStatus: doc.pages[pageIndex].status, records: entries.map((o, i) => {
    let png = null;
    if (o.png) {
      const path = realpathSync(o.png.path);
      assert(contained(pluginRoot, path), 'only archived public plugin PNGs are authorized');
      png = render.importImage(`plugin-${i}`, pin(path, o.png.sha256));
    }
    return { id: o.id, kind: o.kind, label: o.provenance?.nativeResult?.tag ?? null, png,
      text: o.provenance?.nativeResult?.comment ?? null, hasFrozenDev30Signoff: false };
  }) };
}

function getVersion() {
  const result = spawnSync('pdftoppm', ['-v'], { encoding: 'utf8', timeout: 5000 });
  assert.equal(result.status, 0, 'cannot identify rasterizer');
  return (result.stderr || result.stdout).split('\n', 1)[0];
}

export function evidence(inputs, preceding, records, strict, receiptSha256, vision, {
  root = auditRoot, lane = 'v4', comparison,
} = {}) {
  const byPage = rows => rows.map(list => Map.groupBy(list.entries(), ([, record]) => record.pageIndex));
  const arms = Object.entries({ native: preceding.native, v3: preceding.v3, [lane]: records }).map(([name, rows]) => [name, byPage(rows)]);
  const compared = comparison && Object.fromEntries(['dev30', 'dev47'].map(cohort =>
    [cohort, new Map(comparison.manifest[cohort].map(p => [p.key, p]))]));
  function page(cohort, key, paper, pageIndex, historical) {
    const { documents } = inputs;
    const folder = `${cohort}/${key}`;
    const view = renderer(root, folder, documents[paper], pageIndex, historical, preceding.priorAudit);
    const lanes = Object.fromEntries(arms.map(([name, rows]) => [name, (rows[paper].get(pageIndex) ?? []).map(r => recordEvidence(r, name, view.render))]));
    if (comparison) lanes[comparison.lane] = comparisonLane(compared[cohort].get(key).lanes[comparison.lane], comparison.root, folder, view);
    return { key, paper, pageIndex, source: view.source, geometry: view.geometry, lanes, visionDetections: vision[paper][pageIndex],
      plugin: pluginEvidence(preceding.plugin[paper], pageIndex, preceding.pluginRoot, view), render: view.render };
  }
  const before = new Map(preceding.v3Evidence.pages.map(p => [p.key, p]));
  const dev30 = inputs.sample.pages.map(p => {
    const { render, ...audited } = page('dev30', p.key, p.paper, p.pageIndex, before.get(p.key));
    const { objects, captionOnly, type, note } = inputs.truth[p.key];
    const sourceObjects = objects.map(({ body, caption, notes, ...o }, i) => ({ ...o,
      body: render(`source-${i}-body`, body, true), caption: render(`source-${i}-caption`, caption, true),
      ...(notes && { notes: render(`source-${i}-notes`, notes, true) }) }));
    const sourceCaptions = captionOnly.map(({ caption, ...o }, i) => ({ ...o, caption: render(`source-standalone-${i}`, caption, true) }));
    const historical = before.get(p.key);
    // Old judgments may only migrate from the exact same visible endpoints, texts and source truth.
    assert.deepEqual(proofForPage(audited.source, sourceObjects, sourceCaptions, audited.lanes.v3),
      proofForPage(historical.source, historical.objects, historical.captionOnly, historical.records), `old public evidence changed: ${p.key}`);
    return { ...audited, type, note, sourceObjects, sourceCaptions };
  });
  const dev47 = strict.papers.flatMap((row, paper) => {
    const grouped = Map.groupBy(row.perThreshold[0.5].cases, c => c.label.pageIndex);
    const high = new Map(row.perThreshold[0.75].cases.map(c => [c.label.key, c]));
    const oldNine = Map.groupBy(strict.oldNine.filter(o => o.paper === paper), o => o.pageIndex);
    return row.pages.map(scored => {
      const packet = preceding.packetPages.get(pageKey(row.sha256, scored.page));
      const { render, ...audited } = page('dev47', packet.alias, paper, scored.page);
      assert.equal((grouped.get(scored.page) ?? []).length, packet.targets.length);
      const targets = packet.targets.map((t, i) => {
        const c = grouped.get(scored.page).find(c => c.label.key === t.targetKey);
        const old = (oldNine.get(scored.page) ?? []).find(o => o.targetKey === t.targetKey);
        return { label: t.printed, kind: t.kind, tags: c.tags,
          sourceBody: render(`source-${i}-body`, c.label.rect), sourceCaption: render(`source-${i}-caption`, c.label.captionRect),
          matches: { '0.5': { body: c.body, caption: c.caption, pair: c.pair },
            '0.75': (({ body, caption, pair }) => ({ body, caption, pair }))(high.get(t.targetKey)) },
          oldNativePair: old ? { rawId: old.oldRawId, output: old.oldPair, retained: old.retained,
            body: audited.lanes.native.find(r => r.id === old.oldRawId).body.image,
            caption: audited.lanes.native.find(r => r.id === old.oldRawId).caption.image } : null };
      });
      return { ...audited, strictPage: scored, targets };
    });
  }).sort((a, b) => a.key.localeCompare(b.key));
  return { schema: 2, receiptSha256, inputs: inputs.proof, dpi, renderer: getVersion(), dev47, dev30 };
}

export function verifyManifest(manifest, inputs, preceding, records, strict, vision, { lane = 'v4', comparison } = {}) {
  const rawLanes = { native: preceding.native, v3: preceding.v3, [lane]: records,
    ...(comparison && { [comparison.lane]: comparison.records }) };
  const actualParts = parts => parts.map(p => [p.rect, p.text]);
  const manifestParts = parts => parts.map(p => [p.image.rect, p.text]);
  const aliases = strict.papers.flatMap((p, paper) => p.pages.map(scored =>
    [preceding.packetPages.get(pageKey(p.sha256, scored.page)).alias, paper, scored.page]));
  assert.deepEqual(manifest.dev47.map(p => [p.key, p.paper, p.pageIndex]).sort(), aliases.sort());
  assert.deepEqual(manifest.dev30.map(p => [p.key, p.paper, p.pageIndex]), inputs.sample.pages.map(p => [p.key, p.paper, p.pageIndex]));
  for (const p of [...manifest.dev47, ...manifest.dev30]) {
    assert.deepEqual(p.visionDetections, vision[p.paper][p.pageIndex], `vision evidence differs: ${p.key}`);
    for (const [name, papers] of Object.entries(rawLanes)) {
      const got = p.lanes[name];
      const actual = [...papers[p.paper].entries()].filter(([, r]) => r.pageIndex === p.pageIndex);
      assert.equal(got.length, actual.length);
      for (const [index, [id, r]] of actual.entries()) {
        const a = got[index];
        assert.deepEqual([a.id, a.kind, a.label, a.body?.image.rect ?? null, a.body?.parts.map(b => b.rect) ?? null,
          a.caption.image.rect, a.caption.text, manifestParts(a.caption.parts), manifestParts(a.footnotes)],
        [id, r.kind, r.label, r.body?.rect ?? null, r.body?.rects ?? null,
          r.caption.rect, r.caption.text, actualParts(r.caption.parts ?? [r.caption]), actualParts(r.footnotes ?? [])],
        `manifest differs from ${name} CLI file: ${p.key}/${id}`);
      }
    }
  }
  if (comparison) for (const cohort of ['dev30', 'dev47']) {
    const prior = new Map(comparison.manifest[cohort].map(p => [p.key, p]));
    for (const p of manifest[cohort]) {
      assert.deepEqual(p.lanes[comparison.lane].map(recordProof), prior.get(p.key).lanes[comparison.lane].map(recordProof),
        `comparison crops differ from the pinned previous audit: ${p.key}`);
    }
  }
  for (const p of manifest.dev47) {
    const row = strict.papers[p.paper];
    assert.deepEqual(p.strictPage, row.pages.find(s => s.page === p.pageIndex));
    const targetRows = [0.5, 0.75].map(t => row.perThreshold[t].cases.filter(c => c.label.pageIndex === p.pageIndex));
    const packet = preceding.packetPages.get(pageKey(row.sha256, p.pageIndex));
    assert.equal(p.targets.length, packet.targets.length);
    for (const [i, t] of p.targets.entries()) {
      const witness = packet.targets[i];
      assert.deepEqual([t.label, t.kind], [witness.printed, witness.kind]);
      for (const [threshold, rows] of [[0.5, targetRows[0]], [0.75, targetRows[1]]]) {
        const { body, caption, pair, label } = rows.find(c => c.label.key === witness.targetKey);
        assert.deepEqual(t.matches[threshold], { body, caption, pair });
        assert.deepEqual([t.sourceBody.rect, t.sourceCaption.rect], [label.rect, label.captionRect]);
        if (pair) assert.equal(pair.output.object, pair.output.caption, 'not a strict same-record pair');
      }
      const old = strict.oldNine.find(o => o.targetKey === witness.targetKey);
      if (old) assert.deepEqual([t.oldNativePair.rawId, t.oldNativePair.output, t.oldNativePair.retained,
        t.oldNativePair.body.rect, t.oldNativePair.caption.rect],
      [old.oldRawId, old.oldPair, old.retained, old.oldPair.output.rect, old.oldPair.output.captionRect]);
      else assert.equal(t.oldNativePair, null);
    }
  }
  for (const p of manifest.dev30) {
    const prior = preceding.v3Evidence.pages.find(q => q.key === p.key);
    assert.deepEqual(proofForPage(p.source, p.sourceObjects, p.sourceCaptions, p.lanes.v3),
      proofForPage(prior.source, prior.objects, prior.captionOnly, prior.records));
    const frozen = inputs.truth[p.key];
    assert.deepEqual(p.sourceObjects.map(o => [o.label, o.kind, o.body.rect, o.caption.rect, o.notes?.rect]),
      frozen.objects.map(o => [o.label, o.kind, o.body, o.caption, o.notes]));
    assert.deepEqual(p.sourceCaptions.map(o => [o.label, o.kind, o.caption.rect]),
      frozen.captionOnly.map(o => [o.label, o.kind, o.caption]));
  }
}

const visual = a => [a?.sha256 ?? null, a?.size ?? null, a?.outside ?? null, a?.pixels ?? null];
const endpoint = part => [part.text ?? null, visual(part.image)];
export const recordProof = r => [r.kind, r.label, r.body ? [visual(r.body.image), r.body.parts.map(visual)] : null,
  endpoint(r.caption), r.caption.parts.map(endpoint), (r.footnotes ?? []).map(endpoint)];
export const proofForPage = (source, objects, standalone, records) => [visual(source),
  objects.map(o => [o.kind, o.label, visual(o.body), visual(o.caption), visual(o.notes)]),
  standalone.map(o => [o.kind, o.label, visual(o.caption)]), records.map(recordProof)];

export function auditAssets(manifest, root = auditRoot) {
  const assets = new Map();
  function walk(value) {
    if (!value || typeof value !== 'object') return;
    if (value.file) {
      assert(pngRE.test(value.file), `nonlocal image ${value.file}`);
      if (!assets.has(value.file)) {
        const path = join(root, value.file);
        assert.equal(realpathSync(path), path);
        assets.set(value.file, image(value.file, pin(path, value.sha256)));
      }
      assert.deepEqual([value.size, value.sha256], [assets.get(value.file).size, assets.get(value.file).sha256]);
    } else for (const v of Object.values(value)) walk(v);
  }
  walk(manifest.dev47);
  walk(manifest.dev30);
  return assets.size;
}

const figures = (a, label) => a?.file
  ? `<figure><a href="${H(a.file)}"><img alt="${H(label)}" loading="lazy" src="${H(a.file)}" width="${a.size[0]}" height="${a.size[1]}"></a><figcaption>${H(label)}${a.outside ? ' · outside visible page' : ''}</figcaption></figure>`
  : `<p>${H(label)}: ${a ? 'no visible PNG' : 'no output'}</p>`;
const emittedText = text => text ? `<pre>${H(text)}</pre>` : '';
const parts = (rows, label, render) => rows.length ? `<details><summary>${label} (${rows.length})</summary>${rows.map(render).join('')}</details>` : '';
function htmlRecord(r) {
  return `<article><h4>#${H(r.id)} · ${H(r.kind)} ${H(r.label)}</h4>${figures(r.body?.image, 'Body')}${parts(r.body?.parts ?? [], 'Body parts', p => figures(p, 'Body part'))}${figures(r.caption.image, 'Caption')}${emittedText(r.caption.text)}${parts(r.caption.parts, 'Caption parts', p => figures(p.image, 'Caption part') + emittedText(p.text))}${r.footnotes.map(p => figures(p.image, 'Table note') + emittedText(p.text)).join('')}</article>`;
}
function htmlPage(p, votes, title) {
  const source = p.sourceObjects?.map(o => `<article><h4>${H(o.label)}</h4><p>${H(o.note)}</p>${figures(o.body, 'Source body')}${figures(o.caption, 'Source caption')}${o.notes ? figures(o.notes, 'Source table note') : ''}</article>`).join('') ?? '';
  const standalone = p.sourceCaptions?.map(o => `<article><h4>${H(o.label)} · standalone</h4>${figures(o.caption, 'Source caption')}</article>`).join('') ?? '';
  const targets = p.targets?.map(t => {
    const pair = mt => mt?.pair ? `#${H(mt.pair.output.object)} (${mt.pair.bodyIoU.toFixed(3)} / ${mt.pair.captionIoU.toFixed(3)})` : '—';
    return `<article><h4>${H(t.label)} · pair .50 ${pair(t.matches[0.5])} · .75 ${pair(t.matches[0.75])}</h4>${figures(t.sourceBody, 'Frozen body endpoint')}${figures(t.sourceCaption, 'Frozen caption endpoint')}${t.oldNativePair ? `<p>Old Native .50 pair: ${t.oldNativePair.retained ? 'retained geometrically' : 'lost'}</p>${figures(t.oldNativePair.body, 'Old Native emitted body')}${figures(t.oldNativePair.caption, 'Old Native emitted caption')}${emittedText(t.oldNativePair.output.output.text)}` : ''}</article>`;
  }).join('') ?? '';
  const lanes = Object.entries(p.lanes).map(([name, rs]) => `<section><h3>${H(name)}</h3>${rs.map(htmlRecord).join('') || '<p>No record</p>'}</section>`).join('');
  const plugin = p.plugin.records.map(o => `<article><h4>${H(o.label ?? o.id)}</h4>${figures(o.png, 'Historical emitted PNG')}${emittedText(o.text)}</article>`).join('');
  const diagnosis = `<details><summary>Live ${H(title)} visual candidates (${p.visionDetections.length}; not emitted records)</summary>${emittedText(json(p.visionDetections))}</details>`;
  return `<section class="page" id="${H(p.key)}"><h2>${H(p.key)}</h2><p>${H(p.note)}</p><div class="lanes"><section><h3>Source PDF</h3>${figures(p.source, 'Physical page')}${source}${standalone}${targets}</section>${lanes}<section><h3>Zotero Figure v1.0.9</h3><p>Historical page status: ${H(p.plugin.pageStatus)}. 插件独立签审见总报告。</p>${plugin || '<p>No emitted PNG for this page</p>'}</section></div>${diagnosis}${votes ? `<details><summary>Review ledger</summary>${emittedText(json(votes))}</details>` : ''}</section>`;
}

export function writeHtml(manifest, summary, ledger, { root = auditRoot, title = 'v4', comparison } = {}) {
  const nav = pages => pages.map(p => `<a href="#${H(p.key)}">${H(p.key)}</a>`).join(' · ');
  const columns = comparison ? 6 : 5;
  const dev47Votes = p => ledger && (comparison ? { oldNine: ledger.oldNine[p.key], dev47: ledger.dev47[p.key] } : ledger.oldNine[p.key]);
  const html = `<!doctype html><meta charset="utf-8"><title>Detection ${H(title)} — public Dev audit</title><style>body{font:16px system-ui;margin:1.5rem}figure{margin:.5rem 0}img{display:block;max-width:100%;height:auto}pre{white-space:pre-wrap;overflow-wrap:anywhere}article,.page{border-top:1px solid #b6bfcc;padding:.5rem 0}.lanes{display:grid;grid-template-columns:repeat(${columns},minmax(0,1fr));gap:1rem}.page{margin-top:2rem}summary{cursor:pointer}@media(max-width:1000px){.lanes{grid-template-columns:repeat(2,minmax(0,1fr))}}</style><h1>Detection ${H(title)} — public Dev audit</h1><p>Use the raster and emitted text together. Dev30 source crops are evidence, not IoU labels. Plugin PNGs are shown as emitted, not judged by appearance alone.</p>${comparison ? `<p>Review queue: previous = ${H(comparison)}; current = ${H(title)}.</p>` : ''}<p><a href="summary.json">Anonymous summary</a> · <a href="manifest.json">SHA-256 crop manifest</a> · <a href="review-queue.json">Review queue</a> · <a href="ledger.json">Page ledger</a></p><pre>${H(json(summary.gates))}</pre><h2>Dev30</h2><nav>${nav(manifest.dev30)}</nav>${manifest.dev30.map(p => htmlPage(p, ledger?.dev30[p.key], title)).join('')}<h2>Dev47</h2><nav>${nav(manifest.dev47)}</nav>${manifest.dev47.map(p => htmlPage(p, dev47Votes(p), title)).join('')}`;
  const path = join(root, 'index.html');
  assertWritableArtifact(path);
  writeFileSync(path, html);
}
