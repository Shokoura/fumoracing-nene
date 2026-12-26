#!/usr/bin/env python3
"""Export the original uGUI canvases (menus, selection, HUD) for js/ui.js.

usage (from the folder that holds the extracted game, like the other tools):
  export_ui.py <out dir> [canvas...]   e.g. games/fumoracing/assets/ui; with canvas names, only those canvases, their
                                       sprites, materials and animators are added to what the folder holds

Writes
  <name>.json     one canvas: reference resolution + node tree (rect transforms, images, TMP texts,
                  masks, layout groups, canvas groups, script fields)
  data.json       the game's ScriptableObjects that the UI reads (characters, vehicles, circuits, cups,
                  music room entries) with their sprites
  lang.json       LeanLocalization phrases (English, Spanish)
  sprites.json    sprite table: key -> [w, h, border l, b, r, t, ppu, has binary-alpha mask variant]
  spr/<key>.png   every sprite referenced by the above
"""
import sys, os, json, re, math
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from usc import *  # noqa: F401,F403  (UnityPy loader shared with the other export tools)
from anim import export_controller

SCENES = {'splash': 'CAB-edf3f39ce0ae464a6a283512940abb73', 'menu2': 'CAB-8326f10f0239423fb572b2090b92a682',
          'selection': 'CAB-5e43c37aedd5f1668cc0cf68a4e47045', 'translations': 'CAB-99cd9c1082e3c0abea588264beb0e690',
          'ceremony': 'CAB-b21d65a8e3c6822e8c0e0dce900aa848'}
CANVASES = [  # out name, ('scene', scene) | ('prefab', container regex) | ('child', name): a prefab the game puts on the HUD, root object name (scenes)
    ('splash', ('scene', 'splash'), 'Canvas'),
    ('menu', ('scene', 'menu2'), 'Canvas'),
    ('selection', ('scene', 'selection'), 'Canvas'),
    ('ceremony', ('scene', 'ceremony'), 'Canvas'),
    ('hud', ('prefab', r'Prefabs/HUD\.prefab$'), None),
    ('globalhud', ('prefab', r'Prefabs/GlobalHUD\.prefab$'), None),
    ('insanity', ('child', 'ReisenInsanity'), None),   # InsanityBehaviour._ui
]
DROP = {'testbg', 'testbg (1)', 'testbg (2)', 'FRConsole', 'testimage',  # editor-only leftovers
        'ReisenInsanity (1)'}  # a vignette the game never switches on
DATA_DIRS = ('Characters', 'Vehicles', 'VehicleStats', 'Items', 'Circuits', 'Cups', 'Skins', 'MusicRoomEntry', 'Music', 'GameModes')
EXTRA_SPRITES = r'^(Icon\d+_\w+|icon_\w+|meiling|miko|remilia|satori|aya|reimuicon|reisenicon|Z_Key_Dark|X_Key_Dark|C_Key_Dark|Space_Key_Dark|Esc_Key_Dark|Enter_Key_Dark|Ctrl_Key_Dark|V_Key_Dark|Arrow_\w+_Key_Dark|XboxOne_[ABXY]|XboxOne_Menu|keyboard\.\w+|xboxcontroller\.\w+|wrongway|itembox\w*|place|laps|time|speed\w*|Knob|arrowdown)$'

load_all()
out_dir = sys.argv[1]
ONLY = sys.argv[2:]
os.makedirs(os.path.join(out_dir, 'spr'), exist_ok=True)


def bundle_of(sf):
    for n, (env, bf) in BUNDLES.items():
        if sf in bf.files.values():
            return bf
    return None


# ------------------------------------------------------------------ sprites
SPR = {}      # (file name, path id) -> key
SPR_META = {}  # key -> [w, h, l, b, r, t, ppu]
USED_KEYS = set()


