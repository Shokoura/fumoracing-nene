const { chromium } = require('playwright');
(async () => {
  const b = await chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
  const ctx = await b.newContext({ viewport: { width: 844, height: 390 }, hasTouch: true, isMobile: true });
  const p = await ctx.newPage(); const logs=[]; p.on('pageerror', e=>logs.push('PAGEERROR '+e.message+' '+(e.stack||'').split('\n')[1])); p.on('console',m=>{if(m.type()==='error')logs.push(m.text().slice(0,200))});
  await p.goto('http://localhost:8099/games/fumoracing/index.html');
  await p.waitForFunction('window.__ready',null,{timeout:90000});
  await (await p.$('.btn.primary')).tap(); await p.waitForTimeout(300); await (await p.$('.foot .btn.primary')).tap(); await p.waitForTimeout(300);
  await (await p.$('.tcard[data-id="forest"]')).tap(); await (await p.$('.foot .btn.primary')).tap();
  await p.waitForFunction('window.__race',null,{timeout:60000});
  await p.waitForFunction('window.__race.state==="racing"',null,{timeout:60000});
  // touch: hold right button + drift
  const hold = async (sel, ms) => { const bb = await (await p.$(sel)).boundingBox(); const cx=bb.x+bb.width/2, cy=bb.y+bb.height/2;
    const cdp = await ctx.newCDPSession(p); await cdp.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x:cx,y:cy,id:1}]});
    await p.waitForTimeout(ms); const inp = await p.evaluate(()=>({...window.__race.input})); await cdp.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]}); return inp; };
  console.log('right held ->', JSON.stringify(await hold('[data-t="right"]', 400)));
  console.log('left held  ->', JSON.stringify(await hold('[data-t="left"]', 400)));
  console.log('drift held ->', JSON.stringify(await hold('[data-t="drift"]', 400)));
  console.log('brake held ->', JSON.stringify(await hold('[data-t="brake"]', 400)));
  // finish the race for the player
  await p.evaluate(()=>{ const r=window.__race; r.player.lap=r.laps; r.kartFinished(r.player); });
  await p.waitForSelector('.results', {timeout:30000}); await p.waitForTimeout(600);
  await p.screenshot({path:'./shots/results.png'});
  console.log(await p.evaluate(()=>localStorage.getItem('fumoracing.v1')));
  console.log(logs.join('\n')); await b.close();
})();
