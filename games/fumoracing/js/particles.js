// Shuriken particle systems of the original scenes (data: tools/export_fx.py), simulated on the CPU the way
// Unity runs them with these settings: local simulation space; box, sphere and hemisphere emitters, or none (from
// the origin along +z); constant or random-between-two-constants start values; velocity over lifetime (in the
// system's space or the world's), gravity, rotation, size and colour over lifetime; texture-sheet animation. Each
// system is one instanced quad mesh drawn as its material does: Particles/Standard Unlit (Fade, Additive or
// Cutout; the Multiply or Color colour modes) or Particles/Standard Surface (Unity's Standard lighting from the
// scene's sun and ambient for the camera-facing billboard, and its emission; its normal map is left out).
import * as THREE from '../assets/vendor/three.module.min.js';
import { DEFERRED_FOG, lightColor, ambientScale } from './env.js';

// Unity's GammaToLinearSpaceExact (the renderer's "Apply Active Color Space" on the particle colours)
const g2l = (v) => (v <= 0.04045 ? v / 12.92 : v < 1 ? Math.pow((v + 0.055) / 1.055, 2.4) : Math.pow(v, 2.2));
const rand = (a) => a[0] + (a[1] - a[0]) * Math.random();

/** a Unity Gradient at t: [r, g, b, a] (Blend mode interpolates the stored values; Fixed takes the next key) */
function gradientAt(g, t) {
  const at = (keys, n) => {
    if (t <= keys[0][0]) return keys[0][1];
    for (let i = 1; i < keys.length; i++) {
      if (t <= keys[i][0]) {
        const [t0, a] = keys[i - 1], [t1, b] = keys[i];
        if (g.mode === 1) return b;
        const f = (t - t0) / Math.max(t1 - t0, 1e-6);
        return n === 1 ? a + (b - a) * f : a.map((v, k) => v + (b[k] - v) * f);
      }
    }
    return keys[keys.length - 1][1];
  };
  return [...at(g.color, 3), at(g.alpha, 1)];
}
const colorOf = (c, t) => (c.color ? c.color : gradientAt(c.gradient, t));

/** a MinMaxCurve at t: a constant, or an AnimationCurve (Hermite keys [time, value, inSlope, outSlope]) times its scalar */
function curveAt(c, t) {
  if (c.const !== undefined) return c.const;
  const k = c.keys, n = k.length;
  if (t <= k[0][0]) return k[0][1] * c.scalar;
  if (t >= k[n - 1][0]) return k[n - 1][1] * c.scalar;
  let i = 1; while (t > k[i][0]) i++;
  const [t0, v0, , o0] = k[i - 1], [t1, v1, i1] = k[i], dt = t1 - t0;
  if (!Number.isFinite(o0) || !Number.isFinite(i1)) return v0 * c.scalar;   // a stepped key
  const s = (t - t0) / dt, s2 = s * s, s3 = s2 * s;
  return ((2 * s3 - 3 * s2 + 1) * v0 + (s3 - 2 * s2 + s) * o0 * dt + (s3 - s2) * i1 * dt + (3 * s2 - 2 * s3) * v1) * c.scalar;
}

const VS = /* glsl */`
  attribute vec3 iPos; attribute vec4 iColor; attribute vec2 iSize; attribute float iRot; attribute vec3 iDir;
  uniform float uMaxFrac;
  varying vec2 vUv; varying vec4 vColor;
  #ifdef FLIPBOOK
  attribute float iFrame; uniform vec2 uTiles;
  #endif
  #ifdef CAMERA_FADE
  uniform vec2 uFade; varying float vFade;
  #endif
  #include <fog_pars_vertex>
  void main() {
    vec4 mvPosition = modelViewMatrix * vec4(iPos, 1.0);
    vec2 c = position.xy;
  #ifdef STRETCH
    // stretched billboard: long along the particle's direction of travel, its width across it, facing the camera
    vec3 d = normalize((viewMatrix * vec4(iDir, 0.0)).xyz);
    vec3 side = cross(d, normalize(-mvPosition.xyz));
    side = length(side) > 1e-5 ? normalize(side) : vec3(1.0, 0.0, 0.0);
    mvPosition.xyz += side * (c.x * iSize.x) + d * (c.y * iSize.y);
  #else
    // view-facing billboard, turned clockwise by its rotation; ParticleSystemRenderer.maxParticleSize keeps it
    // within that fraction of the viewport's width at its depth (Unity scales the far plane's width)
    float s = min(iSize.x, uMaxFrac * 2.0 * -mvPosition.z / projectionMatrix[0][0]);
    float cr = cos(iRot), sr = sin(iRot);
    mvPosition.xy += vec2(c.x * cr + c.y * sr, -c.x * sr + c.y * cr) * s;
  #endif
    gl_Position = projectionMatrix * mvPosition;
    vUv = uv; vColor = iColor;
  #ifdef FLIPBOOK
    // the sheet's frames run from the top left, row by row
    float col = mod(iFrame, uTiles.x), row = floor(iFrame / uTiles.x);
    vUv = vec2((col + uv.x) / uTiles.x, 1.0 - (row + 1.0 - uv.y) / uTiles.y);
  #endif
  #ifdef CAMERA_FADE
    vFade = clamp((-mvPosition.z - uFade.x) * uFade.y, 0.0, 1.0);
  #endif
    #include <fog_vertex>
  }`;

