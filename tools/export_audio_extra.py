from sg import *
import subprocess, os
load_all()
want={'bikeAccel':('engine_accel','56k'),'bikeIdle':('engine_idle','56k'),'dirt_roll':('sfx_dirt','48k'),
 'rock':('sfx_rock','64k'),'yy':('sfx_yy','48k'),'yyh':('sfx_yyh','48k'),'frog':('sfx_frog','48k'),'bnnuy':('sfx_bnuuy','48k'),
 'warning':('sfx_warning','48k'),'snowimpact':('sfx_snow','48k'),'plop2':('sfx_plop','48k'),'starblue':('sfx_starblue','48k'),
 '607206__fupicat__explode':('sfx_explode2','64k'),'587184__derplayer__explosion-02':('sfx_explode3','64k')}
done=set()
for bn,(env,bf) in BUNDLES.items():
    for o in env.objects:
        if o.type.name!='AudioClip': continue
        c=o.read()
        if c.m_Name not in want or c.m_Name in done: continue
        for k,wavb in c.samples.items():
            oid,br=want[c.m_Name]; wav=f'out/audio2/{oid}.wav'; open(wav,'wb').write(wavb)
            out=f'out/audio2/{oid}.m4a'
            subprocess.run(['ffmpeg','-y','-loglevel','error','-i',wav,'-c:a','aac','-b:a',br,'-movflags','+faststart',out],check=True)
            print(oid, os.path.getsize(out)//1024,'KB', c.m_Name); done.add(c.m_Name)
            if oid.startswith('engine'): pass
            else: os.remove(wav)
            break
print('missing',set(want)-done)
