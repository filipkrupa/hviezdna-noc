// music.js  —  generative ambient music "after Vivaldi" (A3).  CONTRACT.md section 7.
// Pre-rendered four-bar passages are layered on a bar grid by harmonic rules; two free-running drone beds lie underneath.
// Runtime cost: a 100 ms timer and at most nine buffer sources.  Every sound passes through `music.output`.
import { asset, bus } from '../contract.js';

const dB = (x) => Math.pow(10, x / 20);
const ROLE_DB = { str: 0, plk: -3, solo: -2, bed: -14 };
const SPREAD_DB = 2;                 // random +- per stem instance
// Gain moves shared with tools/music/mixdown.py (exported to it as data): beds under a cell with strings, under a
// cell without them (0 dB) and in a rest (time
// constants in seconds, lead = how long before the bar line they start), and the fade that lets strings enter from nothing after a rest.
export const MIX = Object.freeze({ duckDb: -6, duckTau: 0.9, duckLead: 1.5, swellDb: 5, swellTau: 1.0, swellLead: 1.2, strFade: 1.8 });
const SOLO_AZ = 0.9;                 // the moon (same azimuth as in the painted sky)
const WINDOW = 6;                    // cells within which nothing may return
const MAX_VOICES = 5;                // non-bed voices that may overlap, reverb tails included
const TRIM = 1 / 1.209;              // undoes the automatic make-up gain of the DynamicsCompressor (threshold -3, ratio 12, knee 0)
const MEM_LIMIT = 60 * 1048576;      // decoded audio; the hard limit is 64 MB
const YAW_EPS = 0.003;

/* ───────── composition rules (pure) ───────── */

// One decision per call.  The scheduler and plan() both use this object, so tests see exactly what the listener hears.
// Drawing probabilities.  Slightly below the targets (str 85 %, plk 55 %, solo 40 %) because the redraws below favour rich layerings.
const PLK = 0.45, STR = 0.73, SOLO = 0.34;

