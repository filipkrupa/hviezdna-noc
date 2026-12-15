// contract.js  —  FROZEN shared definitions for Hviezdna noc v2.
// Owner: architect. No agent edits this file. If something here is wrong, report it in your handback instead of
// patching it locally: every module imports these exact names and shapes. See ../../CONTRACT.md for the prose.
// Plain ES module, no dependencies, safe to import from workers and from Node (>= 18).

export const VERSION = '2.0.0';

/* ───────── 1. Categories ───────── */
// 12 mask channels + OTHER (implicit residual = 1 - sum of the 12). Order is the byte order of SegFrame.cat.
export const CAT = Object.freeze({
  SKY: 0, CLOUD: 1, TREE: 2, GRASS: 3,        // texture S0 = RGBA
  EARTH: 4, ROAD: 5, BUILDING: 6, WINDOW: 7,  // texture S1 = RGBA
  DOOR: 8, PERSON: 9, VEHICLE: 10, WATER: 11, // texture S2 = RGBA
  OTHER: 12,
});
export const CAT_NAMES = Object.freeze(['SKY', 'CLOUD', 'TREE', 'GRASS', 'EARTH', 'ROAD', 'BUILDING', 'WINDOW', 'DOOR', 'PERSON', 'VEHICLE', 'WATER', 'OTHER']);
export const NCAT = 13;
// Slovak labels for UI / debug overlay.
export const CAT_SK = Object.freeze(['obloha', 'oblaky', 'stromy', 'tráva', 'zem', 'cesta', 'budovy', 'okná', 'dvere', 'ľudia', 'autá', 'voda', 'ostatné']);
// Categories that lie on the ground plane (used by the pseudo-depth pass).
export const GROUND_CATS = Object.freeze([CAT.GRASS, CAT.EARTH, CAT.ROAD, CAT.WATER]);

/* ───────── 2. Segmentation data layout ───────── */
export const SEG = Object.freeze({
  IN: 512,                 // model input is IN x IN RGBA8 (the visible, already mirrored frame squashed to a square)
  W: 64, H: 64,            // mask grid
  CAT_BYTES: 3 * 64 * 64 * 4,   // SegFrame.cat : 3 RGBA8 images (S0,S1,S2) back to back, row 0 = TOP of the visible frame
  GEOM_BYTES: 64 * 64 * 4,      // SegFrame.geom: 1 RGBA8 image, row 0 = TOP
  MODEL: 'models/seg12.onnx',   // relative to the web root, resolve with asset()
  MODEL_SHA256: '483bac1fb158ae22c5f4e364facb1f69e7b00ef6fb388a1b4d70a2a72b878a0d',
  ORT_DIR: 'vendor/ort/',       // onnxruntime-web 1.20.1, plain wasm build
  INPUT_NAME: 'rgba', OUTPUT_NAME: 'cat',
});
// geom channels (all 0..255):
//   R = inverse depth: 255 nearest .. 0 infinitely far (sky)
//   G = height above the ground-contact (foot) row of this vertical run: rows / 64 * 255 (clamped); 255 for sky
//   B = 255 on ground-plane pixels, else 0
//   A = horizon row * 255 / 64 used when the frame was built (same value in every pixel)

/* ───────── 3. Stroke direction modes (style table) ───────── */
export const DIR = Object.freeze({
  TENSOR: 0,   // follow image structure (v1 behaviour)
  SKY: 1,      // world-anchored wave field + vortices + star rings
  CURL: 2,     // wrap around blobs: tangent to the mask / luma gradient (clouds)
  FLAME: 3,    // rise along the plumb line with a slow sideways sway (cypress, trees)
  BLADE: 4,    // short upright dabs leaning with the wind (grass, wheat)
  LEVEL: 5,    // parallel to the horizon, converging with depth (earth, water, far road)
  PLUMB: 6,    // tensor direction snapped to plumb / level (buildings, doors, windows)
});

