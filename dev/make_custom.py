#!/usr/bin/env python3
"""Writes games/fumoracing/custom.json: every text of the game in one file the site owner can edit.

usage: python3 dev/make_custom.py

  phrases   the game's localized phrases (assets/ui/lang.json) by phrase name, per language
  texts     every other text shown in the game (canvas texts, music names and credits, page texts), by the original
            text; a replacement applies in every language
  links     the Discord button's address ("" hides the button)
  admin     the admin cheat panel: "cheats" (false removes it) and "users" (usernames that get it besides the site's
            administrators)

Values already edited in custom.json are kept; texts the game no longer has are dropped. Run it again after
re-exporting the UI (tools/export_ui.py).
"""
import json, os, re

HERE = os.path.dirname(os.path.abspath(__file__))
GAME = os.path.join(HERE, '..', 'games', 'fumoracing')
UI = os.path.join(GAME, 'assets', 'ui')
OUT = os.path.join(GAME, 'custom.json')

HELP = [
    'Change any value below and reload the game. Keep the names on the left as they are.',
    'phrases: the menus and HUD texts by phrase name, per language (en English, es Spanish). To add a language, add',
    '  its code and name under "languages" and its phrases under "phrases" (missing phrases fall back to English).',
    'texts: every other text, by the original text; the replacement shows in every language.',
    'links.discord: the Discord button on the main menu ("" hides it).',
    'admin.cheats: false removes the admin cheat panel; admin.users: more usernames (besides the site\'s admins) that get it.',
    'Characters missing from the game fonts (Korean, for one) are drawn with a fallback font.',
    'Rich text: <color=#ff0000>red</color>, <color=yellow>...</color>; \\n starts a new line.',
]

# placeholder texts the game replaces before they are seen (numbers, times, dropdown items, phrase names)
SKIP = re.compile(r'^(\s*(<mspace=\d+>)?[\d:./+x\s]*|[A-Z0-9_]+|Option [A-Z]|PREVIEW DESCRIPTION[\s\S]*|Debugme|\d+x\d+x\d+hz|[A-C])$')
PAGE = ['Loading content\nWait warmly...', 'Click or press a key', 'Turn your device sideways', 'LOADING']
# canvas texts the code replaces (music room entries, the BGM toast, the language name, results scores)
REPLACED = re.compile(r'/(MusicRoom/Buttons|MusicRoom/musiccredits|GlobalHUD/bgm|LanguageOptions)/')


def canvas_texts():
    out = []
    for f in ['splash', 'menu', 'selection', 'hud', 'globalhud', 'ceremony']:
        d = json.load(open(os.path.join(UI, f + '.json'), encoding='utf-8'))

        def walk(n, path):
            if not isinstance(n, dict):
                return
            path += '/' + str(n.get('n', ''))
            t = n.get('txt')
            if t and not t.get('off') and not n.get('tr') and not REPLACED.search(path + '/'):
                s = t.get('t')
                if isinstance(s, str) and s.strip() and not SKIP.match(s):
                    out.append(s.replace('\r', ''))
            for k in n.get('k') or []:
                walk(k, path)
        walk(d.get('root', d), '')
    return out


def data_texts():
    d = json.load(open(os.path.join(UI, 'data.json'), encoding='utf-8'))
    out = []
    for e in sorted(d['MusicRoomEntry'].values(), key=lambda e: e.get('_order', 0)):
        out += [e['_name'], e['_credits']]
    out += [m['_displayName'] for m in d['Music'].values() if m.get('_displayName')]
    # labels the code sets: the selection screen's profile, the results' ready mark, the music toast's prefix
    out += ['Profile 1', 'READY', 'BGM.']
    return [s.replace('\r', '') for s in out if s]


def code_texts():
    """texts the code shows through tx('...') (js/admin.js...), and the item names of the admin panel"""
    out = []
    js = os.path.join(GAME, 'js')
    for f in sorted(os.listdir(js)):
        if f.endswith('.js'):
            src = open(os.path.join(js, f), encoding='utf-8').read()
            for m in re.finditer(r"\btx\((['\"])((?:\\.|(?!\1).)*)\1\)", src):
                out.append(re.sub(r'\\(.)', lambda e: {'n': '\n', 't': '\t'}.get(e.group(1), e.group(1)), m.group(2)))
    items = json.load(open(os.path.join(GAME, 'assets', 'items', 'items.json'), encoding='utf-8'))
    out += [re.sub(r'([a-z])([A-Z0-9])', r'\1 \2', i) for i in items]
    return out


def main():
    lang = json.load(open(os.path.join(UI, 'lang.json'), encoding='utf-8'))
    old = {}
    if os.path.exists(OUT):
        try:
            old = json.load(open(OUT, encoding='utf-8'))
        except ValueError:
            raise SystemExit('custom.json is not valid JSON: fix it first (it was not overwritten)')
    oldp, oldt = old.get('phrases', {}), old.get('texts', {})

    phrases = {}
    for code, table in lang.items():
        phrases[code] = {k: oldp.get(code, {}).get(k, v) for k, v in table.items()}
    for code, table in oldp.items():   # added languages are kept as they are
        if code not in phrases:
            phrases[code] = table

    texts = {}
    for s in PAGE + canvas_texts() + data_texts() + code_texts():
        if s not in texts:
            texts[s] = oldt.get(s, s)

    languages = {'en': 'English', 'es': 'Español'}
    languages.update(old.get('languages', {}))
    links = {'discord': 'https://discord.gg/touhoufumoracing'}
    links.update(old.get('links', {}))
    admin = {'cheats': True, 'users': []}
    admin.update(old.get('admin', {}))
    out = {'help': HELP, 'links': links, 'admin': admin, 'languages': languages, 'phrases': phrases, 'texts': texts}
    with open(OUT, 'w', encoding='utf-8') as fh:
        json.dump(out, fh, ensure_ascii=False, indent=1)
        fh.write('\n')
    print('wrote', os.path.relpath(OUT), sum(len(v) for v in phrases.values()), 'phrases,', len(texts), 'texts')


if __name__ == '__main__':
    main()
