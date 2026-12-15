#!/usr/bin/env python3
"""Export one race scene from the Unity bundles to the compact web format.

usage: export_track.py <scene CAB id> <out dir> [--tex-max 512] [--lod 1]

Output (three.js right-handed coordinates, X mirrored from Unity):
  track.json   materials, mesh table, gameplay data
  geo.bin      geometry + instance matrices + collision triangles
  tex/N.webp   textures
  lm/N_light.webp, lm/N_dir.webp, lm/N_mask.webp   baked lightmaps of the scene (see lightmaps())
  the baked light probes (positions, SH, tetrahedra) and the probe lighting of every probe-lit renderer (see probes())
"""
import sys, os, json, struct, math, argparse, collections, hashlib
import numpy as np
from PIL import Image
from sg import *
from UnityPy.helpers.MeshHelper import MeshHandler

S = np.diag([-1.0, 1, 1, 1])  # unity -> three (mirror X)

BUILTIN = {10202: 'cube', 10206: 'cylinder', 10207: 'sphere', 10208: 'capsule', 10209: 'plane', 10210: 'quad'}
SKIP_MATS = {'ai', 'minimaprenderfinish'}   # the AI path and the minimap outline: never drawn by the race camera
RACE_CAMERA_MASK = 0x6737   # culling mask of the race camera ('Main Camera' of every circuit)
LM_K = 8.0             # web lightmaps hold sRGB(value / LM_K) (decoded values reach ~9.5, 99.99% are under 8)
RGBM_MAX = 34.493242   # Unity's RGBM lightmaps in linear colour space: value = 5^2.2 * a^2.2 * rgb (rgb sampled as sRGB)
CUTOUT_HINT = ('leav', 'billboard', 'fence', 'forestbg', 'bg', 'grass', 'flower', 'leaf', 'tree', 'bush')


def unity_linear(v):
    """Mathf.GammaToLinearSpace: material colours are stored in gamma space (HDR ones above 1 use pow 2.2)"""
    if v <= 0.04045: return v / 12.92
    if v < 1.0: return ((v + 0.055) / 1.055) ** 2.4
    return v ** 2.2


def material_linear(c):
    """A material colour as the original's shaders receive it: an sRGB colour is linearised, but an HDR one (a
    component above 1) arrives as stored. Measured: the menu canopy (Custom/SnowLeaves, _Color2 = (1.14, 2.25, 0.50))
    matches the original's screenshots only with _Color2 as stored, while its _Color (all below 1) is linearised."""
    v = [c[k] for k in 'rgb']
    return [round(x, 4) for x in v] if max(v) > 1.0 else [round(unity_linear(x), 4) for x in v]


def capsule_world(M, d):
    """A CapsuleCollider in three.js coordinates: [x0, y0, z0, x1, y1, z1, radius], the end points of its core segment.
    Like PhysX, the radius scales with the larger of the two other axes' scales and the height with its own axis's."""
    axis = int(d['m_Direction'])
    cols = [M[:3, i] for i in range(3)]
    sc_ = [float(np.linalg.norm(c)) for c in cols]
    r = float(d['m_Radius']) * max(sc_[i] for i in range(3) if i != axis)
    half = max(0.0, float(d['m_Height']) * sc_[axis] / 2 - r)
    c = d['m_Center']
    ctr = (M @ np.array([c['x'], c['y'], c['z'], 1.0]))[:3]
    a = cols[axis] / max(sc_[axis], 1e-9)
    p0, p1 = ctr - a * half, ctr + a * half
    p0[0] *= -1; p1[0] *= -1
    return [round(float(v), 3) for v in (*p0, *p1)] + [round(r, 3)]


def builtin_mesh(kind):
    """vertices (n,3), normals, uv, tris -> in unity space"""
    if kind == 'cube':
        v = []; n = []; uv = []; t = []
        faces = [((1, 0, 0), (0, 1, 0), (0, 0, 1)), ((-1, 0, 0), (0, 1, 0), (0, 0, -1)),
                 ((0, 1, 0), (0, 0, 1), (1, 0, 0)), ((0, -1, 0), (0, 0, 1), (-1, 0, 0)),
                 ((0, 0, 1), (0, 1, 0), (-1, 0, 0)), ((0, 0, -1), (0, 1, 0), (1, 0, 0))]
        for nrm, up, right in faces:
            nrm = np.array(nrm, float); up = np.array(up, float); right = np.cross(up, nrm)
            base = len(v)
            for sx, sy, u, w in ((-1, -1, 0, 0), (1, -1, 1, 0), (1, 1, 1, 1), (-1, 1, 0, 1)):
                v.append(0.5 * nrm + 0.5 * sx * right + 0.5 * sy * up); n.append(nrm); uv.append((u, w))
            t += [base, base + 1, base + 2, base, base + 2, base + 3]   # Unity's winding: (b - a) x (c - a) points out
        return np.array(v), np.array(n), np.array(uv), np.array(t).reshape(-1, 3)
    if kind in ('plane', 'quad'):
        s = 5.0 if kind == 'plane' else 0.5
        v = np.array([(-s, 0, -s), (s, 0, -s), (s, 0, s), (-s, 0, s)]) if kind == 'plane' else np.array([(-s, -s, 0), (s, -s, 0), (s, s, 0), (-s, s, 0)])
        nn = np.array([(0, 1, 0)] * 4) if kind == 'plane' else np.array([(0, 0, -1)] * 4)
        uv = np.array([(0, 0), (1, 0), (1, 1), (0, 1)])
        t = np.array([(0, 2, 1), (0, 3, 2)]) if kind == 'plane' else np.array([(0, 2, 1), (0, 3, 2)])
        if kind == 'plane': t = np.array([(0, 2, 1), (0, 3, 2)])
        return v, nn, uv, t
    return None


