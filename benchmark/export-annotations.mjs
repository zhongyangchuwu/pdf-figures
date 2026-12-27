import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// Only immutable inputs are read. In particular, none of the runners, scorers,
// report generators, PDFs or image assets are loaded by this exporter.
const repo = new URL('../', import.meta.url);
const audit = 'build/v4.3-audit/';
const blind2Audit = 'build/v4.1-blind2-final/';
const devScore = 'build/zotero-figure/score/';
const blind1Source = 'build/v3-blind1-private/';
const modernSource = 'build/v42/modern/source/';
const pins = {
  v43Bundle: '9189fb39d266e91cfd1abb8f11d863a89286b49d79012ac15aedb61b8c767c7c',
  v42Summary: '7d30f35100f95d4b0542d801e4cec66a3a8bcfaf9bfbfd67dba8ba26fae92945',
  v41Summary: 'c4c18e37f8b920c04c14d0328c88448e2fbbdee485056739addf561604ed11e3',
  blind2Bundle: '21624d5259c69aeb75ec21dc56dd40fa769be7f6df48576f258f311de3ce39cc',
  dev47Inputs: '155d693a297215bca4515cb6cfce641267cc640a98c29d57ae8e747f50a1affd',
  dev30Sample: '86aa650a12d979cd3d70368f4ecf3d00242fd88b1f89d33b427d0c15dd7e3d42',
  dev30Truth: 'a5849d9d1616afa8f0c81b50a3cc6f209c818eeaf08323473934cc4617863f6f',
  blind1Manifest: '3edfa1ae7347844b9a8ba7f35a0811a4079a2f0458b9ca496bc537cb17ef9c8f',
  blind1Inventory: '2100fa721e798cb6b098d0a180f9ed505d382d4dc0816d0bfcd1c4b55eb458e7',
  blind1Review: '5571468b214bfbcfb41141f2d9c74e566d4b19708e3004ed7b3758f49d38e0e5',
  modernManifest: 'e7bde7d135d0dc7d53226217218850f7f3fce3773133a280ab12ff8482f7934c',
  modernCases: '7f0ef6476e44b314f4ed2bbf4d7f3566c910c7de7749ab6b21722c56d2022342',
};

const pdf = 'pdf_user_space';
const windows = 'display_normalized_1000';
const crop = 'display_cropbox_points';
const kinds = ['figure', 'table'];
const streams = ['body', 'caption', 'pair'];
const cuts = ['0.5', '0.75'];
const sum = (rows, value) => rows.reduce((total, row) => total + value(row), 0);
const count = (rows, matches) => sum(rows, row => Number(Boolean(matches(row))));
const keyed = (keys, value) => Object.fromEntries(keys.map(key => [key, value(key)]));
const ordinal = (n, width) => String(n).padStart(width, '0');
const shaPattern = /^[0-9a-f]{64}$/u;

function pinnedJson(path, expected) {
  assert(typeof expected === 'string' && shaPattern.test(expected), `Missing evidence pin: ${path}`);
  let bytes;
  try { bytes = readFileSync(new URL(path, repo)); }
  catch { throw new Error(`Cannot read frozen evidence: ${path}`); }
  assert(createHash('sha256').update(bytes).digest('hex') === expected, `Evidence hash mismatch: ${path}`);
  try { return JSON.parse(bytes); }
  catch { throw new Error(`Invalid evidence JSON: ${path}`); }
}

function oneOf(value, options) {
  assert(options.includes(value), 'Unexpected annotation category');
  return value;
}

function box(value) {
  assert(Array.isArray(value) && value.length === 4 && value.every(Number.isFinite) &&
    value[0] < value[2] && value[1] < value[3], 'Expected a finite nonempty rectangle');
  return value;
}

function window(value) {
  const rect = box(value);
  assert(rect.every(n => n >= 0 && n <= 1000), 'Dev30 window outside displayed page');
  return rect;
}

