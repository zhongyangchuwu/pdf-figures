// Loaded only by the timed, same-origin benchmark server, never by the ZIP.
let pthreads = 0, start;
const heaps = [];
globalThis.Worker = new Proxy(Worker, {
  construct(target, args) {
    if (args[1]?.name === 'em-pthread') pthreads++;
    return Reflect.construct(target, args);
  },
});
WebAssembly.Memory = new Proxy(WebAssembly.Memory, {
  construct(target, args) {
    const memory = Reflect.construct(target, args);
    if (args[0].shared && args[0].initial > 0) heaps.push(memory);
    return memory;
  },
});
globalThis.markStage = key => {
  const forwardMs = key === 'ran' ? performance.now() - start : undefined;
  const workerHeap = heaps.reduce((sum, h) => sum + h.buffer.byteLength, 0);
  const stageSample = { key, pthreads, workerHeap, workerHeaps: heaps.length, forwardMs };
  self.postMessage({ stageSample });
  if (key === 'run') start = performance.now();
};
