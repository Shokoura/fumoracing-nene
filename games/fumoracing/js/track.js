// Loads a track exported by tools/export_track.py: track.json + geo.bin(.gz) + textures + baked lightmaps.
import * as THREE from '../assets/vendor/three.module.min.js';
import { LIGHT_K, SHADOW_FADE } from './env.js';

async function fetchBin(url) {
  let res = await fetch(url);
  if (!res.ok) throw new Error(`${url}: ${res.status}`);
  if (url.endsWith('.gz') && typeof DecompressionStream !== 'undefined') {
    const ds = res.body.pipeThrough(new DecompressionStream('gzip'));
    return await new Response(ds).arrayBuffer();
  }
  return await res.arrayBuffer();
}

function loadTexture(url, renderer, { srgb = true, repeat = true } = {}) {
  return new Promise((resolve, reject) => {
    new THREE.TextureLoader().load(url, (t) => {
      t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
      if (repeat) { t.wrapS = t.wrapT = THREE.RepeatWrapping; t.anisotropy = Math.min(4, renderer?.capabilities.getMaxAnisotropy() || 1); }
      resolve(t);
    }, undefined, reject);
  });
}

// Baked lighting of the circuits (Unity's Distance Shadowmask mode, the original's default "Medium" quality). On a
// lightmapped surface the colour lightmap (indirect and baked light, sky included) takes the place of the ambient light,
// shaded by the directional lightmap (Unity's DIRLIGHTMAP_COMBINED); the sun stays a real-time light whose shadow is the
// real-time shadow map near the camera and the baked shadowmask beyond the shadow distance (see env.js).
const DIR_SHADOW = 'directLight.color *= ( directLight.visible && receiveShadow ) ? getShadow( directionalShadowMap[ i ], directionalLightShadow.shadowMapSize, directionalLightShadow.shadowIntensity, directionalLightShadow.shadowBias, directionalLightShadow.shadowRadius, vDirectionalShadowCoord[ i ] ) : 1.0;';
function lightmapped(base, lm, intensity) {
  const m = base.clone();
  m.lightMap = lm.light; m.lightMapIntensity = intensity;
  const prev = base.onBeforeCompile, prevKey = base.customProgramCacheKey, { mask, dir } = lm;
  let begin = THREE.ShaderChunk.lights_fragment_begin;
  if (mask) {
    begin = begin.replace(DIR_SHADOW, DIR_SHADOW.replace('directLight.color *=', 'float rtShadow =')
      + '\n\t\tdirectLight.color *= mix( rtShadow, bakedShadow, clamp( length( vViewPosition ) * uShadowFade.x + uShadowFade.y, 0.0, 1.0 ) );');
    begin = begin.replace('getDirectionalLightInfo( directionalLight, directLight );',
      'getDirectionalLightInfo( directionalLight, directLight );\n\t\t#if !defined( USE_SHADOWMAP ) || ( UNROLLED_LOOP_INDEX >= NUM_DIR_LIGHT_SHADOWS )\n\t\tdirectLight.color *= bakedShadow;\n\t\t#endif');
    begin = 'float bakedShadow = texture2D( uShadowMask, vLightMapUv ).r;\n' + begin;
  }
  begin += '\n#if defined( RE_IndirectDiffuse )\n\tirradiance = vec3( 0.0 );\n#endif\n';
  let maps = THREE.ShaderChunk.lights_fragment_maps;
  if (dir) maps = maps.replace('vec3 lightMapIrradiance = lightMapTexel.rgb * lightMapIntensity;',
    // Unity space has X mirrored; dir.rgb holds the dominant direction (0.5 + 0.5 * d), dir.a how directional the light is
    `vec4 lmDir = texture2D( uLightDir, vLightMapUv );
		vec3 nU = inverseTransformDirection( normal, viewMatrix ) * vec3( -1.0, 1.0, 1.0 );
		vec3 lightMapIrradiance = lightMapTexel.rgb * lightMapIntensity * ( dot( nU, lmDir.xyz - 0.5 ) + 0.5 ) / max( lmDir.w, 1e-4 );`);
  m.onBeforeCompile = function (sh, r) {
    prev.call(this, sh, r);
    // instances move their lightmap UVs into the atlas with their own scale / offset (static batches have them there)
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\n#ifdef USE_INSTANCING\nattribute vec4 instLmST;\n#endif')
      .replace('#include <uv_vertex>', '#include <uv_vertex>\n#ifdef USE_INSTANCING\nvLightMapUv = vLightMapUv * instLmST.xy + instLmST.zw;\n#endif');
    if (mask) Object.assign(sh.uniforms, { uShadowMask: { value: mask }, uShadowFade: SHADOW_FADE });
    if (dir) sh.uniforms.uLightDir = { value: dir };
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', '#include <common>\n' + (mask ? 'uniform sampler2D uShadowMask; uniform vec2 uShadowFade;\n' : '') + (dir ? 'uniform sampler2D uLightDir;\n' : ''))
      .replace('#include <lights_fragment_begin>', begin)
      .replace('#include <lights_fragment_maps>', maps);
  };
  m.customProgramCacheKey = () => prevKey.call(base) + '|lm' + (mask ? 1 : 0) + (dir ? 1 : 0);
  return m;
}


