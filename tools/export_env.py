"""Dump RenderSettings (fog, ambient, skybox tint/exposure) and the main directional light of each circuit scene.
Prints JSON for merging into assets/tracks.json ("env" key). Usage: FUMO_BUNDLES=... python tools/export_env.py"""
import os, sys, json
sys.path.insert(0, os.path.dirname(__file__))
from sg import *
load_all(); env, bf = scene_files()
CABS = {'purplefield': 'CAB-630162b8313d75ec400c5b8ffde61b20', 'forest': 'CAB-104e1daf2638d34e8bd88d2321e22b17',
        'mistylake': 'CAB-0d7e231c851dc2e887e158faae09ee95', 'mountains': 'CAB-3e53e431159b3ed5d976f77634375c55'}
SKY = {'FS002_Day_Sunless': 'assets/sky/day.webp', 'mountainsskybox': 'assets/sky/sunset.webp'}
rgb = lambda c: [round(c['r'], 4), round(c['g'], 4), round(c['b'], 4)]
out = {}
for t, cab in CABS.items():
    sf = REG[cab]; sc = Scene(bf, sf); e = {}
    for o in sf.objects.values():
        if o.type.name != 'RenderSettings': continue
        d = o.read_typetree()
        e['fog'] = {'on': bool(d['m_Fog']), 'color': rgb(d['m_FogColor']), 'density': round(d['m_FogDensity'], 5)}
        e['ambient'] = {'mode': d['m_AmbientMode'], 'sky': rgb(d['m_AmbientSkyColor']), 'equator': rgb(d['m_AmbientEquatorColor']),
                        'ground': rgb(d['m_AmbientGroundColor']), 'intensity': round(d['m_AmbientIntensity'], 3)}
        r = resolve(sf, bf, d['m_SkyboxMaterial']['m_FileID'], d['m_SkyboxMaterial']['m_PathID'])
        if r is not None:
            md = r.read_typetree(); sp = md['m_SavedProperties']
            fl = dict(sp['m_Floats']); cl = dict(sp['m_Colors']); img = None
            for n, te in sp['m_TexEnvs']:
                if n == '_MainTex' and te['m_Texture']['m_PathID']:
                    img = resolve(r.assets_file, bf, te['m_Texture']['m_FileID'], te['m_Texture']['m_PathID']).read().m_Name
            e['sky'] = {'image': SKY.get(img), 'tint': rgb(cl.get('_Tint', {'r': .5, 'g': .5, 'b': .5})), 'exposure': fl.get('_Exposure', 1), 'rotation': fl.get('_Rotation', 0)}
    best = None
    for pid, o in sf.objects.items():
        if o.type.name != 'Light': continue
        d = o.read_typetree()
        if d['m_Type'] != 1 or not d['m_Enabled']: continue
        M = sc.go_world(d['m_GameObject']['m_PathID']); f = M[:3, :3] @ [0, 0, 1]
        if best is None or d['m_Intensity'] > best['intensity']:
            # unity light travels along +z; three.js is x-mirrored; store the direction TOWARDS the light in three space
            # mask: the layers it lights (the results screen's fumo is on layer 11, RenderT)
            best = {'dir': [round(float(f[0]), 4), round(float(-f[1]), 4), round(float(-f[2]), 4)], 'color': rgb(d['m_Color']), 'intensity': round(d['m_Intensity'], 3),
                    'mask': d['m_CullingMask']['m_Bits'] & 0xffffffff}
    e['sun'] = best
    out[t] = e
print(json.dumps(out, indent=1))