const FS = /* glsl */`
  uniform sampler2D map; uniform vec4 uColor; uniform float uCutoff;
  varying vec2 vUv; varying vec4 vColor;
  #ifdef LIT
  // the light on the camera-facing normal: diffuse (ambient and sun), specular (environment and sun)
  uniform vec3 uDiffuse, uSpecular; uniform float uMetallic;
  #endif
  #ifdef EMISSION
  uniform sampler2D emissionMap; uniform vec3 uEmission;
  #endif
  #ifdef CAMERA_FADE
  varying float vFade;
  #endif
  #include <fog_pars_fragment>
  // UnityStandardParticles.cginc
  vec3 RGBtoHSV(vec3 c) {
    vec4 K = vec4(0.0, -1.0 / 3.0, 2.0 / 3.0, -1.0);
    vec4 P = mix(vec4(c.bg, K.wz), vec4(c.gb, K.xy), step(c.b, c.g));
    vec4 Q = mix(vec4(P.xyw, c.r), vec4(c.r, P.yzx), step(P.x, c.r));
    float D = Q.x - min(Q.w, Q.y), E = 1e-4;
    return vec3(abs(Q.z + (Q.w - Q.y) / (6.0 * D + E)), D / (Q.x + E), Q.x);
  }
  vec3 HSVtoRGB(vec3 c) {
    vec3 P = abs(fract(c.xxx + vec3(1.0, 2.0 / 3.0, 1.0 / 3.0)) * 6.0 - 3.0);
    return c.z * mix(vec3(1.0), clamp(P - 1.0, 0.0, 1.0), c.y);
  }
  void main() {
    vec4 albedo = texture2D(map, vUv) * uColor;
  #ifdef COLOR_MODE_COLOR
    vec3 a = RGBtoHSV(albedo.rgb), b = RGBtoHSV(vColor.rgb);
    albedo = vec4(HSVtoRGB(vec3(b.x, b.y, a.z)), albedo.a * vColor.a);
  #else
    albedo *= vColor;
  #endif
  #ifdef CUTOUT
    if (albedo.a - uCutoff + 0.0001 < 0.0) discard;
    albedo.a = 1.0;
  #endif
  #ifdef CAMERA_FADE
    albedo.a *= vFade;
  #endif
    vec3 rgb = albedo.rgb;
  #ifdef LIT
    // Standard, metallic workflow: diffuse from 1 - reflectivity, specular colour from the dielectric 0.04 to the albedo
    rgb = albedo.rgb * uDiffuse * (0.96 - 0.96 * uMetallic) + mix(vec3(0.04), albedo.rgb, uMetallic) * uSpecular;
  #endif
  #ifdef EMISSION
    rgb += texture2D(emissionMap, vUv).rgb * uEmission;
  #endif
    gl_FragColor = vec4(rgb, albedo.a);
  #ifdef USE_FOG
    #ifdef FOG_EXP2
    float fd = fogDensity / ${DEFERRED_FOG.toFixed(6)};   // the shader's own (forward) fog, not the deferred pass's
    float fogFactor = 1.0 - exp(-fd * fd * vFogDepth * vFogDepth);
    #else
    float fogFactor = smoothstep(fogNear, fogFar, vFogDepth);
    #endif
    #ifdef FOG_TO_BLACK
    gl_FragColor.rgb *= 1.0 - fogFactor;   // additive particles fade out in the fog
    #else
    gl_FragColor.rgb = mix(gl_FragColor.rgb, fogColor, fogFactor);
    #endif
  #endif
    #include <colorspace_fragment>
  }`;