function createPlanner(rng, manifest) {
  const { cells, stems, restAfter } = manifest;
  const bar = manifest.barSeconds;
  const byCell = {};
  for (const s of stems) if (s.role !== 'bed') ((byCell[s.cell] ||= {})[s.role] ||= []).push(s);
  const past = [];                   // [{cell, key, solo}] newest last
  const lastKey = new Map();         // layering -> index of the cell that had it last
  const visits = {};
  const stemAge = new Map(), pairs = new Map();   // stem -> last cell index; 'stem>stem' across a cell boundary -> last index
  let prev = null, startBar = 0, count = 0;

  const pick = (list, weight) => {
    const w = list.map(weight), sum = w.reduce((a, b) => a + b, 0);
    let x = rng() * sum;
    for (let i = 0; i < list.length; i++) { x -= w[i]; if (x < 0) return list[i]; }
    return list[list.length - 1];
  };
  // passages that have not been heard for a while are more likely
  const fresh = (c) => (count + 2 - (visits[c] ?? count - 12)) * (prev && prev.cell === 'S1' && c === 'S2' ? 1.8 : 1)
    * (past.length > 1 && past[past.length - 2].cell === c ? 0.3 : 1);      // A B A is allowed but rare

  // what the ear recognises: the melody together with its strings, whatever is plucked on top (all layers if nobody sings)
  const core = (set) => 'core:' + set.filter((s) => s.role !== 'plk' || !set.some((x) => x.role === 'solo')).map((s) => s.id).join('+');
  // within a fresh layering, prefer voices that have rested, and above all do not repeat a join of two passages
  const since = (m, k) => Math.min(30, count - (m.get(k) ?? -30));
  const unheard = (s) => since(stemAge, s.id) * (prev && prev.stems.some((p) => since(pairs, p.id + '>' + s.id) < 30) ? 0.1 : 1);

  function next() {
    const ids = Object.keys(cells);
    const cell = prev ? pick(cells[prev.cell].next.filter((c) => c !== prev.cell), fresh) : pick(ids.filter((c) => c !== 'F2' && c !== 'S2'), () => 1);
    const roles = byCell[cell] || {};
    const recent = past.slice(-(WINDOW - 1));
    const barsApart = prev ? prev.restBars * bar : Infinity;
    const tail = Math.max(0, ...stems.filter((s) => s.role !== 'bed').map((s) => s.seconds)) - 4 * bar;
    const room = prev && barsApart < tail ? MAX_VOICES - prev.stems.length : MAX_VOICES;
    let chosen = null;
    for (let tries = 0; tries < 40 && !chosen; tries++) {
      // 1. which layers sound
      const plk = roles.plk && rng() < PLK;
      const str = roles.str && (!plk || rng() < STR);                      // 85 % overall, never without a plk
      const sang = prev && prev.solo && prev.restBars === 0;               // a singing line likes to go on for a second phrase
      const solo = roles.solo && rng() < SOLO * (sang ? 1.35 : 0.88);      // = 0.40 on average
      if (!plk && !str || plk + str + solo > room) continue;
      // 2. which of their variants: the hard rules, then the longer unheard the likelier
      let sets = [[]];
      for (const r of [str && 'str', plk && 'plk', solo && 'solo']) if (r) sets = sets.flatMap((set) => roles[r].map((s) => [...set, s]));
      const opts = sets.map((set) => ({ set, key: cell + ':' + set.map((s) => s.id).sort().join('+') }))
        .filter((o) => !recent.some((p) => p.key === o.key || (p.solo && o.set.some((s) => s.id === p.solo))));
      const age = (o) => Math.min(60, count - Math.max(lastKey.get(o.key) ?? -60, lastKey.get(core(o.set)) ?? -60));
      // a layering returns only after about ten minutes; if this cell has none left in these layers, draw the layers again
      const rested = opts.filter((o) => age(o) >= 45);
      if (rested.length) chosen = pick(rested, (o) => o.set.reduce((w, s) => w * unheard(s), 1));
      else if (opts.length && tries >= 12) chosen = pick(opts, (o) => Math.pow(age(o), 3));
    }
    if (!chosen) {                   // practically unreachable: take the first layering that breaks no hard rule
      const opts = [...(roles.str || []).map((s) => [s]), ...(roles.plk || []).map((s) => [s])]
        .map((set) => ({ set, key: cell + ':' + set.map((s) => s.id).join('+') }));
      chosen = opts.find((o) => !recent.some((p) => p.key === o.key)) || opts[0];
    }
    const out = chosen.set.map((s) => ({
      id: s.id,
      gain: dB(ROLE_DB[s.role] + (s.gainDb || 0) + (rng() * 2 - 1) * SPREAD_DB),
      az: s.role === 'solo' ? SOLO_AZ : s.role === 'plk' ? (rng() * 2 - 1) * Math.PI : null,   // null = not placed in the world
    }));
    const restBars = restAfter.includes(cell) && rng() < 0.45 ? 1 + Math.floor(rng() * 3) : 0;
    const solo = chosen.set.find((s) => s.role === 'solo');
    const item = { cell, startBar, stems: out, restBars };
    const before = prev;
    prev = { ...item, solo: solo && solo.id };
    past.push({ cell, key: chosen.key, solo: solo && solo.id });
    if (past.length > WINDOW) past.shift();
    for (const s of chosen.set) { stemAge.set(s.id, count); if (before) for (const p of before.stems) pairs.set(p.id + '>' + s.id, count); }
    lastKey.set(chosen.key, count); lastKey.set(core(chosen.set), count);
    visits[cell] = ++count;
    startBar += 4 + restBars;
    return item;
  }
  return { next };
}

export function plan(rng, manifest, nCells) {
  const p = createPlanner(rng, manifest);
  return Array.from({ length: nCells }, () => p.next());
}