// Emulates the second layer of the game's custom Unity shaders:
//  - LayeredHeightSurface: layer 2 (snow/grass) above a height threshold (world or object space), modulated by a mask
//  - SnowySurface (from the original's compiled shader): every snow texture is sampled with the UVs of _SnowMask;
//      snow = saturate(saturate(mask.r - noise(world.xz * rsize).r * rint) + noise(world.xz * nsize).r * nint)
//      albedo = lerp(albedo, _SnowMainTex.rgb * _SnowAOTex.rgb, snow)
function applyLayer(mat, L, texs, m) {
  if (L.kind === 'snowy') return applySnowy(mat, L, texs);
  if (L.kind === 'leaves') return applyLeaves(mat, L, texs);
  // Custom/LayeredHeightSurface (decompiled): a second layer up or down the height, through a mask
  const tex = (i) => (i >= 0 ? texs[i] : null);
  const map2 = tex(L.map2), mask = tex(L.mask), ao = tex(L.ao), ao2 = tex(L.ao2);
  if (!map2) return;
  const u = {
    uMap2: { value: map2 }, uMask: { value: mask }, uAO: { value: ao }, uAO2: { value: ao2 },
    uST1: { value: new THREE.Vector4(m.rep[0], m.rep[1], m.off[0], m.off[1]) },
    uST2: { value: new THREE.Vector4(L.rep2[0], L.rep2[1], (L.off2 || [0, 0])[0], (L.off2 || [0, 0])[1]) },
    uHD: { value: new THREE.Vector2(L.height || 0, L.dist || 0) },
  };
  mat.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, u);
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec2 vUvL; varying float vWY;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvUvL = uv;\n'
        + '#ifdef USE_INSTANCING\n vWY = (modelMatrix * instanceMatrix * vec4(position,1.)).y;\n#else\n vWY = (modelMatrix * vec4(position,1.)).y;\n#endif');
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec2 vUvL; varying float vWY;\nuniform sampler2D uMap2; uniform sampler2D uMask; uniform sampler2D uAO; uniform sampler2D uAO2; uniform vec4 uST1; uniform vec4 uST2; uniform vec2 uHD;')
      .replace('#include <map_fragment>', `#include <map_fragment>
        {
          vec2 uvA = vUvL * uST1.xy + uST1.zw, uvB = uvA * uST2.xy + uST2.zw;
          float bl = clamp( ${mask ? 'texture2D( uMask, uvA ).r' : '1.0'} * ( vWY - uHD.x ) * uHD.y, 0.0, 1.0 );
          vec3 aoC = mix( ${ao ? 'texture2D( uAO, uvA ).rgb' : 'vec3( 1.0 )'}, ${ao2 ? 'texture2D( uAO2, uvB ).rgb' : 'vec3( 1.0 )'}, bl );
          diffuseColor.rgb = mix( diffuseColor.rgb, texture2D( uMap2, uvB ).rgb, bl ) * aoC;
        }`);
  };
  mat.customProgramCacheKey = () => `height${mask ? 1 : 0}${ao ? 1 : 0}${ao2 ? 1 : 0}`;
}

// The leaf shaders (the only Cull Off materials) write the vertex normal as it is, without VFACE: in the original a leaf
// is lit the same on both sides, where three.js turns the normal of back faces around
function frontNormalBothSides(mat) {
  const prev = mat.onBeforeCompile, prevKey = mat.customProgramCacheKey;
  mat.onBeforeCompile = function (sh, r) {
    prev.call(this, sh, r);
    sh.fragmentShader = sh.fragmentShader.replace('#include <normal_fragment_begin>',
      THREE.ShaderChunk.normal_fragment_begin.replace('normal *= faceDirection;', ''));
  };
  mat.customProgramCacheKey = function () { return prevKey.call(this) + '|nf'; };
}

