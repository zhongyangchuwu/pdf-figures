import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { json } from '../detection-audit/dev30-sample.mjs';
import { digest, isEntry, paperFile, repo } from '../detection-v3/custody.mjs';
import { out, truthFile } from './mentions-source.mjs';
import { renderMentions } from './mentions-report.mjs';

const frozenTruth = 'de501415116cf4efcac43856c54cce6fe8c7e2dc07562998413c319963fb3296';
const indexDir = join(repo, 'build/v4/index-sample');

function number(text) {
  if (/^\d+$/u.test(text)) return Number(text);
  if (!/^(?=[ivxlcdm]+$)m{0,4}(?:cm|cd|d?c{0,3})(?:xc|xl|l?x{0,3})(?:ix|iv|v?i{0,3})$/u.test(text)) return null;
  const values = { i: 1, v: 5, x: 10, l: 50, c: 100, d: 500, m: 1000 };
  return [...text].reduce((n, c, i) => n + (values[c] < values[text[i + 1]] ? -1 : 1) * values[c], 0);
}

function canonicalTarget(item) {
  const kind = item.kind === 'figure' ? 'fig' : 'table';
  const label = item.label?.normalize('NFKC').trim().toLowerCase() ?? '';
  const parsed = /^(?:(extended\s+data|supplementary|supplemental)\s+)?(figures?|figs?\.?|tables?|[图圖表])\s*(s?)(\d+|[ivxlcdm]+)(?:[a-z])?(?=$|[\s.:()])/u.exec(label);
  if (parsed) {
    const [, qualifier, noun, supplement, numeral] = parsed;
    if ((noun.startsWith('tab') || noun === '表') !== (kind === 'table')) return null;
    const n = number(numeral);
    if (!n) return null;
    const namespace = qualifier?.startsWith('extended') ? 'extended-' : qualifier || supplement ? 'supplementary-' : '';
    return `${kind}-${namespace}${n}`;
  }
  const id = /^(fig|tab|table)-(?:(extended(?:-data)?|supplementary|supplemental)-)?(s?)(\d+|[ivxlcdm]+)(?:-p\d+(?:-\d+)?)?$/u.exec(item.id.toLowerCase());
  if (!id || (id[1] === 'fig') !== (kind === 'fig')) return null;
  const n = number(id[4]);
  const namespace = id[2]?.startsWith('extended') ? 'extended-' : id[2] || id[3] ? 'supplementary-' : '';
  return n ? `${kind}-${namespace}${n}` : null;
}

const area = ([x0, y0, x1, y1]) => (x1 - x0) * (y1 - y0);
const intersection = (a, b) => Math.max(0, Math.min(a[2], b[2]) - Math.max(a[0], b[0])) *
  Math.max(0, Math.min(a[3], b[3]) - Math.max(a[1], b[1]));
const hull = boxes => [Math.min(...boxes.map(b => b[0])), Math.min(...boxes.map(b => b[1])),
  Math.max(...boxes.map(b => b[2])), Math.max(...boxes.map(b => b[3]))];

function evidenceGeometry(annotation) {
  const lines = new Map();
  for (const { line, spanBox } of annotation.boxes) {
    if (!lines.has(line)) lines.set(line, []);
    lines.get(line).push(spanBox);
  }
  const rects = [...lines.values()].map(hull);
  return { rects, envelope: hull(rects), height: Math.max(...rects.map(r => r[3] - r[1])) };
}

function proximity(box, { rects, envelope, height }) {
  // Do not accept a whole sentence or paragraph rectangle around one small citation.
  if (box[2] - box[0] > envelope[2] - envelope[0] + 2 * height || box[3] - box[1] > envelope[3] - envelope[1] + height) return 0;
  const overlap = rects.reduce((sum, rect) => sum + intersection(box, rect), 0);
  const goldArea = rects.reduce((sum, rect) => sum + area(rect), 0);
  return Math.min(1, overlap / Math.min(area(box), goldArea));
}

function normalized(text) {
  return text.normalize('NFKC').replace(/(\p{Ll})-\s+(?=\p{Ll})/gu, '$1')
    .replace(/[‐‑‒–—−]/gu, '-').replace(/[‘’]/gu, "'").replace(/[“”]/gu, '"')
    .replace(/。/gu, '.').replace(/[\s\u00ad\u200b]/gu, '').toLowerCase();
}

function contextStatus(expected, actual) {
  const visibleSentence = value => normalized(value).replace(/^\.{3}|\.{3}$/gu, '').replace(/[.:!?]$/u, '');
  const gold = visibleSentence(expected);
  const pred = visibleSentence(actual);
  if (!pred) return 'missing';
  if (gold === pred) return 'exact';
  if (gold.includes(pred)) return 'truncated';
  if (pred.includes(gold)) return 'extra';
  return 'different';
}

