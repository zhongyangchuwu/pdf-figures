import assert from 'node:assert/strict';
import { join } from 'node:path';
import { escape, html, img, link, scoreTable } from '../detection-audit/blind-evidence.mjs';
import { readJson } from '../detection-v3/custody.mjs';

const MiB = n => `${(n / 2 ** 20).toFixed(1)} MiB`;
const KiB = n => `${(n / 1024).toFixed(1)} KiB`;
const percent = n => n === null ? '—' : `${(n * 100).toFixed(1)}%`;
const quantiles = x => `${x.p50.toFixed(2)} / ${x.p95.toFixed(2)}`;
const status = ok => ok ? '通过' : '未通过';
const picture = (image, alt) => image?.file ? img(`dev/${image.file}`, alt) : '';
const table = (head, rows) => `<div class="scroll"><table><thead><tr>${head.map(s => `<th>${escape(s)}</th>`).join('')}</tr></thead><tbody>${rows.map(row => `<tr>${row.map(s => `<td>${escape(s)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;

function devTile(title, page, lane, vote) {
  const record = page.lanes[lane].find(r => r.id === vote.recordId);
  assert(record || vote.recordId === null);
  return `<section><h4>${title} · ${escape(vote.issues.join(' / ') || '完整')}</h4><p>${escape(vote.note)}</p>${record ? `
    ${picture(record.body?.image, '主体')}${picture(record.caption.image, '题注')}
    ${record.footnotes.map(n => picture(n.image, '独立附注')).join('')}
    <details><summary>实发文字</summary><pre>${escape([record.caption, ...record.footnotes].map(n => n.text).join('\n'))}</pre></details>` : '<b>未检出</b>'}</section>`;
}

function devGallery(folder) {
  const { dev30 } = readJson(join(folder, 'dev/manifest.json'));
  const ledger = readJson(join(folder, 'dev/ledger.json')).dev30;
  const votes = readJson(join(folder, 'peer30/review.json')).pages;
  const plugin = new Map(readJson(join(folder, 'peer30/evidence.json')).map(p => [p.key, p]));
  const examples = dev30.flatMap(page => page.sourceObjects.map(source => {
    const { key } = page;
    const { oldV3, v4 } = ledger[key];
    const old = oldV3.objects.find(o => o.label === source.label);
    const current = v4.objects.find(o => o.label === source.label);
    const vote = votes[key][source.label];
    const raw = page.plugin.records.find(o => o.id === vote.id);
    const peer = plugin.get(key).records.find(o => o.id === vote.id);
    assert(vote.id === null || raw && peer);
    const caption = peer ? img(`peer30/${peer.file}`, '插件同记录题注回裁') : '';
    const heading = `${escape(source.label)} · ${link(`dev/index.html#${key}`, key)}`;
    const content = `<div class="grid"><section><h4>Zotero Figure 1.0.9 · ${status(vote.pass)}</h4><p>${escape(vote.note)}</p>
      ${picture(raw?.png, '插件原生 PNG')}${caption}${peer ? `<details><summary>插件文字</summary><pre>${escape(peer.text)}</pre></details>` : '<b>未检出</b>'}</section>
      ${devTile('v3 · Python', page, 'v3', old)}${devTile('v4 · TS', page, 'v4', current)}</div>`;
    return { heading, content, issues: old.issues, priority: Number(current.issues.length > 0) * 10 + old.issues.length };
  }));
  assert.equal(examples.length, 16);
  examples.sort((a, b) => b.priority - a.priority);
  return examples.map(({ heading, content, issues }, i) => `<details class="case"${i ? '' : ' open'}><summary>${heading} · v3：${escape(issues.join(' / ') || '完整')}</summary>${content}</details>`).join('');
}

function devSection(folder, { dev, peer30 }) {
  const { oldV3, v4 } = dev.dev30;
  const geom = dev.dev47.geometry;
  const rows = [['Zotero Figure 1.0.9', `${peer30.substantivePairs}/16`, peer30.misses, '见逐例', '见逐例', '见逐例', `${peer30.negativeEmissions}/17`],
    ...[oldV3, v4].map((lane, i) => [i ? 'v4 · TS' : 'v3 · Python', `${lane.substantivePairs}/16`, lane.missedTables.length,
      lane.captionTail, lane.topTitleTruncation, `${lane.tableNotes.detectedComplete}/${lane.tableNotes.expected}`, `${lane.negativeEmissions}/17`])];
  return `<h2 id="dev30">Dev30 · 16 个图表实裁</h2>
    ${table(['方法', '同链实质合格', '漏检', '题注截尾', '上沿裁标题', '附注完整', '空页误报'], rows)}
    <p>本页主体与题注须在同一条输出里完整可读。表下注释单列；此集不以手工裁窗替代 IoU 真值。插件有 ${peer30.filteredNegatives} 张负页被过滤。另有一条独立说明，不在 16 个目标中，v4 命中 ${v4.standalone.emitted}/${v4.standalone.expected}。</p>
    <p>${link('dev/index.html', '查看原页、全部端点、模型候选和判定')} · ${link('peer30/review.json', '插件独立复核记录')}</p>${devGallery(folder)}
    <h2 id="dev47">Dev47 · 17 篇 / 47 个目标</h2><p>v4 旧 Native 九条实裁 ${dev.dev47.oldNineRealCropRetained}/9；负页兼容记录 ${dev.dev47.negativeEmissions}/3，索引条目 ${dev.dev47.negativeIndexEmissions}/3。${link('dev/ledger.json', '逐页实裁签审')}</p>
    <div class="scroll">${scoreTable({ plugin: geom.zoteroFigureFirst, v3: geom.oldV3, v4: geom.v4 })}</div>`;
}

function mentionSection({ mentions }) {
  const m = mentions.overall;
  const examples = mentions.pages.flatMap(p => {
    const hit = p.predictions.find(x => x.status === 'true-positive');
    return hit ? [`<article><b>${link(`mentions/index.html#${hit.id}`, hit.matchText)} → ${escape(hit.itemId)}</b> · ${escape(p.key)}<p>${escape(hit.contextSentence)}</p></article>`] : [];
  });
  return `<h2 id="mentions">正文引用 · ${mentions.samplePapers} 篇 / ${mentions.samplePages} 页</h2>
    <p>按引用位置与目标一一计数。精确率 ${m.truePositives}/${m.predictedLinks}（${percent(m.precision)}），召回 ${m.truePositives}/${m.goldLinks}（${percent(m.recall)}）；${m.goldWithNoDetectedTarget} 条目标未入索引。负例误链 ${m.negativeControlFalsePositives}/${m.negativeControls}。可见句完全一致 ${m.positiveMatchesWithExactVisibleSentence}/${m.truePositives}。</p>
    <p>${link('mentions/index.html', '原页叠框、人工标注、全部预测与漏项')} · ${link('mentions/truth.json', '事先登记的真值')}</p><div class="grid">${examples.join('')}</div>`;
}

function runtimeSection({ performance: perf, alignment }) {
  const { v3, v4, dependencies: deps } = perf;
  const { wasm, strategy, syntheticMaxError } = alignment;
  const pairs = wasm.sameTensor;
  const rows = [['v3 Python · 冷启动', quantiles(v3.coldSeconds), 's', MiB(v3.peakRssKiB * 1024)],
    ['v4 TS · 冷启动', quantiles(v4.coldSeconds), 's', MiB(v4.coldPeakRssKiB * 1024)],
    ['v4 TS · 热模型全文', quantiles(v4.warmSeconds), 's', MiB(v4.warmPeakRssKiB * 1024)],
    ['v4 TS · 哈希缓存命中', quantiles(v4.reopenMs), 'ms', '同进程'],
    ['v4 · 单篇缓存', `${KiB(v4.cacheBytes.p50)} / ${KiB(v4.cacheBytes.p95)}`, 'JSON', '不存 PNG']];
  return `<h2 id="runtime">渲染对齐与运行成本</h2>
    <p>4 张公开页，同像素输入的 4 × 1,228,800 个 float32 全部一致。直接拉方匹配 ${alignment.alternatives.directSquare.hits}/22，等比渲染后双三次重采样匹配 ${strategy.hits}/22，另有 ${strategy.added} 个新增候选。四向旋转与非零裁框的最大回投误差 ${syntheticMaxError.toFixed(3)}。${link('parity.json', '逐页对齐')}</p>
    <p>Chromium · 单线程 WASM：${wasm.pages} 页 ${wasm.seconds.toFixed(2)} s，${wasm.items} 个条目，${wasm.mentions} 条引用。同输入 CPU / WASM 匹配 ${pairs.matching.length}/${pairs.cpu}，最小 IoU ${Math.min(...pairs.matching.map(p => p.iou)).toFixed(4)}。${link('wasm.json', '浏览器实测')}</p>
    ${table(['17 篇 / 355 页', 'P50 / P95', '单位', '峰值 RSS'], rows)}
    <p>冷启动含独立 CLI 启动与证据写入。热模型每篇重跑全部物理页；重开含读取文件、SHA-256 与缓存验证。v3 为进程组 500 ms 采样，v4 为 OS 进程高水位。</p>
    <p>安装全部生产包 ${MiB(deps.allProduction)}；PDF.js 与 Canvas ${MiB(deps.pdfjsCanvas)}，平台裁剪后的 Node ORT ${MiB(deps.nodePlatform)}，浏览器 WASM 三文件 ${MiB(deps.wasmAssets)}。原 Python 包 ${MiB(deps.pythonDistributions)} + Poppler 可执行文件 ${MiB(deps.popplerExecutables)}。模型另计 ${MiB(deps.model)}，不含解释器或系统动态库。${link('performance.json', '逐篇耗时、缓存及依赖字节')}</p>`;
}

export function dashboard(folder, state, gallery) {
  const { dev, blind } = state;
  const blindStatus = blind ? status(blind.pass) : '尚未观测';
  const blindSection = blind ? `<h2 id="blind">Blind-1 · ${blind.papers} 篇 / ${blind.targets} 个目标</h2>
    <p>同链 @.50 / .75：${blind.pairs.join(' / ')}；复杂表：${blind.complex.join(' / ')}；几何错链 @.50：${blind.wrongLinks50}；21 张空负页兼容记录 ${blind.negativeRecords}、索引条目 ${blind.negativeItems}。</p>
    <div class="scroll">${scoreTable(blind.geos)}</div>${gallery}` : '<h2 id="blind">Blind-1 · 未运行</h2>';
  return html('Detection Engine v4 · 实裁与语义索引', `<style>
    body{max-width:86rem}header{border-bottom:2px solid #7187a2}nav{display:flex;flex-wrap:wrap;gap:1em;padding-bottom:1em}h1{margin-bottom:.3rem}h2{margin-top:2rem}h4{margin:0}summary{padding-block:.6rem}a{color:light-dark(#145698,#9bc8ff)}.case{border-top:1px solid #8886}.case[open]>summary{font-weight:600}.grid{grid-template-columns:repeat(auto-fit,minmax(min(23rem,100%),1fr));gap:1rem}.grid section{min-width:0}.grid img{max-height:48vh}.scroll{overflow:auto}th,td{text-align:left;font-variant-numeric:tabular-nums}th{background:#7892ae24}td:first-child,th{white-space:nowrap}li{margin:.4rem 0}
    </style><header><h1>Detection Engine v4</h1><p>纯 TS / ONNX · 公开门槛${status(dev.passed)} · Blind-1 ${blindStatus}</p>
    <nav>${link('#dev30', 'Dev30 前后实裁')}${link('#dev47', 'Dev47')}${link('#blind', 'Blind-1 对照')}${link('#mentions', '正文引用')}${link('#runtime', '对齐和性能')}${link('summary.json', '指标及签名')}</nav></header>
    ${devSection(folder, state)}${blindSection}${mentionSection(state)}${runtimeSection(state)}`);
}
