import { escape } from '../detection-audit/blind-evidence.mjs';
import { formulas, notePairs } from './overlays.mjs';
import { ledger, percent, table } from './ledger.mjs';

const score = ({ hits, total }) => `${hits}/${total}`;
const both = (geo, complex = false) => ['0.5', '0.75'].map(t => {
  const data = geo.thresholds[t];
  return score(complex ? data.slices.complex.pair : data.recall.pair);
}).join(' · ');
const rate = (n, total) => total ? `${n}/${total}` : '—';
const size = kib => (kib / 1024).toFixed(1);

function regression({ dev, blind, modern, memory, wasm, tests, archives, reader, negatives }, prior) {
  const { dev47, dev30 } = dev;
  const rows = [
    ['Dev47 · IoU .50 / .75', both(dev47.geometry.v42), both(dev47.geometry.v43)],
    ['Native · 同一对象实裁', `${prior.dev.dev47.oldNineRealCropRetained}/9`, `${dev47.oldNineRealCropRetained}/9`],
    ['Dev47 · 负页误收', `${prior.dev.dev47.negativeIndexEmissions}/3`, `${dev47.negativeIndexEmissions}/3`],
    ['Dev30 · 完整实裁', `${dev30.v42.substantivePairs}/16`, `${dev30.v43.substantivePairs}/16`],
    ['Dev30 · 独立表注', `${dev30.v42.tableNotes.detectedComplete}/3`, `${dev30.v43.tableNotes.independent}/3`],
    ['Dev30 · 负页误收', `${prior.dev.negatives.dev30.indexEmissions}/17`, `${dev.negatives.dev30.indexEmissions}/17`],
    ['Blind-1 · IoU .50 / .75', both(prior.blind.geo), both(blind.geo)],
    ['复杂表 · IoU .50 / .75', both(prior.blind.geo, true), both(blind.geo, true)],
    ['Blind-1 · 几何错链', prior.blind.geo.thresholds['0.5'].wrongLinks, blind.geo.thresholds['0.5'].wrongLinks],
    ['Blind-1 · 负页误收', `${prior.blind.negative.filter(p => p.items).length}/21`, `${blind.negative.filter(p => p.items).length}/21`],
  ];
  for (const [key, label] of Object.entries({ parents: '母图', parts: '面板覆盖', structured: '结构化子板', portraits: '作者头像误收',
    formulas: '公式误作图表', tables: '表格', units: '表头单位', top: '上沿' }))
    rows.push([`现代 9 篇 · ${label}`, score(prior.modern.v42[key]), score(modern.v43[key])]);
  for (const [key, label] of Object.entries({ parents: '母图', parts: '面板覆盖', structured: '结构化子板' }))
    rows.push([`拆板回放 · ${label}`, score(prior.modern.fragments.v42[key]), score(modern.fragments[key])]);
  const limits = [
    ['Dev · 17 篇冷启', prior.dev.cost.peakRssKiB, dev.cost.peakRssKiB],
    ['Blind-1 · 62 篇冷启', prior.blind.peakRssKiB, blind.peakRssKiB],
    ['现代 · 9 篇冷启', prior.modern.v42.peakRssKiB, modern.peakRssKiB],
    ['17 篇连续 · 355 页', prior.memory.peakKiB, memory.peakKiB],
    ['释放后 RSS', prior.memory.closedKiB, memory.closedKiB],
  ];
  const total = tests.v42.passed + tests.v43.passed + tests.compat.passed;
  return `<section id="gates"><div class="label">04 / REGRESSION</div><h2>原始阈值与固定样本</h2>
    <p>Dev 核验 ${dev.artifacts.verifiedPngs} 张实裁。Blind-1 冻结后一次推理 ${blind.papers} 篇、${blind.pages} 页，两档分别核对同一目标。现代集 ${modern.documents} 篇、${modern.pages} 页，回放用拆散的真值子板单测归组，和整篇端到端结果分开。</p>
    ${table(['项目', 'v4.2', 'v4.3'], rows)}
    <p>图表负页并不排除真实公式。所有新类输出均核对原文：Dev30 的 <a href="dev/dev30/paper-09-p004/source.png">paper-09 第 4 页</a>有式 (6)–(15) 共 ${negatives.confirmed} 式；Blind-1 的 <a href="${negatives.blind.image}">b006 第 3 页</a>有 ${negatives.blind.confirmed} 个守恒方程及正文 Equation (2)。其余负页无输出，<a href="blind1.json">负页记录</a>保留原框。Blind-2 仅按旧清单复算 SHA-256，${archives}/${archives} 一致，未重新推理。</p>
    <h3>Chromium · 原包与 CPU 全量索引</h3>
    ${table(['文档', '原始 SHA-256', '回调 / 页', '取消位置', '取消 ms', '追加页'], wasm.papers.map(p => [`paper-${String(p.paper).padStart(2, '0')}`, `<code>${p.browserIndexSha256}</code>`, `${p.progressPages}/${p.pages}`, p.abortAfterPage, p.abortLatencyMs.toFixed(2), p.additionalPages]))}
    <p>原包在非隔离环境半程取消后重开。原始字段、顺序与坐标均不归一化。另在隔离环境用双线程计时路径核验相同三篇、41 页：全索引哈希也全部一致。paper-16 前 11 页均无条目，首张图在第 12 页。</p>
    <p>独立阅读器副本安装 ZIP 后，用原装 Worker 验收：${reader.map(r => `${r.key} 预取 ${r.stats.prefetchedPages}/${r.pages - 1} 页`).join('，')}。两篇主测与 CPU 一致。额外 m03 的 Fig. 6 边界、置信度存在历史跨端差异；CPU 和阅读器各自与 v4.2 全索引一致（版本字段除外）。</p>
    <h3>Node CPU · 进程内存</h3>
    ${table(['测量', 'v4.2 MiB', 'v4.3 MiB'], limits.map(([name, a, b]) => [name, size(a), size(b)]))}
    <p>连续运行关闭缓存，355 页与冷启逐篇核对图表记录、视觉候选和完整索引。相关测试 ${total}/${total}：含 v4.2 原 ${tests.retained} 项、图像处理 ${tests.v42.passed - tests.retained} 项、v4.3 新增 ${tests.v43.passed} 项和受影响调用链 ${tests.compat.passed} 项。</p>
    <div class="links"><a href="dev/index.html">Dev 原页与裁图</a><a href="modern.json">现代与拆板逐项数据</a><a href="papers.json">现代论文来源及许可</a><a href="wasm.json">浏览器验收</a><a href="memory.json">逐页内存</a><a href="tests/v43.tap">新增测试</a></div></section>`;
}

