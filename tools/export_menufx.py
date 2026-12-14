#!/usr/bin/env python3
"""Export the particle systems of the menu backdrop ("render" scene) for js/particles.js.

The scene's ParticlesActivator turns on, at the default particle quality, two systems of falling leaves
("Leaves", "Leaves (1)": maple-leaf billboards recoloured green, Particles/Standard Unlit in Cutout mode with
its Color mode) and "lightbeams": five light shafts, each a system of huge, faint haze billboards (material
Dust, Fade mode) with a child system of long stretched streaks (material SunRay, Additive). The main
"SunLight" shaft sits outside that group and is always on.

usage (from the folder that holds the extracted game, like the other tools):
  export_menufx.py <out dir>   e.g. games/fumoracing/assets/tracks/menu

Writes
  fx.json        the systems. Each has its world matrix in three.js space (column-major, Unity's with x
                 mirrored); vectors in the system's own space are mirrored the same way (x negated), so the
                 simulation runs in local space and the matrix places it. Colours as Unity stores them
                 (gamma space); angles in radians.
  fx/<texture>.webp
"""
import sys, os, json
import numpy as np
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from usc import *  # noqa: F401,F403
from sg import Scene

RENDER = 'CAB-5bca408e46c53ec8082ce7c4fc3a104f'
S3 = np.diag([-1.0, 1.0, 1.0, 1.0])
RENDER_MODES = {0: 'billboard', 1: 'stretch', 2: 'horizontal', 3: 'vertical', 4: 'mesh'}
# Particles/Standard blend modes (_Mode)
BLEND = {0: 'opaque', 1: 'cutout', 2: 'fade', 3: 'transparent', 4: 'additive', 5: 'subtractive', 6: 'modulate'}
COLOR_MODES = {0: 'multiply', 1: 'additive', 2: 'subtractive', 3: 'overlay', 4: 'color', 5: 'difference'}


def r(x, n=5):
    return round(float(x), n)


def vec(d, mirror=True):
    return [r(-d['x'] if mirror else d['x']), r(d['y']), r(d['z'])]


def rgba(c):
    return [r(c[k]) for k in 'rgba']


def minmax(m, what):
    """a MinMaxCurve: constants only (0: constant, 3: random between two constants)"""
    st = m['minMaxState']
    if st == 0:
        return [r(m['scalar'])] * 2
    if st == 3:
        return sorted([r(m['minScalar']), r(m['scalar'])])
    raise ValueError('%s: curve mode %d not handled' % (what, st))


def gradient(g):
    n_c, n_a = g['m_NumColorKeys'], g['m_NumAlphaKeys']
    return {'mode': g.get('m_Mode', 0),
            'color': [[r(g['ctime%d' % i] / 65535, 4), [r(g['key%d' % i][c]) for c in 'rgb']] for i in range(n_c)],
            'alpha': [[r(g['atime%d' % i] / 65535, 4), r(g['key%d' % i]['a'])] for i in range(n_a)]}


def min_max_gradient(g, what):
    st = g['minMaxState']
    if st == 0:
        return {'color': rgba(g['maxColor'])}
    if st in (1, 4):   # a gradient over the lifetime / a random colour from a gradient
        return {'gradient': gradient(g['maxGradient'])}
    raise ValueError('%s: gradient mode %d not handled' % (what, st))


