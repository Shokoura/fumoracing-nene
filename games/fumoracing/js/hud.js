// The race HUD (PlayerHUD canvas) and the GlobalHUD overlay, driven like the original scripts:
// TimeUI, LapsUI, RankUI, SpeedometerUI, WrongWayUI, FallFadeUI, PlayerItemsUI, Indicator / FrontFreeIndicator,
// TimeTrialsUI / LapTimeUI, and on the GlobalHUD: the starting countdown, MinimapBehaviour, ResultsScreen
// (ResultPlayerUI + ResultsScoreboard), PauseScreenUI, UnlockedUI and MusicPlayUI (the version text is hidden).
// On touch screens some parts move out from under the on-screen controls (touchLayout).
import * as THREE from '../assets/vendor/three.module.min.js';
import { UI, loadCanvas } from './ui.js';
import { tapPrompts, sfxName } from './nav.js';
import { Fumos } from './fumos.js';
import { LIGHT_K, addEnvLights } from './env.js';
import { mouseHover } from './input.js';

// GameManager.GetColor(player): its colours [white, red, blue, yellow, green] from the second on (the results banner)
const PLAYER_COLORS = [[1, 0, 0, 1], [0, 0, 1, 1], [1, 0.9216, 0.0157, 1], [0, 1, 0, 1]];
let _lut = null;
/** 8-bit linear -> 8-bit sRGB */
const srgbLut = () => (_lut ||= Uint8Array.from({ length: 256 }, (_, v) => {
  const c = v / 255; return Math.round(255 * (c <= 0.0031308 ? c * 12.92 : 1.055 * Math.pow(c, 1 / 2.4) - 0.055));
}));

const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);
const lerp = (a, b, t) => a + (b - a) * t;
const spr = (s) => (typeof s === 'string' ? s.replace(/^spr:/, '') : null);
const pad = (n, w) => String(n).padStart(w, '0');

/** TimeUI.FormatTime: '<mspace={0}>{1}:{2}.{3}</mspace>' (minutes:seconds.milliseconds) */
export function fmtTime(t, space = 24) {
  t = Math.max(0, t || 0); const ms = Math.floor(t * 1000 + 1e-6);
  return `<mspace=${space}>${pad(Math.floor(ms / 60000), 2)}:${pad(Math.floor(ms / 1000) % 60, 2)}.${pad(ms % 1000, 3)}</mspace>`;
}
/** TimeUI.FormatTimeComplete: hours:minutes:seconds.milliseconds */
export function fmtTimeLong(t, space = 18) {
  t = Math.max(0, t || 0); const ms = Math.floor(t * 1000 + 1e-6);
  return `<mspace=${space}>${pad(Math.floor(ms / 3600000), 2)}:${pad(Math.floor(ms / 60000) % 60, 2)}:${pad(Math.floor(ms / 1000) % 60, 2)}.${pad(ms % 1000, 3)}</mspace>`;
}

// UIManager._rankingGradient (Blend mode, sRGB keys), evaluated at rankIndex / racerCount by RankUI
const RANK_KEYS = [[0, [1, 0.908, 0.467]], [0.125, [1, 0.828, 0.637]], [0.25, [1, 0.661, 0.514]], [0.375, [1, 0.472, 0.382]],
  [0.5, [1, 0.288, 0.323]], [0.641, [0.972, 0.307, 0.504]], [0.812, [0.585, 0.163, 0.496]], [1, [0.205, 0, 0.755]]];
export function rankColor(t) {
  t = clamp(t, 0, 1); let i = 0; while (i < RANK_KEYS.length - 2 && RANK_KEYS[i + 1][0] <= t) i++;
  const [t0, a] = RANK_KEYS[i], [t1, b] = RANK_KEYS[i + 1], f = clamp((t - t0) / (t1 - t0), 0, 1);
  return [lerp(a[0], b[0], f), lerp(a[1], b[1], f), lerp(a[2], b[2], f), 1];
}

// MinimapMetaData + the "Minimaprendercam" orthographic camera of each circuit (Unity coordinates)
const MINIMAP = {
  forest: { size: 400, pos: [0, 1000, 0], q: [0.6964, -0.1228, 0.1228, 0.6964] },
  mountains: { size: 600, pos: [-57.75, 1000, 149.53], q: [0.2244, -0.6706, 0.6706, 0.2244] },
  purplefield: { size: 450, pos: [-57.75, 1000, 149.53], q: [0.7071, 0, 0, 0.7071] },
  wintermistylake: { size: 700, pos: [333.9, 1000, 75.9], q: [0, 0.7071, -0.7071, 0] },
};

