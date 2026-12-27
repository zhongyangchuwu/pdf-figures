import assert from 'node:assert/strict';
import { test } from 'node:test';
import { indexPdf } from '../dist/v4/browser.js';

test('a pre-aborted browser index rejects with the caller reason before opening browser resources', async () => {
  const reason = new DOMException('Stop before loading', 'AbortError');
  const signal = AbortSignal.abort(reason);
  await assert.rejects(indexPdf(new Uint8Array(), {
    modelUrl: './unused.onnx', wasmUrl: './unused.wasm', signal,
  }), error => error === reason);
});
