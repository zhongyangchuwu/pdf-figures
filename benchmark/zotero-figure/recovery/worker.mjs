import { once } from 'node:events';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createInterface } from 'node:readline';

console.log = console.info = console.warn;
const [entry, geometry] = process.argv.slice(2);
const { extractPdfFigures } = await import(entry);
const { liveRows, normalize } = await import(geometry);
const emit = async value => {
  if (!process.stdout.write(`${JSON.stringify(value)}\n`)) await once(process.stdout, 'drain');
};
const save = (dir, name, value) => writeFile(join(dir, name), `${JSON.stringify(value)}\n`, { flag: 'wx', mode: 0o600 });
await emit({ event: 'ready' });
for await (const line of createInterface({ input: process.stdin, crlfDelay: Infinity })) {
  const { doc, dir } = JSON.parse(line);
  let figures = [], error = null;
  try {
    figures = await extractPdfFigures(doc.path);
    await save(dir, 'figures.json', figures);
  } catch (cause) {
    error = String(cause);
  }
  await emit({ event: 'native', sha256: doc.sha256, error });
  try {
    const output = normalize(doc, error ? [] : liveRows(figures), ['current-pdf-figures-node-api'], error);
    await save(dir, 'normalized.json', output);
  } catch (cause) {
    error = String(cause);
  }
  await emit({ event: 'done', sha256: doc.sha256, error });
}
