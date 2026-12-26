import assert from 'node:assert/strict';
import { frozenJudge, lab, pinned } from './freeze.mjs';

const judge = frozenJudge();
const metrics = new URL('Adoption/Judge/metrics.mjs', lab);
pinned(metrics, judge.files['figure-lab/Adoption/Judge/metrics.mjs']);
const { validate, project, scoreChecks, semantic, streams, thresholds } = await import(metrics);
export { semantic };

export const available = status => status === 'ok' || status === 'empty';
const pageStates = new Set(['ok', 'empty', 'filtered', 'error', 'unobserved']);
const tally = values => Object.fromEntries([...Map.groupBy(values, x => x)].map(([key, group]) => [key, group.length]));
const numbers = (hits, total) => ({ hits, total, rate: total ? hits / total : null });
const zeroStreams = () => Object.fromEntries(streams.map(s => [s, 0]));
const scoreKey = (sha256, pageIndex) => JSON.stringify([sha256, pageIndex]);
const id = value => typeof value === 'string' || Number.isInteger(value);
const goodBox = r => Array.isArray(r) && r.length === 4 && r.every(Number.isFinite) && r[0] < r[2] && r[1] < r[3];

export function scorePaper(doc, row, layouts = new Map()) {
  const inRange = p => Number.isInteger(p) && p >= 0 && p < doc.page_count;
  assert.deepEqual([row.id, row.sha256], [doc.id, doc.sha256]);
  assert(row.pages.every(p => pageStates.has(p.status)));
  const pageState = new Map(row.pages.map(p => [p.page, p.status]));
  const scope = new Set(doc.completePages);
  assert(scope.size === doc.completePages.length && [...scope].every(inRange));
  assert(doc.checks.every(t => scope.has(t.pageIndex) && goodBox(t.rect) && goodBox(t.captionRect)));
  for (const object of row.objects) {
    assert(Array.isArray(object.captions));
    for (const cap of object.captions) {
      assert(id(cap.id) && (cap.text === null || typeof cap.text === 'string') && Array.isArray(cap.parts));
      assert(cap.parts.every(p => inRange(p.page) && goodBox(p.rect)));
    }
  }
  // Admission filtering is not an error: an actual cross-page commit may
  // still emit a real caption on a locally filtered page.
  const projectionRow = validate(doc, { ...row, pages: row.pages.map(p => available(p.status) ? p :
    { ...p, status: p.status === 'filtered' ? 'ok' : 'error' }) }, true);
  const { outputs, diagnostics } = project(projectionRow);
  const emittedByPage = new Map([...scope].map(p => [p, zeroStreams()]));
  for (const stream of streams) for (const hit of outputs[stream]) {
    const counts = emittedByPage.get(hit.pageIndex);
    if (counts) ++counts[stream];
  }
  const formulaByPage = new Map();
  const formulas = row.formulas ?? [];
  for (const f of formulas) {
    assert(id(f.id) && inRange(f.page));
    if (!scope.has(f.page)) continue;
    const found = formulaByPage.get(f.page);
    if (found) found.push(f);
    else formulaByPage.set(f.page, [f]);
  }
  const checksByPage = Map.groupBy(doc.checks, t => t.pageIndex);
  const pages = [...scope].map(page => {
    const status = pageState.get(page);
    const emitted = emittedByPage.get(page);
    const formula = formulaByPage.get(page) ?? [];
    const targets = checksByPage.get(page)?.length ?? 0;
    const observed = available(status);
    const unpairedBodies = row.objects.filter(o => !o.captions.length && (o.body_parts.length ? o.body_parts.some(p => p.page === page) : o.page === page));
    const unpairedCaptions = row.unpaired_captions.filter(c => c.parts.some(p => p.page === page) || (!c.parts.length && c.page === page));
    const unboxedBodies = row.objects.filter(o => !o.body_parts.length && o.page === page).length;
    const unboxedCaptions = row.objects.filter(o => o.page === page).flatMap(o => o.captions).filter(c => !c.parts.length).length
      + unpairedCaptions.filter(c => !c.parts.length).length;
    const anyOutput = formula.length || Object.values(emitted).some(Boolean) || unboxedBodies || unboxedCaptions;
    return { page, status, targets, emitted, formula, trueEmpty: observed && !anyOutput,
      unpairedBodies: observed ? unpairedBodies.map(o => o.id) : [],
      unpairedCaptions: observed ? unpairedCaptions.map(c => c.id) : [], unboxedBodies, unboxedCaptions };
  });
  const touchesScope = e => [...e.bodyPages, ...e.captionPages].some(p => scope.has(p));
  const scorablePair = new Set(outputs.pair.map(p => JSON.stringify([p.pageIndex, p.object, p.caption])));
  const crossPage = diagnostics.nativeCrossPage.filter(touchesScope).map(e => ({ ...e,
    samePageProjection: scorablePair.has(JSON.stringify([e.pageIndex, e.object, e.caption])),
    allEndpointPagesObserved: [...e.bodyPages, ...e.captionPages].every(p => available(pageState.get(p))),
  }));
  const perThreshold = Object.fromEntries(thresholds.map(threshold => {
    // Keep document/output order intact for Adoption's stable tie-breaking.
    const score = scoreChecks(doc.checks, outputs, threshold);
    const alternate = doc.checks.some(t => t.complex) ? scoreChecks(doc.checks.map(t =>
      t.complex && t.contentRect ? { ...t, rect: t.contentRect } : t), outputs, threshold) : score;
    const cases = score.cases.map((c, index) => ({ ...c,
      pageStatus: pageState.get(c.label.pageIndex),
      tags: [c.label.kind, doc.language, ...(c.label.complex ? ['complex'] : []), ...(c.label.sideways ? ['sideways'] : []),
        ...(c.label.bilingual ? ['bilingualReference'] : []), ...(layouts.get(c.label.key) ?? [])],
      ...(c.label.complex ? { content: Object.fromEntries(streams.map(s => [s, alternate.cases[index][s]])) } : {}),
    }));
    const unmatched = Object.fromEntries(streams.map(stream => {
      const used = new Set([...score.assigned[stream].values()].map(m => m.prediction));
      return [stream, outputs[stream].filter((o, i) => scope.has(o.pageIndex) && !used.has(i))];
    }));
    return [threshold, { cases, unmatched, wrongLinks: score.wrongLinks.filter(w => scope.has(w.pageIndex)) }];
  }));
  return { sha256: doc.sha256, pages, perThreshold, crossPage,
    crossPageAllPhysical: diagnostics.nativeCrossPage.length,
    nonScorableEdges: diagnostics.nativeEdgesWithoutScorablePair.filter(e => scope.has(e.pageIndex) || touchesScope(e)),
    withheld: diagnostics.withheldOnErrorPages.filter(p => scope.has(p.pageIndex)),
    emptyWithGeometry: diagnostics.emptyWithGeometry.filter(p => scope.has(p.pageIndex)) };
}

