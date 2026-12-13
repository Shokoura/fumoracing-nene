#!/usr/bin/env python3
"""Export every character model (fumo), skin and vehicle the game's data assets reference.

usage: export_fumos.py <out dir>

The models are read from the prefabs the ScriptableObjects point to (CharacterData._charModel,
SkinData._characterPrefab, VehicleData._vehicleModel). Skinned vehicles are baked in their rest pose and
split into parts (wheels, steering) by their dominant bone, so the web port can spin and steer them.

Output (three.js coordinates: X mirrored from Unity, like export_track.py):
  index.json        {textures: [...], models: {name: {bin, meshes, mats, nodes, parts, bb}}}
  <name>.bin.gz     geometry of one model (loaded on demand)
  tex/N.webp        textures
"""
import sys, os, re, json, gzip
import numpy as np
from PIL import Image
from usc import *
from UnityPy.helpers.MeshHelper import MeshHandler

out_dir = sys.argv[1]
os.makedirs(os.path.join(out_dir, 'tex'), exist_ok=True)
S = np.diag([-1.0, 1, 1])
VERT_BUDGET = 8000           # vehicles: the most detailed LOD at or under this many vertices
TEX_MAX = {'fumo': 1024, 'kart': 1024, 'other': 1024}


def mat4(d):
    return np.array([[d['e%d%d' % (r, c)] for c in range(4)] for r in range(4)], dtype=np.float64)


def quat_mat(q):
    x, y, z, w = q['x'], q['y'], q['z'], q['w']
    n = x * x + y * y + z * z + w * w
    s = 2.0 / n if n > 1e-12 else 0
    return np.array([[1 - s * (y * y + z * z), s * (x * y - z * w), s * (x * z + y * w)],
                     [s * (x * y + z * w), 1 - s * (x * x + z * z), s * (y * z - x * w)],
                     [s * (x * z - y * w), s * (y * z + x * w), 1 - s * (x * x + y * y)]])


def trs(t):
    m = np.eye(4); p = t['m_LocalPosition']; s = t['m_LocalScale']
    m[:3, :3] = quat_mat(t['m_LocalRotation']) * np.array([s['x'], s['y'], s['z']])[None, :]
    m[:3, 3] = [p['x'], p['y'], p['z']]
    return m


class Out:
    def __init__(self):
        self.texs = []; self.tex_key = {}; self.models = {}

    def texture(self, r, maxsz, keep_alpha=True):
        key = (r.assets_file.name, r.path_id, maxsz)
        if key in self.tex_key:
            return self.tex_key[key]
        t = r.read(); img = t.image
        w, h = img.size
        if max(w, h) > maxsz:
            k = maxsz / max(w, h); img = img.resize((max(1, round(w * k)), max(1, round(h * k))), Image.LANCZOS)
        has_a = keep_alpha and img.mode in ('RGBA', 'LA') and np.array(img.getchannel('A')).min() < 250
        img = img.convert('RGBA' if has_a else 'RGB')
        idx = len(self.texs); fn = f'tex/{idx}.webp'
        small = img.size[0] * img.size[1] <= 128 * 128
        img.save(os.path.join(out_dir, fn), 'WEBP', lossless=small, quality=86, method=6)
        self.texs.append({'file': fn, 'name': t.m_Name, 'alpha': bool(has_a), 'w': img.size[0], 'h': img.size[1]})
        self.tex_key[key] = idx
        return idx


O = Out()


def shader_name(r, bf, md):
    sr = resolve(r.assets_file, bf, md['m_Shader']['m_FileID'], md['m_Shader']['m_PathID'])
    if sr is None:
        return ''
    s = sr.read()
    try:
        return s.m_ParsedForm.m_Name or ''
    except Exception:
        return getattr(s, 'm_Name', '') or ''


def props(sp, k):
    v = sp[k]
    return dict(v) if isinstance(v, list) else v


