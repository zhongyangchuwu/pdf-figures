import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const load = file => JSON.parse(readFileSync(new URL(file, import.meta.url), 'utf8'));
const g = load('geometry.json');
const m = load('measurements.json');
const routes = ['native', 'pdffigures2', 'sunrich', 'docling', 'J11'];
const modes = ['cold', 'warm'];
const thresholds = [0.50, 0.75];
const streams = ['body', 'caption', 'pair'];
const sum = values => values.reduce((a, b) => a + b, 0);
const count = (rows, predicate) => rows.filter(predicate).length;
const int = (value, max = Infinity) => Number.isInteger(value) && value >= 0 && value <= max;
const within = (i, array) => int(i, array.length - 1);
const matrix = (n, fn) => Array.from({ length: n }, (_, i) => fn(i));
const masks = (lo, hi, max) => [lo, hi].every(v => v.length === 5 && v.every(x => int(x, max)));
const pair = values => values.join('/');
const display = (title, rows) => {
  console.log(`\n${title}`);
  for (const row of rows) console.log(row.join('\t'));
};
const round = (v, n = 3) => v.toFixed(n);
const nearest = (values, q) => [...values].sort((a, b) => a - b)[Math.ceil(values.length * q) - 1];
const percentiles = (values, scale = 1) => pair([0.5, 0.95].map(q => round(nearest(values, q) * scale)));

assert.equal(g.version, 1);
assert.equal(m.version, 1);
assert.deepEqual([m.paperPages.length, sum(m.paperPages), count(m.paperPages, p => p >= 10 && p <= 15)], [123, 1575, 37]);
assert(m.paperPages.every(p => int(p) && p > 0));
const pagePaper = page => g.pages[page][0];
assert(g.pages.every(([paper, emitted]) => within(paper, m.paperPages) && (emitted === null ||
  emitted.length === 5 && emitted.every(v => v.length === 3 && v.every(x => int(x)) && v[2] <= Math.min(v[0], v[1])))));
const complete = g.pages.flatMap(([, emitted], i) => emitted === null ? [] : [i]);
const byPage = new Set(g.full.map(r => r[0]));
const empty = complete.filter(p => !byPage.has(p));
assert.deepEqual([g.main.length, g.full.length, complete.length, empty.length, new Set(complete.map(pagePaper)).size], [384, 47, 33, 3, 17]);
assert(g.main.concat(g.full).every(([page, kind, , , lo, hi]) => within(page, g.pages) &&
  ['figure', 'table'].includes(kind) && masks(lo, hi, 7)));
assert(g.full.every(([page]) => g.pages[page][1] !== null));
const shared = g.full.filter(r => r[6] !== null);
assert(shared.every(r => within(r[6][0], g.main) && r[0] === g.main[r[6][0]][0] && r[1] === g.main[r[6][0]][1] &&
  r[6].slice(1).every(b => int(b, 1))));
assert.equal(new Set(shared.map(r => r[6][0])).size, 13);
assert.deepEqual([count(shared, r => r[6][1]), count(shared, r => r[6][2])], [12, 13]);

const tagged = (rows, tag) => rows.filter(r => r[3].includes(tag));
assert.equal(new Set(g.content.map(r => r[0])).size, 22);
assert(g.content.every(([i, lo, hi]) => within(i, g.full) && g.full[i][3].includes('complex') && masks(lo, hi, 7)));
const content = g.content.map(([i, lo, hi]) => [...g.full[i].slice(0, 4), lo, hi]);
const scopes = {
  main: g.main, full: g.full,
  figure: g.main.filter(r => r[1] === 'figure'), table: g.main.filter(r => r[1] === 'table'),
  ...Object.fromEntries(['conference150', 'sci3000', 'pmc200', 'englishJournals', 'chineseJournals'].map(s => [s, g.main.filter(r => r[2] === s)])),
  bilingual: tagged(g.main, 'bilingual'), multiColumn: tagged(g.main, 'multiColumn'), multiPanel: tagged(g.main, 'multiPanel'),
  complex: tagged(g.full, 'complex'), rotated: tagged(g.full, 'rotated'), contentComplex: content, contentRotated: tagged(content, 'rotated'),
};
assert.deepEqual(Object.values(scopes).map(rows => rows.length), [384, 47, 273, 111, 109, 165, 73, 17, 20, 20, 4, 6, 22, 3, 22, 3]);
assert.deepEqual([count(g.full, r => r[1] === 'figure'), count(g.full, r => r[2] === 'chineseJournals')], [25, 24]);
assert.deepEqual(tagged(g.main, 'chinese9'), scopes.bilingual);

