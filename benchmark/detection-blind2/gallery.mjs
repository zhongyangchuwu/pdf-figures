import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { escape as h } from '../detection-audit/blind-evidence.mjs';
import { displayBox } from '../detection-v3/visual.mjs';
import { table } from '../detection-v41/report.mjs';
import { source } from './custody.mjs';
import { arms, cropName, crops, cuts, streams } from './score.mjs';
import { boundaries, deltaHeaders, deltaRows, extraTypes, frac, headers, limits, metricsRows,
  negativeHeaders, percent, referenceNote, rule, scope, status, visualHeaders, wildHeaders, wildRows } from './results.mjs';

const css = `:root{color-scheme:light;--paper:#fff;--bg:#f1f4f3;--ink:#142933;--muted:#4e6570;--line:#d1dddc;--teal:#01695c;--soft:#e3f3ef;--warn:#993c1c;--peach:#fcece4}
@media(prefers-color-scheme:dark){:root{color-scheme:dark;--paper:#17282f;--bg:#0e191e;--ink:#edf5f6;--muted:#b3c7ca;--line:#394b52;--teal:#8de4d6;--soft:#143d38;--warn:#ffb28d;--peach:#482d28}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink);font:16px/1.6 system-ui,sans-serif;font-variant-numeric:tabular-nums}main,nav>div{width:min(1280px,96%);margin:auto}main{padding-bottom:5vh}h1,h2,h3,p,ol{margin:0 0 .7rem}h1{font-size:clamp(26px,3vw,39px);line-height:1.27;letter-spacing:-.035em}h2{font-size:22px}h3{font-size:17px}nav{background:var(--paper);position:sticky;top:0;border-bottom:1px solid var(--line);z-index:3}nav>div,.row{display:flex;align-items:center;gap:8px 16px;flex-wrap:wrap}nav>div{padding:10px 0;overflow:auto;flex-wrap:nowrap;white-space:nowrap;font-size:14px}nav b{margin-right:auto;color:var(--teal)}header,section,article{margin:16px 0;padding:clamp(14px,2vw,26px);border:1px solid var(--line);border-radius:10px;background:var(--paper);scroll-margin-top:60px}header{border-top:4px solid var(--teal)}article:target,section:target{outline:2px solid var(--teal)}p:last-child{margin:0}a{color:var(--teal);text-underline-offset:3px}small,figcaption,.note{font-size:14px;color:var(--muted)}code,pre{font:13px/1.5 ui-monospace,monospace;white-space:pre-wrap;overflow-wrap:anywhere}.eyebrow{color:var(--teal);font:650 13px/1.6 ui-monospace,monospace;letter-spacing:.11em}.warn{color:var(--warn)}.good{color:var(--teal)}.flag{display:inline-block;border-radius:4px;padding:2px 7px;margin-right:4px;font-size:13px;color:var(--teal);background:var(--soft)}.flag.bad{color:var(--warn);background:var(--peach)}.notice{border-left:3px solid var(--warn);padding:10px 14px;background:var(--peach);margin:14px 0}.scroll{overflow:auto;margin:.5rem 0 .9rem}table{border-collapse:collapse;width:100%;font-size:14px;text-align:left;white-space:nowrap}td,th{padding:8px 10px;border-bottom:1px solid var(--line);vertical-align:top}tr:hover td,th{background:var(--bg)}th{font-weight:620}td small{font-size:12px}td:last-child{white-space:normal;min-width:4em}.cases td:last-child{min-width:230px;white-space:normal}.cases td{max-width:480px}.tiles{display:grid;grid-template-columns:repeat(auto-fill,minmax(146px,1fr));gap:8px}.tiles a{padding:8px 10px;border-radius:6px;text-decoration:none;border:1px solid var(--line);font-size:14px}.tiles a:hover{border-color:var(--teal)}.tiles a.problem{border-left:3px solid var(--warn)}.tiles small{font-size:12px;display:block}.jumplist{line-height:2.15}.jumplist a{display:inline-block;white-space:nowrap;margin:0 10px 0 0;font:13px/2 ui-monospace,monospace}summary{font-weight:600;cursor:pointer;color:var(--teal);padding:6px 0}details+details{margin-top:7px}summary:hover{text-decoration:underline}details[open]>summary{margin-bottom:8px}.head{display:flex;align-items:baseline;flex-wrap:wrap;gap:8px}.head a{margin-left:auto;font-size:14px}.head h2{margin-right:.4em}.review{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1.28fr);gap:16px}.orig{align-self:start;position:sticky;top:60px;min-width:0}.orig label{font-size:14px;white-space:nowrap;margin-right:.55em;cursor:pointer}.orig input{accent-color:var(--teal)}.canvas{position:relative;margin-top:9px;line-height:0}.canvas img,.canvas svg{width:100%;height:auto}.canvas svg{position:absolute;inset:0;pointer-events:none}.canvas g{display:none}.ref:checked~.canvas .ref,.plugin:checked~.canvas .plugin,.v41:checked~.canvas .v41,.sealed:checked~.canvas .sealed,.unpaired:checked~.canvas .unpaired{display:inline}.box{max-height:82vh;overflow:auto}.zoom:checked~.canvas{min-width:925px}.records{min-width:0}.pair{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px;margin-bottom:1rem}.pair>.card{border:1px solid var(--line);padding:9px;border-radius:7px;min-width:0}.card img{display:block;max-width:100%;max-height:330px;margin:5px auto;object-fit:contain;background:white}.card .title{font-size:14px;font-weight:650;margin-bottom:4px}.card summary{font-size:13px;font-weight:500}.card pre{max-height:160px;overflow:auto}.card .cap{border-top:1px dashed var(--line);padding-top:5px}.card .enlarge{display:block;cursor:zoom-in}.enlarge input{position:absolute;opacity:0}.enlarge:focus-within{outline:2px solid var(--teal)}.enlarge:has(input:checked){cursor:zoom-out;overflow:auto;max-height:74vh}.enlarge input:checked~img{max-width:none;max-height:none}.more{padding:8px 0;border-top:1px solid var(--line)}.more .card{margin:10px 0}.mark{font:600 14px/1.4 ui-monospace,monospace;white-space:nowrap}.mark span{letter-spacing:.09em}ol{padding-left:1.35rem}.tight{margin-top:14px}
@media(max-width:860px){.review{grid-template-columns:1fr}.orig{position:static}.box{max-height:none}.pair{gap:6px}.pair>.card{padding:5px}nav b{display:none}.head a{margin-left:0}td,th{padding:6px}.card .title{font-size:13px}body{font-size:15px}}
@media print{nav{display:none}.orig{position:static}.box{max-height:none}body{background:white;color:black}section,article{break-inside:avoid}}`;

