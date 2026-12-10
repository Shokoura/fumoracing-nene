from sg import *
import re
load_all()
name=[k for k in BUNDLES if k.startswith('basecontent')][0]
env,bf=BUNDLES[name]
os.makedirs('out/thumbs',exist_ok=True)
for p,ptr in env.container.items():
    if re.search(r'Circuits/thumbnails/\w+\.png$',p) or 'Sprites/minimap' in p or 'Sprites/Menu' in p:
        o=ptr.deref()
        if o.type.name in('Texture2D','Sprite'):
            im=o.read().image
            fn='out/thumbs/'+p.split('/')[-1]
            im.save(fn); print(p,im.size)
