#!/usr/bin/env python3
"""Export the original item table (Resources_moved/Items/*.asset), item icons and the item models.
usage: export_items.py <out dir>   -> items.json, models.json, models.bin.gz, tex/*.webp, icons/*.webp
Projectile behaviour numbers (gravity, stick, bounce, homing ...) come from the projectile prefabs' Proyectile /
HomingProyectile components and are listed in PROJ below."""
import sys, os, re, json, gzip
import numpy as np
from PIL import Image
from sg import *
from export_models import Pack

# item asset -> projectile prefab data (values read from the game's prefabs; the assets' throw forces are m/s: the velocity
# the prefab moves with). r: its TriggerHurt radius in metres, stun: _damageDuration where the prefab sets one.
# move 'seek' = OfudaBehaviour (fly/hover: _flyHeight/_targetHeight, fuse: _timeBeforeExplosion, first: _seeksFirst),
# ghost = no collider, reverse = InsanityBehaviour's _efffectDuration, blast = the explosion's radius, lob = thrown in an arc
PROJ = {
 'YellowStar':    dict(model='star', color=[1, .86, .15], gravity=25, stick=45, bounce=0, destroy=1, life=6, owner=0, r=1.1),
 'BlueStar':      dict(model='star', color=[.3, .55, 1], gravity=25, stick=45, bounce=0, destroy=1, life=6, owner=0, r=1.1),
 'YinYang':       dict(model='yinyang', tex='pink', gravity=25, stick=45, bounce=1, destroy=0, life=6, owner=1, r=1.5),
 'YinYang2':      dict(model='yinyang', tex='cyan', gravity=25, stick=45, bounce=1, destroy=0, life=6, owner=1, r=1.5),
 'YinYangHoming': dict(model='yinyang', tex='violet', gravity=25, stick=50, bounce=0, destroy=0, life=6, owner=0, r=1.5, homing=3, waypoint=15, dist=50),
 'YinYangHoming2':dict(model='yinyang', tex='blue', gravity=25, stick=50, bounce=0, destroy=0, life=6, owner=0, r=1.5, homing=3, waypoint=15, dist=50),
 'SanaeSnakes':   dict(model='snake', gravity=50, stick=50, bounce=0, destroy=0, life=8, owner=0, r=1.5, homing=3, waypoint=8, dist=50),
 'Shangai':       dict(model='shangai', gravity=15, stick=50, bounce=0, destroy=0, life=7, owner=0, r=1.1, stun=1.6, homing=2, waypoint=7, dist=55),
 'FantasySeal':   dict(model='ball', color=[1, .3, .35], move='seek', life=60, dist=50, fly=5, hover=1, fuse=1.5, stun=1.1),
 'Insanity':      dict(model='ball', color=[.95, .2, .9], ghost=1, life=60, owner=0, r=1.5, homing=60, waypoint=35, dist=60, reverse=6),
 'RockThrow':     dict(model='rock', color=[.5, .47, .44], gravity=50, stick=0, bounce=0, destroy=1, life=10, owner=0, r=1.5, lob=1, blast=12.5, stun=1.6),
 'Ofuda':         dict(model='ofuda', color=[1, 1, 1], move='seek', first=1, life=60, dist=50, fly=5, hover=1, fuse=5, stun=1.75),
}
KIND = {'BoostItem': 'boost', 'BombItem': 'bomb', 'ItemThrow': 'throw', 'OfudaItem': 'ofuda', 'FrogItem': 'frog',
        'ShieldItemData': 'shield', 'MeleeData': 'melee', 'FullPowerItem': 'fullpower', 'WindBoostItem': 'wind'}
# models: id -> (container path, texture name or None)
MODELS = {
 'star': 'Assets/Models/Items/Star/star.fbx', 'yinyang': 'Assets/Models/Items/YinYang/yinyang.fbx',
 'frog': 'Assets/Models/Items/Frog/frog.fbx', 'bnuuy': 'Assets/Models/Items/Bnuuy/bnuuy.fbx',
 'snake': 'Assets/Models/Items/Snake/snake.fbx', 'shangai': 'Assets/Models/Items/Shangai/Shangai.obj',
 'box': 'Assets/Models/Items/Piramid/piramid.fbx',
}
TEX = {'frog': 'frogtex', 'jumperfrog': 'jumperfrogtex', 'bnuuy': 'bnuuytex', 'snake': 'snaketex', 'shangai': 'Shangai',
       'pink': 'pink', 'cyan': 'cyan', 'violet': 'violet', 'blue': 'blue', 'green': 'green'}

