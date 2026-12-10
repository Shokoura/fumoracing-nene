// Touhou Fumo Racing - web port for nenecookie. Entry point: menus, loading and the main loop.
import { applyEnv } from './env.js';
import * as THREE from '../assets/vendor/three.module.min.js';
import { loadTrack } from './track.js';
import { loadModels } from './models.js';
import { Items, ITEM_SFX } from './items.js';
import { Race } from './race.js';
import { T } from './kart.js';
import { Audio } from './audio.js';
import { Input } from './input.js';

const $ = (s, r = document) => r.querySelector(s);
const h = (tag, attrs = {}, ...kids) => {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (k === 'class') e.className = v; else if (k === 'html') e.innerHTML = v; else if (k.startsWith('on')) e.addEventListener(k.slice(2), v); else if (v !== false && v != null) e.setAttribute(k, v === true ? '' : v);
  }
  for (const c of kids.flat()) if (c != null && c !== false) e.append(c.nodeType ? c : document.createTextNode(c));
  return e;
};
const fmt = (t) => { if (!isFinite(t)) return '-:--.--'; const m = Math.floor(t / 60), s = t - m * 60; return `${m}:${s < 10 ? '0' : ''}${s.toFixed(2)}`; };
const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);

// ------------------------------------------------------------------ persistence
const KEY = 'fumoracing.v1';
const defaults = () => ({ best: {}, last: { char: 'reimu', track: 'forest', laps: 3, diff: 'normal' }, settings: { music: 70, sfx: 80, quality: 'auto', auto: true, steer: 'buttons' } });
let save = defaults();
try { const s = JSON.parse(localStorage.getItem(KEY) || 'null'); if (s) { save = { ...save, ...s, last: { ...save.last, ...s.last }, settings: { ...save.settings, ...s.settings }, best: s.best || {} }; } } catch { /* ignore */ }
const persist = () => { try { localStorage.setItem(KEY, JSON.stringify(save)); } catch { /* storage unavailable */ } };
function mergeSave(s) {
  if (!s || typeof s !== 'object') return;
  for (const [tid, b] of Object.entries(s.best || {})) { const cur = save.best[tid] || {}; save.best[tid] = { lap: Math.min(cur.lap ?? Infinity, b.lap ?? Infinity), race: Math.min(cur.race ?? Infinity, b.race ?? Infinity) }; for (const k of ['lap', 'race']) if (!isFinite(save.best[tid][k])) delete save.best[tid][k]; }
  if (s.last) save.last = { ...save.last, ...s.last };
  if (s.settings) save.settings = { ...save.settings, ...s.settings };
  persist(); applySettings();
}
if (window.Nene) {
  Nene.onSave(() => JSON.parse(JSON.stringify(save)));
  Nene.onLoad((s) => mergeSave(s));
}

// ------------------------------------------------------------------ renderer
const isMobile = matchMedia('(pointer:coarse)').matches;
const canvas = $('#gl');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: !isMobile, powerPreference: 'high-performance', alpha: false });
renderer.setClearColor(0x0b0d1a);
const camera = new THREE.PerspectiveCamera(62, 1, 0.3, 1500);
let pixelRatio = 1, prMax = 1;
function qualityCap() {
  const q = save.settings.quality; const dpr = window.devicePixelRatio || 1;
  if (q === 'high') return Math.min(dpr, 2);
  if (q === 'medium') return Math.min(dpr, 1.35);
  if (q === 'low') return 0.75;
  return isMobile ? Math.min(dpr, 1.5) : Math.min(dpr, 1.75);
}
function resize() {
  prMax = qualityCap(); pixelRatio = Math.min(Math.max(pixelRatio, 0.6), prMax);
  renderer.setPixelRatio(pixelRatio);
  renderer.setSize(innerWidth, innerHeight, false);
  camera.aspect = innerWidth / innerHeight; camera.updateProjectionMatrix();
}
addEventListener('resize', resize); addEventListener('orientationchange', () => setTimeout(resize, 200));

