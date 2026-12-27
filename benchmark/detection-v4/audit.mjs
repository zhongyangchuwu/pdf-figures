import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { calculate, escape, geometry, html, img, link, paint } from '../detection-audit/blind-evidence.mjs';
import { contained, digest, isEntry, pin, readJson, repo, sha, writeJson } from '../detection-v3/custody.mjs';
import { scorePaper, summarize } from '../zotero-figure/score/score.mjs';
import { blind1Review, blindGate, limits, loadBlindCandidate } from './blind-final.mjs';
import { verifyAlignment } from './alignment.mjs';
import { verifyPerformance } from './performance.mjs';
import { verifyMentions } from './mentions-score.mjs';
import { reviewPeer30, peerDir } from './peer30.mjs';
import { dashboard } from './report.mjs';
import { verifyDevGate } from './dev-gate.mjs';

const audit = join(repo, 'build/v4-audit');
const base = join(repo, 'build/v4');
const devEvidence = join(base, 'dev-audit');
const cutoffs = ['0.5', '0.75'];
const counts = (scores, tag) => cutoffs.map(t => tag ? scores.thresholds[t].slices[tag].pair.hits : scores.thresholds[t].recall.pair.hits);

async function adjudicate(receiptSha, freezeSha) {
  const original = await calculate(blind1Review);
  const predictions = loadBlindCandidate(original.specs, receiptSha, freezeSha);
  const scores = original.specs.map((d, i) => scorePaper(d, predictions[i].normalized));
  const summary = summarize(scores);
  assert.equal(summary.thresholds['0.5'].recall.pair.total, 148);
  assert.equal(summary.thresholds['0.5'].slices.complex.pair.total, 31);
  const geos = { plugin: original.result.geos.plugin, v3: original.result.geos.v3, v4: summary };
  const pairs = counts(summary), complex = counts(summary, 'complex');
  const wrongLinks50 = summary.thresholds['0.5'].wrongLinks;
  const negative = original.result.negative.map(n => {
    const { records, index } = predictions[original.specs.findIndex(d => d.id === n.doc)];
    return { ...n, v4: records.filter(r => r.pageIndex === n.page).length,
      items: index.items.filter(item => item.page === n.page + 1).map(({ id, flags, subjectBox }) => ({ id, flags, subjectBox })) };
  });
  assert.equal(negative.length, 21);
  const negativeRecords = negative.reduce((total, n) => total + n.v4, 0);
  const negativeItems = negative.reduce((total, n) => total + n.items.length, 0);
  const goals = { pair50: pairs[0] >= limits.pair50, pair75: pairs[1] >= limits.pair75,
    complex50: complex[0] >= limits.complex50, complex75: complex[1] >= limits.complex75,
    zeroWrongLinks50: wrongLinks50 === limits.wrongLinks,
    negativeRecords: negativeRecords === limits.negativeRecords, negativeItems: negativeItems === 0 };
  const pass = Object.values(goals).every(Boolean);
  const deltas = [];
  for (const [i, d] of original.specs.entries()) for (const page of d.completePages) {
    const edges = scores[i].perThreshold['0.5'].wrongLinks.filter(e => e.pageIndex === page);
    const oldEdges = original.arms.v3[i].perThreshold['0.5'].wrongLinks.filter(e => e.pageIndex === page);
    const targets = [];
    for (const [j, c] of scores[i].perThreshold['0.5'].cases.entries()) {
      if (c.label.pageIndex !== page) continue;
      const compare = [original.arms.plugin[i], original.arms.v3[i], scores[i]].map(s => cutoffs.map(t => {
        const same = s.perThreshold[t].cases[j];
        assert.equal(same.label.key, c.label.key);
        return Boolean(same.pair);
      }));
      targets.push({ ref: c.label, compare, failure: cutoffs.map(t => scores[i].perThreshold[t].cases[j].failure ?? null) });
    }
    const gains = targets.filter(({ compare: [, prev, next] }) => next.some((hit, j) => hit && !prev[j])).map(t => t.ref.id);
    const losses = targets.filter(({ compare: [, prev, next] }) => prev.some((hit, j) => hit && !next[j])).map(t => t.ref.id);
    const residuals = targets.filter(t => t.compare[2].some(hit => !hit)).map(t => t.ref.id);
    const empty = negative.find(n => n.doc === d.id && n.page === page);
    if (gains.length || losses.length || residuals.length || edges.length || oldEdges.length || empty?.v4 || empty?.items.length)
      deltas.push({ i, page, paper: d.id, targets, gains, losses, residuals, edges, oldEdges, negativeIndex: empty?.items ?? [] });
  }
  deltas.sort((a, b) => Number(Boolean(b.edges.length)) - Number(Boolean(a.edges.length)) || b.gains.length - a.gains.length || b.losses.length - a.losses.length || a.paper.localeCompare(b.paper) || a.page - b.page);
  return { original, predictions, deltas, result: {
    receiptSha, freezeSha, assessSha: original.result.assessSha, inventory: original.result.inventory,
    originalV3Receipt: original.result.v3Receipt, pluginRecords: original.result.peerRecords,
    papers: original.result.papers, pages: original.result.pages, targets: original.result.scope.targets,
    pass, limits, goals, pairs, complex, wrongLinks50, negativeRecords, negativeItems, negative, geos,
    deltas: deltas.map(({ i, ...d }) => d),
  } };
}

