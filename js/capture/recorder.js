// recorder.js — records the painted canvas and the music into one file that Photos accepts.
// Video: WebCodecs H.264 in 'quality' mode. Audio: AAC in MP4 where the browser can encode it, else PCM in MOV.
// Encoded packets are kept and muxed only at stop(). So the container is decided when it is known what audio really
// exists, and no audio failure, however late, can cost the user the video: the same packets go into a silent MP4.
import { TIERS, VIDEO, asset, bus, videoSize } from '../contract.js';
import { fileName } from './share.js';

const NO_REC = 'Tento prehliadač nevie nahrávať video. Fotka funguje.';
const FAILED = 'Video sa nepodarilo vytvoriť. Skús to znova.';
const FRAME_US = 33333, BLOCK = 2048, MAX_QUEUE = 2;
const within = (p, ms, what) => { let h; return Promise.race([p, new Promise((_, no) => { h = setTimeout(() => no(Error(what + ' timeout')), ms); })]).finally(() => clearTimeout(h)); };

let mbLoad = null;
const loadMuxer = () => mbLoad || (mbLoad = import(asset('vendor/mediabunny/mediabunny.min.mjs')).catch(e => { mbLoad = null; throw e; }));

/* ───────── audio tap ───────── */
const modules = new WeakMap();     // AudioContext -> addModule promise
/** Connects node -> tap -> silence -> destination. onBlock(l, r, contextFrame | null). Returns { stop() }. */
async function connectTap(context, node, onBlock) {
  const mute = context.createGain(); mute.gain.value = 0;
  let tap, stop;
  try {
    if (!modules.has(context)) modules.set(context, context.audioWorklet.addModule(asset('js/capture/tap.worklet.js')));
    await within(modules.get(context), 2000, 'worklet');
    tap = new AudioWorkletNode(context, 'vg-tap', { numberOfInputs: 1, numberOfOutputs: 1, channelCount: 2, channelCountMode: 'explicit' });
    let done; const drained = new Promise(ok => { done = ok; });
    tap.port.onmessage = e => { if (e.data.done) done(); else onBlock(e.data.l, e.data.r, e.data.f); };
    stop = async () => { tap.port.postMessage('stop'); try { await within(drained, 200, 'tap'); } catch (e) { /* suspended context */ } tap.port.onmessage = null; tap.port.close(); };
  } catch (e) {
    modules.delete(context);
    console.info('rec: worklet unavailable, using ScriptProcessor:', e && e.message);
    tap = context.createScriptProcessor(BLOCK, 2, 2);
    tap.onaudioprocess = ev => { const b = ev.inputBuffer; onBlock(new Float32Array(b.getChannelData(0)), new Float32Array(b.getChannelData(1)), null); };
    stop = async () => { tap.onaudioprocess = null; };
  }
  node.connect(tap); tap.connect(mute); mute.connect(context.destination);
  return { async stop() { try { await stop(); } finally { try { node.disconnect(tap); } catch (e) { /* already gone */ } tap.disconnect(); mute.disconnect(); } } };
}

const AAC_RATES = [96000, 88200, 64000, 48000, 44100, 32000, 24000, 22050, 16000, 12000, 11025, 8000];
/**
 * AudioSpecificConfig for the MP4. The spec wants exactly that in decoderConfig.description, but Safari (iOS 26) returns its whole
 * ES descriptor (03 80 80 80 22 ..). Written as is, every player reads "object type 0, 22050 Hz" and refuses the sound track.
 * We always encode AAC-LC, so anything that does not start like AAC-LC at our rate is replaced by the two bytes that do.
 */
export function aacConfig(desc, rate, channels) {
  const i = AAC_RATES.indexOf(rate), asc = new Uint8Array([2 << 3 | i >> 1, (i & 1) << 7 | channels << 3]);
  if (desc) {
    const d = desc instanceof ArrayBuffer ? new Uint8Array(desc) : new Uint8Array(desc.buffer, desc.byteOffset, desc.byteLength);
    if (d.length >= 2 && d.length <= 16 && d[0] === asc[0] && (d[1] & 0xf8) === asc[1]) return d.slice();
  }
  return i < 0 ? null : asc;
}

