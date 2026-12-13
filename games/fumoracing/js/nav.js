// Menu navigation the way the original's uGUI menus behave:
//  - Button: explicit navigation [up, down, left, right] from the exported Button data, non-interactable
//    buttons are skipped (their neighbours already point past them);
//  - MenuUIButton: on select swaps to `_selectedSprite` and widens by `_hoverWidthIncrease` (DOTween,
//    `_inDuration` / `_outDuration`);
//  - MenuUISelector: slides `_rect` to the selected object's height (+ `_offset`) in `_duration`;
//  - MenuUISoundPlayer: move / confirm / cancel sounds.
// Mouse: hover selects, left click submits, right click cancels. Touch: a tap selects and submits.
import { tween, Ease } from './ui.js';
import { mouseHover } from './input.js';

// UISoundManager._sounds, in the original's order
const SFX = ['sfx_menu_move', 'sfx_menu_select', 'sfx_menu_back', 'sfx_mode_select', 'sfx_char_move', 'sfx_char_select', 'sfx_char_cancel', 'sfx_char_submove', 'sfx_char_subselect'];
export const sfxName = (i) => SFX[i] || 'sfx_menu_select';
const ref = (s) => (typeof s === 'string' && s[0] === '@' ? s.slice(1) : null);

export class MenuButton {
  constructor(node) {
    this.node = node; this.name = node.name;
    const mb = node.script('MenuUIButton') || node.script('UIFRSelectable') || {}; this.mb = mb;
    const b = node.script('Button');
    this.nav = (b && b.nav) || [null, null, null, null];
    this.interactable = !(b && b.off) && !mb._off;
    this.target = (mb._image && node.find(ref(mb._image))) || node; // graphic that gets the hover sprite
    this.base = this.target.img ? this.target.img.s : null;
    this.hoverSprite = typeof mb._selectedSprite === 'string' ? mb._selectedSprite.replace(/^spr:/, '') : null;
    this.w0 = node.r[6]; this.inc = mb._hoverWidthIncrease || 0;
    this.inD = mb._inDuration ?? 0.2; this.outD = mb._outDuration ?? 0.15;
    this.sounds = node.script('MenuUISoundPlayer') || { _confirm: 1, _cancel: 2, _select: 0 };
    this.selected = false;
    // a selection graphic without a sprite of its own (circuit tiles) only shows while selected
    this.showOnly = !!(this.hoverSprite && !this.base && this.target !== node);
    if (this.showOnly) this.target.el.style.visibility = 'hidden';
  }
  hover(on, instant = false) {
    this.selected = on;
    if (this.showOnly) { if (on && this.target.img.s !== this.hoverSprite) this.target.setSprite(this.hoverSprite); this.target.el.style.visibility = on ? '' : 'hidden'; }
    else if (this.hoverSprite && this.target.img) this.target.setSprite(on ? this.hoverSprite : this.base);
    if (this.inc) {
      const n = this.node, from = n.r[6], to = this.w0 + (on ? this.inc : 0);
      if (instant) n.setSize(to, n.r[7]);
      else tween(on ? this.inD : this.outD, (k) => n.setSize(from + (to - from) * k, n.r[7]), { ease: Ease.outQuad, key: n });
    }
  }
}

/** MenuUISelector: keeps its rect level with the selected button */
export class Selector {
  constructor(node, cv) { this.node = node; this.cv = cv; const s = node.script('MenuUISelector') || {}; this.offset = s._offset || 0; this.dur = s._duration ?? 0.15; this.objects = (s._objects || []).map(ref); }
  follow(btnNode, instant) {
    const r = this.node.rect(), b = btnNode.rect(), k = this.cv.scale || 1;
    if (!r.height && !b.height) return;
    const dy = ((r.top + r.height / 2) - (b.top + b.height / 2)) / k + this.offset;
    const n = this.node, from = n.r[5], to = from + dy;
    if (instant || !this.dur) n.setPos(n.r[4], to);
    else tween(this.dur, (t) => n.setPos(n.r[4], from + (to - from) * t), { ease: Ease.outQuad, key: n });
  }
}

/**
 * A group of buttons that is navigated together (one "screen" of a menu).
 * opts: { buttons: [names] | nodes, scope: node to resolve names in, first, selector: node,
 *         onSubmit(name, btn), onCancel(), onSelect(name, btn), onMove(dir) -> true if handled }
 */
