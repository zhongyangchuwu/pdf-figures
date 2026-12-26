import type { PDFDocumentProxy } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { documentRect } from '../contracts.js';
import { extractPageFigures } from '../index.js';
import { pdfFigureGeometry } from '../pdf-figure-geometry.js';
import { resolvePageV3 } from '../v3/resolve.js';
import type { V3Figure, VisualDetection } from '../v3/types.js';
import { type Detector, engineVersion } from './detector.js';
import { paperIndexBuilder, type PaperVisualIndexV1 } from './paper-index.js';

export { createWasmDetector } from './wasm.js';
export { engineVersion, modelSha256, type Detector } from './detector.js';
export { buildPaperIndex, type IndexPage, type PaperVisualIndexV1 } from './paper-index.js';
export type { V3Figure as FigureRecord, VisualDetection } from '../v3/types.js';

export interface PageProgress {
  readonly page: number;
  readonly totalPages: number;
  /** Owned snapshot for this page only. Mentions and cross-page legends are finalized at EOF. */
  readonly partialItems: PaperVisualIndexV1['items'];
}

export interface ScanOptions {
  readonly signal?: AbortSignal;
  readonly onProgress?: (progress: PageProgress) => void;
  readonly onVisualPage?: (pageIndex: number, detections: readonly VisualDetection[]) => void;
}

export interface Analysis {
  readonly records: readonly V3Figure[];
  readonly index: PaperVisualIndexV1;
  readonly visionSeconds: number;
}

/** Reader entry: the host owns the document, its matching PDF.js OPS, and the reusable detector. */
export async function analyzeDocument(
  pdf: PDFDocumentProxy,
  ops: Readonly<Record<string, number>>,
  detector: Detector,
  docHash: string,
  { signal, onVisualPage, onProgress }: ScanOptions = {},
): Promise<Analysis> {
  if (!/^[a-f0-9]{64}$/u.test(docHash)) throw new Error('Expected the SHA-256 of the original PDF bytes');
  signal?.throwIfAborted();
  const builder = paperIndexBuilder(docHash, engineVersion, pdf.numPages);
  const records: V3Figure[] = [];
  let visionSeconds = 0;
  for (let pageIndex = 0; pageIndex < pdf.numPages; pageIndex++) {
    signal?.throwIfAborted();
    const page = await pdf.getPage(pageIndex + 1);
    let partialItems: PaperVisualIndexV1['items'];
    try {
      signal?.throwIfAborted();
      const viewBox = documentRect(page.view);
      if (!viewBox) throw new Error(`Invalid PDF bounds on page ${pageIndex + 1}`);
      const geometry = await Promise.all([page.getTextContent(), page.getOperatorList()])
        .then(([text, operators]) => pdfFigureGeometry(text, operators, ops));
      signal?.throwIfAborted();
      const input = { pageIndex, viewBox, ...geometry };
      const started = performance.now();
      const visual = await detector.detect(page, pdf.canvasFactory, signal);
      visionSeconds += (performance.now() - started) / 1000;
      signal?.throwIfAborted();
      onVisualPage?.(pageIndex, visual);
      signal?.throwIfAborted();
      const local = resolvePageV3(input, visual, extractPageFigures(input));
      detector.refinePanels?.(page, local);
      records.push(...local);
      partialItems = builder.append({ pageIndex, viewBox, rotation: page.rotate, userUnit: page.userUnit,
        text: input.text, graphics: input.graphics, visual }, local);
    } finally {
      page.cleanup();
    }
    onProgress?.({ page: pageIndex + 1, totalPages: pdf.numPages, partialItems: structuredClone(partialItems) });
    signal?.throwIfAborted();
  }
  return { records, index: builder.finish(), visionSeconds };
}
