// photo.js — re-paints the frozen camera frame at photo resolution and returns a JPEG file.
import { PHOTO, bus, photoSize } from '../contract.js';
import { fileName } from './share.js';

const STILL_TIMEOUT = 20000, TIMEOUT = Symbol('timeout');
const within = (p, ms) => { let h; return Promise.race([p, new Promise(ok => { h = setTimeout(ok, ms, TIMEOUT); })]).finally(() => clearTimeout(h)); };
const even = x => Math.max(2, Math.round(x / 2) * 2);
const toJpeg = c => new Promise(ok => { try { c.toBlob(ok, 'image/jpeg', PHOTO.JPEG_Q); } catch (e) { ok(null); } });
const makeCanvas = (w, h) => { const c = document.createElement('canvas'); c.width = w; c.height = h; return c; };

async function freeze(source) {
  try { return await createImageBitmap(source); } catch (e) {
    const w = source.videoWidth || source.naturalWidth || source.width, h = source.videoHeight || source.naturalHeight || source.height;
    const c = makeCanvas(w, h); c.getContext('2d').drawImage(source, 0, 0, w, h); return c;
  }
}

/** The contract's deps. `canvas` is optional; by default the live canvas comes from `quality.canvas`. */
export async function takePhoto({ engine, seg, source, frameInfo, quality, canvas = quality.canvas }) {
  bus.emit('toast', { text: 'Maľujem fotku vo vysokom rozlíšení…', ms: 6000 });
  const name = fileName('jpg');
  let fi = frameInfo; try { fi = structuredClone(frameInfo); } catch (e) { /* plain data; keep the live object otherwise */ }
  const done = blob => new File([blob], name, { type: 'image/jpeg' });
  let still = null;
  try {
    still = await freeze(source);
    let masks = null;
    if (seg) { try { masks = await within(seg.runOnce(still, fi, 2500), 4000); } catch (e) { /* keep the current masks */ } }
    const full = photoSize(fi.view, quality.tier, engine.info.glMaxTex);
    for (const k of [1, 0.75, 0.5]) {
      const width = even(full[0] * k), height = even(full[1] * k);
      try {
        if (masks && masks !== TIMEOUT) engine.setSeg(masks);          // the frame loop may have replaced them meanwhile
        const img = await within(engine.renderStill(still, fi, { width, height }), STILL_TIMEOUT);
        if (img === TIMEOUT) { console.info('photo: render timeout'); break; }
        const c = makeCanvas(img.width, img.height);
        c.getContext('2d').putImageData(img, 0, 0);
        const blob = await toJpeg(c);
        c.width = c.height = 0;                                        // iOS counts canvas memory until it is released
        if (blob) return done(blob);
      } catch (e) { console.info('photo: ' + width + 'x' + height + ' failed:', e && e.message); }
    }
    // Last resort, as v1: the live canvas. Render and copy in one task, the drawing buffer is cleared afterwards.
    if (canvas) {
      try { if (engine.render) engine.render(still, fi, 0.001); } catch (e) { /* copy what is there */ }
      const blob = await toJpeg(canvas);
      if (blob) return done(blob);
    }
    throw Error('Fotku sa nepodarilo vytvoriť. Skús to znova.');
  } finally {
    if (still) { if (still.close) still.close(); else if (still !== source) still.width = still.height = 0; }
  }
}
