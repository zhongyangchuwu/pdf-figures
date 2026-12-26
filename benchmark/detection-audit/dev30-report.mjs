import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { digest, isEntry, pinnedJson } from '../detection-v3/custody.mjs';
import { displayBox } from '../detection-v3/visual.mjs';
import { pins, pixelBounds } from './dev30-evidence.mjs';
import { judgments, reviewedEvidenceSha256 } from './dev30-judgments.mjs';
import { json, out, scope, selection } from './dev30-sample.mjs';

const categories = {
  'caption-tail': '题注截尾（裁图和发出文字）',
  'body-edge-title': '母图上缘缺图内标题',
  'table-note': '表下说明未发出（单列）',
  miss: '主体与题注均完全漏检',
  'caption-text-only': '题注文字缺失（裁图保留）',
  'standalone-caption-miss': '独立跨页题注未发出（不计母图）',
  'body-edge': '主体其他边界裁掉实质内容',
  'parent-incomplete': '子块遗漏造成母图不完整',
  prose: '误收正文',
  neighbor: '误收相邻图表',
  'wrong-link': '主体和题注错配',
  'false-record': '误报或重复发出记录',
};
const property = {
  body: ['miss', 'body-edge-title', 'body-edge', 'parent-incomplete', 'prose', 'neighbor'],
  captionVisual: ['miss', 'caption-tail', 'prose', 'neighbor'],
  captionText: ['miss', 'caption-tail', 'caption-text-only', 'prose', 'neighbor'],
  link: ['miss', 'wrong-link'],
};
const pageTypes = {
  objects: '有图表', multicolumn: '双栏错排图表', prose: '纯正文（含公式页）', references: '参考文献',
  'front-matter': '题名/摘要/署名', 'caption-only': '仅题注、无本页图体',
};
const has = (obj, key) => Object.hasOwn(obj, key);
const pageAnchor = page => page.key;
const objectAnchor = (page, index) => `${page.key}-object-${index + 1}`;
const captionAnchor = (page, index) => `${page.key}-caption-${index + 1}`;
const ratio = (n, total) => `${n}/${total}`;

function bind(pages, ledger) {
  assert.deepEqual(Object.keys(ledger), pages.map(p => p.key));
  return pages.map(p => {
    const vote = ledger[p.key];
    assert(vote.note && has(pageTypes, p.type), p.key);
    const raw = new Map(p.records.map(r => [r.id, r]));
    assert.equal(raw.size, p.records.length, p.key);
    const claimed = new Set();
    function match(objects, entries, anchor, missTag) {
      assert.deepEqual(Object.keys(entries), objects.map(o => o.label), p.key);
      return objects.map((obj, i) => {
        const judgment = entries[obj.label];
        assert(judgment.note && Array.isArray(judgment.issues), p.key);
        assert.equal(new Set(judgment.issues).size, judgment.issues.length, p.key);
        assert(judgment.issues.every(code => has(categories, code) && code !== 'false-record'), p.key);
        assert.equal(judgment.issues.includes(missTag), judgment.id === null, p.key);
        assert(judgment.id !== null || judgment.issues.length === 1, p.key);
        let record = null;
        if (judgment.id !== null) {
          record = raw.get(judgment.id);
          assert(record && record.kind === obj.kind && !claimed.has(judgment.id), `invalid/reused CLI assignment ${p.key}/${judgment.id}`);
          assert(Boolean(record.body) === Boolean(obj.body), `incompatible linked record ${p.key}/${judgment.id}`);
          claimed.add(judgment.id);
        }
        return { ...obj, judgment, record, anchor: anchor(p, i) };
      });
    }
    const objects = match(p.objects, vote.objects, objectAnchor, 'miss');
    const captionOnly = match(p.captionOnly, vote.captionOnly, captionAnchor, 'standalone-caption-miss');
    const falseRecords = [];
    for (const [idText, note] of Object.entries(vote.falseRecords)) {
      const id = Number(idText);
      const r = raw.get(id);
      assert(r && note && !claimed.has(id), `invalid false-record assignment ${p.key}/${idText}`);
      falseRecords.push({ record: r, note, anchor: `${p.key}-false-${id}` });
      claimed.add(id);
    }
    assert.equal(claimed.size, p.records.length, `unreviewed CLI record ${p.key}`);
    return { ...p, reviewNote: vote.note, objects, captionOnly, falseRecords,
      problem: [...objects, ...captionOnly].some(o => o.judgment.issues.length) || falseRecords.length > 0 };
  });
}

