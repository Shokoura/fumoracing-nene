#!/usr/bin/env python3
"""Export the 3D backdrop of the selection scene for js/selbg.js.

The selection screen's canvas has its own background image turned off: what shows behind the panels is the
scene's camera looking at a tinted sprite ("Square", the VideoBackground sprite), with two slow particle
systems of big purple smoke puffs rising from the bottom corners, lit by the scene's two directional lights
and its trilight ambient.

usage (from the folder that holds the extracted game, like the other tools):
  export_selbg.py <out dir> [<texture dir>]   e.g. games/fumoracing/assets/ui games/fumoracing/assets/fx

Writes
  selbg.json     camera, sprite, lights, ambient and the smoke systems (positions and directions in three.js
                 space: Unity's with x mirrored; colours as Unity stores them, in gamma space)
  <texture dir>/tsmoke.webp   the smoke flipbook (9 x 9 frames), shared with Winter Misty Lake's chimney smoke
                 (export_fx.py); default <out dir>/../fx, kept if there
"""
import sys, os, json
import numpy as np
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from usc import *  # noqa: F401,F403
from sg import Scene

SELECTION = 'CAB-5e43c37aedd5f1668cc0cf68a4e47045'


def rot(q, v):
    x, y, z, w = q; u = np.array([x, y, z]); v = np.array(v, float)
    return 2 * np.dot(u, v) * u + (w * w - np.dot(u, u)) * v + 2 * w * np.cross(u, v)


def three(v):  # Unity -> three.js space (x mirrored)
    return [round(-float(v[0]), 5), round(float(v[1]), 5), round(float(v[2]), 5)]


def rgba(c, n=4):
    return [round(c[k], 5) for k in 'rgba'[:n]]


def curve_keys(c):
    return [[round(k['time'], 4), round(k['value'], 4)] for k in c['m_Curve']]


def gradient(g):
    n_c, n_a = g['m_NumColorKeys'], g['m_NumAlphaKeys']
    return {'color': [[round(g[f'ctime{i}'] / 65535, 4), rgba(g[f'key{i}'], 3)] for i in range(n_c)],
            'alpha': [[round(g[f'atime{i}'] / 65535, 4), round(g[f'key{i}']['a'], 4)] for i in range(n_a)]}


