# Touhou Fumo Racing - web port for nenecookie

A browser version of the Windows game *Touhou Fumo Racing*, packaged as a drop-in game for the
[nenecookie](https://github.com/Shokoura/nothing-repo) launcher, with **full mobile support**.

The original is a Unity IL2CPP desktop build and cannot run on the web, so the game was rebuilt in
[three.js](https://threejs.org) (r170, bundled) using models, textures, circuit layouts and audio
extracted from the original game files. See `tools/`.

* 15 racers, 4 circuits (Purple Field, Forest, Winter Misty Lake, Mountains), 1/3/5 laps, Easy/Normal/Hard rivals
* the original game's own engine, skid and dirt sound loops (cross-faded and pitch-shifted by speed), music and effects
* arcade kart physics, N2O nitro gauge, drift hop + three mini-turbo levels, the original 25-item table (rank-based item pool, boost chains, stars, yin-yangs, homing snakes/Shanghai, frogs, bombs, shield, sword slash, character-exclusive items), AI rivals with rubber-banding
* best lap per circuit saved through the nenecookie save API (`Nene.onSave` / `Nene.onLoad`) and `localStorage`

## Install

Copy the folder `games/fumoracing` into the `games/` directory of nenecookie. That is all: `game.json`,
`icon.png` and the `assets/` folder (cached by the browser for a week thanks to `"cache": true`) are included.
No build step. About 38 MB in total.

## Controls

| | Keyboard | Gamepad | Touch |
|---|---|---|---|
| Steer | Arrows / A D | left stick / d-pad | on-screen ◀ ▶, or **stick**, or **tilt** (Settings) |
| Accelerate | Up / W | RT / A | automatic (toggle in Settings) or the GAS button |
| Brake / reverse | Down / S | LT / B | BRAKE |
| Drift | Space / Shift / Z | RB, LB / X | DRIFT (hold while turning, release for a boost) |
| N2O (nitro) | X / N / Ctrl | – | N2O (hold; the gauge fills while you drift) |
| Item | E / C | Y | tap the item box at the top of the screen |
| Pause | Esc / P | Start | ❚❚ (or the launcher's menu handle) |

Mobile extras: safe-area insets, portrait and landscape layouts, adaptive render resolution
(Graphics: Auto/High/Med/Low), the race pauses automatically when the tab is hidden.

## Layout

```
games/fumoracing/      the game (copy this into nenecookie)
  game.json icon.png index.html
  js/        main.js (menus + loop) race.js kart.js world.js track.js models.js input.js audio.js fx.js
  css/game.css
  assets/    tracks/<id>/{track.json,geo.bin.gz,tex/*.webp}  karts/  audio/*.m4a  vendor/three.module.min.js
tools/       Python exporters used to produce assets/ from the original game (UnityPy)
dev/         static dev server (node dev/serve.mjs 8099), track/model viewers, Playwright smoke tests
```

### Local run

```
node dev/serve.mjs 8099      # stubs /sdk/nene.js
open http://localhost:8099/games/fumoracing/
```

### Regenerating the assets (optional)

`pip install UnityPy numpy pillow`, ffmpeg on PATH, extract the original zip, then
`FUMO_BUNDLES=<.../StreamingAssets/aa/StandaloneWindows64/> python tools/export_track.py <CAB-name> out/<id>`
(see the header of each script). Mistylake and Mountains need `--max-extent 1e9` so the huge lake/backdrop
pieces are kept. The game's custom Unity shaders are emulated at runtime in `js/track.js`: the second layer of
`LayeredHeightSurface` (snow/grass above or below a height, world or object space) and `SnowySurface` (UV mask).

Items: `tools/export_items.py` dumps `Resources_moved/Items/*.asset` (rank ranges, force, counts, spreads, durations, character
conditions) plus icons and the item models; `js/items.js` interprets them. Sky, fog, ambient and sun come from each scene's
RenderSettings (`tools/export_env.py`).

## Credits and licensing

Touhou Fumo Racing is a fan-made game; Touhou Project and its characters belong to ZUN / Team Shanghai Alice.
The 3D models, textures and music are taken from the original game's files and keep their original owners'
copyrights (some of them come from third-party asset packs and sound libraries). They are included here at the
repository owner's request and **only with the permission of those owners**; do not redistribute without it.
The code in `games/fumoracing/js`, `css`, `index.html`, `tools` and `dev` was written for this port.
three.js is MIT licensed.