// GameMode.DeterminePlayerScore: racers - rank, +3 / +2 / +1 for the podium
export const raceScore = (rank0, count) => count - rank0 + ([3, 2, 1][rank0] || 0);

const SPEED_FAST = 0.688;     // SpeedometerUI: the FAST group shows from 68.8 % of the top speed
const ITEM_GIVE_TIME = 2.0;   // PlayerItems._timeItemGive
const ITEM_RATE = 0.05;       // PlayerItemsUI._randomRate

// (dev/make_custom.py lists the texts of tx calls with a quoted text in custom.json: keep them literal)
const tx = (s) => UI.text(s);

export class Hud {
  constructor(app) { this.app = app; this.race = null; }

  async load() {
    const app = this.app;
    [this.cv, this.g, this.ins] = await Promise.all([loadCanvas('hud', { z: 30, root: app.uiRoot }), loadCanvas('globalhud', { z: 60, root: app.uiRoot }), loadCanvas('insanity', { z: 31, root: app.uiRoot })]);
    this.cv.show(false); this.insane(false);
    const h = (p) => this.cv.$(p), g = (p) => this.g.$(p);
    this.n = {
      fade: h('Fade'), ufoIcon: h('UFOitemIcon'), ufoPanel: h('UFOSPanel'), item: h('ItemPanel'), itemIcon: h('ItemPanel/ItemIcon'), charIcon: h('ItemPanel/characterEICon'),
      tt: h('TimeTrials'), lapTimes: h('lapTimes'), rankbg: h('rankbg'), rank: h('rankbg/Rank'), balance: h('Balancebar'), lapsbg: h('lapsbg'), laps: h('lapsbg/Laps'),
      time: h('Time'), dif: h('DifferenceTime'), wrong: h('WrongWay'), speedGroup: h('SpeedGroup'), speed: h('SpeedGroup/Speed'), fill: h('SpeedGroup/speedbarFill'), fast: h('SpeedGroup/max'),
      rear: [h('Indicators/RearIndicator'), h('Indicators/RearIndicator (1)')], itemInd: h('ItemIndicators'),
      front: [h('FrontIndicators/FrontIndicator (2)'), h('FrontIndicators/FrontIndicator (3)')],
      start: g('starttext'), minimap: g('minimap'), dot: g('minimap/outline'), results: g('Results'), pause: g('Pause'),
      unlocked: g('Unlocked'), bgm: g('bgm'), v: g('v'),
    };
    const n = this.n;
    // not part of this version's races: the UFO item mode panels, the balance bar, the item indicators
    for (const x of [n.ufoIcon, n.ufoPanel, n.balance, n.itemInd]) x.setActive(false);
    n.lapRows = n.lapTimes.kids.filter((k) => k.script('LapTimeUI'));
    // the rank text pivots around its centre when it pops (rankchanged)
    n.dot.setActive(false);
    for (const x of [n.start, n.minimap, n.results, n.pause]) x.setActive(false);
    n.v.setActive(false);   // the version text in the bottom-left corner: hidden on this site
    n.bgm.setAlpha(0);
    this.pauseOpts = ['Resume', 'Restart', 'Quit'].map((nm) => this.g.$('Pause/' + nm));
    tapPrompts(this.g.root, app.input);
    this.pauseOpts.forEach((o, i) => {
      o.el.style.pointerEvents = 'auto'; o.el.style.cursor = 'pointer';
      o.on('pointerenter', (e) => { if (this.paused && mouseHover(e) && !this.off(i)) this.pauseSel(i); });
      o.on('click', (e) => { e.stopPropagation(); if (!this.paused || this.off(i)) return; this.pauseSel(i, true); this.pauseAction = this.pauseSubmit(); });
    });
    // results: the "Next" prompt is tappable
    const pr = this.g.$('Results/Prompt'); pr.el.style.pointerEvents = 'auto'; pr.el.style.cursor = 'pointer';
    pr.on('click', (e) => { e.stopPropagation(); app.input.press('ok'); });
  }

