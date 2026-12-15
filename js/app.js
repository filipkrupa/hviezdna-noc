// app.js — start-up, frame loop, sources, photo/video flow (A5). See CONTRACT.md sections 8 to 10.
// Every other module is loaded through its entry point; if one is missing or breaks, a small stand-in keeps the app usable.
import { bus, DEFAULT_PARAMS, VIDEO, WORLD, VERSION, asset, viewOf, fitOf, canvasSize } from './contract.js';
import { createUI } from './ui.js';
import { createCamera } from './camera.js';

const BUILD = document.querySelector('meta[name=build]')?.content || 'dev';
const cv = document.getElementById('c');
const REDUCED = matchMedia('(prefers-reduced-motion:reduce)').matches;
const store = {
  get(k) { try { return localStorage.getItem(k); } catch (e) { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch (e) { /* private mode */ } },
};

/* ───────── parameters ───────── */
const LIMITS = { brush: [.55, 1.7], swirl: [0, 1], pal: [0, 1], move: [0, 1], relief: [0, 1.5] };
const P = { ...DEFAULT_PARAMS };
try {
  const s = JSON.parse(store.get('vg2.params') || '{}');
  for (const k in LIMITS) if (Number.isFinite(s[k])) P[k] = Math.max(LIMITS[k][0], Math.min(LIMITS[k][1], s[k]));
  if (['auto', 'day', 'night'].includes(s.sky)) P.sky = s.sky;
} catch (e) { /* broken value: defaults */ }
const savedMove = P.move;
if (REDUCED) P.move = 0;
const saveParams = () => { const { split, ...p } = P; if (REDUCED) p.move = savedMove; store.set('vg2.params', JSON.stringify(p)); };

/* ───────── stand-ins for missing or failing modules ───────── */
const standIn = {
  // development only: shows the unpainted source so the shell can be tested without the engine
  engine() {
    const g = cv.getContext('2d', { alpha: false });
    return {
      params: P, setStyle() {}, setQuality() {}, resize() {}, setSeg() {}, debug() {}, dispose() {},
      info: { paint: [0, 0], canvas: [0, 0], strokes: 0, segSeq: 0, segAge: 0, night: 0, glMaxTex: 4096, lost: false },
      render(s, f) {
        const w = s.videoWidth || s.width, h = s.videoHeight || s.height, cw = w * f.fit[0], ch = h * f.fit[1];
        g.setTransform(f.mirror ? -1 : 1, 0, 0, 1, f.mirror ? cv.width : 0, 0);
        g.drawImage(s, (w - cw) / 2, (h - ch) / 2, cw, ch, 0, 0, cv.width, cv.height); return true;
      },
      renderStill: async (s, f, o) => new ImageData(o.width, o.height),
    };
  },
  tracker() {
    let t = 0;
    return {
      requestOrientation: async () => 'unavailable', reset() {}, info: { oriState: 'unavailable', focal: 1, gyroRate: 0, sadOk: false },
      update(s, sw, sh, w, h, mirror, dt) {
        const view = viewOf(w, h), fit = fitOf(view, sw, sh); t += dt;
        return {
          view, fit, mirror: !!mirror, pan: [0, 0], dpan: [0, 0], lev: [.05, .9], night: 0, lights: [], horizonY: .45 * view[1], up: [0, 1],
          focal: Math.max(view[0] / fit[0], view[1] / fit[1]) / 2 / Math.tan(WORLD.HFOV_LONG_DEG * Math.PI / 360),
          ori: { has: false, yaw: 0, pitch: 0, roll: 0 }, light: [-.457, .567, .686], t,
        };
      },
    };
  },
  seg: () => ({ state: 'heur', init: async () => 'heur', tick() {}, latest: () => null, runOnce: async () => null, retry() {}, dispose() {} }),
  music: () => ({ state: 'error', enabled: false, context: null, output: null, unlock() {}, setEnabled() {}, setVolume() {}, setYaw() {}, pause() {}, resume() {} }),
  quality() {
    let tier = Math.max(0, Math.min(3, parseInt(store.get('vg2.tier') ?? 1, 10) || 0));
    return { get tier() { return tier; }, sample() {}, setRecording() {}, auto() {}, set(t) { tier = t; bus.emit('quality:tier', { tier, reason: 'manual' }); }, layout: (w, h, d) => canvasSize(w, h, d, tier) };
  },
  rec: () => ({ supported: false, state: 'idle', frame() {}, start: async () => { throw Error('Tento prehliadač nevie nahrávať video. Fotka funguje.'); }, stop: async () => { throw Error('idle'); } }),
  share: {
    IS_IOS: false, canShare: () => false, shareFile: async () => {},
    downloadFile(f) { const a = document.createElement('a'); a.href = URL.createObjectURL(f); a.download = f.name; document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 6e4); },
  },
};
const reported = new Set();
function report(name, e) { if (!reported.has(name)) { reported.add(name); console.error('[' + name + ']', e); } }
/** One failing module must not stop the painting: log once, use `alt` instead. */
function safe(name, fn, alt) { try { return fn(); } catch (e) { report(name, e); return alt; } }
const load = path => Promise.race([import(path), new Promise((_, no) => setTimeout(no, 20000, Error('timeout')))]).catch(e => { console.warn('modul ' + path + ':', e.message); return {}; });

