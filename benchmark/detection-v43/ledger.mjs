export function table(headings, rows) {
  const tr = (values, tag) => `<tr>${values.map(v => `<${tag}>${v}</${tag}>`).join('')}</tr>`;
  return `<div class="scroll"><table><thead>${tr(headings, 'th')}</thead><tbody>${rows.map(row => tr(row, 'td')).join('')}</tbody></table></div>`;
}
const ms = n => n.toFixed(1);
export const seconds = n => (n / 1000).toFixed(2);
export const percent = ratio => `${(100 * ratio).toFixed(1)}%`;
const sum = list => list.reduce((a, b) => a + b, 0);
const stages = ['① 栅格化', '② 缩放 / NCHW', '③ ONNX 前向', '④ 提取 / 后处理'];
const breakdown = values => {
  const total = sum(values);
  return values.map(n => `${ms(n)} <small>${percent(n / total)}</small>`);
};
const modes = { isolated: 'v4.2 · 1T', fast: 'v4.3 · 2T', baseline: 'v4.2 · 非隔离 1T', fallback: 'v4.3 · 非隔离回退 1T' };
const runs = d => [d.before, d.fast, d.baseline, d.fallback];
const pageLabel = d => `${d.key} · ${d.pages}p`;
const pageLedger = d => runs(d).map(run => `<details>
  <summary>${pageLabel(d)} · ${modes[run.id]} · 逐页毫秒及占比</summary>
  ${table(['页码', ...stages, '合计 ms', '已过 s', '本页条目', '堆 MiB'], run.pages.map(p => [p.page, ...breakdown(p.ms), ms(sum(p.ms)), seconds(p.end), p.items, ms(p.heap / 1048576)]))}
  <small>本次完整索引 SHA-256　<code>${run.indexSha256}</code></small></details>`).join('');

function runtimeRows(d) {
  const reference = d.reference;
  const rows = [[pageLabel(d), 'Zotero Figure 1.0.9 · 参考', '—', seconds(reference.firstItemMs), seconds(reference.elapsedMs), '—', '—', reference.peakMiB]];
  for (const r of runs(d)) rows.push([pageLabel(d), modes[r.id], seconds(r.firstPageMs), `${seconds(r.firstItemMs)} · p.${r.firstItemPage}`,
    seconds(r.elapsedMs), ms(r.peakMiB), ms(r.peakRendererMiB), ms(r.peakTreeMiB)]);
  return rows;
}

export function ledger({ docs, probes, interrupt }) {
  const tests = { single: '1T SIMD', double: '2T 原装加载器', pattern: '2T 启用内存模式', packing: '2T 禁用权重预打包', compact: '2T 限制预留', serial: '生产包 · 显式 1T' };
  const delta = (n, base) => (n - base > 0 ? '+' : '') + (n - base).toFixed(4);
  return `<section id="speed"><div class="label">03 / PERFORMANCE</div><h2>冷索引 · 首条、整篇与内存</h2>
    <p>同机、同一 Chromium 版本、每篇新进程。隔离环境下，${docs.map(d => `${d.key} 整篇缩短 <strong>${percent(d.saved)}</strong>，前向缩短 ${percent(d.forwardSaved)}`).join('；')}。每个条件各测一次；非隔离组单列，不作双线程承诺。</p>
    ${table(['论文', '环境', '首个回调 s', '首条非空 s', '整篇 s', 'WASM MiB', '渲染进程 MiB', 'RSS 峰值 MiB'], docs.flatMap(runtimeRows))}
    <p>计时自 <code>indexPdf</code> 调用至索引返回，输入 PDF 已在内存。首条以首次非空回调计，可能早于首张图表。Chromium RSS 为 100 ms 采样的浏览器进程树之和，共享页可能重复；另列最大单个渲染进程。WASM 数字来自实例线性内存字节数，不是 RSS。</p>
    <p>参考行是 Zotero 宿主原记录，峰值为主进程，首条即完成；与 Chromium 不是同一量测口径。Track E 宿主历史记录为 ${docs.map(d => `${d.key} ${seconds(d.trackE.elapsedMs)} s / ${ms(d.trackE.peakMiB)} MiB`).join('、')}，未用作 v4.2 或 v4.3 的复测值。</p>
    <h3>四阶段 · 毫秒及页内占比</h3>
    ${table(['论文', '设置', ...stages, '页外 ms'], docs.flatMap(d => runs(d).map(r => [d.key, modes[r.id], ...breakdown(r.stageMs), ms(r.outsideMs)])))}
    <p>① 从视口计算至读取 RGBA；② 双三次缩放和 RGB→NCHW；③ 仅 <code>session.run</code>；④ 每页其余工作，包括取页、文本与矢量提取、线程传输、解码和组装。四项之和为分母。初始化、页间调度、跨页合并及收尾单列。计时钩子只在剖析服务器中注入；完整索引另用原包验收。</p>
    ${docs.map(pageLedger).join('')}
    <h3>SIMD 与双线程取舍 · paper-06 前三页</h3>
    ${table(['方案', '实际 pthread', '前向 ms', '堆峰值 MiB', '相对 1T MiB', '树 RSS MiB'], probes.map(p => [tests[p.id], p.pthreads, ms(p.stageMs[2]), p.peakMiB.toFixed(4), delta(p.peakMiB, probes[0].peakMiB), ms(p.peakTreeMiB)]))}
    <p>原始双线程越过预算。生产包保留同一 SIMD WASM 和 Q8 权重，用加载器将内存增长预留和线性内存上限同时约束到 2,141 页（140,312,576 字节，133.8125 MiB）。一次只开一个会话、每页一次前向。首轮前向开始后立即取消，${interrupt.cancelMs.toFixed(2)} ms 返回，没有回调或残留索引。</p>
    <p><code>concurrency: 1 | 2</code> 默认 1，2 需要跨源隔离和共享内存；<code>warmUp: true</code> 默认并行打开文档和模型，不空跑。非隔离组请求 2、关闭预热，实际 1。阅读器自行创建会话时沿用其线程设置，替换 ZIP 不会自动开启双线程。</p></section>`;
}
