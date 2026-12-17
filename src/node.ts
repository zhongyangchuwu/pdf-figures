import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { getDocument, OPS, VerbosityLevel } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { documentRect } from './contracts.js';
import { extractPageFigures, type PdfFigure } from './index.js';
import { mayContainDocumentCaption } from './local-rules/caption-identity.js';
import { pdfFigureGeometry } from './pdf-figure-geometry.js';

const pdfjsEntry = import.meta.resolve('pdfjs-dist/legacy/build/pdf.mjs');

function assetDirectory(name: string): string {
  // The Node binary-data factory reads filesystem paths, not file URLs.
  return fileURLToPath(new URL(`../../${name}/`, pdfjsEntry)).replace(/[\\/]$/u, '') + '/';
}

function* textChunks(items: readonly object[]): Iterable<string> {
  for (const item of items) {
    if ('str' in item && typeof item.str === 'string') yield item.str;
  }
}

/** Extract figures and tables from a local PDF, in page order. */
export async function extractPdfFigures(
  path: string,
  options?: { readonly signal?: AbortSignal },
): Promise<readonly PdfFigure[]> {
  const signal = options?.signal;
  signal?.throwIfAborted();
  const buffer = await readFile(path, { signal });
  signal?.throwIfAborted();

  const task = getDocument({
    // PDF.js takes ownership of the bytes and rejects Node Buffers.
    data: new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength),
    cMapUrl: assetDirectory('cmaps'),
    cMapPacked: true,
    standardFontDataUrl: assetDirectory('standard_fonts'),
    wasmUrl: assetDirectory('wasm'),
    disableFontFace: true,
    verbosity: VerbosityLevel.ERRORS,
  });

  let disposal: Promise<void> | undefined;
  const destroy = (): Promise<void> => (disposal ??= task.destroy());
  let interrupt: ((reason: unknown) => void) | undefined;
  const onAbort = (): void => {
    interrupt?.(signal?.reason);
    void destroy().catch(() => {});
  };
  signal?.addEventListener('abort', onAbort, { once: true });
  // Also handle a signal aborted while the loading task was being created.
  if (signal?.aborted) onAbort();
  const cancellable = <T>(promise: Promise<T>): Promise<T> => {
    if (!signal) return promise;
    // Only the in-flight operation listens; a document scan must not retain a race per page.
    const { promise: result, resolve, reject } = Promise.withResolvers<T>();
    interrupt = reject;
    void promise.then(resolve, reject);
    if (signal.aborted) reject(signal.reason);
    return result.finally(() => {
      interrupt = undefined;
    });
  };

  try {
    const pdf = await cancellable(task.promise);
    signal?.throwIfAborted();
    const figures: PdfFigure[] = [];
    for (let pageIndex = 0; pageIndex < pdf.numPages; pageIndex++) {
      signal?.throwIfAborted();
      const page = await cancellable(pdf.getPage(pageIndex + 1));
      try {
        signal?.throwIfAborted();
        const text = await cancellable(page.getTextContent());
        signal?.throwIfAborted();
        if (!mayContainDocumentCaption(textChunks(text.items))) continue;
        const operators = await cancellable(page.getOperatorList());
        signal?.throwIfAborted();
        const viewBox = documentRect(page.view);
        if (!viewBox) throw new Error('PDF page bounds unavailable');
        figures.push(
          ...extractPageFigures({
            pageIndex,
            viewBox,
            ...pdfFigureGeometry(text, operators, OPS),
          }),
        );
      } finally {
        // Destruction already retires the page when cancellation is in progress.
        if (!disposal) page.cleanup();
      }
    }
    return figures;
  } finally {
    signal?.removeEventListener('abort', onAbort);
    if (signal?.aborted) {
      // Do not delay cancellation on PDF.js teardown, but consume teardown errors.
      void destroy().catch(() => {});
    } else {
      await destroy();
    }
  }
}
