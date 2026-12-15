// camera.js — getUserMedia wrapper (A5). Ported from v1 `cam()` / `stopCam()`.
// createCamera() -> { start(facing?) -> Promise<{el, mirror}>, stop(), flip(), setActive(on), el, kind, facing, onended }
// start()/flip() reject with an Error whose message is the Slovak sentence for the user.
// The <video> element is also used by app.js for video files, so the page owns a single decoder.

const TEXT = {
  insecure: 'Kamera funguje iba na zabezpečenej adrese. Otvor stránku cez https://',
  framed: 'V tomto náhľade je kamera vypnutá. Vyskúšaj maľbu na fotke alebo videu.',
  unsupported: 'Tento prehliadač nepustí stránku ku kamere. Otvor ju v Safari alebo v Chrome.',
  NotAllowedError: 'Prístup ku kamere je zakázaný. Povoľ ho v nastaveniach stránky (ikona vedľa adresy) a skús to znova. Ak si v Instagrame alebo Facebooku, otvor odkaz v Safari alebo v Chrome.',
  NotFoundError: 'Nenašla sa žiadna kamera. Môžeš použiť fotku alebo video.',
  NotReadableError: 'Kameru práve používa iná aplikácia. Zavri ju a skús to znova.',
  other: 'Kameru sa nepodarilo zapnúť. Skús stránku načítať znova.',
  ended: 'Kamera sa odpojila. Zapni ju znova.',
};

export function createCamera() {
  const el = document.createElement('video');
  el.playsInline = true; el.muted = true;
  el.setAttribute('playsinline', ''); el.setAttribute('muted', '');
  el.style.cssText = 'position:fixed;width:1px;height:1px;opacity:0;pointer-events:none';
  document.body.append(el);

  let stream = null, facing = 'environment', run = 0;

  function stop() {
    run++;
    if (stream) { for (const t of stream.getTracks()) { t.onended = null; t.stop(); } stream = null; }
    el.pause(); el.srcObject = null; el.removeAttribute('src');
  }

  async function start(want = facing) {
    const framed = self !== top, md = navigator.mediaDevices;
    if (!isSecureContext) throw Error(TEXT.insecure);
    if (!md || !md.getUserMedia) throw Error(framed ? TEXT.framed : TEXT.unsupported);
    facing = want; stop();
    const me = run;
    const ideal = { facingMode: { ideal: facing }, width: { ideal: 1920 }, height: { ideal: 1080 }, frameRate: { ideal: 30 } };
    try {
      let s;
      try { s = await md.getUserMedia({ audio: false, video: ideal }); }
      catch (e) { if (e.name !== 'OverconstrainedError') throw e; s = await md.getUserMedia({ audio: false, video: true }); }
      if (me !== run) { s.getTracks().forEach(t => t.stop()); throw Object.assign(Error('superseded'), { superseded: true }); }
      stream = s;
      const tr = s.getVideoTracks()[0];
      tr.onended = () => { if (stream === s && api.onended) api.onended(TEXT.ended); };
      el.loop = false; el.srcObject = s;
      await el.play();
      const f = tr.getSettings().facingMode;
      return { el, mirror: f ? f === 'user' : facing === 'user' || !/Mobi|Android|iPhone|iPad/.test(navigator.userAgent) };
    } catch (e) {
      if (e.superseded || me !== run) throw Object.assign(Error('superseded'), { superseded: true });
      console.info('camera:', e.name, e.message);
      stop();
      throw Error(framed && e.name === 'NotAllowedError' ? TEXT.framed : TEXT[e.name] || TEXT.other);
    }
  }

  const api = {
    el, start, stop,
    flip: () => start(facing === 'user' ? 'environment' : 'user'),
    /** Page hidden / visible. Returns false when the camera died in the background and start() is needed. */
    setActive(on) {
      const t = stream && stream.getVideoTracks()[0];
      if (!t || t.readyState === 'ended') return false;
      t.enabled = on;
      if (on) el.play().catch(() => {});
      return true;
    },
    get kind() { return stream ? 'cam' : null; },
    get facing() { return facing; },
    onended: null,
  };
  return api;
}
