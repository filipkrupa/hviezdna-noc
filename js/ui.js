// ui.js — everything that touches the DOM except the canvas size (A5). Knows nothing about the engine:
// createUI(handlers) wires the buttons to `handlers` and returns setters. All user-facing texts live here and in camera.js.

const $ = id => document.getElementById(id);
const FRAMED = self !== top;
const SLIDERS = [['sBrush', 'brush'], ['sSwirl', 'swirl'], ['sPal', 'pal'], ['sMove', 'move'], ['sRelief', 'relief']];

/**
 * handlers: go(), file(File), filePicker() (tap that opens the picker), flip(), shot(), mode(video) -> bool, compare(),
 *           split(x 0..1), param(key, value), music(), retry(), dialog(open), previewSound(on)
 * share:    { canShare, shareFile, downloadFile, IS_IOS } (capture/share.js)
 */
export function createUI(h) {
  const cv = $('c');
  let share = null;

  /* ── start screen, bar ── */
  $('go').onclick = () => h.go();
  for (const i of document.querySelectorAll('.file')) {
    i.onclick = () => h.filePicker();
    i.onchange = () => { const f = i.files[0]; i.value = ''; if (f) h.file(f); };
  }
  $('flip').onclick = () => h.flip();
  $('shot').onclick = () => h.shot();
  $('mus').onclick = () => h.music();
  $('segRetry').onclick = $('segRetry2').onclick = () => h.retry();

  let video = false;
  const mode = v => {
    if (!h.mode(v)) return;
    video = v;
    $('mFoto').setAttribute('aria-pressed', !v); $('mVid').setAttribute('aria-pressed', v);
    $('shot').classList.toggle('vid', v); $('shot').setAttribute('aria-label', v ? 'Nahrávať video' : 'Odfotiť');
  };
  $('mFoto').onclick = () => mode(false); $('mVid').onclick = () => mode(true);

  $('fs').onclick = () => {
    const d = document, e = d.documentElement;
    if (d.fullscreenElement || d.webkitFullscreenElement) (d.exitFullscreen || d.webkitExitFullscreen).call(d);
    else { const r = (e.requestFullscreen || e.webkitRequestFullscreen).call(e); if (r) r.catch(() => {}); }
  };

  /* ── settings ── */
  const panel = $('panel');
  const openPanel = on => { panel.hidden = !on; $('set').setAttribute('aria-expanded', on); };
  $('set').onclick = () => openPanel(panel.hidden);
  const release = () => { panel.classList.remove('held'); for (const l of panel.children) l.classList.remove('now'); };
  for (const [id, key] of SLIDERS) {
    const s = $(id);
    s.oninput = () => h.param(key, +s.value);
    s.onpointerdown = () => { panel.classList.add('held'); s.parentElement.classList.add('now'); };
    s.onpointerup = s.onpointercancel = s.onblur = release;
  }
  addEventListener('pointerup', release);
  const skyButtons = [...$('sky').children];
  const showSky = v => skyButtons.forEach(b => b.setAttribute('aria-pressed', b.dataset.sky === v));
  skyButtons.forEach(b => { b.onclick = () => { showSky(b.dataset.sky); h.param('sky', b.dataset.sky); }; });

  /* ── compare slider; a plain tap on the painting closes the settings ── */
  $('cmp').onclick = () => h.compare();
  let split = -1;
  const drag = e => {
    if (e.type === 'pointerdown' && !panel.hidden) { openPanel(false); return; }
    if (split < 0 || !(e.buttons || e.type === 'pointerdown')) return;
    const r = cv.getBoundingClientRect();
    h.split(Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)));
  };
  $('stage').onpointerdown = drag; $('stage').onpointermove = drag;
  function setSplit(v) {
    split = v;
    const on = v >= 0, s = $('split'); s.hidden = !on; $('cmp').setAttribute('aria-pressed', on);
    if (on) { const r = cv.getBoundingClientRect(); s.style.left = r.left + v * r.width + 'px'; s.style.top = r.top + 'px'; s.style.bottom = innerHeight - r.bottom + 'px'; }
  }

  /* ── toast, clock ── */
  let tt;
  function toast(text, ms = 3500) {
    clearTimeout(tt); $('toast').textContent = text || ''; $('toast').hidden = !text;
    if (text) tt = setTimeout(() => { $('toast').hidden = true; }, ms);
  }
  const clockText = s => { s |= 0; return (s / 60 | 0) + ':' + String(s % 60).padStart(2, '0'); };

  /* ── scene recognition chip ── */
  let segT, seg = null, live = false;
  function showSeg(now) {                       // now = a fresh status (not just the bar appearing)
    clearTimeout(segT);
    const c = $('seg'), st = seg && seg.state, off = st === 'off';
    $('segRow').hidden = !off; $('segRetry').hidden = !off;
    if (!live || !(st === 'loading' || off || (st === 'ready' && now && !c.hidden))) { c.hidden = true; return; }
    if (st === 'loading') $('segText').textContent = 'Učím sa rozoznávať scénu…' + (seg.progress == null ? '' : ' ' + Math.round(Math.max(0, Math.min(1, seg.progress)) * 100) + ' %');
    else if (off) $('segText').textContent = 'Rozpoznávanie scény je vypnuté';
    else $('segText').textContent = 'Scénu už poznám';
    c.hidden = false;
    if (st === 'ready') segT = setTimeout(() => { c.hidden = true; }, 1000);
    // the notice must not sit on the painting for ever: the retry button stays available in the settings panel
    if (off) segT = setTimeout(() => { c.hidden = true; }, 12000);
  }

  /* ── result dialog (v1 save / share logic) ── */
  let file = null, url = null, isVideo = false, shareable = false, dl = null;
  if (FRAMED && self.claude && self.claude.use) self.claude.use('downloads').then(d => { dl = d; if ($('out').open) actions(); }).catch(() => {});
  function actions() {
    // iPhone: only the system sheet leads to Photos. Android and desktop: the file is downloaded directly.
    const toPhotos = share.IS_IOS && shareable;
    $('save').textContent = toPhotos ? 'Uložiť do Fotiek' : 'Uložiť';
    $('share').hidden = !shareable || toPhotos;
    $('save').hidden = FRAMED && !dl && !shareable;
    note(toPhotos ? (isVideo ? 'V ponuke, ktorá sa otvorí, ťukni na „Uložiť video“.' : 'V ponuke, ktorá sa otvorí, ťukni na „Uložiť obrázok“.')
      : $('save').hidden ? 'V tomto náhľade sa ukladať nedá. Otvor appku na jej vlastnej adrese.' : '');
  }
  function note(t) { $('hint').textContent = t; $('hint').hidden = !t; }
  function showResult(f, { hasAudio = false } = {}) {
    if (url) URL.revokeObjectURL(url);
    file = f; url = URL.createObjectURL(f); isVideo = !f.type.startsWith('image/');
    const m = document.createElement(isVideo ? 'video' : 'img');
    if (isVideo) {
      m.muted = m.loop = m.autoplay = m.controls = m.playsInline = true; m.setAttribute('playsinline', ''); m.setAttribute('muted', '');
      if (hasAudio) m.onvolumechange = () => h.previewSound(!m.muted && m.volume > 0);   // do not play two musics at once
    } else m.alt = 'Tvoja maľba';
    m.src = url; $('media').replaceChildren(m);
    shareable = false; try { shareable = !FRAMED && !!share.canShare(f); } catch (e) { /* not shareable */ }
    actions(); toast('');
    if (!$('out').open) { $('out').showModal(); h.dialog(true); }
  }
  const savedNote = () => note(share.IS_IOS ? 'Súbor nájdeš v appke Súbory, v priečinku Stiahnuté.' : 'Uložené medzi stiahnuté súbory.');
  const download = () => { share.downloadFile(file); savedNote(); };
  // Called straight from the tap with a finished file: otherwise iOS refuses to open the sheet.
  const doShare = () => Promise.resolve(share.shareFile(file)).then(r => {
    if (r === 'shared') note('Hotovo.'); else if (r === 'downloaded') savedNote();
    else actions();                              // 'cancelled': nothing was saved, show the instructions again
  }).catch(e => { if (e.name !== 'AbortError') download(); });
  $('share').onclick = doShare;
  $('save').onclick = () => {
    if (dl) dl.save({ filename: file.name, data: file }).then(() => note('Uložené.')).catch(() => note('Uloženie neprebehlo. Skús to ešte raz.'));
    else if (share.IS_IOS && shareable) doShare(); else download();
  };
  $('close').onclick = () => $('out').close();
  $('out').onclose = () => { $('media').replaceChildren(); h.dialog(false); };

  return {
    toast, setSplit, showResult,
    setShare(s) { share = s; },
    ready(ok = true) { $('go').disabled = !ok; },
    busy(on) { $('go').disabled = on; $('go').textContent = on ? 'Zapínam…' : 'Zapnúť kameru'; },
    /** Back to the start screen; text = the reason (empty = none). */
    home(text) {
      live = false; $('msg').textContent = text || ''; $('msg').hidden = !text;
      $('start').hidden = false; $('bar').hidden = true; $('fs').hidden = true; openPanel(false); showSeg();
    },
    live(kind) {
      live = true; $('msg').hidden = true; $('start').hidden = true; $('bar').hidden = false;
      $('fs').hidden = !(document.fullscreenEnabled || document.webkitFullscreenEnabled);
      $('flip').style.visibility = kind === 'cam' ? 'visible' : 'hidden'; showSeg();
    },
    setParams(p) { for (const [id, key] of SLIDERS) $(id).value = p[key]; showSky(p.sky); },
    setMusic(on) { $('mus').setAttribute('aria-pressed', !!on); },
    setSeg(s) { seg = s; showSeg(true); },
    shotBusy(on) { $('shot').disabled = on; },
    noVideo() { mode(false); $('modes').hidden = true; },
    recording(on) {
      $('shot').classList.toggle('rec', on); $('shot').setAttribute('aria-label', on ? 'Zastaviť nahrávanie' : video ? 'Nahrávať video' : 'Odfotiť');
      $('clock').hidden = !on; if (on) $('clock').textContent = '0:00';
    },
    clock(s) { $('clock').textContent = clockText(s); },
    get video() { return video; },
  };
}
