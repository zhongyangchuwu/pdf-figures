// SPDX-License-Identifier: AGPL-3.0-only
// Geometry projection and matching adapted from figure-lab/Adoption/Judge/metrics.mjs.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { project, scoreChecks, streams, thresholds } from './metrics.mjs';

const byStream = make => Object.fromEntries(streams.map(s => [s, make(s)]));
const byThreshold = make => Object.fromEntries(thresholds.map(t => [t, make(t)]));
const observed = status => status === 'ok' || status === 'empty';
const identifier = value => (typeof value === 'string' && value.length > 0) || Number.isInteger(value);
const knownKind = value => value === 'figure' || value === 'table';
const goodRect = r => Array.isArray(r) && r.length === 4 && r.every(Number.isFinite) && r[0] < r[2] && r[1] < r[3];

function fields(row, required, field, optional = []) {
  assert(row && typeof row === 'object' && !Array.isArray(row)
    && required.every(key => Object.hasOwn(row, key))
    && Object.keys(row).every(key => required.includes(key) || optional.includes(key)), `invalid ${field} fields`);
}

function validate(input) {
  fields(input, ['schema', 'documents'], 'input');
  assert(input.schema === 1 && Array.isArray(input.documents), 'expected geometry input schema 1');
  const ids = new Set();
  for (const [i, doc] of input.documents.entries()) {
    fields(doc, ['id', 'page_count', 'completePages', 'checks', 'pages', 'objects', 'unpaired_captions'], 'document');
    assert(identifier(doc.id) && !ids.has(doc.id), `invalid or duplicate document ID at row ${i}`);
    ids.add(doc.id);
    const onPage = page => Number.isInteger(page) && page >= 0 && page < doc.page_count;
    assert(Number.isInteger(doc.page_count) && doc.page_count > 0, `invalid physical page count in document ${i}`);
    assert(Array.isArray(doc.pages) && doc.pages.length === doc.page_count, `incomplete page states in document ${i}`);
    for (const row of doc.pages) {
      fields(row, ['page', 'status'], 'page state');
      assert(onPage(row.page) && ['ok', 'empty', 'error', 'unobserved'].includes(row.status), `invalid page state in document ${i}`);
    }
    assert(new Set(doc.pages.map(row => row.page)).size === doc.page_count, `duplicate page states in document ${i}`);
    assert(Array.isArray(doc.completePages) && doc.completePages.every(onPage)
      && new Set(doc.completePages).size === doc.completePages.length, `invalid complete pages in document ${i}`);
    assert(Array.isArray(doc.checks), `invalid checks in document ${i}`);
    const checkIds = new Set();
    for (const check of doc.checks) {
      fields(check, ['id', 'pageIndex', 'kind', 'rect', 'captionRect'], 'check', ['label_kind', 'manually_reviewed']);
      assert(identifier(check.id) && !checkIds.has(check.id) && knownKind(check.kind) && onPage(check.pageIndex)
        && (check.rect === null || goodRect(check.rect)) && (check.captionRect === null || goodRect(check.captionRect)), `invalid or duplicate check in document ${i}`);
      if (Object.hasOwn(check, 'label_kind')) assert(['human', 'weak', 'public', 'agent_visual', 'unspecified'].includes(check.label_kind), 'invalid label kind');
      if (Object.hasOwn(check, 'manually_reviewed')) assert(typeof check.manually_reviewed === 'boolean', 'invalid review flag');
      checkIds.add(check.id);
    }
    const parts = rows => {
      assert(Array.isArray(rows), 'expected an array of parts');
      for (const row of rows) {
        fields(row, ['page', 'rect'], 'part');
        assert(onPage(row.page) && goodRect(row.rect), `invalid part geometry in document ${i}`);
      }
    };
    const captions = rows => {
      assert(Array.isArray(rows), 'expected an array of captions');
      for (const row of rows) {
        fields(row, ['id', 'parts'], 'caption');
        assert(identifier(row.id), `invalid caption ID in document ${i}`);
        parts(row.parts);
      }
    };
    assert(Array.isArray(doc.objects), 'expected an array of objects');
    for (const row of doc.objects) {
      fields(row, ['id', 'kind', 'page', 'body_parts', 'captions'], 'object');
      assert(identifier(row.id) && knownKind(row.kind) && onPage(row.page), `invalid object in document ${i}`);
      parts(row.body_parts);
      captions(row.captions);
    }
    captions(doc.unpaired_captions);
  }
}

