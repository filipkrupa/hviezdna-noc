// Per-frame scene facts: camera motion (image + gyro), orientation, exposure levels, day/night, real lights.
// Port of v1 analyse() plus DeviceOrientation fusion. Runs on the main thread every frame, budget 3 ms on a phone.
import { SEG, WORLD, bus, viewOf, fitOf } from '../contract.js';

const G0 = 48;                       // analysis cells per view unit
const M = 8, LIM = M - 1;            // search window of the shift estimate, cells
const RAD = Math.PI / 180, TAU = 2 * Math.PI;
const ORI_TAU = 0.06;                // s, low-pass of all orientation values
const PULL_TAU = 2;                  // s, pan is pulled to the gyro value this slowly
const STEEP = 0.94;                  // |forward.z| above this: heading and roll are undefined
const MIN_GRAD = 3e-4;               // gradient energy needed to trust the image shift along an axis
// sky luma of full night / full day. The work order says 0.20; canvas downscaling reads dusk about 0.01 darker than an area mean,
// 0.18 keeps the dusk test photo below 0.9.
const DARK = 0.18, BRIGHT = 0.45;
const DIRS = [1, 0, -1, 0, 0, 1, 0, -1, 1, 1, -1, -1, 1, -1, -1, 1];

const clamp = (v, a, b) => v < a ? a : v > b ? b : v;
const smooth = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
const wrap = a => a - TAU * Math.round(a / TAU);

/** Rough height of the sun in degrees from the clock and the time zone alone (no location permission); good to about 8 degrees. */
export function sunHeight(date = new Date()) {
  const y = date.getUTCFullYear(), jan = new Date(y, 0, 1).getTimezoneOffset(), jul = new Date(y, 6, 1).getTimezoneOffset();
  const lat = (jan > jul ? 47 : jan < jul ? -34 : 15) * RAD, lon = -Math.max(jan, jul) / 4;        // summer time tells the hemisphere
  const day = (date - Date.UTC(y, 0, 0)) / 864e5, dec = -23.44 * RAD * Math.cos(TAU * (day + 10) / 365.25);
  const hour = date.getUTCHours() + date.getUTCMinutes() / 60 + lon / 15 - 12;
  return Math.asin(Math.sin(lat) * Math.sin(dec) + Math.cos(lat) * Math.cos(dec) * Math.cos(hour * 15 * RAD)) / RAD;
}
/** Back-camera direction in the world (x east, y north, z up) and world-up in device axes, from the W3C Z-X'-Y'' angles. */
export function orientationVectors(alpha, beta, gamma, out = { f: [0, 0, 0], u: [0, 0, 0] }) {
  const X = beta * RAD, Y = gamma * RAD, Z = alpha * RAD;
  const cX = Math.cos(X), sX = Math.sin(X), cY = Math.cos(Y), sY = Math.sin(Y), cZ = Math.cos(Z), sZ = Math.sin(Z);
  out.f[0] = -(cY * sZ * sX + cZ * sY); out.f[1] = -(sZ * sY - cZ * cY * sX); out.f[2] = -cX * cY;
  out.u[0] = -cX * sY; out.u[1] = sX; out.u[2] = cX * cY;
  return out;
}
/** Device xy -> screen xy for a screen angle (90 = top edge of the device points to the user's left). */
export function toScreen(x, y, angleDeg) {
  const a = angleDeg * RAD, c = Math.cos(a), s = Math.sin(a);
  return [c * x - s * y, s * x + c * y];
}

