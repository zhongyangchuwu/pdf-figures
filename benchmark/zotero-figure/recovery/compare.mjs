import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { isDeepStrictEqual as equal } from 'node:util';
import { pathToFileURL } from 'node:url';
import { pinned } from '../score/freeze.mjs';
import { comparePaired, scorePaper, summarize } from '../score/score.mjs';
import { geometryModule, identity, inputs, loadBaseline, loadPackets, modes, pageKey, timed, write } from './evidence.mjs';
import { runPaths } from './run.mjs';

export const witnesses = { P01: 'T1 首末行、三列、独立正文', P32: 'T1 第 17 节点、四列、邻近题注',
  P04: 'F1 a–e 五板及边缘', P28: 'F1 a–j 跨栏及左右题注边界',
  P07: 'F5 最右刻度（负控）', P10: 'F1 图内图例标题（负控）', P20: 'T1 保全旧表主体、英题链及独立中题' };
const streams = ['body', 'caption', 'pair'];
const thresholds = [.5, .75];
const read = (path, hash) => JSON.parse(pinned(path, hash));

export function comparePage(before, after) {
  const indexed = rows => {
    const seen = new Map();
    return new Map(rows.map(row => {
      const key = JSON.stringify([row.kind, row.label]);
      const ordinal = seen.get(key) ?? 0;
      seen.set(key, ordinal + 1);
      return [JSON.stringify([row.kind, row.label, ordinal]), row];
    }));
  };
  const old = indexed(before), now = indexed(after);
  const captions = { retained: 0, modified: [], missing: [], added: [], sameOrder: equal([...old.keys()], [...now.keys()]) };
  const bodies = [];
  for (const key of new Set([...old.keys(), ...now.keys()])) {
    const a = old.get(key), b = now.get(key);
    if (!a) captions.added.push(key);
    else if (!b) captions.missing.push(key);
    else if (!equal(a.caption, b.caption)) captions.modified.push(key);
    else captions.retained++;
    if (!equal(a?.body ?? null, b?.body ?? null)) bodies.push(key);
  }
  return { changed: !equal(before, after), captions, bodies };
}

export function caseDeltas(arms, aliases) {
  return thresholds.flatMap(threshold => {
    const [first, ...rest] = arms.map(papers => new Map(papers.flatMap(p => p.perThreshold[threshold].cases.map(c => [c.label.key, c]))));
    assert(rest.every(cases => cases.size === first.size));
    return [...first].map(([key, a]) => {
      const alias = aliases.get(key);
      assert(alias);
      const metrics = cases => Object.fromEntries(streams.map(stream => {
        const match = cases[stream];
        if (!match) return [stream, null];
        const { rect, captionRect } = match.output;
        return [stream, { rect, captionRect, bodyIoU: match.bodyIoU, captionIoU: match.captionIoU }];
      }));
      const rows = [a, ...rest.map(cases => cases.get(key))];
      assert(rows.every(c => c?.label.key === key && equal(a.tags, c.tags)));
      const values = rows.map(c => ({ ...metrics(c), ...(c.content ? { content: metrics(c.content) } : {}),
        pageStatus: c.pageStatus, failure: c.failure }));
      const transitions = Object.fromEntries(streams.map(s => [s,
        values[0][s] ? values[1][s] ? 'retained' : 'lost' : values[1][s] ? 'gained' : 'miss']));
      return { ...alias, threshold, tags: a.tags, transitions, baseline: values[0], candidate: values[1],
        plugin: values[2], assignmentChanged: !equal(values[0], values[1]) };
    });
  });
}

