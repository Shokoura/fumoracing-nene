#!/usr/bin/env python3
"""Export playable characters (fumo plush + kart) to a compact model pack.
usage: export_models.py <out dir>      -> models.json, models.bin.gz, tex/*.webp"""
import sys, os, json, gzip, re, collections
import numpy as np
from PIL import Image
from sg import *
from export_track import Exporter
from UnityPy.helpers.MeshHelper import MeshHandler

CHARS = {  # id: (display name, mesh name prefix, fumo texture, kart palette texture)
 'reimu':   ('Reimu Hakurei', 'reimufumooptimized', 'reimufumotex', 'reimukart'),
 'marisa':  ('Marisa Kirisame', 'marisafumo', 'marisafumotex', 'marisakart'),
 'cirno':   ('Cirno', 'cirnofumooptimized', 'cirnofumotex', 'cirnokart'),
 'alice':   ('Alice Margatroid', 'alicefumo', 'alicefumotex', 'alicekart'),
 'reisen':  ('Reisen Udongein', 'reisenfumo', 'reisenfumotex', 'reisenkart'),
 'sakuya':  ('Sakuya Izayoi', 'sakuyafumo', 'sakuyafumotex', 'sakuyakart'),
 'youmu':   ('Youmu Konpaku', 'youmufumo', 'youmufumotex', 'youmukart'),
 'yuyuko':  ('Yuyuko Saigyouji', 'yuyukofumo', 'yuyukofumotex', 'yuyukokart'),
 'aya':     ('Aya Shameimaru', 'aya', 'ayafumotex', 'ayakart'),
 'momiji':  ('Momiji Inubashiri', 'momijifumo', 'momijifumotex', 'momijikart'),
 'tewi':    ('Tewi Inaba', 'tewifumo', 'tewifumotex', 'tewikart'),
 'yuuka':   ('Yuuka Kazami', 'yuukafumo', 'yuukafumotex', 'yuukakart'),
 'sanae':   ('Sanae Kochiya', 'sanaefumo', 'sanaefumotex', 'sanaekart'),
 'suika':   ('Suika Ibuki', 'suikafumo', 'suikafumotex2', 'suikakart'),
 'byakuren':('Byakuren Hijiri', 'byakurenfumo', 'byakurenfumotex', 'byakurenkart'),
}

class Pack(Exporter):
    def __init__(self, out, tex_max=512):
        load_all()
        name = [k for k in BUNDLES if k.startswith('basemodels')][0]
        self.env, self.bf = BUNDLES[name]
        self.out = out; os.makedirs(out + '/tex', exist_ok=True)
        self.tex_max = tex_max; self.meshes = []; self.mesh_key = {}; self.mats = []; self.mat_key = {}
        self.texs = []; self.tex_key = {}; self.blob = bytearray(); self.stats = collections.Counter()
    def tex_by_name(self, name, lossless=False, maxsz=None):
        key = ('n', name, lossless)
        if key in self.tex_key: return self.tex_key[key]
        for o in self.env.objects:
            if o.type.name == 'Texture2D':
                t = o.read()
                if t.m_Name == name:
                    img = t.image
                    w, h = img.size; mx = maxsz or self.tex_max
                    if max(w, h) > mx and not lossless:
                        k = mx / max(w, h); img = img.resize((int(w * k), int(h * k)), Image.LANCZOS)
                    has_a = img.mode == 'RGBA' and np.array(img.getchannel('A')).min() < 250
                    img = img.convert('RGBA' if has_a else 'RGB')
                    idx = len(self.texs); fn = f'tex/{idx}.webp'
                    if lossless: img.save(os.path.join(self.out, fn), 'WEBP', lossless=True)
                    else: img.save(os.path.join(self.out, fn), 'WEBP', quality=82, method=5)
                    self.texs.append({'file': fn, 'alpha': bool(has_a), 'name': name, 'w': img.size[0], 'h': img.size[1], 'nearest': bool(lossless)})
                    self.tex_key[key] = idx
                    return idx
        raise KeyError(name)
    def find_meshes(self, prefix, minv=800, maxh=(0.8, 1.45)):
        c = []
        for o in self.env.objects:
            if o.type.name != 'Mesh': continue
            m = o.read()
            if not m.m_Name.lower().startswith(prefix.lower()): continue
            h = MeshHandler(m); h.process()
            if h.m_Vertices is None or not len(h.m_Vertices): continue
            nv = h.m_VertexCount; v = np.array(h.m_Vertices).reshape(nv, -1)[:, :3]
            ext = v.max(0) - v.min(0)
            if nv < minv or not (maxh[0] <= ext[1] <= maxh[1]): continue
            c.append((nv, o))
        c.sort(key=lambda x: x[0])
        return c
    def kart_mesh(self):
        best = None
        for o in self.env.objects:
            if o.type.name != 'Mesh': continue
            m = o.read()
            if m.m_Name != 'kartoptimized': continue
            h = MeshHandler(m); h.process(); nv = h.m_VertexCount
            v = np.array(h.m_Vertices).reshape(nv, -1)[:, :3]
            if v[:, 0].max() > 0.5 and (best is None or nv > best[0]): best = (nv, o)   # the wide kart (not the bike)
        return best[1]
    def run(self):
        models = []
        km = self.mesh_record(self.kart_mesh())
        for cid, (nm, prefix, ftex, ktex) in CHARS.items():
            cands = self.find_meshes(prefix)
            if not cands: print('NO MESH', cid); continue
            nv, o = cands[0]
            mi = self.mesh_record(o)
            models.append({'id': cid, 'name': nm, 'mesh': mi, 'map': self.tex_by_name(ftex), 'kartMap': self.tex_by_name(ktex, lossless=True), 'verts': nv})
            print(cid, o.read().m_Name, nv)
        # finalize meshes
        outm = [self.finalize_mesh(r) for r in self.meshes]
        info = {'kartMesh': km, 'meshes': outm, 'textures': self.texs, 'chars': models}
        json.dump(info, open(self.out + '/models.json', 'w'), separators=(',', ':'))
        with gzip.open(self.out + '/models.bin.gz', 'wb', 9) as f: f.write(bytes(self.blob))
        print('blob KB', len(self.blob) // 1024, 'tex', len(self.texs))
if __name__ == '__main__':
    Pack(sys.argv[1]).run()
