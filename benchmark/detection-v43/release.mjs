import assert from 'node:assert/strict';
import { join } from 'node:path';
import { digest, isEntry, repo } from '../detection-v3/custody.mjs';
import { packageBrowser, readBrowserPackage, wasmMember } from '../detection-v42/package-browser.mjs';
import { runWasm, verifyWasm } from '../detection-v42/wasm-proof.mjs';

export const root = join(repo, 'build/v43');
export const audit = join(repo, 'build/v4.3-audit');
export const ceiling = 2141 * 65536;

// Emscripten reserves 20% on growth, rounded up to a WASM page. Bound that
// speculative reserve *and* the memory descriptor. Never change ORT kernels,
// heap offsets, input shape or Q8 weights. A different loader needs re-profiling.
function ortLoader(source) {
  assert.equal(digest(source), '2de262ca1fe2d6e0ef9236bf77632fa01de232ce7b6a33071c37637ee53f4669');
  const reserve = 'c=Math.min(c,a+100663296)';
  const descriptor = 'initial:256,maximum:65536,shared:!0';
  for (const needle of [reserve, descriptor]) assert.equal(source.split(needle).length, 2);
  return source.replace(reserve, `c=Math.min(c,a+100663296,${ceiling})`)
    .replace(descriptor, `initial:256,maximum:${ceiling / 65536},shared:!0`);
}
export const release = { buildRoot: root, engineVersion: '4.3.0', worker: 'v4/inference-worker.js', ortLoader };

export function browserPackage() {
  const pkg = readBrowserPackage(release);
  const { files } = pkg.metadata.manifest;
  assert.equal(files[wasmMember].sha256, '040d52ce5066707a10d45cb9500c35e70a9c2fb33c4fb63428da9ae45b956b97');
  return pkg;
}

if (isEntry(import.meta.url)) {
  const [action, id = 'local'] = process.argv.slice(2);
  if (action === 'package') console.log(packageBrowser(release));
  else if (action === 'run' || action === 'verify') {
    const proof = await (action === 'run' ? runWasm : verifyWasm)(id, release);
    for (const row of proof.papers) console.log(row.paper, row.pages, row.browserIndexSha256, row.abortLatencyMs);
  } else throw new Error('Use package | run | verify');
}