export function createTracker(opts = {}) {
  const waitMs = opts.oriWaitMs || 1000;
  const tiny = document.createElement('canvas');
  const tx = tiny.getContext('2d', { willReadFrequently: true });

  /* image state */
  let gw = 0, gh = 0, n = 0, G, so, B, prev, seen, stack;
  let first = true, hasPrev = false, vx = 0, vy = 0, lights = [];
  let lev = [0.05, 0.9], night = 0, T = 0, last = null, lastSeg = null, lastSource = null, lastDims = '', lastMirror = false, stillLeft = 0;
  let pan = [0, 0], scaleF = 0, restart = true, sadOk = false, warned = false;
  const calib = [1, 1];                          // focal / default focal, back and front camera
  const shift = { x: 0, y: 0, okX: false, okY: false, same: true };

  /* orientation state */
  let oriState = 'unknown', listening = false, gotEvent = null;
  const raw = { f: [0, 1, 0], u: [0, 1, 0], any: false };
  let oriOn = false, heading = NaN, yawRaw = 0, yaw = 0, pitch = 0, upx = 0, upy = 1, yawRef = 0;
  let dYaw = 0, dPitch = 0, rate = 0, slowYaw = 0, slowPitch = 0, slowRoll = 0, tiltX = 0, tiltY = 0;
  let horY = NaN;
  /* sky mask of the newest SegFrame */
  let segSeen = null, skyShare = 0;
  const skyMask = new Uint8Array(SEG.W * SEG.H);

  /* ───── orientation ───── */
  function setOri(s) { if (s !== oriState) { oriState = s; bus.emit('ori:state', { state: s }); } }
  function onOri(e) {
    if (!Number.isFinite(e.beta) || !Number.isFinite(e.gamma) || e.beta === null || e.gamma === null) return;      // desktop stub event
    orientationVectors(e.alpha || 0, e.beta, e.gamma, raw);
    raw.any = true;
    if (gotEvent) { gotEvent(); gotEvent = null; }
    setOri('granted');                                        // also when the first event comes late
  }
  function listen() { if (!listening) { listening = true; addEventListener('deviceorientation', onOri); } }
  function waitEvent() {
    listen();
    if (raw.any) return Promise.resolve('granted');
    return new Promise(res => {
      const t = setTimeout(() => { gotEvent = null; if (!raw.any) setOri('unavailable'); res(raw.any ? 'granted' : 'unavailable'); }, waitMs);
      const before = gotEvent;
      gotEvent = () => { clearTimeout(t); if (before) before(); res('granted'); };
    });
  }
  function requestOrientation() {
    const D = window.DeviceOrientationEvent;
    if (!D) { setOri('unavailable'); return Promise.resolve('unavailable'); }
    listen();                                                 // harmless before the permission: nothing arrives
    if (typeof D.requestPermission !== 'function') return waitEvent();
    let p;
    try { p = D.requestPermission(); } catch (e) { setOri('denied'); return Promise.resolve('denied'); }          // synchronous: needs the tap
    return Promise.resolve(p).then(r => {
      if (r !== 'denied') return waitEvent();                  // 'granted', or Chromium's 'prompt': the events decide
      setOri('denied'); return 'denied';
    }, () => { setOri('denied'); return 'denied'; });
  }
  function screenUp() {                                       // up vector in screen axes; null while it is undefined
    if (Math.abs(raw.f[2]) > STEEP) return null;
    const so = window.screen && screen.orientation, a = so && typeof so.angle === 'number' ? so.angle : NaN, b = window.orientation;
    const hasB = typeof b === 'number';
    let r = toScreen(raw.u[0], raw.u[1], Number.isFinite(a) ? a : hasB ? b : 0);
    // The two APIs should agree. If a browser gets one wrong, gravity tells: the picture is never shown upside down.
    if (Number.isFinite(a) && hasB && (a - b) % 360 !== 0) { const q = toScreen(raw.u[0], raw.u[1], b); if (q[1] > r[1]) r = q; }
    const l = Math.hypot(r[0], r[1]);
    return l > 1e-6 ? [r[0] / l, r[1] / l] : null;
  }
  function stepOrientation(use, mirror, dt, snap) {
    dYaw = dPitch = 0;
    if (!use) { oriOn = false; heading = NaN; rate = 0; upx = 0; upy = 1; tiltX = tiltY = 0; return; }
    const start = !oriOn || snap;
    const k = start ? 1 : 1 - Math.exp(-dt / ORI_TAU);
    // the selfie camera looks the other way: its elevation is the opposite one, and its picture is mirrored
    const pit = Math.asin(clamp(raw.f[2], -1, 1)) * (mirror ? -1 : 1);
    if (Math.abs(raw.f[2]) > STEEP) heading = NaN;            // hold yaw; continue from the next valid heading without a jump
    else {
      const h = Math.atan2(raw.f[0], raw.f[1]);
      if (!Number.isNaN(heading)) yawRaw += -wrap(h - heading) * (mirror ? -1 : 1);
      heading = h;
    }
    const up = screenUp();
    if (up) { const x = upx + (up[0] - upx) * k, y = upy + (up[1] - upy) * k, l = Math.hypot(x, y); if (l > 1e-3) { upx = x / l; upy = y / l; } else { upx = up[0]; upy = up[1]; } }
    const y1 = yaw + (yawRaw - yaw) * k, p1 = pitch + (pit - pitch) * k;
    if (!start) { dYaw = y1 - yaw; dPitch = p1 - pitch; }
    yaw = y1; pitch = p1;
    rate = dt > 1e-4 ? Math.hypot(dYaw, dPitch) / dt : 0;
    // tilt against the pose about 1 s ago: moves the raking light a little, then settles back
    const roll = Math.atan2(-upx, upy), s = start ? 1 : 1 - Math.exp(-dt);
    slowYaw += (yaw - slowYaw) * s; slowPitch += (pitch - slowPitch) * s; slowRoll += wrap(roll - slowRoll) * s;
    tiltX = clamp(yaw - slowYaw - wrap(roll - slowRoll), -0.5, 0.5); tiltY = clamp(slowPitch - pitch, -0.5, 0.5);
    oriOn = true;
  }

  /* ───── image ───── */
  function alloc(w, h) {
    gw = tiny.width = w; gh = tiny.height = h; n = w * h;
    G = new Float32Array(n); so = new Float32Array(n); B = new Float32Array(n); prev = new Float32Array(n);
    seen = new Uint8Array(n); stack = new Int32Array(n); hasPrev = false;
  }
  function readFrame(source, sw, sh, fit, mirror) {
    const cw = sw * fit[0], ch = sh * fit[1];
    tx.imageSmoothingQuality = 'medium';
    tx.setTransform(mirror ? -1 : 1, 0, 0, 1, mirror ? gw : 0, 0);
    tx.drawImage(source, (sw - cw) / 2, (sh - ch) / 2, cw, ch, 0, 0, gw, gh);
    const d = tx.getImageData(0, 0, gw, gh).data;
    for (let i = 0, p = 0; i < n; i++, p += 4) G[i] = (d[p] * 0.3 + d[p + 1] * 0.59 + d[p + 2] * 0.11) / 255;
    for (let y = 1; y < gh - 1; y++) for (let x = 1; x < gw - 1; x++) {
      const i = y * gw + x;
      B[i] = (G[i] * 4 + (G[i - 1] + G[i + 1] + G[i - gw] + G[i + gw]) * 2 + G[i - gw - 1] + G[i - gw + 1] + G[i + gw - 1] + G[i + gw + 1]) / 16;
    }
  }
  function sad(X, Y) {
    let s = 0, c = 0;
    for (let y = M; y < gh - M; y += 2) for (let i = y * gw + M, e = y * gw + gw - M, o = Y * gw + X; i < e; i++) { const q = B[i] - prev[i - o]; s += q * q; c++; }
    return s / c;
  }
  const sub = (a, c, b) => { const k = a + c - 2 * b; return k > 1e-8 ? clamp((a - c) / (2 * k), -0.5, 0.5) : 0; };
  /** Shift of the picture since the previous frame in cells, y down. (px,py) = expected shift; gyro = it comes from the gyro. */
  function findShift(px, py, gyro) {
    const r = shift; r.x = r.y = 0; r.okX = r.okY = false; r.same = true;
    let ex = 0, ey = 0, c = 0;
    for (let y = M; y < gh - M; y += 2) for (let i = y * gw + M, e = y * gw + gw - M; i < e; i++) {
      const a = B[i + 1] - B[i - 1], b = B[i + gw] - B[i - gw]; ex += a * a; ey += b * b; c++;
    }
    ex /= c; ey /= c;
    const z = sad(0, 0);
    r.same = z < 1e-9;
    let bx = clamp(Math.round(px), -LIM, LIM), by = clamp(Math.round(py), -LIM, LIM), b = sad(bx, by);
    if (z <= b) { bx = by = 0; b = z; }
    for (let it = 0; it < 12; it++) {
      let m = false;
      for (let d = 0; d < 16; d += 2) {
        const X = clamp(bx + DIRS[d], -LIM, LIM), Y = clamp(by + DIRS[d + 1], -LIM, LIM);
        if (X === bx && Y === by) continue;
        const v = sad(X, Y);
        if (v < b - 1e-9) { b = v; bx = X; by = Y; m = true; }
      }
      if (!m) break;
    }
    if (z > 2e-5) {
      r.x = bx + sub(sad(bx - 1, by), sad(bx + 1, by), b);
      r.y = by + sub(sad(bx, by - 1), sad(bx, by + 1), b);
      if (Math.hypot(r.x, r.y) < 0.06) r.x = r.y = 0;
    }
    let ok = b < 0.006 && Math.abs(bx) < LIM && Math.abs(by) < LIM;
    if (gyro) {
      const p = Math.hypot(px, py);
      if (p > LIM - 0.5) ok = false;                                                  // real motion is outside the window
      if (p < 0.3 && Math.hypot(r.x, r.y) > 2.5) ok = false;                         // something big moves, not the phone
    }
    r.okX = ok && ex > MIN_GRAD; r.okY = ok && ey > MIN_GRAD;
    r.grad = ex + ey;
    return r;
  }
  /** Small, round, very bright blobs in dark surroundings (not a white shirt). Adapted from v1. */
  function findLights(viewY, ux, uy, dt) {
    const found = [];
    let mean = 0; for (let i = 0; i < n; i++) mean += G[i]; mean /= n;
    const th = Math.max(0.86, mean + 0.32);
    seen.fill(0);
    for (let i = 0; i < n; i++) if (G[i] > th && !seen[i]) {
      let sp = 0, c = 0, X = 0, Y = 0, x0 = gw, x1 = 0, y0 = gh, y1 = 0;
      stack[sp++] = i; seen[i] = 1;
      while (sp) {
        const j = stack[--sp], x = j % gw, y = (j / gw) | 0;
        c++; X += x; Y += y; if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
        for (let d = 0; d < 8; d += 2) {
          const p = x + DIRS[d], q = y + DIRS[d + 1];
          if (p < 0 || q < 0 || p >= gw || q >= gh) continue;
          const m = q * gw + p; if (!seen[m] && G[m] > th) { seen[m] = 1; stack[sp++] = m; }
        }
      }
      const bw = x1 - x0 + 1, bh = y1 - y0 + 1;
      if (c < 2 || c >= n * 0.012 || c / (bw * bh) <= 0.55 || Math.max(bw, bh) >= 2.2 * Math.min(bw, bh)) continue;
      let ro = 0, rc = 0;
      for (let y = y0 - 3; y <= y1 + 3; y++) for (let x = x0 - 3; x <= x1 + 3; x++)
        if (x >= 0 && y >= 0 && x < gw && y < gh && (x < x0 - 1 || x > x1 + 1 || y < y0 - 1 || y > y1 + 1)) { ro += G[y * gw + x]; rc++; }
      if (rc && ro / rc < 0.42) found.push({ x: (X / c + 0.5) / G0, y: viewY - (Y / c + 0.5) / G0, r: Math.min(0.2, Math.sqrt(c) / G0 * 1.1 + 0.07), c });
    }
    found.sort((a, b) => b.c - a.c);
    for (const l of lights) { l.x += ux; l.y += uy; l.on = 0; }
    for (let i = 0; i < found.length && i < 5; i++) {
      const f = found[i]; let m = null, md = 0.1;
      for (const l of lights) { const q = Math.hypot(l.x - f.x, l.y - f.y); if (q < md && !l.on) { m = l; md = q; } }
      if (m) { m.x += (f.x - m.x) * 0.35; m.y += (f.y - m.y) * 0.35; m.r += (f.r - m.r) * 0.15; m.on = 1; }
      else if (lights.length < 7) lights.push({ x: f.x, y: f.y, r: f.r, k: 0, on: 1 });
    }
    for (const l of lights) l.k = first ? l.on : clamp(l.k + (l.on ? dt * 2.5 : -dt * 2), 0, 1);
    for (let i = lights.length - 1; i >= 0; i--) if (!(lights[i].k > 0 || lights[i].on)) lights.splice(i, 1);
  }
  function readSeg(seg) {
    if (seg === segSeen) return;
    segSeen = seg; skyShare = 0;
    if (!seg) return;
    let c = 0;
    for (let i = 0; i < skyMask.length; i++) { const s = seg.cat[i * 4] + seg.cat[i * 4 + 1] > 127 ? 1 : 0; skyMask[i] = s; c += s; }
    skyShare = c / skyMask.length;
  }
  function skyLuma(view, seg) {                               // mean luma of the sky cells, else of the upper half of the frame
    let s = 0, c = 0;
    if (seg && skyShare > 0.05) {
      const ox = pan[0] - seg.pan[0], oy = pan[1] - seg.pan[1];
      for (let y = 0; y < gh; y++) {
        const r = Math.floor(((y + 0.5) / G0 + oy) / view[1] * SEG.H); if (r < 0 || r >= SEG.H) continue;
        for (let x = 0; x < gw; x++) {
          const q = Math.floor(((x + 0.5) / G0 - ox) / view[0] * SEG.W);
          if (q >= 0 && q < SEG.W && skyMask[r * SEG.W + q]) { s += G[y * gw + x]; c++; }
        }
      }
    }
    if (c < 20) { s = 0; c = (gh >> 1) * gw; for (let i = 0; i < c; i++) s += G[i]; }
    return s / c;
  }
  const isStream = v => !!(v.srcObject || v.mozSrcObject);

  /* ───── per frame ───── */
  function update(source, sw, sh, canvasW, canvasH, mirror, dt, seg = null) {
    mirror = !!mirror;
    dt = clamp(Number.isFinite(dt) ? dt : 0, 0, 0.25);
    const view = viewOf(canvasW || 1, canvasH || 1), fit = sw > 0 && sh > 0 ? fitOf(view, sw, sh) : [1, 1];
    const def = Math.max(view[0] / fit[0], view[1] / fit[1]) / 2 / Math.tan(WORLD.HFOV_LONG_DEG * RAD / 2);
    T += dt;
    const w = Math.round(view[0] * G0), h = Math.round(view[1] * G0);
    if (gw !== w || gh !== h) alloc(w, h);
    const isVideo = source && 'videoWidth' in source;
    const dims = sw + 'x' + sh + mirror;
    if (dims !== lastDims) { lastDims = dims; hasPrev = false; }               // another crop: the previous picture cannot be compared
    let ok = sw > 0 && sh > 0 && !!source && !(isVideo && source.readyState < 2);
    if (ok) {
      try { readFrame(source, sw, sh, fit, mirror); }
      catch (e) { ok = false; if (!warned) { warned = true; console.warn('tracker', e); } }
    }
    const focal0 = scaleF || def;
    const changed = !scaleF || mirror !== lastMirror || (restart && source !== lastSource);
    if (ok) { lastSource = source; }

    /* gravity only describes a live camera: a photo or a video file must not slide when the phone turns */
    let shiftReady = false;
    const gyroPossible = raw.any && !!source;
    let live = gyroPossible && (isVideo ? isStream(source) : false);
    if (gyroPossible && !isVideo && ok) {                     // canvas source: live if it changes, or if it is featureless
      let lo = 1, hi = 0; for (let i = 0; i < n; i += 3) { if (G[i] < lo) lo = G[i]; if (G[i] > hi) hi = G[i]; }
      if (hasPrev) { findShift(vx, vy, false); shiftReady = true; if (!shift.same) stillLeft = 10; else if (stillLeft > 0) stillLeft--; }
      live = hi - lo < 0.06 || stillLeft > 0;
    }
    const wasOn = oriOn;
    stepOrientation(live, mirror, dt, mirror !== lastMirror);
    if (!live) horY = wasOn ? NaN : horY;
    lastMirror = mirror;

    /* focal, kept consistent with the pan when the layout changes */
    let focal = def * (live ? calib[+mirror] : 1);
    if (changed) { pan[0] = 0; pan[1] = live ? -focal * pitch : 0; yawRef = yaw; lights.length = 0; }
    else if (Math.abs(focal / focal0 - 1) > 1e-9) { pan[0] *= focal / focal0; pan[1] *= focal / focal0; }
    if (live && !wasOn) yawRef = yaw - pan[0] / focal;        // gyro joins a running scene: no jump sideways
    scaleF = focal;
    const before0 = pan[0], before1 = pan[1];

    /* shift: image first, gyro where the picture says nothing */
    let ux = 0, uy = 0;                                       // view units, y up
    if (ok && hasPrev && !first) {
      // world motion in screen axes; with the phone upright this is focal * [dYaw, -dPitch]
      const gx = focal * (dYaw * upy - dPitch * upx), gy = focal * (-dYaw * upx - dPitch * upy);
      if (live) {
        const cp = Math.cos(pitch), sx = focal * (dYaw * cp * upy - dPitch * upx), sy = focal * (-dYaw * cp * upx - dPitch * upy);
        const s = findShift(sx * G0, -sy * G0, true);
        ux = s.okX ? s.x / G0 : gx; uy = s.okY ? -s.y / G0 : gy;
        sadOk = s.okX && s.okY;
        if (s.okX && Math.abs(dYaw) > 0.01 && Math.abs(pitch) < 0.35 && upy > 0.95) {
          const f = ux / dYaw / def;
          if (f > 0.5 && f < 2) { calib[+mirror] = clamp(calib[+mirror] + (f - calib[+mirror]) * 0.05, 0.6, 1.6); }
        }
      } else {
        const s = shiftReady ? shift : findShift(vx, vy, false);
        ux = s.x / G0; uy = -s.y / G0; sadOk = s.okX && s.okY;
      }
      vx = ux * G0; vy = -uy * G0;
    } else if (live && !ok) { ux = focal * dYaw; uy = -focal * dPitch; sadOk = false; }
    pan[0] += ux; pan[1] += uy;
    if (live) {
      const k = Math.min(1, dt / PULL_TAU) * clamp((upy - 0.7) / 0.2, 0, 1);          // a phone held sideways under rotation lock: no pull
      pan[0] += (focal * (yaw - yawRef) - pan[0]) * k; pan[1] += (-focal * pitch - pan[1]) * k;
    }

    if (ok) {
      so.set(G); so.sort();
      const lo = Math.min(so[n * 0.03 | 0], 0.35), hi = Math.max(so[n * 0.97 | 0], lo + 0.3), e = first ? 1 : Math.min(1, dt * 2.5);
      lev = [lev[0] + (lo - lev[0]) * e, lev[1] + (hi - lev[1]) * e];
      findLights(view[1], ux, uy, dt);
      readSeg(seg);
      let nn = 1 - smooth(DARK, BRIGHT, skyLuma(view, seg));
      // street lamps in haze make a night sky as bright as dusk: under an open sky the clock has the last word (live camera only)
      if (source && source.srcObject && seg && skyShare > 0.06) {
        const h = sunHeight(); nn = Math.max(nn, 1 - smooth(-10, -4, h)); if (h > 4) nn = Math.min(nn, 0.4);
      }
      night = first ? nn : night + (nn - night) * Math.min(1, dt);
      const t = prev; prev = B; B = t; hasPrev = true; first = false; restart = false;
    }

    let horizonY;
    if (live) { horizonY = horY = view[1] / 2 - focal * pitch; }
    else {                                                    // from the masks; the line moves with the picture, new masks nudge it
      const tgt = seg && seg.geom ? (1 - seg.geom[3] / 255) * view[1] + (changed ? 0 : pan[1] - seg.pan[1]) : 0.45 * view[1];
      horY = Number.isNaN(horY) || changed || (seg && !lastSeg) ? tgt : horY + uy + (tgt - horY - uy) * Math.min(1, dt * 3);
      horizonY = horY;
    }

    const lx = -0.5 + 0.6 * tiltX, ly = 0.62 + 0.6 * tiltY, ll = Math.hypot(lx, ly, 0.75);
    const fi = {                                              // a fresh object: still renders keep using an older one
      view, fit, mirror, pan: [pan[0], pan[1]], dpan: changed ? [0, 0] : [pan[0] - before0, pan[1] - before1], focal, lev, night,
      lights: lights.map(l => ({ x: l.x, y: l.y, r: l.r, k: l.k })),
      ori: { has: live, yaw: live ? yaw : 0, pitch: live ? pitch : 0, roll: live ? Math.atan2(-upx, upy) : 0 },
      horizonY, up: [upx, upy], light: [lx / ll, ly / ll, 0.75 / ll], t: T,
    };
    last = fi; lastSeg = seg;
    return fi;
  }
  function reset() { first = true; hasPrev = false; restart = true; vx = vy = 0; lights.length = 0; horY = NaN; }

  return {
    requestOrientation, update, reset,
    get info() { return { oriState, focal: last ? last.focal : 0, gyroRate: rate, sadOk }; },
    /** not part of the contract: for tests and hot reload */
    dispose() { if (listening) removeEventListener('deviceorientation', onOri); listening = false; tiny.width = tiny.height = 0; n = 0; gw = gh = 0; },
  };
}
