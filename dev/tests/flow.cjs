// Smoke test of the whole flow with the original keys:
//   menu -> Race! -> Quick Race (or Custom Race) / Time Trials -> character, vehicle, skin -> cup -> circuit
//   -> loading -> countdown -> driving -> pause / resume
// usage: node dev/tests/flow.cjs [quick|custom|tt] [out-dir]   (with `node dev/serve.mjs 8099` running)
// Software WebGL is slow (a few frames per second), hence the long waits.
const { chromium } = require('playwright');
const path = require('path');
const MODE = process.argv[2] || 'quick';
const OUT = process.argv[3] || '.';
(async () => {
  const b = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--autoplay-policy=no-user-gesture-required'] });
  const p = await b.newPage({ viewport: { width: 1280, height: 720 } });
  const logs = [];
  p.on('console', (m) => { if (m.type() === 'error' && !/ReadPixels|no image data/.test(m.text())) logs.push('console: ' + m.text()); });
  p.on('pageerror', (e) => logs.push('PAGEERROR: ' + e.message + '\n' + e.stack));
  await p.goto('http://localhost:8099/games/fumoracing/');
  for (let i = 0; i < 80; i++) { if (await p.evaluate(() => !document.querySelector('#tap').hidden || !!window.__ready)) break; await p.waitForTimeout(500); }
  await p.mouse.click(640, 360);
  await p.waitForTimeout(400);
  await p.evaluate(() => window.__app.toMenu('main')); // skip the splash
  await p.waitForTimeout(2500);
  const st = () => p.evaluate(() => window.__app.state);
  let n = 0;
  const shot = async (tag) => { n++; await p.screenshot({ path: path.join(OUT, `f${String(n).padStart(2, '0')}_${tag}.png`) }); console.log(n, tag, await st()); };
  const key = async (k, wait = 900) => { await p.keyboard.press(k); await p.waitForTimeout(wait); };
  const until = async (s, ms = 30000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if ((await st()) === s) return true; await p.waitForTimeout(250); } return false; };
  await shot('menu');
  if (MODE === 'tt') { await key('ArrowDown', 1200); await shot('tt_hl'); await key('KeyZ', 1500); }
  else {
    await key('KeyZ', 4000); await shot('race_menu');
    if (MODE === 'quick') { await key('ArrowDown', 1500); await shot('quick_hl'); }
    if (MODE === 'custom') { await key('ArrowDown', 800); await key('ArrowDown', 1500); await shot('custom_hl'); }
    await key('KeyZ', 300);
  }
  await until('select', 8000); await p.waitForTimeout(1500); await shot('select');
  for (let i = 0; i < 8 && (await st()) === 'select'; i++) { await key('KeyZ', 1600); await shot('sel' + i); }
  await until('loading', 5000); await p.waitForTimeout(600); await shot('loading');
  if (!(await until('race', 60000))) logs.push('FAIL: the race did not start');
  await p.waitForTimeout(3000); await shot('countdown');
  await p.keyboard.down('KeyZ');
  // the countdown runs on game time, which software WebGL slows down: wait for the start, then drive a while
  for (let t0 = Date.now(); Date.now() - t0 < 60000 && (await p.evaluate(() => window.__race && window.__race.state)) !== 'racing';) await p.waitForTimeout(250);
  await p.waitForTimeout(4000); await shot('drive');
  const driving = await p.evaluate(() => (window.__race ? window.__race.player.speed : 0));
  if (!(driving > 5)) logs.push('FAIL: not driving (speed ' + driving + ')');
  await p.keyboard.down('ArrowLeft'); await p.waitForTimeout(1500); await p.keyboard.up('ArrowLeft'); await shot('steer');
  await p.keyboard.up('KeyZ');
  await key('Escape', 900); await shot('pause');
  await key('Escape', 900); await shot('resume');
  const info = await p.evaluate(() => { const r = window.__race; if (!r) return null; const P = r.player; return { state: r.state, speed: P.speed, rank: P.rank, lap: P.lap, lapTimes: P.lapTimes, karts: r.karts.length }; });
  console.log(JSON.stringify({ driving, ...info }));
  if (!info || info.state !== 'racing') logs.push('FAIL: the race is not running after pause / resume');
  console.log(logs.join('\n') || 'ok');
  await b.close();
  process.exit(logs.some((l) => /PAGEERROR|FAIL/.test(l)) ? 1 : 0);
})();