const link = (id, text) => `<a href="#${h(id)}">${h(text)}</a>`;
const img = (file, alt) => `<img loading="lazy" decoding="async" alt="${h(alt)}" src="data:image/png;base64,${readFileSync(file).toString('base64')}">`;
const flag = (label, bad = false) => `<span class="flag${bad ? ' bad' : ''}">${h(label)}</span>`;
const percentage = ({ r, p }) => `${percent(r.hits, r.total)} · ${percent(p.hits, p.total)}<br><small>${frac(r)} · ${frac(p)}</small>`;
const states = { ok: '已处理', empty: '已处理无输出', filtered: '原生过滤' };
const short = { plugin: '插件', v41: 'TS', unpaired: 'TS 索引' };
const tags = { lost: '同链退化', failure: 'TS 残余', difference: '两臂分歧', wildIssue: '未标注页问题' };
const priority = v => Number(v.lost) * 8 + Number(v.failure) * 4 + Number(v.wildIssue) * 2 + Number(v.difference);
const light = statusKey => statusKey === 'pass' ? 'good' : 'warn';

function overview({ summary: s }) {
  const { rows, negatives, visualRows } = s.tables;
  return `<header id="top"><p class="eyebrow">TRACK C / READ-ONLY · 本地评测资料，不可公开转发</p>
    <h1>Blind-2 终审：同链命中更多，未达统计显著</h1>
    <p>${scope}</p><p>${referenceNote}</p>
    ${table(headers, metricsRows(rows.filter(r => r.set.startsWith('Blind-2')), percentage))}
    <p class="note">R · P = 召回率 · 精确率。小字为实际分子/分母。复杂表列为同链命中数/参考数。错链仅计两端分别过线但落在不同同类目标的几何错配。</p>
    <p class="notice">${limits}</p>
    <p class="note">冻结 SHA-256 <code>${s.freezeSha}</code> · 运行前后均一致。TS 无缓存 CPU 扫描 38 页；插件隔离运行，首次菜单批次 3 篇完成，27 页处理、11 页过滤。</p></header>
    <section id="wild"><h2>未标注页：35 / 35 全查</h2>
    ${table(wildHeaders, wildRows(s.audit.wild))}
    <p>19 页有 36 个图表，16 页无图表。TS 有 1 条只出题注，主体未配对；7 项主体受损、1 项丢单位。3 条额外输出分别为 ${link('d002-p011','公式')}、${link('d003-p006','正文')}、${link('d001-p009','跨页子图误配正文')}。独立代码段、页眉均未被输出成图表。</p>
    <p>空负页两臂均无图表记录；TS 索引另在 ${link('d003-p012','作者简介页')} 误收 3 张头像，含索引时无问题页从 ${s.audit.wild.v41.clean} 降至 ${s.audit.wild.v41.withIndexClean}。插件过滤 11 张负页，另外输出的 52 条公式按原生类型排除；7 条多余图表记录均为拆分或重复。</p>
    <p class="note">${rule} 合格/检出不含缺主体；有多出记录或实裁失败的页不算无问题，过滤页不算已观察。TS 的题注数学文本和插件标签另列，不与图像质量混算。</p>
    <details><summary>四集对照、计分范围及空负页</summary>
      ${table(headers, metricsRows(rows, percentage))}${table(visualHeaders, visualRows)}${table(negativeHeaders, negatives)}
      <p>Dev30 无同口径 IoU 真值。Dev47、Blind-1 与封存辅助的精确率只覆盖各自参考页及已核空负页；全查为全部 38 页。主体和题注各自匹配，Strict Pair 要求同一记录的两个端点均过线。仅题注不贡献主体或同链分母。</p></details>
    <details><summary>两阈值逐项新赢、退化及证据链</summary>${table(deltaHeaders, deltaRows(s))}
      <p>独立全查 .75 唯一同链退化 ${link('d003-p006', s.regression.key)}，题注 IoU 为插件 ${s.regression.captionIoU.plugin.toFixed(6)}、TS ${s.regression.captionIoU.v41.toFixed(6)}。两臂目视都完整。跨页图按题注页投影算几何，实裁须包含全部子图。</p>
      <p>未标注页按 <code>SHA-256(v4.1-blind2-wild-v1:PDF_SHA256:从零起算的页码)</code> 排序，不足 50 全取。纯文字 6 页、公式 8 页、伪代码或代码 3 页、文献 7 页、多栏图表 15 页，非互斥；无独立带框算法。全查框基于推理前原页墨迹，112 dpi 外留 1 像素。预存的 6 项与全查同一批 6 项在 .75 分别为 TS 6/6 和 4/6。</p>
      <pre>协议 ${s.protocol}\n源页签审 ${s.reference}\n观测 ${s.observedSha}\n实裁签审 ${s.adjudicationSha}</pre></details>
    <details><summary>v5 边界记录</summary><ol>${boundaries.map(b => `<li>${h(b)}</li>`).join('')}</ol></details></section>`;
}

