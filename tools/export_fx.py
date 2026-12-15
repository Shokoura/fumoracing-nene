#!/usr/bin/env python3
"""Export the Shuriken particle systems of a scene for js/particles.js.

The systems are the ones the scene shows at the default particle quality: its ParticlesActivator
(QualityActivator on video_particlequality, default 0) turns them on.
  menu        two systems of falling leaves and "lightbeams": five light shafts, each a system of huge, faint
              haze billboards (material Dust, Fade mode) with a child system of long stretched streaks (SunRay,
              Additive); the main "SunLight" shaft sits outside that group and is always on.
  forest      the same sun beams (Particles/SunBeams) and falling leaves (Particles/Leaves) along the circuit.
  mistylake   "Fogs": big drifting fog billboards (material Dust) over the lake, and the smoke of Cirno's
              house (SmokeFX: Particles/Standard Surface, lit, a 9x9 flipbook).
  mountains   falling leaves (LeavesQuality) and the waterfalls' spray (WaterParticles: Dust haze, and the lit
              Splash and Splash2 materials, some as stretched streaks).
  purplefield none (an empty list).

usage (from the folder that holds the extracted game, like the other tools):
  export_fx.py <scene> <out dir> [<texture dir>]
  e.g. export_fx.py forest games/fumoracing/assets/tracks/forest games/fumoracing/assets/fx

Writes
  <out dir>/fx.json   the systems. Each has its world matrix in three.js space (column-major, Unity's with x
                      mirrored); vectors in the system's own space are mirrored the same way (x negated), so the
                      simulation runs in local space and the matrix places it. Colours as Unity stores them
                      (gamma space); angles in radians; curves as Unity keys [time, value, inSlope, outSlope].
  <texture dir>/<texture>.webp   the textures, shared by the scenes (default: <out dir>/../../fx); one already
                      there is kept
"""
import sys, os, json, hashlib
import numpy as np
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from usc import *  # noqa: F401,F403
from sg import Scene

SCENES = {'menu': 'CAB-5bca408e46c53ec8082ce7c4fc3a104f', 'forest': 'CAB-104e1daf2638d34e8bd88d2321e22b17',
          'mistylake': 'CAB-0d7e231c851dc2e887e158faae09ee95', 'mountains': 'CAB-3e53e431159b3ed5d976f77634375c55',
          'purplefield': 'CAB-630162b8313d75ec400c5b8ffde61b20'}
S3 = np.diag([-1.0, 1.0, 1.0, 1.0])
RENDER_MODES = {0: 'billboard', 1: 'stretch', 2: 'horizontal', 3: 'vertical', 4: 'mesh'}
# Particles/Standard blend modes (_Mode)
BLEND = {0: 'opaque', 1: 'cutout', 2: 'fade', 3: 'transparent', 4: 'additive', 5: 'subtractive', 6: 'modulate'}
COLOR_MODES = {0: 'multiply', 1: 'additive', 2: 'subtractive', 3: 'overlay', 4: 'color', 5: 'difference'}
SHAPES = {0: 'sphere', 2: 'hemisphere', 5: 'box'}
UNHANDLED = ('NoiseModule', 'ForceModule', 'CollisionModule', 'TrailModule', 'LimitVelocityModule', 'ClampVelocityModule',
             'InheritVelocityModule', 'ExternalForcesModule', 'SubModule', 'LightsModule', 'SizeBySpeedModule',
             'RotationBySpeedModule', 'ColorBySpeedModule', 'LifetimeByEmitterSpeedModule', 'TriggerModule', 'CustomDataModule')


def r(x, n=5):
    return round(float(x), n)


def vec(d, mirror=True):
    return [r(-d['x'] if mirror else d['x']), r(d['y']), r(d['z'])]


def rgba(c):
    return [r(c[k]) for k in 'rgba']


