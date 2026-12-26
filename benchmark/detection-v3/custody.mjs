import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, mkdirSync, readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const repo = fileURLToPath(new URL('../../', import.meta.url));
export const root = join(repo, 'build/v3/score');
const original = name => join(repo, 'benchmark/zotero-figure/score', name);
const archived = name => join(repo, 'build/zotero-figure/score', name);
const lab = resolve(repo, '../figure-lab');
const freezePath = fileURLToPath(new URL('inputs.json', import.meta.url));
export const defaultModel = join(repo, 'build/v3/vision/model.onnx');
export const digest = bytes => createHash('sha256').update(bytes).digest('hex');
export const sha = hash => typeof hash === 'string' && /^[a-f0-9]{64}$/u.test(hash);
export const readJson = path => JSON.parse(readFileSync(path));
export const isEntry = url => process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === url;
export const identity = ({ id, sha256, page_count }) => [id, sha256, page_count];
export const pageKey = (sha256, pageIndex) => JSON.stringify([sha256, pageIndex]);
export const paperFile = (index, suffix) => `paper-${String(index).padStart(2, '0')}.${suffix}`;
export const contained = (dir, path) => {
  const rel = relative(dir, path);
  return !!rel && !isAbsolute(rel) && rel !== '..' && !rel.startsWith('../');
};

