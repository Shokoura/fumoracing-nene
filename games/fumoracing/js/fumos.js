// Character (fumo), skin and vehicle models exported by tools/export_fumos.py, loaded on demand.
// A racer is assembled like the original's RacerModel.Init (and FakePlayerModelSpawner / PlayerBoxUI, which do
// the same): the character prefab and the vehicle prefab both at (0, VehicleData._height, 0) from the racer's origin.
import * as THREE from '../assets/vendor/three.module.min.js';

const BASE = 'assets/fumos/';
let IDX = null;
const texCache = new Map(), modelCache = new Map();
let maxAniso = 4;

async function fetchGz(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url}: ${res.status}`);
  return await new Response(res.body.pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
}

function texture(i, srgb = true) {
  if (i == null || i < 0) return null;
  const key = i + (srgb ? 's' : 'l');
  if (texCache.has(key)) return texCache.get(key);
  const t = new THREE.TextureLoader().load(BASE + IDX.textures[i].file);
  t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  t.anisotropy = maxAniso; // flipY stays on: Unity UVs have v up
  texCache.set(key, t);
  return t;
}
const srgbColor = (c) => new THREE.Color().setRGB(c[0], c[1], c[2], THREE.SRGBColorSpace);

// Custom/KartShader: the albedo texture paints the body with two key colours (pure green / cyan or blue)
// that are swapped for the character's vehicle colours; metallic (R) and smoothness (A) come from a mask,
// ambient occlusion from a second UV set.
function kartMaterial(m) {
  const mat = new THREE.MeshStandardMaterial({ map: texture(m.map), roughness: 1, metalness: 1 });
  if (m.ao != null) { const ao = texture(m.ao, false); ao.channel = 1; mat.aoMap = ao; mat.aoMapIntensity = 1; }
  const metal = texture(m.metal, false);
  const u = {
    uKey1: { value: new THREE.Color(m.key1[0], m.key1[1], m.key1[2]) }, uKey2: { value: new THREE.Color(m.key2[0], m.key2[1], m.key2[2]) },
    uColA: { value: srgbColor(m.color) }, uColB: { value: srgbColor(m.color2) },
    uMetalMap: { value: metal }, uMetal: { value: m.metallic }, uGloss: { value: m.gloss },
  };
  mat.userData.kart = u;
  mat.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, u);
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', `#include <common>
uniform vec3 uKey1; uniform vec3 uKey2; uniform vec3 uColA; uniform vec3 uColB;
uniform sampler2D uMetalMap; uniform float uMetal; uniform float uGloss;`)
      .replace('#include <map_fragment>', `#include <map_fragment>
{ float k1 = 1.0 - smoothstep(0.08, 0.3, distance(diffuseColor.rgb, uKey1));
  float k2 = 1.0 - smoothstep(0.08, 0.3, distance(diffuseColor.rgb, uKey2));
  diffuseColor.rgb = mix(diffuseColor.rgb, uColA, k1); diffuseColor.rgb = mix(diffuseColor.rgb, uColB, k2); }`)
      .replace('#include <roughnessmap_fragment>', `vec4 kmm = texture2D(uMetalMap, vMapUv); float roughnessFactor = clamp(1.0 - kmm.a * uGloss, 0.35, 1.0);`)
      .replace('#include <metalnessmap_fragment>', `float metalnessFactor = kmm.r * 0.55;`);
  };
  mat.customProgramCacheKey = () => 'kartshader';
  return mat;
}

// The fumos' Standard (Specular setup) materials have black specular and zero smoothness: Unity's BRDF1 then leaves
// only the direct lights' Disney diffuse at perceptual roughness 1, which brightens the surface where the light and
// the view graze it (the ambient stays Lambertian). A class, so that clones (race.js tint) keep it.
const DISNEY = `float dotNV = abs( dot( geometryNormal, geometryViewDir ) );
	float dotLH = saturate( dot( directLight.direction, normalize( directLight.direction + geometryViewDir ) ) );
	float fd90m1 = 2.0 * dotLH * dotLH - 0.5, fl = 1.0 - dotNL, fv = 1.0 - dotNV;
	vec3 irradiance = dotNL * ( 1.0 + fd90m1 * fl * fl * fl * fl * fl ) * ( 1.0 + fd90m1 * fv * fv * fv * fv * fv ) * directLight.color;`;
class FumoMaterial extends THREE.MeshLambertMaterial {
  onBeforeCompile(sh) {
    sh.fragmentShader = sh.fragmentShader.replace('#include <lights_lambert_pars_fragment>',
      THREE.ShaderChunk.lights_lambert_pars_fragment.replace('vec3 irradiance = dotNL * directLight.color;', DISNEY));
  }
}

function stdMaterial(m, kind) {
  const map = texture(m.map);
  if (kind === 'fumo') return new FumoMaterial({ map, color: srgbColor(m.color), alphaTest: m.cutout ? m.cut : 0 });
  const mat = new THREE.MeshStandardMaterial({ map, color: srgbColor(m.color), roughness: 1 - (m.gloss ?? 0.5) * 0.8, metalness: (m.metallic || 0) * 0.55, alphaTest: m.cutout ? m.cut : 0 });
  if (m.emissive != null) { mat.emissiveMap = texture(m.emissive); mat.emissive = srgbColor(m.emissiveColor); }
  return mat;
}

async function loadModel(name) {
  if (modelCache.has(name)) return modelCache.get(name);
  const p = (async () => {
    const info = IDX.models[name]; if (!info) throw new Error('no model ' + name);
    const buf = await fetchGz(BASE + info.bin);
    const mats = info.mats.map((m) => (m.kind === 'kart' ? kartMaterial(m) : stdMaterial(m, info.kind)));
    const meshes = info.meshes.map((r) => {
      const n = r.n, g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(buf, r.pos, n * 3), 3));
      const q = new Int8Array(buf, r.nor, n * 4), nor = new Float32Array(n * 3);
      for (let i = 0; i < n; i++) { nor[i * 3] = q[i * 4] / 127; nor[i * 3 + 1] = q[i * 4 + 1] / 127; nor[i * 3 + 2] = q[i * 4 + 2] / 127; }
      g.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
      g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(buf, r.uv, n * 2), 2));
      if (r.uv2 != null) g.setAttribute('uv1', new THREE.BufferAttribute(new Float32Array(buf, r.uv2, n * 2), 2));
      let total = 0; for (const [, c] of r.groups) total += c;
      const idx = r.big ? new Uint32Array(total) : new Uint16Array(total); let o = 0; const gmat = [];
      for (const [off, c, mi] of r.groups) { idx.set(r.big ? new Uint32Array(buf, off, c) : new Uint16Array(buf, off, c), o); g.addGroup(o, c, gmat.length); gmat.push(mats[mi]); o += c; }
      g.setIndex(new THREE.BufferAttribute(idx, 1)); g.computeBoundingSphere();
      return { g, mats: gmat, part: r.part != null ? new Uint8Array(buf, r.part, n) : null, partNames: r.partNames || [] };
    });
    return { info, meshes, mats };
  })();
  modelCache.set(name, p);
  try { return await p; } catch (e) { modelCache.delete(name); throw e; }
}

// splits a skinned vehicle mesh into its parts (triangles go with their first vertex's part)
function splitParts(m) {
  const idx = m.g.index.array, out = new Map();
  for (let gi = 0; gi < m.g.groups.length; gi++) {
    const gr = m.g.groups[gi];
    for (let t = gr.start; t < gr.start + gr.count; t += 3) {
      const p = m.part[idx[t]]; const key = p + ':' + gi;
      let a = out.get(key); if (!a) { a = { p, gi, tris: [] }; out.set(key, a); }
      a.tris.push(idx[t], idx[t + 1], idx[t + 2]);
    }
  }
  const parts = new Map();
  for (const { p, gi, tris } of out.values()) {
    let e = parts.get(p); if (!e) { e = { groups: [] }; parts.set(p, e); }
    e.groups.push({ gi, tris });
  }
  const res = [];
  for (const [p, e] of parts) {
    const g = new THREE.BufferGeometry();
    for (const k of Object.keys(m.g.attributes)) g.setAttribute(k, m.g.attributes[k]);
    let total = 0; for (const x of e.groups) total += x.tris.length;
    const arr = m.g.index.array instanceof Uint32Array ? new Uint32Array(total) : new Uint16Array(total); let o = 0; const mats = [];
    for (const x of e.groups) { arr.set(x.tris, o); g.addGroup(o, x.tris.length, mats.length); mats.push(m.mats[x.gi]); o += x.tris.length; }
    g.setIndex(new THREE.BufferAttribute(arr, 1)); g.computeBoundingSphere();
    res.push({ name: p ? m.partNames[p - 1] : '', g, mats });
  }
  return res;
}

function instantiate(model, { split = false } = {}) {
  const root = new THREE.Group(); const wheels = []; let steer = null;
  for (const m of model.meshes) {
    if (!split || !m.part) { root.add(new THREE.Mesh(m.g, m.mats)); continue; }
    for (const part of splitParts(m)) {
      const mesh = new THREE.Mesh(part.g, part.mats);
      const pv = part.name && model.info.parts[part.name];
      if (!pv) { root.add(mesh); continue; }
      // pivot node at the bone, the mesh moved back so it stays in place
      const pivot = new THREE.Group(); pivot.position.set(pv[0], pv[1], pv[2]); pivot.name = part.name;
      mesh.position.set(-pv[0], -pv[1], -pv[2]); pivot.add(mesh); root.add(pivot);
      if (part.name[0] === 'w') wheels.push({ node: pivot, front: /F$/.test(part.name) });
      else if (part.name === 'steer') steer = pivot;
    }
  }
  root.userData.wheels = wheels; root.userData.steer = steer;
  return root;
}

export const Fumos = {
  async init(renderer) {
    if (renderer) maxAniso = Math.min(8, renderer.capabilities.getMaxAnisotropy());
    if (!IDX) { const r = await fetch(BASE + 'index.json'); if (!r.ok) throw new Error('fumos index ' + r.status); IDX = await r.json(); }
    return IDX;
  },
  get index() { return IDX; },
  /** model name for a character, optionally with one of its skins */
  modelName(charName, skinName) { return (skinName && IDX.skins[skinName]) || IDX.characters[charName]; },
  /** the THREE.Group of a character model ("lo": the light LOD used for the other racers) */
  async fumo(name, lod = 'hi') {
    const nm = lod === 'lo' && IDX.models[name + '.lo'] ? name + '.lo' : name;
    return instantiate(await loadModel(nm));
  },
  async vehicle(vehName, colors) {
    const model = await loadModel(IDX.vehicles[vehName]);
    const g = instantiate(model, { split: true });
    // each racer gets its own kart material so its colours can differ
    if (colors) Fumos.setVehicleColors(g, colors);
    return g;
  },
  setVehicleColors(g, colors) {
    g.traverse((o) => {
      if (!o.isMesh) return;
      o.material = o.material.map((m) => {
        if (!m.userData.kart) return m;
        // colours are copied; textures are shared (a clone made before its image has loaded would be uploaded empty)
        const c = m.clone(); const u = {}; for (const [k, v] of Object.entries(m.userData.kart)) u[k] = { value: v.value && v.value.clone && !v.value.isTexture ? v.value.clone() : v.value };
        u.uColA.value = srgbColor(colors._colorA); u.uColB.value = srgbColor(colors._colorB);
        c.userData = { kart: u }; c.onBeforeCompile = (sh) => { m.onBeforeCompile(sh); Object.assign(sh.uniforms, u); };
        c.customProgramCacheKey = m.customProgramCacheKey;
        return c;
      });
    });
  },
  /**
   * Assembles a racer: { group, fumo, vehicle, wheels, steer }.
   * data: UI.data (CharacterData, SkinData, VehicleData); char/skin/vehicle are asset names.
   */
  async racer(data, { char, skin = null, vehicle = 'Kart', lod = 'hi' }) {
    const cd = data.Characters[char]; const sd = skin ? data.Skins[skin] : null; const vd = data.Vehicles[vehicle];
    const colors = sd && sd._vehicleColorsOverride ? sd._vehicleColors : cd._vehicleColors;
    const [f, v] = await Promise.all([Fumos.fumo(Fumos.modelName(char, skin), lod), Fumos.vehicle(vehicle, colors)]);
    const group = new THREE.Group();
    v.position.y = f.position.y = vd ? vd._height : 0; f.name = 'fumo'; group.add(v); group.add(f);
    return { group, fumo: f, vehicle: v, wheels: v.userData.wheels, steer: v.userData.steer };
  },
  /** spin the wheels by `roll` radians and turn the front wheels / steering wheel by `steer` (-1..1) */
  animate(r, roll, steer) {
    for (const w of r.wheels) { w.node.rotation.order = 'YXZ'; w.node.rotation.x += roll; if (w.front) w.node.rotation.y = steer * 0.45; }
    if (r.steer) r.steer.rotation.z = steer * 0.6;
  },
};
