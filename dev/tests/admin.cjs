// Test of the admin cheat panel (js/admin.js) on a local server, where ?admin turns it on:
//   the panel, speed x2, rivals stopped, infinite items, an item from the panel, invincible, finishing the race;
//   and no panel without ?admin.
// usage: node dev/tests/admin.cjs [out-dir]   (with `node dev/serve.mjs 8099` running)
const { chromium } = require('playwright');
const path = require('path');
const OUT = process.argv[2] || '.';
(async () => {
  const b = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--autoplay-policy=no-user-gesture-required'] });
  const logs = [];
  const fail = (m) => logs.push('FAIL: ' + m);
  const open = async (query) => {
    const p = await b.newPage({ viewport: { width: 1280, height: 720 } });
    p.on('console', (m) => { if (m.type() === 'error' && !/ReadPixels|no image data|404/.test(m.text())) logs.push('console: ' + m.text()); });
    p.on('pageerror', (e) => logs.push('PAGEERROR: ' + e.message + '\n' + e.stack));
    await p.goto('http://localhost:8099/games/fumoracing/' + query);
    for (let i = 0; i < 80; i++) { if (await p.evaluate(() => !document.querySelector('#tap').hidden || !!window.__ready)) break; await p.waitForTimeout(500); }
    await p.mouse.click(640, 360); await p.waitForTimeout(400);
    for (let i = 0; i < 40 && !(await p.evaluate(() => !!window.__ready)); i++) await p.waitForTimeout(500);
    await p.evaluate(() => window.__app.toMenu('main')); await p.waitForTimeout(2500);
    return p;
  };

  // without ?admin: no panel
  let p = await open('');
  if (await p.evaluate(() => !!document.querySelector('.admbtn'))) fail('the panel is offered without ?admin');
  await p.close();

  p = await open('?admin');
  const st = () => p.evaluate(() => window.__app.state);
  const key = async (k, wait = 900) => { await p.keyboard.press(k); await p.waitForTimeout(wait); };
  const until = async (f, ms = 30000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await p.evaluate(f)) return true; await p.waitForTimeout(250); } return false; };
  if (!(await p.evaluate(() => !!document.querySelector('.admbtn')))) fail('no panel with ?admin');
  // open it (the ` key), set the cheats through its controls
  await key('Backquote', 500);
  const setRange = (i, v) => p.evaluate(([i, v]) => { const r = document.querySelectorAll('.adm input[type=range]')[i]; r.value = v; r.dispatchEvent(new Event('input', { bubbles: true })); }, [i, v]);
  await setRange(0, 2); await setRange(1, 0);
  for (const i of [0, 1]) await p.click(`.adm .ck >> nth=${i}`);   // infinite items, invincible
  const menuItemsOff = await p.evaluate(() => [...document.querySelectorAll('.adm .items button')].every((x) => x.disabled));
  if (!menuItemsOff) fail('the item buttons are on outside a race');
  await p.screenshot({ path: path.join(OUT, 'admin_menu.png') });
  console.log('cheats', JSON.stringify(await p.evaluate(() => window.__app.admin && window.__app.admin.on)));
  await key('Backquote', 500);
  // Race! -> Quick Race -> selections -> race (waiting out each transition: software WebGL is slow)
  const idle = () => until(() => !window.__app.busy, 20000);
  await idle(); await key('KeyZ', 1500); await idle(); await key('ArrowDown', 800); await idle(); await key('KeyZ', 300);
  await until(() => window.__app.state === 'select', 20000); await p.waitForTimeout(1500);
  for (let i = 0; i < 8 && (await st()) === 'select'; i++) { await idle(); await key('KeyZ', 1600); }
  if (!(await until(() => window.__app.state === 'race', 90000)) || !(await until(() => window.__race && window.__race.state !== 'countdown', 90000))) {
    await p.screenshot({ path: path.join(OUT, 'admin_fail.png') });
    fail('the race did not start (state ' + (await st()) + ')'); console.log(logs.join('\n')); await b.close(); process.exit(1);
  }
  await p.keyboard.down('KeyZ');
  // drive: the top speed is twice the normal one (87 m/s); the rivals stay on the grid
  let top = 0;
  for (let t0 = Date.now(); Date.now() - t0 < 14000;) { top = Math.max(top, await p.evaluate(() => window.__race.player.speed)); await p.waitForTimeout(300); }
  const rivals = await p.evaluate(() => Math.max(...window.__race.karts.filter((k) => !k.isPlayer).map((k) => Math.abs(k.speed))));
  console.log('top speed', top.toFixed(1), 'm/s; fastest rival', rivals.toFixed(2), 'm/s');
  if (!(top > 110)) fail('speed x2: top speed ' + top);
  if (!(rivals < 0.5)) fail("rivals' speed 0: a rival drives at " + rivals);
  // an item from the panel; it stays after use
  await key('Backquote', 400);
  await p.click('.adm .items button[title="Bomb"]');
  await p.waitForTimeout(300);
  await p.screenshot({ path: path.join(OUT, 'admin_race.png') });
  await key('Backquote', 400);
  const given = await p.evaluate(() => window.__race.player.item);
  await key('Space', 800);
  const kept = await p.evaluate(() => ({ item: window.__race.player.item, cheated: window.__race.cheated }));
  console.log('given', given, 'after use', JSON.stringify(kept));
  if (given !== 'Bomb') fail('the panel did not give the item: ' + given);
  if (kept.item !== 'Bomb') fail('infinite items: the item is gone after use');
  if (!kept.cheated) fail('the race is not marked as cheated');
  // invincible
  const hit = await p.evaluate(() => { const P = window.__race.player; return { damage: window.__race.damage(P), spin: P.spin, hit: P.hit() }; });
  if (hit.damage !== false || hit.hit !== false || hit.spin > 0) fail('invincible: ' + JSON.stringify(hit));
  await p.keyboard.up('KeyZ');
  // finish the race from the panel: results follow
  await key('Backquote', 400);
  await p.click('.adm .acts button >> nth=0');
  await key('Backquote', 400);
  if (!(await until(() => window.__app.state === 'results', 30000))) fail('no results after finishing from the panel');
  else { await p.waitForTimeout(2500); await p.screenshot({ path: path.join(OUT, 'admin_results.png') }); }
  const fin = await p.evaluate(() => ({ state: window.__app.state, place: window.__race && window.__race.player.rank }));
  console.log('finished', JSON.stringify(fin));
  console.log(logs.join('\n') || 'ok');
  await b.close();
  process.exit(logs.some((l) => /PAGEERROR|FAIL/.test(l)) ? 1 : 0);
})();
