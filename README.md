# Touhou Fumo Racing - web port for nenecookie

A browser port of *Touhou Fumo Racing* 0.2.1 (HonkyHood, Windows), packaged as a drop-in game for the
[nenecookie](https://github.com/Shokoura/nothing-repo) launcher, with mobile support.

The original is a Unity 2022 IL2CPP build. Its compiled code cannot run in a browser, so the game logic is
re-implemented in JavaScript on [three.js](https://threejs.org) (r170, bundled). What you see and hear comes from the
original game files, exported by the scripts in `tools/`:

* the uGUI canvases of every screen (layout, sprites, tweens and animations, the English and Spanish phrase tables),
  rendered by `js/ui.js` the way Unity lays them out, with every TextMeshPro text drawn by `js/sdftext.js` from the
  game's own SDF font atlases, through TMP's layout and ports of its shaders;
* the scenes: the four circuits with their particle systems (sun beams and falling leaves in Forest of Magic,
  the waterfall's mist and spray and falling leaves on Youkai Mountain, drifting fog and the igloo's chimney smoke
  on Winter Misty Lake), the menu diorama with its own (floating dust, sun rays, falling leaves), the loading
  scene, the selection screen's backdrop (a sprite and its two smoke particle systems);
* the character, skin, vehicle and item models, and the item icons;
* the music (with its loop points), the sound effects and the engine loops, mixed through the original's mixer groups;
* the data assets: character and vehicle stats, the item table, circuits, cup, music and unlock conditions;
* the circuits' baked lighting (lightmaps, directional lightmaps, shadowmasks, light probes), the textures' own
  filtering settings, and the shader formulas of the custom leaf and bark materials, decompiled from the game's shaders;
* the post-processing of the menu and of the race camera (depth of field, bloom, colour grading) from their
  PostProcessing v2 profiles, with the colour grading taken from the game's own decompiled LUT baker shaders.

Screens were checked side by side against screenshots of the original exe.

## What is in it

* 24 characters with their skins and vehicles. Aya and Frog start locked and unlock as in the original:
  Time Trials on Youkai Mountain in 3:10 or less, and a hidden spot on Winter Misty Lake.
* 4 circuits (Forest of Magic, Youkai Mountain, Purplefield, Winter Misty Lake) and the Moriya Cup.
* Quick Race, Grand Prix, Custom Race and Time Trials (records are saved). The selection screens show the
  P2-P4 "Join" boxes as in the original, but only one player can play on one screen (online, they show the
  other players).
* Options (Video, Audio volumes, Language: English / Español) and Extras (Credits, Music Room).
* The race camera is the original's (PlayerCamera): it follows the kart's heading and the slope, pulls back with
  speed, swings out in drifts, moves in when a wall is behind the kart, and orbits to the front at the finish.
  V switches to the first-person view and Left Ctrl looks behind. Its field of view is the Video option's.
* The results screen renders the player's fumo as the original's ResultPlayerUI does: the same camera, point light
  and model pose, lit by the circuit's ambient and (except in Forest of Magic, whose sun leaves that layer out) its sun.
* Online races with quick match, which 0.2.1 does not have (its Online button is greyed out). See "Online".
* Your own music: MP3 files put in `music/` can play instead of the race and menu music (Options > Audio). See
  "Custom music".

## Install

Copy the folder `games/fumoracing` into the `games/` directory of nenecookie. That is all: `game.json`,
`icon.png` and `assets/` are included, there is no build step. About 106 MB in total (circuits and the menu diorama
70 MB, audio 17 MB, characters, vehicles and items 12 MB, UI 3.2 MB, particle textures 1.2 MB); `"cache": true`
lets the browser keep it.

## On its own server

The game also runs without nenecookie: `node server/server.mjs [port]` (Node.js 18 or newer, no packages) serves it
with a start page that asks for a name, and with online rooms and quick match. There are no accounts, and the admin
cheats work on the server's own computer only (`http://localhost:8080/play/?admin`).
`python3 server/make_zip.py fumoracing-server.zip` packs the server and the game into one zip to unpack and start
anywhere; `server/README.txt`, which goes with it, has the details.

## Changing texts and links

Every text the game shows can be changed in one file, `games/fumoracing/custom.json`, without touching the code.
Edit a value, keep the name on its left, and reload the game:

* `phrases` holds the menu, selection, HUD and results texts by phrase name, per language (`en`, `es`).
  To add a language, add its code and name under `languages` and its phrases under `phrases`; a phrase it leaves
  out falls back to English. The Language option lists every language there.
* `texts` holds every other text (the Discord tooltip, the music names and credits, the start-up screen's lines...)
  by its original text. The replacement shows in every language.
* `links.discord` is the address of the Discord button on the main menu; `""` hides the button.

Texts take TMP's `<color=#rrggbb>` / `<color=yellow>` tags, and `\n` starts a new line. Characters the game's fonts
do not have (Korean, for one) are drawn with a fallback font: the site's Pretendard, else the system's.
`python3 dev/make_custom.py` rebuilds the file from the game data and keeps the edits already in it.

## Custom music

Not in the original. MP3 files in `games/fumoracing/music/` can play instead of the game's music: in Options >
Audio, the Music section's two rows, Race Music and Menu Music, each pick Original (the game's own music), Shuffle
(a random song for each race, and for each visit to the menus) or one of the songs. Menu Music plays on the main
menu and the selection screens. The results, the Grand Prix ceremony, the star item's music and the Music Room
keep the original music.

The site can't list a folder, so the game finds the songs in one of two ways:

* `music/list.txt` names them, one file name per line (lines starting with `#` are skipped). To show a name other
  than the song's title, add ` | ` and the name: `my song.mp3 | My Favourite Song`.
* If `list.txt` names no files, the game looks for `1.mp3`, `2.mp3`, `3.mp3`... in order, up to the first
  number that is missing.

A song shows the title from its MP3 tags, or else its file name. Files that are missing are left out, and the Music
section only shows when the game found at least one song. Each player's choice is saved with their settings. The
songs stream from the server (the race doesn't wait for them to load), loop, and follow the Music volume. Other
formats the browser can play (`.m4a`, `.ogg`, `.wav`...) work too when `list.txt` names them.

## Admin cheats

Not in the original game: the site's administrators get a cheat panel. "Administrators" are those the launcher
reports as admins (`Nene.user.isAdmin`: the site's administrators, and Milk users an admin picked for this game),
plus any username listed in `custom.json` under `admin.users`; `"admin": { "cheats": false }` removes the panel
for everyone. Other players see nothing of it.

The panel opens from the wrench button at the left edge of the screen, or with the <kbd>`</kbd> key:

* Speed (0.5× to 3×) and Rivals' speed (0×, which stops them, to 2×);
* Infinite items (the item stays after use), Invincible (hits, bombs, freezing and frogs do nothing), Star power;
* Get an item: any of the 25 items at once, the character-only ones included;
* Finish the race in 1st place, and Unlock all characters (Aya and Frog, saved).

The cheats work in solo races and are off online. A race in which one was on saves no Time Trials record and
unlocks nothing. On a local test server, `?admin` in the address turns the panel on.

## Online

Not in 0.2.1, whose Online button is greyed out: races of up to 4 players over the internet, with AI karts in the
other places of the 8-kart grid. It goes through nenecookie's relay (`/coop-relay`, `server/coop-relay.cjs`), so
it needs players signed in to the site. The Online button opens three choices:

* **Quick Match** puts you in an open race of this game, or opens one and waits for other players. Everyone picks
  a racer (character, vehicle, skin); the race starts 3 s after everyone is ready, or at the latest 45 s after a
  second player came in, on a circuit picked at random. Who comes in during a race waits in the lobby for the
  next one.
* **Create Room** opens a room and shows its 4-character code in a banner (with a "Copy code" button). Friends type
  the code in **Join Room**. The host picks a racer, then the cup and the circuit, which starts the race.
* In the race every player drives their own kart; the host's game drives the AI karts. Pausing does not stop the
  race (Restart is off); Quit leaves the room. When the first player finishes, the others have 40 s left. Next on
  the results goes back to the lobby. The host's results wait for the end of the race; in a quick match they go
  back to the lobby on their own 20 s after it, so that an idle host does not hold up the next race.
* A player who leaves, or whose connection drops, is replaced by an AI driver. When the host leaves, the room
  closes: in a race, the others' races go on offline against the AI; in the lobby, they go back to the menu.
* In a tab in the background the game keeps its part of the race going (from a worker's timer: browsers give
  hidden tabs no animation frames). Phones, though, suspend pages in the background: a host who switches apps
  stops the AI karts for everyone, and the relay drops a player it has not heard from for 10 s.
* The player's name is their nenecookie username. The admin cheats are off online.

**Quick match needs an update of the relay.** nenecookie's relay as it is has rooms by code only; Quick Match
then says so and offers Create Room. The update is `server-patches/coop-relay-quick-match.patch`: two messages,
`quick_match` (join the fullest open room of the same game, else open one) and `room_open` (the host takes the
room out of quick match during a race). From the root of a nothing-repo checkout:

```
git apply <path to fumoracing-nene>/server-patches/coop-relay-quick-match.patch
```

then restart the server. Rooms by code need nothing more.

## Controls

The keyboard and gamepad bindings are the original's. The touch controls are the only addition.

| | Keyboard | Gamepad | Touch |
|---|---|---|---|
| Menus | arrows, Z accept, X / Esc back | d-pad or left stick, A accept, B back | tap the buttons |
| Steer | Left / Right | left stick / d-pad | the steering pad, bottom left |
| Accelerate | Z | A / RT | automatic |
| Brake / reverse | X | B / LT | Brake |
| Jump (hold to drift) | C | LB / RB | Drift |
| Use item | Space | X / Y | Item |
| Look behind | Left Ctrl | – | – |
| Change camera (first person) | V | Back / View | – |
| Pause | Esc | Start | the pause button, top right |

The touch controls, for phones and tablets:

* The steering pad is one wide button for the left thumb. Each arrow is full lock; nearer the middle the kart
  turns gently, and the thumb can slide from one side to the other without lifting.
* The kart accelerates by itself while you drive by touch; holding Brake slows it down, then reverses. Drift
  (jump, hold to drift) is the big button in the corner, Item is to its left and shows the item in hand, Brake
  is above Drift.
* So nothing is hidden under a thumb, the HUD moves on touch screens: the position (or the Time Trials lap
  times) goes above the steering pad, the speedometer to the bottom centre, and the minimap, a little smaller,
  below the lap counter.
* A keyboard or gamepad takes over as soon as it is used: the kart stops accelerating by itself and the touch
  controls fade until the screen is touched again.
* The buttons' words are in `custom.json` ("Drift", "Item", "Brake") like the game's other texts.

On phones the game asks to be turned sideways, the race pauses when the tab is hidden, and the first tap
starts the sound (browsers allow audio only after a gesture, hence the "Click or press a key" line on the
start-up screen, which the original does not have).

Settings, records, unlocked characters and the last selection are kept in `localStorage` and in the
launcher's save slots (`Nene.onSave` / `Nene.onLoad`).

## Differences from the original

Known approximations and gaps:

* The karts drive 1.2 times as fast as the original's, on purpose (`SPEED` in `js/kart.js`; 1 gives the original's
  speed). The original was measured by running it: its standard kart does 73 on the road and 45 on grass, half of
  the 145 in its KartStats, because the game never gives a kart more than half throttle. Here it does 87 and 54.
  Acceleration, steering, gravity and the items run faster by the same factor, so karts take the same lines and
  jumps as before, only sooner. Like the original's, the speedometer says KM/H but shows metres per second.
* The kart physics and the AI drivers are re-implementations (the original uses PhysX rigidbodies and
  compiled code). They use the original's numbers (KartStats, VehicleData, the item table), but the handling is
  close, not identical. The karts collide with the circuits' mesh and capsule colliders (tree trunks, lamps,
  rocks, signs) and step over anything up to the step offset of the original's CharacterController (0.5 m, plus
  Unity's default skin width of 0.08 m, so the 0.5 m road edges of Purplefield can be climbed back onto).
  The steering value the camera reads follows the decompiled VehicleCharacter code.
  As in that code, slopes speed a kart up downhill and never slow it uphill.
* The AI drivers go flat out along the racing line, slow down only as much as the bend ahead needs (what the
  kart can still turn at that speed), and drift through long bends for the drift boost. They catch up a little
  when behind the player and ease off a little when ahead (8 % at most). Like the original, there is no
  difficulty setting. A kart that stops making progress (stuck against a wall) is put back on the line.
* The AI drivers attack the players, an addition of this port. Up to three at a time go for the same player: one or two
  get in front, block the way, swing across in a drift and hit the brakes; the others ram from the side again and
  again, and in bends push from the inside. After 7 to 13 seconds an attacker lets go and the player has a moment of
  peace. In side to side crashes the kart that is rammed is thrown further, and running into the back of a kart costs
  more speed than it does in the original. How many attack, for how long and how often is in `DIFFICULTY` in
  `js/race.js` (`gang`, `rage`, `calm`; the game uses `normal`, and `gang: 0` turns the attacks off).
* The items follow the decompiled item code with the numbers of the game's prefabs (`PROJ` in `tools/export_items.py`,
  `FROGS` in `js/items.js`). Thrown items fly at the original's speeds (80 to 250 m/s) times `SPEED`, like the karts:
  stars and rocks break on walls, yin-yangs bounce, the homing ones follow the track to the racer one place ahead, the Ofuda goes for first
  place and, like Fantasy Seal, comes down on its target and explodes. Insanity reverses the steering for 6 seconds,
  frogs are traps left on the road, and the bunny runs at karts that come near and pulls at the wheel for 3 seconds.
  What differs:
  * frogs and the other items that the original carries until a second press are used with one press;
  * homing items steer along the racing line instead of the original's trigger boxes, and homing items thrown
    backwards go for the racer one place behind;
  * the AI drivers' choice of when to use an item is the port's own. How they drive while Insanity reverses their
    steering follows the original's AIController.
* Rendering is three.js, not Unity's deferred renderer. The circuits use the original's baked lighting, a real-time
  sun shadow set up like the original's default quality level ("Medium": 75 m, one cascade), the sun intensity in
  gamma space as the original's graphics settings have it, and the race camera's bloom and per-circuit HDR colour
  grading. What is still approximated:
  * surfaces use a Lambert model instead of Unity's Standard BRDF, without normal maps or specular highlights.
    The fumos are the exception: their Standard materials have black specular and zero smoothness, which leaves
    the BRDF's Disney diffuse, and the port uses that;
  * the objects lit by light probes get the probe lighting interpolated as Unity does (per renderer, through the
    probes' tetrahedra), except that all moving objects (karts, items) share the probes at the player's kart, and
    beyond the shadow distance they don't use the probes' baked sun occlusion;
  * the grass, rock, terrain, water and retro shaders are approximations; the leaf and bark shaders follow the
    decompiled ones, the leaves' wind sway (and its moving shadows) included;
  * material colours stored as HDR (a component above 1, as in the leaf shaders' second colour) are used as
    stored, while the others are converted from sRGB to linear. That is what makes the menu canopy match the
    original's screenshots, but why Unity passes them that way was not established.
* TextMeshPro texts (`js/sdftext.js`) use the game's font atlases, glyph metrics, kerning and materials, TMP's
  layout (word wrap, auto size, alignment, mono spacing, `<color>`) and its Distance Field shaders (face, outline,
  underlay, glow). Rich-text tags other than `<color>`, `<mspace>` and `<br>` are dropped (the game's texts use
  only those). Each text is drawn into a canvas lined up with the screen's pixels, so it stays sharp where the
  browser has standard CSS `zoom` (the canvases are scaled with it); elsewhere, and for texts in rotated nodes, the
  browser resamples it. Texts in scaled nodes (the countdown) can be a pixel off the original's. Without WebGL the
  texts fall back to CSS text in the same fonts (`assets/fonts/`).
* The uGUI blends in linear light. The port blends in sRGB, so it compensates: `js/ui.js` adjusts the alpha of
  translucent colours, and `export_ui.py` remaps the partial alpha of the sprites to match. This is close, but
  not exact.
* The Grand Prix ceremony is a simple placeholder.
* On the results screen the sun casts no shadow on the fumo. In the original it may, coarsely; that was not checked.
* Custom Race's "UFO" item type plays like Default. The Grand Prix extra items for players with few points
  are not ported.
* The Music Room plays the in-game versions of the tracks.
* The version text in the bottom-left corner (game name, author, build, itch.io) is hidden.
* Of the Video options only the field of view applies. The screen mode, resolution and quality rows show what
  the original's show (the mode and resolution are the screen's), but they change nothing in a browser.
* In a window taller than it is wide (a desktop browser; phones ask to be turned sideways) the race camera widens
  its vertical field of view, up to 90°, so the track stays in view.
* Online play, the Online menu's three buttons, the lobby (the other players in the selection screen's P2-P4
  boxes), its banner and its dialogs are additions; the original has no online mode to compare with.
* The touch controls (see Controls) are additions, and so is moving the HUD out from under them on touch
  screens. Looking behind and changing the camera have no touch buttons.
* The loading scene's fumo only bobs (its exact animation is approximated).
* The off-screen racer indicators are placed approximately.
* The particle systems (menu diorama, circuits, selection backdrop) are simulated on the CPU with the original's
  settings, as the particle quality option's default (all on) activates them, and drawn with the decompiled
  Particles/Standard Unlit shader. What is approximated:
  * their random numbers are not Unity's, so the dust puffs, leaves, fog and mist are not at the same places from
    one frame to the next;
  * the stretched sun rays and water streaks are centred on their particle;
  * the lit ones (Youkai Mountain's waterfall spray, the igloo's smoke) use Unity's Standard lighting for a
    camera-facing surface, without their normal map and with the reflections approximated by the ambient light.
    Youkai Mountain's waterfall mist may come out denser and whiter than in the game's own circuit picture;
  * in low-performance mode (very slow devices) the circuits are drawn without their particle systems, as with
    the original's lowest particle quality.

The screenshots of the original used for comparison were taken under Wine with a software renderer. Where they
disagree with the game's data, the port follows the data: mottled shadows at the start of Forest of Magic that
neither the geometry, the sun direction nor the baked shadowmask produce (likely a depth-precision artefact of
that renderer), and the menu's dust and light beams, which that renderer does not draw at all (they look the same
with the particle quality option at its lowest) but which show in the developer's own screenshots.

## Layout

```
games/fumoracing/      the game (copy this into nenecookie)
  game.json icon.png index.html
  custom.json   every text and link, editable (see "Changing texts and links")
  music/     your own songs and list.txt (see "Custom music")
  css/       ui.css (canvas rendering) game.css (page, touch controls)
  js/        main.js    app controller: scenes, saves, loop
             ui.js      renders the exported uGUI canvases (rect transforms, images, TMP text, tweens)
             sdftext.js TextMeshPro text from the game's SDF atlases (layout and shaders)
             nav.js     uGUI-style menu navigation        input.js  original bindings, gamepad, touch
             menu.js    main menu, race menu, options, extras
             select.js  character / vehicle / skin, cup and circuit, custom race selection
             hud.js     race HUD, GlobalHUD (countdown, minimap, results), pause
             race.js kart.js items.js world.js track.js env.js fx.js    the race
             fumos.js   character, skin and vehicle models    post.js   menu post-processing
             particles.js   Shuriken particle systems (menu diorama and circuits)
             audio.js   music, sound effects and mixer groups
             songs.js   custom music: finds the songs in music/ (not in the original)
             online.js  client of nenecookie's relay (rooms, quick match, messages)
             netplay.js online play: lobby, quick match, race start, kart and item sync (not in the original)
             netui.js   the online banner, notices and dialogs
             admin.js   the admin cheat panel (not in the original)
             models.js  old model pack, used only by the dev viewers
  assets/    ui/ (canvases, sprites, phrases, data)  fumos/  tracks/<id>/  fx/ (particle textures)  items/
             audio/  fonts/  sky/
             vendor/three.module.min.js
tools/       Python exporters that produce assets/ from the original game (UnityPy)
dev/         static dev server (with nenecookie's relay for online tests), model and track viewers,
             Playwright tests, make_custom.py (rebuilds custom.json from the game data, keeping its edits)
server-patches/  coop-relay-quick-match.patch: quick match for nenecookie's relay (see "Online")
server/      the game on its own server: server.mjs, start files, make_zip.py, and coop-relay.cjs, which is
             nenecookie's relay (server/coop-relay.cjs of nothing-repo) with that patch applied
```

### Local run

```
node dev/serve.mjs 8099      # stubs /sdk/nene.js
open http://localhost:8099/games/fumoracing/
node dev/tests/flow.cjs quick out/    # menu -> Quick Race -> drive -> pause (also: custom, tt)
node dev/tests/admin.cjs out/         # the admin cheats
```

For online races between local tabs, `node dev/serve.mjs 8099 --relay <nothing-repo>/server/coop-relay.cjs`
runs nenecookie's relay too (without sign-in), patched or not; `?name=Alice` in the address sets the player's
name there. `node dev/tests/online.cjs <nothing-repo checkout> out/` tests quick match, rooms by code, a host in a
hidden tab, the host leaving and the relay without the patch (it patches a copy of the relay and starts its own
servers on ports 8096 and 8097).

### Regenerating the assets (optional)

`pip install UnityPy numpy pillow`, ffmpeg on PATH, extract the original zip, then point the tools at the
Addressables folder: `FUMO_BUNDLES=<.../StreamingAssets/aa/StandaloneWindows64/>` (see the header of each
script):

* `export_ui.py`: the canvases of the menu, selection, HUD, GlobalHUD, splash and ceremony scenes, sprites,
  phrases and the data assets (`assets/ui/`); `anim.py` decodes the Animator clips. With canvas names after the
  folder it exports only those (`export_ui.py <out> insanity`: the overlay of Reisen's item).
* `export_selbg.py`: the 3D backdrop of the selection scene, behind its canvas: camera, sprite, lights and the
  smoke particle systems (`assets/ui/selbg.json`; the smoke texture goes to `assets/fx/`).
* `export_fumos.py`: every character, skin and vehicle model (`assets/fumos/`).
* `export_track.py <CAB-name> out/<id> --tex-max 1024 --lod 1`: a circuit or the menu diorama, with its
  lightmaps and its colliders (mesh and capsule colliders, marking those on the layer the race camera's wall
  check uses). Winter Misty Lake and Youkai Mountain also need `--max-extent 1e9` so the huge lake and backdrop
  pieces are kept. The game's custom Unity shaders (`LayeredHeightSurface`, `SnowySurface`, `SnowLeaves`,
  `NormalLeaves`) are emulated in `js/track.js`.
* `export_fx.py <scene> <out dir> [<texture dir>]`: the particle systems of the menu diorama or of a circuit
  (`menu`, `forest`, `mistylake`, `mountains`, `purplefield`), as the particle quality option's default activates
  them (`assets/tracks/<id>/fx.json`; the textures, shared by all scenes, go to `assets/fx/`).
* `export_sdf.py <out dir>`: the TextMeshPro font assets (atlases, glyph tables, kerning, materials) for
  `js/sdftext.js` (`assets/ui/sdf_*.json`, `sdf_*.png`).
* `export_items.py`: the item table, icons and models. `export_env.py`: sky, fog, ambient and sun per scene.
* `export_audio.py`, `export_audio_extra.py`, `export_audio_ui.py`: music, sound effects and engine loops.

## Credits and licensing

Touhou Fumo Racing is a fan-made game by HonkyHood; Touhou Project and its characters belong to ZUN / Team
Shanghai Alice. The models, textures, UI art, music and sounds are taken from the original game's files and keep
their owners' copyrights (some come from third-party asset packs and sound libraries). They are included here at
the repository owner's request and **only with the permission of those owners**; do not redistribute without it.

Fonts (`assets/fonts/`), the two the game's text is set in:

* Alphakind, © 2020 Khurasan, all rights reserved: the font file embedded in the original game. Check its
  licence before deploying publicly.
* Liberation Sans (TextMeshPro's default font): the official release, SIL Open Font License 1.1
  (`OFL-LiberationSans.txt`).

The code in `games/fumoracing/js`, `css`, `index.html`, `tools` and `dev` was written for this port.
three.js is MIT licensed.
