"""Decode Unity AnimatorController clips (built players keep them as streamed/dense/constant muscle clips)
into simple curves the web port can evaluate.

A curve is {p: relative path, t: target type, a: attribute, k: [[time, c0, c1, c2, c3], ...]}: on
[time_i, time_i+1) the value is ((c0*x + c1)*x + c2)*x + c3 with x = t - time_i (Unity's streamed format).
"""
import struct, zlib, math
from usc import resolve

TYPE = {1: 'go', 4: 'tf', 114: 'mb', 224: 'rt', 225: 'cg', 23: 'renderer', 212: 'sr'}
_names = []
for base in ('m_Color', 'm_fontColor', 'm_EffectColor', 'm_faceColor', 'm_outlineColor', 'm_TextureColor'):
    _names += [f'{base}.{c}' for c in 'rgba']
for corner in ('topLeft', 'topRight', 'bottomLeft', 'bottomRight'):
    _names += [f'm_fontColorGradient.{corner}.{c}' for c in 'rgba']
for base in ('m_AnchoredPosition', 'm_SizeDelta', 'm_AnchorMin', 'm_AnchorMax', 'm_Pivot', 'm_LocalPosition', 'm_LocalScale',
             'm_LocalEulerAnglesHint', 'm_EffectDistance', 'm_margin', 'm_UVRect'):
    _names += [f'{base}.{c}' for c in 'xyzw']
_names += ['m_Alpha', 'm_IsActive', 'm_Enabled', 'm_FillAmount', 'm_fontSize', 'm_fontSizeBase', 'm_characterSpacing', 'm_wordSpacing',
           'm_lineSpacing', 'm_maxVisibleCharacters', 'm_fontSizeMax', 'm_fontSizeMin', 'm_Sprite', 'm_Interactable', 'm_BlocksRaycasts',
           'm_PixelsPerUnitMultiplier', 'm_UVRect.width', 'm_UVRect.height', 'm_Value', 'm_firstVisibleCharacter']
ATTR = {zlib.crc32(n.encode()): n for n in _names}
TF_ATTR = {1: ('pos', 3), 2: ('rot', 4), 3: ('scale', 3), 4: ('euler', 3)}


def _streamed(words):
    raw = struct.pack('<%dI' % len(words), *words)
    p = 0; frames = []
    while p + 8 <= len(raw):
        t, n = struct.unpack_from('<fi', raw, p); p += 8
        keys = []
        for _ in range(n):
            idx = struct.unpack_from('<i', raw, p)[0]; co = struct.unpack_from('<4f', raw, p + 4); p += 20
            keys.append((idx, co))
        frames.append((t, keys))
    return frames


def _r(x):
    if not math.isfinite(x):
        return 0
    return float('%.5g' % x)


