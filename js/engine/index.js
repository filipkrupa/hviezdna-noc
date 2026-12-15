// Hviezdna noc v2 paint engine: camera frame + category masks -> one coherent Van Gogh painting. API: CONTRACT.md 5.1.
import { DEFAULT_PARAMS, CAT_NAMES, SEG, viewOf } from '../contract.js';
import { DEFAULT_STYLE } from '../styles/vangogh.js';
import { makeGL } from './gl.js';
import { SOURCES } from './shaders.js';
import { rng, skyUniforms, entities, MAX_STARS, MAX_VORT, MAX_ENT, ENT_FLOATS } from './skyworld.js';

const MAX_STROKES = 80000, LIVE_CAP = 30000, MODES = { off: 0, masks: 1, depth: 2, flow: 3, source: 4, marks: 5 };
const STILL_LAYER = { len: .013, wid: .0026, n: 16000 };
const CUES = ['none', 'warm', 'green', 'bright'];
const rgb = h => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16) / 255);
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

export function createEngine(canvas, { style = DEFAULT_STYLE, params = { ...DEFAULT_PARAMS } } = {}) {
  const gl = canvas.getContext('webgl2', { alpha: false, antialias: false, depth: false, stencil: false, powerPreference: 'high-performance' });
  if (!gl) throw Error('webgl2');
  let G, pr, srcTex, stillTex, brush, noise, palTex, seg0, strokes, entVao, entBuf, rt = null, lost = false, dbg = 0, disposed = false;
  let q = { paintShort: 720, density: .9, refineShort: 256 }, seg = null, segDirty = true, lastNight = -1, nightNow = 0, count = 0, lastT = 0, passes = 0, draws = 0;
  const cA = new Float32Array(52), cB = new Float32Array(52), St = new Float32Array(MAX_STARS * 4), V = new Float32Array(MAX_VORT * 4), ent = new Float32Array(MAX_ENT * ENT_FLOATS);
  const emptyCat = new Uint8Array(64 * 64 * 4), flatGeom = new Uint8Array(64 * 64 * 4); for (let i = 0; i < flatGeom.length; i += 4) flatGeom[i] = 128;

  function init() {
    G = makeGL(gl); pr = {}; for (const n in SOURCES) if (n !== 'debug') pr[n] = G.prog(...SOURCES[n]);
    srcTex = gl.createTexture(); G.bind(srcTex); G.par(gl.LINEAR);
    brush = G.makeBrush(); noise = G.makeNoise(); palTex = G.data(5, 26, new Uint8Array(520), gl.LINEAR);
    seg0 = [0, 1, 2].map(() => G.data(64, 64, emptyCat, gl.NEAREST)); seg0.push(G.data(64, 64, flatGeom, gl.LINEAR));
    const buf = (d, use) => { const b = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, b); gl.bufferData(gl.ARRAY_BUFFER, d, use); return b; };
    const at = (i, n, div, stride = 0, o = 0) => { gl.enableVertexAttribArray(i); gl.vertexAttribPointer(i, n, gl.FLOAT, false, stride, o); gl.vertexAttribDivisor(i, div); };
    const quad = []; for (let i = 0; i <= 6; i++) quad.push(i / 3 - 1, -1, i / 3 - 1, 1);
    const r = rng(3), rec = new Float32Array(MAX_STROKES * 4); for (let i = 0; i < rec.length; i++) rec[i] = r();
    strokes = gl.createVertexArray(); gl.bindVertexArray(strokes); const qb = buf(new Float32Array(quad), gl.STATIC_DRAW); at(0, 2, 0); buf(rec, gl.STATIC_DRAW); at(1, 4, 1);
    entVao = gl.createVertexArray(); gl.bindVertexArray(entVao); gl.bindBuffer(gl.ARRAY_BUFFER, qb); at(0, 2, 0);
    entBuf = buf(ent.byteLength, gl.DYNAMIC_DRAW); for (let i = 0; i < 3; i++) at(2 + i, 4, 1, 48, i * 16);
    gl.bindVertexArray(null); rt = null; lastNight = -1; segDirty = true; stillTex = null; lost = false; packTables();
  }
  function packTables() {
    CAT_NAMES.forEach((n, k) => { const c = style.cats[n]; cA.set([c.dir, c.len, c.wid, c.keepHue], k * 4); cB.set([c.outline, c.relief, c.move, c.maxLayer + 8 * CUES.indexOf(c.altCue)], k * 4); });
    lastNight = -1;
  }
  function packPalette(n0) {     // rows 0..12 = day/night mix, 13..25 = alt ramps. WINDOW: base = unlit, alt = lit.
    if (Math.abs(n0 - lastNight) < .004) return; lastNight = n0;
    const u = clamp((n0 - .2) / .5, 0, 1), night = u * u * (3 - 2 * u);   // dusk snaps to the night ramps early: half-mixed ramps are mud
    const d = new Uint8Array(520), put = (row, i, c) => { for (let j = 0; j < 3; j++) d[(row * 5 + i) * 4 + j] = Math.round(255 * clamp(c[j], 0, 1)); d[(row * 5 + i) * 4 + 3] = 255; };
    CAT_NAMES.forEach((n, k) => {
      const c = style.cats[n]; for (let i = 0; i < 5; i++) {
        const a = rgb(c.day[i]), b = rgb(c.night[i]), al = rgb(c.alt[i]);
        if (n === 'WINDOW') { put(k, i, a.map(v => v * (1 - .4 * night))); put(13 + k, i, night > .02 ? b : al); }
        else { put(k, i, a.map((v, j) => v + (b[j] - v) * night)); put(13 + k, i, al.map((v, j) => v * (1 - night * [.45, .4, .25][j]) * (1 - .55 * night * (k > 1)) + b[j] * .6 * night * (k > 1))); }
      }
    });
    G.upload(palTex, 5, 26, d);
  }
  function allocate(cw, ch, ps, rs) {
    const view = viewOf(cw, ch), sz = s => [Math.max(2, Math.round(view[0] * s)), Math.max(2, Math.round(view[1] * s))];
    const R = { view, cw, ch, first: true, list: [] }, mk = (n, ...a) => { R[n] = G.target(...a); R.list.push(n); };
    ps = Math.min(ps, cw, ch);
    mk('scene', ...sz(ps), 1, false, true); mk('paint', ...sz(ps), 2); mk('flow', ...sz(180), 2, true); mk('S', ...sz(rs), 4); mk('S_', ...sz(rs), 4);
    for (const n of ['t0', 't1', 't2']) mk(n, ...sz(180), 1, true); for (const n of ['w0', 'w1', 'w2']) mk(n, ...sz(90), 1, true);
    return R;
  }
  function release(R) { if (R) for (const n of R.list) G.free(R[n]); }
  const srcSize = e => [e.videoWidth || e.naturalWidth || e.displayWidth || e.width, e.videoHeight || e.naturalHeight || e.displayHeight || e.height];
  // ImageBitmaps ignore UNPACK_FLIP_Y by spec: upload them top row first and flip in the scene pass instead.
  const isBmp = e => typeof ImageBitmap !== 'undefined' && e instanceof ImageBitmap;
  function uploadSource(tex, e) { G.bind(tex); gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, !isBmp(e)); gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, e); gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false); }
  function uploadSeg() {
    if (!segDirty) return; segDirty = false;
    for (let i = 0; i < 3; i++) G.upload(seg0[i], 64, 64, seg ? seg.cat.subarray(i * 16384, (i + 1) * 16384) : emptyCat);
    G.upload(seg0[3], 64, 64, seg ? seg.geom : flatGeom);
  }
  const nightOf = fi => params.sky === 'day' ? 0 : params.sky === 'night' ? 1 : clamp(fi.night || 0, 0, 1);

  /** Runs all passes into R; `out` = framebuffer target or null (canvas). */
  function paint(R, tex, fi, dt, { out = null, density = 1, still = false, split = -1, topFirst = false } = {}) {
    const P = params, view = R.view, night = nightOf(fi), pan = fi.pan, first = R.first; passes = draws = 0; nightNow = night;
    packPalette(night); uploadSeg();
    const to = t => { gl.bindFramebuffer(gl.FRAMEBUFFER, t ? t.f : null); gl.viewport(0, 0, t ? t.w : canvas.width, t ? t.h : canvas.height); };
    const go = (p, t, v) => { to(t); G.use(pr[p], v); gl.bindVertexArray(null); gl.drawArrays(gl.TRIANGLES, 0, 3); passes++; };
    const sc = R.scene.t[0], shift = [fi.dpan[0] / view[0], fi.dpan[1] / view[1]], keep = first || still ? 0 : Math.pow(.02, dt * 3), z = [0, 0], S = R.scene.w / view[0];
    gl.disable(gl.BLEND); gl.disable(gl.DEPTH_TEST);
    go('scene', R.scene, { A: tex, fit: [fi.mirror ? -fi.fit[0] : fi.fit[0], topFirst ? -fi.fit[1] : fi.fit[1], 0, 0] });
    G.bind(sc); gl.generateMipmap(gl.TEXTURE_2D);
    const { t0, t1 } = R, a = 1 / t0.w, b = 1 / t0.h;
    go('tensor', t0, { A: sc, px: [a, b], lod: Math.log2(R.scene.w / t0.w) });
    go('blur', t1, { A: t0.t[0], B: t0.t[0], d: [a, 0], shift: z, keep: 0 });
    go('blur', R.t0, { A: t1.t[0], B: R.t2.t[0], d: [0, b], shift, keep }); [R.t0, R.t2] = [R.t2, R.t0];
    go('blur', R.w0, { A: R.t2.t[0], B: R.t2.t[0], d: [1.6 / R.w0.w, 0], shift: z, keep: 0 });
    go('blur', R.w1, { A: R.w0.t[0], B: R.w2.t[0], d: [0, 1.6 / R.w0.h], shift, keep }); [R.w1, R.w2] = [R.w2, R.w1];
    const off = seg ? [(pan[0] - seg.pan[0]) / view[0], (pan[1] - seg.pan[1]) / view[1]] : z;
    go('refine', R.S, { C: sc, G0: seg0[0], G1: seg0[1], G2: seg0[2], Ge: seg0[3], H0: R.S_.t[0], H1: R.S_.t[1], H2: R.S_.t[2], H3: R.S_.t[3], off, shift, keep, view, pan, up: fi.up || [0, 1], synth: night * (1 - clamp(fi.night || 0, 0, 1)), has: seg ? 1 : 0,
      lod0: Math.max(0, Math.log2(R.scene.w / R.S.w)), lodG: Math.max(0, Math.log2(Math.sqrt(R.scene.w * R.scene.h) / 64)), l1: Math.max(1, Math.log2(.006 * S * 1.7)), l2: Math.log2(.045 * S * 1.7) });
    const cats = { S0: R.S.t[0], S1: R.S.t[1], S2: R.S.t[2], X: R.S.t[3], cA, cB }; [R.S, R.S_] = [R.S_, R.S];
    const nS = skyUniforms(fi, night, Math.min(1, P.swirl * 1.6), St, V);
    go('flow', R.flow, { ...cats, T: R.t2.t[0], W: R.w2.t[0], C: sc, view, pan, up: fi.up || [0, 1], swirl: P.swirl, time: fi.t, night, move: P.move, has: seg ? 1 : 0, cl: Math.min(MAX_STARS, (fi.lights || []).filter(l => l.k > 0).length), V, St, nS });
    const far = rgb(style.farTint), gr = { ...cats, Pal: palTex, lev: fi.lev, pal: P.pal, night, aerial: style.aerial * (seg ? 1 : 0), swirl: P.swirl, farT: far.map((v, i) => v * (1 - night * [.75, .65, .4][i])), C: sc, M: R.flow.t[1], F: R.flow.t[0] };
    go('paint0', R.paint, { ...gr, lodb: Math.max(0, Math.log2(S / 700)), outline: style.outline });
    gl.enable(gl.BLEND); gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA); gl.bindVertexArray(strokes); gl.viewport(0, 0, R.paint.w, R.paint.h);
    const br = clamp(P.brush, .3, 3), px = [1 / R.paint.w, 1 / R.paint.h], layers = still ? [...style.layers, STILL_LAYER] : style.layers;
    const want = layers.map((l, i) => l.n * (view[0] + 2 * l.len * br) * (view[1] + 2 * l.len * br) / (br * br) * (i ? density : 1)), sum = want.reduce((x, y) => x + y, 0);
    const fitN = still ? 1 : Math.min(1, LIVE_CAP * Math.max(density, .4) / sum); count = 0;
    const grow = Math.pow(1 / Math.min(1, density * fitN), .25);       // fewer strokes: slightly fatter, so the canvas stays covered
    layers.forEach((l, i) => {
      const n = Math.min(MAX_STROKES, Math.round(want[i] * fitN));
      G.use(pr.stroke, { ...gr, B: brush, px, view, pan, size: [l.len * br, l.wid * br * (i ? grow : 1)], time: fi.t, move: P.move, layer: i, outline: style.outline, lodb: Math.log2(S) });
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 14, n); count += n; draws++;
    });
    const ne = entities(fi, night, P.move, ent);
    if (ne && seg) {
      gl.bindVertexArray(entVao); gl.bindBuffer(gl.ARRAY_BUFFER, entBuf); gl.bufferSubData(gl.ARRAY_BUFFER, 0, ent, 0, ne * ENT_FLOATS);
      G.use(pr.entity, { B: brush, S0: cats.S0, X: cats.X, px, view }); gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 14, ne); draws++;
    }
    gl.disable(gl.BLEND);
    if (dbg && !still) { pr.debug = pr.debug || G.prog(...SOURCES.debug); go('debug', out, { ...cats, C: sc, F: R.flow.t[0], M: R.flow.t[1], mode: dbg }); }
    else go('final', out, { A: R.paint.t[0], Hh: R.paint.t[1], C: sc, F: R.flow.t[0], N: noise, ps: px, view, pan, light: fi.light || [-.5, .62, .75], split, imp: style.impasto * P.relief * Math.min(1.6, S / 900), short_: (out ? out.w : canvas.width) / view[0] });
    R.first = false;
  }

  function render(source, fi, dt = .033) {
    if (disposed || lost || gl.isContextLost()) return false;
    const [w, h] = srcSize(source); if (!w || !h || (source.readyState !== undefined && 'videoWidth' in source && source.readyState < 2)) return false;
    try {
      if (!rt || rt.cw !== canvas.width || rt.ch !== canvas.height) { release(rt); rt = allocate(canvas.width, canvas.height, q.paintShort, q.refineShort); }
      uploadSource(srcTex, source); lastT = fi.t;
      paint(rt, srcTex, fi, dt, { density: q.density, split: params.split, topFirst: isBmp(source) }); return !gl.isContextLost();
    } catch (e) { if (gl.isContextLost()) return false; throw e; }
  }
  async function renderStill(source, fi, { width, height, density = 1.6 }) {
    const fail = () => Error('still-failed'), max = gl.getParameter(gl.MAX_TEXTURE_SIZE);
    if (disposed || lost || gl.isContextLost() || !(width > 0 && height > 0) || width > max || height > max) throw fail();
    let R = null, out = null, tex = null; const keep = [count, nightNow, passes, draws];
    try {
      while (gl.getError()) if (gl.isContextLost()) throw 0;
      const [sw, sh] = srcSize(source), short = Math.min(width, height); if (!sw || !sh) throw 0;
      tex = gl.createTexture(); G.bind(tex); G.par(gl.LINEAR); uploadSource(tex, source);
      R = allocate(width, height, short, 512); out = G.target(width, height);
      gl.bindFramebuffer(gl.FRAMEBUFFER, R.paint.f); if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE || gl.getError()) throw 0;
      const live = rt ? Math.min(rt.paint.w, rt.paint.h) : q.paintShort, k = Math.min(3, Math.max(1, (short / live) ** 2)) ** .5;
      paint(R, tex, fi, 0, { out, density: density * k, still: true, topFirst: isBmp(source) });
      if (gl.getError()) throw 0;
      const img = new ImageData(width, height), row = width * 4; gl.bindFramebuffer(gl.FRAMEBUFFER, out.f); gl.pixelStorei(gl.PACK_ALIGNMENT, 4);
      for (let y = 0; y < height; y += 1024) {
        const n = Math.min(1024, height - y), band = new Uint8Array(row * n); gl.readPixels(0, y, width, n, gl.RGBA, gl.UNSIGNED_BYTE, band);
        for (let i = 0; i < n; i++) img.data.set(band.subarray(i * row, (i + 1) * row), (height - 1 - y - i) * row);
      }
      if (gl.getError() || gl.isContextLost()) throw 0;
      return img;
    } catch (e) { if (e instanceof Error && !(e instanceof RangeError)) console.error(e); throw fail(); } finally {
      release(R); if (out) G.free(out); if (tex) gl.deleteTexture(tex); gl.bindFramebuffer(gl.FRAMEBUFFER, null); [count, nightNow, passes, draws] = keep;
    }
  }

  const onLost = e => { e.preventDefault(); lost = true; }, onBack = () => { if (!disposed) init(); };
  canvas.addEventListener('webglcontextlost', onLost); canvas.addEventListener('webglcontextrestored', onBack);
  init();
  return {
    get params() { return params; },
    setStyle(s) { style = s; packTables(); },
    setQuality(o) {
      const n = { ...q }; for (const k of ['paintShort', 'density', 'refineShort']) if (o[k] > 0) n[k] = o[k];
      if (rt && (n.paintShort !== q.paintShort || n.refineShort !== q.refineShort) && !lost) { release(rt); rt = null; } q = n;
    },
    resize() { if (rt && !lost) release(rt); rt = null; },
    setSeg(s) { if (s === seg) return; if (!s || !seg || s.seq !== seg.seq) segDirty = true; if ((!s || !seg) && rt) rt.first = true; seg = s; },
    render, renderStill,
    get info() {
      return { paint: rt ? [rt.paint.w, rt.paint.h] : [0, 0], canvas: [canvas.width, canvas.height], strokes: count, segSeq: seg ? seg.seq : 0, segAge: seg ? Math.max(0, lastT - seg.t) : 0,
        night: nightNow, glMaxTex: lost ? 4096 : gl.getParameter(gl.MAX_TEXTURE_SIZE) || 4096, lost: lost || gl.isContextLost(), passes, draws };
    },
    debug(m) { dbg = MODES[m] || 0; },
    dispose() { disposed = true; canvas.removeEventListener('webglcontextlost', onLost); canvas.removeEventListener('webglcontextrestored', onBack); if (!gl.isContextLost()) { release(rt); const x = gl.getExtension('WEBGL_lose_context'); if (x) x.loseContext(); } },
  };
}