function containsCitationPart(text, part) {
  for (let i = text.indexOf(part); i >= 0; i = text.indexOf(part, i + 1)) {
    if (/\d$/u.test(text.slice(0, i)) && /^\d/u.test(part)) continue;
    if (/\d$/u.test(part) && /^\d/u.test(text.slice(i + part.length))) continue;
    return true;
  }
  return false;
}

function lexicalStatus(expected, actual) {
  const gold = normalized(expected);
  const pred = normalized(actual).replace(/^[([]+|[).,;:\]]+$/gu, '');
  if (!/\d/u.test(pred) && !/^(?:fig(?:ure)?\.?|table|[图圖表])[ivxlcdm]+$/u.test(pred)) return 'different';
  if (gold === pred) return 'exact';
  if (/(?:fig(?:ure)?\.?|table)[ivxlcdm]+$/u.test(gold)) return 'different';
  if (containsCitationPart(gold, pred)) return 'truncated';
  if (containsCitationPart(pred, gold)) return 'extra';
  return 'different';
}

function validBox(value) {
  return Array.isArray(value) && value.length === 4 && value.every(Number.isFinite) && value[0] < value[2] && value[1] < value[3];
}

function readIndex(page) {
  const file = paperFile(page.paper, 'json');
  const bytes = readFileSync(join(indexDir, file));
  const index = JSON.parse(bytes);
  assert.equal(index.schemaVersion, '1.0', file);
  assert.equal(index.docHash, page.pdfSha256, `${file}: not the frozen public PDF`);
  assert(Array.isArray(index.items) && Array.isArray(index.pages), file);
  return { index, input: { file, sha256: digest(bytes), engineVersion: index.engineVersion } };
}

function predictionsFor(page, index) {
  const meta = index.pages.find(p => p.page === page.page);
  assert(meta && meta.rotation === 0, `${page.key}: missing or rotated index page`);
  assert(Math.abs(meta.width - page.width) <= 0.10 && Math.abs(meta.height - page.height) <= 0.10,
    `${page.key}: Poppler/inference CropBox dimensions differ (${page.width}, ${page.height}) vs (${meta.width}, ${meta.height})`);
  const available = new Set();
  const predictions = [];
  for (const item of index.items) {
    assert(typeof item.id === 'string' && ['figure', 'table'].includes(item.kind) && Array.isArray(item.mentions), page.key);
    const target = canonicalTarget(item);
    if (target) available.add(target);
    for (const mention of item.mentions) {
      if (mention.page !== page.page) continue;
      assert(typeof mention.matchText === 'string' && typeof mention.contextSentence === 'string' && validBox(mention.matchBox),
        `${page.key}, ${item.id}: invalid mention`);
      predictions.push({ id: `${page.key}-pred-${predictions.length + 1}`, itemId: item.id, itemKind: item.kind, itemPage: item.page,
        itemLabel: item.label, target, matchText: mention.matchText, matchBox: mention.matchBox, contextSentence: mention.contextSentence });
    }
  }
  return { available, predictions };
}

function matchMentions(page, index) {
  const { predictions, available } = predictionsFor(page, index);
  const annotations = page.annotations.map(annotation => ({ ...annotation, geometry: evidenceGeometry(annotation) }));
  const gold = annotations.flatMap(annotation => annotation.targets.map(target => ({ annotation, target })));
  const edges = predictions.map(prediction => gold.flatMap(({ target, annotation }, i) => {
    if (prediction.target !== target) return [];
    const overlap = proximity(prediction.matchBox, annotation.geometry);
    if (overlap < 0.35 || lexicalStatus(annotation.text, prediction.matchText) === 'different') return [];
    return [{ i, quality: overlap + (lexicalStatus(annotation.text, prediction.matchText) === 'exact' ? 1 : 0) }];
  }).sort((a, b) => b.quality - a.quality || a.i - b.i));
  const matches = Array(gold.length).fill(-1);
  // Augmenting paths yield one-to-one, maximum-cardinality same-target matches.
  function assign(prediction, seen) {
    for (const { i } of edges[prediction]) {
      if (seen.has(i)) continue;
      seen.add(i);
      if (matches[i] < 0 || assign(matches[i], seen)) {
        matches[i] = prediction;
        return true;
      }
    }
    return false;
  }
  for (const [i] of predictions.entries()) assign(i, new Set());

  const linked = new Set();
  const links = gold.map(({ annotation, target }, i) => {
    const prediction = predictions[matches[i]];
    const detail = { annotationId: annotation.id, target, targetDetected: available.has(target), predictionId: prediction?.id ?? null };
    if (!prediction) return detail;
    linked.add(matches[i]);
    return { ...detail, surface: lexicalStatus(annotation.text, prediction.matchText), context: contextStatus(annotation.sentence, prediction.contextSentence) };
  });
  const evaluated = predictions.map((prediction, i) => {
    if (linked.has(i)) return { ...prediction, status: 'true-positive' };
    const controlled = annotations.find(a => !a.targets.length && a.geometry.rects.some(box => intersection(box, prediction.matchBox) / Math.min(area(box), area(prediction.matchBox)) >= 0.35));
    if (controlled) return { ...prediction, status: 'negative-control', annotationId: controlled.id };
    const nearby = annotations.find(a => a.targets.length && proximity(prediction.matchBox, a.geometry) >= 0.35);
    const reason = edges[i].length ? 'duplicate' : !nearby ? 'unverified-location' : !nearby.targets.includes(prediction.target) ? 'wrong-target' : 'wrong-surface';
    return { ...prediction, status: reason, ...(nearby ? { annotationId: nearby.id } : {}) };
  });
  return { ...page, annotations, evaluated, links };
}

