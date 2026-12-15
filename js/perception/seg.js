// Semantic masks of the visible frame: model in a worker when possible, colour heuristics otherwise.
// Nothing in here may throw into the frame loop, block the main thread or get the page killed twice.
import { SEG, CAT_NAMES, asset, bus, cropOf } from '../contract.js';
import { buildGeom, labelsOf } from './geom.js';
import { heurCat } from './heur.js';
import { cellStats, skyFix } from './skyfix.js';

const KEY = 'vg2.seg';
const TRY_WINDOW_MS = 10 * 60e3;
const TIMES = { ready: 45e3, run: 8e3, gap: 250, heurGap: 250, respawn: 2000, poll: 250 };

const store = {                                          // localStorage throws in some private modes
  get() { try { return localStorage.getItem(KEY); } catch (e) { return null; } },
  set(v) { try { localStorage.setItem(KEY, v); } catch (e) { /* no guard possible */ } },
  del() { try { localStorage.removeItem(KEY); } catch (e) { /* same */ } },
};
const copy2 = a => [a[0], a[1]];

/** Intrinsic size of anything drawImage accepts; [0,0] when there is no frame to read yet. */
function sizeOf(s) {
  if (!s) return [0, 0];
  if ('videoWidth' in s) return s.readyState >= 2 ? [s.videoWidth, s.videoHeight] : [0, 0];
  return [s.naturalWidth || s.width || 0, s.naturalHeight || s.height || 0];
}

/**
 * @param {Object} [opts]
 * @param {string} [opts.modelUrl] @param {string} [opts.ortDir] @param {boolean} [opts.enabled]
 * @param {string|URL} [opts.workerUrl]  test double
 * @param {Object} [opts.times]          overrides for TIMES (tests)
 */
