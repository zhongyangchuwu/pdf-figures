import assert from 'node:assert/strict';
import { createHash, randomInt } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const names = ['native/cold', 'native/warm', 'zotero-figure/first', 'zotero-figure/cached-png-reanalysis'];
const thresholds = [.50, .75];
const streams = ['body', 'caption', 'pair'];
const pageStates = ['ok', 'empty', 'filtered', 'error', 'unobserved'];
const paperStates = ['ok', 'partial', 'failed', 'aborted', 'no-terminal', 'unobserved'];
const tags = ['figure', 'table', 'en', 'zh-CN', 'bilingualReference', 'complex', 'sideways', 'multiPanelWitness', 'multiColumnWitness'];
const pageColumns = ['state', 'body', 'caption', 'pair', 'formula'];
const paperColumns = ['state', 'wallSeconds', 'conversionSeconds', 'nativeRecords', 'completeAnalyzedPages'];
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const sum = rows => rows.reduce((a, b) => a + b, 0);
const uint = n => Number.isInteger(n) && n >= 0;
const second = n => n === null || (Number.isFinite(n) && n > 0);
const bit = (mask, i) => (mask & (1 << i)) !== 0;
const mask = (m, keys) => keys.reduce((bits, k, i) => bits | (m?.[k] ? 1 << i : 0), 0);
const state = (list, v) => {
  const n = list.indexOf(v);
  assert(n >= 0, 'unknown state or slice');
  return n;
};
const indexed = (rows, key) => {
  const m = new Map(rows.map(r => [key(r), r]));
  assert.equal(m.size, rows.length, 'duplicate source identity');
  return m;
};
const fields = ['scoreSealSha256', 'adoptionSealSha256', 'nativeGeometrySha256', 'runnerSealSha256', 'recordsSha256', 'pluginSummarySha256', 'projectionSealSha256'];
const source = digests => Object.fromEntries(fields.map(k => {
  assert(typeof digests[k] === 'string' && /^[a-f0-9]{64}$/u.test(digests[k]), `missing source receipt: ${k}`);
  return [k, digests[k]];
}));

function shuffle(rows) {
  for (let i = rows.length - 1; i > 0; --i) {
    const j = randomInt(i + 1);
    [rows[i], rows[j]] = [rows[j], rows[i]];
  }
  return rows;
}

// Only these explicit numeric values cross the private-to-public boundary.
// Paper identity is resolved by SHA before assigning any anonymous indices.
export function projectPublic(documents, arms, custody) {
  assert.equal(arms.length, names.length);
  const docBySha = indexed(documents, d => d.sha256);
  const papers = shuffle([...documents]);
  const paperIndex = new Map(papers.map((p, i) => [p.sha256, i]));
  const perArm = arms.map(({ scores, timing }) => {
    assert.equal(scores.length, docBySha.size);
    assert.equal(timing.length, docBySha.size);
    const scored = indexed(scores, p => p.sha256);
    const timed = indexed(timing, p => p.sha256);
    return new Map(papers.map(d => {
      const s = scored.get(d.sha256), t = timed.get(d.sha256);
      assert(s && t && d.page_count === t.page_count, 'unbound same-PDF timing or score');
      const byPage = indexed(s.pages, p => p.page);
      assert.equal(byPage.size, d.completePages.length);
      const byThreshold = thresholds.map(q => {
        const cases = indexed(s.perThreshold[q].cases, c => c.label.key);
        assert.equal(cases.size, d.checks.length);
        return cases;
      });
      return [d.sha256, { s, t, byPage, byThreshold }];
    }));
  });
  const originalPages = shuffle(papers.flatMap(d => d.completePages.map(page => ({ sha256: d.sha256, page }))));
  const pageIndex = new Map(originalPages.map(({ sha256, page }, i) => [JSON.stringify([sha256, page]), i]));
  const originalTargets = shuffle(papers.flatMap(d => d.checks.map(c => ({ sha256: d.sha256, ...c }))));
  const pages = originalPages.map(({ sha256, page }) => [paperIndex.get(sha256), perArm.map(arm => {
    const p = arm.get(sha256).byPage.get(page);
    assert(p);
    return [state(pageStates, p.status), ...streams.map(s => p.emitted[s]), p.formula.length];
  })]);
  const alternate = [];
  const targets = originalTargets.map((c, i) => {
    const p = pageIndex.get(JSON.stringify([c.sha256, c.pageIndex]));
    assert(uint(p));
    const entries = thresholds.map((_, t) => perArm.map(arm => arm.get(c.sha256).byThreshold[t].get(c.key)));
    for (const row of entries) for (const x of row) {
      assert(x && x.label.kind === c.kind && x.label.pageIndex === c.pageIndex);
      assert.deepEqual(x.tags, entries[0][0].tags);
    }
    const slice = entries[0][0].tags.reduce((v, k) => v | (1 << state(tags, k)), 0);
    if (c.complex) {
      assert(entries.every(row => row.every(x => x.content)));
      alternate.push([i, ...entries.map(row => row.map(x => mask(x.content, streams)))]);
    }
    return [p, slice, ...entries.map(row => row.map(x => mask(x, streams)))];
  });
  const measurements = perArm.map(arm => papers.map(d => {
    const { s, t } = arm.get(d.sha256);
    const analyzed = s.pages.filter(p => p.status === 'ok' || p.status === 'empty').length;
    return [state(paperStates, t.status), t.wallSeconds, t.conversionSeconds, t.nativeRecords, analyzed];
  }));
  return { data: { version: 1, lanes: names, streams, thresholds, pageStates, paperStates, tags, pageColumns, paperColumns,
    sources: source(custody), paperPages: papers.map(p => p.page_count), pages, targets, alternate, measurements },
  localIndex: { papers: papers.map(p => p.sha256), pages: originalPages.map(p => [p.sha256, p.page]), targets: originalTargets.map(t => t.key) } };
}

