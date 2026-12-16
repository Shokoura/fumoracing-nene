// Main menu scene (menu2): MainMenu, RaceMenu, Options (Video / Audio / Language), Extras (Credits, Music Room),
// driven by the original canvas (assets/ui/menu.json) and its Button / MenuUIButton / MenuUISelector data.
import { UI, loadCanvas, tween, Ease, ScrollView } from './ui.js';
import { Page, tapPrompts, sfxName } from './nav.js';
import { mouseHover } from './input.js';

const TRANSITION = 1.0; // MainToRaceTransition / MainOptionsTransition._duration
// (dev/make_custom.py lists the texts of tx calls with a quoted text in custom.json: keep them literal)
const tx = (s) => UI.text(s);

// the display's refresh rate for the Resolution row: the median of the first frames' intervals, to the nearest
// common rate
let hz = 0;
const refreshRate = () => hz || 60;
{
  const t = []; const f = (now) => {
    t.push(now); if (t.length < 41) { requestAnimationFrame(f); return; }
    const d = t.slice(1).map((x, i) => x - t[i]).sort((a, b) => a - b)[20], r = 1000 / d;
    hz = [30, 48, 50, 60, 72, 75, 90, 100, 120, 144, 165, 170, 180, 200, 240, 360].reduce((a, b) => (Math.abs(b - r) < Math.abs(a - r) ? b : a));
  };
  requestAnimationFrame(f);
}

export class Menu {
  constructor(app) { this.app = app; this.cv = null; this.page = null; this.quit = { t: 0, on: false }; }