function summarize(pages) {
  const targets = pages.flatMap(p => p.objects);
  const standalone = pages.flatMap(p => p.captionOnly);
  const tally = new Map(Object.entries(categories).map(([code, title]) => [code, { code, title, cases: [] }]));
  for (const p of pages) {
    for (const o of [...p.objects, ...p.captionOnly]) for (const code of o.judgment.issues) {
      tally.get(code).cases.push({ page: p.key, pageNumber: p.pageIndex + 1, label: o.label, anchor: o.anchor });
    }
    for (const o of p.falseRecords) tally.get('false-record').cases.push({ page: p.key, pageNumber: p.pageIndex + 1,
      label: `CLI #${o.record.id}`, anchor: o.anchor });
  }
  const issues = [...tally.values()].map(x => ({ ...x, events: x.cases.length, pages: new Set(x.cases.map(c => c.page)).size }))
    .sort((a, b) => b.events - a.events);
  const pass = (o, key) => property[key].every(code => !o.judgment.issues.includes(code));
  const completePair = o => Object.keys(property).every(key => pass(o, key));
  const negative = pages.filter(p => !p.objects.length && !p.captionOnly.length);
  return {
    pages: pages.length, papers: new Set(pages.map(p => p.paper)).size, pagesWithObjects: pages.filter(p => p.objects.length).length,
    layouts: Object.fromEntries(Object.keys(pageTypes).map(type => [type, pages.filter(p => p.type === type).length])),
    pureNegativePages: negative.length, pureNegativeEmpty: negative.filter(p => !p.records.length).length,
    targetObjects: targets.length, figures: targets.filter(o => o.kind === 'figure').length, tables: targets.filter(o => o.kind === 'table').length,
    records: pages.reduce((n, p) => n + p.records.length, 0), falseRecords: issues.find(g => g.code === 'false-record').events,
    detectedObjects: targets.filter(o => o.record).length,
    missedObjects: targets.filter(o => !o.record).length,
    bodyComplete: targets.filter(o => pass(o, 'body')).length,
    captionVisualComplete: targets.filter(o => pass(o, 'captionVisual')).length,
    captionTextComplete: targets.filter(o => pass(o, 'captionText')).length,
    completeSameRecord: targets.filter(completePair).length,
    completeIncludingNotes: targets.filter(o => completePair(o) && !o.judgment.issues.includes('table-note')).length,
    standaloneCaptionEndpoints: standalone.length, standaloneCaptionEmitted: standalone.filter(o => o.record).length,
    issuePages: pages.filter(p => p.problem).length,
    affectedObjects: targets.filter(o => o.judgment.issues.length).length,
    objectIssueEvents: targets.reduce((n, o) => n + o.judgment.issues.length, 0),
    objectsWithSubstantiveDefects: targets.filter(o => o.judgment.issues.some(code => code !== 'table-note')).length,
    substantiveDefectEvents: targets.reduce((n, o) => n + o.judgment.issues.filter(code => code !== 'table-note').length, 0),
    totalEventsIncludingStandaloneAndFalse: issues.reduce((n, g) => n + g.events, 0),
    issues,
  };
}

