#!/usr/bin/env node

import { extractPdfFigures } from './node.js';

const usage = 'Usage: pdf-figures <file.pdf>\n       pdf-figures -- <file.pdf>\n';
const args = process.argv.slice(2);

if (args.length === 1 && args[0] === '--help') {
  process.stdout.write(usage);
} else {
  const pathArgs = args[0] === '--' ? args.slice(1) : args;
  const file = pathArgs.length === 1 ? pathArgs[0] : undefined;
  if (!file || (args[0] !== '--' && file.startsWith('-'))) {
    process.stderr.write(usage);
    process.exitCode = 1;
  } else {
    try {
      const figures = await extractPdfFigures(file);
      process.stdout.write(`${JSON.stringify(figures)}\n`);
    } catch (error) {
      process.stderr.write(
        `pdf-figures: ${error instanceof Error ? error.message : String(error)}\n`,
      );
      process.exitCode = 1;
    }
  }
}
