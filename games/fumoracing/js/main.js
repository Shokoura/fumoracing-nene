// Touhou Fumo Racing 0.2.1 for the web (nenecookie launcher). The app follows the original game's scenes:
//   bootstrap ("Loading content / Wait warmly...") -> splash -> menu2 over the "render" diorama -> selection ->
//   loading -> circuit (race, PlayerHUD, GlobalHUD) -> results / scoreboard -> next circuit or the Grand Prix ceremony.
import * as THREE from '../assets/vendor/three.module.min.js';
import { UI, loadCanvas, updateTweens } from './ui.js';
import { updateSdfTexts } from './sdftext.js';
import { Audio } from './audio.js';
import { Input } from './input.js';
import { Fumos } from './fumos.js';
import { Items, ITEM_SFX } from './items.js';
import { loadTrack, windTime } from './track.js';
import { applyEnv, updateSunShadow, setProbe, LIGHT_K } from './env.js';
import { Race } from './race.js';
import { RaceCamera } from './camera.js';
import { Hud, raceScore } from './hud.js';
import { Menu } from './menu.js';
import { Selection, Pick, LOCKED, LAYERS } from './select.js';
import { Post } from './post.js';
import { ParticleFX } from './particles.js';
import { Admin, cheats } from './admin.js';
import { Net, validCode } from './netplay.js';
import { loadSongs } from './songs.js';

const $ = (s) => document.querySelector(s);
const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);
const ref = (s) => (typeof s === 'string' && s[0] === '@' ? s.slice(1) : s);
const rnd = (a) => a[(Math.random() * a.length) | 0];
const pad = (n, w) => String(n).padStart(w, '0');
const u2t = (p) => new THREE.Vector3(-p[0], p[1], p[2]);                       // Unity -> three.js (x mirrored)
const uq = (q) => new THREE.Quaternion(q[0], -q[1], -q[2], q[3]).normalize();
// (dev/make_custom.py lists the texts of tx calls with a quoted text in custom.json: keep them literal)
const tx = (s) => UI.text(s);
const fill = (s, v) => s.replace(/\{(\w+)\}/g, (m, k) => (k in v ? String(v[k]) : m));
const isLocal = /^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname);

// ------------------------------------------------------------------ original data the app needs
const SR = 44100; // MusicData loop points are in samples
const MUSIC_FILE = {
  Menu: 'music_menu', CharSelect: 'music_charselect', CustomSelect: 'music_customselect', TrackSelect: 'music_trackselect',
  Forest: 'music_forest', Mountains: 'music_mountains', Purplefield: 'music_purplefield', WistyLake: 'music_mistylake',
  Results: 'music_results', GrandPrixCeremony: 'music_ceremony', FullPower: 'music_fullpower',
};
// Music Room entries -> the in-game versions of the same pieces (the "mr-" files were not exported)
const ROOM_MUSIC = { Menu: 'Menu', Selection: 'CharSelect', Forest: 'Forest', Mountains: 'Mountains', Purplefield: 'Purplefield', WinterMistyLake: 'WistyLake', Results: 'Results', FullPower: 'FullPower' };
const CIRCUIT_MUSIC = { forest: 'Forest', mountains: 'Mountains', purplefield: 'Purplefield', wintermistylake: 'WistyLake' };
const TRACK_DIR = { forest: 'forest', mountains: 'mountains', purplefield: 'purplefield', wintermistylake: 'mistylake' };
const SPLASH_LEN = 12.617;   // splash canvas animation "splashtext"
const RESULTS_DELAY = 2.5;   // after the player crosses the line
const QUICK_RESULTS = 20;    // online, quick match: the host's results go back to the lobby this long after the race's end
const AYA_TIME = 190;        // Time Trials on Youkai Mountain at or under this unlocks Aya
// the EETrigger hidden on Winter Misty Lake (three.js coordinates): touching it unlocks Frog
const FROG_BOX = { c: [-502.6, -14.69, -951.1], h: [21.26, 10.35, 17.53], rot: THREE.MathUtils.degToRad(4.7) };
// "render" scene: PlayerCamera and the two FakePlayerModelSpawners (Unity coordinates)
const MENU_CAM = { p: [7.016, 0.3, 3.73], q: [0.0349, 0, 0, 0.9994], fov: 35 };
const MENU_SPOTS = [{ p: [8.021, -0.397, 7.366], q: [0, 0.9441, 0, -0.3297] }, { p: [7.31, -0.397, 8.524], q: [0, 0.9412, 0, -0.3379] }];
// the "render" scene's post-processing: its camera is a PlayerCamera, so the global volumes on its volume layer are
// the camera's own (PP_BLOOM, PP_CC) and the scene's PPDOF / PPCC (priority 99: its LDR grading wins over PP_CC's
// HDR mode). PPCC's profile also holds a bloom, but switched off: the bloom is PP_BLOOM's, the race camera's.
const RACE_BLOOM = { intensity: 2, threshold: 1, softKnee: 0.617, diffusion: 7.64 };
const MENU_PP = {
  dof: { focusDistance: 4.22, aperture: 5.6, focalLength: 75, kernelSize: 3 },
  bloom: RACE_BLOOM,
  grading: { temperature: -1, tint: 0, saturation: 0, brightness: -11, contrast: 12, lift: [0.9699, 0.9504, 1, 0], gamma: [1, 0.8946, 0.8213, 0.0785], gain: [0.9422, 0.9387, 1, 0] },
};
// the race camera (PlayerCamera prefab): PP_BLOOM and PP_CC (HDR grading, no tone mapping) are on by default (their
// options' value 0), and each circuit's global "PP" volume grades its colours (Purple Field has none)
const RACE_GRADING = {
  forest: { temperature: -3, tint: -4, lift: [0.9844, 1, 0.9966, 0], gamma: [0.8042, 0.8054, 1, 0], gain: [1, 0.9475, 0.8801, 0] },
  wintermistylake: { temperature: 10, lift: [0.9516, 0.9702, 1, 0], gamma: [0.9817, 0.9758, 1, 0], gain: [0.9609, 0.951, 1, 0] },
  mountains: { temperature: 2, lift: [0.9534, 0.9414, 1, 0], gamma: [0.8836, 0.9376, 1, 0], gain: [0.9914, 0.9831, 1, 0] },
  purplefield: {},
};
const MENU_ENV = {
  fog: { on: true, color: [0.6078, 0.9529, 1.0], density: 0.015 },
  ambient: { mode: 1, sky: [1.0, 0.9405, 0.8255], equator: [0.6249, 0.8551, 0.8774], ground: [0.8666, 1.0, 0.3632], intensity: 0 },   // as stored (see ambientScale)
  sky: { image: 'assets/sky/day.webp', tint: [0.5, 0.5, 0.5], exposure: 1, rotation: 0 },
  sun: { dir: [0.1756, 0.5136, -0.8398], color: [1, 1, 1], intensity: 1 },
};

