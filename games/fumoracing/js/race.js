// Race logic: grid, laps, checkpoints, items, AI drivers (the race camera is js/camera.js).
import * as THREE from '../assets/vendor/three.module.min.js';
import { Kart, T, SPEED } from './kart.js';
import { World } from './world.js';
import { Particles, makeShadow, makeOfuda, makeFlame, makeRing } from './fx.js';
import { Fumos } from './fumos.js';

const TAU = Math.PI * 2;
const wrapPI = (a) => { a %= TAU; if (a > Math.PI) a -= TAU; if (a < -Math.PI) a += TAU; return a; };
const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);
const UP = new THREE.Vector3(0, 1, 0);
const _c = new THREE.Color();

// bots: share of their vehicle's top speed, catch-up (+/- this share at most, by their distance to the player), whether
// they drift through long bends for the drift boost, and how close to the kart's steering limit they take bends.
// Attacks on players (Race.attack): how many bots go for the same player at once, how long an attack lasts and how long a
// bot leaves them alone after it (seconds; nobody else joins in for that long either), how fast it reacts to their moves and how much faster it may drive to get at them
export const DIFFICULTY = {
  easy: { skill: 0.92, rubber: 0.06, drift: false, corner: 1.2, gang: 1, rage: [4, 7], calm: [5, 9], react: 0.45, chase: 0.04 },
  normal: { skill: 0.99, rubber: 0.08, drift: true, corner: 1.08, gang: 3, rage: [7, 13], calm: [1.5, 4], react: 0.22, chase: 0.12 },
  hard: { skill: 1.03, rubber: 0.1, drift: true, corner: 1.0, gang: 4, rage: [10, 20], calm: [0.5, 2], react: 0.12, chase: 0.16 },
};
const between = (r) => r[0] + Math.random() * (r[1] - r[0]);
export const ITEM_GIVE_TIME = 2.0;   // PlayerItems._timeItemGive: the roulette runs this long before the item can be used
const RAM = 0.3;                    // side to side crashes: how much further the one who is rammed is thrown
const NOSE = 0.35;                  // ...and running into the back of a kart: how much more than half of the difference in speed it costs
const WAIT = 350;                   // metres: bots this far ahead of a player still slow down to go for them
const AIM = 0.42;                   // bots steer towards the point of the line this many seconds ahead (plus 8 m)
const MOVE = 0.5;                   // metres a kart moves at most between collision checks
const COUNT_DELAY = 0.6;            // grid shown before the first number of the countdown
const ONLINE_END = 40;              // online: seconds the race goes on after the first player finished
// the kart's origin (T.originLift above the ground): the vehicle and the fumo sit at VehicleData._height above it
// (RacerModel.Init)
const ORIGIN_LIFT = T.originLift;

/** The AI racing line (waypoints), also used for ranking karts. */
class Path {
  constructor(wps) {
    this.n = wps.length;
    this.p = wps.map((w) => new THREE.Vector3(...w.p));
    this.w = wps.map((w) => w.w || 7);
    this.dir = []; this.len = []; this.yaw = [];
    for (let i = 0; i < this.n; i++) {
      const a = this.p[i], b = this.p[(i + 1) % this.n];
      const d = new THREE.Vector3().subVectors(b, a); const l = Math.hypot(d.x, d.z); this.len.push(l || 0.01);
      d.y = 0; d.normalize(); this.dir.push(d); this.yaw.push(Math.atan2(d.x, d.z));
    }
    this.total = this.len.reduce((s, x) => s + x, 0);
    let at = 0; this.at = this.len.map((l) => { const x = at; at += l; return x; });   // metres from the start of the line
  }
  /** metres right of the line (seen in the direction of travel) at (idx, t), as `lateral` below */
  side(pos, idx, t) { const a = this.p[idx], d = this.dir[idx], l = this.len[idx] * t; return (pos.x - a.x - d.x * l) * -d.z + (pos.z - a.z - d.z * l) * d.x; }
  /** metres from b forward to a along the loop (negative: a is behind b) */
  gap(a, b) { let g = (a - b) % this.total; if (g > this.total / 2) g -= this.total; else if (g < -this.total / 2) g += this.total; return g; }
  /** Nearest point on the loop around index `hint`. */
  project(pos, hint, out) {
    let best = 1e18, bi = hint, bt = 0;
    for (let k = -4; k <= 9; k++) {
      const i = (hint + k + this.n * 4) % this.n; const a = this.p[i], d = this.dir[i], L = this.len[i];
      const rx = pos.x - a.x, rz = pos.z - a.z;
      const t = clamp((rx * d.x + rz * d.z) / L, 0, 1);
      const px = a.x + d.x * L * t, pz = a.z + d.z * L * t;
      const dy = Math.abs(pos.y - (a.y + (this.p[(i + 1) % this.n].y - a.y) * t));
      const dist = (pos.x - px) ** 2 + (pos.z - pz) ** 2 + dy * dy * 0.6;
      if (dist < best) { best = dist; bi = i; bt = t; }
    }
    out.idx = bi; out.t = bt; out.dist = Math.sqrt(best);
    return out;
  }
  /** Point `dist` metres ahead of (idx,t). */
  ahead(idx, t, dist, out, lateral = 0) {
    let i = idx, rem = dist + t * this.len[i];
    while (rem > this.len[i]) { rem -= this.len[i]; i = (i + 1) % this.n; }
    const a = this.p[i], b = this.p[(i + 1) % this.n], f = rem / this.len[i];
    out.lerpVectors(a, b, f);
    const d = this.dir[i];
    out.x += -d.z * lateral; out.z += d.x * lateral;      // right of the direction of travel is (-dz, dx)
    return i;
  }
  /** Direction of travel of the line `dist` metres ahead of (idx,t). */
  yawAhead(idx, t, dist) {
    let i = idx, rem = dist + t * this.len[i];
    while (rem > this.len[i]) { rem -= this.len[i]; i = (i + 1) % this.n; }
    return this.yaw[i];
  }
}

class Box3Cp {
  constructor(c) {
    this.c = new THREE.Vector3(...c.c);
    this.ax = new THREE.Vector3(...c.ex); this.ay = new THREE.Vector3(...c.ey); this.az = new THREE.Vector3(...c.ez);
    this.hx = this.ax.length(); this.hy = this.ay.length(); this.hz = this.az.length();
    this.ux = this.ax.clone().normalize(); this.uy = this.ay.clone().normalize(); this.uz = this.az.clone().normalize();
  }
  contains(p) {
    const dx = p.x - this.c.x, dy = p.y - this.c.y, dz = p.z - this.c.z;
    return Math.abs(dx * this.ux.x + dy * this.ux.y + dz * this.ux.z) <= this.hx &&
           Math.abs(dx * this.uy.x + dy * this.uy.y + dz * this.uy.z) <= this.hy &&
           Math.abs(dx * this.uz.x + dy * this.uz.y + dz * this.uz.z) <= this.hz;
  }
  /** Same, but extended `below` metres under the box (falling out of the world) and `above` metres over it. */
  containsFall(p, below, above) {
    const dx = p.x - this.c.x, dy = p.y - this.c.y, dz = p.z - this.c.z;
    const v = dx * this.uy.x + dy * this.uy.y + dz * this.uy.z;
    return Math.abs(dx * this.ux.x + dy * this.ux.y + dz * this.ux.z) <= this.hx &&
           Math.abs(dx * this.uz.x + dy * this.uz.y + dz * this.uz.z) <= this.hz &&
           v >= -this.hy - below && v <= this.hy + above;
  }
}