const audio = new Audio(); window.__audio = audio;
const input = new Input(document.body);
function applySettings() {
  const s = save.settings;
  audio.setVolumes(s.music / 100 * 0.8, s.sfx / 100);
  input.settings.auto = !!s.auto; input.settings.style = s.steer === 'stick' ? 'stick' : 'buttons'; input.settings.tilt = s.steer === 'tilt';
  const t = $('#touch'); t.classList.toggle('stick', s.steer === 'stick'); t.classList.toggle('auto', !!s.auto); t.classList.toggle('tilt', s.steer === 'tilt');
  $('#stickzone').hidden = s.steer !== 'stick';
  pixelRatio = Math.min(pixelRatio, qualityCap()); resize();
}
const style = document.createElement('style'); style.textContent = '#touch.tilt #tSteer{display:none!important}'; document.head.append(style);

// ------------------------------------------------------------------ data
let items = null, models = null, trackList = [], meta = null, portraits = new Map();
const screenEl = $('#screen');
const setScreen = (el) => { screenEl.replaceChildren(el || ''); };

// ------------------------------------------------------------------ menu scene (3D preview behind the menus)
const menuScene = new THREE.Scene();
menuScene.background = new THREE.Color(0x141632);
menuScene.fog = new THREE.Fog(0x141632, 14, 40);
menuScene.add(new THREE.HemisphereLight(0xdde6ff, 0x3a2f60, 2.1));
const key = new THREE.DirectionalLight(0xffffff, 1.9); key.position.set(3, 5, 4); menuScene.add(key);
const rim = new THREE.DirectionalLight(0xff8fd0, 1.2); rim.position.set(-4, 2, -3); menuScene.add(rim);
const disc = new THREE.Mesh(new THREE.CylinderGeometry(3.4, 3.6, 0.2, 48), new THREE.MeshLambertMaterial({ color: 0x2a2d5a }));
disc.position.y = -0.12; menuScene.add(disc);
const ring = new THREE.Mesh(new THREE.TorusGeometry(3.3, 0.04, 8, 64), new THREE.MeshBasicMaterial({ color: 0xff8fd0 })); ring.rotation.x = Math.PI / 2; ring.position.y = 0.0; menuScene.add(ring);
let previewObj = null, previewT = 0;
function setPreview(id) {
  if (previewObj) menuScene.remove(previewObj);
  previewObj = models.build(id); previewObj.scale.setScalar(1.25); menuScene.add(previewObj);
}
function drawMenu(dt) {
  previewT += dt;
  if (previewObj) { previewObj.rotation.y = previewT * 0.7 + 0.5; previewObj.position.y = Math.sin(previewT * 2) * 0.03; previewObj.visible = state !== 'track'; }
  const a = camera.aspect, portrait = a < 1, W = innerWidth, H = innerHeight;
  camera.fov = portrait ? 50 : 36; camera.far = 100;
  camera.position.set(0, portrait ? 3.4 : 2.7, portrait ? 9.4 : 8.2); camera.lookAt(0, portrait ? 0.9 : 0.7, 0);
  // slide the 3D preview next to the menu panel
  let sx = 0, sy = 0;
  if (state === 'char') { if (portrait) sy = H * 0.17; else sx = W * 0.2; } else if (state === 'title' && !portrait) sx = -W * 0.2;
  else if (state === 'title') sy = -H * 0.12;
  if (sx || sy) camera.setViewOffset(W, H, sx, sy, W, H); else camera.clearViewOffset();
  camera.updateProjectionMatrix();
  renderer.render(menuScene, camera);
}

