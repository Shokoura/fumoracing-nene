// Selection scene of the original (assets/ui/selection.json): CharSelection -> (Customization) -> CupSelection.
//  - CharacterSelectionBehaviour: the 6-column grid of CharacterSlotUI (explicit _navigation: up, right,
//    down, left), the player cursor (SelectCursorVFX) and the PlayerBoxUI with its rotating 3D preview;
//    a player goes character -> vehicle -> skin, holding Cancel on the character step goes back (QuittingBehaviour).
//  - CustomizationBehaviour (Custom Race only, between the characters and the cups): laps, racers, items, modifiers.
//  - CupSelectionBehaviour: the cup; then a circuit (giant banner, minimap, Time Trials record), except in
//    Grand Prix, which plays the whole cup (CupSelectionBehaviour.Proceed: the circuit step only follows when
//    the mode loaded the module with CircuitLoaded).
// Only player 1 can play here: the other boxes show "Join" (or the blocked bar in Time Trials) like the
// original does when no other controller is connected. Online (not in the original, js/netplay.js) the screen is the
// lobby: the other boxes show the other players' racers, and a room's host goes on to the circuits to start the race.
import * as THREE from '../assets/vendor/three.module.min.js';
import { UI, loadCanvas, ScrollView } from './ui.js';
import { Page, tapPrompts, sfxName } from './nav.js';
import { Fumos } from './fumos.js';
import { LIGHT_K, lightColor } from './env.js';
import { mouseHover } from './input.js';
import { SelBackdrop } from './selbg.js';

const ref = (s) => (typeof s === 'string' && s[0] === '@' ? s.slice(1) : null);
const spr = (s) => (typeof s === 'string' ? s.replace(/^spr:/, '') : null);
const MODULES = { TimeTrials: ['char', 'cup'], QuickRace: ['char', 'cup'], GrandPrix: ['char', 'cup'], CustomRace: ['char', 'custom', 'cup'] };
const PICK_CIRCUIT = { TimeTrials: true, QuickRace: true, CustomRace: true, Online: true }; // modes whose cup module is loaded with CircuitLoaded
// (dev/make_custom.py lists the texts of tx calls with a quoted text in custom.json: keep them literal)
const tx = (s) => UI.text(s);
const short = (s) => (s.length > 11 ? s.slice(0, 10) + '..' : s);   // a player name in a box's P label
export const LAYERS = ['CharSelect', 'CustomSelect', 'TrackSelect']; // PlayLayeredMusic._musics, chosen by MusicLayerChanger._layer
export const LOCKED = { Aya: 'aya', Frog: 'frog' }; // UnlockablesManager: characters that start locked (id)
const DIRS = ['up', 'right', 'down', 'left']; // CharacterSlotUI._navigation order
const srgb = (c) => new THREE.Color().setRGB(c[0], c[1], c[2], THREE.SRGBColorSpace);
const D = () => UI.data;

export const Pick = {
  vehicles: (c) => (D().Characters[c]._vehicles || ['@Kart']).map(ref).filter((v) => D().Vehicles[v]),
  skins: (c) => [null, ...(D().Characters[c]._skins || []).map(ref).filter((s) => D().Skins[s])],
  stats: (v) => D().VehicleStats[ref(D().Vehicles[v]._stats)] || {},
  item: (c) => { const it = ref(D().Characters[c]._exclusiveItem); const d = it && D().Items[it]; return d ? spr(d._sprite) : null; },
  icon: (c) => spr(D().Characters[c]._sprite),
  skinName: (s) => (s ? UI.tr(D().Skins[s]._displayName) : UI.tr('CHAR_DEFAULT')),
  circuits: (cup) => Object.entries(D().Circuits).filter(([, c]) => ref(c._cup) === cup).sort((a, b) => (a[1]._order || 0) - (b[1]._order || 0)).map(([k]) => k),
};