// ------------------------------------------------------------------ saves (localStorage + the launcher's save slots)
const KEY = 'fumoracing.v2';
const save = { vol: {}, lang: '', tt: {}, unlocks: {}, custom: null, pick: null, fov: 60, bgm: { race: 'original', menu: 'original' } };
function mergeSave(s) {
  if (!s || typeof s !== 'object') return;
  if (s.vol && typeof s.vol === 'object') for (const [k, v] of Object.entries(s.vol)) if (typeof v === 'number') save.vol[k] = clamp(v, 0, 1);
  if (typeof s.lang === 'string') save.lang = s.lang;
  if (typeof s.fov === 'number' && isFinite(s.fov)) save.fov = clamp(Math.round(s.fov), 40, 150);
  if (s.tt && typeof s.tt === 'object') for (const [sc, r] of Object.entries(s.tt)) { if (r && isFinite(r.total) && !(save.tt[sc] && save.tt[sc].total <= r.total)) save.tt[sc] = r; }
  if (s.unlocks && typeof s.unlocks === 'object') for (const [k, v] of Object.entries(s.unlocks)) if (v) save.unlocks[k] = true;
  if (s.custom && typeof s.custom === 'object') save.custom = s.custom;
  if (s.pick && typeof s.pick === 'object') save.pick = s.pick;
  if (s.bgm && typeof s.bgm === 'object') for (const k of ['race', 'menu']) if (typeof s.bgm[k] === 'string') save.bgm[k] = s.bgm[k];
}
try { mergeSave(JSON.parse(localStorage.getItem(KEY) || 'null')); } catch { /* no storage */ }
const persist = () => { try { localStorage.setItem(KEY, JSON.stringify(save)); } catch { /* no storage */ } };

// ------------------------------------------------------------------ renderer
const isTouch = matchMedia('(pointer:coarse)').matches || 'ontouchstart' in window;
const canvas = $('#gl');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: !isTouch, powerPreference: 'high-performance' });
renderer.setClearColor(0x000000, 1);
renderer.shadowMap.enabled = true; renderer.shadowMap.type = THREE.PCFSoftShadowMap;   // the sun's real-time shadow in races
let lowPerf = false;   // set when even the lowest resolution runs slowly: the next races go without real-time shadows and post-processing
let raceProbes = null; // the circuit's baked light probes (see renderRace)
let raceFx = null;     // the circuit's particle systems (none in low-performance mode, like the original's lowest particle quality)
let racePP = false;    // the race is drawn through the race camera's post-processing
const camera = new THREE.PerspectiveCamera(60, 1, 0.1, 2000);
const menuCam = new THREE.PerspectiveCamera(MENU_CAM.fov, 1, 0.05, 2000);
const loadCam = new THREE.PerspectiveCamera(60, 1, 0.3, 1000);
let post = null; // menu post-processing (off where half-float render targets are missing)
let pixelRatio = Math.min(window.devicePixelRatio || 1, isTouch ? 1.5 : 1.75), prMax = pixelRatio;
function resize() {
  prMax = Math.min(window.devicePixelRatio || 1, isTouch ? 1.5 : 1.75); pixelRatio = clamp(pixelRatio, 0.6, prMax);
  renderer.setPixelRatio(pixelRatio); renderer.setSize(innerWidth, innerHeight, false);
  for (const c of [camera, menuCam, loadCam]) { c.aspect = innerWidth / innerHeight; c.updateProjectionMatrix(); }
  $('#rotate').hidden = !(isTouch && innerHeight > innerWidth);
  // the loading text scales with the screen like the canvases (reference 1280 x 720)
  document.documentElement.style.setProperty('--k', String(Math.min(innerWidth / 1280, innerHeight / 720)));
}

// ------------------------------------------------------------------ app (what the menu / selection / HUD modules use)
const audio = new Audio();
const input = new Input();
const app = {
  uiRoot: $('#ui'), input, renderer, audio, busy: false,
  get lastPick() { return save.pick; },
  set lastPick(p) { save.pick = p; persist(); },
  get customOptions() { return save.custom; },
  set customOptions(c) { save.custom = c; },
  sfx: (name, o = {}) => audio.sfx(name, { group: 'ui', ...o }),
  playMusic, stopMusic: (fade = 0.5) => { want = null; audio.stopMusic(fade); },
  volume: (k) => audio.volume(k),
  setVolume: (k, v) => { audio.setVolume(k, v); save.vol[k] = v; persist(); },
  setLang: (l) => { UI.setLang(l); save.lang = UI.lang; persist(); },
  fov: () => save.fov,                                 // the race camera reads it when a race starts, like the original
  setFov: (v) => { save.fov = clamp(Math.round(v), 40, 150); persist(); },
  // custom music (js/songs.js; not in the original): Options > Audio > Race Music / Menu Music
  songs: () => songs,
  bgm: (kind) => save.bgm[kind] || 'original',
  setBgm(kind, v) {
    save.bgm[kind] = v; persist();
    if (kind === 'menu') { menuSong = null; if (state === 'menu' || state === 'select') playMusic(want ? want[0] : 'Menu', { ...(want ? want[1] : {}), restart: true }); }
  },
  isUnlocked: (id) => !!save.unlocks[id],
  record: (scene) => save.tt[scene] || null,
  fmtTime: (t) => { const ms = Math.floor(Math.max(0, t || 0) * 1000 + 1e-6); return `${pad(Math.floor(ms / 60000), 2)}:${pad(Math.floor(ms / 1000) % 60, 2)}.${pad(ms % 1000, 3)}`; },
  quit() { if (window.Nene && Nene.inLauncher) Nene.quit(); else if (history.length > 1) history.back(); },
  toMenu, startSelection, startGame, menuFumos: randomMenuFumos,
  // online (js/netplay.js; not in the original 0.2.1)
  goOnline, leaveOnline, onlineStart, onlineLost,
  onlineLobby: () => { if (state === 'select' && sel.mode === 'Online') sel.showLobby(); },
  playerName: () => (isLocal && new URLSearchParams(location.search).get('name')) || (window.Nene && Nene.user && Nene.user.username) || '',
  aiRacers,
  get net() { return net; },
  get selMode() { return state === 'select' ? sel.mode : null; },
  get state() { return state; },
  get paused() { return paused; },                     // (for tests)
  get menuFx() { return menuFx; },
  get raceFx() { return raceFx; },
  get hud() { return hud; },                           // (for tests)
  get race() { return race; },                         // (for tests)
  get menu() { return menu; },                         // (for tests)
  get sel() { return sel; },                           // (js/netplay.js places its banner on the selection screen)
  get admin() { return admin; },                       // (for tests)
};
window.__app = app;
for (const [k, v] of Object.entries(save.vol)) audio.setVolume(k, v);

