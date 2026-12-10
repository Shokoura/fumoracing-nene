import UnityPy, collections, os, glob
B=os.environ.get("FUMO_BUNDLES", "ex/Touhou Fumo Racing 021/TouhouFumoRacing_Data/StreamingAssets/aa/StandaloneWindows64/")
REG={}   # cab name (no ext) -> SerializedFile
BUNDLES={}
def load_all():
    for f in sorted(glob.glob(B+'*.bundle')):
        env=UnityPy.load(f)
        bf=list(env.files.values())[0]
        BUNDLES[os.path.basename(f)]=(env,bf)
        for k,v in bf.files.items():
            if hasattr(v,'objects') and v.objects is not None:
                REG[k]=v
    return REG
def scene_files(bundle='basescenes'):
    for n,(env,bf) in BUNDLES.items():
        if n.startswith(bundle): return env,bf
def resolve(sf, bf, fid, pid):
    if pid==0: return None
    if fid==0: return sf.objects.get(pid)
    ext=sf.externals[fid-1]
    name=os.path.basename(ext.path)
    tgt=REG.get(name)
    return tgt.objects.get(pid) if tgt is not None else None
_cache={}
def script_name(sf,bf,o):
    d=o.read_typetree()
    sp=d['m_Script']
    r=resolve(sf,bf,sp['m_FileID'],sp['m_PathID'])
    if r is None: return None,d
    key=(id(r.assets_file),r.path_id)
    if key not in _cache: _cache[key]=r.read().m_ClassName
    return _cache[key],d
def load_scenes():
    load_all()
    return scene_files('basescenes')