/** PlayerBoxUI preview: the racer on its PreviewPoint, seen by the box's PreviewCamera into the RawImage */
class Preview {
  constructor(app, node, rotSpeed) {
    this.app = app; this.node = node; this.rot = THREE.MathUtils.degToRad(rotSpeed || 15);
    this.cvs = node.rawEl; this.ctx = this.cvs.getContext('2d'); this.size = 0;
    const sc = this.scene = new THREE.Scene();
    // PreviewCamera: fov 60, near 0.1, far 50, pitched down (Unity quaternion 0.089, 0, 0, 0.996)
    this.cam = new THREE.PerspectiveCamera(60, 1, 0.1, 50);
    this.cam.quaternion.set(0.089, 0, 0, 0.996).normalize().multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI));
    this.pivot = new THREE.Group(); this.pivot.position.set(0, -0.67, 2.83); this.pivot.rotation.y = Math.PI; sc.add(this.pivot);
    // the selection scene's two directional lights and its trilight ambient
    for (const [q, c] of [[[-0.272, -0.237, 0.86, 0.361], [1, 1, 1]], [[0.265, 0.94, 0.021, 0.215], [0.505, 0.794, 1]]]) {
      const l = new THREE.DirectionalLight(lightColor(c, 1.2), LIGHT_K);   // intensity 1.2, applied in gamma space
      l.position.set(0, 0, 1).applyQuaternion(new THREE.Quaternion(q[0], -q[1], -q[2], q[3]).normalize()).multiplyScalar(-10);
      sc.add(l);
    }
    sc.add(new THREE.HemisphereLight(srgb([0.425, 0.457, 0.566]), srgb([0.245, 0.212, 0.462]).lerp(srgb([0.168, 0.092, 0.17]), 0.5), LIGHT_K));
    this.tok = 0; this.cur = null; this.key = '';
  }
  async show(char, skin, vehicle) {
    const key = `${char}|${skin}|${vehicle}`; if (key === this.key) return; this.key = key;
    const tok = ++this.tok; let r;
    try { r = await Fumos.racer(D(), { char, skin, vehicle }); } catch (e) { console.warn('preview', e); return; }
    if (tok !== this.tok) return;
    if (this.cur) this.pivot.remove(this.cur.group);
    this.cur = r; this.pivot.add(r.group);
  }
  render(dt) {
    this.pivot.rotation.y -= this.rot * dt; // Rotate(0, _rotSpeed * dt, 0) in Unity's left-handed space
    const r = this.app.renderer, el = r.domElement;
    const S = Math.max(64, Math.min(512, el.width, el.height) | 0);
    if (S !== this.size) { this.size = this.cvs.width = this.cvs.height = S; }
    if (!this.cur) { this.ctx.clearRect(0, 0, S, S); return; }
    const pr = r.getPixelRatio(), w = S / pr, full = r.getSize(new THREE.Vector2());
    const cc = r.getClearColor(new THREE.Color()), ca = r.getClearAlpha();
    r.setRenderTarget(null); r.setScissorTest(true); r.setViewport(0, 0, w, w); r.setScissor(0, 0, w, w);
    r.setClearColor(0x000000, 0); r.clear(); r.render(this.scene, this.cam);
    r.setScissorTest(false); r.setViewport(0, 0, full.x, full.y); r.setClearColor(cc, ca);
    this.ctx.clearRect(0, 0, S, S); this.ctx.drawImage(el, 0, el.height - S, S, S, 0, 0, S, S);
  }
}

export class Selection {
  constructor(app) { this.app = app; this.cv = null; this.mod = null; this.quit = { t: 0, on: false }; }

  async load() {
    const app = this.app, cv = this.cv = await loadCanvas('selection', { z: 10, root: app.uiRoot });
    cv.show(false);
    // behind the panels: the scene's 3D backdrop (the canvas's own bg image is off in the original too)
    this.backdrop = await new SelBackdrop().load();
    tapPrompts(cv.root, app.input);
    this.loadChar(); this.loadCustom(); this.loadCup();
  }

  /** opens the selection for a game mode (TimeTrials, QuickRace, GrandPrix, CustomRace) */
  open(mode) {
    const gm = (D().GameModes[mode === 'Online' ? 'QuickRace' : mode] || [])[0];
    this.mode = mode; this.gm = gm ? gm[1] : { _maxPlayers: 8, _defaultLaps: 5 };
    // online: the room's host picks the circuit (quick match: a random one), the others only their racer
    this.modules = mode === 'Online' ? (this.app.net.isHost && !this.app.net.quick ? ['char', 'cup'] : ['char']) : MODULES[mode] || MODULES.QuickRace;
    this.cv.show(true); this.backdrop.prewarm();
    for (const n of [this.cs, this.cu, this.cups]) n.setActive(false);
    this.enter('char', true);
  }
  close() { this.cv.show(false); this.mod = null; if (this.page) this.page.leave(); this.page = null; }

  enter(mod, fresh) {
    const app = this.app; if (this.page) { this.page.leave(); this.page = null; }
    const panel = { char: this.cs, custom: this.cu, cup: this.cups };
    for (const [m, n] of Object.entries(panel)) n.setActive(m === mod);
    this.mod = mod;
    app.playMusic(LAYERS[(panel[mod].script('MusicLayerChanger') || {})._layer || 0], { layered: true });
    if (mod === 'char') this.openChar(fresh);
    else if (mod === 'custom') this.openCustom();
    else this.openCup();
    this.report();
    app.input.consume();
  }
  next() { const i = this.modules.indexOf(this.mod); if (i < this.modules.length - 1) this.enter(this.modules[i + 1]); else this.finish(); }
  prev() {
    const i = this.modules.indexOf(this.mod);
    if (i > 0) this.enter(this.modules[i - 1]);
    else if (this.mode === 'Online') this.app.leaveOnline();   // leaves the room
    else this.app.toMenu(this.mode === 'TimeTrials' ? 'solo' : 'race');
  }

