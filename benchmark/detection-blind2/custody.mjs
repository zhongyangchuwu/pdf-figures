import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, realpathSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { digest, fileHash, isEntry, pin, pinnedJson, readJson, repo, sha, writeJson } from '../detection-v3/custody.mjs';
import { fingerprints } from '../detection-v41/blind-final.mjs';
import { geometry, key, paint } from '../detection-audit/blind-evidence.mjs';

export const out = join(repo, 'build/v4.1-blind2-final');
export const local = join(out, 'private');
export const source = join(out, 'source');
export const scripts = join(repo, 'benchmark/detection-blind2');
export const freezeSha = '653460561bbe98ce7c825b5c672890afaf0be2bc7ec7ba70f876357bbf054b65';
export const previous = () => pinnedJson(join(repo, 'build/v4.1-audit/summary.json'), 'c4c18e37f8b920c04c14d0328c88448e2fbbdee485056739addf561604ed11e3');
export const plugin = join(repo, 'build/zotero-figure/instrument/zotero-figure-v1.0.9-trace.xpi');
export const original = join(repo, 'benchmark/zotero-figure/runner');
export const originalPins = () => pinnedJson(join(repo, 'build/v3-blind1-private/protocol.json'), 'dae941c9f742f3177f598744bac3664a66329ae3f7dd5e46d37092c735e09a57').fp;
const vault = resolve(repo, '../../.figure-vault-zotero');
const release = join(vault, 'state/r00000002');
const releaseSha = '3feb1c9fe4f199f50c41e43c2b6330fbfe4d3a8c3e67c687daa70da6b0d88ade';
const firstSha = '3edfa1ae7347844b9a8ba7f35a0811a4079a2f0458b9ca496bc537cb17ef9c8f';
const lab = resolve(repo, '../figure-lab/Vault');
const tool = join(lab, 'vault.py');
const opened = join(local, 'opened');
const manifest = join(opened, 'holdout.json');
const plan = join(local, 'protocol.json');
const receipt = join(local, 'freeze.json');
const seed = 'v4.1-blind2-wild-v1';
export const classes = ['algorithm', 'formula', 'references', 'multicolumn-graphics', 'body'];
const policy = {
  releaseSha, firstSha, freezeSha, seed,
  scope: 'Only the SHA difference r00000002 minus r00000001; verify the complete parent and exclude known Dev and legacy hashes. One official unseal. No substitutions or inference retries. No tuning.',
  observation: 'One fresh CPU invocation of frozen TS 4.1.0 per document, every physical page. One first native menu batch of Zotero Figure 1.0.9 trace-only build on identical full PDFs, fresh offline Zotero 9.0.3. Keep filtering, failures, unboxed and formula outputs distinct.',
  sample: 'Exclude every page with ANY custody check. Rank remaining pages without replacement by SHA256(UTF8(seed:pdfSHA256:zeroBasedPage)). Reserve the first ranked page for each present source-only class; fill to 50 in rank order. Census when fewer than 50. No borrowing, no replacement for absent classes. Nonexclusive classes; no extrapolation.',
  classes,
  truth: 'Seal a source-only inventory of figures/tables and empty pages, class membership and table complexity before either run. One printed figure/table per numbered object, not per subpanel; note clear unnumbered objects and continuations separately. Equations, algorithms not labelled as figures/tables, running matter and references are not targets.',
  geometry: 'Frozen Adoption one-to-one by page and kind; separate Subject/Caption and same-record Strict Pair at .50 and .75. Primary public/human paired boxes only. Report sealed agent_visual paired boxes separately, not as human truth. Do not change boxes. When supplied truth is sparse, use a separate pre-inference source-only visual census of audited pages with independent PDF boxes for additional comparisons, never merged into primary.',
  precision: 'Actual emitted boxed endpoints on respective labelled pages plus independently verified empty sampled pages. Not full-corpus precision. Report no denominator as N/A. Filtered pages stay in fixed scope, not verified successes. Count actual figure/table outputs on negatives including caption-only records. Check TS index-only outputs separately. Formula results of kind formula are not figure/table false positives.',
  complex: 'Same as Blind-1: >10 body rows, >=5 columns, grouped/spanning headers or cells, local rotation or continuation, or material math/graphics in cells. Uncertain separate.',
  wild: 'For both arms inspect emitted crops and caption versus original. One-to-one substantive hits require correct kind and linkage, usable body without material clipping or unrelated matter, complete title/caption; minor whitespace harmless. Classify missing body (including caption-only), material crop loss, other pairing/caption failures, and extra/duplicate/wrong-kind records separately. Count target passes/all, passes/detected and clean pages; separate admission filtering and index outputs.',
  inference: 'Two-sided exact within-document arm swap on strict hit differences, Holm correction over .50 and .75, alpha .05. Claim significant superiority only if primary has a positive gain and adjusted p<.05 at both thresholds. Secondary geometry descriptive only. No claim of previously unseen templates or population independence.'
};
const codePins = () => Object.fromEntries(['custody.mjs', 'observe.mjs'].map(name => [name, digest(readFileSync(join(scripts, name)))]));
export const hash = file => digest(readFileSync(file));
export const tally = values => Object.fromEntries([...Map.groupBy(values, v => v)].map(([k, a]) => [k, a.length]));

