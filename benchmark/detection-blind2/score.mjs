import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { geometry, key, paint, pluginRun, trusted } from '../detection-audit/blind-evidence.mjs';
import { isEntry, pin, pinnedJson, writeJson } from '../detection-v3/custody.mjs';
import { displayBox } from '../detection-v3/visual.mjs';
import { loadBlindCandidate } from '../detection-v4/blind-final.mjs';
import { comparePaired, scorePaper, summarize } from '../zotero-figure/score/score.mjs';
import { documents, freezeSha, hash, local, out, tally } from './custody.mjs';
import { peer, referenceSeal, verifyDriver } from './observe.mjs';

export const observedSha = '2d6e3c405c89e203506455926da427f533671cbdbcad3eea05941f57e9c3db92';
export const arms = ['plugin', 'v41'];
export const cuts = ['0.5', '0.75'];
export const streams = ['body', 'caption', 'pair'];
export const crops = join(out, 'crops');
export const from = (keys, value) => Object.fromEntries(keys.map(k => [k, value(k)]));
const sum = a => a.reduce((n, v) => n + v, 0);
const xy = (r, g) => r ? displayBox(r, g) : null;

// Exact test of a common arm swap per paper, not independent swaps per figure or page.
function test(rows) {
  const tests = cuts.map(cut => {
    const delta = rows.map(r => r[cut]);
    let distribution = new Map([[0, 1]]);
    for (const d of delta) {
      const next = new Map();
      for (const [s, n] of distribution) for (const x of [s + d, s - d]) next.set(x, (next.get(x) ?? 0) + n);
      distribution = next;
    }
    const tail = [...distribution].filter(([s]) => Math.abs(s) >= Math.abs(sum(delta)));
    return { cut, delta, gain: sum(delta), p: sum(tail.map(([, n]) => n)) / 2 ** delta.length };
  });
  const [a, b] = tests.toSorted((a, b) => a.p - b.p);
  a.adjusted = Math.min(1, 2 * a.p);
  b.adjusted = Math.max(a.adjusted, b.p);
  return tests;
}

function labels(mode, doc, e, r) {
  if (mode === 'primary' || mode === 'sealed') {
    let table = 0;
    return doc.checks.filter(c => c.pageIndex === e.page).flatMap((c, j) => {
      const complex = c.kind === 'table' && r.tables[table++] === 'yes';
      const eligible = mode === 'primary' ? trusted(c) : c.label_kind === 'agent_visual' && c.rect && c.captionRect;
      if (!eligible) return [];
      // Printed labels are used only for navigation. The judge receives the original boxes unchanged.
      const ref = r.targets[j];
      assert.equal(ref.kind, c.kind);
      return [{ id: c.id, kind: c.kind, rect: c.rect, captionRect: c.captionRect, complex, printed: ref.label,
        pageIndex: e.page, key: `${e.id}/${ref.label}` }];
    });
  }
  if (mode === 'wild' && !e.rank) return [];
  return r.targets.map(t => ({ id: t.label, printed: t.label, key: `${e.id}/${t.label}`, pageIndex: e.page,
    kind: t.kind, rect: t.rect, captionRect: t.captionRect, complex: t.complex === 'yes', split: Boolean(t.continuation) }));
}