/** Collects the music as interleaved s16 blocks (always) and as AAC packets (when the browser can). */
async function createAudio({ context, node }) {
  const rate = context.sampleRate, pcm = [], aac = [];
  let total = 0, real = 0, live = false, startFrame = 0, wall0 = 0, ctx0 = 0, filled = 0;
  let enc = null, encErr = null, encMeta = null;

  const cfg = { codec: VIDEO.AUDIO_CODEC, sampleRate: rate, numberOfChannels: 2, bitrate: VIDEO.AUDIO_BPS };
  try {
    if (self.AudioEncoder && aacConfig(null, rate, 2) && (await AudioEncoder.isConfigSupported(cfg)).supported) {
      enc = new AudioEncoder({ output: (chunk, meta) => { aac.push(chunk); if (!encMeta && meta && meta.decoderConfig) encMeta = { decoderConfig: { codec: VIDEO.AUDIO_CODEC, sampleRate: rate, numberOfChannels: 2, description: aacConfig(meta.decoderConfig.description, rate, 2) } }; }, error: e => { encErr = e; } });
      enc.configure(cfg);
    }
  } catch (e) { enc = null; console.info('rec: no AAC encoder:', e && e.message); }

  function push(l, r) {
    const n = l.length; if (!n) return;
    const s = new Int16Array(2 * n);
    for (let i = 0, j = 0; i < n; i++) { s[j++] = Math.max(-1, Math.min(1, l[i])) * 32767; s[j++] = Math.max(-1, Math.min(1, r[i])) * 32767; }
    pcm.push(s);
    if (enc && !encErr && enc.state === 'configured') {
      try {
        const d = new Float32Array(2 * n); d.set(l); d.set(r, n);
        const a = new AudioData({ format: 'f32-planar', sampleRate: rate, numberOfFrames: n, numberOfChannels: 2, timestamp: Math.round(total / rate * 1e6), data: d });
        enc.encode(a); a.close();
      } catch (e) { encErr = e; }
    }
    total += n;
  }
  const silence = n => { for (; n > 0; n -= BLOCK) { const z = new Float32Array(Math.min(BLOCK, n)); push(z, z); } };
  // A phone call or muting suspends the context: its clock and the sample count stand still while the video goes on.
  // The hole is wall time minus context time, which does not depend on how late the event or the block is handled.
  const fillHole = min => {
    if (!live || context.state !== 'running') return;
    const hole = (performance.now() - wall0) / 1000 - (context.currentTime - ctx0) - filled;
    if (hole > min) { console.info('rec: sound was interrupted for ' + hole.toFixed(3) + ' s'); filled += hole; silence(Math.round(hole * rate)); }
  };
  let off = false;
  const onState = () => { if (context.state !== 'running') off = live; else if (off) { off = false; fillHole(0.02); } };
  const tap = await connectTap(context, node, (l, r, f) => {
    if (!live) return;
    fillHole(0.25);                                        // iOS interruptions do not always report a state change
    const skip = f === null ? 0 : startFrame - f;          // samples captured before the first video frame
    if (skip >= l.length) return;
    if (skip > 0) { l = l.subarray(skip); r = r.subarray(skip); }
    real += l.length; push(l, r);
  });
  context.addEventListener('statechange', onState);

  return {
    rate,
    begin() { live = true; off = context.state !== 'running'; wall0 = performance.now(); ctx0 = context.currentTime; startFrame = Math.round(ctx0 * rate); },
    close() { live = false; context.removeEventListener('statechange', onState); if (enc && enc.state !== 'closed') enc.close(); return tap.stop(); },
    /** -> { aac | null, pcm | null } cut or padded to exactly `seconds`. */
    async finish(seconds) {
      // The last picture lasts a little longer than now: let the music catch up instead of ending in a gap.
      const need = ctx0 + seconds + 0.01, until = performance.now() + 200;
      while (real && context.state === 'running' && context.currentTime + filled < need && performance.now() < until) await new Promise(ok => setTimeout(ok, 10));
      try { await tap.stop(); } catch (e) { console.info('rec: tap:', e && e.message); }
      live = false; context.removeEventListener('statechange', onState);
      const want = Math.round(seconds * rate);
      if (!real) { if (enc && enc.state !== 'closed') enc.close(); return { aac: null, pcm: null }; }
      silence(want - total);
      let a = null;
      if (enc) {
        try { if (encErr) throw encErr; await within(enc.flush(), 4000, 'aac flush'); } catch (e) { encErr = encErr || e; }
        if (enc.state !== 'closed') enc.close();
        const last = aac[aac.length - 1];
        if (!encErr && encMeta && last && last.timestamp / 1e6 > seconds - 0.25) a = { meta: encMeta, chunks: aac.filter(c => c.timestamp < seconds * 1e6) };
        else console.info('rec: AAC failed, saving PCM:', encErr && encErr.message);
      }
      let left = want; const cut = [];
      for (const s of pcm) { if (left <= 0) break; cut.push(s.length / 2 > left ? s.subarray(0, left * 2) : s); left -= s.length / 2; }
      return { aac: a, pcm: cut };
    },
  };
}

