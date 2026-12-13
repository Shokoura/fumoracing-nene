#!/usr/bin/env python3
"""Export the splash / selection / ceremony music, the menu and selection sounds and the bike, skate and
shopping-cart engine loops (the clips export_audio.py and export_audio_extra.py do not cover).
usage: FUMO_BUNDLES=<.../StreamingAssets/aa/StandaloneWindows64/> python tools/export_audio_ui.py <out dir>
Needs ffmpeg on PATH. Writes <out dir>/<id>.m4a (AAC)."""
import sys, os, subprocess
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from usc import *

try:  # let FMOD decode without an audio device
    import fmod_toolkit.fmod as FM
    from threading import Lock
    def _inst(channels, flags):
        key = (channels, flags)
        if key not in FM.SYSTEM_INSTANCES:
            sy = FM.pyfmodex.System(); sy.output = FM.pyfmodex.enums.OUTPUTTYPE.NOSOUND_NRT; sy.init(channels, flags, None)
            FM.SYSTEM_INSTANCES[key] = (sy, Lock())
        return FM.SYSTEM_INSTANCES[key]
    FM.get_pyfmodex_system_instance = _inst
except Exception:
    pass

WANT = {  # clip name -> (output id, AAC bitrate)
    'Formal Invitation to the Race (Splash)': ('music_splash', '96k'),
    'Girls Are Prepared_1 (Character Select)': ('music_charselect', '96k'),
    'Girls Are Prepared_3 (Custom Race)': ('music_customselect', '96k'),
    'Girls Are Prepared_4 (Track Select)': ('music_trackselect', '96k'),
    'Girls Are Prepared_5long (Grand Prix Ceremony _ Results)': ('music_ceremony', '96k'),
    'Rage-Inducing Master Spark (Full Power-Short)': ('music_fullpower', '96k'),
    'CharacterCancel': ('sfx_char_cancel', '64k'), 'CharacterMove': ('sfx_char_move', '64k'),
    'CharacterSelect': ('sfx_char_select', '64k'), 'CharacterSubMove': ('sfx_char_submove', '64k'),
    'CharacterSubSelect': ('sfx_char_subselect', '64k'), 'GameModeSelect': ('sfx_mode_select', '64k'),
    'ResultsNoise': ('sfx_results', '64k'), '258020__kodack__arcade-bleep-sound': ('sfx_bleep', '64k'),
    'byakidle': ('engine_bike_idle', '56k'), 'byakaccel': ('engine_bike_accel', '56k'),
    'skateAccel': ('engine_skate', '56k'), 'shoppingcartAccel': ('engine_cart', '56k'),
    'skatejump': ('sfx_skatejump', '64k'), 'skateland': ('sfx_skateland', '64k'),
}

if __name__ == '__main__':
    out = sys.argv[1] if len(sys.argv) > 1 else 'out/audio_ui'
    os.makedirs(out, exist_ok=True)
    load_all()
    want = dict(WANT)
    for bn, (env, bf) in BUNDLES.items():
        for o in env.objects:
            if o.type.name != 'AudioClip':
                continue
            c = o.read()
            if c.m_Name not in want:
                continue
            oid, br = want.pop(c.m_Name)
            for k, wavb in c.samples.items():
                wav = os.path.join(out, oid + '.wav'); m4a = os.path.join(out, oid + '.m4a')
                open(wav, 'wb').write(wavb)
                subprocess.run(['ffmpeg', '-y', '-loglevel', 'error', '-i', wav, '-c:a', 'aac', '-b:a', br, '-movflags', '+faststart', m4a], check=True)
                os.remove(wav)
                print('exported', oid, os.path.getsize(m4a) // 1024, 'KB')
                break
    print('missing', list(want))