def minmax(m, what):
    """a MinMaxCurve of constants (0: constant, 3: random between two constants) as [min, max]"""
    st = m['minMaxState']
    if st == 0:
        return [r(m['scalar'])] * 2
    if st == 3:
        return sorted([r(m['minScalar']), r(m['scalar'])])
    raise ValueError('%s: curve mode %d not handled' % (what, st))


def curve(m, what):
    """a MinMaxCurve over the particle's normalised age: {'const': v} or {'scalar': s, 'keys': [[t, v, in, out]]}"""
    st = m['minMaxState']
    if st == 0:
        return {'const': r(m['scalar'])}
    if st == 1:
        keys = m['maxCurve']['m_Curve']
        assert all(k.get('weightedMode', 0) == 0 for k in keys), what + ': weighted keys not handled'
        return {'scalar': r(m['scalar']), 'keys': [[r(k['time'], 4), r(k['value']), r(k['inSlope']), r(k['outSlope'])] for k in keys]}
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


def apply_particle_quality(S, sf, value=0):
    """the scene's QualityActivator on video_particlequality: its SetActive calls for the given option value"""
    for pid, o in sf.objects.items():
        if o.type.name != 'MonoBehaviour':
            continue
        try:
            d = o.read_typetree()
        except Exception:
            continue
        if d.get('_optionKey') != 'video_particlequality' or '_actions' not in d:
            continue
        for c in d['_actions'][value]['onTrue']['m_PersistentCalls']['m_Calls']:
            t = c['m_Target']['m_PathID']
            if c['m_MethodName'] == 'SetActive' and t in S.go:
                S.go[t]['active'] = bool(c['m_Arguments']['m_BoolArgument'])


def system_matrix(S, g, scaling):
    """the matrix that places the simulation: Hierarchy scaling (0) takes the whole world transform, Local (1)
    the world position and rotation with only the system's own scale"""
    W = S.go_world(g)
    if scaling == 0:
        return W
    assert scaling == 1, 'Shape scaling mode not handled'
    R = W[:3, :3] / np.linalg.norm(W[:3, :3], axis=0)
    M = np.eye(4); M[:3, :3] = R * np.array(S.tf[S.go_tf[g]]['s']); M[:3, 3] = W[:3, 3]
    return M


