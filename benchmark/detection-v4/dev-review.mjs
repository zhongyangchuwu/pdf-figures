import assert from 'node:assert/strict';
import { digest } from '../detection-v3/custody.mjs';
import { proofForPage, recordProof } from './dev-evidence.mjs';

const tags = new Set(['miss', 'caption-tail', 'caption-text-only', 'body-edge-title', 'body-edge',
  'parent-incomplete', 'table-note', 'prose', 'neighbor', 'wrong-link', 'standalone-caption-miss']);
const pairsBad = new Set([...tags].filter(t => t !== 'table-note' && t !== 'standalone-caption-miss'));
const hash = o => digest(JSON.stringify(o));
const noteOK = x => typeof x === 'string' && x.trim().length > 0;
const hasArrayField = (x, k) => x && Array.isArray(x[k]);

const pageProof = (p, records) => proofForPage(p.source, p.sourceObjects, p.sourceCaptions, records);
export const dev30PageSha = (p, lane = 'v4') => hash([p.key, p.lanes[lane].map(r => r.id), pageProof(p, p.lanes[lane])]);
const oldTargets = p => p.targets.filter(t => t.oldNativePair);
export function oldNinePageSha(p, lane = 'v4') {
  return hash([p.key, p.source.sha256, oldTargets(p).map(t => [t.label, t.sourceBody.sha256, t.sourceCaption.sha256,
    t.oldNativePair.body.sha256, t.oldNativePair.caption.sha256, t.oldNativePair.output, t.matches[0.5].pair]),
  p.lanes[lane].map(r => [r.id, recordProof(r)])]);
}

function dev30Migration(page, previous, prior, lane, priorLane) {
  if (hash(pageProof(page, [])) !== hash(pageProof(previous, []))) return null;
  const key = r => hash(recordProof(r));
  const old = new Map(previous.lanes[priorLane].map(r => [key(r), r.id]));
  const now = new Map(page.lanes[lane].map(r => [key(r), r.id]));
  if (old.size !== previous.lanes[priorLane].length || now.size !== page.lanes[lane].length || old.size !== now.size
      || ![...old.keys()].every(k => now.has(k))) return null;
  const rekey = new Map([...old].map(([k, id]) => [id, now.get(k)]));
  const bind = entries => Object.fromEntries(entries.map(j => [j.label,
    { id: j.recordId === null ? null : rekey.get(j.recordId), note: j.note, issues: j.issues }]));
  return { note: prior.note, objects: bind(prior.objects), captionOnly: bind(prior.standalone),
    falseRecords: Object.fromEntries(Object.entries(prior.falseRecords).map(([id, why]) => [rekey.get(Number(id)), why])) };
}

const candidateId = t => t.matches[0.5].pair?.output.object ?? null;
function pairProof(page, target, lane) {
  const { oldNativePair: old } = target;
  const id = candidateId(target);
  const record = id === null ? null : page.lanes[lane].find(r => r.id === id);
  return [page.source.sha256, target.kind, target.label, target.sourceBody.sha256, target.sourceCaption.sha256,
    old.body.sha256, old.caption.sha256, old.output.output.text, old.retained, record ? recordProof(record) : null];
}

function migrationPlan(manifest, previous, lane) {
  const { lane: priorLane = 'v31' } = previous;
  const prior30 = new Map(previous.manifest.dev30.map(p => [p.key, p]));
  const priorNine = new Map(previous.manifest.dev47.filter(p => oldTargets(p).length).map(p => [p.key, p]));
  const dev30 = new Map(manifest.dev30.map(p => {
    const before = prior30.get(p.key);
    const signed = previous.ledger.dev30[p.key];
    assert.equal(signed.pageSha256, dev30PageSha(before, priorLane), `historical Dev30 page proof: ${p.key}`);
    return [p.key, dev30Migration(p, before, signed[priorLane], lane, priorLane)];
  }));
  const oldNine = new Map(manifest.dev47.filter(p => oldTargets(p).length).map(p => {
    const before = priorNine.get(p.key);
    const signed = previous.ledger.oldNine[p.key];
    assert.equal(signed.pageSha256, oldNinePageSha(before, priorLane), `historical old Native page proof: ${p.key}`);
    const same = new Map();
    for (const t of oldTargets(p)) {
      const earlier = oldTargets(before).find(o => o.label === t.label);
      if (!earlier || hash(pairProof(p, t, lane)) !== hash(pairProof(before, earlier, priorLane))) continue;
      const decision = signed.pairs[t.label];
      assert.equal(decision.id, candidateId(earlier));
      same.set(t.label, { ...decision, id: candidateId(t) });
    }
    return [p.key, same];
  }));
  return { dev30, oldNine };
}

