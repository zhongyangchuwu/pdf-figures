import assert from 'node:assert/strict';
import { join } from 'node:path';
import { digest, pin, pinnedJson } from '../detection-v3/custody.mjs';
import { iou } from '../../dist/v3/body-geometry.js';
import { local, out, previous, tally } from './custody.mjs';
import { arms, cuts, evidence, from, streams } from './score.mjs';

export const verdictSha = 'd1f7eec85a7a1419e098b196066759f637d79a0cb98393ca1f12a801c3aac687';
export const names = { plugin: 'Zotero Figure v1.0.9', v41: 'v4.1 TS' };
export const terms = { body: '主体', caption: '题注', pair: '严格同链' };
export const status = { pass: '合格', miss: '缺主体', crop: '主体裁坏', caption: '题注裁坏', link: '错配' };
export const extraTypes = { 'cross-reference': '跨页错配正文', formula: '公式误作图', prose: '正文误作图',
  duplicate: '重复', fragment: '分图另出', orphan: '真实主体未配对', portrait: '作者头像误框' };
export const percent = (n, d) => d ? `${(100 * n / d).toFixed(1)}%` : 'N/A';
export const frac = ({ hits, total }) => total ? `${hits}/${total}` : 'N/A';
export const threshold = cut => cut === '0.5' ? '.50' : '.75';
const any = (items, fn) => items.filter(fn).length;

function adjudicate(p, review, lanes) {
  const targets = lanes.census.values.filter(t => t.page === p.id);
  const sealed = lanes.sealed.values.filter(t => t.page === p.id);
  assert.deepEqual(review.targets.map(t => t.label), targets.map(t => t.label));
  assert.deepEqual(review.index.map(r => r.id), p.unpaired.map(i => i.id));
  const badIndex = review.index.filter(i => i.type !== 'orphan');
  for (const a of arms) {
    const remaining = new Set(p[a].map(o => o.id));
    assert.equal(remaining.size, p[a].length);
    for (const [j, t] of review.targets.entries()) {
      const { id, status: state } = t[a];
      assert(t.note && Object.hasOwn(status, state));
      if (id !== null) assert(remaining.delete(id), 'unknown or reused record');
      const r = p[a].find(o => o.id === id);
      assert.equal(!r?.body, state === 'miss');
      if (r) assert.equal(r.kind, targets[j].kind);
      if (state === 'pass') assert(r?.body && r.caption);
    }
    for (const x of review.extras[a]) assert(remaining.delete(x.id) && x.note && Object.hasOwn(extraTypes, x.type));
    assert.equal(remaining.size, 0, `unreviewed record: ${p.id} ${a}`);
  }
  const issues = from(arms, a => review.targets.some(t => t[a].status !== 'pass') || review.extras[a].length > 0);
  const compared = [...targets, ...sealed];
  const difference = compared.some(t => cuts.some(k => streams.some(s => t.change[k][s]))) ||
    review.targets.some(t => t.plugin.status !== t.v41.status) || arms.some(a => review.extras[a].length) || review.index.length > 0;
  const failure = issues.v41 || badIndex.length > 0 || compared.some(t => cuts.some(k => !t.hit.v41[k].pair));
  const wildIssue = Boolean(p.wild && (issues.plugin || issues.v41 || badIndex.length));
  const lost = compared.some(t => cuts.some(k => t.change[k].pair < 0));
  return { id: p.id, targets, sealed, review, issues, difference, failure, wildIssue, lost, badIndex };
}

function visual(pages, votes) {
  const review = pages.map(p => votes[p.id]);
  const targets = review.flatMap(v => v.review.targets);
  return { pages: pages.length, targets: targets.length, empty: any(pages, p => p.ref.status === 'empty'),
    indexExtras: tally(review.flatMap(v => v.review.index.map(r => r.type))),
    ...from(arms, a => {
      const results = targets.map(t => t[a]);
      const counts = from(Object.keys(status), s => any(results, r => r.status === s));
      const extras = review.flatMap(v => v.review.extras[a]);
      const filtered = any(pages, p => p.states[a] === 'filtered');
      const clean = any(pages, p => p.states[a] !== 'filtered' && !votes[p.id].issues[a]);
      const detected = results.length - counts.miss;
      const records = pages.reduce((n, p) => n + p[a].length, 0);
      assert.equal(records, any(results, r => r.id !== null) + extras.length);
      assert.equal(results.length, Object.values(counts).reduce((x, y) => x + y, 0));
      return { ...counts, detected, records, missedEntirely: any(results, r => r.id === null),
        captionOnly: any(results, r => r.id !== null && r.status === 'miss'), extras: extras.length,
        types: tally(extras.map(e => e.type)), filtered, clean, observed: pages.length - filtered,
        damaged: counts.crop + counts.caption, withIndexClean: any(pages, p => p.states[a] !== 'filtered' &&
          !votes[p.id].issues[a] && (a === 'plugin' || !votes[p.id].badIndex.length)) };
    }) };
}

