// The original item system: item table (tools/export_items.py), icons, models and the behaviours of every item kind.
import * as THREE from '../assets/vendor/three.module.min.js';

const KMH = 1 / 3.6;
const TOP_KMH = 145;   // KartStats topSpeed: boost "topspeedAdd" values are in km/h on top of this
const _f = new THREE.Vector3(), _r = new THREE.Vector3(), _v = new THREE.Vector3(), _n = new THREE.Vector3(), _c = new THREE.Vector3();
const UP = new THREE.Vector3(0, 1, 0);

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
    k.item = null; (k.itemUsed ||= {})[id] = race.time;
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
      case 'ofuda': this.homing(race, k, d, race.order?.[0] && race.order[0] !== k ? race.order[0] : race.nearestAhead(k, 160), behind); break;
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

  throw(race, k, d, behind) {
    const P = d.proj; if (!P) return;
    const fast = Math.abs(k.speed) * 3.6 >= d.fastSpeedCondition;
    const force = (fast ? d.forceFast : d.force) * KMH, up = fast ? d.forceFastUp : d.forceUp;
    const n = d.count || 1;
    const dir0 = _f.clone(); if (behind) dir0.multiplyScalar(-1);
    _r.crossVectors(dir0, UP).normalize();
    for (let i = 0; i < n; i++) {
      const yaw = THREE.MathUtils.degToRad(d.spread?.[i] || 0);
      const dir = dir0.clone().applyAxisAngle(UP, yaw);
      const off = d.offsets?.[i] || [0, 0, 0];
      const pos = k.pos.clone().addScaledVector(dir0, behind ? 2.4 : 2.2).addScaledVector(_r, -off[0]); pos.y += 0.9 + off[1];
      const vel = dir.multiplyScalar(force); vel.y += up;
      this.spawn(race, k, d, pos, vel, null);
    }
  }

  homing(race, k, d, target, behind) {
    const fast = Math.abs(k.speed) * 3.6 >= d.fastSpeedCondition;
    const force = (fast ? d.forceFast : d.force) * KMH;
    const dir = _f.clone(); if (behind) dir.multiplyScalar(-1);
    const pos = k.pos.clone().addScaledVector(dir, 2.2); pos.y += 0.9;
    this.spawn(race, k, d, pos, dir.multiplyScalar(force), target);
  }

  frog(race, k, d) {
    const tgt = race.nearestAhead(k, 200) || (k.rank > 1 ? race.order[k.rank - 2] : null);
    const pos = k.pos.clone().addScaledVector(_f, 2.2); pos.y += 0.6;
    const speed = (d.id === 'JumperFrog' ? 80 : 65) * KMH * 1.0 + 14;
    const mdl = d.id === 'Bnuuy' ? 'bnuuy' : 'frog';
    const P = { model: mdl, tex: d.id === 'JumperFrog' ? 'jumperfrog' : undefined, gravity: 25, stick: 50, bounce: 0, destroy: 1, life: 14, owner: 0, homing: 4, waypoint: 10, dist: 90, turn: 12, attach: d.id === 'Bnuuy' ? 5 : 6 };
    this.spawn(race, k, { ...d, proj: P }, pos, _f.clone().multiplyScalar(speed), tgt);
  }

  spawn(race, k, d, pos, vel, target) {
    const P = d.proj;
    const mesh = P.model === 'ofuda' ? race.makeOfuda() : this.model(P.model, { tex: P.tex, color: P.color, size: P.model === 'rock' ? 2.2 : P.model === 'snake' ? 1.6 : P.model === 'yinyang' ? 1.5 : 1.2 });
    race.root.add(mesh); mesh.position.copy(pos);
    race.projectiles.push({ P, d, mesh, pos, vel, owner: k, target, age: 0, speed: vel.length(), hit: new Set() });
  }

  // ------------------------------------------------------------------ projectile simulation
  step(race, p, dt) {
    const P = p.P; p.age += dt;
    const dead = () => p.age > P.life;
    let kill = dead();
    const sp = Math.max(p.speed, 12);
    if (P.homing) {
      // steer towards the target in view, otherwise follow the racing line
      let tgt = p.target && !p.target.finished ? p.target : null;
      if (!tgt && P.dist) {
        let bd = P.dist;
        for (const o of race.karts) { if (o === p.owner || o.finished) continue; const dd = o.pos.distanceTo(p.pos); if (dd < bd) { tgt = o; bd = dd; } }
      }
      _v.set(0, 0, 0);
      let rate = P.homing;
      if (tgt) { _v.copy(tgt.pos); _v.y += 0.6; _v.sub(p.pos); rate = Math.max(P.homing, 2) * 2.5; }
      else {
        race.path.project(p.pos, p.wp ?? 0, race._pr); p.wp = race._pr.idx;
        const ip = (race._pr.idx + 3) % race.path.n; _v.copy(race.path.p[ip]).sub(p.pos); rate = (P.waypoint || P.homing) * 0.35;
      }
      _v.y = 0; if (_v.lengthSq() > 1e-4) {
        _v.normalize();
        const h = _c.set(p.vel.x, 0, p.vel.z); const hl = h.length() || 1; h.divideScalar(hl);
        h.lerp(_v, Math.min(1, rate * dt)).normalize();
        p.vel.x = h.x * Math.max(hl, sp * 0.9); p.vel.z = h.z * Math.max(hl, sp * 0.9);
      }
    }
    p.vel.y -= (P.gravity || 0) * dt;
    p.pos.addScaledVector(p.vel, dt);
    const r = 0.55;
    if (P.gravity || P.stick) {
      const g = race.world.ground(p.pos.x, p.pos.y + 0.6, p.pos.z, 0.5, 1.2);
      if (g.found && p.pos.y - r < g.y && p.vel.y <= 0.5) {
        p.pos.y = g.y + r;
        _n.set(g.nx, g.ny, g.nz);
        if (P.stick > 0) { p.vel.addScaledVector(_n, -p.vel.dot(_n)); }
        else p.vel.y = Math.abs(p.vel.y) * 0.3;
      } else if (P.stick > 0 && g.found && p.pos.y - r < g.y + 0.4) { p.pos.y = g.y + r; p.vel.y = Math.min(p.vel.y, 0); }
    }
    // walls
    _c.copy(p.pos);
    if (race.world.wall(_c, r, _n, p.pos.y - 0.2)) {
      if (P.bounce > 0) {
        const vn = p.vel.x * _n.x + p.vel.z * _n.z;
        if (vn < 0) { p.vel.x -= _n.x * vn * (1 + P.bounce); p.vel.z -= _n.z * vn * (1 + P.bounce); }
        p.pos.x = _c.x; p.pos.z = _c.z;
      } else if (P.homing) { p.pos.x = _c.x; p.pos.z = _c.z; } else kill = true;
    }
    // karts
    for (const o of race.karts) {
      if (o === p.owner && (!P.owner || p.age < 0.5)) continue;
      if (p.hit.has(o) && !P.destroy) continue;
      if (o.fallT > 0) continue;
      const dx = o.pos.x - p.pos.x, dz = o.pos.z - p.pos.z, dy = o.pos.y + 0.6 - p.pos.y;
      if (dx * dx + dz * dz < 2.0 * 2.0 && Math.abs(dy) < 1.8) {
        if (P.attach) { if (!o.remote && !o.god) o.frogT = P.attach; race.events.push({ type: 'frogged', kart: o }); race.particles.burst(p.pos.x, p.pos.y, p.pos.z, 0x7bd86a, 16, 6, 0.5); kill = true; break; }
        if (race.damage(o, {}) !== false) race.particles.burst(p.pos.x, p.pos.y, p.pos.z, 0xffe27a, 14, 7, 0.5);
        p.hit.add(o);
        if (P.destroy || P.homing) { kill = true; break; }
      }
    }
    p.mesh.position.copy(p.pos);
    if (P.model === 'ofuda') p.mesh.lookAt(p.pos.x + p.vel.x, p.pos.y + p.vel.y, p.pos.z + p.vel.z);
    else p.mesh.rotation.y += dt * (P.model === 'star' || P.model === 'yinyang' ? 9 : 0);
    if (P.model === 'snake' || P.model === 'shangai' || P.model === 'frog' || P.model === 'bnuuy') p.mesh.rotation.y = Math.atan2(p.vel.x, p.vel.z);
    return !kill;
  }
}
