import { forward } from './detector.js';
import type { SessionAssets } from './inference.js';
import { INPUT_SIZE } from './preprocess.js';
import { fetchBytes, openWasmSession } from './wasm.js';

// This realm, including any pthread, is disposed as a unit on abort or close.
let runtime: Awaited<ReturnType<typeof openWasmSession>>;
self.onmessage = async ({ data }: MessageEvent<SessionAssets | Float32Array<ArrayBuffer>>) => {
  try {
    if (!(data instanceof Float32Array)) {
      const { modelUrl, wasmUrl, wasmModuleUrl, concurrency } = data;
      runtime = await openWasmSession(await fetchBytes(new URL(modelUrl)), {
        wasmUrl: new URL(wasmUrl), wasmModuleUrl: new URL(wasmModuleUrl), concurrency,
      });
      self.postMessage(null);
      return;
    }
    const { session, Tensor } = runtime;
    const images = new Tensor('float32', data, [1, 3, INPUT_SIZE, INPUT_SIZE]);
    try {
      const { data: output, output0 } = await forward(session, { images });
      try {
        self.postMessage({ input: data, output }, { transfer: [data.buffer, output.buffer] });
      } finally { output0.dispose(); }
    } finally { images.dispose(); }
  } catch (error) {
    self.postMessage(error instanceof Error ? error : new Error(String(error)));
  }
};
