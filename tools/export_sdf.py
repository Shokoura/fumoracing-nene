#!/usr/bin/env python3
"""Export TextMeshPro SDF font assets for js/sdftext.js: the atlas, the glyph table, the face info and the
font asset's material (the texts that use these fonts keep that material).

usage (from the folder that holds the extracted game, like the other tools):
  export_sdf.py <out dir>   e.g. games/fumoracing/assets/ui

Writes, for each font in FONTS:
  sdf_<key>.png   the atlas's alpha channel (Alpha8 in the game) as a greyscale image, top row first; fonts whose
                  atlases are identical (the three Alphakind assets) share the first one's
  sdf_<key>.json  {name, img (the atlas file), atlas: [w, h], pad, face: {pt, scale, lh, asc, desc, cap}, style,
                  glyphs: {unicode: [rect x, y, w, h, width, height, bearing x, bearing y, advance, scale]},
                  kern: [[first unicode, second unicode, first x placement, y placement, x advance, second x placement,
                  y placement, x advance, lookup flags]], mat: {name, shader, kw: [...], f: {...}, c: {...}}}
                  (rect y counts from the atlas's bottom row, as in TMP)
"""
import sys, os, json, hashlib
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from usc import *  # noqa: F401,F403

FONTS = {'Alphakind SDF': 'ak', 'Alphakind SDF 2': 'ak2', 'Alphakind SDF Menu': 'akm', 'LiberationSans SDF': 'lib'}

load_all()
out_dir = sys.argv[1]
r4 = lambda x: round(x, 4)


def ptr(o, p):
    return resolve(o.assets_file, None, p['m_FileID'], p['m_PathID']) if p and p.get('m_PathID') else None


found = {}    # key -> (json, atlas alpha)
for bn, (env, bf) in BUNDLES.items():
    for o in env.objects:
        if o.type.name != 'MonoBehaviour':
            continue
        try:
            d = o.read_typetree()
        except Exception:
            continue
        key = FONTS.get(d.get('m_Name'))
        if not key or key in found or 'm_GlyphTable' not in d:
            continue
        fi = d['m_FaceInfo']
        glyphs = {g['m_Index']: g for g in d['m_GlyphTable']}
        gl = {}
        for c in d['m_CharacterTable']:
            g = glyphs.get(c['m_GlyphIndex'])
            if g is None:
                continue
            m, r = g['m_Metrics'], g['m_GlyphRect']
            gl[c['m_Unicode']] = [r['m_X'], r['m_Y'], r['m_Width'], r['m_Height'], r4(m['m_Width']), r4(m['m_Height']),
                                  r4(m['m_HorizontalBearingX']), r4(m['m_HorizontalBearingY']), r4(m['m_HorizontalAdvance']), r4(g.get('m_Scale', 1))]
        # kerning (TMP 3: the font feature table's glyph pair adjustments), by unicode
        uni = {}
        for c in d['m_CharacterTable']:
            uni.setdefault(c['m_GlyphIndex'], []).append(c['m_Unicode'])
        kern = []
        for p in (d.get('m_FontFeatureTable') or {}).get('m_GlyphPairAdjustmentRecords') or []:
            a, b = p['m_FirstAdjustmentRecord'], p['m_SecondAdjustmentRecord']
            va, vb = a['m_GlyphValueRecord'], b['m_GlyphValueRecord']
            vals = [r4(va['m_XPlacement']), r4(va['m_YPlacement']), r4(va['m_XAdvance']), r4(vb['m_XPlacement']), r4(vb['m_YPlacement']), r4(vb['m_XAdvance'])]
            if not any(vals):
                continue
            for u1 in uni.get(a['m_GlyphIndex'], []):
                for u2 in uni.get(b['m_GlyphIndex'], []):
                    kern.append([u1, u2] + vals + [p.get('m_FeatureLookupFlags', 0)])
        tex = ptr(o, d['m_AtlasTextures'][0]).read()
        alpha = tex.image.getchannel('A')
        md = ptr(o, d['material']).read_typetree()
        sp = md['m_SavedProperties']
        try:
            shader = ptr(o, md['m_Shader']).read().m_ParsedForm.m_Name
        except Exception:
            shader = None
        mat = {'name': md['m_Name'], 'shader': shader, 'kw': sorted((md.get('m_ShaderKeywords') or '').split() if isinstance(md.get('m_ShaderKeywords'), str) else (md.get('m_ValidKeywords') or [])),
               'f': {k: r4(v) for k, v in sp['m_Floats']},
               'c': {k: [r4(v['r']), r4(v['g']), r4(v['b']), r4(v['a'])] for k, v in sp['m_Colors'] if not k.startswith(('_ClipRect', '_MaskCoord', '_EnvMatrix'))}}
        out = {'name': d['m_Name'], 'atlas': [d['m_AtlasWidth'], d['m_AtlasHeight']], 'pad': d['m_AtlasPadding'],
               'face': {'pt': fi['m_PointSize'], 'scale': r4(fi['m_Scale']), 'lh': r4(fi['m_LineHeight']), 'asc': r4(fi['m_AscentLine']),
                        'desc': r4(fi['m_DescentLine']), 'cap': r4(fi['m_CapLine'])},
               # normal / bold style weight and spacing (bold: SDF dilation and extra advance), italic shear
               'style': {'n': r4(d.get('normalStyle', 0)), 'ns': r4(d.get('normalSpacingOffset', 0)), 'b': r4(d.get('boldStyle', 0.75)),
                         'bs': r4(d.get('boldSpacing', 7)), 'it': d.get('italicStyle', 35)},
               'glyphs': gl, 'kern': kern, 'mat': mat}
        found[key] = (out, alpha)
        print(key, d['m_Name'], len(gl), 'glyphs', len(kern), 'pairs', tex.m_Width, 'x', tex.m_Height, mat['name'], shader, mat['kw'])
missing = set(FONTS.values()) - set(found)
if missing:
    sys.exit('not found: ' + ', '.join(sorted(missing)))
# in FONTS order, so that a shared atlas is named after the first font that has it
atlases = {}   # pixels' hash -> file name
for key in FONTS.values():
    out, alpha = found[key]
    h = hashlib.sha1(alpha.tobytes()).hexdigest()
    if h not in atlases:
        atlases[h] = f'sdf_{key}.png'
        alpha.save(os.path.join(out_dir, atlases[h]), optimize=True)
    out['img'] = atlases[h]
    json.dump(out, open(os.path.join(out_dir, f'sdf_{key}.json'), 'w'), separators=(',', ':'))
    print(key, '->', atlases[h])
