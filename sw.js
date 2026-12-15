// Service worker (A5). tools/build.py replaces the three constants. Shell: network first, so a new version arrives at once, cache
// when there is no (or a very slow) signal. models/, vendor/, audio/: cache first, kept across versions as long as the content hash is the same.
const BUILD = "c792bbcc05", SHELL = ["./","css/app.css","icon-192.png","js/app.js","js/audio/music.js","js/camera.js","js/capture/photo.js","js/capture/quality.js","js/capture/recorder.js","js/capture/share.js","js/capture/tap.worklet.js","js/contract.js","js/engine/gl.js","js/engine/index.js","js/engine/shaders.js","js/engine/skyworld.js","js/perception/geom.js","js/perception/heur.js","js/perception/seg.js","js/perception/seg.worker.js","js/perception/skyfix.js","js/perception/track.js","js/styles/vangogh.js","js/ui.js","manifest.webmanifest"], HEAVY = {"audio/F1.plk.a.m4a":"528d224b0203","audio/F1.plk.b.m4a":"d8b4452648f5","audio/F1.solo.a.m4a":"40bff77977a5","audio/F1.solo.b.m4a":"c2b2293b5668","audio/F1.str.a.m4a":"9b3028b866ed","audio/F1.str.b.m4a":"8bf8880931dc","audio/F2.plk.a.m4a":"723903f93ebf","audio/F2.plk.b.m4a":"60e931da05af","audio/F2.solo.a.m4a":"5200cda552e9","audio/F2.solo.b.m4a":"71c28f9797c9","audio/F2.str.a.m4a":"4db2d4bf8ee6","audio/F2.str.b.m4a":"5123227ac1b1","audio/F4.plk.a.m4a":"3abdb2996ad4","audio/F4.plk.b.m4a":"842acb41ec46","audio/F4.solo.a.m4a":"d1b588c70684","audio/F4.solo.b.m4a":"6d684c49594e","audio/F4.str.a.m4a":"f8c06f8df8f3","audio/F4.str.b.m4a":"10b523f048ff","audio/L1.plk.a.m4a":"51aad09f3319","audio/L1.plk.b.m4a":"2a409e2d964c","audio/L1.solo.a.m4a":"bb532ebe1cea","audio/L1.solo.b.m4a":"758c4ef4c424","audio/L1.str.a.m4a":"f4dd8cf57040","audio/L1.str.b.m4a":"cab9a4fc69d6","audio/P1.plk.a.m4a":"f33ecc4facfe","audio/P1.plk.b.m4a":"cc77db265006","audio/P1.solo.a.m4a":"635f2fe7f6c7","audio/P1.solo.b.m4a":"d7b550d1a742","audio/P1.str.a.m4a":"8c9f820f6878","audio/P1.str.b.m4a":"abb44543229d","audio/S1.plk.a.m4a":"c287e2780fb8","audio/S1.plk.b.m4a":"bb29dfcfb132","audio/S1.solo.a.m4a":"7503b1e2aedd","audio/S1.solo.b.m4a":"6d01b8686082","audio/S1.str.a.m4a":"54fd72fc058f","audio/S1.str.b.m4a":"68e6fdda4fce","audio/S2.plk.a.m4a":"b62ebd02c4b3","audio/S2.plk.b.m4a":"242c404eb98a","audio/S2.solo.a.m4a":"8c97c8a55711","audio/S2.solo.b.m4a":"bfb56f7262ca","audio/S2.str.a.m4a":"a2d201f34056","audio/S2.str.b.m4a":"b03cc0f55983","audio/bed.airy.m4a":"a23f068e1c89","audio/bed.dark.m4a":"ec7b586394f8","audio/bed.trem.m4a":"9103952fbcfa","audio/manifest.json":"b17286cd5f9d","models/seg12.onnx":"483bac1fb158","vendor/mediabunny/mediabunny.min.mjs":"d531d133181d","vendor/ort/ort-wasm-simd-threaded.mjs":"745eb7c0ce6f","vendor/ort/ort-wasm-simd-threaded.wasm":"207d02be4591","vendor/ort/ort.wasm.min.mjs":"f53ed4792e75"};
const ROOT = new URL('./', self.location).href, C = 'hviezdna-noc-' + BUILD, H = 'hviezdna-noc-velke', SLOW = 4000;
const heavyKey = p => ROOT + p + '?v=' + HEAVY[p];
let slowUntil = 0;                                  // page came from the cache -> its scripts too for a while, never half old, half new

