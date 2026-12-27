import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

export const repo = new URL('../../../', import.meta.url);
export const workspace = new URL('../', repo);
export const local = new URL('build/zotero-figure/score/', repo);
export const lab = new URL('figure-lab/', workspace);
export const digest = bytes => createHash('sha256').update(bytes).digest('hex');
export const sha = x => typeof x === 'string' && /^[0-9a-f]{64}$/.test(x);
export const json = path => JSON.parse(readFileSync(path));
export const sealSha = 'f4c9985d4f618d801f6f0871c466db46198bfe7118d85c66eaf3403efc297e34';
export const judgeSha = 'a09ee91ca506098e0ca007568324fb41ad52490e89c4387d808a480d534745b0';
export const pinned = (path, expected) => {
  assert(sha(expected), `no SHA-256 pin for ${path}`);
  const bytes = readFileSync(path);
  assert.equal(digest(bytes), expected, `SHA-256: ${path}`);
  return bytes;
};
export const frozenJudge = () => JSON.parse(pinned(new URL('Adoption/Judge/freeze.json', lab), judgeSha));
export const writeLocal = (name, value) => {
  const bytes = `${JSON.stringify(value, null, 2)}\n`;
  writeFileSync(new URL(name, local), bytes, { flag: 'wx', mode: 0o600 });
  return digest(bytes);
};

async function verifyPdf(doc) {
  const archive = realpathSync(new URL('Vault/dev/', lab));
  const path = realpathSync(doc.pdf_path);
  const rel = relative(archive, path);
  assert(isAbsolute(doc.pdf_path) && rel && !rel.startsWith('..') && !isAbsolute(rel), 'outside the public Dev vault');
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  assert.equal(hash.digest('hex'), doc.sha256, 'PDF bytes differ');
  const info = execFileSync('pdfinfo', [path], { encoding: 'utf8', env: { ...process.env, LC_ALL: 'C' }, timeout: 5000, stdio: ['ignore', 'pipe', 'pipe'] });
  const pages = /^Pages:\s+(\d+)\s*$/m.exec(info);
  assert.equal(Number(pages?.[1]), doc.page_count, 'physical page count differs');
  return { id: doc.id, sha256: doc.sha256, page_count: doc.page_count, path };
}

const englishHeading = /^\s*(?:Fig(?:ure)?\.?|Table)\s*\d/iu;
const chineseHeading = /^\s*[图圖表]\s*\d/u;
const targetKey = (hash, {pageIndex, id}) => JSON.stringify([hash, pageIndex, id]);

export async function freezeSubset() {
  const judge = frozenJudge();
  const read = name => JSON.parse(pinned(new URL(name, lab), judge.files[`figure-lab/${name}`]));
  for (const name of ['Pilot/Score/score.mjs', 'Timing/final-range/build/benchmark/score.mjs']) {
    pinned(new URL(name, lab), judge.files[`figure-lab/${name}`]);
  }
  const { fullPageReferences } = await import(new URL('Pilot/Score/score.mjs', lab));
  const bench = read('Adoption/Bench/manifest.json');
  const seal = JSON.parse(pinned(new URL('Adoption/Bench/sealed.json', lab), sealSha));
  assert.deepEqual(bench, seal.prepared.corpus);
  const plan = read('Pilot/Runner/full-plan.json');
  const identity = d => [d.id, d.sha256, d.page_count ?? d.pages];
  assert.deepEqual(bench.documents.map(identity), plan.samples.map(identity));
  assert.deepEqual(identity(bench.warmup), identity(plan.warmup));
  const bySha = new Map(bench.documents.map(d => [d.sha256, d]));
  const pool = read('Pilot/FullPages/pool.json');
  const rows = fullPageReferences(pool).refs.filter(d => d.completePages.length);
  const references = rows.map(d => {
    const doc = bySha.get(d.sha256);
    assert.deepEqual(identity(d), identity(doc));
    const checks = d.checks.filter(c => d.completePages.includes(c.pageIndex)).map(c => {
      const lines = (c.text ?? '').split(/[\r\n]+/);
      return { id: c.id, key: targetKey(d.sha256, c), kind: c.kind, pageIndex: c.pageIndex, rect: c.rect,
        captionRect: c.captionRect, text: c.text ?? null, contentRect: c.contentRect ?? null,
        complex: c.complexTable === true, sideways: c.complexTable === true && !!c.complexTableDefinition?.includes('旋转90°'),
        bilingual: lines.some(l => englishHeading.test(l)) && lines.some(l => chineseHeading.test(l)) };
    });
    return { ...Object.fromEntries(['id', 'sha256', 'language', 'completePages', 'tags'].map(k => [k, d[k]])), page_count: d.pages, checks };
  });
  const all = references.flatMap(d => d.checks);
  const count = (k, v) => all.filter(c => c[k] === v).length;
  const counts = { papers: references.length, physicalPages: references.reduce((s, d) => s + d.page_count, 0),
    annotatedPages: references.reduce((s, d) => s + d.completePages.length, 0),
    negativePages: references.reduce((s, d) => s + d.completePages.filter(p => !d.checks.some(c => c.pageIndex === p)).length, 0),
    targets: all.length, figures: count('kind', 'figure'), tables: count('kind', 'table'), complex: count('complex', true),
    sideways: count('sideways', true), bilingual: count('bilingual', true), language: Object.fromEntries(
      [...Map.groupBy(references, d => d.language)].map(([lang, docs]) => [lang, docs.flatMap(d => d.checks).length])) };
  assert.deepEqual([counts.papers, counts.physicalPages, counts.annotatedPages, counts.negativePages, counts.targets,
    counts.figures, counts.tables, counts.complex, counts.sideways], [17, 355, 33, 3, 47, 25, 22, 22, 3]);
  assert.equal(new Set(all.map(t => t.key)).size, all.length);
  assert(all.every(t => t.rect && t.captionRect));
  const selected = new Set(references.map(r => r.sha256));
  assert.equal(selected.size, references.length);
  assert(!selected.has(bench.warmup.sha256));
  const documents = await Promise.all(bench.documents.filter(d => selected.has(d.sha256)).map(verifyPdf));
  const warmup = await verifyPdf(bench.warmup);
  const subset = { schema: 1, adoptionSealSha256: sealSha, documents, warmup };
  const subsetSha256 = writeLocal('subset.local.json', subset);
  const labelsSha256 = writeLocal('reference.local.json', { schema: 1, adoptionJudgeSha256: judgeSha, subsetSha256, counts, documents: references });
  return { subsetSha256, labelsSha256, counts };
}

if (process.argv[1] && dirname(process.argv[1]) === dirname(fileURLToPath(import.meta.url)) && process.argv[1].endsWith('/freeze.mjs')) {
  assert.equal(process.argv.length, 2, 'usage: node freeze.mjs');
  console.log(JSON.stringify(await freezeSubset()));
}
