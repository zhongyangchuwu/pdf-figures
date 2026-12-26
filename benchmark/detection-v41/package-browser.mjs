import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, posix } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const repo = fileURLToPath(new URL('../../', import.meta.url));
const dist = join(repo, 'dist');
const parent = join(repo, 'build/v41');
const destination = join(parent, 'engine-browser');
const entry = 'v4/browser.js';
const pdfEntry = 'pdfjs/legacy/build/pdf.mjs';
const ortEntry = 'ort/ort.wasm.min.mjs';
const externals = new Map([['pdfjs-dist/legacy/build/pdf.mjs', pdfEntry], ['onnxruntime-web/wasm', ortEntry]]);
const { dependencies } = JSON.parse(readFileSync(join(repo, 'package.json')));

// PDF.js publishes compatibility aliases even in its ESM distribution. No host/global
// aliases are needed here because both the document API and worker are explicit modules.
function withoutGlobal(source, name) {
  const result = source.replace(new RegExp(`^globalThis\\.${name} = \\{[\\s\\S]*?^\\};\\n`, 'mu'), '');
  assert.notEqual(source, result, `unexpected PDF.js ${name} export layout`);
  return result;
}

function dependency(name) {
  const path = join(repo, 'node_modules', name);
  const { version } = JSON.parse(readFileSync(join(path, 'package.json')));
  assert.equal(version, dependencies[name], `installed ${name} does not match its pin`);
  return { path, version };
}

function linkEngine(stage, output) {
  const seen = new Set();
  function visit(filename) {
    assert(/^(?:[\w-]+\/)*[\w-]+\.js$/u.test(filename), `unexpected emitted module name: ${filename}`);
    if (seen.has(filename)) return;
    seen.add(filename);
    const source = readFileSync(join(dist, filename), 'utf8');
    const ast = ts.createSourceFile(filename, source, ts.ScriptTarget.Latest, false, ts.ScriptKind.JS);
    const edits = [];
    function link(node) {
      const specifier = ts.isImportDeclaration(node) || ts.isExportDeclaration(node) ? node.moduleSpecifier
        : ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword ? node.arguments[0] : undefined;
      if (specifier) {
        assert(ts.isStringLiteral(specifier), `nonliteral import in ${filename}`);
        const { text } = specifier;
        const external = externals.get(text);
        if (external) {
          const relative = posix.relative(posix.dirname(filename), external);
          edits.push([specifier.getStart(ast), specifier.end, JSON.stringify(relative.startsWith('.') ? relative : `./${relative}`)]);
        } else {
          assert(text.startsWith('./') || text.startsWith('../'), `unmapped browser import ${text} in ${filename}`);
          visit(posix.join(posix.dirname(filename), text));
        }
      }
      ts.forEachChild(node, link);
    }
    link(ast);
    let linked = source;
    for (const [start, end, replacement] of edits.sort((a, b) => b[0] - a[0])) {
      linked = linked.slice(0, start) + replacement + linked.slice(end);
    }
    output(stage, filename, linked);
  }
  visit(entry);
}

const pdfjs = dependency('pdfjs-dist');
const ort = dependency('onnxruntime-web');
mkdirSync(parent, { recursive: true });
assert.equal(realpathSync(parent), parent, 'browser output must be under build/v41');
const stage = mkdtempSync(join(parent, '.engine-browser-'));
const files = {};
function output(root, name, value) {
  assert(!Object.hasOwn(files, name), `duplicate package member: ${name}`);
  mkdirSync(dirname(join(root, name)), { recursive: true });
  writeFileSync(join(root, name), value);
  files[name] = { bytes: Buffer.byteLength(value), sha256: createHash('sha256').update(value).digest('hex') };
}
function vendor(from, to, transform) {
  const value = transform ? transform(readFileSync(from, 'utf8')) : readFileSync(from);
  output(stage, to, value);
}
const withoutMap = source => source.replace(/^\/\/# sourceMappingURL=.*\n?$/gmu, '');
// The npm distribution has copyright headers but does not include the full upstream license.
// https://github.com/microsoft/onnxruntime/blob/v1.26.0/LICENSE
const ortLicense = `MIT License

Copyright (c) Microsoft Corporation

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
`;
try {
  linkEngine(stage, output);
  for (const [filename, alias] of [['pdf.mjs', 'pdfjsLib'], ['pdf.worker.mjs', 'pdfjsWorker']]) {
    const path = `legacy/build/${filename}`;
    vendor(join(pdfjs.path, path), `pdfjs/${path}`, source => {
      const privateModule = withoutGlobal(source, alias);
      return withoutMap(privateModule.replace(/^\{\n  globalThis\._pdfjsTestingUtils = \{[\s\S]*?^\}\n/mu, ''));
    });
  }
  vendor(join(pdfjs.path, 'LICENSE'), 'pdfjs/LICENSE');
  for (const directory of ['cmaps', 'standard_fonts', 'wasm']) {
    for (const filename of readdirSync(join(pdfjs.path, directory)).sort()) {
      vendor(join(pdfjs.path, directory, filename), `pdfjs/${directory}/${filename}`);
    }
  }
  for (const filename of ['ort.wasm.min.mjs', 'ort-wasm-simd-threaded.mjs', 'ort-wasm-simd-threaded.wasm']) {
    vendor(join(ort.path, 'dist', filename), `ort/${filename}`, filename.endsWith('.mjs') ? withoutMap : undefined);
  }
  output(stage, 'ort/LICENSE', ortLicense);
  const manifest = JSON.stringify({ schema: 1, entry, pdfjs: pdfjs.version, ort: ort.version,
    files: Object.fromEntries(Object.entries(files).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)) }, null, 2) + '\n';
  writeFileSync(join(stage, 'manifest.json'), manifest);
  rmSync(destination, { recursive: true, force: true });
  renameSync(stage, destination);
  console.log(JSON.stringify({ directory: destination, entry, files: Object.keys(files).length,
    manifestSha256: createHash('sha256').update(manifest).digest('hex') }));
} finally {
  rmSync(stage, { recursive: true, force: true });
}