  async load() {
    const app = this.app, cv = this.cv = await loadCanvas('menu', { z: 10, root: app.uiRoot });
    cv.show(false);
    const $ = (p) => cv.$(p);
    this.main = $('MainMenu'); this.race = $('RaceMenu'); this.options = $('OptionsMenu'); this.extras = $('ExtrasMenu');
    // Online (greyed out in the original 0.2.1): its menu is a copy of the race menu's wheel and buttons with
    // Quick Match, Create Room and Join Room (js/netplay.js)
    this.online = this.race.clone(this.race.parent); this.online.setActive(false);
    for (const [b, text] of [['GrandPrixButton', tx('Quick Match')], ['QuickRaceButton', tx('Create Room')], ['CustomButton', tx('Join Room')]]) {
      const t = this.online.$(b).$('Text'); t.d.tr = null; t.setText(text);
    }
    this.credits = $('Credits'); this.musicRoom = $('MusicRoom');
    this.panels = { VideoButton: $('VideoOptions'), AudioButton: $('AudioOptions'), LanguageButton: $('LanguageOptions') };
    tapPrompts(cv.root, app.input);
    // remember the layout the transitions animate from
    this.home = new Map();
    for (const n of [this.main.$('Logo'), this.main.$('LowerOptionsPivot'), this.main.$('WheelRoot'), this.main.$('LowerOptionsPIvot2'), this.main.$('WheelOptions'),
      this.race.$('Wheel'), this.race.$('OptionsPivot'), this.online.$('Wheel'), this.online.$('OptionsPivot'), this.options.$('Pivot'), this.extras.$('Pivot')]) this.home.set(n, n.r.slice());

    const mainButtons = ['RaceButton', 'SoloButton', 'OnlineButton', 'ExtrasButton', 'OptionsButton'];
    this.pMain = new Page(app, {
      scope: this.main, cv, buttons: mainButtons, first: 'RaceButton', selector: this.main.$('LowerOptionsPivot/SelectorBG/SelectorPivot'),
      onSubmit: (n) => {
        if (n === 'RaceButton') this.toRace();
        else if (n === 'SoloButton') app.startSelection('TimeTrials');
        else if (n === 'OnlineButton') this.toRace(this.online, this.pOnline);
        else if (n === 'ExtrasButton') this.toSub(this.extras, this.pExtras, 'CreditsButton');
        else if (n === 'OptionsButton') this.toSub(this.options, this.pOptions, 'VideoButton');
      },
      onCancel: () => {}, // QuittingBehaviour: hold Cancel (see update)
    });
    this.pRace = new Page(app, {
      scope: this.race, cv, buttons: ['GrandPrixButton', 'QuickRaceButton', 'CustomButton'], first: 'GrandPrixButton',
      onSubmit: (n) => app.startSelection({ GrandPrixButton: 'GrandPrix', QuickRaceButton: 'QuickRace', CustomButton: 'CustomRace' }[n]),
      onCancel: () => { app.sfx('sfx_menu_back'); this.fromRace(); },
    });
    this.pOnline = new Page(app, {
      scope: this.online, cv, buttons: ['GrandPrixButton', 'QuickRaceButton', 'CustomButton'], first: 'GrandPrixButton',
      onSubmit: (n) => app.goOnline({ GrandPrixButton: 'quick', QuickRaceButton: 'create', CustomButton: 'join' }[n]),
      onCancel: () => { app.sfx('sfx_menu_back'); this.fromRace(this.online, 'OnlineButton'); },
    });
    {
      const ob = this.pMain.get('OnlineButton'), solo = this.pMain.get('SoloButton'), extras = this.pMain.get('ExtrasButton');
      ob.interactable = true; ob.node.el.style.cursor = 'pointer';
      ob.node.setColor([1, 1, 1, 1]); ob.node.$('Text').setTextColor([1, 1, 1, 1]);
      solo.nav[1] = '@OnlineButton'; extras.nav[0] = '@OnlineButton';
    }
    this.pOptions = new Page(app, {
      scope: this.options, cv, buttons: ['VideoButton', 'AudioButton', 'InputButton', 'AssistButton', 'LanguageButton'], first: 'VideoButton',
      selector: this.options.$('SelectorPivot'),
      onSubmit: (n) => { if (this.panels[n]) this.openPanel(n); },
      onCancel: () => { app.sfx('sfx_menu_back'); this.fromSub(this.options, this.pOptions, 'OptionsButton'); },
    });
    this.pExtras = new Page(app, {
      scope: this.extras, cv, buttons: ['CreditsButton', 'MusicRoomButton'], first: 'CreditsButton', selector: this.extras.$('SelectorPivot'),
      onSubmit: (n) => { if (n === 'CreditsButton') this.openCredits(); else this.openMusicRoom(); },
      onCancel: () => { app.sfx('sfx_menu_back'); this.fromSub(this.extras, this.pExtras, 'ExtrasButton'); },
    });
    // discord link (WebLinkButton) with its hover animation and tooltip
    const dc = this.main.$('discordserverbutton'), tip = this.main.$('tooltip');
    dc.on('pointerenter', (e) => { if (!mouseHover(e)) return; dc.play('hover'); tip.setActive(true); });
    dc.on('pointerleave', () => { dc.play('idle'); tip.setActive(false); });
    // (the address is custom.json's links.discord when the site owner set one; "" hides the button)
    const url = UI.link('discord', dc.script('WebLinkButton')._url);
    if (!url) dc.setActive(false);
    dc.on('click', (e) => { e.stopPropagation(); if (url) window.open(url, '_blank', 'noopener'); });
    this.buildPanels();
  }

  /** opens the main menu (from boot, or back from the selection scene) */
  open(page = 'main') {
    const app = this.app; this.cv.show(true);
    for (const n of [this.race, this.online, this.options, this.extras, this.credits, this.musicRoom, ...Object.values(this.panels)]) n.setActive(false);
    for (const [n, r] of this.home) { n.r = r.slice(); n.place(); }
    if (page === 'race') { this.main.setActive(false); this.race.setActive(true); this.setPage(this.pRace, 'GrandPrixButton'); }
    else if (page === 'online') { this.main.setActive(false); this.online.setActive(true); this.setPage(this.pOnline, 'GrandPrixButton'); }
    else { this.main.setActive(true); this.setPage(this.pMain, page === 'solo' ? 'SoloButton' : 'RaceButton'); }
    app.playMusic('Menu');
  }
  close() { this.setPage(null); this.cv.show(false); this.stopRoom(); }
  setPage(p, first) { if (this.page) this.page.leave(); this.page = p; if (p) p.enter(first); this.app.input.consume(); }

