const { chromium } = require('playwright');
(async () => {
  const [track, kidx='1', T='120', every='3'] = process.argv.slice(2);
  const b = await chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
  const p = await (await b.newContext({ viewport: { width: 480, height: 270 } })).newPage();
  p.on('pageerror', e=>console.log('PAGEERROR '+e.message));
  await p.goto('http://localhost:8099/games/fumoracing/index.html');
  await p.waitForFunction('window.__ready',null,{timeout:90000});
  await p.click('.btn.primary'); await p.waitForTimeout(200); await p.click('.foot .btn.primary'); await p.waitForTimeout(200);
  await p.click(`.tcard[data-id="${track}"]`); await p.click('.foot .btn.primary');
  await p.waitForFunction('window.__race',null,{timeout:180000});
  const lines = await p.evaluate(([kidx,T,every])=>{
    const r=window.__race; const k=r.karts[+kidx]; const out=[]; const dt=1/60; let t=0, nxt=0; let respawns=0;
    const orig=k.events; 
    while (t<+T) { r.update(dt,{steer:0,accel:0,brake:1,drift:false,item:false}); t+=dt;
      if (t>=nxt) { nxt+=+every; const f=(v)=>v.toArray().map(x=>+x.toFixed(1)).join(',');
        out.push(`t=${t.toFixed(0)} pos=${f(k.pos)} sp=${k.speed.toFixed(1)} yaw=${k.yaw.toFixed(2)} gr=${k.grounded?1:0} wp=${k.wp} lap=${k.lap} cp=${k.cpNext} prog=${k.progress.toFixed(0)} fall=${k.fallT.toFixed(1)} stuck=${k.ai.stuck.toFixed(1)}`); } }
    return out; }, [kidx,T,every]);
  console.log(lines.join('\n')); await b.close();
})();
