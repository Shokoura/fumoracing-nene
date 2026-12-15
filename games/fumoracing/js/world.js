// Collision world: triangle soup + capsules (the circuits' capsule colliders: trees, lamps, rocks, signs) on a uniform
// XZ grid. Handles ground height queries, sphere-vs-wall pushes and the race camera's sphere cast.
import * as THREE from '../assets/vendor/three.module.min.js';

const CELL = 12;
const cellKey = (x, z) => x * 65536 + z;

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
    // the layer the race camera collides with (PlayerCamera._masks = layer 9): triangle ranges, and a flag per capsule
    this.camTri = new Uint8Array(this.n);
    for (const [s0, c] of collision.cam || []) this.camTri.fill(1, s0, s0 + c);
    // capsules: core segment a-b and radius; `cam` when on the camera's layer
    this.caps = (collision.caps || []).map((c) => ({ ax: c[0], ay: c[1], az: c[2], bx: c[3], by: c[4], bz: c[5], r: c[6], cam: !!c[7], top: Math.max(c[1], c[4]) + c[6] }));
    this.capGrid = new Map();
    this.caps.forEach((c, j) => {
      const x0 = Math.floor((Math.min(c.ax, c.bx) - c.r) / CELL), x1 = Math.floor((Math.max(c.ax, c.bx) + c.r) / CELL);
      const z0 = Math.floor((Math.min(c.az, c.bz) - c.r) / CELL), z1 = Math.floor((Math.max(c.az, c.bz) + c.r) / CELL);
      for (let x = x0; x <= x1; x++) for (let z = z0; z <= z1; z++) { const k = cellKey(x, z); let l = this.capGrid.get(k); if (!l) { l = []; this.capGrid.set(k, l); } l.push(j); }
    });
    this._stamp = new Uint32Array(this.n); this._capStamp = new Uint32Array(this.caps.length); this._sv = 0;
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
    // capsule colliders (tree trunks, lamps, rocks): pushed out from their core segment
    const caps = this.caps, sv = ++this._sv;
    const visitCap = (j) => {
      if (this._capStamp[j] === sv) return; this._capStamp[j] = sv;
      const c = caps[j];
      if (c.top < yMin) return;                   // lower than the step height: stepped over
      const R = r + c.r;
      closestOnSeg(p.x, p.y, p.z, c.ax, c.ay, c.az, c.bx, c.by, c.bz, cp);
      let dx = p.x - cp.x, dy = p.y - cp.y, dz = p.z - cp.z;
      const d2 = dx * dx + dy * dy + dz * dz;
      if (d2 >= R * R) return;
      let d = Math.sqrt(d2);
      if (d < 1e-5) { dx = 1; dy = 0; dz = 0; d = 1e-5; }
      const nx = dx / d, nyy = dy / d, nz = dz / d;
      if (cp.y + nyy * c.r < yMin) return;        // the contact is below the step height
      const pen = R - d;
      if (pen > bestPen) { bestPen = pen; n.set(nx, nyy, nz); }
      p.x += nx * pen; p.y += nyy * pen * 0.25; p.z += nz * pen;
      hit = true;
    };
    for (let x = x0; x <= x1; x++) for (let z = z0; z <= z1; z++) {
      const c = this.grid.get(x * 65536 + z);
      if (c) for (let k = 0; k < c.length; k++) visit(c[k]);
      const cc = this.capGrid.get(cellKey(x, z));
      if (cc) for (let k = 0; k < cc.length; k++) visitCap(cc[k]);
    }
    for (let k = 0; k < this.big.length; k++) visit(this.big[k]);
    return hit;
  }

  /**
   * Physics.SphereCast against the race camera's layer, as PlayerCamera.FixedUpdate casts it: the distance the
   * sphere (radius r, from o along the unit vector d) travels before it touches a triangle or capsule, or -1 when
   * nothing is hit within maxDist. Like Unity: back faces of meshes are not hit, and colliders the sphere overlaps at
   * its start are ignored.
   */
  sphereCast(o, d, r, maxDist) {
    const ex = d.x * maxDist, ez = d.z * maxDist;
    const minX = Math.min(o.x, o.x + ex) - r, maxX = Math.max(o.x, o.x + ex) + r, minZ = Math.min(o.z, o.z + ez) - r, maxZ = Math.max(o.z, o.z + ez) + r;
    const minY = Math.min(o.y, o.y + d.y * maxDist) - r, maxY = Math.max(o.y, o.y + d.y * maxDist) + r;
    const t = this.tri, b = this.bbox, nrm = this.nrm, cp = this._cp || (this._cp = new THREE.Vector3());
    const sv = ++this._sv;
    let best = Infinity;
    const visit = (i) => {
      if (this._stamp[i] === sv) return; this._stamp[i] = sv;
      if (!this.camTri[i]) return;
      if (maxX < b[i * 4] || minX > b[i * 4 + 1] || maxZ < b[i * 4 + 2] || minZ > b[i * 4 + 3]) return;
      const o9 = i * 9;
      if (Math.max(t[o9 + 1], t[o9 + 4], t[o9 + 7]) < minY || Math.min(t[o9 + 1], t[o9 + 4], t[o9 + 7]) > maxY) return;
      const nx = nrm[i * 3], ny = nrm[i * 3 + 1], nz = nrm[i * 3 + 2];
      if (nx * d.x + ny * d.y + nz * d.z >= 0) return;      // back face (or parallel)
      closestOnTri(o.x, o.y, o.z, t[o9], t[o9 + 1], t[o9 + 2], t[o9 + 3], t[o9 + 4], t[o9 + 5], t[o9 + 6], t[o9 + 7], t[o9 + 8], cp);
      if (cp.distanceToSquared(o) < r * r) return;          // overlapping at the start
      const h = sweepSphereTri(o, d, r, t, o9, nx, ny, nz, Math.min(best, maxDist));
      if (h < best) best = h;
    };
    const visitCap = (j) => {
      if (this._capStamp[j] === sv) return; this._capStamp[j] = sv;
      const c = this.caps[j]; if (!c.cam) return;
      const R = r + c.r;
      closestOnSeg(o.x, o.y, o.z, c.ax, c.ay, c.az, c.bx, c.by, c.bz, cp);
      if (cp.distanceToSquared(o) < R * R) return;          // overlapping at the start
      const h = rayCapsule(o, d, c.ax, c.ay, c.az, c.bx, c.by, c.bz, R);
      if (h >= 0 && h < best) best = h;
    };
    const x0 = Math.floor(minX / CELL), x1 = Math.floor(maxX / CELL), z0 = Math.floor(minZ / CELL), z1 = Math.floor(maxZ / CELL);
    for (let x = x0; x <= x1; x++) for (let z = z0; z <= z1; z++) {
      const c = this.grid.get(cellKey(x, z)); if (c) for (let k = 0; k < c.length; k++) visit(c[k]);
      const cc = this.capGrid.get(cellKey(x, z)); if (cc) for (let k = 0; k < cc.length; k++) visitCap(cc[k]);
    }
    for (let k = 0; k < this.big.length; k++) visit(this.big[k]);
    return best <= maxDist ? best : -1;
  }
}