function renderBlind(folder, { original, predictions, deltas }) {
  const rows = [];
  for (const item of deltas) {
    const { i, page, paper, gains, losses, residuals, edges, oldEdges, targets, negativeIndex } = item;
    const doc = original.specs[i];
    const id = `${paper}-p${String(page + 1).padStart(3, '0')}`;
    const dir = join(folder, 'blind', id);
    mkdirSync(dir, { recursive: true });
    const geom = geometry(doc.path, page);
    const crop = (name, rect, alt) => !rect || !paint(doc.path, page, join(dir, name), geom, rect) ? '' : img(name, alt);
    paint(doc.path, page, join(dir, 'original.png'), null, null, 90);
    const tiles = (arm, records, wrong) => records.map((r, k) => ({ ...r, k })).filter(r => r.pageIndex === page).map(r => {
      const error = wrong.find(e => e.object === r.k);
      return `<article><b>${escape(r.kind)} ${escape(r.label)} · #${r.k}</b>${error ? `<p>几何错链：${escape(error.bodyLabels.join(', '))} → ${escape(error.captionLabels.join(', '))}</p>` : ''}
        ${crop(`${arm}-${r.k}-body.png`, r.body?.rect, '实发主体') || '<p>无实发主体</p>'}
        ${crop(`${arm}-${r.k}-caption.png`, r.caption.rect, '实发题注')}
        ${(r.footnotes ?? []).map((n, j) => crop(`${arm}-${r.k}-note-${j}.png`, n.rect, '独立表下说明')).join('')}
        <details><summary>实发题注文字</summary><pre>${escape(r.caption.text)}</pre></details></article>`;
    }).join('');
    const plugin = original.b[i];
    const pluginTiles = [...plugin.objects, ...plugin.review_only_objects].filter(r => r.page === page && r.kind !== 'formula').map((r, k) => {
      let png = '';
      if (r.png) {
        const name = `plugin-${k}.png`;
        writeFileSync(join(dir, name), pin(r.png.path, r.png.sha256));
        png = img(name, '插件原生 PNG');
      }
      return `<article><b>${escape(r.kind)} · #${escape(r.id)}</b>${png}
        ${r.captions.flatMap((c, j) => c.parts.flatMap((p, m) => p.page === page ? [crop(`plugin-${k}-${j}-${m}.png`, p.rect, '插件实发题注回裁')] : [])).join('')}</article>`;
    }).join('');
    const referenceTiles = targets.map(({ ref, compare, failure }, j) => `<article><b>${escape(ref.id)} ${escape(ref.kind)}</b><p>同链 .50/.75：${compare.map(arm => arm.map(hit => hit ? '✓' : '–').join('/')).join(' ｜ ')}</p>
      <p>v4：${failure.map(f => escape(f ?? '命中')).join(' / ')}</p>
      ${crop(`ref-${j}-body.png`, ref.rect, '参考主体')}${crop(`ref-${j}-caption.png`, ref.captionRect, '参考题注')}</article>`).join('');
    writeFileSync(join(dir, 'index.html'), html(id, `<h1>${id} · 物理第 ${page + 1} 页</h1><p>${link('../../index.html', '回到索引')} · ${link('original.png', '物理原页')}</p>
      <h2>参考框 · 插件 / v3 / v4</h2><div class="grid">${referenceTiles || '无标注目标'}</div>
      <div class="grid"><section><h2>v3 冻结实发</h2>${tiles('v3', original.a[i].records, oldEdges) || '无输出'}</section>
      <section><h2>v4 实发</h2>${tiles('v4', predictions[i].records, edges) || '无兼容记录'}
        ${negativeIndex.length ? `<h3>空负页索引条目</h3><pre>${escape(JSON.stringify(negativeIndex, null, 2))}</pre>` : ''}</section>
      <section><h2>插件原样</h2>${pluginTiles || '无主体输出'}</section></div>`));
    const why = [gains.length && `赢回 ${gains.length}`, losses.length && `新增失配 ${losses.length}`,
      residuals.length && `未达双阈值 ${escape(residuals.join('、'))}`,
      edges.length && `残余几何错链 ${edges.length}`, oldEdges.length && `原版几何错链 ${oldEdges.length}`].filter(Boolean).join(' · ');
    rows.push(`<li>${link(`blind/${id}/index.html`, id)} · ${why || '空负页误报'}</li>`);
  }
  return `<h3>逐页对照 · 相对 v3 的赢回、损失与全部残余</h3><p>任一阈值发生变化即计入相应组；同一目标可赢回 .50 而仍未达 .75。几何错链是可证明的下界。插件使用原生 PNG，其余按各版本实发坐标回裁。</p><ol>${rows.join('')}</ol>`;
}