/* ───────── state ───────── */
let engine = null, tracker = standIn.tracker(), seg = standIn.seg(), music = standIn.music(), quality = standIn.quality(), rec = standIn.rec(), takePhoto = null;
const spareTracker = standIn.tracker();
const camera = createCamera();
let src = { kind: 'demo', el: null, w: 0, h: 0, mirror: false }, css = [1, 1], blobUrl = null;
let fi = null, stale = { seq: -1, t: 0 }, segWanted = false;
let recPhase = 'idle', shooting = false, dirty = false, fresh = false;     // recPhase: idle | starting | recording | stopping
const frozen = () => shooting || recPhase !== 'idle';

const ui = createUI({
  go: startCamera, file: openFile, flip, retry: () => { segWanted = true; safe('seg', () => seg.retry()); },
  shot: () => (ui.video ? (recPhase === 'recording' ? stopRec() : startRec()) : photo()),
  mode: () => !frozen(),
  compare: () => setSplit(P.split < 0 ? .5 : -1), split: setSplit,
  param(k, v) { P[k] = v; saveParams(); },
  music: toggleMusic, filePicker,
  dialog(open) { if (!open) { hush.preview = false; volume(); } },
  previewSound(on) { hush.preview = on; volume(); },
});
ui.setShare(standIn.share); ui.setParams(P);
function setSplit(v) { P.split = v; ui.setSplit(v); }

/* ───────── music ───────── */
let musicOn = store.get('vg2.music') !== 'off';
const hush = { pick: false, preview: false, rec: false };   // reasons to be silent without stopping the player
const volume = () => safe('music', () => music.setVolume(hush.pick || hush.preview || hush.rec ? 0 : 1));
ui.setMusic(musicOn);
/** Must run inside the tap, before any await. */
function unlockMusic() { if (musicOn) safe('music', () => { music.unlock(); music.setEnabled(true); }); }
function toggleMusic() {
  if (music.state === 'error') { ui.setMusic(false); ui.toast('Hudba sa nedá spustiť. Maľovanie funguje aj bez nej.'); return; }
  musicOn = !musicOn; store.set('vg2.music', musicOn ? 'on' : 'off'); ui.setMusic(musicOn); hush.pick = false;
  // while a video with sound is being recorded the player keeps running silently, otherwise the audio track would stall
  if (recPhase !== 'idle' && recAudio) { hush.rec = !musicOn; volume(); return; }
  volume();
  if (musicOn) unlockMusic(); else safe('music', () => music.setEnabled(false));
}
/** Opening the picker is the only real tap we get for a file, so the sound is unlocked here and stays silent until the file is shown. */
function filePicker() { if (src.kind === 'demo') { hush.pick = true; volume(); } unlockMusic(); }

