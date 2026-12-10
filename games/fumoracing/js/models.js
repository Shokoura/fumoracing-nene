// Loads the character/kart model pack exported by tools/export_models.py.
import * as THREE from '../assets/vendor/three.module.min.js';

async function fetchBin(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url}: ${res.status}`);
  if (typeof DecompressionStream !== 'undefined') return await new Response(res.body.pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
  throw new Error('DecompressionStream not supported');
}
function loadTex(url, nearest, renderer) {
  return new Promise((res, rej) => new THREE.TextureLoader().load(url, (t) => {
    t.colorSpace = THREE.SRGBColorSpace;
    if (nearest) { t.magFilter = THREE.NearestFilter; t.minFilter = THREE.NearestFilter; t.generateMipmaps = false; }
    else t.anisotropy = Math.min(4, renderer?.capabilities.getMaxAnisotropy() || 1);
    res(t);
  }, undefined, rej));
}

export async function loadModels(base, { renderer } = {}) {
  const info = await (await fetch(`${base}/models.json`)).json();
  const buf = await fetchBin(`${base}/models.bin.gz`);
  const texs = await Promise.all(info.textures.map((t) => loadTex(`${base}/${t.file}`, t.nearest, renderer)));
  const geoms = info.meshes.map((m) => {
    const n = m.n, g = new THREE.BufferGeometry();
    const pos = new Float32Array(buf, m.pos, n * 3), nor4 = new Int8Array(buf, m.nor, n * 4), nor = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) { nor[i * 3] = nor4[i * 4] / 127; nor[i * 3 + 1] = nor4[i * 4 + 1] / 127; nor[i * 3 + 2] = nor4[i * 4 + 2] / 127; }
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
    g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(buf, m.uv, n * 2), 2));
    let total = 0; m.groups.forEach(([, c]) => { total += c; });
    const idx = n > 65535 ? new Uint32Array(total) : new Uint16Array(total); let p = 0;
    m.groups.forEach(([off, c]) => { if (!c) return; idx.set(n > 65535 ? new Uint32Array(buf, off, c) : new Uint16Array(buf, off, c), p); p += c; });
    g.setIndex(new THREE.BufferAttribute(idx, 1)); g.computeBoundingSphere(); g.computeBoundingBox();
    return g;
  });
  const chars = new Map();
  for (const c of info.chars) {
    chars.set(c.id, {
      id: c.id, name: c.name,
      fumoGeo: geoms[c.mesh], fumoMat: new THREE.MeshLambertMaterial({ map: texs[c.map] }),
      kartMat: new THREE.MeshLambertMaterial({ map: texs[c.kartMap] }),
    });
  }
  const kartGeo = geoms[info.kartMesh];
  /** Builds an Object3D: kart with the plush sitting in it (faces +Z). */
  function build(id) {
    const c = chars.get(id);
    const g = new THREE.Group();
    const kart = new THREE.Mesh(kartGeo, c.kartMat); g.add(kart);
    const fumo = new THREE.Mesh(c.fumoGeo, c.fumoMat); fumo.name = 'fumo';
    fumo.position.set(0, 0.33, -0.28); fumo.scale.setScalar(0.9);
    g.add(fumo);
    return g;
  }
  return { chars, build, list: [...chars.values()] };
}