function documents(rows, alias, expectedPapers, expectedPages) {
  const docs = rows.map((row, index) => {
    const pageCount = row.page_count ?? row.pages;
    assert(typeof row.sha256 === 'string' && shaPattern.test(row.sha256), 'Invalid document SHA-256');
    assert(Number.isSafeInteger(pageCount) && pageCount > 0, 'Invalid document page count');
    return { document_id: alias(index), sha256: row.sha256, page_count: pageCount };
  });
  assert.equal(docs.length, expectedPapers);
  assert.equal(new Set(docs.map(d => d.sha256)).size, expectedPapers);
  assert.equal(sum(docs, d => d.page_count), expectedPages);
  return docs;
}

function page(split, lane, doc, pageIndex, pageLabel, space, options = {}) {
  assert(doc && Number.isSafeInteger(pageIndex) && pageIndex >= 0 && pageIndex < doc.page_count, 'Invalid annotation page');
  const { sampleRank = null, sampleRole = null, pageClasses = [], cropBox = null, rotation = null } = options;
  return {
    page_id: `${split}:${lane}:${doc.document_id}:${pageIndex}`,
    split, lane, document_id: doc.document_id, sha256: doc.sha256, page_index: pageIndex,
    page_label: pageLabel, sample_rank: sampleRank, sample_role: sampleRole, page_classes: pageClasses,
    coordinate_space: space, crop_box: cropBox, page_rotation_degrees: rotation, annotations: [],
  };
}

function annotate(row, kind, role, fields) {
  row.annotations.push({
    annotation_id: `${row.page_id}:${row.annotations.length + 1}`, kind, role,
    body_box: null, caption_box: null, content_box: null, note_box: null, region_box: null,
    part_boxes: [], unit_box: null, equation_number: null, complexity: null,
    sideways: null, bilingual: null, continuation: null, fragment_replay: null,
    ...fields,
  });
}

function complexity(value) {
  assert(typeof value === 'boolean', 'Expected a frozen complexity flag');
  return value ? 'yes' : 'no';
}

function dev47() {
  const freeze = pinnedJson('benchmark/detection-v3/inputs.json', pins.dev47Inputs);
  const subset = pinnedJson(`${devScore}subset.local.json`, freeze.subsetSha256);
  const reference = pinnedJson(`${devScore}reference.local.json`, freeze.labelsSha256);
  assert(reference.subsetSha256 === freeze.subsetSha256, 'Dev47 subset binding changed');
  const docs = documents(subset.documents, i => `paper-${ordinal(i, 2)}`, 17, 355);
  const refs = new Map(reference.documents.map(d => [d.sha256, d]));
  assert.equal(refs.size, docs.length);
  const complete = new Set();
  const rows = [];
  for (const [i, doc] of docs.entries()) {
    const ref = refs.get(doc.sha256);
    assert(ref?.id === subset.documents[i].id && ref.page_count === doc.page_count, 'Dev47 document binding changed');
    const onPage = Map.groupBy(ref.checks, c => c.pageIndex);
    for (const pageIndex of ref.completePages) {
      const key = `${doc.sha256}:${pageIndex}`;
      assert(!complete.has(key), 'Duplicate complete Dev47 page');
      complete.add(key);
      const checks = onPage.get(pageIndex) ?? [];
      onPage.delete(pageIndex);
      const row = page('dev47', 'reference', doc, pageIndex, checks.length ? 'contains_targets' : 'negative', pdf);
      for (const t of checks) {
        assert(typeof t.sideways === 'boolean' && typeof t.bilingual === 'boolean', 'Invalid Dev47 target flags');
        annotate(row, oneOf(t.kind, kinds), 'paired_reference', {
          body_box: box(t.rect), caption_box: box(t.captionRect), content_box: t.contentRect === null ? null : box(t.contentRect),
          complexity: complexity(t.complex), sideways: t.sideways, bilingual: t.bilingual,
        });
      }
      rows.push(row);
    }
    assert.equal(onPage.size, 0, 'Dev47 target outside complete pages');
  }
  const targets = rows.flatMap(r => r.annotations);
  assert.deepEqual([rows.length, count(rows, r => r.page_label === 'negative'), targets.length,
    count(targets, t => t.kind === 'figure'), count(targets, t => t.kind === 'table'),
    count(targets, t => t.complexity === 'yes'), count(targets, t => t.sideways), count(targets, t => t.bilingual)],
  [33, 3, 47, 25, 22, 22, 3, 24]);
  return { docs, rows, complete, freeze };
}

