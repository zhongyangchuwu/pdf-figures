import { decodeOutput } from './decode.js';
import { refinePanels, type Detector } from './detector.js';
import { INPUT_SIZE } from './preprocess.js';
import { renderInput } from './raster.js';
import { abortable } from './wasm.js';

export interface SessionAssets {
  modelUrl: string;
  wasmUrl: string;
  wasmModuleUrl: string;
  concurrency: 1 | 2;
}
interface Prediction {
  input: Float32Array<ArrayBuffer>;
  output: Float32Array;
}

/** A synchronous WASM Run must never block the host's abort event. One worker,
 * one outstanding request, one input buffer transferred back for panel crops. */
export function inferenceWorker(assets: SessionAssets): Detector & { open(signal?: AbortSignal): Promise<void> } {
  const worker = new Worker(new URL('./inference-worker.js', import.meta.url), { type: 'module' });
  let input = new Float32Array(3 * INPUT_SIZE * INPUT_SIZE);
  let pending: PromiseWithResolvers<Prediction | null> | undefined;
  let failure: Error | undefined;
  function fail(error: Error) {
    failure = error;
    pending?.reject(error);
  }
  worker.onerror = event => fail(new Error(event.message || 'Packaged inference worker failed'));
  worker.onmessageerror = () => fail(new Error('Cannot read the inference worker response'));
  worker.onmessage = ({ data }: MessageEvent<Prediction | null | Error>) => {
    if (data instanceof Error) fail(data);
    else pending?.resolve(data);
  };
  async function request(message: SessionAssets | typeof input, signal?: AbortSignal) {
    signal?.throwIfAborted();
    if (failure) throw failure;
    if (pending) throw new Error('One inference at a time per document');
    pending = Promise.withResolvers();
    try {
      worker.postMessage(message, message instanceof Float32Array ? [message.buffer] : []);
      return await abortable(pending.promise, signal);
    } finally {
      pending = undefined;
    }
  }
  return {
    backend: 'wasm',
    async open(signal) { await request(assets, signal); },
    async detect(page, factory, signal) {
      await renderInput(page, factory, input, signal);
      const reply = await request(input, signal);
      if (!reply) throw new Error('Missing ONNX result');
      input = reply.input;
      return decodeOutput(reply.output, page);
    },
    refinePanels(page, records) { refinePanels(page, input, records); },
    async release() { worker.terminate(); },
  };
}
