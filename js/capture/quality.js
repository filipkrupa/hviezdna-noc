// quality.js — picks the quality tier and keeps the frame rate by lowering stroke density before resolution.
import { TIERS, bus, canvasSize } from '../contract.js';
import { IS_IOS } from './share.js';

const KEY = 'vg2.tier', TOP = TIERS.length - 1;
const ALPHA = 0.06, IGNORE_MS = 400;      // exponential average of the frame time, as v1
const SLOW_MS = 40, SLOW_FOR = 1500;
// The app paces frames at 30 fps, so on a 60 Hz screen a perfectly healthy frame measures 33.3 ms, never less.
const FAST_MS = 35, FAST_FOR = 5000;
const SETTLE = 1500, STEP = 0.15, MIN_SHARE = 0.6, REC_FLOOR = 0.5;
const PROVE = 20000, HOLD = 60000, HOLD_MAX = 480000;   // a raise that fails within PROVE blocks further raises for HOLD, then 2x..
const PERSIST = 10000;

function startTier() {
  try { const v = localStorage.getItem(KEY); if (v !== null && /^[0-3]$/.test(v)) return +v; } catch (e) { /* private mode */ }
  return IS_IOS || navigator.hardwareConcurrency >= 6 ? 2 : 1;
}

export function createQuality({ engine, canvas }) {
  let tier = startTier(), density = TIERS[tier].density, avg = 33, now = 0;       // now = sum of the sampled frame times
  let slow = 0, fast = 0, changedAt = -SETTLE, saved = -1;
  let raisedAt = -Infinity, blockedUntil = 0, hold = HOLD;
  let long = 0, manual = false, recording = false, tierBefore = -1;

  function apply() {
    const t = TIERS[tier];
    engine.setQuality({ paintShort: t.paintShort, density, refineShort: recording && tier <= 1 ? Math.min(192, t.refineShort) : t.refineShort });
  }
  function change(newTier, newDensity, reason) {
    const tierChanged = newTier !== tier;
    tier = newTier; density = Math.round(newDensity * 1000) / 1000; changedAt = now; slow = fast = 0;
    apply();
    if (tierChanged || reason === 'manual' || reason === 'probe') bus.emit('quality:tier', { tier, reason });
  }
  function lower() {
    if (now - raisedAt < PROVE) { blockedUntil = now + hold; hold = Math.min(HOLD_MAX, hold * 2); raisedAt = -Infinity; }
    const floor = recording ? REC_FLOOR : MIN_SHARE * TIERS[tier].density;
    if (density > floor + 1e-3) change(tier, Math.max(floor, density - STEP), 'slow');
    else if (!recording && tier > 0) change(tier - 1, TIERS[tier - 1].density, 'slow');
    else slow = 0;
  }
  function raise() {
    if (now < blockedUntil) return;
    const full = TIERS[tier].density;
    if (density < full - 1e-3) change(tier, Math.min(full, density + STEP), 'fast');
    else if (!recording && tier < TOP) change(tier + 1, TIERS[tier + 1].density, 'fast');
    else return;
    raisedAt = now;
  }

  const q = {
    canvas,                                  // photo.js uses it for the live-canvas fallback
    get tier() { return tier; },
    get density() { return density; },
    get info() { return { tier, density, avg, manual, recording }; },
    sample(ms) {
      if (!(ms > 0)) return;
      // one long gap is a hiccup; several in a row mean the device really cannot keep up
      if (ms > IGNORE_MS) { if (++long < 4) return; ms = IGNORE_MS; } else long = 0;
      now += ms; avg += (ms - avg) * ALPHA;
      if (manual || now - changedAt < SETTLE) return;
      slow = avg > SLOW_MS ? slow + ms : 0;
      fast = avg < FAST_MS ? fast + ms : 0;
      if (slow >= SLOW_FOR) lower();
      else if (fast >= FAST_FOR) raise();
      if (!recording && saved !== tier && now - changedAt > PERSIST) {
        saved = tier; try { localStorage.setItem(KEY, tier); } catch (e) { /* private mode */ }
      }
    },
    /** Idempotent; the recorder calls it too. May emit 'quality:tier' (reason 'record') synchronously. */
    setRecording(on) {
      on = !!on; if (on === recording) return;
      recording = on; slow = fast = 0; changedAt = now;
      if (on) {
        if (tier < 1) { tierBefore = tier; change(1, TIERS[1].density, 'record'); }
        else if (density < REC_FLOOR) change(tier, REC_FLOOR, 'record');
        else apply();
      } else if (tierBefore >= 0) { const t = tierBefore; tierBefore = -1; change(t, TIERS[t].density, 'record'); }
      else apply();
    },
    layout(cssW, cssH, dpr) { return canvasSize(cssW, cssH, dpr, tier); },
    set(t) { manual = true; tierBefore = -1; t = Math.max(0, Math.min(TOP, Math.round(+t) || 0)); change(t, TIERS[t].density, 'manual'); },
    auto() { manual = false; avg = 33; raisedAt = -Infinity; blockedUntil = 0; hold = HOLD; slow = fast = 0; changedAt = now - SETTLE; },
  };
  apply();
  queueMicrotask(() => bus.emit('quality:tier', { tier, reason: 'probe' }));   // after the caller has the object
  return q;
}