  // ------------------------------------------------------------------ always-on parts of the GlobalHUD
  /** MusicPlayUI.OnPlayMusic */
  toast(displayName) {
    const b = this.n.bgm, c = '#F3B9FF';
    b.setText(`<color=${c}>${UI.text('BGM.')}</color> ${UI.text(displayName)}`); b.setAlpha(1); b.play('music');
  }
  /** UnlockedUI: "You can now play as ..." slides down from the top for _duration */
  unlocked(charKey, phrase) {
    const u = this.n.unlocked, cd = UI.data.Characters[charKey];
    u.$('Unlockedsomething').setTr(phrase);
    const icon = u.$('UnlockedIcon'); if (cd) { icon.setSprite(spr(cd._sprite)); icon.setColor([1, 1, 1, 1]); }
    u.play('popup');
  }

  /** ReisenInsanity: the overlay on the player's screen while Reisen's item reverses the steering */
  insane(on) {
    const o = this.ins.$('ReisenInsanity');
    o.setActive(false); this.ins.show(on); if (on) o.setActive(true);   // (from the start when hit again)
    this.insT = on ? o.script('DisapearOverTime')._duration : 0;
  }

  // ------------------------------------------------------------------ race lifetime
  /**
   * ctx: { mode, circuit (CircuitData key), scene (circuit scene name), laps, camera, names: Map(kart -> display name) }
   */
  begin(race, ctx) {
    const n = this.n, app = this.app; this.race = race; this.ctx = ctx;
    const P = race.player; this.P = P;
    this.cv.show(true);
    const tt = ctx.mode === 'TimeTrials';
    // TimeTrialsUI: lap times instead of the ranking
    n.lapTimes.setActive(tt); n.rankbg.setActive(!tt);
    for (const r of n.lapRows) r.setActive(r.script('LapTimeUI')._lapIndex < race.laps);
    n.item.setActive(false); n.fade.setAlpha(0); n.wrong.setActive(false); n.dif.setText('');
    n.time.setText(fmtTime(0)); n.time.setAlpha(1);
    n.lapsbg.play('lapnone'); n.laps.setText(`1/${race.laps}`);
    this.rank = -1; this.lapShown = 1; this.blink = 0; this.blinkT = 0;
    this.item = { state: 'none', t: 0, rt: 0, id: null };
    n.charIcon.setSprite(spr(UI.data.Characters[P.char]?._sprite));
    this.roulette = Object.values(UI.data.Items).map((d) => spr(d._sprite)).filter(Boolean);
    // minimap
    const mm = MINIMAP[ctx.scene], cd = UI.data.Circuits[ctx.circuit];
    n.minimap.setActive(!!mm);
    for (const d of this.dots || []) d.node.remove();
    this.dots = [];
    if (mm) {
      n.minimap.setSprite(spr(cd._minimap));
      const q = new THREE.Quaternion(mm.q[0], -mm.q[1], -mm.q[2], mm.q[3]);
      this.mm = { c: new THREE.Vector3(-mm.pos[0], mm.pos[1], mm.pos[2]), right: new THREE.Vector3(-1, 0, 0).applyQuaternion(q), up: new THREE.Vector3(0, 1, 0).applyQuaternion(q), size: mm.size };
      const karts = race.karts.slice().sort((a, b) => (a === P) - (b === P)); // the player's dot on top
      for (const k of karts) {
        const d = n.dot.clone(n.minimap); d.setActive(true);
        const cols = k.colors || { _colorA: [1, 1, 1, 1] };
        if (k !== P) d.setColor([1, 1, 1, 0.8627]);
        d.$('p').setColor([...cols._colorA.slice(0, 3), 0.8627]);
        this.dots.push({ k, node: d });
      }
    }
    for (const x of [...n.rear, ...n.front]) { x.setAlpha(0); x.setActive(true); }
    this._v = new THREE.Vector3(); this._w = new THREE.Vector3();
  }

