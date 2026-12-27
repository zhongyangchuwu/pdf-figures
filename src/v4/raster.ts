import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { INPUT_SIZE, preprocessRgba } from './preprocess.js';

interface CanvasSurface {
  canvas: NonNullable<Parameters<PDFPageProxy['render']>[0]['canvas']>;
  context: NonNullable<Parameters<PDFPageProxy['render']>[0]['canvasContext']>;
}

export async function renderInput(
  page: PDFPageProxy, factory: PDFDocumentProxy['canvasFactory'], target: Float32Array, signal?: AbortSignal,
): Promise<void> {
  signal?.throwIfAborted();
  // PDF.js takes care of CropBox/MediaBox intersection, origin, UserUnit and rotation.
  // Render the displayed page without distortion before the model's square resample.
  const { width, height } = page.getViewport({ scale: 1 });
  const scale = INPUT_SIZE / Math.max(width, height);
  const viewport = page.getViewport({ scale });
  const rasterWidth = width >= height ? INPUT_SIZE : Math.ceil(width * scale);
  const rasterHeight = height >= width ? INPUT_SIZE : Math.ceil(height * scale);
  // The PDF.js distribution types its universal CanvasFactory as Object.
  const canvases = factory as {
    create(width: number, height: number): CanvasSurface;
    destroy(surface: CanvasSurface): void;
  };
  const surface = canvases.create(rasterWidth, rasterHeight);
  try {
    const task = page.render({ canvas: surface.canvas, canvasContext: surface.context, viewport,
      background: '#fff' });
    const abort = () => task.cancel();
    signal?.addEventListener('abort', abort, { once: true });
    try {
      if (signal?.aborted) abort();
      await task.promise;
    } catch (error) {
      signal?.throwIfAborted();
      throw error;
    } finally {
      signal?.removeEventListener('abort', abort);
    }
    signal?.throwIfAborted();
    const { data } = surface.context.getImageData(0, 0, rasterWidth, rasterHeight);
    preprocessRgba(data, rasterWidth, rasterHeight, target);
  } finally {
    canvases.destroy(surface);
  }
}
