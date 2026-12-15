// Tiny static server for local testing:  node dev/serve.mjs [port] [--relay <coop-relay.cjs>]
// Serves the repo root; /sdk/nene.js is answered with an empty stub so games run outside the launcher.
// --relay attaches nenecookie's co-op relay (server/coop-relay.cjs of nothing-repo, with the quick match patch
// from server-patches/ for Quick Match) at /coop-relay, for online races between local browser tabs.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.webp': 'image/webp', '.png': 'image/png', '.svg': 'image/svg+xml', '.ogg': 'audio/ogg', '.mp3': 'audio/mpeg', '.gz': 'application/gzip', '.bin': 'application/octet-stream' };
const args = process.argv.slice(2);
const ri = args.indexOf('--relay'), relay = ri >= 0 ? path.resolve(args.splice(ri, 2)[1] || '') : null;
const port = Number(args[0]) || 8099;
const server = http.createServer((req, res) => {
  let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  if (p === '/sdk/nene.js') { res.writeHead(200, { 'Content-Type': 'text/javascript' }); return res.end('/* stub */'); }
  if (p.endsWith('/')) p += 'index.html';
  const f = path.join(root, p);
  if (!f.startsWith(root) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.writeHead(404); return res.end('not found'); }
  res.writeHead(200, { 'Content-Type': types[path.extname(f)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
  fs.createReadStream(f).pipe(res);
});
if (relay) { createRequire(import.meta.url)(relay).attach(server, { path: '/coop-relay' }); console.log('relay at /coop-relay:', relay); }
server.listen(port, () => console.log(`http://localhost:${port}/games/fumoracing/`));
