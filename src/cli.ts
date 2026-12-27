#!/usr/bin/env node

import { readFileSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import type { VisualDetection } from './v4/index.js';

const usage = 'Usage: pdf-figures [--] <file.pdf>\n' +
  '       pdf-figures --pipeline v4 [--model <model.onnx>] [--index [--no-cache]] [--] <file.pdf>\n';

interface Input {
  file: string;
  values: { pipeline?: string; model?: string; index?: boolean; 'no-cache'?: boolean };
}

function argumentsForCli(): Input | undefined {
  try {
    const { values, positionals } = parseArgs({
      options: { pipeline: { type: 'string' }, model: { type: 'string' }, index: { type: 'boolean' },
        'no-cache': { type: 'boolean' } },
      allowPositionals: true,
    });
    if (positionals.length !== 1 || !positionals[0] || (values['no-cache'] && !values.index)) return;
    if (values.pipeline !== 'v4' && Object.keys(values).length) return;
    return { file: positionals[0], values };
  } catch (error) {
    if (error instanceof TypeError) return;
    throw error;
  }
}

// Linux getrusage can include a launcher's pre-exec high-water mark. VmHWM
// is local to the current process image, including synchronous native calls.
function peakRssKiB(): number {
  if (process.platform === 'linux') {
    const value = /^VmHWM:\s+(\d+) kB$/mu.exec(readFileSync('/proc/self/status', 'utf8'));
    if (value) return Number(value[1]);
  }
  return process.resourceUsage().maxRSS;
}

async function run({ file, values }: Input) {
  if (!values.pipeline) return (await import('./node.js')).extractPdfFigures(file);
  const start = performance.now();
  // This dedicated CLI uses PDF.js font outlines and packaged standard
  // fonts. Avoid registering the host's entire font library at module load.
  process.env.DISABLE_SYSTEM_FONTS_LOAD ??= '1';
  const { DetectionEngineV4 } = await import('./v4/node.js');
  const engine = new DetectionEngineV4({ modelPath: values.model, cacheDir: values['no-cache'] ? false : undefined });
  try {
    if (values.index) return await engine.index(file);
    const evidence = process.env.PDF_FIGURES_V4_EVIDENCE;
    const indexPath = process.env.PDF_FIGURES_V4_INDEX;
    const pages: (readonly VisualDetection[])[] = [];
    const { records, index, visionSeconds, modelInitSeconds } = await engine.analyze(file, {
      onVisualPage: evidence ? (i, visual) => { pages[i] = visual; } : undefined,
    });
    if (evidence) await writeFile(evidence, JSON.stringify(pages), { flag: 'wx', mode: 0o600 });
    if (indexPath) await writeFile(indexPath, JSON.stringify(index), { flag: 'wx', mode: 0o600 });
    if (process.env.PDF_FIGURES_V4_VISION_TIMING === '1') {
      const count = index.pages.length;
      process.stderr.write(`${JSON.stringify({ vision: {
        cache: 'off', pages: count, inferredPages: count, modelInitSeconds, pageSeconds: visionSeconds,
        elapsedSeconds: modelInitSeconds + visionSeconds, totalSeconds: (performance.now() - start) / 1000,
        backend: 'cpu', peakRssKiB: peakRssKiB(),
      } })}\n`);
    }
    return records;
  } finally {
    await engine.close();
  }
}

if (process.argv.length === 3 && process.argv[2] === '--help') {
  process.stdout.write(usage);
} else {
  const input = argumentsForCli();
  if (!input) {
    process.stderr.write(usage);
    process.exitCode = 1;
  } else {
    try {
      process.stdout.write(`${JSON.stringify(await run(input))}\n`);
    } catch (error) {
      process.stderr.write(`pdf-figures: ${error instanceof Error ? error.message : String(error)}\n`);
      process.exitCode = 1;
    }
  }
}