// Custom/SnowLeaves and Custom/NormalLeaves (decompiled, the same code): the texture tinted towards _Color up the
// height, then by _Color..._Color2 through a world-space noise; _Color3 needs the global _MeltingFactor (left at 0)
function applyLeaves(mat, L, texs) {
  const noise = L.noise >= 0 ? texs[L.noise] : null;
  const u = {
    uNoise: { value: noise }, uC1: { value: new THREE.Vector3(...L.c1) }, uC2: { value: new THREE.Vector3(...L.c2) },
    uLH: { value: new THREE.Vector4(L.height || 0, L.hoff || 0, L.hk || 0, L.intensity || 0) },
  };
  const grad = L.hk && L.height;   // with _HeightOff = 1 (or no height) the gradient is 0
  mat.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, u);
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vWP; varying float vLY;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvLY = position.y;\n'
        + '#ifdef USE_INSTANCING\n vWP = (modelMatrix * instanceMatrix * vec4(position,1.)).xyz;\n#else\n vWP = (modelMatrix * vec4(position,1.)).xyz;\n#endif');
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vWP; varying float vLY;\nuniform sampler2D uNoise; uniform vec3 uC1; uniform vec3 uC2; uniform vec4 uLH;')
      .replace('#include <map_fragment>', `#include <map_fragment>
        {
          vec3 a = diffuseColor.rgb;
          ${grad ? 'a = mix( a, uC1, clamp( ( vLY + uLH.y ) / uLH.x * uLH.z, 0.0, 1.0 ) );' : ''}
          ${noise ? `vec4 n = texture2D( uNoise, vec2( -vWP.x, vWP.z ) * 0.003 );
          float w = max( clamp( pow( max( n.z, 0.0 ), 1.5 ), 0.0, 1.0 ), clamp( n.x, 0.0, 1.0 ) );` : 'float w = 0.0;'}
          diffuseColor.rgb = a * mix( uC1, uC2, w );
        }`)
      .replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\ntotalEmissiveRadiance += diffuseColor.rgb * uLH.w;');
  };
  mat.customProgramCacheKey = () => `leaves${noise ? 1 : 0}${grad ? 1 : 0}`;
}

function applySnowy(mat, L, texs) {
  const tex = (i) => (i >= 0 ? texs[i] : null);
  const map2 = tex(L.map2), mask = tex(L.mask), ao = tex(L.ao), noise = tex(L.noise);
  if (!map2) return;
  const u = {
    uMap2: { value: map2 }, uMask: { value: mask }, uAO: { value: ao }, uNoise: { value: noise },
    uRepM: { value: new THREE.Vector2(...(L.repm || [1, 1])) }, uOffM: { value: new THREE.Vector2(...(L.offm || [0, 0])) },
    uNoiseK: { value: new THREE.Vector4(L.nsize || 0, L.nint || 0, L.rsize || 0, L.rint || 0) },
  };
  const key = `snowy${mask ? 1 : 0}${ao ? 1 : 0}${noise ? 1 : 0}`;
  mat.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, u);
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec2 vUvL; varying vec3 vWP;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvUvL = uv;\n'
        + '#ifdef USE_INSTANCING\n vWP = (modelMatrix * instanceMatrix * vec4(position,1.)).xyz;\n#else\n vWP = (modelMatrix * vec4(position,1.)).xyz;\n#endif');
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec2 vUvL; varying vec3 vWP;\nuniform sampler2D uMap2; uniform sampler2D uMask; uniform sampler2D uAO; uniform sampler2D uNoise; uniform vec2 uRepM; uniform vec2 uOffM; uniform vec4 uNoiseK;')
      .replace('#include <map_fragment>', `#include <map_fragment>
        {
          vec2 uvS = vUvL * uRepM + uOffM;
          vec2 wxz = vec2( -vWP.x, vWP.z );   // Unity's world space (X mirrored)
          float s = ${mask ? 'texture2D( uMask, uvS ).r' : '0.0'};
          ${noise ? 's = clamp( s - texture2D( uNoise, wxz * uNoiseK.z ).r * uNoiseK.w, 0.0, 1.0 ) + texture2D( uNoise, wxz * uNoiseK.x ).r * uNoiseK.y;' : ''}
          s = clamp( s, 0.0, 1.0 );
          vec3 c2 = texture2D( uMap2, uvS ).rgb${ao ? ' * texture2D( uAO, uvS ).rgb' : ''};
          diffuseColor.rgb = mix( diffuseColor.rgb, c2, s );
        }`);
  };
  mat.customProgramCacheKey = () => key;
}

