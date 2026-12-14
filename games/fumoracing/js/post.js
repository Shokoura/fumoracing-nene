// Post-processing of the original's PostProcessing v2 volumes: the menu backdrop ("render" scene) has depth of
// field, bloom and LDR colour grading (its PPDOF / PPCC volumes); the race camera has bloom and HDR colour grading
// (PP_BLOOM, PP_CC and each circuit's "PP" volume). The passes follow PostProcessing v2: half-resolution bokeh
// depth of field (CoC from the thin-lens equation, far and near field), the bloom pyramid (box filters, as in its
// fast mode), the LDR grading of the game's Lut2DBaker (brightness, contrast, white balance, lift / gamma / gain,
// saturation) applied to sRGB values like its 2D LUT, and the HDR grading of the game's own LUT baker kernel (contrast in LogC, then white balance, lift / gamma /
// gain and saturation in linear sRGB, no tone mapping), evaluated per pixel instead of through its 33x33x33 LUT.
import * as THREE from '../assets/vendor/three.module.min.js';

const VS = 'varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }';
const DEPTH = /* glsl */`
uniform sampler2D tDepth; uniform float near, far, focus, lensCoeff, maxCoC;
float eyeDepth(vec2 uv) { float d = texture2D(tDepth, uv).x; return (near * far) / (far - (far - near) * d); }
float cocAt(vec2 uv) { float z = eyeDepth(uv); return clamp((z - focus) * lensCoeff / max(z, 1e-4), -maxCoC, maxCoC); }`;
const BOX4 = /* glsl */`
vec4 box4(sampler2D t, vec2 uv, vec2 d) { return (texture2D(t, uv - d) + texture2D(t, uv + vec2(d.x, -d.y)) + texture2D(t, uv + vec2(-d.x, d.y)) + texture2D(t, uv + d)) * 0.25; }`;

// DiskKernels: rings of 7, 14, 21... points around the centre (Medium 22, Large 43, VeryLarge 71 samples)
function diskKernel(rings) {
  const pts = [new THREE.Vector2()];
  for (let i = 1; i <= rings; i++) {
    const n = 7 * i, r = i / rings;
    for (let j = 0; j < n; j++) { const a = (2 * Math.PI * (j + (i % 2) * 0.5)) / n; pts.push(new THREE.Vector2(Math.cos(a) * r, Math.sin(a) * r)); }
  }
  return pts;
}

// ColorUtilities (PostProcessing v2)
const lum = (c) => c[0] * 0.2126 + c[1] * 0.7152 + c[2] * 0.0722;
const toLift = (c) => { const l = lum(c); return new THREE.Vector3(c[0] - l + c[3], c[1] - l + c[3], c[2] - l + c[3]); };
const toGain = (c) => { const l = lum(c), o = c[3] + 1; return new THREE.Vector3(c[0] - l + o, c[1] - l + o, c[2] - l + o); };
const toInvGamma = (c) => { const l = lum(c), o = c[3] + 1; return new THREE.Vector3(...[0, 1, 2].map((i) => 1 / Math.max(c[i] - l + o, 1e-3))); };
function colorBalance(temperature, tint) {
  const t1 = temperature / 60, t2 = tint / 60;
  const x = 0.31271 - t1 * (t1 < 0 ? 0.1 : 0.05), y = 2.87 * x - 3 * x * x - 0.27509507 + t2 * 0.05;
  const X = x / y, Z = (1 - x - y) / y;
  const L = 0.7328 * X + 0.4296 - 0.1624 * Z, M = -0.7036 * X + 1.6975 + 0.0061 * Z, S = 0.003 * X + 0.0136 + 0.9834 * Z;
  return new THREE.Vector3(0.949237 / L, 1.03542 / M, 1.08728 / S);
}

