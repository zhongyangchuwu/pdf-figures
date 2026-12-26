import type { InferenceSession } from 'onnxruntime-web';
import { checkModel, detector, type Detector } from './detector.js';

export interface WasmDetectorOptions {
  readonly wasmUrl: URL;
  readonly wasmModuleUrl: URL;
  /** ORT intra-op threads, never concurrent model instances or out-of-order pages. */
  readonly concurrency?: 1 | 2;
  readonly signal?: AbortSignal;
}

export async function fetchBytes(url: URL, signal?: AbortSignal): Promise<Uint8Array<ArrayBuffer>> {
  try {
    const response = await fetch(url, { signal });
    if (!response.ok) throw new Error(`Cannot load ${url}: HTTP ${response.status}`);
    return new Uint8Array(await response.arrayBuffer());
  } catch (error) {
    signal?.throwIfAborted();
    throw error;
  }
}

export async function sha256(bytes: Uint8Array<ArrayBuffer>): Promise<string> {
  const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
}

/** Stop waiting without abandoning any cleanup owned by the underlying operation. */
export async function abortable<T>(pending: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return pending;
  const canceled = Promise.withResolvers<never>();
  const abort = () => canceled.reject(signal.reason);
  signal.addEventListener('abort', abort, { once: true });
  if (signal.aborted) abort();
  try {
    return await Promise.race([pending, canceled.promise]);
  } finally {
    signal.removeEventListener('abort', abort);
  }
}

export function wasmThreads(concurrency: 1 | 2 = 1): 1 | 2 {
  if (concurrency !== 1 && concurrency !== 2) throw new RangeError('Expected concurrency 1 or 2');
  return concurrency === 2 && globalThis.crossOriginIsolated && typeof SharedArrayBuffer !== 'undefined' ? 2 : 1;
}

let initializedAssets: string | undefined;
let initializing: Promise<void> | undefined;

const sessionOptions: InferenceSession.SessionOptions = { executionProviders: ['wasm'], logSeverityLevel: 3 };

/** Use local assets in a secure context. Does not require cross-origin isolation or a proxy worker. */
export async function createWasmDetector(
  model: Uint8Array<ArrayBuffer>,
  assets: string | WasmDetectorOptions,
): Promise<Detector> {
  const { session, Tensor } = await openWasmSession(model, assets);
  try {
    return detector(session, Tensor, 'wasm');
  } catch (error) {
    await session.release();
    throw error;
  }
}

export async function openWasmSession(model: Uint8Array<ArrayBuffer>, assets: string | WasmDetectorOptions) {
  if (typeof assets === 'string' && !assets.endsWith('/')) throw new Error('Expected a WASM asset directory ending in /');
  const signal = typeof assets === 'string' ? undefined : assets.signal;
  const threads = typeof assets === 'string' ? 1 : wasmThreads(assets.concurrency);
  const key = typeof assets === 'string' ? assets : JSON.stringify([assets.wasmUrl.href, assets.wasmModuleUrl.href, threads]);
  signal?.throwIfAborted();
  checkModel(await sha256(model));
  signal?.throwIfAborted();
  // The shared CPU/reader entry re-exports this factory without loading the WASM backend.
  const ort = await import('onnxruntime-web/wasm');
  signal?.throwIfAborted();

  // ORT initializes one WASM runtime per module, not per session. Concurrent callers
  // must not overwrite the assets while the first session is initializing the runtime.
  while (initializing) {
    await abortable(initializing, signal);
    signal?.throwIfAborted();
  }
  if (initializedAssets !== undefined && initializedAssets !== key) {
    throw new Error('The WASM runtime is already initialized with different assets or concurrency');
  }
  let session: InferenceSession;
  if (initializedAssets === undefined) {
    const attempt = (async () => {
      if (typeof assets === 'string') {
        ort.env.wasm.wasmPaths = assets;
      } else {
        // Fetch ourselves so a canceled first scan does not leave ORT loading the
        // binary behind our back or poison its runtime initialization state.
        const binary = await fetchBytes(assets.wasmUrl, signal);
        signal?.throwIfAborted();
        ort.env.wasm.wasmBinary = binary;
        ort.env.wasm.wasmPaths = { mjs: assets.wasmModuleUrl };
      }
      ort.env.wasm.numThreads = threads;
      ort.env.wasm.proxy = false;
      try {
        const opened = await ort.InferenceSession.create(model, sessionOptions);
        initializedAssets = key;
        return opened;
      } finally {
        if (typeof assets !== 'string') delete ort.env.wasm.wasmBinary;
      }
    })();
    initializing = attempt.then(() => {}, () => {});
    try {
      session = await attempt;
    } finally {
      initializing = undefined;
    }
  } else {
    session = await ort.InferenceSession.create(model, sessionOptions);
  }
  try {
    signal?.throwIfAborted();
    return { session, Tensor: ort.Tensor };
  } catch (error) {
    await session.release();
    throw error;
  }
}
