// Test of online play (js/netplay.js) between browser pages, over nenecookie's relay run by dev/serve.mjs:
//  1. quick match (relay with server-patches/coop-relay-quick-match.patch): two players land in one room, see each
//     other in the lobby, the race starts when both are ready, each sees the other's kart and items, both finish,
//     the host waits for the end of the race, everyone is back in the lobby; a player leaves the lobby.
//  2. rooms by code: a room's code typed in the Join Room dialog, the host picks the circuit to start, the host
//     quits during the race and the other player's race goes on offline.
//  3. the relay as it is (no quick match): Quick Match says so and offers Create Room, which works.
// usage: node dev/tests/online.cjs <nothing-repo checkout> [out-dir]
//   (it copies server/coop-relay.cjs from the checkout into a temporary folder, applies the patch to the copy and
//   starts the servers itself, on ports 8096 and 8097; the checkout is only read)
const { chromium } = require('playwright');
const { spawn, execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const REPO = path.resolve(__dirname, '..', '..');
const NOTHING = process.argv[2];
const OUT = process.argv[3] || '.';
if (!NOTHING || !fs.existsSync(path.join(NOTHING, 'server', 'coop-relay.cjs'))) { console.error('usage: node dev/tests/online.cjs <nothing-repo checkout> [out-dir]'); process.exit(2); }

const logs = [];
const fail = (m) => { logs.push('FAIL: ' + m); console.log('FAIL: ' + m); };
const servers = [];
function serve(port, relay) {
  const s = spawn(process.execPath, [path.join(REPO, 'dev', 'serve.mjs'), String(port), '--relay', relay], { stdio: ['ignore', 'pipe', 'pipe'] });
  s.stdout.on('data', (d) => { if (process.env.RELAY_LOG) process.stdout.write(`[${port}] ${d}`); });
  s.stderr.on('data', (d) => process.stdout.write(`[${port}] ${d}`));
  servers.push(s);
  return new Promise((ok) => s.stdout.once('data', ok));
}

(async () => {
  // the relays: as in nothing-repo, and with the quick match patch
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fr-relay-'));
  fs.mkdirSync(path.join(tmp, 'server'));
  fs.copyFileSync(path.join(NOTHING, 'server', 'coop-relay.cjs'), path.join(tmp, 'server', 'coop-relay.cjs'));
  fs.copyFileSync(path.join(NOTHING, 'server', 'coop-relay.cjs'), path.join(tmp, 'coop-relay.orig.cjs'));
  execFileSync('git', ['apply', path.join(REPO, 'server-patches', 'coop-relay-quick-match.patch')], { cwd: tmp });
  await serve(8097, path.join(tmp, 'server', 'coop-relay.cjs'));
  await serve(8096, path.join(tmp, 'coop-relay.orig.cjs'));

  const b = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--autoplay-policy=no-user-gesture-required'] });
  const open = async (name, port = 8097) => {
    const p = await b.newPage({ viewport: { width: 640, height: 360 } });
    p.on('console', (m) => { if (m.type() === 'error' && !/ReadPixels|404/.test(m.text())) logs.push(name + ' console: ' + m.text()); });
    p.on('pageerror', (e) => logs.push(name + ' PAGEERROR: ' + e.message + '\n' + e.stack));
    await p.goto(`http://localhost:${port}/games/fumoracing/?name=${name}`);
    for (let i = 0; i < 80; i++) { if (await p.evaluate(() => !document.querySelector('#tap').hidden || !!window.__ready)) break; await p.waitForTimeout(500); }
    await p.mouse.click(320, 180); await p.waitForTimeout(400);
    for (let i = 0; i < 40 && !(await p.evaluate(() => !!window.__ready)); i++) await p.waitForTimeout(500);
    await p.evaluate(() => window.__app.toMenu('main')); await p.waitForTimeout(2000);
    p.until = async (f, ms = 30000, arg) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await p.evaluate(f, arg)) return true; await p.waitForTimeout(250); } return false; };
    p.idle = () => p.until(() => !window.__app.busy, 20000);
    p.key = async (k, wait = 700) => { await p.idle(); await p.keyboard.press(k); await p.waitForTimeout(wait); };
    p.net = () => p.evaluate(() => { const n = window.__app.net; return { on: n.on, host: n.isHost, quick: n.quick, me: n.me, code: n.code, phase: n.phase, players: [...n.players.values()].map((x) => [x.peer, x.name, x.pick && x.pick.char, x.ready]), state: window.__app.state, bar: [...document.querySelectorAll('.netbar span')].filter((e) => !e.hidden).map((e) => e.textContent).join(' / '), note: document.querySelector('.netnote').hidden ? '' : document.querySelector('.netnote').textContent }; });
    p.shot = (f) => p.screenshot({ path: path.join(OUT, f) });
    p.name = name;
    return p;
  };
  /** main menu -> Online -> one of its buttons (0 Quick Match, 1 Create Room, 2 Join Room) */
  const onlineMenu = async (p, i) => {
    await p.key('ArrowDown'); await p.key('ArrowDown'); await p.key('KeyZ', 1500); await p.idle();
    for (let j = 0; j < i; j++) await p.key('ArrowDown', 500);
    await p.keyboard.press('KeyZ'); await p.waitForTimeout(600);
  };
  /** character, vehicle, skin */
  const pick = async (p) => { for (let i = 0; i < 3; i++) await p.key('KeyZ', 900); };
  const racing = (ps, ms = 300000) => Promise.all(ps.map((p) => p.until(() => window.__app.state === 'race' && window.__race && window.__race.state === 'racing', ms)));

  // ================================================================== 1. quick match
  console.log('-- quick match');
  const A = await open('Alice'), B = await open('Bob');
  await onlineMenu(A, 0); await A.until(() => window.__app.state === 'select', 20000);
  await onlineMenu(B, 0); await B.until(() => window.__app.state === 'select', 20000);
  await A.waitForTimeout(2000);
  let na = await A.net(), nb = await B.net();
  console.log('Alice', JSON.stringify(na)); console.log('Bob', JSON.stringify(nb));
  if (!na.host || !na.quick || nb.host || nb.code !== na.code) fail('quick match did not put both players in one room');
  if (na.players.length !== 2 || nb.players.length !== 2) fail('the lobby does not list both players');
  await B.key('ArrowRight', 400); await B.key('ArrowRight', 1500);   // Bob looks at another character
  na = await A.net();
  if (!na.players.some((x) => x[1] === 'Bob' && x[2] !== 'Reimu')) fail("Alice's lobby does not show Bob's character: " + JSON.stringify(na.players));
  if (!/The race starts in/.test(na.bar)) fail('no countdown with two players: ' + na.bar);
  await A.shot('online_lobby.png');
  await pick(A); await pick(B);
  na = await A.net();
  if (!na.players.every((x) => x[3])) fail('not both ready: ' + JSON.stringify(na.players));
  // the race starts within the 3 s once both are ready; the AI fills the grid
  if (!(await A.until(() => window.__app.state === 'loading' || window.__app.state === 'race', 15000))) fail('the race did not start when both were ready');
  const rc = await racing([A, B]);
  if (!rc.every(Boolean)) { fail('the race did not start on both pages: ' + rc); await A.shot('online_fail.png'); await B.shot('online_failB.png'); }
  const grid = await A.evaluate(() => window.__race.karts.map((k) => [k.name, k.peer, k.remote, k.isPlayer]));
  console.log('grid', JSON.stringify(grid));
  if (grid.length !== 8 || grid.filter((k) => k[1] > 0).length !== 2) fail('the grid is not 2 players and 6 AI karts');
  await A.keyboard.down('KeyZ'); await B.keyboard.down('KeyZ');
  await A.waitForTimeout(10000);
  const view = (p, who) => p.evaluate((who) => { const k = window.__race.karts.find((x) => x.name === who); return { x: k.pos.x, z: k.pos.z, speed: k.speed, remote: k.remote }; }, who);
  const bobOnA = await view(A, 'Bob'), bobOnB = await view(B, 'Bob'), aliceOnB = await view(B, 'Alice'), aliceOnA = await view(A, 'Alice');
  const gap = (a, c) => Math.hypot(a.x - c.x, a.z - c.z);
  console.log('Bob: own', bobOnB.speed.toFixed(1), 'm/s; seen by Alice', bobOnA.speed.toFixed(1), 'm/s,', gap(bobOnA, bobOnB).toFixed(1), 'm apart');
  console.log('Alice: own', aliceOnA.speed.toFixed(1), 'm/s; seen by Bob', aliceOnB.speed.toFixed(1), 'm/s,', gap(aliceOnA, aliceOnB).toFixed(1), 'm apart');
  if (!(bobOnB.speed > 10 && bobOnA.speed > 10 && aliceOnB.speed > 10)) fail('the karts do not drive on both screens');
  if (!(gap(bobOnA, bobOnB) < 25 && gap(aliceOnA, aliceOnB) < 25)) fail('the other player is far from where they are');
  const ai = await Promise.all([A, B].map((p) => p.evaluate(() => window.__race.karts.filter((k) => k.peer === 0).map((k) => Math.abs(k.speed)).reduce((a, x) => a + x, 0))));
  if (!(ai[0] > 20 && ai[1] > 20)) fail('the AI karts do not drive on both screens: ' + ai);
  await A.shot('online_raceA.png'); await B.shot('online_raceB.png');
  // Bob throws an ofuda: it flies on Alice's screen too
  const before = await A.evaluate(() => window.__race.projectiles.length);
  await B.evaluate(() => { const r = window.__race, P = r.player; P.item = 'Ofuda'; P.itemLock = 0; r.useItem(P); });
  await A.waitForTimeout(1500);
  const after = await A.evaluate(() => window.__race.projectiles.length);
  if (!(after > before)) fail("Bob's item did not reach Alice's screen");
  // Alice finishes, then Bob: the others have the end timer; both see their results
  await A.keyboard.up('KeyZ'); await B.keyboard.up('KeyZ');
  await A.evaluate(() => window.__race.queue.push(() => window.__race.kartFinished(window.__race.player)));
  if (!(await B.until(() => window.__race.karts.find((k) => k.name === 'Alice').finished, 20000))) fail("Bob does not see Alice's finish");
  const st = await B.evaluate(() => [window.__race.state, Math.round(window.__race.endTimer)]);
  if (st[0] !== 'finishing') fail('no end timer after the first player finished: ' + st);
  await B.evaluate(() => window.__race.queue.push(() => window.__race.kartFinished(window.__race.player)));
  if (!(await Promise.all([A, B].map((p) => p.until(() => window.__app.state === 'results', 60000)))).every(Boolean)) fail('no results');
  await A.waitForTimeout(2500);
  await B.key('KeyZ', 1500); await B.key('KeyZ', 2000);
  nb = await B.net();
  if (nb.state !== 'select' || nb.phase !== 'race') fail('Bob is not back in the lobby, waiting for the race: ' + JSON.stringify(nb));
  await A.key('KeyZ', 1500); await A.key('KeyZ', 1500);
  const hostWait = await A.evaluate(() => [window.__app.state, window.__race && window.__race.over]);
  if (hostWait[0] !== 'results' || hostWait[1]) fail('the host left the results before the end of the race: ' + hostWait);
  await A.shot('online_hostwait.png');
  await A.evaluate(() => { window.__race.endTimer = 0.3; });
  await A.until(() => window.__race.over, 30000);
  await A.key('KeyZ', 2500);
  na = await A.net(); nb = await B.net();
  console.log('after the race: Alice', na.state, na.phase, '| Bob', nb.state, nb.phase, nb.bar);
  if (na.state !== 'select' || na.phase !== 'lobby' || nb.phase !== 'lobby') fail('not both back in the lobby');
  await B.shot('online_lobby_again.png');
  // Bob leaves the room (holding Go Back on the character step)
  await B.keyboard.down('KeyX'); await B.waitForTimeout(2500); await B.keyboard.up('KeyX');
  await B.waitForTimeout(1500);
  na = await A.net(); nb = await B.net();
  console.log('Bob left: Alice', JSON.stringify(na.players), na.bar, '| Bob', nb.state, nb.on);
  if (na.players.length !== 1 || nb.on || nb.state !== 'menu') fail('leaving the lobby');
  await A.close(); await B.close();

  // ================================================================== 2. a room by code
  console.log('-- room by code');
  const C = await open('Carol'), D = await open('Dave');
  await onlineMenu(C, 1); await C.until(() => window.__app.state === 'select', 20000);
  const code = (await C.net()).code;
  console.log('room', code);
  await onlineMenu(D, 2);
  await D.waitForSelector('.netdlg input.code');
  await D.shot('online_join_dialog.png');
  await D.keyboard.type(code.toLowerCase()); await D.keyboard.press('Enter');
  if (!(await D.until(() => window.__app.state === 'select', 20000))) { fail('joining by code'); await D.shot('online_join_fail.png'); }
  await C.waitForTimeout(2000);
  const nc = await C.net(), nd = await D.net();
  console.log('Carol', JSON.stringify(nc)); console.log('Dave', JSON.stringify(nd));
  if (nc.players.length !== 2 || nd.code !== code || nd.host) fail('Dave is not in Carol\'s room');
  if (!/Pick your racer, then the circuit/.test(nc.bar) || !/Waiting for the host/.test(nd.bar)) fail('lobby banners: ' + nc.bar + ' | ' + nd.bar);
  await C.shot('online_room_host.png');
  await pick(D);
  await pick(C);   // ... then the cup and a circuit
  if (!(await C.until(() => window.__app.sel.mod === 'cup', 5000))) fail('the host is not on the cups');
  await C.key('KeyZ', 1500); await C.key('ArrowRight', 800); await C.key('KeyZ', 500);
  if (!(await racing([C, D])).every(Boolean)) { fail('the room race did not start'); await C.shot('online_room_fail.png'); }
  await D.keyboard.down('KeyZ');
  await D.waitForTimeout(4000);
  // the host's tab goes to the background (no animation frames): the race goes on, the AI karts too
  const aiAt = (p) => p.evaluate(() => window.__race.karts.filter((k) => k.peer === 0).map((k) => [k.pos.x, k.pos.z]));
  await C.evaluate(() => {
    window.__raf = window.requestAnimationFrame; window.__held = [];
    window.requestAnimationFrame = (f) => { window.__held.push(f); return 0; };
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await C.waitForTimeout(1000);
  const t0 = await C.evaluate(() => window.__race.raceTime), ai0 = await aiAt(D);
  await D.waitForTimeout(6000);
  const t1 = await C.evaluate(() => window.__race.raceTime), ai1 = await aiAt(D);
  const moved = ai0.map((q, i) => Math.hypot(q[0] - ai1[i][0], q[1] - ai1[i][1]));
  console.log("the host's tab hidden: its race went on", (t1 - t0).toFixed(1), "s; the AI karts moved on Dave's screen", moved.map((m) => m.toFixed(0)).join(' '), 'm');
  if (!(t1 - t0 > 3) || moved.filter((m) => m > 15).length < 4) fail("the race stops while the host's tab is hidden");
  if (!(await C.evaluate(() => window.__app.paused))) fail('hiding the tab did not open the pause screen');
  await C.evaluate(() => {
    delete document.hidden; window.requestAnimationFrame = window.__raf;
    document.dispatchEvent(new Event('visibilitychange'));
    for (const f of window.__held.splice(0)) window.requestAnimationFrame(f);
  });
  await C.waitForTimeout(1500);
  // the host quits (from the pause screen the hidden tab opened): the room closes, Dave's race goes on offline
  await C.key('ArrowDown', 400); await C.key('KeyZ', 1500);   // (Restart is off online: down goes to Quit)
  const nc2 = await C.net();
  if (nc2.on || nc2.state !== 'menu') fail('the host did not leave: ' + JSON.stringify(nc2));
  await D.waitForTimeout(3000);
  const nd2 = await D.net();
  const off = await D.evaluate(() => ({ remote: window.__race.karts.filter((k) => k.remote).length, state: window.__app.state, race: window.__race.state }));
  console.log('Dave after the host left:', JSON.stringify(off), nd2.note);
  if (nd2.on || off.remote !== 0 || off.state !== 'race' || !/host left/.test(nd2.note)) fail('the race did not go on offline after the host left');
  await D.waitForTimeout(3000);
  const carolSpeed = await D.evaluate(() => Math.abs(window.__race.karts.find((k) => k.name === 'Carol').speed));
  if (!(carolSpeed > 3)) fail("the AI does not drive Carol's kart: " + carolSpeed);
  await D.shot('online_offline.png');
  await D.keyboard.up('KeyZ');
  await C.close(); await D.close();

  // ================================================================== 3. a relay without quick match
  console.log('-- relay without quick match');
  const E = await open('Erin', 8096);
  await onlineMenu(E, 0);
  await E.waitForSelector('.netdlg .err', { timeout: 20000 });
  const msg = await E.evaluate(() => document.querySelector('.netdlg .err').textContent);
  const btns = await E.evaluate(() => [...document.querySelectorAll('.netdlg button')].map((x) => x.textContent));
  console.log('message:', msg, btns);
  await E.shot('online_old_relay.png');
  if (!/update of the online server/.test(msg) || !btns.includes('Create Room')) fail('no fallback message on a relay without quick match');
  await E.click('.netdlg button >> text=Create Room');
  if (!(await E.until(() => window.__app.state === 'select', 20000))) fail('Create Room after the fallback');
  const ne = await E.net();
  console.log('Erin', JSON.stringify(ne));
  if (!ne.host || ne.quick || !/^[A-Z2-9]{4}$/.test(ne.code)) fail('the room on the old relay');
  await E.close();

  console.log(logs.join('\n') || 'no errors');
  await b.close();
  for (const s of servers) s.kill();
  fs.rmSync(tmp, { recursive: true, force: true });
  process.exit(logs.some((l) => /FAIL|PAGEERROR/.test(l)) ? 1 : 0);
})().catch((e) => { console.error(e); for (const s of servers) s.kill(); process.exit(1); });