  /**
   * Touch screens (not in the original, which has no on-screen controls): moves the HUD out from under the controls.
   * pad: the steering pad's box (bottom left); the position (or the Time Trials lap times) goes above it, the speedometer
   * to the bottom centre with the rear warnings above it, and the minimap, smaller, below the lap counter, clear of the
   * buttons on the right. null puts everything back.
   */
  touchLayout(pad) {
    const n = this.n, nodes = [n.rankbg, n.lapTimes, n.speedGroup, n.rear[0].parent, n.minimap];
    this._home ||= new Map(nodes.map((x) => [x, { r: x.r.slice(), s: x.s.slice() }]));
    for (const [x, o] of this._home) { x.r.splice(0, 10, ...o.r); x.s = o.s.slice(); x.place(); }
    if (!pad) return;
    const k = this.cv.scale, above = (innerHeight - pad.top) / k + 12;   // canvas units from the bottom edge
    const move = (x, ax, ay, px, py) => { x.r[0] = x.r[2] = ax; x.r[1] = x.r[3] = ay; x.r[4] = px; x.r[5] = py; x.place(); };
    move(n.rankbg, 0, 0, n.rankbg.r[4], above + n.rankbg.r[7] / 2);
    move(n.lapTimes, 0.5, 0, n.lapTimes.r[4], above + n.lapTimes.r[7] / 2);
    move(n.speedGroup, 0.5, 0, 60, n.speedGroup.r[5]);          // its box drawn centred
    move(n.rear[0].parent, 0.5, 0, 0, 135);
    const mm = n.minimap, f = 0.75, size = mm.r[6] * f;            // below the lap counter (whose box ends 108.6 below the top)
    mm.setScale(f); move(mm, 1, 1, -32 - size, -116.6 - size);
  }
  /** the lap counter's box on the screen, without its animation (the touch screens' pause button goes beside it) */
  lapsBox() {
    const r = this.n.lapsbg.r, k = this.cv.scale;   // anchored top right
    return { left: innerWidth + (r[4] - r[6] * r[8]) * k, top: -(r[5] + r[7] * (1 - r[9])) * k, height: r[7] * k };
  }

  end() {
    this.touchLayout(null);
    this.cv.show(false); this.n.minimap.setActive(false); this.n.start.setActive(false);
    for (const d of this.dots || []) d.node.remove(); this.dots = [];
    if (this.insT > 0) this.insane(false);
    this.race = null;
  }
  hidePlayerHud(on) { this.cv.show(!on); }

  // ------------------------------------------------------------------ countdown (StartingSequence -> GlobalHUD)
  /** OnSecondPassed(n): the number, or START at 0 */
  count(n) {
    const s = this.n.start; s.setActive(true);
    s.setText(n > 0 ? String(n) : 'START'); s.play('second');
    this.app.sfx(n > 0 ? 'sfx_go' : 'sfx_count', { group: 'ui' }); // _secondpassedclip "countdownend" / _endclip "countdownsecondend"
    this.startT = n > 0 ? 0 : 1.0;
  }
  /** EndText */
  endCount() { this.n.start.setText(''); this.n.start.setActive(false); }

  // ------------------------------------------------------------------ race events
  /** TimeUI.OnLap: blink the finished lap's time for 5 s with its difference to the previous lap; LapsUI.OnLap */
  lap(e) {
    const P = this.P; if (e.kart && e.kart !== P) return;
    const times = P.lapTimes, i = times.length - 1; if (i < 0) return;
    this.blink = 5; this.blinkT = 0.2; this.blinkLap = times[i];
    if (i > 0) {
      const d = times[i] - times[i - 1], faster = times[i] < times[i - 1];
      this.n.dif.setText((faster ? '-' : '+') + fmtTime(Math.abs(d), 24)); this.n.dif.setTextColor(faster ? [0, 1, 0, 1] : [1, 0, 0, 1]);
    } else this.n.dif.setText('');
    if (!P.finished) this.n.lapsbg.play('lap');
  }
  /** PlayerItems.Give -> PlayerItemsUI.OnItemGived: roulette until the item is decided (_timeItemGive) */
  itemGiven(id) {
    const n = this.n; n.item.setActive(true); n.item.play('itemidle');
    this.item = { state: 'roll', t: ITEM_GIVE_TIME, rt: 0, id };
    this.randomize();
  }
  /** admin cheat (js/admin.js): the item at once, without the roulette */
  itemSet(id) {
    const n = this.n; n.item.setActive(true); n.item.play('itemidle');
    this.item = { state: 'roll', t: 0, rt: 1, id }; this.itemDecided();
  }
  randomize() {
    const r = this.roulette; let s = r[(Math.random() * r.length) | 0];
    if (s === this._lastRoll && r.length > 1) s = r[(r.indexOf(s) + 1) % r.length];
    this._lastRoll = s; this.n.itemIcon.setSprite(s); this.app.sfx('sfx_plop', { group: 'ui', vol: 0.8 });
  }
  /** OnItemDecided */
  itemDecided() {
    const it = this.item, n = this.n, d = UI.data.Items[it.id];
    it.state = 'ready'; if (d) n.itemIcon.setSprite(spr(d._sprite));
    n.item.play('decidedItem'); this.app.sfx('sfx_pickup', { group: 'ui' });
  }
  /** OnItemDone (after use) */
  itemUsed() {
    const n = this.n; this.item.state = 'used';
    n.item.play('itemused', { done: () => { if (this.item.state === 'used') { n.item.setActive(false); this.item.state = 'none'; } } });
  }
  get itemReady() { return this.item && this.item.state === 'ready'; }
  get itemRolling() { return this.item && this.item.state === 'roll'; }