def material(r, bf, kind):
    md = r.read_typetree(); sp = md['m_SavedProperties']
    texenvs, cols, fl = props(sp, 'm_TexEnvs'), props(sp, 'm_Colors'), props(sp, 'm_Floats')
    sh = shader_name(r, bf, md)
    kw = md.get('m_ValidKeywords') or md.get('m_ShaderKeywords') or []
    if isinstance(kw, str):
        kw = kw.split()

    def tex(name, maxsz, alpha=True):
        te = texenvs.get(name)
        if not te or not te['m_Texture']['m_PathID']:
            return None
        tr = resolve(r.assets_file, bf, te['m_Texture']['m_FileID'], te['m_Texture']['m_PathID'])
        if tr is None:
            return None
        return O.texture(tr, maxsz, alpha)

    def col(name, dflt=(1, 1, 1, 1)):
        c = cols.get(name)
        return [round(c[k], 4) for k in 'rgba'] if c else list(dflt)

    m = {'name': md['m_Name'], 'shader': sh}
    if sh == 'Custom/KartShader':
        m.update(kind='kart', map=tex('_MainTex', 1024), metal=tex('_MetallicTex', 256), ao=tex('_AOMap', 1024, False),
                 emissive=tex('_EmissiveTex', 512, False), key1=col('_KeyColor'), key2=col('_KeyColor2'),
                 color=col('_Color'), color2=col('_Color2'), heat=col('_WheelHeatColor'),
                 gloss=round(fl.get('_Glossiness', 0.5), 3), metallic=round(fl.get('_Metallic', 0), 3))
    else:
        spec = 'Specular' in sh
        m.update(kind='std', map=tex('_MainTex', TEX_MAX[kind]), color=col('_Color'),
                 gloss=round(fl.get('_Glossiness', 0.5), 3), metallic=0 if spec else round(fl.get('_Metallic', 0), 3),
                 cutout=('_ALPHATEST_ON' in kw) or fl.get('_Mode', 0) == 1, cut=round(fl.get('_Cutoff', 0.5), 3))
        if spec:
            m['spec'] = col('_SpecColor', (0.2, 0.2, 0.2, 1))[:3]
        if '_EMISSION' in kw:
            m['emissive'] = tex('_EmissionMap', 512, False); m['emissiveColor'] = col('_EmissionColor', (0, 0, 0, 1))
    return m


PART_RE = [(r'^(Wheel|Torque)(LF|RF|LB|RB)$', lambda mm: 'w' + mm.group(2)),
           (r'^(front)(Wheel|WheelTorque)$', lambda mm: 'wF'), (r'^(back)(Wheel|WheelTorque)$', lambda mm: 'wB'),
           (r'^SteeringWheel$', lambda mm: 'steer'), (r'^frontSteer$', lambda mm: 'fork')]


def part_of(bone):
    for rx, f in PART_RE:
        mm = re.match(rx, bone or '')
        if mm:
            return f(mm)
    return None