/* ───────── 4. Quality tiers ───────── */
// paintShort: short side of the paint target (px).  density: stroke-count multiplier.  refineShort: mask refine target.
// canvasShort: max short side of the canvas backing store.  video: short side / bitrate.  photoShort: still re-render.
export const TIERS = Object.freeze([
  { name: 'low',   paintShort: 420, density: 0.5, refineShort: 192, canvasShort: 720,  videoShort: 540,  videoBps: 5e6,  photoShort: 1080 },
  { name: 'mid',   paintShort: 540, density: 0.7, refineShort: 256, canvasShort: 1080, videoShort: 720,  videoBps: 8e6,  photoShort: 1440 },
  { name: 'high',  paintShort: 720, density: 0.9, refineShort: 256, canvasShort: 1080, videoShort: 1080, videoBps: 12e6, photoShort: 2160 },
  { name: 'ultra', paintShort: 900, density: 1.1, refineShort: 384, canvasShort: 1080, videoShort: 1080, videoBps: 14e6, photoShort: 2160 },
]);
export const VIDEO = Object.freeze({
  FPS: 30, MAX_PIXELS: 1920 * 1088, KEY_INTERVAL_S: 2, MAX_SECONDS: 60,
  CODECS: ['avc1.640028', 'avc1.4d0028', 'avc1.42e028', 'avc1.640032', 'avc1.42e032'],
  AUDIO_BPS: 128000, AUDIO_CODEC: 'mp4a.40.2',
});
export const PHOTO = Object.freeze({ JPEG_Q: 0.95, MAX_LONG: 3840 });

/* ───────── 5. Events (bus) ───────── */
// name -> detail shape
//  'seg:status'   {state:'idle'|'loading'|'ready'|'heur'|'off', progress?:0..1, ms?:number, reason?:string}
//  'ori:state'    {state:'unknown'|'granted'|'denied'|'unavailable'}
//  'quality:tier' {tier:0..3, reason:'probe'|'slow'|'fast'|'manual'|'record'}
//  'rec:state'    {state:'idle'|'starting'|'recording'|'finalizing', seconds?:number}
//  'music:state'  {state:'locked'|'loading'|'playing'|'muted'|'error'}
//  'toast'        {text:string, ms?:number}          (Slovak, user-facing)
export const EVENTS = Object.freeze(['seg:status', 'ori:state', 'quality:tier', 'rec:state', 'music:state', 'toast']);
function makeBus() {
  const m = new Map();
  return {
    on(name, fn) { if (!m.has(name)) m.set(name, new Set()); m.get(name).add(fn); return () => m.get(name).delete(fn); },
    emit(name, detail) { const s = m.get(name); if (s) for (const fn of [...s]) { try { fn(detail); } catch (e) { console.error(e); } } },
  };
}
export const bus = makeBus();   // one bus per realm (main thread). Workers do not use it.

/* ───────── 6. Geometry helpers (identical to v1 conventions) ───────── */
// "view units": the short side of the canvas is 1. view = [a,1] (landscape) or [1,1/a] (portrait); origin bottom-left, y up.
export function viewOf(w, h) { const a = w / h; return a >= 1 ? [a, 1] : [1, 1 / a]; }
// cover-fit of a source (sw x sh) into the view. fit = fraction of the source that is visible on each axis (<= 1).
export function fitOf(view, sw, sh) { const va = view[0] / view[1], sa = sw / sh; return va > sa ? [1, sa / va] : [va / sa, 1]; }
// visible rectangle of the source in source pixels: {sx, sy, sw, sh}
export function cropOf(fit, sw, sh) { const cw = sw * fit[0], ch = sh * fit[1]; return { sx: (sw - cw) / 2, sy: (sh - ch) / 2, sw: cw, sh: ch }; }
// canvas backing-store size for a CSS box: short side = min(tier.canvasShort, css short * dpr), even numbers.
export function canvasSize(cssW, cssH, dpr, tier) {
  const k = Math.min(dpr || 1, TIERS[tier].canvasShort / Math.min(cssW, cssH));
  return [Math.max(2, Math.round(cssW * k / 2) * 2), Math.max(2, Math.round(cssH * k / 2) * 2)];
}
// encoded video size for a canvas: short side <= tier.videoShort, area <= VIDEO.MAX_PIXELS, even numbers, never upscaled.
export function videoSize(cw, ch, tier) {
  let s = Math.min(1, TIERS[tier].videoShort / Math.min(cw, ch));
  s = Math.min(s, Math.sqrt(VIDEO.MAX_PIXELS / (cw * ch)));
  return [Math.max(2, Math.floor(cw * s / 2) * 2), Math.max(2, Math.floor(ch * s / 2) * 2)];
}
// still size for a view: short side = tier.photoShort, long side <= PHOTO.MAX_LONG and <= maxTex, even numbers.
export function photoSize(view, tier, maxTex = 4096) {
  const long = Math.max(view[0], view[1]) / Math.min(view[0], view[1]);
  const short = Math.min(TIERS[tier].photoShort, Math.floor(Math.min(PHOTO.MAX_LONG, maxTex) / long));
  const w = view[0] <= view[1] ? short : short * long, h = view[0] <= view[1] ? short * long : short;
  return [Math.round(w / 2) * 2, Math.round(h / 2) * 2];
}
// asset URL relative to the web root (this file lives in <root>/js/).
export function asset(path) { return new URL('../' + path, import.meta.url).href; }

