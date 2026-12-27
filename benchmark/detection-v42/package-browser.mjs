import assert from 'node:assert/strict';
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, posix, relative, sep } from 'node:path';
import AdmZip from 'adm-zip';
import ts from 'typescript';
import { digest, isEntry, repo, sha } from '../detection-v3/custody.mjs';

export const buildRoot = join(repo, 'build/v42');
export const engineVersion = '4.2.0';
const dist = join(repo, 'dist');
const archiveRoot = 'engine-browser';
const v42 = { buildRoot, engineVersion };
const entry = 'v4/browser.js';
export const wasmMember = 'ort/ort-wasm-simd-threaded.wasm';
const pdfModules = [['pdf.mjs', 'pdfjsLib'], ['pdf.worker.mjs', 'pdfjsWorker']];
const ortModules = ['ort.wasm.min.mjs', 'ort-wasm-simd-threaded.mjs'];
const externals = new Map([
  ['pdfjs-dist/legacy/build/pdf.mjs', 'pdfjs/legacy/build/pdf.mjs'],
  ['onnxruntime-web/wasm', `ort/${ortModules[0]}`],
  ['pdf-lib', 'images/pdf-lib.mjs'],
  ['jpeg-skryba', 'images/jpeg-skryba.mjs'],
]);
const required = [entry, 'v4/detector.js', 'pdfjs/LICENSE', 'ort/LICENSE', wasmMember,
  ...pdfModules.map(([name]) => `pdfjs/legacy/build/${name}`), ...ortModules.map(name => `ort/${name}`),
  'images/pdf-lib.mjs', 'images/jpeg-skryba.mjs', 'images/pdf-lib-LICENSE.md',
  'images/jpeg-skryba-LICENSE', 'images/jpeg-skryba-THIRD-PARTY.md'];