// Unrotated PDF user space to the frozen CropBox image coordinates (points).
export function displayBox([l, b, r, t], { crop: [x0, y0, x1, y1], rotate }) {
  if (rotate === 0) return [l - x0, y1 - t, r - l, t - b];
  if (rotate === 90) return [b - y0, l - x0, t - b, r - l];
  if (rotate === 180) return [x1 - r, b - y0, r - l, t - b];
  assert.equal(rotate, 270);
  return [y1 - t, x1 - r, t - b, r - l];
}
const escape = value => String(value).replace(/[&<>"']/gu, char =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);

export function paperView(packet, before, after) {
  const { alias, paperCrop } = packet;
  const [width, height] = paperCrop.points;
  const view = (box = [0, 0, width, height], shapes = '') =>
    `<svg viewBox="${box.join(' ')}" width="${box[2]}" height="${box[3]}" aria-label="原页回画"><image href="${alias}.png" width="${width}" height="${height}" preserveAspectRatio="none"/>${shapes}</svg>`;
  const outline = ([x, y, w, h], color, dash = '') =>
    `<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="none" stroke="${color}" stroke-dasharray="${dash}" stroke-width="1.1"/>`;
  const box = rect => displayBox(rect, paperCrop);
  const crop = ([x, y, w, h]) => {
    const l = Math.max(x, 0), t = Math.max(y, 0), r = Math.min(x + w, width), b = Math.min(y + h, height);
    return r > l && b > t ? view([l, t, r - l, b - t]) : '<p>框完全越出原页。</p>';
  };
  const lane = ({ name, rows, status }) => {
    const highlights = rows.map(({ body, caption }) => (body ? outline(box(body.rect), '#1767ad') +
      body.rects.map(r => outline(box(r), '#007573', '3 2')).join('') : '') + outline(box(caption.rect), '#bb5600')).join('');
    const entries = rows.map(({ kind, label, caption, body }) =>
      `<details><summary>${escape(kind)} ${escape(label)}${body ? '' : '（未发主体）'}</summary>` +
      (body ? `<h4>主体外框回画</h4>${crop(box(body.rect))}` : '') +
      `<h4>题注框回画及披露原文</h4>${crop(box(caption.rect))}<pre>${escape(caption.text)}</pre></details>`).join('');
    return `<section><h2>${name} · ${escape(status)}</h2>${view(undefined, highlights)}${entries}</section>`;
  };
  const inventory = packet.targets.map(t => `<li>${escape(t.printed)}：${escape(t.paperObservation)}</li>`).join('');
  return `<!doctype html><meta charset="utf-8"><title>${alias}</title><style>body{font:16px system-ui;margin:2em}` +
    `main{display:grid;grid-template-columns:1fr 1fr;gap:1em}svg{max-width:100%;height:auto}pre{white-space:pre-wrap}</style>` +
    `<h1>${alias}</h1><a href="${alias}.png">按原分辨率打开整页</a>` +
    `<p>蓝：主体外框；青色虚线：部件；橙：题注。回画不是产品 PNG。这里只列原页核查项，无匹配分数。</p>` +
    `<p>${escape(witnesses[alias] ?? '检查本页全部变化对象及相邻边缘。')}</p><ul>${inventory}</ul>` +
    `<main>${lane({ name: 'Adoption Native', ...before })}${lane({ name: '候选 Native', ...after })}</main>`;
}

async function main([candidateSha, runId = 'candidate', ...extra]) {
  assert(candidateSha && !extra.length, 'usage: compare.mjs <candidate receipt sha> [run-id]');
  const { docs, layouts } = inputs();
  const { result: folder, protocolPath } = runPaths(runId);
  const receipt = read(join(folder, 'receipt.json'), candidateSha);
  const release = read(join(folder, 'release.json'), receipt.releaseSha256);
  const protocol = read(protocolPath, release.protocolSha256);
  assert.deepEqual([receipt.schema, release.schema, protocol.schema, receipt.runId, release.runId, protocol.runId],
    [2, 2, 2, runId, runId, runId]);
  pinned(new URL('compare.mjs', import.meta.url), protocol.files['compare.mjs']);
  const baseline = loadBaseline(protocol.baselineSha256), packets = loadPackets(baseline);
  const aliases = new Map(Object.values(packets).flatMap(p => p.targets.map(t => [t.targetKey, { page: p.alias, target: t.printed }])));
  const pageAliases = new Map(Object.values(packets).map(p => [pageKey(p.sha256, p.pageIndex), p.alias]));
  const { normalize, liveRows } = await import(geometryModule());
  const arms = Object.fromEntries(modes.map(mode => {
    const rows = receipt.measured[mode];
    assert.deepEqual(rows.map(identity), docs.map(identity));
    const data = rows.map((r, i) => {
      const doc = docs[i];
      const dir = join(folder, 'native', mode, String(i).padStart(2, '0'));
      if (r.status !== 'ok') {
        const row = normalize(doc, [], ['current-pdf-figures-node-api'], r.error);
        if (r.status === 'unobserved') for (const p of row.pages) p.status = 'unobserved';
        return { raw: [], row, available: false };
      }
      const raw = read(join(dir, 'figures.json'), r.outputs['figures.json']);
      const row = read(join(dir, 'normalized.json'), r.outputs['normalized.json']);
      assert.deepEqual(row, normalize(doc, liveRows(raw), ['current-pdf-figures-node-api']));
      for (const { body } of raw) {
        if (!body) continue;
        assert(body.rects.length);
        const union = body.rects.reduce(([l, b, r, t], [x, y, z, w]) => [Math.min(l, x), Math.min(b, y), Math.max(r, z), Math.max(t, w)]);
        assert.deepEqual(body.rect, union);
      }
      return { raw, row, available: true };
    });
    return [mode, { data, timing: timed(rows, ['native_wall_s', 'conversion_wall_s']),
      geometry: data.map(({ row }, i) => scorePaper(docs[i], row, layouts)) }];
  }));
  const warmParity = { comparable: 0, identical: 0, mismatch: [] };
  for (const [i, cold] of arms.cold.data.entries()) {
    const warm = arms.warm.data[i];
    if (!cold.available || !warm.available) continue;
    warmParity.comparable++;
    if (receipt.measured.cold[i].outputs['figures.json'] === receipt.measured.warm[i].outputs['figures.json']) warmParity.identical++;
    else warmParity.mismatch.push(i);
  }
  const pageDeltas = [], overlayInputs = new Map();
  const captionProof = { old: 0, retained: 0, modified: 0, missing: 0, added: 0, unavailableOld: 0, pagesWithChangedOrder: 0, sameOrderAndContent: true };
  let changedOtherPages = 0;
  const baselineCold = baseline.native.cold;
  for (const [i, doc] of docs.entries()) {
    const cand = arms.cold.data[i];
    const old = Map.groupBy(baselineCold.raw[i], x => x.pageIndex);
    const current = Map.groupBy(cand.raw, x => x.pageIndex);
    for (let p = 0; p < doc.page_count; ++p) {
      const before = old.get(p) ?? [], after = current.get(p) ?? [];
      const alias = pageAliases.get(pageKey(doc.sha256, p));
      const status = cand.row.pages[p].status;
      const difference = cand.available ? comparePage(before, after) : null;
      captionProof.old += before.length;
      if (!difference) {
        captionProof.unavailableOld += before.length;
        captionProof.sameOrderAndContent = false;
      } else {
        const { captions } = difference;
        captionProof.retained += captions.retained;
        for (const k of ['modified', 'missing', 'added']) captionProof[k] += captions[k].length;
        if (!captions.sameOrder) captionProof.pagesWithChangedOrder++;
        if (!captions.sameOrder || captions.modified.length) captionProof.sameOrderAndContent = false;
      }
      if (!alias) {
        if (difference?.changed) changedOtherPages++;
        continue;
      }
      pageDeltas.push({ page: alias, status, ...difference });
      if (!difference || difference.changed || witnesses[alias]) overlayInputs.set(alias, { before, after, status });
    }
  }
  const cases = caseDeltas([baselineCold.geometry, arms.cold.geometry, baseline.plugin.first.geometry], aliases);
  assert(cases.filter(c => c.assignmentChanged).every(c => overlayInputs.has(c.page)), 'assignment changed without an output-page view');
  assert.equal(pageDeltas.length, 33);
  const overlay = join(folder, 'paper');
  mkdirSync(overlay, { mode: 0o700 });
  for (const [alias, { before, after, status }] of [...overlayInputs].sort()) {
    const p = packets[alias];
    writeFileSync(join(overlay, `${alias}.png`), pinned(p.paperImage, p.paperImageSha256), { flag: 'wx', mode: 0o600 });
    writeFileSync(join(overlay, `${alias}.html`), paperView(p, { rows: before, status: p.native.page.status }, { rows: after, status }),
      { flag: 'wx', mode: 0o600 });
  }
  const overlays = [...overlayInputs.keys()].sort();
  const baselineGeometry = summarize(baselineCold.geometry);
  const firstPluginGeometry = summarize(baseline.plugin.first.geometry);
  const result = {
    schema: 2, runId, candidateSha, baselineSha: protocol.baselineSha256, captionProof, warmParity, changedOtherPages, overlays,
    geometry: { baseline: baselineGeometry, baselinePlugin: firstPluginGeometry,
      candidate: Object.fromEntries(modes.map(m => [m, summarize(arms[m].geometry)])),
      candidateVsBaseline: comparePaired(baselineCold.geometry, arms.cold.geometry),
      pluginVsCandidate: comparePaired(arms.cold.geometry, baseline.plugin.first.geometry) },
    timing: { baseline: Object.fromEntries(modes.map(m => [m, baseline.native[m].timing])),
      candidate: Object.fromEntries(modes.map(m => [m, arms[m].timing])),
      plugin: Object.fromEntries(Object.entries(baseline.plugin).map(([k, p]) => [k, p.timing])) },
    pageDeltas, cases,
  };
  const comparisonSha256 = write(folder, 'comparison.local.json', result);
  console.log(JSON.stringify({ comparisonSha256, overlays, captionProof, warmParity }));
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) await main(process.argv.slice(2));