const h = value => String(value ?? '').replace(/[&<>"']/gu, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const img = (asset, title) => asset?.file ? `<figure><a href="${h(asset.file)}"><img loading="lazy" src="${h(asset.file)}" width="${asset.size[0]}" height="${asset.size[1]}" alt="${h(title)}"></a><figcaption>${h(title)}${asset.outside ? ' · 原框超出可见页' : ''}</figcaption></figure>` : `<p class="empty">${h(title)}：${asset ? '无可见裁片' : '无输出'}</p>`;
const parts = (images, label) => images?.length > 1 ? `<details><summary>${h(label)}分框（${images.length}）</summary>${images.map((a, i) => img(a, `${label}分框 ${i + 1}`)).join('')}</details>` : '';
const cases = rows => rows.map(c => `<a href="#${h(c.anchor)}">${h(c.page)} · ${h(c.label)}</a>`).join('；');

function objectCard(o, isStandalone = false) {
  const { record: r, judgment: j } = o;
  const body = isStandalone ? '' : `<div class="pair"><div>${img(o.body, '人工标注 · 原页主体')}</div><div>${img(r?.body?.image, 'v3 · 主体裁图')}${parts(r?.body?.parts, '主体')}</div></div>`;
  const caption = `<div class="pair"><div>${img(o.caption, '人工标注 · 原页题注')}</div><div>${img(r?.caption.image, 'v3 · 题注裁图')}${parts(r?.caption.parts.map(p => p.image), '题注')}</div></div>`;
  return `<section id="${h(o.anchor)}" class="${j.issues.length ? 'issue' : ''}"><h3>${h(o.label)} · ${r ? `CLI #${r.id}` : '无对应记录'}</h3><p>${h(o.note)}</p><p><strong>${h(j.issues.map(k => categories[k]).join('；') || '通过')}</strong>　${h(j.note)}</p>${body}${caption}${o.notes ? img(o.notes, '人工标注 · 原页表下说明（单列）') : ''}${r ? `<details${j.issues.includes('caption-text-only') ? ' open' : ''}><summary>CLI 原样题注文字 · 子框 ${r.subpanels}（不评分）</summary><pre>${h(r.caption.text)}</pre></details>` : ''}</section>`;
}

function htmlFor(pages, s, selectionMeta) {
  const groupRows = s.issues.filter(g => g.events > 0).map(g => `<tr><th scope="row">${h(g.title)}</th><td>${g.events}</td><td>${g.pages}</td><td>${cases(g.cases)}</td></tr>`).join('');
  const ordered = [...pages.filter(p => p.problem), ...pages.filter(p => !p.problem)];
  const cards = ordered.map(p => `<article id="${pageAnchor(p)}"><h2>${p.key} · 物理第 ${p.pageIndex + 1} 页 · ${h(pageTypes[p.type])}</h2><p>${h(p.note)} ${h(p.reviewNote)}</p><p><a href="${h(p.source.file)}">无框原页（PNG）</a> · ${p.objects.length} 个母图/表，${p.records.length} 条 CLI 记录</p><details><summary>内嵌整页原图</summary>${img(p.source, '无框原页')}</details>${p.objects.map(o => objectCard(o)).join('')}${p.captionOnly.map(o => objectCard(o, true)).join('')}${p.falseRecords.map(o => `<section id="${h(o.anchor)}" class="issue"><h3>误报 CLI #${o.record.id}</h3><p>${h(o.note)}</p>${img(o.record.body?.image, 'v3 · 主体')}${img(o.record.caption.image, 'v3 · 题注')}<pre>${h(o.record.caption.text)}</pre></section>`).join('')}</article>`).join('\n');
  return `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Dev30 · v3 源页优先目审</title>
<style>
:root{color:#172533;background:#f3f6f8;font:16px/1.55 system-ui}body{max-width:76rem;margin:auto;padding:1rem}a{color:#085a9d}h1,h2,h3{line-height:1.25}h2{font-size:1.24rem}h3{font-size:1.08rem}article,section,.box{background:white;border:1px solid #c8d2db;border-radius:.45rem;padding:.8rem;margin:1rem 0}section.issue{border-left:.35rem solid #bc4b28}.pair{display:grid;grid-template-columns:1fr 1fr;gap:1rem}.pair>*{min-width:0}figure{margin:.65rem 0}img{max-width:100%;height:auto;vertical-align:top;border:1px solid #dfe4e8}figcaption,.empty{color:#455966}details{margin:.6rem 0}summary{cursor:pointer}pre{white-space:pre-wrap;overflow-wrap:anywhere;background:#eff2f5;padding:.7rem}td,th{border-bottom:1px solid #d6dee4;text-align:left;vertical-align:top;padding:.45rem}table{border-collapse:collapse;width:100%}code{overflow-wrap:anywhere}nav a{display:inline-block;margin:.15rem .45rem .15rem 0}@media(max-width:47rem){.pair{grid-template-columns:1fr}}
</style><body><h1>Dev30：冻结正式 v3 输出 · 源页优先目审</h1>
<div class="box"><h2>问题一览</h2><p>在 ${s.pages} 张样本页上确认 ${s.targetObjects} 个母图/表（${s.figures} 图，${s.tables} 表），发现 ${s.affectedObjects} 个有问题的对象、${s.objectIssueEvents} 条对象事件；另有 ${s.standaloneCaptionEndpoints - s.standaloneCaptionEmitted} 条独立图注遗漏。相同对象可有多条事件。</p><table><thead><tr><th>问题</th><th>事件</th><th>页数</th><th>图证与页位</th></tr></thead><tbody>${groupRows}</tbody></table></div>
<div class="box"><h2>样本观察与口径</h2><p>母图/表检出 ${ratio(s.detectedObjects, s.targetObjects)}；实发误报 ${ratio(s.falseRecords, s.records)}；纯负页无输出 ${ratio(s.pureNegativeEmpty, s.pureNegativePages)}。主体实质完整 ${ratio(s.bodyComplete, s.targetObjects)}；题注裁图完整 ${ratio(s.captionVisualComplete, s.targetObjects)}、原样文字完整 ${ratio(s.captionTextComplete, s.targetObjects)}；同记录主体+题注裁图+文字完整 ${ratio(s.completeSameRecord, s.targetObjects)}（若也要求附属表下注，${ratio(s.completeIncludingNotes, s.targetObjects)}）。</p>
<p>在任何 v3 预测读入前，以固定种子 <code>${h(selectionMeta.seed)}</code> 对 322 张 Dev 未评分页无放回抽取 30 页，先逐页看无框 PDF 栅格并冻结对象清单，再对照同一正式运行的裁图、分框和 CLI 原样文字。样本覆盖 ${s.papers} 篇、${s.layouts.prose} 页纯正文、${s.layouts.references} 页参考文献、${s.layouts['front-matter']} 页前置文本、${s.layouts['caption-only']} 页仅题注，以及 ${s.pagesWithObjects} 张有图/表页（其中 ${s.layouts.multicolumn} 张双栏错排图表）；这些类别是抽后标注，不是分层配额。</p>
<p>母图/表按可见页面实体计；正文、行内引用、公式、标志不计。表格数据区完整与表下附注分开计；图内有意义的标题属于母图；位图子标签未分框不扣。正文混入、相邻图表混入和配错各未见。仅题注页单列，不计母图漏检或纯负页。无 IoU 自动判定。未见项目不证明发生率为零，不外推至这 30 页以外的文档、盲批或正式 33 张计分页；单次、单审阅，小样本且同一文档页互相关联。</p>
<p>图证来自冻结 Dev PDF 的 ${selectionMeta.dpi} DPI 可见页；v3 图证是按 CLI 框栅格化的裁图，不是 CLI 原生 PNG。原页证据框为人工定位，点击任何图可看原尺寸。</p>
<p><a href="audited-summary.json">机器可读审计汇总</a> · <a href="sample.json">冻结抽样</a> · <a href="truth-frozen.json">先验人工清单</a> · <a href="evidence.json">正式输出与裁图清单</a></p></div>
<nav aria-label="页面导航">${ordered.map(p => `<a href="#${p.key}">${p.problem ? '⚑ ' : ''}${p.key}</a>`).join('')}</nav>${cards}</body></html>\n`;
}

function smoke() {
  const p = { key: 'synthetic', pageIndex: 0, paper: 0, note: 'source', type: 'objects', records: [{ id: 7, kind: 'figure', body: {} }],
    objects: [{ kind: 'figure', label: 'a', body: {} }, { kind: 'table', label: 'b', body: {} }], captionOnly: [] };
  const v = { note: 'review', objects: { a: { id: 7, note: 'multi-defect', issues: ['body-edge-title', 'caption-tail'] },
    b: { id: null, note: 'no record', issues: ['miss'] } }, captionOnly: {}, falseRecords: {} };
  const s = summarize(bind([p], { synthetic: v }));
  assert.deepEqual([s.detectedObjects, s.affectedObjects, s.objectIssueEvents, s.completeSameRecord], [1, 2, 3, 0]);
  assert.throws(() => bind([{ ...p, records: [...p.records, { id: 8, kind: 'table', body: {} }] }], { synthetic: v }), /unreviewed CLI record/u);
  assert.throws(() => bind([{ ...p, objects: [...p.objects, { kind: 'figure', label: 'c', body: {} }] }],
    { synthetic: { ...v, objects: { ...v.objects, c: { id: 7, note: 'duplicate', issues: [] } } } }), /reused CLI assignment/u);
  const rotated = displayBox([12, 22, 17, 30], { crop: [10, 20, 40, 60], rotate: 90 });
  assert.deepEqual(pixelBounds(rotated, [40, 30], [1, 1]), { outside: false, pixels: [2, 2, 8, 5] });
  assert.deepEqual(pixelBounds([-2, 4, 20, 40], [40, 30], [1, 1]), { outside: true, pixels: [0, 4, 20, 26] });
  assert.equal(pixelBounds([-20, 4, -1, 20], [40, 30], [1, 1]).pixels, null);
  console.log('smoke: overlapping issue counts, unjudged/reused CLI ID rejection, rotated/clipped/empty crop coordinates passed');
}

if (isEntry(import.meta.url)) {
  const [mode, ...extra] = process.argv.slice(2);
  assert(['report', 'recompute', 'smoke'].includes(mode) && !extra.length, 'usage: node dev30-report.mjs report|recompute|smoke');
  if (mode === 'smoke') smoke();
  else {
    const sample = selection(scope());
    const sampleBytes = json(sample);
    assert.equal(readFileSync(join(out, 'sample.json'), 'utf8'), sampleBytes);
    const evidence = pinnedJson(join(out, 'evidence.json'), reviewedEvidenceSha256);
    for (const [name, expected] of Object.entries(pins)) assert.equal(evidence[name], expected, name);
    assert.equal(evidence.sampleSha256, digest(sampleBytes));
    pinnedJson(join(out, 'truth-frozen.json'), pins.truthSha256);
    assert.deepEqual(evidence.pages.map(({ key, paper, sha256, pageIndex, rank }) => ({ key, paper, sha256, pageIndex, rank })), sample.pages);
    const seenAssets = new Map();
    function verifyAssets(value) {
      if (!value || typeof value !== 'object') return;
      if (value.file) {
        assert(/^(?:source\/|assets\/paper-\d+-p\d+\/)[\w-]+\.png$/u.test(value.file), `invalid evidence path ${value.file}`);
        if (!seenAssets.has(value.file)) seenAssets.set(value.file, digest(readFileSync(join(out, value.file))));
        assert.equal(seenAssets.get(value.file), value.sha256, value.file);
      } else for (const child of Object.values(value)) verifyAssets(child);
    }
    verifyAssets(evidence.pages);
    const pages = bind(evidence.pages, judgments);
    const summary = summarize(pages);
    const outputs = {
      'audited-summary.json': json({ schema: 1, ...summary, seed: sample.seed, frame: sample.framePages, excluded: sample.excludedPages,
        method: sample.method, stratified: false, sampleSha256: evidence.sampleSha256, scope: 'Dev unscored pages only; descriptive sample, no extrapolation',
        substantiveDefectScope: 'body/caption/link, including full misses; excludes separate table notes, standalone captions, and false records',
        ...pins, reviewedEvidenceSha256, verifiedAssets: seenAssets.size }),
      'index.html': htmlFor(pages, summary, { ...sample, dpi: evidence.dpi }),
    };
    for (const [file, content] of Object.entries(outputs)) {
      const path = join(out, file);
      if (mode === 'report') writeFileSync(path, content);
      else assert.equal(readFileSync(path, 'utf8'), content, `recalculated ${file} differs`);
    }
    console.log(json({ mode, ...summary, issues: summary.issues.map(({ code, events, pages }) => ({ code, events, pages })), checkedAssets: seenAssets.size }));
  }
}