function closestOnSeg(px, py, pz, ax, ay, az, bx, by, bz, out) {
  const abx = bx - ax, aby = by - ay, abz = bz - az, l2 = abx * abx + aby * aby + abz * abz;
  let u = l2 > 1e-12 ? ((px - ax) * abx + (py - ay) * aby + (pz - az) * abz) / l2 : 0;
  u = u < 0 ? 0 : u > 1 ? 1 : u;
  return out.set(ax + abx * u, ay + aby * u, az + abz * u);
}

/** First t >= 0 at which the ray o + d t (d unit) enters the capsule (segment a-b, radius r); -1 if never. */
function rayCapsule(o, d, ax, ay, az, bx, by, bz, r) {
  const bax = bx - ax, bay = by - ay, baz = bz - az, oax = o.x - ax, oay = o.y - ay, oaz = o.z - az;
  const baba = bax * bax + bay * bay + baz * baz, bard = bax * d.x + bay * d.y + baz * d.z, baoa = bax * oax + bay * oay + baz * oaz;
  const rdoa = d.x * oax + d.y * oay + d.z * oaz, oaoa = oax * oax + oay * oay + oaz * oaz;
  let best = -1;
  const a = baba - bard * bard;
  if (baba > 1e-12 && a > 1e-9) {               // the cylinder's side
    const bb = baba * rdoa - baoa * bard, c = baba * oaoa - baoa * baoa - r * r * baba, h = bb * bb - a * c;
    if (h < 0) return -1;
    const t = (-bb - Math.sqrt(h)) / a, y = baoa + t * bard;
    if (t >= 0 && y > 0 && y < baba) return t;
  }
  // the end spheres
  for (const [cx, cy, cz] of [[ax, ay, az], [bx, by, bz]]) {
    const ocx = o.x - cx, ocy = o.y - cy, ocz = o.z - cz;
    const b2 = d.x * ocx + d.y * ocy + d.z * ocz, c2 = ocx * ocx + ocy * ocy + ocz * ocz - r * r, h2 = b2 * b2 - c2;
    if (h2 < 0) continue;
    const t = -b2 - Math.sqrt(h2);
    if (t >= 0 && (best < 0 || t < best)) best = t;
  }
  return best;
}

