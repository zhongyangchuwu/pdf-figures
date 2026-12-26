import { readFile } from 'node:fs/promises';
import { getDocument, OPS, VerbosityLevel } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { pdfAssets } from '../pdf-assets.js';
import { IndexCache, sha256 } from './cache.js';
import { checkModel, detector, type Detector } from './detector.js';
import { analyzeDocument, type Analysis, type PaperVisualIndexV1, type ScanOptions } from './index.js';
import { prepareRasterPdf } from './raster-budget.js';

export type { Analysis, PaperVisualIndexV1, ScanOptions } from './index.js';

export interface EngineOptions {
  readonly modelPath?: string;
  readonly cacheDir?: string | false;
}

export async function createCpuDetector(modelPath = 'build/v4/vision/model.onnx'): Promise<Detector> {
  const model = await readFile(modelPath);
  checkModel(sha256(model));
  const ort = await import('onnxruntime-node');
  const session = await ort.InferenceSession.create(model, {
    executionProviders: ['cpu'], intraOpNumThreads: 2, logSeverityLevel: 3,
    // Return CPU activation buffers to the system allocator instead of keeping a session arena.
    enableCpuMemArena: false,
    extra: { session: { intra_op: { allow_spinning: '0' } } },
  });
  return detector(session, ort.Tensor, 'cpu');
}

/** Reuse one engine for successive papers. A cache hit never loads the model or opens PDF.js. */
export class DetectionEngineV4 {
  private readonly modelPath?: string;
  private readonly cache?: IndexCache;
  private session?: Promise<Detector>;
  private activeScans = 0;

  constructor({ modelPath, cacheDir = 'build/v4/cache' }: EngineOptions = {}) {
    this.modelPath = modelPath;
    if (cacheDir !== false) this.cache = new IndexCache(cacheDir);
  }

  /** Fresh geometry-compatible records and the reader index from exactly the same pass. */
  async analyze(path: string, options: ScanOptions = {}): Promise<Analysis & { modelInitSeconds: number }> {
    const bytes = await readFile(path, { signal: options.signal });
    return this.scan(bytes, sha256(bytes), options);
  }

  async index(path: string, options: ScanOptions = {}): Promise<PaperVisualIndexV1> {
    const bytes = await readFile(path, { signal: options.signal });
    const hash = sha256(bytes);
    const cached = await this.cache?.read(hash);
    options.signal?.throwIfAborted();
    if (cached) return cached;
    const { index } = await this.scan(bytes, hash, options);
    options.signal?.throwIfAborted();
    await this.cache?.write(index);
    return index;
  }

  private async scan(bytes: Buffer, hash: string, options: ScanOptions) {
    options.signal?.throwIfAborted();
    this.activeScans++;
    try {
      const data = await prepareRasterPdf(new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength), options.signal);
      options.signal?.throwIfAborted();
      const start = performance.now();
      const session = await (this.session ??= createCpuDetector(this.modelPath).catch(error => {
        this.session = undefined;
        throw error;
      }));
      const modelInitSeconds = (performance.now() - start) / 1000;
      options.signal?.throwIfAborted();
      const task = getDocument({
        data,
        ...pdfAssets,
        verbosity: VerbosityLevel.ERRORS,
      });
      try {
        const pdf = await task.promise;
        options.signal?.throwIfAborted();
        const analysis = await analyzeDocument(pdf, OPS, session, hash, options);
        return { ...analysis, modelInitSeconds };
      } finally {
        await task.destroy();
      }
    } finally {
      this.activeScans--;
    }
  }

  async close(): Promise<void> {
    if (this.activeScans > 0) throw new Error('Cannot close an engine during a scan');
    const session = this.session;
    this.session = undefined;
    if (session) await (await session).release();
  }
}