function directory(sorted, pages) {
  const jumps = Object.entries(tags).map(([k, label]) => {
    const affected = sorted.filter(v => v[k]);
    return `<div class="jumplist"><b>${label} ${affected.length} 页　</b>${affected.map(v => link(v.id, v.id)).join('')}</div>`;
  });
  const tiles = sorted.map(v => {
    const p = pages[v.id];
    const desc = p.wild ? `抽样 #${p.wild}` : '封存辅助';
    const tag = v.lost ? '同链退化' : v.failure ? 'TS 残余' : v.wildIssue ? '实裁问题' : v.difference ? '分歧' : states[p.states.plugin] === '原生过滤' ? '插件过滤' : p.ref.targets.length ? '已核图表' : '空负页';
    return `<a class="${priority(v) ? 'problem' : ''}" href="#${v.id}">${v.id}<small>${desc} · ${tag}</small></a>`;
  });
  return `<section id="list"><h2>逐页索引 · 全部 ${sorted.length} 页</h2>
    <p class="note">按同链退化、TS 残余、未标注页问题、其余分歧排序。分歧包括任一端点命中差、实裁判定差及额外输出。TS 残余包括 .50 或 .75 同链未中、实裁不合格及误报。分组可重叠。</p>
    ${jumps.join('')}<div class="tiles tight">${tiles.join('')}</div></section>`;
}

