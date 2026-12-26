import { getDocument, OPS, VerbosityLevel } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { pin } from '../detection-v3/custody.mjs';
import { documentRect } from '../../dist/contracts.js';
import { pdfAssets } from '../../dist/pdf-assets.js';
import { pdfFigureGeometry } from '../../dist/pdf-figure-geometry.js';
import { resolvePageV3 as oldResolve } from '../../build/v42/baseline/dist/v3/resolve.js';
import { buildPaperIndex as oldIndex } from '../../build/v42/baseline/dist/v4/paper-index.js';
import { resolvePageV3 } from '../../dist/v3/resolve.js';
import { buildPaperIndex } from '../../dist/v4/paper-index.js';

// Counterfactual, NOT an inference score. The original PDFs often carry a
// flattened parent bitmap. Remove whole-figure evidence, supply the same
// disjoint tiles to both resolvers, and measure whether one owner recovers
// them. Never supply parent rectangles, caption strings or tile identities.
export async function* replayFragments(doc, path, targets, vision, version) {
  const pages = Map.groupBy(targets, t => t.page);
  if (!pages.size) return;
  const data = pin(path, doc.sha256);
  const task = getDocument({ data: new Uint8Array(data.buffer, data.byteOffset, data.byteLength),
    ...pdfAssets, verbosity: VerbosityLevel.ERRORS });
  try {
    const pdf = await task.promise;
    for (const [number, group] of pages) {
      const page = await pdf.getPage(number);
      try {
        const { text } = pdfFigureGeometry(await page.getTextContent(), { fnArray: [], argsArray: [] }, OPS);
        const graphics = group.flatMap(t => t.parts).sort((a, b) => b[3] - a[3] || a[0] - b[0]);
        const visual = vision[number - 1].filter(p => p.kind !== 'figure' || !graphics.some(([l, b, r, t]) =>
          p.rect[0] < r && p.rect[2] > l && p.rect[1] < t && p.rect[3] > b));
        for (const rect of graphics) visual.push({ kind: 'figure', score: 0.95, rect });
        const input = { pageIndex: number - 1, viewBox: documentRect(page.view), text, graphics,
          rotation: page.rotate, userUnit: page.userUnit, visual };
        const run = (resolve, index, version) => index(doc.sha256, version, [input], resolve(input, visual, []));
        if (version) yield { number, group, index: run(resolvePageV3, buildPaperIndex, version) };
        else yield { number, group, v41: run(oldResolve, oldIndex, '4.1.0'), v42: run(resolvePageV3, buildPaperIndex, '4.2.0') };
      } finally { page.cleanup(); }
    }
  } finally { await task.destroy(); }
}