  // ================================================================== characters
  loadChar() {
    const app = this.app, cs = this.cs = this.cv.$('CharSelection');
    const beh = cs.script('CharacterSelectionBehaviour');
    this.slots = beh._allSlots.map(ref).map((nm, i) => {
      const node = cs.find(nm), sc = node.script('CharacterSlotUI');
      const s = { i, name: nm, node, char: ref(sc._character), nav: sc._navigation.map(ref), sounds: node.script('SelectableUISound') || { _confirm: 5, _cancel: 2, _select: 4 } };
      node.on('pointerenter', (e) => { if (mouseHover(e) && this.canPickChar()) this.hover(s.i); });
      node.on('click', (e) => { e.stopPropagation(); if (!this.canPickChar()) return; if (this.ci !== s.i) this.hover(s.i, true); this.submitChar(); });
      return s;
    });
    this.byName = new Map(this.slots.map((s) => [s.name, s]));
    this.cursor = cs.$(ref(beh._selectors[0]));
    for (const r of beh._selectors.slice(1)) cs.$(ref(r)).setActive(false);
    this.boxes = beh._boxes.map((r) => cs.$(ref(r)));
    const box = this.boxes[0], s = box.script('PlayerBoxUI'), f = (r) => box.find(ref(r));
    this.box = {
      node: box, s, joined: f(s._joined), charName: f(s._charName), prompt: box.$('Joined/prompt'), stats: f(s._statsPanel), values: s._values.map(f),
      kartName: f(s._kartName), kartDesc: f(s._kartDesc), right: f(s._rightArrow), left: f(s._leftArrow), item: f(s._itemImage),
      profile: f(s._profilePanel), profileName: f(s._profileName),
    };
    this.preview = new Preview(app, f(s._imageRT), s._rotSpeed);
    // the boxes' labels as the canvas has them (the online lobby writes the players' names there)
    this.labels = this.boxes.map((b) => { const sc = b.script('PlayerBoxUI'), p = b.find(ref(sc._p)), j = b.find(ref(sc._toJoin)); return { p, pTr: p.d.tr, join: j, joinTr: j.d.tr, icons: j.kids }; });
    this.rbox = [];
    for (const [arrow, d] of [[this.box.left, -1], [this.box.right, 1]]) {
      arrow.on('click', (e) => { e.stopPropagation(); if (this.mod === 'char' && (this.step === 'vehicle' || this.step === 'skin')) this.cycle(d); });
      arrow.el.style.cursor = 'pointer';
    }
    const q = cs.$('quittingbehaviour').script('QuittingBehaviour');
    this.quitHold = q ? q._holdTime : 0.65;
  }
  canPickChar() { return this.mod === 'char' && this.step === 'char' && !this.app.busy; }

  openChar(fresh) {
    const app = this.app, multi = (this.gm._maxPlayers || 1) > 1;
    // locked characters are left out of the grid (GridLayoutGroup closes the gap)
    for (const sl of this.slots) sl.node.setActive(!LOCKED[sl.char] || app.isUnlocked(LOCKED[sl.char]));
    this.boxes.forEach((b, i) => {
      const s = b.script('PlayerBoxUI'), f = (r) => b.find(ref(r));
      f(s._joined).setActive(i === 0); f(s._toJoin).setActive(i > 0 && multi); f(s._blocked).setActive(i > 0 && !multi);
      f(s._p).setActive(i === 0 || multi); f(s._profilePanel).setActive(false);
      const l = this.labels[i]; if (l.p.d.tr !== l.pTr) l.p.setTr(l.pTr); if (l.join.d.tr !== l.joinTr) { l.join.setTr(l.joinTr); for (const k of l.icons) k.setActive(true); }
    });
    if (this.mode === 'Online') this.showLobby();
    const last = app.lastPick || {};
    if (fresh || this.ci == null) {
      const i = this.slots.findIndex((x) => x.char === last.char && x.node.active);
      this.ci = i >= 0 ? i : this.slots.findIndex((x) => x.node.active);
      this.vi = 0; this.si = 0;
      const vs = Pick.vehicles(this.char).indexOf(last.vehicle); if (i >= 0 && vs >= 0) this.vi = vs;
      const ss = Pick.skins(this.char).indexOf(last.skin ?? null); if (i >= 0 && ss >= 0) this.si = ss;
    }
    this.setStep('char');
    requestAnimationFrame(() => this.placeCursor());
    this.showPick();
  }
  get char() { return this.slots[this.ci].char; }
  get vehicle() { const v = Pick.vehicles(this.char); return v[this.vi % v.length]; }
  get skin() { const s = Pick.skins(this.char); return s[this.si % s.length]; }