class Exporter:
    def __init__(self, cab, out, tex_max=512, lod=1, max_extent=5000, lm_max=1024, mask_max=2048, dir_max=512):
        load_all()
        self.env, self.bf = scene_files()
        self.sf = REG[cab]
        self.sc = Scene(self.bf, self.sf)
        self.out = out
        os.makedirs(out + '/tex', exist_ok=True)
        self.tex_max = tex_max; self.max_extent = max_extent; self.lm_max = lm_max; self.mask_max = mask_max; self.dir_max = dir_max
        self.lod = lod
        self.meshes = []          # exported mesh records
        self.mesh_key = {}
        self.mats = []
        self.mat_key = {}
        self.texs = []
        self.tex_key = {}
        self.matsets = []
        self.lmsets = []          # per matset: the lightmap index of each group (-1: not lightmapped)
        self.castsets = []        # per matset: 1 where the group's renderer casts the sun's shadow
        self.matset_key = {}
        self.inst_mesh = []; self.inst_set = []; self.inst_mat = []; self.inst_lmst = []
        self.inst_probe = []       # per instance: 1 + its light probe set, 0 where it is not lit by probes
        self.probe_reqs = []; self.probe_sets = []; self.probe_set_key = {}
        self.blob = bytearray()
        self.stats = collections.Counter()
        self.static_batches = {}

    # ---------- helpers ----------
    def align(self, n=4):
        while len(self.blob) % n: self.blob.append(0)

    def put(self, arr):
        self.align(4)
        off = len(self.blob)
        self.blob += arr.tobytes()
        return off

    def matset(self, entries):
        """index of the (material, lightmap index, casts shadows) list of a renderer / static batch"""
        sk = tuple(entries)
        if sk not in self.matset_key:
            self.matset_key[sk] = len(self.matsets)
            self.matsets.append([m for m, _, _ in sk]); self.lmsets.append([l for _, l, _ in sk]); self.castsets.append([c for _, _, c in sk])
        return self.matset_key[sk]

    def shader_name(self, r, md):
        sr = resolve(r.assets_file, self.bf, md['m_Shader']['m_FileID'], md['m_Shader']['m_PathID'])
        if sr is None: return ''
        s = sr.read()
        try: return s.m_ParsedForm.m_Name or ''
        except Exception: return getattr(s, 'm_Name', '') or ''

    # ---------- textures / materials ----------
    def texture(self, r, alpha_needed=False):
        key = (id(r.assets_file), r.path_id)
        if key in self.tex_key: return self.tex_key[key]
        try:
            t = r.read()
            img = t.image
        except Exception as e:
            print('  tex fail', e); self.tex_key[key] = -1; return -1
        w, h = img.size
        m = max(w, h)
        if m > self.tex_max:
            k = self.tex_max / m
            img = img.resize((max(1, int(w * k)), max(1, int(h * k))), Image.LANCZOS)
        has_a = img.mode in ('RGBA', 'LA') and np.array(img.getchannel('A')).min() < 250
        idx = len(self.texs)
        img = img.convert('RGBA' if has_a else 'RGB')
        fn = f'tex/{idx}.webp'
        img.save(os.path.join(self.out, fn), 'WEBP', quality=78, method=5)
        rec = {'file': fn, 'alpha': bool(has_a), 'name': t.m_Name, 'w': img.size[0], 'h': img.size[1]}
        if getattr(t, 'm_ColorSpace', 1) == 0: rec['linear'] = True   # sampled without sRGB decoding (masks, AO)
        # the texture's sampling as imported: filter mode (0 point, 1 bilinear, 2 trilinear), anisotropy level, mipmaps
        ts = getattr(t, 'm_TextureSettings', None)
        if ts is not None:
            rec['filter'] = int(getattr(ts, 'm_FilterMode', 1)); rec['aniso'] = int(getattr(ts, 'm_Aniso', 1))
        if getattr(t, 'm_MipCount', 2) <= 1: rec['nomips'] = True
        self.texs.append(rec)
        self.tex_key[key] = idx
        return idx

    def material(self, r):
        key = (id(r.assets_file), r.path_id)
        if key in self.mat_key: return self.mat_key[key]
        md = r.read_typetree()
        name = md['m_Name']; sh = self.shader_name(r, md)
        sp = md['m_SavedProperties']
        texenvs = sp['m_TexEnvs']
        if isinstance(texenvs, list): texenvs = dict(texenvs)
        cols = sp['m_Colors']
        if isinstance(cols, list): cols = dict(cols)
        floats = sp['m_Floats']
        if isinstance(floats, list): floats = dict(floats)
        tex = -1; scale = [1, 1]; offset = [0, 0]
        for tn in ('_MainTex', '_BaseMap', '_Albedo', '_Diffuse'):
            te = texenvs.get(tn)
            if te and te['m_Texture']['m_PathID']:
                tr = resolve(r.assets_file, self.bf, te['m_Texture']['m_FileID'], te['m_Texture']['m_PathID'])
                if tr is not None:
                    tex = self.texture(tr); scale = [te['m_Scale']['x'], te['m_Scale']['y']]; offset = [te['m_Offset']['x'], te['m_Offset']['y']]
                    break
        c = cols.get('_Color') or cols.get('_BaseColor') or {'r': 1, 'g': 1, 'b': 1, 'a': 1}
        low = name.lower()
        tags = dict(md.get('stringTagMap') or {}) if isinstance(md.get('stringTagMap'), (dict, list)) else {}
        rt = tags.get('RenderType', '') if isinstance(tags, dict) else ''
        cutout = ('cutout' in rt.lower()) or any(h in low for h in CUTOUT_HINT) or 'leaves' in sh.lower() or 'grass' in sh.lower() and 'retro' not in sh.lower()
        if tex >= 0 and not self.texs[tex]['alpha']: cutout = cutout and ('leav' in low or 'billboard' in low or 'bg' in low)
        trans = 'water' in low or 'water' in sh.lower()
        opacity = 0.78
        if 'nvjob' in sh.lower() and '_MirrorDepthColor' in cols:   # the water shader tints by its depth colour, not _Color
            c = cols['_MirrorDepthColor']; opacity = max(0.5, float(c['a']))
        m = {'name': name, 'shader': sh, 'map': tex, 'opacity': round(opacity, 3), 'color': [round(c['r'], 3), round(c['g'], 3), round(c['b'], 3), round(c['a'], 3)],
             'rep': [round(scale[0], 4), round(scale[1], 4)], 'off': [round(offset[0], 4), round(offset[1], 4)],
             'cutout': bool(cutout and tex >= 0 and self.texs[tex]['alpha']), 'transparent': bool(trans),
             'unlit': sh.lower().startswith('unlit/'), 'double': bool(floats.get('_Cull', 2) == 0 or 'leav' in low or 'billboard' in low)}
        # extra layers of the game's custom shaders (snow / grass blends)
        def tex_of(*names):
            for tn in names:
                te = texenvs.get(tn)
                if te and te['m_Texture']['m_PathID']:
                    tr = resolve(r.assets_file, self.bf, te['m_Texture']['m_FileID'], te['m_Texture']['m_PathID'])
                    if tr is not None:
                        return self.texture(tr), [round(te['m_Scale']['x'], 4), round(te['m_Scale']['y'], 4)], [round(te['m_Offset']['x'], 4), round(te['m_Offset']['y'], 4)]
            return -1, [1, 1], [0, 0]
        shl = sh.lower()
        if shl == 'custom/layeredheightsurface':
            # decompiled: uvA = uv * _MainTex_ST, uvB = uvA * _MainTex2_ST; the mask and both AO maps follow those UVs;
            # blend = saturate(mask(uvA).r * (world y - _Height) * _BlendDistance) (world y with or without _IsLocal)
            t2, r2, o2 = tex_of('_MainTex2'); tm, _, _ = tex_of('_BlendMaskTex')
            ta, _, _ = tex_of('_AOTex'); ta2, _, _ = tex_of('_AOTex2')
            m['layer'] = {'kind': 'height', 'map2': t2, 'rep2': r2, 'off2': o2, 'mask': tm, 'ao': ta, 'ao2': ta2,
                          'height': round(floats.get('_Height', 0), 3), 'dist': round(floats.get('_BlendDistance', -0.5), 3)}
            m['color'] = [1.0, 1.0, 1.0, 1.0]   # the shader has no _Color
        elif shl in ('custom/snowleaves', 'custom/normalleaves'):
            # decompiled (both compile to the same code): albedo = lerp(tex, _Color, g) * lerp(_Color, _Color2, w) *
            # lerp(1, _Color3, w2), g = saturate((local y + _HeightOffset) / _Height * (1 - _HeightOff)), w from the
            # _Noise texture at world XZ * 0.003 (w2 needs the global _MeltingFactor, never set: 0); emission albedo * _Intensity.
            # Their vertex programs (the deferred and the shadow caster pass) add the wind: wind = [_WindSpeed, _WindIntensity]
            tn, _, _ = tex_of('_Noise')
            hk = 1 - floats.get('_HeightOff', 1)
            m['layer'] = {'kind': 'leaves', 'noise': tn, 'c1': material_linear(cols.get('_Color', {'r': 1, 'g': 1, 'b': 1})),
                          'c2': material_linear(cols.get('_Color2', {'r': 1, 'g': 1, 'b': 1})),
                          'height': round(floats.get('_Height', 0), 4), 'hoff': round(floats.get('_HeightOffset', 0), 4), 'hk': round(hk, 4),
                          'intensity': round(floats.get('_Intensity', 0), 4),
                          'wind': [round(floats.get('_WindSpeed', 0), 4), round(floats.get('_WindIntensity', 0), 4)]}
            m['color'] = [1.0, 1.0, 1.0, 1.0]
            m['cut'] = round(max(floats.get('_ClipVa', 0.5), floats.get('_Cutoff', 0)), 4)
        elif shl == 'custom/snowysurface':
            # all the snow textures are sampled with the UVs of _SnowMask (its tiling / offset)
            t2, r2, o2 = tex_of('_SnowMainTex'); tm, rm, om = tex_of('_SnowMask')
            ta, _, _ = tex_of('_SnowAOTex'); tn, _, _ = tex_of('_SnowNoiseMask')
            m['layer'] = {'kind': 'snowy', 'map2': t2, 'mask': tm, 'ao': ta, 'noise': tn, 'repm': rm, 'offm': om,
                          'nsize': round(floats.get('_SnowNoiseSize', 0), 6), 'nint': round(floats.get('_SnowNoiseIntensity', 0), 4),
                          'rsize': round(floats.get('_SnowNoiseSizeRemove', 0), 6), 'rint': round(floats.get('_SnowNoiseRemoveIntensity', 0), 4)}
            m['color'] = [1.0, 1.0, 1.0, 1.0]   # the shader has no _Color
        idx = len(self.mats)
        self.mats.append(m)
        self.mat_key[key] = idx
        return idx

    # ---------- meshes ----------
    def mesh_record(self, r, builtin=None):
        key = ('b', builtin) if builtin else (id(r.assets_file), r.path_id)
        if key in self.mesh_key: return self.mesh_key[key]
        if builtin:
            v, n, uv, tri = builtin_mesh(builtin)
            groups = [tri.astype(np.uint32).reshape(-1)]
            name = builtin; uv1 = uv
        else:
            mm = r.read()
            h = MeshHandler(mm); h.process()
            if h.m_Vertices is None or len(h.m_Vertices) == 0:
                self.mesh_key[key] = -1; return -1
            v = np.array(h.m_Vertices, dtype=np.float64)
            nv = h.m_VertexCount if getattr(h, 'm_VertexCount', 0) else (len(v) // 3 if v.ndim == 1 else len(v))
            v = v.reshape(nv, -1)[:, :3]
            n = np.array(h.m_Normals, dtype=np.float64).reshape(nv, -1)[:, :3] if h.m_Normals is not None and len(h.m_Normals) else np.tile([0, 1, 0], (nv, 1))
            uv = np.array(h.m_UV0, dtype=np.float64) if h.m_UV0 is not None and len(h.m_UV0) else np.zeros((len(v), 2))
            uv = uv.reshape(len(v), -1)[:, :2] if uv.size % len(v) == 0 else np.zeros((len(v), 2))
            # lightmap UVs (Unity's "UV2"); without them Unity lightmaps with the first UV set
            uv1 = np.array(h.m_UV1, dtype=np.float64) if h.m_UV1 is not None and len(h.m_UV1) else None
            uv1 = uv1.reshape(len(v), -1)[:, :2] if uv1 is not None and uv1.size % len(v) == 0 else uv
            groups = [np.array(t, dtype=np.uint32).reshape(-1) for t in h.get_triangles()]
            name = mm.m_Name
        rec = {'name': name, '_v': v, '_n': n, '_uv': uv, '_uv1': uv1, '_g': groups}
        idx = len(self.meshes)
        self.meshes.append(rec)
        self.mesh_key[key] = idx
        return idx

    def collider_mesh(self, r):
        key = (id(r.assets_file), r.path_id)
        if not hasattr(self, '_cm'): self._cm = {}
        if key in self._cm: return self._cm[key]
        mm = r.read()
        h = MeshHandler(mm); h.process()
        if h.m_Vertices is None or len(h.m_Vertices) == 0:
            self._cm[key] = None; return None
        v = np.array(h.m_Vertices, dtype=np.float64)
        v = v.reshape(h.m_VertexCount if getattr(h, 'm_VertexCount', 0) else len(v) // 3, -1)[:, :3]
        gs = [np.array(t, dtype=np.uint32).reshape(-1) for t in h.get_triangles()]
        t = np.concatenate(gs).reshape(-1, 3) if gs else np.zeros((0, 3), np.uint32)
        self._cm[key] = (v, t)
        return self._cm[key]

    def finalize_mesh(self, rec):
        v = rec['_v'].copy(); v[:, 0] *= -1
        n = rec['_n'].copy(); n[:, 0] *= -1
        nl = np.linalg.norm(n, axis=1, keepdims=True); nl[nl == 0] = 1; n = n / nl
        vi = np.clip(np.round(n * 127), -127, 127).astype(np.int8)
        nverts = len(v)
        big = nverts > 65535
        out = {'name': rec['name'], 'n': nverts, 'big': big,
               'pos': self.put(v.astype(np.float32)),
               'nor': 0, 'uv': 0, 'groups': []}
        self.align(4)
        out['nor'] = len(self.blob)
        pad = np.zeros((nverts, 4), np.int8); pad[:, :3] = vi
        self.blob += pad.tobytes()
        out['uv'] = self.put(rec['_uv'].astype(np.float32))
        if rec.get('_probe') is not None:   # static batches: 1 + the probe set of each vertex's renderer (0: none)
            out['probe'] = self.put(rec['_probe'].astype(np.uint16))
        if rec.get('_lm'):   # lightmap atlas UVs, 0..1 as normalised uint16
            out['uv1'] = self.put(np.clip(np.round(rec['_uv1'] * 65535), 0, 65535).astype(np.uint16))
        for g in rec['_g']:
            g = g.reshape(-1, 3)[:, ::-1].reshape(-1)  # flip winding (mirror)
            if len(g) == 0:
                out['groups'].append([0, 0]); continue
            arr = g.astype(np.uint32 if big else np.uint16)
            out['groups'].append([self.put(arr), int(len(g))])
        bb_min = v.min(0); bb_max = v.max(0)
        out['bb'] = [round(float(x), 3) for x in (*bb_min, *bb_max)]
        return out

    # ---------- LOD ----------
    def lod_choice(self):
        """renderer pid -> (group pid, lod idx); returns set of renderer pids to hide"""
        hide = set()
        picks = {}
        def lod_active(l):
            # a LOD whose renderers sit on inactive GameObjects is switched on by a runtime script: don't pick it
            n = a = 0
            for rr in l['renderers']:
                ro = self.sc.pptr(rr['renderer'])
                if ro is None: continue
                n += 1
                if self.sc.active_in_hierarchy(ro.read_typetree()['m_GameObject']['m_PathID']): a += 1
            return n == 0 or a > 0
        for pid, o in self.sf.objects.items():
            if o.type.name != 'LODGroup': continue
            d = o.read_typetree()
            lods = d['m_LODs']
            if len(lods) < 2: continue
            pick = min(self.lod, len(lods) - 1)
            while pick > 0 and not lod_active(lods[pick]): pick -= 1
            picks[pid] = pick
            for i, l in enumerate(lods):
                if i == pick: continue
                for rr in l['renderers']:
                    hide.add(rr['renderer']['m_PathID'])
        # renderers in selected LOD are kept; but if hidden-LOD renderer is also in picked LOD keep
        for pid, o in self.sf.objects.items():
            if o.type.name != 'LODGroup' or pid not in picks: continue
            d = o.read_typetree(); lods = d['m_LODs']
            pick = picks[pid]
            for rr in lods[pick]['renderers']:
                hide.discard(rr['renderer']['m_PathID'])
        return hide

    # ---------- main passes ----------
    def run(self):
        sc = self.sc; sf = self.sf
        hide = self.lod_choice()
        box_subtrees = set()   # gameobjects belonging to item boxes (dynamic)
        # gather gameplay comps first
        gp = self.gameplay()
        for g in gp['_boxgos']:
            stack = [sc.go_tf[g]]
            while stack:
                t = stack.pop(); box_subtrees.add(sc.tf[t]['go']); stack += sc.tf[t]['children']
        # static renderers
        for pid, o in sf.objects.items():
            if o.type.name not in ('MeshRenderer',): continue
            d = o.read_typetree()
            gpid = d['m_GameObject']['m_PathID']
            if not d['m_Enabled'] or pid in hide or gpid in box_subtrees: continue
            g = sc.go[gpid]
            if not (RACE_CAMERA_MASK >> g['layer']) & 1 or not sc.active_in_hierarchy(gpid): continue
            fc, fo = sc.comp(gpid, 'MeshFilter')
            if fo is None: continue
            fd = fo.read_typetree()
            mp = fd['m_Mesh']
            builtin = None; mr = None
            if mp['m_PathID']:
                mr = sc.pptr(mp)
                if mr is None:
                    ext = sf.externals[mp['m_FileID'] - 1].path if mp['m_FileID'] else ''
                    if 'default resources' in ext and mp['m_PathID'] in BUILTIN: builtin = BUILTIN[mp['m_PathID']]
                    else: self.stats['mesh_unresolved'] += 1; continue
            else: continue
            mats = []
            ok = True
            for m in d['m_Materials']:
                rr = sc.pptr(m)
                if rr is None: mats.append(-1); continue
                nm = rr.read_typetree()['m_Name'].lower()
                if nm in SKIP_MATS: ok = False
                mats.append(self.material(rr))
            if not ok or not mats or all(m < 0 for m in mats): continue
            if builtin and 'water' not in ' '.join(self.mats[m]['name'].lower() for m in mats if m >= 0): pass
            cast = 1 if d.get('m_CastShadows', 1) else 0
            lmi = d.get('m_LightmapIndex', 0xFFFF)
            lmi = lmi if lmi < 0xFFFE else -1
            lst = d.get('m_LightmapTilingOffset') or {}
            lm_st = [lst.get('x', 1), lst.get('y', 1), lst.get('z', 0), lst.get('w', 0)]
            sbi = d.get('m_StaticBatchInfo') or {}
            batched = sbi.get('subMeshCount', 0) > 0 and not builtin
            mi = self.mesh_record(mr, builtin)
            if mi < 0: continue
            # lightmap UVs: a static batch has them in the atlas already, any other renderer moves them there with its
            # lightmap scale / offset (exported per instance, so instances keep sharing their mesh)
            if lmi >= 0: self.meshes[mi]['_lm'] = True
            if batched:
                first = sbi['firstSubMesh']
                sb = self.static_batches.setdefault(mi, {})
                for k, mm_ in enumerate(mats):
                    sb[first + k] = (mm_, lmi, cast)
                if lmi >= 0: self.meshes[mi]['_lm'] = True
                elif d.get('m_LightProbeUsage', 1) != 0:   # probe-lit: its own vertices of the combined (world-space) mesh
                    g = self.meshes[mi]['_g']
                    vids = np.unique(np.concatenate([g[first + k] for k in range(len(mats)) if first + k < len(g)] or [np.zeros(0, np.uint32)]))
                    if len(vids): self.probe_reqs.append(('sb', (mi, vids), self.probe_point(d, None, self.meshes[mi]['_v'][vids])))
                self.stats['static_renderers'] += 1
                continue
            if lmi >= 0: self.stats['lightmapped'] += 1
            M = sc.go_world(gpid)
            self.inst_mesh.append(mi); self.inst_set.append(self.matset([(m, lmi, cast) for m in mats]))
            self.inst_mat.append((S @ M @ S).astype(np.float32)); self.inst_lmst.append(lm_st if lmi >= 0 else [1, 1, 0, 0])
            self.inst_probe.append(0)
            if lmi < 0 and d.get('m_LightProbeUsage', 1) != 0:
                self.probe_reqs.append(('inst', len(self.inst_mesh) - 1, self.probe_point(d, M, self.meshes[mi]['_v'])))
            self.stats['instances'] += 1
        for mi, sb in self.static_batches.items():
            n = len(self.meshes[mi]['_g'])
            lst = [sb.get(i, (-1, -1, 0)) for i in range(n)]
            self.inst_mesh.append(mi); self.inst_set.append(self.matset(lst))
            self.inst_mat.append(np.eye(4, dtype=np.float32)); self.inst_lmst.append([1, 1, 0, 0]); self.inst_probe.append(0)
            self.stats['instances'] += 1
        self.resolve_probes()
        # drop sky-scale backdrop pieces: they are far outside the play area and only produce streaks without the original skybox
        keep = []
        for i, mi in enumerate(self.inst_mesh):
            rec = self.meshes[mi]; v = rec['_v']
            M = self.inst_mat[i].astype(np.float64)
            w = (np.c_[v, np.ones(len(v))] @ M.T)[:, :3] if len(v) else np.zeros((1, 3))
            ext = float((w.max(0) - w.min(0)).max())
            if ext > self.max_extent: self.stats['dropped_huge'] += 1; continue
            keep.append(i)
        self.inst_mesh = [self.inst_mesh[i] for i in keep]; self.inst_set = [self.inst_set[i] for i in keep]; self.inst_mat = [self.inst_mat[i] for i in keep]
        self.inst_lmst = [self.inst_lmst[i] for i in keep]; self.inst_probe = [self.inst_probe[i] for i in keep]
        # collision
        coll = self.collision()
        # serialise
        live = set(self.inst_mesh)   # a mesh replaced by its lightmapped copies may be left unused
        meshes_out = [self.finalize_mesh(r) if i in live else {'name': r['name'], 'n': 0, 'big': False, 'pos': 0, 'nor': 0, 'uv': 0, 'groups': [], 'bb': [0] * 6}
                      for i, r in enumerate(self.meshes)]
        self.align(4)
        inst_n = len(self.inst_mesh)
        im = np.array(self.inst_mesh, np.uint16); is_ = np.array(self.inst_set, np.uint16)
        im_off = self.put(im); is_off = self.put(is_)
        mat_off = self.put(np.array(self.inst_mat, np.float32).reshape(-1, 16)) if inst_n else 0
        lmst_off = self.put(np.array(self.inst_lmst, np.float32).reshape(-1, 4)) if inst_n else 0
        ip_off = self.put(np.array(self.inst_probe, np.uint16)) if inst_n and any(self.inst_probe) else 0
        ctri_off = self.put(coll['tri']); ctag_off = self.put(coll['tag'])
        gp.pop('_boxgos')
        used = {l for ls in self.lmsets for l in ls if l >= 0}
        lms = self.lightmaps(used)
        info = {'materials': self.mats, 'textures': self.texs, 'matsets': self.matsets, 'meshes': meshes_out,
                'lmsets': self.lmsets, 'castsets': self.castsets, 'lightmaps': lms, 'lmScale': LM_K,
                'inst': {'n': inst_n, 'mesh': im_off, 'set': is_off, 'mat': mat_off, 'lmst': lmst_off, 'probe': ip_off},
                'probes': self.probes_out(),
                'collision': {'n': int(len(coll['tag'])), 'tri': ctri_off, 'tag': ctag_off, 'cam': coll['cam'], 'caps': coll['caps']},
                'gameplay': gp}
        with open(self.out + '/track.json', 'w') as f: json.dump(info, f, separators=(',', ':'))
        import gzip
        with gzip.open(self.out + '/geo.bin.gz', 'wb', 9) as f: f.write(bytes(self.blob))
        print('instances', inst_n, 'meshes', len(meshes_out), 'mats', len(self.mats), 'tex', len(self.texs), 'coll tris', len(coll['tag']), 'bin MB', len(self.blob) / 1e6, dict(self.stats))
        tris = 0
        for i in range(inst_n):
            tris += sum(g[1] for g in meshes_out[self.inst_mesh[i]]['groups']) // 3
        print('visible tris (all instances):', tris)

    # ---------- baked lighting ----------
    # ---------- light probes ----------
    def probes(self):
        """The scene's baked light probes (LightmapSettings.m_LightProbes): positions, L2 SH coefficients per colour
        channel in Unity's premultiplied form, ambient(n) = s0 + s1 y + s2 z + s3 x + s4 xy + s5 yz + s6 (3z^2 - 1)
        + s7 xz + s8 (x^2 - y^2) with n in Unity space, and the inner cells of their tetrahedralization."""
        if hasattr(self, '_probes'): return self._probes
        self._probes = None
        ref = None
        for o in self.sf.objects.values():
            if o.type.name == 'LightmapSettings': ref = o.read_typetree().get('m_LightProbes')
        r = resolve(self.sf, self.bf, ref['m_FileID'], ref['m_PathID']) if ref and ref.get('m_PathID') else None
        if r is None: return None
        ld = r.read_typetree(); D = ld['m_Data']
        pos = np.array([[p['x'], p['y'], p['z']] for p in D['m_Positions']], np.float64)
        if len(pos) < 4: return None
        key = lambda c, i: c['sh[%2d]' % i] if ('sh[%2d]' % i) in c else c['sh[%d]' % i]
        sh = np.array([[key(c, i) for i in range(27)] for c in ld['m_BakedCoefficients']], np.float64)
        idx = np.array([[t['indices[%d]' % k] for k in range(4)] for t in D['m_Tetrahedralization']['m_Tetrahedra']], np.int64)
        idx = idx[(idx >= 0).all(1)]   # inner cells (outer ones extend the hull along rays: left out, see probe_sh())
        a, b, c, d = (pos[idx[:, k]] for k in range(4))
        M = np.stack([a - d, b - d, c - d], axis=2)
        ok = np.abs(np.linalg.det(M)) > 1e-9
        idx, M = idx[ok], M[ok]
        # neighbours: the cell across the face opposite each corner (-1: none)
        faces = {}
        for t, q in enumerate(idx.tolist()):
            for k in range(4): faces.setdefault(tuple(sorted(q[:k] + q[k + 1:])), []).append((t, k))
        nb = -np.ones((len(idx), 4), np.int64)
        for lst in faces.values():
            if len(lst) == 2: (t0, k0), (t1, k1) = lst; nb[t0, k0] = t1; nb[t1, k1] = t0
        self._probes = {'pos': pos, 'sh': sh, 'idx': idx, 'inv': np.linalg.inv(M), 'nb': nb}
        print('light probes', len(pos), 'cells', len(idx))
        return self._probes

    def probe_point(self, d, M, verts):
        """where Unity interpolates a renderer's probes: its probe anchor, else the centre of its bounds (Unity space)"""
        a = d.get('m_ProbeAnchor') or {}
        if a.get('m_PathID') and a['m_PathID'] in self.sc.tf: return self.sc.world(a['m_PathID'])[:3, 3]
        if verts is None or not len(verts): return None
        c = (verts.min(0) + verts.max(0)) / 2
        return (M @ np.r_[c, 1.0])[:3] if M is not None else c

    def probe_sh(self, pts):
        """the probe lighting at points (Unity space): the probes of the cell holding each point, by its barycentric
        weights; a point outside every cell takes the nearest cell's weights clamped to it"""
        P = self.probes(); out = np.zeros((len(pts), 27))
        d = P['pos'][P['idx'][:, 3]]
        for s in range(0, len(pts), 32):
            q = np.asarray(pts[s:s + 32], np.float64)
            l3 = np.einsum('tij,mtj->mti', P['inv'], q[:, None, :] - d[None])
            lam = np.concatenate([l3, 1 - l3.sum(2, keepdims=True)], 2)
            best = lam.min(2).argmax(1)
            w = np.clip(lam[np.arange(len(q)), best], 0, None); w /= w.sum(1, keepdims=True)
            out[s:s + len(q)] = np.einsum('mk,mkc->mc', w, P['sh'][P['idx'][best]])
        return out

    def resolve_probes(self):
        reqs = [r for r in self.probe_reqs if r[2] is not None]
        if not reqs or self.probes() is None: return
        for (kind, ref, _), s in zip(reqs, self.probe_sh([p for _, _, p in reqs])):
            k = tuple(np.round(s, 4))
            if k not in self.probe_set_key: self.probe_set_key[k] = len(self.probe_sets) + 1; self.probe_sets.append(s)
            pid = self.probe_set_key[k]
            if kind == 'inst': self.inst_probe[ref] = pid
            else:
                mi, vids = ref; rec = self.meshes[mi]
                if rec.get('_probe') is None: rec['_probe'] = np.zeros(len(rec['_v']), np.uint16)
                rec['_probe'][vids] = pid
        self.stats['probe_lit'] = len(reqs); self.stats['probe_sets'] = len(self.probe_sets)

    def probes_out(self):
        P = self.probes()
        if P is None: return None
        pos = P['pos'].copy(); pos[:, 0] *= -1   # three space (the coefficients stay in Unity's, see probes())
        it = np.uint16 if len(pos) < 65536 else np.uint32
        return {'n': int(len(pos)), 'pos': self.put(pos.astype(np.float32)), 'sh': self.put(P['sh'].astype(np.float32)),
                'cells': int(len(P['idx'])), 'idx': self.put(P['idx'].astype(it)), 'big': it is np.uint32,
                'nb': self.put(P['nb'].astype(np.int32)),
                'sets': int(len(self.probe_sets)), 'setsh': self.put(np.array(self.probe_sets, np.float32).reshape(-1)) if self.probe_sets else 0}

    def lightmaps(self, used):
        """The scene's lightmaps (LightmapSettings). The circuits bake in Shadowmask mode: the colour lightmap holds the
        indirect and baked light (RGBM in DXT5), the directional lightmap its dominant direction (rgb) and how directional
        it is (a), the shadowmask the sun's baked occlusion in the channel its Light reports (occlusionMaskChannel)."""
        lms, chan = None, 0
        for o in self.sf.objects.values():
            if o.type.name == 'LightmapSettings': lms = o.read_typetree()['m_Lightmaps']
            elif o.type.name == 'Light':
                d = o.read_typetree(); bo = d.get('m_BakingOutput') or {}
                if d['m_Type'] == 1 and bo.get('occlusionMaskChannel', -1) >= 0: chan = bo['occlusionMaskChannel']
        out = []
        if not lms or not used: return out
        os.makedirs(self.out + '/lm', exist_ok=True)
        def tex(ref):
            if not ref['m_PathID']: return None
            r = resolve(self.sf, self.bf, ref['m_FileID'], ref['m_PathID'])
            return r.read() if r is not None else None
        def fit(img, m):
            w, h = img.size
            return img.resize((max(1, w * m // max(w, h)), max(1, h * m // max(w, h))), Image.LANCZOS) if max(w, h) > m else img
        for i, lm in enumerate(lms):
            if i not in used: out.append(None); continue
            rec = {}
            t = tex(lm['m_Lightmap'])
            if t is not None:
                a = np.asarray(t.image.convert('RGBA')).astype(np.float32) / 255
                rgb = a[..., :3]
                lin = np.where(rgb <= 0.04045, rgb / 12.92, ((rgb + 0.055) / 1.055) ** 2.4)
                v = np.clip(RGBM_MAX * a[..., 3:] ** 2.2 * lin / LM_K, 0, 1)
                enc = np.where(v <= 0.0031308, v * 12.92, 1.055 * v ** (1 / 2.4) - 0.055)
                img = fit(Image.fromarray((enc * 255 + 0.5).astype(np.uint8), 'RGB'), self.lm_max)
                rec['light'] = f'lm/{i}_light.webp'; img.save(os.path.join(self.out, rec['light']), 'WEBP', quality=85, method=6)
            t = tex(lm.get('m_DirLightmap') or {'m_PathID': 0})
            if t is not None:   # linear data: kept as stored
                img = fit(t.image.convert('RGBA'), self.dir_max)   # low frequency on the big surfaces: half size is enough
                rec['dir'] = f'lm/{i}_dir.webp'; img.save(os.path.join(self.out, rec['dir']), 'WEBP', quality=85, method=6)
            t = tex(lm['m_ShadowMask'])
            if t is not None:
                img = fit(t.image.convert('RGBA').getchannel('RGBA'[chan]), self.mask_max)
                rec['mask'] = f'lm/{i}_mask.webp'; img.save(os.path.join(self.out, rec['mask']), 'WEBP', lossless=True, quality=100, method=6)
            out.append(rec)
        return out

    # ---------- collision ----------
    def collision(self):
        """The circuit's solid colliders: mesh and box colliders as triangles (tag bit0 off-road, bit3 invisible wall),
        capsule colliders as capsules. `cam` lists the triangle ranges on layer 9, the layer the race camera's
        SphereCast collides with (PlayerCamera._masks); a capsule's last value is 1 when it is on that layer."""
        sc = self.sc; sf = self.sf
        tris = []; tags = []; cam = []; caps = []; ntri = 0
        for pid, o in sf.objects.items():
            if o.type.name not in ('MeshCollider', 'BoxCollider', 'CapsuleCollider'): continue
            d = o.read_typetree()
            if d['m_IsTrigger'] or not d['m_Enabled']: continue
            gpid = d['m_GameObject']['m_PathID']
            g = sc.go[gpid]
            if not sc.active_in_hierarchy(gpid): continue
            M = sc.go_world(gpid)
            if o.type.name == 'CapsuleCollider':
                caps.append(capsule_world(M, d) + [1 if g['layer'] == 9 else 0])
                continue
            tag = 0
            pm = sc.pptr(d['m_Material']) if d['m_Material']['m_PathID'] else None
            if pm is not None:
                pn = pm.read_typetree()['m_Name'].lower()
                if 'grass' in pn: tag = 1
                elif 'snow' in pn: tag = 1
            if o.type.name == 'BoxCollider':
                c = d['m_Center']; s = d['m_Size']
                v, n, uv, t = builtin_mesh('cube')
                v = v * np.array([s['x'], s['y'], s['z']]) + np.array([c['x'], c['y'], c['z']])
                t = t
            else:
                mp = d['m_Mesh']
                if not mp['m_PathID']: continue
                mr = sc.pptr(mp)
                if mr is None:
                    ext = sf.externals[mp['m_FileID'] - 1].path if mp['m_FileID'] else ''
                    if 'default resources' in ext and mp['m_PathID'] in BUILTIN and builtin_mesh(BUILTIN[mp['m_PathID']]):
                        v, n, uv, t = builtin_mesh(BUILTIN[mp['m_PathID']])
                    else: continue
                else:
                    rec = self.collider_mesh(mr)
                    if rec is None: continue
                    v, t = rec
            w = (np.c_[v, np.ones(len(v))] @ M.T)[:, :3]
            w[:, 0] *= -1
            tt = t[:, ::-1]
            tri = w[tt].astype(np.float32)  # (nt,3,3)
            # skip tiny degenerate
            tris.append(tri); tags.append(np.full(len(tri), tag + (8 if g['layer'] == 8 else 0), np.uint8))
            if g['layer'] == 9:
                if cam and cam[-1][0] + cam[-1][1] == ntri: cam[-1][1] += len(tri)
                else: cam.append([ntri, len(tri)])
            ntri += len(tri)
        tri = np.concatenate(tris) if tris else np.zeros((0, 3, 3), np.float32)
        tag = np.concatenate(tags) if tags else np.zeros(0, np.uint8)
        return {'tri': tri.reshape(-1), 'tag': tag, 'cam': cam, 'caps': caps}

    # ---------- gameplay ----------
    def tf_out(self, gpid):
        M = self.sc.go_world(gpid)
        W = S @ M @ S
        p = W[:3, 3]
        fwd = W[:3, :3] @ np.array([0, 0, 1.0]); fwd /= max(np.linalg.norm(fwd), 1e-9)
        return W, [round(float(x), 3) for x in p], [round(float(x), 4) for x in fwd]

    def gameplay(self):
        sc = self.sc; sf = self.sf
        gp = {'start': [], 'waypoints': [], 'checkpoints': [], 'boxes': [], 'falls': [], 'water': [], 'falls_obb': [], 'water_obb': [], '_boxgos': []}
        comp_by_name = collections.defaultdict(list)
        for pid, o in sf.objects.items():
            if o.type.name == 'MonoBehaviour':
                n, d = script_name(sc.sf, self.bf, o)
                comp_by_name[n].append((pid, d))
        def go_of(p):
            r = sc.pptr(p);
            if r is None: return None
            if r.type.name == 'Transform': return r.read_typetree()['m_GameObject']['m_PathID']
            if r.type.name == 'GameObject': return r.path_id
            if r.type.name == 'MonoBehaviour': return r.read_typetree()['m_GameObject']['m_PathID']
        for pid, d in comp_by_name['CircuitBehaviour']:
            for p in d['_startPoints']:
                g = go_of(p)
                if g: W, pos, fwd = self.tf_out(g); gp['start'].append({'p': pos, 'f': fwd})
        for pid, d in comp_by_name['CircuitAIWaypoints']:
            for p in d['_waypoints']:
                g = go_of(p)
                if not g: continue
                r = sc.pptr(p); ad = r.read_typetree() if r is not None else {}
                W, pos, fwd = self.tf_out(g)
                gp['waypoints'].append({'p': pos, 'f': fwd, 'w': round(float(ad.get('_width', 7)), 2), 'drift': int(ad.get('_driftingWaypoint', 0)), 'strict': int(ad.get('_strict', 0))})
        for pid, d in comp_by_name['TriggerCircuit']:
            for p in d['_triggers']:
                g = go_of(p)
                if not g: continue
                bc, bo = sc.comp(g, 'BoxCollider')
                W, pos, fwd = self.tf_out(g)
                if bo is None: continue
                bd = bo.read_typetree(); c = bd['m_Center']; s = bd['m_Size']
                cw = W @ np.array([-c['x'], c['y'], c['z'], 1.0])  # center in mirrored local (W already mirrored)
                cw = (S @ sc.go_world(g) @ S) @ np.array([-c['x'], c['y'], c['z'], 1.0])
                # axes (columns of rotation) with scale
                R = (S @ sc.go_world(g) @ S)[:3, :3]
                ex = R @ np.array([s['x'], 0, 0]) / 2; ey = R @ np.array([0, s['y'], 0]) / 2; ez = R @ np.array([0, 0, s['z']]) / 2
                gp['checkpoints'].append({'c': [round(float(x), 3) for x in cw[:3]], 'ex': [round(float(x), 3) for x in ex], 'ey': [round(float(x), 3) for x in ey], 'ez': [round(float(x), 3) for x in ez], 'f': fwd})
        for pid, d in comp_by_name['RandomBox']:
            g = d['m_GameObject']['m_PathID']
            W, pos, fwd = self.tf_out(g)
            gp['boxes'].append(pos); gp['_boxgos'].append(g)
        for pid, d in comp_by_name['TriggerFall']:
            g = d['m_GameObject']['m_PathID']
            M = sc.go_world(g)
            pts = None
            bc, bo = sc.comp(g, 'BoxCollider')
            if bo is not None:
                # box colliders are exported as oriented boxes (centre + half-extent axes), like the checkpoints
                bd = bo.read_typetree(); c = bd['m_Center']; s = bd['m_Size']
                Wm = S @ M @ S
                cw = Wm @ np.array([-c['x'], c['y'], c['z'], 1.0]); R = Wm[:3, :3]
                ex = R @ np.array([s['x'], 0, 0]) / 2; ey = R @ np.array([0, s['y'], 0]) / 2; ez = R @ np.array([0, 0, s['z']]) / 2
                r3 = lambda a: [round(float(x), 3) for x in a]
                gp['water_obb' if d.get('_water') else 'falls_obb'].append({'c': r3(cw[:3]), 'ex': r3(ex), 'ey': r3(ey), 'ez': r3(ez)})
                continue
            else:
                mc, mo = sc.comp(g, 'MeshCollider')
                if mo is not None:
                    md = mo.read_typetree(); mr = sc.pptr(md['m_Mesh'])
                    if mr is not None:
                        cm = self.collider_mesh(mr)
                        if cm is not None: pts = cm[0]
            if pts is None: continue
            w = (np.c_[pts, np.ones(len(pts))] @ M.T)[:, :3]; w[:, 0] *= -1
            # mesh volumes: oriented bounding box from the collider's own axes (PCA), so tilted volumes are not inflated
            ctr = (w.min(0) + w.max(0)) / 2
            _, ev = np.linalg.eigh(np.cov((w - ctr).T) + np.eye(3) * 1e-9)
            cols = [ev[:, i] for i in range(3)]
            iy = max(range(3), key=lambda i: abs(cols[i][1]))
            up = cols[iy] if cols[iy][1] >= 0 else -cols[iy]
            others = [cols[i] for i in range(3) if i != iy]
            ax = [others[0], up, others[1]]
            loc = np.array([(w - ctr) @ a for a in ax]).T
            lo2 = loc.min(0); hi2 = loc.max(0); mid = (lo2 + hi2) / 2; half = (hi2 - lo2) / 2
            c2 = ctr + sum(mid[i] * ax[i] for i in range(3))
            r3 = lambda a: [round(float(x), 3) for x in a]
            gp['water_obb' if d.get('_water') else 'falls_obb'].append({'c': r3(c2), 'ex': r3(ax[0] * half[0]), 'ey': r3(ax[1] * half[1]), 'ez': r3(ax[2] * half[2])})
        return gp


if __name__ == '__main__':
    ap = argparse.ArgumentParser()
    ap.add_argument('cab'); ap.add_argument('out')
    ap.add_argument('--tex-max', type=int, default=512)
    ap.add_argument('--lod', type=int, default=1)
    ap.add_argument('--max-extent', type=float, default=5000)
    ap.add_argument('--lm-max', type=int, default=1024, help='size of the exported colour lightmaps')
    ap.add_argument('--mask-max', type=int, default=2048, help='size of the exported shadowmasks')
    ap.add_argument('--dir-max', type=int, default=512, help='size of the exported directional lightmaps')
    a = ap.parse_args()
    Exporter(a.cab, a.out, a.tex_max, a.lod, a.max_extent, a.lm_max, a.mask_max, a.dir_max).run()