const hits = (r, t, lane, stream = 2) => Boolean(r[4 + t][lane] & (1 << stream));
const two = fn => thresholds.map((_, t) => fn(t));
const byStream = fn => streams.map((_, stream) => fn(stream));
const matched = (rows, lane, stream = 2) => two(t => count(rows, r => hits(r, t, lane, stream)));
const emissions = (pages, lane, stream) => sum(pages.map(p => g.pages[p][1][lane][stream]));
const precision = (rows, pages, lane, stream) => {
  const total = emissions(pages, lane, stream);
  return matched(rows, lane, stream).map(n => `${n}/${total}`).join(', ');
};
assert.deepEqual(routes.map((_, lane) => matched(g.main, lane)), [[271, 247], [232, 147], [258, 179], [291, 272], [326, 293]]);
assert.deepEqual(routes.map((_, lane) => matched(g.full, lane)), [[9, 0], [4, 0], [18, 5], [18, 6], [37, 16]]);
assert.deepEqual(routes.map((_, lane) => byStream(s => emissions(complete, lane, s))), [[32, 53, 32], [20, 29, 20], [50, 57, 50], [46, 59, 40], [45, 45, 45]]);
const matchRows = rows => routes.map((name, n) => [name, ...byStream(s => pair(matched(rows, n, s)))]);

// Only complete pages have precision denominators. For other slices a zero-hit group adds zero.
function oracle(rows, t, lanes, stream, full) {
  const options = matrix(lanes, n => n);
  const who = rows.map(r => options.filter(n => hits(r, t, n, stream)));
  const best = (group, allPages) => {
    const groups = new Map();
    for (const p of allPages) if (!groups.has(group(p))) groups.set(group(p), matrix(lanes, n => [0, full ? 0 : null, n]));
    if (full) for (const p of allPages) for (const n of options) groups.get(group(p))[n][1] += g.pages[p][1][n][stream];
    rows.forEach(([p], i) => { for (const n of who[i]) groups.get(group(p))[n][0]++; });
    const choices = [...groups.values()].map(a => a.sort((x, y) => y[0] - x[0] || x[1] - y[1] || x[2] - y[2])[0]);
    return [sum(choices.map(c => c[0])), full ? sum(choices.map(c => c[1])) : null];
  };
  const pages = full ? complete : new Set(rows.map(r => r[0]));
  return { union: count(who, a => a.length), exclusive: options.map(n => count(who, a => a.length === 1 && a[0] === n)),
    page: best(p => p, pages), paper: best(pagePaper, pages) };
}
const bound = (a, b) => pair([a, b].map(([h, e]) => e === null ? h : `${h}:${e}`));
const combine = (rows, lanes, stream = 2) => two(t => oracle(rows, t, lanes, stream, rows === g.full));
const unionRows = [4, 5].flatMap(lanes => ['main', 'full', 'complex', 'rotated'].map(scope => {
  const [a, b] = combine(scopes[scope], lanes);
  return [lanes, scope, pair([a.union, b.union]), bound(a.page, b.page), bound(a.paper, b.paper),
    a.exclusive.map((n, i) => `${n}/${b.exclusive[i]}`).join(' ')];
}));
assert.deepEqual(unionRows.slice(0, 2).concat(unionRows.slice(4, 6)).map(r => r.slice(2, 5)),
  [['353/331', '351/324', '344/319'], ['24/8', '24:31/7:19', '24:43/7:20'],
    ['372/353', '370/347', '365/342'], ['42/22', '42:44/21:36', '41:44/21:39']]);

