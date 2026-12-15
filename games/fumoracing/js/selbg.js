// The 3D backdrop of the selection scene. The selection canvas keeps its own background image off: what the
// original shows behind the panels is the scene's camera looking at a tinted sprite (VideoBackground), with two
// slow particle systems of big purple smoke puffs rising from the bottom corners (material SmokeFX:
// Particles/Standard Surface in Fade mode, lit by the scene's two directional lights and its trilight ambient).
// The camera has no post-processing; it renders in HDR, so the smoke blends in linear light (through Post).
// Data: assets/ui/selbg.json and assets/fx/tsmoke.webp (tools/export_selbg.py).
import * as THREE from '../assets/vendor/three.module.min.js';
import { lightColor } from './env.js';

// Unity's GammaToLinearSpaceExact
const g2l = (v) => (v <= 0.04045 ? v / 12.92 : v < 1 ? Math.pow((v + 0.055) / 1.055, 2.4) : Math.pow(v, 2.2));
const linRGB = (c) => new THREE.Vector3(g2l(c[0]), g2l(c[1]), g2l(c[2]));
const v3 = (a) => new THREE.Vector3(a[0], a[1], a[2]);

/** piecewise linear keys [[t, v], ...] */
function keysAt(k, t) {
  if (t <= k[0][0]) return k[0][1];
  for (let i = 1; i < k.length; i++) if (t <= k[i][0]) { const [t0, v0] = k[i - 1], [t1, v1] = k[i]; return v0 + (v1 - v0) * ((t - t0) / Math.max(t1 - t0, 1e-6)); }
  return k[k.length - 1][1];
}

/** Standard shader lighting of a billboard facing the camera (normal n = view direction v), smoothness 0,
 *  metallic 0: diffuse factor (Disney diffuse at roughness 1) and the specular added to it, per light */
function lighting(d, n) {
  const diffuse = new THREE.Vector3(), spec = new THREE.Vector3();
  for (const L of d.lights) {
    const l = v3(L.dir).negate().normalize(), nl = Math.max(0, n.dot(l)); if (nl <= 0) continue;
    const c = lightColor(L.color, L.intensity);          // the light's colour times intensity, in gamma space
    const h = l.clone().add(n).normalize(), lh = Math.max(0, l.dot(h));
    const fd90 = 0.5 + 2 * lh * lh, scat = 1 + (fd90 - 1) * Math.pow(1 - nl, 5);   // view scatter is 1 (n.v = 1)
    diffuse.add(new THREE.Vector3(c.r, c.g, c.b).multiplyScalar(scat * nl));
    // GGX at roughness 1: D = 1/pi, V = 0.5 / (nl + nv); specularTerm = V * D * pi * nl; Fresnel with F0 = 0.04
    const F = 0.04 + 0.96 * Math.pow(1 - lh, 5);
    spec.add(new THREE.Vector3(c.r, c.g, c.b).multiplyScalar((0.5 / (nl + 1)) * nl * F));
  }
  // trilight ambient seen by a horizontal normal: the cosine-weighted mean over its hemisphere of a gradient
  // from the ground (below) through the equator to the sky (above)
  const a = d.ambient, k = 2 / (3 * Math.PI);
  const amb = linRGB(a.equator).multiplyScalar(1 - 2 * k).add(linRGB(a.sky).add(linRGB(a.ground)).multiplyScalar(k)).multiplyScalar(a.intensity);
  return { light: diffuse.add(amb), spec };
}

const VS = /* glsl */`
  attribute vec3 iPos; attribute float iFrame; attribute float iAlpha;
  uniform float uSize, uMaxFrac; uniform vec2 uTiles;
  varying vec2 vUv; varying float vAlpha;
  void main() {
    vec4 mv = viewMatrix * vec4(iPos, 1.0);
    // ParticleSystemRenderer.maxParticleSize: at most this fraction of the viewport width at the particle's depth
    float s = min(uSize, uMaxFrac * 2.0 * -mv.z / projectionMatrix[0][0]);
    mv.xy += position.xy * s;
    gl_Position = projectionMatrix * mv;
    float col = mod(iFrame, uTiles.x), row = floor(iFrame / uTiles.x);   // frames from the top left, row by row
    vUv = vec2((col + uv.x) / uTiles.x, 1.0 - (row + 1.0 - uv.y) / uTiles.y);
    vAlpha = iAlpha;
  }`;
