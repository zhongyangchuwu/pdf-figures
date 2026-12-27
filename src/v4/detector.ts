import type { InferenceSession, Tensor } from 'onnxruntime-web';
import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist/legacy/build/pdf.mjs';
import type { V3Figure, VisualDetection } from '../v3/types.js';
import { bitmapPanels } from './raster-panels.js';
import { renderInput } from './raster.js';
import { INPUT_SIZE } from './preprocess.js';
import { decodeOutput } from './decode.js';

export const modelSha256 = '6c25a56caf796a074e26def15eea9018686836155fd9e15e5e0950e9c08a4cac';
export const engineVersion = '4.3.0';

export function checkModel(hash: string): void {
  if (hash !== modelSha256) throw new Error('Unexpected DocLayout-YOLO Q8 model SHA-256');
}

export interface Detector {
  readonly backend: 'cpu' | 'wasm';
  detect(page: PDFPageProxy, factory: PDFDocumentProxy['canvasFactory'], signal?: AbortSignal): Promise<VisualDetection[]>;
  /** Inspect the current page synchronously, before the next inference reuses the input. */
  refinePanels?(page: PDFPageProxy, records: V3Figure[]): void;
  release(): Promise<void>;
}

/** The model has one fixed-shape float output. The consumer owns its lifetime. */
export async function forward(session: InferenceSession, feeds: { images: Tensor }) {
  const { output0 } = await session.run(feeds, ['output0']);
  const data = output0.data;
  if (!(data instanceof Float32Array) || output0.dims.length !== 3 || output0.dims[0] !== 1 ||
      output0.dims[1] !== 14 || output0.dims[2] !== 8400) {
    output0.dispose();
    throw new Error(`Unexpected DocLayout-YOLO output: ${output0.type} [${output0.dims.join(', ')}]`);
  }
  return { data, output0 };
}

export function refinePanels(page: PDFPageProxy, input: Float32Array, records: V3Figure[]): void {
  for (const [i, record] of records.entries()) {
    const subpanels = bitmapPanels(page, input, record);
    if (subpanels) records[i] = { ...record, subpanels };
  }
}

/** One scratch tensor per active scan. Never share a writable feed between concurrent calls. */
export function detector(session: InferenceSession, OrtTensor: typeof Tensor, backend: Detector['backend']): Detector {
  const feeds = { images: new OrtTensor('float32', new Float32Array(3 * INPUT_SIZE * INPUT_SIZE), [1, 3, INPUT_SIZE, INPUT_SIZE]) };
  let busy = false;
  return {
    backend,
    async detect(page, factory, signal) {
      signal?.throwIfAborted();
      if (busy) throw new Error('Use one detector per concurrent scan');
      busy = true;
      try {
        await renderInput(page, factory, feeds.images.data, signal);
        signal?.throwIfAborted();
        const { data, output0 } = await forward(session, feeds);
        try {
          // ORT's Node binding cannot interrupt an in-flight native Run.
          signal?.throwIfAborted();
          return decodeOutput(data, page);
        } finally {
          output0.dispose();
        }
      } finally {
        busy = false;
      }
    },
    refinePanels(page, records) {
      refinePanels(page, feeds.images.data, records);
    },
    async release() {
      if (busy) throw new Error('Cannot release a detector during inference');
      feeds.images.dispose();
      await session.release();
    },
  };
}