/* ───────── layout ───────── */
function applySize() {
  const [w, h] = quality.layout(css[0], css[1], devicePixelRatio || 1);
  if (cv.width === w && cv.height === h) return false;
  cv.width = w; cv.height = h; return true;
}
/** New source or new window size. Never during a recording or a still render (the canvas would be cleared): postponed instead. */
function layout(newSource = false) {
  if (frozen()) { dirty = true; fresh ||= newSource; return; }
  newSource ||= fresh; dirty = fresh = false;
  let w = innerWidth, h = innerHeight; const e = src.el;
  src.w = e.videoWidth || e.width; src.h = e.videoHeight || e.height;
  if (src.kind === 'file' && src.w) { const k = Math.min(w / src.w, h / src.h); w = src.w * k; h = src.h * k; }
  const same = !newSource && css[0] === w && css[1] === h;           // only the tier changed: the world and the masks stay where they are
  css = [w, h]; cv.style.width = w + 'px'; cv.style.height = h + 'px';
  const sized = applySize(); if (!same || sized) safe('engine', () => engine?.resize());
  if (!same) { safe('tracker', () => tracker.reset()); dropMasks(); }
  ui.setSplit(P.split);
}
/** Masks of the previous picture must not be painted onto the new one, not even one that is still being computed. */
function dropMasks() {
  const s = safe('seg', () => seg.latest(), null);
  stale = { seq: s ? s.seq : -1, t: fi ? fi.t : 0 };
  safe('engine', () => engine?.setSeg(null));
}
function masks() {
  const s = seg.latest();
  if (fi && fi.t < stale.t) stale.t = 0;                    // the tracker restarted its clock
  return s && s.seq > stale.seq && s.t >= stale.t ? s : null;
}
function unfreeze() { if (dirty) layout(); }
bus.on('quality:tier', () => { if (frozen()) dirty = true; else if (engine && src.el && applySize()) { safe('engine', () => engine.resize()); ui.setSplit(P.split); } });