  // ------------------------------------------------------------------ transitions
  run(steps, done) {
    // steps: [node, fromR, toR, delay, dur, ease]
    const app = this.app; app.busy = true; let left = steps.length;
    const end = () => { if (--left > 0) return; app.busy = false; done && done(); };
    if (!steps.length) { app.busy = false; done && done(); return; }
    for (const [n, a, b, delay, dur, ease] of steps) {
      n.r = a.slice(); n.place();
      tween(dur, (k) => { for (let i = 0; i < 10; i++) n.r[i] = a[i] + (b[i] - a[i]) * k; n.place(); }, { delay, ease, done: end, key: n });
    }
  }
  moved(n, dx, dy) { const r = this.home.get(n).slice(); r[4] += dx; r[5] += dy; return r; }

  /** MainToRaceTransition (also to the online menu, a copy of the race menu) */
  toRace(r = this.race, page = this.pRace) {
    const m = this.main, H = this.home;
    this.setPage(null);
    const logo = m.$('Logo'), lower = m.$('LowerOptionsPivot'), wroot = m.$('WheelRoot'), wheel = r.$('Wheel'), opts = r.$('OptionsPivot');
    r.setActive(true); m.$('Prompts').setActive(false);
    this.run([
      [logo, H.get(logo), this.moved(logo, 0, 700), 0, 0.4 * TRANSITION, Ease.inQuad],
      [lower, H.get(lower), this.moved(lower, -1700, 0), 0, 0.4 * TRANSITION, Ease.inQuad],
      [wroot, H.get(wroot), this.moved(wroot, -2400, 0), 0, 0.5 * TRANSITION, Ease.inQuad],
      [wheel, this.moved(wheel, 900, 700), H.get(wheel), 0, 0.6 * TRANSITION, Ease.outQuad],
      [opts, this.moved(opts, 1300, 0), H.get(opts), 0.5 * TRANSITION, 0.5 * TRANSITION, Ease.outCubic],
    ], () => { m.setActive(false); m.$('Prompts').setActive(true); this.setPage(page, 'GrandPrixButton'); });
  }
  fromRace(r = this.race, back = 'RaceButton') {
    const m = this.main, H = this.home;
    this.setPage(null);
    const logo = m.$('Logo'), lower = m.$('LowerOptionsPivot'), wroot = m.$('WheelRoot'), wheel = r.$('Wheel'), opts = r.$('OptionsPivot');
    m.setActive(true); r.$('Prompts').setActive(false);
    this.run([
      [opts, H.get(opts), this.moved(opts, 1300, 0), 0, 0.4 * TRANSITION, Ease.inQuad],
      [wheel, H.get(wheel), this.moved(wheel, 900, 700), 0.3 * TRANSITION, 0.5 * TRANSITION, Ease.inQuad],
      [logo, this.moved(logo, 0, 700), H.get(logo), 0.4 * TRANSITION, 0.6 * TRANSITION, Ease.outQuad],
      [lower, this.moved(lower, -1700, 0), H.get(lower), 0.4 * TRANSITION, 0.6 * TRANSITION, Ease.outQuad],
      [wroot, this.moved(wroot, -2400, 0), H.get(wroot), 0.4 * TRANSITION, 0.6 * TRANSITION, Ease.outQuad],
    ], () => { r.setActive(false); r.$('Prompts').setActive(true); this.setPage(this.pMain, back); });
  }
  /** MainOptionsTransition (to Options or Extras) */
  toSub(sub, page, first) {
    const m = this.main, H = this.home;
    this.setPage(null);
    const logo = m.$('Logo'), p2 = m.$('LowerOptionsPIvot2'), wo = m.$('WheelOptions'), piv = sub.$('Pivot');
    this.run([
      [logo, H.get(logo), this.moved(logo, 0, 700), 0, 0.5 * TRANSITION, Ease.inQuad],
      [p2, H.get(p2), this.moved(p2, -900, 0), 0, 0.5 * TRANSITION, Ease.inQuad],
      [wo, H.get(wo), this.moved(wo, -1000, 0), 0, 0.5 * TRANSITION, Ease.inQuad],
    ], () => {
      m.setActive(false); sub.setActive(true);
      this.run([[piv, this.moved(piv, -900, 0), H.get(piv), 0, 0.5 * TRANSITION, Ease.outCubic]], () => this.setPage(page, first));
    });
  }
  fromSub(sub, page, mainButton) {
    const m = this.main, H = this.home;
    this.setPage(null);
    const logo = m.$('Logo'), p2 = m.$('LowerOptionsPIvot2'), wo = m.$('WheelOptions'), piv = sub.$('Pivot');
    this.run([[piv, H.get(piv), this.moved(piv, -900, 0), 0, 0.5 * TRANSITION, Ease.inQuad]], () => {
      sub.setActive(false); m.setActive(true);
      this.run([
        [logo, this.moved(logo, 0, 700), H.get(logo), 0, 0.5 * TRANSITION, Ease.outQuad],
        [p2, this.moved(p2, -900, 0), H.get(p2), 0, 0.5 * TRANSITION, Ease.outCubic],
        [wo, this.moved(wo, -1000, 0), H.get(wo), 0, 0.5 * TRANSITION, Ease.outCubic],
      ], () => this.setPage(this.pMain, mainButton));
    });
  }