def sprite_key_of(assets_file, p):
    """sprite key of a PPtr found in an animation clip (sprite swap curves)"""
    o = resolve(assets_file, None, p['m_FileID'], p['m_PathID'])
    return sprite_key(o) if o is not None and o.type.name == 'Sprite' else None


def sprite_key(o):
    k = (o.assets_file.name, o.path_id)
    if k in SPR:
        return SPR[k]
    s = o.read()
    r = s.m_Rect
    w, h = int(round(r.width)), int(round(r.height))
    base = re.sub(r'[^A-Za-z0-9_.-]+', '_', s.m_Name)
    key = base
    if key in USED_KEYS:
        key = f'{base}_{w}x{h}'
        i = 2
        while key in USED_KEYS:
            key = f'{base}_{w}x{h}_{i}'; i += 1
    USED_KEYS.add(key)
    SPR[k] = key
    b = s.m_Border
    SPR_META[key] = [w, h, round(b.x, 2), round(b.y, 2), round(b.z, 2), round(b.w, 2), round(s.m_PixelsToUnits, 2)]
    try:
        save_sprite(full_rect_image(s, w, h), key)
    except Exception as e:  # reported, never silent
        print('sprite failed', key, e)
    return key


def full_rect_image(s, w, h):
    """UnityPy returns the packed (trimmed) texture rect; place it inside the sprite's full rect"""
    from PIL import Image
    im = s.image.convert('RGBA')
    if im.size == (w, h):
        return im
    off = s.m_RD.textureRectOffset
    full = Image.new('RGBA', (w, h), (0, 0, 0, 0))
    full.paste(im, (int(round(off.x)), h - int(round(off.y)) - im.height))
    return full


MATS = {}  # UI material name -> {shader, tex, scale, off, f: floats, c: colours} (mats.json)


def material(mo):
    """records a UI material (scrolling patterns, additive glow) and exports its main texture"""
    name = mo.read().m_Name
    if name in MATS:
        return name
    d = mo.read_typetree(); sf = mo.assets_file
    info = {'shader': None}
    sh = d['m_Shader']
    try:
        r = resolve(sf, None, sh['m_FileID'], sh['m_PathID'])
        info['shader'] = r.read().m_Name if r is not None else None
    except Exception as e:
        print('shader of', name, 'unresolved', e)
    props = d['m_SavedProperties']
    pair = lambda t: (t[0], t[1]) if isinstance(t, (list, tuple)) else (t['first'], t['second'])
    for t in props['m_TexEnvs']:
        k, v = pair(t)
        if k != '_MainTex' or not v['m_Texture']['m_PathID']:
            continue
        to = resolve(sf, None, v['m_Texture']['m_FileID'], v['m_Texture']['m_PathID'])
        if to is None:
            print('texture of', name, 'unresolved'); continue
        tex = to.read(); key = 'tex_' + re.sub(r'[^A-Za-z0-9_.-]+', '_', tex.m_Name)
        if key not in SPR_META:
            img = tex.image.convert('RGBA')
            save_sprite(img, key); SPR_META[key] = [img.width, img.height, 0, 0, 0, 0, 100]
        info['tex'] = key
        info['scale'] = [round(v['m_Scale']['x'], 4), round(v['m_Scale']['y'], 4)]
        info['off'] = [round(v['m_Offset']['x'], 4), round(v['m_Offset']['y'], 4)]
    info['f'] = {pair(t)[0]: round(pair(t)[1], 4) for t in props['m_Floats']}
    info['c'] = {pair(t)[0]: col(pair(t)[1]) for t in props['m_Colors']}
    MATS[name] = info
    return name


ANIMS = {}  # controller name -> decoded clips (anims.json)
MASK_KEYS = set()  # sprites used as Mask graphics: also exported with binary alpha (stencil masks clip at alpha 0.001)


