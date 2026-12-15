import * as THREE from '../assets/vendor/three.module.min.js';

// Lighting / sky / fog taken from the original scene's RenderSettings (see tools/export_env.py)
// Unity light units -> three.js: three's Lambert term divides by pi, Unity's doesn't
export const LIGHT_K = Math.PI;
const srgb = (a) => new THREE.Color().setRGB(a[0], a[1], a[2], THREE.SRGBColorSpace);
// Mathf.GammaToLinearSpace
const g2l = (v) => (v <= 0.04045 ? v / 12.92 : v < 1 ? Math.pow((v + 0.055) / 1.055, 2.4) : Math.pow(v, 2.2));
// the original keeps GraphicsSettings.lightsUseLinearIntensity off: a light's intensity scales its colour in gamma space
export const lightColor = (c, k) => new THREE.Color(g2l(c[0] * k), g2l(c[1] * k), g2l(c[2] * k));
// The sun's real-time shadow, as the original's default quality level ("Medium") has it: soft shadows out to 75 m,
// one cascade with Unity's stable fit, a low-resolution shadow map; beyond that distance the lightmapped surfaces use
// their baked shadowmask (Distance Shadowmask, see track.js).
export const SHADOW = { distance: 75, mapSize: 512 };
export const SHADOW_FADE = { value: new THREE.Vector2(0, 1) };   // lightmapped surfaces: baked shadow weight = saturate(distance * x + y)
// The race and menu cameras render deferred: the opaque world gets its fog from PostProcessing v2's deferred fog
// pass, whose exp2 fog is exp2(-(density * z)^2), where Unity's forward fog is exp(-(density * z)^2). The scenes'
// three.js fog is that thinner fog (transparent things, fogged by their own shaders, take the forward fog back).
export const DEFERRED_FOG = Math.sqrt(Math.LN2);

export function applyEnv(scene, t, { shadows = false, probes = false } = {}) {
  const e = t.env;
  if (!e) {
    scene.background = new THREE.Color(t.sky); scene.fog = new THREE.FogExp2(new THREE.Color(t.fog[1]), t.fog[0]);
    scene.add(new THREE.HemisphereLight(0xffffff, 0x6a7280, t.light[0] * 1.5));
    const sun = new THREE.DirectionalLight(0xfff2dd, t.light[1] * 1.5); sun.position.set(0.5, 1, 0.35); scene.add(sun);
    return;
  }
  const fogCol = srgb(e.fog.color);
  scene.fog = e.fog.on === false ? null : new THREE.FogExp2(fogCol, e.fog.density * DEFERRED_FOG);
  if (e.sky.image) {
    // Skybox/Panoramic: tint is doubled, then exposure applied
    const k = ((e.sky.tint[0] + e.sky.tint[1] + e.sky.tint[2]) / 3) * 2 * e.sky.exposure;
    scene.background = fogCol.clone().multiplyScalar(0.3);
    new THREE.TextureLoader().load(e.sky.image, (tex) => {
      tex.mapping = THREE.EquirectangularReflectionMapping; tex.colorSpace = THREE.SRGBColorSpace;
      scene.background = tex; scene.backgroundIntensity = k; scene.backgroundRotation.set(0, -THREE.MathUtils.degToRad(e.sky.rotation || 0), 0);
    });
  } else scene.background = srgb(e.sky.tint);
  addEnvLights(scene, e, { shadows, probes });
}

// Unity scales the ambient by RenderSettings.ambientIntensity only when it comes from the skybox: the Lighting window
// offers the multiplier for that source alone, and the menu scene, which stores 0 with a gradient, lights its fumos.
export const ambientScale = (a) => (a.mode === 0 ? a.intensity : 1);

