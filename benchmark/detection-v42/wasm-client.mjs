const status = document.querySelector('pre');
const paperPath = location.pathname;
const assets = { modelUrl: `${paperPath}/model.onnx`, wasmUrl: `${paperPath}/ort.wasm` };
const violations = [];
document.addEventListener('securitypolicyviolation', event => violations.push(event.violatedDirective));

async function get(path, options) {
  const response = await fetch(path, options);
  if (!response.ok) throw new Error(`HTTP ${response.status} ${path}: ${await response.text()}`);
  return response;
}

const encoder = new TextEncoder();
async function sha256(bytes) {
  const hash = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('');
}
const hashJson = value => sha256(encoder.encode(JSON.stringify(value)));
const finalize = events => Promise.all(events.map(async event => ({ ...event,
  partialItemsSha256: await hashJson(event.partialItems),
})));

function observe(events, phase, start) {
  return ({ page, totalPages, partialItems }) => {
    if (page !== events.length + 1) throw new Error(`Out-of-order ${phase} progress: ${page}`);
    events.push({ page, totalPages, elapsedMs: performance.now() - start, partialItems });
    status.textContent = `${paperPath} · ${phase} · ${page} / ${totalPages}`;
  };
}

async function run() {
  const [{ indexPdf }, info, data] = await Promise.all([
    import('/engine/v4/browser.js'),
    get(`${paperPath}/input.json`).then(response => response.json()),
    get(`${paperPath}/input.pdf`).then(response => response.arrayBuffer()),
  ]);
  const bytes = new Uint8Array(data);
  const inputBytes = bytes.byteLength;
  const inputSha256 = await sha256(bytes);
  if (inputSha256 !== info.pdfSha256) throw new Error('Wrong public Dev PDF input');

  const controller = new AbortController();
  const reason = new DOMException('Public Dev mid-document abort', 'AbortError');
  const afterPage = Math.floor(info.pages / 2);
  const aborted = [];
  const startAbort = performance.now();
  const observeAbort = observe(aborted, 'abort probe', startAbort);
  const { port1, port2 } = new MessageChannel();
  let scheduledMs, requestedMs, completedAtRequest, abort;
  port1.onmessage = () => {
    requestedMs = performance.now() - startAbort;
    completedAtRequest = aborted.length;
    controller.abort(reason);
  };
  try {
    await indexPdf(bytes, { ...assets, signal: controller.signal, onProgress(event) {
      observeAbort(event);
      if (event.page === afterPage) {
        scheduledMs = performance.now() - startAbort;
        // Cancel from a browser task, not from inside the engine's progress callback.
        port2.postMessage(null);
      }
    } });
    throw new Error('The mid-document abort scan resolved');
  } catch (error) {
    if (error !== reason || !controller.signal.aborted) throw error;
    if (completedAtRequest !== afterPage || aborted.length !== afterPage) {
      throw new Error(`Abort crossed the page boundary: ${afterPage}/${completedAtRequest}/${aborted.length}`);
    }
    const settledMs = performance.now() - startAbort;
    abort = { outcome: 'rejected', reason: error.name, sameReason: error === reason, afterPage,
      completedAtRequest, completedAtSettlement: aborted.length, scheduledMs, requestedMs, settledMs,
      latencyMs: settledMs - requestedMs };
  } finally {
    port1.close();
    port2.close();
  }

  // Reopen with the same input view and packaged engine realm after the first indexPdf call settles.
  const afterAbortSha256 = await sha256(bytes);
  if (afterAbortSha256 !== inputSha256 || bytes.byteLength !== inputBytes) throw new Error('Abort changed caller bytes');
  const progress = [];
  const vision = [];
  const start = performance.now();
  const index = await indexPdf(bytes, { ...assets, onProgress: observe(progress, 'reopen', start),
    onVisualPage(page, detections) {
      if (page !== vision.length) throw new Error(`Out-of-order detections: ${page}`);
      vision.push(detections);
    },
  });
  const elapsedMs = performance.now() - start;
  const afterReopenSha256 = await sha256(bytes);
  if (afterReopenSha256 !== inputSha256 || bytes.byteLength !== inputBytes || index.docHash !== inputSha256) {
    throw new Error('Reopen changed the caller bytes or indexed the wrong input');
  }
  if (progress.length !== info.pages || vision.length !== info.pages || index.pages.length !== info.pages) {
    throw new Error('Reopen did not cover every physical page');
  }
  const [indexSha256, progressEvidence, abortProgress] = await Promise.all([hashJson(index), finalize(progress), finalize(aborted)]);
  if (violations.length) throw new Error(`Unexpected CSP violations: ${violations.join(', ')}`);
  return { ...info, environment: { userAgent: navigator.userAgent, secureContext: isSecureContext,
    crossOriginIsolated, locale: Intl.Collator().resolvedOptions().locale }, inputBytes, inputSha256,
    afterAbortSha256, afterReopenSha256, elapsedMs, progress: progressEvidence, vision,
    abort: { ...abort, progress: abortProgress }, index, indexSha256 };
}

async function runReader() {
  const load = async name => new Uint8Array(await (await get(`${paperPath}/${name}`)).arrayBuffer());
  const [pdf, model] = await Promise.all([load('input.pdf'), load('model.onnx')]);
  const [inputSha256, modelSha256] = await Promise.all([sha256(pdf), sha256(model)]);
  const worker = new Worker('/engine/worker.mjs', { type: 'module' });
  const progress = [];
  try {
    const result = Promise.withResolvers();
    worker.onmessage = ({ data }) => {
      if (data.type === 'page') {
        const { page, totalPages, partialItems } = data.progress;
        progress.push({ page, totalPages, ids: partialItems.map(item => item.id) });
        status.textContent = `Reader worker · ${page} / ${totalPages}`;
      } else if (data.type === 'done') result.resolve(data);
      else result.reject(new Error(`Reader worker: ${data.type}`));
    };
    worker.onerror = event => result.reject(new Error(event.message));
    worker.onmessageerror = () => result.reject(new Error('Reader worker message error'));
    worker.postMessage({ type: 'scan', model, pdf }, [model.buffer, pdf.buffer]);
    const { index, stats } = await result.promise;
    if (violations.length) throw new Error(`Unexpected CSP violations: ${violations.join(', ')}`);
    return { inputSha256, modelSha256, index, stats, indexSha256: await hashJson(index), progress, userAgent: navigator.userAgent };
  } finally { worker.terminate(); }
}

function post(route, value) {
  return get(`${paperPath}/${route}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(value) });
}

try {
  const result = await (paperPath === '/paper/reader' ? runReader() : run());
  const { next } = await post('result', result).then(response => response.json());
  status.textContent = `Recorded ${paperPath} (${result.indexSha256})`;
  if (next) location.assign(next);
} catch (error) {
  const failure = String(error?.stack ?? error);
  status.textContent = failure;
  await post('failure', { failure }).catch(report => console.error('Could not report probe failure', report));
}