/** Sweep of a sphere (centre o, radius r) along the unit vector d against the front face of triangle t[o9..]: the
 *  distance travelled until contact (Infinity if none before maxT). The sphere does not overlap the triangle at o. */
function sweepSphereTri(o, d, r, t, o9, nx, ny, nz, maxT) {
  const ax = t[o9], ay = t[o9 + 1], az = t[o9 + 2], bx = t[o9 + 3], by = t[o9 + 4], bz = t[o9 + 5], cx = t[o9 + 6], cy = t[o9 + 7], cz = t[o9 + 8];
  const dn = d.x * nx + d.y * ny + d.z * nz;
  const s0 = (o.x - ax) * nx + (o.y - ay) * ny + (o.z - az) * nz;
  if (s0 >= r) {                                // the face itself: first touch of the plane, if inside the triangle
    const tp = (s0 - r) / -dn;
    if (tp > maxT) return Infinity;
    const px = o.x + d.x * tp - nx * r, py = o.y + d.y * tp - ny * r, pz = o.z + d.z * tp - nz * r;
    if (insideTri(px, py, pz, ax, ay, az, bx, by, bz, cx, cy, cz, nx, ny, nz)) return tp;
  }
  // otherwise an edge or a corner is touched first: the ray against the capsules around the three edges
  let best = Infinity;
  for (const [ex, ey, ez, fx, fy, fz] of [[ax, ay, az, bx, by, bz], [bx, by, bz, cx, cy, cz], [cx, cy, cz, ax, ay, az]]) {
    const h = rayCapsule(o, d, ex, ey, ez, fx, fy, fz, r);
    if (h >= 0 && h < best) best = h;
  }
  return best <= maxT ? best : Infinity;
}

/** p (on the triangle's plane) inside triangle abc, whose unit normal is n */
function insideTri(px, py, pz, ax, ay, az, bx, by, bz, cx, cy, cz, nx, ny, nz) {
  const e = (ux, uy, uz, vx, vy, vz) => (uy * vz - uz * vy) * nx + (uz * vx - ux * vz) * ny + (ux * vy - uy * vx) * nz >= -1e-9;
  return e(bx - ax, by - ay, bz - az, px - ax, py - ay, pz - az) && e(cx - bx, cy - by, cz - bz, px - bx, py - by, pz - bz) && e(ax - cx, ay - cy, az - cz, px - cx, py - cy, pz - cz);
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