export function replayPublic(data, enforceScope = true) {
  const { version, paperPages, pages, targets, alternate, measurements } = data;
  assert.equal(version, 1);
  assert.deepEqual([data.lanes, data.streams, data.thresholds, data.pageStates, data.paperStates, data.tags, data.pageColumns, data.paperColumns],
    [names, streams, thresholds, pageStates, paperStates, tags, pageColumns, paperColumns]);
  assert.deepEqual(data.sources, source(data.sources));
  assert(paperPages.every(n => uint(n) && n > 0));
  assert(pages.every(([p, rows]) => uint(p) && p < paperPages.length && rows.length === names.length && rows.every(r =>
    r.length === pageColumns.length && r.every(uint) && r[0] < pageStates.length && r[3] <= Math.min(r[1], r[2]))));
  const validMasks = rows => rows.length === names.length && rows.every(m => uint(m) && m <= 7);
  assert(targets.every(([p, slice, lo, hi]) => uint(p) && p < pages.length && uint(slice) && slice < (1 << tags.length) &&
    bit(slice, 0) !== bit(slice, 1) && bit(slice, 2) !== bit(slice, 3) && validMasks(lo) && validMasks(hi)));
  assert(alternate.every(([i, lo, hi]) => uint(i) && i < targets.length && bit(targets[i][1], tags.indexOf('complex')) && validMasks(lo) && validMasks(hi)));
  assert.equal(new Set(alternate.map(r => r[0])).size, alternate.length);
  const targetsOn = Map.groupBy(targets, r => r[0]);
  const neg = pages.filter((_, i) => !targetsOn.has(i));
  const byPaper = Map.groupBy(pages, r => r[0]);
  assert.equal(byPaper.size, paperPages.length);
  if (enforceScope) {
    assert.deepEqual([paperPages.length, sum(paperPages), pages.length, targets.length, alternate.length, neg.length], [17, 355, 33, 47, 22, 3]);
    assert.deepEqual(tags.map((_, i) => targets.filter(t => bit(t[1], i)).length), [25, 22, 23, 24, 24, 22, 3, 7, 3]);
  }
  assert.equal(measurements.length, names.length);
  return Object.fromEntries(names.map((name, i) => {
    const rows = measurements[i];
    assert.equal(rows.length, paperPages.length);
    assert(rows.every(([s, wall, convert, n, observed], p) => uint(s) && s < paperStates.length && second(wall) && second(convert) &&
      (n === null || uint(n)) && uint(observed) && observed === byPaper.get(p).filter(([, em]) => em[i][0] < 2).length &&
      (paperStates[s] !== 'unobserved' || wall === null)));
    const emitted = streams.map((_, j) => sum(pages.map(r => r[1][i][j + 1])));
    const hits = thresholds.map((_, t) => streams.map((_, j) => targets.filter(r => bit(r[t + 2][i], j)).length));
    assert(hits.every(row => row.every((n, j) => n <= emitted[j])));
    if (enforceScope && i < 2) {
      assert.deepEqual(emitted, [32, 53, 32]);
      assert.deepEqual(hits, [[27, 14, 9], [26, 0, 0]]);
    }
    const measured = rows.map(([s, wall], p) => s === 0 && wall !== null ? [wall, paperPages[p]] : null).filter(Boolean);
    const wall = measured.map(r => r[0]).sort((a, b) => a - b);
    const nPages = sum(measured.map(r => r[1]));
    return [name, { targets: targets.length, hits, emitted, negative: pageColumns.slice(1).map((_, j) => sum(neg.map(r => r[1][i][j + 1]))),
      pageStates: pageStates.map((_, s) => pages.filter(r => r[1][i][0] === s).length),
      paperStates: paperStates.map((_, s) => rows.filter(r => r[0] === s).length),
      measuredPapers: measured.length, measuredPages: nPages, wallSeconds: sum(wall),
      p50Seconds: wall[Math.ceil(wall.length * .50) - 1] ?? null, p95Seconds: wall[Math.ceil(wall.length * .95) - 1] ?? null }];
  }));
}

const here = name => new URL(name, import.meta.url);
const sealMembers = ['projection.mjs', 'projection.test.mjs', 'PROJECTION.md'];

