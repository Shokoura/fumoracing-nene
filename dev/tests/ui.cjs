// screens on phone portrait + landscape: title, char, track, settings, pause
const { chromium } = require('playwright');
(async () => {
  const [w,h,pre]=process.argv.slice(2);
  const b = await chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
  const ctx = await b.newContext({ viewport: { width: +w, height: +h }, hasTouch: true, isMobile: true, deviceScaleFactor: 1 });
  const p = await ctx.newPage(); const logs=[]; p.on('pageerror', e=>logs.push('PAGEERROR '+e.message)); p.on('console',m=>{if(m.type()==='error')logs.push(m.text().slice(0,200))});
  await p.goto('http://localhost:8099/games/fumoracing/index.html');
  await p.waitForFunction('window.__ready',null,{timeout:90000}); await p.waitForTimeout(500);
  await p.screenshot({path:pre+'_title.png'});
  await (await p.$('.title .row .btn:not(.primary)')).tap(); await p.waitForTimeout(400); await p.screenshot({path:pre+'_settings.png'});
  await (await p.$('.panel .btn.primary')).tap(); await p.waitForTimeout(300);
  await (await p.$('.btn.primary')).tap(); await p.waitForTimeout(500); await p.screenshot({path:pre+'_char.png'});
  await (await p.$('.foot .btn.primary')).tap(); await p.waitForTimeout(500); await p.screenshot({path:pre+'_track.png'});
  await (await p.$('.foot .btn.primary')).tap(); await p.waitForFunction('window.__race',null,{timeout:60000}); await p.waitForTimeout(6500);
  await (await p.$('#hPause')).tap(); await p.waitForTimeout(400); await p.screenshot({path:pre+'_pause.png'});
  console.log(logs.join('\n')); await b.close();
})();