export function coldVisionTiming(log, pageCount) {
  const events = String(log).split('\n').filter(line => /^\s*\{\s*"vision"\s*:/u.test(line));
  assert.equal(events.length, 1, 'expected one v3 visual inference terminal for this paper');
  const { vision } = JSON.parse(events[0]);
  assert.deepEqual([vision.cache, vision.pages, vision.inferredPages], ['off', pageCount, pageCount],
    'v3 visual inference did not freshly cover every physical page');
  assert(['modelInitSeconds', 'pageSeconds', 'elapsedSeconds', 'totalSeconds'].every(key =>
    Number.isFinite(vision[key]) && vision[key] >= 0), 'invalid v3 visual inference times');
  return vision;
}

export function pin(path, expected) {
  assert(sha(expected), `no SHA-256 pin for ${path}`);
  const bytes = readFileSync(path);
  assert.equal(digest(bytes), expected, `SHA-256: ${path}`);
  return bytes;
}
export const pinnedJson = (path, expected) => JSON.parse(pin(path, expected));

export function writeJson(path, value) {
  const bytes = `${JSON.stringify(value, null, 2)}\n`;
  writeFileSync(path, bytes, { flag: 'wx', mode: 0o600 });
  return digest(bytes);
}

export async function fileHash(path) {
  const hash = createHash('sha256');
  for await (const bytes of createReadStream(path)) hash.update(bytes);
  return hash.digest('hex');
}

export function treeHash(dir) {
  const entries = readdirSync(dir, { recursive: true, withFileTypes: true }).filter(entry => !entry.isDirectory());
  assert(entries.length && entries.every(entry => entry.isFile()), `empty tree, special file or link: ${dir}`);
  const files = entries.map(e => relative(dir, join(e.parentPath, e.name))).sort();
  return digest(JSON.stringify(files.map(file => [file, digest(readFileSync(join(dir, file)))])));
}

export function runPaths(runId) {
  assert(typeof runId === 'string' && /^formal-v3(?:-[a-z0-9]+)*$/u.test(runId), 'invalid formal run ID');
  return { folder: join(root, runId), seal: join(root, `${runId}.seal.local.json`) };
}

export function frozenInputs() {
  const bytes = readFileSync(freezePath);
  const frozen = JSON.parse(bytes);
  assert.equal(frozen.schema, 1);
  const originalSeal = pinnedJson(archived('score-seal.json'), frozen.originalScoreSealSha256);
  assert.deepEqual([originalSeal.schema, originalSeal.subsetSha256, originalSeal.labelsSha256, originalSeal.nativeGeometrySha256],
    [1, frozen.subsetSha256, frozen.labelsSha256, frozen.nativeGeometrySha256]);
  for (const [name, hash] of Object.entries(originalSeal.files)) {
    assert(/^[a-z0-9.-]+$/iu.test(name));
    pin(original(name), hash);
  }
  const judge = pinnedJson(join(lab, 'Adoption/Judge/freeze.json'), frozen.judgeSealSha256);
  assert.equal(judge.files['figure-lab/Adoption/Judge/metrics.mjs'], frozen.judgeMetricsSha256);
  pin(join(lab, 'Adoption/Judge/metrics.mjs'), frozen.judgeMetricsSha256);
  const subset = pinnedJson(archived('subset.local.json'), frozen.subsetSha256);
  const { documents } = subset;
  assert.equal(subset.schema, 1);
  assert.equal(documents.length, frozen.counts.papers);
  assert.equal(documents.reduce((n, d) => n + d.page_count, 0), frozen.counts.physicalPages);
  assert(documents.every(d => sha(d.sha256) && Number.isInteger(d.page_count) && d.page_count > 0));
  assert.equal(new Set(documents.map(d => d.id)).size, documents.length, 'duplicate PDF ID');
  assert.equal(new Set(documents.map(d => d.sha256)).size, documents.length, 'duplicate PDF content');
  assert(!documents.some(d => d.sha256 === subset.warmup.sha256), 'warmup was admitted');
  return { frozen, frozenSha256: digest(bytes), originalSeal, documents };
}

export async function checkPdfs(documents, readPageCounts = false) {
  const vault = realpathSync(join(lab, 'Vault/dev'));
  for (const doc of documents) {
    const path = realpathSync(doc.path);
    assert.equal(path, doc.path, 'PDF must be at its frozen public path');
    assert(contained(vault, path), 'PDF was outside the public Dev vault');
    assert.equal(await fileHash(path), doc.sha256, `PDF SHA-256: ${doc.id}`);
    if (readPageCounts) {
      const output = execFileSync('pdfinfo', [path], { encoding: 'utf8', env: { ...process.env, LC_ALL: 'C' },
        timeout: 5000, stdio: ['ignore', 'pipe', 'pipe'] });
      assert.equal(Number(/^Pages:\s+(\d+)\s*$/mu.exec(output)?.[1]), doc.page_count, `physical PDF pages: ${doc.id}`);
    }
  }
}

export async function scoreInputs() {
  const inputs = frozenInputs();
  const { frozen, originalSeal, documents } = inputs;
  const score = await import(pathToFileURL(original('score.mjs')));
  const native = await import(pathToFileURL(original('native.mjs')));
  const { docs, refs } = native.scope(frozen.subsetSha256, frozen.labelsSha256);
  assert.deepEqual(docs.map(identity), documents.map(identity));
  const layout = native.layoutWitnesses(docs);
  assert.deepEqual({ count: layout.count, cohortSha256: layout.cohortSha256, ledgerSha256: layout.ledgerSha256 }, originalSeal.layouts);
  const c = frozen.counts;
  const checks = docs.flatMap(d => d.checks);
  assert.equal(new Set(checks.map(t => t.key)).size, c.targets);
  assert.deepEqual([refs.counts.papers, refs.counts.physicalPages, docs.reduce((n, d) => n + d.completePages.length, 0),
    docs.reduce((n, d) => n + d.completePages.filter(page => !d.checks.some(t => t.pageIndex === page)).length, 0), checks.length,
    checks.filter(t => t.kind === 'figure').length, checks.filter(t => t.kind === 'table').length, checks.filter(t => t.complex).length,
    checks.filter(t => t.sideways).length, checks.filter(t => t.bilingual).length, layout.count.multiPanelWitness, layout.count.multiColumnWitness],
  [c.papers, c.physicalPages, c.scoredPages, c.negativePages, c.targets, c.figures, c.tables, c.complex, c.sideways,
    c.bilingualReference, c.multiPanelWitness, c.multiColumnWitness]);
  return { ...inputs, docs, layouts: layout.selected, score, timingSummary: native.timingSummary };
}

export function prepareRoot() {
  mkdirSync(root, { recursive: true, mode: 0o700 });
  assert.equal(realpathSync(root), root, 'score workspace must not be redirected');
}