  // ------------------------------------------------------------------ per frame
  update(dt) {
    const race = this.race; if (!race) return;
    const n = this.n, P = this.P, ctx = this.ctx;
    if (this.startT > 0) { this.startT -= dt; if (this.startT <= 0) this.endCount(); }
    if (this.insT > 0 && (this.insT -= dt) <= 0) this.insane(false);
    // TimeUI
    const t = P.finished ? P.finishTime : (race.state === 'countdown' || race.state === 'waiting' ? 0 : race.raceTime);
    if (this.blink > 0 && !P.finished) {
      this.blink -= dt; this.blinkT -= dt;
      if (this.blinkT <= 0) { this.blinkT += 0.2; n.time.setAlpha(n.time.alpha > 0.5 ? 0 : 1); }
      n.time.setText(fmtTime(this.blinkLap));
      if (this.blink <= 0) { n.time.setAlpha(1); n.dif.setText(''); }
    } else { if (n.time.alpha !== 1) n.time.setAlpha(1); n.time.setText(fmtTime(t)); if (P.finished && this.blink > 0) { this.blink = 0; n.dif.setText(''); } }
    // LapsUI
    const lap = clamp(P.lap || 1, 1, race.laps);
    if (lap !== this.lapShown) { this.lapShown = lap; }
    n.laps.setText(`${lap}/${race.laps}`);
    // LapTimeUI
    if (ctx.mode === 'TimeTrials') {
      for (const r of n.lapRows) {
        const i = r.script('LapTimeUI')._lapIndex; let v = 0;
        if (i < P.lapTimes.length) v = P.lapTimes[i];
        else if (i === P.lapTimes.length && !P.finished && race.raceTime != null && race.state !== 'countdown') v = race.raceTime - P.lapStart;
        r.setText(fmtTime(v, 16));
      }
    } else {
      // RankUI
      const rk = P.rank;
      if (rk !== this.rank) {
        if (this.rank > 0) n.rank.play('rankchanged');
        this.rank = rk; n.rank.setText(String(rk)); n.rank.setTextColor(rankColor((rk - 1) / race.karts.length));
      }
    }
    // SpeedometerUI
    const kmh = Math.hypot(P.vel.x, P.vel.z), top = P.topKmh;   // metres per second, called KM/H: as the original does
    n.speed.setText(kmh.toFixed(0)); n.fill.setFill(kmh / top);
    const fast = kmh / top >= SPEED_FAST ? 1 : 0; if (n.fast.alpha !== fast) n.fast.setAlpha(fast);
    // WrongWayUI
    const ww = P.wrongWay >= 1.2 && !P.finished; if (ww !== n.wrong.active) n.wrong.setActive(ww);
    // FallFadeUI
    const fa = P.fallT > 0 ? clamp((0.9 - P.fallT) / 0.3, 0, 1) : Math.max(0, (n.fade.alpha || 0) - dt * 4);
    if (fa !== n.fade.alpha) n.fade.setAlpha(fa);
    // PlayerItemsUI
    const it = this.item;
    if (it.state === 'roll') {
      it.t -= dt; it.rt -= dt;
      if (it.rt <= 0) { it.rt += ITEM_RATE; this.randomize(); }
      if (it.t <= 0) this.itemDecided();
    } else if (it.state === 'ready' && !P.item) this.itemUsed();
    this.updateIndicators();
    this.updateMinimap();
  }