/** the scene's ambient light and sun; with `layer`, the sun only if its culling mask has that layer */
export function addEnvLights(scene, e, { shadows = false, probes = false, layer = -1 } = {}) {
  const a = e.ambient, amb = ambientScale(a) * LIGHT_K;
  if (probes) {   // baked light probes: moving objects take theirs at the player's kart (see setProbe)
    const lp = new THREE.LightProbe(); scene.add(lp); scene.userData.probe = lp;
  } else if (a.mode === 3) {
    const c = srgb(a.sky).multiplyScalar(amb); scene.add(new THREE.AmbientLight(c, 1));
  } else {
    const ground = srgb(a.equator).lerp(srgb(a.ground), 0.5);
    scene.add(new THREE.HemisphereLight(srgb(a.sky), ground, amb));
  }
  const s = e.sun;
  if (s && (layer < 0 || s.mask == null || (s.mask >>> layer) & 1)) {
    const sun = new THREE.DirectionalLight(lightColor(s.color, s.intensity), LIGHT_K);
    sun.position.set(s.dir[0], s.dir[1], s.dir[2]).multiplyScalar(100); scene.add(sun);
    if (shadows) {
      sun.castShadow = true;
      sun.shadow.mapSize.set(SHADOW.mapSize, SHADOW.mapSize);
      sun.shadow.bias = -0.0008; sun.shadow.normalBias = 0.12;   // Unity: bias 0.05, normal bias 0.4 (in shadow texels)
      sun.shadow.radius = 2;
      sun.userData.dir = new THREE.Vector3(s.dir[0], s.dir[1], s.dir[2]).normalize();
      scene.add(sun.target);
      scene.userData.sun = sun;
    }
  }
}

// Unity's premultiplied L2 SH of a light probe (27 floats, red, green, blue; ambient(n) = s0 + s1 y + s2 z + s3 x
// + s4 xy + s5 yz + s6 (3z^2 - 1) + s7 xz + s8 (x^2 - y^2) in Unity space) as the radiance SH of a three.js LightProbe
// in three space (X mirrored): three's irradiance divided by pi equals Unity's ambient, times LIGHT_K
const SH_K = [1 / 0.886227, 1 / 1.023328, 1 / 1.023328, -1 / 1.023328, -1 / 0.858086, 1 / 0.858086, 3 / 0.743125, -1 / 0.858086, 1 / 0.429043];
export function setProbe(scene, s) {
  const lp = scene.userData.probe; if (!lp) return;
  const c = lp.sh.coefficients;
  for (let i = 0; i < 9; i++) c[i].set(s[i] * SH_K[i] * LIGHT_K, s[9 + i] * SH_K[i] * LIGHT_K, s[18 + i] * SH_K[i] * LIGHT_K);
}

// Fits the sun's shadow map around the part of the view within the shadow distance (Unity's stable fit: a sphere around
// that slice of the view frustum, moved in whole shadow-map texels so the shadows don't shimmer).
const _v = new THREE.Vector3(), _c = new THREE.Vector3(), _m = new THREE.Matrix4(), _mi = new THREE.Matrix4(), ORIGIN = new THREE.Vector3(), UP_Z = new THREE.Vector3(0, 0, 1);
export function updateSunShadow(scene, camera) {
  const sun = scene.userData.sun;
  SHADOW_FADE.value.set(1 / (0.1 * SHADOW.distance), -9);   // real-time near the camera, baked from 90% of the distance on
  if (!sun) { SHADOW_FADE.value.set(0, 1); return; }
  const D = SHADOW.distance, h = D * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)), w = h * camera.aspect;
  let c = (D * D + h * h + w * w) / (2 * D), r;
  if (c > D) { c = D; r = Math.hypot(h, w); } else r = c;
  camera.getWorldDirection(_v);
  _c.copy(camera.position).addScaledVector(_v, c);
  // snap the centre to the shadow-map texel grid in the light's view
  const dir = sun.userData.dir, texel = (2 * r) / SHADOW.mapSize;
  _m.lookAt(dir, ORIGIN, Math.abs(dir.y) > 0.99 ? UP_Z : THREE.Object3D.DEFAULT_UP);   // rotation into the light's view
  _mi.copy(_m).invert();
  _c.applyMatrix4(_mi); _c.x = Math.round(_c.x / texel) * texel; _c.y = Math.round(_c.y / texel) * texel; _c.applyMatrix4(_m);
  sun.target.position.copy(_c); sun.target.updateMatrixWorld();
  sun.position.copy(_c).addScaledVector(dir, r + 120);
  const cam = sun.shadow.camera;
  if (cam.right !== r) { cam.left = -r; cam.right = r; cam.top = r; cam.bottom = -r; cam.near = 1; cam.far = 2 * r + 240; cam.updateProjectionMatrix(); }
}