def main():
    out_dir = sys.argv[1]
    os.makedirs(os.path.join(out_dir, 'fx'), exist_ok=True)
    load_all()
    sf = REG[RENDER]
    S = Scene(None, sf)
    systems, textures = [], {}
    for pid, o in sorted(sf.objects.items()):
        if o.type.name != 'ParticleSystem':
            continue
        P = o.read_typetree(); g = P['m_GameObject']['m_PathID']
        if not S.active_in_hierarchy(g):
            continue
        _, ro = S.comp(g, 'ParticleSystemRenderer')
        R = ro.read_typetree()
        if not R['m_Enabled']:
            continue
        I, Sh, E = P['InitialModule'], P['ShapeModule'], P['EmissionModule']
        V, C, Rot = P['VelocityModule'], P['ColorModule'], P['RotationModule']
        assert P['moveWithTransform'] == 0, 'local simulation space expected'
        assert Sh['type'] == 5 and Sh['placementMode'] == 0, 'box volume shape expected'
        assert not E['m_Bursts'] and E['rateOverDistance']['scalar'] == 0
        for m in ('SizeModule', 'NoiseModule', 'ForceModule', 'UVModule', 'CollisionModule', 'TrailModule', 'LimitVelocityModule', 'InheritVelocityModule', 'ExternalForcesModule', 'SubModule', 'LightsModule', 'ClampVelocityModule', 'SizeBySpeedModule', 'RotationBySpeedModule', 'ColorBySpeedModule'):
            assert not (m in P and P[m].get('enabled')), m + ' not handled'
        assert not Sh['randomDirectionAmount'] and not Sh['sphericalDirectionAmount'] and not Sh['randomPositionAmount']
        assert Sh['m_Rotation'] == {'x': 0.0, 'y': 0.0, 'z': 0.0}

        W = S.go_world(g)
        scale = np.linalg.norm(W[:3, :3], axis=0)
        # Hierarchy scaling: the whole transform scales the system, its particle sizes included; Local scaling:
        # only the system's own scale (the leaves have no parent scale, so their matrix is the same)
        if P['scalingMode'] == 1:
            T = S.tf[S.go_tf[g]]
            assert np.allclose(scale, T['s'], atol=1e-4), 'Local scaling under a scaled parent not handled'
        assert np.allclose(scale, scale[0], atol=1e-4), 'non-uniform scale not handled'
        M3 = S3 @ W @ S3

        mats = []
        for m in R['m_Materials']:
            mo = resolve(sf, None, m['m_FileID'], m['m_PathID'])
            md = mo.read_typetree(); props = md['m_SavedProperties']
            fl, co = dict(props['m_Floats']), dict(props['m_Colors'])
            tex = None
            for k, v in props['m_TexEnvs']:
                if k == '_MainTex' and v['m_Texture']['m_PathID']:
                    tex = resolve(mo.assets_file, None, v['m_Texture']['m_FileID'], v['m_Texture']['m_PathID'])
            tname = None
            if tex is not None:
                t = tex.read(); tname = t.m_Name
                if tname not in textures:
                    textures[tname] = {'size': [t.m_Width, t.m_Height], 'filter': t.m_TextureSettings.m_FilterMode, 'aniso': t.m_TextureSettings.m_Aniso, 'wrap': t.m_TextureSettings.m_WrapU}
                    t.image.convert('RGBA').save(os.path.join(out_dir, 'fx', tname + '.webp'), 'WEBP', quality=90, alpha_quality=95, method=6)
            mats.append({'name': md['m_Name'], 'blend': BLEND[int(fl['_Mode'])], 'colorMode': COLOR_MODES[int(fl.get('_ColorMode', 0))],
                         'cutoff': r(fl['_Cutoff']), 'cull': int(fl.get('_Cull', 2)), 'color': rgba(co['_Color']), 'texture': tname,
                         'softParticles': bool(fl.get('_SoftParticlesEnabled', 0)), 'queue': md.get('m_CustomRenderQueue')})
        assert len(mats) == 1

        systems.append({
            'name': S.path(g), 'matrix': [r(x, 6) for x in M3.T.flatten()], 'scale': r(scale[0], 6),
            'simSpeed': r(P['simulationSpeed']), 'duration': r(P['lengthInSec']), 'looping': bool(P['looping']), 'prewarm': bool(P['prewarm']),
            'lifetime': minmax(I['startLifetime'], 'lifetime'), 'speed': minmax(I['startSpeed'], 'speed'), 'size': minmax(I['startSize'], 'size'),
            'rotation': minmax(I['startRotation'], 'rotation'), 'gravity': minmax(I['gravityModifier'], 'gravity'),
            'color': min_max_gradient(I['startColor'], 'startColor'), 'maxParticles': I['maxNumParticles'],
            'rate': minmax(E['rateOverTime'], 'rate'),
            # box: centre and size in the system's space; particles leave along its +z
            'shape': {'type': 'box', 'center': vec(Sh['m_Position']), 'size': vec(Sh['m_Scale'], mirror=False)},
            'velocity': {'xyz': [minmax(V[a], 'velocity') for a in 'xyz'], 'world': bool(V['inWorldSpace'])} if V['enabled'] else None,
            'rotationOverLifetime': minmax(Rot['curve'], 'rotation over lifetime') if Rot['enabled'] else None,
            'colorOverLifetime': min_max_gradient(C['gradient'], 'colorOverLifetime') if C['enabled'] else None,
            'renderer': {'mode': RENDER_MODES[R['m_RenderMode']], 'alignment': R['m_RenderAlignment'], 'sortMode': R['m_SortMode'],
                         'minParticleSize': r(R['m_MinParticleSize']), 'maxParticleSize': r(R['m_MaxParticleSize']),
                         'lengthScale': r(R['m_LengthScale']), 'velocityScale': r(R['m_VelocityScale']), 'cameraVelocityScale': r(R['m_CameraVelocityScale']),
                         'pivot': vec(R['m_Pivot'], mirror=False), 'freeformStretching': bool(R['m_FreeformStretching']),
                         'applyActiveColorSpace': bool(R['m_ApplyActiveColorSpace'])},
            'material': mats[0]})
        # x mirrored: a velocity in the system's space
        if systems[-1]['velocity']:
            systems[-1]['velocity']['xyz'][0] = sorted([-v for v in systems[-1]['velocity']['xyz'][0]])
    json.dump({'gravity': -9.81, 'textures': textures, 'systems': systems}, open(os.path.join(out_dir, 'fx.json'), 'w'), indent=1)
    print('wrote', len(systems), 'systems,', len(textures), 'textures')


if __name__ == '__main__':
    main()