def main():
    out_dir = sys.argv[1]
    tex_dir = sys.argv[2] if len(sys.argv) > 2 else os.path.join(out_dir, '..', 'fx')
    os.makedirs(tex_dir, exist_ok=True)
    load_all()
    sf = REG[SELECTION]
    S = Scene(None, sf)
    named = {}
    for g, G in S.go.items():
        named.setdefault(G['name'], g)

    def comp(name, typ):
        g = named[name]
        for c in S.go[g]['comps']:
            o = sf.objects[c]
            if o.type.name == typ:
                return o.read_typetree()
        raise KeyError((name, typ))

    def tf(name):
        return S.tf[S.go_tf[named[name]]]

    out = {}
    cam = comp('Camera', 'Camera'); t = tf('Camera')
    out['camera'] = {'pos': three(t['p']), 'dir': three(rot(t['q'], (0, 0, 1))), 'up': three(rot(t['q'], (0, 1, 0))),
                     'fov': round(cam['field of view'], 4), 'near': round(cam['near clip plane'], 4), 'far': cam['far clip plane'],
                     'clear': rgba(cam['m_BackGroundColor'], 3), 'clearFlags': cam['m_ClearFlags'], 'hdr': bool(cam['m_HDR'])}

    spr = comp('Square', 'SpriteRenderer'); t = tf('Square')
    so = resolve(sf, None, spr['m_Sprite']['m_FileID'], spr['m_Sprite']['m_PathID']).read_typetree()
    ppu = so['m_PixelsToUnits']
    out['sprite'] = {'sprite': so['m_Name'], 'pos': three(t['p']), 'scale': list(t['s'][:2]),
                     'size': [round(so['m_Rect']['width'] / ppu, 4), round(so['m_Rect']['height'] / ppu, 4)],
                     'pivot': [so['m_Pivot']['x'], so['m_Pivot']['y']], 'color': rgba(spr['m_Color'])}

    out['lights'] = []
    for name in ('Directional Light', 'Directional Light (1)'):
        L = comp(name, 'Light'); t = tf(name)
        out['lights'].append({'dir': three(rot(t['q'], (0, 0, 1))), 'color': rgba(L['m_Color'], 3), 'intensity': round(L['m_Intensity'], 4)})

    for pid, o in sf.objects.items():
        if o.type.name == 'RenderSettings':
            d = o.read_typetree()
            out['ambient'] = {'mode': d['m_AmbientMode'], 'sky': rgba(d['m_AmbientSkyColor'], 3), 'equator': rgba(d['m_AmbientEquatorColor'], 3),
                              'ground': rgba(d['m_AmbientGroundColor'], 3), 'intensity': d['m_AmbientIntensity']}

    systems = []
    for name in ('Particle System', 'Particle System (1)'):
        P = comp(name, 'ParticleSystem'); R = comp(name, 'ParticleSystemRenderer'); t = tf(name)
        mo = resolve(sf, None, R['m_Materials'][0]['m_FileID'], R['m_Materials'][0]['m_PathID'])
        md = mo.read_typetree(); props = md['m_SavedProperties']
        tex = None
        for k, v in props['m_TexEnvs']:
            if k == '_MainTex':
                tex = resolve(mo.assets_file, None, v['m_Texture']['m_FileID'], v['m_Texture']['m_PathID'])
        I, Sh, E, U, C = P['InitialModule'], P['ShapeModule'], P['EmissionModule'], P['UVModule'], P['ColorModule']
        systems.append({
            'name': name, 'pos': three(t['p']), 'axis': three(rot(t['q'], (0, 0, 1))),
            'simSpeed': P['simulationSpeed'], 'duration': P['lengthInSec'], 'looping': bool(P['looping']), 'prewarm': bool(P['prewarm']),
            'lifetime': I['startLifetime']['scalar'], 'speed': I['startSpeed']['scalar'], 'size': I['startSize']['scalar'],
            'color': rgba(I['startColor']['maxColor']), 'rate': E['rateOverTime']['scalar'],
            'shape': {'type': Sh['type'], 'angle': Sh['angle'], 'radius': Sh['radius']['value'], 'thickness': Sh['radiusThickness']},
            'colorOverLifetime': gradient(C['gradient']['maxGradient']) if C['enabled'] else None,
            'tiles': [U['tilesX'], U['tilesY']] if U['enabled'] else None,
            'frameOverTime': {'scalar': U['frameOverTime']['scalar'], 'keys': curve_keys(U['frameOverTime']['maxCurve'])} if U['enabled'] else None,
            'maxParticleSize': R['m_MaxParticleSize'], 'sortMode': R['m_SortMode'], 'sortingOrder': R['m_SortingOrder'],
            'material': {'name': md['m_Name'], 'color': rgba(dict(props['m_Colors'])['_Color']),
                         'floats': {k: v for k, v in props['m_Floats'] if k in ('_Mode', '_SrcBlend', '_DstBlend', '_Glossiness', '_Metallic', '_LightingEnabled', '_SpecularHighlights')},
                         'texture': tex.read_typetree()['m_Name'] if tex else None}})
        if tex is not None and not os.path.exists(os.path.join(tex_dir, 'tsmoke.webp')):
            im = tex.read().image.convert('RGBA')
            im.save(os.path.join(tex_dir, 'tsmoke.webp'), 'WEBP', quality=82, alpha_quality=90, method=6)
    out['smoke'] = systems
    json.dump(out, open(os.path.join(out_dir, 'selbg.json'), 'w'), indent=1)
    print(json.dumps(out)[:600])


if __name__ == '__main__':
    main()