def decode_clip(cd, paths, sprite_key=None):
    mc = cd['m_MuscleClip']; data = mc['m_Clip']['data']
    s_count = data['m_StreamedClip']['curveCount']
    dense = data['m_DenseClip']; d_count = dense['m_CurveCount']
    const = data['m_ConstantClip']['data']
    keys = {}
    for t, ks in _streamed(data['m_StreamedClip']['data']):
        if not math.isfinite(t) and t > 0:
            continue
        tt = -1 if t < -1e30 else _r(t)
        for idx, co in ks:
            keys.setdefault(idx, []).append([tt, _r(co[0]), _r(co[1]), _r(co[2]), _r(co[3])])
    if d_count:
        arr = dense['m_SampleArray']; fr = dense['m_FrameCount']; rate = dense['m_SampleRate']; begin = dense['m_BeginTime']
        for i in range(d_count):
            idx = s_count + i; ks = []
            for f in range(fr):
                v0 = arr[f * d_count + i]; v1 = arr[min(f + 1, fr - 1) * d_count + i]
                ks.append([_r(begin + f / rate), 0, 0, _r((v1 - v0) * rate), _r(v0)])
            keys[idx] = ks
    for i, v in enumerate(const):
        keys[s_count + d_count + i] = [[-1, 0, 0, 0, _r(v)]]
    curves = []; ci = 0
    bc = cd['m_ClipBindingConstant']
    pptr = bc.get('pptrCurveMapping') or []
    for b in bc['genericBindings']:
        typ = TYPE.get(b['typeID'], str(b['typeID']))
        path = paths.get(b['path'], '?%d' % b['path'])
        if b['typeID'] == 4 and b['attribute'] in TF_ATTR:
            nm, cnt = TF_ATTR[b['attribute']]
            for j in range(cnt):
                curves.append({'p': path, 't': typ, 'a': nm + '.' + 'xyzw'[j], 'k': keys.get(ci + j, [])})
            ci += cnt
            continue
        c = {'p': path, 't': typ, 'a': ATTR.get(b['attribute'], b['attribute']), 'k': keys.get(ci, [])}
        if b.get('isPPtrCurve') and sprite_key:
            c['pptr'] = 1
        curves.append(c); ci += 1
    if pptr and sprite_key:
        # PPtr curves (sprite swaps) are keyed by their index into this table
        c_map = [sprite_key(p) for p in pptr]
        for c in curves:
            if c.get('pptr'):
                for k in c['k']:
                    i = int(round(k[4])); k[4] = c_map[i] if 0 <= i < len(c_map) else None
    return {'len': _r(mc['m_StopTime'] - mc['m_StartTime']), 'loop': int(bool(mc.get('m_LoopTime'))), 'curves': curves}


def export_controller(sf, bf, ctrl, rel_paths, sprite_key=None):
    """ctrl: the AnimatorController object; rel_paths: path strings relative to the Animator's GameObject;
    sprite_key(assets_file, pptr) names the sprites of sprite-swap curves"""
    d = ctrl.read_typetree()
    if 'm_AnimationClips' not in d:  # override controller: use its base
        base = resolve(ctrl.assets_file, bf, d['m_Controller']['m_FileID'], d['m_Controller']['m_PathID'])
        return export_controller(sf, bf, base, rel_paths, sprite_key) if base is not None else None
    tos = dict(d['m_TOS']) if isinstance(d['m_TOS'], list) else d['m_TOS']
    paths = {zlib.crc32(p.encode()): p for p in rel_paths}
    paths.update({k: v for k, v in tos.items() if k not in paths})
    paths[0] = ''
    clips = {}
    for c in d['m_AnimationClips']:
        r = resolve(ctrl.assets_file, bf, c['m_FileID'], c['m_PathID'])
        if r is None:
            continue
        cd = r.read_typetree()
        if cd['m_Name'] in clips:
            continue
        try:
            sk = (lambda p, f=r.assets_file: sprite_key(f, p)) if sprite_key else None
            clips[cd['m_Name']] = decode_clip(cd, paths, sk)
        except Exception as e:  # reported, never silent
            print('  clip failed', cd['m_Name'], e)
    # the state that plays when the Animator starts (the layer's default state), by clip name
    default = None
    try:
        sm = d['m_Controller']['m_StateMachineArray'][0]['data']
        st = sm['m_StateConstantArray'][sm['m_DefaultState']]['data']
        name = tos.get(st['m_NameID'])
        default = name
    except Exception:
        pass
    states = {}
    try:
        sm = d['m_Controller']['m_StateMachineArray'][0]['data']
        clip_names = [resolve(ctrl.assets_file, bf, c['m_FileID'], c['m_PathID']).read_typetree()['m_Name'] for c in d['m_AnimationClips']]
        for s in sm['m_StateConstantArray']:
            sd = s['data']; nm = tos.get(sd['m_NameID'])
            bt = sd['m_BlendTreeConstantArray']
            ci = None
            if bt:
                nodes = bt[0]['data']['m_NodeArray']
                if nodes:
                    ci = nodes[0]['data']['m_ClipID']
            states[nm] = {'clip': clip_names[ci] if ci is not None and 0 <= ci < len(clip_names) else None, 'speed': _r(sd.get('m_Speed', 1)),
                          'loop': int(bool(sd.get('m_Loop', 0)))}
    except Exception as e:
        print('  states failed', d['m_Name'], e)
    return {'clips': clips, 'default': default, 'states': states}