  placeCursor() {
    const sl = this.slots[this.ci]; if (!sl || !this.cv.visible) return;
    const a = sl.node.rect(), p = this.cs.rect(), k = this.cv.scale || 1;
    if (!a.width) return;
    this.cursor.setPos((a.left + a.width / 2 - (p.left + p.width / 2)) / k, -((a.top + a.height / 2) - (p.top + p.height / 2)) / k);
  }
  hover(i, silent) {
    if (i === this.ci) return;
    this.ci = i; this.vi = 0; this.si = 0;
    this.placeCursor(); this.showPick();
    if (!silent) this.app.sfx(sfxName(this.slots[i].sounds._select));
  }
  moveCursor(dir) {
    let s = this.slots[this.ci]; const seen = new Set(); const d = DIRS.indexOf(dir);
    while (s && !seen.has(s)) {
      seen.add(s); const n = s.nav[d]; s = n ? this.byName.get(n) : null;
      if (s && s.node.active) { this.hover(s.i); return; }
    }
  }
  /** fills the player box for the current step */
  setStep(step) {
    const b = this.box; this.step = step;
    const veh = step === 'vehicle', skin = step === 'skin', pick = veh || skin || step === 'ready';
    this.cursor.$('selected').setActive(step !== 'char');
    b.prompt.setActive(pick); b.stats.setActive(pick); b.left.setActive(veh || skin); b.right.setActive(veh || skin);
    b.kartName.setActive(pick); b.kartDesc.setActive(veh); b.charName.setActive(step !== 'vehicle');
    if (veh) b.prompt.setTr('SELECTION_VEHICLE'); else if (skin) b.prompt.setTr('SELECTION_SKIN'); else if (step === 'ready') b.prompt.setTr('SELECTION_READY');
    this.showPick();
  }
  showPick() {
    const b = this.box, c = this.char, st = Pick.stats(this.vehicle);
    b.charName.setTr(D().Characters[c]._displayName);
    const it = Pick.item(c); b.item.parent.setActive(!!it); if (it) b.item.setSprite(it);
    (st._statsValues || ['', '', '']).forEach((v, i) => b.values[i] && b.values[i].setText(v));
    if (this.step === 'skin' || this.step === 'ready') b.kartName.setText(Pick.skinName(this.skin));
    else { b.kartName.setTr(st._displayName); b.kartDesc.setTr(st._displayDescription); }
    this.preview.show(c, this.skin, this.vehicle);
    this.report();
  }
  submitChar() {
    const app = this.app; app.sfx(sfxName(this.slots[this.ci].sounds._confirm));
    this.cursor.$('selected').setActive(true).play('pulseselected');
    this.box.joined.play('joinedselectmove');
    this.setStep('vehicle');
  }
  cycle(d) {
    const app = this.app, s = this.box.s;
    if (this.step === 'vehicle') { const n = Pick.vehicles(this.char).length; this.vi = (this.vi + d + n) % n; }
    else { const n = Pick.skins(this.char).length; this.si = (this.si + d + n) % n; }
    app.sfx(sfxName(s._move)); this.showPick();
  }
  updateChar(dt) {
    const app = this.app, input = app.input, s = this.box.s;
    if (this.profileOpen) {
      if (input.hit('use') || input.hit('ok') || input.hit('cancel')) { this.toggleProfile(false); app.sfx(sfxName(s._cancel)); }
      return;
    }
    if (this.step === 'char') {
      for (const d of DIRS) if (input.hit(d)) { this.moveCursor(d); return; }
      if (input.hit('ok')) { this.submitChar(); return; }
      if (input.hit('use')) { this.toggleProfile(true); app.sfx(sfxName(s._select)); return; }
      this.updateQuit(dt, input.down('cancel'));
      return;
    }
    if (this.step === 'ready') {   // online: waiting in the lobby (a room's host goes on to the circuits)
      if (input.hit('cancel')) { app.sfx(sfxName(s._cancel)); this.setStep('skin'); }
      else if (input.hit('ok') && this.modules.includes('cup')) { app.sfx(sfxName(s._select)); this.next(); }
      return;
    }
    if (input.hit('left')) this.cycle(-1);
    else if (input.hit('right')) this.cycle(1);
    else if (input.hit('ok')) {
      app.sfx(sfxName(s._select)); this.box.joined.play('joinedselectmove');
      if (this.step === 'vehicle') this.setStep('skin');
      else if (this.step === 'skin') {
        this.setStep('ready');
        app.lastPick = { char: this.char, skin: this.skin, vehicle: this.vehicle };
        this.next();
      }
    } else if (input.hit('cancel')) {
      app.sfx(sfxName(s._cancel));
      this.setStep(this.step === 'skin' ? 'vehicle' : 'char');
    }
  }
  toggleProfile(on) {
    this.profileOpen = on; this.box.profile.setActive(on); this.box.joined.setActive(!on);
    if (on) this.box.profileName.setText('Profile 1');
  }
  updateQuit(dt, held) {
    const q = this.quit, panel = this.cs.$('quitting'), bar = this.cs.$('quitbar');
    if (held) {
      q.t += dt; if (!q.on) { q.on = true; panel.setActive(true); }
      bar.setFill(Math.min(1, q.t / this.quitHold));
      if (q.t >= this.quitHold) { q.t = 0; q.on = false; panel.setActive(false); this.prev(); }
    } else if (q.on || q.t) { q.t = 0; q.on = false; panel.setActive(false); }
  }