function score(mode, docs, pages, normalized) {
  const specs = docs.map(doc => {
    const entries = pages.filter(p => p.doc === doc.id);
    const checks = entries.flatMap(e => labels(mode, doc, e, e.ref));
    const negatives = entries.filter(e => e.wild && e.ref.status === 'empty').map(e => e.page);
    const completePages = [...new Set([...checks.map(c => c.pageIndex), ...negatives])].sort((a, b) => a - b);
    return { ...doc, checks, completePages };
  });
  const refs = specs.flatMap(d => d.checks);
  assert.equal(new Set(refs.map(r => r.key)).size, refs.length);
  if (!refs.length) return null;
  const papers = from(arms, a => specs.map((d, i) => scorePaper(d, normalized[a][i])));
  const geos = from(arms, a => summarize(papers[a]));
  const paired = comparePaired(papers.v41, papers.plugin);
  const values = specs.flatMap((d, i) => d.checks.map((t, j) => {
    const hit = from(arms, a => from(cuts, cut => {
      const c = papers[a][i].perThreshold[cut].cases[j];
      assert.equal(c.label.key, t.key);
      return from(streams, s => Boolean(c[s]));
    }));
    const change = from(cuts, cut => from(streams, s => Number(hit.v41[cut][s]) - Number(hit.plugin[cut][s])));
    return { key: t.key, page: key(d.id, t.pageIndex), label: t.printed, kind: t.kind, complex: t.complex,
      body: t.rect, caption: t.captionRect, split: Boolean(t.split), hit, change };
  }));
  const byDoc = specs.filter(d => d.checks.length).map(d => {
    const rows = values.filter(t => t.page.startsWith(`${d.id}-`));
    return { doc: d.id, targets: rows.length, ...from(cuts, cut => sum(rows.map(t => t.change[cut].pair))) };
  });
  const differences = from(cuts, cut => from(streams, s => {
    const rows = values.filter(t => t.change[cut][s]);
    const wins = rows.filter(t => t.change[cut][s] === 1).map(t => t.key);
    const losses = rows.filter(t => t.change[cut][s] === -1).map(t => t.key);
    const { nativeOnly, pluginOnly, both, neither } = paired[cut].fixedScope[s];
    assert.deepEqual([wins.length, losses.length, wins.length + losses.length + both + neither], [nativeOnly, pluginOnly, refs.length]);
    return { wins, losses, both, neither };
  }));
  const diagnostics = from(arms, a => from(cuts, cut => papers[a].map((paper, i) => {
    const v = paper.perThreshold[cut];
    return { doc: docs[i].id, wrongLinks: v.wrongLinks, unmatched: from(streams, s => v.unmatched[s].map(p => ({
      page: key(docs[i].id, p.pageIndex), body: p.rect, caption: p.captionRect }))) };
  })));
  return { targets: refs.length, geos, byDoc, tests: test(byDoc), differences, diagnostics, values };
}

function records(doc, candidate, native, e) {
  const { page, g } = e;
  const v41 = candidate.records.flatMap((r, id) => r.pageIndex === page ? [{ id, kind: r.kind, label: r.label,
    body: r.body?.rect ?? null, caption: r.caption.rect, text: r.caption.text }] : []);
  const plugin = native.objects.flatMap((r, id) => {
    if (r.page !== page) return [];
    const body = r.body_parts[0], cap = r.captions[0];
    assert.equal(body.page, page);
    assert.equal(cap.parts[0].page, page);
    return [{ id, kind: r.kind, label: r.provenance.nativeResult.tag, body: body.rect, caption: cap.parts[0].rect,
      text: cap.text, png: r.png.sha256 }];
  });
  const index = candidate.index.items.filter(item => item.page === page + 1);
  const unpaired = index.filter(item => item.flags.includes('unpaired')).map(item => {
    assert(!item.captionBox && item.subjectBox && !g.rotate);
    const [l, t, r, b] = item.subjectBox;
    return { id: item.id, kind: item.kind, body: [g.crop[0] + l, g.crop[3] - b, g.crop[0] + r, g.crop[3] - t], flags: item.flags };
  });
  const comparable = box => box.map(x => Math.round(x * 1e5));
  const sorted = a => a.map(o => JSON.stringify(o)).sort();
  // Prove that the paired index records have the same endpoints as the CLI, allowing independent unpaired entries.
  assert.deepEqual(sorted(index.filter(i => i.captionBox).map(i => [i.kind, comparable(i.subjectBox), comparable(i.captionBox)])),
    sorted(v41.filter(r => r.body).map(r => [r.kind, comparable(xy(r.body, g)), comparable(xy(r.caption, g))])), `${doc.id} p${page + 1} index drift`);
  return { plugin, v41, unpaired, indexCount: index.length, formulas: native.formulas.filter(f => f.page === page).length,
    states: { plugin: native.pages[page].status, v41: candidate.normalized.pages[page].status } };
}