export class Race {
  /**
   * @param {object} o { track, items, scene, racers:[{char, skin, vehicle, name, isPlayer, visual, colors, stats}], laps,
   *                     countdown (seconds: GameMode.GetCountdown, 5 or 3 in Time Trials), custom (Custom Race options),
   *                     difficulty, cheats (js/admin.js, solo races); online: roster, me, isHost, hooks }
   */
  constructor(o) {
    this.o = o; this.items = o.items; this.scene = o.scene;
    const gp = o.track.gameplay;
    this.world = new World(o.track.collision);
    this.path = new Path(gp.waypoints);
    this.cps = gp.checkpoints.map((c) => new Box3Cp(c));
    this.water = gp.water; this.falls = gp.falls;
    this.fallBoxes = (gp.falls_obb || []).map((c) => new Box3Cp(c)); this.waterBoxes = (gp.water_obb || []).map((c) => new Box3Cp(c));
    this.laps = o.laps || 5; this.diff = DIFFICULTY[o.difficulty] || DIFFICULTY.normal;
    this.custom = o.custom || null;
    // admin cheats (js/admin.js): read every step; `cheated` stays set once one was on during the race
    this.cheats = o.roster ? null : o.cheats || null; this.cheated = false; this.queue = [];
    this.time = 0; this.state = o.wait ? 'waiting' : 'countdown'; this.countN = o.countdown ?? 5; this.cdT = 0; this.cdShown = -1; this.events = [];
    this.raceTime = 0;
    this.karts = []; this.visuals = new Map(); this.projectiles = []; this.fx = [];
    this.root = new THREE.Group(); this.scene.add(this.root);
    this.particles = new Particles(520); this.root.add(this.particles.points);
    this.finishOrder = []; this.endTimer = 0; this.over = false;
    this._pr = { idx: 0, t: 0, dist: 0 }; this._v = new THREE.Vector3(); this._v2 = new THREE.Vector3(); this._m4 = new THREE.Matrix4(); this._q = new THREE.Quaternion();

    // item boxes (Custom Race: item type None removes them, item box respawn Instant brings them back at once)
    const noItems = this.custom && this.custom.items === 'none';
    this.boxRespawn = this.custom && this.custom.respawn === 'instant' ? 0.25 : 3.5;
    this.boxes = noItems ? [] : gp.boxes.map((p) => { const mesh = this.items.makeBox(); mesh.position.set(p[0], p[1] + 0.9, p[2]); this.root.add(mesh); return { pos: new THREE.Vector3(p[0], p[1] + 0.9, p[2]), mesh, cd: 0 }; });
    // start grid
    this.grid = gp.start.map((s) => ({ p: new THREE.Vector3(...s.p), yaw: Math.atan2(s.f[0], s.f[2]) }));
    this.extendGrid((o.racers || o.roster || []).length);

    // karts
    this.online = !!o.roster; this.hooks = o.hooks || {};
    if (o.roster) this.buildRoster(o); else this.buildSolo(o);
    // initial path position
    for (const k of this.karts) {
      this.path.project(k.pos, this.path.n - 1, this._pr); k.wp = this._pr.idx; k.pathT = this._pr.t;
      k.frac = this._pr.idx + this._pr.t; k.progress = k.frac - this.path.n;
      k.respawnPoint.copy(k.pos); k.respawnYaw = k.yaw;
      k.cpNext = 0; k.lap = 0;
    }
    this.input = { steer: 0, accel: 0, brake: 0, drift: false, item: false };
    this._itemWas = false;
  }

  newAI() {
    return { offset: (Math.random() - 0.5) * 0.8, wob: Math.random() * 10, stuck: 0, itemWait: 1 + Math.random() * 3, skill: this.diff.skill * (0.97 + Math.random() * 0.05), line: Math.random(),
      drift: false, driftT: 0, driftCd: 0, over: 0, chkT: 0, chkP: null,
      // attacks: the player it goes for, time left of the attack or the pause after it, where it sees them, what it is doing
      edgeT: Math.random() * 0.06, edge: 0, foe: null, role: '', foeT: 1 + Math.random() * 3, see: 0, flank: Math.random() < 0.5 ? -1 : 1, ram: 0, ramIn: true, brakeT: 0, brakeCd: 1 + Math.random() * 2, cutT: 0, cutCd: 1 + Math.random() * 3, act: '' };
  }

  /** More racers than the circuit's start positions (Custom Race): further rows behind the last ones. */
  extendGrid(n) {
    const g = this.grid; if (!g.length || n <= g.length) return;
    const base = g.length, last = g[base - 1], first = g[0];
    const fx = Math.sin(first.yaw), fz = Math.cos(first.yaw);
    // the grid's own row spacing along the start direction, at least 4 m
    let span = 0; for (const s of g) span = Math.max(span, -((s.p.x - first.p.x) * fx + (s.p.z - first.p.z) * fz));
    const row = Math.max(4, span / Math.max(1, Math.ceil(base / 2) - 1));
    for (let i = base; i < n; i++) {
      const src = g[i % base], back = (Math.floor(i / base) * (span + row));
      g.push({ p: src.p.clone().add(new THREE.Vector3(-fx * back, 0.5, -fz * back)), yaw: src.yaw });
    }
  }

  /** a Kart for a racer description (see the constructor) */
  makeKart(id, r) {
    const k = new Kart(id, { charId: String(r.char || 'Reimu').toLowerCase(), isPlayer: !!r.isPlayer, name: r.name || r.char });
    k.char = r.char; k.skin = r.skin || null; k.vehicle = r.vehicle; k.colors = r.colors || null;
    k.applyStats(r.stats, this.custom);
    return k;
  }

  /** Online: the host sends the full grid, [{char, skin, vehicle, name, peer (0 = AI), slot, visual}] in kart order. */
  buildRoster(o) {
    const used = new Set();
    o.roster.forEach((r, i) => {
      let slot = r.slot | 0; if (slot < 0 || slot >= this.grid.length || used.has(slot)) slot = [...this.grid.keys()].find((x) => !used.has(x)) ?? 0; used.add(slot);
      const me = r.peer === o.me;
      const k = this.makeKart(`k${i}`, { ...r, isPlayer: me, name: String(r.name || r.char).slice(0, 24) });
      k.idx = i; k.peer = r.peer | 0; k.human = k.peer > 0;
      k.remote = o.isHost ? (k.human && !me) : !me;   // the host simulates the AI karts, everyone simulates their own kart
      const g = this.grid[slot]; k.place(g.p.clone().add(new THREE.Vector3(0, 0.6, 0)), g.yaw); k.hold = 0; k.progress = 0;
      if (!k.remote && !me) k.ai = this.newAI();
      this.addVisual(k, r.visual); this.karts.push(k);
      if (me) this.player = k;
    });
    if (!this.player) this.player = this.karts[0];
  }

  /** Lets this client drive a kart whose owner left (the AI takes over), from where it is. */
  takeOver(k) {
    if (!k.remote) return; k.remote = false; k.net = null; if (!k.isPlayer) k.ai = this.newAI();
    const pr = this.path.project(k.pos, k.wp, this._pr); k.respawnPoint.copy(this.path.p[pr.idx]).y += 1.2; k.respawnYaw = this.path.yaw[pr.idx];
  }

  buildSolo(o) {
    const rs = o.racers, n = Math.min(this.grid.length, rs.length);
    // the player starts from the back of the grid, like in the original (8th of 8 when the lights go out)
    const player = rs.find((r) => r.isPlayer) || rs[0];
    const others = rs.filter((r) => r !== player).slice(0, n - 1);
    const order = [...others, player];
    order.forEach((r, slot) => {
      const k = this.makeKart(r === player ? 'player' : `ai${slot}`, r);
      k.entry = rs.indexOf(r);   // its racer in o.racers: the grid order differs (the player starts last)
      const g = this.grid[slot];
      k.place(g.p.clone().add(new THREE.Vector3(0, 0.6, 0)), g.yaw);
      k.hold = 0; k.progress = 0;
      if (r !== player) k.ai = this.newAI();
      k.idx = this.karts.length;
      this.addVisual(k, r.visual);
      this.karts.push(k);
      if (r === player) this.player = k;
    });
  }