function dev30(dev) {
  const sample = pinnedJson('build/v3-dev30-audit/sample.json', pins.dev30Sample);
  const truth = pinnedJson('build/v3-dev30-audit/truth-frozen.json', pins.dev30Truth);
  assert(truth.sampleSha256 === pins.dev30Sample && sample.subsetSha256 === dev.freeze.subsetSha256 &&
    sample.labelsSha256 === dev.freeze.labelsSha256, 'Dev30 input binding changed');
  assert.deepEqual([sample.framePages, sample.excludedPages, sample.pages.length, Object.keys(truth.pages).length], [322, 33, 30, 30]);
  const rows = sample.pages.map((s, i) => {
    const doc = dev.docs[s.paper];
    assert(doc?.sha256 === s.sha256 && !dev.complete.has(`${s.sha256}:${s.pageIndex}`), 'Dev30 page outside the sample frame');
    const t = truth.pages[s.key];
    const type = oneOf(t.type, ['caption-only', 'front-matter', 'multicolumn', 'objects', 'prose', 'references']);
    const label = t.objects.length ? 'contains_targets' : t.captionOnly.length ? 'caption_only' : 'negative';
    const row = page('dev30', 'manual_review', doc, s.pageIndex, label, windows, { sampleRank: i + 1, sampleRole: type });
    for (const o of t.objects) annotate(row, oneOf(o.kind, kinds), 'manual_crop_window', {
      body_box: window(o.body), caption_box: window(o.caption), note_box: o.notes ? window(o.notes) : null,
    });
    for (const o of t.captionOnly) annotate(row, oneOf(o.kind, kinds), 'caption_only_window', { caption_box: window(o.caption) });
    return row;
  });
  const targets = rows.flatMap(r => r.annotations);
  assert.deepEqual([new Set(rows.map(r => r.sha256)).size, count(rows, r => r.page_label === 'negative'),
    count(rows, r => r.page_label === 'caption_only'), count(rows, r => r.page_label === 'contains_targets'),
    count(targets, t => t.body_box && t.kind === 'figure'), count(targets, t => t.body_box && t.kind === 'table'),
    count(targets, t => t.role === 'caption_only_window'), count(targets, t => t.note_box)], [11, 17, 1, 12, 9, 7, 1, 3]);
  return rows;
}