// portraits for the character buttons
function makePortraits() {
  const sc = new THREE.Scene(); sc.add(new THREE.HemisphereLight(0xffffff, 0x8888aa, 2.6)); const d = new THREE.DirectionalLight(0xffffff, 1.6); d.position.set(1, 2, 3); sc.add(d);
  const cam = new THREE.PerspectiveCamera(26, 1, 0.1, 20); cam.position.set(0, 0.72, 2.9); cam.lookAt(0, 0.62, 0);
  const SIZE = 144, rt = new THREE.WebGLRenderTarget(SIZE, SIZE, { samples: 4 });
  const buf = new Uint8Array(SIZE * SIZE * 4), c2 = document.createElement('canvas'); c2.width = c2.height = SIZE; const ctx = c2.getContext('2d');
  renderer.setPixelRatio(1);
  for (const c of models.list) {
    const m = new THREE.Mesh(c.fumoGeo, c.fumoMat); m.rotation.y = 0.35; sc.add(m);
    renderer.setRenderTarget(rt); renderer.setClearColor(0x000000, 0); renderer.clear(); renderer.render(sc, cam);
    renderer.readRenderTargetPixels(rt, 0, 0, SIZE, SIZE, buf);
    const img = ctx.createImageData(SIZE, SIZE);
    for (let y = 0; y < SIZE; y++) img.data.set(buf.subarray((SIZE - 1 - y) * SIZE * 4, (SIZE - y) * SIZE * 4), y * SIZE * 4);
    ctx.putImageData(img, 0, 0); portraits.set(c.id, c2.toDataURL('image/png'));
    sc.remove(m);
  }
  renderer.setRenderTarget(null); renderer.setClearColor(0x0b0d1a, 1); rt.dispose(); resize();
}

// ------------------------------------------------------------------ screens
function sfxClick() { audio.sfx('sfx_menu_select', { vol: 0.6 }); }
function sfxMove() { audio.sfx('sfx_menu_move', { vol: 0.5 }); }

function screenTitle() {
  state = 'title';
  const play = h('button', { class: 'btn primary', onclick: () => { audio.unlock(); sfxClick(); startMenuMusic(); screenChar(); } }, 'PLAY');
  const el = h('div', { class: 'scr title' },
    h('div', { class: 'logo' }, 'TOUHOU', h('br'), 'FUMO RACING'),
    h('div', { class: 'sub' }, 'nenecookie edition'),
    h('div', { class: 'row' }, play, h('button', { class: 'btn', onclick: () => { audio.unlock(); sfxClick(); screenSettings(screenTitle); } }, 'Settings')),
    h('div', { class: 'hint' }, input.isTouch ? 'Steer with the on-screen buttons. Hold DRIFT in a turn and release for a mini-turbo. Tap the item box to use items.' : 'Arrow keys / WASD to drive · Space to drift · E to use items · Esc to pause. Gamepads work too.'));
  setScreen(el);
}

function screenChar() {
  state = 'char'; setPreview(save.last.char);
  const list = h('div', { class: 'chars glass' });
  const name = h('div', { class: 'name' }), tag = h('div', { class: 'tag' }, 'Drag the list to browse');
  const sel = (id) => { save.last.char = id; name.textContent = models.chars.get(id).name; list.querySelectorAll('.chip').forEach((c) => c.classList.toggle('sel', c.dataset.id === id)); setPreview(id); persist(); };
  for (const c of models.list) {
    const chip = h('button', { class: 'chip', 'data-id': c.id, onclick: () => { sfxMove(); sel(c.id); } }, h('img', { src: portraits.get(c.id), alt: '' }), h('span', {}, c.name.split(' ')[0]));
    list.append(chip);
  }
  const el = h('div', { class: 'scr' },
    h('div', { class: 'top' }, h('h1', {}, 'Choose your racer'), h('div', { class: 'grow' }), h('button', { class: 'btn small', onclick: () => screenSettings(screenChar) }, 'Settings')),
    h('div', { class: 'charsel' }, h('div', { class: 'stage' }, name, tag), h('div', { class: 'side' }, list)),
    h('div', { class: 'foot' }, h('button', { class: 'btn', onclick: () => { sfxClick(); screenTitle(); } }, 'Back'), h('div', { class: 'grow' }), h('button', { class: 'btn primary', onclick: () => { sfxClick(); screenTrack(); } }, 'Next ▶')));
  setScreen(el); sel(save.last.char);
  list.querySelector('.chip.sel')?.scrollIntoView({ block: 'nearest' });
}