// ----------------------------------------------------------------------------- lighting of the lit materials
const srgbLin = (c) => new THREE.Vector3(g2l(c[0]), g2l(c[1]), g2l(c[2]));
/** the scene's ambient as a function of the normal's height: a trilight gradient (sky above, equator, ground
 *  below) integrated over the hemisphere around the normal, as Unity's ambient probe smooths it; or a flat colour */
function ambientTable(a) {
  const k = ambientScale(a), sky = srgbLin(a.sky).multiplyScalar(k), eq = srgbLin(a.equator || a.sky).multiplyScalar(k), gr = srgbLin(a.ground || a.sky).multiplyScalar(k);
  if (a.mode === 3) return Array.from({ length: 17 }, () => sky.clone());
  const grad = (y) => (y >= 0 ? eq.clone().lerp(sky, y) : eq.clone().lerp(gr, -y));
  const N = 48, out = [];
  for (let i = 0; i <= 16; i++) {
    const ny = -1 + i / 8, n = new THREE.Vector3(Math.sqrt(Math.max(0, 1 - ny * ny)), ny, 0), acc = new THREE.Vector3();
    let w = 0;
    for (let a1 = 0; a1 < N; a1++) for (let a2 = 0; a2 < N; a2++) {   // directions over the sphere, weighted by the cosine
      const z = -1 + (2 * (a1 + 0.5)) / N, phi = (2 * Math.PI * (a2 + 0.5)) / N, r = Math.sqrt(1 - z * z);
      const d = new THREE.Vector3(r * Math.cos(phi), z, r * Math.sin(phi)), c = d.dot(n);
      if (c > 0) { acc.addScaledVector(grad(d.y), c); w += c; }
    }
    out.push(acc.multiplyScalar(1 / w));
  }
  return out;
}
function ambientAt(table, ny, out) {
  const f = (Math.max(-1, Math.min(1, ny)) + 1) * 8, i = Math.min(15, Math.floor(f));
  return out.copy(table[i]).lerp(table[i + 1], f - i);
}

const _n = new THREE.Vector3(), _h = new THREE.Vector3(), _amb = new THREE.Vector3();
/** Unity's BRDF1 (linear space) for a normal facing the camera (n = v): fills the diffuse and specular light */
function standardLight(L, n, lit, diffuse, specular) {
  const pr = 1 - lit.smoothness, rough = Math.max(0.002, pr * pr);
  ambientAt(L.ambient, n.y, _amb);
  diffuse.copy(_amb);
  // the environment's reflection, approximated by the ambient light around the normal
  specular.copy(_amb).multiplyScalar(1 / (rough * rough + 1));
  if (!L.sun) return;
  const l = L.sun.dir, nl = Math.max(0, n.dot(l));
  if (nl <= 0) return;
  _h.copy(l).add(n).normalize();
  const nh = Math.max(0, n.dot(_h)), lh = Math.max(0, l.dot(_h));
  const fd90 = 0.5 + 2 * lh * lh * pr, scat = 1 + (fd90 - 1) * Math.pow(1 - nl, 5);
  diffuse.addScaledVector(L.sun.color, scat * nl);
  // GGX with the Smith joint visibility term, n.v = 1
  const a2 = rough * rough, dd = nh * nh * (a2 - 1) + 1, D = a2 / (Math.PI * dd * dd + 1e-7);
  const V = 0.5 / (nl + (nl * (1 - rough) + rough) + 1e-5);
  specular.addScaledVector(L.sun.color, Math.max(0, V * D * Math.PI * nl));
}

// ----------------------------------------------------------------------------- systems
const texCache = new Map();   // textures are shared by the scenes (the menu and the circuits)
function loadTexture(url, t) {
  if (!texCache.has(url)) {
    texCache.set(url, new THREE.TextureLoader().loadAsync(url).then((x) => {
      x.colorSpace = THREE.SRGBColorSpace; x.wrapS = x.wrapT = t.wrap === 1 ? THREE.ClampToEdgeWrapping : THREE.RepeatWrapping;
      x.magFilter = THREE.LinearFilter; x.minFilter = t.filter === 2 ? THREE.LinearMipmapLinearFilter : THREE.LinearMipmapNearestFilter;
      x.anisotropy = t.filter === 0 ? 1 : Math.max(1, t.aniso);
      return x;
    }).catch((e) => { texCache.delete(url); throw e; }));
  }
  return texCache.get(url);
}