function blind1(summary) {
  const raw = pinnedJson(`${blind1Source}opened/holdout.json`, pins.blind1Manifest);
  const inventory = pinnedJson(`${blind1Source}reference/inventory.json`, pins.blind1Inventory);
  const review = pinnedJson(`${blind1Source}reference/assessed.json`, pins.blind1Review);
  const docs = documents(raw, i => `b${ordinal(i + 1, 3)}`, 62, 2672);
  const byId = new Map(docs.map(d => [d.document_id, d]));
  const tables = new Map(review.tables.map(t => [t.id, t]));
  const reviewed = new Map(review.negatives.map(t => [t.id, t]));
  assert.deepEqual([tables.size, inventory.tables.length, reviewed.size, inventory.negatives.length], [40, 40, 30, 30]);
  for (const t of inventory.tables) assert(tables.get(t.id)?.sha === t.sha, 'Blind-1 table review binding changed');
  const reference = [];
  let excluded = 0;
  for (const [i, doc] of docs.entries()) {
    const trusted = raw[i].checks.filter(t => ['public', 'human'].includes(t.label_kind) && t.rect && t.captionRect);
    excluded += raw[i].checks.length - trusted.length;
    for (const [pageIndex, targets] of Map.groupBy(trusted, t => t.pageIndex)) {
      const row = page('blind1', 'reference', doc, pageIndex, 'contains_targets', pdf);
      for (const t of targets) annotate(row, oneOf(t.kind, kinds), oneOf(t.label_kind, ['public', 'human']), {
        body_box: box(t.rect), caption_box: box(t.captionRect),
        complexity: t.kind === 'table' ? oneOf(tables.get(`${doc.document_id}/${t.id}`)?.status, ['yes', 'no', 'uncertain']) : null,
      });
      reference.push(row);
    }
  }
  const sample = inventory.negatives.map((t, i) => {
    const result = reviewed.get(t.id);
    assert(result?.sha === t.sha, 'Blind-1 negative sample binding changed');
    const status = oneOf(result.status, ['empty', 'positive', 'uncertain']);
    const label = status === 'empty' ? 'negative' : status === 'positive' ? 'positive_without_boxes' : 'uncertain';
    return page('blind1', 'negative_sample', byId.get(t.doc), t.page, label, pdf, {
      sampleRank: i + 1, sampleRole: 'unlabelled_page_candidate',
    });
  });
  const targets = reference.flatMap(r => r.annotations);
  const negatives = sample.filter(r => r.page_label === 'negative');
  assert.deepEqual([reference.length, new Set(reference.map(r => r.sha256)).size, excluded,
    count(targets, t => t.kind === 'figure'), count(targets, t => t.kind === 'table'),
    count(targets, t => t.complexity === 'yes'), negatives.length, count(sample, r => r.page_label === 'positive_without_boxes')],
  [102, 38, 6, 108, 40, 31, 21, 9]);
  // The frozen score report uses one-based pages; the inventory uses zero-based.
  const scored = new Set(summary.negative.map(r => `${r.doc}:${r.page - 1}`));
  assert(scored.size === negatives.length && negatives.every(r => scored.has(`${r.document_id}:${r.page_index}`)), 'Blind-1 score scope changed');
  return { docs, rows: [...reference, ...sample] };
}

function blind2(bundle, geometry) {
  const reference = pinnedJson(`${blind2Audit}private/reference-seal.json`, bundle.reference);
  const inputs = pinnedJson(`${blind2Audit}private/inputs.json`, reference.inputSha);
  const docs = documents(inputs.documents, i => `d${ordinal(i + 1, 3)}`, 3, 38);
  assert(docs.every((d, i) => d.document_id === inputs.documents[i].id), 'Blind-2 alias binding changed');
  const byId = new Map(docs.map(d => [d.document_id, d]));
  assert(geometry.reference === bundle.reference && geometry.lanes.primary === null, 'Unexpected Blind-2 reference scope');
  assert.deepEqual(geometry.sample, reference.sample, 'Blind-2 census selection changed');
  const census = [];
  const auxiliary = [];
  const sealed = Map.groupBy(geometry.lanes.sealed.values, t => t.page);
  const independent = Map.groupBy(geometry.lanes.census.values, t => t.page);
  const classes = ['algorithm', 'formula', 'references', 'multicolumn-graphics', 'body'];
  for (const p of Object.values(geometry.pagesById)) {
    const doc = byId.get(p.doc);
    const opts = { cropBox: box(p.g.crop), rotation: oneOf(p.g.rotate, [0, 90, 180, 270]) };
    const wild = p.wild > 0;
    if (wild) assert(geometry.sample[p.wild - 1] === p.id, 'Blind-2 score sample rank changed');
    const status = oneOf(p.ref.status, ['positive', 'empty']);
    const row = page('blind2', 'independent_census', doc, p.page, status === 'empty' ? 'negative' : 'contains_targets', pdf, {
      ...opts, sampleRank: p.wild || null, sampleRole: wild ? 'originally_unlabelled' : 'originally_labelled',
      pageClasses: p.ref.classes.map(c => oneOf(c, classes)),
    });
    const targets = independent.get(p.id) ?? [];
    assert(targets.length === p.ref.targets.length && (targets.length > 0) === (status === 'positive'), 'Blind-2 independent target binding changed');
    for (const [i, t] of targets.entries()) {
      const ref = p.ref.targets[i];
      assert(ref.kind === t.kind && ref.label === t.label && Boolean(ref.continuation) === t.split, 'Blind-2 target order changed');
      annotate(row, oneOf(t.kind, kinds), 'independent_pair', {
        body_box: box(t.body), caption_box: box(t.caption), continuation: t.split,
        complexity: t.kind === 'table' ? oneOf(ref.complex, ['yes', 'no', 'uncertain']) : null,
      });
    }
    census.push(row);
    const frozen = sealed.get(p.id);
    if (!frozen) continue;
    assert(!wild, 'Blind-2 auxiliary reference on an originally unlabelled page');
    const aux = page('blind2', 'sealed_auxiliary', doc, p.page, 'contains_targets', pdf, { ...opts, sampleRole: 'originally_labelled' });
    let table = 0;
    for (const t of frozen) annotate(aux, oneOf(t.kind, kinds), 'agent_visual_pair', {
      body_box: box(t.body), caption_box: box(t.caption),
      complexity: t.kind === 'table' ? oneOf(p.ref.tables[table++], ['yes', 'no', 'uncertain']) : null,
    });
    auxiliary.push(aux);
  }
  const targetCount = rows => sum(rows, r => r.annotations.length);
  assert.deepEqual([census.length, auxiliary.length, geometry.sample.length, count(census, r => r.sample_rank !== null),
    count(census, r => r.page_label === 'negative'), targetCount(auxiliary), targetCount(census),
    targetCount(census.filter(r => r.sample_rank !== null)), sum(census, r => count(r.annotations, t => t.continuation))],
  [38, 3, 35, 35, 16, 6, 42, 36, 1]);
  return { docs, rows: [...census, ...auxiliary] };
}