// ------------------------------------------------------------------ music (MusicManager + the MusicPlayUI toast)
let want = null; // [key, opts] asked for before sound could start
// custom music: the songs found in music/ and the ones playing for the menus and for this race (Shuffle picks one)
let songs = [], menuSong = null, raceSong = null;
const RACE_KEYS = new Set(Object.values(CIRCUIT_MUSIC));
function pickSong(kind, keep) {
  const v = save.bgm[kind] || 'original'; if (v === 'original' || !songs.length) return null;
  if (v === 'shuffle') return keep && songs.includes(keep) ? keep : rnd(songs);
  return songs.find((x) => x.file === v) || null;
}
function playMusic(key, opts = {}) {
  want = [key, opts];
  if (!audio.ready) return;
  const { layered = false, room = false, toast = true } = opts;
  // the race's music and the menus' (main menu and selection screens) can be the site's own songs
  const kind = room ? null : RACE_KEYS.has(key) ? 'race' : key === 'Menu' || layered ? 'menu' : null;
  const song = kind === 'race' ? raceSong : kind === 'menu' ? (menuSong = pickSong('menu', menuSong)) : null;
  if (song) {
    const same = audio.music && audio.music.key === 'stream:' + song.url;
    if (same && !opts.restart) return;
    audio.playStream(song.url, { fade: 0.3, resume: kind === 'race' && !!opts.restart, onError: () => { songs = songs.filter((x) => x !== song); if (raceSong === song) raceSong = null; if (menuSong === song) menuSong = null; playMusic(key, { ...opts, restart: true }); } });
    if (!same && toast) hud.toast(song.name);
    return;
  }
  if (room) key = ROOM_MUSIC[key] || key;
  const md = UI.data.Music[key]; if (!md) return;
  const loop = [md._loopStart / SR, md._loopEnd / SR];
  if (layered) {
    const files = LAYERS.map((k) => MUSIC_FILE[k]), same = audio.music && audio.music.key === files.join('+');
    audio.playMusic(files, loop[0], loop[1], { layer: Math.max(0, LAYERS.indexOf(key)), fade: 0.02 });
    if (!same && toast) hud.toast(md._displayName);
    return;
  }
  const file = MUSIC_FILE[key]; if (!file) return;
  if (audio.music && audio.music.key === file) { if (!opts.restart) return; audio.stopMusic(0.05); }
  audio.playMusic(file, loop[0], loop[1], { fade: 0.02 });
  if (toast && !room) hud.toast(md._displayName);
}
function unlockAudio() {
  const was = audio.ready; audio.unlock();
  if (!was && audio.ready) {
    audio.preload(['sfx_menu_move', 'sfx_menu_select', 'sfx_menu_back', 'sfx_mode_select', 'sfx_char_move', 'sfx_char_select', 'sfx_char_cancel', 'sfx_char_submove', 'sfx_char_subselect', 'sfx_go', 'sfx_count', 'sfx_plop', 'sfx_pickup']);
    if (want && state !== 'splash' && state !== 'boot') playMusic(want[0], want[1]);
  }
}
addEventListener('pointerdown', unlockAudio, { passive: true });
addEventListener('keydown', unlockAudio);

// ------------------------------------------------------------------ modules
const hud = new Hud(app), menu = new Menu(app), sel = new Selection(app), net = new Net(app);
// admin cheats (js/admin.js; not in the original): for the site's administrators, in solo races
const admin = new Admin({
  race: () => (state === 'race' && race && !race.online ? race : null),
  online: () => !!(state === 'race' && race && race.online),
  items: () => Object.keys(items.defs).map((id) => [id, items.icon(id)]),
  canFinish: () => !!(race && race.state === 'racing' && race.player && !race.player.finished),
  give(id) {
    const P = this.race() && race.player; if (!P || P.finished) return;
    race.cheated = true; P.item = id; P.itemLock = 0; P.chain = null; hud.itemSet(id);
  },
  finish() {
    if (!this.race()) return;
    race.cheated = true;
    // (inside the race's update, so the results follow as after a real finish)
    race.queue.push(() => { const P = race.player; if (P && !P.finished && race.state === 'racing') race.kartFinished(P); });
  },
  unlockAll() {
    let n = 0; for (const id of new Set(Object.values(LOCKED))) if (!save.unlocks[id]) { save.unlocks[id] = true; n++; }
    if (n) persist(); return n;
  },
});
let items = null, tracks = [], splash = null, ceremonyCv = null, menuFx = null;

// ------------------------------------------------------------------ menu diorama ("render" scene)
const menuScene = new THREE.Scene();
{
  menuCam.position.copy(u2t(MENU_CAM.p));
  const Q = new THREE.Quaternion(...MENU_CAM.q); // the Unity rotation turns Unity vectors; mirror the result
  const f = new THREE.Vector3(0, 0, 1).applyQuaternion(Q), up = new THREE.Vector3(0, 1, 0).applyQuaternion(Q);
  menuCam.up.set(-up.x, up.y, up.z); menuCam.lookAt(menuCam.position.clone().add(new THREE.Vector3(-f.x, f.y, f.z)));
}
let menuRacers = [], menuTok = 0;
/** RandomCharactersTrigger: two random characters on random vehicles every time the menu scene loads
 *  (tests may name them: [{ char, vehicle }, { char, vehicle }]) */
async function randomMenuFumos(fixed) {
  const tok = ++menuTok;
  for (const r of menuRacers) menuScene.remove(r.group); menuRacers = [];
  const chars = availableChars(), a = rnd(chars); let b = rnd(chars); for (let i = 0; i < 8 && b === a; i++) b = rnd(chars);
  const picks = fixed || [a, b].map((c) => ({ char: c, vehicle: randomVehicle(c, 'QuickRace') }));
  const list = await Promise.all(picks.map((o) => Fumos.racer(UI.data, o).catch(() => null)));
  if (tok !== menuTok) return;
  list.forEach((r, i) => { if (!r) return; r.group.position.copy(u2t(MENU_SPOTS[i].p)); r.group.quaternion.copy(uq(MENU_SPOTS[i].q)); menuScene.add(r.group); menuRacers.push(r); });
}

// ------------------------------------------------------------------ loading scene (black, the racer's fumo from behind, "LOADING")
// the "loading" scene (Unity coordinates): Main Camera at (0, 0, -10), fov 60; Fumo at (0, -4.72, 7.81) whose
// pivot runs LoadingAnim (_amp 1, _rate 4) and whose "place" child holds the model turned 180 degrees, scale 10
const LOADING = { cam: [0, 0, -10], fumo: [0, -4.72, 7.81], place: [0, 1, 0, 0], scale: 10, light: [0.0844, -0.2821, 0.0249, 0.9553], amp: 1, rate: 4 };
const loadScene = new THREE.Scene(); loadScene.background = new THREE.Color(0x000000);
loadCam.near = 0.3; loadCam.far = 1000; loadCam.position.copy(u2t(LOADING.cam)); loadCam.lookAt(u2t([0, 0, 0]));
{
  const d = new THREE.DirectionalLight(0xffffff, 1.0 * LIGHT_K);
  d.position.set(0, 0, 1).applyQuaternion(uq(LOADING.light)).multiplyScalar(-10); loadScene.add(d);
  loadScene.add(new THREE.HemisphereLight(0xdfe6f2, 0x4a4a52, 0.9 * LIGHT_K));
}
const loadRoot = new THREE.Group(); loadRoot.position.copy(u2t(LOADING.fumo)); loadScene.add(loadRoot);
const loadPivot = new THREE.Group(); loadRoot.add(loadPivot);
// (the exported fumo models face the other way round from the game's fumo prefabs: turn them back)
const loadPlace = new THREE.Group(); loadPlace.quaternion.copy(uq(LOADING.place)).multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI));
loadPlace.scale.setScalar(LOADING.scale); loadPivot.add(loadPlace);
let loadT = 0;
async function showLoading(on, char, skin) {
  $('#loadtxt').hidden = !on;
  if (!on) return;
  loadPlace.clear(); loadT = 0;
  try { const f = await Fumos.fumo(Fumos.modelName(char, skin), 'hi'); loadPlace.clear(); loadPlace.add(f); } catch { /* the text alone */ }
}

