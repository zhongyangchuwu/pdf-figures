import assert from 'node:assert/strict';
import { realpathSync } from 'node:fs';
import { join } from 'node:path';
import { isEntry, paperFile, pinnedJson, repo } from '../detection-v3/custody.mjs';
import { validateV3 } from '../detection-v3/score.mjs';
import { runPublicDevGate, verifyPublicDevGate } from '../detection-v4/dev-gate.mjs';
import { auditRoot as v4AuditRoot } from '../detection-v4/dev-inputs.mjs';

const baselinePins = {
  receiptSha256: 'd0a72605130e9a4757724964f8de7b30709992d4360963d85df30be05e3ec7b4',
  manifestSha256: '624d9d796fa06bd9c6b134bc44805f3127300821054c470d616e8dd55b2070a3',
  ledgerSha256: 'e5b9104534923061c3c493caecbb1af786aa8a65b9f473734ca7b94e2766edfa',
};
const lane = 'v41';

function loadComparison({ docs, proof }) {
  assert.equal(realpathSync(v4AuditRoot), v4AuditRoot);
  const receipt = pinnedJson(join(v4AuditRoot, 'receipt.local.json'), baselinePins.receiptSha256);
  const manifest = pinnedJson(join(v4AuditRoot, 'manifest.json'), baselinePins.manifestSha256);
  const ledger = pinnedJson(join(v4AuditRoot, 'ledger.json'), baselinePins.ledgerSha256);
  assert.deepEqual([receipt.schema, receipt.pipeline, receipt.runId, receipt.inputs], [2, 'v4', 'track-c', proof]);
  assert.deepEqual([manifest.schema, manifest.receiptSha256, manifest.inputs], [2, baselinePins.receiptSha256, proof]);
  assert.deepEqual([ledger.schema, ledger.manifestSha256], [2, baselinePins.manifestSha256]);
  assert.deepEqual([receipt.papers.length, docs.length, docs.reduce((n, d) => n + d.page_count, 0)], [17, 17, 355]);
  const folder = join(repo, 'build/v4', `dev-run-${receipt.runId}`);
  assert.equal(realpathSync(folder), folder);
  const records = receipt.papers.map((p, i) => {
    const d = docs[i];
    assert.deepEqual([p.paper, p.pdfSha256, p.pages, p.stdout.file], [i, d.sha256, d.page_count, paperFile(i, 'figures.json')]);
    const output = pinnedJson(join(folder, p.stdout.file), p.stdout.sha256);
    validateV3(d, output);
    assert.equal(output.length, p.records);
    return output;
  });
  return { lane: 'v4', root: v4AuditRoot, pins: baselinePins, manifest, ledger, records };
}

function overlaps([l, b, r, t], [l2, b2, r2, t2]) {
  return Math.max(l, l2) < Math.min(r, r2) && Math.max(b, b2) < Math.min(t, t2);
}

function measureDev30(summary, manifest, ledger) {
  let independent = 0;
  for (const page of manifest.dev30) {
    const signed = ledger.dev30[page.key][lane];
    summary.captionTail += signed.standalone.filter(o => o.issues.includes('caption-tail')).length;
    for (const { expectedNote, recordId, issues } of signed.objects) {
      if (!expectedNote || recordId === null || issues.includes('table-note')) continue;
      const record = page.lanes[lane].find(r => r.id === recordId);
      const { body, caption, footnotes } = record;
      if (body?.image.file && caption.image.file && footnotes.length && footnotes.every(({ image, text }) =>
        image.file && !image.outside && text.trim() && !overlaps(image.rect, body.image.rect) && !overlaps(image.rect, caption.image.rect))) {
        independent++;
      }
    }
  }
  summary.tableNotes.independent = independent;
}

const profile = {
  root: join(repo, 'build/v41/dev-audit'),
  script: 'benchmark/detection-v41/dev-gate.mjs',
  title: 'v4.1', lane, engineVersion: '4.1.0',
  pair75: 36, caption75: 38, dev30Pairs: 15, tail: 0, tableNotes: 3,
  loadComparison, measureDev30,
};

export async function verifyDevGate({ receiptSha256, manifestSha256, ledgerSha256 }) {
  return verifyPublicDevGate({ receiptSha256, manifestSha256, ledgerSha256 }, profile);
}

if (isEntry(import.meta.url)) await runPublicDevGate(process.argv.slice(2), profile);
