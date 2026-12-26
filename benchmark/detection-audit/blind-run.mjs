import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { availableParallelism } from 'node:os';
import { contained, digest, fileHash, pinnedJson, readJson, repo, treeHash, writeJson, coldVisionTiming } from '../detection-v3/custody.mjs';
import { validateV3 } from '../detection-v3/score.mjs';

export const work = join(repo, 'build/v3-blind1-private');
const vault = resolve(repo, '../../.figure-vault-zotero');
const release = join(vault, 'state/r00000001');
const releaseSha = '1140608359cd892fe6474635719458bc3f4f75b8bbfc6c199b4c19e1416e6c57';
const vaultTool = resolve(repo, '../figure-lab/Vault/vault.py');
const scoreSeal = join(repo, 'build/v3/score/formal-v3-fidelity.seal.local.json');
export const opened = join(work, 'opened');
export const manifest = join(opened, 'holdout.json');
const plan = join(work, 'protocol.json');
const freeze = join(work, 'freeze.json');
const original = join(repo, 'benchmark/zotero-figure/runner');
const output = join(work, 'plugin');
const xpi = join(repo, 'build/zotero-figure/instrument/zotero-figure-v1.0.9-trace.xpi');
const historicalRunner = ['run.sh', 'bootstrap.js', 'inside.sh', 'offline-filter.c', 'manifest.json', 'user.js'];
const pageCount = p => +/^Pages:\s+(\d+)$/mu.exec(execFileSync('pdfinfo', [p], { encoding: 'utf8', timeout: 10000, env: {...process.env,LC_ALL:'C'} }))?.[1];
const pct = (s, a, b) => { assert.equal(s.split(a).length, 2, `legacy adapter precondition: ${a}`); return s.replace(a, b); };
const alias = i => `b${String(i + 1).padStart(3, '0')}`;
const root = mode => join(work, mode);
const policy = {
  allowedRelease: 'r00000001', forbidden: 'Any other custody release or holdout source. Keep first-batch outputs local. Never tune detection after unseal.',
  peer: 'Stock v1.0.9 with previously validated trace-only XPI; first native menu invocation only, fresh profile, same staged full PDFs and manifest order.',
  candidate: 'exact formal-v3-fidelity source, dist and weights, cold CLI once for every PDF with cache and bytecode writes off.',
  target: 'All paired finite same-page frozen public or human reference boxes. Deduplicate no labels. Weak, unspecified, agent-only and missing endpoints are excluded and counted. No detection used as reference.',
  match: 'Adoption frozen judge .50 and .75, three one-to-one same-kind/same-page streams. Strict Pair tests both endpoints of the same real record.',
  precision: 'Report nominal geometric precision on eligible labelled pages (plus independently verified sampled negatives) with real emitted endpoints. It is not whole-corpus precision: custody does not certify exhaustive labels. Report scope, unboxed/filtered/unobserved, and no false claims of zero on unlabelled pages.',
  complex: 'Before examining predictions, classify the frozen labelled tables by original page and body crop only. Complex if >10 body rows or >=5 columns or grouped/spanning header/data cells, locally rotated or continued sections, or materially mixed formulas/graphics in cells. Keep uncertain separate. Never add geometry to frozen truth.',
  negatives: 'Rank non-label pages by SHA256 of UTF-8 blind1-negative-v1 + colon + document SHA256 + colon + zero-based page. Use original-only review of first 30; only clearly no figures/tables or captions (including without text layer) count as negatives. Distinguish formulas and charts in adjoining page. Keep unknown and positive pages separate. This is a bounded audit, not all unlabelled pages.',
  review: 'Flag any missing .75 endpoint, different arm pair success, and all extra/unmatched .50 endpoints on scoped pages, per-target and per-page PDF evidence. Report priority and independent qualitative identified issues, not geometric hit as visual pass. Bitmap internal subpanel omission is not a failure.'
};

