// Loads a track exported by tools/export_track.py: track.json + geo.bin(.gz) + textures.
import * as THREE from '../assets/vendor/three.module.min.js';

async function fetchBin(url) {
  let res = await fetch(url);
  if (!res.ok) throw new Error(`${url}: ${res.status}`);
  if (url.endsWith('.gz') && typeof DecompressionStream !== 'undefined') {
    const ds = res.body.pipeThrough(new DecompressionStream('gzip'));
    return await new Response(ds).arrayBuffer();
  }
  return await res.arrayBuffer();
}

function loadTexture(url, renderer) {
  return new Promise((resolve, reject) => {
    new THREE.TextureLoader().load(url, (t) => {
      t.colorSpace = THREE.SRGBColorSpace;
      t.wrapS = t.wrapT = THREE.RepeatWrapping;
      t.anisotropy = Math.min(4, renderer?.capabilities.getMaxAnisotropy() || 1);
      resolve(t);
    }, undefined, reject);
  });
}


// Emulates the second layer of the game's custom Unity shaders:
//  - LayeredHeightSurface: layer 2 (snow/grass) above a height threshold (world or object space), modulated by a mask
//  - SnowySurface: layer 2 where the UV-space mask is white
function applyLayer(mat, L, texs) {
  const map2 = L.map2 >= 0 ? texs[L.map2] : null;
  if (!map2) return;
  const mask = L.mask >= 0 ? texs[L.mask] : null;
  const u = {
    uMap2: { value: map2 }, uMask: { value: mask }, uRep2: { value: new THREE.Vector2(...L.rep2) },
    uRepM: { value: new THREE.Vector2(...(L.repm || [1, 1])) }, uOffM: { value: new THREE.Vector2(...(L.offm || [0, 0])) },
    uH: { value: L.height || 0 }, uD: { value: (L.dist < 0 ? -1 : 1) * Math.max(Math.abs(L.dist || 0.5), 0.05) },
  };
  mat.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, u);
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec2 vUvL; varying vec3 vWP; varying vec3 vLP;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvUvL = uv; vLP = position;\n'
        + '#ifdef USE_INSTANCING\n vWP = (modelMatrix * instanceMatrix * vec4(position,1.)).xyz;\n#else\n vWP = (modelMatrix * vec4(position,1.)).xyz;\n#endif');
    const kind = L.kind === 'height'
      ? `float h = ${L.local ? 'vLP.y' : 'vWP.y'};
         float w = (h - uH) / uD + ${mask ? '(mk - 0.5) * 1.5' : '0.0'};
         w = smoothstep(0.0, 1.0, w);`
      : `float w = ${mask ? 'smoothstep(0.35, 0.65, mk)' : '0.0'};`;
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec2 vUvL; varying vec3 vWP; varying vec3 vLP;\nuniform sampler2D uMap2; uniform sampler2D uMask; uniform vec2 uRep2; uniform vec2 uRepM; uniform vec2 uOffM; uniform float uH; uniform float uD;')
      .replace('#include <map_fragment>', `#include <map_fragment>
        {
          ${mask ? 'float mk = texture2D(uMask, vUvL * uRepM + uOffM).r;' : ''}
          ${kind}
          vec3 c2 = texture2D(uMap2, vUvL * uRep2).rgb;
          diffuseColor.rgb = mix(diffuseColor.rgb, c2, w);
        }`);
  };
  mat.customProgramCacheKey = () => `layer${L.kind}${L.local}${mask ? 1 : 0}`;
}

/**
 * @returns {{group:THREE.Group, info:object, collision:{tri:Float32Array, tag:Uint8Array}, gameplay:object}}
 */
