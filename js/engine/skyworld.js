// Things that live in the world, not on the screen: stars, the one moon, vortices, crows and the air particles.
// Everything is seeded, so the sky is the same in every session; positions are (azimuth, elevation) on the world cylinder.
import { WORLD, screenOf } from '../contract.js';
export function rng(seed) { return () => { seed = (seed + 0x6D2B79F5) | 0; let t = Math.imul(seed ^ seed >>> 15, 1 | seed); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; }
const DEG = Math.PI / 180, mod = (a, b) => ((a % b) + b) % b;
export const MAX_STARS = 16, MAX_VORT = 4, MAX_ENT = 96, ENT_FLOATS = 12;

export const MOON = { az: .9, el: 38 * DEG, r: .13 };
const R = rng(21);
const angDist = (a, b) => Math.hypot(mod(a.az - b.az + Math.PI, WORLD.CIRC) - Math.PI, a.el - b.el);
export const VORTS = [[.06, 19], [1.75, 30], [2.75, 22], [-2.35, 40], [-1.15, 24]].map(([az, el], i) =>
  ({ az, el: el * DEG, r: [.3, .24, .28, .24, .26][i], s: i % 2 ? -1 : 1 }));
export const STARS = [];
for (let i = 0; STARS.length < 40 && i < 4000; i++) {
  const s = { az: R() * WORLD.CIRC, el: (9 + 64 * Math.pow(R(), 1.5)) * DEG, r: .055 + .07 * R() ** 1.5 };
  if (angDist(s, MOON) > .42 && STARS.every(o => angDist(o, s) > .19) && VORTS.every(o => angDist(o, s) > .17)) STARS.push(s);
}
const CROWS = []; for (let i = 0; i < 9; i++) CROWS.push({ az: (i < 4 ? -.35 + .22 * i : R() * 6.283), el: (12 + 17 * R()) * DEG, a: .05 + .09 * R(), b: .015 + .03 * R(), w: (.05 + .07 * R()) * (i % 3 ? 1 : -1), p: R() * 6.283, s: .015 + .011 * R() });
const AIR = []; for (let i = 0; i < 60; i++) AIR.push({ x: R(), y: R(), inv: .15 + .75 * R(), a: R() * 6.283, v: .6 + .8 * R(), c: R() });

/** Screen position of a world thing, using the copy of the 360 degree cylinder that is nearest to the screen centre. */
export function project(o, view, pan, focal) {
  const p = screenOf([o.az, o.el], view, pan, focal), C = WORLD.CIRC * focal;
  p[0] = mod(p[0] - view[0] / 2 + C / 2, C) - C / 2 + view[0] / 2; return p;
}
/** Star / light and vortex uniforms. Real lights come first; star.z < 0 marks the moon; w = fade. */
export function skyUniforms(fi, night, amount, St, V) {
  const { view, pan, focal } = fi; let n = 0; St.fill(0); V.fill(0);
  for (const l of fi.lights || []) if (n < MAX_STARS && l.k > 0) St.set([l.x, l.y, l.r, l.k * (.45 + .55 * night)], 4 * n++);
  const real = n, vis = [];
  if (night > .02) for (const o of [MOON, ...STARS]) {
    const p = project(o, view, pan, focal), R = o === MOON ? o.r * 1.55 : o.r, m = R * 1.4;
    if (p[0] < -m || p[0] > view[0] + m || p[1] < -m || p[1] > view[1] + m) continue;
    let hid = false; for (let i = 0; i < real; i++) if (Math.hypot(St[i * 4] - p[0], St[i * 4 + 1] - p[1]) < St[i * 4 + 2] + o.r) hid = true;
    if (!hid) vis.push([o === MOON ? 1e9 : -Math.hypot(p[0] - view[0] / 2, p[1] - view[1] / 2), p[0], p[1], o === MOON ? -R : R]);
  }
  vis.sort((a, b) => b[0] - a[0]);
  for (const s of vis) if (n < MAX_STARS) St.set([s[1], s[2], s[3], night * amount], 4 * n++);
  let v = 0; for (const o of VORTS) {
    const p = project(o, view, pan, focal), m = o.r * 1.5;
    if (v < MAX_VORT && p[0] > -m && p[0] < view[0] + m && p[1] > -m && p[1] < view[1] + m) V.set([p[0], p[1], o.r, o.s * (.25 + .75 * night)], 4 * v++);
  }
  for (; v < MAX_VORT; v++) V.set([-9, -9, 1, 0], 4 * v);
  return n;
}
/** Fills the instance buffer: [x, y, angle, half length | r, g, b, alpha | half width, curve, inverse depth, kind]. kind 0 = air, 1 = sky, 2 = glow. */
export function entities(fi, night, move, out) {
  const { view, pan, focal, t } = fi; let n = 0; const put = (...a) => { if (n < MAX_ENT) out.set(a, ENT_FLOATS * n++); };
  const day = Math.max(0, 1 - night * 1.6), tm = t * (move > 0 ? .5 + move : 0);
  if (day > .02) for (const c of CROWS) {
    const h = c.p + tm * c.w, p = project({ az: c.az + c.a * Math.cos(h), el: c.el + c.b * Math.sin(2 * h) }, view, pan, focal);
    if (p[0] < -.1 || p[0] > view[0] + .1 || p[1] < -.1 || p[1] > view[1] + .1) continue;
    const f = .35 + .4 * Math.sin(c.p * 3 + tm * 5), tilt = .25 * Math.sin(c.p * 5), s = c.s;
    for (const d of [1, -1]) { const a = d > 0 ? f + tilt : Math.PI - f + tilt; put(p[0] + Math.cos(a) * s * .8, p[1] + Math.sin(a) * s * .8, a, s, .05, .06, .13, day, s * .2, -d * .34, 1, 1); }
    put(p[0], p[1] - s * .06, tilt - .1, s * .45, .04, .05, .11, day, s * .18, 0, 1, 1);
  }
  const B = [view[0] + .3, view[1] + .3];
  for (const a of AIR) {
    const k = .8 + .5 * a.inv, sw = Math.sin(a.a + tm * a.v * 1.3);
    const x = mod(a.x * B[0] + pan[0] * k + tm * .05 * a.inv * a.v + sw * .02, B[0]) - .15, y = mod(a.y * B[1] + pan[1] * k - (night > .5 ? .2 * Math.sin(tm * .4 + a.a) * .2 : tm * .035 * a.inv * a.v), B[1]) - .15;
    if (night > .5) { const g = .5 + .5 * Math.sin(a.a * 7 + tm * a.v * 2.2), s = (.006 + .012 * a.inv); if (a.c < .7) put(x, y, 0, s, 1, .86, .38, g * g * (night - .5) * 2 * .9, s, 0, a.inv, 2); }
    else if (a.c < .16) { const s = .004 + .009 * a.inv, w = a.c < .07 ? [.96, .78, .76] : a.c < .12 ? [1, .95, .86] : [.98, .86, .5]; put(x, y, a.a + sw * 1.2, s, ...w, (1 - night * 2) * .95, s * .5, .2 * sw, a.inv, 0); }
  }
  return n;
}
