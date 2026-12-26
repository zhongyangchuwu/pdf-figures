import assert from 'node:assert/strict';
import { existsSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { digest, fileHash, isEntry, pinnedJson, treeHash, writeJson } from '../detection-v3/custody.mjs';
import { hash, local, out, scripts, source } from './custody.mjs';
import { crops } from './score.mjs';
import { markdown, results } from './results.mjs';
import { gallery } from './gallery.mjs';

const bundle = join(out, 'bundle-sha256.json');
const path = name => join(out, name);

function inspect(html, summary) {
  const anchors = [...html.matchAll(/ id="([^"]+)"/gu)].map(m => m[1]);
  const ids = new Set(anchors);
  assert.equal(anchors.length, ids.size, 'duplicate HTML id');
  const links = [...html.matchAll(/ (?:href|for)="([^"]+)"/gu)].map(m => m[1]);
  for (const link of links) assert(ids.has(link.replace(/^#/u, '')), `unresolved destination: ${link}`);
  const pages = [...html.matchAll(/<article id="([^"]+)">/gu)].map(m => m[1]);
  assert.equal(pages.length, summary.pages);
  for (const group of Object.values(summary.categories)) for (const id of group) assert(pages.includes(id));
  for (const id of summary.sample) assert(pages.includes(id));
  const embedded = html.match(/<img /gu).length;
  assert.equal(embedded, html.match(/ src="data:image\/png;base64,/gu).length);
  assert.equal(embedded, readdirSync(crops).length + readdirSync(source).length);
  assert(!html.includes(local) && !html.includes('<script'));
  return { pages: pages.length, embedded, links: links.length };
}

async function deliver(mode, expected) {
  const publish = mode === 'publish';
  if (publish) assert(!existsSync(bundle), 'the report is already sealed');
  const data = await results();
  const { summary } = data;
  const { readme, report } = markdown(summary);
  const html = gallery(data);
  const checks = inspect(html, summary);
  const files = { 'summary.json': `${JSON.stringify(summary, null, 2)}\n`, 'benchmark.md': readme, 'report.md': report, 'index.html': html };
  const hashes = { 'geometry.json': summary.geometrySha };
  for (const [name, content] of Object.entries(files)) {
    hashes[name] = digest(content);
    if (publish) writeFileSync(path(name), content, { flag: 'wx', mode: 0o600 });
    assert.equal(await fileHash(path(name)), hashes[name], `report replay: ${name}`);
  }
  const manifest = { files: hashes, source: treeHash(source), crops: treeHash(crops), scripts: treeHash(scripts),
    protocol: summary.protocol, reference: summary.reference, observed: summary.observedSha, review: summary.adjudicationSha };
  const bundleSha = publish ? writeJson(bundle, manifest) : expected ?? hash(bundle);
  assert.deepEqual(pinnedJson(bundle, bundleSha), manifest, 'bundle verification failed');
  console.log(JSON.stringify({ verified: true, mode, ...checks, bundleSha, freeze: summary.freezeSha,
    primary: summary.lanes.primary, sealed: summary.lanes.sealed.targets, census: summary.lanes.census.targets,
    wild: summary.audit.wild, categories: Object.fromEntries(Object.entries(summary.categories).map(([k, a]) => [k, a.length])),
    regression: summary.regression, output: path('index.html') }, null, 2));
}

if (isEntry(import.meta.url)) {
  process.umask(0o077);
  const [mode, expected] = process.argv.slice(2);
  assert(mode === 'verify' || mode === 'publish', 'Expected publish or verify [bundle SHA-256]. Neither performs inference.');
  await deliver(mode, expected);
}