  // ------------------------------------------------------------------ options panels (Audio, Language, Video's Field of View; the other
  // Video rows show their values without effect), each a scroll view (ScrollRect + SnappyScrollbar, see ui.js)
  buildPanels() {
    const app = this.app; this.rows = {}; this.scrolls = {};
    this.addMusicRows();
    for (const [btn, panel] of Object.entries(this.panels)) {
      const content = panel.$('Content'); this.scrolls[btn] = new ScrollView(panel.$('Scroll View'));
      const rows = content.kids.filter((k) => k.script('UIFRSelectable'));
      const items = rows.map((row) => this.makeRow(row));
      this.rows[btn] = items;
      tapPrompts(panel, app.input);
      for (const it of items) {
        it.row.el.style.pointerEvents = 'auto';
        it.row.el.addEventListener('pointerenter', (e) => { if (mouseHover(e) && this.panel && this.panel.items.includes(it)) this.selRow(this.panel.items.indexOf(it)); });
        it.row.el.addEventListener('click', (e) => { e.stopPropagation(); if (!this.panel || !this.panel.items.includes(it)) return; this.selRow(this.panel.items.indexOf(it)); if (it.kind === 'slider') return; const r = it.row.rect(); it.change(e.clientX > r.left + r.width * 0.75 ? 1 : e.clientX > r.left + r.width / 2 ? -1 : 0); });
      }
    }
  }
  /**
   * Custom music (not in the original): a "Music" section at the end of Options > Audio with Race Music and Menu
   * Music, rows made like the Language row. Shown once the game found songs in music/ (js/songs.js).
   */
  addMusicRows() {
    const content = this.panels.AudioButton.$('Content'), lang = this.panels.LanguageButton.$('Content').$('Language');
    const cat = content.$('-SPECIFICVOLUMES').clone(content); cat.name = cat.d.n = '-MUSIC';
    const title = (n, text) => { const p = n.find('Property'); p.d.tr = null; p.setText(text); };
    title(cat, tx('Music'));
    this.musicRows = [cat];
    for (const [name, text] of [['RaceMusic', tx('Race Music')], ['MenuMusic', tx('Menu Music')]]) {
      const r = lang.clone(content); r.name = r.d.n = name; title(r, text);
      const t = r.find('Template'); if (t) t.setActive(false);
      this.musicRows.push(r);
    }
    for (const n of this.musicRows) n.setActive(!!this.musicOn);
  }
  showMusicRows(on) {
    this.musicOn = on;
    for (const n of this.musicRows || []) n.setActive(on);
    if (this.panel && this.panel.btn === 'AudioButton') { const b = this.panel.btn; this.closePanel(); this.openPanel(b); }
  }

