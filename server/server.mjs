// Touhou Fumo Racing on its own server, without nenecookie:  node server.mjs [port]
// Serves the game at /play/, a start page with the player's name at /, and the online relay (rooms, quick match)
// at /coop-relay. Needs Node.js 18 or newer and nothing else.
//   PORT (default 8080), HOST (default 0.0.0.0: every network), TRUST_PROXY=true behind nginx, Caddy or Cloudflare
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
// next to this file (the zip), or in this repository
const GAME = [path.join(HERE, 'fumoracing'), path.join(HERE, '..', 'games', 'fumoracing')].find((d) => fs.existsSync(path.join(d, 'index.html')));
if (!GAME) { console.error('The game folder "fumoracing" is missing: it belongs next to server.mjs.'); process.exit(1); }
const port = Number(process.argv[2] || process.env.PORT) || 8080, host = process.env.HOST || '0.0.0.0';
const trustProxy = /^(1|true|yes|on)$/i.test(process.env.TRUST_PROXY || '');

const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8', '.webp': 'image/webp', '.png': 'image/png', '.ttf': 'font/ttf', '.m4a': 'audio/mp4', '.mp3': 'audio/mpeg', '.ogg': 'audio/ogg',
  '.gz': 'application/gzip',   // (the game unpacks its .gz files itself)
};
const SQUEEZE = new Set(['.html', '.js', '.css', '.json', '.txt', '.ttf']);
const squeezed = new Map();    // file -> { tag, body }

// the part of nenecookie's launcher that the game uses: here only the player's name, from the start page
const SDK = `(() => {
  let n = ''; try { n = localStorage.getItem('fumoracing.name') || ''; } catch { /* no storage */ }
  const user = n ? { username: n } : null, none = () => {};
  window.Nene = { inLauncher: false, user, ready: Promise.resolve(user), onSave: none, onLoad: none, onVisibility: none, quit() { location.href = '/'; } };
})();`;