export function summarize(papers) {
  const pages = papers.flatMap(p => p.pages);
  const negative = pages.filter(p => !p.targets);
  const exposed = pages.filter(p => available(p.status));
  const totalEmits = (rows, stream) => rows.reduce((sum, p) => sum + p.emitted[stream], 0);
  const thresholdsSummary = Object.fromEntries(thresholds.map(threshold => {
    const view = papers.map(p => p.perThreshold[threshold]);
    const targets = view.flatMap(p => p.cases);
    const scoresFor = (targets, key) => Object.fromEntries(streams.map(s => [s, numbers(
      targets.filter(c => Boolean(key ? c[key]?.[s] : c[s])).length, targets.length)]));
    const recall = scoresFor(targets);
    const tags = [...new Set(targets.flatMap(c => c.tags))].sort();
    const slices = Object.fromEntries(tags.map(tag => [tag, scoresFor(targets.filter(c => c.tags.includes(tag)))]));
    for (const tag of ['complex', 'sideways']) slices[`content:${tag}`] = scoresFor(targets.filter(c => c.tags.includes(tag)), 'content');
    const precision = Object.fromEntries(streams.map(s => [s, numbers(recall[s].hits, totalEmits(pages, s))]));
    const unmatched = Object.fromEntries(streams.map(s => [s, view.reduce((n, p) => n + p.unmatched[s].length, 0)]));
    for (const s of streams) assert.equal(unmatched[s], precision[s].total - precision[s].hits);
    return [threshold, { recall, precision, slices, unmatched, wrongLinks: view.reduce((n, p) => n + p.wrongLinks.length, 0),
      missingPair: tally(targets.filter(c => c.failure && available(c.pageStatus)).map(c => c.failure)),
      unavailableTargets: tally(targets.filter(c => !available(c.pageStatus)).map(c => c.pageStatus)),
      headToHeadEligible: targets.filter(c => available(c.pageStatus)).length }];
  }));
  return { pages: pages.length, observed: exposed.length, pageStates: tally(pages.map(p => p.status)), trueEmpty: pages.filter(p => p.trueEmpty).length,
    formulaOnlyPages: exposed.filter(p => p.formula.length && !Object.values(p.emitted).some(Boolean) && !p.unboxedBodies && !p.unboxedCaptions).length,
    formulas: pages.reduce((n, p) => n + p.formula.length, 0),
    negative: { pages: negative.length, observed: negative.filter(p => available(p.status)).length, states: tally(negative.map(p => p.status)),
      trueEmpty: negative.filter(p => p.trueEmpty).length, formulas: negative.reduce((n, p) => n + p.formula.length, 0),
      emitted: Object.fromEntries(streams.map(s => [s, totalEmits(negative, s)])) },
    unpairedBodies: pages.reduce((n, p) => n + p.unpairedBodies.length, 0),
    unpairedCaptions: pages.reduce((n, p) => n + p.unpairedCaptions.length, 0),
    crossPage: { fullPdfs: papers.reduce((n, p) => n + p.crossPageAllPhysical, 0),
      touchingCompletePages: papers.reduce((n, p) => n + p.crossPage.length, 0),
      noSamePageProjection: papers.reduce((n, p) => n + p.crossPage.filter(e => !e.samePageProjection).length, 0),
      unavailableEndpoint: papers.reduce((n, p) => n + p.crossPage.filter(e => !e.allEndpointPagesObserved).length, 0) },
    thresholds: thresholdsSummary };
}