assert.equal(g.bilingual.length, 20);
assert.equal(new Set(g.bilingual.map(r => r[0])).size, 20);
for (const [i, lo, hi] of g.bilingual) {
  assert(within(i, g.main) && g.main[i][3].includes('bilingual') && masks(lo, hi, 7));
  for (const t of [0, 1]) for (const n of routes.keys()) assert.equal(Boolean([lo, hi][t][n] & 3), hits(g.main[i], t, n));
}
const bilingual = routes.map((name, n) => [name, pair(matched(scopes.bilingual, n)),
  pair(two(t => count(g.bilingual, r => r[t + 1][n] & 4))), pair(two(t => count(g.bilingual, r => (r[t + 1][n] & 3) >= 2)))]);
assert.deepEqual(bilingual.map(r => r.slice(2)), [['0/0', '0/0'], ['0/0', '1/1'], ['0/0', '4/1'], ['0/0', '3/3'], ['20/19', '20/19']]);

assert.deepEqual(m.columns, ['nativeWallS', 'conversionWallS', 'sampledCpuS', 'rssPeakKiB', 'pssPeakKiB', 'rssSamples', 'completePssSamples',
  'exitAfterReceipt', 'nativeEdges', 'scorablePairs', 'wrongLinksMain50', 'wrongLinksFull50', 'wrongLinksMain75', 'wrongLinksFull75']);
const stats = modes.flatMap(mode => routes.slice(0, 4).map((route, n) => {
  const rows = m.arms[route][mode];
  assert.equal(rows.length, m.paperPages.length);
  for (const r of rows) {
    assert.equal(r.length, m.columns.length);
    assert(Number.isFinite(r[0]) && r[0] > 0 && Number.isFinite(r[1]) && r[1] >= 0);
    assert(r[2] === null || Number.isFinite(r[2]) && r[2] >= 0);
    assert(r.slice(3, 5).every(x => x === null || int(x)) && r.slice(5).every(x => int(x)) && int(r[7], 1));
    assert(r[6] <= r[5] && (r[4] !== null) === (r[6] > 0) && (r[3] === null || r[5] > 0));
  }
  const ok = rows.flatMap((r, i) => r[7] ? [] : [i]);
  const failed = rows.flatMap((r, i) => r[7] ? [i] : []);
  const typical = rows.filter((_, i) => m.paperPages[i] >= 10 && m.paperPages[i] <= 15);
  const pps = rows.map((r, i) => m.paperPages[i] / r[0]);
  const rss = rows.map(r => r[3]).filter(x => x !== null);
  const pss = rows.map(r => r[4]).filter(x => x !== null);
  const cpu = rows.map(r => r[2]).filter(x => x !== null);
  const okPages = sum(ok.map(i => m.paperPages[i]));
  const pssPeak = Math.max(...pss);
  const speedGate = !failed.length && Math.min(...pps) >= 2 && typical.every(r => r[0] <= 10);
  const pssGate = pssPeak > 1048576 ? 'no' : !failed.length && pss.length === rows.length ? 'yes' : 'unverified';
  const throughput = sum(m.paperPages) / sum(rows.map(r => r[0]));
  return { route, mode, rows, n, okPages, ok, failed, rss, pss, throughput,
    clock: [route, mode, round(throughput), percentiles(rows.map(r => r[0])), round(Math.min(...pps)), count(pps, v => v < 2),
      percentiles(typical.map(r => r[0])), count(typical, r => r[0] > 10), percentiles(rows.map(r => r[1]), 1000), percentiles(cpu), speedGate ? 'yes' : 'no'],
    resource: [route, mode, ok.length, okPages, failed.length, `${rss.length}/${rows.length}`, `${pss.length}/${rows.length}`, `${cpu.length}/${rows.length}`,
      sum(rows.map(r => r[5])), sum(rows.map(r => r[6])), Math.max(...rss), pssPeak, pssGate,
      count(ok, i => !rows[i][8]), count(ok, i => !rows[i][9])] };
}));
assert.deepEqual(stats.map(x => [x.failed.length, x.rss.length, x.pss.length]),
  [[0, 123, 123], [0, 123, 123], [0, 123, 123], [3, 123, 123], [0, 123, 92], [0, 121, 58], [0, 123, 121], [0, 123, 123]]);