// ------------------------------------------------------------------ scenes / states
let state = 'boot', race = null, raceCam = null, raceScene = null, game = null, paused = false, resultsT = 0, finished = false, frogDone = false, fpMusic = 0, resultsIdle = 0;

function availableChars() { return Object.keys(UI.data.Characters).filter((c) => !LOCKED[c] || save.unlocks[LOCKED[c]]); }
function randomVehicle(c, mode) {
  const gm = ((UI.data.GameModes[mode] || [])[0] || [])[1] || {}, ex = new Set((gm._vehicleExclusionRDM || []).map(ref));
  const vs = Pick.vehicles(c).filter((v) => !ex.has(v));
  return rnd(vs.length ? vs : Pick.vehicles(c));
}
function engineKind(v) {
  const s = ref((UI.data.Vehicles[v] || {})._stats) || '';
  return /Bike|Broom|Genji/.test(s) ? 'bike' : /Skate/.test(s) ? 'skate' : /Cart|Cleaner/.test(s) ? 'cart' : 'kart';
}
function colorsOf(c, skin) {
  const sd = skin ? UI.data.Skins[skin] : null;
  return sd && sd._vehicleColorsOverride ? sd._vehicleColors : UI.data.Characters[c]._vehicleColors;
}
const displayName = (c) => UI.tr(UI.data.Characters[c]._displayName, c);

function toMenu(page = 'main') {
  sel.close(); hud.end(); hud.hideResults(); if (ceremonyCv) ceremonyCv.show(false); if (splash) splash.show(false); cer = null;
  disposeRace(); game = null; showLoading(false); setTouch(false);
  state = 'menu'; menu.open(page); randomMenuFumos(); if (menuFx) menuFx.prewarm();
}
function startSelection(mode) {
  menu.close(); hud.end(); hud.hideResults(); disposeRace(); setTouch(false); if (splash) splash.show(false);
  state = 'select'; sel.open(mode);
}

// ------------------------------------------------------------------ a game: one circuit, or the cup's circuits for a Grand Prix
async function startGame(o) {
  sel.close(); menu.close(); persist(); if (splash) splash.show(false);
  const p = o.player || save.pick || { char: 'Reimu', skin: null, vehicle: 'Kart' };
  const n = o.mode === 'TimeTrials' ? 1 : clamp(o.players | 0 || 8, 1, 100);
  const me = { char: p.char, skin: p.skin || null, vehicle: p.vehicle, isPlayer: true, name: (window.Nene && Nene.user && Nene.user.username) || displayName(p.char) };
  // CPUs: random characters with random vehicles (GameMode._vehicleExclusionRDM) and skins
  const pool = availableChars().filter((c) => c !== p.char); const lineup = [me];
  let bag = [];
  for (let i = 1; i < n; i++) {
    if (!bag.length) bag = pool.slice().sort(() => Math.random() - 0.5);
    const c = bag.pop();
    lineup.push({ char: c, skin: rnd(Pick.skins(c)), vehicle: randomVehicle(c, o.mode), isPlayer: false, name: displayName(c) });
  }
  for (const r of lineup) { r.colors = colorsOf(r.char, r.skin); r.stats = Pick.stats(r.vehicle); r.points = 0; }
  game = { ...o, lineup, idx: 0, laps: clamp(o.laps | 0 || 5, 1, 99) };
  await runCircuit();
}

async function runCircuit() {
  const g = game, ck = g.circuits[g.idx], cd = UI.data.Circuits[ck], scene = cd._scene, dir = TRACK_DIR[scene];
  const P = meEntry();
  hud.end(); hud.hideResults(); disposeRace(); setTouch(false); paused = false; finished = false; frogDone = false; resultsT = 0;
  state = 'loading'; audio.stopMusic(0.3); want = null; raceSong = pickSong('race'); menuSong = null;
  showLoading(true, P.char, P.skin);
  const info = tracks.find((t) => t.id === dir);
  let track, visuals, fx;
  try {
    audio.preload([...ITEM_SFX, 'sfx_boost', 'sfx_hit', 'sfx_bomb', 'sfx_land', 'sfx_jump', 'sfx_freeze', 'sfx_ofuda', 'sfx_star', MUSIC_FILE[CIRCUIT_MUSIC[scene]], 'music_results']);
    [track, visuals, fx] = await Promise.all([
      loadTrack(`assets/tracks/${dir}`, { renderer }),
      Promise.all(g.lineup.map((r) => Fumos.racer(UI.data, { char: r.char, skin: r.skin, vehicle: r.vehicle, lod: r.isPlayer ? 'hi' : 'lo' }))),
      // the circuit's particle systems, as its ParticlesActivator shows them at the default particle quality
      lowPerf ? null : new ParticleFX().load(`assets/tracks/${dir}/`, { env: info.env }).catch((e) => { console.warn('particles', e); return null; }),
    ]);
  } catch (e) { console.error(e); showLoading(false); toMenu('main'); return; }
  if (state !== 'loading' || game !== g) return;
  raceScene = new THREE.Scene(); applyEnv(raceScene, info, { shadows: !lowPerf, probes: !!track.probes }); raceScene.add(track.group); raceProbes = track.probes;
  raceFx = fx; if (fx) raceScene.add(fx.group);
  racePP = !!post && !lowPerf;
  if (racePP) post.setProfile({ bloom: RACE_BLOOM, grading: { hdr: true, ...(RACE_GRADING[scene] || {}) } });
  camera.far = info.far || 1500; camera.updateProjectionMatrix();
  const racers = g.lineup.map((r, i) => ({ ...r, visual: visuals[i] }));
  race = new Race({
    track, items, scene: raceScene, laps: g.laps, countdown: g.mode === 'TimeTrials' ? 3 : 5, custom: g.custom || null, difficulty: 'normal',
    // online: the host's grid, waiting for the host's go
    ...(g.online ? { roster: racers, me: net.me, isHost: net.isHost, hooks: net.hooks(), wait: true } : { racers, cheats: admin.on ? cheats : null }),
  });
  window.__race = race;
  hud.begin(race, { mode: g.mode, circuit: ck, scene, laps: g.laps, camera });
  raceCam = new RaceCamera(camera, race, { fov: save.fov });
  showLoading(false); setTouch(true);
  state = 'race';
  playMusic(CIRCUIT_MUSIC[scene]);
  audio.startEngine(engineKind(P.vehicle));
  if (g.online) { if (net.on) net.loaded(race); else race.begin(); }   // (offline when the room closed while it loaded)
}
/** this player's racer in the game's lineup */
function meEntry() { return game.lineup.find((r) => r.isPlayer) || game.lineup[0]; }

