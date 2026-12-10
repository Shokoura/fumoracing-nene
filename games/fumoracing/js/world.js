// Collision world: triangle soup + uniform XZ grid. Handles ground height queries and sphere-vs-wall pushes.
import * as THREE from '../assets/vendor/three.module.min.js';

const CELL = 12;

export class World {
  constructor(collision) {
    this.n = collision.n;
    this.tri = collision.tri;     // 9 floats per triangle (three.js coordinates)
    this.tag = collision.tag;     // bit0: off-road, bit3: invisible wall
    this.grid = new Map();
    this.big = [];
    this.nrm = new Float32Array(this.n * 3);
    this.bbox = new Float32Array(this.n * 4); // minX, maxX, minZ, maxZ
    this.maxY = new Float32Array(this.n).fill(-1e9);
    this.minY = Infinity;
    const t = this.tri;
    for (let i = 0; i < this.n; i++) {
      const o = i * 9;
      const ax = t[o], ay = t[o + 1], az = t[o + 2], bx = t[o + 3], by = t[o + 4], bz = t[o + 5], cx = t[o + 6], cy = t[o + 7], cz = t[o + 8];
      const ux = bx - ax, uy = by - ay, uz = bz - az, vx = cx - ax, vy = cy - ay, vz = cz - az;
      let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
      const l = Math.hypot(nx, ny, nz);
      if (l < 1e-9) { this.nrm[i * 3 + 1] = 0; this.bbox.set([1e9, -1e9, 1e9, -1e9], i * 4); continue; }
      nx /= l; ny /= l; nz /= l;
      this.nrm[i * 3] = nx; this.nrm[i * 3 + 1] = ny; this.nrm[i * 3 + 2] = nz;
      const minX = Math.min(ax, bx, cx), maxX = Math.max(ax, bx, cx), minZ = Math.min(az, bz, cz), maxZ = Math.max(az, bz, cz);
      this.bbox.set([minX, maxX, minZ, maxZ], i * 4); this.maxY[i] = Math.max(ay, by, cy);
      this.minY = Math.min(this.minY, ay, by, cy);
      const x0 = Math.floor(minX / CELL), x1 = Math.floor(maxX / CELL), z0 = Math.floor(minZ / CELL), z1 = Math.floor(maxZ / CELL);
      if ((x1 - x0 + 1) * (z1 - z0 + 1) > 300) { this.big.push(i); continue; }
      for (let x = x0; x <= x1; x++) for (let z = z0; z <= z1; z++) {
        const k = x * 65536 + z; let c = this.grid.get(k); if (!c) { c = []; this.grid.set(k, c); } c.push(i);
      }
    }
    this._res = { y: 0, nx: 0, ny: 1, nz: 0, tag: 0, found: false };
  }

  /** Highest walkable surface at (x,z) whose height is within [y - down, y + up]. */
  ground(x, y, z, up = 0.6, down = 2.5, out = this._res) {
    out.found = false;
    let best = -1e9;
    const lo = y - down, hi = y + up;
    const test = (i) => {
      const b = this.bbox;
      if (x < b[i * 4] || x > b[i * 4 + 1] || z < b[i * 4 + 2] || z > b[i * 4 + 3]) return;
      const ny = this.nrm[i * 3 + 1];
      if (ny < 0.35) return;
      const o = i * 9, t = this.tri;
      const ax = t[o], az = t[o + 2], bx = t[o + 3], bz = t[o + 5], cx = t[o + 6], cz = t[o + 8];
      const d = (bz - cz) * (ax - cx) + (cx - bx) * (az - cz);
      if (Math.abs(d) < 1e-9) return;
      const u = ((bz - cz) * (x - cx) + (cx - bx) * (z - cz)) / d;
      const v = ((cz - az) * (x - cx) + (ax - cx) * (z - cz)) / d;
      const w = 1 - u - v;
      if (u < -1e-4 || v < -1e-4 || w < -1e-4) return;
      const h = u * t[o + 1] + v * t[o + 4] + w * t[o + 7];
      if (h < lo || h > hi || h <= best) return;
      best = h; out.y = h; out.nx = this.nrm[i * 3]; out.ny = ny; out.nz = this.nrm[i * 3 + 2]; out.tag = this.tag[i]; out.found = true;
    };
    const c = this.grid.get(Math.floor(x / CELL) * 65536 + Math.floor(z / CELL));
    if (c) for (let k = 0; k < c.length; k++) test(c[k]);
    for (let k = 0; k < this.big.length; k++) test(this.big[k]);
    return out;
  }

