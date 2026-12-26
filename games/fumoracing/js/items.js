// The original item system: item table (tools/export_items.py), icons, models and the behaviours of every item kind.
import * as THREE from '../assets/vendor/three.module.min.js';

// The item table's throw forces are metres per second (Proyectile.LateUpdate moves by _velocity * deltaTime).
const KMH = 1 / 3.6;
const TOP_KMH = 145;   // KartStats topSpeed: boost "topspeedAdd" values are on top of this
const KART_R = 0.8;    // PlayerKart's CharacterController radius
const LIFT = 0.55;     // a rolling item's centre above the ground
const WALL_R = 0.6, STEP = 0.55;   // an item moves at most STEP between collision checks (less than its radius: no wall is skipped)
const _f = new THREE.Vector3(), _r = new THREE.Vector3(), _v = new THREE.Vector3(), _n = new THREE.Vector3(), _c = new THREE.Vector3();
const UP = new THREE.Vector3(0, 1, 0);

// the frogs (FrogItemBehaviour, JumperFrogBehaviour, BunnyBehaviour prefabs): r = half width, hop = [up, forward] speed,
// wait = seconds between hops, turn = chance (%) of turning back at a hop, run = hop towards a kart in sight
const FROGS = {
  Frog: { model: 'frog', move: 'trap', gravity: 20, life: 75, r: 0.7 },
  JumperFrog: { model: 'frog', tex: 'jumperfrog', move: 'trap', gravity: 40, life: 65, r: 0.7, hop: [8, 8], wait: 0.125, turn: 10 },
  Bnuuy: { model: 'bnuuy', move: 'trap', gravity: 40, life: 60, r: 1.4, hop: [10, 8], wait: 0.125, turn: 1, sight: 35, run: [9, 28], grab: 3 },
};
const HOPS_TO_TURN = 5;   // _jumpsToChangeDirection

/** small seeded random generator: a hopping frog takes the same turns on every online player's screen */
const seeded = (a) => () => { a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };

/** audio clip used by the original item sounds -> our exported sfx names */
const SFX = { star: 'sfx_star', starblue: 'sfx_starblue', yy: 'sfx_yy', yyh: 'sfx_yyh', frog: 'sfx_frog', bnnuy: 'sfx_bnuuy', rock: 'sfx_rock',
  bomb: 'sfx_bomb', freezebomb: 'sfx_freeze', ofuda: 'sfx_ofuda', boost: 'sfx_boost' };
export const ITEM_SFX = ['sfx_star', 'sfx_starblue', 'sfx_yy', 'sfx_yyh', 'sfx_frog', 'sfx_bnuuy', 'sfx_rock', 'sfx_explode2', 'sfx_warning'];

