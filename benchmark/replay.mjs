import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import { isDeepStrictEqual, parseArgs } from 'node:util';

const usage = 'Usage: node benchmark/replay.mjs --corpus <file> --geometry <directory> --output <file>\n'
  + '       [--baseline <file>] [--profile <file>] [--diagnostics <file>]\n'
  + '       Repeat --corpus, --geometry, or --baseline to combine inputs.';
const dist = resolve(import.meta.dirname, '../dist');
const backend = 'local-rules';
const adapterVersion = '4'; // Keep the report identity accepted by the historical evaluator.
const validId = (id) => typeof id === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(id);
const validSha = (hash) => typeof hash === 'string' && /^[a-f0-9]{64}$/i.test(hash);
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
const sameSha = (actual, expected) => typeof actual === 'string' && actual.toLowerCase() === expected.toLowerCase();
const errorMessage = (error) => error instanceof Error ? error.message : String(error);

function replayOptions() {
  const repeated = { type: 'string', multiple: true, default: [] };
  const { values, tokens } = parseArgs({
    options: {
      corpus: repeated,
      geometry: repeated,
      baseline: repeated,
      output: { type: 'string' },
      profile: { type: 'string' },
      diagnostics: { type: 'string' },
      help: { type: 'boolean' },
    },
    tokens: true,
  });
  const seen = new Set();
  for (const token of tokens) {
    if (token.kind !== 'option') continue;
    if (token.value !== undefined && !token.value.trim()) throw new Error(`Missing value for ${token.rawName}`);
    if (seen.has(token.name) && !Array.isArray(values[token.name])) throw new Error(`Duplicate ${token.rawName}`);
    seen.add(token.name);
  }
  if (!values.help) {
    for (const key of ['corpus', 'geometry', 'output']) {
      if (!values[key]?.length) throw new Error(`Missing --${key}`);
    }
  }
  return values;
}

function parseJson(bytes, path) {
  try {
    return JSON.parse(bytes.toString('utf8'));
  } catch (error) {
    throw new Error(`Invalid JSON in ${path}: ${errorMessage(error)}`);
  }
}

function loadDocuments(paths) {
  const documents = new Map();
  const seenHashes = new Set();
  for (const path of paths) {
    const corpus = parseJson(readFileSync(path), path);
    if (!Array.isArray(corpus?.documents)) throw new Error(`Missing documents in corpus: ${path}`);
    for (const document of corpus.documents) {
      const id = document?.id;
      if (!validId(id)) throw new Error(`Invalid document id in ${path}: ${id}`);
      if (documents.has(id)) throw new Error(`Duplicate document id: ${id}`);
      const legacySha = document.pdf?.sha256;
      const hash = document.sha256 ?? legacySha;
      if (!validSha(hash) || (legacySha !== undefined && !sameSha(legacySha, hash))) {
        throw new Error(`Invalid PDF SHA-256 in ${path}: ${id}`);
      }
      const key = hash.toLowerCase();
      if (seenHashes.has(key)) throw new Error(`Duplicate PDF hash: ${id}`);
      seenHashes.add(key);
      documents.set(id, hash);
    }
  }
  if (!documents.size) throw new Error('Corpus is empty');
  return documents;
}

function findCapture(directories, id) {
  const paths = directories.map((directory) => resolve(directory, `${id}.json`)).filter(existsSync);
  if (paths.length !== 1) throw new Error(`Expected one native capture for ${id}, found ${paths.length}`);
  return paths[0];
}

function validRect(rect) {
  return Array.isArray(rect) && rect.length === 4 && rect.every(Number.isFinite)
    && rect[0] < rect[2] && rect[1] < rect[3];
}

