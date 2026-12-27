import assert from 'node:assert/strict';
import { join } from 'node:path';
import { isEntry, sha, writeJson } from './custody.mjs';
import { readManifest, reviewed, visualRoot, writeLedgers } from './visual-report.mjs';

const evidence = a => a?.sha256 ? [a.sha256, Boolean(a.outside)] : [null, a?.unavailable ?? null];
const recordEvidence = row => JSON.stringify([row.kind, row.label,
  row.body && [evidence(row.body.image), row.body.parts.map(evidence)],
  [row.caption.text, evidence(row.caption.image), row.caption.parts.map(p => [p.text, evidence(p.image)])],
  row.subpanels.map(p => [p.label, evidence(p.image)])]);
const pageEvidence = p => JSON.stringify([p.sha256, p.pageIndex, p.status, p.pluginStatus, p.original.sha256,
  p.plugin.map(x => [x.id, x.kind, evidence(x.image), x.captions])]);
const targetEvidence = t => JSON.stringify([t.key, t.label, t.kind, t.tags, t.ref]);
const recordKind = row => JSON.stringify([row.kind, row.label]);

function compatibleRecords(oldPage, newPage) {
  const oldBy = Map.groupBy(oldPage.v3, recordKind);
  const newBy = Map.groupBy(newPage.v3, recordKind);
  const compatible = new Map();
  for (const [kind, old] of oldBy) {
    const group = newBy.get(kind);
    if (!group || group.length !== old.length) continue;
    const oldSigs = Map.groupBy(old, recordEvidence);
    const newSigs = Map.groupBy(group, recordEvidence);
    // A divergent same-label sibling can change the prior duplicate/link judgment.
    if ([...oldSigs].some(([sig, evidence]) => evidence.length !== newSigs.get(sig)?.length)) continue;
    for (const [sig, records] of oldSigs) {
      const candidates = newSigs.get(sig);
      if (records.length === 1) compatible.set(String(records[0].id), String(candidates[0].id));
      else for (const r of records) if (candidates.some(c => c.id === r.id)) compatible.set(String(r.id), String(r.id));
    }
  }
  return compatible;
}

function targetRow(old, prior, current, mapping, pageUnchanged) {
  if (!old || !prior || targetEvidence(prior) !== targetEvidence(current)) return null;
  if (!pageUnchanged && (!old.bodyId || !old.captionId)) return null;
  const ids = [old.bodyId, old.captionId, ...Array.from(old.note.matchAll(/#(\d+)/gu), m => m[1])];
  if (ids.some(id => id && !mapping.has(id))) return null;
  return { ...old, bodyId: mapping.get(old.bodyId) ?? '', captionId: mapping.get(old.captionId) ?? '',
    note: old.note.replace(/#(\d+)/gu, (_, id) => `#${mapping.get(id)}`) };
}

export function migrate(oldManifest, judgments, newManifest) {
  assert.deepEqual([oldManifest.packetsSha256, oldManifest.labelsSha256, oldManifest.pluginGeometrySha256, oldManifest.renderer, oldManifest.dpi],
    [newManifest.packetsSha256, newManifest.labelsSha256, newManifest.pluginGeometrySha256, newManifest.renderer, newManifest.dpi],
    'only revisions with identical review inputs and renderer can reuse judgments');
  const oldPages = new Map(oldManifest.pages.map(p => [p.alias, p]));
  const targets = [], pages = [], changed = [];
  for (const page of newManifest.pages) {
    const { alias } = page;
    const prior = oldPages.get(alias);
    if (!prior || !prior.original.sha256 || pageEvidence(prior) !== pageEvidence(page)) {
      changed.push({ page: alias, reason: 'page-or-comparator-changed', targets: page.targets.map(t => t.label), records: page.v3.map(x => x.id) });
      continue;
    }
    const mapping = compatibleRecords(prior, page);
    const pageUnchanged = mapping.size === page.v3.length && mapping.size === prior.v3.length;
    const priorTargets = new Map(prior.targets.map(t => [t.key, t]));
    const targetChanges = [];
    for (const t of page.targets) {
      const row = targetRow(judgments.targets.get(`${alias}/${t.label}`), priorTargets.get(t.key), t, mapping, pageUnchanged);
      if (row) targets.push(row);
      else targetChanges.push(t.label);
    }
    const previous = judgments.pages.get(alias);
    if (previous && pageUnchanged && !targetChanges.length) {
      pages.push({ ...previous, outputs: remapOutputs(previous.outputs, mapping),
        note: previous.note.replace(/#(\d+)/gu, (full, id) => mapping.has(id) ? `#${mapping.get(id)}` : full) });
    } else {
      if (previous) pages.push({ page: alias, review: 'unjudged', outputs: remapOutputs(previous.outputs, mapping),
        note: '只迁移照片与文字内容未变的已审记录；改变部分和整页结论待人工复审。' });
      const carried = new Set(mapping.values());
      changed.push({ page: alias, reason: 'records-or-targets-changed', targets: targetChanges, records: page.v3.filter(x => !carried.has(String(x.id))).map(x => x.id),
        priorRecords: prior.v3.filter(x => !mapping.has(String(x.id))).map(x => x.id) });
    }
  }
  return { targets, pages, changed };
}

function remapOutputs(value, mapping) {
  return value.split(',').filter(Boolean).map(x => x.split(':')).filter(([id]) => mapping.has(id))
    .map(([id, role]) => `${mapping.get(id)}:${role}`).join(',');
}

if (isEntry(import.meta.url)) {
  const [oldName, oldSha, targetPath, targetSha, pagePath, pageSha, newName, newSha, ...extra] = process.argv.slice(2);
  assert(!extra.length && [oldSha, targetSha, pageSha, newSha].every(sha) && oldName && newName && oldName !== newName && targetPath && pagePath,
    'usage: node benchmark/detection-v3/visual-migrate.mjs <old build subdir> <old manifest SHA> <old targets TSV> <SHA> <old pages TSV> <SHA> <new build subdir> <new manifest SHA>');
  const oldRoot = visualRoot(oldName), newRoot = visualRoot(newName);
  const oldManifest = readManifest(oldRoot, oldSha), nextManifest = readManifest(newRoot, newSha);
  const judgments = reviewed(oldRoot, oldManifest, oldSha, targetPath, targetSha, pagePath, pageSha);
  const { targets, pages, changed } = migrate(oldManifest, judgments, nextManifest);
  const hashes = writeLedgers(newRoot, 'migrated', targets, pages);
  const report = { schema: 1, old: { runId: oldManifest.runId, manifestSha: oldSha, targetSha, pageSha },
    current: { runId: nextManifest.runId, manifestSha: newSha }, migratedTargets: targets.length,
    fullyMigratedPages: pages.filter(x => x.review === 'reviewed').length, migratedRowsSha256: hashes, changed };
  const migrationSha256 = writeJson(join(newRoot, 'migration.local.json'), report);
  console.log(JSON.stringify({ migrationSha256, ...report }));
}
