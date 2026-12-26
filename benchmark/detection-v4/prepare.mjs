import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import AdmZip from 'adm-zip';
import { digest, repo } from '../detection-v3/custody.mjs';
import { checkModel, modelSha256 } from '../../dist/v4/detector.js';

const input = process.argv[2] ?? join(repo, 'build/zotero-figure/run/assets/zotero-figure-v1.0.9.xpi');
const bytes = readFileSync(input);
if (digest(bytes) !== '14a1f9b2bc6ac9aae6038b3707b3c51fdea08e757ce91f2160fd26cce68f58f9')
  throw new Error('Expected the unmodified official Zotero Figure v1.0.9 XPI');
const model = new AdmZip(bytes).readFile('chrome/content/models/darknoah99/DocLayout-YOLO-DocStructBench-onnx/doclayout-yolo-docstructbench-q8-6c25a56c.onnx');
if (!model) throw new Error('Missing ONNX member');
checkModel(digest(model));
const dir = join(repo, 'build/v4/vision');
mkdirSync(dir, { recursive: true });
const path = join(dir, 'model.onnx'), tmp = `${path}.${process.pid}.tmp`;
try {
  writeFileSync(tmp, model, { flag: 'wx', mode: 0o600 });
  renameSync(tmp, path);
} finally {
  rmSync(tmp, { force: true });
}
console.log(JSON.stringify({ path, bytes: model.length, sha256: modelSha256 }));