function modern9(summary) {
  const manifest = pinnedJson(`${modernSource}manifest.json`, pins.modernManifest);
  const cases = pinnedJson(`${modernSource}cases.json`, pins.modernCases);
  const docs = documents(manifest, i => `m${ordinal(i + 1, 2)}`, 9, 184);
  assert(docs.every((d, i) => d.document_id === manifest[i].id), 'Modern-9 alias binding changed');
  assert.deepEqual(cases, summary.rows.map(r => r.target), 'Modern-9 truth binding changed');
  assert.deepEqual(cases.filter(t => t.parts), summary.split.map(r => r.target), 'Modern-9 fragment scope changed');
  const byId = new Map(docs.map(d => [d.document_id, d]));
  const pages = new Map();
  for (const t of cases) {
    const kind = oneOf(t.kind, ['figure', 'table', 'top', 'portrait', 'formula']);
    const key = `${t.doc}:${t.page}`;
    if (!pages.has(key)) pages.set(key, page('modern9', 'regional_controls', byId.get(t.doc), t.page - 1, 'regional_annotations', pdf));
    const row = pages.get(key);
    if (kind === 'portrait' || kind === 'formula') {
      annotate(row, kind, 'negative_region', { region_box: box(t.rect) });
    } else {
      annotate(row, kind === 'top' ? 'figure' : kind, kind === 'top' ? 'top_boundary_control' : 'body_reference', {
        body_box: box(t.rect), part_boxes: (t.parts ?? []).map(box), unit_box: t.unit ? box(t.unit) : null,
        fragment_replay: Boolean(t.parts),
      });
    }
  }
  const annotations = [...pages.values()].flatMap(r => r.annotations);
  assert.deepEqual([pages.size, annotations.length, count(annotations, t => t.fragment_replay), sum(annotations, t => t.part_boxes.length),
    count(annotations, t => t.kind === 'portrait'), count(annotations, t => t.kind === 'formula'),
    count(annotations, t => t.unit_box), count(annotations, t => t.role === 'top_boundary_control')], [38, 63, 27, 87, 11, 2, 7, 10]);
  return { docs, rows: [...pages.values()] };
}

