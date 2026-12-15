// Pseudo-depth from a 64x64 category mask and the horizon row ("photo pop-up" model).
// 1:1 port of tools/refine_proto.py::geom(); the byte layout is described in CONTRACT.md section 4.
import { SEG, CAT, GROUND_CATS } from '../contract.js';

const W = SEG.W, H = SEG.H, N = W * H, NCH = 12;
const FAR = 0.04;                                   // inverse depth of a standing thing whose foot is on the horizon
const isGround = new Uint8Array(NCH + 1);
for (const k of GROUND_CATS) isGround[k] = 1;
// scratch, reused by every call (JS is single threaded, results never alias these)
const lab = new Uint8Array(N), inv = new Float32Array(N), hgt = new Float32Array(N), ginv = new Float32Array(H);

/** argmax over the 13 categories (OTHER = residual), first index wins ties, like numpy. */
export function labelsOf(cat, out = new Uint8Array(N)) {
  for (let i = 0; i < N; i++) {
    let best = 0, bv = -1, sum = 0;
    for (let k = 0; k < NCH; k++) {
      const v = cat[((k >> 2) * N + i) * 4 + (k & 3)];
      sum += v;
      if (v > bv) { bv = v; best = k; }
    }
    out[i] = 255 - sum > bv ? CAT.OTHER : best;
  }
  return out;
}

/**
 * @param {Uint8Array} cat        SEG.CAT_BYTES bytes
 * @param {number} horizonRow     mask row of the horizon (float, may be < 0 or > 64); NaN = estimate from the ground pixels
 * @param {Uint8Array} [out]      SEG.GEOM_BYTES bytes
 */
export function buildGeom(cat, horizonRow, out = new Uint8Array(SEG.GEOM_BYTES)) {
  labelsOf(cat, lab);
  let hor = horizonRow;
  if (!Number.isFinite(hor)) {
    hor = H / 2;
    for (let y = 0; y < H; y++) {
      let c = 0;
      for (let x = 0; x < W; x++) c += isGround[lab[y * W + x]];
      if (c / W > 0.15) { hor = Math.max(4, y - 2); break; }
    }
  }
  // Inverse depth of the ground plane per row. Horizon below the picture: whatever ground is visible is far away.
  for (let y = 0; y < H; y++) ginv[y] = hor >= H ? 0 : Math.max(0, Math.min(1, (y + 0.5 - hor) / (H - hor + 1e-6)));

  for (let x = 0; x < W; x++) {
    let y = H - 1, below = 1;                       // bottom-up, one vertical run of equal category at a time
    while (y >= 0) {
      const k = lab[y * W + x];
      let y0 = y;
      while (y0 > 0 && lab[(y0 - 1) * W + x] === k) y0--;
      if (isGround[k]) {
        for (let r = y0; r <= y; r++) { inv[r * W + x] = ginv[r]; hgt[r * W + x] = 0; }
        below = ginv[y0];
      } else if (k <= CAT.CLOUD) {
        for (let r = y0; r <= y; r++) { inv[r * W + x] = 0; hgt[r * W + x] = 1; }
        below = 0;
      } else {                                      // standing thing: depth of its foot, never nearer than what is below it
        const v = y === H - 1 ? 1 : Math.max(Math.min(below, Math.max(ginv[y], FAR)), FAR);
        for (let r = y0; r <= y; r++) { inv[r * W + x] = v; hgt[r * W + x] = Math.min(1, (y - r) / H); }
        below = v;
      }
      y = y0 - 1;
    }
  }
  const a = Math.round(Math.max(0, Math.min(1, hor / H)) * 255);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const i = y * W + x, l = x ? i - 1 : i + 1, r = x < W - 1 ? i + 1 : i - 1;   // mirrored border, as cv2.blur
    const o = i * 4;
    out[o] = Math.round((inv[l] + inv[i] + inv[r]) * 85);                        // * 255 / 3
    out[o + 1] = Math.round(hgt[i] * 255);
    out[o + 2] = isGround[lab[i]] * 255;
    out[o + 3] = a;
  }
  return out;
}