const { dependencies } = JSON.parse(readFileSync(join(repo, 'package.json')));
const readLocal = path => {
  assert.equal(realpathSync(path), path, `Nonlocal browser package file: ${path}`);
  return readFileSync(path);
};
const parse = (name, source) => ts.createSourceFile(name, source, ts.ScriptTarget.Latest, false, ts.ScriptKind.JS);
const withoutMap = source => source.replace(/^\/\/# sourceMappingURL=[^\r\n]*\r?\n?/gmu, '');

function dependency(name) {
  const path = join(repo, 'node_modules', name);
  const { version } = JSON.parse(readFileSync(join(path, 'package.json')));
  assert.equal(version, dependencies[name], `Installed ${name} does not match its pin`);
  return { path, version };
}

function edit(source, changes) {
  for (const [start, end, text] of changes.sort(([a], [b]) => b - a)) {
    source = source.slice(0, start) + text + source.slice(end);
  }
  return source;
}

function linkEngine(output, { engineVersion, worker }) {
  const seen = new Set();
  function visit(name) {
    assert(/^(?:[\w-]+\/)*[\w-]+\.js$/u.test(name), `Unexpected emitted module: ${name}`);
    if (seen.has(name)) return;
    seen.add(name);
    const source = readLocal(join(dist, name)).toString('utf8');
    const ast = parse(name, source);
    const changes = [];
    function link(node) {
      const specifier = ts.isImportDeclaration(node) || ts.isExportDeclaration(node) ? node.moduleSpecifier
        : ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword ? node.arguments[0] : undefined;
      if (specifier) {
        assert(ts.isStringLiteral(specifier), `Nonliteral import in ${name}`);
        const { text } = specifier;
        const external = externals.get(text);
        if (external) {
          const path = posix.relative(posix.dirname(name), external);
          changes.push([specifier.getStart(ast), specifier.end, JSON.stringify(path.startsWith('.') ? path : `./${path}`)]);
        } else {
          assert(text.startsWith('./') || text.startsWith('../'), `Unmapped browser import ${text} in ${name}`);
          visit(posix.join(posix.dirname(name), text));
        }
      }
      ts.forEachChild(node, link);
    }
    link(ast);
    if (name === 'v4/detector.js') checkVersion(ast, engineVersion);
    output(name, withoutMap(edit(source, changes)));
  }
  visit(entry);
  if (worker) visit(worker);
}

function checkVersion(ast, engineVersion) {
  const version = ast.statements.filter(ts.isVariableStatement).flatMap(node => [...node.declarationList.declarations])
    .find(node => ts.isIdentifier(node.name) && node.name.text === 'engineVersion')?.initializer;
  assert(version && ts.isStringLiteral(version) && version.text === engineVersion,
    `Build the ${engineVersion} engine before packaging`);
}

function globalAlias(statement) {
  if (!ts.isExpressionStatement(statement)) return;
  const expr = statement.expression;
  if (!ts.isBinaryExpression(expr) || expr.operatorToken.kind !== ts.SyntaxKind.EqualsToken ||
      !ts.isObjectLiteralExpression(expr.right) || !ts.isPropertyAccessExpression(expr.left)) return;
  if (ts.isIdentifier(expr.left.expression) && expr.left.expression.text === 'globalThis') return expr.left.name.text;
}

function privatePdfModule(name, alias, source) {
  // The consumer uses explicit ESM and worker ports, not PDF.js's compatibility globals.
  const ast = parse(name, source);
  const assignment = ast.statements.filter(node => globalAlias(node) === alias);
  assert.equal(assignment.length, 1, `Unexpected PDF.js ${alias} export layout`);
  const removed = [...assignment];
  if (name === 'pdf.mjs') {
    const testing = ast.statements.filter(node => ts.isBlock(node) && node.statements.length === 1 &&
      globalAlias(node.statements[0]) === '_pdfjsTestingUtils');
    assert.equal(testing.length, 1, 'Unexpected PDF.js testing export layout');
    removed.push(...testing);
  }
  return withoutMap(edit(source, removed.map(node => {
    const end = source[node.end] === '\n' ? node.end + 1 : node.end;
    return [node.getStart(ast), end, ''];
  })));
}

// The pinned runtime tarball omits the upstream license: https://github.com/microsoft/onnxruntime/blob/v1.26.0/LICENSE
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

export function packageBrowser(release = v42) {
  const { buildRoot, engineVersion, ortLoader } = release;
  const directory = join(buildRoot, archiveRoot);
  const archive = `${directory}.zip`;
  const pdfjs = dependency('pdfjs-dist');
  const ort = dependency('onnxruntime-web');
  mkdirSync(buildRoot, { recursive: true });
  assert.equal(realpathSync(buildRoot), buildRoot, 'Expected local browser output directory');
  const previous = lstatSync(directory, { throwIfNoEntry: false });
  assert(!previous || previous.isDirectory(), 'Refusing to replace a redirected engine directory');
  const previousZip = lstatSync(archive, { throwIfNoEntry: false });
  assert(!previousZip || previousZip.isFile(), 'Refusing to replace a redirected engine ZIP');
  const temp = mkdtempSync(join(buildRoot, '.browser-'));
  const stage = join(temp, archiveRoot);
  const files = {};
  function output(name, data) {
    assert(!Object.hasOwn(files, name), `Duplicate package member: ${name}`);
    const path = join(stage, name);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, data);
    files[name] = { bytes: Buffer.byteLength(data), sha256: digest(data) };
  }
  try {
    linkEngine(output, release);
    for (const [name, module, notices] of [['pdf-lib', 'pdf-lib.esm.min.js', ['LICENSE.md']],
      ['jpeg-skryba', 'index.min.js', ['LICENSE', 'THIRD-PARTY.md']]]) {
      const { path } = dependency(name);
      output(externals.get(name), withoutMap(readFileSync(join(path, 'dist', module), 'utf8')));
      for (const file of notices) output(`images/${name}-${file}`, readFileSync(join(path, file)));
    }
    for (const [name, alias] of pdfModules) {
      const member = `legacy/build/${name}`;
      output(`pdfjs/${member}`, privatePdfModule(name, alias, readFileSync(join(pdfjs.path, member), 'utf8')));
    }
    output('pdfjs/LICENSE', readFileSync(join(pdfjs.path, 'LICENSE')));
    for (const folder of ['cmaps', 'standard_fonts', 'wasm']) {
      for (const name of readdirSync(join(pdfjs.path, folder)).sort()) {
        output(`pdfjs/${folder}/${name}`, readFileSync(join(pdfjs.path, folder, name)));
      }
    }
    for (const name of ortModules) {
      const source = readFileSync(join(ort.path, 'dist', name), 'utf8');
      output(`ort/${name}`, withoutMap(ortLoader && name === ortModules[1] ? ortLoader(source) : source));
    }
    output(wasmMember, readFileSync(join(ort.path, 'dist', posix.basename(wasmMember))));
    output('ort/LICENSE', ortLicense);
    const names = Object.keys(files).sort();
    const manifest = JSON.stringify({ schema: 1, entry, engineVersion, pdfjs: pdfjs.version, ort: ort.version,
      files: Object.fromEntries(names.map(name => [name, files[name]])) }, null, 2) + '\n';
    writeFileSync(join(stage, 'manifest.json'), manifest);

    const zip = new AdmZip({ noSort: true }); // Preserve our order without locale-dependent sorting.
    const timestamp = new Date(2000, 0, 1); // ZIP stores local DOS time, not an epoch.
    for (const name of [...names, 'manifest.json']) {
      zip.addFile(`${archiveRoot}/${name}`, readFileSync(join(stage, name))).header.time = timestamp;
    }
    const bytes = zip.toBuffer();
    const stagedArchive = join(temp, `${archiveRoot}.zip`);
    writeFileSync(stagedArchive, bytes);
    rmSync(directory, { recursive: true, force: true });
    renameSync(stage, directory);
    renameSync(stagedArchive, archive);
    return { directory, archive, entry, engineVersion, files: names.length, manifestSha256: digest(manifest), zipSha256: digest(bytes) };
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}

export function readBrowserPackage({ buildRoot, engineVersion, worker } = v42) {
  const directory = join(buildRoot, archiveRoot);
  const archive = `${directory}.zip`;
  const manifestBytes = readLocal(join(directory, 'manifest.json'));
  const manifest = JSON.parse(manifestBytes);
  assert.deepEqual([manifest.schema, manifest.entry, manifest.engineVersion, manifest.pdfjs, manifest.ort],
    [1, entry, engineVersion, dependencies['pdfjs-dist'], dependencies['onnxruntime-web']]);
  for (const name of required) assert(Object.hasOwn(manifest.files, name), `Missing browser package member: ${name}`);
  if (worker) assert(Object.hasOwn(manifest.files, worker), 'Missing inference worker');
  const names = [...Object.keys(manifest.files), 'manifest.json'].sort();
  const disk = readdirSync(directory, { recursive: true, withFileTypes: true }).filter(member => !member.isDirectory());
  assert(disk.every(member => member.isFile()), 'Browser directory contains a link or special file');
  assert.deepEqual(disk.map(member => relative(directory, join(member.parentPath, member.name)).split(sep).join('/')).sort(), names);
  const archiveBytes = readLocal(archive);
  const zip = new AdmZip(archiveBytes);
  assert.deepEqual(zip.getEntries().map(member => member.entryName).sort(),
    names.map(name => `${archiveRoot}/${name}`));
  assert(zip.readFile(`${archiveRoot}/manifest.json`).equals(manifestBytes), 'Archive manifest differs from directory');
  const members = new Map();
  for (const [name, { sha256, bytes }] of Object.entries(manifest.files)) {
    assert(/^(?:[\w.-]+\/)*[\w.-]+$/u.test(name) && !name.split('/').some(part => part === '.' || part === '..') &&
      !/\.onnx$/iu.test(name), `Invalid browser package member: ${name}`);
    assert(sha(sha256), `Invalid package digest: ${name}`);
    const path = join(directory, name);
    const data = readLocal(path);
    assert.equal(data.length, bytes, `Wrong package byte count: ${name}`);
    assert.equal(digest(data), sha256, `Wrong package digest: ${name}`);
    assert(zip.readFile(`${archiveRoot}/${name}`).equals(data), `Archive differs from directory: ${name}`);
    if (name === 'v4/detector.js') checkVersion(parse(name, data.toString('utf8')), engineVersion);
    members.set(name, path);
  }
  return { members, metadata: { manifest, manifestSha256: digest(manifestBytes), zipSha256: digest(archiveBytes), zipBytes: archiveBytes.length } };
}

if (isEntry(import.meta.url)) console.log(JSON.stringify(packageBrowser()));