/**
 * @returns {{group:THREE.Group, info:object, collision:{tri:Float32Array, tag:Uint8Array}, gameplay:object}}
 */
export async function loadTrack(base, { renderer, onProgress, quality = 1 } = {}) {
  const info = await (await fetch(`${base}/track.json`)).json();
  onProgress?.(0.1);
  const buf = await fetchBin(`${base}/geo.bin.gz`);
  onProgress?.(0.4);
  const texs = await Promise.all(info.textures.map((t) => loadTexture(`${base}/${t.file}`, renderer, { srgb: !t.linear }).catch(() => null)));
  const lms = await Promise.all((info.lightmaps || []).map(async (l) => {
    if (!l || !l.light) return null;
    const [light, mask, dir] = await Promise.all([
      loadTexture(`${base}/${l.light}`, renderer, { repeat: false }).catch(() => null),
      l.mask ? loadTexture(`${base}/${l.mask}`, renderer, { srgb: false, repeat: false }).catch(() => null) : null,
      l.dir ? loadTexture(`${base}/${l.dir}`, renderer, { srgb: false, repeat: false }).catch(() => null) : null]);
    if (!light) return null;
    light.channel = 1;   // sampled with the lightmap UVs (uv1)
    return { light, mask, dir };
  }));
  onProgress?.(0.8);

  // ---- materials ----
  const texCache = new Map();
  const mats = info.materials.map((m) => {
    let map = m.map >= 0 ? texs[m.map] : null;
    if (map && (m.rep[0] !== 1 || m.rep[1] !== 1 || m.off[0] || m.off[1])) {
      const k = `${m.map}:${m.rep}:${m.off}`;
      if (!texCache.has(k)) { const c = map.clone(); c.needsUpdate = true; c.repeat.set(m.rep[0], m.rep[1]); c.offset.set(m.off[0], m.off[1]); texCache.set(k, c); }
      map = texCache.get(k);
    }
    const mat = new (m.unlit ? THREE.MeshBasicMaterial : THREE.MeshLambertMaterial)({
      map, color: new THREE.Color(m.color[0], m.color[1], m.color[2]).convertSRGBToLinear(),
      side: m.double ? THREE.DoubleSide : THREE.FrontSide,
      // Unity's shadow pass draws front faces, three.js back faces: single-sided cut-out cards facing the sun would cast
      // nothing (closed meshes cast the same either way, and back faces keep their lit sides free of shadow acne)
      shadowSide: m.cutout && !m.double ? THREE.DoubleSide : null,
    });
    if (m.layer) applyLayer(mat, m.layer, texs, m);
    if (m.double) frontNormalBothSides(mat);
    if (m.cutout) { mat.alphaTest = m.cut ?? 0.5; mat.transparent = false; }
    if (m.transparent) { mat.transparent = true; mat.opacity = m.opacity ?? 0.78; mat.depthWrite = false; }
    mat.name = m.name;
    return mat;
  });
  const lmIntensity = (info.lmScale || 1) * LIGHT_K;
  const variants = new Map();
  /** material mi, lightmapped with lightmap li when li >= 0 */
  const matFor = (mi, li) => {
    if (!(li >= 0) || !lms[li] || info.materials[mi].unlit) return mats[mi];
    const k = mi + ':' + li;
    if (!variants.has(k)) variants.set(k, lightmapped(mats[mi], lms[li], lmIntensity));
    return variants.get(k);
  };

  // ---- geometry ----
  const meshes = info.meshes.map((m) => {
    const n = m.n;
    const pos = new Float32Array(buf, m.pos, n * 3);
    const nor4 = new Int8Array(buf, m.nor, n * 4);
    const nor = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) { nor[i * 3] = nor4[i * 4] / 127; nor[i * 3 + 1] = nor4[i * 4 + 1] / 127; nor[i * 3 + 2] = nor4[i * 4 + 2] / 127; }
    const uv = new Float32Array(buf, m.uv, n * 2);
    const uv1 = m.uv1 ? new Uint16Array(buf, m.uv1, n * 2) : null;
    return { rec: m, pos, nor, uv, uv1 };
  });

  const castOf = (si, j) => (info.castsets ? info.castsets[si][j] : 1);
  /** the geometry of mesh mi with material set si: one entry per value of the cast-shadow flag of its groups */
  function geometryFor(mi, si) {
    const m = meshes[mi], matset = info.matsets[si], lmset = info.lmsets?.[si];
    const byCast = [[], []];
    m.rec.groups.forEach((gr, i) => {
      const [off, cnt] = gr;
      const j = Math.min(i, matset.length - 1), mat = matset[j];
      if (!cnt || mat < 0) return;
      const arr = m.rec.big ? new Uint32Array(buf, off, cnt) : new Uint16Array(buf, off, cnt);
      byCast[castOf(si, j) ? 1 : 0].push({ arr, mat: matFor(mat, m.uv1 && lmset ? lmset[j] : -1) });
    });
    const out = [];
    byCast.forEach((parts, cast) => {
      if (!parts.length) return;
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(m.pos, 3));
      g.setAttribute('normal', new THREE.BufferAttribute(m.nor, 3));
      g.setAttribute('uv', new THREE.BufferAttribute(m.uv, 2));
      if (m.uv1) g.setAttribute('uv1', new THREE.BufferAttribute(m.uv1, 2, true));
      const total = parts.reduce((t, p) => t + p.arr.length, 0);
      const idx = m.rec.big || m.rec.n > 65535 ? new Uint32Array(total) : new Uint16Array(total);
      let p = 0;
      const order = [];
      for (const part of parts) {
        idx.set(part.arr, p);
        let slot = order.indexOf(part.mat);
        if (slot < 0) { slot = order.length; order.push(part.mat); }
        g.addGroup(p, part.arr.length, slot);
        p += part.arr.length;
      }
      g.setIndex(new THREE.BufferAttribute(idx, 1));
      g.computeBoundingSphere(); g.computeBoundingBox();
      out.push({ geometry: g, materials: order, cast: !!cast });
    });
    return out;
  }

  // ---- instances ----
  const n = info.inst.n;
  const instMesh = new Uint16Array(buf, info.inst.mesh, n);
  const instSet = new Uint16Array(buf, info.inst.set, n);
  const instMat = new Float32Array(buf, info.inst.mat, n * 16);
  const instLm = info.inst.lmst ? new Float32Array(buf, info.inst.lmst, n * 4) : null;
  const plainLm = (i) => !instLm || (instLm[i * 4] === 1 && instLm[i * 4 + 1] === 1 && instLm[i * 4 + 2] === 0 && instLm[i * 4 + 3] === 0);
  const group = new THREE.Group();
  const buckets = new Map();
  const CELL = 90;
  const tmp = new THREE.Matrix4(), v = new THREE.Vector3();
  for (let i = 0; i < n; i++) {
    tmp.fromArray(instMat, i * 16).transpose();   // exported row-major
    v.setFromMatrixPosition(tmp);
    const mi = instMesh[i], si = instSet[i];
    const identity = tmp.equals(new THREE.Matrix4());
    const cx = identity ? 0 : Math.floor(v.x / CELL), cz = identity ? 0 : Math.floor(v.z / CELL);
    const key = `${mi}:${si}:${cx}:${cz}:${identity ? 'I' : ''}`;
    let b = buckets.get(key);
    if (!b) { b = { mi, si, mats: [], identity }; buckets.set(key, b); }
    b.mats.push(i);
  }
  // Big combined (static-batched) meshes are split into spatial chunks so the GPU can skip what is off screen.
  function chunked(mi, si, CELL = 110) {
    const m = meshes[mi], pos = m.pos, rec = m.rec, matset = info.matsets[si], lmset = info.lmsets?.[si];
    const base = new THREE.BufferGeometry();
    base.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    base.setAttribute('normal', new THREE.BufferAttribute(m.nor, 3));
    base.setAttribute('uv', new THREE.BufferAttribute(m.uv, 2));
    if (m.uv1) base.setAttribute('uv1', new THREE.BufferAttribute(m.uv1, 2, true));
    const slots = []; const slotOf = new Map();
    const cells = new Map();
    rec.groups.forEach((gr, gi) => {
      const [off, cnt] = gr; const j = Math.min(gi, matset.length - 1);
      if (!cnt || matset[j] < 0) return;
      const mat = matFor(matset[j], m.uv1 && lmset ? lmset[j] : -1), cast = castOf(si, j) ? 1 : 0;
      if (!slotOf.has(mat)) { slotOf.set(mat, slots.length); slots.push(mat); }
      const slot = slotOf.get(mat);
      const arr = rec.big ? new Uint32Array(buf, off, cnt) : new Uint16Array(buf, off, cnt);
      for (let t = 0; t < cnt; t += 3) {
        const a = arr[t] * 3, b = arr[t + 1] * 3, c = arr[t + 2] * 3;
        const cx = (pos[a] + pos[b] + pos[c]) / 3, cz = (pos[a + 2] + pos[b + 2] + pos[c + 2]) / 3;
        const key = (Math.floor(cx / CELL) * 4096 + Math.floor(cz / CELL)) * 2 + cast;
        let cell = cells.get(key); if (!cell) { cell = { cast, s: [] }; cells.set(key, cell); }
        (cell.s[slot] || (cell.s[slot] = [])).push(arr[t], arr[t + 1], arr[t + 2]);
      }
    });
    const out = [];
    for (const { cast, s: cell } of cells.values()) {
      let total = 0; for (const x of cell) if (x) total += x.length;
      const idx = new Uint32Array(total); let p = 0;
      const g = new THREE.BufferGeometry();
      g.attributes = base.attributes;
      let x0 = 1e9, y0 = 1e9, z0 = 1e9, x1 = -1e9, y1 = -1e9, z1 = -1e9;
      cell.forEach((x, slot) => {
        if (!x) return;
        g.addGroup(p, x.length, slot);
        for (let i = 0; i < x.length; i++) {
          const v = x[i]; idx[p++] = v;
          const px = pos[v * 3], py = pos[v * 3 + 1], pz = pos[v * 3 + 2];
          if (px < x0) x0 = px; if (px > x1) x1 = px; if (py < y0) y0 = py; if (py > y1) y1 = py; if (pz < z0) z0 = pz; if (pz > z1) z1 = pz;
        }
      });
      g.setIndex(new THREE.BufferAttribute(idx, 1));
      g.boundingBox = new THREE.Box3(new THREE.Vector3(x0, y0, z0), new THREE.Vector3(x1, y1, z1));
      g.boundingSphere = g.boundingBox.getBoundingSphere(new THREE.Sphere());
      out.push({ geometry: g, materials: slots, cast: !!cast });
    }
    return out;
  }

  let drawCalls = 0;
  for (const b of buckets.values()) {
    const rec = meshes[b.mi].rec;
    const triCount = rec.groups.reduce((t, g) => t + g[1], 0) / 3;
    if (b.identity && b.mats.length === 1 && triCount > 4000) {
      for (const c of chunked(b.mi, b.si)) {
        const mesh = new THREE.Mesh(c.geometry, c.materials.length === 1 ? c.materials[0] : c.materials);
        mesh.matrixAutoUpdate = false; mesh.castShadow = c.cast; mesh.receiveShadow = true;
        group.add(mesh); drawCalls++;
      }
      continue;
    }
    for (const { geometry, materials, cast } of geometryFor(b.mi, b.si)) {
      let obj;
      if (b.mats.length === 1 && plainLm(b.mats[0])) {
        obj = new THREE.Mesh(geometry, materials.length === 1 ? materials[0] : materials);
        obj.matrixAutoUpdate = false;
        obj.matrix.fromArray(instMat, b.mats[0] * 16).transpose();
        obj.matrixWorldNeedsUpdate = true;
      } else {
        obj = new THREE.InstancedMesh(geometry, materials.length === 1 ? materials[0] : materials, b.mats.length);
        b.mats.forEach((ii, k) => { tmp.fromArray(instMat, ii * 16).transpose(); obj.setMatrixAt(k, tmp); });
        obj.instanceMatrix.needsUpdate = true;
        const st = new Float32Array(b.mats.length * 4);
        b.mats.forEach((ii, k) => { if (instLm) st.set(instLm.subarray(ii * 4, ii * 4 + 4), k * 4); else st.set([1, 1, 0, 0], k * 4); });
        geometry.setAttribute('instLmST', new THREE.InstancedBufferAttribute(st, 4));
        obj.computeBoundingSphere();
      }
      obj.frustumCulled = true; obj.castShadow = cast; obj.receiveShadow = true;
      group.add(obj); drawCalls++;
    }
  }
  onProgress?.(0.95);

  const cn = info.collision.n;
  const collision = { n: cn, tri: new Float32Array(buf, info.collision.tri, cn * 9), tag: new Uint8Array(buf, info.collision.tag, cn) };
  onProgress?.(1);
  return { group, info, collision, gameplay: info.gameplay, drawCalls };
}