def save_mask_variant(key):
    from PIL import Image
    src = os.path.join(out_dir, 'spr', key + '.webp')
    if not os.path.exists(src):
        return
    a = Image.open(src).convert('RGBA').split()[-1].point(lambda v: 255 if v >= 1 else 0)
    m = Image.new('RGBA', a.size, (255, 255, 255, 0)); m.putalpha(a)
    m.save(os.path.join(out_dir, 'spr', key + '.m.webp'), 'WEBP', lossless=True, method=6)
    SPR_META[key] = SPR_META[key][:7] + [1]


def linear_alpha(im):
    """The game draws its UI in linear colour space, so translucent pixels blend in linear light where a browser blends
    sRGB values. Remaps each pixel's alpha as js/ui.js linAlpha() does for colours: exact for black and for white over
    black, weighted by the pixel's luminance in between."""
    import numpy as np
    from PIL import Image
    a = np.asarray(im, np.float64) / 255.0
    al = a[..., 3]; part = (al > 0) & (al < 1)
    if not part.any(): return im
    L = a[..., 0] * 0.2126 + a[..., 1] * 0.7152 + a[..., 2] * 0.0722
    na = (1 - L) * (1 - np.power(1 - al, 1 / 2.2)) + L * np.power(al, 1 / 2.2)
    out = np.asarray(im).copy()
    out[..., 3] = np.where(part, np.clip(np.round(na * 255), 1, 255), out[..., 3]).astype(np.uint8)
    return Image.fromarray(out, 'RGBA')


def save_sprite(im, key):
    from PIL import Image
    im = im.convert('RGBA')
    if max(im.size) > 1920:
        k = 1920 / max(im.size); im = im.resize((round(im.width * k), round(im.height * k)), Image.LANCZOS)
    im = linear_alpha(im)
    path = os.path.join(out_dir, 'spr', key + '.webp')
    if im.width * im.height <= 360 * 360:
        im.save(path, 'WEBP', lossless=True, method=6)
    else:
        im.save(path, 'WEBP', quality=88, alpha_quality=100, method=6)


def ptr(sf, bf, p):
    if not p or not isinstance(p, dict) or not p.get('m_PathID'):
        return None
    return resolve(sf, bf, p['m_FileID'], p['m_PathID'])


def col(c, nd=4):
    return [round(c['r'], nd), round(c['g'], nd), round(c['b'], nd), round(c['a'], nd)]


def is_white(c):
    return all(abs(x - 1) < 1e-3 for x in c)


def rnd(x):
    return round(x, 2) if isinstance(x, float) else x


# ------------------------------------------------------------------ generic script fields
SKIP = {'m_GameObject', 'm_Script', 'm_Enabled', 'm_EditorHideFlags', 'm_EditorClassIdentifier', 'm_ObjectHideFlags',
        'm_CorrespondingSourceObject', 'm_PrefabInstance', 'm_PrefabAsset', 'm_Name'}


def simple(sf, bf, v, depth=0):
    """script field -> json value (sprites registered, other references named)"""
    if isinstance(v, dict):
        if set(v) == {'m_FileID', 'm_PathID'}:
            o = ptr(sf, bf, v)
            if o is None:
                return None
            t = o.type.name
            if t == 'Sprite':
                return 'spr:' + sprite_key(o)
            try:
                if t == 'MonoBehaviour':
                    d = o.read_typetree()
                    g = ptr(o.assets_file, bf, d.get('m_GameObject'))
                    nm = d.get('m_Name') or (g.read_typetree()['m_Name'] if g else '')
                    return '@' + nm
                if t == 'GameObject':
                    return '@' + o.read_typetree()['m_Name']
                if t in ('Transform', 'RectTransform'):
                    g = ptr(o.assets_file, bf, o.read_typetree()['m_GameObject'])
                    return '@' + (g.read_typetree()['m_Name'] if g else '')
                return t + ':' + str(getattr(o.read(), 'm_Name', ''))
            except Exception:
                return t
        if set(v) == {'r', 'g', 'b', 'a'}:
            return col(v)
        if set(v) <= {'x', 'y', 'z', 'w'} and all(isinstance(x, (int, float)) for x in v.values()):
            return [rnd(v[k]) for k in ('x', 'y', 'z', 'w') if k in v]
        if 'm_PersistentCalls' in v:
            return [[c['m_MethodName'], c['m_Arguments'].get('m_StringArgument') or c['m_Arguments'].get('m_IntArgument') or c['m_Arguments'].get('m_FloatArgument')] for c in v['m_PersistentCalls']['m_Calls']]
        if 'm_Curve' in v or depth > 2:
            return None
        return {k: simple(sf, bf, x, depth + 1) for k, x in v.items() if k not in SKIP}
    if isinstance(v, list):
        if len(v) > 64:
            return None
        return [simple(sf, bf, x, depth + 1) for x in v]
    if isinstance(v, float):
        return rnd(v)
    if isinstance(v, (bytes, bytearray)):
        return None
    return v