def export_prefab(name, g, bf, kind, lod=None):
    sf = g.assets_file
    gd = g.read_typetree()
    tfs = {}  # transform pid -> (typetree, go typetree)

    def comp(gdd, typ):
        for c in gdd['m_Component']:
            co = sf.objects.get(c['component']['m_PathID'])
            if co is not None and co.type.name == typ:
                return co
        return None
    root_tf = comp(gd, 'Transform')
    world = {}  # transform pid -> matrix relative to the prefab root
    names = {}

    def walk(tp, parent_m, active):
        t = sf.objects[tp].read_typetree(); gg = sf.objects[t['m_GameObject']['m_PathID']].read_typetree()
        m = np.eye(4) if parent_m is None else parent_m @ trs(t)
        act = active and gg['m_IsActive']
        world[tp] = m; names[tp] = gg['m_Name']; tfs[tp] = (t, gg, act)
        for ch in t['m_Children']:
            walk(ch['m_PathID'], m, act)
    walk(root_tf.path_id, None, True)

    # LOD groups: keep one level per group
    skip = set(); lod_levels = []
    for tp, (t, gg, act) in tfs.items():
        lg = comp(gg, 'LODGroup')
        if lg is None:
            continue
        lods = lg.read_typetree()['m_LODs']
        levels = []
        for L in lods:
            rs = [x['renderer']['m_PathID'] for x in L['renderers'] if x['renderer']['m_PathID']]
            nv = 0
            for rp in rs:
                ro = sf.objects.get(rp)
                if ro is None:
                    continue
                rd = ro.read_typetree()
                if ro.type.name == 'SkinnedMeshRenderer':
                    mo = resolve(sf, bf, rd['m_Mesh']['m_FileID'], rd['m_Mesh']['m_PathID'])
                else:
                    gq = sf.objects[rd['m_GameObject']['m_PathID']].read_typetree(); mf = comp(gq, 'MeshFilter')
                    mo = resolve(sf, bf, mf.read_typetree()['m_Mesh']['m_FileID'], mf.read_typetree()['m_Mesh']['m_PathID']) if mf else None
                if mo is not None:
                    nv += mo.read().m_VertexData.m_VertexCount
            levels.append((rs, nv))
        lod_levels = levels
        if lod == 'hi':
            pick = 0
        elif lod == 'lo':
            pick = len(levels) - 1
        else:
            pick = next((i for i, (rs, nv) in enumerate(levels) if 0 < nv <= VERT_BUDGET), len(levels) - 1)
        for i, (rs, nv) in enumerate(levels):
            if i != pick:
                skip.update(rs)

    mats = []; mat_key = {}; meshes = []; parts = {}
    blob = bytearray()

    def put(arr):
        while len(blob) % 4:
            blob.append(0)
        off = len(blob); blob.extend(arr.tobytes()); return off

    allv = []
    for tp, (t, gg, act) in tfs.items():
        if not act:
            continue
        for rtype in ('MeshRenderer', 'SkinnedMeshRenderer'):
            ro = comp(gg, rtype)
            if ro is None or ro.path_id in skip:
                continue
            rd = ro.read_typetree()
            if not rd.get('m_Enabled', 1):
                continue
            if rtype == 'SkinnedMeshRenderer':
                mo = resolve(sf, bf, rd['m_Mesh']['m_FileID'], rd['m_Mesh']['m_PathID'])
            else:
                mf = comp(gg, 'MeshFilter')
                mo = resolve(sf, bf, mf.read_typetree()['m_Mesh']['m_FileID'], mf.read_typetree()['m_Mesh']['m_PathID']) if mf else None
            if mo is None:
                continue
            mesh = mo.read(); h = MeshHandler(mesh); h.process(); nv = h.m_VertexCount
            v = np.array(h.m_Vertices, dtype=np.float64).reshape(nv, -1)[:, :3]
            n = np.array(h.m_Normals, dtype=np.float64).reshape(nv, -1)[:, :3] if h.m_Normals is not None and len(h.m_Normals) else np.tile([0, 1, 0], (nv, 1))
            uv = np.array(h.m_UV0, dtype=np.float64).reshape(nv, -1)[:, :2] if h.m_UV0 is not None and len(h.m_UV0) else np.zeros((nv, 2))
            uv2 = np.array(h.m_UV1, dtype=np.float64).reshape(nv, -1)[:, :2] if h.m_UV1 is not None and len(h.m_UV1) else None
            part = None
            if rtype == 'SkinnedMeshRenderer' and h.m_BoneWeights is not None and len(h.m_BoneWeights):
                bones = []
                for b in rd['m_Bones']:
                    bt = resolve(sf, bf, b['m_FileID'], b['m_PathID'])
                    bones.append(bt.path_id if bt is not None else None)
                bp = [mat4(x) for x in mo.read_typetree()['m_BindPose']]
                skin = [world[b] @ bp[i] if b in world else np.eye(4) for i, b in enumerate(bones)]
                W = np.array(h.m_BoneWeights, dtype=np.float64).reshape(nv, -1)
                I = np.array(h.m_BoneIndices, dtype=np.int64).reshape(nv, -1)
                pv = np.zeros((nv, 3)); pn = np.zeros((nv, 3))
                vh = np.c_[v, np.ones(nv)]
                for j in range(W.shape[1]):
                    for bi in np.unique(I[:, j]):
                        sel = (I[:, j] == bi) & (W[:, j] > 0)
                        if not sel.any():
                            continue
                        M = skin[bi]
                        pv[sel] += W[sel, j, None] * (vh[sel] @ M.T)[:, :3]
                        pn[sel] += W[sel, j, None] * (n[sel] @ M[:3, :3].T)
                v, n = pv, pn
                dom = I[np.arange(nv), W.argmax(1)]
                pnames = [part_of(names.get(b)) for b in bones]
                part = np.array([pnames[d] or '' for d in dom])
                for bi, b in enumerate(bones):
                    pn_ = pnames[bi]
                    if pn_ and pn_ not in parts and b in world:
                        # pivot: where the bone is, in root space
                        parts[pn_] = (S @ world[b][:3, 3]).round(4).tolist()
            else:
                M = world[tp]
                v = (np.c_[v, np.ones(nv)] @ M.T)[:, :3]; n = n @ M[:3, :3].T
            nl = np.linalg.norm(n, axis=1, keepdims=True); nl[nl == 0] = 1; n = n / nl
            v = v @ S; n = n @ S
            allv.append(v)
            # materials per submesh
            mids = []
            for mp in rd['m_Materials']:
                mr = resolve(sf, bf, mp['m_FileID'], mp['m_PathID'])
                if mr is None:
                    mids.append(-1); continue
                k = (mr.assets_file.name, mr.path_id)
                if k not in mat_key:
                    mat_key[k] = len(mats); mats.append(material(mr, bf, kind))
                mids.append(mat_key[k])
            tris = [np.array(tt, dtype=np.uint32).reshape(-1, 3)[:, ::-1].reshape(-1) for tt in h.get_triangles()]
            big = nv > 65535
            rec = {'name': mesh.m_Name, 'n': nv, 'big': big}
            rec['pos'] = put(v.astype(np.float32))
            q = np.zeros((nv, 4), np.int8); q[:, :3] = np.clip(np.round(n * 127), -127, 127)
            rec['nor'] = put(q)
            rec['uv'] = put(uv.astype(np.float32))
            if uv2 is not None and any(m_.get('kind') == 'kart' for m_ in (mats[i] for i in mids if i >= 0)):
                rec['uv2'] = put(uv2.astype(np.float32))
            if part is not None and (part != '').any():
                names_ = sorted(set(part) - {''})
                rec['partNames'] = names_
                rec['part'] = put(np.array([names_.index(p) + 1 if p else 0 for p in part], np.uint8))
            rec['groups'] = []
            for gi, tt in enumerate(tris):
                mid = mids[min(gi, len(mids) - 1)] if mids else -1
                if len(tt) == 0 or mid < 0:
                    continue
                rec['groups'].append([put(tt.astype(np.uint32 if big else np.uint16)), int(len(tt)), mid])
            meshes.append(rec)
    if not meshes:
        print('  no meshes', name); return None
    av = np.concatenate(allv)
    fn = f'{name}.bin.gz'
    with gzip.open(os.path.join(out_dir, fn), 'wb', 9) as f:
        f.write(bytes(blob))
    O.models[name] = {'bin': fn, 'kind': kind, 'lods': len(lod_levels), 'meshes': meshes, 'mats': mats, 'parts': parts,
                      'bb': [round(float(x), 3) for x in (*av.min(0), *av.max(0))]}
    print(f'  {name}: {sum(m["n"] for m in meshes)} verts, {len(blob) // 1024} KB, mats {[m["name"] for m in mats]}, parts {list(parts)}')
    return name