export async function evidence() {
  const docs = await documents();
  const obs = pinnedJson(join(local, 'observed.json'), observedSha);
  const started = pinnedJson(join(local, 'started.json'), obs.started);
  const seal = pinnedJson(join(local, 'reference-seal.json'), started.reference);
  assert(seal.at <= started.at && started.at <= obs.at);
  verifyDriver(docs, seal);
  const { inventory, review, drawn } = referenceSeal(docs);
  pin(join(peer, 'records.sha256'), obs.plugin);
  pin(join(peer, 'seal.json'), seal.runner);
  const candidate = loadBlindCandidate(docs, obs.cli, freezeSha, local);
  const native = pluginRun(docs, peer);
  assert(native.every(p => p.terminal === 'completed' && !p.unresolved.length));
  assert(candidate.every(p => p.index.engineVersion === '4.1.0'));
  const normalized = { plugin: native, v41: candidate.map(r => r.normalized) };
  const pages = inventory.map(e => {
    const i = docs.findIndex(d => d.id === e.doc);
    const wild = drawn.findIndex(p => p.id === e.id) + 1;
    return { ...e, wild, ref: review[e.id], ...records(docs[i], candidate[i], native[i], e) };
  }).sort((a, b) => a.id.localeCompare(b.id));
  assert.equal(pages.length, sum(docs.map(d => d.page_count)));
  assert.equal(drawn.length, pages.filter(e => e.rank).length, 'this audit is a census');
  const lanes = from(['primary', 'sealed', 'census', 'wild'], mode => score(mode, docs, pages, normalized));
  const observed = from(arms, a => ({ states: tally(pages.map(e => e.states[a])),
    records: sum(pages.map(e => e[a].length)), negativeRecords: sum(pages.filter(e => e.ref.status === 'empty').map(e => e[a].length)) }));
  const negatives = pages.filter(e => e.ref.status === 'empty');
  const summary = { freezeSha, protocol: hash(join(local, 'protocol.json')), reference: started.reference, observedSha,
    cli: obs.cli, plugin: obs.plugin, runner: seal.runner, papers: docs.length, pages: pages.length, observed,
    index: sum(pages.map(e => e.indexCount)), unpairedIndex: sum(pages.map(e => e.unpaired.length)),
    negativeIndex: sum(negatives.map(e => e.indexCount)), formulas: sum(pages.map(e => e.formulas)),
    labels: tally(docs.flatMap(d => d.checks.map(c => c.label_kind))), negatives: negatives.length,
    sample: drawn.map(e => e.id), classes: tally(pages.filter(e => e.wild).flatMap(e => e.ref.classes)), lanes, pagesById: from(pages.map(e => e.id), id => pages.find(e => e.id === id)) };
  return { summary, docs, native };
}

export const cropName = (p, arm, item, part) => `${p.id}-${arm}-${item.id}-${part}.png`;
function render({ docs, native, summary }) {
  mkdirSync(crops, { mode: 0o700 });
  for (const p of Object.values(summary.pagesById)) {
    const i = docs.findIndex(d => d.id === p.doc);
    const path = docs[i].path;
    assert.deepEqual(geometry(path, p.page), p.g);
    for (const a of [...arms, 'unpaired']) for (const r of p[a]) {
      const file = part => join(crops, cropName(p, a, r, part));
      if (a === 'plugin') writeFileSync(file('body'), pin(native[i].objects[r.id].png.path, r.png), { flag: 'wx' });
      else if (r.body) assert(paint(path, p.page, file('body'), p.g, r.body, 144));
      if (r.caption) assert(paint(path, p.page, file('caption'), p.g, r.caption, 144));
    }
  }
  console.log('geometry.json', writeJson(join(out, 'geometry.json'), summary));
}

if (isEntry(import.meta.url)) {
  process.umask(0o077);
  assert.equal(process.argv[2], 'evidence');
  const data = await evidence();
  render(data);
  const { lanes, observed, index, negativeIndex, formulas } = data.summary;
  console.log(JSON.stringify({ observed, index, negativeIndex, formulas }));
  for (const [name, lane] of Object.entries(lanes)) {
    if (!lane) { console.log(`${name}: N/A`); continue; }
    console.log(name, lane.targets, lane.tests);
    for (const cut of cuts) for (const arm of arms) {
      const t = lane.geos[arm].thresholds[cut];
      console.log(name, cut, arm, streams.map(s => `${t.recall[s].hits}/${t.recall[s].total}/${t.precision[s].total}`), t.slices.complex?.pair, t.wrongLinks);
    }
  }
}