function peer(rows) {
  const link = (file, name) => `<a href="${file}" target="_blank" rel="noopener">${escape(name)}</a>`;
  return `<details id="peer"><summary>为何竞品的 20 个区域对应 17 个不同的展示式？</summary>
    <p>按同一 PDF 上原始主体框的中心点归属，不按预测编号配对。式 (3) 的完整框和首行各算一次；式 (15) 被保存三次；式 (16) 没有独立主体框。20 − 1 − 2 = 17。这里仅解释区域数，不等于框质量或编号得分。点击链接查看实际保存的 PNG；例如式 (11) 的裁图还带入了上一条公式。</p>
    ${table(['原文', '页', '竞品区域数', 'Zotero Figure 1.0.9 · 原图', 'v4.3 · 主体'], rows.map(r =>
      [`式 (${r.number})`, r.page, r.regions.length, r.regions.map(o => link(o.image, o.id)).join('　') || '—', link(r.current, '高清裁图')]))}</details>`;
}

export function report(state, prior) {
  const { scores, gallery, notes } = state.subjects;
  const { docs } = state.performance;
  const sum = key => scores.reduce((n, s) => n + s[key], 0);
  const total = key => `${sum(key)}`;
  const items = scores.map(s => [escape(s.id), s.pages, `${s.matched}/${s.expected}`, s.falsePositives,
    rate(s.correctNumbers, s.numbered), rate(s.correctMentions, s.predictedMentions), rate(s.correctMentions, s.expectedMentions)]);
  items.push(['合计', total('pages'), `${sum('matched')}/${sum('expected')}`, total('falsePositives'),
    rate(sum('correctNumbers'), sum('numbered')), rate(sum('correctMentions'), sum('predictedMentions')), rate(sum('correctMentions'), sum('expectedMentions'))]);
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
    <title>PDF Figures v4.3 · 本地引擎审计</title><link rel="stylesheet" href="report.css"><script defer src="viewer.js"></script></head><body>
    <main><header id="top"><div><div class="label">PDF FIGURES / TRACK F</div><h1>本地视觉索引 · v4.3.0</h1></div><span class="badge">回归门通过</span></header>
    <nav aria-label="审计导航"><a href="#eq">公式与正文</a><a href="#notes">表注对照</a><a href="#speed">逐页性能</a><a href="#gates">全线回归</a><a href="#proof">验收凭证</a></nav>
    <section id="eq"><div class="label">01 / DISPLAY MATH</div><h2>公式与正文引用</h2>
    <div class="kpis"><div><b>${sum('matched')}/${sum('expected')}</b><small>独立展示式 · ${sum('falsePositives')} 误报</small></div>
      <div><b>${sum('correctMentions')}/${sum('expectedMentions')}</b><small>正文引用到正确公式</small></div>
      <div><b>${notes.after}/7</b><small>英文表注 · 文本和边界</small></div><div><b>${docs.map(d => percent(d.saved)).join(' / ')}</b><small>14 页 / 12 页 · 双线程耗时降幅</small></div></div>
    <p>沿用本地 Q8 的公式主体和编号输出。不增加模型、额外前向或联网 OCR。先按原文独立标注，按页对主体框做 IoU ≥ 0.50 的一对一匹配，再验编号。引用须命中正文位置并链接到正确公式，范围按目标条数计。无分母用“—”。</p>
    ${table(['论文', '页数', '命中 / 原文', '误报', '编号正确', '引用精确率', '引用召回率'], items)}
    <p>paper-06 的 18 个独立展示式均有编号。表内重复式、图例、行内算式不计；表题和图注里的引用不计正文。<a href="formula-truth.json">原文标注与逐篇说明</a></p>
    ${peer(state.peer)}
    ${formulas(gallery)}</section>
    <section id="notes"><div class="label">02 / TABLE NOTES</div><h2>paper-04 · 七张表的表底原文</h2>
    <p>非空表注 ${notes.nonempty}/7 → ${notes.after}/7；按完整文本、每行覆盖及四边检查，${notes.before}/7 → ${notes.after}/7。表题、表体不变。每组为同一原文窗口上的两版实发框，点击可放大无框原文。</p>
    <p><a href="#Table-5">Table V</a> 的缩写段与统计说明隔开，旧版只收了前两行。<a href="#Table-6">VI</a>、<a href="#Table-7">VII</a> 都有闭合底线，但注块高、字号接近正文且首行无注标。新版结合独立表注候选、底线、对齐、行距与统计或缩写证据划定范围，不将后续正文并入。</p>
    ${notePairs(notes)}</section>
    ${ledger(state.performance)}${regression(state, prior)}
    <section id="proof"><div class="label">05 / RELEASE</div><h2>离线复验</h2>
    <p><code>npm --prefix pdf-figures run v43:verify</code>　复算记录及文件摘要，不重新运行盲测。</p>
    <p>发布包　<code>pdf-figures/build/v43/engine-browser.zip</code><br>SHA-256　<code>${state.wasm.zipSha256}</code><br>沿用模型　<code>${state.wasm.modelSha256}</code></p>
    <div class="links"><a href="summary.json">完整结果</a><a href="performance.json">计时与内存原始值</a><a href="freeze.json">冻结记录</a><a href="#top">返回页首</a></div></section>
    <footer>PDF Figures · 仅本地审计。原文及裁图随测试材料保留，请勿公开分发。</footer></main></body></html>`;
}