  /** Indicator (racers behind, along the bottom edge) and FrontFreeIndicator (racers ahead, over their kart) */
  updateIndicators() {
    const race = this.race, P = this.P, n = this.n, cam = this.ctx.camera, order = race.order || race.karts;
    if (this.ctx.mode === 'TimeTrials' || P.finished) { for (const x of [...n.rear, ...n.front]) if (x.alpha) x.setAlpha(0); return; }
    const f = P.forward(this._v), right = this._w.set(f.z, 0, -f.x); // screen right (three.js: -x is right of +z)
    const label = (k) => (k.human ? k.name : UI.tr('SYSTEM_CPU', 'CPU'));
    const show = (node, k, sc, minD, maxD, place) => {
      if (!k || k === P || k.finished) { if (node.alpha) node.setAlpha(0); return; }
      const dx = k.pos.x - P.pos.x, dy = k.pos.y - P.pos.y, dz = k.pos.z - P.pos.z, dist = Math.hypot(dx, dy, dz);
      if (dist > maxD) { if (node.alpha) node.setAlpha(0); return; }
      const s = lerp(sc._maxScale, sc._minScale, clamp((dist - minD) / (maxD - minD), 0, 1));
      if (!place(dx, dz, dist)) { if (node.alpha) node.setAlpha(0); return; }
      node.setScale(s); if (node.alpha !== 1) node.setAlpha(1);
      const t = label(k); if (node.txt && node.txt.t !== t + '\n') node.setText(t + '\n');
    };
    n.rear.forEach((node) => {
      const sc = node.script('Indicator'), k = order[P.rank - 1 + sc._rankBefore];
      show(node, k, sc, sc._minDistance, sc._maxDistance, (dx, dz) => {
        if (dx * f.x + dz * f.z > 0) return false; // only racers behind
        const x = clamp(-(dx * right.x + dz * right.z) * sc._ppm, -360 + 40, 360 - 40);
        node.setPos(x, 0); return true;
      });
    });
    const W = innerWidth / this.cv.scale, H = innerHeight / this.cv.scale, v = new THREE.Vector3();
    n.front.forEach((node) => {
      const sc = node.script('FrontFreeIndicator'), k = order[P.rank - 1 + sc._rankBefore];
      show(node, k, sc, sc._minDistance, sc._maxDistance, () => {
        v.set(k.pos.x, k.pos.y + 1.9, k.pos.z).project(cam);
        if (v.z > 1 || v.z < -1 || Math.abs(v.x) > 1.1 || Math.abs(v.y) > 1.1) return false;
        node.setPos((v.x * 0.5 + 0.5) * W, (v.y * 0.5 + 0.5) * H); return true;
      });
    });
  }

  /** MinimapBehaviour.UpdatePosition: world position through the minimap camera into the minimap rect */
  updateMinimap() {
    const m = this.mm; if (!m || !this.dots.length) return;
    const W = this.n.minimap.r[6], H = this.n.minimap.r[7], d = this._v;
    for (const { k, node } of this.dots) {
      d.subVectors(k.pos, m.c);
      const u = d.dot(m.right) / (2 * m.size) + 0.5, v = d.dot(m.up) / (2 * m.size) + 0.5;
      node.setPos(u * W, v * H);
    }
  }