class ItemPack(Pack):
    def container_mesh(self, path):
        o = self.env.container[path].deref()
        if o.type.name != 'Mesh':
            # fbx root: first Mesh in the same asset path
            for p, ptr in self.env.container.items():
                if p == path and ptr.deref().type.name == 'Mesh': return ptr.deref()
        return o
    def meshes_of(self, path):
        out = []
        for p, ptr in self.env.container.items():
            if p == path:
                o = ptr.deref()
                if o.type.name == 'Mesh': out.append(o)
        return out

def main(out):
    p = ItemPack(out)
    os.makedirs(out + '/icons', exist_ok=True)
    bn = [k for k in BUNDLES if k.startswith('basecontent')][0]; cenv, cbf = BUNDLES[bn]
    items = {}
    for path, ptr in cenv.container.items():
        m = re.match(r'Assets/Resources_moved/Items/(\w+)\.asset$', path)
        if not m: continue
        name = m.group(1); o = ptr.deref(); d = o.read_typetree(); sn, _ = script_name(o.assets_file, cbf, o)
        def ref(v):
            if not isinstance(v, dict) or not v.get('m_PathID'): return None
            t = resolve(o.assets_file, cbf, v['m_FileID'], v['m_PathID'])
            return t
        def rname(v):
            t = ref(v)
            if t is None: return None
            try: return t.read().m_Name
            except Exception: return None
        it = {'id': name, 'kind': KIND.get(sn, sn), 'min': d.get('_minRank', 0), 'max': d.get('_maxRank', 0),
              'sound': rname(d.get('_useSound')), 'giveOnDone': rname(d.get('_giveOnDone')),
              'char': (rname(d.get('_characterCondition')) or '').lower() or None,
              'cooldown': d.get('_characterCooldown'), 'chance': d.get('_characterFixedChance'), 'atStart': bool(d.get('_useAtStart'))}
        for k in ('_force', '_forceUp', '_count', '_fastSpeedCondition', '_forceFast', '_forceFastUp', '_twoAction', '_range', '_duration',
                  '_accelAdd', '_topspeedAdd', '_driftSteerGain', '_distanceInterval', '_maxItems', '_ofudaCooldown', '_firstRacerTimeCondition'):
            if k in d: it[k[1:]] = d[k]
        if '_spread' in d: it['spread'] = [round(v['y'], 1) for v in d['_spread']][:int(d.get('_count', 1)) or 1]
        if '_offsets' in d: it['offsets'] = [[round(v['x'], 2), round(v['y'], 2), round(v['z'], 2)] for v in d['_offsets']][:int(d.get('_count', 1)) or 1]
        if name in PROJ: it['proj'] = PROJ[name]
        # icon
        sp = ref(d.get('_sprite'))
        if sp is not None:
            try:
                im = sp.read().image.convert('RGBA'); im.thumbnail((160, 160), Image.LANCZOS)
                im.save(f'{out}/icons/{name}.webp', 'WEBP', quality=88, method=5); it['icon'] = f'icons/{name}.webp'
            except Exception as e: print('icon', name, e)
        items[name] = it
    # models
    mods = {}
    for mid, path in MODELS.items():
        ms = p.meshes_of(path)
        if mid == 'box': ms = [m for m in ms]            # pyramid + "?" text
        recs = []
        for o in ms:
            recs.append(p.mesh_record(o))
        mods[mid] = {'meshes': recs}
        print(mid, [o.read().m_Name for o in ms])
    texmap = {}
    for k, tn in TEX.items():
        try: texmap[k] = p.tex_by_name(tn, maxsz=512)
        except KeyError: print('missing tex', tn)
    outm = [p.finalize_mesh(r) for r in p.meshes]
    json.dump({'meshes': outm, 'textures': p.texs, 'models': mods, 'tex': texmap}, open(out + '/models.json', 'w'), separators=(',', ':'))
    with gzip.open(out + '/models.bin.gz', 'wb', 9) as f: f.write(bytes(p.blob))
    json.dump(items, open(out + '/items.json', 'w'), indent=1)
    print('items', len(items), 'blob KB', len(p.blob) // 1024)

if __name__ == '__main__':
    main(sys.argv[1])