// Two slots of drones, each with its own slow gain walk (40 to 90 s per cycle).  At a low point a slot may hand over to the
// bed that is not playing.  Yields segments in time order per slot: {slot, id, t0, t1, g0, g1, offset, first, last}.
function createBedWalk(rng, manifest) {
  const beds = manifest.stems.filter((s) => s.role === 'bed');
  const order = beds.map((b) => b.id);
  for (let i = order.length - 1; i > 0; i--) { const j = Math.floor(rng() * (i + 1)); [order[i], order[j]] = [order[j], order[i]]; }
  const slots = order.slice(0, 2).map((id, i) => ({ id, t: 0, up: i === 0, g: i === 0 ? 0.7 : 0.35, fresh: true, offset: rng() }));
  const spare = order.slice(2);
  return {
    slots: slots.length,
    next(i) {
      const s = slots[i], half = 20 + rng() * 25;
      let swap = false, g;
      if (s.up) g = dB(-rng() * 2.5);
      else { swap = spare.length > 0 && rng() < 0.5; g = swap ? 0 : dB(-4 - rng() * 5); }
      const gain = dB(ROLE_DB.bed);
      const seg = { slot: i, id: s.id, t0: s.t, t1: s.t + half, g0: s.g * gain, g1: g * gain, offset: s.offset, first: s.fresh, last: swap };
      s.t += half; s.g = g; s.up = !s.up; s.fresh = false;
      if (swap) { spare.push(s.id); s.id = spare.shift(); s.fresh = true; s.offset = rng(); }
      return seg;
    },
  };
}
export function planBeds(rng, manifest, seconds) {
  const w = createBedWalk(rng, manifest), out = [];
  for (let i = 0; i < w.slots; i++) { let s; do { s = w.next(i); out.push(s); } while (s.t1 < seconds); }
  return out;
}

// World placement.  `az` is an azimuth in the painted sky (contract.js: positive = right of the start direction) and yaw + means
// the camera turns LEFT, which moves the world to the right on screen; so the angle in front of the listener is az + yaw.
export function placement(az, yaw) {
  const a = az + yaw;
  return { pan: 0.7 * Math.sin(a), gain: 0.75 + 0.25 * Math.cos(a) };
}

/* ───────── player ───────── */

