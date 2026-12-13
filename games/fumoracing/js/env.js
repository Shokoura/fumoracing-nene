import * as THREE from '../assets/vendor/three.module.min.js';

// Lighting / sky / fog taken from the original scene's RenderSettings (see tools/export_env.py)
export const LIGHT_K = 2.6;   // Unity light units -> three.js (physically based lights are about pi darker than Unity's)
const srgb = (a) => new THREE.Color().setRGB(a[0], a[1], a[2], THREE.SRGBColorSpace);
export function applyEnv(scene, t) {
  const e = t.env;
  if (!e) {
    scene.background = new THREE.Color(t.sky); scene.fog = new THREE.FogExp2(new THREE.Color(t.fog[1]), t.fog[0]);
    scene.add(new THREE.HemisphereLight(0xffffff, 0x6a7280, t.light[0] * 1.5));
    const sun = new THREE.DirectionalLight(0xfff2dd, t.light[1] * 1.5); sun.position.set(0.5, 1, 0.35); scene.add(sun);
    return;
  }
  const fogCol = srgb(e.fog.color);
  scene.fog = new THREE.FogExp2(fogCol, e.fog.density);
  if (e.sky.image) {
    // Skybox/Panoramic: tint is doubled, then exposure applied
    const k = ((e.sky.tint[0] + e.sky.tint[1] + e.sky.tint[2]) / 3) * 2 * e.sky.exposure;
    scene.background = fogCol.clone().multiplyScalar(0.3);
    new THREE.TextureLoader().load(e.sky.image, (tex) => {
      tex.mapping = THREE.EquirectangularReflectionMapping; tex.colorSpace = THREE.SRGBColorSpace;
      scene.background = tex; scene.backgroundIntensity = k; scene.backgroundRotation.set(0, -THREE.MathUtils.degToRad(e.sky.rotation || 0), 0);
    });
  } else scene.background = srgb(e.sky.tint);
  const a = e.ambient, amb = a.intensity * LIGHT_K;
  if (a.mode === 3) {
    const c = srgb(a.sky).multiplyScalar(amb); scene.add(new THREE.AmbientLight(c, 1));
  } else {
    const ground = srgb(a.equator).lerp(srgb(a.ground), 0.5);
    scene.add(new THREE.HemisphereLight(srgb(a.sky), ground, amb));
  }
  const s = e.sun;
  if (s) {
    const sun = new THREE.DirectionalLight(srgb(s.color), s.intensity * LIGHT_K);
    sun.position.set(s.dir[0], s.dir[1], s.dir[2]).multiplyScalar(100); scene.add(sun);
  }
}