// Captures contain unrotated native PDF geometry, never gold boxes or rendered pixels.
function readCapture(path, id, pdfSha256) {
  const bytes = readFileSync(path);
  const capture = parseJson(bytes, path);
  if (capture?.documentId !== id || !sameSha(capture.pdfSha256, pdfSha256)) {
    throw new Error(`Native input identity differs: ${id}`);
  }
  if (typeof capture.sourceFingerprint !== 'string' || !capture.sourceFingerprint.trim()) {
    throw new Error(`Missing source fingerprint: ${id}`);
  }
  if (!Array.isArray(capture.pages) || !capture.pages.length) throw new Error(`Missing pages: ${id}`);
  for (const [index, page] of capture.pages.entries()) {
    if (page?.pageIndex !== index || !validRect(page.viewBox)
      || (page.rotation !== undefined && page.rotation !== 0)
      || !Array.isArray(page.text) || !page.text.every((text) => typeof text?.text === 'string'
        && validRect(text.rect) && Number.isFinite(text.fontSize) && text.fontSize > 0)
      || !Array.isArray(page.graphics) || !page.graphics.every(validRect)) {
      throw new Error(`Invalid unrotated native page: ${id}/${index}`);
    }
  }
  return { capture, captureSha256: sha256(bytes) };
}

function loadBaselines(paths, documents) {
  const baselines = new Map();
  for (const path of paths) {
    const report = parseJson(readFileSync(path), path);
    if (!Array.isArray(report?.observations)) throw new Error(`Missing observations in baseline: ${path}`);
    for (const observation of report.observations) {
      const id = observation?.documentId;
      if (!validId(id) || !validSha(observation.pdfSha256)) {
        throw new Error(`Invalid baseline document identity in ${path}: ${id}`);
      }
      if (baselines.has(id)) throw new Error(`Duplicate baseline: ${id}`);
      baselines.set(id, observation);
    }
  }
  for (const [id, hash] of documents) {
    const baseline = baselines.get(id);
    if (!sameSha(baseline?.pdfSha256, hash)) throw new Error(`Missing/different baseline: ${id}`);
    if (baseline.status !== 'completed'
      || typeof baseline.parsed?.sourceFingerprint !== 'string' || !baseline.parsed.sourceFingerprint.trim()
      || !Array.isArray(baseline.parsed.regions) || !Array.isArray(baseline.objectGroups)) {
      throw new Error(`Baseline lacks a completed replay result or source fingerprint: ${id}`);
    }
  }
  return baselines;
}

async function loadCore() {
  try {
    const { localDocumentRegions, parseLocalRuleProfile } = await import('../dist/local-rules/index.js');
    const { documentObjectGroups } = await import('../dist/object-groups.js');
    return { localDocumentRegions, parseLocalRuleProfile, documentObjectGroups };
  } catch (error) {
    if (error.code === 'ERR_MODULE_NOT_FOUND') {
      throw new Error(`Could not load built PDF Figures modules; run npm run build first. ${errorMessage(error)}`);
    }
    throw error;
  }
}

function builtSourceHashes() {
  const files = readdirSync(dist, { recursive: true }).filter((path) => path.endsWith('.js')).sort();
  return Object.fromEntries(files.map((path) => [
    `dist/${path.split(sep).join('/')}`,
    sha256(readFileSync(join(dist, path))),
  ]));
}