export async function guard() {
  const sealed = pinnedJson(join(repo, 'build/v4.1-audit/freeze.json'), freezeSha);
  assert.deepEqual(await fingerprints(), sealed.fp, 'v4.1 freeze drift');
  assert.equal(previous().blind.freezeSha, freezeSha);
  const fp = originalPins();
  pin(tool, fp.vault);
  assert.equal(await fileHash(plugin), fp.plugin);
  for (const [name, sha256] of Object.entries(fp.runner)) pin(join(original, name), sha256);
  return { policy, code: codePins(), plugin: fp.plugin, runner: fp.runner, vault: fp.vault };
}

function delta(rows) {
  const first = pinnedJson(join(repo, 'build/v3-blind1-private/opened/holdout.json'), firstSha);
  assert.equal(first.length, 62);
  const parent = new Set(first.map(r => r.sha256));
  assert.deepEqual(rows.filter(r => parent.has(r.sha256)), first, 'parent batch changed');
  assert.equal(new Set(rows.map(r => r.sha256)).size, rows.length);
  const dev = pinnedJson(join(lab, 'dev/r00000002/dev.json'), '8c73e47db69c86281b68ecac706f5039d87d4f79c09af58d0a5971f5a06f499d');
  const { documents } = pinnedJson(join(lab, 'dev/r00000002/legacy.json'), '50fc7faaec349947d1dce525e015fb590df1f3142c5ed45936d4b85733f89f86');
  const old = [...dev, ...documents.map(d => d.pdf), ...first];
  const hashes = new Set(old.map(d => d.sha256));
  assert(old.every(d => sha(d.sha256)));
  const canon = text => text?.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
  const seenTitles = new Set([...dev, ...documents, ...first].map(d => canon(d.title)).filter(Boolean));
  const seenDOIs = new Set([...dev, ...first].map(d => canon(d.doi)).filter(Boolean));
  return rows.filter(r => !parent.has(r.sha256)).map((r, i) => {
    assert(sha(r.sha256) && !hashes.has(r.sha256));
    assert(!seenTitles.has(canon(r.title)) && !seenDOIs.has(canon(r.doi)), 'known title or DOI');
    assert.equal(r.path, `pdf/${r.sha256}.pdf`);
    const path = join(opened, r.path);
    assert.equal(realpathSync(path), path);
    assert(Number.isInteger(r.pages) && r.pages > 0);
    return { id: `d${String(i + 1).padStart(3, '0')}`, sha256: r.sha256, page_count: r.pages, path, language: r.language, checks: r.checks };
  });
}

export async function documents() {
  const frozen = readJson(receipt);
  assert.equal(frozen.release_integrity_sha256, releaseSha);
  const { registeredAt, ...registered } = pinnedJson(plan, frozen.protocol_sha256);
  assert(registeredAt);
  assert.deepEqual(registered, await guard());
  const openedReceipt = readJson(join(local, 'opened.json'));
  assert.equal(openedReceipt.receipt, hash(receipt));
  const docs = delta(pinnedJson(manifest, openedReceipt.manifest));
  for (const d of docs) assert.equal(await fileHash(d.path), d.sha256);
  return docs;
}