function screenTrack() {
  state = 'track';
  let sel = save.last.track; if (!trackList.find((t) => t.id === sel)) sel = trackList[0].id;
  const cards = h('div', { class: 'tracks' });
  const upd = () => cards.querySelectorAll('.tcard').forEach((c) => c.classList.toggle('sel', c.dataset.id === sel));
  for (const t of trackList) {
    const b = save.best[t.id] || {};
    cards.append(h('button', { class: 'tcard', 'data-id': t.id, onclick: () => { sfxMove(); sel = t.id; upd(); } },
      h('img', { src: t.thumb, alt: '', loading: 'lazy' }),
      h('div', { class: 'b' }, h('h3', {}, t.name), h('p', {}, t.blurb),
        h('div', { class: 'meta' }, h('span', {}, t.difficulty + (t.heavy && isMobile ? ' · large' : '')), h('span', {}, b.lap ? `★ ${fmt(b.lap)}` : '♪ ' + t.musicInfo.title.slice(0, 18))))));
  }
  const seg = (items, cur, cb) => { const s = h('div', { class: 'seg' }); items.forEach(([v, l]) => { const b = h('button', { class: v === cur ? 'on' : '', onclick: () => { sfxMove(); [...s.children].forEach((x) => x.classList.remove('on')); b.classList.add('on'); cb(v); } }, l); s.append(b); }); return s; };
  const opts = h('div', { class: 'opts' },
    h('div', {}, h('label', {}, 'Laps'), seg([[1, '1'], [3, '3'], [5, '5']], save.last.laps, (v) => { save.last.laps = +v; })),
    h('div', {}, h('label', {}, 'Rivals'), seg([['easy', 'Easy'], ['normal', 'Normal'], ['hard', 'Hard']], save.last.diff, (v) => { save.last.diff = v; })));
  const el = h('div', { class: 'scr' },
    h('div', { class: 'top' }, h('h1', {}, 'Choose a circuit')),
    cards,
    h('div', { class: 'foot' }, h('button', { class: 'btn', onclick: () => { sfxClick(); screenChar(); } }, 'Back'), h('div', { class: 'grow' }), opts, h('button', { class: 'btn primary', onclick: () => { sfxClick(); save.last.track = sel; persist(); startRace(sel); } }, 'START ▶')));
  setScreen(el); upd();
  cards.querySelector('.tcard.sel')?.scrollIntoView({ block: 'nearest', inline: 'center' });
}

function screenSettings(back) {
  const s = save.settings;
  const slider = (key, label) => h('div', { class: 'row2' }, h('div', {}, label), h('input', { type: 'range', min: 0, max: 100, step: 5, value: s[key], oninput: (e) => { s[key] = +e.target.value; applySettings(); persist(); } }));
  const sw = (key, label, hint) => { const b = h('button', { class: 'sw' + (s[key] ? ' on' : ''), 'aria-label': label, onclick: () => { s[key] = !s[key]; b.classList.toggle('on', s[key]); applySettings(); persist(); } }); return h('div', { class: 'row2' }, h('div', {}, label, hint ? h('small', {}, hint) : null), b); };
  const sel = (key, label, items, hint) => { const e = h('div', { class: 'seg' }); items.forEach(([v, l]) => { const b = h('button', { class: s[key] === v ? 'on' : '', onclick: async () => { if (key === 'steer' && v === 'tilt') { const ok = await input.enableTilt(); if (!ok) { b.textContent = 'No sensor'; return; } } s[key] = v; [...e.children].forEach((x) => x.classList.toggle('on', x === b)); applySettings(); persist(); } }, l); e.append(b); }); return h('div', { class: 'row2' }, h('div', {}, label, hint ? h('small', {}, hint) : null), e); };
  const el = h('div', { class: 'scr' }, h('div', { class: 'panel glass' },
    h('h2', {}, 'Settings'),
    slider('music', 'Music'), slider('sfx', 'Sound effects'),
    sel('quality', 'Graphics', [['auto', 'Auto'], ['high', 'High'], ['medium', 'Med'], ['low', 'Low']], 'Lower it if the game stutters'),
    input.isTouch ? sw('auto', 'Auto-accelerate', 'Hold the gas for you; use BRAKE to slow down') : null,
    input.isTouch ? sel('steer', 'Steering', [['buttons', 'Buttons'], ['stick', 'Stick'], ['tilt', 'Tilt']]) : null,
    h('div', { class: 'stack' }, h('button', { class: 'btn primary', onclick: () => { sfxClick(); (back || screenTitle)(); } }, 'Done'))));
  setScreen(el);
}

// ------------------------------------------------------------------ race
let state = 'boot', race = null, raceScene = null, trackData = null, curTrack = null, paused = false, hudCache = {}, mini = null, resultsT = 0;
const hud = $('#hud'), touchEl = $('#touch'), nitroBtn = $('#touch .nitro-btn');