  // ------------------------------------------------------------------ pause (PauseScreenUI / PauseOptionSelectable)
  /** online (not in the original): the race goes on under the pause screen, and Restart is off */
  setPaused(on, online = false) {
    this.paused = on; this.n.pause.setActive(on); this.pauseAction = null; this.online = on && online;
    this.pauseOpts[1].setAlpha(this.online ? 0.35 : 1);
    if (on) { this.pi = -1; this.pauseSel(0, true); }
  }
  off(i) { return this.online && i === 1; }
  pauseSel(i, silent) {
    i = (i + 3) % 3; if (this.off(i)) i = this.pi === 0 ? 2 : 0;
    if (i === this.pi) return;
    this.pauseOpts.forEach((o, j) => o.setTextColor(j === i ? o.script('PauseOptionSelectable')._hovercolor : [1, 1, 1, 1]));
    this.pi = i; if (!silent) this.app.sfx(sfxName(this.pauseOpts[i].script('PauseOptionSelectable')._select), { group: 'ui' });
  }
  pauseSubmit() {
    const o = this.pauseOpts[this.pi], sc = o.script('PauseOptionSelectable');
    this.app.sfx(sfxName(sc._confirm), { group: 'ui' });
    return { UnPause: 'resume', Restart: 'restart', Quit: 'quit' }[sc.onSubmit[0][0]];
  }
  /** returns 'resume' | 'restart' | 'quit' | null */
  updatePause(input) {
    if (this.pauseAction) { const a = this.pauseAction; this.pauseAction = null; return a; }
    if (input.hit('pause')) return 'resume';
    if (input.hit('up')) this.pauseSel(this.pi - 1); else if (input.hit('down')) this.pauseSel(this.pi + 1);
    else if (input.hit('ok')) return this.pauseSubmit();
    else if (input.hit('cancel')) { this.app.sfx(sfxName(this.pauseOpts[this.pi].script('PauseOptionSelectable')._cancel), { group: 'ui' }); return 'resume'; }
    return null;
  }

