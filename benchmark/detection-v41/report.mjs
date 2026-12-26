import { escape as h, link } from '../detection-audit/blind-evidence.mjs';

const css = `:root{color-scheme:light dark;--fg:#152d38;--sub:#486371;--bg:#f4f7f6;--paper:white;--line:#d3e0df;--accent:#00695e;--soft:#e2f4f0;--bad:#a94022}
@media(prefers-color-scheme:dark){:root{--fg:#ebf4f3;--sub:#a9c1c6;--bg:#11191c;--paper:#1b262a;--line:#344649;--accent:#84e1d0;--soft:#163c39;--bad:#ffae91}}
*{box-sizing:border-box}body{background:var(--bg);color:var(--fg);font:16px/1.57 system-ui,sans-serif;margin:0;font-variant-numeric:tabular-nums}main{width:min(1240px,96%);margin:0 auto;padding:26px 1.5% 60px}h1,h2,h3,p{margin:0 0 12px}h1{font-size:clamp(26px,3vw,42px);letter-spacing:-.035em;line-height:1.2}h2{font-size:23px}h3{font-size:17px}header,section,article{padding:clamp(14px,2vw,26px);background:var(--paper);border:1px solid var(--line);border-radius:10px;margin:16px 0}header{border-left:5px solid var(--accent)}.bad{color:var(--bad)}.good,.kicker{color:var(--accent)}.kicker{font:600 13px/1.6 ui-monospace,monospace;letter-spacing:.12em}small,figcaption,.note{font-size:14px;color:var(--sub)}b,strong,th{font-weight:640}a{color:var(--accent);text-underline-offset:3px}nav{display:flex;gap:8px 21px;flex-wrap:wrap;margin:10px 0 18px;font-weight:550}nav a{text-decoration:none}nav a:hover{text-decoration:underline}.scroll{overflow:auto;margin:12px 0}table{border-collapse:collapse;width:100%;white-space:nowrap;font-size:15px;text-align:right}th,td{border-bottom:1px solid var(--line);padding:8px 13px}th{color:var(--sub);background:var(--bg)}td:first-child,th:first-child{text-align:left}.scores td:last-child,.scores th:last-child{background:var(--soft);font-weight:650}tr:hover td{background:var(--bg)}details{border-top:1px solid var(--line);padding:11px 0}summary{cursor:pointer;font-weight:600}pre,code{font-size:13px;white-space:pre-wrap;overflow-wrap:anywhere}figure{margin:0;min-width:0}figcaption{margin:0 0 5px;font-weight:600}.three{display:grid;gap:14px;grid-template-columns:repeat(3,minmax(0,1fr));align-items:start}.page,.crop{display:block;position:relative;max-width:100%;background:#fff}.page{overflow:hidden}.page img{display:block;width:100%}.crop{max-height:280px;object-fit:contain;border:1px solid var(--line);margin-bottom:6px}.box{display:block;position:absolute;outline:2px solid var(--mark);background:color-mix(in srgb,var(--mark) 6%,transparent)}.box b{position:absolute;color:#fff;top:0;right:0;padding:0 2px;background:var(--mark);font:11px/1.25 monospace}.body{--mark:#007b78}.caption{--mark:#c04a00}.progress{display:flex;gap:4px;margin:8px 0;flex-wrap:wrap}.progress span{display:grid;place-items:center;min-width:34px;min-height:28px;font-size:13px;border-radius:4px;background:var(--bg);color:var(--sub)}.progress span.emitted{background:var(--soft);color:var(--accent);font-weight:700}.progress span.stop{border-right:3px solid var(--bad)}.evidence{overflow-wrap:anywhere}footer{color:var(--sub);font-size:14px}section:target,article:target{border-color:var(--accent)}@media(max-width:720px){.three{grid-template-columns:1fr}td,th{padding:6px 9px}body{font-size:15px}.page{max-width:420px}main{padding-top:12px}}`;