function disposeRace() {
  if (race) { race.dispose(); race = null; }
  if (raceScene) { raceScene.traverse((o) => { if (o.isMesh && o.geometry) o.geometry.dispose(); }); raceScene = null; }
  trackData = null; audio.stopEngine();
}

async function startRace(trackId) {
  curTrack = trackList.find((t) => t.id === trackId);
  state = 'loading'; disposeRace(); paused = false;
  const bar = h('i'); const lbl = h('div', { class: 'sub' }, 'Loading ' + curTrack.name + '…');
  setScreen(h('div', { class: 'scr title' }, h('div', { class: 'logo' }, curTrack.name), lbl, h('div', { class: 'load' }, bar), h('div', { class: 'hint' }, curTrack.blurb)));
  audio.stopMusic(0.8);
  try {
    audio.preload([...ITEM_SFX, 'sfx_count', 'sfx_go', 'sfx_boost', 'sfx_pickup', 'sfx_hit', 'sfx_bomb', 'sfx_land', 'sfx_star', 'sfx_jump', 'sfx_freeze', 'sfx_ofuda', 'sfx_skid', 'sfx_dirt', 'engine_idle', 'engine_accel', curTrack.music]);
    trackData = await loadTrack(`assets/tracks/${trackId}`, { renderer, onProgress: (p) => { bar.style.width = `${Math.round(p * 100)}%`; } });
  } catch (e) {
    console.error(e); lbl.textContent = 'Could not load this circuit: ' + e.message;
    setScreen(h('div', { class: 'scr title' }, h('div', { class: 'logo' }, 'Oops'), lbl, h('div', { class: 'row' }, h('button', { class: 'btn primary', onclick: screenTrack }, 'Back')))); return;
  }
  buildRace();
}


function buildRace() {
  const t = curTrack;
  raceScene = new THREE.Scene();
  applyEnv(raceScene, t);
  raceScene.add(trackData.group);
  camera.far = t.far; camera.clearViewOffset(); camera.updateProjectionMatrix();
  const others = models.list.map((c) => c.id).filter((id) => id !== save.last.char);
  for (let i = others.length - 1; i > 0; i--) { const j = (Math.random() * (i + 1)) | 0; [others[i], others[j]] = [others[j], others[i]]; }
  race = new Race({ track: trackData, models, items, scene: raceScene, trackInfo: t, playerChar: save.last.char, chars: others, difficulty: save.last.diff, laps: save.last.laps, aiCount: 7 });
  race.player.name = (window.Nene?.user?.username) || 'You';
  mini = makeMinimap(race);
  state = 'race'; paused = false; resultsT = 0; hudCache = {};
  setScreen(null); hud.hidden = false; touchEl.hidden = !input.isTouch; applySettings();
  const mi = t.musicInfo;
  audio.playMusic(t.music, mi.loopStart, mi.loopEnd, { fade: 1.0 });
  audio.startEngine();
  race.updateCamera(camera, 0.016, camera.aspect); // snap
  camera.position.copy(race.camPos); camera.lookAt(race.camLook);
  showMsg('', 0); $('#hLap').textContent = `LAP 1/${race.laps}`;
  $('#hBest').textContent = save.best[t.id]?.lap ? `BEST ${fmt(save.best[t.id].lap)}` : '';
  window.__race = race;
}

function showMsg(text, kind = 'pop', small = false) {
  const m = $('#hMsg'); m.className = 'msg'; void m.offsetWidth; m.textContent = text;
  if (text) m.className = 'msg ' + (kind || 'pop') + (small ? ' small' : '');
}