  makeRow(row) {
    const app = this.app, sc = row.script('UIFRSelectable');
    const img = row.find((sc._image || '@Name').slice(1)); const base = img && img.img ? img.img.s : null;
    const it = { row, img, base, change: () => {} };
    const vs = row.script('VolumeSlider') || row.script('GroupVolumeOption'), fov = row.script('FOVSliderOption');
    const sl = row.find('Slider'), us = sl && sl.script('Slider');
    if ((vs || fov) && us) {
      // a Unity Slider (whole numbers) driven by SliderNavigationUI: one _increment per press, repeated after
      // _repeatDelay every _repeatRate while held, with the _move sound at each step
      let get, set;
      if (vs) {
        const key = row.name.replace(/VolumeSlider$/, '').toLowerCase(); // master, sfx, ambient, music, ui, engine, item, explosion
        get = () => Math.round(app.volume(key) * 100); set = (v) => app.setVolume(key, v / 100);
      } else { get = () => app.fov(); set = (v) => app.setFov(v); }
      const nav = row.script('SliderNavigationUI') || {};
      const handle = row.find('Handle'), val = row.find('SliderValue'), area = row.find('Handle Slide Area');
      Object.assign(it, { kind: 'slider', min: us.m_MinValue, max: us.m_MaxValue, inc: nav._increment || 1, delay: nav._repeatDelay ?? 0.3, rate: nav._repeatRate ?? 0.04, sound: sfxName(nav._move | 0) });
      const show = () => { const v = get(); val.setText(String(v)); handle.r[0] = handle.r[2] = (v - it.min) / (it.max - it.min); handle.place(); };
      const put = (v) => { v = Math.max(it.min, Math.min(it.max, Math.round(v))); if (v !== get()) { set(v); show(); } };
      it.change = (d) => { if (!d) return; put(get() + d * it.inc); app.sfx(it.sound); };
      it.show = show; show();
      // pressing or dragging on the slider sets the value there
      if (area) {
        sl.el.style.pointerEvents = 'auto'; sl.el.style.touchAction = 'none';
        const setX = (x) => { const r = area.rect(); put(it.min + Math.max(0, Math.min(1, (x - r.left) / (r.width || 1))) * (it.max - it.min)); };
        sl.el.addEventListener('pointerdown', (e) => { if (!this.panel || !this.panel.items.includes(it)) return; e.stopPropagation(); sl.el.setPointerCapture(e.pointerId); this.selRow(this.panel.items.indexOf(it), true); it.drag = true; setX(e.clientX); });
        sl.el.addEventListener('pointermove', (e) => { if (it.drag) setX(e.clientX); });
        for (const ev of ['pointerup', 'pointercancel']) sl.el.addEventListener(ev, () => { it.drag = false; });
        sl.el.addEventListener('click', (e) => e.stopPropagation());
      }
    } else if (row.name === 'Language') {
      const label = row.find('Label'); const langs = UI.languages;   // English, Español and the languages custom.json adds
      const show = () => label.setText((langs.find((l) => l[0] === UI.lang) || langs[0])[1]);
      it.change = (d) => { const i = langs.findIndex((l) => l[0] === UI.lang); const n = langs[(i + (d || 1) + langs.length) % langs.length]; app.setLang(n[0]); show(); app.sfx('sfx_menu_move'); };
      it.show = show; show();
    } else if (row.name === 'RaceMusic' || row.name === 'MenuMusic') {
      // Original (the game's own music), Shuffle (a random song each time) or one of the songs
      const kind = row.name === 'RaceMusic' ? 'race' : 'menu', label = row.find('Label');
      const opts = () => { const l = app.songs(); return [['original', tx('Original')], ...(l.length > 1 ? [['shuffle', tx('Shuffle')]] : []), ...l.map((x) => [x.file, x.name])]; };
      const cut = (t) => (t.length > 24 ? t.slice(0, 23) + '…' : t);
      const show = () => { const o = opts(); label.setText(cut((o.find((x) => x[0] === app.bgm(kind)) || o[0])[1])); };
      it.change = (d) => {
        const o = opts(); if (o.length < 2) return;
        const i = Math.max(0, o.findIndex((x) => x[0] === app.bgm(kind)));
        app.setBgm(kind, o[(i + (d || 1) + o.length) % o.length][0]); show(); app.sfx('sfx_menu_move');
      };
      it.show = show; show();
    } else {
      // the other Video rows show what the original's dropdowns show: the option at the stored value, translated
      // by TMPDropdownLocalizator; Mode is the screen's state (FullscreenDropdown) and Resolution the screen's
      // (ResolutionDropdown: Resolution.ToString of Screen.currentResolution, the refresh rate timed here)
      const dd = row.find('Dropdown'), ds = dd && dd.script('TMP_DropdownWithEvents'), label = dd && dd.find('Label');
      if (ds && label) {
        const opts = ((ds.m_Options || {}).m_Options || []).map((o) => o.m_Text);
        if (row.script('ResolutionDropdown')) {
          const res = () => `${Math.round(screen.width * devicePixelRatio)} x ${Math.round(screen.height * devicePixelRatio)} @ ${refreshRate()}Hz`;
          it.show = () => label.setText(res());
        } else if (row.script('FullscreenDropdown')) it.show = () => label.setTr(opts[document.fullscreenElement ? 0 : 1] || opts[0]);
        else it.show = () => label.setTr(opts[ds.m_Value || 0]);
        it.show();
      }
    }
    return it;
  }
  openPanel(btn) {
    const panel = this.panels[btn], items = this.rows[btn].filter((it) => it.row.active), sv = this.scrolls[btn];
    this.setPage(null); this.options.setActive(false); panel.setActive(true);
    for (const it of items) it.show && it.show();
    sv.refresh();
    this.panel = { btn, panel, items, sv, i: -1 }; this.selRow(0, true);
    this.app.input.consume();
  }
  closePanel() {
    const { btn, panel } = this.panel; this.panel = null;
    panel.setActive(false); this.options.setActive(true); this.setPage(this.pOptions, btn);
  }
  selRow(i, silent) {
    const p = this.panel; if (!p || !p.items.length) return; i = (i + p.items.length) % p.items.length;
    if (p.i === i) return;
    const prev = p.items[p.i]; if (prev && prev.img) prev.img.setSprite(prev.base);
    p.i = i; const it = p.items[i]; if (it.img) it.img.setSprite('ElementSelected');
    p.sv.select(it.row); // UIFRSelectable.OnSelect -> SnappyScrollbar.SetValueOnElement
    if (!silent) this.app.sfx('sfx_menu_move');
  }