function disposeRace() {
  if (raceCam) { raceCam.dispose(); raceCam = null; }
  if (race) { race.dispose(); race = null; }
  if (raceScene) { raceScene.traverse((o) => { if (o.isMesh && o.geometry && !o.geometry.userData.shared) o.geometry.dispose(); }); raceScene = null; }
  raceFx = null;
  audio.stopEngine(); fpMusic = 0;
}

// ------------------------------------------------------------------ race frame
function setPaused(on) {
  paused = on; hud.setPaused(on, !!(game && game.online));
  if (on) audio.stopEngine(); else audio.startEngine(engineKind(meEntry().vehicle));
  setTouch(!on);
  input.consume();
}
const IDLE = { steer: 0, accel: 0, brake: 0, drift: false, item: false, behind: false, view: false };
const probeSH = new Float32Array(27), probeAt = new THREE.Vector3();
function renderRace() {
  if (!drawing) return;
  updateSunShadow(raceScene, camera);
  // the karts' light probe lighting, interpolated where the player's kart is (around the middle of its bounds)
  if (raceProbes && race && race.player) setProbe(raceScene, raceProbes.sample(probeAt.copy(race.player.pos).setY(race.player.pos.y + 0.6), probeSH));
  if (racePP && post) post.render(raceScene, camera); else renderer.render(raceScene, camera);
}
function updateRace(dt) {
  const online = !!game.online;
  if (paused) {
    const a = hud.updatePause(input);
    if (a === 'resume' || (a === 'restart' && online)) setPaused(false);
    else if (a === 'restart') { paused = false; hud.setPaused(false); runCircuit(); return; }
    else if (a === 'quit') { paused = false; hud.setPaused(false); if (online) net.leave(); toMenu(online ? 'online' : 'main'); return; }
    if (!online) { renderRace(); return; }   // (online the race goes on under the pause screen)
  }
  const inp = paused ? IDLE : input.drive();
  if (inp.pause && race.state !== 'done') { setPaused(true); renderRace(); return; }
  const P = race.player;
  if (inp.item && race.state !== 'countdown' && race.state !== 'waiting' && !P.finished) race.useItem(P, inp.behind || input.down('down'));
  race.update(dt, inp);
  raceEvents();
  raceCam.update(dt, { behind: inp.behind, view: inp.view });
  if (raceFx && drawing) raceFx.update(dt, camera);
  hud.update(dt); updateTouch();
  if (!paused) audio.updateEngine(clamp(Math.abs(P.speed) / (P.vmax || 40), 0, 1.3), inp.accel, P.drift.on, !!(P.surface & 1));
  const scene = UI.data.Circuits[game.circuits[game.idx]]._scene;
  // FullPower: its own music while the star lasts
  if (fpMusic && P.star <= 0) { fpMusic = 0; playMusic(CIRCUIT_MUSIC[scene], { restart: true, toast: false }); }
  // the hidden unlock on Winter Misty Lake
  if (!frogDone && !save.unlocks.frog && !race.cheated && scene === 'wintermistylake') {
    const b = FROG_BOX, dx = P.pos.x - b.c[0], dz = P.pos.z - b.c[2], c = Math.cos(b.rot), s = Math.sin(b.rot);
    if (Math.abs(dx * c - dz * s) <= b.h[0] && Math.abs(P.pos.y - b.c[1]) <= b.h[1] && Math.abs(dx * s + dz * c) <= b.h[2]) { frogDone = true; unlock('frog'); }
  }
  if (finished && !paused) { resultsT -= dt; if (resultsT <= 0) { showRaceResults(); return; } }
  if (drawing) tune(dt);
  renderRace();
}

function raceEvents() {
  const P = race.player;
  for (const e of race.events) {
    const mine = !e.kart || e.kart === P;
    switch (e.type) {
      case 'count': hud.count(e.n); break;
      case 'go': hud.count(0); break;
      case 'lap': hud.lap(e); break;
      case 'pickup': hud.itemGiven(e.item); break;
      case 'useitem': audio.sfx(items.sfx(e.item), { vol: mine ? 1 : 0.5, group: 'item' }); break;
      case 'star': if (e.kart === P) { fpMusic = 1; playMusic('FullPower', { restart: true, toast: false }); } break;
      case 'insane': if (e.kart === P && P.reversed > 0) hud.insane(true); audio.sfx('sfx_warning', { vol: mine ? 1 : 0.4, group: 'item' }); break;
      case 'frogged': audio.sfx('sfx_bnuuy', { vol: mine ? 1 : 0.5, group: 'item' }); break;
      case 'explode': audio.sfx('sfx_bomb', { vol: clamp(1 - e.pos.distanceTo(P.pos) / 120, 0.1, 1), group: 'explosion' }); break;
      case 'kartHit': case 'hit': audio.sfx('sfx_hit', { vol: mine ? 1 : 0.45 }); break;
      case 'bump': audio.sfx('sfx_hit', { vol: 0.35, rate: 1.6 }); break;
      case 'land': if (e.kart === P) audio.sfx('sfx_land', { vol: 0.8 }); break;
      case 'boost': if (e.kart === P) audio.sfx('sfx_boost', { vol: 0.8 }); break;
      case 'splash': case 'fall': if (e.kart === P) audio.sfx('sfx_freeze', { vol: 0.7 }); break;
      case 'playerfinish': finished = true; resultsT = RESULTS_DELAY; raceCam.end(); break;
      // online: the time after the first player's finish ran out before this player's
      case 'done': if (game.online && !finished) { finished = true; resultsT = 1.5; raceCam.end(); } break;
      default: break;
    }
  }
}