export function createSeg(opts = {}) {
  const modelUrl = new URL(opts.modelUrl || asset(SEG.MODEL), location.href).href;
  let ortDir = new URL(opts.ortDir || asset(SEG.ORT_DIR), location.href).href;
  if (!ortDir.endsWith('/')) ortDir += '/';
  const enabled = opts.enabled !== false;
  const workerUrl = opts.workerUrl || new URL('./seg.worker.js', import.meta.url);
  const T = { ...TIMES, ...opts.times };

  let state = 'idle', reason = '', disposed = false;
  let worker = null, initP = null, settleInit = null, respawnT = 0;
  let latest = null, seq = 0, nextId = 0;
  let inflight = null;                                   // { id, stamp, gen, done } : the one inference the worker is busy with
  const queue = [];                                      // runOnce jobs waiting for the worker
  let lastStart = -1e9, lastHeur = -1e9, lastMs = 0, grabMs = 0, inferences = 0;
  let failures = 0;                                      // consecutive worker failures
  let guard = null;                                      // our own 'try:*' value while an attempt is open
  let gen = 0, sig = null;                               // bumped when the source or its framing changes
  let dogT = 0, dogLast = 0, dogLeft = 0, dogFn = null;
  let lastProgress = 0, overlay = null;

  /* ── status ── */
  function status(extra) { bus.emit('seg:status', { state, ...(reason && { reason }), ...extra }); }
  function setState(s, why = '') {
    if (state === s && reason === why) return;
    state = s; reason = why; status();
  }
  function settle() { if (settleInit) { const f = settleInit; settleInit = null; initP = null; f(state); } }

  /* ── crash guard ──
     The key says 'an attempt is running'. If the page dies it stays and the next start skips the model. Leaving or hiding the
     page in an orderly way is not a crash, so the key is taken back then (and only if it is still ours). */
  function guardOpen() { guard = 'try:' + Date.now(); store.set(guard); }
  function guardClose(v) { guard = null; if (v) store.set(v); else store.del(); }
  function onHide() { if (guard && store.get() === guard) store.del(); }
  function onShow() { if (guard && !document.hidden && store.get() === null) guardOpen(); }
  const onVis = () => document.hidden ? onHide() : onShow();

  /* ── watchdog ── counts only visible time, so a suspended page does not trip it on resume */
  function watch(ms, fn) {
    unwatch(); dogLeft = ms; dogFn = fn; dogLast = performance.now();
    dogT = setInterval(() => {
      const now = performance.now();
      if (!document.hidden) dogLeft -= Math.min(now - dogLast, 2 * T.poll);
      dogLast = now;
      if (dogLeft <= 0) { const f = dogFn; unwatch(); f(); }
    }, T.poll);
  }
  function unwatch() { clearInterval(dogT); dogT = 0; dogFn = null; }

  /* ── worker life cycle ── */
  function kill() {
    unwatch();
    if (worker) { worker.onmessage = worker.onerror = worker.onmessageerror = null; worker.terminate(); worker = null; }
    const open = inflight ? [inflight, ...queue] : [...queue];
    inflight = null; queue.length = 0;
    for (const j of open) if (j.done) j.done(null);      // runOnce callers fall back by themselves
  }
  function giveUp(why) { kill(); guardClose(null); setState('heur', why); settle(); }          // network or slowness
  function fail(why) {                                                                          // the runtime misbehaved
    kill(); failures++;
    if (failures >= 2) { guardClose('off'); setState('off', why); settle(); return; }
    guardClose(null); setState('heur', why); settle();
    clearTimeout(respawnT);
    respawnT = setTimeout(function again() {
      if (disposed || worker || state !== 'heur') return;
      if (document.hidden) { respawnT = setTimeout(again, T.respawn); return; }
      spawn();
    }, T.respawn);
  }
  function spawn() {
    guardOpen();                                         // BEFORE anything of the runtime is loaded
    setState('loading');
    try { worker = new Worker(workerUrl, { type: 'module' }); } catch (e) { fail('worker: ' + e.message); return; }
    worker.onmessage = onMessage;
    worker.onerror = e => { if (e.preventDefault) e.preventDefault(); fail('worker: ' + (e.message || 'load error')); };
    worker.onmessageerror = () => fail('worker: message error');
    worker.postMessage({ type: 'init', modelUrl, ortDir });
    watch(T.ready, () => giveUp('timeout'));
  }
  function onMessage(e) {
    const m = e.data;
    if (m.type === 'progress') {
      if (state !== 'loading') return;
      dogLeft = T.ready;                                 // bytes are flowing: slow, not stuck
      const now = performance.now();
      if (now - lastProgress >= 200 || m.loaded >= m.total) { lastProgress = now; status({ progress: m.total ? Math.min(1, m.loaded / m.total) : 0 }); }
    } else if (m.type === 'ready') {
      unwatch(); lastMs = m.warmMs; guardClose('ok'); setState('ready'); settle();
    } else if (m.type === 'result') {
      const job = inflight;
      if (!job || job.id !== m.id) return;
      unwatch(); inflight = null; failures = 0; lastMs = m.ms; inferences++;
      const cat = new Uint8Array(m.cat); skyFix(cat, job.cells);
      const f = frame(cat, job.stamp, 'model', m.ms);
      if (job.gen === gen) publish(f);                   // otherwise the source changed meanwhile
      if (job.done) job.done(f);
      pump();
    } else if (m.type === 'error') {
      if (m.where === 'init' && m.net) giveUp('network: ' + m.message);
      else fail(m.where + ': ' + m.message);
    }
  }

  /* ── frames ── */
  function stampOf(fi) {
    return { pan: copy2(fi.pan), view: copy2(fi.view), t: fi.t, row: fi.ori && fi.ori.has ? (1 - fi.horizonY / fi.view[1]) * SEG.H : NaN };
  }
  function frame(cat, stamp, src, ms) {
    return { seq: ++seq, cat, geom: buildGeom(cat, stamp.row), pan: stamp.pan, view: stamp.view, t: stamp.t, src, ms };
  }
  function publish(f) { latest = f; if (overlay) overlay.mask(f); }

  const pads = {};                                       // private 2D canvases, by side length
  function grab(source, fi, side) {                      // RGBA of the visible frame squashed to side x side; null if unreadable
    const [w, h] = sizeOf(source);
    if (!w || !h) return null;
    let g = pads[side];
    if (!g) {
      const c = document.createElement('canvas'); c.width = c.height = side;
      g = c.getContext('2d', { willReadFrequently: true });
      if (!g) return null;
      g.imageSmoothingQuality = 'medium'; pads[side] = g;
    }
    const c = cropOf(fi.fit, w, h);
    g.setTransform(fi.mirror ? -1 : 1, 0, 0, 1, fi.mirror ? side : 0, 0);
    g.drawImage(source, c.sx, c.sy, c.sw, c.sh, 0, 0, side, side);
    return g.getImageData(0, 0, side, side).data;
  }
  function heuristic(source, fi) {
    const t0 = performance.now(), px = grab(source, fi, SEG.W);
    if (!px) return null;
    const stamp = stampOf(fi);
    return frame(heurCat(px, stamp.row), stamp, 'heur', performance.now() - t0);
  }
  function capture(source, fi) {                         // -> job, or null if the source has no frame
    const t0 = performance.now(), px = grab(source, fi, SEG.IN);
    if (!px) return null;
    grabMs = performance.now() - t0;
    return { id: ++nextId, stamp: stampOf(fi), gen, rgba: px.buffer, cells: cellStats(px, SEG.IN), done: null };
  }
  function send(job) {
    inflight = job; lastStart = performance.now();
    const rgba = job.rgba; job.rgba = null;
    worker.postMessage({ type: 'run', id: job.id, rgba }, [rgba]);
    watch(T.run, () => fail('run: timeout'));
  }
  function pump() { if (!inflight && queue.length && worker && state === 'ready') send(queue.shift()); }

  function sameSource(source, fi) {                      // masks of another picture must not be shown on this one
    const [w, h] = sizeOf(source), a = fi.view[0] / fi.view[1];
    if (sig && sig.source === source && sig.w === w && sig.h === h && sig.mirror === !!fi.mirror && Math.abs(a / sig.a - 1) < 0.02) return true;
    sig = { source, w, h, mirror: !!fi.mirror, a };
    return false;
  }

  /* ── public ── */
  function init() {
    if (disposed) return Promise.resolve('off');
    if (initP) return initP;
    if (state === 'ready' || worker) return Promise.resolve(state);
    if (!enabled) { setState('off', 'disabled'); return Promise.resolve(state); }
    const v = store.get(), open = /^try:(\d+)$/.exec(v || '');
    if (open && Math.abs(Date.now() - open[1]) < TRY_WINDOW_MS) { store.set('off'); setState('off', 'crash-guard'); return Promise.resolve(state); }
    if (v === 'off') { setState('off', 'crash-guard'); return Promise.resolve(state); }
    clearTimeout(respawnT);
    const p = initP = new Promise(r => { settleInit = r; });
    try { spawn(); } catch (e) { fail('init: ' + e.message); }
    return p;                                            // initP itself may already be cleared again
  }
  function retry() {
    if (disposed) return Promise.resolve('off');
    if (state === 'ready' || initP) return init();
    clearTimeout(respawnT); kill(); failures = 0; guardClose(null);
    return init();
  }
  let frameMs = 33, lastTick = 0;                        // a phone that misses its frames gets half as many masks
  function tick(source, fi) {
    if (disposed || document.hidden || !fi) return;
    try {
      const now = performance.now();
      if (lastTick && now - lastTick < 400) frameMs += (now - lastTick - frameMs) * 0.05;
      lastTick = now;
      if (sizeOf(source)[0] && !sameSource(source, fi)) {
        gen++;
        const f = heuristic(source, fi);                 // instant masks for a new picture; the model follows
        if (f) { publish(f); lastHeur = now; lastStart = Math.min(lastStart, now - T.gap); }
      }
      if (state === 'ready' && worker) {
        if (!inflight && !queue.length && now - lastStart >= Math.max(frameMs > 38 ? 2 * T.gap : T.gap, 1.2 * lastMs)) { const j = capture(source, fi); if (j) send(j); }
      } else if (now - lastHeur >= T.heurGap) {
        const f = heuristic(source, fi);
        if (f) { lastHeur = now; publish(f); }
      }
      if (overlay) overlay.text(fi);
    } catch (e) { if (!tick.warned) { tick.warned = true; console.warn('seg.tick', e); } }       // e.g. tainted canvas
  }
  function runOnce(source, fi, timeoutMs = 2500) {
    const fallback = () => {
      if (latest) return latest;
      try { const f = heuristic(source, fi); if (f) return f; } catch (e) { /* unreadable source */ }
      return frame(new Uint8Array(SEG.CAT_BYTES), stampOf(fi), 'heur', 0);                       // everything OTHER
    };
    return new Promise(resolve => {
      let job = null;
      if (!disposed && state === 'ready' && worker) { try { job = capture(source, fi); } catch (e) { /* fall through */ } }
      if (!job) {
        let f = null;
        try { f = heuristic(source, fi); } catch (e) { /* fall through */ }
        resolve(f || fallback());
        return;
      }
      const timer = setTimeout(() => {
        job.done = null;
        const i = queue.indexOf(job); if (i >= 0) queue.splice(i, 1);
        resolve(fallback());
      }, timeoutMs);
      job.done = f => { clearTimeout(timer); resolve(f || fallback()); };
      queue.push(job); pump();
    });
  }
  function dispose() {
    if (disposed) return;
    disposed = true; clearTimeout(respawnT); kill();
    if (guard) onHide();
    guard = null; settle();
    document.removeEventListener('visibilitychange', onVis); removeEventListener('pagehide', onHide); removeEventListener('pageshow', onShow);
    if (overlay) overlay.remove();
    for (const k in pads) { pads[k].canvas.width = pads[k].canvas.height = 0; delete pads[k]; }
  }

  document.addEventListener('visibilitychange', onVis);
  addEventListener('pagehide', onHide); addEventListener('pageshow', onShow);

  const api = {
    init, tick, runOnce, retry, dispose,
    latest: () => latest,
    get state() { return state; },
    /** diagnostics: not part of the contract */
    get info() { return { state, reason, ms: lastMs, grabMs, seq, inferences, failures, src: latest ? latest.src : null }; },
  };
  if (/[?&]segdebug=1\b/.test(location.search)) overlay = makeOverlay(api);
  return api;
}