function original(p, v) {
  const layers = [['ref', '全查框', v.targets], ['sealed', '原封框', v.sealed], ['plugin', '插件', p.plugin], ['v41', 'TS', p.v41], ['unpaired', '孤立索引', p.unpaired]].filter(([, , list]) => list.length);
  const toggles = layers.map(([k, label]) => `<input type="radio" name="${p.id}" class="${k}" id="${p.id}-${k}"><label for="${p.id}-${k}">${label}</label>`);
  const box = (rect, caption = false) => {
    if (!rect) return '';
    const [l, t, r, b] = displayBox(rect, p.g);
    return `<rect x="${l}" y="${t}" width="${r - l}" height="${b - t}" stroke="${caption ? '#b9350f' : '#007f78'}" fill="none" stroke-width="1.8" ${caption ? 'stroke-dasharray="5 2"' : ''}/>`;
  };
  const rects = layers.map(([k, , list]) => `<g class="${k}">${list.map(t => box(t.body) + box(t.caption, true)).join('')}</g>`);
  const g = p.g.extent;
  return `<div class="orig"><div class="box"><input type="radio" name="${p.id}" id="${p.id}-clean" checked><label for="${p.id}-clean">原图</label>${toggles.join('')}
    <input class="zoom" type="checkbox" id="${p.id}-zoom"><label for="${p.id}-zoom">放大</label>
    <div class="canvas">${img(join(source, `${p.id}.png`), `${p.id} 原始页`)}<svg viewBox="0 0 ${g[2]} ${g[3]}" aria-hidden="true">${rects.join('')}</svg></div></div>
    <p class="note">实线为主体，虚线为题注。切换按钮仅叠加实发或参考框。图块可点击放大。</p></div>`;
}

function card(p, a, id, result) {
  const r = p[a].find(z => z.id === id);
  if (!r) return `<div class="card"><b>${short[a]}</b><p class="warn">无对应记录</p></div>`;
  const photo = (k, alt) => `<label class="enlarge"><input type="checkbox" aria-label="放大${alt}">${img(join(crops, cropName(p, a, r, k)), `${p.id} ${short[a]} #${r.id} ${alt}`)}</label>`;
  const caption = r.caption ? `<div class="cap">${photo('caption', '题注')}</div>` : '';
  const text = r.text ? `<details><summary>题注文字与框坐标</summary><pre>${h(JSON.stringify(r.text).slice(1, -1).replaceAll('\\n', '\n'))}\n主体 ${h(JSON.stringify(r.body))}\n题注 ${h(JSON.stringify(r.caption))}</pre></details>` : '';
  return `<div class="card"><div class="title">${short[a]} #${r.id} · ${h(r.kind)} ${h(r.label)} ${result ? `<span class="${light(result)}">${status[result]}</span>` : ''}</div>
    ${r.body ? photo('body', a === 'plugin' ? '插件原生 PNG' : '主体') : '<p class="warn">仅有题注</p>'}${caption}${text}</div>`;
}