function equations(truth, scores, dev, modern) {
  const byId = new Map([...dev.docs, ...modern.docs].map(d => [d.document_id, d]));
  const projected = [];
  const rows = [];
  assert.equal(truth.length, 6);
  assert.equal(scores.length, truth.length);
  for (const [i, paper] of truth.entries()) {
    const doc = byId.get(paper.id);
    const score = scores[i];
    assert(doc?.sha256 === paper.sha256 && doc.page_count === paper.pages && score.id === paper.id &&
      score.sha256 === doc.sha256 && score.pages === doc.page_count, 'Equation truth binding changed');
    const split = doc.document_id.startsWith('m') ? 'modern9' : 'dev47';
    const scope = Array.from({ length: doc.page_count }, (_, index) => page(split, 'equation_truth', doc, index, 'no_equation_label', crop));
    for (const [role, labels] of [['display_equation', paper.formulas], ['equation_mention', paper.mentions]]) {
      for (const t of labels) {
        assert((role === 'display_equation' && t.number === null) ||
          (typeof t.number === 'string' && /^\d+(?:\.\d+)*[a-z]?$/u.test(t.number)), 'Invalid structured equation number');
        const row = scope[t.page - 1];
        assert(row, 'Equation annotation page outside scope');
        row.page_label = 'contains_equation_labels';
        annotate(row, role === 'display_equation' ? 'equation' : 'equation_mention', role, {
          region_box: box(t.box), equation_number: t.number,
        });
      }
    }
    const numbered = count(paper.formulas, f => f.number !== null);
    assert.deepEqual([score.expected, score.numbered, score.expectedMentions], [paper.formulas.length, numbered, paper.mentions.length]);
    rows.push(...scope);
    projected.push({ split, ...doc, ...numbers(score, ['expected', 'detected', 'matched', 'falsePositives', 'numbered',
      'correctNumbers', 'expectedMentions', 'predictedMentions', 'correctMentions', 'formulaF1', 'mentionF1']) });
  }
  assert.deepEqual([rows.length, sum(projected, s => s.expected), sum(projected, s => s.numbered), sum(projected, s => s.expectedMentions)], [95, 47, 43, 47]);
  return { rows, scores: projected };
}

function numbers(value, keys) {
  return keyed(keys, k => {
    assert(Number.isFinite(value[k]), `Expected numeric score: ${k}`);
    return value[k];
  });
}

const hits = value => numbers(value, ['hits', 'total']);

function iouMetrics(geo, slices) {
  return {
    thresholds: keyed(cuts, cut => {
      const t = geo.thresholds[cut];
      return {
        recall: keyed(streams, s => hits(t.recall[s])), precision: keyed(streams, s => hits(t.precision[s])),
        wrongLinks: numbers(t, ['wrongLinks']).wrongLinks,
        slices: Object.fromEntries(slices.filter(s => t.slices[s]).map(s => [s, keyed(streams, k => hits(t.slices[s][k]))])),
      };
    }),
    negatives: {
      ...numbers(geo.negative, ['pages', 'observed', 'trueEmpty', 'formulas']),
      emitted: numbers(geo.negative.emitted, streams),
    },
  };
}

function manualMetrics(score) {
  return {
    ...numbers(score, ['pages', 'targets', 'substantivePairs', 'negativePages', 'emptyNegativePages', 'negativeEmissions',
      'falseRecords', 'captionTail', 'captionTextOnly', 'topTitleTruncation']),
    tableNotes: {
      ...numbers(score.tableNotes, ['expected', 'missingFromDetected', 'detectedComplete', 'unobservedDueToMiss']),
      independent: Object.hasOwn(score.tableNotes, 'independent') ? numbers(score.tableNotes, ['independent']).independent : null,
    },
    standaloneCaptions: numbers(score.standalone, ['expected', 'emitted']),
  };
}