async function fetchBin(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url}: ${res.status}`);
  return await new Response(res.body.pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
}

export class Items {
  static async load(base, renderer) {
    const [defs, info] = await Promise.all([fetch(`${base}/items.json`).then((r) => r.json()), fetch(`${base}/models.json`).then((r) => r.json())]);
    const buf = await fetchBin(`${base}/models.bin.gz`);
    const texs = await Promise.all(info.textures.map((t) => new Promise((res) => new THREE.TextureLoader().load(`${base}/${t.file}`, (x) => { x.colorSpace = THREE.SRGBColorSpace; x.anisotropy = 2; res(x); }, undefined, () => res(null)))));
    const geoms = info.meshes.map((m) => {
      const n = m.n, g = new THREE.BufferGeometry();
      const nor4 = new Int8Array(buf, m.nor, n * 4), nor = new Float32Array(n * 3);
      for (let i = 0; i < n; i++) { nor[i * 3] = nor4[i * 4] / 127; nor[i * 3 + 1] = nor4[i * 4 + 1] / 127; nor[i * 3 + 2] = nor4[i * 4 + 2] / 127; }
      g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(buf, m.pos, n * 3), 3));
      g.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
      g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(buf, m.uv, n * 2), 2));
      let total = 0; m.groups.forEach(([, c]) => { total += c; });
      const big = n > 65535, idx = big ? new Uint32Array(total) : new Uint16Array(total); let p = 0;
      m.groups.forEach(([off, c]) => { if (!c) return; idx.set(big ? new Uint32Array(buf, off, c) : new Uint16Array(buf, off, c), p); p += c; });
      g.setIndex(new THREE.BufferAttribute(idx, 1)); g.computeBoundingBox(); g.computeBoundingSphere();
      return g;
    });
    return new Items(base, defs, info, geoms, texs);
  }

  constructor(base, defs, info, geoms, texs) {
    this.base = base; this.defs = defs; this.info = info; this.geoms = geoms; this.texs = texs;
    // generic pool per rank (0 = first place)
    this.pool = [];
    for (let r = 0; r < 12; r++) this.pool.push(Object.values(defs).filter((d) => !d.char && d.min >= 0 && d.max >= 0 && r >= d.min && r <= d.max));
    this.exclusive = Object.values(defs).filter((d) => d.char && d.max >= 0);
    this._cache = new Map();
  }

  icon(id) { const d = this.defs[id]; return d && d.icon ? `${this.base}/${d.icon}` : ''; }
  sfx(id) { const d = this.defs[id]; return (d && SFX[d.sound]) || 'sfx_pickup'; }

  /** model instance for a projectile / pickup, scaled to `size` metres */
  model(name, { tex, color, size = 1 } = {}) {
    const mi = this.info.models[name];
    const g = new THREE.Group();
    if (mi) {
      for (const gi of mi.meshes) {
        const geo = this.geoms[gi];
        const mat = new THREE.MeshLambertMaterial({ side: THREE.DoubleSide });
        const tn = tex || name; const ti = this.info.tex[tn];
        if (ti !== undefined && this.texs[ti]) mat.map = this.texs[ti]; else if (color) mat.color.setRGB(...color);
        if (name === 'star') { mat.color.setRGB(...(color || [1, 1, 1])); mat.emissive.setRGB(...(color || [1, 1, 1])).multiplyScalar(0.45); }
        g.add(new THREE.Mesh(geo, mat));
      }
      const box = new THREE.Box3().setFromObject(g); const sz = box.getSize(new THREE.Vector3()); const m = Math.max(sz.x, sz.y, sz.z) || 1;
      const ctr = box.getCenter(new THREE.Vector3());
      g.children.forEach((c) => { c.position.sub(ctr); });
      const wrap = new THREE.Group(); wrap.add(g); wrap.scale.setScalar(size / m); return wrap;
    }
    if (name === 'rock') { const m = new THREE.Mesh(new THREE.IcosahedronGeometry(size * 0.5, 0), new THREE.MeshLambertMaterial({ color: new THREE.Color(...(color || [.5, .47, .44])) })); g.add(m); return g; }
    const m = new THREE.Mesh(new THREE.SphereGeometry(size * 0.35, 12, 8), new THREE.MeshBasicMaterial({ color: new THREE.Color(...(color || [1, 1, 1])) }));
    g.add(m); return g;
  }

  /** the original item box: a pyramid with a "?" (its shader cycles through colours) */
  makeBox() {
    const wrap = new THREE.Group();
    const mi = this.info.models.box;
    if (!mi) return wrap;
    const mats = [];
    for (const gi of mi.meshes) {
      const geo = this.geoms[gi];
      const text = geo.getAttribute('position').count > 300;
      const mat = new THREE.MeshBasicMaterial({ color: text ? 0xffffff : 0xffffff, transparent: !text, opacity: text ? 1 : 0.8, side: THREE.DoubleSide });
      if (!text) mats.push(mat);
      wrap.add(new THREE.Mesh(geo, mat));
    }
    const box = new THREE.Box3().setFromObject(wrap); const sz = box.getSize(new THREE.Vector3()); const ctr = box.getCenter(new THREE.Vector3());
    wrap.children.forEach((c) => c.position.sub(ctr));
    const out = new THREE.Group(); out.add(wrap); out.scale.setScalar(2.1 / (Math.max(sz.x, sz.y, sz.z) || 1));
    out.userData.mats = mats;
    return out;
  }

  // ------------------------------------------------------------------ rolling
  roll(rank0, k, time) {
    // character-exclusive items: fixed chance once their cooldown ran out
    for (const d of this.exclusive) {
      if (d.char !== k.charId || rank0 < d.min || rank0 > d.max) continue;
      const last = k.itemUsed?.[d.id] ?? -1e9;
      if (time - last >= d.cooldown && Math.random() * 100 < d.chance) return d.id;
    }
    const pool = this.pool[Math.min(rank0, this.pool.length - 1)];
    if (!pool.length) return 'Power';
    return pool[(Math.random() * pool.length) | 0].id;
  }

  // ------------------------------------------------------------------ using
  /** returns false when nothing happened */
  use(race, k, behind) {
    const id = k.item, d = this.defs[id]; if (!d) return false;
    k.item = null; (k.itemUsed ||= {})[id] = race.time; k.useN = (k.useN || 0) + 1;
    k.forward(_f);
    const mul = 1 + (d.topspeedAdd || 0) / TOP_KMH;
    switch (d.kind) {
      case 'boost': case 'wind':
        k.giveBoost(d.duration, mul);
        if (d.giveOnDone) k.chain = { item: d.giveOnDone, t: d.duration * 0.9 };
        break;
      case 'fullpower':
        k.giveBoost(d.duration, mul); k.star = d.duration; race.events.push({ type: 'star', kart: k });
        break;
      case 'bomb': this.bomb(race, k, d); break;
      case 'throw': this.throw(race, k, d, behind); break;
      case 'ofuda': this.throw(race, k, d, behind); break;
      case 'frog': this.frog(race, k, d); break;
      case 'shield': k.shield = { n: 4, t: 20 }; race.events.push({ type: 'shield', kart: k }); break;
      case 'melee': k.slash = d.duration || 2; break;
      default: break;
    }
    race.events.push({ type: 'useitem', item: id, kart: k });
    return true;
  }

  bomb(race, k, d) {
    const range = d.range || 25;
    const freeze = d.id === 'FreezeBomb';
    race.explodeAt(k.pos, range, freeze ? 0x9be8ff : 0xff9a3c);
    for (const o of race.karts) {
      if (o === k || o.finished) continue;
      if (o.pos.distanceTo(k.pos) <= range) race.damage(o, freeze ? { freeze: d.duration || 0.75 } : {});
    }
  }

  /** ItemThrow.ShootProyectile: `count` projectiles, each at its offset and angle, at the item's own speed (not added to the kart's) */
  throw(race, k, d, behind) {
    const P = d.proj; if (!P) return;
    const fast = Math.abs(k.speed) * 3.6 >= d.fastSpeedCondition;
    // the lobbed rock lands a set distance ahead, made for karts at 145 m/s: scaled down with this port's karts
    const force = (fast ? d.forceFast : d.force) * (P.lob ? KMH : 1), up = fast ? d.forceFastUp : d.forceUp;
    const n = d.count || 1, target = this.target(race, k, P, behind);
    const dir0 = _f.clone(); if (behind) dir0.multiplyScalar(-1);
    _r.crossVectors(dir0, UP).normalize();
    for (let i = 0; i < n; i++) {
      const yaw = THREE.MathUtils.degToRad(d.spread?.[i] || 0);
      const dir = dir0.clone().applyAxisAngle(UP, yaw);
      const off = d.offsets?.[i] || [0, 0, 0];
      const pos = k.pos.clone().addScaledVector(dir0, (behind ? 2.4 : 2.2) + off[2]).addScaledVector(_r, -off[0]); pos.y += 0.9 + off[1];
      const vel = dir.multiplyScalar(force); vel.y += up;
      this.spawn(race, k, d, pos, vel, target, behind);
    }
  }

  /** who a homing item goes for: the racer one place ahead (first place for the Ofuda), or one place behind when thrown backwards */
  target(race, k, P, behind) {
    const o = race.order; if (!o || !(P.homing || P.move === 'seek')) return null;
    let t = P.move === 'seek' ? (P.first ? o[0] : o[k.rank - 2]) : behind ? o[k.rank] : o[k.rank - 2];
    if (P.move === 'seek' && (!t || t === k)) t = o[k.rank];
    return t && t !== k && !t.finished ? t : null;
  }

  /** FrogItem: put down behind the kart, where it waits (Frog), hops across the road (JumperFrog) or hunts karts (Bnuuy) */
  frog(race, k, d) {
    const pos = k.pos.clone().addScaledVector(_f, -2.6); pos.y += 0.7;
    this.spawn(race, k, { ...d, proj: FROGS[d.id] || FROGS.Frog }, pos, new THREE.Vector3(), null);
    const p = race.projectiles[race.projectiles.length - 1];
    p.rnd = seeded((k.idx | 0) * 7919 + k.useN * 104729);
    p.dir = new THREE.Vector3().crossVectors(_f, UP).setY(0).normalize().multiplyScalar(p.rnd() < 0.5 ? -1 : 1);
  }

  spawn(race, k, d, pos, vel, target, back = false) {
    const P = d.proj;
    const mesh = P.model === 'ofuda' ? race.makeOfuda() : this.model(P.model, { tex: P.tex, color: P.color, size: P.model === 'rock' ? 2.2 : P.model === 'snake' ? 1.6 : P.model === 'yinyang' || P.move === 'trap' ? 1.5 : 1.2 });
    race.root.add(mesh); mesh.position.copy(pos);
    race.projectiles.push({ P, d, mesh, pos, vel, owner: k, target, back, age: 0, speed: vel.length(), ground: false, wait: 0, hops: 0 });
  }

  // ------------------------------------------------------------------ projectile simulation
  /** one frame of a projectile; false when it is gone */
  step(race, p, dt) {
    const P = p.P; p.age += dt;
    if (p.age > P.life || p.pos.y < race.world.minY - 40) return false;
    const alive = P.move === 'seek' ? this.seek(race, p, dt) : P.move === 'trap' ? this.trap(race, p, dt) : this.fly(race, p, dt);
    p.mesh.position.copy(p.pos);
    if (P.model === 'ofuda') { if (!p.on) p.mesh.lookAt(p.pos.x + p.vel.x, p.pos.y + p.vel.y, p.pos.z + p.vel.z); }
    else if (P.model === 'star' || P.model === 'yinyang') p.mesh.rotation.y += dt * 9;
    else if (P.model === 'rock') p.mesh.rotation.x += dt * 7.9;
    else if (p.vel.x || p.vel.z) p.mesh.rotation.y = Math.atan2(p.vel.x, p.vel.z);
    return alive;
  }

  /** the first kart the item touches (its owner only where the original's `_collidesOwner` is on, or a trap they come back to) */
  touched(race, p, own) {
    const r = (p.P.r || 1.1) + KART_R;
    for (const o of race.karts) {
      if (o.fallT > 0 || (o === p.owner && !own)) continue;
      const dx = o.pos.x - p.pos.x, dz = o.pos.z - p.pos.z, dy = o.pos.y + 0.6 - p.pos.y;
      if (dx * dx + dz * dz < r * r && Math.abs(dy) < 1.8) return o;
    }
    return null;
  }

  /** gravity and ground: a rolling item is pressed down (`stick`) and follows slopes, else it falls. Returns true on the ground. */
  fall(race, p, h) {
    const P = p.P;
    p.vel.y = p.ground && P.stick ? -P.stick : p.vel.y - P.gravity * h;
    p.pos.addScaledVector(p.vel, h);
    const g = race.world.ground(p.pos.x, p.pos.y, p.pos.z, 0.6, 0.7 + Math.max(0, -p.vel.y * h));
    p.ground = g.found && p.pos.y - LIFT <= g.y && (p.vel.y <= 0 || g.y - p.pos.y + LIFT > 0.3);
    if (p.ground) p.pos.y = g.y + LIFT;
    return p.ground;
  }

  /** Proyectile / HomingProyectile / InsanityBehaviour: thrown items */
  fly(race, p, dt) {
    const P = p.P, v = p.vel;
    if (P.homing) this.steer(race, p, dt);
    const n = Math.max(1, Math.ceil(Math.max(Math.hypot(v.x, v.z), P.stick ? 0 : Math.abs(v.y)) * dt / STEP)), h = dt / n;
    for (let i = 0; i < n; i++) {
      let end = false;
      if (P.ghost) p.pos.addScaledVector(v, h);
      else {
        const land = this.fall(race, p, h);
        if (land && P.blast) end = true;
        _c.copy(p.pos);
        if (race.world.wall(_c, WALL_R, _n, p.pos.y - LIFT + 0.35)) {
          if (P.destroy) end = true;                       // stars and rocks break
          else {                                           // yin-yangs bounce off, homing items slide along
            const l = Math.hypot(_n.x, _n.z) || 1, nx = _n.x / l, nz = _n.z / l, vn = v.x * nx + v.z * nz;
            if (vn < 0) { v.x -= nx * vn * (1 + P.bounce); v.z -= nz * vn * (1 + P.bounce); }
            p.pos.x = _c.x; p.pos.z = _c.z;
          }
        }
      }
      const o = this.touched(race, p, P.owner && p.age > 0.2);
      if (o) { this.strike(race, p, o); return false; }
      if (end) { if (P.blast) this.blast(race, p); return false; }
    }
    // a homing item with nobody to follow stops at the first wall
    return !(P.homing && !p.target && Math.hypot(v.x, v.z) < 5);
  }

  /** HomingProyectile.CustomUpdate: along the track until the target is within `dist`, then straight for it */
  steer(race, p, dt) {
    const P = p.P; let t = p.target; if (!t) return;
    let d = t.pos.distanceTo(p.pos);
    if (d < P.dist && (t.invuln > 0 || t.finished)) {      // somebody else got them: the next racer ahead
      t = race.order[t.rank - 2] || null; if (t === p.owner) t = race.order[t.rank - 2] || null;
      p.target = t = t && !t.finished ? t : null; if (!t) return;
      d = t.pos.distanceTo(p.pos);
    }
    let rate = P.homing;
    if (d < P.dist) { _v.copy(t.pos); _v.y += LIFT; }
    else if (p.back) return;
    else {
      const pr = race.path.project(p.pos, p.wp ?? p.owner.wp, race._pr); p.wp = pr.idx; rate = P.waypoint;
      race.path.ahead(pr.idx, pr.t, Math.max(10, p.speed / rate * 1.5), _v); _v.y += LIFT;
    }
    _v.sub(p.pos); if (!P.ghost) _v.y = 0;
    if (_v.lengthSq() < 1e-4) return;
    const y = p.vel.y; p.vel.lerp(_v.setLength(p.speed), Math.min(1, rate * dt)); if (!P.ghost) p.vel.y = y;
  }

  /** a thrown item reached a kart */
  strike(race, p, o) {
    const P = p.P;
    if (P.blast) { this.blast(race, p); return; }
    if (P.reverse) {                                       // InsanityBehaviour: the steering is reversed for a while
      if (!o.remote && !o.god && !(o.star > 0)) o.reversed = P.reverse;
      race.events.push({ type: 'insane', kart: o }); race.particles.burst(p.pos.x, p.pos.y, p.pos.z, 0xf03ae0, 22, 7, 0.6); return;
    }
    if (race.damage(o, { time: P.stun }) !== false) race.particles.burst(p.pos.x, p.pos.y, p.pos.z, 0xffe27a, 14, 7, 0.5);
  }

  /** RockExplosionFX: everyone around the landing spot is hit, except the thrower */
  blast(race, p) {
    const R = p.P.blast;
    race.explodeAt(p.pos, R, 0xc9b090);
    for (const o of race.karts) if (o !== p.owner && !o.finished && o.pos.distanceTo(p.pos) < R + KART_R) race.damage(o, { time: p.P.stun });
  }

  /** OfudaBehaviour: flies high along the track, sticks above its target, comes down on it for `fuse` seconds and explodes */
  seek(race, p, dt) {
    const P = p.P, t = p.target;
    if (!t || t.finished) return false;
    if (!p.on) {
      if (t.pos.distanceTo(p.pos) < P.dist) { p.on = true; p.t = 0; p.off = p.pos.clone().sub(t.pos); p.off.y -= P.fly; }
      else {
        const pr = race.path.project(p.pos, p.wp ?? p.owner.wp, race._pr); p.wp = pr.idx;
        race.path.ahead(pr.idx, pr.t, 25, _v); _v.y += P.fly; _v.sub(p.pos);
        if (_v.lengthSq() > 1e-4) p.vel.copy(_v.setLength(p.speed));
        p.pos.addScaledVector(p.vel, dt); return true;
      }
    }
    p.t += dt; p.off.multiplyScalar(Math.exp(-6 * dt));
    const u = Math.min(1, p.t / P.fuse);
    p.pos.copy(t.pos).add(p.off); p.pos.y += P.fly + (P.hover - P.fly) * u;
    if (P.model === 'ofuda') p.mesh.rotation.set(0, p.t * 5, 0);
    if (u < 1) return true;
    race.explodeAt(t.pos, 5, P.model === 'ofuda' ? 0xffd27a : 0xff5a66);
    race.damage(t, { time: P.stun });
    return false;
  }

  /** FrogItemBehaviour / JumperFrogBehaviour / BunnyBehaviour: a trap lying, hopping about or chasing a kart */
  trap(race, p, dt) {
    const P = p.P;
    if (P.sight && (!p.target || p.target.finished)) {     // SightComponent: the first kart that comes near
      p.target = null;
      for (const o of race.karts) if (o !== p.owner && !o.finished && o.pos.distanceTo(p.pos) < P.sight) { p.target = o; break; }
    }
    if (!p.ground || P.hop) {
      if (p.ground) {
        p.vel.set(0, 0, 0); p.wait += dt;
        if (p.wait >= (p.target ? 0 : P.wait)) {
          const hop = p.target ? P.run : P.hop;
          if (p.target) p.dir.subVectors(p.target.pos, p.pos).setY(0).normalize();
          else if (p.hops >= HOPS_TO_TURN || p.rnd() * 100 <= P.turn) { p.dir.multiplyScalar(-1); p.hops = 0; }
          p.vel.copy(p.dir).multiplyScalar(hop[1]); p.vel.y = hop[0]; p.wait = 0; p.hops++; p.ground = false;
        }
      }
      if (!p.ground) this.fall(race, p, dt);
      _c.copy(p.pos); if (race.world.wall(_c, WALL_R, _n, p.pos.y - LIFT + 0.35)) { p.pos.x = _c.x; p.pos.z = _c.z; }
    }
    const o = this.touched(race, p, !P.grab && p.age > 1);
    if (!o) return true;
    if (P.grab) {                                          // the bunny jumps on and pulls at the wheel
      if (!o.remote && !o.god && !(o.star > 0)) o.frogT = P.grab;
      race.events.push({ type: 'frogged', kart: o }); race.particles.burst(p.pos.x, p.pos.y, p.pos.z, 0xffffff, 16, 6, 0.5);
    } else { race.explodeAt(p.pos, 4, 0xffa04a); race.damage(o, {}); }
    return false;
  }
}
