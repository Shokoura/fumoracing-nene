// usage: node shot.cjs <url> <out.png> [w] [h] [wait-expr]
const { chromium } = require('playwright');
(async () => {
  const [url, out, w = 1280, h = 720] = process.argv.slice(2);
  const b = await chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
  const p = await b.newPage({ viewport: { width: +w, height: +h }, deviceScaleFactor: 1 });
  const logs = [];
  p.on('console', (m) => logs.push(m.type() + ': ' + m.text()));
  p.on('pageerror', (e) => logs.push('PAGEERROR: ' + e.message));
  await p.goto(url);
  try { await p.waitForFunction('window.__done', null, { timeout: 60000 }); } catch (e) { logs.push('timeout waiting __done'); }
  await p.waitForTimeout(500);
  await p.screenshot({ path: out });
  console.log(logs.slice(0, 20).join('\n'));
  await b.close();
})();
