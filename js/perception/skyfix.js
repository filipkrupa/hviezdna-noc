// Phones blow out a bright overcast sky to flat white, and the model then calls parts of it wall or ceiling.
// Grow the sky from cells the model is sure about into neighbours that look exactly like it: same colour, no texture, bright.
import { SEG, CAT } from '../contract.js';
import { labelsOf } from './geom.js';

const W = SEG.W, H = SEG.H, N = W * H, lab = new Uint8Array(N), stack = new Int32Array(N);
const CAN = new Uint8Array(13); for (const k of [CAT.BUILDING, CAT.WINDOW, CAT.DOOR, CAT.WATER, CAT.OTHER]) CAN[k] = 1;

/** Mean colour and luma range of every mask cell, from the model input (side x side RGBA). Returns Uint8Array N*4: r,g,b,range. */
export function cellStats(px, side) {
  const out = new Uint8Array(N * 4), c = side / W, st = c / 4;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    let r = 0, g = 0, b = 0, lo = 255, hi = 0;
    for (let j = 0; j < 4; j++) for (let i = 0; i < 4; i++) {
      const o = (((y * c + j * st) | 0) * side + ((x * c + i * st) | 0)) * 4, R = px[o], G = px[o + 1], B = px[o + 2], l = (R * 77 + G * 151 + B * 28) >> 8;
      r += R; g += G; b += B; if (l < lo) lo = l; if (l > hi) hi = l;
    }
    const k = (y * W + x) * 4; out[k] = r >> 4; out[k + 1] = g >> 4; out[k + 2] = b >> 4; out[k + 3] = hi - lo;
  }
  return out;
}

/** Edits cat in place; returns the number of repaired cells. */
export function skyFix(cat, st) {
  labelsOf(cat, lab);
  let n = 0, fixed = 0, mr = 0, mg = 0, mb = 0;
  for (let i = 0; i < N; i++) if (lab[i] === CAT.SKY) { stack[n++] = i; mr += st[i * 4]; mg += st[i * 4 + 1]; mb += st[i * 4 + 2]; }
  if (n < N * 0.03) return 0;
  mr /= n; mg /= n; mb /= n;
  while (n) {
    const i = stack[--n], x = i % W, y = (i / W) | 0, a = i * 4;
    for (let d = 0; d < 4; d++) {
      const X = x + (d === 0) - (d === 1), Y = y + (d === 2) - (d === 3);
      if (X < 0 || Y < 0 || X >= W || Y >= H * 0.8) continue;
      const j = Y * W + X, b = j * 4;
      if (!CAN[lab[j]] || st[b + 3] > 12) continue;
      const r = st[b], g = st[b + 1], bl = st[b + 2];
      const dark = (r * 77 + g * 151 + bl * 28) >> 8 < 150;          // night or dusk: no texture at all, upper part only, tighter limits
      if (dark && (st[b + 3] > 8 || Y > H * 0.62)) continue;
      if (Math.max(Math.abs(r - st[a]), Math.abs(g - st[a + 1]), Math.abs(bl - st[a + 2])) > (dark ? 5 : 9)) continue;
      if (Math.max(Math.abs(r - mr), Math.abs(g - mg), Math.abs(bl - mb)) > (dark ? 28 : 45)) continue;
      lab[j] = CAT.SKY; stack[n++] = j; fixed++;
      for (let k = 0; k < 12; k++) cat[((k >> 2) * N + j) * 4 + (k & 3)] = k === CAT.SKY ? 255 : 0;
    }
  }
  return fixed;
}