  // ================================================================== online lobby (not in the original: js/netplay.js)
  /** tells the lobby the racer this player is on, and whether it is final */
  report() {
    if (this.mode !== 'Online' || !this.mod || this.ci == null) return;
    this.app.net.setLocal({ char: this.char, skin: this.skin, vehicle: this.vehicle }, this.step === 'ready' || this.mod === 'cup');
  }
  /** the free space for the online banner (js/netui.js), in CSS pixels: under the character grid, between the lower
   *  player boxes and above the prompts; on the cups and circuits, under the cup */
  barSpot() {
    if (!this.cv || !this.cv.visible) return null;
    if (this.mod === 'char') {
      const cells = this.slots.filter((x) => x.node.active).map((x) => x.node.rect()).filter((q) => q.width);
      if (!cells.length) return null;
      const left = this.boxes[2].rect().right, right = this.boxes[3].rect().left, pr = this.cs.$('Prompts').rect();
      // (a cell's frame reaches 12.5% of its size beyond it)
      return { x: (left + right) / 2, left: left + 4, right: right - 4, top: Math.max(...cells.map((q) => q.bottom + q.height * 0.15)), bottom: pr.top - 2 };
    }
    if (this.mod === 'cup') {
      const c = this.cupBtn.rect(), g = this.cups.$('CircuitGrid4x4').rect(), pr = this.cups.$('Prompts').rect();
      const right = g.left - 6, x = Math.min(c.left + c.width / 2, right / 2 + 2);
      return { x, left: 4, right, top: c.bottom + 6, bottom: pr.top - 2 };
    }
    return null;
  }
  /** a player box for another player */
  remoteBox(i) {
    if (this.rbox[i]) return this.rbox[i];
    const b = this.boxes[i], s = b.script('PlayerBoxUI'), f = (r) => b.find(ref(r));
    return (this.rbox[i] = {
      joined: f(s._joined), charName: f(s._charName), prompt: b.$('Joined/prompt'), stats: f(s._statsPanel), values: s._values.map(f),
      kartName: f(s._kartName), kartDesc: f(s._kartDesc), right: f(s._rightArrow), left: f(s._leftArrow), item: f(s._itemImage),
      preview: new Preview(this.app, f(s._imageRT), s._rotSpeed),
    });
  }
  /** boxes 2 to 4: the other players (their name, racer, vehicle, and whether they are ready) */
  showLobby() {
    if (this.mode !== 'Online' || !this.cv.visible) return;
    const net = this.app.net, others = net.others();
    this.boxes.forEach((b, i) => {
      const l = this.labels[i], s = b.script('PlayerBoxUI'), f = (r) => b.find(ref(r));
      l.p.d.tr = null; l.p.setText(short(i === 0 ? net.name : others[i - 1] ? others[i - 1].name : '')).setActive(i === 0 || !!others[i - 1]);
      if (i === 0) return;
      f(s._blocked).setActive(false); f(s._profilePanel).setActive(false);
      const o = others[i - 1], rb = this.remoteBox(i);
      if (!o) {
        rb.joined.setActive(false); l.join.setActive(true); l.join.d.tr = null; l.join.setText(tx('Waiting...'));
        for (const k of l.icons) k.setActive(false);
        return;
      }
      l.join.setActive(false); rb.joined.setActive(true);
      const pk = o.pick, cd = pk && D().Characters[pk.char], st = pk ? Pick.stats(pk.vehicle) : null;
      rb.charName.setActive(!!cd); if (cd) rb.charName.setTr(cd._displayName);
      rb.stats.setActive(!!st); rb.kartName.setActive(!!st); rb.kartDesc.setActive(false); rb.left.setActive(false); rb.right.setActive(false);
      if (st) { (st._statsValues || ['', '', '']).forEach((v, j) => rb.values[j] && rb.values[j].setText(v)); rb.kartName.setTr(st._displayName); }
      const it = pk && Pick.item(pk.char); rb.item.parent.setActive(!!it); if (it) rb.item.setSprite(it);
      rb.prompt.setActive(!!o.ready); if (o.ready) rb.prompt.setTr('SELECTION_READY');
      if (pk) rb.preview.show(pk.char, pk.skin, pk.vehicle);
    });
  }