function bindDev30(p, review, lane) {
  const records = p.lanes[lane];
  const byId = new Map(records.map(r => [r.id, r]));
  const used = new Set();
  assert(noteOK(review.note), `no observed page note: ${p.key}`);
  function bind(known, decisions, standalone) {
    assert.deepEqual(new Set(Object.keys(decisions)), new Set(known.map(o => o.label)), `${p.key}: missing or extra truth object review`);
    return known.map(o => {
      const j = decisions[o.label];
      assert(noteOK(j.note) && hasArrayField(j, 'issues'));
      assert.equal(j.issues.length, new Set(j.issues).size);
      assert(j.issues.every(code => tags.has(code)));
      const missTag = standalone ? 'standalone-caption-miss' : 'miss';
      assert.equal(j.issues.includes(missTag), j.id === null, `miss and assignment disagree: ${p.key}/${o.label}`);
      assert(!j.issues.includes(standalone ? 'miss' : 'standalone-caption-miss'));
      if (j.id === null) assert.equal(j.issues.length, 1, 'a missed pair is not counted as endpoint truncation');
      else {
        const raw = byId.get(j.id);
        assert(raw && raw.kind === o.kind && !used.has(j.id));
        assert.equal(Boolean(raw.body), !standalone);
        used.add(j.id);
      }
      assert(!j.issues.includes('table-note') || (o.kind === 'table' && o.notes));
      return { kind: o.kind, label: o.label, expectedNote: Boolean(o.notes), recordId: j.id, issues: j.issues, note: j.note };
    });
  }
  const objects = bind(p.sourceObjects, review.objects, false);
  const standalone = bind(p.sourceCaptions, review.captionOnly, true);
  for (const [id, note] of Object.entries(review.falseRecords)) {
    assert(noteOK(note) && byId.has(Number(id)) && !used.has(Number(id)));
    used.add(Number(id));
  }
  assert.equal(used.size, records.length, `unreviewed emitted record(s): ${p.key}, ${lane}`);
  return { ...review, records: records.length, objects, standalone,
    pureNegative: !objects.length && !standalone.length };
}

const recordRef = ({ id, kind, label }) => ({ id, kind, label });
const reviewedRecord = r => [r.id, recordProof(r)];

function changedDev47(manifest, previous, lane) {
  const { lane: priorLane = 'v31' } = previous;
  const prior = new Map(previous.manifest.dev47.map(p => [p.key, p]));
  return Object.fromEntries(manifest.dev47.flatMap(p => {
    const before = prior.get(p.key);
    const remaining = Map.groupBy(before.lanes[priorLane], r => hash(recordProof(r)));
    const current = p.lanes[lane].filter(r => p.source.sha256 !== before.source.sha256 || !remaining.get(hash(recordProof(r)))?.pop());
    const old = [...remaining.values()].flat().sort((a, b) => a.id - b.id);
    if (!old.length && !current.length) return [];
    return [[p.key, { pageSha256: hash([p.key, before.source.sha256, p.source.sha256, old.map(reviewedRecord), current.map(reviewedRecord)]),
      previous: old.map(recordRef), current: current.map(recordRef) }]];
  }));
}

function queueFor(manifest, plan, previous, lane) {
  const dev30 = Object.fromEntries(manifest.dev30.filter(p => !plan.dev30.get(p.key)).map(p => [p.key, {
    pageSha256: dev30PageSha(p, lane), truth: p.sourceObjects.map(o => o.label), standalone: p.sourceCaptions.map(o => o.label),
    records: p.lanes[lane].map(recordRef) }]));
  const oldNine = Object.fromEntries(manifest.dev47.flatMap(p => {
    const pairs = oldTargets(p).filter(t => !plan.oldNine.get(p.key).has(t.label));
    return pairs.length ? [[p.key, { pageSha256: oldNinePageSha(p, lane), pairs: pairs.map(t =>
      ({ label: t.label, retained: t.oldNativePair.retained, id: candidateId(t) })) }]] : [];
  }));
  return { dev30, dev47: changedDev47(manifest, previous, lane), oldNine };
}

export function reviewQueue(manifest, previous, lane = 'v4') {
  return queueFor(manifest, migrationPlan(manifest, previous, lane), previous, lane);
}