async function main() {
  let args;
  try {
    args = replayOptions();
  } catch (error) {
    throw new Error(`${errorMessage(error)}\n${usage}`);
  }
  if (args.help) {
    console.log(usage);
    return;
  }

  const outputPaths = [args.output, args.diagnostics].filter(Boolean);
  if (args.diagnostics && resolve(args.output) === resolve(args.diagnostics)) {
    throw new Error('Output paths must be distinct');
  }
  for (const path of outputPaths) {
    if (existsSync(path)) throw new Error(`Output already exists: ${path}`);
  }
  const documents = loadDocuments(args.corpus);
  const comparisonRequested = args.baseline.length > 0;
  const baselines = comparisonRequested ? loadBaselines(args.baseline, documents) : null;
  const { localDocumentRegions, parseLocalRuleProfile, documentObjectGroups } = await loadCore();
  let profile;
  try {
    profile = parseLocalRuleProfile(args.profile ? readFileSync(args.profile, 'utf8') : '');
  } catch (error) {
    throw new Error(`Invalid profile ${args.profile}: ${errorMessage(error)}`);
  }

  const replay = { comparisonRequested, inputs: [], comparisons: [] };
  const observations = [];
  const run = {
    id: `local-rule-replay-${Date.now()}-${sha256(profile.fingerprint).slice(0, 12)}`,
    sourceCommit: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: import.meta.dirname, encoding: 'utf8' }).trim(),
    sourceTree: 'dist',
    sourceSha256: builtSourceHashes(),
    profile: { version: profile.version, rules: profile.rules, association: profile.association },
    profileFingerprint: profile.fingerprint,
    host: `Node ${process.version}; native PDF text/graphics replay`,
    startedAt: new Date().toISOString(),
    protocol: 'Production local rules and object grouping on unrotated native captures. PDF SHA-256 is checked against capture metadata, not against PDF bytes. Duration covers replay only, including optional diagnostics; it excludes capture, rendering and scoring. No gold geometry is used as rule input.',
  };
  const diagnostics = args.diagnostics
    ? { schemaVersion: 1, profileFingerprint: profile.fingerprint, documents: [] }
    : null;

  let failed = 0;
  for (const [documentId, pdfSha256] of documents) {
    const path = findCapture(args.geometry, documentId);
    const { capture, captureSha256 } = readCapture(path, documentId, pdfSha256);
    const baseline = baselines?.get(documentId);
    const events = diagnostics ? [] : null;
    const observation = { documentId, pdfSha256, backend, adapterVersion, modelRevision: null, mode: 'cold', status: 'completed' };
    const started = performance.now();
    try {
      const regions = localDocumentRegions(capture.pages, profile, events ? (event) => events.push(event) : undefined);
      const objectGroups = documentObjectGroups(regions);
      observation.durationMs = performance.now() - started;
      observation.parsed = {
        schemaVersion: 1,
        sourceFingerprint: capture.sourceFingerprint,
        backend,
        modelRevision: null,
        durationMs: observation.durationMs,
        pages: capture.pages.map(({ pageIndex, viewBox }) => ({ pageIndex, viewBox, rotation: 0 })),
        regions,
      };
      observation.objectGroups = objectGroups;
    } catch (error) {
      observation.status = 'failed';
      observation.failure = errorMessage(error);
      observation.durationMs = performance.now() - started;
      failed++;
    }
    if (baseline) {
      // Compare the reported JSON values, independent of object property order and timing.
      const result = observation.status === 'completed' && JSON.parse(JSON.stringify({
        regions: observation.parsed.regions,
        objectGroups: observation.objectGroups,
      }));
      replay.comparisons.push({
        documentId,
        regionsIdentical: !!result && isDeepStrictEqual(result.regions, baseline.parsed.regions),
        objectGroupsIdentical: !!result && isDeepStrictEqual(result.objectGroups, baseline.objectGroups),
        baselineStatus: baseline.status,
        status: observation.status,
      });
    }
    observations.push(observation);
    replay.inputs.push({
      documentId,
      path,
      sha256: captureSha256,
      sourcePages: capture.pages.length,
      decoder: capture.decoder,
      captureHarnessSha256: capture.harnessSha256,
    });
    if (diagnostics) diagnostics.documents.push({ documentId, events });
  }

  run.finishedAt = new Date().toISOString();
  const report = { schemaVersion: 1, run, observations, replay };
  writeFileSync(args.output, `${JSON.stringify(report, null, 2)}\n`, { flag: 'wx' });
  if (diagnostics) writeFileSync(args.diagnostics, `${JSON.stringify(diagnostics, null, 2)}\n`, { flag: 'wx' });
  console.log(JSON.stringify({
    output: args.output,
    documents: observations.length,
    failed,
    profileFingerprint: profile.fingerprint,
    comparisonRequested,
    comparedDocuments: replay.comparisons.length,
    changedDocuments: comparisonRequested
      ? replay.comparisons.filter((entry) => !entry.regionsIdentical || !entry.objectGroupsIdentical)
        .map((entry) => entry.documentId)
      : null,
    diagnostics: args.diagnostics ?? null,
  }));
  if (failed) process.exitCode = 1;
}

try {
  await main();
} catch (error) {
  console.error(`[local-rule-replay] ${errorMessage(error)}`);
  process.exitCode = 1;
}