function inventory(dir) {
  const entries = readdirSync(dir, { recursive: true, withFileTypes: true }).filter(e => !e.isDirectory());
  assert(entries.every(e => e.isFile()), 'report contains a link or special file');
  return entries.map(e => relative(dir, join(e.parentPath, e.name))).filter(name => name !== 'bundle-sha256.json').sort();
}

export function sealFiles(folder) {
  writeJson(join(folder, 'bundle-sha256.json'), Object.fromEntries(inventory(folder).map(name =>
    [name, digest(readFileSync(join(folder, name)))])));
  return verifyFiles(folder);
}

async function evidence(pins, receiptSha, freezeSha) {
  const dev = await verifyDevGate(pins);
  assert.equal(Boolean(receiptSha), Boolean(freezeSha));
  if (receiptSha) {
    assert(sha(receiptSha) && sha(freezeSha));
    assert.deepEqual(await blindGate(freezeSha), dev);
  }
  const performance = verifyPerformance(pins.receiptSha256);
  const alignment = verifyAlignment(pins.receiptSha256);
  const mentions = verifyMentions();
  const peer30 = await reviewPeer30();
  const blind = receiptSha ? await adjudicate(receiptSha, freezeSha) : null;
  return { state: { pins, dev, alignment, peer30, mentions, performance, blind: blind?.result ?? null }, blind };
}

async function publish(pins, receiptSha, freezeSha) {
  const { state, blind } = await evidence(pins, receiptSha, freezeSha);
  const destination = blind ? audit : join(base, 'public-preview');
  assert(!existsSync(destination), 'audit bundle already exists');
  const stage = mkdtempSync(join(base, '.audit-'));
  cpSync(devEvidence, join(stage, 'dev'), { recursive: true });
  cpSync(peerDir, join(stage, 'peer30'), { recursive: true });
  for (const name of ['index.html', 'summary.json', 'truth.json'])
    cpSync(join(base, 'mentions', name), join(stage, 'mentions', name));
  for (const name of ['parity', 'wasm']) cpSync(join(base, name, 'summary.json'), join(stage, `${name}.json`));
  writeJson(join(stage, 'performance.json'), state.performance);
  writeJson(join(stage, 'summary.json'), state);
  if (blind) console.log(JSON.stringify({ pairs: blind.result.pairs, complex: blind.result.complex,
    wrongLinks50: blind.result.wrongLinks50, negativeRecords: blind.result.negativeRecords,
    negativeItems: blind.result.negativeItems, pass: blind.result.pass }));
  const gallery = blind ? renderBlind(stage, blind) : '';
  writeFileSync(join(stage, 'index.html'), dashboard(stage, state, gallery));
  const files = sealFiles(stage);
  renameSync(stage, destination);
  console.log(JSON.stringify({ audit: join(destination, 'index.html'), ...files, dev: state.dev.passed, blind: state.blind?.pass ?? null }));
}

export function verifyFiles(folder) {
  assert.equal(realpathSync(folder), folder);
  const seal = readJson(join(folder, 'bundle-sha256.json'));
  const names = inventory(folder);
  assert.deepEqual(names, Object.keys(seal).sort());
  const known = new Set(names);
  let links = 0;
  for (const name of names) {
    const path = join(folder, name), raw = pin(path, seal[name]);
    if (!name.endsWith('.html')) continue;
    for (const match of raw.toString().matchAll(/\b(?:href|src)="(?!data:image\/png;base64,)([^"#]+)(?:#[^"]*)?"/gu)) {
      const target = resolve(dirname(path), decodeURIComponent(match[1].replaceAll('&amp;', '&')));
      assert(contained(folder, target) && known.has(relative(folder, target)), `broken or external artifact: ${name} → ${match[1]}`);
      links++;
    }
  }
  return { files: names.length, localLinks: links };
}

async function verify() {
  const files = verifyFiles(audit);
  const state = readJson(join(audit, 'summary.json'));
  assert(state.blind, 'no signed Blind-1 observation in the report');
  const replay = await evidence(state.pins, state.blind.receiptSha, state.blind.freezeSha);
  assert.deepEqual(JSON.parse(JSON.stringify(replay.state)), state);
  console.log(JSON.stringify({ ...files, dev: state.dev.passed, blind: state.blind.pass,
    pairs: state.blind.pairs, complex: state.blind.complex, wrongLinks50: state.blind.wrongLinks50,
    negativeRecords: state.blind.negativeRecords, negativeItems: state.blind.negativeItems, inferenceRepeated: false }));
}

if (isEntry(import.meta.url)) {
  const [mode, receiptSha256, manifestSha256, ledgerSha256, blindReceipt, freezeSha] = process.argv.slice(2);
  if (mode === 'verify') await verify();
  else if (mode === 'publish') {
    assert([receiptSha256, manifestSha256, ledgerSha256].every(sha));
    await publish({ receiptSha256, manifestSha256, ledgerSha256 }, blindReceipt, freezeSha);
  } else throw new Error('Usage: audit.mjs verify | publish <Dev receipt SHA> <Dev manifest SHA> <Dev ledger SHA> [Blind receipt SHA and freeze SHA]');
}