  /**
   * Pushes the sphere (center p, radius r) out of steep triangles (walls, undersides).
   * Returns the strongest contact normal in `n` (or false if nothing touched).
   */
  wall(p, r, n, yMin = -1e9) {
    let hit = false, bestPen = 0;
    const t = this.tri;
    const x0 = Math.floor((p.x - r) / CELL), x1 = Math.floor((p.x + r) / CELL), z0 = Math.floor((p.z - r) / CELL), z1 = Math.floor((p.z + r) / CELL);
    const cp = this._cp || (this._cp = new THREE.Vector3());
    const visit = (i) => {
      const ny = this.nrm[i * 3 + 1];
      if (ny > 0.62) return;                      // floors are handled by ground()
      if (this.maxY[i] < yMin) return;            // faces that end at (or below) ground level are not obstacles
      const b = this.bbox;
      if (p.x + r < b[i * 4] || p.x - r > b[i * 4 + 1] || p.z + r < b[i * 4 + 2] || p.z - r > b[i * 4 + 3]) return;
      const o = i * 9;
      closestOnTri(p.x, p.y, p.z, t[o], t[o + 1], t[o + 2], t[o + 3], t[o + 4], t[o + 5], t[o + 6], t[o + 7], t[o + 8], cp);
      if (cp.y < yMin) return;                    // contact below step height (seams, curbs, ramp edges): the ground follower deals with it
      const dx = p.x - cp.x, dy = p.y - cp.y, dz = p.z - cp.z;
      const d2 = dx * dx + dy * dy + dz * dz;
      if (d2 >= r * r) return;
      // one-sided: faces of solid geometry only push from their outside (hidden internal faces are ignored)
      if (dx * this.nrm[i * 3] + dy * this.nrm[i * 3 + 1] + dz * this.nrm[i * 3 + 2] < -1e-4 && d2 > 1e-8) return;
      let d = Math.sqrt(d2), nx, nyy, nz;
      if (d < 1e-5) { nx = this.nrm[i * 3]; nyy = this.nrm[i * 3 + 1]; nz = this.nrm[i * 3 + 2]; d = 0; }
      else { nx = dx / d; nyy = dy / d; nz = dz / d; }
      // keep it a horizontal push so karts don't get launched by wall edges
      const pen = r - d;
      if (pen > bestPen) { bestPen = pen; n.set(nx, nyy, nz); }
      p.x += nx * pen; p.y += nyy * pen * 0.25; p.z += nz * pen;
      hit = true;
    };
    for (let x = x0; x <= x1; x++) for (let z = z0; z <= z1; z++) {
      const c = this.grid.get(x * 65536 + z);
      if (c) for (let k = 0; k < c.length; k++) visit(c[k]);
    }
    for (let k = 0; k < this.big.length; k++) visit(this.big[k]);
    return hit;
  }
}

// Closest point on triangle (Ericson, Real-Time Collision Detection).
function closestOnTri(px, py, pz, ax, ay, az, bx, by, bz, cx, cy, cz, out) {
  const abx = bx - ax, aby = by - ay, abz = bz - az, acx = cx - ax, acy = cy - ay, acz = cz - az;
  const apx = px - ax, apy = py - ay, apz = pz - az;
  const d1 = abx * apx + aby * apy + abz * apz, d2 = acx * apx + acy * apy + acz * apz;
  if (d1 <= 0 && d2 <= 0) return out.set(ax, ay, az);
  const bpx = px - bx, bpy = py - by, bpz = pz - bz;
  const d3 = abx * bpx + aby * bpy + abz * bpz, d4 = acx * bpx + acy * bpy + acz * bpz;
  if (d3 >= 0 && d4 <= d3) return out.set(bx, by, bz);
  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) { const v = d1 / (d1 - d3); return out.set(ax + v * abx, ay + v * aby, az + v * abz); }
  const cpx = px - cx, cpy = py - cy, cpz = pz - cz;
  const d5 = abx * cpx + aby * cpy + abz * cpz, d6 = acx * cpx + acy * cpy + acz * cpz;
  if (d6 >= 0 && d5 <= d6) return out.set(cx, cy, cz);
  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) { const w = d2 / (d2 - d6); return out.set(ax + w * acx, ay + w * acy, az + w * acz); }
  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && (d4 - d3) >= 0 && (d5 - d6) >= 0) { const w = (d4 - d3) / ((d4 - d3) + (d5 - d6)); return out.set(bx + w * (cx - bx), by + w * (cy - by), bz + w * (cz - bz)); }
  const denom = 1 / (va + vb + vc), v = vb * denom, w = vc * denom;
  return out.set(ax + abx * v + acx * w, ay + aby * v + acy * w, az + abz * v + acz * w);
}