function summarize(current, v42, v41, blind2Result, dev, devSample, b1, b2, modern, equation) {
  const { dev47: d47, dev30: d30 } = current.dev;
  const blindArms = { v43: current.blind.geo, v42: v42.blind.geo, v41: v41.blind.geos.v41, plugin: v41.blind.geos.plugin };
  const modernKeys = ['parents', 'parts', 'structured', 'portraits', 'formulas', 'units', 'tables', 'top'];
  const fragmentKeys = ['parents', 'parts', 'structured'];
  const modernMetrics = (score, keys) => keyed(keys, key => hits(score[key]));
  const audited = lane => {
    const a = blind2Result.audit[lane];
    return {
      ...numbers(a, ['pages', 'targets', 'empty']),
      ...keyed(['plugin', 'v41'], arm => numbers(a[arm], ['pass', 'crop', 'caption', 'link', 'miss', 'extras', 'filtered', 'observed'])),
    };
  };
  return {
    schema_version: 1,
    joins: {
      document: 'sha256 is the lowercase SHA-256 of PDF bytes; document_id is a frozen anonymous alias.',
      page: 'page_index is the zero-based physical PDF page index. Join on sha256 and page_index.',
      annotation: 'page_id includes split and lane; annotation_id appends a one-based ordinal within that row.',
      equations: 'Within each PDF, numbered display equations and their mention regions share equation_number.',
    },
    coordinate_spaces: {
      [pdf]: 'Unrotated PDF user-space points [x_min, y_min, x_max, y_max], with y increasing upward. The origin is not reset to the CropBox.',
      [windows]: 'Approximate displayed-page crop windows [left, top, right, bottom], each axis scaled to 0–1000. These are not IoU ground truth.',
      [crop]: 'Displayed CropBox points [left, top, right, bottom], measured from the top-left of the displayed page.',
    },
    splits: {
      dev47: {
        documents: dev.docs, physicalPages: 355, scoredPages: 33, targets: 47, negativePages: 3,
        iou: keyed(['oldNative', 'oldV3', 'v31', 'v42', 'v43', 'zoteroFigureFirst'], arm =>
          iouMetrics(d47.geometry[arm], ['figure', 'table', 'complex', 'sideways', 'bilingualReference', 'multiPanelWitness', 'multiColumnWitness'])),
        legacyCrops: numbers(d47, ['oldNineGeometric', 'oldNineRealCropRetained', 'oldNineMatchedBySHA256']),
      },
      dev30: {
        framePages: 322, sampledPages: devSample.length, papersRepresented: 11, targets: 16, negativePages: 17, captionOnlyPages: 1,
        metric: 'Manual substantive pairs; no IoU score.',
        manual: {
          ...keyed(['oldV3', 'v31', 'v42', 'v43'], arm => manualMetrics(d30[arm])),
          plugin: numbers(v41.peer30, ['substantivePairs', 'targets', 'negativePages', 'filteredNegatives', 'negativeEmissions']),
        },
      },
      blind1: {
        documents: b1.docs, physicalPages: 2672, referencePages: 102, targets: 148,
        negativeCandidates: 30, confirmedNegativePages: 21, sampledPositivePagesWithoutBoxes: 9, excludedAgentVisualTargets: 6,
        metric: 'Precision applies to the labelled page scope and confirmed sampled negatives, not the entire corpus.',
        iou: keyed(['v43', 'v42', 'v41', 'plugin'], arm => iouMetrics(blindArms[arm], ['figure', 'table', 'complex'])),
        v43NegativeSample: {
          items: sum(current.blind.negative, r => r.items), records: sum(current.blind.negative, r => r.records),
          equationItems: sum(current.blind.negative, r => r.equations.length),
        },
      },
      blind2: {
        documents: b2.docs, physicalPages: 38, independentNegativePages: 16, primary: null,
        metric: 'The auxiliary and independent references are distinct. The originally unlabelled subset is contained within the independent census.',
        iou: keyed(['sealed_auxiliary', 'independent_census', 'originally_unlabelled_subset'], lane => {
          const source = { sealed_auxiliary: 'sealed', independent_census: 'census', originally_unlabelled_subset: 'wild' }[lane];
          const l = blind2Result.lanes[source];
          return { targets: l.targets, ...keyed(['plugin', 'v41'], arm => iouMetrics(l.geos[arm], ['figure', 'table', 'complex'])) };
        }),
        visual: { independent_census: audited('census'), originally_unlabelled_subset: audited('wild') },
        v41Index: numbers(blind2Result, ['index', 'unpairedIndex', 'negativeIndex', 'formulas']),
      },
      modern9: {
        documents: modern.docs, physicalPages: 184, annotatedPages: 38, controls: 63, negativeRegions: 13,
        metric: 'Portrait and formula hits count unwanted overlaps; formula controls test figure/table leakage, not equation detection.',
        regional: {
          v41: modernMetrics(v42.modern.v41, modernKeys), v42: modernMetrics(v42.modern.v42, modernKeys),
          v43: modernMetrics(current.modern.v43, modernKeys),
        },
        fragmentedReplay: {
          v41: modernMetrics(v42.modern.fragments.v41, fragmentKeys), v42: modernMetrics(v42.modern.fragments.v42, fragmentKeys),
          v43: modernMetrics(current.modern.fragments, fragmentKeys),
        },
      },
    },
    equations: { papers: 6, physicalPages: 95, displays: 47, numberedDisplays: 43, mentions: 47, v43: equation.scores },
  };
}

