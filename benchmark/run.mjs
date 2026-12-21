import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { iouThreshold, scoreDocument } from './score.mjs';

const corpora = ['C', 'D', 'E', 'F'];
const json = async (file) => JSON.parse(await readFile(file, 'utf8'));
const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');
const verify = (condition, message) => { if (!condition) throw new Error(message); };

function validRect(rect) {
  return Array.isArray(rect) && rect.length === 4 && rect.every(Number.isFinite) &&
    rect[0] < rect[2] && rect[1] < rect[3];
}

async function loadCorpus() {
  const documents = new Map();
  for (const corpus of corpora) {
    const source = await json(new URL(`history/corpus-${corpus.toLowerCase()}.json`, import.meta.url));
    for (const { id, pdf, checks } of source.documents) {
      documents.set(id, {
        id, corpus, sha256: pdf.sha256, url: pdf.url,
        expected: checks.map(({ id, objectKind, pageIndex, rect, captionRect }) => ({
          id, kind: objectKind, pageIndex, rect, captionRect,
        })),
      });
    }
  }
  return documents;
}

async function ensurePdf(doc, path, download) {
  let bytes;
  try {
    bytes = await readFile(path);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    verify(download, `Missing ${path}. Provide the PDF or pass --download.`);
    const response = await fetch(doc.url, { signal: AbortSignal.timeout(30_000) });
    verify(response.ok, `${doc.id}: HTTP ${response.status} from ${doc.url}`);
    bytes = Buffer.from(await response.arrayBuffer());
    verify(digest(bytes) === doc.sha256, `${doc.id}: downloaded PDF SHA-256 mismatch`);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, bytes, { flag: 'wx' });
    return;
  }
  verify(digest(bytes) === doc.sha256, `${doc.id}: cached PDF SHA-256 mismatch (${path})`);
}

function loadPredictions(snapshot, corpus) {
  verify(typeof snapshot.engine === 'string' && snapshot.engine && Array.isArray(snapshot.documents), 'Invalid predictions file');
  const byId = new Map();
  for (const { id, sha256, objects } of snapshot.documents) {
    verify(corpus.has(id) && !byId.has(id), `Unknown or duplicate prediction document: ${id}`);
    verify(corpus.get(id).sha256 === sha256, `${id}: prediction PDF SHA-256 mismatch`);
    verify(Array.isArray(objects) && objects.every((o) => o && ['figure', 'table'].includes(o.kind) &&
      Number.isInteger(o.pageIndex) && o.pageIndex >= 0 &&
      (o.rect === null || validRect(o.rect)) && (o.captionRect === null || validRect(o.captionRect))),
    `${id}: invalid predicted object`);
    byId.set(id, objects);
  }
  return byId;
}

function total(documents) {
  const counts = { documents: documents.length, expected: 0, body: 0, caption: 0, paired: 0, predictionsOnSelectedPages: 0 };
  for (const { score } of documents) {
    for (const key of Object.keys(counts)) {
      if (key !== 'documents') counts[key] += score[key];
    }
  }
  return counts;
}

async function main() {
  const { values } = parseArgs({ options: {
    corpus: { type: 'string', multiple: true },
    document: { type: 'string', multiple: true },
    'pdf-dir': { type: 'string', default: 'build/benchmark/pdfs' },
    download: { type: 'boolean' },
    predictions: { type: 'string' },
  } });
  verify(!(values.download && values.predictions), '--download cannot be used with --predictions');
  const corpus = await loadCorpus();
  const snapshot = values.predictions ? await json(values.predictions) : null;
  const saved = snapshot ? loadPredictions(snapshot, corpus) : null;
  const groups = new Set(values.corpus ?? []);
  const ids = new Set(values.document ?? []);
  for (const group of groups) verify(corpora.includes(group), `Unknown corpus: ${group}`);
  for (const id of ids) verify(corpus.has(id), `Unknown document: ${id}`);
  const selected = [...corpus.values()].filter(({ id, corpus }) =>
    (!groups.size || groups.has(corpus)) && (!ids.size || ids.has(id)) &&
    (!saved || groups.size || ids.size || saved.has(id)));
  verify(selected.length > 0, 'No selected documents');
  if (saved) for (const { id } of selected) verify(saved.has(id), `Missing predictions: ${id}`);
  const extract = saved ? null : (await import('../dist/node.js')).extractPdfFigures;
  const documents = [];
  for (const doc of selected) {
    const { id, corpus, sha256, expected } = doc;
    let objects = saved?.get(id);
    let durationMs;
    if (!objects) {
      const path = resolve(values['pdf-dir'], `${id}.pdf`);
      await ensurePdf(doc, path, values.download);
      const start = performance.now();
      const result = await extract(path);
      durationMs = performance.now() - start;
      objects = result.map(({ kind, pageIndex, body, caption }) => ({
        kind, pageIndex, rect: body?.rect ?? null, captionRect: caption.rect,
      }));
    }
    documents.push({ id, corpus, sha256, durationMs, objects, score: scoreDocument(expected, objects) });
  }
  const byCorpus = Object.fromEntries(corpora.filter((group) => documents.some((doc) => doc.corpus === group))
    .map((group) => [group, total(documents.filter((doc) => doc.corpus === group))]));
  const version = snapshot?.version ?? (await json(new URL('../package.json', import.meta.url))).version;
  process.stdout.write(`${JSON.stringify({
    engine: snapshot?.engine ?? 'pdf-figures', version, iouThreshold,
    totals: total(documents), byCorpus, documents,
  }, null, 2)}\n`);
}

try {
  await main();
} catch (error) {
  console.error(`benchmark: ${error.message}`);
  process.exitCode = 1;
}