export async function loadTrack(base, { renderer, onProgress, quality = 1 } = {}) {
  const info = await (await fetch(`${base}/track.json`)).json();
  onProgress?.(0.1);
  const buf = await fetchBin(`${base}/geo.bin.gz`);
  onProgress?.(0.4);
  const texs = await Promise.all(info.textures.map((t) => loadTexture(`${base}/${t.file}`, renderer).catch(() => null)));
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
    const mat = new THREE.MeshLambertMaterial({
      map, color: new THREE.Color(m.color[0], m.color[1], m.color[2]).convertSRGBToLinear(),
      side: m.double ? THREE.DoubleSide : THREE.FrontSide,
    });
    if (m.layer) applyLayer(mat, m.layer, texs);
    if (m.cutout) { mat.alphaTest = 0.5; mat.transparent = false; }
    if (m.transparent) { mat.transparent = true; mat.opacity = m.opacity ?? 0.78; mat.depthWrite = false; }
    mat.name = m.name;
    return mat;
  });

  // ---- geometry ----
  const meshes = info.meshes.map((m) => {
    const n = m.n;
    const pos = new Float32Array(buf, m.pos, n * 3);
    const nor4 = new Int8Array(buf, m.nor, n * 4);
    const nor = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) { nor[i * 3] = nor4[i * 4] / 127; nor[i * 3 + 1] = nor4[i * 4 + 1] / 127; nor[i * 3 + 2] = nor4[i * 4 + 2] / 127; }
    const uv = new Float32Array(buf, m.uv, n * 2);
    return { rec: m, pos, nor, uv };
  });

  function geometryFor(mi, matset) {
    const m = meshes[mi];
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(m.pos, 3));
    g.setAttribute('normal', new THREE.BufferAttribute(m.nor, 3));
    g.setAttribute('uv', new THREE.BufferAttribute(m.uv, 2));
    const parts = [];
    const used = [];
    let total = 0;
    m.rec.groups.forEach((gr, i) => {
      const [off, cnt] = gr;
      const mat = matset[Math.min(i, matset.length - 1)];
      if (!cnt || mat < 0) return;
      const arr = m.rec.big ? new Uint32Array(buf, off, cnt) : new Uint16Array(buf, off, cnt);
      parts.push({ arr, mat });
      total += cnt;
    });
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
    return { geometry: g, materials: order.map((i) => mats[i]) };
  }

  // ---- instances ----
  const n = info.inst.n;
  const instMesh = new Uint16Array(buf, info.inst.mesh, n);
  const instSet = new Uint16Array(buf, info.inst.set, n);
  const instMat = new Float32Array(buf, info.inst.mat, n * 16);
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
  function chunked(mi, matset, CELL = 110) {
    const m = meshes[mi], pos = m.pos, rec = m.rec;
    const base = new THREE.BufferGeometry();
    base.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    base.setAttribute('normal', new THREE.BufferAttribute(m.nor, 3));
    base.setAttribute('uv', new THREE.BufferAttribute(m.uv, 2));
    const slots = []; const slotOf = new Map();
    const cells = new Map();
    rec.groups.forEach((gr, gi) => {
      const [off, cnt] = gr; const mat = matset[Math.min(gi, matset.length - 1)];
      if (!cnt || mat < 0) return;
      if (!slotOf.has(mat)) { slotOf.set(mat, slots.length); slots.push(mat); }
      const slot = slotOf.get(mat);
      const arr = rec.big ? new Uint32Array(buf, off, cnt) : new Uint16Array(buf, off, cnt);
      for (let t = 0; t < cnt; t += 3) {
        const a = arr[t] * 3, b = arr[t + 1] * 3, c = arr[t + 2] * 3;
        const cx = (pos[a] + pos[b] + pos[c]) / 3, cz = (pos[a + 2] + pos[b + 2] + pos[c + 2]) / 3;
        const key = Math.floor(cx / CELL) * 4096 + Math.floor(cz / CELL);
        let cell = cells.get(key); if (!cell) { cell = []; cells.set(key, cell); }
        (cell[slot] || (cell[slot] = [])).push(arr[t], arr[t + 1], arr[t + 2]);
      }
    });
    const mats_ = slots.map((i) => mats[i]);
    const out = [];
    for (const cell of cells.values()) {
      let total = 0; for (const s of cell) if (s) total += s.length;
      const idx = new Uint32Array(total); let p = 0;
      const g = new THREE.BufferGeometry();
      g.attributes = base.attributes;
      let x0 = 1e9, y0 = 1e9, z0 = 1e9, x1 = -1e9, y1 = -1e9, z1 = -1e9;
      cell.forEach((s, slot) => {
        if (!s) return;
        g.addGroup(p, s.length, slot);
        for (let i = 0; i < s.length; i++) {
          const v = s[i]; idx[p++] = v;
          const x = pos[v * 3], y = pos[v * 3 + 1], z = pos[v * 3 + 2];
          if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; if (z < z0) z0 = z; if (z > z1) z1 = z;
        }
      });
      g.setIndex(new THREE.BufferAttribute(idx, 1));
      g.boundingBox = new THREE.Box3(new THREE.Vector3(x0, y0, z0), new THREE.Vector3(x1, y1, z1));
      g.boundingSphere = g.boundingBox.getBoundingSphere(new THREE.Sphere());
      out.push({ geometry: g, materials: mats_ });
    }
    return out;
  }

  let drawCalls = 0;
  for (const b of buckets.values()) {
    const rec = meshes[b.mi].rec;
    const triCount = rec.groups.reduce((s, g) => s + g[1], 0) / 3;
    if (b.identity && b.mats.length === 1 && triCount > 4000) {
      for (const c of chunked(b.mi, info.matsets[b.si])) {
        const mesh = new THREE.Mesh(c.geometry, c.materials.length === 1 ? c.materials[0] : c.materials);
        mesh.matrixAutoUpdate = false; group.add(mesh); drawCalls++;
      }
      continue;
    }
    const { geometry, materials } = geometryFor(b.mi, info.matsets[b.si]);
    if (!materials.length) continue;
    let obj;
    if (b.mats.length === 1) {
      obj = new THREE.Mesh(geometry, materials.length === 1 ? materials[0] : materials);
      obj.matrixAutoUpdate = false;
      obj.matrix.fromArray(instMat, b.mats[0] * 16).transpose();
      obj.matrixWorldNeedsUpdate = true;
    } else {
      obj = new THREE.InstancedMesh(geometry, materials.length === 1 ? materials[0] : materials, b.mats.length);
      b.mats.forEach((ii, k) => { tmp.fromArray(instMat, ii * 16).transpose(); obj.setMatrixAt(k, tmp); });
      obj.instanceMatrix.needsUpdate = true;
      obj.computeBoundingSphere();
    }
    obj.frustumCulled = true;
    group.add(obj); drawCalls++;
  }
  onProgress?.(0.95);

  const cn = info.collision.n;
  const collision = { n: cn, tri: new Float32Array(buf, info.collision.tri, cn * 9), tag: new Uint8Array(buf, info.collision.tag, cn) };
  onProgress?.(1);
  return { group, info, collision, gameplay: info.gameplay, drawCalls };
}