assert.deepEqual(stats.map(x => x.clock.slice(2, 4)), [
  ['12.589', '0.839/1.729'], ['3.608', '4.126/5.569'], ['5.102', '2.127/5.565'], ['0.419', '24.625/60.463'],
  ['34.234', '0.236/1.044'], ['70.161', '0.107/0.428'], ['6.904', '1.467/4.058'], ['0.639', '14.581/44.214'],
]);
assert.deepEqual(m.session, { status: 'interrupted', exitCode: 1, doclingWarmWorkerExit: -15 });
const coldDoc = stats[3];
const common = new Set(matrix(m.paperPages.length, i => i).filter(i => stats.every(x => !x.rows[i][7])));
const commonRows = rows => rows.filter(r => common.has(pagePaper(r[0])));
const commonPages = complete.filter(p => common.has(pagePaper(p)));
assert.deepEqual([common.size, commonRows(g.main).length, commonPages.length, commonRows(g.full).length, coldDoc.okPages], [120, 374, 31, 46, 1514]);
const withheld = matched(commonRows(g.main), coldDoc.n);
const exitOnly = g.main.filter(r => !common.has(pagePaper(r[0])));
const fullWithout = precision(commonRows(g.full), commonPages, coldDoc.n, 2);
assert.deepEqual([withheld, exitOnly.length, matched(exitOnly, coldDoc.n), fullWithout], [[283, 265], 10, [8, 7], '18/39, 6/39']);

const headline = [['Route', ...streams]];
display('Main hits / 384 targets (IoU .50/.75; cold and warm agree on current routes; J11 historical)', [...headline, ...matchRows(g.main)]);
display('Complete-page hits / 47 targets (33 pages, 3 empty)', [...headline, ...matchRows(g.full)]);
display('Complete-page precision (two hit/emitted fractions; .50 then .75)', [...headline,
  ...routes.map((name, n) => [name, ...byStream(s => precision(g.full, complete, n, s))])]);
display('Paired hits by split (overlapping splits are not additive)', [['Split', 'Targets', ...routes],
  ...Object.entries(scopes).slice(2).map(([scope, rows]) => [scope, rows.length, ...routes.map((_, n) => pair(matched(rows, n)))])]);
display('Paired oracles (.50/.75; hit:emitted where measured)', [['Routes', 'Scope', 'Target union', 'Best per page', 'Best per paper', 'Exclusive by route'], ...unionRows]);
display('Independent endpoint unions', [['Routes', 'Scope', 'Body', 'Caption'], ...[4, 5].flatMap(n => [g.main, g.full].map(rows =>
  [n, rows === g.main ? 'main' : 'full', ...[0, 1].map(s => pair(combine(rows, n, s).map(x => x.union)))]))]);
display('Paired misses and emitted geometry (.50/.75)', [['Scope', 'Route', 'Both endpoints assigned independently', 'Only body', 'Only caption', 'Neither', 'Wrong-link lower bound', 'Unmatched emitted pairs'],
  ...[g.main, g.full].flatMap((rows, full) => routes.map((name, n) => [full ? 'full' : 'main', name,
    ...[3, 1, 2, 0].map(mask => pair(two(t => count(rows, r => r[4 + t][n] === mask)))),
    pair(two(t => n === 4 ? g.historicalWrongLinks[t * 2 + full] : sum(m.arms[name].cold.map(r => r[10 + t * 2 + full])))),
    full ? pair(two(t => emissions(complete, n, 2) - matched(rows, n)[t])) : 'n/a']))]);
