import { escape as h, link } from '../detection-audit/blind-evidence.mjs';
import { documentHtml, table } from '../detection-v41/report.mjs';

const mib = kb => (kb / 1024).toFixed(1);
const rate = ({ hits, total }) => `${hits}/${total} · ${(100 * hits / total).toFixed(1)}%`;
const duo = (a, get = t => t.recall.pair.hits) => ['0.5', '0.75'].map(k => get(a.thresholds[k])).join(' / ');
const verdict = ok => `<b class="${ok ? 'good' : 'bad'}">${ok ? '通过' : '未通过'}</b>`;
const category = t => t.parts ? '多联图' : ({ top: '图上沿', table: '表格', portrait: '头像', formula: '公式', figure: '单图' })[t.kind];
function panel(label, file, note, box, parts) {
  const marks = parts?.map(([l, b, r, t], i) => {
    const w = box[2] - box[0], height = box[3] - box[1];
    const style = `left:${100 * (l - box[0]) / w}%;top:${100 * (box[3] - t) / height}%;` +
      `width:${100 * (r - l) / w}%;height:${100 * (t - b) / height}%`;
    return `<span class="box body" style="${style}"><b>${i + 1}</b></span>`;
  }).join('');
  const image = file ? `<a ${marks ? 'class="page"' : ''} href="${h(file)}"><img ${marks ? '' : 'class="crop"'} src="${h(file)}" loading="lazy" alt="${h(label)}">${marks ?? ''}</a>` : '';
  return `<figure><figcaption>${h(label)}</figcaption>${image}<small>${note}</small></figure>`;
}
const group = (title, list) => `<section><h2>${title}</h2>${list.join('')}</section>`;

function regression({ dev, blind, memory, tests, old, existing }) {
  const a = dev.dev47.geometry.v41, b = dev.dev47.geometry.v42;
  const complex = t => t.slices.complex.pair.hits;
  const wrong = t => t.wrongLinks;
  const before = dev.dev30.v41, after = dev.dev30.v42;
  return `<section id="regression"><h2>既有集 · 同一套判卷规则</h2>${table(['指标', 'v4.1', 'v4.2'], [
    ['Dev47 · 严格同链 / 47', duo(a), duo(b)],
    ['旧 Native · 保留 / 9', old.native, dev.dev47.oldNineRealCropRetained],
    ['Dev47 · 负页误收 / 3', old.devNegative, dev.dev47.negativeIndexEmissions],
    ['Dev30 · 实裁 / 16', before.substantivePairs, after.substantivePairs],
    ['Dev30 · 负页误收 / 17', before.negativeEmissions, after.negativeEmissions],
    ['Blind-1 · 同链 / 148', duo(old.blind), duo(blind.geo)],
    ['Blind-1 · 复杂表 / 31', duo(old.blind, complex), duo(blind.geo, complex)],
    ['Blind-1 · 几何错链', duo(old.blind, wrong), duo(blind.geo, wrong)],
    ['Blind-1 · 负页误收 / 21', old.blindNegative, blind.negative.filter(r => r.records || r.items).length],
    ['Dev · 单篇冷启最高 MiB', mib(old.devPeak), mib(dev.cost.peakRssKiB)],
    ['Blind-1 · 单篇冷启最高 MiB', mib(old.blindPeak), mib(blind.peakRssKiB)],
    ['17 篇连续 · 峰值 MiB', mib(old.warm), mib(memory.peakKiB)],
    ['17 篇连续 · 关闭后 MiB', mib(old.close), mib(memory.closedKiB)],
    ['同组新增测试', `${tests.before.passed}/${tests.before.total}`, `${tests.after.passed}/${tests.after.total}`],
  ], 'scores')}
  <p>双值依次为 IoU ≥ .50 / .75。主体与题注必须在同一条记录、同页、同类型，两个框都达标。负页同时检查原始输出和最终索引（含未配对项）。Blind-1 为已解封的 ${blind.papers} 篇、${blind.pages} 页回归，不是新盲测。</p>
  <p>Dev 校验 ${dev.artifacts.verifiedPngs} 张 PNG；${dev.dev47.oldNineMatchedBySHA256} 组旧 Native 与上版裁图和文字逐项相同。连续 17 篇 / 355 页共用一个 CPU 会话、不读缓存、不强制 GC。17 份索引、视觉候选和记录与各自冷启逐字节一致。最后 5 篇结束时 RSS：${memory.endRssKiB.slice(-5).map(mib).join('、')} MiB。</p>
  <p>${link('dev/index.html', 'Dev 原页与签审')} · ${link('memory.json', '逐页内存')} · ${link('blind1.json', 'Blind-1 计分及差异')} · ${link('tests/existing.tap', `其他相关测试 ${existing.passed}/${existing.total}`)}</p>
  <details><summary>新增回归逐项结果</summary>${table(['用例', 'v4.1', 'v4.2'], tests.after.tests.map((t, i) => [h(t.name), verdict(tests.before.tests[i].pass), verdict(t.pass)]))}</details></section>`;
}