  // ------------------------------------------------------------------ extras
  openCredits() {
    this.setPage(null); this.extras.setActive(false); this.credits.setActive(true); this.sub = 'credits'; this.app.input.consume();
  }
  openMusicRoom() {
    const app = this.app, data = UI.data.MusicRoomEntry;
    this.setPage(null); this.extras.setActive(false); this.musicRoom.setActive(true); this.sub = 'room';
    this.room = { list: Object.entries(data).sort((a, b) => a[1]._order - b[1]._order), i: 0, playing: -1 };
    this.musicRoom.$('Buttons').play('mr_idle');
    this.roomShow(); app.input.consume();
  }
  roomShow() {
    const r = this.room, mr = this.musicRoom, n = r.list.length;
    const slots = { 'Music (1)': 0, Music: 1, Selected: 2, 'Music (2)': 3, 'Music (3)': 4, 'Music (4)': 0 };
    for (const [slot, idx] of Object.entries(slots)) { const t = mr.$('Buttons').find(slot + '/Text'); if (t) t.setText(r.list[(r.i + idx - 2 + n * 2) % n][1]._name); }
    const e = r.list[r.i][1]; mr.$('musiccredits').setText(e._credits.replace(/\r/g, ''));
    const label = mr.find('label'); if (label && e._vinylCover) label.setSprite(e._vinylCover.replace(/^spr:/, ''));
  }
  roomMove(d) {
    const r = this.room, b = this.musicRoom.$('Buttons'), n = r.list.length;
    const idle = () => { b.play('mr_idle'); b.$('Selected').setSprite('MR_Selected'); b.$('Music').setSprite('MR_Far'); };
    // mr_up slides the list down one slot; mr_down is the same motion played backwards (state speed -2)
    if (d > 0) { r.i = (r.i + 1) % n; this.roomShow(); b.play('mr_down', { done: idle }); }
    else b.play('mr_up', { done: () => { r.i = (r.i - 1 + n) % n; this.roomShow(); idle(); } });
    this.app.sfx('sfx_menu_move');
  }
  stopRoom() { if (this.room && this.room.playing >= 0) { this.room.playing = -1; this.app.playMusic('Menu'); } }