function geometryRows(g, set) {
  return cuts.flatMap(cut => arms.map(a => {
    const t = g[a].thresholds[cut];
    return { set, arm: names[a], cut: threshold(cut), ...from(streams, s => ({ r: t.recall[s], p: t.precision[s] })),
      complex: t.slices.complex?.pair ?? null, wrong: t.wrongLinks };
  }));
}

function tables(s, audit) {
  const { dev, peer30, blind } = previous();
  const d = dev.dev47.geometry;
  const m = dev.dev30.v41;
  const dev47 = { plugin: d.zoteroFigureFirst, v41: d.v41 };
  const rows = [...geometryRows(dev47, 'Dev47'), ...geometryRows(blind.geos, 'Blind-1'),
    ...geometryRows(s.lanes.sealed.geos, 'Blind-2 封存辅助'), ...geometryRows(s.lanes.census.geos, 'Blind-2 独立全查'),
    ...geometryRows(s.lanes.wild.geos, '其中：原未标注页')];
  const visualRows = [['Dev30', `${peer30.substantivePairs}/${peer30.targets}`, `${m.substantivePairs}/${m.targets}`],
    ...[['Blind-2 全查', audit.census], ['其中：原未标注页', audit.wild]].map(([name, v]) => [name, ...arms.map(a => `${v[a].pass}/${v.targets}`)])];
  assert.equal(d.zoteroFigureFirst.negative.trueEmpty, d.zoteroFigureFirst.negative.pages);
  const n = (set, total, filtered, plugin, ts, index) => [set, total, filtered, plugin, ts, index];
  const negatives = [n('Dev47', d.v41.negative.pages, d.zoteroFigureFirst.negative.states.filtered ?? 0,
    0, dev.dev47.negativeEmissions, dev.dev47.negativeIndexEmissions),
    n('Dev30', m.negativePages, peer30.filteredNegatives, peer30.negativeEmissions, m.negativeEmissions, dev.negatives.dev30.indexEmissions),
    n('Blind-1', blind.negative.length, blind.geos.plugin.negative.states.filtered,
      ...['plugin', 'v41', 'items'].map(k => blind.negative.reduce((x, p) => x + p[k], 0))),
    n('Blind-2', s.negatives, s.lanes.census.geos.plugin.negative.states.filtered, s.observed.plugin.negativeRecords, s.observed.v41.negativeRecords, s.negativeIndex)];
  return { rows, visualRows, negatives };
}

export async function results() {
  const { summary: s } = await evidence();
  const review = pinnedJson(join(local, 'adjudication.json'), verdictSha);
  pin(join(out, 'geometry.json'), review.geometry);
  assert.equal(digest(`${JSON.stringify(s, null, 2)}\n`), review.geometry, 'offline geometric replay changed');
  const pages = Object.values(s.pagesById);
  assert.deepEqual(Object.keys(review.pages), Object.keys(s.pagesById));
  const votes = from(Object.keys(review.pages), k => adjudicate(s.pagesById[k], review.pages[k], s.lanes));
  const audit = { census: visual(pages, votes), wild: visual(pages.filter(p => p.wild), votes) };
  const categories = from(['lost', 'failure', 'difference', 'wildIssue'], k => Object.values(votes).filter(v => v[k]).map(v => v.id));
  const lanes = from(['sealed', 'census', 'wild'], k => {
    const { targets, geos, differences, tests, byDoc } = s.lanes[k];
    return { targets, geos, differences, tests, byDoc };
  });
  const regression = s.lanes.census.differences['0.75'].pair.losses;
  const t = s.lanes.census.values.find(r => r.key === regression[0]);
  const cap = from(arms, a => Math.max(...s.pagesById[t.page][a].map(r => iou(t.caption, r.caption))));
  const split = s.lanes.census.values.filter(v => v.split).map(t => t.key);
  const { pagesById, ...metrics } = s;
  assert.equal(s.lanes.primary, null);
  const summary = { ...metrics, lanes: { primary: null, ...lanes }, adjudicationSha: verdictSha, geometrySha: review.geometry,
    audit, categories, split, regression: { key: t.key, captionIoU: cap }, tables: tables(s, audit) };
  return { summary, votes, pagesById };
}