/* ───────── 7. World model ───────── */
// The world is a cylinder around the viewer. A screen point p (view units) maps to world angles (radians):
//   az = (p.x - view.x/2 - pan.x) / focal        el = (p.y - view.y/2 - pan.y) / focal
// pan is continuous (never wrapped) and grows when the scene moves right/up on screen (same sign as v1's pan).
// focal is in view units per radian. With the gyro: pan ~ focal * [yaw, -pitch] (yaw + = camera turns left, pitch + = looks up),
// refined by image tracking at high frequency and pulled back to the gyro value at low frequency.
// Horizon on screen: horizonY = view.y/2 - focal * pitch.  Mask row of the horizon: (1 - horizonY/view.y) * 64.
export const WORLD = Object.freeze({
  HFOV_LONG_DEG: 62,      // assumed full field of view of the camera along the LONG side of the sensor frame (1x back camera, video mode)
  CIRC: 2 * Math.PI,      // the sky wraps after one full turn
});
export function worldOf(p, view, pan, focal) { return [(p[0] - view[0] / 2 - pan[0]) / focal, (p[1] - view[1] / 2 - pan[1]) / focal]; }
export function screenOf(azel, view, pan, focal) { return [azel[0] * focal + view[0] / 2 + pan[0], azel[1] * focal + view[1] / 2 + pan[1]]; }

/* ───────── 8. Type definitions (JSDoc) ───────── */
/**
 * @typedef {Object} FrameInfo          produced by perception/track.js once per rendered frame
 * @property {number[]} view            [vx, vy] view units of the canvas
 * @property {number[]} fit             [fx, fy] from fitOf()
 * @property {boolean}  mirror          true = selfie camera, source is shown flipped horizontally
 * @property {number[]} pan             [x, y] continuous world offset in view units (see WORLD)
 * @property {number[]} dpan            [dx, dy] change of pan since the previous frame
 * @property {number}   focal           view units per radian (> 0)
 * @property {number[]} lev             [lo, hi] luminance levels of the frame (auto exposure, as v1)
 * @property {number}   night           0 = full daylight .. 1 = night (smoothed over ~1 s)
 * @property {{x:number,y:number,r:number,k:number}[]} lights   real light sources, view units, k = 0..1 fade (max 7)
 * @property {Object}   ori
 * @property {boolean}  ori.has         true when device orientation is live
 * @property {number}   ori.yaw         radians, continuous (unwrapped), + = camera turns LEFT (counter-clockwise seen from above)
 * @property {number}   ori.pitch       radians, + = camera looks up
 * @property {number}   ori.roll        radians, + = screen rotated clockwise as seen by the user
 * @property {number}   horizonY        y (view units) of the horizon at the screen centre; may lie outside [0, view.y]
 * @property {number[]} up              unit 2-vector on screen pointing away from gravity ([0,1] when upright or unknown)
 * @property {number[]} light           unit 3-vector, direction TO the light for the paint relief, screen space, z towards viewer
 * @property {number}   t               seconds since start (monotonic, sum of dt)
 */
/**
 * @typedef {Object} SegFrame           produced by perception/seg.js, consumed by the engine
 * @property {number}     seq           increases by 1 with every new frame
 * @property {Uint8Array} cat           SEG.CAT_BYTES bytes, see section 2
 * @property {Uint8Array} geom          SEG.GEOM_BYTES bytes, see section 2
 * @property {number[]}   pan           FrameInfo.pan at the moment the input frame was captured
 * @property {number[]}   view          FrameInfo.view at that moment
 * @property {number}     t             FrameInfo.t at that moment
 * @property {'model'|'heur'} src       where the masks came from
 * @property {number}     ms            inference time of this frame
 */
/**
 * @typedef {Object} Params             user-tunable, owned by app.js, read by the engine every frame
 * @property {number} brush  0.55..1.7  @property {number} swirl 0..1  @property {number} pal 0..1  @property {number} move 0..1
 * @property {number} split  -1 = off, 0..1 = compare slider position
 * @property {'auto'|'day'|'night'} sky
 * @property {number} relief 0..1.5     impasto strength multiplier
 */
export const DEFAULT_PARAMS = Object.freeze({ brush: 1, swirl: 0.8, pal: 0.9, move: 0.5, split: -1, sky: 'auto', relief: 1 });