// ------------------------------------------------------------------ results
function estimateTime(k) {
  if (k.finished) return k.finishTime;
  const total = race.path.n * race.laps, done = Math.max(0.01, k.progress), t = Math.max(1, race.raceTime);
  return t + Math.max(0, total - done) / (done / t) + 0.5;
}
function showRaceResults() {
  const g = game, P = race.player; state = 'results'; finished = false; resultsIdle = 0; setTouch(false); audio.stopEngine();
  race.updateRanks();
  const order = race.karts.map((k) => ({ k, t: estimateTime(k) }))
    .sort((a, b) => (a.k.finished && b.k.finished ? a.t - b.t : a.k.finished ? -1 : b.k.finished ? 1 : a.t - b.t));
  const n = order.length;
  const rows = order.map(({ k, t }, i) => {
    const r = g.lineup[k.entry ?? race.karts.indexOf(k)], pts = raceScore(i, n);
    if (g.mode === 'GrandPrix') r.points += pts; else r.points = pts;
    return { char: r.char, skin: r.skin, vehicle: r.vehicle, name: r.name, rank0: i, time: t, score: r.points, diff: pts, colors: r.colors, isPlayer: k === P, human: k === P || !!k.human };
  });
  // Time Trials: TimeTrials.FinishGame keeps the best total per circuit (tt.save); not after an admin cheat
  if (g.mode === 'TimeTrials' && !race.cheated) {
    const sc = UI.data.Circuits[g.circuits[g.idx]]._scene, prev = save.tt[sc];
    if (!prev || P.finishTime < prev.total) { save.tt[sc] = { total: P.finishTime, laps: P.lapTimes.slice(0, race.laps), char: g.lineup[0].char, vehicle: g.lineup[0].vehicle }; persist(); }
    if (sc === 'mountains' && P.finishTime <= AYA_TIME) unlock('aya');
  }
  hud.end();
  const info = tracks.find((t) => t.id === TRACK_DIR[UI.data.Circuits[g.circuits[g.idx]]._scene]);
  hud.showResults(rows, { scoreboard: g.mode !== 'TimeTrials', env: info ? info.env : null });
  playMusic('Results');
}
function updateResults(dt) {
  if (race) { race.update(dt, { steer: 0, accel: 0, brake: 0, drift: false }); raceCam.update(dt); renderRace(); }
  const g = game, wait = !!(g.online && net.on && net.isHost && race && !race.over);   // the host drives the AI karts until the race is over
  hud.resultsWait(wait);
  let act = hud.updateResults(dt, input);
  // quick match: a host who stays on the results would hold up the room's next race, so the host goes back on its own
  if (g.online && net.on && net.isHost && net.quick && !wait && (resultsIdle += dt) > QUICK_RESULTS) act = 'next';
  if (act !== 'next') return;
  if (g.online) {
    if (wait) return;
    hud.hideResults();
    if (net.on) { net.toLobby(); startSelection('Online'); } else toMenu('online');
    return;
  }
  hud.hideResults();
  if (g.mode === 'GrandPrix' && g.idx < g.circuits.length - 1) { g.idx++; runCircuit(); return; }
  if (g.mode === 'GrandPrix') { showCeremony(); return; }
  startSelection(g.mode);
}

function unlock(id) {
  if (save.unlocks[id]) return; save.unlocks[id] = true; persist();
  hud.unlocked(id === 'aya' ? 'Aya' : 'Frog', id === 'aya' ? 'UNLOCKED_AYA' : 'UNLOCKED_FROG');
}

// ------------------------------------------------------------------ Grand Prix ceremony (the ceremony scene's canvas)
let cer = null;
async function showCeremony() {
  const g = game; disposeRace(); state = 'ceremony'; input.consume();
  const ranked = g.lineup.slice().sort((a, b) => b.points - a.points), place = ranked.indexOf(g.lineup[0]);
  if (!ceremonyCv) ceremonyCv = await loadCanvas('ceremony', { z: 40, root: app.uiRoot });
  const cv = ceremonyCv; cv.show(true);
  const ct = cv.find('CompleteText'), pt = cv.find('PlayerText');
  if (ct) ct.setTr(['GP_1PLACE', 'GP_2PLACE', 'GP_3PLACE'][place] || 'GP_LOSE');
  if (pt) pt.setText(g.lineup[0].name);
  // the podium: the cup's top three racers
  cer = { scene: new THREE.Scene(), t: 0 };
  applyEnv(cer.scene, { env: MENU_ENV });
  const podium = await Promise.all(ranked.slice(0, 3).map((r) => Fumos.racer(UI.data, { char: r.char, skin: r.skin, vehicle: r.vehicle }).catch(() => null)));
  if (state !== 'ceremony' || !cer) return;
  const base = u2t(MENU_SPOTS[0].p), spots = [[0, 0, 0], [1.3, 0, 0.6], [-1.3, 0, 0.6]];
  podium.forEach((r, i) => { if (!r) return; r.group.position.copy(base).add(new THREE.Vector3(...spots[i])); r.group.rotation.y = Math.PI; cer.scene.add(r.group); });
  if (menuScene.userData.track) cer.scene.add(menuScene.userData.track.clone());
  cer.look = base.clone().add(new THREE.Vector3(0, 0.45, 0));
  playMusic('GrandPrixCeremony');
}
function updateCeremony(dt) {
  if (cer && cer.look) {
    cer.t += dt;
    camera.fov = 35; camera.position.copy(cer.look).add(new THREE.Vector3(Math.sin(cer.t * 0.15) * 0.8, 0.55, -5.2)); camera.lookAt(cer.look); camera.updateProjectionMatrix();
    renderer.render(cer.scene, camera);
  } else renderer.clear();
  if (input.hit('ok') || input.hit('cancel')) { app.sfx('sfx_menu_select'); ceremonyCv.show(false); cer = null; toMenu('race'); }
}

