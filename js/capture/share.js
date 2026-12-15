// share.js — saving and sharing of finished files (v1 logic).
// On iPhone the only road into Photos is the system share sheet, and iOS opens it only straight from a tap with the
// file already built. So shareFile() calls navigator.share synchronously: never await anything before calling it.
export const IS_IOS = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const FRAMED = self !== top;

const z = n => String(n).padStart(2, '0');
/** hviezdna-noc-YYYYMMDD-HHMMSS.<ext> in local time. */
export function fileName(ext, d = new Date()) {
  return 'hviezdna-noc-' + d.getFullYear() + z(d.getMonth() + 1) + z(d.getDate()) + '-' + z(d.getHours()) + z(d.getMinutes()) + z(d.getSeconds()) + '.' + ext;
}

export function canShare(file) {
  try { return !FRAMED && !!navigator.share && !!navigator.canShare && navigator.canShare({ files: [file] }); } catch (e) { return false; }
}

/** Call directly from a tap. Resolves 'shared' | 'cancelled' | 'downloaded'; never rejects.
 *  Only `files` is passed: with a title or text iOS hides "Save Video" / "Save Image". */
export function shareFile(file) {
  let p;
  try { p = navigator.share({ files: [file] }); } catch (e) { p = Promise.reject(e); }
  return p.then(() => 'shared', e => {
    if (e && e.name === 'AbortError') return 'cancelled';
    downloadFile(file);
    return 'downloaded';
  });
}

export function downloadFile(file) {
  const url = URL.createObjectURL(file), a = document.createElement('a');
  a.href = url; a.download = file.name; a.target = '_self';
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);   // the browser reads the blob after the click returns
}