function pageScores(checks, endpoints, threshold) {
  const { cases, wrongLinks } = scoreChecks(checks, endpoints, threshold);
  return { cases, wrongLinks };
}

function scoreDocument(doc) {
  const complete = new Set(doc.completePages);
  const byPage = Map.groupBy(doc.checks, c => c.pageIndex);
  // The original judge withholds failed pages. An unobserved lab page also
  // contributes no predictions, but must keep its own state in the report.
  const states = doc.pages.map(p => p.status === 'unobserved' ? { page: p.page, status: 'error' } : p);
  const { outputs, diagnostics: raw } = project({ ...doc, pages: states });
  const grouped = byStream(s => Map.groupBy(outputs[s], p => p.pageIndex));
  const tally = rows => byStream(s => rows.filter(row => row.stream === s).length);
  const diagnostics = {
    bodiesWithoutBox: raw.bodyWithoutBox.length, captionsWithoutBox: raw.captionWithoutBox.length,
    nativeEdges: raw.nativeEdges.length, crossPageEdges: raw.nativeCrossPage.length,
    edgesWithoutAnchorPair: raw.nativeEdgesWithoutScorablePair.length,
    withheld: tally(raw.withheldOnErrorPages), emptyWithGeometry: tally(raw.emptyWithGeometry),
  };
  const pages = doc.pages.map(({ page, status }) => {
    const checks = byPage.get(page) ?? [], endpoints = byStream(s => grouped[s].get(page) ?? []);
    return { page, status, complete: complete.has(page), targets: checks.length, emitted: byStream(s => endpoints[s].length),
      thresholds: byThreshold(t => pageScores(checks, endpoints, t)) };
  });
  return { id: doc.id, pages, diagnostics };
}

function summarize(documents) {
  const counts = () => ({ hits: 0, total: 0, rate: null });
  const totals = byThreshold(() => ({ recall: byStream(counts), completePrecision: byStream(counts), wrongLinks: 0 }));
  const completePages = { observed: 0, total: 0 };
  for (const doc of documents) for (const p of doc.pages) {
    if (p.complete) {
      ++completePages.total;
      if (observed(p.status)) ++completePages.observed;
    }
    for (const t of thresholds) {
      const { recall, completePrecision } = totals[t];
      const { cases, wrongLinks } = p.thresholds[t];
      totals[t].wrongLinks += wrongLinks.length;
      if (p.complete) for (const s of streams) completePrecision[s].total += p.emitted[s];
      for (const c of cases) for (const s of streams) {
        if ((s !== 'caption' && !c.label.rect) || (s !== 'body' && !c.label.captionRect)) continue;
        ++recall[s].total;
        if (c[s]) {
          ++recall[s].hits;
          if (p.complete) ++completePrecision[s].hits;
        }
      }
    }
  }
  for (const { recall, completePrecision } of Object.values(totals)) for (const s of streams) {
    for (const counts of [recall[s], completePrecision[s]]) if (counts.total) counts.rate = counts.hits / counts.total;
  }
  return { completePages, thresholds: totals };
}

export function score(input) {
  validate(input);
  const documents = input.documents.map(scoreDocument);
  return { schema: 1, summary: summarize(documents), documents };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    if (process.argv.length !== 3) throw new Error('Usage: node benchmark/lab/score.mjs INPUT.json');
    const input = JSON.parse(readFileSync(process.argv[2], 'utf8'));
    console.log(JSON.stringify(score(input), null, 2));
  } catch (error) {
    console.error(`Lab judge: ${error instanceof SyntaxError ? 'invalid JSON input' : error.message}`);
    process.exitCode = 1;
  }
}
