// Race logic: grid, laps, checkpoints, items, AI drivers, camera.
import * as THREE from '../assets/vendor/three.module.min.js';
import { Kart, T } from './kart.js';
import { World } from './world.js';
import { Particles, makeShadow, makeOfuda, makeFlame, makeRing, makeTag } from './fx.js';
import { Fumos } from './fumos.js';

const TAU = Math.PI * 2;
const wrapPI = (a) => { a %= TAU; if (a > Math.PI) a -= TAU; if (a < -Math.PI) a += TAU; return a; };
const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);
const UP = new THREE.Vector3(0, 1, 0);
const _c = new THREE.Color();

export const DIFFICULTY = { easy: { skill: 0.84, rubber: 0.05 }, normal: { skill: 0.92, rubber: 0.07 }, hard: { skill: 1.0, rubber: 0.09 } };
export const ITEM_GIVE_TIME = 2.0;   // PlayerItems._timeItemGive: the roulette runs this long before the item can be used
const COUNT_DELAY = 0.6;            // grid shown before the first number of the countdown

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
  }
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
    out.x += -d.z * lateral; out.z += d.x * lateral;      // left of travel direction is (-dz, dx)
    return i;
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
   *                     difficulty; online: roster, me, isHost, hooks }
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
    this.camPos = new THREE.Vector3(); this.camLook = new THREE.Vector3(); this.camYaw = this.player.yaw; this.camInit = false;
    this.fov = 60; this.shake = 0;
    this.input = { steer: 0, accel: 0, brake: 0, drift: false, item: false };
    this._itemWas = false;
  }

  newAI() { return { offset: (Math.random() - 0.5) * 0.9, wob: Math.random() * 10, stuck: 0, itemWait: 1 + Math.random() * 3, skill: this.diff.skill * (0.95 + Math.random() * 0.07), line: Math.random() }; }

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

  /** Lets this client drive a kart whose owner left (the AI takes over). */
  takeOver(k) { if (!k.remote) return; k.remote = false; k.net = null; if (!k.isPlayer) k.ai = this.newAI(); }

  buildSolo(o) {
    const rs = o.racers, n = Math.min(this.grid.length, rs.length);
    // the player starts from the back of the grid, like in the original (8th of 8 when the lights go out)
    const player = rs.find((r) => r.isPlayer) || rs[0];
    const others = rs.filter((r) => r !== player).slice(0, n - 1);
    const order = [...others, player];
    order.forEach((r, slot) => {
      const k = this.makeKart(r === player ? 'player' : `ai${slot}`, r);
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
    const flame = makeFlame(); flame.position.set(0, 0.42, -1.55); grp.add(flame);
    const flame2 = makeFlame(); flame2.position.set(0.0, 0.42, -1.55); flame2.scale.set(0.6, 0.6, 0.6); grp.add(flame2);
    const shadow = makeShadow(); this.root.add(shadow);
    this.root.add(grp);
    const shieldG = new THREE.Group(); shieldG.visible = false;
    for (let i = 0; i < 4; i++) { const b = new THREE.Mesh(new THREE.SphereGeometry(0.28, 10, 8), new THREE.MeshBasicMaterial({ color: 0xffe36a })); shieldG.add(b); }
    grp.add(shieldG);
    const slashG = new THREE.Group(); slashG.visible = false;
    for (let i = 0; i < 2; i++) { const b = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.06, 2.6), new THREE.MeshBasicMaterial({ color: 0xbfe9ff })); b.position.set(i ? 1.1 : -1.1, 0.9, 0.2); slashG.add(b); }
    grp.add(slashG);
    const frogM = this.items.model('frog', { size: 0.9 }); frogM.visible = false; frogM.position.set(0, 1.9, -0.1); grp.add(frogM);
    if (k.human && !k.isPlayer) { const tag = makeTag(k.name); tag.position.set(0, 2.55, 0); grp.add(tag); }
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

    // fixed sub-steps for stable physics
    const step = 1 / 120; let rem = dt;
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
    let inp;
    if (k.isPlayer) inp = (racing && !k.finished) ? this.input : { steer: 0, accel: k.finished ? 0 : 0, brake: k.finished ? 0.2 : 0, drift: false };
    else inp = racing ? this.aiInput(k, h) : { steer: 0, accel: 0, brake: 0, drift: false };
    if (k.isPlayer && k.finished) inp = this.autoDrive(k, h);
    k.update(h, inp, this.world);
  }

  /** Remote karts follow the last received state, extrapolated a little along their velocity. */
  stepRemote(k, h) {
    const n = k.net; if (!n) return;
    const age = Math.min(0.25, (performance.now() - n.at) / 1000);
    const tx = n.p[0] + n.v[0] * age, ty = n.p[1] + n.v[1] * age, tz = n.p[2] + n.v[2] * age;
    const dx = tx - k.pos.x, dy = ty - k.pos.y, dz = tz - k.pos.z;
    if (dx * dx + dy * dy + dz * dz > 144) k.pos.set(tx, ty, tz);
    else { const a = 1 - Math.exp(-h * 12); k.pos.x += dx * a; k.pos.y += dy * a; k.pos.z += dz * a; }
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
      const rv = (a.vel.x - b.vel.x) * nx + (a.vel.z - b.vel.z) * nz;
      if (rv > 0) {
        const imp = rv * 0.35;
        if (!a.remote) { a.speed *= 0.985; a.lat -= imp * 0.4; }
        if (!b.remote) { b.speed *= 0.985; b.lat += imp * 0.4; } // slide apart a little
        if (rv > 5) { a.events.push('bump'); b.events.push('bump'); }
      }
    }
  }

  // ------------------------------------------------------------------ progress / laps
  trackProgress(k) {
    const pr = this.path.project(k.pos, k.wp, this._pr);
    k.wp = pr.idx; k.pathT = pr.t; k.pathDist = pr.dist;
    let f = pr.idx + pr.t;
    let d = f - k.frac;
    if (d < -this.path.n / 2) d += this.path.n; else if (d > this.path.n / 2) d -= this.path.n;
    k.frac = (k.frac + d + this.path.n * 100) % this.path.n;
    if (k.remote) {
      if (k.netFinished && !k.finished && (this.state === 'racing' || this.state === 'finishing')) { k.finished = true; k.finishTime = k.netFinishTime || this.raceTime; this.finishOrder.push(k); k.item = null; }
      return;
    }
    k.progress += d;
    // wrong way
    k.wrongWay = k.isPlayer ? (k.speed > 6 && d < -0.002 ? Math.min(2, k.wrongWay + 0.03) : Math.max(0, k.wrongWay - 0.03)) : 0;
    // checkpoints
    if (!k.finished && (this.state === 'racing' || this.state === 'finishing')) {
      const cp = this.cps[k.cpNext];
      if (cp && cp.contains(k.pos)) {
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

  kartFinished(k) {
    k.finished = true; k.finishTime = this.raceTime; this.finishOrder.push(k);
    if (k.isPlayer) { this.events.push({ type: 'playerfinish', place: this.finishOrder.length }); this.state = 'finishing'; this.endTimer = this.online ? 40 : 14; }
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
    for (const e of k.events) {
      const near = this.player && this.player.pos.distanceToSquared(k.pos) < 90 * 90;
      if (k.isPlayer || near) this.events.push({ type: e, kart: k });
      if (e === 'respawn' && k.isPlayer) this.events.push({ type: 'respawned' });
    }
  }

  // ------------------------------------------------------------------ AI
  aiInput(k, h) {
    const ai = k.ai || (k.ai = { offset: 0, wob: 0, stuck: 0, itemWait: 2, skill: 0.9, line: 0.5 });
    const path = this.path, v = this._v, v2 = this._v2;
    const speed = k.speed;
    const look = clamp(8 + Math.abs(speed) * 0.85, 9, 38);
    ai.wob += h * 0.6;
    const width = path.w[k.wp];
    const lat = (ai.offset + Math.sin(ai.wob) * 0.18) * Math.min(width, 9) * 0.5;
    path.ahead(k.wp, k.pathT, look, v, lat);
    const dx = v.x - k.pos.x, dz = v.z - k.pos.z;
    const desired = Math.atan2(dx, dz);
    const diff = wrapPI(desired - k.yaw);
    let steer = clamp(-diff * 2.2, -1, 1);
    // upcoming bend
    const i0 = k.wp, i1 = (k.wp + 1 + (speed > 28 ? 1 : 0)) % path.n, i2 = (k.wp + 3 + (speed > 28 ? 1 : 0)) % path.n;
    const sev = Math.abs(wrapPI(path.yaw[i2] - path.yaw[i0]));
    const vmax = k.vmax || T.vmax;
    let target = vmax * ai.skill * (1 - clamp((sev - 0.22) * 0.95, 0, 0.5));
    // rubber band relative to the player
    const pl = this.player;
    if (pl && k !== pl && !pl.finished) {
      const gap = pl.progress - k.progress;           // >0: AI is behind the player
      target *= 1 + clamp(gap / 14, -1, 1) * (gap > 0 ? this.diff.rubber : this.diff.rubber * 0.8);
    }
    if (k.surface & 1) target *= 0.7;
    k.speedScale = clamp(target / vmax, 0.4, 1.2);
    const accel = speed < target ? 1 : 0;
    const brake = speed > target * 1.12 ? clamp((speed - target) / 14, 0, 0.8) : 0;
    // stuck → respawn
    if (Math.abs(speed) < 1.8 && k.hold <= 0 && k.fallT <= 0 && k.spin <= 0) { ai.stuck += h; if (ai.stuck > 2.4) { ai.stuck = 0; k.respawn(); } } else ai.stuck = Math.max(0, ai.stuck - h * 2);
    // items
    if (k.item && !k.finished && !(k.itemLock > 0)) {
      ai.itemWait -= h;
      if (ai.itemWait <= 0) {
        const d = this.items.defs[k.item], kind = d.kind;
        const t = this.nearestAhead(k, 45);
        let fire = false, behind = false;
        if (kind === 'throw' || kind === 'ofuda' || kind === 'frog') { if (t) fire = true; else if (ai.itemWait < -6) { fire = true; behind = !!this.nearestBehind(k, 30); } }
        else if (kind === 'bomb') { fire = this.karts.some((o) => o !== k && !o.finished && o.pos.distanceTo(k.pos) < (d.range || 25) * 0.6) || ai.itemWait < -8; }
        else if (kind === 'melee' || kind === 'shield') fire = this.karts.some((o) => o !== k && o.pos.distanceTo(k.pos) < 12) || ai.itemWait < -4;
        else fire = Math.abs(steer) < 0.35;
        if (fire) { this.useItem(k, behind); ai.itemWait = 2 + Math.random() * 3; }
      }
    }
    return { steer, accel, brake, drift: false };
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

  nearestAhead(k, maxD) {
    const f = k.forward(new THREE.Vector3()); let best = null, bd = maxD;
    for (const o of this.karts) {
      if (o === k || o.finished) continue;
      const dx = o.pos.x - k.pos.x, dz = o.pos.z - k.pos.z, d = Math.hypot(dx, dz);
      if (d > bd || d < 1) continue;
      if ((dx * f.x + dz * f.z) / d < 0.82) continue;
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
        const dx = k.pos.x - b.pos.x, dz = k.pos.z - b.pos.z;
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
    return ok;
  }

  /** Online: plays another player's item locally (projectiles fly on every screen; each player takes their own hits). */
  remoteItem(k, id, behind) {
    if (!k || !k.remote || !this.items.defs[id]) return;
    k.item = id; this.items.use(this, k, !!behind); k.item = null;
  }

  makeOfuda() { return makeOfuda(); }

  /** Applies a hit to a kart: shields absorb it; `freeze` freezes instead of spinning out. Returns false when nothing happened. */
  damage(k, { freeze = 0 } = {}) {
    if (k.remote) return false;   // its owner sees the same hit and reports it
    if (k.shield && k.shield.n > 0 && k.invuln <= 0 && k.star <= 0) { k.shield.n--; k.invuln = 0.6; this.events.push({ type: 'shieldhit', kart: k }); return false; }
    if (freeze) {
      if (k.invuln > 0 || k.star > 0) return false;
      k.frozen = Math.max(freeze, 0.6); k.invuln = 2.0; k.boost = 0; k.drift.on = false; k.speed *= 0.25;
      this.events.push({ type: 'kartHit', kart: k }); return true;
    }
    if (k.hit()) { k.vel.y = 0; this.events.push({ type: 'kartHit', kart: k }); return true; }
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
      v.model.position.y = 0.04 + (k.hop > 0 ? Math.sin(k.hop * Math.PI) * 0.35 : 0) + (k.bump > 0 ? Math.sin(k.bump * 6) * 0.03 : 0);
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
      if (k.shield) v.shieldG.children.forEach((b, i) => { const a = this.time * 3 + i * Math.PI / 2; b.position.set(Math.cos(a) * 1.3, 0.9, Math.sin(a) * 1.3); b.visible = i < k.shield.n; });
      v.slashG.visible = k.slash > 0; if (k.slash > 0) v.slashG.rotation.y = this.time * 14;
      v.frogM.visible = k.frogT > 0; if (k.frogT > 0) v.frogM.rotation.y = this.time * 3;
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

  // ------------------------------------------------------------------ camera
  updateCamera(cam, dt, aspect, behind = false) {
    const k = this.player, f = k.forward(new THREE.Vector3());
    const camYawT = Math.atan2(f.x, f.z) + (behind ? Math.PI : 0);
    // blend heading with the velocity direction so drifting looks natural
    if (!this.camInit) { this.camYaw = camYawT; this.camInit = true; }
    let dy = wrapPI(camYawT - this.camYaw);
    if (behind !== !!this._behind) { this._behind = behind; this.camYaw = camYawT; dy = 0; this.camPos.set(0, 0, 0); this.camLook.set(0, 0, 0); } // LookBehindPivot flips at once
    this.camYaw += dy * Math.min(1, dt * (k.drift.on ? 2.2 : 5.5));
    const portrait = aspect < 1;
    const back = portrait ? 7.4 : 6.0, height = portrait ? 3.4 : 2.7;
    const sp = Math.abs(k.speed);
    const dist = back + clamp(sp / T.vmax, 0, 1.2) * 1.4 + (k.boost > 0 ? 1 : 0);
    const dirx = Math.sin(this.camYaw), dirz = Math.cos(this.camYaw);
    const target = new THREE.Vector3(k.pos.x - dirx * dist, k.pos.y + height, k.pos.z - dirz * dist);
    const look = new THREE.Vector3(k.pos.x + dirx * 4.5, k.pos.y + 1.2, k.pos.z + dirz * 4.5);
    if (k.fallT > 0) { target.copy(this.camPos); look.copy(k.pos); }
    const lag = 1 - Math.exp(-dt * (k.fallT > 0 ? 1 : 11));
    this.camPos.lerp(target, this.camPos.lengthSq() === 0 ? 1 : lag);
    this.camLook.lerp(look, this.camLook.lengthSq() === 0 ? 1 : 1 - Math.exp(-dt * 14));
    // stay above the ground
    const g = this.world.ground(this.camPos.x, this.camPos.y + 3, this.camPos.z, 0.5, 8);
    if (g.found && this.camPos.y < g.y + 1.1) this.camPos.y = g.y + 1.1;
    cam.position.copy(this.camPos);
    if (k.bump > 0.2 || k.spin > 0) { this.shake = 0.15; }
    this.shake = Math.max(0, this.shake - dt);
    if (this.shake > 0) cam.position.add(new THREE.Vector3((Math.random() - 0.5) * 0.25, (Math.random() - 0.5) * 0.25, (Math.random() - 0.5) * 0.25));
    cam.lookAt(this.camLook);
    const baseFov = portrait ? 72 : 62;
    const targetFov = baseFov + clamp(sp / T.vmax, 0, 1.4) * 9 + (k.boost > 0 ? 8 : 0);
    this.fov += (targetFov - this.fov) * Math.min(1, dt * 4);
    if (Math.abs(cam.fov - this.fov) > 0.05) { cam.fov = this.fov; cam.updateProjectionMatrix(); }
  }
}
