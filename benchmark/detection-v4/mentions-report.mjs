import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { digest } from '../detection-v3/custody.mjs';
import { out } from './mentions-source.mjs';

const escape = value => String(value).replace(/[&<>"']/gu, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const ratio = value => value === null ? '—' : `${(value * 100).toFixed(1)}%`;
const point = value => value.toFixed(2);
const boxText = box => box.map(point).join(', ');
const linkTo = (id, text) => `<a href="#${escape(id)}">${escape(text)}</a>`;

function metricRow(label, m) {
  return `<tr><th scope="row">${escape(label)}</th><td>${m.goldLinks}</td><td>${m.predictedLinks}</td><td>${m.truePositives}</td><td>${m.falsePositives}</td><td>${m.falseNegatives}</td><td>${ratio(m.precision)}</td><td>${ratio(m.recall)}</td><td>${m.goldWithNoDetectedTarget}</td><td>${ratio(m.exactSurfacePrecision)}</td><td>${ratio(m.exactSurfaceRecall)}</td><td>${m.positiveMatchesWithExactVisibleSentence}/${m.truePositives}</td><td>${m.negativeControlFalsePositives}/${m.negativeControls}</td></tr>`;
}

function rect(box, type, id, label) {
  const [x0, y0, x1, y1] = box;
  return `<a href="#${escape(id)}" class="${type}"><rect x="${point(x0)}" y="${point(y0)}" width="${point(x1 - x0)}" height="${point(y1 - y0)}"><title>${escape(label)}</title></rect></a>`;
}

function renderPage(page, metrics) {
  const image = readFileSync(join(out, 'source', `${page.key}.png`));
  assert.equal(digest(image), page.sourceImageSha256, `${page.key}: frozen source PDF image was changed`);
  const byAnnotation = new Map();
  for (const link of page.links) {
    if (!byAnnotation.has(link.annotationId)) byAnnotation.set(link.annotationId, []);
    byAnnotation.get(link.annotationId).push(link);
  }
  const gold = [];
  const rows = [];
  for (const a of page.annotations) {
    const links = byAnnotation.get(a.id) ?? [];
    const type = links.length ? links.every(l => l.predictionId) ? 'gold' : 'miss' : 'negative';
    gold.push(...a.geometry.rects.map(box => rect(box, type, a.id, `${a.text} ${a.targets.join(', ') || '(negative control)'}`)));
    const result = links.length ? links.map(l => l.predictionId
      ? `${escape(l.target)} → ${linkTo(l.predictionId, 'matched')}; surface: ${l.surface}; context: ${l.context}`
      : `<span class="error">${escape(l.target)} → ${l.targetDetected ? 'not linked at this position' : 'target not detected'}</span>`).join('<br>') : 'Negative control; no body link expected.';
    const location = `${a.geometry.rects.map(boxText).join(' / ')}; PDF block ${a.block}, line ${a.line} (zero-based)`;
    rows.push(`<tr id="${a.id}"><th scope="row"><span class="chip ${type}">${escape(a.text)}</span></th><td>${escape(a.sentence)}<details><summary>PDF text and locations</summary><code>${escape(location)}</code><pre>${escape(a.sourceLines.join('\n'))}</pre></details></td><td>${result}</td></tr>`);
  }
  const predictions = [];
  const predictedBoxes = [];
  for (const p of page.evaluated) {
    const type = p.status === 'true-positive' ? 'prediction' : 'error';
    predictedBoxes.push(rect(p.matchBox, type, p.id, `${p.matchText} → ${p.itemId} (${p.status})`));
    predictions.push(`<tr id="${p.id}"><th scope="row"><span class="chip ${type}">${escape(p.matchText)}</span><br><code>${escape(boxText(p.matchBox))}</code></th><td>${escape(p.contextSentence)}</td><td>${escape(p.itemLabel ?? 'unlabeled')} <code>${escape(p.itemId)}</code>, p. ${escape(p.itemPage)}<br>${escape(p.status)}${p.annotationId ? ` (${linkTo(p.annotationId, 'nearby truth')})` : ''}</td></tr>`);
  }
  return `<section id="${page.key}"><h2>${page.key} · ${page.cohort} · ${page.language}</h2>
<p>Physical page ${page.page}, ${metrics.truePositives} matched / ${metrics.goldLinks} gold / ${metrics.predictedLinks} emitted. PDF SHA-256: <code>${page.pdfSha256}</code>.</p>
<div class="page"><svg viewBox="0 0 ${page.width} ${page.height}" width="${page.width}" height="${page.height}" role="img" aria-label="Original PDF page ${page.page}; links jump to annotations">
<image href="data:image/png;base64,${image.toString('base64')}" width="${page.width}" height="${page.height}"/><g class="gold-layer">${gold.join('')}</g><g class="prediction-layer">${predictedBoxes.join('')}</g></svg></div>
<details><summary>Complete source-page transcription (layout order)</summary><pre>${escape(page.layout)}</pre></details>
<h3>Manual truth and negative controls</h3><table><thead><tr><th>Source phrase</th><th>Visible source sentence</th><th>Expected target and result</th></tr></thead><tbody>${rows.join('\n')}</tbody></table>
<h3>Every emitted mention on this page</h3>${predictions.length ? `<table><thead><tr><th>Detected phrase and box</th><th>Detected context</th><th>Linked item and result</th></tr></thead><tbody>${predictions.join('\n')}</tbody></table>` : '<p>No emitted mentions.</p>'}
<p><a href="#top">Back to summary</a></p></section>`;
}

export function renderMentions(pages, summary) {
  const metrics = [metricRow('All pages', summary.overall), ...Object.entries(summary.byLanguage).map(([language, m]) => metricRow(language, m)),
    ...Object.entries(summary.byCohort).map(([cohort, m]) => metricRow(cohort, m))].join('\n');
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Public Dev figure/table body mention audit</title>
<style>
:root{color-scheme:light;font:16px/1.5 system-ui,sans-serif;background:#f2f5f6;color:#202832}body{margin:2rem auto;padding:0 1rem;max-width:78rem}a{color:#175693}code{overflow-wrap:anywhere}section{border-top:1px solid #b2c1cd;margin-top:2rem}table{border-collapse:collapse;width:100%;background:#fff}th,td{padding:.4rem .55rem;border:1px solid #cfd9e0;vertical-align:top;text-align:left}thead th{background:#e9f1f6}.numbers{overflow:auto}.numbers td{text-align:right}.page{background:#d9e2ea;display:flex;justify-content:center;margin:1rem 0;padding:.75rem}.page svg{width:min(100%,700px);height:auto;background:white}.page rect{fill:currentColor;fill-opacity:.09;stroke:currentColor;stroke-width:1.45;vector-effect:non-scaling-stroke}.page .prediction-layer rect{stroke-dasharray:3 2;fill:none}.page rect:hover{fill-opacity:.24;stroke-width:3}.gold{color:#187e48}.miss{color:#9c5000}.negative{color:#7025a3}.prediction{color:#165cb6}.error{color:#b12430}.chip{font-weight:650}.layer-controls{position:sticky;top:0;z-index:1;padding:.45rem;background:#f2f5f6;box-shadow:0 1px 4px #97a5ae}body:has(#hide-gold:checked) .gold-layer,body:has(#hide-predictions:checked) .prediction-layer{display:none}tr:target{outline:3px solid #f1a21e}pre{white-space:pre-wrap;overflow-wrap:anywhere}summary{cursor:pointer}h2,tr{scroll-margin-top:3.5rem}
section{scroll-margin-top:3.5rem}@media(max-width:64rem){.layer-controls{position:static}}
</style></head><body id="top"><h1>Public Dev figure/table body mention audit</h1>
<p>${escape(summary.method)} ${summary.samplePages} pages across ${summary.samplePapers} papers. All pages, page images and overlays are embedded; no network is used.</p>
<p>${escape(summary.targetPolicy)}</p><p>${escape(summary.matchPolicy)} ${escape(summary.contextPolicy)}</p>
<p><a href="summary.json">Machine-readable scores</a> · <a href="truth.json">Frozen truth</a> · Truth SHA-256 <code>${summary.truthSha256}</code></p>
<div class="numbers"><table><thead><tr><th>Public sample</th><th>Gold</th><th>Emitted</th><th>TP</th><th>FP</th><th>FN</th><th>Precision</th><th>Recall</th><th>Gold with absent item</th><th>Exact surface P</th><th>Exact surface R</th><th>Exact context / TP</th><th>Control FP / control spans</th></tr></thead><tbody>${metrics}</tbody></table></div>
<p>Null rates (—) have a zero denominator. The two surface rates treat each incomplete/overlong phrase as a missed exact match. Control FPs count emitted links overlapping marked controls, not a false-positive rate.</p>
<nav aria-label="Sample pages">${pages.map(p => linkTo(p.key, p.key)).join(' · ')}</nav>
<div class="layer-controls">Solid: <span class="gold">matched gold</span> / <span class="miss">missed gold</span> / <span class="negative">negative control</span>; dashed: <span class="prediction">matched prediction</span> / <span class="error">false positive</span>. <label><input id="hide-gold" type="checkbox"> Hide solid</label> <label><input id="hide-predictions" type="checkbox"> Hide dashed</label></div>
${pages.map((page, i) => renderPage(page, summary.pages[i])).join('\n')}
</body></html>\n`;
}