/* ───────── WebCodecs recorder ───────── */
async function videoConfig(width, height, tier) {
  // Level 4.0 ends at 8192 macroblocks, which 982x2126 exceeds by a hair: then the 5.0 entries go first.
  const big = Math.ceil(width / 16) * Math.ceil(height / 16) > 8192, level = c => parseInt(c.slice(-2), 16);
  const codecs = big ? [...VIDEO.CODECS].sort((a, b) => level(b) - level(a)) : VIDEO.CODECS;
  const base = { width, height, bitrate: Math.min(TIERS[tier].videoBps, width * height * 11), framerate: VIDEO.FPS, avc: { format: 'avc' } };
  // On the lower tiers the phone is already busy: the realtime encoder kept 30 fps there (v1), the quality one did not.
  const modes = [{ latencyMode: 'quality', bitrateMode: 'variable' }, { latencyMode: 'realtime', bitrateMode: 'variable' }, { latencyMode: 'realtime' }];
  if (tier <= 1) modes.push(modes.shift());
  for (const mode of modes) {
    for (const codec of codecs) {
      const c = { codec, ...base, ...mode };
      try { if ((await VideoEncoder.isConfigSupported(c)).supported) return c; } catch (e) { /* next */ }
    }
  }
  return null;
}

async function codecRecorder(canvas, tier, getAudio) {
  if (!self.VideoEncoder || !self.VideoFrame) return null;
  const [w, h] = videoSize(canvas.width, canvas.height, tier);
  const [MB, cfg] = await Promise.all([loadMuxer(), videoConfig(w, h, tier)]);
  if (!cfg) return null;

  let audio = null;
  try { const a = getAudio && getAudio(); if (a && a.context && a.node) audio = await createAudio(a); }
  catch (e) { audio = null; console.info('rec: recording without sound:', e && e.message); }

  const packets = []; let meta = null, err = null, t0 = 0, last = -1, key = -Infinity, frames = 0, dropped = 0, scaler = null, direct = true;
  // Copied once here and then only referenced by the muxer: a minute of video is about 90 MB.
  const toPacket = (c, dur) => { const p = MB.EncodedPacket.fromEncodedChunk(c); return p.duration ? p : p.clone({ duration: dur }); };
  const enc = new VideoEncoder({ output: (c, m) => { packets.push(toPacket(c, FRAME_US / 1e6)); if (!meta && m && m.decoderConfig) meta = m; }, error: e => { err = e; console.info('rec: encoder:', e && e.message); } });
  try { enc.configure(cfg); } catch (e) { if (audio) audio.close().catch(() => {}); throw e; }

  function grab(init) {
    if (direct && canvas.width === w && canvas.height === h) {
      try { return new VideoFrame(canvas, init); } catch (e) { direct = false; }
    }
    if (!scaler) { const c = document.createElement('canvas'); c.width = w; c.height = h; scaler = c.getContext('2d', { alpha: false }); }
    // Fit inside; differs from a plain stretch only if the canvas changed its shape during the recording.
    const k = Math.min(w / canvas.width, h / canvas.height), full = Math.abs(w / canvas.width - h / canvas.height) < 0.01 * k;
    const dw = full ? w : canvas.width * k, dh = full ? h : canvas.height * k;
    if (!full) { scaler.fillStyle = '#000'; scaler.fillRect(0, 0, w, h); }
    scaler.imageSmoothingEnabled = true; scaler.imageSmoothingQuality = 'high';
    scaler.drawImage(canvas, (w - dw) / 2, (h - dh) / 2, dw, dh);
    return new VideoFrame(scaler.canvas, init);
  }

  async function mux(kind, a) {       // kind: 'aac' | 'pcm' | null
    const Format = kind === 'pcm' ? MB.MovOutputFormat : MB.Mp4OutputFormat;
    const out = new MB.Output({ format: new Format({ fastStart: 'in-memory' }), target: new MB.BufferTarget() });
    const vs = new MB.EncodedVideoPacketSource('avc'); out.addVideoTrack(vs);   // no frameRate: it would snap timestamps to a 1/30 s grid (judder, duplicate times)
    let as = null, addAudio = null, n = 0;
    if (kind === 'aac') {
      as = new MB.EncodedAudioPacketSource('aac');
      addAudio = async until => { for (; n < a.aac.chunks.length && a.aac.chunks[n].timestamp / 1e6 <= until; n++) await as.add(toPacket(a.aac.chunks[n], 1024 / audio.rate), a.aac.meta); };
    } else if (kind === 'pcm') {
      as = new MB.EncodedAudioPacketSource('pcm-s16'); let at = 0;
      const m = { decoderConfig: { codec: 'pcm-s16', sampleRate: audio.rate, numberOfChannels: 2 } };
      addAudio = async until => {
        for (; n < a.pcm.length && at / audio.rate <= until; n++) {
          const s = a.pcm[n], len = s.length / 2;
          await as.add(new MB.EncodedPacket(new Uint8Array(s.buffer, s.byteOffset, s.byteLength), 'key', at / audio.rate, len / audio.rate), m); at += len;
        }
      };
    }
    if (as) out.addAudioTrack(as);
    await out.start();
    for (const p of packets) { await vs.add(p, meta); if (addAudio) await addAudio(p.timestamp); }
    if (addAudio) await addAudio(Infinity);
    await out.finalize();
    return out.target.buffer;
  }

  return {
    kind: 'webcodecs', width: w, height: h, cfg,
    get frames() { return frames; }, get dropped() { return dropped; }, get error() { return err; }, get empty() { return !packets.length; },
    limit() {},
    frame() {
      if (err || enc.state !== 'configured') return;
      if (enc.encodeQueueSize > MAX_QUEUE) { dropped++; return; }
      const now = performance.now();
      if (!frames) { t0 = now; if (audio) { try { audio.begin(); } catch (e) { audio = null; } } }
      const timestamp = Math.round((now - t0) * 1000); if (timestamp <= last) return;
      const keyFrame = timestamp - key >= VIDEO.KEY_INTERVAL_S * 1e6 - FRAME_US / 2;
      let f = null;
      try { f = grab({ timestamp, duration: FRAME_US }); enc.encode(f, { keyFrame }); if (keyFrame) key = timestamp; last = timestamp; frames++; }
      catch (e) { err = e; console.info('rec: frame:', e && e.message); }
      finally { if (f) f.close(); }
    },
    abort() { try { enc.close(); } catch (e) { /* closed */ } if (audio) audio.close().catch(() => {}); },
    async stop() {
      try { if (!err && enc.state === 'configured') await within(enc.flush(), 15000, 'video flush'); } catch (e) { err = err || e; }
      if (enc.state !== 'closed') enc.close();
      if (scaler) scaler.canvas.width = scaler.canvas.height = 0;
      // The encoder may die on the way (iOS takes it away in the background). What it finished is still a valid video.
      let end = -1; for (const p of packets) end = Math.max(end, p.timestamp);
      if (!packets.length || !meta || (err && end < 1)) { if (audio) audio.close().catch(() => {}); throw err || Error('empty video'); }
      const seconds = end + FRAME_US / 1e6;

      let a = { aac: null, pcm: null };
      if (audio) { try { a = await audio.finish(seconds); } catch (e) { console.info('rec: audio lost:', e && e.message); } }
      for (const kind of [a.aac && 'aac', a.pcm && 'pcm', null].filter((k, i) => k || i === 2)) {
        try {
          const container = kind === 'pcm' ? 'mov' : 'mp4', buffer = await mux(kind, a);
          packets.length = 0;
          return { file: new File([buffer], fileName(container), { type: container === 'mov' ? 'video/quicktime' : 'video/mp4' }), hasAudio: !!kind, width: w, height: h, seconds, container };
        } catch (e) { if (!kind) throw e; console.info('rec: mux with ' + kind + ' failed:', e && e.message); }
      }
    },
  };
}