  // ================================================================== custom race (CustomizationBehaviour)
  loadCustom() {
    const app = this.app, cu = this.cu = this.cv.$('Customization');
    this.rows = []; this.custSv = new ScrollView(cu.$('OptionsBox').$('Scroll View'));
    for (const row of cu.$('OptionsBox').$('Content').kids) {
      const sel = row.script('UIFRSelectable'); if (!sel || !row.active) continue; // category rows are not selectable
      const img = row.find(ref(sel._image) || 'Name');
      const it = { row, img, key: row.name, kind: 'button', base: img && img.img ? img.img.s : null, hi: spr(sel._selectedSprite) || 'ElementSelected', sounds: row.script('MenuUISoundPlayer') || { _confirm: 1, _cancel: 2, _select: 0 } };
      const sl = row.find('Slider'), dd = row.find('Dropdown');
      if (sl && sl.script('Slider')) {
        const s = sl.script('Slider'), nav = row.script('SliderNavigationUI') || {}, opt = row.script('CustomOptionSlider');
        Object.assign(it, { kind: 'slider', min: s.m_MinValue, max: s.m_MaxValue, def: s.m_Value, inc: nav._increment || 1, delay: nav._repeatDelay ?? 0.3, rate: nav._repeatRate ?? 0.04, percent: !!(opt && opt._percent), laps: !!row.script('SliderCustomLaps'), text: row.find('SliderValue'), handle: sl.find('Handle'), area: sl.find('Handle Slide Area') });
        // Unity slider: press or drag on it to set the value
        sl.el.style.pointerEvents = 'auto'; sl.el.style.touchAction = 'none';
        const setX = (x) => { const r = it.area.rect(); const k = Math.max(0, Math.min(1, (x - r.left) / (r.width || 1))); this.setSlider(it, Math.round(it.min + k * (it.max - it.min))); };
        sl.el.addEventListener('pointerdown', (e) => { if (this.mod !== 'custom' || this.list || app.busy) return; e.stopPropagation(); sl.el.setPointerCapture(e.pointerId); this.selRow(this.rows.indexOf(it), true); it.drag = true; setX(e.clientX); });
        sl.el.addEventListener('pointermove', (e) => { if (it.drag) setX(e.clientX); });
        for (const ev of ['pointerup', 'pointercancel']) sl.el.addEventListener(ev, () => { it.drag = false; });
        sl.el.addEventListener('click', (e) => e.stopPropagation());
      } else if (dd && dd.script('TMP_DropdownWithEvents')) {
        const s = dd.script('TMP_DropdownWithEvents');
        Object.assign(it, { kind: 'dropdown', opts: ((s.m_Options || {}).m_Options || []).map((o) => o.m_Text), def: s.m_Value || 0, label: dd.find('Label'), template: dd.find('Template') });
      }
      this.rows.push(it);
      row.el.style.pointerEvents = 'auto'; row.el.style.cursor = it.kind === 'slider' ? 'default' : 'pointer';
      row.el.addEventListener('pointerenter', (e) => { if (mouseHover(e) && this.mod === 'custom' && !this.list) this.selRow(this.rows.indexOf(it)); });
      row.el.addEventListener('click', (e) => {
        e.stopPropagation(); if (this.mod !== 'custom' || app.busy || this.list) return;
        this.selRow(this.rows.indexOf(it), true); this.submitRow(it);
      });
    }
  }
  openCustom() {
    // the options stay as they were left (going back to the characters and forward again keeps them)
    const c = this.custom || (this.custom = this.app.customOptions || (this.app.customOptions = {}));
    for (const it of this.rows) {
      if (c[it.key] == null && it.kind !== 'button') c[it.key] = it.laps ? (this.gm._defaultLaps || 5) : it.def;
      this.showRow(it);
    }
    this.closeList(); this.custSv.refresh();
    for (const it of this.rows) if (it.img) it.img.setSprite(it.base);
    this.ri = -1; this.selRow(0, true); // CustomizationBehaviour._selectedGO: Continue
  }
  showRow(it) {
    const v = this.custom[it.key];
    if (it.kind === 'slider') {
      it.text.setText(it.percent ? `${v}%` : String(v));
      const k = (v - it.min) / ((it.max - it.min) || 1); it.handle.r[0] = it.handle.r[2] = k; it.handle.place();
    } else if (it.kind === 'dropdown') it.label.setTr(it.opts[v] || '');
  }
  setSlider(it, v) {
    v = Math.max(it.min, Math.min(it.max, v)); if (v === this.custom[it.key]) return;
    this.custom[it.key] = v; this.showRow(it); this.app.sfx(sfxName(it.sounds._select));
  }
  selRow(i, silent) {
    if (i < 0 || i >= this.rows.length || i === this.ri) return;
    const prev = this.rows[this.ri]; if (prev) { prev.rep = null; if (prev.img) prev.img.setSprite(prev.base); }
    this.ri = i; const it = this.rows[i]; if (it.img) it.img.setSprite(it.hi);
    this.custSv.select(it.row); // UIFRSelectable.OnSelect -> SnappyScrollbar.SetValueOnElement
    if (!silent) this.app.sfx(sfxName(it.sounds._select));
  }
  submitRow(it) {
    if (it.kind === 'slider') return;
    this.app.sfx(sfxName(it.sounds._confirm));
    if (it.kind === 'button') this.next(); // Continue: NextModule
    else this.openList(it);
  }
  /** TMP_Dropdown.Show: the template becomes a list of the options under the box, sized to fit them */
  openList(it) {
    const t = it.template, content = t.find('Content'), H = 56;
    if (!it.items) {
      const proto = content.find('Item');
      it.items = it.opts.map((key, i) => {
        const n = i === 0 ? proto : proto.clone(content);
        n.find('Item Label').setTr(key);
        n.on('pointerenter', (e) => { if (mouseHover(e) && this.list === it) this.listSel(i); });
        n.on('click', (e) => { e.stopPropagation(); if (this.list !== it) return; this.listSel(i, true); this.pickList(); });
        return n;
      });
    }
    t.setActive(true); t.el.style.zIndex = '30';
    t.find('Scrollbar').setActive(false); const vp = t.find('Viewport'); vp.r[6] = 0; vp.place(); // AutoHideAndExpandViewport
    content.setSize(content.r[6], H * it.items.length);
    it.items.forEach((n, i) => { n.setPos(0, -H * i); n.find('Item Checkmark').setActive(i === this.custom[it.key]); n.find('Item Background').setSprite('DropdownBoxSliced'); });
    t.setSize(t.r[6], Math.min(t.d.r[7], H * it.items.length));
    this.list = it; it.li = -1; this.listSel(this.custom[it.key], true);
  }
  listSel(i, silent) {
    const it = this.list; if (!it || i < 0 || i >= it.items.length || i === it.li) return;
    if (it.li >= 0) it.items[it.li].find('Item Background').setSprite('DropdownBoxSliced');
    it.li = i; it.items[i].find('Item Background').setSprite('SelectedDropdownEl');
    if (!silent) this.app.sfx(sfxName(0));
  }
  pickList() { const it = this.list; this.custom[it.key] = it.li; this.closeList(); this.showRow(it); this.app.sfx(sfxName(1)); }
  closeList() { if (this.list) { this.list.template.setActive(false); this.list = null; } }
  updateCustom(dt) {
    const app = this.app, input = app.input;
    if (this.list) {
      if (input.hit('up')) this.listSel(this.list.li - 1);
      else if (input.hit('down')) this.listSel(this.list.li + 1);
      else if (input.hit('ok')) this.pickList();
      else if (input.hit('cancel')) { app.sfx(sfxName(2)); this.closeList(); }
      return;
    }
    const it = this.rows[this.ri];
    if (it.kind === 'slider') { // SliderNavigationUI: a step on press, then repeats after _repeatDelay every _repeatRate
      const d = (input.down('right') ? 1 : 0) - (input.down('left') ? 1 : 0);
      if (!d) it.rep = null;
      else if (!it.rep || it.rep.d !== d) { it.rep = { d, t: it.delay }; this.setSlider(it, this.custom[it.key] + d * it.inc); }
      else { it.rep.t -= dt; while (it.rep.t <= 0) { it.rep.t += it.rate; this.setSlider(it, this.custom[it.key] + d * it.inc); } }
    }
    if (input.hit('up')) this.selRow(this.ri - 1);
    else if (input.hit('down')) this.selRow(this.ri + 1);
    else if (input.hit('ok')) this.submitRow(it);
    else if (input.hit('cancel')) { app.sfx(sfxName(it.sounds._cancel)); this.prev(); }
  }