function makeMinimap(r) {
  const p = r.path.p; let x0 = 1e9, x1 = -1e9, z0 = 1e9, z1 = -1e9;
  for (const v of p) { x0 = Math.min(x0, v.x); x1 = Math.max(x1, v.x); z0 = Math.min(z0, v.z); z1 = Math.max(z1, v.z); }
  const S = 220, pad = 18, k = (S - pad * 2) / Math.max(x1 - x0, z1 - z0);
  const ox = (S - (x1 - x0) * k) / 2, oz = (S - (z1 - z0) * k) / 2;
  const toXY = (v) => [ox + (v.x - x0) * k, oz + (v.z - z0) * k];
  const base = document.createElement('canvas'); base.width = base.height = S; const g = base.getContext('2d');
  g.lineJoin = 'round'; g.lineCap = 'round'; g.beginPath(); p.forEach((v, i) => { const [x, y] = toXY(v); i ? g.lineTo(x, y) : g.moveTo(x, y); }); g.closePath();
  g.strokeStyle = 'rgba(0,0,0,.55)'; g.lineWidth = 9; g.stroke(); g.strokeStyle = 'rgba(255,255,255,.85)'; g.lineWidth = 5; g.stroke();
  return { base, toXY, ctx: $('#mini').getContext('2d') };
}
function drawMinimap() {
  const { base, toXY, ctx } = mini; ctx.clearRect(0, 0, 220, 220); ctx.drawImage(base, 0, 0);
  for (const k of race.karts) { const [x, y] = toXY(k.pos); ctx.beginPath(); ctx.arc(x, y, k.isPlayer ? 7 : 5, 0, 7); ctx.fillStyle = k.isPlayer ? '#ffe45c' : '#ff5c8a'; ctx.fill(); ctx.lineWidth = 2; ctx.strokeStyle = '#000'; ctx.stroke(); }
}

function updateHud() {
  const p = race.player, n = race.karts.length;
  const set = (id, v, prop = 'textContent') => { if (hudCache[id] !== v) { hudCache[id] = v; $(id)[prop] = v; } };
  set('#hPos', `${p.rank}<small>/${n}</small>`, 'innerHTML');
  set('#hLap', `LAP ${Math.min(p.lap || 1, race.laps)}/${race.laps}`);
  set('#hTime', race.state === 'countdown' ? '0:00.00' : fmt(p.finished ? p.finishTime : race.raceTime));
  set('#hSpeed', `<b>${Math.round(Math.abs(p.speed) * 3.6)}</b><small>km/h</small>`, 'innerHTML');
  const it = p.item; set('#hItemIcon', it ? `<img src="${items.icon(it)}" alt="">` : '', 'innerHTML');
  $('#hItem').classList.toggle('has', !!it);
  // N2O charge: the fill level of the touch N2O button
  { const n = (Math.round(p.nitro) / 100).toFixed(2); if (hudCache.nw !== n) { hudCache.nw = n; nitroBtn.style.setProperty('--n', n); } }
  nitroBtn.classList.toggle('full', p.nitro >= 99.5); nitroBtn.classList.toggle('burn', !!p.nitroOn); hud.classList.toggle('burn', !!p.nitroOn);
  $('#hWrong').hidden = p.wrongWay < 1.2;
  drawMinimap();
}