const _w = new THREE.Vector3(), _v = new THREE.Vector3(), _c = new THREE.Vector3();
class System {
  constructor(d, gravity, tex) {
    this.d = d; this.ps = []; this.acc = 0;
    this.M = new THREE.Matrix4().fromArray(d.matrix);
    this.N = new THREE.Matrix3().setFromMatrix4(this.M);
    this.Ninv = new THREE.Matrix3().copy(this.N).invert();
    this.center = new THREE.Vector3().setFromMatrixPosition(this.M);
    // world forces act in the system's own space
    this.gLocal = new THREE.Vector3(0, gravity, 0).applyMatrix3(this.Ninv);
    this.life = Math.max(d.lifetime[0], d.lifetime[1]);
    this.max = Math.min(d.maxParticles, Math.ceil(d.rate[1] * this.life) + 4);
    this.frames = d.uv ? d.uv.tiles[0] * d.uv.tiles[1] : 1;
    // a constant start colour with a colour over lifetime: the linear colours along the lifetime, tabulated
    if (d.color.color && d.colorOverLifetime) {
      const c0 = d.color.color;
      this.lut = new Float32Array(4 * 129);
      for (let i = 0; i <= 128; i++) {
        const c = colorOf(d.colorOverLifetime, i / 128);
        this.lut.set([g2l(c0[0] * c[0]), g2l(c0[1] * c[1]), g2l(c0[2] * c[2]), c0[3] * c[3]], 4 * i);
      }
    }
    const R = d.renderer, m = d.material, stretch = R.mode === 'stretch', max = this.max;
    const geo = new THREE.InstancedBufferGeometry().copy(new THREE.PlaneGeometry(1, 1)); geo.instanceCount = 0;
    geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 0);
    const attr = (n) => new THREE.InstancedBufferAttribute(new Float32Array(max * n), n).setUsage(THREE.DynamicDrawUsage);
    this.attr = { pos: attr(3), color: attr(4), size: attr(2), rot: attr(1), dir: attr(3) };
    if (d.uv) this.attr.frame = attr(1);
    geo.setAttribute('iPos', this.attr.pos); geo.setAttribute('iColor', this.attr.color); geo.setAttribute('iSize', this.attr.size);
    geo.setAttribute('iRot', this.attr.rot); geo.setAttribute('iDir', this.attr.dir);
    if (d.uv) geo.setAttribute('iFrame', this.attr.frame);
    const cutout = m.blend === 'cutout', additive = m.blend === 'additive';
    const defines = {};
    if (stretch) defines.STRETCH = '';
    if (m.colorMode === 'color') defines.COLOR_MODE_COLOR = '';
    if (cutout) defines.CUTOUT = '';
    if (additive) defines.FOG_TO_BLACK = '';
    if (d.uv) defines.FLIPBOOK = '';
    if (m.cameraFade) defines.CAMERA_FADE = '';
    if (m.lit) defines.LIT = '';
    if (m.emission && tex.emission) defines.EMISSION = '';
    const mc = m.color, uniforms = {
      map: { value: null }, uMaxFrac: { value: R.maxParticleSize }, uCutoff: { value: m.cutoff },
      uColor: { value: new THREE.Vector4(g2l(mc[0]), g2l(mc[1]), g2l(mc[2]), mc[3]) },
    };
    if (d.uv) uniforms.uTiles = { value: new THREE.Vector2(d.uv.tiles[0], d.uv.tiles[1]) };
    if (m.cameraFade) uniforms.uFade = { value: new THREE.Vector2(m.cameraFade[0], 1 / Math.max(1e-4, m.cameraFade[1] - m.cameraFade[0])) };
    if (m.lit) Object.assign(uniforms, { uDiffuse: { value: new THREE.Vector3(1, 1, 1) }, uSpecular: { value: new THREE.Vector3() }, uMetallic: { value: m.lit.metallic } });
    if (defines.EMISSION !== undefined) Object.assign(uniforms, { emissionMap: { value: null }, uEmission: { value: srgbLin(m.emission.color) } });
    this.mat = new THREE.ShaderMaterial({
      vertexShader: VS, fragmentShader: FS, defines, fog: true,
      uniforms: THREE.UniformsUtils.merge([THREE.UniformsLib.fog, uniforms]),
      transparent: !cutout, depthWrite: cutout,
      blending: additive ? THREE.AdditiveBlending : THREE.NormalBlending,
      side: m.cull === 0 ? THREE.DoubleSide : THREE.FrontSide,
    });
    // the textures are shared (UniformsUtils.merge would have cloned them)
    this.mat.uniforms.map.value = tex.main;
    if (defines.EMISSION !== undefined) this.mat.uniforms.emissionMap.value = tex.emission;
    this.mesh = new THREE.Mesh(geo, this.mat);
    // the mesh sits at the system's centre, so three.js sorts the transparent systems by distance like Unity
    // sorts its renderers (after their sorting order); the particles are written relative to it, and their bounds
    // let three.js skip the systems out of view
    this.mesh.position.copy(this.center);
    this.mesh.renderOrder = R.sortingOrder || 0;
    this.mesh.name = d.name;
  }

  reset() { this.ps.length = 0; this.acc = 0; }

  /** a new particle on the shape, with its start values */
  emit(age) {
    const d = this.d, sh = d.shape;
    const p = new THREE.Vector3(), v = new THREE.Vector3(0, 0, 1);
    if (sh.type === 'box') {   // anywhere in the box, along its +z
      p.set(sh.center[0] + (Math.random() - 0.5) * sh.size[0], sh.center[1] + (Math.random() - 0.5) * sh.size[1], sh.center[2] + (Math.random() - 0.5) * sh.size[2]);
    } else if (sh.type === 'sphere' || sh.type === 'hemisphere') {   // within the radius thickness of the surface, outwards
      const z = Math.random() * 2 - 1, phi = Math.random() * Math.PI * 2, rr = Math.sqrt(1 - z * z);
      v.set(rr * Math.cos(phi), rr * Math.sin(phi), sh.type === 'hemisphere' ? Math.abs(z) : z);
      const inner = Math.pow(1 - sh.thickness, 3), r = sh.radius * Math.cbrt(inner + (1 - inner) * Math.random());
      p.set(v.x * r * sh.scale[0], v.y * r * sh.scale[1], v.z * r * sh.scale[2]).add(_c.fromArray(sh.center));
      v.set(v.x * sh.scale[0], v.y * sh.scale[1], v.z * sh.scale[2]).normalize();
    }
    const q = {
      p, v: v.multiplyScalar(rand(d.speed)),
      vol: d.velocity ? new THREE.Vector3(rand(d.velocity.xyz[0]), rand(d.velocity.xyz[1]), rand(d.velocity.xyz[2])) : null,
      g: rand(d.gravity), age: 0, life: rand(d.lifetime), size: rand(d.size), rot: rand(d.rotation),
      spin: d.rotationOverLifetime ? rand(d.rotationOverLifetime) : 0,
      color: colorOf(d.color, Math.random()), lin: null,
    };
    if (q.vol && d.velocity.world) q.vol.applyMatrix3(this.Ninv);   // a world velocity, in the system's space
    if (!this.lut && !d.colorOverLifetime) q.lin = [g2l(q.color[0]), g2l(q.color[1]), g2l(q.color[2]), q.color[3]];
    this.ps.push(q); this.advance(q, age);
  }

  advance(p, dt) {
    p.age += dt;
    if (p.g) p.v.addScaledVector(this.gLocal, p.g * dt);
    p.p.addScaledVector(p.v, dt);
    if (p.vol) p.p.addScaledVector(p.vol, dt);
    p.rot += p.spin * dt;
  }

  /** dt in simulation seconds */
  step(dt) {
    for (const p of this.ps) this.advance(p, dt);
    this.ps = this.ps.filter((p) => p.age < p.life);
    const rate = this.d.rate[1];
    this.acc += dt * rate;
    while (this.acc >= 1) { this.acc -= 1; if (this.ps.length < this.max) this.emit(this.acc / rate); }   // born that long ago within this step
  }

  /** the system starts as if it had already run a whole loop */
  prewarm() { this.reset(); const h = Math.min(1 / 30, this.d.duration / 60); for (let t = 0; t < this.d.duration; t += h) this.step(h); }

  /** writes the live particles, oldest first (sort mode None: the order they were emitted in), and their bounds */
  write() {
    const d = this.d, A = this.attr, R = d.renderer, k = d.scale, stretch = R.mode === 'stretch', col = d.colorOverLifetime;
    const sol = d.sizeOverLifetime, uv = d.uv, lut = this.lut;
    let i = 0, r2 = 0;
    for (const p of this.ps) {
      const t = p.age / p.life;
      _w.copy(p.p).applyMatrix4(this.M).sub(this.center);
      A.pos.setXYZ(i, _w.x, _w.y, _w.z);
      if (p.lin) A.color.setXYZW(i, p.lin[0], p.lin[1], p.lin[2], p.lin[3]);
      else if (lut) { const j = 4 * Math.round(t * 128); A.color.setXYZW(i, lut[j], lut[j + 1], lut[j + 2], lut[j + 3]); }
      else {
        const c = col ? colorOf(col, t) : [1, 1, 1, 1];
        A.color.setXYZW(i, g2l(p.color[0] * c[0]), g2l(p.color[1] * c[1]), g2l(p.color[2] * c[2]), p.color[3] * c[3]);
      }
      const size = p.size * k * (sol ? curveAt(sol, t) : 1);
      let ext = size;
      if (stretch) {
        _v.copy(p.v); if (p.vol) _v.add(p.vol); _v.applyMatrix3(this.N);
        const len = size * R.lengthScale + _v.length() * R.velocityScale;
        A.dir.setXYZ(i, _v.x, _v.y, _v.z);
        A.size.setXY(i, size, len);
        ext = Math.max(size, len);
      } else A.size.setXY(i, size, size);
      A.rot.setX(i, p.rot);
      if (uv) A.frame.setX(i, Math.min(this.frames - 1, Math.floor(curveAt(uv.frameOverTime, (t * uv.cycles) % 1) * this.frames)));
      const e = _w.length() + ext * 0.71;   // the quad's half diagonal
      if (e * e > r2) r2 = e * e;
      i++;
    }
    const g = this.mesh.geometry;
    g.instanceCount = i;
    g.boundingSphere.radius = Math.sqrt(r2);
    for (const a of Object.values(A)) a.needsUpdate = true;
  }

  update(dt) { this.step(dt * this.d.simSpeed); this.write(); }
}