// ------------------------------------------------------------------ online (js/netplay.js; not in the original 0.2.1)
/** CPU racers for an online grid: random characters (not the players'), vehicles and skins, as in a Quick Race */
function aiRacers(n, exclude = []) {
  const all = availableChars(), pool = all.filter((c) => !exclude.includes(c)), out = []; let bag = [];
  for (let i = 0; i < n; i++) {
    if (!bag.length) bag = (pool.length ? pool : all).slice().sort(() => Math.random() - 0.5);
    const c = bag.pop();
    out.push({ char: c, skin: rnd(Pick.skins(c)), vehicle: randomVehicle(c, 'QuickRace'), name: displayName(c) });
  }
  return out;
}
/** the Online menu's buttons: kind 'quick' | 'create' | 'join' (code: the room code typed in) */
async function goOnline(kind, code = '') {
  const ui = net.ui, title = { quick: tx('Quick Match'), create: tx('Create Room'), join: tx('Join Room') }[kind];
  app.busy = true;
  const close = () => { ui.close(); app.busy = false; input.consume(); };
  if (kind === 'join' && !code) { askCode('', ''); return; }
  let cancelled = false;
  ui.dialog({
    title, busy: true,
    text: kind === 'quick' ? tx('Looking for a race...') : kind === 'create' ? tx('Opening a room...') : fill(tx('Joining room {code}...'), { code }),
    buttons: [{ label: tx('Cancel'), cancel: true, act: () => { cancelled = true; net.cancel(); close(); } }],
  });
  try { await net.connect(kind, code); } catch (e) {
    if (cancelled || e.cancelled) return;
    const buttons = [{ label: tx('OK'), primary: true, cancel: true, act: () => (kind === 'join' ? askCode(code, '') : close()) }];
    if (e.oldRelay) buttons.unshift({ label: tx('Create Room'), act: () => goOnline('create') });
    ui.dialog({ title, error: e.message, buttons });
    return;
  }
  if (cancelled) { net.leave(); return; }
  close(); startSelection('Online');
}
function askCode(value, error) {
  const ui = net.ui; app.busy = true;
  ui.dialog({
    title: tx('Join Room'), text: tx('Type the code of the room.'), error, input: { value, placeholder: 'ABCD', label: tx('Room code') },
    buttons: [
      { label: tx('Back'), cancel: true, act: () => { ui.close(); app.busy = false; input.consume(); } },
      { label: tx('Join'), primary: true, act: (d) => { const c = d.input.value.toUpperCase(); if (validCode(c)) goOnline('join', c); else askCode(c, tx('A room code has 4 letters and numbers.')); } },
    ],
  });
}
function leaveOnline() { net.leave(); toMenu('online'); }
/** the host started a race (msg: { r, circuit, laps, roster: [{char, skin, vehicle, name, peer, slot}] }) */
function onlineStart(m) {
  net.ui.close(); app.busy = false;
  sel.close(); menu.close(); hud.end(); hud.hideResults(); if (ceremonyCv) ceremonyCv.show(false); if (splash) splash.show(false); cer = null;
  if (paused) { paused = false; hud.setPaused(false); }
  const lineup = m.roster.map((r) => ({
    char: r.char, skin: r.skin || null, vehicle: r.vehicle, peer: r.peer, slot: r.slot, isPlayer: r.peer === net.me, human: r.peer > 0,
    name: r.peer ? r.name : displayName(r.char), colors: colorsOf(r.char, r.skin), stats: Pick.stats(r.vehicle), points: 0,
  }));
  game = { mode: 'Online', online: true, circuits: [m.circuit], idx: 0, laps: m.laps, lineup };
  runCircuit();
}
/** the room is gone: a race goes on offline (the AI takes over the other karts), else back to the Online menu */
function onlineLost(text) {
  if ((state === 'race' || state === 'results') && race && race.online) {
    for (const k of race.karts) race.takeOver(k);
    race.begin();
    net.ui.notice(`${text} ${tx('The race goes on offline.')}`, 6);
    return;
  }
  if (state === 'select' || state === 'loading' || state === 'menu') {
    if (state !== 'menu') toMenu('online');
    app.busy = true;
    net.ui.dialog({ title: tx('Online'), error: text, buttons: [{ label: tx('OK'), primary: true, cancel: true, act: () => { net.ui.close(); app.busy = false; input.consume(); } }] });
  }
}

// ------------------------------------------------------------------ touch controls (the only addition to the original's controls)
// A steering pad (slide a thumb across it: the arrows are full lock, nearer the middle turns gently), Drift (C: jump, hold
// to drift), Item (Space), Brake (X) and Pause (Esc). The kart accelerates by itself while driving by touch (js/input.js).
const touchEl = $('#touch'), steerPad = touchEl.querySelector('.steer'), itemBtn = touchEl.querySelector('.item');
const [steerL, steerR] = steerPad.children;
let touchLabels = false, touchItem = null, steerId = null;
function setTouch(on) {
  on = !!on && isTouch;
  if (!on) {
    input.stick = 0; steerId = null; input.hold('jump', false); input.hold('brake', false);
    for (const b of touchEl.querySelectorAll('.on')) b.classList.remove('on');
  }
  touchEl.hidden = !on;
  if (on) layoutTouch();
}
/** the HUD moves out from under the controls, and the pause button goes beside the lap counter */
function layoutTouch() {
  if (touchEl.hidden || !hud.race) return;
  if (!touchLabels) {
    touchLabels = true;
    touchEl.querySelector('.brake b').textContent = tx('Brake');
    touchEl.querySelector('.item b').textContent = tx('Item');
    touchEl.querySelector('.drift b').textContent = tx('Drift');
  }
  hud.touchLayout(steerPad.getBoundingClientRect());
  const r = hud.lapsBox(), pz = touchEl.querySelector('.pause');
  pz.style.right = Math.round(innerWidth - r.left + 10) + 'px';
  pz.style.top = Math.round(Math.max(8, r.top + r.height / 2 - 20)) + 'px';
}
addEventListener('resize', () => requestAnimationFrame(layoutTouch));
/** per frame in a race: the item button shows the item in hand; the controls fade while a keyboard or gamepad drives */
function updateTouch() {
  if (touchEl.hidden) return;
  const it = hud.item, id = it && it.state === 'ready' ? it.id : null;
  if (id !== touchItem) {
    touchItem = id;
    const d = id && UI.data.Items[id], key = d && typeof d._sprite === 'string' ? d._sprite.replace(/^spr:/, '') : null;
    itemBtn.classList.toggle('ready', !!key); itemBtn.firstElementChild.style.backgroundImage = key ? `url(${UI.url(key)})` : '';
  }
  touchEl.classList.toggle('idle', !input.touchDrive);
}
function steerAt(e) {
  const r = steerPad.getBoundingClientRect(), dx = (e.clientX - (r.left + r.width / 2)) / (r.width / 2), a = Math.abs(dx);
  input.stick = Math.sign(dx) * (a < 0.1 ? 0 : Math.min(1, (a - 0.1) / 0.4));
  steerL.classList.toggle('on', dx < -0.1); steerR.classList.toggle('on', dx > 0.1);
}
steerPad.addEventListener('pointerdown', (e) => {
  e.preventDefault(); if (steerId !== null) return;
  steerId = e.pointerId; unlockAudio(); input.touchDrive = true;
  try { steerPad.setPointerCapture(e.pointerId); } catch { /* */ }
  steerAt(e);
});
steerPad.addEventListener('pointermove', (e) => { if (e.pointerId === steerId) { e.preventDefault(); steerAt(e); } });
for (const ev of ['pointerup', 'pointercancel', 'lostpointercapture']) {
  steerPad.addEventListener(ev, (e) => {
    if (e.pointerId !== steerId) return;
    steerId = null; input.stick = 0; steerL.classList.remove('on'); steerR.classList.remove('on');
  });
}
for (const b of touchEl.querySelectorAll('[data-h]')) {
  const a = b.dataset.h;
  const down = (e) => { e.preventDefault(); unlockAudio(); input.touchDrive = true; b.classList.add('on'); input.hold(a, true); try { b.setPointerCapture(e.pointerId); } catch { /* */ } };
  const up = (e) => { e.preventDefault(); b.classList.remove('on'); input.hold(a, false); };
  b.addEventListener('pointerdown', down); b.addEventListener('pointerup', up); b.addEventListener('pointercancel', up); b.addEventListener('lostpointercapture', up);
}
for (const b of touchEl.querySelectorAll('[data-p]')) {
  b.addEventListener('pointerdown', (e) => { e.preventDefault(); e.stopPropagation(); unlockAudio(); input.touchDrive = true; input.press(b.dataset.p); b.classList.add('on'); setTimeout(() => b.classList.remove('on'), 120); });
}
touchEl.addEventListener('contextmenu', (e) => { e.preventDefault(); e.stopPropagation(); });