const FS = /* glsl */`
  uniform sampler2D map; uniform vec3 uTint, uLight, uSpec; uniform float uAlpha;
  varying vec2 vUv; varying float vAlpha;
  void main() {
    vec4 t = texture2D(map, vUv);
    gl_FragColor = vec4(t.rgb * uTint * uLight + uSpec, t.a * uAlpha * vAlpha);
    #include <colorspace_fragment>
  }`;

class Smoke {
  constructor(s) {
    this.s = s; this.pos = v3(s.pos); this.axis = v3(s.axis).normalize(); this.ps = []; this.acc = 0;
    // two unit vectors across the cone's base
    this.u = new THREE.Vector3().crossVectors(this.axis, Math.abs(this.axis.y) < 0.9 ? new THREE.Vector3(0, 1, 0) : new THREE.Vector3(1, 0, 0)).normalize();
    this.w = new THREE.Vector3().crossVectors(this.axis, this.u);
    this.frames = s.tiles ? s.tiles[0] * s.tiles[1] : 1;
  }
  reset() { this.ps.length = 0; this.acc = 0; }
  /** cone shape, emitting from the base: the direction leans out in proportion to the distance from the axis */
  emit(age) {
    const sh = this.s.shape, R = sh.radius, f = Math.sqrt(Math.random()) * (sh.thickness ?? 1) + (1 - (sh.thickness ?? 1)), r = R * f, phi = Math.random() * Math.PI * 2;
    const out = this.u.clone().multiplyScalar(Math.cos(phi)).addScaledVector(this.w, Math.sin(phi));
    const tilt = THREE.MathUtils.degToRad(sh.angle) * f;
    const dir = this.axis.clone().multiplyScalar(Math.cos(tilt)).addScaledVector(out, Math.sin(tilt));
    const p = { p: this.pos.clone().addScaledVector(out, r), v: dir.multiplyScalar(this.s.speed), age: 0 };
    this.ps.push(p); this.advance(p, age);
  }
  advance(p, dt) { p.age += dt; p.p.addScaledVector(p.v, dt); }
  /** dt in simulation seconds */
  step(dt) {
    const life = this.s.lifetime;
    for (const p of this.ps) this.advance(p, dt);
    this.ps = this.ps.filter((p) => p.age < life);
    this.acc += dt * this.s.rate;
    while (this.acc >= 1) { this.acc -= 1; this.emit(this.acc / this.s.rate); }   // born that long ago within this step
  }
  /** writes the live particles, oldest first (sort mode None: the order they were emitted) */
  write(at, attr) {
    const s = this.s, life = s.lifetime, fo = s.frameOverTime, col = s.colorOverLifetime;
    const ps = this.ps.slice().sort((a, b) => b.age - a.age);
    for (const p of ps) {
      const t = p.age / life;
      attr.pos.setXYZ(at, p.p.x, p.p.y, p.p.z);
      attr.frame.setX(at, fo ? Math.min(this.frames - 1, Math.floor(keysAt(fo.keys, t) * fo.scalar * this.frames)) : 0);
      attr.alpha.setX(at, col ? keysAt(col.alpha, t) : 1);
      at++;
    }
    return at;
  }
}