async function fingerprints() {
  const sealed = pinnedJson(scoreSeal, 'e8c6fafe75627ed97a218b4df3b835cb5232880bb88f0fd6de9ba78d222b24cb').runtime;
  assert.equal(treeHash(join(repo, 'src')), sealed.sourceSha256, 'source differs from the original v3 seal');
  assert.equal(treeHash(join(repo, 'dist')), sealed.cli.distSha256, 'dist differs from the original v3 seal');
  for (const [name, sha] of Object.entries(sealed.config)) assert.equal(await fileHash(join(repo,name)), sha, name);
  assert.equal(await fileHash(sealed.model.path), sealed.model.sha256);
  assert.equal(await fileHash(sealed.dependencies.executable), sealed.dependencies.pythonSha256);
  for (const exe of Object.values(sealed.dependencies.poppler)) assert.equal(await fileHash(exe.path), exe.sha256);
  assert.equal(process.version, sealed.node.version);
  const python = JSON.parse(execFileSync(sealed.dependencies.executable,['-c','import importlib.metadata as m,json,sys; print(json.dumps({p:m.version(p) for p in sys.argv[1:]}))',...Object.keys(sealed.dependencies.packages)]));
  assert.deepEqual(python,Object.fromEntries(Object.entries(sealed.dependencies.packages).map(([k,v])=>[k,v.version])));
  return { source: sealed.sourceSha256, dist: sealed.cli.distSha256, model: sealed.model,
    cli: sealed.cli.path, python: sealed.dependencies.executable,
    measurements: {cpuCount:availableParallelism()},
    plugin: await fileHash(xpi), runner: Object.fromEntries(historicalRunner.map(k=>[k,digest(readFileSync(join(original,k)))])),
    adapter: digest(readFileSync(new URL(import.meta.url))), vault: await fileHash(vaultTool) };
}

function verifyFrozen(protocol) {
  assert.equal(readJson(freeze).protocol_sha256,digest(readFileSync(plan)), 'evaluation preregistration changed');
  assert.deepEqual(protocol.policy,policy);
  assert.equal(protocol.releaseSha,releaseSha);
}

// Only licensed local first-batch data enters this adapter. The detector gets no label file.
export async function blindDocuments() {
  verifyFrozen(readJson(plan));
  const bind = readJson(join(work,'opened-receipt.json'));
  const labels = pinnedJson(manifest,bind.manifest);
  assert(Array.isArray(labels) && labels.length && new Set(labels.map(l=>l.sha256)).size === labels.length);
  return labels.map((l,i)=>{
    assert.match(l.sha256,/^[a-f0-9]{64}$/u);
    assert.equal(l.path,`pdf/${l.sha256}.pdf`);
    assert(Number.isInteger(l.pages) && l.pages>0);
    const path = join(opened,l.path);
    assert.equal(realpathSync(path),path);
    assert(contained(opened,path));
    return {id:alias(i),sha256:l.sha256,page_count:l.pages,path,language:l.language,source:l.public_annotation_source,checks:l.checks};
  });
}

async function projectPluginRunner(rows, fp) {
  const generated = join(work,'runner');
  mkdirSync(generated,{mode:0o700});
  const allow = join(work,'inputs.local.json');
  const allowSha = writeJson(allow,{documents:rows.map(({id,sha256,page_count,path})=>({id,sha256,page_count,path}))});
  // Keep the original offline sandbox, validation, import, menu and capture stages.
  let code = readFileSync(join(original,'run.sh'),'utf8');
  code = pct(code,'project=$(cd -- "$runner/../../.." && pwd -P)',`project=${JSON.stringify(repo.replace(/\/$/u,''))}`);
  code = pct(code,'allowlist=$project/build/zotero-figure/score/subset.local.json',`allowlist=${JSON.stringify(allow)}`);
  code = pct(code,'allowlist_sha=b7f1e4a5e75446b1ce7748a7edd28db43eed5adfb1d6697920702ca35748e471',`allowlist_sha=${allowSha}`);
  code = pct(code,'out=$base/$run_id',`out=${JSON.stringify(output)}`);
  code = pct(code,'phase_seconds=5400; expected_count=17',`phase_seconds=3600; expected_count=${rows.length}`);
  code = pct(code,'timeout -k 5s "$((2 * phase_seconds + 35))s"','timeout -k 5s "$((phase_seconds + 180))s"');
  writeFileSync(join(generated,'run.sh'),code,{mode:0o700,flag:'wx'});
  for (const key of historicalRunner.slice(1)) {
    const content = readFileSync(join(original,key),'utf8');
    assert.equal(digest(content),fp.runner[key]);
    writeFileSync(join(generated,key), key==='bootstrap.js' ? pct(content,'["first", "cached-png-reanalysis"]','["first"]') : content,
      {mode:0o600,flag:'wx'});
  }
  execFileSync('/usr/bin/bash',['-n',join(generated,'run.sh')]);
  return join(generated,'run.sh');
}