function page(p, v, open) {
  const flags = Object.entries(tags).filter(([k]) => v[k]).map(([, name]) => flag(name, true)).join('');
  const mark = t => `<span class="mark">${cuts.map(cut => `<span class="${t[cut].pair ? 'good' : 'warn'}">${streams.map((k, i) => t[cut][k] ? 'SCP'[i] : '·').join('')}</span>`).join(' / ')}</span>`;
  const rows = v.targets.map((t, j) => {
    const r = v.review.targets[j];
    return [`${h(t.label)}${t.complex ? ' · 复杂' : ''}${t.split ? ' · 跨页' : ''}`,
      ...arms.map(a => `${mark(t.hit[a])}<br><span class="${light(r[a].status)}">${status[r[a].status]}</span>`), h(r.note)];
  });
  const secondary = v.sealed.length ? `<p class="note">封存辅助 · 仅同链 .50 / .75：${v.sealed.map(t => `${h(t.label)} ${arms.map(a => `${short[a]} ${cuts.map(c => t.hit[a][c].pair ? '中' : '失').join('/')}`).join('，')}`).join('；')}</p>` : '';
  const blocks = v.review.targets.map(t => `<h3>${h(t.label)}</h3><div class="pair">${arms.map(a => card(p, a, t[a].id, t[a].status)).join('')}</div>`);
  const extra = [...arms, 'unpaired'].flatMap(a => (a === 'unpaired' ? v.review.index : v.review.extras[a]).map(x => `<div class="more">
    <b>${short[a]} · ${extraTypes[x.type]}</b><p>${h(x.note)}</p>${card(p, a, x.id)}</div>`));
  const base = `${p.wild ? `未标注 #${p.wild}` : '封存辅助'} · 插件 ${states[p.states.plugin]} / ${p.plugin.length} 条图表 / ${p.formulas} 条公式 · TS ${p.v41.length} 条 CLI / ${p.indexCount} 条索引`;
  return `<article id="${p.id}"><div class="head"><h2>${p.id}</h2>${flags}${link('list', '返回索引')}</div>
    <p class="note">${base}</p><p>${h(v.review.note || p.ref.note)}</p>
    ${rows.length ? table(['全查目标', '插件 .50 / .75', 'TS .50 / .75', '实裁判定依据'], rows, 'cases') : ''}${secondary}
    <details ${open ? 'open' : ''}><summary>原页与输出对照 · ${p.ref.targets.length} 个目标${extra.length ? `，另有 ${extra.length} 条额外或未配对记录` : ''}</summary>
    <div class="review">${original(p, v)}<div class="records">${blocks.join('')}${extra.join('')}${!blocks.length && !extra.length ? '<p>无图表记录或索引孤项。过滤不作为识别成功。</p>' : ''}</div></div></details></article>`;
}

export function gallery(data) {
  const { votes, pagesById } = data;
  const sorted = Object.values(votes).sort((a, b) => priority(b) - priority(a) || a.id.localeCompare(b.id));
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
    <title>Blind-2 · v4.1 TS × Zotero Figure v1.0.9</title><style>${css}</style></head><body>
    <nav><div><b>PDF FIGURES　/　BLIND-2</b>${link('top', '终审')}${link('wild', '未标注页')}${link('list', '逐页索引')}${link(sorted[0].id, '首个分歧')}</div></nav>
    <main>${overview(data)}${directory(sorted, pagesById)}
    <p class="note">S / C / P 分别表示主体、题注、严格同链命中；点表示未中。每组左侧 .50，右侧 .75。插件主体使用原生 PNG；TS 主体与两臂题注用实发框回裁。下列记录编号在各论文、各系统中从 0 开始。</p>
    ${sorted.map((v, i) => page(pagesById[v.id], v, !i)).join('')}</main></body></html>`;
}
