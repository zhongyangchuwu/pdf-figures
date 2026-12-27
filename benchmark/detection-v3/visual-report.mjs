import assert from 'node:assert/strict';
import { realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { contained, digest, isEntry, pin, pinnedJson, repo, sha } from './custody.mjs';

const targetCols = ['page', 'target', 'body', 'bodyId', 'captionVisual', 'captionText', 'captionId', 'link', 'hierarchy', 'pluginPngIds', 'issues', 'note'];
const pageCols = ['page', 'review', 'outputs', 'note'];
const states = new Set(['pass', 'fail', 'missing', 'unjudged']);
const roles = new Set(['target', 'extra-real', 'false-body', 'false-caption', 'false-link', 'duplicate', 'unjudged']);
const issues = new Set(['cut', 'prose', 'body-caption', 'bilingual-tail', 'caption-cut', 'caption-prose', 'caption-text-loss', 'wrong-link', 'duplicate',
  'panel-missing', 'panel-duplicate', 'panel-label', 'panel-cut', 'clipped-page', 'split', 'merged', 'no-body', 'no-caption', 'unclear']);
const h = value => String(value ?? '').replace(/[&<>"']/gu, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const tokens = value => value ? value.split(',') : [];
const panelWitness = t => t.tags.includes('multiPanelWitness');
const key = (p, t) => `${p}/${t}`;
const fields = ['body', 'captionVisual', 'captionText', 'link'];
const usable = image => Boolean(image?.file && !image.unavailable);
const css = `body{margin:1.2rem;color:#172531;font:15px/1.5 system-ui}h2,h3,h4{margin-bottom:.4em}a{color:#095a95}section,article{border:1px solid #c4d0d8;border-radius:.45rem;padding:.7rem;margin-block:.7rem}article{min-width:0}img,svg{max-width:100%;height:auto;vertical-align:top}figure{margin:.5rem 0}figcaption,small{color:#45576b}details{margin:.5rem 0}summary{cursor:pointer}pre{white-space:pre-wrap;overflow-wrap:anywhere;background:#f0f3f5;padding:.5em}table{border-collapse:collapse}td,th{border:1px solid #b5c2cd;padding:.25em;text-align:left;vertical-align:top}p{margin:.4em 0}.lanes,.tiles{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:.7rem}.parts{display:grid;grid-template-columns:repeat(auto-fit,minmax(165px,1fr));gap:.6em}.note{background:#f2f6fa;padding:.4em}.failed{background:#fff1e9;padding:.4em}.tag{display:inline-block;padding:.05em .28em;background:#e7eff6;margin:.15em}.matrix{margin-block:.35em}.matrix td{min-width:4ch}@media(max-width:800px){.lanes,.tiles{grid-template-columns:1fr}}`;

function layout(title, body) {
  return `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${h(title)}</title><style>${css}</style><body>${body}</body></html>\n`;
}

function img(asset, legend) {
  const title = h(legend);
  if (!usable(asset)) return `<p class="failed">${title}：无可审图像 · ${h(asset?.unavailable)}</p>`;
  const file = h(asset.file);
  return `<figure><a href="${file}"><img src="${file}" width="${asset.size[0]}" height="${asset.size[1]}" loading="lazy" alt="${title}"></a><figcaption>${title}${asset.outside ? ' · 发出框超出 PDF 可见页，PNG 只包含可见部分' : ''}</figcaption></figure>`;
}

function v3Card(row) {
  const { id, caption, body, subpanels } = row;
  const fragments = (entries, title, showText = false) => entries.length ?
    `<details><summary>${h(title)}（${entries.length}）</summary><div class="parts">${entries.map((r, i) =>
      `<div>${img(r.image ?? r, `${title} ${i + 1}${r.label ? ` · ${r.label}` : ''}`)}${showText ? `<pre>${h(r.text)}</pre>` : ''}</div>`).join('')}</div></details>` : '';
  return `<article id="v3-${id}"><h3>CLI #${id} · ${h(row.kind)} ${h(row.label)}${body ? '' : ' · 独立题注'}</h3>
    ${body ? img(body.image, 'v3 发出主体总框 · PDF 实裁') + (body.parts.length > 1 ? fragments(body.parts, '发出主体分框') : '') : '<p>没有发出主体，因此没有同链。</p>'}
    ${img(caption.image, 'v3 发出题注总框 · PDF 实裁')}<pre>${h(caption.text)}</pre>
    ${fragments(caption.parts, '发出题注分框', true)}${fragments(subpanels, '发出子图')}</article>`;
}

function pluginCard(row) {
  return `<article id="plugin-${h(row.id)}"><h3>插件 #${h(row.id)} · ${h(row.kind)}</h3>${img(row.image, '冻结插件首轮原生 PNG（原样校验）')}
    ${row.captions.length ? row.captions.map(c => `<p>披露题注 #${h(c.id)}</p><pre>${h(c.text ?? '插件未披露题注文字')}</pre>`).join('') : '<p>插件未披露关联题注。</p>'}</article>`;
}

function endpoint(assignment, lane, stream) {
  if (!assignment) return '—';
  const { output, bodyIoU, captionIoU } = assignment;
  const caption = output.caption !== undefined;
  const object = output.object !== null && output.object !== undefined;
  const id = lane === 'v3' ? stream === 'caption' ? output.caption : output.object : output.object;
  const label = `${object ? `主体#${output.object}` : ''}${object && caption ? ' / ' : ''}${caption ? `题注#${output.caption}` : ''}`;
  const link = id === undefined || id === null ? h(label) : `<a href="#${lane}-${h(id)}">${h(label)}</a>`;
  return `${link}<small> (${[stream !== 'caption' ? bodyIoU.toFixed(3) : '', stream !== 'body' ? captionIoU.toFixed(3) : ''].filter(Boolean).join(' / ')})</small>`;
}

function referenceMap(page) {
  if (!usable(page.original)) return img(page.original, '原页');
  if (!page.targets.length || page.geometry.rotate !== 0) return img(page.original, page.reason ? '授权补充页 · PDF 实栅格' : '已封原页');
  const [x0, , , y1] = page.geometry.crop;
  const [w, hPt] = page.geometry.points;
  const boxes = page.targets.flatMap(t => [t.ref.rect, t.ref.captionRect].map(([l, b, r, top], i) =>
    `<g><title>${h(t.label)} ${i ? '题注' : '主体'}</title><rect x="${l - x0}" y="${y1 - top}" width="${r - l}" height="${top - b}" fill="none" stroke="${i ? '#ba4b00' : '#006cb0'}" stroke-width="1.2"/></g>`));
  return `<figure><a href="${h(page.original.file)}"><svg viewBox="0 0 ${w} ${hPt}" width="${w}" height="${hPt}" role="img" aria-label="已封原页，仅叠加真值框定位"><image href="${h(page.original.file)}" width="${w}" height="${hPt}" preserveAspectRatio="none"/>${boxes.join('')}</svg></a><figcaption>已封原页，蓝框定位真值主体，橙框定位真值题注；仅定位，不是输出 PNG。点击打开未画框原图。</figcaption></figure>`;
}

function targetCard(t, judgment) {
  const matrix = Object.entries(t.assignments).map(([threshold, row]) => ['v3', 'plugin'].map(lane =>
    `<tr><td>${h(lane === 'v3' ? 'v3' : '插件')}</td><td>${threshold}</td>${['body', 'caption', 'pair'].map(stream =>
      `<td>${endpoint(lane === 'v3' ? row[stream] : t.plugin[threshold][stream], lane, stream)}</td>`).join('')}</tr>`).join('')).join('');
  const audit = judgment ? `<p class="note">手工：${h(fields.map(f => `${f}=${judgment[f]}`).join('；'))}；子图=${h(judgment.hierarchy)}；主体 #${h(judgment.bodyId || '—')}；题注 #${h(judgment.captionId || '—')}</p>
    <p>观察：${h(judgment.note)} · 问题：${h(judgment.issues || '无记录')}</p>` : '<p>实物未判，不计通过。</p>';
  const prior = t.pluginAudit;
  const priorPng = (prior?.body_ids ?? '').split('|').map(id => id.trim()).filter(Boolean)
    .map(id => `<a href="#plugin-${h(id)}">#${h(id)}</a>`).join('、');
  const old = prior ? `<p class="note">插件原纸签 ${priorPng}：主体 ${h(prior.body)}；题注框 ${h(prior.caption_visual)}；披露文字 ${h(prior.caption_text)}；归属 ${h(prior.link)}。${h(prior.note)}</p>` : '';
  return `<article id="target-${h(t.label)}"><h3>${h(t.label)} · ${h(t.kind)}</h3><p>${t.tags.map(x => `<span class="tag">${h(x)}</span>`).join('')}</p>
    <p>${h(t.paperObservation)}</p><pre>${h(t.ref.text)}</pre><table class="matrix"><thead><tr><th>产品</th><th>IoU</th><th>独立主体</th><th>独立题注</th><th>同链</th></tr></thead><tbody>${matrix}</tbody></table>
    ${t.changes.length ? `<p>分数变动：${h(t.changes.join('；'))}</p>` : ''}${old}${audit}</article>`;
}

function pageHtml(page, audits) {
  const title = `${page.alias} · 物理第 ${page.pageIndex + 1} 页`;
  const noV3 = page.status === 'empty' ? 'CLI 成功，未发出任何记录。' : `未观测或运行失败（${page.status}），不能当成空页。`;
  const noPlugin = page.pluginStatus === 'empty' ? '插件首轮已观测，无发出。' : `冻结插件本页没有样本可展示（${page.pluginStatus}）。`;
  const audit = audits?.pages.get(page.alias);
  return layout(title, `<nav><a href="index.html">返回索引</a></nav><h1>${h(title)}</h1><p>零基页码 ${page.pageIndex} · SHA-256 ${h(page.sha256)}</p>
    <p>${page.reason ? `评分外补充页：${h(page.reason)}` : page.targets.length ? '冻结完整计分页。' : '冻结空负页。'} ${h(page.paperUncertainty)}</p>
    ${audit ? `<p class="note">页审查：${h(audit.review)} · ${h(audit.note)} <small>${h(audit.outputs)}</small></p>` : ''}
    <div class="tiles"><section><h2>原页</h2>${referenceMap(page)}</section><section><h2>真值与几何分派</h2>
    <p>按实际输出 ID 跳转。相同印刷编号、独立主体和独立题注命中，都不证明它们组成正确同链。</p>
    ${page.targets.map(t => targetCard(t, audits?.targets.get(key(page.alias, t.label)))).join('') || '<p>该页没有计分目标。</p>'}</section></div>
    <div class="lanes"><section><h2>v3 正式发出 · ${h(page.status)}</h2>${page.v3.map(v3Card).join('') || `<p>${h(noV3)}</p>`}</section>
    <section><h2>冻结插件首轮 · ${h(page.pluginStatus)}</h2>${page.plugin.map(pluginCard).join('') || `<p>${h(noPlugin)}</p>`}</section></div>`);
}

function comparator(pages) {
  let substantive = 0, bilingual = 0, targets = 0, languages = 0;
  for (const page of pages) for (const t of page.targets) {
    const prior = t.pluginAudit;
    if (!prior) continue;
    targets++;
    if (prior.serious === 'no' && prior.link === 'correct' && prior.body_ids && !prior.body_ids.includes('|') &&
      prior.body === 'intact' && prior.caption_visual === 'complete' && ['exact', 'no_substantive_loss'].includes(prior.caption_text)) substantive++;
    const lang = t.pluginLanguages;
    if (lang) {
      languages++;
      if (['cn_visual', 'en_visual', 'cn_text', 'en_text'].every(k => lang[k] === 'ok') &&
        lang.visual_order === lang.text_order && t.tags.includes(lang.visual_order)) bilingual++;
    }
  }
  return { substantive: { hits: substantive, total: targets }, bilingual: { hits: bilingual, total: languages } };
}

function indexHtml(manifest, manifestSha, audits) {
  const links = manifest.pages.map(p => {
    const tags = new Set(p.targets.flatMap(t => t.tags));
    const changed = p.targets.filter(t => t.changes.length).length;
    return `<tr><td><a href="${h(p.alias)}.html">${h(p.alias)}</a></td><td>${p.pageIndex + 1}</td><td>${p.reason ? '评分外' : p.targets.length || '空负'}</td>
      <td>${p.v3.length} · ${h(p.status)}</td><td>${p.plugin.length} · ${h(p.pluginStatus)}</td><td>${changed}</td><td>${h([...tags].join('、') || p.reason || '')}</td>
      <td>${h(audits?.pages.get(p.alias)?.review ?? '未判')}</td></tr>`;
  }).join('');
  const rollup = audits ? `<p>v3 同链实物（不要求子框）${audits.summary.substantive.hits}/${audits.summary.substantive.total}；含子框严格完整 ${audits.summary.strictComplete.hits}/${audits.summary.strictComplete.total}；双语完整 ${audits.summary.bilingual.hits}/${audits.summary.bilingual.total}；子图层级 ${audits.summary.hierarchy.hits}/${audits.summary.hierarchy.total}。<a href="audit-summary.local.json">审查汇总</a></p>` : '<p>尚未加载手工审查记录，不计实物通过。</p>';
  const old = comparator(manifest.pages);
  const prior = old.substantive.total ? `<p>冻结插件历史纸签：同链实物 ${old.substantive.hits}/${old.substantive.total}；双语图与披露文字均完整 ${old.bilingual.hits}/${old.bilingual.total}。插件纸签的题注视觉依据是披露框；子图核查不在其历史通过门槛内。</p>` : '';
  return layout('Detection v3 视觉审查', `<h1>Detection v3 视觉审查</h1><p>正式运行 ${h(manifest.runId)} · 收据 ${h(manifest.receiptSha256)}</p>
    <p>冻结 ${manifest.counts.scoredPages} 页 / ${manifest.counts.targets} 目标，含 ${manifest.counts.negativePages} 空负页；额外授权页只作定性诊断。</p>
    <p>插件展示首轮实际保存的原生 PNG。v3 CLI 发出的是结构化几何与题注文字；本包以同一正式 PDF ${manifest.dpi} DPI 实裁，不称作 CLI 自带 PNG。已封原页按校验值复用。原页真值框仅定位。插件纸签来自已签账本；旧原生和 v2 未在本次复查实物。</p>
    ${prior}${rollup}<p><a href="assets/manifest.local.json">资产与正式来源清单</a> <small>${h(manifestSha)}</small></p>
    <table><thead><tr><th>页</th><th>物理页</th><th>目标数</th><th>v3 发出</th><th>插件发出</th><th>有分数变动的目标</th><th>重点</th><th>手工审查</th></tr></thead><tbody>${links}</tbody></table>`);
}

export function visualRoot(name = 'v3-visual-audit') {
  assert(/^v3-visual-audit(?:-[a-z0-9]+)*$/u.test(name), 'output must be a v3-visual-audit[-name] directory directly in build/');
  return join(repo, 'build', name);
}

export function readManifest(root, sha256) {
  assert.equal(realpathSync(root), root, 'symlinked visual audit directory');
  return pinnedJson(join(root, 'assets/manifest.local.json'), sha256);
}

function tsv(filename, columns, hash) {
  const bytes = pin(filename, hash);
  const [header, ...lines] = bytes.toString('utf8').trimEnd().split(/\r?\n/u);
  assert.deepEqual(header.split('\t'), columns, `invalid header: ${filename}`);
  return lines.filter(s => s.trim()).map(line => {
    const cells = line.split('\t');
    assert.equal(cells.length, columns.length, `invalid TSV row: ${line}`);
    return Object.fromEntries(columns.map((k, i) => [k, cells[i]]));
  });
}

function by(rows, fn) {
  const map = new Map(rows.map(r => [fn(r), r]));
  assert.equal(map.size, rows.length, 'duplicate manual review key');
  return map;
}

function allAssets(p) {
  return [p.original, ...p.plugin.map(x => x.image), ...p.v3.flatMap(v => [v.body?.image, ...(v.body?.parts ?? []), v.caption.image,
    ...v.caption.parts.map(x => x.image), ...v.subpanels.map(x => x.image)])].filter(usable);
}

export function reviewed(root, manifest, manifestSha, targetFile, targetSha, pageFile, pageSha) {
  const targetRows = by(tsv(targetFile, targetCols, targetSha), t => key(t.page, t.target));
  const pageRows = by(tsv(pageFile, pageCols, pageSha), p => p.page);
  const totals = { substantive: { hits: 0, total: 0, unjudged: 0 }, strictComplete: { hits: 0, total: 0, unjudged: 0 },
    bilingual: { hits: 0, total: 0, unjudged: 0 }, hierarchy: { hits: 0, total: 0, unjudged: 0 },
    negative: { hits: 0, total: 0, unjudged: 0 }, pages: { reviewed: 0, total: manifest.pages.length },
    roles: Object.fromEntries([...roles].map(r => [r, 0])) };
  const record = (metric, pass, unknown) => { const r = totals[metric]; r.total++; r.hits += Number(pass); r.unjudged += Number(unknown); };
  const hashes = new Map();
  for (const p of manifest.pages) {
    for (const a of allAssets(p)) {
      if (hashes.has(a.file)) { assert.equal(hashes.get(a.file), a.sha256); continue; }
      const file = join(root, a.file);
      assert(contained(join(root, 'assets'), file), 'asset outside report directory');
      pin(file, a.sha256);
      hashes.set(a.file, a.sha256);
    }
    const v3 = by(p.v3, x => String(x.id));
    const page = pageRows.get(p.alias);
    if (page) assert(['reviewed', 'unjudged'].includes(page.review) && page.note.trim(), `invalid page judgment: ${p.alias}`);
    const labels = new Map(tokens(page?.outputs).map(token => {
      const [id, role, ...rest] = token.split(':');
      assert(v3.has(id) && roles.has(role) && !rest.length, `invalid output disposition ${p.alias}/${token}`);
      return [id, role];
    }));
    assert.equal(labels.size, tokens(page?.outputs).length, 'duplicate output disposition');
    for (const id of v3.keys()) totals.roles[labels.get(id) ?? 'unjudged']++;
    const isReviewed = page?.review === 'reviewed';
    if (isReviewed) {
      assert(usable(p.original) && labels.size === v3.size && ![...labels.values()].includes('unjudged'), `incomplete reviewed page ${p.alias}`);
      totals.pages.reviewed++;
    }
    if (!p.reason && !p.targets.length) record('negative', isReviewed && p.status === 'empty' && !v3.size, !isReviewed);
    const linked = new Set();
    const pngIds = new Set(p.plugin.filter(x => usable(x.image)).map(x => x.id));
    for (const t of p.targets) {
      const row = targetRows.get(key(p.alias, t.label));
      const bilingual = t.ref.bilingual;
      const hierarchy = panelWitness(t);
      if (!row) {
        assert(!isReviewed, `missing target judgment for reviewed page ${p.alias}/${t.label}`);
        record('substantive', false, true);
        record('strictComplete', false, true);
        if (bilingual) record('bilingual', false, true);
        if (hierarchy) record('hierarchy', false, true);
        continue;
      }
      assert(row.note.trim() && fields.every(f => states.has(row[f])) && (hierarchy ? states.has(row.hierarchy) : row.hierarchy === 'na'),
        `invalid judgments at ${p.alias}/${t.label}`);
      const problems = tokens(row.issues);
      assert(problems.every(i => issues.has(i)), `unknown issue ${row.issues}`);
      const body = v3.get(row.bodyId), cap = v3.get(row.captionId);
      if (row.bodyId) assert(body?.body, 'body ID not present on this page');
      if (row.captionId) assert(cap, 'caption ID not present on this page');
      if (['pass', 'fail'].includes(row.body)) assert(usable(body?.body?.image) && usable(p.original), 'no body visual evidence');
      if (['pass', 'fail'].includes(row.captionVisual)) assert(usable(cap?.caption.image) && usable(p.original), 'no caption visual evidence');
      if (['pass', 'fail'].includes(row.captionText)) assert(cap, 'no actual caption text');
      if (row.body === 'pass') assert(body.body.parts.every(usable), 'body parts were not all available');
      if (row.captionVisual === 'pass') assert(cap.caption.parts.every(s => usable(s.image)), 'caption parts were not all available');
      if (row.link === 'pass') {
        assert(body && body === cap && labels.get(row.bodyId) === 'target' && !linked.has(row.bodyId), 'no unique manually linked same emitted entry');
        linked.add(row.bodyId);
      }
      if (row.hierarchy === 'pass') assert(body?.subpanels.length >= 2 && body.subpanels.every(s => usable(s.image)), 'no child-panel visual evidence');
      assert(tokens(row.pluginPngIds).every(id => pngIds.has(id)), 'reviewed plugin PNG ID is not verified here');
      const dims = fields.map(f => row[f]);
      const substantive = dims.every(s => s === 'pass') && !problems.some(i => !i.startsWith('panel-'));
      const strict = substantive && problems.length === 0 && (!hierarchy || row.hierarchy === 'pass');
      const bilingualPass = row.captionVisual === 'pass' && row.captionText === 'pass';
      record('substantive', substantive, dims.includes('unjudged'));
      record('strictComplete', strict, dims.includes('unjudged') || hierarchy && row.hierarchy === 'unjudged');
      if (bilingual) record('bilingual', bilingualPass, [row.captionVisual, row.captionText].includes('unjudged'));
      if (hierarchy) record('hierarchy', row.hierarchy === 'pass', row.hierarchy === 'unjudged');
    }
  }
  assert([...pageRows.keys()].every(id => manifest.pages.some(p => p.alias === id)), 'unexpected audited page');
  const known = new Set(manifest.pages.flatMap(p => p.targets.map(t => key(p.alias, t.label))));
  assert([...targetRows.keys()].every(id => known.has(id)), 'unexpected audited target');
  assert.deepEqual([totals.substantive.total, totals.strictComplete.total, totals.bilingual.total, totals.hierarchy.total, totals.negative.total],
    ['targets', 'targets', 'bilingualReference', 'multiPanelWitness', 'negativePages'].map(k => manifest.counts[k]));
  const summary = { schema: 1, runId: manifest.runId, receiptSha256: manifest.receiptSha256, manifestSha, targetSha, pageSha, ...totals };
  return { targets: targetRows, pages: pageRows, summary };
}

export function writeLedgers(root, stem, targets, pages) {
  const write = (kind, columns, rows) => {
    const value = `${columns.join('\t')}\n${rows.map(r => columns.map(k => r[k] ?? '').join('\t')).join('\n')}\n`;
    writeFileSync(join(root, `${kind}.${stem}.tsv`), value, { flag: 'wx' });
    return digest(value);
  };
  return { targets: write('targets', targetCols, targets), pages: write('pages', pageCols, pages) };
}

export function publish(folder, manifest, manifestSha, audits) {
  writeFileSync(join(folder, 'index.html'), indexHtml(manifest, manifestSha, audits));
  for (const p of manifest.pages) writeFileSync(join(folder, `${p.alias}.html`), pageHtml(p, audits));
  if (audits) {
    const summary = JSON.stringify(audits.summary, null, 2) + '\n';
    writeFileSync(join(folder, 'audit-summary.local.json'), summary);
    return digest(summary);
  }
  writeLedgers(folder, 'template', manifest.pages.flatMap(p => p.targets.map(t => ({ page: p.alias, target: t.label,
    body: 'unjudged', captionVisual: 'unjudged', captionText: 'unjudged', link: 'unjudged', hierarchy: panelWitness(t) ? 'unjudged' : 'na' }))),
  manifest.pages.map(p => ({ page: p.alias, review: 'unjudged' })));
}

if (isEntry(import.meta.url)) {
  const [manifestSha, targetFile, targetSha, pageFile, pageSha, flag, outputName, ...more] = process.argv.slice(2);
  assert(!more.length && [manifestSha, targetSha, pageSha].every(sha) && targetFile && pageFile &&
    (flag === undefined || flag === '--out' && outputName),
  'usage: node benchmark/detection-v3/visual-report.mjs <manifest SHA> <hand-targets TSV> <TSV SHA> <hand-pages TSV> <TSV SHA> [--out <name>]');
  const root = visualRoot(outputName);
  const manifest = readManifest(root, manifestSha);
  const judgments = reviewed(root, manifest, manifestSha, targetFile, targetSha, pageFile, pageSha);
  console.log(JSON.stringify({ summarySha256: publish(root, manifest, manifestSha, judgments), ...judgments.summary }));
}