export const documentHtml = (title, content) => `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${h(title)}</title><style>${css}</style></head><body><main>${content}</main></body></html>`;
export const table = (cols, rows, style = '') => `<div class="scroll ${style}"><table><thead><tr>${cols.map(c => `<th scope="col">${c}</th>`).join('')}</tr></thead><tbody>${rows.map(row => `<tr>${row.map(c => `<td>${c}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
const arms = ['Zotero Figure 1.0.9','v3 Python','v4 TS','v4.1 TS'];
const scores = rows => table(['指标 · .50 / .75', ...arms], rows, 'scores');
const both = (arm, measure) => ['0.5','0.75'].map(k => measure(arm.thresholds[k])).join(' / ');
const mib = kib => (kib / 1024).toFixed(1);
const lower = (old, next) => `${((1 - next / old) * 100).toFixed(1)}%`;
const fmt = x => x.toFixed(1);
const badge = ok => ok ? '<strong class="good">通过</strong>' : '<strong class="bad">未通过</strong>';

function metrics(set, list, extra = []) {
  const row = (name, fn) => [`${set} · ${name}`, ...list.map(arm => both(arm, fn))];
  return [row(`主体 / ${list[0].thresholds['0.5'].recall.body.total}`, t => t.recall.body.hits),
    row('题注', t => t.recall.caption.hits), row('严格同链', t => t.recall.pair.hits),
    row(`复杂表同链 / ${list[0].thresholds['0.5'].slices.complex.pair.total}`, t => t.slices.complex.pair.hits),
    row('几何错链', t => t.wrongLinks), ...extra];
}

function comparison({ dev, peer30, peerNine, blind }) {
  const d = dev.dev47.geometry;
  const rows = metrics('Dev47', [d.zoteroFigureFirst, d.oldV3, d.v4, d.v41], [
    ['Dev47 · 旧九同链 .50', peerNine, 9, 9, dev.dev47.oldNineRealCropRetained],
    ['Dev47 · 负页误报 / 3', ...[d.zoteroFigureFirst,d.oldV3,d.v4,d.v41].map(g => g.negative.pages - g.negative.trueEmpty)],
  ]);
  const candidates = [dev.dev30.oldV3,dev.dev30.v4,dev.dev30.v41];
  const r30 = (title, peer, measure) => [`Dev30 · ${title}`,peer,...candidates.map(measure)];
  rows.push(r30('实裁 / 16', peer30.substantivePairs, r => r.substantivePairs), r30('题注截尾','—',r => r.captionTail),
    r30('上沿裁标题','1',r => r.topTitleTruncation), r30('独立表注 / 3','—',r => r.tableNotes.independent ?? r.tableNotes.detectedComplete),
    r30('负页误报 / 17',peer30.negativeEmissions,r => r.negativePages - r.emptyNegativePages));
  if (blind) {
    const b = blind.geos;
    rows.push(...metrics('Blind-1', [b.plugin,b.v3,b.v4,b.v41]), ['Blind-1 · 负页误报 / 21',
      ...['plugin','v3','v4','v41'].map(k => blind.negative.filter(n => n[k] || (k === 'v41' && n.items)).length)]);
  }
  return `<section id="metrics"><h2>四版对照</h2>${scores(rows)}
    <p class="note">同链要求同条输出、同页、同类型且两个框都过线。旧九项以 .50 几何计，v4.1 同时复核了九组实裁。Dev30 仅评本页实裁，无 IoU 真值；单独一条无主体题注不在 16 对内。插件未按同一口径单列截尾与独立表注，— 不等于零。插件过滤了 Dev30 的 ${peer30.filteredNegatives} 张${blind ? `、Blind-1 的 ${blind.geos.plugin.negative.states.filtered ?? 0} 张` : ''}负页。负页同时检查 v4.1 原始记录及索引。</p>
    ${link('dev/index.html','Dev30 / Dev47 源页、原生图与签审')} · ${link('peer30/review.json','插件实裁记录')} · ${link('summary.json','全部指标与分母')}</section>`;
}

function ablation({ dev, blind1 }) {
  const rows = [['v4','v4 原样'],['noMargin','只去掉配对后扩边'],['v3Caption','只换回 v3 题注输出'],['v3','历史 v3 全引擎']].map(([k, label]) => [label,
    ...[dev, blind1].flatMap(g => ['caption','pair'].map(m => g.metrics[k].map(row => row[m]).join(' / ')))]);
  const loss = blind1.changes.loss;
  return `<section id="cause"><h2>题注消融 · 冻结 v4 对照</h2><p>原版复现 ${dev.reproduced + blind1.reproduced}/${dev.pages + blind1.pages} 页。两项消融都沿用 v4 视觉、主体精修与全局配对；最后一行是独立历史基线。</p>
    ${table(['.50 / .75','Dev47 题注','Dev47 同链','Blind-1 题注','Blind-1 同链'],rows)}
    <p>Blind-1 从 v3 到 v4 净减 ${loss.count - blind1.changes.gain.count}，实际丢 ${loss.count}、增 ${blind1.changes.gain.count}。丢失中 ${loss.sameText} 条题文相同，${loss.rawHits} 条只撤销末端留白即可过线；另有 ${loss.geometry.taller} 个框偏高、${loss.geometry['vertical-shift']} 个纵向偏移、${loss.geometry.absent} 个缺框。Dev47 则有 ${dev.changes.gain.geometry['post-match-margin']} 个新增命中依赖留白。</p>
    <p>v4.1 由文字行定界，区分同栏续行、跨栏续注和双语重述，表注独立。图形网格需有主体证据，配对同时考虑栏位、距离与顺序。</p>
    ${link('ablation.json','全部逐目标几何归类与四个对照臂')}</section>`;
}

function browserEvidence({ papers, packageBytes, entry, packageSha256 }) {
  const rows = papers.map(r => [r.layout, r.pages, r.items, r.progress.length, (r.elapsedMs/1000).toFixed(2), badge(r.exact),
    r.after, fmt(r.abortMs), r.additionalPages, fmt(r.nextPageMs)]);
  const runs = papers.map(r => {
    const path = `wasm/paper-${String(r.paper).padStart(2,'0')}`;
    const strip = r.progress.map(e => `<span title="第 ${e.page} 页 · ${fmt(e.elapsedMs)} ms" class="${e.partialCount ? 'emitted' : ''} ${e.page === r.after ? 'stop' : ''}">${e.page}:${e.partialCount}</span>`).join('');
    return `<article><strong>${h(r.layout)}</strong><div class="progress">${strip}</div><small>
      ${link(`${path}/progress.json`,'逐页快照')} · ${link(`${path}/abort.json`,'取消时间线')} · ${link(`${path}/index.json`,'完整索引')} · ${link(`${path}/receipt.json`,'原始收据')} · ${link(`${path}/cpu.json`,'Node 原始索引')}</small><p class="evidence"><code>SHA-256 ${r.indexSha256}</code></p></article>`;
  }).join('');
  return `<section id="wasm"><h2>浏览器 · 回调、取消与重开</h2><p>${h(papers[0].environment.userAgent.match(/Chrome\/\S+/u)?.[0])}，本地独立 WASM，跨源隔离 ${papers[0].environment.crossOriginIsolated ? '开启' : '关闭'}。先在中途通过消息事件取消，再用同一字节流完整重跑。校验文档哈希、每个进度快照及完整 JSON，与冷启动 CPU 索引逐字段和紧凑序列化哈希双重比对。</p>
    ${table(['版面','页','条目','回调','完整扫描 s','严格一致','取消页后','取消 ms','多完成页','重跑下一页 ms'],rows)}
    <p class="note">每格为页码:新增条目，橙线对应取消试验。延迟从调用 abort() 到拒绝并清理完成，非同步推理最坏延迟。这里只验证 Chromium，不代替 Zotero 宿主验收。</p>${runs}
    <p class="evidence">入口 <code>${h(entry)}</code> · 资源包 ${(packageBytes/1048576).toFixed(2)} MiB，不含外置权重。${link('wasm/run.json','版本与资源校验表')}<br><code>${packageSha256}</code></p></section>`;
}

function memoryEvidence({ before, after, coldPapers }) {
  const cold = coldPapers.reduce((a,b) => a.beforeKiB > b.beforeKiB ? a : b);
  const row = (name, a, b) => [name, mib(a), mib(b), lower(a,b)];
  const series = after.papers.map((r,i) => [i, r.pages, mib(coldPapers[i].beforeKiB), mib(coldPapers[i].afterKiB),
    mib(before.papers[i].afterScanRssKiB), mib(r.afterScanRssKiB), mib(before.papers[i].highWaterKiB), mib(r.highWaterKiB)]);
  return `<section id="memory"><h2>CPU 进程内存 · MiB</h2>${table(['同机同序','v4','v4.1','下降'],[
    row(`冷启动 · 原最高单篇 ${cold.paper}（${cold.pages} 页）`,cold.beforeKiB,cold.afterKiB),
    row('同进程 · 17 篇 / 355 页',before.highWaterKiB,after.highWaterKiB)])}
    <p>连续试验使用同一 CPU 会话，无缓存、预热或强制 GC。峰值取 Linux VmHWM 最大观测值。历史 ${mib(before.baseline.warmPeakRssKiB)} MiB 使用预热及缓存回读，表中另用归档 v4 实跑。每版 17 份 CLI、索引与视觉证据分别对齐各自冷跑。跨版本有 ${coldPapers.filter(p => !p.sameDetections).length} 篇原始检测存在差异。</p>
    <p>关闭 CPU 内存池和 Node 系统字体预加载；逐页释放渲染资源和张量，仅保留索引与必要的引用信息。关闭引擎后 RSS ${mib(before.closedRssKiB)} → ${mib(after.closedRssKiB)} MiB。</p>
    <details><summary>逐篇 RSS、高水位与原始采样</summary>${table(['序号','页','v4 冷峰','v4.1 冷峰','v4 扫后','v4.1 扫后','v4 累计峰','v4.1 累计峰'],series)}
    ${link('v4-memory.json','v4 样本')} · ${link('v41-memory.json','v4.1 样本')}</details></section>`;
}

function gates({ dev, blind }) {
  const rows = Object.values(dev.gates).map(g => [h(g.requirement),g.value,badge(g.pass)]);
  if (blind) for (const [k,n] of Object.entries(blind.limits)) rows.push([`Blind-1 · ${k} ${n ? '≥' : '='} ${n}`,blind.measured[k],badge(blind.goals[k])]);
  return `<details><summary>逐项门槛</summary>${table(['要求','实测','结果'],rows)}</details>`;
}

function residuals(blind) {
  const { geos, delta } = blind;
  const rows = ['v4','v41'].flatMap(k => ['0.5','0.75'].map(cut => {
    const { recall, missingPair: miss } = geos[k].thresholds[cut];
    const body = miss.bodyOnlyMissing ?? 0, caption = miss.captionOnlyMissing ?? 0, both = miss.bothMissing ?? 0;
    return [k === 'v41' ? 'v4.1' : k, cut, body, caption, both, recall.pair.total - recall.pair.hits - body - caption - both,
      Math.min(recall.body.hits, recall.caption.hits) - recall.pair.hits];
  }));
  return `<section><h2>Blind-1 · 失配分解</h2><p>相对 v4，题注 .75 赢回 ${delta.recovered}、新增失分 ${delta.lost}。同链 .50 / .75 分别赢回 ${delta.pairGain.join(' / ')}，失去 ${delta.pairLoss.join(' / ')}。</p>
    ${table(['版本','阈值','仅主体缺失','仅题注缺失','两端都缺','两端各中未同链','较弱端命中数 − 同链'],rows)}
    <p class="note">最后一列还受两端命中集合不同影响，不等同于错链。几何错链只计一条实发记录两端明确指向不同目标的情况。</p></section>`;
}

export function dashboard(state, gallery) {
  const { dev, blind } = state;
  const title = `Detection Engine v4.1 · ${blind ? '冻结验收' : '公开集预览'}`;
  const status = blind ? `Blind-1 ${badge(blind.pass)} · 同链 ${blind.measured.pair50} / ${blind.measured.pair75}，题注 ${blind.measured.caption50} / ${blind.measured.caption75}` : '未运行 v4.1 Blind-1';
  return documentHtml(title, `<header><p class="kicker">TRACK A+ / LOCAL AUDIT</p><h1>${title}</h1>
    <p>Dev30、Dev47 ${badge(dev.passed)}　${status}</p><nav>${[['metrics','四版结果'],['cases','实裁对照'],['cause','题注消融'],['wasm','WASM'],['memory','内存']].map(([k,n]) => link(`#${k}`,n)).join('')}</nav>
    ${blind ? `<p class="note">首批 ${blind.papers} 篇 ${blind.inferred} 页各冷跑一次。双框参考 ${blind.scope.targetDocs} 篇、${blind.scope.referencePages} 页、${blind.scope.targets} 个目标，另核 ${blind.negative.length} 张空负页。先前已做历史消融，属于回归验收，不是新盲集。仅限本机，裁片包含原文。</p>` : ''}${gates(state)}</header>
    ${comparison(state)}${blind ? residuals(blind) : ''}${ablation(state.ablation)}${gallery}${browserEvidence(state.wasm)}${memoryEvidence(state.memory)}
    <footer>复验：<code>npm run v41:verify</code> · ${link('summary.json','原始指标')}${blind ? ` · ${link('freeze.json','冻结记录')} · ${link('receipt.json','62 篇回执')}<p class="evidence"><code>Freeze ${blind.freezeSha}<br>Receipt ${blind.receiptSha}</code></p>` : ''}</footer>`);
}
