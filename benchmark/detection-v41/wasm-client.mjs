import { indexPdf } from '/engine/v4/browser.js';

const status = document.querySelector('pre');
const paperPath = location.pathname;
const assetOptions = { modelUrl: '/model.onnx', wasmUrl: '/engine/ort/ort-wasm-simd-threaded.wasm' };
const violations = [];
document.addEventListener('securitypolicyviolation', event => violations.push({ directive: event.violatedDirective, url: event.blockedURI }));

async function get(path, options) {
  const reply = await fetch(path, options);
  if (!reply.ok) throw new Error(`HTTP ${reply.status} ${path}: ${await reply.text()}`);
  return reply;
}

async function sha256(bytes) {
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
}

async function finalizeProgress(events) {
  const encoder = new TextEncoder();
  return Promise.all(events.map(async event => ({ ...event,
    partialItemsSha256: await sha256(encoder.encode(JSON.stringify(event.partialItems))),
  })));
}

function observe(events, phase, start) {
  return ({ page, totalPages, partialItems }) => {
    if (page !== events.length + 1) throw new Error(`Out-of-order ${phase} page ${page}`);
    events.push({ page, totalPages, elapsedMs: performance.now() - start,
      partialCount: partialItems.length, partialItems });
    status.textContent = `${paperPath} · ${phase} · ${page} / ${totalPages}`;
  };
}

async function run() {
  const [info, data] = await Promise.all([
    get(`${paperPath}/input.json`).then(response => response.json()),
    get(`${paperPath}/input.pdf`).then(response => response.arrayBuffer()),
  ]);
  const bytes = new Uint8Array(data);
  const inputSha256 = await sha256(bytes);
  const inputBytes = bytes.byteLength;
  if (inputSha256 !== info.pdfSha256) throw new Error('Wrong public PDF input');

  const controller = new AbortController();
  const reason = new DOMException('Public Dev mid-document abort', 'AbortError');
  const abortAfterPage = Math.floor(info.pages / 2);
  const abortStart = performance.now();
  const abortedProgress = [];
  const observeAbort = observe(abortedProgress, 'abort probe', abortStart);
  const { port1, port2 } = new MessageChannel();
  let requestedMs, scheduledMs, completedAtRequest, abortEvidence;
  port1.onmessage = () => {
    requestedMs = performance.now() - abortStart;
    completedAtRequest = abortedProgress.length;
    controller.abort(reason);
  };
  try {
    await indexPdf(bytes, { ...assetOptions, signal: controller.signal, onProgress(progress) {
      observeAbort(progress);
      if (progress.page === abortAfterPage) {
        scheduledMs = performance.now() - abortStart;
        // Do not throw or abort inside the progress callback. Let the scan advance
        // into the next page, then cancel from a real browser event-loop task.
        port2.postMessage(null);
      }
    } });
    throw new Error('The mid-document abort scan completed unexpectedly');
  } catch (error) {
    if (error !== reason || !controller.signal.aborted || completedAtRequest !== abortAfterPage ||
        abortedProgress.length !== completedAtRequest) throw error;
    const settledMs = performance.now() - abortStart;
    abortEvidence = { outcome: 'rejected', reason: error.name, sameReason: true, abortAfterPage, completedAtRequest,
      completedAtSettlement: abortedProgress.length, scheduledMs, requestedMs, settledMs, abortLatencyMs: settledMs - requestedMs };
  } finally {
    port1.close();
    port2.close();
  }

  // Reuse the exact caller view, the same JavaScript realm, and the same packaged runtime.
  // The first operation must have unwound its document/worker and released its detector.
  const afterAbortSha256 = await sha256(bytes);
  if (afterAbortSha256 !== inputSha256 || bytes.byteLength !== inputBytes) throw new Error('Abort changed caller bytes');
  const visual = [];
  const progress = [];
  const start = performance.now();
  const index = await indexPdf(bytes, { ...assetOptions, onProgress: observe(progress, 'fresh rerun', start),
    onVisualPage(pageIndex, detections) {
      if (pageIndex !== visual.length) throw new Error(`Out-of-order detections for page ${pageIndex}`);
      visual.push(detections);
    },
  });
  const elapsedMs = performance.now() - start;
  const afterRerunSha256 = await sha256(bytes);
  if (afterRerunSha256 !== inputSha256 || bytes.byteLength !== inputBytes || index.docHash !== inputSha256) {
    throw new Error('Rerun changed caller bytes or indexed the wrong input');
  }
  if (index.pages.length !== info.pages || progress.length !== info.pages || visual.length !== info.pages) {
    throw new Error('Rerun did not report all physical pages');
  }
  if (violations.length) throw new Error(`Content Security Policy rejected a resource: ${JSON.stringify(violations)}`);
  const finalized = await finalizeProgress(progress);
  for (const [pageIndex, event] of finalized.entries()) event.detectionCount = visual[pageIndex].length;
  return { schema: 1, ...info, inputSha256, inputBytes, afterAbortSha256, afterRerunSha256,
    environment: { userAgent: navigator.userAgent, crossOriginIsolated },
    abort: { ...abortEvidence, progress: await finalizeProgress(abortedProgress),
      rerunNextPageMs: progress[abortAfterPage].elapsedMs - progress[abortAfterPage - 1].elapsedMs },
    progress: finalized, elapsedMs, index, visual };
}

try {
  const result = await run();
  const receipt = await get(`${paperPath}/result`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(result) }).then(response => response.json());
  status.textContent = JSON.stringify(receipt, null, 2);
  status.dataset.result = 'ok';
} catch (error) {
  status.textContent = String(error?.stack ?? error);
  status.dataset.result = 'failed';
}
