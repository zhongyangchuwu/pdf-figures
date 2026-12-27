/// <reference lib="dom" />

import { getDocument, OPS, PDFWorker, VerbosityLevel, type PDFDocumentLoadingTask } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { analyzeDocument, type PaperVisualIndexV1, type ScanOptions } from './index.js';
import { prepareRasterPdf } from './raster-budget.js';
import { abortable, fetchBytes, sha256, wasmThreads } from './wasm.js';
import { inferenceWorker } from './inference.js';

export type { PaperVisualIndexV1, ScanOptions } from './index.js';

export interface BrowserIndexOptions extends ScanOptions {
  /** Host-provided weight; relative URLs resolve against the calling document. */
  readonly modelUrl: string | URL;
  /** ORT's .wasm binary, not a directory. */
  readonly wasmUrl: string | URL;
  /** Override the packaged ORT .mjs loader when hosting a matching build elsewhere. */
  readonly wasmModuleUrl?: string | URL;
  /** Request two SIMD threads in an isolated realm. Falls back to one without shared memory. */
  readonly concurrency?: 1 | 2;
  /** Start the one model session alongside PDF opening. No extra inference. Default true. */
  readonly warmUp?: boolean;
}

const workerUrl = new URL('../pdfjs/legacy/build/pdf.worker.mjs', import.meta.url);
const pdfAssets = {
  cMapUrl: new URL('../pdfjs/cmaps/', import.meta.url).href,
  standardFontDataUrl: new URL('../pdfjs/standard_fonts/', import.meta.url).href,
  wasmUrl: new URL('../pdfjs/wasm/', import.meta.url).href,
};
const defaultWasmModule = new URL('../ort/ort-wasm-simd-threaded.mjs', import.meta.url);

/** Build a fresh index. PDF.js transfers an owned copy and never detaches the caller's bytes. */
export async function indexPdf(bytes: Uint8Array, options: BrowserIndexOptions): Promise<PaperVisualIndexV1> {
  const { modelUrl, wasmUrl, wasmModuleUrl, concurrency = 1, warmUp = true, ...scan } = options;
  const { signal } = scan;
  signal?.throwIfAborted();
  const threads = wasmThreads(concurrency);
  if (typeof warmUp !== 'boolean') throw new TypeError('Expected a boolean warmUp');
  const detector = inferenceWorker({
    modelUrl: new URL(modelUrl, document.baseURI).href,
    wasmUrl: new URL(wasmUrl, document.baseURI).href,
    wasmModuleUrl: new URL(wasmModuleUrl ?? defaultWasmModule, document.baseURI).href,
    concurrency: threads,
  });
  let index: PaperVisualIndexV1;
  try {
    const original = new Uint8Array(bytes);
    const [docHash, data] = await Promise.all([
      sha256(original), prepareRasterPdf(original, signal),
    ]);
    signal?.throwIfAborted();
    const port = new Worker(workerUrl, { type: 'module' });
    const workerFailure = Promise.withResolvers<never>();
    const fail = (event: Event) => {
      const detail = event instanceof ErrorEvent && event.message ? `: ${event.message}` : '';
      workerFailure.reject(new Error(`Packaged PDF worker failed${detail}`));
    };
    port.addEventListener('error', fail);
    port.addEventListener('messageerror', fail);
    let worker: PDFWorker | undefined;
    let task: PDFDocumentLoadingTask | undefined;
    try {
      worker = PDFWorker.create({ port, verbosity: VerbosityLevel.ERRORS });
      task = getDocument({
        data, worker, ...pdfAssets, cMapPacked: true, disableFontFace: true,
        verbosity: VerbosityLevel.ERRORS, isOffscreenCanvasSupported: false, isImageDecoderSupported: false,
        useWorkerFetch: false,
        BinaryDataFactory: class {
          fetch({ kind, filename }: { kind: keyof typeof pdfAssets; filename: string }) {
            if (!/^[\w.-]+$/u.test(filename) || filename === '.' || filename === '..') {
              throw new Error('Invalid PDF resource filename');
            }
            return fetchBytes(new URL(filename, pdfAssets[kind]), signal);
          }
        },
      });
      const [pdf] = await abortable(Promise.all([
        Promise.race([task.promise, workerFailure.promise]), warmUp && detector.open(signal),
      ]), signal);
      if (!warmUp) await detector.open(signal);
      index = (await analyzeDocument(pdf, OPS, detector, docHash, scan)).index;
    } catch (error) {
      signal?.throwIfAborted();
      throw error;
    } finally {
      try {
        if (task) await Promise.race([task.destroy(), workerFailure.promise]);
      } finally {
        try {
          worker?.destroy();
        } finally {
          port.terminate();
        }
      }
    }
  } finally {
    await detector.release();
  }
  signal?.throwIfAborted();
  return index;
}
