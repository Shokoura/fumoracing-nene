const { chromium } = require('playwright');
(async () => {
  const b = await chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
  const p = await (await b.newContext({ viewport: { width: 640, height: 360 } })).newPage();
  await p.goto('http://localhost:8099/games/fumoracing/index.html');
  await p.waitForFunction('window.__ready',null,{timeout:90000});
  await p.click('.btn.primary'); await p.waitForTimeout(300); await p.click('.foot .btn.primary'); await p.waitForTimeout(300);
  await p.click(`.tcard[data-id="purplefield"]`); await p.click('.foot .btn.primary');
  await p.waitForFunction('window.__race',null,{timeout:120000});
  const pts = process.argv.slice(2).map(s=>s.split(',').map(Number));
  const out = await p.evaluate((pts)=>{
    const w = window.__race.world; const res=[];
    for (const [x,y,z] of pts) {
      const near=[]; const R=2.5;
      for (let i=0;i<w.n;i++){ const b=w.bbox; if (x+R<b[i*4]||x-R>b[i*4+1]||z+R<b[i*4+2]||z-R>b[i*4+3]) continue;
        const o=i*9,t=w.tri; const ys=[t[o+1],t[o+4],t[o+7]]; if (Math.min(...ys)>y+4||Math.max(...ys)<y-2) continue;
        near.push({i, tag:w.tag[i], n:[w.nrm[i*3],w.nrm[i*3+1],w.nrm[i*3+2]].map(v=>+v.toFixed(2)), y:ys.map(v=>+v.toFixed(1)), xz:[t[o],t[o+2],t[o+3],t[o+5],t[o+6],t[o+8]].map(v=>+v.toFixed(1))}); }
      res.push({pt:[x,y,z], n:near.length, near:near.slice(0,14)});
    } return res; }, pts);
  console.log(JSON.stringify(out,null,1)); await b.close();
})();