function modernSummary(m) {
  const metrics = [['多联母图完整', 'parents'], ['落入正确母框的子板', 'parts'], ['独立 subpanels 命中', 'structured'],
    ['作者头像误收 ↓', 'portraits'], ['公式误收 ↓', 'formulas'], ['表格完整', 'tables'], ['单位保留', 'units'], ['图上沿合格', 'top']];
  const differences = m.rows.filter(r => r.v41.pass !== r.v42.pass || r.v41.structured !== r.v42.structured);
  const note = r => `${h(r.target.doc)} · p.${r.target.page} ${h(r.target.label)}`;
  return `<section id="summary"><h2>现代论文 · 真裁图对照</h2>${table(['预标注目标', 'v4.1', 'v4.2'],
    metrics.map(([title, key]) => [title, rate(m.v41[key]), rate(m.v42[key])]), 'scores')}
    <p>先看原页选框，再运行两版引擎。${m.docs.length} 篇、${m.pages} 页全部重新推理，原始 PDF 与模型一致。v4.2 对超大内嵌图做低分辨率解码；视觉候选有变化的页数：${m.visualChanges.length}。${m.rows.length} 个目标是有意选择的压力样本，不代表全库召回率。母图与每个子板覆盖均须 ≥90%，预测框中至少 75% 位于参考框内；还需页码、类型及主编号一致，不拼接多条输出。</p>
    <details><summary>现代集单篇冷启最高 ${mib(m.v41.peakRssKiB)} → ${mib(m.v42.peakRssKiB)} MiB</summary>
    ${table(['文献', 'v4.1 MiB', 'v4.2 MiB', '候选发生变化的物理页'], m.docs.map(({ id }, i) => [h(id),
      mib(m.v41.cold[i].peakRssKiB), mib(m.v42.cold[i].peakRssKiB), m.visualChanges.filter(p => p.doc === id).map(p => p.page).join('、') || '无']))}
    两版评分 ≥ .90 的原始头像候选分别命中 ${m.v41.portraitCandidates}、${m.v42.portraitCandidates} 个头像区域。误收数按最终索引计算。</details>
    <p>子板结构另计：按 IoU ≥ .50 一对一匹配 <code>subpanels</code>。整幅裁全不意味着逐板识别。头像、公式以两框交集 ≥ 较小框一半计误收。单位要求 ≥90% 覆盖；图上沿要求偏差 ≤5 pt 且主体合格。表格单位多在表头内，顶线上方独立单位另用对照 PDF 实测。</p>
    <details><summary>受控拆板回放（不计入自然推理）：完整母图 ${rate(m.fragments.v41.parents)} → ${rate(m.fragments.v42.parents)}</summary>
    <p>在上述所有多联图原页上保留真实文本、v4.1 题注和不重叠的检测结果。以预标注的单板框代替相交的图像候选和页面绘图，每块分数统一为 .95，不传母框、主编号或分组，两版分别运行关联与建索引。此项只测已分离的候选能否合并，不测找板能力。下方相应原页可展开查看回放裁图。</p>
    ${table(['受控拆板', 'v4.1', 'v4.2'], metrics.slice(0, 3).map(([title, key]) =>
      [title, rate(m.fragments.v41[key]), rate(m.fragments.v42[key])]))}
    <p>回放未达母图标准：${m.rows.filter(r => r.fragments && !r.fragments.v42.pass).map(r => link(`#${r.id}`, note(r))).join(' · ') || '无'}。单板以外的共享内容也计入母图覆盖率。</p></details>
    <p><b>判定或结构变化：</b>${differences.map(r => link(`#${r.id}`, note(r))).join(' · ') || '无'}</p>
    <p><b>v4.2 原件实裁未通过：</b>${m.rows.filter(r => !r.v42.pass).map(r => link(`#${r.id}`, note(r))).join(' · ') || '无'}</p>
    <p>${link('modern.json', '完整框坐标与逐项计分')} · ${link('#papers', '论文和许可')} · ${link('#controls', '独立边界对照')}</p></section>`;
}

function caseCard({ id, target: t, v41, v42, crops, fragments }) {
  function cell(name, key, r, files = crops) {
    const info = [];
    const neg = t.kind === 'portrait' || t.kind === 'formula';
    if (!r.item) info.push(neg ? '未入索引' : '无同页同编号配对');
    else if (neg) info.push(`误收 · ${h(r.hits.join('、'))}`);
    else {
      info.push(`主体覆盖 ${(r.body * 100).toFixed(1)}% · 框内有效 ${(r.precision * 100).toFixed(1)}%`);
      if (t.parts) info.push(`裁入 ${r.covered}/${t.parts.length} · 结构 ${r.structured}/${t.parts.length}`);
      if (t.unit) info.push(`单位 ${(100 * r.unit).toFixed(1)}%`);
      if (t.kind === 'top') info.push(`上沿 ${r.top.toFixed(1)} pt`);
    }
    return panel(name, files[key] && `crops/${files[key]}`, `${verdict(r.pass)} · ${info.join('<br>')}`,
      r.item?.box, t.parts && r.item?.panels);
  }
  const source = panel('原页参考框', `crops/${crops.source}`, h(t.note), t.rect, t.parts);
  const replay = fragments ? `<details><summary>受控拆板回放 · 裁入 ${fragments.v41.covered} → ${fragments.v42.covered} / ${t.parts.length}</summary>
    <div class="three">${source}${cell('v4.1 回放', 'v41', fragments.v41, fragments.crops)}${cell('v4.2 回放', 'v42', fragments.v42, fragments.crops)}</div></details>` : '';
  return `<article id="${id}"><h3>${link(`#${t.doc}`, h(t.doc))} · p.${t.page} · ${h(t.label)}　<small>${category(t)}${t.parts ? ` · ${t.parts.length} 板` : ''}</small></h3>
    <div class="three">${source}${cell('v4.1', 'v41', v41)}${cell('v4.2', 'v42', v42)}</div>${replay}</article>`;
}

function controls(edges) {
  return `<section id="controls"><h2>独立边界对照 · 自制 PDF</h2><p>${link('controls/boundaries.pdf', '三页原件')}，两版各走完整 CLI 推理与索引流程，不计入论文样本。上沿容差 1.8 pt，另三边 5 pt；坐标为 PDF 底部起算。</p>${edges.rows.map(r => {
    const cell = (label, v) => panel(label, v.file && `controls/${v.file}`, `${verdict(v.pass)} · ${v.box ? `上沿 ${v.box[3].toFixed(1)} pt` : '未检出'}`);
    return `<article><h3>p.${r.page} · ${h(r.probe)}</h3><div class="three"><p>${h(r.label)}<br>目标上沿 ${r.rect[3]} pt</p>${cell('v4.1', r.v41)}${cell('v4.2', r.v42)}</div></article>`;
  }).join('')}</section>`;
}

function browser({ wasm, reader }) {
  return `<section id="wasm"><h2>Chromium · WASM</h2>${table(['Dev 序号', '完整索引 SHA-256', '进度页', '中止页', '中止后多跑'], wasm.papers.map(p => [p.paper,
    `<code title="${h(p.browserIndexSha256)}">${p.browserIndexSha256.slice(0, 16)}…</code> 一致`, `${p.progressPages}/${p.pages}`, p.abortAfterPage, p.additionalPages]))}
    <p>同一 PDF 在中途取消后重新打开。完整索引与 CPU 输出按原字段、原数组顺序校验，无舍入。${link('wasm.json', '哈希、进度及取消记录')}</p>
    <p>另在 Chromium 中启动 XPI 原装 Worker：v4.1 现代集内存最高的 ${h(reader.doc)}，${reader.pages} 页进度、${reader.items} 个索引项，核验原件标识、模型、超大 JPEG 解码模块和 Worker 消息。这是插件接口验证，不计入三篇哈希一致性，也不是 Zotero 客户端安装测试。${link('reader.json', 'Worker 记录')}</p>
    <p><code>engine-browser.zip</code> · <code>${wasm.zipSha256}</code><br><code>zotero-neo-v42.xpi</code> · <code>${reader.xpi}</code></p></section>`;
}

function attribution({ docs, licenses }) {
  return `<section id="papers"><h2>原件与授权</h2><p>下列局部裁图仅作检测前后比较，裁切及缩放，未修改图中数据。原作依 CC BY 4.0 授权：https://creativecommons.org/licenses/by/4.0/ 。页码按 PDF 文件从 1 起算，含封面。${link('licenses.json', '许可凭证')} · ${link('papers.json', '原文 URL 与 SHA-256')}</p>${docs.map((doc, i) => {
    const license = licenses[i];
    return `<details id="${doc.id}"><summary>${doc.id} · ${h(doc.title)}</summary><p>${h(license.authors.join(', '))}</p><p>${h(doc.venue)} · ${doc.year} · ${doc.pages} 页 · ${h(doc.license)}</p><p class="evidence">DOI: ${h(doc.doi)}<br>${h(doc.url)}<br>${h(license.evidenceUrl)}</p></details>`;
  }).join('')}</section>`;
}

export function report(state, modern) {
  const cards = ['多联图', '头像', '表格', '图上沿', '公式', '单图'].map((name, i) => {
    const rows = modern.rows.filter(r => category(r.target) === name);
    return { text: `${name} · ${rows.length}`, id: `group-${i}`, html: group(name, rows.map(caseCard)) };
  });
  return documentHtml('Detection Engine v4.2 · 裁图审计', `<header id="home"><div class="kicker">DETECTION ENGINE　/　TRACK D</div>
    <h1>v4.1 → v4.2　实裁审计</h1><p>既有回归 ${verdict(state.dev.passed)}　·　现代会议与期刊 ${modern.docs.length} 篇　·　Chromium ${state.wasm.papers.length} 篇全索引一致</p>
    <nav>${link('#summary', '实裁指标')}${link('#regression', '回归门')}${link('#wasm', 'WASM')}${link('#controls', '边界对照')}${link('#papers', '来源')}${link('summary.json', '复验数据')}</nav>
    <p class="note">v4.1 终审档案 ${state.archives} 个文件逐一核验。未运行 Blind-2。绿色框为子板，序号仅表示列表位置。点击查看无标记实裁；空位表示该版没有对应索引项。</p></header>
    ${modernSummary(modern)}${regression(state)}${browser(state)}${controls(state.edges)}
    <nav>${cards.map(c => link(`#${c.id}`, c.text)).join('')}</nav>${cards.map(c => `<div id="${c.id}">${c.html}<p>${link('#home', '返回概览')}</p></div>`).join('')}
    ${attribution(modern)}<footer>PaperVisualIndexV1 · 1.0　/　indexPdf · 4.2.0</footer>`);
}
