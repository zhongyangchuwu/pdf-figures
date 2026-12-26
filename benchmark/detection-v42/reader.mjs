import assert from 'node:assert/strict';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { digest, repo } from '../detection-v3/custody.mjs';
import { buildRoot, readBrowserPackage } from './package-browser.mjs';

// Work from the installable release, not a potentially changing reader source
// tree. Its worker and cache version must move with the pinned engine ZIP.
const reader = resolve(process.argv[2] ?? join(repo, '../Zotero-Neo-reader'));
const { metadata } = readBrowserPackage();
const stage = mkdtempSync(join(buildRoot, '.reader-'));
const xpi = join(buildRoot, 'zotero-neo-v42.xpi');

// Newer readers overlap the next page's rasterization with ONNX inference
// instead of calling indexPdf. Keep their pipeline and adapt its two hooks.
function splitWorker(text) {
  const hash = 'const docHash = await sha256(data.pdf);';
  const detect = 'async detect(page) {';
  assert(text.includes(hash) && text.includes('withPdf(data.pdf,') &&
    text.includes(detect) && text.includes('scratch = recycled;'), 'Unsupported split worker pipeline');
  return `import { prepareRasterPdf } from './v4/raster-budget.js';
import { bitmapPanels } from './v4/raster-panels.js';
` + text.replace(hash, `${hash}
    data.pdf = await prepareRasterPdf(data.pdf, signal);`).replace(detect, `refinePanels(page, records) {
      for (const [i, record] of records.entries()) {
        const subpanels = bitmapPanels(page, scratch, record);
        if (subpanels) records[i] = { ...record, subpanels };
      }
    },
    ${detect}`);
}

try {
  const vendor = 'vendor/pdf-figures/engine-browser.zip';
  const pin = 'tools/paper-engine.mjs';
  for (const name of ['tools/zip.mjs', pin, vendor]) cpSync(join(reader, name), join(stage, name));
  const load = name => import(pathToFileURL(join(stage, name)).href);
  const { openZip, zipDirectory } = await load('tools/zip.mjs');
  const previous = await load(pin);
  const release = readFileSync(join(reader, 'zotero-neo.xpi'));
  const input = openZip(release);
  const target = JSON.parse(input.read('manifest.json')).applications?.zotero;
  assert.equal(target?.id, 'zotero-neo@zotero-neo');
  assert.match(target.strict_max_version, /^11\./u);
  const oldEngine = new Set(previous.verifyEngine(input, false));
  const source = readFileSync(join(stage, pin), 'utf8');
  const oldHash = digest(readFileSync(join(stage, vendor)));
  assert(source.includes(`const releaseHash = '${oldHash}'`), 'Wrong reader release pin');
  writeFileSync(join(stage, 'tools/new-engine.mjs'), source.replace(oldHash, metadata.zipSha256).replaceAll('v4.1', 'v4.2'));
  cpSync(join(buildRoot, 'engine-browser.zip'), join(stage, vendor));
  const { stageEngine, verifyEngine } = await load('tools/new-engine.mjs');
  const retained = new Map();
  const output = join(stage, 'build/addon');
  const adapters = new Set(['content/engine/worker.mjs', 'content/native-ui.js', 'content/paper-workbench.js',
    'content/preferences/pane.js', 'content/preferences/pane.xhtml', 'content/zotero-neo.js']);
  const session = 'content/engine/inference-session.mjs';
  const split = input.names.includes(session);
  for (const name of input.names) {
    if (oldEngine.has(name)) continue;
    assert(/^[\w./-]+$/u.test(name) && !name.split('/').some(s => !s || s === '.' || s === '..'));
    let bytes = input.read(name);
    if (adapters.delete(name)) {
      let text = bytes.toString('utf8');
      assert(text.includes('v4.1'), `Unexpected reader version in ${name}`);
      if (name === 'content/engine/worker.mjs') {
        assert(text.includes(`index.engineVersion !== '4.1.0'`), 'Unsupported reader worker');
        text = text.replace(`index.engineVersion !== '4.1.0'`, `index.engineVersion !== '4.2.0'`);
        if (split) text = splitWorker(text);
        else assert(text.includes('indexPdf('), 'Unsupported reader entry');
      }
      bytes = Buffer.from(text.replaceAll('v4.1', 'v4.2'));
    }
    if (name === session) bytes = Buffer.from(bytes.toString('utf8').replaceAll('v4.1', 'v4.2'));
    retained.set(name, digest(bytes));
    const file = join(output, name);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, bytes, { flag: 'wx' });
  }
  assert.equal(adapters.size, 0, 'Incomplete reader release');
  stageEngine(output, false);
  zipDirectory(output, join(stage, 'zotero-neo.xpi'));
  // Use the actual release inventory. The working tree can already require
  // other UI bundles which are not part of this installable version.
  const result = openZip(readFileSync(join(stage, 'zotero-neo.xpi')));
  const replacement = verifyEngine(result, false);
  assert.deepEqual([...result.names].sort(), [...retained.keys(), ...replacement].sort());
  for (const [name, sha] of retained) assert.equal(digest(result.read(name)), sha, name);
  renameSync(join(stage, 'zotero-neo.xpi'), xpi);
  console.log(JSON.stringify({ xpi, baseSha256: digest(release), sha256: digest(readFileSync(xpi)), browserZip: metadata.zipSha256 }));
} finally {
  rmSync(stage, { recursive: true, force: true });
}