def script_fields(sf, bf, d):
    out = {}
    for k, v in d.items():
        if k in SKIP:
            continue
        s = simple(sf, bf, v)
        if s is None or s == {} or s == []:
            continue
        if len(json.dumps(s)) > 900:
            continue
        out[k] = s
    return out


# ------------------------------------------------------------------ canvas tree
FONT_KEYS = {'Alphakind SDF': 'ak', 'Alphakind SDF 2': 'ak2', 'Alphakind SDF Menu': 'akm', 'LiberationSans SDF': 'lib',
             'LiberationSans SDF - Fallback': 'lib', 'commando SDF': 'cmd'}


def build_canvas(sf, bf, root_tf_pid):
    objs = sf.objects
    tfs, gos = {}, {}
    for pid, o in objs.items():
        if o.type.name in ('Transform', 'RectTransform'):
            tfs[pid] = (o.type.name, o.read_typetree())
        elif o.type.name == 'GameObject':
            gos[pid] = o.read_typetree()
    canvas_info = {}

    def rel_paths(tpid, prefix=''):
        out = [prefix] if prefix else []
        for ch in tfs[tpid][1]['m_Children']:
            cp = ch['m_PathID']
            if cp not in tfs:
                continue
            nm = gos[tfs[cp][1]['m_GameObject']['m_PathID']]['m_Name']
            out += rel_paths(cp, (prefix + '/' if prefix else '') + nm)
        return out

    def node(tpid):
        t, d = tfs[tpid]
        g = gos[d['m_GameObject']['m_PathID']]
        n = {'n': g['m_Name']}
        if not g['m_IsActive']:
            n['off'] = 1
        if t == 'RectTransform':
            v = lambda x: [rnd(x['x']), rnd(x['y'])]
            n['r'] = v(d['m_AnchorMin']) + v(d['m_AnchorMax']) + v(d['m_AnchoredPosition']) + v(d['m_SizeDelta']) + v(d['m_Pivot'])
        else:
            p = d['m_LocalPosition']
            n['lp'] = [rnd(p['x']), rnd(p['y']), rnd(p['z'])]
        s = d['m_LocalScale']
        if (round(s['x'], 3), round(s['y'], 3)) != (1, 1):
            n['s'] = [rnd(s['x']), rnd(s['y'])]
        q = d['m_LocalRotation']
        if abs(q['z']) > 1e-4 or abs(q['x']) > 1e-4 or abs(q['y']) > 1e-4:
            # z rotation in degrees (uGUI only rotates around z in these canvases)
            n['z'] = round(math.degrees(2 * math.atan2(q['z'], q['w'])), 2)
            if abs(q['x']) > 1e-3 or abs(q['y']) > 1e-3:
                n['q'] = [rnd(q['x']), rnd(q['y']), rnd(q['z']), rnd(q['w'])]
        scripts = []
        for c in g['m_Component']:
            o = objs.get(c['component']['m_PathID'])
            if o is None:
                continue
            ct = o.type.name
            if ct in ('Transform', 'RectTransform', 'CanvasRenderer'):
                continue
            if ct == 'CanvasGroup':
                cd = o.read_typetree()
                if cd.get('m_Enabled', 1):
                    n['cg'] = rnd(cd['m_Alpha'])
                continue
            if ct == 'Canvas':
                cd = o.read_typetree()
                n['canvas'] = {'sort': cd.get('m_SortingOrder'), 'override': cd.get('m_OverrideSorting'), 'mode': cd.get('m_RenderMode')}
                continue
            if ct == 'Animator':
                cd = o.read_typetree()
                a = ptr(sf, bf, cd.get('m_Controller'))
                if a is not None:
                    nm_ = a.read().m_Name
                    if nm_ not in ANIMS:
                        ANIMS[nm_] = export_controller(sf, bf, a, rel_paths(tpid), sprite_key_of)
                    n['anim'] = nm_
                continue
            if ct == 'AudioSource':
                cd = o.read_typetree()
                a = ptr(sf, bf, cd.get('m_audioClip'))
                n.setdefault('audio', []).append(a.read().m_Name if a else None)
                continue
            if ct == 'Camera':
                cd = o.read_typetree()
                n['camera'] = {'fov': rnd(cd['field of view']), 'near': rnd(cd['near clip plane']), 'far': rnd(cd['far clip plane'])}
                continue
            if ct != 'MonoBehaviour':
                scripts.append([ct, {}])
                continue
            cls, md = script_name(sf, bf, o)
            en = md.get('m_Enabled', 1)
            if cls == 'Image':
                sp = ptr(sf, bf, md['m_Sprite'])
                im = {'s': sprite_key(sp) if sp is not None and sp.type.name == 'Sprite' else None}
                c_ = col(md['m_Color'])
                if not is_white(c_):
                    im['c'] = c_
                if md['m_Type']:
                    im['t'] = md['m_Type']
                if md['m_Type'] == 3:
                    im['fm'] = md['m_FillMethod']; im['fa'] = rnd(md['m_FillAmount']); im['fo'] = md['m_FillOrigin']; im['fc'] = md['m_FillClockwise']
                if md['m_Type'] == 1 and not md.get('m_FillCenter', 1):
                    im['nofill'] = 1
                if md.get('m_PreserveAspect'):
                    im['pa'] = 1
                if abs(md.get('m_PixelsPerUnitMultiplier', 1) - 1) > 1e-3:
                    im['ppum'] = rnd(md['m_PixelsPerUnitMultiplier'])
                mat = ptr(sf, bf, md.get('m_Material'))
                if mat is not None:
                    im['mat'] = material(mat)
                if not en:
                    im['off'] = 1
                if not md.get('m_Maskable', 1):
                    im['nm'] = 1
                n['img'] = im
            elif cls == 'RawImage':
                tex = ptr(sf, bf, md.get('m_Texture'))
                n['raw'] = {'c': col(md['m_Color']), 'tex': tex.read().m_Name if tex else None}
                if not en:
                    n['raw']['off'] = 1
                if not md.get('m_Maskable', 1):
                    n['raw']['nm'] = 1
            elif cls in ('TextMeshProUGUI', 'TextMeshPro'):
                fa = ptr(sf, bf, md['m_fontAsset'])
                fname = fa.read_typetree()['m_Name'] if fa else ''
                tx = {'t': md['m_text'], 'f': FONT_KEYS.get(fname, fname), 'sz': rnd(md['m_fontSize']),
                      'ha': md.get('m_HorizontalAlignment', 2), 'va': md.get('m_VerticalAlignment', 512)}
                if md.get('m_enableAutoSizing'):
                    tx['auto'] = [rnd(md['m_fontSizeMin']), rnd(md['m_fontSizeMax'])]
                fc = col(md['m_fontColor'])
                if not is_white(fc):
                    tx['c'] = fc
                if md.get('m_enableVertexGradient'):
                    gr = md['m_fontColorGradient']
                    tx['g'] = [col(gr['topLeft']), col(gr['topRight']), col(gr['bottomLeft']), col(gr['bottomRight'])]
                if md.get('m_fontStyle'):
                    tx['st'] = md['m_fontStyle']
                for k_, k2 in (('m_characterSpacing', 'cs'), ('m_wordSpacing', 'ws'), ('m_lineSpacing', 'ls')):
                    if md.get(k_):
                        tx[k2] = rnd(md[k_])
                m = md.get('m_margin') or {}
                if any(abs(m.get(k, 0)) > 1e-3 for k in 'xyzw'):
                    tx['m'] = [rnd(m['x']), rnd(m['y']), rnd(m['z']), rnd(m['w'])]
                if not md.get('m_enableWordWrapping', 1):
                    tx['nowrap'] = 1
                if md.get('m_overflowMode'):
                    tx['ovf'] = md['m_overflowMode']
                if not md.get('m_isRichText', 1):
                    tx['plain'] = 1
                if not en:
                    tx['off'] = 1
                if cls == 'TextMeshPro':
                    tx['world'] = 1
                if not md.get('m_Maskable', 1):
                    tx['nm'] = 1
                n['txt'] = tx
            elif cls in ('Mask', 'RectMask2D'):
                if en:
                    n['mask'] = 2 if cls == 'RectMask2D' else (1 if md.get('m_ShowMaskGraphic', 1) else 3)
            elif cls in ('Outline', 'Shadow'):
                n.setdefault('fx', []).append([cls, col(md['m_EffectColor']), [rnd(md['m_EffectDistance']['x']), rnd(md['m_EffectDistance']['y'])]])
            elif cls in ('HorizontalLayoutGroup', 'VerticalLayoutGroup'):
                p_ = md['m_Padding']
                n['lay'] = {'dir': 'h' if cls[0] == 'H' else 'v', 'sp': rnd(md['m_Spacing']), 'pad': [p_['m_Left'], p_['m_Right'], p_['m_Top'], p_['m_Bottom']],
                            'al': md['m_ChildAlignment'], 'cw': md['m_ChildControlWidth'], 'ch': md['m_ChildControlHeight'],
                            'ew': md['m_ChildForceExpandWidth'], 'eh': md['m_ChildForceExpandHeight'], 'rev': md.get('m_ReverseArrangement', 0)}
                if not en:
                    n['lay']['off'] = 1
            elif cls == 'GridLayoutGroup':
                p_ = md['m_Padding']
                n['lay'] = {'dir': 'g', 'pad': [p_['m_Left'], p_['m_Right'], p_['m_Top'], p_['m_Bottom']], 'al': md['m_ChildAlignment'],
                            'cell': [rnd(md['m_CellSize']['x']), rnd(md['m_CellSize']['y'])], 'sp': [rnd(md['m_Spacing']['x']), rnd(md['m_Spacing']['y'])],
                            'corner': md['m_StartCorner'], 'axis': md['m_StartAxis'], 'con': md['m_Constraint'], 'cc': md['m_ConstraintCount']}
            elif cls == 'ContentSizeFitter':
                n['fit'] = [md['m_HorizontalFit'], md['m_VerticalFit']]
            elif cls == 'LayoutElement':
                n['le'] = {k[2:]: rnd(v) for k, v in md.items() if k in ('m_IgnoreLayout', 'm_MinWidth', 'm_MinHeight', 'm_PreferredWidth', 'm_PreferredHeight', 'm_FlexibleWidth', 'm_FlexibleHeight')}
            elif cls == 'CanvasScaler':
                canvas_info['ref'] = [rnd(md['m_ReferenceResolution']['x']), rnd(md['m_ReferenceResolution']['y'])]
                canvas_info['match'] = rnd(md['m_MatchWidthOrHeight']); canvas_info['mode'] = md['m_UiScaleMode']
            elif cls in ('GraphicRaycaster', 'LeanLocalizedTextMeshProUGUI', 'LeanLocalizedTextMeshPro', 'LeanLocalizedPrompt'):
                if cls != 'GraphicRaycaster' and md.get('translationName'):
                    n['tr'] = md['translationName']
                    if md.get('FallbackText'): n['trf'] = md['FallbackText']  # shown when the phrase is missing
                elif cls != 'GraphicRaycaster' and md.get('FallbackText') and re.match(r'^[A-Z0-9_]+$', md['FallbackText'] or ''):
                    n['tr'] = md['FallbackText']
            elif cls == 'EventTrigger':
                continue
            elif cls == 'Button':
                nv = md.get('m_Navigation', {})
                f = {'nav': [simple(sf, bf, nv.get(k)) for k in ('m_SelectOnUp', 'm_SelectOnDown', 'm_SelectOnLeft', 'm_SelectOnRight')], 'mode': nv.get('m_Mode')}
                if not md.get('m_Interactable', 1):
                    f['off'] = 1
                scripts.append([cls, f])
            else:
                f = script_fields(sf, bf, md)
                if not en:
                    f['_off'] = 1
                scripts.append([cls, f])
        if scripts:
            n['sc'] = scripts
        if n.get('mask') in (1, 3) and (n.get('img') or {}).get('s'):
            MASK_KEYS.add(n['img']['s'])
            for _c, f_ in scripts:  # sprites a script swaps in (MenuUIButton hover sprite) mask too
                for v_ in f_.values():
                    if isinstance(v_, str) and v_.startswith('spr:'):
                        MASK_KEYS.add(v_[4:])
        kids = [node(c['m_PathID']) for c in d['m_Children'] if c['m_PathID'] in tfs and gos[tfs[c['m_PathID']][1]['m_GameObject']['m_PathID']]['m_Name'] not in DROP]
        if kids:
            n['k'] = kids
        return n

    return node(root_tf_pid), canvas_info