export const headers = ['集合', '系统', 'IoU', 'Subject R · P', 'Caption R · P', 'Strict Pair R · P', '复杂表同链', '错链'];
export const negativeHeaders = ['集合', '空负页', '其中插件过滤', '插件图表记录', 'TS CLI 图表记录', 'TS 索引项'];
export const visualHeaders = ['实裁合格 / 目标', ...arms.map(a => names[a])];
export const metricsRows = (rows, cell) => rows.map(r => [r.set, r.arm, r.cut,
  ...streams.map(k => cell(r[k])), r.complex ? frac(r.complex) : '—', r.wrong]);
export const wildHeaders = ['系统', '缺主体', '主体裁坏', '题注裁坏', '错配', '多出记录', '合格 / 全部', '合格 / 检出', '无问题 / 已观察页'];
export const wildRows = w => arms.map(a => {
  const r = w[a];
  return [names[a], r.miss, r.crop, r.caption, r.link, r.extras, `${r.pass}/${w.targets} (${percent(r.pass, w.targets)})`,
    `${r.pass}/${r.detected} (${percent(r.pass, r.detected)})`, `${r.clean}/${r.observed}`];
});
export const deltaHeaders = ['参考', 'IoU', '指标', 'TS 新赢', 'TS 退化', '两者均中', '两者均失'];
export const deltaRows = s => [['sealed', '封存辅助'], ['census', '独立全查'], ['wild', '其中：原未标注页']].flatMap(([lane, name]) =>
  cuts.flatMap(cut => streams.map(k => {
    const d = s.lanes[lane].differences[cut][k];
    return [name, threshold(cut), terms[k], d.wins.length, d.losses.length, d.both, d.neither];
  })));
const md = (head, rows) => [head, head.map(() => '---'), ...rows].map(row => `| ${row.join(' | ')} |`).join('\n');

export const scope = 'Blind-2 是第 2 版封存包剔除 Blind-1 后新增的 3 篇中文论文（38 页），与已核对的 Dev、旧库及 Blind-1 无相同 PDF。未见文件不代表未见模板或独立分布。公开或经人工核验的成对框为 0，故与 Blind-1 同等级的主结果为 N/A。';
export const referenceNote = '封存辅助为 3 页 6 个原始 agent_visual 框；独立全查为推理前另行逐页目视标注的 42 个图表（34 图、8 表）。两者都未经人工复核，且前者的对象包含在后者中，不相加。原未标注页只有 35 页，已无放回全查，未借其他集合补足 50 页。';
export const limits = '3 篇论文的同链命中差在 .50 分别为 +2、+10、+5，在 .75 为 +3、+6、+2。按论文整体交换两臂的双侧精确检验，两阈值均 p=0.25，Holm 校正后均为 0.50。封存辅助两阈值校正后均为 1.00。样本内方向一致，不支持显著或普遍领先的结论。';
export const rule = '按印刷编号计一个目标，不把分图当独立图。实裁要求同条记录内主体、完整双语题注及必要单位可用，不能丢子图、混入邻图或正文；细线贴边与纯留白不扣。只评图像裁取，不保证 OCR、数学字符或插件标签正确。';
export const boundaries = [
  '多联图与跨页续图：6 个目标缺子图或部分内容。包括只留五联图的最后一幅、三联图只剩中央，以及跨页图只保留题注所在页。',
  '正文引用与非图内容：TS CLI 多出 3 条，分别为公式、正文与小节标题、跨页子图误配正文。另有 3 张作者头像只进入未配对索引。',
  '密集图表的归属与边界：照片主体、图题分别落入未配对索引和 CLI，另一表漏掉必要单位；结构树上沿还带入前文。'
];

