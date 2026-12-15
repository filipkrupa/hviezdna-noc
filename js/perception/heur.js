// Colour / texture heuristics that stand in for the model while it loads or when it cannot run.
// Conservative on purpose: a wrong label paints worse than OTHER, so everything doubtful stays unlabelled.
import { SEG, CAT } from '../contract.js';

const W = SEG.W, H = SEG.H, N = W * H;
const Y = new Float32Array(N), sat = new Float32Array(N), tex = new Float32Array(N);
const lab = new Uint8Array(N), stack = new Int32Array(N), sky = new Uint8Array(N);
const NONE = 255;
const USED = [CAT.SKY, CAT.TREE, CAT.GRASS, CAT.ROAD];

/**
 * @param {Uint8ClampedArray|Uint8Array} px   64*64*4 RGBA of the visible frame, row 0 = top
 * @param {number} horizonRow                 mask row of the horizon, NaN = unknown
 * @param {Uint8Array} [out]                  SEG.CAT_BYTES bytes
 */
export function heurCat(px, horizonRow, out = new Uint8Array(SEG.CAT_BYTES)) {
  const known = Number.isFinite(horizonRow);
  const hor = known ? horizonRow : H * 0.56;                          // unknown: people hold the phone about level
  for (let i = 0, p = 0; i < N; i++, p += 4) {
    const r = px[p], g = px[p + 1], b = px[p + 2], mx = Math.max(r, g, b), mn = Math.min(r, g, b);
    Y[i] = (r * 0.3 + g * 0.59 + b * 0.11) / 255;
    sat[i] = (mx - mn) / (mx + 13);
    lab[i] = NONE; sky[i] = 0;
  }
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {           // local contrast: largest step to a 4-neighbour
    const i = y * W + x, c = Y[i];
    tex[i] = Math.max(x ? Math.abs(c - Y[i - 1]) : 0, x < W - 1 ? Math.abs(c - Y[i + 1]) : 0,
      y ? Math.abs(c - Y[i - W]) : 0, y < H - 1 ? Math.abs(c - Y[i + W]) : 0);
  }

  // SKY: flood fill from the top edge through smooth, bright or blue cells above the horizon
  const skyLike = i => {
    const p = i * 4, r = px[p], b = px[p + 2], g = px[p + 1];
    const blue = b > r * 1.12 && b > g * 1.02 && Y[i] > 0.12, bright = Y[i] > 0.55 && sat[i] < 0.35 && b >= r * 0.92;
    return tex[i] < 0.09 && (blue || bright);
  };
  let sp = 0, count = 0;
  for (let x = 0; x < W; x++) if (hor > 0 && skyLike(x)) { sky[x] = 1; stack[sp++] = x; }
  while (sp) {
    const i = stack[--sp], x = i % W, y = (i / W) | 0;
    count++;
    for (let d = 0; d < 4; d++) {
      const X = x + (d === 0) - (d === 1), V = y + (d === 2) - (d === 3);
      if (X < 0 || V < 0 || X >= W || V >= H || V + 0.5 > hor) continue;
      const j = V * W + X;
      if (!sky[j] && skyLike(j) && Math.abs(Y[j] - Y[i]) < 0.07) { sky[j] = 1; stack[sp++] = j; }
    }
  }
  const hasSky = count > N * 0.02;                                    // a few smooth cells at the edge are not a sky

  for (let i = 0, p = 0; i < N; i++, p += 4) {
    if (hasSky && sky[i]) { lab[i] = CAT.SKY; continue; }
    const r = px[p], g = px[p + 1], b = px[p + 2], row = ((i / W) | 0) + 0.5;
    if (g > r * 1.04 && g > b * 1.12 && sat[i] > 0.16 && Y[i] > 0.05) lab[i] = row < hor ? CAT.TREE : CAT.GRASS;
    else if (row > H * 0.55 && row > hor && sat[i] < 0.2 && tex[i] < 0.07 && Y[i] > 0.12) lab[i] = CAT.ROAD;
  }

  out.fill(0);
  for (const k of USED) {                                             // soft edges: 3x3 box of the binary label
    const base = (k >> 2) * N, ch = k & 3;
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      let s = 0, n = 0;
      for (let v = Math.max(0, y - 1); v <= Math.min(H - 1, y + 1); v++)
        for (let u = Math.max(0, x - 1); u <= Math.min(W - 1, x + 1); u++) { n++; if (lab[v * W + u] === k) s++; }
      out[(base + y * W + x) * 4 + ch] = Math.floor(s * 255 / n);     // floor keeps the sum of all channels <= 255
    }
  }
  return out;
}