def scene_roots(sf):
    roots = []
    for pid, o in sf.objects.items():
        if o.type.name in ('Transform', 'RectTransform'):
            d = o.read_typetree()
            if d['m_Father']['m_PathID'] == 0:
                g = sf.objects[d['m_GameObject']['m_PathID']].read_typetree()
                roots.append((g['m_Name'], pid))
    return roots


def saved(name):
    return json.load(open(os.path.join(out_dir, name + '.json')))


if ONLY:
    SPR_META.update(saved('sprites')); MATS.update(saved('mats')); ANIMS.update(saved('anims'))
for name, (kind, src), root_name in CANVASES:
    if ONLY and name not in ONLY:
        continue
    if kind == 'scene':
        sf = REG[SCENES[src]]
        bf = bundle_of(sf)
        pid = [p for n_, p in scene_roots(sf) if n_ == root_name][0]
    elif kind == 'child':
        for bn, (env, bf) in BUNDLES.items():
            hit = [(o.assets_file, c['component']['m_PathID']) for o in env.objects if o.type.name == 'GameObject'
                   for g in [o.read_typetree()] if g['m_Name'] == src for c in g['m_Component'][:1]]
            if hit:
                sf, pid = hit[0]; break
    else:
        sf = bf = pid = None
        for bn, (env, bfx) in BUNDLES.items():
            for p, ptr_ in env.container.items():
                if re.search(src, p):
                    o = ptr_.deref(); sf = o.assets_file; bf = bfx
                    g = o.read_typetree()
                    for c in g['m_Component']:
                        co = sf.objects.get(c['component']['m_PathID'])
                        if co is not None and co.type.name in ('Transform', 'RectTransform'):
                            pid = co.path_id
            if pid:
                break
    tree, info = build_canvas(sf, bf, pid)
    if kind == 'child':   # drawn on the HUD's canvas: same reference resolution
        info = {k: v for k, v in saved('hud').items() if k not in ('name', 'root')}; tree = {'n': 'HUD', 'k': [tree]}
    json.dump({'name': name, **info, 'root': tree}, open(os.path.join(out_dir, name + '.json'), 'w'), separators=(',', ':'), ensure_ascii=False)
    print('canvas', name, info, os.path.getsize(os.path.join(out_dir, name + '.json')))