/** the particle systems of a scene: add .group to it, call update(dt, camera) every frame */
export class ParticleFX {
  /** base: the scene's folder (fx.json); env: the scene's lighting (sun and ambient), for the lit materials */
  async load(base, { env = null, textures = 'assets/fx/' } = {}) {
    const d = await fetch(base + 'fx.json').then((r) => { if (!r.ok) throw new Error('fx.json ' + r.status); return r.json(); });
    const tex = {};
    await Promise.all(Object.entries(d.textures).map(async ([name, t]) => { tex[name] = await loadTexture(textures + name + '.webp', t); }));
    this.group = new THREE.Group(); this.group.name = 'particles';
    this.systems = d.systems.map((s) => new System(s, d.gravity, {
      main: tex[s.material.texture], emission: s.material.emission && s.material.emission.texture ? tex[s.material.emission.texture] : null,
    }));
    for (const s of this.systems) this.group.add(s.mesh);
    // the lights of the lit materials: the sun (its colour scaled by its intensity in gamma space) and the ambient
    this.lit = this.systems.filter((s) => s.d.material.lit);
    if (this.lit.length && env) {
      const c = env.sun && lightColor(env.sun.color, env.sun.intensity);
      this.light = {
        sun: env.sun ? { dir: new THREE.Vector3(...env.sun.dir).normalize(), color: new THREE.Vector3(c.r, c.g, c.b) } : null,
        ambient: ambientTable(env.ambient),
      };
    }
    this.prewarm();
    return this;
  }

  prewarm() { for (const s of this.systems) if (s.d.prewarm) s.prewarm(); else s.reset(); }

  update(dt, camera) {
    for (const s of this.systems) s.update(dt);
    if (this.light && camera) {
      camera.getWorldDirection(_n).negate();   // the billboards face the camera
      for (const s of this.lit) standardLight(this.light, _n, s.d.material.lit, s.mat.uniforms.uDiffuse.value, s.mat.uniforms.uSpecular.value);
    }
  }
}