async function main([operation, ...args]) {
  if (operation === 'replay') {
    assert.equal(args.length, 0);
    console.log(JSON.stringify(replayPublic(JSON.parse(readFileSync(here('projection.json')))), null, 2));
    return;
  }
  const { local, lab, pinned, writeLocal } = await import('./freeze.mjs');
  if (operation === 'seal') {
    assert.equal(args.length, 1);
    pinned(new URL('score-seal.json', local), args[0]);
    const files = Object.fromEntries(sealMembers.map(f => [f, hash(readFileSync(here(f)))]));
    console.log(JSON.stringify({ projectionSealSha256: writeLocal('projection-seal.json', { version: 1, scoreSealSha256: args[0], files }) }));
    return;
  }
  assert(operation === 'publish' && args.length === 4,
    'usage: node projection.mjs replay | seal <score seal SHA> | publish <authorization filename> <authorization SHA> <plugin summary SHA> <projection seal SHA>');
  const [authorization, authorizationSha256, pluginSummarySha256, projectionSealSha256] = args;
  const projectionLock = JSON.parse(pinned(new URL('projection-seal.json', local), projectionSealSha256));
  assert.equal(projectionLock.version, 1);
  for (const f of sealMembers) pinned(here(f), projectionLock.files[f]);
  const { authorizedRun } = await import('./plugin.mjs');
  const run = authorizedRun(authorization, authorizationSha256);
  const auth = JSON.parse(pinned(new URL(authorization, local), authorizationSha256));
  assert.equal(projectionLock.scoreSealSha256, auth.scoreSealSha256);
  const scoreSeal = JSON.parse(pinned(new URL('score-seal.json', local), auth.scoreSealSha256));
  const proof = JSON.parse(pinned(new URL('native.binding.local.json', local), run.native.nativeBindingSha256));
  assert.deepEqual([proof.subsetSha256, proof.labelsSha256], [scoreSeal.subsetSha256, scoreSeal.labelsSha256]);
  const historical = JSON.parse(pinned(new URL('Adoption/Native/formal-comparison.json', lab),
    'fc5214d10d3f7f4a21fde6bf82dcffe090fdd720f057412fcc225a7ba589dbe4'));
  const summary = JSON.parse(pinned(new URL('plugin.summary.json', local), pluginSummarySha256));
  assert.equal(summary.authSha256, authorizationSha256);
  assert.equal(summary.clockComparableToNative, false);
  const arms = ['cold', 'warm'].map(mode => {
    const historicDocs = indexed(historical.modes[mode].papers, p => p.sha256);
    return { scores: run.native.modes[mode], timing: proof.modes[mode].map(p => {
      const h = historicDocs.get(p.sha256);
      assert.deepEqual([h.id, h.pages, h.rawSha256], [p.id, p.page_count, p.outputs['native/figures.json']]);
      return { sha256: p.sha256, status: p.status, page_count: p.page_count, wallSeconds: p.native_wall_s,
        conversionSeconds: p.conversion_wall_s, nativeRecords: h.actualObjects };
    }) };
  });
  for (const phase of names.slice(2).map(n => n.split('/')[1])) {
    const receipt = summary.phases[phase];
    const geometry = JSON.parse(pinned(new URL(`plugin.${phase}.geometry.local.json`, local), receipt.geometrySha256));
    const normalized = JSON.parse(pinned(new URL(`plugin.${phase}.normalized.local.json`, local), geometry.normSha256));
    assert.equal(normalized.authSha256, authorizationSha256);
    const normalizedBySha = indexed(normalized.documents, p => p.sha256);
    arms.push({ scores: geometry.papers, timing: receipt.papers.map((p, i) => {
      assert.equal(p.paper, i);
      const doc = run.imports[i];
      const n = normalizedBySha.get(doc.sha256);
      assert.deepEqual([n.id, n.pages.length, n.attachment_wall_s], [doc.id, p.page_count, p.attachment_wall_s]);
      return { sha256: doc.sha256, status: p.status, page_count: p.page_count, wallSeconds: p.attachment_wall_s,
        conversionSeconds: null, nativeRecords: p.status === 'unobserved' ? null : n.objects.length + n.review_only_objects.length };
    }) });
  }
  const { data, localIndex } = projectPublic(run.docs, arms, {
    scoreSealSha256: auth.scoreSealSha256, nativeGeometrySha256: scoreSeal.nativeGeometrySha256,
    adoptionSealSha256: proof.sealSha256, runnerSealSha256: auth.runnerSealSha256,
    recordsSha256: auth.recordsSha256, pluginSummarySha256, projectionSealSha256,
  });
  replayPublic(data);
  const bytes = `${JSON.stringify(data)}\n`;
  const projectionSha256 = hash(bytes);
  const indexSha256 = writeLocal('projection.index.local.json', { projectionSha256, authorizationSha256, ...localIndex });
  writeFileSync(here('projection.json'), bytes, { flag: 'wx' });
  console.log(JSON.stringify({ projectionSha256, indexSha256 }));
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) await main(process.argv.slice(2));