if ONLY:
    for n_, t_ in (('sprites', SPR_META), ('mats', MATS), ('anims', ANIMS)):
        json.dump(t_, open(os.path.join(out_dir, n_ + '.json'), 'w'), separators=(',', ':'), sort_keys=n_ != 'anims')
    sys.exit()

# ------------------------------------------------------------------ data assets (characters, circuits, ...)
data = {d: {} for d in DATA_DIRS}
for bn, (env, bf) in BUNDLES.items():
    for p, ptr_ in env.container.items():
        m = re.match(r'Assets/Resources_moved/(\w+)/([^/]+)\.(asset|prefab)$', p)
        if not m or m.group(1) not in DATA_DIRS:
            continue
        o = ptr_.deref()
        if o.type.name == 'GameObject':
            # game mode prefabs: dump their scripts
            g = o.read_typetree(); res = []
            for c in g['m_Component']:
                co = o.assets_file.objects.get(c['component']['m_PathID'])
                if co is not None and co.type.name == 'MonoBehaviour':
                    cls, md = script_name(o.assets_file, bf, co)
                    res.append([cls, script_fields(o.assets_file, bf, md)])
            data[m.group(1)][m.group(2)] = res
        elif o.type.name == 'MonoBehaviour':
            cls, md = script_name(o.assets_file, bf, o)
            f = script_fields(o.assets_file, bf, md)
            f['_class'] = cls
            data[m.group(1)][m.group(2)] = f