/* ───────── MediaRecorder fallback (v1) ───────── */
function mediaRecorder(canvas, tier, getAudio) {
  if (!canvas.captureStream || !self.MediaRecorder) return null;
  const stream = canvas.captureStream(VIDEO.FPS), width = canvas.width, height = canvas.height;
  let dest = null, node = null, t0 = 0, frames = 0;
  try {
    const a = getAudio && getAudio();
    if (a && a.context && a.node) { dest = a.context.createMediaStreamDestination(); node = a.node; node.connect(dest); stream.addTrack(dest.stream.getAudioTracks()[0]); }
  } catch (e) { dest = null; console.info('rec: recording without sound:', e && e.message); }
  const release = () => { if (dest) { try { node.disconnect(dest); } catch (e) { /* already gone */ } } stream.getTracks().forEach(t => t.stop()); };
  const open = () => {
    const types = dest ? ['video/mp4;codecs=avc1.640028,mp4a.40.2', 'video/mp4', 'video/webm;codecs=vp9,opus', 'video/webm'] : ['video/mp4;codecs=avc1.640028', 'video/mp4;codecs=avc1.42E01F', 'video/mp4', 'video/webm;codecs=vp9', 'video/webm'];
    const type = types.find(t => MediaRecorder.isTypeSupported(t));
    const r = new MediaRecorder(stream, { ...(type && { mimeType: type }), videoBitsPerSecond: TIERS[tier].videoBps, ...(dest && { audioBitsPerSecond: VIDEO.AUDIO_BPS }) });
    const parts = []; r.ondataavailable = e => { if (e.data.size) parts.push(e.data); };
    r.start(); t0 = performance.now(); return { r, parts, type };
  };
  let s;
  try { s = open(); } catch (e) {                           // the audio track may be what it refuses
    if (!dest) { release(); throw e; }
    stream.removeTrack(dest.stream.getAudioTracks()[0]); node.disconnect(dest); dest = null;
    try { s = open(); } catch (e2) { release(); throw e2; }
  }
  const { r, parts, type } = s;
  let end = 0;
  return {
    kind: 'mediarecorder', width, height, cfg: { codec: type, bitrate: TIERS[tier].videoBps }, dropped: 0, error: null, empty: false,
    get frames() { return frames; },
    frame() { frames++; },
    limit() { end = performance.now(); try { r.pause(); } catch (e) { /* keeps recording until stop() */ } },
    abort() { try { r.stop(); } catch (e) { /* inactive */ } release(); },
    async stop() {
      const seconds = ((end || performance.now()) - t0) / 1000;
      try { await within(new Promise((ok, no) => { r.onstop = ok; r.onerror = e => no(e.error || e); if (r.state === 'inactive') ok(); else r.stop(); }), 15000, 'MediaRecorder'); } catch (e) { if (!parts.length) throw e; }
      finally { release(); }
      if (!parts.length) throw Error('empty video');
      const mime = (r.mimeType || type || 'video/mp4').split(';')[0], container = mime.includes('webm') ? 'webm' : mime.includes('quicktime') ? 'mov' : 'mp4';
      return { file: new File(parts, fileName(container), { type: mime }), hasAudio: !!dest, width, height, seconds, container };
    },
  };
}