self.addEventListener('install', e => e.waitUntil(caches.open(C).then(c => Promise.all(SHELL.map(async p => {
  const r = await fetch(ROOT + p, { cache: 'no-cache' }); if (!r.ok) throw Error(p); await c.put(ROOT + p, r);
}))).then(() => self.skipWaiting())));

self.addEventListener('activate', e => e.waitUntil((async () => {
  for (const k of await caches.keys()) if (k !== C && k !== H && k.startsWith('hviezdna-noc')) await caches.delete(k);
  const h = await caches.open(H), ok = new Set(Object.keys(HEAVY).map(heavyKey));
  for (const r of await h.keys()) if (!ok.has(r.url)) await h.delete(r);
  await self.clients.claim();
})()));

self.addEventListener('message', e => {
  const want = e.data && e.data.warm; if (!want) return;
  e.waitUntil((async () => { const h = await caches.open(H);
    for (const p in HEAVY) if (want.some(w => p.startsWith(w)) && !await h.match(heavyKey(p))) await store(h, p, await fetch(ROOT + p)).catch(() => {}); })().catch(() => {}));
});
const store = (h, p, r) => (r.status === 200 ? h.put(heavyKey(p), r) : Promise.resolve());   // put() rejects when the body breaks off, nothing is stored then

self.addEventListener('fetch', e => {
  const q = e.request; if (q.method !== 'GET' || !q.url.startsWith(ROOT)) return;
  const p = decodeURIComponent(new URL(q.url).pathname.slice(new URL(ROOT).pathname.length));
  e.respondWith(p in HEAVY ? heavy(e, q, p) : shell(e, q, p || './'));
});

async function heavy(e, q, p) {
  const h = await caches.open(H), hit = await h.match(heavyKey(p)), range = q.headers.get('range');
  if (hit) return range ? slice(hit, range) : hit;
  const r = await fetch(q);
  if (!range && r.status === 200) { const k = r.clone(); e.waitUntil(store(h, p, k).catch(() => {})); }
  return r;
}
async function slice(r, range) {
  const b = await r.blob(), m = /^bytes=(\d*)-(\d*)$/.exec(range.trim()), n = b.size;
  let a = 0, z = n - 1;
  if (m && m[1]) { a = +m[1]; if (m[2]) z = Math.min(+m[2], n - 1); } else if (m && m[2]) a = Math.max(0, n - +m[2]);
  else return new Response(b, { status: 200, headers: r.headers });
  if (a > z) return new Response(null, { status: 416, headers: { 'Content-Range': 'bytes */' + n } });
  return new Response(b.slice(a, z + 1), { status: 206, headers: { 'Content-Type': r.headers.get('Content-Type') || 'application/octet-stream', 'Content-Range': `bytes ${a}-${z}/${n}`, 'Content-Length': String(z - a + 1), 'Accept-Ranges': 'bytes' } });
}

async function shell(e, q, p) {
  const c = await caches.open(C), key = ROOT + p, cached = () => c.match(key);
  const nav = q.mode === 'navigate';
  if (nav) slowUntil = 0; else if (Date.now() < slowUntil) { const r = await cached(); if (r) return r; }
  const net = fetch(q.url, { cache: 'no-cache' });
  e.waitUntil(net.then(r => r.ok && !r.redirected ? c.put(key, r.clone()) : 0).catch(() => {}));
  let timer; const late = new Promise(ok => { timer = setTimeout(ok, SLOW, null); });
  const r = await Promise.race([net.then(x => x.clone(), () => null), late]); clearTimeout(timer);
  if (r && r.status < 500) return r;
  const old = await cached(); if (old) { slowUntil = Date.now() + 15000; return old; }
  return r || net;
}
