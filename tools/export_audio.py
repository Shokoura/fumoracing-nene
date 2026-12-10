from sg import *
import json, subprocess, os, re
load_all()
want={ # clip name -> output id, bitrate
 'Magician_s Drive (Forest)':('music_forest','72k'),
 'Retrovisionary (Purplefield)':('music_purplefield','72k'),
 'The Lake Formerly Covered in Mist ~ Drifto _n Ice (Misty Lake)':('music_mistylake','72k'),
 'The Western Youkai_s Fall (Mountains)':('music_mountains','72k'),
 'A Faithful Universe Made Overture (Menu)':('music_menu','72k'),
 'Ghostly Conclusions (Results)':('music_results','72k'),
 'countdownend':('sfx_go','64k'),'countdownsecondend':('sfx_count','64k'),'pickupfx':('sfx_pickup','64k'),
 'boost':('sfx_boost','64k'),'jump':('sfx_jump','64k'),'land':('sfx_land','64k'),
 '404753__owlstorm__retro-video-game-sfx-explode-4':('sfx_hit','64k'),'bomb':('sfx_bomb','64k'),
 'freezebomb':('sfx_freeze','64k'),'concrete_skid':('sfx_skid','48k'),'MenuMove':('sfx_menu_move','64k'),
 'MenuSelect':('sfx_menu_select','64k'),'GeneralCancel':('sfx_menu_back','64k'),'star':('sfx_star','64k'),
 '442127__euphrosyyn__8-bit-game-over':('sfx_gameover','64k'),'ofuda':('sfx_ofuda','64k'),
}
done=set()
for bn,(env,bf) in BUNDLES.items():
    for o in env.objects:
        if o.type.name!='AudioClip': continue
        c=o.read()
        if c.m_Name not in want or c.m_Name in done: continue
        try: smp=c.samples
        except Exception as e: print('fail',c.m_Name,e); continue
        for k,wavb in smp.items():
            oid,br=want[c.m_Name]
            wav=f'out/audio/{oid}.wav'; open(wav,'wb').write(wavb)
            out=f'out/audio/{oid}.m4a'
            subprocess.run(['ffmpeg','-y','-loglevel','error','-i',wav,'-c:a','aac','-b:a',br,'-movflags','+faststart',out],check=True)
            os.remove(wav)
            print(oid, os.path.getsize(out)//1024,'KB', c.m_Name)
            done.add(c.m_Name)
            break
print('missing',set(want)-done)
