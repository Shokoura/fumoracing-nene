from sg import *
import json, subprocess, re, io
load_all()
name=[k for k in BUNDLES if k.startswith('basecontent')][0]
env,bf=BUNDLES[name]
# music metadata
meta={}
for p,ptr in env.container.items():
    m=re.match(r'Assets/Resources_moved/Music/(\w+)\.asset$',p)
    if not m: continue
    o=ptr.deref(); d=o.read_typetree()
    r=resolve(o.assets_file,bf,d['_music']['m_FileID'],d['_music']['m_PathID'])
    cn=r.read().m_Name if r else None
    meta[m.group(1)]={'title':d['_displayName'],'clip':cn,'bpm':d['_bpm'],'loopStart':d['_loopStart'],'loopEnd':d['_loopEnd'],'endStart':d['_endStart']}
print(json.dumps(meta,indent=1))
json.dump(meta,open('out/audio/music_meta.json','w'),indent=1)
