#!/usr/bin/env python3
"""Export one race scene from the Unity bundles to the compact web format.

usage: export_track.py <scene CAB id> <out dir> [--tex-max 512] [--lod 1]

Output (three.js right-handed coordinates, X mirrored from Unity):
  track.json   materials, mesh table, gameplay data
  geo.bin      geometry + instance matrices + collision triangles
  tex/N.webp   textures
"""
import sys, os, json, struct, math, argparse, collections, hashlib
import numpy as np
from PIL import Image
from sg import *
from UnityPy.helpers.MeshHelper import MeshHandler

S = np.diag([-1.0, 1, 1, 1])  # unity -> three (mirror X)

BUILTIN = {10202: 'cube', 10206: 'cylinder', 10207: 'sphere', 10208: 'capsule', 10209: 'plane', 10210: 'quad'}
SKIP_MATS = {'ai', 'yellow', 'minimaprenderfinish', 'default-material', 'wall'}
CUTOUT_HINT = ('leav', 'billboard', 'fence', 'forestbg', 'bg', 'grass', 'flower', 'leaf', 'tree', 'bush')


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
            t += [base, base + 2, base + 1, base, base + 3, base + 2]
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
    def __init__(self, cab, out, tex_max=512, lod=1, max_extent=5000):
        load_all()
        self.env, self.bf = scene_files()
        self.sf = REG[cab]
        self.sc = Scene(self.bf, self.sf)
        self.out = out
        os.makedirs(out + '/tex', exist_ok=True)
        self.tex_max = tex_max; self.max_extent = max_extent
        self.lod = lod
        self.meshes = []          # exported mesh records
        self.mesh_key = {}
        self.mats = []
        self.mat_key = {}
        self.texs = []
        self.tex_key = {}
        self.matsets = []
        self.matset_key = {}
        self.inst_mesh = []; self.inst_set = []; self.inst_mat = []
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
        self.texs.append({'file': fn, 'alpha': bool(has_a), 'name': t.m_Name, 'w': img.size[0], 'h': img.size[1]})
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
        emissive = 'unlit' in sh.lower() or 'retro' in sh.lower() and 'grass' not in low
        opacity = 0.78
        if 'nvjob' in sh.lower() and '_MirrorDepthColor' in cols:   # the water shader tints by its depth colour, not _Color
            c = cols['_MirrorDepthColor']; opacity = max(0.5, float(c['a']))
        m = {'name': name, 'shader': sh, 'map': tex, 'opacity': round(opacity, 3), 'color': [round(c['r'], 3), round(c['g'], 3), round(c['b'], 3), round(c['a'], 3)],
             'rep': [round(scale[0], 4), round(scale[1], 4)], 'off': [round(offset[0], 4), round(offset[1], 4)],
             'cutout': bool(cutout and tex >= 0 and self.texs[tex]['alpha']), 'transparent': bool(trans),
             'unlit': bool(emissive and False), 'double': bool(floats.get('_Cull', 2) == 0 or 'leav' in low or 'billboard' in low)}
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
            t2, r2, o2 = tex_of('_MainTex2'); tm, rm, om = tex_of('_BlendMaskTex')
            m['layer'] = {'kind': 'height', 'map2': t2, 'rep2': r2, 'mask': tm, 'repm': rm,
                          'height': round(floats.get('_Height', 0), 3), 'dist': round(floats.get('_BlendDistance', -0.5), 3),
                          'local': int(floats.get('_IsLocal', 0))}
        elif shl == 'custom/snowysurface':
            t2, r2, o2 = tex_of('_SnowMainTex'); tm, rm, om = tex_of('_SnowMask')
            m['layer'] = {'kind': 'snowy', 'map2': t2, 'rep2': r2, 'mask': tm, 'repm': rm, 'offm': om}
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
            name = builtin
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
            groups = [np.array(t, dtype=np.uint32).reshape(-1) for t in h.get_triangles()]
            name = mm.m_Name
        rec = {'name': name, '_v': v, '_n': n, '_uv': uv, '_g': groups}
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
            if g['layer'] in (2, 8) or not sc.active_in_hierarchy(gpid): continue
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
                mi_ = self.material(rr)
                if self.mats[mi_]['map'] < 0 and 'unlit' in self.mats[mi_]['shader'].lower(): ok = False
                mats.append(mi_)
            if not ok or not mats or all(m < 0 for m in mats): continue
            if builtin and 'water' not in ' '.join(self.mats[m]['name'].lower() for m in mats if m >= 0): pass
            mi = self.mesh_record(mr, builtin)
            if mi < 0: continue
            sbi = d.get('m_StaticBatchInfo') or {}
            if sbi.get('subMeshCount', 0) > 0 and not builtin:
                first = sbi['firstSubMesh']
                sb = self.static_batches.setdefault(mi, {})
                for k, mm_ in enumerate(mats):
                    sb[first + k] = mm_
                self.stats['static_renderers'] += 1
                continue
            sk = tuple(mats)
            if sk not in self.matset_key:
                self.matset_key[sk] = len(self.matsets); self.matsets.append(list(sk))
            M = sc.go_world(gpid)
            self.inst_mesh.append(mi); self.inst_set.append(self.matset_key[sk])
            self.inst_mat.append((S @ M @ S).astype(np.float32))
            self.stats['instances'] += 1
        for mi, sb in self.static_batches.items():
            n = len(self.meshes[mi]['_g'])
            lst = [sb.get(i, -1) for i in range(n)]
            sk = tuple(lst)
            if sk not in self.matset_key:
                self.matset_key[sk] = len(self.matsets); self.matsets.append(list(sk))
            self.inst_mesh.append(mi); self.inst_set.append(self.matset_key[sk])
            self.inst_mat.append(np.eye(4, dtype=np.float32))
            self.stats['instances'] += 1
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
        # collision
        coll = self.collision()
        # serialise
        meshes_out = [self.finalize_mesh(r) for r in self.meshes]
        self.align(4)
        inst_n = len(self.inst_mesh)
        im = np.array(self.inst_mesh, np.uint16); is_ = np.array(self.inst_set, np.uint16)
        im_off = self.put(im); is_off = self.put(is_)
        mat_off = self.put(np.array(self.inst_mat, np.float32).reshape(-1, 16)) if inst_n else 0
        ctri_off = self.put(coll['tri']); ctag_off = self.put(coll['tag'])
        gp.pop('_boxgos')
        info = {'materials': self.mats, 'textures': self.texs, 'matsets': self.matsets, 'meshes': meshes_out,
                'inst': {'n': inst_n, 'mesh': im_off, 'set': is_off, 'mat': mat_off},
                'collision': {'n': int(len(coll['tag'])), 'tri': ctri_off, 'tag': ctag_off},
                'gameplay': gp}
        with open(self.out + '/track.json', 'w') as f: json.dump(info, f, separators=(',', ':'))
        import gzip
        with gzip.open(self.out + '/geo.bin.gz', 'wb', 9) as f: f.write(bytes(self.blob))
        print('instances', inst_n, 'meshes', len(meshes_out), 'mats', len(self.mats), 'tex', len(self.texs), 'coll tris', len(coll['tag']), 'bin MB', len(self.blob) / 1e6, dict(self.stats))
        tris = 0
        for i in range(inst_n):
            tris += sum(g[1] for g in meshes_out[self.inst_mesh[i]]['groups']) // 3
        print('visible tris (all instances):', tris)

    # ---------- collision ----------
    def collision(self):
        sc = self.sc; sf = self.sf
        tris = []; tags = []
        for pid, o in sf.objects.items():
            if o.type.name not in ('MeshCollider', 'BoxCollider'): continue
            d = o.read_typetree()
            if d['m_IsTrigger'] or not d['m_Enabled']: continue
            gpid = d['m_GameObject']['m_PathID']
            g = sc.go[gpid]
            if not sc.active_in_hierarchy(gpid): continue
            M = sc.go_world(gpid)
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
        tri = np.concatenate(tris) if tris else np.zeros((0, 3, 3), np.float32)
        tag = np.concatenate(tags) if tags else np.zeros(0, np.uint8)
        return {'tri': tri.reshape(-1), 'tag': tag}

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
    a = ap.parse_args()
    Exporter(a.cab, a.out, a.tex_max, a.lod, a.max_extent).run()
