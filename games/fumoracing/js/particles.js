// Shuriken particle systems of the original scenes (data: tools/export_menufx.py), simulated on the CPU the way
// Unity runs them with these settings: local simulation space, box volume emitters, constant or
// random-between-two-constants values, velocity over lifetime, gravity, rotation over lifetime, start colours
// from a gradient and colour over lifetime. Each system is one instanced quad mesh with the
// Particles/Standard Unlit material: view-facing or stretched billboards; Fade, Additive or Cutout; the
// Multiply or Color (hue and saturation from the particle, value from the texture) colour modes.
import * as THREE from '../assets/vendor/three.module.min.js';
import { DEFERRED_FOG } from './env.js';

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

const VS = /* glsl */`
  attribute vec3 iPos; attribute vec4 iColor; attribute vec2 iSize; attribute float iRot; attribute vec3 iDir;
  uniform float uMaxFrac;
  varying vec2 vUv; varying vec4 vColor;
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
    #include <fog_vertex>
  }`;

const FS = /* glsl */`
  uniform sampler2D map; uniform vec4 uColor; uniform float uCutoff;
  varying vec2 vUv; varying vec4 vColor;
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
    gl_FragColor = albedo;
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

class System {
  constructor(d, gravity, tex) {
    this.d = d; this.ps = []; this.acc = 0;
    this.M = new THREE.Matrix4().fromArray(d.matrix);
    this.N = new THREE.Matrix3().setFromMatrix4(this.M);
    this.center = new THREE.Vector3().setFromMatrixPosition(this.M);
    // world forces act in the system's own space
    this.gLocal = new THREE.Vector3(0, gravity, 0).applyMatrix3(new THREE.Matrix3().copy(this.N).invert());
    this.life = Math.max(d.lifetime[0], d.lifetime[1]);
    const max = Math.min(d.maxParticles, Math.ceil(d.rate[1] * this.life) + 4);
    this.max = max;
    const R = d.renderer, m = d.material, stretch = R.mode === 'stretch';
    const geo = new THREE.InstancedBufferGeometry().copy(new THREE.PlaneGeometry(1, 1)); geo.instanceCount = 0;
    const attr = (n) => new THREE.InstancedBufferAttribute(new Float32Array(max * n), n).setUsage(THREE.DynamicDrawUsage);
    this.attr = { pos: attr(3), color: attr(4), size: attr(2), rot: attr(1), dir: attr(3) };
    geo.setAttribute('iPos', this.attr.pos); geo.setAttribute('iColor', this.attr.color); geo.setAttribute('iSize', this.attr.size);
    geo.setAttribute('iRot', this.attr.rot); geo.setAttribute('iDir', this.attr.dir);
    const cutout = m.blend === 'cutout', additive = m.blend === 'additive';
    const defines = {};
    if (stretch) defines.STRETCH = '';
    if (m.colorMode === 'color') defines.COLOR_MODE_COLOR = '';
    if (cutout) defines.CUTOUT = '';
    if (additive) defines.FOG_TO_BLACK = '';
    const mc = m.color;
    this.mat = new THREE.ShaderMaterial({
      vertexShader: VS, fragmentShader: FS, defines, fog: true,
      uniforms: THREE.UniformsUtils.merge([THREE.UniformsLib.fog, {
        map: { value: tex }, uMaxFrac: { value: R.maxParticleSize }, uCutoff: { value: m.cutoff },
        uColor: { value: new THREE.Vector4(g2l(mc[0]), g2l(mc[1]), g2l(mc[2]), mc[3]) },
      }]),
      transparent: !cutout, depthWrite: cutout,
      blending: additive ? THREE.AdditiveBlending : THREE.NormalBlending,
      side: m.cull === 0 ? THREE.DoubleSide : THREE.FrontSide,
    });
    this.mat.uniforms.map.value = tex;
    this.mesh = new THREE.Mesh(geo, this.mat);
    this.mesh.frustumCulled = false;
    // the mesh sits at the system's centre, so three.js sorts the transparent systems by distance like Unity
    // sorts its renderers; the particles are written relative to it
    this.mesh.position.copy(this.center);
    this.mesh.name = d.name;
  }

  reset() { this.ps.length = 0; this.acc = 0; }

  emit(age) {
    const d = this.d, sh = d.shape;
    const p = {
      p: new THREE.Vector3(sh.center[0] + (Math.random() - 0.5) * sh.size[0], sh.center[1] + (Math.random() - 0.5) * sh.size[1], sh.center[2] + (Math.random() - 0.5) * sh.size[2]),
      v: new THREE.Vector3(0, 0, rand(d.speed)),   // a box emits along its +z
      vol: d.velocity ? new THREE.Vector3(rand(d.velocity.xyz[0]), rand(d.velocity.xyz[1]), rand(d.velocity.xyz[2])) : null,
      g: rand(d.gravity), age: 0, life: rand(d.lifetime), size: rand(d.size), rot: rand(d.rotation),
      spin: d.rotationOverLifetime ? rand(d.rotationOverLifetime) : 0,
      color: colorOf(d.color, Math.random()),
    };
    this.ps.push(p); this.advance(p, age);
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

  /** writes the live particles, oldest first (sort mode None: the order they were emitted in) */
  write() {
    const d = this.d, A = this.attr, R = d.renderer, k = d.scale, stretch = R.mode === 'stretch', col = d.colorOverLifetime;
    const w = new THREE.Vector3(), v = new THREE.Vector3();
    let i = 0;
    for (const p of this.ps) {
      w.copy(p.p).applyMatrix4(this.M).sub(this.center);
      A.pos.setXYZ(i, w.x, w.y, w.z);
      const c = col ? colorOf(col, p.age / p.life) : [1, 1, 1, 1];
      A.color.setXYZW(i, g2l(p.color[0] * c[0]), g2l(p.color[1] * c[1]), g2l(p.color[2] * c[2]), p.color[3] * c[3]);
      const size = p.size * k;
      if (stretch) {
        v.copy(p.v); if (p.vol) v.add(p.vol); v.applyMatrix3(this.N);
        const speed = v.length();
        A.dir.setXYZ(i, v.x, v.y, v.z);
        A.size.setXY(i, size, size * R.lengthScale + speed * R.velocityScale);
      } else A.size.setXY(i, size, size);
      A.rot.setX(i, p.rot);
      i++;
    }
    this.mesh.geometry.instanceCount = i;
    for (const a of Object.values(A)) a.needsUpdate = true;
  }

  update(dt) { this.step(dt * this.d.simSpeed); this.write(); }
}

/** the particle systems of a scene: add .group to it, call update(dt) every frame */
export class ParticleFX {
  async load(base) {
    const d = await fetch(base + 'fx.json').then((r) => { if (!r.ok) throw new Error('fx.json ' + r.status); return r.json(); });
    const loader = new THREE.TextureLoader(), tex = {};
    await Promise.all(Object.entries(d.textures).map(async ([name, t]) => {
      const x = await loader.loadAsync(base + 'fx/' + name + '.webp');
      x.colorSpace = THREE.SRGBColorSpace; x.wrapS = x.wrapT = t.wrap === 1 ? THREE.ClampToEdgeWrapping : THREE.RepeatWrapping;
      x.magFilter = THREE.LinearFilter; x.minFilter = t.filter === 2 ? THREE.LinearMipmapLinearFilter : THREE.LinearMipmapNearestFilter;
      x.anisotropy = t.filter === 0 ? 1 : Math.max(1, t.aniso);
      tex[name] = x;
    }));
    this.group = new THREE.Group(); this.group.name = 'particles';
    this.systems = d.systems.map((s) => new System(s, d.gravity, tex[s.material.texture]));
    for (const s of this.systems) this.group.add(s.mesh);
    this.prewarm();
    return this;
  }
  prewarm() { for (const s of this.systems) if (s.d.prewarm) s.prewarm(); else s.reset(); }
  update(dt) { for (const s of this.systems) s.update(dt); }
}