// ------------------------------------------------------------------ main loop
let last = performance.now(), fAcc = 0, fN = 0, splashT = 0, drawing = true;
function tune(dt) {
  fAcc += dt; fN++;
  if (fAcc < 2) return;
  const fps = fN / fAcc; fAcc = 0; fN = 0;
  if (fps < 30 && pixelRatio <= 0.65 && state === 'race') lowPerf = true;
  if (fps < 40 && pixelRatio > 0.65) { pixelRatio = Math.max(0.65, pixelRatio - 0.15); resize(); }
  else if (fps > 58 && pixelRatio < prMax) { pixelRatio = Math.min(prMax, pixelRatio + 0.1); resize(); }
}
function frame(now) { requestAnimationFrame(frame); step(now, true); }
/** one frame of the game; draw false: a tick of a hidden tab, which updates the game without drawing it */
function step(now, draw) {
  drawing = draw;
  // like Unity's maximum delta time: the game keeps real time down to 10 frames a second (physics sub-steps)
  const dt = Math.min(0.1, Math.max(0.001, (now - last) / 1000)); last = Math.max(last, now);
  input.update(dt);
  updateTweens(dt);
  net.update(dt);
  if (!paused) windTime.value += dt;   // Unity's _Time stops with the game
  switch (state) {
    case 'splash':
      splashT += dt; if (draw) renderer.clear();
      if (splashT >= SPLASH_LEN) { splash.show(false); toMenu('main'); }
      break;
    case 'menu':
      if (!draw) break;
      menu.update(dt); if (menuFx) menuFx.update(dt, menuCam);
      if (post) { if (post.profile !== MENU_PP) post.setProfile(MENU_PP); post.render(menuScene, menuCam); } else renderer.render(menuScene, menuCam);
      break;
    case 'select': if (draw) { renderer.clear(); sel.update(dt); sel.backdrop.render(renderer, post, dt); } break;
    case 'loading': loadT += dt; loadPivot.position.y = Math.sin(loadT * LOADING.rate) * LOADING.amp; if (draw) renderer.render(loadScene, loadCam); break;
    case 'race': updateRace(dt); break;
    case 'results': updateResults(dt); break;
    case 'ceremony': updateCeremony(dt); break;
    default: if (draw) renderer.clear();
  }
  if (draw) updateSdfTexts();   // the UI texts this frame changed
}
// A hidden tab gets no animation frames. Online that would stop this player's part of the race (the host's: the AI
// karts and the room), so a worker's timer, which browsers do not slow down in hidden tabs, ticks the game instead.
let ticker = null;
function hiddenTicks(on) {
  if (on && !ticker) {
    try {
      const url = URL.createObjectURL(new Blob(['setInterval(() => postMessage(0), 33);'], { type: 'text/javascript' }));
      ticker = new Worker(url); URL.revokeObjectURL(url);
      ticker.onmessage = () => { if (document.hidden && net.on) step(performance.now(), false); };
    } catch { ticker = null; }
  } else if (!on && ticker) { ticker.terminate(); ticker = null; }
}

// ------------------------------------------------------------------ boot
/** the page's own texts, as custom.json may change them */
function pageTexts() {
  const set = (el, orig) => { const t = UI.text(orig); if (el && t !== orig) el.innerText = t; };
  set($('#boot p'), 'Loading content\nWait warmly...'); set($('#tap'), 'Click or press a key');
  set($('#rotate div'), 'Turn your device sideways'); set($('#loadtxt'), 'LOADING');
}
async function boot() {
  resize(); addEventListener('resize', resize); addEventListener('orientationchange', () => setTimeout(resize, 200));
  requestAnimationFrame(frame);
  const status = $('#boot p');
  try {
    if (typeof DecompressionStream === 'undefined') throw new Error('This browser is too old to run the game (no DecompressionStream).');
    if (!renderer.getContext()) throw new Error('WebGL is not available.');
    await UI.load();
    pageTexts();
    if (save.lang) UI.setLang(save.lang);
    else if (window.Nene && Nene.inLauncher) { try { const u = await Promise.race([Nene.ready, new Promise((r) => setTimeout(r, 1500))]); if (u && u.lang && UI.hasLang(u.lang)) UI.setLang(u.lang); } catch { /* */ } }
    const [meta] = await Promise.all([
      fetch('assets/tracks.json').then((r) => r.json()),
      Fumos.init(renderer), document.fonts.load('32px Alphakind'), document.fonts.load('16px "Liberation Sans"'),
    ]);
    tracks = meta.tracks;
    loadSongs().then((l) => { songs = l; menu.showMusicRows(l.length > 0); }).catch((e) => console.warn('custom music', e));
    const [it, mt, fx] = await Promise.all([
      Items.load('assets/items', renderer), loadTrack('assets/tracks/menu', { renderer }),
      new ParticleFX().load('assets/tracks/menu/').catch((e) => { console.warn('menu particles', e); return null; }),
      hud.load(), menu.load(), sel.load(),
    ]);
    items = it; applyEnv(menuScene, { env: MENU_ENV }); menuScene.add(mt.group); menuScene.userData.track = mt.group;
    // the falling leaves and the light shafts (the scene's ParticlesActivator, at the default particle quality)
    if (fx) { menuFx = fx; menuScene.add(fx.group); }
    try {
      if (renderer.extensions.has('EXT_color_buffer_float') || renderer.extensions.has('EXT_color_buffer_half_float')) { post = new Post(renderer, { lite: isTouch }); post.setProfile(MENU_PP); }
    } catch (e) { console.warn('post-processing off', e); post = null; }
    splash = await loadCanvas('splash', { z: 50, root: app.uiRoot }); splash.show(false);
  } catch (e) {
    console.error(e); status.textContent = e.message || String(e); return;
  }
  // browsers only start sound after a click or a key press
  if (!audio.ready) {
    $('#tap').hidden = false;
    await new Promise((ok) => { const go = () => { removeEventListener('pointerdown', go); removeEventListener('keydown', go); ok(); }; addEventListener('pointerdown', go); addEventListener('keydown', go); });
    unlockAudio();
  }
  $('#boot').hidden = true;
  // splash: the logo, then the disclaimer (Logo / Text (TMP) alpha animation), with its music
  state = 'splash'; splashT = 0; splash.show(true);
  const walk = (n) => { n.autoPlay(); n.kids.forEach(walk); }; walk(splash.root);
  audio.playMusic('music_splash', 0, 0, { loop: false, fade: 0.01 });
  input.consume();
  admin.init();
  window.__ready = true;
}

// launcher hooks
if (window.Nene) {
  Nene.onSave(() => JSON.parse(JSON.stringify(save)));
  Nene.onLoad((s) => { mergeSave(s); persist(); for (const [k, v] of Object.entries(save.vol)) audio.setVolume(k, v); if (save.lang) UI.setLang(save.lang); });
  Nene.onVisibility((v) => { if (!v && state === 'race' && !paused && race) setPaused(true); audio.suspend(!v); });
}
document.addEventListener('visibilitychange', () => {
  if (document.hidden && state === 'race' && !paused && race) setPaused(true);
  hiddenTicks(document.hidden);
});
boot();
