// Standalone observation page. The library never installs process or WebAssembly hooks.
const config = await (await fetch('/config')).json();
const heaps = [];
let pthreads = 0;
let workerHeap = 0, workerHeaps = 0, forwardMs, started = 0, requested, interrupt;
WebAssembly.Memory = new Proxy(WebAssembly.Memory, {
  construct(target, args) {
    const memory = Reflect.construct(target, args);
    if (args[0].shared && args[0].initial > 0) heaps.push(memory);
    return memory;
  },
});
const memory = () => heaps.reduce((sum, h) => sum + h.buffer.byteLength, workerHeap);
globalThis.Worker = new Proxy(Worker, {
  construct(target, args) {
    if (args[1]?.name === 'em-pthread') ++pthreads;
    const worker = Reflect.construct(target, args);
    if (String(args[0]).endsWith('/inference-worker.js')) worker.addEventListener('message', event => {
      const sample = event.data?.stageSample;
      if (!sample) return;
      event.stopImmediatePropagation();
      if (sample.key === 'run') {
        started++;
        if (config.interrupt) interrupt();
      }
      ({ workerHeap, workerHeaps, pthreads, forwardMs } = sample);
    });
    return worker;
  },
});
const post = async (route, value) => {
  const response = await fetch(route, { method: 'POST', body: JSON.stringify(value) });
  if (!response.ok) throw new Error(await response.text());
};
const hash = async data => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', data)),
  byte => byte.toString(16).padStart(2, '0')).join('');
try {
  const { indexPdf } = await import('/engine/v4/browser.js');
  const input = new Uint8Array(await (await fetch('/input.pdf')).arrayBuffer());
  const inputSha256 = await hash(input);
  if (inputSha256 !== config.pdfSha256) throw new Error('Incorrect input');
  const pages = [], partial = [];
  const abort = new AbortController();
  const origin = performance.now();
  const time = () => performance.now() - origin;
  interrupt = () => { requested = time(); abort.abort(); };
  let trace;
  globalThis.markStage = key => {
    if (key === 'start') trace = {};
    trace[key] = time();
  };
  const options = {
    modelUrl: '/model.onnx', wasmUrl: '/engine/ort/ort-wasm-simd-threaded.wasm', signal: abort.signal,
    concurrency: config.threads, warmUp: config.warmUp,
    onProgress({ page, partialItems }) {
      const end = time();
      const { start, raster, resize, resized, run, ran } = trace;
      const forward = forwardMs ?? (ran - run);
      const ms = [resize - raster, resized - resize, forward, (raster - start) + (end - resized) - forward];
      if (page !== pages.length + 1 || ms.some(v => !Number.isFinite(v) || v < 0)) throw new Error('Incomplete page trace');
      pages.push({ page, start, end, ms, heap: memory(), items: partialItems.length });
      partial.push(partialItems);
      if (page === config.limit) abort.abort();
    },
  };
  let index;
  try { index = await indexPdf(input, options); }
  catch (error) { if (config.limit === undefined || error !== abort.signal.reason) throw error; }
  const wallMs = time();
  const encode = object => hash(new TextEncoder().encode(JSON.stringify(object)));
  const result = { config, inputSha256, userAgent: navigator.userAgent, crossOriginIsolated, pthreads, heaps: heaps.length + workerHeaps,
    started, cancelMs: requested === undefined ? null : wallMs - requested,
    pages, wallMs, firstPageMs: pages[0]?.end ?? null, firstItemMs: pages.find(p => p.items)?.end ?? null,
    firstItemPage: pages.find(p => p.items)?.page ?? null, peakBytes: memory(), partialSha256: await encode(partial),
    indexSha256: index ? await encode(index) : null };
  await post('/result', result);
} catch (error) { await post('/error', String(error.stack ?? error)); }