  addVisual(k, vis) {
    const grp = new THREE.Group();
    const model = new THREE.Group(); grp.add(model);
    if (vis) { model.add(vis.group); vis.group.traverse((o) => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; } }); }
    const flame = makeFlame(); flame.position.set(0, ORIGIN_LIFT + 0.42, -1.55); grp.add(flame);
    const flame2 = makeFlame(); flame2.position.set(0.0, ORIGIN_LIFT + 0.42, -1.55); flame2.scale.set(0.6, 0.6, 0.6); grp.add(flame2);
    const shadow = makeShadow(); this.root.add(shadow);
    this.root.add(grp);
    const shieldG = new THREE.Group(); shieldG.visible = false;
    for (let i = 0; i < 4; i++) { const b = new THREE.Mesh(new THREE.SphereGeometry(0.28, 10, 8), new THREE.MeshBasicMaterial({ color: 0xffe36a })); shieldG.add(b); }
    grp.add(shieldG);
    const slashG = new THREE.Group(); slashG.visible = false;
    for (let i = 0; i < 2; i++) { const b = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.06, 2.6), new THREE.MeshBasicMaterial({ color: 0xbfe9ff })); b.position.set(i ? 1.1 : -1.1, ORIGIN_LIFT + 0.9, 0.2); slashG.add(b); }
    grp.add(slashG);
    const frogM = this.items.model('bnuuy', { size: 1.1 }); frogM.visible = false; frogM.position.set(0, ORIGIN_LIFT + 1.7, -0.1); grp.add(frogM);
    this.visuals.set(k, { grp, model, racer: vis || null, flame, flame2, shadow, shieldG, slashG, frogM, fumo: vis ? vis.fumo : null, mats: null, tint: '' });
  }

  /** star / freeze glow: the racer gets its own copies of the (shared) materials the first time */
  tint(v, key, color) {
    if (v.tint === key) return; v.tint = key;
    if (!v.racer) return;
    if (!v.mats) {
      v.mats = [];
      v.racer.group.traverse((o) => {
        if (!o.isMesh) return;
        const own = (m) => { const c = m.userData && m.userData.kart ? m : m.clone(); if (c.emissive) { c.userData.emis0 = c.emissive.clone(); v.mats.push(c); } return c; };
        o.material = Array.isArray(o.material) ? o.material.map(own) : own(o.material);
      });
    }
    for (const m of v.mats) { if (color) m.emissive.copy(color); else m.emissive.copy(m.userData.emis0); }
  }

  dispose() {
    this.scene.remove(this.root);
    this.root.traverse((o) => { if (o.geometry && !o.geometry.userData?.shared) { /* shared geometries are kept */ } });
  }

  // ------------------------------------------------------------------ main update
  update(dt, input) {
    this.time += dt;
    this.events.length = 0;
    this.input = input;
    if (this.queue.length) { const q = this.queue; this.queue = []; for (const f of q) f(); }   // (admin actions)
    if (this.state === 'countdown') {
      // StartingSequence: onSecondPassed(n) once a second from GetCountdown() down to 0 ("START"), then the race runs
      this.cdT += Math.min(dt, 0.1);
      const i = Math.floor(this.cdT - COUNT_DELAY);
      if (i >= 0 && i !== this.cdShown) {
        this.cdShown = i; const n = this.countN - i;
        if (n > 0) this.events.push({ type: 'count', n });
        else { this.state = 'racing'; this.raceTime = 0; this.events.push({ type: 'go' }); for (const k of this.karts) k.lapStart = 0; }
      }
    }
    const racing = this.state === 'racing' || this.state === 'finishing';
    if (racing) this.raceTime += dt;
    const c = this.cheats;
    if (c && racing && !this.cheated && (c.speed !== 1 || c.rivals !== 1 || c.infItems || c.god || c.star)) this.cheated = true;

    // fixed sub-steps for stable physics (shorter ones when a speed cheat makes karts faster, so they still hit walls)
    const step = 1 / (120 * (c ? Math.max(1, Math.ceil(Math.max(c.speed, c.rivals))) : 1)); let rem = dt;
    for (const k of this.karts) { k.events.length = 0; (k.from || (k.from = new THREE.Vector3())).copy(k.pos); }   // (from: where this frame's way starts)
    while (rem > 1e-6) {
      const h = Math.min(step, rem); rem -= h;
      for (const k of this.karts) this.stepKart(k, h, racing);
      this.collideKarts();
    }
    for (const k of this.karts) { this.trackProgress(k); this.checkHazards(k); this.handleEvents(k); }
    this.updateProjectiles(dt);
    this.updateBoxes(dt);
    this.updateRanks();
    this.updateEffects(dt);
    this.particles.update(dt);
    if (this.state === 'finishing') {
      this.endTimer -= dt;
      if (this.endTimer <= 0 || this.karts.every((k) => k.finished || !k.isPlayer && !k.human && k.progress > this.path.n * this.laps + 2)) this.finish();
    }
  }

  /** Online: everyone waits on the grid until the host says go. */
  begin() { if (this.state === 'waiting') this.state = 'countdown'; }

  stepKart(k, h, racing) {
    if (k.remote) return this.stepRemote(k, h);
    const c = this.cheats;
    if (c) {
      k.cheatMul = k.isPlayer ? c.speed : c.rivals; k.god = k.isPlayer && c.god;
      if (k.isPlayer && c.star && racing && !k.finished) k.star = Math.max(k.star, 0.25);
    }
    let inp;
    if (k.isPlayer) inp = (racing && !k.finished) ? this.input : { steer: 0, accel: k.finished ? 0 : 0, brake: k.finished ? 0.2 : 0, drift: false };
    else inp = racing ? this.aiInput(k, h) : { steer: 0, accel: 0, brake: 0, drift: false };
    if (k.isPlayer && k.finished) inp = this.autoDrive(k, h);
    // no more than MOVE metres per physics step, so that no wall, kerb or ramp is skipped
    const n = Math.max(1, Math.ceil((Math.hypot(k.vel.x, k.vel.z) + Math.abs(k.pushX) + Math.abs(k.pushZ)) * h / MOVE));
    for (let i = 0; i < n; i++) k.update(h / n, inp, this.world);
  }

  /** Remote karts follow the last received state, extrapolated a little along their velocity. */
  stepRemote(k, h) {
    const n = k.net; if (!n) return;
    const age = Math.min(0.25, (performance.now() - n.at) / 1000);
    const tx = n.p[0] + n.v[0] * age, ty = n.p[1] + n.v[1] * age, tz = n.p[2] + n.v[2] * age;
    const dx = tx - k.pos.x, dy = ty - k.pos.y, dz = tz - k.pos.z;
    if (dx * dx + dy * dy + dz * dz > 400) k.pos.set(tx, ty, tz);
    else {                                          // moves on at its speed, the rest of the way closed little by little
      const a = 1 - Math.exp(-h * 12), run = age < 0.25 ? h : 0;
      k.pos.x += n.v[0] * run + (dx - n.v[0] * run) * a; k.pos.y += n.v[1] * run + (dy - n.v[1] * run) * a; k.pos.z += n.v[2] * run + (dz - n.v[2] * run) * a;
    }
    k.yaw += wrapPI(n.yaw - k.yaw) * (1 - Math.exp(-h * 14));
    k.vel.set(n.v[0], n.v[1], n.v[2]);
  }

  autoDrive(k, h) { const a = this.aiInput(k, h); a.accel = 0.8; return a; }

  collideKarts() {
    const ks = this.karts;
    for (let i = 0; i < ks.length; i++) for (let j = i + 1; j < ks.length; j++) {
      const a = ks[i], b = ks[j];
      const dx = b.pos.x - a.pos.x, dz = b.pos.z - a.pos.z;
      if (dx > 2.2 || dx < -2.2 || dz > 2.2 || dz < -2.2) continue;
      if (Math.abs(a.pos.y - b.pos.y) > 1.6) continue;
      const d = Math.hypot(dx, dz), R = 1.55;
      if (d >= R || d < 1e-4) continue;
      if (a.remote && b.remote) continue;
      const nx = dx / d, nz = dz / d, pen = (R - d) * (a.remote || b.remote ? 1 : 0.5);
      if (!a.remote) { a.pos.x -= nx * pen; a.pos.z -= nz * pen; }
      if (!b.remote) { b.pos.x += nx * pen; b.pos.z += nz * pen; }
      if (a.star > 0 && b.star <= 0) { if (!b.remote) b.hit(); } else if (b.star > 0 && a.star <= 0) { if (!a.remote) a.hit(); }
      // VehicleCharacter.OnControllerColliderHit: both are thrown apart (a kart at most every crashEvery seconds)...
      const rv = (a.vel.x - b.vel.x) * nx + (a.vel.z - b.vel.z) * nz;
      const ca = a.crashT <= 0, cb = b.crashT <= 0;
      // side to side, the one who drives into the other is thrown back less, and a kart running into the back of another loses
      // most of the difference in speed (in the original both sides get the same)
      const va = a.vel.x * nx + a.vel.z * nz, vb = -(b.vel.x * nx + b.vel.z * nz);
      const ram = Math.abs(nx * Math.sin(a.yaw) + nz * Math.cos(a.yaw)) < 0.6 ? clamp((va - vb) / 8, -1, 1) * RAM : 0;
      if (ca) { a.crashT = T.crashEvery; if (!a.remote) { const f = T.crash * (1 - ram); a.pushX = -nx * f; a.pushZ = -nz * f; } }
      if (cb) { b.crashT = T.crashEvery; if (!b.remote) { const f = T.crash * (1 + ram); b.pushX = nx * f; b.pushZ = nz * f; } }
      a.lastHit = b; b.lastHit = a; a.hitAt = b.hitAt = this.time;
      if (rv > 0) {                                 // ...and share their speed along the push: running into a slower kart costs speed
        const nose = ram ? 0 : clamp((va - vb) / Math.max(1, Math.abs(va) + Math.abs(vb)), -1, 1) * NOSE;   // >0: a ran into b
        if (!a.remote) this.shove(a, -nx * rv * (0.5 + nose), -nz * rv * (0.5 + nose));
        if (!b.remote) this.shove(b, nx * rv * (0.5 - nose), nz * rv * (0.5 - nose));
      }
      if ((ca || cb) && (rv > 3 || ca && cb)) { a.events.push('bump'); b.events.push('bump'); a.bump = b.bump = 1; }
    }
  }
  /** changes a kart's velocity: the part along its heading is its speed, the rest a sideways slide */
  shove(k, x, z) {
    const sx = Math.sin(k.yaw), cz = Math.cos(k.yaw);
    k.speed = Math.max(k.speed + x * sx + z * cz, -T.reverse); k.lat += -x * cz + z * sx;
    k.vel.x += x; k.vel.z += z;
  }

  // ------------------------------------------------------------------ progress / laps
  trackProgress(k) {
    const pr = this.path.project(k.pos, k.wp, this._pr);
    k.wp = pr.idx; k.pathT = pr.t; k.pathDist = pr.dist;
    k.along = this.path.at[pr.idx] + pr.t * this.path.len[pr.idx]; k.side = this.path.side(k.pos, pr.idx, pr.t);
    let f = pr.idx + pr.t;
    let d = f - k.frac;
    if (d < -this.path.n / 2) d += this.path.n; else if (d > this.path.n / 2) d -= this.path.n;
    k.frac = (k.frac + d + this.path.n * 100) % this.path.n;
    if (k.remote) {
      if (k.netFinished && !k.finished && (this.state === 'racing' || this.state === 'finishing')) {
        k.finished = true; k.finishTime = k.netFinishTime || this.raceTime; this.finishOrder.push(k); k.item = null;
        // online: once a player is through, the others have the end timer to finish
        if (k.human && this.state === 'racing') { this.state = 'finishing'; this.endTimer = ONLINE_END; }
      }
      return;
    }
    k.progress += d;
    // wrong way
    k.wrongWay = k.isPlayer ? (k.speed > 12 && d < -0.002 ? Math.min(2, k.wrongWay + 0.03) : Math.max(0, k.wrongWay - 0.03)) : 0;
    // checkpoints
    if (!k.finished && (this.state === 'racing' || this.state === 'finishing')) {
      const cp = this.cps[k.cpNext];
      if (cp && this.passed(k, cp)) {
        const idx = k.cpNext;
        // respawn point = racing line at this checkpoint
        const wi = this.path.p.reduce((bi, p, i) => (p.distanceToSquared(cp.c) < this.path.p[bi].distanceToSquared(cp.c) ? i : bi), 0);
        k.respawnPoint.copy(this.path.p[wi]).y += 1.2; k.respawnYaw = this.path.yaw[wi];
        k.cpNext = (idx + 1) % this.cps.length;
        if (idx === 0) {
          k.lap++;
          // lap 1 runs from the start signal, not from the first crossing of the line (the original's lap
          // timer is already counting while the karts roll up to the line)
          if (k.lap > 1) { const lt = this.raceTime - k.lapStart; k.lapTimes.push(lt); if (lt < k.best) k.best = lt; if (k.isPlayer) this.events.push({ type: 'lap', lap: k.lap - 1, time: lt, best: lt <= k.best }); k.lapStart = this.raceTime; }
          if (k.lap > this.laps) this.kartFinished(k);
          else if (k.isPlayer && k.lap > 1) this.events.push({ type: 'newlap', lap: k.lap });
        }
      }
    }
  }

  /** the kart is in the checkpoint, or went through it since the last frame (they are 10 m deep) */
  passed(k, cp) {
    if (cp.contains(k.pos)) return true;
    const d = k.from ? k.from.distanceTo(k.pos) : 0; if (d < 4 || d > 30) return false;
    for (let x = 4; x < d; x += 4) if (cp.contains(this._v.lerpVectors(k.pos, k.from, x / d))) return true;
    return false;
  }

  kartFinished(k) {
    k.finished = true; k.finishTime = this.raceTime; this.finishOrder.push(k);
    if (k.isPlayer) {
      this.events.push({ type: 'playerfinish', place: this.finishOrder.length });
      if (this.state !== 'finishing') { this.state = 'finishing'; this.endTimer = this.online ? ONLINE_END : 14; }
    }
    k.item = null;
  }

  finish() {
    if (this.over) return; this.over = true; this.state = 'done';
    this.updateRanks();
    this.events.push({ type: 'done' });
  }

  updateRanks() {
    const arr = this.karts.slice().sort((a, b) => {
      if (a.finished && b.finished) return a.finishTime - b.finishTime;
      if (a.finished) return -1; if (b.finished) return 1;
      return b.progress - a.progress;
    });
    arr.forEach((k, i) => { k.rank = i + 1; });
    this.order = arr;
  }

  checkHazards(k) {
    if (k.remote || k.fallT > 0 || k.hold > 0) return;
    const p = k.pos;
    if (p.y < this.world.minY - 40) return this.startFall(k);
    for (const b of this.falls) if (p.x > b[0] && p.x < b[3] && p.z > b[2] && p.z < b[5] && p.y > b[1] - 25 && p.y < b[4] + 0.2) return this.startFall(k);
    for (const b of this.fallBoxes) if (b.containsFall(p, 25, 0.2)) return this.startFall(k);
    for (const b of this.waterBoxes) if (b.containsFall(p, 25, 0.1)) return this.startFall(k, true);
    for (const b of this.water) if (p.x > b[0] && p.x < b[3] && p.z > b[2] && p.z < b[5] && p.y < b[4] + 0.1 && p.y > b[1] - 25) return this.startFall(k, true);
  }
  startFall(k, water) {
    k.fallT = 0.9; k.drift.on = false; k.boost = 0; k.vel.multiplyScalar(0.2); k.events.push(water ? 'splash' : 'fall');
    if (water) this.particles.burst(k.pos.x, k.pos.y + 0.3, k.pos.z, 0x99ddff, 28, 7, 0.9);
  }

  handleEvents(k) {
    for (const e of new Set(k.events)) {
      const near = this.player && this.player.pos.distanceToSquared(k.pos) < 90 * 90;
      if (k.isPlayer || near) this.events.push({ type: e, kart: k });
      if (e === 'respawn' && k.isPlayer) this.events.push({ type: 'respawned' });
      if (e === 'respawn' && k.ai) { k.ai.chkP = null; k.ai.chkT = 0; k.ai.stuck = 0; k.ai.drift = false; }   // progress counts from here
    }
  }

  // ------------------------------------------------------------------ AI
  /**
   * Bots drive like a player: full throttle along the racing line, slowing only as much as the bend ahead needs
   * (what the kart can still turn at that speed), drifting through long bends and letting go for the drift boost.
   */
  aiInput(k, h) {
    const ai = k.ai || (k.ai = this.newAI());
    const path = this.path, v = this._v, D = this.diff;
    const speed = k.speed, vmax = k.vmax, dr = k.drift;
    // where the kart is really going (it slides sideways in a drift)
    const travel = dr.on && speed > 5 ? Math.atan2(k.vel.x, k.vel.z) : k.yaw;
    const width = path.w[k.wp];
    const atk = this.attack(k, ai, h);
    let look = clamp(8 + Math.abs(speed) * AIM, 9, 48);
    ai.wob += h * 0.6;
    let lat = (ai.offset + Math.sin(ai.wob) * 0.12) * Math.min(width, 9) * 0.4;
    if (atk) { lat = clamp(atk.lat, -width * 0.85, width * 0.85); look = Math.min(look, atk.look); }
    path.ahead(k.wp, k.pathT, look, v, lat);
    const diff = wrapPI(Math.atan2(v.x - k.pos.x, v.z - k.pos.z) - travel);
    // the arc through that point: turn rate 2 v sin(diff) / look
    let steer = clamp(-2 * Math.max(speed, 12) * Math.sin(clamp(diff, -1.5, 1.5)) / look / k.yawMax, -1, 1);

    // speed: as fast as the vehicle goes, less where the bend ahead turns more than the kart can at that speed
    let target = vmax * ai.skill;
    const pl = this.player;
    if (pl && k !== pl && !pl.finished) {             // catch-up, by the distance to the player
      const gap = pl.progress - k.progress;           // >0: the bot is behind the player
      target *= 1 + clamp(gap / 12, -1, 1) * (gap > 0 ? D.rubber : D.rubber * 0.7);
    }
    if (atk && atk.chase) target = Math.max(target, vmax * (1 + D.chase));
    const free = target;
    const rate = D.drift && (ai.drift || dr.on) ? k.driftMid + k.driftAmp : k.yawMax;
    for (let dist = 15; dist <= 135; dist += 15) {
      const turn = Math.abs(wrapPI(path.yawAhead(k.wp, k.pathT, dist) - travel)) * D.corner;
      if (turn < 0.15) continue;
      const vl = rate * (dist + look * 0.5) / turn;   // the line is cut: the bend starts turning before its corner
      if (vl < target) target = vl;
    }
    target = Math.max(target, 18);
    k.speedScale = clamp(free / vmax, 0.5, 1.2);
    if (atk && atk.cap < target) target = atk.cap;
    let accel = speed < target ? 1 : 0;
    let brake = speed > target + 2 ? clamp((speed - target) / 14, 0.2, 1) : 0;
    if (atk && atk.brake) { accel = 0; brake = 1; }

    // drifts: started where the line turns a lot over the next second or so, steered with the drift's own turn
    // rate, let go when the bend opens up (or the kart turned past the line)
    ai.driftCd -= h;
    if (D.drift) {
      const bend = wrapPI(path.yawAhead(k.wp, k.pathT, speed * 0.75 + 8) - travel);
      if (!ai.drift) {
        const near = wrapPI(path.yawAhead(k.wp, k.pathT, 14) - travel) * Math.sign(bend);   // the bend has begun, the same way
        if (atk && atk.cut && k.grounded && speed > 30) {      // swings across in front of the player
          ai.drift = true; ai.driftT = 0; ai.over = 0; ai.cutT = 0.4; steer = atk.cut; ai.swing = true; ai.cuts = (ai.cuts || 0) + 1;
        } else if (!(atk && atk.busy) && ai.driftCd <= 0 && k.grounded && speed > 40 && Math.abs(bend) > (atk ? 0.55 : 0.8) && near > 0.05 && k.pathDist < width * 0.35 && !(k.spin > 0)) {
          ai.drift = true; ai.driftT = 0; ai.over = 0; steer = bend > 0 ? -1 : 1;
        }
      } else {
        ai.driftT += h;
        if (dr.on) {
          const want = 2 * speed * Math.sin(clamp(diff, -1.5, 1.5)) / look * dr.dir;   // turn rate wanted, + into the drift
          const rel = clamp((want - k.driftMid) / k.driftAmp, -1, 1);
          steer = -rel * dr.dir;
          ai.over = want < (k.driftMid - k.driftAmp) * 0.8 ? ai.over + h : 0;   // turning more than the line, even steering out
          const ahead = wrapPI(path.yawAhead(k.wp, k.pathT, 14) - travel) * dr.dir;
          if (ai.swing) { ai.cutT -= h; steer = -dr.dir; if (ai.cutT <= 0) { ai.drift = ai.swing = false; ai.driftCd = 0.6; } }
          else if (ai.over > 0.12 || (ahead < 0.25 && dr.level > 0) || ahead < 0 || dr.t > 3.6 || k.pathDist > width * 0.8) { ai.drift = false; ai.driftCd = 0.8; }
        } else if (ai.driftT > 0.35) { ai.drift = false; ai.driftCd = 0.6; }   // it did not start
        else steer = bend > 0 ? -1 : 1;                             // steer hard into the bend to start it
      }
    } else ai.drift = false;

    if (atk && atk.brake) ai.drift = false;

    // the ground ends ahead (beside a ramp, at a drop): to the side where it goes on; where it ends on both, it is a jump
    if ((ai.edgeT -= h) <= 0) {
      ai.edgeT = 0.06; ai.edge = 0;
      if (k.grounded && speed > 20 && !this.goesOn(k, 0)) { const r = this.goesOn(k, 1), l = this.goesOn(k, -1); if (r !== l) ai.edge = r ? 1 : -1; }
    }
    if (ai.edge) { steer = ai.edge; ai.drift = false; ai.saves = (ai.saves || 0) + 1; }

    // steering reversed by Insanity: like the original's AIController, no drifts, full lock to one side on the road, and
    // allowing for it (so steering right) once off the road
    if (k.reversed > 0) { ai.drift = false; ai.driftCd = 0.5; steer = k.surface & 1 ? clamp(diff * 2.2, -1, 1) : 1; }

    // stuck (against a wall, in a ditch) → back on the line
    if (Math.abs(speed) < 3 && !(atk && atk.brake) && k.hold <= 0 && k.fallT <= 0 && k.spin <= 0 && k.cheatMul > 0) { ai.stuck += h; if (ai.stuck > 2.4) { ai.stuck = 0; k.respawn(); } } else ai.stuck = Math.max(0, ai.stuck - h * 2);
    ai.chkT += h;
    if (ai.chkT > 4) {
      const moved = ai.chkP === null ? 99 : (k.progress - ai.chkP) * path.len[k.wp];
      if (moved < 20 && !ai.foe && k.hold <= 0 && k.fallT <= 0 && k.cheatMul > 0 && !k.finished) { k.respawn(); ai.drift = false; }
      ai.chkT = 0; ai.chkP = k.progress;
    }
    // items
    if (k.item && !k.finished && !(k.itemLock > 0)) {
      ai.itemWait -= h;
      if (ai.itemWait <= 0) {
        const d = this.items.defs[k.item], kind = d.kind;
        const P = d.proj;
        let fire = false, behind = false;
        if (kind === 'throw' || kind === 'ofuda') {
          if (P.homing || P.move === 'seek') fire = k.rank > 1;               // finds its own way to the racer ahead
          else if (d.count >= 8) fire = this.karts.some((o) => o !== k && !o.finished && o.pos.distanceTo(k.pos) < 25);
          else if (P.lob) {                                                   // the rock: where it lands, and where the others are by then
            const f = k.forward(this._v2), fast = speed / SPEED >= d.fastSpeedCondition, up = fast ? d.forceFastUp : d.forceUp;
            const t = (up + Math.sqrt(up * up + 2 * P.gravity * (0.35 + d.offsets[0][1]))) / P.gravity, reach = (fast ? d.forceFast : d.force) * t + 3;
            const x = k.pos.x + f.x * reach, z = k.pos.z + f.z * reach;
            fire = this.karts.some((o) => o !== k && !o.finished && Math.hypot(o.pos.x + o.vel.x * t / SPEED - x, o.pos.z + o.vel.z * t / SPEED - z) < P.blast * 0.8);
          }
          else {                                                              // flies straight: aimed at a kart in line
            const t = this.nearestAhead(k, 40, 0.97), f = k.forward(this._v2);
            fire = !!t && Math.abs((t.pos.x - k.pos.x) * f.z - (t.pos.z - k.pos.z) * f.x) < 2.2;
          }
          if (!fire && ai.itemWait < -6) { fire = true; behind = !!this.nearestBehind(k, 30); }
        } else if (kind === 'frog') fire = !!this.nearestBehind(k, 45) || ai.itemWait < -6;   // a trap for the next one
        else if (kind === 'bomb') { fire = this.karts.some((o) => o !== k && !o.finished && o.pos.distanceTo(k.pos) < (d.range || 25) * 0.6) || ai.itemWait < -8; }
        else if (kind === 'melee' || kind === 'shield') fire = this.karts.some((o) => o !== k && o.pos.distanceTo(k.pos) < 12) || ai.itemWait < -4;
        else fire = Math.abs(steer) < 0.35;
        if (fire) { this.useItem(k, behind); ai.itemWait = 2 + Math.random() * 3; }
      }
    }
    return { steer, accel, brake, drift: ai.drift };
  }

  /** Is there ground to drive on for the next 0.35 s of the way k is moving, or turned a bit to the right (side 1) or left (-1)? */
  goesOn(k, side) {
    const v = Math.hypot(k.vel.x, k.vel.z) || 1, a = side * 0.3, c = Math.cos(a) / v, s = Math.sin(a) / v;
    const dx = k.vel.x * c - k.vel.z * s, dz = k.vel.z * c + k.vel.x * s;      // metre by metre: a kart climbs slopes, not steps
    let x = k.pos.x, y = k.pos.y, z = k.pos.z;
    for (let i = Math.min(32, v * 0.35 | 0); i > 0; i--) {
      x += dx; z += dz;
      const g = this.world.ground(x, y, z, 0.65, 0.9);
      if (!g.found) return false;
      y = g.y;
    }
    return true;
  }

  /**
   * Bots go for the players near them. Ahead of a player: wait for them, get in their way, swing across their front in a
   * drift and hit the brakes. Beside them: ram, back off, ram again. Behind: catch up, in bends on the inside.
   * Returns null, or { lat: metres right of the line to drive at, look, cap: top speed, brake, cut, chase, busy }.
   */
  attack(k, ai, h) {
    const D = this.diff, path = this.path;
    ai.act = '';
    if (!D.gang || k.isPlayer || k.human || k.finished || k.along === undefined || !(this.state === 'racing' || this.state === 'finishing') || this.raceTime < 3.5) return null;
    ai.brakeCd -= h; ai.cutCd -= h; if (ai.brakeT > 0) ai.brakeT -= h;
    const fair = (t) => !t.finished && t.fallT <= 0 && t.hold <= 0 && !(t.invuln > 1) && t.along !== undefined && Math.abs(t.pos.y - k.pos.y) < 6 && Math.hypot(t.vel.x, t.vel.z) > 15;
    if (ai.foe) {
      const g = path.gap(k.along, ai.foe.along);
      ai.foeT -= Math.abs(g) < 45 ? h : h * 0.3;     // (the time they need to meet hardly counts)
      if (ai.foeT <= 0 || !fair(ai.foe) || g < -130 || g > WAIT + 60) {
        if (ai.foeT <= 0) { ai.foeT = between(D.calm) + 2; ai.foe.peace = this.time + between(D.calm); } else ai.foeT = 0.5;   // (nobody takes over at once)
        ai.foe = null;
      }
    } else if ((ai.foeT -= h) <= 0) {
      ai.foeT = 0.25;
      let best = null, bd = 1e9;
      for (const t of this.karts) {
        if (t === k || !(t.isPlayer || t.human) || !fair(t) || t.peace > this.time) continue;
        const g = path.gap(k.along, t.along), d = Math.abs(g);
        if (g < -90 || g > Math.min(WAIT, path.total * 0.4) || d >= bd || this.karts.filter((o) => o.ai && o !== k && o.ai.foe === t).length >= D.gang) continue;
        best = t; bd = d;
      }
      if (best) { ai.foe = best; ai.foeT = between(D.rage); ai.see = best.side; ai.ram = 0; ai.ramIn = true;
        // the first one gets in front of them, the others mostly ram
        const blockers = this.karts.filter((x) => x.ai && x !== k && x.ai.foe === best && x.ai.role === 'block').length;
        ai.role = !blockers || blockers < 2 && Math.random() < 0.35 ? 'block' : 'ram'; ai.flank = Math.random() < 0.5 ? -1 : 1; }
    }
    const t = ai.foe;
    if (!t || k.spin > 0 || k.frozen > 0 || k.reversed > 0 || k.fallT > 0 || !k.grounded) return null;
    const g = path.gap(k.along, t.along), off = k.side - t.side, vt = Math.hypot(t.vel.x, t.vel.z), vmax = k.vmax;
    const foeV = t.vel.x * -path.dir[t.wp].z + t.vel.z * path.dir[t.wp].x;      // how fast they move sideways (+: right)
    ai.see += (t.side + foeV * 0.15 - ai.see) * (1 - Math.exp(-h / D.react));
    const hit = this.time - (k.hitAt ?? -9) < 0.12 && k.lastHit === t;
    const o = this._atk || (this._atk = {}); o.lat = ai.see; o.look = 40; o.cap = 1e9; o.brake = false; o.cut = 0; o.chase = false; o.busy = false;

    const s = off >= 0 ? 1 : -1, inLine = Math.abs(off) < 1.9;
    if (g > 3.2 || g > 0.9 && inLine) {              // ---- ahead of them: get in their way and stay there
      ai.act = 'block'; o.busy = g < 25 && !inLine;
      o.look = inLine ? 30 : 22;
      // let them come up from behind; right in front of them, go slower than they do
      if (g > 11) o.cap = Math.max(vmax * 0.45, vt - Math.min(32, (g - 7) * 1.1));
      else o.cap = inLine ? Math.max(vmax * 0.52, vt * 0.8) : vt + 3;
      if (ai.drift && ai.cutT > 0) {                 // swinging across: straighten up in time to end up in front of them
        ai.act = 'cut'; const vs = Math.abs(k.vel.x * -path.dir[k.wp].z + k.vel.z * path.dir[k.wp].x);
        if (Math.abs(off) < 0.6 + vs * 0.17) ai.cutT = 0;
      } else if (ai.brakeT > 0) { ai.act = 'brake'; o.brake = k.speed > vmax * 0.3; if (hit) ai.brakeT = Math.min(ai.brakeT, 0.15); }
      else if (ai.brakeCd <= 0 && g < 15 && inLine && vt > 30) { ai.brakeT = 0.35 + Math.random() * 0.35; ai.brakeCd = 1.6 + Math.random() * 2; }
      else if (ai.cutCd <= 0 && !ai.drift && g > 3.2 && g < 18 && Math.abs(off) > 2.2 && Math.abs(off) < 9 && vt > 40
        && this.goesOn(k, -s)) {
        o.cut = -s; ai.cutCd = 1.5 + Math.random() * 2; ai.brakeCd = Math.min(ai.brakeCd, 0.4);   // a drift across their front, then the brakes
      }
    } else if (g > -4.5 && ai.role === 'block') {    // ---- beside them, on the way to the front
      ai.act = 'pass'; o.busy = o.chase = true; o.look = 28;
      o.lat = t.side + s * 3.2; if (Math.abs(o.lat) > path.w[k.wp] * 0.85) o.lat = t.side - s * 3.2;
      ai.cutCd = Math.min(ai.cutCd, 0.1);
    } else if (g > -4.5) {                           // ---- beside them: crash into their side, again and again
      ai.act = 'ram'; o.busy = true;
      ai.ram -= h;
      if (hit && ai.ramIn) { ai.ramIn = false; ai.ram = 0.22 + Math.random() * 0.2; }
      else if (ai.ram <= 0) { ai.ramIn = !ai.ramIn; ai.ram = ai.ramIn ? 1.1 : 0.2 + Math.random() * 0.2; }
      o.lat = ai.ramIn ? t.side - s * 2.5 : t.side + s * 4;
      o.look = 17; o.chase = g < 0.5;
      o.cap = vt + clamp((0.6 - g) * 4, -12, 16);    // stays level with them
    } else {                                         // ---- behind them: catch up on the inside of the bend, or straight into them
      ai.act = 'chase'; o.chase = true;
      const bend = wrapPI(path.yawAhead(k.wp, k.pathT, 45) - path.yaw[k.wp]);
      if (Math.abs(bend) > 0.35) ai.flank = bend > 0 ? -1 : 1;        // (a left bend: its inside is on the left)
      if (g > -40) { o.lat = ai.see + ai.flank * (g > -14 ? 2.2 : 1.6); o.look = g > -16 ? 26 : 40; o.busy = g > -14; } else { ai.act = ''; return Object.assign(o, { lat: ai.offset * 2 }); }
    }
    return o;
  }

  nearestBehind(k, maxD) {
    const f = k.forward(new THREE.Vector3());
    for (const o of this.karts) {
      if (o === k || o.finished) continue;
      const dx = o.pos.x - k.pos.x, dz = o.pos.z - k.pos.z, d = Math.hypot(dx, dz);
      if (d < maxD && d > 1 && (dx * f.x + dz * f.z) / d < -0.82) return o;
    }
    return null;
  }

  nearestAhead(k, maxD, cone = 0.82) {
    const f = k.forward(new THREE.Vector3()); let best = null, bd = maxD;
    for (const o of this.karts) {
      if (o === k || o.finished) continue;
      const dx = o.pos.x - k.pos.x, dz = o.pos.z - k.pos.z, d = Math.hypot(dx, dz);
      if (d > bd || d < 1) continue;
      if ((dx * f.x + dz * f.z) / d < cone) continue;
      best = o; bd = d;
    }
    return best;
  }

  // ------------------------------------------------------------------ items
  updateBoxes(dt) {
    for (const b of this.boxes) {
      if (b.cd > 0) { b.cd -= dt; b.mesh.visible = b.cd <= 0; if (b.cd <= 0) b.mesh.scale.setScalar(0.01); }
      else if (b.mesh.scale.x < 1) b.mesh.scale.setScalar(Math.min(1, b.mesh.scale.x + dt * 3));
      b.mesh.rotation.y += dt * 1.8; for (const m of b.mesh.userData.mats || []) m.color.setHSL((this.time * 0.35 + b.pos.x * 0.01) % 1, 0.9, 0.62); b.mesh.position.y = b.pos.y + Math.sin(this.time * 2 + b.pos.x) * 0.15;
      if (b.cd > 0) continue;
      for (const k of this.karts) {
        if (k.remote || k.item || k.finished || k.fallT > 0) continue;
        // the nearest point of this frame's way to the box
        const wx = k.from.x - k.pos.x, wz = k.from.z - k.pos.z, w2 = wx * wx + wz * wz;
        const u = w2 > 1e-6 && w2 < 900 ? clamp(((b.pos.x - k.pos.x) * wx + (b.pos.z - k.pos.z) * wz) / w2, 0, 1) : 0;
        const dx = k.pos.x + wx * u - b.pos.x, dz = k.pos.z + wz * u - b.pos.z;
        if (dx * dx + dz * dz < 4.2 && Math.abs(k.pos.y + 0.6 - b.pos.y) < 2.6) {
          b.cd = this.boxRespawn; b.mesh.visible = false; this.hooks.box?.(this.boxes.indexOf(b));
          k.item = this.rollItem(k); k.itemT = this.time; k.itemLock = ITEM_GIVE_TIME;
          this.particles.burst(b.pos.x, b.pos.y, b.pos.z, 0xc9a6ff, 18, 6, 0.6);
          if (k.isPlayer) this.events.push({ type: 'pickup', item: k.item });
          break;
        }
      }
    }
  }

  /** Online: another player took box `i`. */
  boxTaken(i) { const b = this.boxes[i]; if (!b || b.cd > 0) return; b.cd = this.boxRespawn; b.mesh.visible = false; this.particles.burst(b.pos.x, b.pos.y, b.pos.z, 0xc9a6ff, 18, 6, 0.6); }

  rollItem(k) { return this.items.roll(k.rank - 1, k, this.time); }

  useItem(k, behind = false) {
    if (k.remote || !k.item || k.itemLock > 0 || k.spin > 0 || k.fallT > 0 || k.frozen > 0) return false;
    const id = k.item, ok = this.items.use(this, k, behind);
    if (ok) this.hooks.item?.(k, id, behind);
    // admin cheat: the item stays
    if (ok && k.isPlayer && this.cheats && this.cheats.infItems) { k.item = id; k.itemLock = 0.2; k.chain = null; }
    return ok;
  }

  /** Online: plays another player's item locally (projectiles fly on every screen; each player takes their own hits). */
  remoteItem(k, id, behind) {
    if (!k || !k.remote || !this.items.defs[id]) return;
    k.item = id; this.items.use(this, k, !!behind); k.item = null;
  }

  makeOfuda() { return makeOfuda(); }

  /** Applies a hit to a kart: shields absorb it; `freeze` freezes instead of spinning out, `time` is how long it spins. Returns false when nothing happened. */
  damage(k, { freeze = 0, time } = {}) {
    if (k.remote) return false;   // its owner sees the same hit and reports it
    if (k.god) return false;      // (admin cheat)
    if (k.shield && k.shield.n > 0 && k.invuln <= 0 && k.star <= 0) { k.shield.n--; k.invuln = 0.6; this.events.push({ type: 'shieldhit', kart: k }); return false; }
    if (freeze) {
      if (k.invuln > 0 || k.star > 0) return false;
      k.frozen = Math.max(freeze, 0.6); k.invuln = 2.0; k.boost = 0; k.drift.on = false; k.speed *= 0.25;
      this.events.push({ type: 'kartHit', kart: k }); return true;
    }
    if (k.hit(time)) { k.vel.y = 0; this.events.push({ type: 'kartHit', kart: k }); return true; }
    return false;
  }

  explodeAt(p, range, color = 0xff9a3c) {
    const mesh = makeRing(); mesh.material = mesh.material.clone(); mesh.material.color.setHex(color); mesh.position.copy(p); mesh.scale.setScalar(0.5); this.root.add(mesh);
    this.fx.push({ mesh, t: 0, life: 0.7, grow: range });
    this.particles.burst(p.x, p.y + 0.5, p.z, color, 48, 16, 0.9); this.particles.burst(p.x, p.y + 0.5, p.z, 0xffffff, 18, 10, 0.5);
    this.events.push({ type: 'explode', pos: p.clone() });
  }

  updateProjectiles(dt) {
    for (let i = this.projectiles.length - 1; i >= 0; i--) {
      const p = this.projectiles[i];
      if (!this.items.step(this, p, dt)) { this.root.remove(p.mesh); this.projectiles.splice(i, 1); }
    }
    for (let i = this.fx.length - 1; i >= 0; i--) {
      const f = this.fx[i]; f.t += dt; const u = f.t / f.life;
      f.mesh.scale.setScalar(0.5 + u * f.grow); f.mesh.material.opacity = 0.7 * (1 - u);
      if (u >= 1) { this.root.remove(f.mesh); this.fx.splice(i, 1); }
    }
    // per-kart item effects
    for (const k of this.karts) {
      if (k.remote) { if (k.slash > 0) for (const o of this.karts) { if (o === k || o.remote || o.finished) continue; if (o.pos.distanceToSquared(k.pos) < 5.5 * 5.5 && !(o._slashed > this.time)) { if (this.damage(o) !== false) o._slashed = this.time + 0.8; } } continue; }
      if (k.itemLock > 0) k.itemLock -= dt;
      if (k.chain) { k.chain.t -= dt; if (k.chain.t <= 0) { if (!k.item) { k.item = k.chain.item; k.itemLock = ITEM_GIVE_TIME; if (k.isPlayer) this.events.push({ type: 'pickup', item: k.item }); } k.chain = null; } }
      if (k.shield) { k.shield.t -= dt; if (k.shield.t <= 0 || k.shield.n <= 0) k.shield = null; }
      if (k.frozen > 0) k.frozen -= dt;
      if (k.frogT > 0) k.frogT -= dt;
      if (k.reversed > 0) k.reversed -= dt;
      if (k.slash > 0) {
        k.slash -= dt;
        for (const o of this.karts) { if (o === k || o.finished) continue; if (o.pos.distanceToSquared(k.pos) < 5.5 * 5.5 && !(o._slashed > this.time)) { if (this.damage(o) !== false) o._slashed = this.time + 0.8; } }
      }
    }
  }

  // ------------------------------------------------------------------ visuals
  updateEffects(dt) {
    const P = this.particles;
    for (const k of this.karts) {
      const v = this.visuals.get(k);
      const fwd = k.forward(this._v), left = this._v2.crossVectors(k.up, fwd).normalize();
      const m = this._m4.makeBasis(left, k.up, fwd);
      const q = this._q.setFromRotationMatrix(m);
      v.grp.position.copy(k.pos);
      v.grp.quaternion.copy(q);
      let yawVis = 0;
      if (k.drift.on) yawVis = k.drift.dir * 0.32;
      yawVis += k.spinAngle;
      v.model.rotation.set(0, yawVis, 0);
      if (v.racer) Fumos.animate(v.racer, (k.speed * dt) / 0.32, k.steerVis);
      v.model.position.y = ORIGIN_LIFT + (k.hop > 0 ? Math.sin(k.hop * Math.PI) * 0.35 : 0) + (k.bump > 0 ? Math.sin(k.bump * 6) * 0.03 : 0);
      v.model.rotation.z = -k.steerVis * 0.07 * Math.min(1, Math.abs(k.speed) / 15) + (k.drift.on ? -k.drift.dir * 0.08 : 0);
      if (v.fumo) { v.fumo.rotation.z = k.steerVis * 0.1; v.fumo.rotation.x = clamp(-k.speed / 400, -0.06, 0.05); }
      v.grp.visible = k.fallT <= 0 || k.fallT > 0.25;
      // invulnerability blink
      const blink = k.invuln > 0 && k.hold <= 0 && k.star <= 0 ? ((this.time * 14) | 0) % 2 === 0 : true;
      v.model.visible = blink || k.spin > 0;
      // star: rainbow shimmer, frozen: icy
      if (k.star > 0) this.tint(v, 'star' + (((this.time * 12) | 0) % 24), _c.setHSL((this.time * 1.5) % 1, 1, 0.45));
      else if (k.frozen > 0) this.tint(v, 'frozen', _c.setRGB(0.25, 0.5, 0.7));
      else this.tint(v, '', null);
      // item visuals
      v.shieldG.visible = !!k.shield;
      if (k.shield) v.shieldG.children.forEach((b, i) => { const a = this.time * 3 + i * Math.PI / 2; b.position.set(Math.cos(a) * 1.3, ORIGIN_LIFT + 0.9, Math.sin(a) * 1.3); b.visible = i < k.shield.n; });
      v.slashG.visible = k.slash > 0; if (k.slash > 0) v.slashG.rotation.y = this.time * 14;
      v.frogM.visible = k.frogT > 0; if (k.frogT > 0) v.frogM.rotation.z = Math.sin(this.time * 14) * 0.35;
      // flames
      const on = k.boost > 0 || k.star > 0;
      v.flame.visible = v.flame2.visible = on;
      if (on) v.flame.material = v.flame2.material = v.flame.userData.mats.m;
      if (on) { const s = 0.8 + Math.random() * 0.5; v.flame.scale.set(s, s, 0.8 + Math.random() * 0.9); v.flame2.scale.copy(v.flame.scale).multiplyScalar(0.6); }
      // shadow
      const sh = v.shadow;
      sh.position.set(k.pos.x, k.pos.y + 0.05, k.pos.z);
      sh.quaternion.copy(q); sh.rotation.order = 'YXZ'; sh.quaternion.multiply(this._q.setFromAxisAngle(new THREE.Vector3(1, 0, 0), -Math.PI / 2));
      sh.material.opacity = k.grounded ? 1 : Math.max(0, 1 - Math.max(0, k.pos.y - this._lastGroundY(k)) * 0.15);
      sh.visible = k.fallT <= 0 && !this.scene.userData.sun;   // only where the sun casts no real-time shadow (slow devices)
      // particles
      if (k.grounded && k.drift.on && Math.abs(k.speed) > 8) {
        const col = k.drift.level >= 3 ? 0xc77dff : k.drift.level === 2 ? 0xff9a3c : k.drift.level === 1 ? 0x4fb4ff : 0xffffff;
        for (const sx of [-0.62, 0.62]) {
          const wx = k.pos.x + left.x * sx - fwd.x * 0.9, wy = k.pos.y + 0.2, wz = k.pos.z + left.z * sx - fwd.z * 0.9;
          if (Math.random() < 0.7) P.emit(wx, wy, wz, (Math.random() - 0.5) * 3 - fwd.x * 2, 1.5 + Math.random() * 2, (Math.random() - 0.5) * 3 - fwd.z * 2, col, 0.35);
        }
      }
      if (on && Math.random() < 0.9) P.emit(k.pos.x - fwd.x * 1.7, k.pos.y + 0.5, k.pos.z - fwd.z * 1.7, -fwd.x * 6 + (Math.random() - 0.5) * 2, 1 + Math.random(), -fwd.z * 6 + (Math.random() - 0.5) * 2, 0xffa33c, 0.35);
      if (k.grounded && (k.surface & 1) && Math.abs(k.speed) > 10 && Math.random() < 0.5) P.emit(k.pos.x - fwd.x, k.pos.y + 0.2, k.pos.z - fwd.z, (Math.random() - 0.5) * 2, 2, (Math.random() - 0.5) * 2, 0x7a6a4a, 0.6);
    }
  }
  _lastGroundY(k) { const g = this.world.ground(k.pos.x, k.pos.y + 0.3, k.pos.z, 0.2, 30); return g.found ? g.y : k.pos.y - 30; }
}