async function main(mode) {
  const fp = await fingerprints();
  if (mode==='smoke') {
    assert.equal(fp.plugin,'3d6928199a27c04eb9c9c019fa5c26ee32f6848375e1ae14e5e9cb7feeedf99a');
    assert.equal(await fileHash(join(release,'integrity.json')),releaseSha);
    return console.log('Frozen source, dist, model, public plugin and trusted first-release metadata: OK. No inputs opened.');
  }
  if (mode==='open-first') {
    assert.equal(await fileHash(join(release,'integrity.json')),releaseSha);
    assert.equal(readFileSync(join(vault,'evaluator/r00000001.integrity.sha256'),'utf8').trim(),releaseSha);
    assert(!existsSync(work),'one-time blind workspace already exists');
    mkdirSync(work,{mode:0o700}); chmodSync(work,0o700);
    writeJson(plan,{releaseSha,policy,fp});
    const run = (...args)=>execFileSync(vaultTool,args,{encoding:'utf8',timeout:120000,stdio:['ignore','pipe','pipe']});
    run('freeze',release,'--protocol',plan,'--receipt',freeze);
    run('unseal',release,'--protocol',plan,'--receipt',freeze,'--identity',join(vault,'evaluator/identity'),'--out',opened,'--confirm','FROZEN-EVALUATION');
    writeJson(join(work,'opened-receipt.json'),{manifest:await fileHash(manifest), releaseSha});
    const docs = await blindDocuments();
    console.log(JSON.stringify({papers:docs.length,pages:docs.reduce((n,d)=>n+d.page_count,0)}));
    return;
  }
  assert(['v3','plugin'].includes(mode),'usage: blind-run.mjs smoke|open-first|v3|plugin');
  const protocol = readJson(plan);
  verifyFrozen(protocol);
  assert.deepEqual(fp,protocol.fp,'frozen detector, model or runner changed after opening');
  const rows = await blindDocuments();
  for (const doc of rows) {
    assert.equal(await fileHash(doc.path),doc.sha256);
    assert.equal(pageCount(doc.path),doc.page_count,doc.id);
  }
  if (mode==='plugin') {
    const driver = await projectPluginRunner(rows,fp);
    const runId='blind1-v3-fidelity-first';
    const seal=execFileSync('/usr/bin/bash',[driver,'seal',runId,xpi],{encoding:'utf8',timeout:120000}).split(/\s+/u)[0];
    assert.match(seal,/^[a-f0-9]{64}$/u);
    const res=spawnSync('/usr/bin/bash',[driver,'formal',runId,xpi,seal],{stdio:'inherit',timeout:3900000});
    assert.ifError(res.error);
    assert.equal(res.status,0,'plugin observation terminal failed');
    console.log(JSON.stringify({arm:mode,papers:rows.length,runnerSeal:seal,records:await fileHash(join(output,'records.sha256'))}));
    return;
  }
  mkdirSync(root('v3'),{mode:0o700});
  const results=[];
  const env={...process.env,PYTHONDONTWRITEBYTECODE:'1',PDF_FIGURES_V3_PYTHON:fp.python,PDF_FIGURES_V3_VISION_CACHE:'0',PDF_FIGURES_V3_VISION_TIMING:'1'};
  delete env.NODE_OPTIONS;
  delete env.NODE_PATH;
  for (const doc of rows) {
    const started=performance.now();
    const result=spawnSync(process.execPath,[fp.cli,'--pipeline','v3','--model',fp.model.path,'--',doc.path],{cwd:repo,env,maxBuffer:64*1024*1024,timeout:Math.max(180000,doc.page_count*15000)});
    const out=result.stdout??Buffer.alloc(0), err=result.stderr??Buffer.alloc(0);
    const seconds=(performance.now()-started)/1000;
    writeFileSync(join(root('v3'),`${doc.id}.json`),out,{mode:0o600,flag:'wx'});
    writeFileSync(join(root('v3'),`${doc.id}.stderr`),err,{mode:0o600,flag:'wx'});
    let timing=null,error=null;
    try {
      assert.ifError(result.error); assert.equal(result.status,0);
      validateV3(doc,JSON.parse(out)); timing=coldVisionTiming(err,doc.page_count);
    } catch (e) { error=e.message; }
    results.push({id:doc.id,sha256:doc.sha256,pages:doc.page_count,status:error?'error':'ok',seconds,stdout:digest(out),stderr:digest(err),timing,error});
    console.log(JSON.stringify({arm:mode,paper:doc.id,pages:doc.page_count,ok:!error,seconds}));
  }
  const receipt=writeJson(join(root('v3'),'receipt.json'),{protocol:digest(readFileSync(plan)),results});
  console.log(JSON.stringify({arm:mode,papers:rows.length,receipt}));
  if (results.some(x=>x.status!=='ok')) process.exitCode=1;
}

if (process.argv[1] && resolve(process.argv[1])===new URL(import.meta.url).pathname) await main(process.argv[2]);