export function bindLedger(manifest, manifestSha256, priorV3, previous, reviews, lane = 'v4') {
  assert.equal(reviews.manifestSha256, manifestSha256, 'signed manual review has stale crop evidence');
  assert(noteOK(reviews.reviewer), 'name the reviewer who read the actual page crops');
  const plan = migrationPlan(manifest, previous, lane);
  const queue = queueFor(manifest, plan, previous, lane);
  assert.deepEqual(new Set(Object.keys(reviews.dev30)), new Set(Object.keys(queue.dev30)));
  assert.deepEqual(new Set(Object.keys(reviews.dev47)), new Set(Object.keys(queue.dev47)));
  assert.deepEqual(new Set(Object.keys(reviews.oldNine)), new Set(Object.keys(queue.oldNine)));
  const dev30 = {};
  for (const p of manifest.dev30) {
    const migration = plan.dev30.get(p.key);
    const entry = migration ?? reviews.dev30[p.key];
    if (!migration) assert.equal(entry.pageSha256, queue.dev30[p.key].pageSha256);
    dev30[p.key] = { pageSha256: dev30PageSha(p, lane), method: migration ? 'identical-SHA-256-crops-and-emitted-text' : 'manual-source-and-emitted-crops/text',
      oldV3: bindDev30(p, priorV3[p.key], 'v3'), [lane]: bindDev30(p, entry, lane) };
  }
  const dev47 = Object.fromEntries(Object.entries(queue.dev47).map(([key, required]) => {
    const entry = reviews.dev47[key];
    assert.equal(entry.pageSha256, required.pageSha256);
    for (const lane of ['previous', 'current']) {
      const notes = entry[lane];
      assert.deepEqual(new Set(Object.keys(notes)), new Set(required[lane].map(r => String(r.id))));
      assert(Object.values(notes).every(noteOK), `unreviewed Dev47 crop or emitted text: ${key} (${lane})`);
    }
    return [key, entry];
  }));
  const oldNine = {};
  for (const p of manifest.dev47.filter(p => plan.oldNine.has(p.key))) {
    const same = plan.oldNine.get(p.key);
    const entry = reviews.oldNine[p.key];
    if (entry) {
      assert.equal(entry.pageSha256, queue.oldNine[p.key].pageSha256);
      assert.deepEqual(new Set(Object.keys(entry.pairs)), new Set(queue.oldNine[p.key].pairs.map(t => t.label)));
    }
    const pairs = {};
    for (const t of oldTargets(p)) {
      const migrated = same.has(t.label);
      const j = same.get(t.label) ?? entry.pairs[t.label];
      assert(typeof j.retained === 'boolean' && noteOK(j.body) && noteOK(j.caption));
      assert.equal(j.id, candidateId(t));
      if (j.retained) {
        const r = p.lanes[lane].find(r => r.id === j.id);
        assert(t.oldNativePair.retained && t.oldNativePair.body.file && t.oldNativePair.caption.file && r?.body?.image.file && r.caption.image.file,
          'manual retention needs both real crops and the strict same-output pair');
      }
      pairs[t.label] = { ...j, method: migrated ? 'identical-SHA-256-crops-and-emitted-text' : 'manual-source-and-emitted-crops/text' };
    }
    oldNine[p.key] = { pageSha256: oldNinePageSha(p, lane), pairs };
  }
  return { schema: 2, manifestSha256, previous: previous.pins, reviewer: reviews.reviewer, dev30, dev47, oldNine };
}

export function summarizeDev30(ledger, lane) {
  const rows = Object.entries(ledger.dev30).map(([page, x]) => [page, x[lane]]);
  const objects = rows.flatMap(([page, x]) => x.objects.map(o => ({ ...o, page })));
  const isComplete = o => o.recordId !== null && o.issues.every(t => !pairsBad.has(t));
  const count = tag => objects.filter(o => o.issues.includes(tag)).length;
  const negative = rows.filter(([, x]) => x.pureNegative);
  const standalones = rows.flatMap(([, x]) => x.standalone);
  const summary = { pages: rows.length, targets: objects.length, substantivePairs: objects.filter(isComplete).length,
    captionTail: count('caption-tail'), captionTextOnly: count('caption-text-only'), topTitleTruncation: count('body-edge-title'),
    negativePages: negative.length, emptyNegativePages: negative.filter(([, x]) => !x.records).length,
    negativeEmissions: negative.reduce((sum, [, x]) => sum + x.records, 0),
    falseRecords: rows.reduce((sum, [, x]) => sum + Object.keys(x.falseRecords).length, 0),
    tableNotes: { expected: objects.filter(o => o.expectedNote).length,
      missingFromDetected: count('table-note'), detectedComplete: objects.filter(o => o.expectedNote && o.recordId !== null && !o.issues.includes('table-note')).length,
      unobservedDueToMiss: objects.filter(o => o.expectedNote && o.recordId === null).length },
    missedTables: objects.filter(o => o.kind === 'table' && o.recordId === null).map(o => ({ page: o.page, label: o.label, diagnosis: o.note })),
    standalone: { expected: standalones.length, emitted: standalones.filter(o => o.recordId !== null).length },
    exactGeometry: { status: 'N/A', reason: 'Dev30 has no frozen same-protocol IoU truth; manual source crop windows are not geometric labels.' } };
  assert.deepEqual([summary.pages, summary.targets, summary.negativePages], [30, 16, 17]);
  return summary;
}

export function auditSummary(ledger, manifest, v31, lane = 'v4') {
  const pages = Object.values(ledger.dev30);
  return { oldV3: summarizeDev30(ledger, 'oldV3'), v31, [lane]: summarizeDev30(ledger, lane),
    matchedBySHA256: pages.filter(x => x.method.startsWith('identical-')).length,
    handReviewed: pages.filter(x => x.method.startsWith('manual-')).length,
    competitor: { note: '插件独立签审见总报告',
      emittedPngsShown: manifest.dev30.flatMap(p => p.plugin.records).filter(o => o.png).length } };
}