export class Page {
  constructor(app, opts) {
    this.app = app; this.o = opts; this.active = false; this.cur = null;
    const scope = opts.scope;
    this.buttons = new Map();
    for (const b of opts.buttons) {
      const node = typeof b === 'string' ? scope.find(b) : b; if (!node) { console.warn('nav: no button', b); continue; }
      const mb = new MenuButton(node); this.buttons.set(mb.name, mb);
      node.el.style.pointerEvents = 'auto'; node.el.style.cursor = mb.interactable ? 'pointer' : 'default';
      node.el.addEventListener('pointerenter', (e) => { if (this.active && mouseHover(e) && mb.interactable && this.cur !== mb) this.select(mb.name); });
      node.el.addEventListener('click', (e) => { e.stopPropagation(); if (!this.active || this.app.busy) return; if (!mb.interactable) { this.app.sfx(sfxName(mb.sounds._confirm)); return; } if (this.cur !== mb) this.select(mb.name, { silent: true }); this.submit(); });
    }
    this.selector = opts.selector ? new Selector(opts.selector, opts.cv) : null;
  }
  get(name) { return this.buttons.get(name); }
  enter(name = this.o.first, { instant = true } = {}) {
    this.active = true;
    for (const b of this.buttons.values()) if (b.selected) b.hover(false, true);
    this.cur = null; this.select(name, { silent: true, instant });
  }
  leave() { this.active = false; }
  select(name, { silent = false, instant = false } = {}) {
    const b = this.buttons.get(name); if (!b || b === this.cur) return;
    if (this.cur) this.cur.hover(false, instant);
    this.cur = b; b.hover(true, instant);
    if (this.selector) this.selector.follow(b.node, instant);
    if (!silent) this.app.sfx(sfxName(b.sounds._select));
    this.o.onSelect && this.o.onSelect(name, b);
  }
  move(dir) {
    if (this.o.onMove && this.o.onMove(dir)) return;
    const i = ['up', 'down', 'left', 'right'].indexOf(dir); let b = this.cur; const seen = new Set();
    while (b && !seen.has(b)) {
      seen.add(b); const n = ref(b.nav[i]); b = n ? this.buttons.get(n) : null;
      if (b && b.interactable) { this.select(b.name); return; }
    }
  }
  submit() {
    const b = this.cur; if (!b) return;
    if (!b.interactable) { this.app.sfx(sfxName(b.sounds._confirm)); return; }
    this.app.sfx(sfxName(b.sounds._confirm));
    this.o.onSubmit && this.o.onSubmit(b.name, b);
  }
  cancel() { if (this.o.onCancel) { this.o.onCancel(); } }
  /** routes this frame's input to the page */
  update(input) {
    if (!this.active || this.app.busy) return;
    for (const d of ['up', 'down', 'left', 'right']) if (input.hit(d)) { this.move(d); return; }
    if (input.hit('ok')) { this.submit(); return; }
    if (input.hit('cancel')) this.cancel();
  }
}

/** makes the prompt texts tappable (Z Select / X Go Back ...): they press, and hold while touched, the action
 *  they show (holding Go Back is how the original leaves a screen that asks for a hold) */
// prompt bars without a TIPromptUI (selection screens, pause): a localized text with the button icons as children
const PROMPT_KEYS = { PROMPT_SELECT: 'ok', PROMPT_GOBACK: 'cancel', PROMPT_EXIT: 'cancel', PROMPT_PROFILE: 'use', PAUSE_RESUME: 'cancel' };
function promptAction(n) {
  const tp = n.script('TIPromptUI');
  if (tp) return { Ok: 'ok', Cancel: 'cancel', Use: 'use' }[(tp._action || '').split('/').pop()];
  if (PROMPT_KEYS[n.d.tr] && n.kids.some((k) => /^icon/.test(k.name))) return PROMPT_KEYS[n.d.tr];
  return null;
}
export function tapPrompts(node, input) {
  for (const p of node.all((n) => !!promptAction(n))) {
    const a = promptAction(p);
    // the whole prompt is the touch target: its box, the icons and the text, which often overflows the box
    for (const e of [p.el, ...p.el.querySelectorAll('*')]) e.style.pointerEvents = 'auto';
    p.el.style.cursor = 'pointer'; p.el.style.touchAction = 'none';
    const up = () => input.hold(a, false);
    p.el.addEventListener('pointerdown', (e) => { e.stopPropagation(); e.preventDefault(); input.press(a); input.hold(a, true); });
    for (const ev of ['pointerup', 'pointercancel', 'pointerleave']) p.el.addEventListener(ev, up);
    p.el.addEventListener('click', (e) => e.stopPropagation());
  }
}