export function universe(docs) {
  const entries = docs.flatMap(d => {
    const marked = new Set(d.checks.map(c => c.pageIndex));
    return Array.from({ length: d.page_count }, (_, page) => ({ id: key(d.id, page), doc: d.id, page,
      rank: marked.has(page) ? null : digest(`${seed}:${d.sha256}:${page}`) }));
  });
  return { labelled: entries.filter(e => !e.rank), wild: entries.filter(e => e.rank).sort((a, b) => a.rank.localeCompare(b.rank)) };
}

export function sample(wild, review) {
  const wanted = Math.min(50, wild.length);
  if (wanted === wild.length) return wild;
  const picked = new Set();
  for (const category of classes) {
    const first = wild.find(e => review[e.id]?.classes.includes(category));
    for (const entry of wild) {
      if (entry === first) break;
      assert(review[entry.id], `missing class screen: ${entry.id}`);
    }
    if (first) picked.add(first);
  }
  for (const e of wild) if (picked.size < wanted) picked.add(e);
  return wild.filter(e => picked.has(e));
}

async function open() {
  const registered = await guard();
  const meta = pinnedJson(join(release, 'integrity.json'), releaseSha);
  assert.equal(meta.parent_integrity_sha256, '1140608359cd892fe6474635719458bc3f4f75b8bbfc6c199b4c19e1416e6c57');
  assert.equal(readFileSync(join(vault, 'evaluator/r00000002.integrity.sha256'), 'utf8').trim(), releaseSha);
  mkdirSync(out, { mode: 0o700 });
  mkdirSync(local, { mode: 0o700 });
  const protocol = writeJson(plan, { registeredAt: new Date().toISOString(), ...registered });
  const vaultRun = (mode, ...args) => execFileSync(tool, [mode, release, '--protocol', plan, '--receipt', receipt, ...args],
    { stdio: ['ignore', 'pipe', 'pipe'], timeout: 300000 });
  vaultRun('freeze');
  assert.equal(readJson(receipt).protocol_sha256, protocol);
  console.log(JSON.stringify({ protocol, freezeSha, releaseSha }));
  vaultRun('unseal', '--identity', join(vault, 'evaluator/identity'), '--out', opened, '--confirm', 'FROZEN-EVALUATION');
  writeJson(join(local, 'opened.json'), { receipt: hash(receipt), manifest: hash(manifest), at: new Date().toISOString() });
  const docs = await documents();
  for (const d of docs) {
    const info = execFileSync('pdfinfo', [d.path], { encoding: 'utf8', env: { ...process.env, LC_ALL: 'C' } });
    assert.equal(Number(/^Pages:\s+(\d+)/mu.exec(info)?.[1]), d.page_count);
  }
  const { wild, labelled } = universe(docs);
  const labels = docs.flatMap(d => d.checks);
  console.log(JSON.stringify({ parentExcluded: 62, papers: docs.length, pages: wild.length + labelled.length, labelled: labelled.length,
    unlabelled: wild.length, labels: tally(labels.map(c => `${c.label_kind}/${c.kind}/${c.rect && c.captionRect ? 'paired' : 'partial'}`)),
    languages: tally(docs.map(d => d.language)), overlap: 0 }));
}

async function originals() {
  const docs = await documents();
  const { wild, labelled } = universe(docs);
  mkdirSync(source, { mode: 0o700 });
  const pages = [];
  for (const entry of [...labelled, ...wild]) {
    const doc = docs.find(d => d.id === entry.doc);
    const g = geometry(doc.path, entry.page);
    const image = join(source, `${entry.id}.png`);
    paint(doc.path, entry.page, image, g, null, 112);
    pages.push({ ...entry, g, imageSha: hash(image) });
  }
  console.log(writeJson(join(local, 'inventory.json'), pages));
}

if (isEntry(import.meta.url)) {
  process.umask(0o077);
  if (process.argv[2] === 'open-once') await open();
  else if (process.argv[2] === 'originals') await originals();
  else if (process.argv[2] === 'preflight') console.log(JSON.stringify((await guard()).code));
  else throw Error('Expected preflight, open-once or originals');
}