const START = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta name="theme-color" content="#17121a"><title>Touhou Fumo Racing</title><link rel="icon" href="/play/icon.png">
<style>
@font-face { font-family: Alphakind; src: url(/play/assets/fonts/Alphakind.ttf); }
* { box-sizing: border-box; } html, body { height: 100%; margin: 0; }
body { display: grid; place-items: center; padding: 16px; background: #17121a; color: #fff; font: 16px "Alphakind", "Trebuchet MS", system-ui, sans-serif; }
form { display: flex; align-items: center; gap: 24px; max-width: 100%; }
img { width: min(168px, 32vw, 60vh); border-radius: 20px; display: block; }
h1 { font-size: 26px; font-weight: 400; margin: 0 0 14px; } label { display: block; margin-bottom: 6px; opacity: .75; }
input, button { font: inherit; height: 46px; border-radius: 10px; border: 0; width: 100%; }
input { padding: 0 14px; background: #2b2330; color: #fff; font-size: 18px; } input::placeholder { color: #fff; opacity: .4; }
button { margin-top: 10px; background: #e8403a; color: #fff; font-size: 20px; cursor: pointer; } button:hover { background: #f4544e; }
input:focus-visible, button:focus-visible { outline: 3px solid #ffd257; outline-offset: 2px; }
</style></head><body>
<form><img src="/play/icon.png" alt=""><div><h1>Touhou Fumo Racing</h1>
<label for="n">Your name (others see it online)</label><input id="n" maxlength="16" autocomplete="nickname" spellcheck="false" placeholder="Player">
<button>Play</button></div></form>
<script>
const n = document.getElementById('n'); try { n.value = localStorage.getItem('fumoracing.name') || ''; } catch { /* no storage */ }
document.querySelector('form').addEventListener('submit', (e) => { e.preventDefault(); try { localStorage.setItem('fumoracing.name', n.value.trim()); } catch { /* no storage */ } location.href = '/play/'; });
</script></body></html>`;

function text(res, status, type, body, head = {}) {
  res.writeHead(status, { 'Content-Type': type, 'Content-Length': Buffer.byteLength(body), 'Cache-Control': 'no-cache', ...head }); res.end(res.req.method === 'HEAD' ? undefined : body);
}

function serve(req, res) {
  const plain = (status, s, head) => text(res, status, TYPES['.txt'], s, head);
  if (req.method !== 'GET' && req.method !== 'HEAD') return plain(405, 'Method not allowed', { Allow: 'GET, HEAD' });
  let p; try { p = decodeURIComponent(req.url.split(/[?#]/)[0]); } catch { return plain(400, 'Bad address'); }
  if (p === '/') return text(res, 200, TYPES['.html'], START);
  if (p === '/sdk/nene.js') return text(res, 200, TYPES['.js'], SDK);
  if (p === '/play') return plain(302, '', { Location: '/play/' });
  if (!p.startsWith('/play/') || p.includes('\0') || p.split(/[\\/]/).some((s) => s.startsWith('.'))) return plain(404, 'Not found');
  const f = path.join(GAME, p === '/play/' ? 'index.html' : p.slice(6));
  if (!f.startsWith(GAME + path.sep)) return plain(404, 'Not found');
  fs.stat(f, (err, st) => {
    if (err || !st.isFile()) return plain(404, 'Not found');
    const ext = path.extname(f).toLowerCase(), tag = `"${st.size.toString(36)}-${Math.round(st.mtimeMs).toString(36)}"`;
    // models, pictures and sounds may be kept for a week; everything else is checked at every start, so edits show at once
    const head = { 'Content-Type': TYPES[ext] || 'application/octet-stream', ETag: tag, 'Cache-Control': p.startsWith('/play/assets/') && ext !== '.json' ? 'public, max-age=604800' : 'no-cache' };
    if (SQUEEZE.has(ext)) head.Vary = 'Accept-Encoding';
    if ((req.headers['if-none-match'] || '').includes(tag)) { res.writeHead(304, head); return res.end(); }
    if (SQUEEZE.has(ext) && /\bgzip\b/.test(req.headers['accept-encoding'] || '')) {
      const send = (body) => { res.writeHead(200, { ...head, 'Content-Encoding': 'gzip', 'Content-Length': body.length }); res.end(req.method === 'HEAD' ? undefined : body); };
      const hit = squeezed.get(f); if (hit && hit.tag === tag) return send(hit.body);
      return fs.readFile(f, (e, raw) => (e ? plain(500, 'Read error') : zlib.gzip(raw, (e2, body) => { if (e2) return plain(500, 'Read error'); squeezed.set(f, { tag, body }); send(body); })));
    }
    let from = 0, to = st.size - 1, status = 200; head['Accept-Ranges'] = 'bytes';
    const r = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
    if (r && (r[1] || r[2])) {
      if (r[1]) { from = Number(r[1]); if (r[2]) to = Math.min(to, Number(r[2])); } else from = Math.max(0, st.size - Number(r[2]));
      if (from > to) { res.writeHead(416, { 'Content-Range': `bytes */${st.size}` }); return res.end(); }
      status = 206; head['Content-Range'] = `bytes ${from}-${to}/${st.size}`;
    }
    head['Content-Length'] = to - from + 1; res.writeHead(status, head);
    if (req.method === 'HEAD' || !st.size) return res.end();
    const s = fs.createReadStream(f, { start: from, end: to }); s.on('error', () => res.destroy()); res.on('close', () => s.destroy()); s.pipe(res);
  });
}

const server = http.createServer((req, res) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  try { serve(req, res); } catch (e) { console.error(e); if (!res.headersSent) res.writeHead(500); res.end(); }
});
// online races: pages of this site only
createRequire(import.meta.url)('./coop-relay.cjs').attach(server, {
  path: '/coop-relay', trustProxy,
  authorize: ({ headers: h }) => {
    try { return !h.origin || [h.host, trustProxy && h['x-forwarded-host']].includes(new URL(h.origin).host); } catch { return false; }
  },
});
server.on('error', (e) => {
  console.error(e.code === 'EADDRINUSE' ? `Port ${port} is in use. Start with another one, for example: node server.mjs ${port + 1}` : e.message); process.exit(1);
});
server.listen(port, host, () => {
  console.log(`Touhou Fumo Racing is running.\n  on this computer:  http://localhost:${port}/`);
  if (host === '0.0.0.0' || host === '::') for (const a of Object.values(os.networkInterfaces()).flat()) if (a.family === 'IPv4' && !a.internal) console.log(`  on your network:   http://${a.address}:${port}/`);
  console.log('Stop it with Ctrl+C.');
});
for (const s of ['SIGINT', 'SIGTERM']) process.on(s, () => process.exit(0));