function main(output) {
  const seal = pinnedJson(`${audit}bundle-sha256.json`, pins.v43Bundle);
  const current = pinnedJson(`${audit}summary.json`, seal['summary.json']);
  const v42 = pinnedJson('build/v4.2-audit/summary.json', pins.v42Summary);
  const v41 = pinnedJson('build/v4.1-audit/summary.json', pins.v41Summary);
  const blind2Seal = pinnedJson(`${blind2Audit}bundle-sha256.json`, pins.blind2Bundle);
  const geometry = pinnedJson(`${blind2Audit}geometry.json`, blind2Seal.files['geometry.json']);
  const blind2Result = pinnedJson(`${blind2Audit}summary.json`, blind2Seal.files['summary.json']);
  assert(blind2Result.geometrySha === blind2Seal.files['geometry.json'], 'Blind-2 summary geometry binding changed');
  const formula = pinnedJson(`${audit}formula-truth.json`, seal['formula-truth.json']);
  const dev = dev47();
  const devSample = dev30(dev);
  const b1 = blind1(current.blind);
  const b2 = blind2(blind2Seal, geometry);
  const modern = modern9(current.modern);
  const equation = equations(formula, current.subjects.scores, dev, modern);
  const rows = [...dev.rows, ...devSample, ...b1.rows, ...b2.rows, ...modern.rows, ...equation.rows];
  assert.equal(rows.length, 369);
  assert.equal(new Set(rows.map(r => r.page_id)).size, rows.length, 'Duplicate public page identifier');
  const benchmarks = summarize(current, v42, v41, blind2Result, dev, devSample, b1, b2, modern, equation);
  const contents = {
    'pages.jsonl': `${rows.map(r => JSON.stringify(r)).join('\n')}\n`,
    'benchmarks.json': `${JSON.stringify(benchmarks, null, 2)}\n`,
  };
  mkdirSync(output);
  for (const [name, bytes] of Object.entries(contents)) writeFileSync(join(output, name), bytes, { flag: 'wx' });
  console.log(`Exported ${rows.length} anonymous page records and benchmark summaries.`);
}

const [output, ...extra] = process.argv.slice(2);
if (!output || extra.length) {
  console.error('Usage: node benchmark/export-annotations.mjs OUTPUT_DIR (must not exist)');
  process.exitCode = 1;
} else {
  try { main(output); }
  catch (error) {
    // Filesystem errors include local paths, so use the error code alone.
    console.error(`Annotation export failed: ${error.code === 'ERR_ASSERTION' ? error.message : error.code ?? error.message}`);
    process.exitCode = 1;
  }
}
