// Small visual helpers: additive particles, blob shadows, item boxes, projectiles.
import * as THREE from '../assets/vendor/three.module.min.js';

function radialTexture(stops, size = 64) {
  const c = document.createElement('canvas'); c.width = c.height = size;
  const g = c.getContext('2d'); const r = g.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  stops.forEach(([o, col]) => r.addColorStop(o, col));
  g.fillStyle = r; g.fillRect(0, 0, size, size);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; return t;
}

export class Particles {
  constructor(max = 500) {
    this.max = max; this.n = 0; this.i = 0;
    this.pos = new Float32Array(max * 3); this.col = new Float32Array(max * 3);
    this.vel = new Float32Array(max * 3); this.life = new Float32Array(max); this.age = new Float32Array(max); this.size = new Float32Array(max);
    this.baseCol = new Float32Array(max * 3);
    const g = new THREE.BufferGeometry();
    this.posAttr = new THREE.BufferAttribute(this.pos, 3); this.posAttr.setUsage(THREE.DynamicDrawUsage);
    this.colAttr = new THREE.BufferAttribute(this.col, 3); this.colAttr.setUsage(THREE.DynamicDrawUsage);
    g.setAttribute('position', this.posAttr); g.setAttribute('color', this.colAttr);
    g.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e6);
    const tex = radialTexture([[0, 'rgba(255,255,255,1)'], [0.4, 'rgba(255,255,255,.55)'], [1, 'rgba(255,255,255,0)']]);
    this.mat = new THREE.PointsMaterial({ size: 0.9, map: tex, vertexColors: true, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, sizeAttenuation: true });
    this.points = new THREE.Points(g, this.mat); this.points.frustumCulled = false;
    for (let k = 0; k < max; k++) { this.life[k] = 0; this.pos[k * 3 + 1] = -9999; }
  }
  emit(x, y, z, vx, vy, vz, color, life = 0.5) {
    const k = this.i; this.i = (this.i + 1) % this.max;
    this.pos[k * 3] = x; this.pos[k * 3 + 1] = y; this.pos[k * 3 + 2] = z;
    this.vel[k * 3] = vx; this.vel[k * 3 + 1] = vy; this.vel[k * 3 + 2] = vz;
    this.baseCol[k * 3] = (color >> 16 & 255) / 255; this.baseCol[k * 3 + 1] = (color >> 8 & 255) / 255; this.baseCol[k * 3 + 2] = (color & 255) / 255;
    this.life[k] = life; this.age[k] = 0;
  }
  burst(x, y, z, color, n = 24, speed = 8, life = 0.7) {
    for (let i = 0; i < n; i++) {
      const a = Math.random() * Math.PI * 2, b = Math.random() * Math.PI - Math.PI / 2, s = speed * (0.4 + Math.random() * 0.6);
      this.emit(x, y, z, Math.cos(a) * Math.cos(b) * s, Math.sin(b) * s + 2, Math.sin(a) * Math.cos(b) * s, color, life * (0.6 + Math.random() * 0.6));
    }
  }
  update(dt) {
    for (let k = 0; k < this.max; k++) {
      if (this.life[k] <= 0) continue;
      this.age[k] += dt;
      if (this.age[k] >= this.life[k]) { this.life[k] = 0; this.pos[k * 3 + 1] = -9999; this.col[k * 3] = this.col[k * 3 + 1] = this.col[k * 3 + 2] = 0; continue; }
      this.vel[k * 3 + 1] -= 9 * dt;
      this.pos[k * 3] += this.vel[k * 3] * dt; this.pos[k * 3 + 1] += this.vel[k * 3 + 1] * dt; this.pos[k * 3 + 2] += this.vel[k * 3 + 2] * dt;
      const f = 1 - this.age[k] / this.life[k];
      this.col[k * 3] = this.baseCol[k * 3] * f; this.col[k * 3 + 1] = this.baseCol[k * 3 + 1] * f; this.col[k * 3 + 2] = this.baseCol[k * 3 + 2] * f;
    }
    this.posAttr.needsUpdate = true; this.colAttr.needsUpdate = true;
  }
}

let _shadowTex;
export function makeShadow() {
  _shadowTex ||= radialTexture([[0, 'rgba(0,0,0,.65)'], [0.55, 'rgba(0,0,0,.35)'], [1, 'rgba(0,0,0,0)']]);
  const m = new THREE.Mesh(new THREE.PlaneGeometry(2.4, 3.2), new THREE.MeshBasicMaterial({ map: _shadowTex, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 }));
  m.rotation.order = 'YXZ'; m.renderOrder = 2; m.frustumCulled = false;
  return m;
}