function counts(pages) {
  const links = pages.flatMap(page => page.links);
  const predictions = pages.flatMap(page => page.evaluated);
  const tp = links.filter(link => link.predictionId !== null).length;
  const nExactSurface = links.filter(link => link.surface === 'exact').length;
  const nExactContext = links.filter(link => link.context === 'exact').length;
  const ratio = (n, d) => d ? n / d : null;
  return {
    goldLinks: links.length, predictedLinks: predictions.length, truePositives: tp,
    falsePositives: predictions.length - tp, falseNegatives: links.length - tp,
    precision: ratio(tp, predictions.length), recall: ratio(tp, links.length),
    goldWithNoDetectedTarget: links.filter(link => !link.targetDetected).length,
    negativeControls: pages.reduce((n, page) => n + page.annotations.filter(a => !a.targets.length).length, 0),
    negativeControlFalsePositives: predictions.filter(p => p.status === 'negative-control').length,
    positiveMatchesWithExactSurface: nExactSurface, positiveMatchesWithExactVisibleSentence: nExactContext,
    exactSurfacePrecision: ratio(nExactSurface, predictions.length), exactSurfaceRecall: ratio(nExactSurface, links.length),
  };
}

function evaluateMentions() {
  const bytes = readFileSync(truthFile);
  assert.equal(digest(bytes), frozenTruth, 'audit requires the preregistered public PDF truth');
  const truth = JSON.parse(bytes);
  const indexes = new Map();
  const scored = truth.pages.map(page => {
    if (!indexes.has(page.paper)) indexes.set(page.paper, readIndex(page));
    return matchMentions(page, indexes.get(page.paper).index);
  });
  const summary = { schema: 1, truthSha256: frozenTruth, method: truth.method, targetPolicy: truth.targetPolicy, contextPolicy: truth.contextPolicy,
    matchPolicy: 'Physical page + canonical target + overlapping citation geometry + related citation text, one-to-one. Precision includes every emitted mention on the scored pages. The stricter surface metrics require full normalized citation text; sentence agreement is reported separately among matched links.',
    samplePapers: indexes.size, samplePages: scored.length, inputs: [...indexes.values()].map(({ input }) => input),
    overall: counts(scored),
    byLanguage: Object.fromEntries(['en', 'zh'].map(language => [language, counts(scored.filter(p => p.language === language))])),
    byCohort: Object.fromEntries(['Dev47', 'Dev30'].map(cohort => [cohort, counts(scored.filter(p => p.cohort === cohort))])),
    pages: scored.map(page => ({ key: page.key, paper: page.paper, page: page.page, cohort: page.cohort, language: page.language,
      ...counts([page]), links: page.links, predictions: page.evaluated })),
  };
  return { summary, html: renderMentions(scored, summary) };
}

export function verifyMentions() {
  const { summary, html } = evaluateMentions();
  assert.equal(digest(readFileSync(join(out, 'index.html'))), digest(html), 'offline mention HTML differs from replay');
  assert.equal(digest(readFileSync(join(out, 'summary.json'))), digest(json(summary)), 'mention summary differs from replay');
  return summary;
}

if (isEntry(import.meta.url)) {
  const { summary, html } = evaluateMentions();
  writeFileSync(join(out, 'index.html'), html);
  writeFileSync(join(out, 'summary.json'), json(summary));
  console.log(json({ report: join(out, 'index.html'), summary: join(out, 'summary.json'), ...summary.overall }));
}