export class Post {
  constructor(renderer, { lite = false } = {}) {
    this.r = renderer; this.lite = lite;
    this.scene = new THREE.Scene(); this.cam = new THREE.Camera();
    this.quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2)); this.quad.frustumCulled = false; this.scene.add(this.quad);
    this.w = 0; this.h = 0; this.rts = [];
    const N = lite ? 2 : 3; this.kernel = diskKernel(N);
    const common = { near: { value: 0.1 }, far: { value: 100 }, focus: { value: 4 }, lensCoeff: { value: 0 }, maxCoC: { value: 0.02 } };
    const mat = (fs, u) => new THREE.ShaderMaterial({ vertexShader: VS, fragmentShader: fs, uniforms: u, depthTest: false, depthWrite: false });
    this.mPrefilter = mat(/* glsl */`
      varying vec2 vUv; uniform sampler2D tColor; uniform vec2 texel; ${DEPTH}
      void main() {
        vec2 d = texel * 0.5;
        vec2 u0 = vUv - d, u1 = vUv + vec2(d.x, -d.y), u2 = vUv + vec2(-d.x, d.y), u3 = vUv + d;
        vec3 c0 = texture2D(tColor, u0).rgb, c1 = texture2D(tColor, u1).rgb, c2 = texture2D(tColor, u2).rgb, c3 = texture2D(tColor, u3).rgb;
        float k0 = cocAt(u0), k1 = cocAt(u1), k2 = cocAt(u2), k3 = cocAt(u3);
        float w0 = abs(k0) / (max(c0.r, max(c0.g, c0.b)) + 1.0), w1 = abs(k1) / (max(c1.r, max(c1.g, c1.b)) + 1.0);
        float w2 = abs(k2) / (max(c2.r, max(c2.g, c2.b)) + 1.0), w3 = abs(k3) / (max(c3.r, max(c3.g, c3.b)) + 1.0);
        vec3 avg = (c0 * w0 + c1 * w1 + c2 * w2 + c3 * w3) / max(w0 + w1 + w2 + w3, 1e-4);
        float kmin = min(min(k0, k1), min(k2, k3)), kmax = max(max(k0, k1), max(k2, k3));
        float k = -kmin > kmax ? kmin : kmax;
        avg *= smoothstep(0.0, texel.y * 2.0, abs(k));
        gl_FragColor = vec4(avg, k);
      }`, { tColor: { value: null }, texel: { value: new THREE.Vector2() }, ...THREE.UniformsUtils.clone(common), tDepth: { value: null } });
    this.mBokeh = mat(/* glsl */`
      varying vec2 vUv; uniform sampler2D tHalf; uniform vec2 texel; uniform float maxCoC, rcpAspect; uniform vec2 kernel[${this.kernel.length}];
      void main() {
        vec4 s0 = texture2D(tHalf, vUv); vec4 bg = vec4(0.0), fg = vec4(0.0); float margin = texel.y * 2.0;
        for (int i = 0; i < ${this.kernel.length}; i++) {
          vec2 disp = kernel[i] * maxCoC; float dist = length(disp);
          vec4 s = texture2D(tHalf, vUv + vec2(disp.x * rcpAspect, disp.y));
          float bw = clamp((max(min(s0.a, s.a), 0.0) - dist + margin) / margin, 0.0, 1.0);
          float fw = clamp((-s.a - dist + margin) / margin, 0.0, 1.0) * step(texel.y, -s.a);
          bg += vec4(s.rgb, 1.0) * bw; fg += vec4(s.rgb, 1.0) * fw;
        }
        bg.rgb /= bg.a + (bg.a == 0.0 ? 1.0 : 0.0); fg.rgb /= fg.a + (fg.a == 0.0 ? 1.0 : 0.0);
        float a = clamp(fg.a * 3.14159265 / ${this.kernel.length}.0, 0.0, 1.0);
        gl_FragColor = vec4(mix(bg.rgb, fg.rgb, a), a);
      }`, { tHalf: { value: null }, texel: { value: new THREE.Vector2() }, maxCoC: { value: 0.02 }, rcpAspect: { value: 1 }, kernel: { value: this.kernel } });
    this.mBloomPre = mat(/* glsl */`
      varying vec2 vUv; uniform sampler2D tColor; uniform vec2 texel; uniform vec4 curve; ${BOX4}
      void main() {
        vec3 c = min(box4(tColor, vUv, texel).rgb, vec3(65472.0));
        float br = max(c.r, max(c.g, c.b)), rq = clamp(br - curve.y, 0.0, curve.z); rq = curve.w * rq * rq;
        gl_FragColor = vec4(c * max(rq, br - curve.x) / max(br, 1e-4), 1.0);
      }`, { tColor: { value: null }, texel: { value: new THREE.Vector2() }, curve: { value: new THREE.Vector4() } });
    this.mDown = mat(/* glsl */`varying vec2 vUv; uniform sampler2D tSrc; uniform vec2 texel; ${BOX4}
      void main() { gl_FragColor = box4(tSrc, vUv, texel); }`, { tSrc: { value: null }, texel: { value: new THREE.Vector2() } });
    this.mUp = mat(/* glsl */`varying vec2 vUv; uniform sampler2D tSrc, tBase; uniform vec2 texel; ${BOX4}
      void main() { gl_FragColor = box4(tSrc, vUv, texel) + texture2D(tBase, vUv); }`, { tSrc: { value: null }, tBase: { value: null }, texel: { value: new THREE.Vector2() } });
    this.mFinal = mat(/* glsl */`
      varying vec2 vUv; uniform sampler2D tColor, tDof, tBloom; uniform vec2 texel, texelHalf, texelBloom;
      uniform bool dofOn, bloomOn; uniform int gradeMode; uniform float bloomIntensity, brightness, contrast, saturation, postExposure;
      uniform vec3 balance, lift, invGamma, gain; uniform mat3 lin2lms, lms2lin; ${DEPTH} ${BOX4}
      vec3 toSRGB(vec3 c) { return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(vec3(0.0031308), c)); }
      // the game's Lut3DBaker kernel KGenLut3D_NoTonemap (decompiled): linear sRGB throughout, contrast in LogC
      vec3 gradeHDR(vec3 c) {
        c = clamp(c * postExposure, 0.0, 58.84);   // the LUT's range (LogC 0..1)
        if (contrast != 1.0) {
          vec3 lc = 0.244161 * 0.30103 * log2(5.555556 * c + 0.047996) + 0.386036;
          lc = (lc - 0.4135884) * contrast + 0.4135884;
          c = (exp2((lc - 0.386036) * 13.6054821) - 0.047996) * 0.18;
        }
        c = lms2lin * ((lin2lms * c) * balance);                   // white balance
        c = c * gain + lift;                                       // LiftGammaGainHDR
        c = sign(c) * pow(abs(c), invGamma);
        c = max(c, 0.0);
        float l = dot(c, vec3(0.2126729, 0.7151522, 0.072175));
        return max(l + saturation * (c - l), 0.0);
      }
      void main() {
        vec3 color = texture2D(tColor, vUv).rgb;
        if (dofOn) {
          vec4 dof = box4(tDof, vUv, texelHalf * 0.5);
          float ffa = smoothstep(texel.y * 2.0, texel.y * 4.0, cocAt(vUv));
          color = mix(color, dof.rgb, ffa + dof.a - ffa * dof.a);
        }
        if (bloomOn) color += box4(tBloom, vUv, texelBloom).rgb * bloomIntensity;
        if (gradeMode == 2) color = gradeHDR(color);
        vec3 c = toSRGB(clamp(color, 0.0, 1.0));
        if (gradeMode == 1) {   // the game's Lut2DBaker LDR pass (decompiled), on sRGB values
          c *= brightness;
          c = (c - 0.21763764) * contrast + 0.21763764;
          c = lms2lin * ((lin2lms * c) * balance);
          c = c * gain + lift;
          c = max(sign(c) * pow(abs(c), invGamma), 0.0);
          float l = dot(c, vec3(0.2126729, 0.7151522, 0.072175));
          c = clamp(l + saturation * (c - l), 0.0, 1.0);
        }
        gl_FragColor = vec4(c, 1.0);
      }`, {
      tColor: { value: null }, tDof: { value: null }, tBloom: { value: null }, texel: { value: new THREE.Vector2() }, texelHalf: { value: new THREE.Vector2() }, texelBloom: { value: new THREE.Vector2() },
      dofOn: { value: false }, bloomOn: { value: false }, gradeMode: { value: 0 }, bloomIntensity: { value: 0 },
      brightness: { value: 1 }, contrast: { value: 1 }, saturation: { value: 1 }, postExposure: { value: 1 }, balance: { value: new THREE.Vector3(1, 1, 1) },
      lift: { value: new THREE.Vector3() }, invGamma: { value: new THREE.Vector3(1, 1, 1) }, gain: { value: new THREE.Vector3(1, 1, 1) },
      lin2lms: { value: new THREE.Matrix3().set(0.390405, 0.549941, 0.00892632, 0.0708416, 0.963172, 0.00135775, 0.0231082, 0.128021, 0.936245) },
      lms2lin: { value: new THREE.Matrix3().set(2.85847, -1.62879, -0.024891, -0.210182, 1.1582, 0.000324281, -0.041812, -0.118169, 1.06867) },
      ...THREE.UniformsUtils.clone(common), tDepth: { value: null },
    });
    this.profile = null;
  }

  /** a PostProcessing v2 profile: { dof: {focusDistance, aperture, focalLength, kernelSize}, bloom: {intensity, threshold, softKnee, diffusion},
   *  grading: {hdr, temperature, tint, saturation, brightness, contrast, postExposure, lift, gamma, gain} } */
  setProfile(p) {
    const diff = (p && p.bloom && p.bloom.diffusion) || 0;
    if (diff !== this.diffusion) { this.diffusion = diff; this.w = 0; }   // the bloom pyramid depends on it
    this.profile = p; const u = this.mFinal.uniforms, g = p && p.grading;
    u.gradeMode.value = g ? (g.hdr ? 2 : 1) : 0;
    if (g) {
      const k = (c, f) => (c || [1, 1, 1, 0]).map((v) => v * f);   // ColorGrading.cs scales the wheels in HDR mode
      const [kl, kg] = g.hdr ? [0.2, 0.8] : [1, 1];
      u.brightness.value = ((g.brightness || 0) + 100) / 100; u.contrast.value = (g.contrast || 0) / 100 + 1; u.saturation.value = (g.saturation || 0) / 100 + 1;
      u.postExposure.value = Math.pow(2, g.postExposure || 0);
      u.balance.value.copy(colorBalance(g.temperature || 0, g.tint || 0));
      u.lift.value.copy(toLift(k(g.lift, kl))); u.gain.value.copy(toGain(k(g.gain, kg))); u.invGamma.value.copy(toInvGamma(k(g.gamma, kg)));
    }
  }

  target(w, h, o = {}) { const t = new THREE.WebGLRenderTarget(Math.max(1, w), Math.max(1, h), { type: THREE.HalfFloatType, depthBuffer: false, ...o }); this.rts.push(t); return t; }
  resize(w, h) {
    if (w === this.w && h === this.h) return;
    for (const t of this.rts) { if (t.depthTexture) t.depthTexture.dispose(); t.dispose(); } this.rts = [];
    this.w = w; this.h = h;
    this.main = this.target(w, h, { depthBuffer: true, depthTexture: new THREE.DepthTexture(w, h), samples: this.lite ? 0 : 4 });
    const hw = w >> 1, hh = h >> 1;
    this.half = this.target(hw, hh);
    this.bokeh = this.target(hw, hh);
    // the bloom pyramid: iterations from the diffusion (Bloom.Render)
    const b = this.profile && this.profile.bloom, logs = Math.log2(Math.max(hw, hh)) + Math.min((b && b.diffusion) || 7, 10) - 10;
    const it = Math.max(1, Math.min(16, Math.floor(logs))); this.sampleScale = 0.5 + logs - Math.floor(logs);
    this.down = []; this.up = [];
    for (let i = 0, tw = hw, th = hh; i < it; i++, tw = Math.max(tw >> 1, 1), th = Math.max(th >> 1, 1)) { this.down.push(this.target(tw, th)); this.up.push(this.target(tw, th)); }
  }

  pass(m, to) { this.quad.material = m; this.r.setRenderTarget(to); this.r.render(this.scene, this.cam); }

  /** renders the scene through the profile into the canvas */
  render(scene, camera) {
    const r = this.r, p = this.profile || {}, size = r.getDrawingBufferSize(new THREE.Vector2());
    this.resize(size.x, size.y);
    const W = this.w, H = this.h, prev = r.getRenderTarget();
    r.setRenderTarget(this.main); r.clear(); r.render(scene, camera);
    const depth = this.main.depthTexture, color = this.main.texture;
    // DepthOfField.cs scales the film height with the screen height (k_FilmHeight * height / 1080) and limits the
    // CoC to a radius in pixels, so the blur is a number of screen pixels: those of the window at its full resolution
    // (the original renders at the window's size; the port's render scale is only a matter of speed)
    const Hs = Math.max(1, (r.domElement.clientHeight || H / r.getPixelRatio()) * (window.devicePixelRatio || 1));
    const lens = (u) => {
      const d = p.dof, f = d.focalLength / 1000, s1 = Math.max(f, d.focusDistance);
      u.near.value = camera.near; u.far.value = camera.far; u.focus.value = d.focusDistance;
      u.lensCoeff.value = (f * f) / (d.aperture * (s1 - f) * 0.024 * (Hs / 1080) * 2);
      u.maxCoC.value = Math.min(0.05, (d.kernelSize * 4 + 6) / Hs); u.tDepth.value = depth;
    };
    const F = this.mFinal.uniforms;
    F.tColor.value = color; F.texel.value.set(1 / W, 1 / H);
    F.dofOn.value = !!p.dof;
    if (p.dof) {
      const P = this.mPrefilter.uniforms; lens(P); lens(F); P.tColor.value = color; P.texel.value.set(1 / W, 1 / H);
      this.pass(this.mPrefilter, this.half);
      const B = this.mBokeh.uniforms; B.tHalf.value = this.half.texture; B.texel.value.set(1 / this.half.width, 1 / this.half.height);
      B.maxCoC.value = P.maxCoC.value; B.rcpAspect.value = H / W;
      this.pass(this.mBokeh, this.bokeh);
      F.tDof.value = this.bokeh.texture; F.texelHalf.value.set(1 / this.bokeh.width, 1 / this.bokeh.height);
    }
    F.bloomOn.value = !!p.bloom;
    if (p.bloom) {
      const b = p.bloom, lth = Math.pow(b.threshold, 2.2), knee = lth * b.softKnee + 1e-5; // threshold is given in gamma space
      const pre = this.mBloomPre.uniforms; pre.tColor.value = color; pre.texel.value.set(1 / W, 1 / H); pre.curve.value.set(lth, lth - knee, knee * 2, 0.25 / knee);
      this.pass(this.mBloomPre, this.down[0]);
      for (let i = 1; i < this.down.length; i++) { const s = this.down[i - 1]; this.mDown.uniforms.tSrc.value = s.texture; this.mDown.uniforms.texel.value.set(1 / s.width, 1 / s.height); this.pass(this.mDown, this.down[i]); }
      let last = this.down[this.down.length - 1];
      for (let i = this.down.length - 2; i >= 0; i--) {
        const U = this.mUp.uniforms; U.tSrc.value = last.texture; U.tBase.value = this.down[i].texture; U.texel.value.set(0.5 * this.sampleScale / last.width, 0.5 * this.sampleScale / last.height);
        this.pass(this.mUp, this.up[i]); last = this.up[i];
      }
      F.tBloom.value = last.texture; F.texelBloom.value.set(0.5 * this.sampleScale / last.width, 0.5 * this.sampleScale / last.height);
      F.bloomIntensity.value = Math.pow(2, b.intensity / 10) - 1;
    }
    this.pass(this.mFinal, prev);
  }

  dispose() { for (const t of this.rts) { if (t.depthTexture) t.depthTexture.dispose(); t.dispose(); } this.rts = []; this.w = this.h = 0; }
}