let _boxTex;
export function makeItemBox() {
  if (!_boxTex) {
    const c = document.createElement('canvas'); c.width = c.height = 128;
    const g = c.getContext('2d');
    const grad = g.createLinearGradient(0, 0, 128, 128); grad.addColorStop(0, '#ff9ad6'); grad.addColorStop(0.5, '#a58bff'); grad.addColorStop(1, '#6fd3ff');
    g.fillStyle = grad; g.fillRect(0, 0, 128, 128);
    g.strokeStyle = 'rgba(255,255,255,.9)'; g.lineWidth = 8; g.strokeRect(6, 6, 116, 116);
    g.fillStyle = '#fff'; g.font = 'bold 92px system-ui,sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText('?', 64, 70);
    _boxTex = new THREE.CanvasTexture(c); _boxTex.colorSpace = THREE.SRGBColorSpace;
  }
  const m = new THREE.Mesh(new THREE.BoxGeometry(1.4, 1.4, 1.4), new THREE.MeshBasicMaterial({ map: _boxTex, transparent: true, opacity: 0.88 }));
  return m;
}

let _bomb, _ofuda, _flame;
export function makeBomb() {
  _bomb ||= { g: new THREE.SphereGeometry(0.55, 14, 10), m: new THREE.MeshLambertMaterial({ color: 0x222233, emissive: 0x551111 }) };
  const grp = new THREE.Group();
  grp.add(new THREE.Mesh(_bomb.g, _bomb.m));
  const fuse = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.08, 0.35, 6), new THREE.MeshBasicMaterial({ color: 0xffcc66 })); fuse.position.y = 0.62; grp.add(fuse);
  return grp;
}
export function makeOfuda() {
  if (!_ofuda) {
    const c = document.createElement('canvas'); c.width = 64; c.height = 128; const g = c.getContext('2d');
    g.fillStyle = '#fff6e4'; g.fillRect(0, 0, 64, 128); g.fillStyle = '#d3302f'; g.fillRect(0, 0, 64, 12); g.fillRect(0, 116, 64, 12);
    g.strokeStyle = '#d3302f'; g.lineWidth = 6; g.beginPath(); g.moveTo(32, 24); g.lineTo(32, 104); g.moveTo(16, 44); g.lineTo(48, 44); g.moveTo(16, 70); g.lineTo(48, 70); g.stroke();
    const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace;
    _ofuda = { g: new THREE.PlaneGeometry(0.7, 1.4), m: new THREE.MeshBasicMaterial({ map: t, side: THREE.DoubleSide }) };
  }
  const grp = new THREE.Group();
  const a = new THREE.Mesh(_ofuda.g, _ofuda.m); grp.add(a);
  const b = a.clone(); b.rotation.y = Math.PI / 2; grp.add(b);
  return grp;
}
export function makeFlame() {
  _flame ||= { g: new THREE.ConeGeometry(0.28, 1.5, 8, 1, true), m: new THREE.MeshBasicMaterial({ color: 0xffa23c, transparent: true, opacity: 0.85, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide }) };
  _flame.n ||= _flame.m.clone(); _flame.n.color.setHex(0xb450ff);  // N2O burns purple
  const m = new THREE.Mesh(_flame.g, _flame.m); m.rotation.x = -Math.PI / 2; m.visible = false;
  m.userData.mats = _flame; return m;
}
export function makeRing() {
  const m = new THREE.Mesh(new THREE.SphereGeometry(1, 20, 14), new THREE.MeshBasicMaterial({ color: 0xffb347, transparent: true, opacity: 0.8, blending: THREE.AdditiveBlending, depthWrite: false }));
  return m;
}

/** A player name floating over a kart (online races). */
export function makeTag(text) {
  const c = document.createElement('canvas'); c.width = 256; c.height = 64; const g = c.getContext('2d');
  g.font = '800 38px "Pretendard", sans-serif'; const w = Math.min(244, g.measureText(text).width + 28);
  g.fillStyle = 'rgba(16,10,34,.78)'; g.beginPath(); g.roundRect((256 - w) / 2, 6, w, 52, 14); g.fill();
  g.fillStyle = '#fff'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(text, 128, 34, 230);
  const tex = new THREE.CanvasTexture(c); tex.colorSpace = THREE.SRGBColorSpace;
  const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, depthWrite: false, transparent: true })); s.scale.set(2.4, 0.6, 1);
  return s;
}