// Test hooks (not part of the contract): rng, planner (object with next()), clock(ctx) -> seconds (default ctx.currentTime).
export function createMusic({ manifestUrl = asset('audio/manifest.json'), rng = Math.random, planner = null, clock = null } = {}) {
  let ctx = null, state = 'locked', enabled = true, volume = 1, yaw = 0, paused = false;
  let manifest = null, loading = null, stemById = null;
  let voicesBus, bedBus, master, comp, output;
  let pl = null, walk = null, timer = 0, suspendTimer = 0;
  let current = null, upcoming = null, anchor = 0, started = false, ducked = null;
  const voices = new Set();          // {id, src, gain, pan, az, base, end, entry}
  const beds = [];                   // per slot {seg, voice, nextSeg}
  const buffers = new Map();         // id -> {buf, bytes, state:'fetch'|'wait'|'decode'|'ready'|'failed', data, refs}
  let decodedBytes = 0, reserved = 0, okCount = 0, failCount = 0, generation = 0;

  const now = () => (clock ? clock(ctx) : ctx.currentTime);
  const at = (t) => (clock ? ctx.currentTime + Math.max(0, t - now()) : t);

  function setState(s) { if (s !== state) { state = s; bus.emit('music:state', { state: s }); } }
  function sessionType(type) { try { if (typeof navigator !== 'undefined' && navigator.audioSession) navigator.audioSession.type = type; } catch { /* optional API */ } }
  const quiet = (p) => { if (p && p.catch) p.catch(() => {}); };
  function wake() { if (ctx && ctx.state !== 'running' && ctx.state !== 'closed') quiet(ctx.resume()); }

  function ramp(param, v, secs) {
    const t = ctx.currentTime;
    if (param.cancelAndHoldAtTime) param.cancelAndHoldAtTime(t); else { const x = param.value; param.cancelScheduledValues(t); param.setValueAtTime(x, t); }
    param.linearRampToValueAtTime(v, t + secs);
  }
  const level = () => (enabled && !paused ? volume : 0);

  function build() {
    const AC = globalThis.AudioContext || globalThis.webkitAudioContext;
    ctx = new AC({ latencyHint: 'playback' });
    voicesBus = ctx.createGain();
    bedBus = ctx.createGain(); bedBus.connect(voicesBus);
    master = ctx.createGain(); master.gain.value = 0;
    comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -3; comp.ratio.value = 12; comp.knee.value = 0; comp.attack.value = 0.003; comp.release.value = 0.25;
    output = ctx.createGain(); output.gain.value = TRIM;
    voicesBus.connect(master); master.connect(comp); comp.connect(output); output.connect(ctx.destination);
  }

  /* loading: compressed files are fetched early, decoded only when the memory budget allows it */
  function estimate(s) { return Math.ceil((s.seconds + 0.1) * ctx.sampleRate) * s.channels * 4; }
  function want(id) {
    let b = buffers.get(id);
    if (b) { b.refs++; return b; }
    const s = stemById.get(id);
    b = { id, refs: 1, state: 'fetch', buf: null, bytes: 0, need: estimate(s), data: null };
    buffers.set(id, b);
    const url = new URL(s.file, new URL(manifestUrl, globalThis.location ? location.href : undefined)).href;
    fetch(url).then((r) => { if (!r.ok) throw new Error(r.status); return r.arrayBuffer(); })
      .then((d) => { if (buffers.get(id) === b) { b.data = d; b.state = 'wait'; pump(); } })
      .catch(() => fail(b));
    return b;
  }
  function fail(b) {
    b.state = 'failed'; b.data = null; failCount++;
    if (!okCount && failCount >= 3 && [...buffers.values()].every((x) => x.state === 'failed')) stopAll('error');
  }
  function pump() {
    for (const b of buffers.values()) {
      if (b.state !== 'wait' || decodedBytes + reserved + b.need > MEM_LIMIT) continue;
      b.state = 'decode'; reserved += b.need;
      const data = b.data; b.data = null;                                  // decodeAudioData detaches it: never reused
      const done = (buf) => {
        if (b.state !== 'decode') return;
        reserved -= b.need;
        if (buffers.get(b.id) !== b) return;                               // released meanwhile
        b.buf = buf; b.bytes = buf.length * buf.numberOfChannels * 4; b.state = 'ready'; decodedBytes += b.bytes; okCount++;
        tick();
      };
      const bad = () => { if (b.state === 'decode') { reserved -= b.need; fail(b); } };
      try { const p = ctx.decodeAudioData(data, done, bad); if (p && p.then) p.then(done, bad); } catch { bad(); }   // callback form for old WebKit
    }
  }
  function release(b) {
    if (!b || --b.refs > 0) return;
    buffers.delete(b.id);
    decodedBytes -= b.bytes; b.bytes = 0; b.buf = null; b.data = null;
  }

  /* voices */
  function play(entry, stem, when, { gain, az, end, loop = null, offset = 0, fade = 0 }) {
    const src = ctx.createBufferSource(); src.buffer = entry.buf;
    const g = ctx.createGain();
    const v = { id: stem.id, src, g, pan: null, az, base: gain, end, entry, role: stem.role };
    entry.refs++;
    let node = g;
    if (az !== null && az !== undefined && ctx.createStereoPanner) {
      const p = placement(az, yaw);
      v.pan = ctx.createStereoPanner(); v.pan.pan.value = p.pan;
      g.gain.value = gain * p.gain;
      g.connect(v.pan); node = v.pan;
    } else if (fade) { const c = at(when); g.gain.setValueAtTime(0, ctx.currentTime); g.gain.setValueAtTime(0, c); g.gain.linearRampToValueAtTime(gain, c + fade); }
    else g.gain.value = gain;
    node.connect(stem.role === 'bed' ? bedBus : voicesBus);
    v.out = node;
    src.connect(g);
    if (loop) { src.loop = true; src.loopStart = loop[0]; src.loopEnd = loop[0] + loop[1]; src.start(at(when), loop[0] + offset * loop[1]); }
    else src.start(at(when));
    voices.add(v);
    return v;
  }
  function drop(v) {
    if (!voices.delete(v)) return;
    try { v.src.stop(); } catch { /* already over */ }
    v.src.disconnect(); v.g.disconnect(); if (v.pan) v.pan.disconnect();
    v.src.buffer = null;
    release(v.entry);
  }

  function openItem(item, start) {
    return { ...item, start, end: start + 4 * manifest.barSeconds, entries: item.stems.map((s) => ({ ...s, b: want(s.id), done: false })) };
  }
  function closeItem(c) { for (const s of c.entries) if (s.b) { release(s.b); s.b = null; } }
  function serveItem(c, t) {
    for (const s of c.entries) {
      if (s.done || !s.b) continue;
      if (s.b.state === 'ready' && t <= c.start - 0.05) {
        const stem = stemById.get(s.id);
        s.voice = play(s.b, stem, c.start, { gain: s.gain, az: s.az, end: c.start + stem.seconds, fade: c.afterRest && stem.role === 'str' ? MIX.strFade : 0 });
        s.done = true;
      } else if (t > c.start - 0.2 || s.b.state === 'failed') s.done = true;   // too late: the grid never waits
      if (s.done) { release(s.b); s.b = null; }
    }
  }

  function serveBeds(t) {
    for (let i = 0; i < walk.slots; i++) {
      const slot = beds[i] ||= { seg: null, voice: null, b: null };
      if (!slot.seg) { slot.seg = walk.next(i); slot.b = want(slot.seg.id); slot.at = null; }
      const seg = slot.seg;
      if (slot.at === null) {
        if (slot.b && slot.b.state === 'failed') { if (!slot.retry) slot.retry = t + 20; else if (t > slot.retry) { release(slot.b); slot.b = null; slot.seg = null; slot.retry = 0; } continue; }
        if (!slot.voice && slot.b.state !== 'ready') continue;
        const stem = stemById.get(seg.id);
        if (!slot.voice) {
          slot.voice = play(slot.b, stem, t, { gain: 0.0001, az: null, end: Infinity, loop: [stem.loopStart || 0, stem.loopSeconds || stem.seconds], offset: seg.offset });
          slot.level = 0.0001;
        }
        if (slot.b) { release(slot.b); slot.b = null; }
        slot.at = t;
        slot.dur = Math.max(4, seg.t1 - seg.t0);
        const p = slot.voice.g.gain, c = at(t);
        p.cancelScheduledValues(c);
        p.setValueAtTime(slot.level, c);
        if (seg.first) p.linearRampToValueAtTime(Math.max(0.0001, seg.g0), c + 3);
        p.linearRampToValueAtTime(Math.max(0.0001, seg.g1), c + slot.dur);
        slot.level = Math.max(0.0001, seg.g1);
      } else if (t >= slot.at + slot.dur) {
        if (seg.last) { drop(slot.voice); slot.voice = null; }
        slot.seg = walk.next(i); slot.at = null;
        if (!slot.voice) slot.b = want(slot.seg.id);
      }
    }
  }

  function duck(c, t) {
    const db = !c ? MIX.swellDb : c.stems.some((s) => stemById.get(s.id).role === 'str') ? MIX.duckDb : 0;
    if (ducked === db) return;
    ducked = db;
    bedBus.gain.setTargetAtTime(dB(db), at(t), c ? MIX.duckTau : MIX.swellTau);
  }

  // the only place where time moves
  function tick() {
    if (!manifest || !walk || state === 'error' || state === 'locked' || !ctx) return;
    const t = now(), bar = manifest.barSeconds;
    for (const v of [...voices]) if (t > v.end + 0.1) drop(v);
    pump();
    serveBeds(t);
    if (!started) {
      // the first cell enters one bar after its stems are ready (or after 12 s without some of them)
      if (!upcoming) { upcoming = openItem(pl.next(), Infinity); upcoming.afterRest = true; anchor = t; }
      const es = upcoming.entries;
      const ready = es.every((s) => s.b.state === 'ready' || s.b.state === 'failed');
      if ((ready && es.some((s) => s.b.state === 'ready')) || t - anchor > 12) {
        started = true;
        upcoming.start = t + Math.max(1, bar * 0.6); upcoming.end = upcoming.start + 4 * bar;
        anchor = upcoming.start - upcoming.startBar * bar;
      }
    }
    if (started) {
      if (upcoming) {
        if (t > upcoming.start - 0.02 && upcoming.entries.some((s) => !s.done) && upcoming.entries.every((s) => !s.voice)) {
          // the clock jumped (phone call, background tab): move the grid, do not drop the music
          const shift = Math.max(0.3, Math.ceil((t + 0.3 - upcoming.start) / bar) * bar);
          if (upcoming.entries.some((s) => s.b && s.b.state === 'ready')) { upcoming.start += shift; upcoming.end += shift; anchor += shift; }
        }
        if (t >= upcoming.start - 1.05 * bar) serveItem(upcoming, t);
        if (t >= upcoming.start) { current = upcoming; upcoming = null; }
      }
      if (current && !upcoming) {
        const item = pl.next();
        let start = current.end + current.restBars * bar;
        if (start < t + 0.5) { const s = Math.ceil((t + 0.5 - start) / bar) * bar; start += s; anchor += s; }
        upcoming = openItem(item, start); upcoming.afterRest = current.restBars > 0;
      }
      duck(upcoming && t > upcoming.start - MIX.duckLead ? upcoming : current && t < current.end - (current.restBars ? MIX.swellLead : 0) ? current : null, t);
    }
    if (voices.size && state === 'loading') setState(enabled ? 'playing' : 'muted');
  }

  function stopAll(newState) {
    clearInterval(timer); timer = 0;
    for (const v of [...voices]) drop(v);
    if (current) closeItem(current);
    if (upcoming) closeItem(upcoming);
    for (const s of beds) if (s.b) release(s.b);
    beds.length = 0; buffers.clear(); decodedBytes = 0;
    current = upcoming = null; started = false; ducked = null; pl = null; walk = null;
    setState(newState);
  }

  function load() {
    if (loading || timer) return;
    const gen = ++generation;
    okCount = failCount = 0;
    setState('loading');
    loading = (manifest ? Promise.resolve(manifest) : fetch(manifestUrl).then((r) => { if (!r.ok) throw new Error('manifest ' + r.status); return r.json(); }))
      .then((m) => {
        if (gen !== generation) return;
        if (!m || !Array.isArray(m.stems) || !m.cells) throw new Error('bad manifest');
        manifest = m;
        stemById = new Map(m.stems.map((s) => [s.id, s]));
        pl = planner || createPlanner(rng, m);
        walk = createBedWalk(rng, m);
        timer = setInterval(safeTick, 100);
        tick();
      })
      .catch(() => stopAll('error'))
      .finally(() => { loading = null; });
  }
  function safeTick() { try { tick(); } catch (e) { console.warn('music', e); } }

  function fadeTo(secs) { if (ctx) ramp(master.gain, level(), secs); }
  function suspendSoon(ms) {
    clearTimeout(suspendTimer);
    suspendTimer = setTimeout(() => { if (ctx && (!enabled || paused) && ctx.state === 'running') quiet(ctx.suspend()); }, ms);
  }

  return {
    unlock() {
      try {
        if (!ctx) {
          build();
          ctx.onstatechange = () => { if (ctx.state === 'running') safeTick(); };
        }
        if (!enabled) { if (state === 'locked') setState('muted'); suspendSoon(100); return; }
        sessionType('playback');
        if (!paused) wake();
        if (!timer && !loading) { load(); fadeTo(3); }
      } catch { setState('error'); }
    },
    setEnabled(on) {
      on = !!on;
      if (on === enabled) return;
      enabled = on;
      if (!ctx) return;
      clearTimeout(suspendTimer);
      if (on) {
        sessionType('playback');
        if (!paused) wake();
        fadeTo(1.5);
        if (timer) setState(voices.size ? 'playing' : 'loading'); else load();
      } else {
        fadeTo(1.5);
        if (state !== 'error') setState('muted');
        sessionType('auto');
        suspendSoon(5200);
      }
    },
    get enabled() { return enabled; },
    setVolume(v) { volume = Math.min(1, Math.max(0, +v || 0)); fadeTo(0.15); },
    setYaw(rad) {
      if (!(Math.abs(rad - yaw) > YAW_EPS)) return;
      yaw = rad;
      if (!ctx) return;
      const t = ctx.currentTime;
      for (const v of voices) if (v.pan) {
        const p = placement(v.az, yaw);
        v.pan.pan.setTargetAtTime(p.pan, t, 0.08);
        v.g.gain.setTargetAtTime(v.base * p.gain, t, 0.08);
      }
    },
    pause() { if (paused) return; paused = true; if (ctx) { fadeTo(0.3); suspendSoon(350); } },
    resume() {
      paused = false; if (!ctx) return;
      clearTimeout(suspendTimer);
      if (enabled) { wake(); fadeTo(0.3); }
    },
    get state() { return state; },
    get context() { return ctx; },
    get output() { return output || null; },
    get sampleRate() { return ctx ? ctx.sampleRate : 0; },
    get debug() {
      const t = ctx ? now() : 0;
      return { now: t, bar: manifest && started ? (t - anchor) / manifest.barSeconds : 0, cell: current ? current.cell : null,
        voices: [...voices].map((v) => ({ id: v.id, gain: v.g.gain.value, pan: v.pan ? v.pan.pan.value : 0 })), decodedBytes };
    },
  };
}