def main():
    scene, out_dir = sys.argv[1], sys.argv[2]
    tex_dir = sys.argv[3] if len(sys.argv) > 3 else os.path.join(out_dir, '..', '..', 'fx')
    os.makedirs(tex_dir, exist_ok=True)
    load_all()
    sf = REG[SCENES[scene]]
    S = Scene(None, sf)
    apply_particle_quality(S, sf)
    systems, textures = [], {}

    def texture(mo, v):
        if not v['m_Texture']['m_PathID']:
            return None
        assert v['m_Scale'] == {'x': 1.0, 'y': 1.0} and v['m_Offset'] == {'x': 0.0, 'y': 0.0}
        t = resolve(mo.assets_file, None, v['m_Texture']['m_FileID'], v['m_Texture']['m_PathID']).read()
        name = t.m_Name
        if name not in textures:
            img = t.image.convert('RGBA')
            textures[name] = {'size': [t.m_Width, t.m_Height], 'filter': t.m_TextureSettings.m_FilterMode, 'aniso': t.m_TextureSettings.m_Aniso,
                              'wrap': t.m_TextureSettings.m_WrapU, 'md5': hashlib.md5(img.tobytes()).hexdigest()[:12]}
            path = os.path.join(tex_dir, name + '.webp')
            if not os.path.exists(path):   # kept if there (tsmoke.webp is shared with export_selbg.py)
                img.save(path, 'WEBP', quality=90, alpha_quality=95, method=6)
        return name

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
        V, C, Rot, Sz, UV = P['VelocityModule'], P['ColorModule'], P['RotationModule'], P['SizeModule'], P['UVModule']
        name = S.path(g)
        assert P['moveWithTransform'] == 0, name + ': local simulation space expected'
        assert not E['m_Bursts'] and E['rateOverDistance']['scalar'] == 0
        for m in UNHANDLED:
            assert not (m in P and P[m].get('enabled')), name + ': ' + m + ' not handled'
        assert not I['size3D'] and not I['rotation3D'] and not I['randomizeRotationDirection']
        assert minmax(P['startDelay'], 'delay') == [0, 0] if isinstance(P.get('startDelay'), dict) else not P.get('startDelay')
        assert R['m_RenderAlignment'] == 0 and R['m_Pivot'] == {'x': 0.0, 'y': 0.0, 'z': 0.0} and R['m_Flip'] == {'x': 0.0, 'y': 0.0, 'z': 0.0}
        assert R['m_SortMode'] == 0 and R['m_NormalDirection'] == 1.0

        # the shape the particles start from, in the system's space
        if not Sh['enabled']:
            shape = {'type': 'point'}   # from the system's origin, along its +z
        else:
            assert Sh['type'] in SHAPES and Sh['placementMode'] == 0, '%s: shape %d not handled' % (name, Sh['type'])
            assert not Sh['randomDirectionAmount'] and not Sh['sphericalDirectionAmount'] and not Sh['randomPositionAmount'] and not Sh['alignToDirection']
            assert Sh['m_Rotation'] == {'x': 0.0, 'y': 0.0, 'z': 0.0}
            if Sh['type'] == 5:   # a box: particles leave along its +z
                shape = {'type': 'box', 'center': vec(Sh['m_Position']), 'size': vec(Sh['m_Scale'], mirror=False)}
            else:                 # a sphere / hemisphere (the half towards +z): particles leave outwards
                assert Sh['radius']['mode'] == 0 and Sh['arc']['value'] == 360
                shape = {'type': SHAPES[Sh['type']], 'center': vec(Sh['m_Position']), 'scale': vec(Sh['m_Scale'], mirror=False),
                         'radius': r(Sh['radius']['value']), 'thickness': r(Sh['radiusThickness'])}

        M = system_matrix(S, g, P['scalingMode'])
        scale = np.linalg.norm(M[:3, :3], axis=0)
        if not np.allclose(scale, scale[0], rtol=1e-3):
            print('  note: %s has a non-uniform scale %s; particle sizes use its mean' % (name, np.round(scale, 4)))
        M3 = S3 @ M @ S3

        mats = []
        for m in R['m_Materials']:
            mo = resolve(sf, None, m['m_FileID'], m['m_PathID'])
            md = mo.read_typetree(); props = md['m_SavedProperties']
            fl, co, tx = dict(props['m_Floats']), dict(props['m_Colors']), dict(props['m_TexEnvs'])
            sh = resolve(mo.assets_file, None, md['m_Shader']['m_FileID'], md['m_Shader']['m_PathID']).read().m_ParsedForm.m_Name
            assert sh in ('Particles/Standard Unlit', 'Particles/Standard Surface'), sh
            kw = md.get('m_ValidKeywords') or md.get('m_ShaderKeywords') or []
            if isinstance(kw, str):
                kw = kw.split()
            lit = sh == 'Particles/Standard Surface' and bool(fl.get('_LightingEnabled', 1))
            fade = '_FADING_ON' in kw and bool(fl.get('_CameraFadingEnabled', 0))
            mats.append({
                'name': md['m_Name'], 'shader': sh, 'blend': BLEND[int(fl['_Mode'])], 'colorMode': COLOR_MODES[int(fl.get('_ColorMode', 0))],
                'cutoff': r(fl['_Cutoff']), 'cull': int(fl.get('_Cull', 2)), 'color': rgba(co['_Color']), 'texture': texture(mo, tx['_MainTex']),
                'queue': md.get('m_CustomRenderQueue'),
                # Particles/Standard Surface: Standard lighting (metallic workflow); its normal map is not used here
                'lit': {'metallic': r(fl['_Metallic']), 'smoothness': r(fl['_Glossiness'])} if lit else None,
                'emission': {'color': rgba(co['_EmissionColor']), 'texture': texture(mo, tx['_EmissionMap'])} if '_EMISSION' in kw else None,
                # camera fading: alpha *= saturate((eye depth - near) / (far - near))
                'cameraFade': [r(fl['_CameraNearFadeDistance']), r(fl['_CameraFarFadeDistance'])] if fade else None,
            })
        assert len(mats) == 1

        uv = None
        if UV['enabled']:
            assert UV['mode'] == 0 and UV['timeMode'] == 0 and UV['animationType'] == 0 and minmax(UV['startFrame'], 'startFrame') == [0, 0]
            assert not UV['flipU'] and not UV['flipV']
            uv = {'tiles': [UV['tilesX'], UV['tilesY']], 'frameOverTime': curve(UV['frameOverTime'], 'frameOverTime'), 'cycles': r(UV['cycles'])}
        if V['enabled']:
            for k in ('orbitalX', 'orbitalY', 'orbitalZ', 'radial'):
                assert minmax(V[k], k) == [0, 0], name + ': ' + k
            assert minmax(V['speedModifier'], 'speedModifier') == [1, 1]
        if Sz['enabled']:
            assert not Sz['separateAxes']

        s = {
            'name': name, 'matrix': [r(x, 6) for x in M3.T.flatten()], 'scale': r(scale.mean(), 6),
            'simSpeed': r(P['simulationSpeed']), 'duration': r(P['lengthInSec']), 'looping': bool(P['looping']), 'prewarm': bool(P['prewarm']),
            'lifetime': minmax(I['startLifetime'], 'lifetime'), 'speed': minmax(I['startSpeed'], 'speed'), 'size': minmax(I['startSize'], 'size'),
            'rotation': minmax(I['startRotation'], 'rotation'), 'gravity': minmax(I['gravityModifier'], 'gravity'),
            'color': min_max_gradient(I['startColor'], 'startColor'), 'maxParticles': I['maxNumParticles'],
            'rate': minmax(E['rateOverTime'], 'rate'), 'shape': shape,
            'velocity': {'xyz': [minmax(V[a], 'velocity') for a in 'xyz'], 'world': bool(V['inWorldSpace'])} if V['enabled'] else None,
            'rotationOverLifetime': minmax(Rot['curve'], 'rotation over lifetime') if Rot['enabled'] else None,
            'colorOverLifetime': min_max_gradient(C['gradient'], 'colorOverLifetime') if C['enabled'] else None,
            'sizeOverLifetime': curve(Sz['curve'], 'sizeOverLifetime') if Sz['enabled'] else None,
            'uv': uv,
            'renderer': {'mode': RENDER_MODES[R['m_RenderMode']], 'sortingOrder': R['m_SortingOrder'],
                         'minParticleSize': r(R['m_MinParticleSize']), 'maxParticleSize': r(R['m_MaxParticleSize']),
                         'lengthScale': r(R['m_LengthScale']), 'velocityScale': r(R['m_VelocityScale']), 'cameraVelocityScale': r(R['m_CameraVelocityScale']),
                         'applyActiveColorSpace': bool(R['m_ApplyActiveColorSpace'])},
            'material': mats[0]}
        # x mirrored: a velocity in the system's space (or, in world space, in three space)
        if s['velocity']:
            s['velocity']['xyz'][0] = sorted([-v for v in s['velocity']['xyz'][0]])
        systems.append(s)
    json.dump({'gravity': -9.81, 'textures': textures, 'systems': systems}, open(os.path.join(out_dir, 'fx.json'), 'w'), separators=(',', ':'))
    print(scene, 'wrote', len(systems), 'systems,', len(textures), 'textures:', ', '.join(sorted(textures)))


if __name__ == '__main__':
    main()
