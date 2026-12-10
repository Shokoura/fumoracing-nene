const { chromium } = require('playwright');
(async () => {
  const b = await chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
  for (const track of process.argv.slice(2)) {
    const p = await (await b.newContext({ viewport: { width: 480, height: 270 } })).newPage();
    const logs=[]; p.on('pageerror', e=>logs.push('PAGEERROR '+e.message));
    await p.goto('http://localhost:8099/games/fumoracing/index.html');
    await p.waitForFunction('window.__ready',null,{timeout:90000});
    await p.click('.btn.primary'); await p.waitForTimeout(200); await p.click('.foot .btn.primary'); await p.waitForTimeout(200);
    await p.click(`.tcard[data-id="${track}"]`);
    // 1 lap-ish: choose 3 laps
    const t0=Date.now(); await p.click('.foot .btn.primary');
    await p.waitForFunction('window.__race',null,{timeout:180000});
    const loadMs=Date.now()-t0;
    const res = await p.evaluate((maxT)=>{
      const r=window.__race; const cnt=new Map(); const maxSp=new Map(); const out={};
      // freeze real-time loop by hijacking: run sim synchronously
      const dt=1/60; let t=0; const ev={respawn:0,fall:0,splash:0,hit:0,bump:0,boost:0};
      const stuckLog=[]; const minY=Infinity;
      const lastLap=new Map(); 
      while (t<maxT && !r.over) {
        r.update(dt,{steer:0,accel:0,brake:1,drift:false,item:false}); t+=dt;
        for (const e of r.events) { if (e.type==='respawned') ev.respawn++; }
        for (const k of r.karts) for (const e of k.events||[]) {}
      }
      return {simT:+t.toFixed(0), state:r.state, laps:r.laps, karts:r.karts.map(k=>({id:k.isPlayer?'P':k.id, lap:k.lap, fin:k.finished, ft:+k.finishTime.toFixed(1), best:isFinite(k.best)?+k.best.toFixed(1):null, y:+k.pos.y.toFixed(1)})), pathLen:+r.path.total.toFixed(0)};
    }, 400);
    console.log(track, 'loadMs', loadMs, JSON.stringify(res));
    if (logs.length) console.log(logs.join('\n'));
    await p.close();
  }
  await b.close();
})();