export function comparePaired(native, plugin) {
  const comparable = new Map(native.flatMap(p => p.pages.map(row => [scoreKey(p.sha256, row.page), available(row.status)])));
  return Object.fromEntries(thresholds.map(t => {
    const cold = new Map(native.flatMap(p => p.perThreshold[t].cases.map(c => [c.label.key, c])));
    const rows = plugin.flatMap(p => p.perThreshold[t].cases.map(c => {
      assert(cold.has(c.label.key));
      const jointlyObserved = comparable.get(scoreKey(p.sha256, c.label.pageIndex)) && available(c.pageStatus);
      return { native: cold.get(c.label.key), plugin: c, jointlyObserved };
    }));
    assert.equal(rows.length, cold.size);
    const compare = cases => Object.fromEntries(streams.map(s => [s, { targets: cases.length,
      both: cases.filter(c => c.native[s] && c.plugin[s]).length,
      pluginOnly: cases.filter(c => !c.native[s] && c.plugin[s]).length,
      nativeOnly: cases.filter(c => c.native[s] && !c.plugin[s]).length,
      neither: cases.filter(c => !c.native[s] && !c.plugin[s]).length }]));
    return [t, { fixedScope: compare(rows), bothObserved: compare(rows.filter(c => c.jointlyObserved)) }];
  }));
}