  // ------------------------------------------------------------------ results (ResultsScreen)
  /**
   * rows: [{ char, skin, vehicle, name, rank0, time, score, diff, colors, isPlayer }] in finishing order;
   * scoreboard: show the ResultsScoreboard after the players' panel (GameMode.ShowsScoreboardAtResults);
   * env: the circuit's lighting (tracks.json env), which lights the racers' fumos
   */
  async showResults(rows, { scoreboard, env = null }) {
    const n = this.n, R = n.results, app = this.app;
    this.cv.show(false); n.minimap.setActive(false);
    R.setActive(true); this.res = { stage: 0, scoreboard, rows };
    const pr = R.$('playersresult'), sb = R.$('scoreboard'); pr.setActive(true); sb.setActive(false);
    const panels = pr.kids.filter((k) => k.script('ResultPlayerUI'));
    const me = rows.filter((r) => r.isPlayer);
    panels.forEach((p, i) => {
      const r = me[i]; p.setActive(!!r); if (!r) return;
      const sc = p.script('ResultPlayerUI');
      const cd = UI.data.Characters[r.char];
      p.$('character').setTr(cd ? cd._displayName : r.name, r.name);
      p.$('rank').setText(String(r.rank0 + 1)); p.$('rank').setTextColor(rankColor(r.rank0 / rows.length));
      p.$('Time').setText(fmtTime(r.time, sc._spacing || 18));
      p.$('readyfade').setAlpha(0);
      p.$('banner').setColor(PLAYER_COLORS[i]);
      this.renderFumo(p.$('fumo'), r, env);
    });
    R.$('Prompt').setActive(true); this.resultsWait(false);
  }
  /** online (not in the original): the room's host waits for the end of the race (it drives the AI karts) */
  resultsWait(on) {
    on = !!on; if (on === !!this.waiting) return; this.waiting = on;
    const pr = this.n.results.$('Prompt');
    for (const k of pr.kids) k.setActive(!on);
    if (on) { pr.d.tr = null; pr.setText(tx('Waiting for the race to end...')); } else pr.setTr('RESULTS_PROMPT_CONTINUE');
  }
  /**
   * ResultPlayerUI.Init: a camera ("rt camera", culling only layer RenderT) renders the racer's model once into a copy
   * of ResultsRT (512 x 512, 8-bit linear, no MSAA, cleared to transparent). The model is its LOD0, turned 200 degrees
   * about its up axis; the camera stands 1.1 m in front of it and 0.5 m up, looking straight ahead with a 60 degree
   * field of view, with a white point light (range 15) on it. The circuit's ambient lights the model too, and so does
   * its sun where the sun's culling mask has RenderT (not in the Forest of Magic).
   */
  async renderFumo(node, r, env) {
    const app = this.app, canvas = node.rawEl; if (!canvas) return;
    const size = 512; canvas.width = canvas.height = size;
    try {
      const f = await Fumos.fumo(Fumos.modelName(r.char, r.skin), 'hi');
      f.rotation.y = THREE.MathUtils.degToRad(-200);   // Transform.Rotate(Vector3.up * 200), x mirrored
      const sc = new THREE.Scene(); sc.add(f);
      if (env) addEnvLights(sc, env, { layer: 11 });
      const cam = new THREE.PerspectiveCamera(60, 1, 0.3, 1000); cam.position.set(0, 0.5, -1.1); cam.rotation.y = Math.PI;   // looks along +z
      // Unity's point light falls off as 1 / (1 + 25 (d / range)^2); over the model, d ~ 0.8-1.4 m, that is ~0.9 / d^0.237
      const pl = new THREE.PointLight(0xffffff, 0.9 * LIGHT_K, 0, 0.237); pl.position.copy(cam.position); sc.add(pl);
      const rt = new THREE.WebGLRenderTarget(size, size);   // RGBA8 holding the linear colour, as ResultsRT does
      const R = app.renderer, prevT = R.getRenderTarget(), prevC = new THREE.Color(); R.getClearColor(prevC); const prevA = R.getClearAlpha();
      R.setRenderTarget(rt); R.setClearColor(0x000000, 0); R.clear(); R.render(sc, cam);
      const buf = new Uint8Array(size * size * 4); R.readRenderTargetPixels(rt, 0, 0, size, size, buf);
      R.setRenderTarget(prevT); R.setClearColor(prevC, prevA); rt.dispose();
      // the RawImage samples the linear texture and the screen stores sRGB
      const lut = srgbLut(), ctx = canvas.getContext('2d'), img = ctx.createImageData(size, size), d = img.data;
      for (let y = 0; y < size; y++) {
        const a = (size - 1 - y) * size * 4, b = y * size * 4;
        for (let i = 0; i < size * 4; i += 4) {
          d[b + i] = lut[buf[a + i]]; d[b + i + 1] = lut[buf[a + i + 1]]; d[b + i + 2] = lut[buf[a + i + 2]]; d[b + i + 3] = buf[a + i + 3];
        }
      }
      ctx.putImageData(img, 0, 0);
    } catch (e) { console.warn('results fumo', e); }
  }
  showScoreboard() {
    const R = this.n.results, rows = this.res.rows;
    R.$('playersresult').setActive(false);
    const sb = R.$('scoreboard'); sb.setActive(true);
    const content = sb.find('Content'), tpl = sb.find('ScoreboardEntry');
    for (const k of content.kids.slice()) if (k !== tpl) k.remove();
    const sorted = rows.slice().sort((a, b) => b.score - a.score || a.rank0 - b.rank0);
    this.res.entries = sorted.map((r, i) => {
      const e = tpl.clone(content), sc = tpl.script('ScoreboardEntry');
      e.setPos(e.r[4], -34 - i * 68);
      const cd = UI.data.Characters[r.char];
      e.$('rank').setText(String(i + 1));
      e.$('icon').setSprite(spr(cd && cd._sprite));
      e.$('name').setTr(cd ? cd._displayName : r.name, r.name);
      if (r.human || r.isPlayer) e.$('name').setText(r.name);
      e.$('score').setText(String(r.score - r.diff)); e.$('scoreDiff').setText('+' + r.diff);
      e.$('time').setText(fmtTimeLong(r.time, sc._spacing || 18));
      e.$('banner').setColor([...(r.colors ? r.colors._colorA.slice(0, 3) : [1, 0, 0]), 1]);
      return { e, from: r.score - r.diff, to: r.score, cur: r.score - r.diff, t: 0, rate: sc._scoreCountRate || 0.05 };
    });
    content.setSize(content.r[6], sorted.length * 68);
    this.res.scroll = { t: 0, delay: 2, y: 0 };
  }
  /** returns 'next' when the results are done */
  updateResults(dt, input) {
    const s = this.res; if (!s) return null;
    if (s.entries) for (const x of s.entries) {
      if (x.cur >= x.to) continue; x.t += dt;
      while (x.t >= x.rate && x.cur < x.to) { x.t -= x.rate; x.cur++; x.e.$('score').setText(String(x.cur)); }
    }
    if (input.hit('ok')) {
      this.app.sfx('sfx_menu_select', { group: 'ui' });
      if (s.stage === 0 && s.scoreboard) { s.stage = 1; this.showScoreboard(); return null; }
      return 'next';
    }
    return null;
  }
  hideResults() { this.n.results.setActive(false); this.res = null; }
}