export function markdown(s) {
  const { rows, visualRows, negatives } = s.tables;
  const readme = `## PDF 图表提取基准：Zotero Figure v1.0.9 与 v4.1 TS

${scope}${referenceNote}

### 几何匹配

每格为**召回率 · 精确率**（命中数/参考数 · 命中数/实发框数）。同页、同类一对一匹配；Strict Pair 要求同一记录的两端都达到 IoU 阈值。无主体的独立题注只参与题注流。复杂表列为同链命中/复杂表数；错链指两端过线却分属不同的同类参考。— 表示无该分母或无独立统计。

${md(headers, metricsRows(rows, ({ r, p }) => `${frac(r)} · ${frac(p)}`))}

Dev47、Blind-1 和 Blind-2 封存辅助的 P 只覆盖相应参考页及核实的空负页，不能当作全库精度。Blind-2 独立全查覆盖全部 38 页。跨页图只对题注页可见部分计几何，实裁要求所有子图。Dev30 没有同口径 IoU 真值，只报告实裁。

${md(visualHeaders, visualRows)}

${rule}

${md(negativeHeaders, negatives)}

过滤页保留在固定语料内，但不算已观察的真负页。插件原生公式输出不计图表误报。Blind-2 的 3 条空负页索引项来自同一页的作者头像，未作为 CLI 记录发出。

### Blind-2 原未标注页

${md(wildHeaders, wildRows(s.audit.wild))}

TS 缺主体的 1 项有题注，索引中另有未配对主体，不拼接计分。实质裁坏（主体或题注）插件 ${s.audit.wild.plugin.damaged} 项、TS ${s.audit.wild.v41.damaged} 项；错配另计。TS 多出公式、正文、跨页子图误配正文各 1 条；插件多出 5 条分图与 2 条重复记录。若把索引头像计入页级问题，TS 无问题页为 ${s.audit.wild.v41.withIndexClean}/35。插件过滤了其中 11 页。

${limits}
`;
  const breakdown = Object.entries(s.lanes).filter(([, lane]) => lane).map(([k, lane]) => {
    const title = { sealed: '封存辅助', census: '独立全查', wild: '原未标注页' }[k];
    return `### ${title} · 逐目标差异\n\n` + md(['IoU', '指标', '新赢目标', '退化目标'], cuts.flatMap(cut => streams.map(stream => {
      const d = lane.differences[cut][stream];
      return [threshold(cut), terms[stream], d.wins.join('、') || '无', d.losses.join('、') || '无'];
    })));
  }).join('\n\n');
  const report = `# Blind-2 终审记录（本地）

${readme}
## 终审范围与判定

- 冻结凭证 SHA-256：\`${s.freezeSha}\`。推理前后与离线复核均核验源码、dist、模型、评分器、依赖及运行时指纹。一次解封，不使用前批预测充当新样本。
- 两臂使用相同文件顺序、字节及物理页。TS 4.1.0 冷启动 CPU 无缓存 38/38 页；插件在隔离 Zotero 9.0.3 中使用 v1.0.9 仅加追踪的构建，只取首次菜单结果。插件处理 27 页、原生过滤 11 页，三篇均正常结束。公式类输出 52 条另列。
- 全部带任意原标注的页均不入抽样池。按 SHA-256(UTF-8 \`v4.1-blind2-wild-v1:PDF_SHA256:从零开始的页码\`) 升序无放回；不足 50 时全取。纯文字 6 页、公式 8 页、代码或伪代码 3 页、文献 7 页、多栏图表 15 页，类别可重叠；没有独立带框算法样本。
- 全查框由无预测的原页 112 dpi 栅格按墨迹边界外留 1 像素，反投影到 PDF。复杂表沿用 Blind-1 的行列数、合并结构、旋转续表及数学图形混排规则。7 张复杂表全部来自原未标注页。独立全查与封存辅助标注边界不同，同一批 6 项 TS 在 .75 分别为 4/6 与 6/6。
- 审核比较 TS 实发框回裁、插件原生 PNG 及双方题注框回裁。缺主体含仅题注；实质裁坏分主体和题注，另列错配；多余输出独立计数。已观察页全部目标均合格且无多余记录才算无问题。没有把过滤、公式类别、几何未中或索引孤项直接视为 CLI 误报。
- TS 负页 CLI 误报 0；若含索引则为 1/16 页、3 条。插件几何错链 0 也不代表无语义错配：d002-p004 图2误配到表2的中文题，跨类别且题框未达阈值。d001-p008 至 p010 的数学符号在题注文本中有失真，图像评判不替代文本保真度测试。

## 新赢与退化

${md(deltaHeaders, deltaRows(s))}

${breakdown}

独立全查 .75 唯一同链退化 ${s.regression.key}：题注 IoU 插件 ${s.regression.captionIoU.plugin.toFixed(6)}、TS ${s.regression.captionIoU.v41.toFixed(6)}，按未舍入值评分；两臂目视均完整。相反，d003-p007 图7 的 TS 主体虽过 .75，左侧子图仍被截断。

## v5 边界记录

${boundaries.map((b, i) => `${i + 1}. ${b}`).join('\n')}

## 证据链

逐页原图、两臂输出和裁决见单文件 [index.html](index.html)。含原文内容，仅供本地审计；公开仓库只使用 [benchmark.md](benchmark.md)。完整分母与逐目标结果见 [geometry.json](geometry.json)，签审汇总见 [summary.json](summary.json)。

- 协议：\`${s.protocol}\`
- 预测前参考：\`${s.reference}\`
- 一次性观察：\`${s.observedSha}\`
- 实裁签审：\`${s.adjudicationSha}\`

从 pdf-figures 目录执行 \`node benchmark/detection-blind2/report.mjs verify\`，只读取已封存证据并复算评分，不再解封或推理。
`;
  return { readme, report };
}
