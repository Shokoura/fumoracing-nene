#!/usr/bin/env python3
"""Packs the standalone server (this folder and games/fumoracing) into one zip:  python3 server/make_zip.py <out.zip>"""
import json, subprocess, sys, zipfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
REPO = HERE.parent
TOP = 'fumoracing-server'
SERVER = ['README.txt', 'server.mjs', 'coop-relay.cjs', 'package.json', 'start.bat', 'start.sh']
SIGNED_IN = 'Could not reach the online server. Online races need you to be signed in to nenecookie.'

out = Path(sys.argv[1])
files = subprocess.check_output(['git', 'ls-files', '-z', 'games/fumoracing'], cwd=REPO).decode().split('\0')[:-1]
with zipfile.ZipFile(out, 'w', zipfile.ZIP_DEFLATED) as z:
    for n in SERVER:
        z.write(HERE / n, f'{TOP}/{n}')
    for f in files:
        name = f'{TOP}/{f[len("games/"):]}'
        if f.endswith('/custom.json'):      # there is no sign-in here
            s, t = (REPO / f).read_text(encoding='utf-8'), 'Could not reach the online server.'
            a, b = json.dumps(SIGNED_IN) + ': ' + json.dumps(SIGNED_IN), json.dumps(SIGNED_IN) + ': ' + json.dumps(t)
            if a in s:
                s = s.replace(a, b); json.loads(s)
            z.writestr(name, s, zipfile.ZIP_DEFLATED)
        else:
            z.write(REPO / f, name)
print(out, f'{out.stat().st_size / 1e6:.1f} MB, {len(files) + len(SERVER)} files')