/* ───────── public API ───────── */
export function createRecorder({ canvas, quality, getAudio }) {
  let state = 'idle', impl = null, starting = null, stopping = null, t0 = 0, timer = 0, full = false, stats = null;
  const seconds = () => (state === 'recording' ? Math.min(VIDEO.MAX_SECONDS, (performance.now() - t0) / 1000) : 0);
  const emit = () => bus.emit('rec:state', { state, seconds: seconds() });
  const go = s => { state = s; emit(); };
  const check = () => { if (!full && seconds() >= VIDEO.MAX_SECONDS) { full = true; impl.limit(); } return full; };
  const tick = () => { check(); emit(); };                          // at the limit seconds stays at 60 and the app calls stop()

  async function doStart() {
    go('starting');
    try {
      if (quality.setRecording) quality.setRecording(true);          // may raise the tier, and with it the canvas size
      try { impl = await codecRecorder(canvas, quality.tier, getAudio); } catch (e) { impl = null; console.info('rec: WebCodecs:', e && e.message); }
      if (!impl) { try { impl = mediaRecorder(canvas, quality.tier, getAudio); } catch (e) { console.info('rec: MediaRecorder:', e && e.message); } }
      if (!impl) throw Error(NO_REC);
    } catch (e) { impl = null; if (quality.setRecording) quality.setRecording(false); go('idle'); throw e; }
    t0 = performance.now(); full = false; timer = setInterval(tick, 250); go('recording');
  }
  async function doStop() {
    if (starting) { try { await starting; } catch (e) { /* reported by start() */ } }
    if (!impl) throw Error(FAILED);
    clearInterval(timer); go('finalizing');
    const r = impl;
    try {
      const res = await r.stop();
      stats = { kind: r.kind, frames: r.frames, dropped: r.dropped, container: res.container, hasAudio: res.hasAudio, size: res.width + 'x' + res.height, codec: r.cfg.codec, seconds: +res.seconds.toFixed(2), targetBps: r.cfg.bitrate, bps: Math.round(res.file.size * 8 / res.seconds) };
      console.info('rec:', JSON.stringify(stats));
      return res;
    } catch (e) { console.info('rec: failed:', e && e.message); throw Error(FAILED, { cause: e }); }
    finally { impl = null; if (quality.setRecording) quality.setRecording(false); go('idle'); }
  }

  return {
    get supported() { return !!(self.VideoEncoder && self.VideoFrame) || !!(canvas.captureStream && self.MediaRecorder); },
    get state() { return state; },
    get dropped() { return impl ? impl.dropped : stats ? stats.dropped : 0; },
    get stats() { return stats; },
    start() {
      if (state !== 'idle' && !starting) return Promise.reject(Error('Nahrávanie už beží.'));
      return starting || (starting = doStart().finally(() => { starting = null; }));
    },
    frame() {
      if (state !== 'recording' || check()) return;
      impl.frame();
      if (impl.error && impl.empty) {                                // the encoder refused the very first frames
        impl.abort(); let next = null; try { next = mediaRecorder(canvas, quality.tier, getAudio); } catch (e) { /* stop() reports it */ }
        if (next) { impl = next; t0 = performance.now(); }
      }
    },
    stop() { return stopping || (stopping = doStop().finally(() => { stopping = null; })); },
  };
}