/* ───────── sources ───────── */
let seed = 5;
const rnd = () => { seed = (seed + 0x6D2B79F5) | 0; let t = Math.imul(seed ^ seed >>> 15, 1 | seed); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
function demo() { // own scene for the start screen (v1)
  const c = document.createElement('canvas'), a = innerWidth / innerHeight; c.width = a > 1 ? 1200 : Math.round(1200 * a); c.height = a > 1 ? Math.round(1200 / a) : 1200;
  const g = c.getContext('2d'), W = c.width, HH = c.height, m = Math.min(W, HH); const s = g.createLinearGradient(0, 0, 0, HH * .6); s.addColorStop(0, '#3d66a8'); s.addColorStop(1, '#8fb4cf'); g.fillStyle = s; g.fillRect(0, 0, W, HH);
  const hill = (y, amp, f, o, col) => { g.fillStyle = col; g.beginPath(); g.moveTo(0, HH); for (let x = 0; x <= W; x += 8) g.lineTo(x, HH * y - m * amp * (Math.sin(x / m * f + o) + .4 * Math.sin(x / m * f * 2.3 + o * 2))); g.lineTo(W, HH); g.fill(); };
  hill(.5, .05, 3, 1, '#3a5584'); hill(.54, .035, 4.5, 3, '#2c4a66'); hill(.6, .02, 3, 5, '#46683f');
  seed = 5; const bx = W / 2;
  for (let i = 0; i < 11; i++) {
    const w = m * (.07 + .04 * rnd()), h = w * (.7 + .5 * rnd()), x = bx - m * .46 + i * m * .088, y = HH * .625 + m * .03 * rnd();
    g.fillStyle = ['#c9b48a', '#a98f72', '#8291a8'][i % 3]; g.fillRect(x, y - h, w, h);
    g.fillStyle = ['#8a3f2c', '#5c3a3a', '#3d4660'][i % 3]; g.beginPath(); g.moveTo(x - w * .12, y - h); g.lineTo(x + w / 2, y - h - w * .55); g.lineTo(x + w * 1.12, y - h); g.fill();
    g.fillStyle = rnd() > .3 ? '#ffd65a' : '#2a3048'; g.fillRect(x + w * .3, y - h * .68, w * .3, h * .34);
  }
  const tw = m * .05, tx = bx + m * .12; g.fillStyle = '#8d97ad'; g.fillRect(tx, HH * .48, tw, HH * .14); g.fillStyle = '#38405e'; g.beginPath(); g.moveTo(tx - tw * .2, HH * .48); g.lineTo(tx + tw / 2, HH * .48 - m * .15); g.lineTo(tx + tw * 1.2, HH * .48); g.fill();
  hill(.66, .012, 5, 2, '#5d7a3e'); hill(.74, .015, 4, 0, '#b79a45'); hill(.84, .02, 3, 4, '#3f5c38');
  const tree = (x, y, h, w) => { g.fillStyle = '#16301f'; g.beginPath(); g.moveTo(x - w, y); g.bezierCurveTo(x - w * 1.5, y - h * .5, x - w * .5, y - h * .8, x, y - h); g.bezierCurveTo(x + w * .4, y - h * .75, x + w * 1.5, y - h * .5, x + w, y); g.fill(); g.fillStyle = '#2f5230'; g.beginPath(); g.moveTo(x - w * .2, y); g.bezierCurveTo(x - w * .5, y - h * .4, x, y - h * .6, x, y - h * .82); g.bezierCurveTo(x + w * .5, y - h * .5, x + w * .4, y - h * .3, x + w * .3, y); g.fill(); };
  const t0 = bx - Math.min(W * .36, m * .62); tree(t0, HH * .8, m * .62, m * .06); tree(t0 + m * .1, HH * .8, m * .4, m * .045);
  return c;
}
function closeSource() { camera.stop(); if (blobUrl) { URL.revokeObjectURL(blobUrl); blobUrl = null; } }
function setDemo() { src = { kind: 'demo', el: demo(), w: 0, h: 0, mirror: false }; layout(true); }
function goLive(s) { src = { w: 0, h: 0, mirror: false, ...s }; hush.pick = false; volume(); layout(true); ui.live(src.kind); ui.setSplit(P.split); }
async function fail(text) { await stopRec(); setSplit(-1); ui.home(text); setDemo(); }
camera.onended = text => { if (src.kind === 'cam' && !document.hidden) fail(text); };

/** Tap on "Zapnúť kameru". The order is binding and nothing may be awaited before the camera call (one tap = one activation). */
function startCamera() {
  unlockMusic();
  const ori = safe('tracker', () => tracker.requestOrientation());
  Promise.resolve(ori).then(s => s === 'denied' && orientationDenied(), () => {});
  return openCamera(() => camera.start());
}
async function openCamera(open) {
  ui.busy(true);
  try {
    const p = open();
    if (blobUrl) { URL.revokeObjectURL(blobUrl); blobUrl = null; }
    const { el, mirror } = await p;
    goLive({ kind: 'cam', el, mirror }); wake();
  } catch (e) { if (!e.superseded) { blobUrl && URL.revokeObjectURL(blobUrl); blobUrl = null; await fail(e.message); } } finally { ui.busy(false); }
}
async function flip() { if (shooting) return; await stopRec(); return openCamera(() => camera.flip()); }
async function openFile(f) {
  if (!f || shooting) return;
  await stopRec(); closeSource();
  const u = URL.createObjectURL(f), v = camera.el;
  try {
    if (f.type.startsWith('video')) { blobUrl = u; v.loop = true; v.src = u; await v.play(); goLive({ kind: 'file', el: v }); }
    else {
      const i = new Image(); i.src = u; await i.decode();
      const k = Math.min(1, 1920 / Math.max(i.naturalWidth, i.naturalHeight)), c = document.createElement('canvas');
      c.width = Math.round(i.naturalWidth * k); c.height = Math.round(i.naturalHeight * k);
      const g = c.getContext('2d'); g.imageSmoothingQuality = 'high'; g.drawImage(i, 0, 0, c.width, c.height); URL.revokeObjectURL(u);
      goLive({ kind: 'file', el: c });
    }
  } catch (e) { console.info('file:', e.name, e.message); closeSource(); await fail('Tento súbor prehliadač nevie otvoriť. Skús fotku JPG alebo video MP4.'); }
}
let oriTold = false;
function orientationDenied() { if (!oriTold) { oriTold = true; ui.toast('Bez prístupu k pohybu telefónu drží obraz na svete menej presne.'); } }
let lock = null;
async function wake() { try { lock = await navigator.wakeLock.request('screen'); } catch (e) { /* not supported or not allowed now */ } }

/* ───────── frame loop (order: CONTRACT section 10) ───────── */
function step(dt) {
  const e = src.el, isVideo = e === camera.el, w = e.videoWidth || e.width, h = e.videoHeight || e.height;
  if (!engine || !w || !h || (isVideo && e.readyState < 2)) return false;
  if (w !== src.w || h !== src.h) { if (frozen()) { src.w = w; src.h = h; dirty = fresh = true; } else layout(true); }
  const cur = safe('seg', masks, null);
  const args = [e, w, h, cv.width, cv.height, src.mirror, dt, cur];
  fi = safe('tracker', () => tracker.update(...args)) || spareTracker.update(...args);
  safe('seg', () => seg.tick(e, fi));
  safe('engine', () => engine.setSeg(safe('seg', masks, null)));
  const ok = safe('engine', () => engine.render(e, fi, dt), false);
  if (!ok) return false;
  if (recPhase === 'recording') safe('rec', () => rec.frame());
  safe('music', () => music.setYaw(fi.ori.yaw));
  // the model download must not compete with the first live picture
  if (!segWanted && src.kind !== 'demo') { segWanted = true; setTimeout(() => safe('seg', () => Promise.resolve(seg.init()).catch(x => report('seg', x))), 400); }
  return true;
}
let last = 0, lostAt = 0;
function loop(t) {
  requestAnimationFrame(loop);
  const ms = t - last; if (document.hidden || ms < 29 || shooting) return; last = t;
  if (step(Math.min(.1, ms / 1000))) { lostAt = 0; safe('quality', () => quality.sample(ms)); }
  else if (engine?.info.lost) contextLost(t);
}
function contextLost(t) {
  if (!lostAt) { lostAt = t; if (recPhase === 'recording') stopRec(); ui.toast('Maľba sa na chvíľu prerušila, hneď bude späť.'); }
  else if (t - lostAt > 8000) { lostAt = t; ui.toast('Maľba sa neobnovila. Skús stránku načítať znova.', 7000); }
}

/* ───────── photo and video ───────── */
function livePhoto() {
  step(.001);
  return new Promise((ok, no) => cv.toBlob(b => {
    if (!b) return no(Error('toBlob'));
    const d = new Date(), z = n => String(n).padStart(2, '0');
    ok(new File([b], `hviezdna-noc-${d.getFullYear()}${z(d.getMonth() + 1)}${z(d.getDate())}-${z(d.getHours())}${z(d.getMinutes())}${z(d.getSeconds())}.jpg`, { type: 'image/jpeg' }));
  }, 'image/jpeg', .93));
}
async function photo() {
  if (frozen() || (!fi && !step(.001))) return;
  shooting = true; ui.shotBusy(true);        // the live picture stands still meanwhile: the still uses the same engine and masks
  try {
    let f = null;
    if (takePhoto) try { f = await takePhoto({ engine, seg, tracker, source: src.el, frameInfo: fi, quality }); } catch (e) { report('photo', e); }
    ui.showResult(f || await livePhoto());
  } catch (e) { report('photo', e); ui.toast('Fotku sa nepodarilo vytvoriť. Skús to znova.'); }
  shooting = false; ui.shotBusy(false); last = performance.now(); unfreeze();
}
let recAudio = false;
async function startRec() {
  if (frozen()) return;
  safe('quality', () => quality.setRecording(true));        // may raise the tier, so before the canvas size is frozen
  recPhase = 'starting'; recAudio = !!(music.enabled && music.output); ui.shotBusy(true);
  try { await rec.start(); recPhase = 'recording'; ui.recording(true); if (document.hidden) stopRec(); }
  catch (e) { console.info('rec:', e); endRec(); ui.toast(e && e.message || 'Tento prehliadač nevie nahrávať video. Fotka funguje.'); }
  ui.shotBusy(false);
}
async function stopRec() {
  if (recPhase !== 'recording') return;
  recPhase = 'stopping'; ui.recording(false); ui.shotBusy(true); ui.toast('Pripravujem video…', 1e5);
  try { const r = await rec.stop(); ui.showResult(r.file, r); }
  catch (e) { console.info('rec:', e); ui.toast('Video sa nepodarilo vytvoriť. Skús to znova.'); }
  ui.shotBusy(false); endRec();
}
function endRec() {
  recPhase = 'idle'; safe('quality', () => quality.setRecording(false));
  if (hush.rec) { safe('music', () => music.setEnabled(false)); hush.rec = false; volume(); }
  unfreeze();
}

/* ───────── events ───────── */
bus.on('toast', d => ui.toast(d.text, d.ms));
bus.on('ori:state', d => { if (d.state === 'denied') orientationDenied(); });
bus.on('seg:status', d => { ui.setSeg(d); if (d.state === 'ready') warm(['models/', 'vendor/']); else if (d.state === 'off') warm(['vendor/mediabunny/']); });
bus.on('music:state', d => ui.setMusic(musicOn && d.state !== 'error'));
bus.on('rec:state', d => {
  if (recPhase !== 'recording') return;
  if (d.seconds != null) ui.clock(d.seconds);
  if (d.seconds >= VIDEO.MAX_SECONDS || d.state === 'finalizing') stopRec();
});
document.addEventListener('visibilitychange', () => {
  if (document.hidden) { stopRec(); safe('music', () => music.pause()); if (src.kind === 'cam') camera.setActive(false); }
  else {
    safe('music', () => music.resume());
    if (src.kind === 'cam') { if (camera.setActive(true)) wake(); else openCamera(() => camera.start()); }
    else if (src.el === camera.el) camera.el.play().catch(() => {});
  }
  last = performance.now();
});
let rz; addEventListener('resize', () => { clearTimeout(rz); rz = setTimeout(() => { if (src.kind === 'demo') setDemo(); else layout(); }, 120); });

/* ───────── offline ───────── */
const canSW = BUILD !== 'dev' && 'serviceWorker' in navigator && self === top && isSecureContext;
if (canSW) navigator.serviceWorker.register('sw.js').then(r => r.update()).catch(() => {});
/** Stores large files for offline use once the app already works (they are usually still in the HTTP cache). */
function warm(prefixes) { if (canSW) navigator.serviceWorker.ready.then(r => r.active.postMessage({ warm: prefixes })).catch(() => {}); }

/* ───────── start-up ───────── */
async function boot() {
  const [mE, mT, mS, mM, mQ, mR, mP, mH] = await Promise.all(['./engine/index.js', './perception/track.js', './perception/seg.js', './audio/music.js',
    './capture/quality.js', './capture/recorder.js', './capture/photo.js', './capture/share.js'].map(load));
  const make = (name, fn, alt) => (fn && safe(name, fn)) || alt();
  try {
    if (mE.createEngine) engine = mE.createEngine(cv, { params: P });
    else if (BUILD === 'dev') engine = standIn.engine();
    else throw Error('engine missing');
  } catch (e) {
    const gl = e.message === 'webgl2'; if (!gl) report('engine', e);
    ui.home(gl ? 'Toto zariadenie nepodporuje WebGL 2, bez ktorého sa maľba nedá vykresliť. Aktualizuj prehliadač.' : 'Maľba sa nespustila. Skús stránku načítať znova.');
    return;
  }
  if (mH.downloadFile) ui.setShare(mH);
  tracker = make('tracker', mT.createTracker && (() => mT.createTracker()), standIn.tracker);
  seg = make('seg', mS.createSeg && (() => mS.createSeg()), standIn.seg);
  music = make('music', mM.createMusic && (() => mM.createMusic({ manifestUrl: asset('audio/manifest.json') })), standIn.music);
  quality = make('quality', mQ.createQuality && (() => mQ.createQuality({ engine, canvas: cv })), standIn.quality);
  rec = make('rec', mR.createRecorder && (() => mR.createRecorder({ canvas: cv, quality, getAudio: () => (music.enabled && music.output ? { context: music.context, node: music.output } : null) })), standIn.rec);
  takePhoto = mP.takePhoto || null;
  if (!rec.supported) ui.noVideo();
  if (!musicOn) safe('music', () => music.setEnabled(false));
  ui.setMusic(musicOn && music.state !== 'error');
  setDemo(); ui.ready(); requestAnimationFrame(loop);

  if (location.hash === '#test') self.__vg = {
    engine, tracker, seg, music, quality, rec, P, version: VERSION, build: BUILD, render: step, file: openFile,
    get info() { return { ...engine.info, tier: quality.tier, kind: src.kind, seg: seg.state, size: [cv.width, cv.height] }; },
    set tier(t) { quality.set(t); }, src: () => src, get fi() { return fi; },
  };
}
boot();