function handleRaceEvents() {
  const P = race.player;
  for (const e of race.events) {
    switch (e.type) {
      case 'count': showMsg(String(e.n)); audio.sfx('sfx_count', { vol: 0.9 }); break;
      case 'go': showMsg('GO!'); audio.sfx('sfx_go', { vol: 1 }); break;
      case 'boost': if (e.kart === P) audio.sfx('sfx_boost', { vol: 0.8 }); break;
      case 'driftlevel': if (e.kart === P) audio.sfx('sfx_star', { vol: 0.35, rate: 1 + 0.2 * P.drift.level }); break;
      case 'pickup': audio.sfx('sfx_pickup', { vol: 0.9 }); break;
      case 'useitem': audio.sfx(items.sfx(e.item), { vol: e.kart === P ? 0.85 : 0.4 }); break;
      case 'frogged': audio.sfx('sfx_frog', { vol: e.kart === P ? 0.9 : 0.4 }); break;
      case 'shieldhit': audio.sfx('sfx_hit', { vol: 0.5, rate: 1.8 }); break;
      case 'star': audio.sfx('sfx_star', { vol: 0.9, rate: 0.9 }); break;
      case 'explode': audio.sfx('sfx_bomb', { vol: clamp(1 - e.pos.distanceTo(P.pos) / 120, 0.1, 1) }); break;
      case 'kartHit': case 'hit': audio.sfx('sfx_hit', { vol: e.kart === P ? 1 : 0.45 }); break;
      case 'bump': audio.sfx('sfx_hit', { vol: 0.35, rate: 1.6 }); break;
      case 'land': if (e.kart === P) audio.sfx('sfx_land', { vol: 0.8 }); break;
      case 'splash': case 'fall': if (e.kart === P) audio.sfx('sfx_freeze', { vol: 0.7 }); break;
      case 'lap': {
        if (e.time <= (P.best + 1e-6)) { const prev = save.best[curTrack.id]?.lap ?? Infinity; if (e.time < prev) { save.best[curTrack.id] = { ...(save.best[curTrack.id] || {}), lap: e.time }; persist(); showMsg('NEW BEST LAP ' + fmt(e.time), 'pop', true); $('#hBest').textContent = `BEST ${fmt(e.time)}`; window.Nene?.toast?.('New best lap: ' + fmt(e.time)); break; } }
        showMsg(fmt(e.time), 'pop', true); break;
      }
      case 'newlap': if (e.lap === race.laps) { showMsg('FINAL LAP!', 'pop', true); audio.sfx('sfx_count', { vol: 0.9, rate: 1.3 }); } break;
      case 'playerfinish': showMsg(['', '1ST!', '2ND!', '3RD!'][e.place] || 'FINISH!', 'pop'); audio.sfx('sfx_go', { vol: 1 }); resultsT = 3.2;
        { const b = save.best[curTrack.id] || {}; if (!b.race || P.finishTime < b.race) { save.best[curTrack.id] = { ...b, race: P.finishTime }; } persist(); }
        break;
      case 'respawned': showMsg('', 0); break;
      default: break;
    }
  }
}

function togglePause(force) {
  if (state !== 'race') return;
  paused = force ?? !paused;
  if (paused) {
    audio.suspend(true);
    const el = h('div', { class: 'scr' }, h('div', { class: 'panel glass' }, h('h2', {}, 'Paused'), h('div', { class: 'stack' },
      h('button', { class: 'btn primary', onclick: () => togglePause(false) }, 'Resume'),
      h('button', { class: 'btn', onclick: () => { togglePause(false); startRace(curTrack.id); } }, 'Restart'),
      h('button', { class: 'btn', onclick: () => { screenSettings(() => { setScreen(pauseEl); }); } }, 'Settings'),
      h('button', { class: 'btn', onclick: () => quitToMenu() }, 'Quit to menu'))));
    pauseEl = el; setScreen(el); touchEl.hidden = true;
  } else { audio.suspend(false); setScreen(null); touchEl.hidden = !input.isTouch; }
}
let pauseEl = null;

function quitToMenu() {
  paused = false; audio.suspend(false); hud.hidden = true; touchEl.hidden = true; disposeRace(); state = 'track'; startMenuMusic(); setPreview(save.last.char); screenTrack();
}

function startMenuMusic() { const m = meta.menuMusic; audio.playMusic(m.file, m.loopStart, m.loopEnd, { fade: 1.2 }); }

function showResults() {
  state = 'results'; hud.hidden = true; touchEl.hidden = true; audio.stopEngine();
  race.updateRanks();
  const rows = race.order.map((k, i) => h('tr', { class: k.isPlayer ? 'me' : '' }, h('td', { class: 'r' }, String(i + 1)), h('td', {}, k.name), h('td', { class: 't' }, k.finished ? fmt(k.finishTime) : 'DNF')));
  const P = race.player, place = race.order.indexOf(P) + 1, best = save.best[curTrack.id] || {};
  const m = meta.resultsMusic; audio.playMusic(m.file, m.loopStart, m.loopEnd, { fade: 0.8 });
  const el = h('div', { class: 'scr' }, h('div', { class: 'results glass' },
    h('p', { class: 'big' }, ['', '1st place!', '2nd place', '3rd place'][place] || `${place}th place`),
    h('div', {}, `${curTrack.name} · ${race.laps} lap${race.laps > 1 ? 's' : ''}${best.lap ? ` · best lap ${fmt(best.lap)}` : ''}`),
    h('table', {}, rows),
    h('div', { class: 'foot' }, h('button', { class: 'btn', onclick: () => { sfxClick(); quitToMenu(); } }, 'Circuits'), h('div', { class: 'grow' }), h('button', { class: 'btn primary', onclick: () => { sfxClick(); startRace(curTrack.id); } }, 'Race again'))));
  setScreen(el);
}

