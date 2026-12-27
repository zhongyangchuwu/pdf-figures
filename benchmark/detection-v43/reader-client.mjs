const route = location.pathname;
const load = async name => {
  const response = await fetch(`${route}/${name}`);
  if (!response.ok) throw new Error(`${name}: ${response.status}`);
  return new Uint8Array(await response.arrayBuffer());
};
const hash = async bytes => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)),
  x => x.toString(16).padStart(2, '0')).join('');
const post = (key, value) => fetch(`${route}/${key}`, { method: 'POST', headers: { 'content-type': 'application/json' },
  body: JSON.stringify(value) });
const violations = [];
document.addEventListener('securitypolicyviolation', event => violations.push(event.violatedDirective));

async function run() {
  const [pdf, model] = await Promise.all([load('input.pdf'), load('model.onnx')]);
  const [docHash, modelHash] = await Promise.all([hash(pdf), hash(model)]);
  const worker = new Worker('/engine/worker.mjs', { type: 'module' });
  const session = new Worker('/engine/inference-session.mjs', { type: 'module' });
  const channel = new MessageChannel();
  const completion = Promise.withResolvers(), closed = Promise.withResolvers();
  const failure = Promise.withResolvers();
  const progress = [];
  let opened;
  try {
    for (const w of [worker, session]) {
      w.onerror = event => failure.reject(new Error(event.message));
      w.onmessageerror = () => failure.reject(new Error('Unreadable worker message'));
    }
    session.onmessage = ({ data }) => {
      if (data.type === 'released') closed.resolve();
      else failure.reject(new Error(`ONNX worker: ${data.type}`));
    };
    worker.onmessage = ({ data }) => {
      if (data.type === 'opened') opened = data;
      else if (data.type === 'page') {
        const { page, totalPages, partialItems } = data.progress;
        progress.push({ page, totalPages, ids: partialItems.map(i => i.id) });
      } else if (data.type === 'done') completion.resolve(data);
      else failure.reject(new Error(`PDF worker: ${data.type}`));
    };
    session.postMessage({ type: 'init', model }, [model.buffer]);
    session.postMessage({ type: 'attach', port: channel.port1 }, [channel.port1]);
    worker.postMessage({ type: 'scan', pdf, hash: docHash, gated: false, port: channel.port2 }, [pdf.buffer, channel.port2]);
    const { index, stats } = await Promise.race([completion.promise, failure.promise]);
    session.postMessage({ type: 'release' });
    await Promise.race([closed.promise, failure.promise]);
    if (violations.length) throw new Error(`CSP violations: ${violations}`);
    return { docHash, modelHash, userAgent: navigator.userAgent, opened, progress, index, stats, released: true };
  } finally { session.terminate(); worker.terminate(); }
}
try {
  const response = await post('result', await run());
  const { next } = await response.json();
  if (next) location.assign(next);
} catch (error) { await post('failure', { failure: String(error.stack ?? error) }); }