load_all()
assets = {}  # (dir, asset name) -> (object, bf)
for bn, (env, bf) in BUNDLES.items():
    for p, ptr_ in env.container.items():
        m = re.match(r'Assets/Resources_moved/(Characters|Skins|Vehicles)/([^/]+)\.asset$', p)
        if m:
            assets[(m.group(1), m.group(2))] = (ptr_.deref(), bf)

index = {'characters': {}, 'skins': {}, 'vehicles': {}}
done = {}


def model_of(o, bf, field, kind):
    cls, md = script_name(o.assets_file, bf, o)
    p = md.get(field)
    if not p or not p['m_PathID']:
        return None
    g = resolve(o.assets_file, bf, p['m_FileID'], p['m_PathID'])
    if g is None:
        return None
    k = (g.assets_file.name, g.path_id)
    if k not in done:
        nm = re.sub(r'[^A-Za-z0-9_]+', '_', g.read().m_Name).strip('_')
        while nm in O.models:
            nm += '_'
        print(kind, nm)
        if kind == 'fumo':
            done[k] = export_prefab(nm, g, bf, kind, 'hi')
            if O.models[nm]['lods'] > 1:  # light version for the other racers
                export_prefab(nm + '.lo', g, bf, kind, 'lo')
        else:
            done[k] = export_prefab(nm, g, bf, kind)
    return done[k]


for (d, name), (o, bf) in sorted(assets.items()):
    if d == 'Characters':
        index['characters'][name] = model_of(o, bf, '_charModel', 'fumo')
    elif d == 'Skins':
        index['skins'][name] = model_of(o, bf, '_characterPrefab', 'fumo')

used_vehicles = set()
for (d, name), (o, bf) in assets.items():
    if d == 'Characters':
        cls, md = script_name(o.assets_file, bf, o)
        for vp in md['_vehicles']:
            vo = resolve(o.assets_file, bf, vp['m_FileID'], vp['m_PathID'])
            if vo is not None:
                used_vehicles.add(vo.read_typetree()['m_Name'])
for name in sorted(used_vehicles):
    o, bf = assets[('Vehicles', name)]
    index['vehicles'][name] = model_of(o, bf, '_vehicleModel', 'kart')

json.dump({'textures': O.texs, 'models': O.models, **index}, open(os.path.join(out_dir, 'index.json'), 'w'), separators=(',', ':'))
tot = sum(os.path.getsize(os.path.join(out_dir, f)) for f in os.listdir(out_dir) if os.path.isfile(os.path.join(out_dir, f)))
tt = sum(os.path.getsize(os.path.join(out_dir, 'tex', f)) for f in os.listdir(os.path.join(out_dir, 'tex')))
print('models', len(O.models), 'textures', len(O.texs), 'geometry KB', tot // 1024, 'textures KB', tt // 1024)