  // ------------------------------------------------------------------ frame
  update(dt) {
    const app = this.app, input = app.input;
    if (!this.cv || !this.cv.visible) return;
    // RotateOverTime on the wheels and the disc
    for (const n of this.spinners || (this.spinners = this.cv.root.all((x) => !!x.script('RotateOverTime')))) {
      if (!n.active) continue; n.z += n.script('RotateOverTime')._rotation[2] * dt; n.applyTransform();
    }
    if (app.busy) return;
    if (this.page) {
      this.page.update(input);
      // QuittingBehaviour on the main menu: hold Cancel for _holdTime
      if (this.page === this.pMain) this.updateQuit(dt, input.down('cancel'));
      return;
    }
    if (this.panel) {
      const p = this.panel, it = p.items[p.i];
      if (it && it.kind === 'slider') {
        const d = (input.down('right') ? 1 : 0) - (input.down('left') ? 1 : 0);
        if (!d) it.rep = null;
        else if (!it.rep || it.rep.d !== d) { it.rep = { d, t: it.delay }; it.change(d); }
        else { it.rep.t -= dt; while (it.rep.t <= 0) { it.rep.t += it.rate; it.change(d); } }
      }
      if (input.hit('up')) this.selRow(p.i - 1); else if (input.hit('down')) this.selRow(p.i + 1);
      else if (it && it.kind !== 'slider' && input.hit('left')) it.change(-1); else if (it && it.kind !== 'slider' && input.hit('right')) it.change(1);
      else if (it && it.kind !== 'slider' && input.hit('ok')) it.change(1);
      else if (input.hit('cancel')) { app.sfx('sfx_menu_back'); this.closePanel(); }
      return;
    }
    if (this.sub === 'credits') {
      if (input.hit('cancel') || input.hit('ok')) { app.sfx('sfx_menu_back'); this.credits.setActive(false); this.extras.setActive(true); this.sub = null; this.setPage(this.pExtras, 'CreditsButton'); }
      return;
    }
    if (this.sub === 'room') {
      if (input.hit('up')) this.roomMove(-1); else if (input.hit('down')) this.roomMove(1);
      else if (input.hit('ok')) { const e = this.room.list[this.room.i]; this.room.playing = this.room.i; app.sfx('sfx_menu_select'); app.playMusic(e[0], { room: true }); }
      else if (input.hit('use')) { if (this.room.playing >= 0) { this.room.playing = -1; app.stopMusic(); } }
      else if (input.hit('cancel')) { app.sfx('sfx_menu_back'); this.stopRoom(); this.musicRoom.setActive(false); this.extras.setActive(true); this.sub = null; this.setPage(this.pExtras, 'MusicRoomButton'); }
    }
  }
  updateQuit(dt, held) {
    const q = this.quit, panel = this.main.$('quitting'), bar = this.main.$('quitbar'), hold = 1.0;
    if (held) {
      q.t += dt; if (!q.on) { q.on = true; panel.setActive(true); }
      bar.setFill(Math.min(1, q.t / hold));
      if (q.t >= hold) { q.t = 0; q.on = false; panel.setActive(false); this.app.quit(); }
    } else if (q.on || q.t) { q.t = 0; q.on = false; panel.setActive(false); }
  }
}