json.dump(data, open(os.path.join(out_dir, 'data.json'), 'w'), separators=(',', ':'), ensure_ascii=False)
print('data', {k: len(v) for k, v in data.items()})

# ------------------------------------------------------------------ extra sprites set by code at runtime
for bn, (env, bf) in BUNDLES.items():
    for o in env.objects:
        if o.type.name == 'Sprite':
            nm = o.read().m_Name
            if re.match(EXTRA_SPRITES, nm):
                sprite_key(o)

# ------------------------------------------------------------------ phrases
sf = REG[SCENES['translations']]; bf = bundle_of(sf)
lang = {'English': {}, 'Spanish': {}}
for pid, o in sf.objects.items():
    if o.type.name != 'MonoBehaviour':
        continue
    cls, md = script_name(sf, bf, o)
    if cls != 'LeanPhrase':
        continue
    g = sf.objects[md['m_GameObject']['m_PathID']].read_typetree()['m_Name']
    for e in md.get('entries', []):
        if e.get('Language') in lang and e.get('Text') is not None:
            lang[e['Language']][g] = e['Text']
json.dump({'en': lang['English'], 'es': lang['Spanish']}, open(os.path.join(out_dir, 'lang.json'), 'w'), separators=(',', ':'), ensure_ascii=False, sort_keys=True)
print('phrases', {k: len(v) for k, v in lang.items()})

json.dump(MATS, open(os.path.join(out_dir, 'mats.json'), 'w'), separators=(',', ':'), sort_keys=True)
print('materials', len(MATS))
json.dump(ANIMS, open(os.path.join(out_dir, 'anims.json'), 'w'), separators=(',', ':'))
print('animators', len(ANIMS), os.path.getsize(os.path.join(out_dir, 'anims.json')))
for k in sorted(MASK_KEYS):
    save_mask_variant(k)
print('mask variants', len(MASK_KEYS))
json.dump(SPR_META, open(os.path.join(out_dir, 'sprites.json'), 'w'), separators=(',', ':'), sort_keys=True)
print('sprites', len(SPR_META))