/* ?segdebug=1 : live numbers and the category mask, for the test session on a real phone */
const COL = [[60, 160, 235], [250, 250, 250], [30, 120, 40], [90, 220, 70], [170, 110, 60], [120, 120, 120], [200, 70, 60], [0, 255, 255],
  [255, 140, 0], [255, 0, 255], [255, 0, 0], [0, 200, 200], [40, 40, 40]];
function makeOverlay(seg) {
  const box = document.createElement('div'), txt = document.createElement('pre'), c = document.createElement('canvas');
  box.id = 'segdebug';
  box.style.cssText = 'position:fixed;left:8px;top:calc(env(safe-area-inset-top,0px) + 8px);z-index:9999;pointer-events:none;background:rgba(0,0,0,.6);color:#fff;padding:6px';
  txt.style.cssText = 'margin:0;font:11px/1.35 ui-monospace,monospace;white-space:pre'; c.width = SEG.W; c.height = SEG.H;
  c.style.cssText = 'display:block;width:96px;height:96px;margin-top:4px;image-rendering:pixelated';
  box.append(txt, c); (document.body || document.documentElement).append(box);
  const g = c.getContext('2d'), im = g.createImageData(SEG.W, SEG.H), lab = new Uint8Array(SEG.W * SEG.H);
  const deg = r => (r * 180 / Math.PI).toFixed(0);
  let last = 0;
  return {
    text(fi) {
      const now = performance.now(); if (now - last < 200) return; last = now;
      const i = seg.info, f = seg.latest(), o = fi.ori;
      txt.textContent = `seg ${i.state}${i.reason ? ' (' + i.reason.slice(0, 40) + ')' : ''}\nsrc ${i.src} seq ${i.seq} ms ${i.ms.toFixed(0)} grab ${i.grabMs.toFixed(1)}`
        + `\nage ${f ? (fi.t - f.t).toFixed(2) : '-'}s runs ${i.inferences} fail ${i.failures}`
        + `\nori ${o.has} yaw ${deg(o.yaw)} pitch ${deg(o.pitch)} roll ${deg(o.roll)}\nup ${fi.up.map(v => v.toFixed(2))} hor ${fi.horizonY.toFixed(2)}`
        + `\npan ${fi.pan.map(v => v.toFixed(2))} f ${fi.focal.toFixed(2)} night ${fi.night.toFixed(2)}`;
    },
    mask(f) {
      labelsOf(f.cat, lab);
      for (let i = 0; i < lab.length; i++) { const q = COL[lab[i]]; im.data.set(q, i * 4); im.data[i * 4 + 3] = 255; }
      g.putImageData(im, 0, 0);
      c.title = CAT_NAMES.join(' ');
    },
    remove() { box.remove(); },
  };
}