// ------------------------------------------------------------------ main loop
let last = performance.now(), fpsAcc = 0, fpsN = 0, fpsT = 0, tAdapt = 0;
function frame(now) {
  requestAnimationFrame(frame);
  const dt = Math.min(0.05, (now - last) / 1000); last = now;
  // adaptive resolution
  fpsAcc += dt; fpsN++; fpsT += dt;
  if (fpsT > 2) {
    const fps = fpsN / fpsAcc; fpsAcc = fpsN = 0; fpsT = 0;
    if (save.settings.quality === 'auto' && (state === 'race')) {
      if (fps < 40 && pixelRatio > 0.65) { pixelRatio = Math.max(0.65, pixelRatio - 0.15); resize(); }
      else if (fps > 58 && pixelRatio < prMax) { pixelRatio = Math.min(prMax, pixelRatio + 0.1); resize(); }
    }
  }
  if (state === 'race' && race) {
    const inp = input.read();
    if (inp.pause) togglePause();
    if (!paused) {
      if (inp.item && race.state !== 'countdown') race.useItem(race.player, inp.steer === 0 && inp.brake > 0.5);
      race.update(dt, inp);
      handleRaceEvents();
      race.updateCamera(camera, dt, camera.aspect);
      updateHud();
      const p = race.player; audio.updateEngine(clamp(Math.abs(p.speed) / T.vmax, 0, 1.3), inp.accel, p.drift.on, !!(p.surface & 1));
      if (resultsT > 0) { resultsT -= dt; if (resultsT <= 0) showResults(); }
      if (race.over && state === 'race') showResults();
    }
    renderer.render(raceScene, camera);
  } else if (state === 'results' && race) {
    race.update(dt, { steer: 0, accel: 0, brake: 0, drift: false });
    race.updateCamera(camera, dt, camera.aspect);
    renderer.render(raceScene, camera);
  } else if (models && state !== 'boot' && state !== 'loading') {
    input.read(); drawMenu(dt);
  } else { renderer.clear(); }
}

// ------------------------------------------------------------------ boot
async function boot() {
  resize(); applySettings();
  const load = h('i'); const lbl = h('div', { class: 'sub' }, 'Loading…');
  setScreen(h('div', { class: 'scr title' }, h('div', { class: 'logo' }, 'TOUHOU', h('br'), 'FUMO RACING'), lbl, h('div', { class: 'load' }, load)));
  requestAnimationFrame(frame);
  try {
    if (typeof DecompressionStream === 'undefined') throw new Error('This browser is too old (no DecompressionStream). Please update it.');
    const gl = renderer.getContext(); if (!gl) throw new Error('WebGL is not available.');
    load.style.width = '10%';
    meta = await (await fetch('assets/tracks.json')).json(); trackList = meta.tracks;
    for (const t of trackList) t.heavy = t.id === 'mistylake' || t.id === 'mountains';
    load.style.width = '30%';
    models = await loadModels('assets/karts', { renderer });
    items = await Items.load('assets/items', renderer);
    load.style.width = '85%';
    makePortraits();
    load.style.width = '100%';
  } catch (e) {
    console.error(e); lbl.textContent = e.message || String(e); load.style.background = '#ff5470'; return;
  }
  if (window.Nene) { try { await Promise.race([Nene.ready, new Promise((r) => setTimeout(r, 1500))]); } catch { /* standalone */ } }
  setPreview(save.last.char);
  screenTitle();
  window.__ready = true;
}
document.addEventListener('visibilitychange', () => { if (document.hidden && state === 'race' && !paused) togglePause(true); });
if (window.Nene) Nene.onVisibility((v) => { if (!v && state === 'race' && !paused) togglePause(true); audio.suspend(!v); });
addEventListener('contextmenu', (e) => e.preventDefault());
// first tap anywhere unlocks audio on mobile
addEventListener('pointerdown', () => audio.unlock(), { once: false, passive: true });
$('#hPause').addEventListener('click', () => togglePause(true));
boot();
