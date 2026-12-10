// usage: node play.cjs <track> <outprefix> [w] [h] [touch=0|1] [raceSeconds]
const { chromium, devices } = require('playwright');
(async () => {
  const [track='purplefield', pre, w=1280, h=720, touch='0', secs='8'] = process.argv.slice(2);
  const b = await chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--autoplay-policy=no-user-gesture-required'] });
  const ctx = await b.newContext({ viewport: { width: +w, height: +h }, hasTouch: touch==='1', isMobile: touch==='1', deviceScaleFactor: 1 });
  const p = await ctx.newPage();
  const logs = [];
  p.on('console', (m) => { if (m.type()!=='log' || /error|fail/i.test(m.text())) logs.push(m.type() + ': ' + m.text().slice(0,300)); });
  p.on('pageerror', (e) => logs.push('PAGEERROR: ' + e.message + '\n' + (e.stack||'').split('\n').slice(0,4).join('\n')));
  await p.goto('http://localhost:8099/games/fumoracing/index.html');
  try { await p.waitForFunction('window.__ready', null, { timeout: 90000 }); } catch (e) { logs.push('timeout ready'); }
  await p.waitForTimeout(600);
  await p.screenshot({ path: pre + '_1title.png' });
  const tap = async (sel) => { const el = await p.$(sel); if (!el) { logs.push('missing '+sel); return; } await (touch==='1' ? el.tap() : el.click()); await p.waitForTimeout(400); };
  await tap('.btn.primary');            // PLAY
  await p.screenshot({ path: pre + '_2char.png' });
  await tap('.foot .btn.primary');      // Next
  await p.screenshot({ path: pre + '_3track.png' });
  await tap(`.tcard[data-id="${track}"]`);
  const t0 = Date.now();
  await tap('.foot .btn.primary');      // START
  try { await p.waitForFunction('window.__race', null, { timeout: 120000 }); } catch (e) { logs.push('timeout race'); }
  logs.push('load ms ' + (Date.now()-t0));
  await p.waitForTimeout(5500);         // countdown
  await p.screenshot({ path: pre + '_4go.png' });
  if (touch !== '1') await p.keyboard.down('ArrowUp'); else await p.evaluate(()=>{});
  await p.waitForTimeout(+secs*1000);
  const st = await p.evaluate(() => { const r = window.__race; const k = r.player; return { state: r.state, pos: k.pos.toArray().map(v=>+v.toFixed(1)), speed: +k.speed.toFixed(1), lap: k.lap, rank: k.rank, prog: +k.progress.toFixed(1), surface: k.surface }; });
  logs.push('state ' + JSON.stringify(st));
  await p.screenshot({ path: pre + '_5race.png' });
  console.log(logs.slice(0, 30).join('\n'));
  await b.close();
})();
