import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { IndexCache, sha256 } from '../dist/v4/cache.js';
import { engineVersion } from '../dist/v4/index.js';
import { DetectionEngineV4 } from '../dist/v4/node.js';

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'visual-index-'));
  t.after(() => rm(root, { force: true, recursive: true }));
  const path = join(root, 'article.pdf');
  const source = Buffer.from('%PDF-1.7\n%original bytes');
  await writeFile(path, source);
  const index = { schemaVersion: '1.0', engineVersion, docHash: sha256(source),
    pages: [{ page: 1, width: 580, height: 810, rotation: 0 }], items: [] };
  return { root, path, index, cache: new IndexCache(root) };
}

test('reopens by content without a model, invalidates replaced bytes, and honors cancellation', async t => {
  const { root, path, index, cache } = await fixture(t);
  await cache.write(index);
  const reader = new DetectionEngineV4({ cacheDir: root, modelPath: join(root, 'absent.onnx') });
  const copy = join(root, 'relocated.pdf');
  await writeFile(copy, await readFile(path));
  assert.deepEqual(await reader.index(copy), index);
  await assert.rejects(reader.index(path, { signal: AbortSignal.abort() }), { name: 'AbortError' });
  await writeFile(path, '%PDF-1.7\n%replacement');
  await assert.rejects(reader.index(path), /absent\.onnx/u);
});

test('competing writers leave a single complete index; invalid or stale data never appears as a hit', async t => {
  const { root, cache, index } = await fixture(t);
  await Promise.all([cache.write(index), cache.write(index)]);
  const files = (await readdir(root, { recursive: true })).filter(file => /\.(?:json|png|tmp)$/u.test(file));
  assert.equal(files.length, 1);
  const path = join(root, files[0]);
  assert.deepEqual(await cache.read(index.docHash), index);
  const entry = JSON.parse(await readFile(path, 'utf8'));
  entry.index.pages[0].height = 1;
  await writeFile(path, JSON.stringify(entry));
  assert.equal(await cache.read(index.docHash), undefined);
  for (const stale of [{ engineVersion: 'old' }, { schemaVersion: '2.0' }, { docHash: '0'.repeat(64) }]) {
    const old = { ...index, ...stale };
    await writeFile(path, JSON.stringify({ index: old, sha256: sha256(JSON.stringify(old)) }));
    assert.equal(await cache.read(index.docHash), undefined);
  }
  await writeFile(path, '{');
  assert.equal(await cache.read(index.docHash), undefined);
});

test('refuses a substituted model before evaluating an untrusted graph', async t => {
  const { path } = await fixture(t);
  const reader = new DetectionEngineV4({ cacheDir: false, modelPath: path });
  await assert.rejects(reader.index(path), /model SHA-256/u);
});