  // ================================================================== cups and circuits
  loadCup() {
    const app = this.app, cs = this.cups = this.cv.$('CupSelection'), b = cs.script('CupSelectionBehaviour');
    this.cupUI = {
      banner: cs.$(ref(b._circuitBanner)), minimap: cs.$(ref(b._minimapCircuit)), promptCup: cs.$(ref(b._cupprompt)), promptCircuit: cs.$(ref(b._circuitprompt)),
      time: cs.$(ref(b._timepanel)), timeCup: cs.$(ref(b._timepanelcup)), name: cs.$('CupName'), tiles: b._circuits.map((r) => cs.$('CircuitGrid4x4/' + ref(r))),
    };
    this.cupBtn = cs.$(ref(b._cupsbuttons[0]));
    this.cupKey = ref(this.cupBtn.script('CupUI')._cup);
    this.pCup = new Page(app, {
      scope: cs, cv: this.cv, buttons: [this.cupBtn], first: this.cupBtn.name,
      onSelect: () => this.hoverCup(),
      onSubmit: () => { if (PICK_CIRCUIT[this.mode]) this.toCircuits(); else this.finish(); },
      onCancel: () => { app.sfx(sfxName(2)); this.prev(); },
    });
    this.pCircuit = new Page(app, {
      scope: cs.$('CircuitGrid4x4'), cv: this.cv, buttons: ['1', '2', '3', '4'], first: '1',
      onSelect: (n) => this.hoverCircuit(+n - 1),
      onSubmit: (n) => { this.circuit = this.circuits[+n - 1]; this.finish(); },
      onCancel: () => { app.sfx(sfxName(2)); this.toCups(); },
    });
  }
  openCup() { this.toCups(); }
  toCups() {
    const u = this.cupUI; if (this.page) this.page.leave();
    u.promptCup.setActive(true); u.promptCircuit.setActive(false); u.minimap.setActive(false); u.banner.setActive(false); u.time.setActive(false);
    this.page = this.pCup; this.pCup.enter(this.cupBtn.name); this.app.input.consume();
    for (const b of this.pCircuit.buttons.values()) if (b.selected) b.hover(false, true);
  }
  hoverCup() {
    const u = this.cupUI; this.circuits = Pick.circuits(this.cupKey);
    u.name.setTr(D().Cups[this.cupKey]._displayName);
    this.circuits.forEach((c, i) => { const t = u.tiles[i]; if (!t) return; const d = D().Circuits[c]; t.setSprite(spr(d._banner)); t.$('CircuitName').setTr(d._displayName); });
    // Time Trials: the cup's records (one line per circuit) once every circuit has one
    const recs = this.mode === 'TimeTrials' ? this.circuits.map((c) => this.app.record(D().Circuits[c]._scene)) : [];
    const all = recs.length && recs.every(Boolean);
    u.timeCup.setActive(!!all);
    if (all) this.fillTime(u.timeCup, recs.reduce((a, r) => a + r.total, 0), recs.map((r) => r.total), recs[recs.length - 1]);
  }
  toCircuits() {
    const u = this.cupUI; this.page.leave();
    u.promptCup.setActive(false); u.promptCircuit.setActive(true); u.timeCup.setActive(false);
    this.page = this.pCircuit; this.pCircuit.enter('1'); this.app.input.consume();
  }
  hoverCircuit(i) {
    const u = this.cupUI, c = this.circuits[i]; if (!c) return; const d = D().Circuits[c];
    u.banner.setSprite(spr(d._banner)).setActive(true); u.banner.play('select');
    u.minimap.setSprite(spr(d._minimap)).setActive(true);
    const rec = this.mode === 'TimeTrials' ? this.app.record(d._scene) : null;
    u.time.setActive(!!rec); if (rec) this.fillTime(u.time, rec.total, rec.laps, rec);
  }
  fillTime(panel, total, lines, rec) {
    const s = panel.script('CircuitTimePanel'), fmt = this.app.fmtTime;
    panel.$(ref(s._totaltime)).setText(`<mspace=${s._totaltimespacing}>${fmt(total)}`);
    s._laps.forEach((r, i) => { const n = panel.find(ref(r)); if (!n) return; n.setActive(i < lines.length); if (i < lines.length) n.setText(`<mspace=${s._lapspacing}>${fmt(lines[i])}`); });
    if (rec) {
      panel.$(ref(s._charIcon)).setSprite(Pick.icon(rec.char));
      panel.$(ref(s._vehicle)).setTr(Pick.stats(rec.vehicle)._displayName || '');
    }
  }