export class SelBackdrop {
  async load(base = 'assets/ui/', textures = 'assets/fx/') {
    const d = this.d = await fetch(base + 'selbg.json').then((r) => r.json());
    const loader = new THREE.TextureLoader();
    const [bgTex, smokeTex] = await Promise.all([loader.loadAsync(base + 'spr/' + d.sprite.sprite + '.webp'), loader.loadAsync(textures + d.smoke[0].material.texture + '.webp')]);
    bgTex.colorSpace = THREE.SRGBColorSpace; bgTex.generateMipmaps = false; bgTex.minFilter = THREE.LinearFilter;
    smokeTex.colorSpace = THREE.SRGBColorSpace; smokeTex.wrapS = smokeTex.wrapT = THREE.RepeatWrapping; smokeTex.minFilter = THREE.LinearMipmapNearestFilter;

    const scene = this.scene = new THREE.Scene();
    scene.background = new THREE.Color().setRGB(...d.camera.clear, THREE.SRGBColorSpace);
    const c = d.camera, cam = this.cam = new THREE.PerspectiveCamera(c.fov, 16 / 9, c.near, c.far);
    cam.position.copy(v3(c.pos)); cam.up.copy(v3(c.up)); cam.lookAt(v3(c.pos).add(v3(c.dir)));

    // the "Square" sprite (Sprites/Default: texture times the renderer colour, no depth writes)
    const sp = d.sprite;
    const quad = new THREE.Mesh(new THREE.PlaneGeometry(sp.size[0] * sp.scale[0], sp.size[1] * sp.scale[1]),
      new THREE.MeshBasicMaterial({ map: bgTex, color: new THREE.Color().setRGB(sp.color[0], sp.color[1], sp.color[2], THREE.SRGBColorSpace), depthWrite: false, toneMapped: false }));
    quad.position.copy(v3(sp.pos)).add(new THREE.Vector3((0.5 - sp.pivot[0]) * sp.size[0], (0.5 - sp.pivot[1]) * sp.size[1], 0));
    quad.lookAt(cam.position); quad.renderOrder = -44; scene.add(quad);

    // the smoke: one instanced quad per particle, drawn system after system, the farther system first (Unity
    // sorts transparent renderers back to front)
    this.systems = d.smoke.map((s) => new Smoke(s)).sort((a, b) => b.pos.distanceTo(cam.position) - a.pos.distanceTo(cam.position));
    const s0 = d.smoke[0], max = this.systems.reduce((n, s) => n + Math.ceil(s.s.rate * s.s.lifetime) + 2, 0);
    const n = cam.getWorldDirection(new THREE.Vector3()).negate();
    const { light, spec } = lighting(d, n);
    const geo = new THREE.InstancedBufferGeometry().copy(new THREE.PlaneGeometry(1, 1)); geo.instanceCount = 0;
    this.attr = {
      pos: new THREE.InstancedBufferAttribute(new Float32Array(max * 3), 3).setUsage(THREE.DynamicDrawUsage),
      frame: new THREE.InstancedBufferAttribute(new Float32Array(max), 1).setUsage(THREE.DynamicDrawUsage),
      alpha: new THREE.InstancedBufferAttribute(new Float32Array(max), 1).setUsage(THREE.DynamicDrawUsage),
    };
    geo.setAttribute('iPos', this.attr.pos); geo.setAttribute('iFrame', this.attr.frame); geo.setAttribute('iAlpha', this.attr.alpha);
    const m = s0.material;
    const mat = new THREE.ShaderMaterial({
      vertexShader: VS, fragmentShader: FS, transparent: true, depthWrite: false, blending: THREE.NormalBlending,
      uniforms: {
        map: { value: smokeTex }, uTiles: { value: new THREE.Vector2(...(s0.tiles || [1, 1])) },
        uSize: { value: s0.size }, uMaxFrac: { value: s0.maxParticleSize },
        // albedo = texture x particle colour x material colour (colours linearised, as in a linear-space project)
        uTint: { value: linRGB(s0.color).multiply(linRGB(m.color)) }, uAlpha: { value: s0.color[3] * m.color[3] },
        uLight: { value: light }, uSpec: { value: spec },
      },
    });
    this.mesh = new THREE.Mesh(geo, mat); this.mesh.frustumCulled = false; this.mesh.renderOrder = 1; scene.add(this.mesh);
    this.prewarm();
    return this;
  }

  /** the systems start prewarmed: as if they had already run a whole loop */
  prewarm() {
    for (const s of this.systems) { s.reset(); for (let t = 0; t < s.s.duration; t += 1 / 30) s.step(1 / 30); }
  }

  update(dt) {
    let at = 0;
    for (const s of this.systems) { s.step(dt * s.s.simSpeed); at = s.write(at, this.attr); }
    this.mesh.geometry.instanceCount = at;
    for (const a of Object.values(this.attr)) a.needsUpdate = true;
  }

  render(renderer, post, dt) {
    this.update(dt);
    const size = renderer.getDrawingBufferSize(new THREE.Vector2()), aspect = size.x / Math.max(1, size.y);
    if (this.cam.aspect !== aspect) { this.cam.aspect = aspect; this.cam.updateProjectionMatrix(); }
    if (post) { if (post.profile !== NO_PP) post.setProfile(NO_PP); post.render(this.scene, this.cam); }
    else { renderer.setRenderTarget(null); renderer.render(this.scene, this.cam); }
  }
}
const NO_PP = {};   // the selection camera has no post-processing