display('Native paired deltas (target set differences)', [['Scope', 'Candidate', 'Gain', 'Loss', 'Union with Native'],
  ...[g.main, g.full].flatMap(rows => [[1], [2], [1, 2], [3]].map(ns => {
    const delta = two(t => {
      const a = r => hits(r, t, 0), b = r => ns.some(n => hits(r, t, n));
      return [count(rows, r => !a(r) && b(r)), count(rows, r => a(r) && !b(r)), count(rows, r => a(r) || b(r))];
    });
    return [rows === g.main ? 'main' : 'full', ns.map(n => routes[n]).join('+'), ...delta[0].map((v, i) => `${v}/${delta[1][i]}`)];
  }))]);
display('Negative-page emissions (body/caption/pair for each of the 3 pages)', routes.map((name, n) => [name, ...empty.map(p => pair(g.pages[p][1][n]))]));
display('Bilingual heading numbers on the same cold matched edge', [['Route', 'Paired hits / 20', 'Original line-start rule', 'Reviewed'], ...bilingual]);
const sameMain = shared.map(r => g.main[r[6][0]]);
display('Native shared targets (13); body / caption / pair at .75', [['Main labels', ...byStream(s => matched(sameMain, 0, s)[1])],
  ['Complete-page labels', ...byStream(s => matched(shared, 0, s)[1])]]);
display('Native-write timing (123 papers / 1575 pages per row)', [['Route', 'Mode', 'pages/s', 'wall P50/P95 s', 'min pages/s', '<2 pages/s',
  'typical P50/P95 s', 'typical >10s', 'conversion P50/P95 ms', 'sampled CPU P50/P95 s', 'speed gate'], ...stats.map(x => x.clock)]);
display('Terminal and resource coverage (984 receipts; 0 missing)', [['Route', 'Mode', 'OK papers', 'OK pages', 'failures', 'RSS papers', 'PSS papers', 'CPU papers',
  'sampler ticks', 'complete PSS ticks', 'RSS max KiB', 'PSS max KiB', 'PSS gate', 'OK with no native edge', 'OK with no scorable pair'],
  ...stats.map(x => x.resource)]);
console.log('\nWarm/cold native-write throughput:', routes.slice(0, 4).map((n, i) => `${n} ${round(stats[i + 4].throughput / stats[i].throughput, 2)}x`).join(', '));
console.log(`Docling cold, clean exits only: ${coldDoc.ok.length} papers/${coldDoc.okPages} pages; ${round(coldDoc.okPages / sum(coldDoc.ok.map(i => coldDoc.rows[i][0])))} pages/s, ${percentiles(coldDoc.ok.map(i => coldDoc.rows[i][0]))} s P50/P95`);
console.log(`Docling cold, withhold non-clean outputs: ${pair(withheld)} / 384; complete-page precision ${fullWithout}; withheld ${pair(matched(exitOnly, coldDoc.n))} / ${exitOnly.length}`);
console.log(`Common clean exits: ${common.size} papers; ${commonRows(g.main).length} main targets; ${commonPages.length} complete pages/${commonRows(g.full).length} targets; main pairs ${routes.slice(0, 4).map((name, n) => `${name} ${pair(matched(commonRows(g.main), n))}`).join(', ')}`);
console.log(`Envelope ${m.session.status}, exit ${m.session.exitCode}; Docling warm worker exit ${m.session.doclingWarmWorkerExit} after all terminal receipts.`);
console.log('Adoption denominators and frozen regression totals verified. No matching or models run.');