  finish() {
    const app = this.app, pick = app.lastPick;
    if (this.mode === 'Online') { if (this.modules.includes('cup') && this.circuit) app.net.hostStart(this.circuit); return; }
    const circuits = PICK_CIRCUIT[this.mode] ? [this.circuit] : Pick.circuits(this.cupKey);
    const c = this.mode === 'CustomRace' ? this.custom : null;
    app.startGame({
      mode: this.mode, cup: this.cupKey, circuits, player: { ...pick },
      laps: c ? c.Laps : this.gm._defaultLaps || 5, players: c ? c.count : this.gm._maxPlayers || 8,
      // Custom Race: item type (Default / UFO / None), item box respawn (Normal / Instant), modifiers in percent
      custom: c && { items: ['default', 'ufo', 'none'][c.type] || 'default', respawn: c.respawn ? 'instant' : 'normal', topSpeed: c.TopSpeed / 100, accel: c.Accel / 100, friction: c.Friction / 100, steering: c.steering / 100, gravity: c.gravity / 100, jump: c.jump / 100 },
    });
  }

  // ================================================================== frame
  update(dt) {
    if (!this.cv || !this.cv.visible || !this.mod) return;
    if (this.mod === 'char') { this.preview.render(dt); for (const rb of this.rbox) if (rb && rb.joined.active) rb.preview.render(dt); }
    if (this.app.busy) return;
    if (this.mod === 'char') this.updateChar(dt);
    else if (this.mod === 'custom') this.updateCustom(dt);
    else if (this.page) this.page.update(this.app.input);
  }
}
