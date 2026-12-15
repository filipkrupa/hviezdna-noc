// Segmentation worker: one ORT session (plain WASM, one thread) for its whole lifetime. Protocol: tasks/02-perception.md.
// Pinned to onnxruntime-web 1.20.1 and the 'wasm' provider because of WebKit bug 304810 (see web/vendor/README.md).
let ort = null, session = null, busy = false;
const SIDE = 512;

async function download(url) {
  const r = await fetch(url);
  if (!r.ok) throw Error('HTTP ' + r.status);
  const total = +r.headers.get('content-length') || 0;
  if (!r.body || !r.body.getReader) return new Uint8Array(await r.arrayBuffer());
  const rd = r.body.getReader();
  let buf = new Uint8Array(total || 13e6), n = 0, last = 0;           // one buffer instead of a chunk list: half the peak memory
  for (;;) {
    const { done, value } = await rd.read();
    if (done) break;
    if (n + value.length > buf.length) { const b = new Uint8Array(Math.max(buf.length * 1.5 | 0, n + value.length)); b.set(buf); buf = b; }
    buf.set(value, n); n += value.length;
    if (n - last > 2e5) { last = n; postMessage({ type: 'progress', loaded: n, total: Math.max(total, n) }); }
  }
  postMessage({ type: 'progress', loaded: n, total: n });
  return buf.subarray(0, n);
}

async function infer(buffer) {
  const t = new ort.Tensor('uint8', new Uint8Array(buffer), [1, SIDE, SIDE, 4]);
  const res = await session.run({ rgba: t });
  const cat = new Uint8Array(res.cat.data);                           // copy: the result may live in the WASM heap
  if (res.cat.dispose) res.cat.dispose();
  if (t.dispose) t.dispose();
  return cat;
}

async function init({ modelUrl, ortDir }) {
  let step = 'net';                                                   // tells the page whether the network or the runtime failed
  try {
    let bytes = await download(modelUrl);
    step = 'runtime';
    ort = await import(ortDir + 'ort.wasm.min.mjs');
    ort.env.wasm.numThreads = 1; ort.env.wasm.proxy = false; ort.env.wasm.wasmPaths = ortDir;
    ort.env.logLevel = 'error';
    session = await ort.InferenceSession.create(bytes, { executionProviders: ['wasm'], graphOptimizationLevel: 'all' });
    bytes = null;
    const t0 = performance.now();
    await infer(new ArrayBuffer(SIDE * SIDE * 4));
    postMessage({ type: 'ready', warmMs: performance.now() - t0 });
  } catch (e) {
    postMessage({ type: 'error', where: 'init', message: String(e && e.message || e), net: step === 'net' });
  }
}

async function run({ id, rgba }) {
  if (busy || !session) { postMessage({ type: 'error', where: 'run', id, message: busy ? 'busy' : 'no session' }); return; }
  busy = true;
  try {
    const t0 = performance.now(), cat = await infer(rgba);
    postMessage({ type: 'result', id, cat: cat.buffer, ms: performance.now() - t0 }, [cat.buffer]);
  } catch (e) {
    postMessage({ type: 'error', where: 'run', id, message: String(e && e.message || e) });
  } finally { busy = false; }
}

onmessage = e => { const m = e.data; if (m.type === 'init') init(m); else if (m.type === 'run') run(m); };
