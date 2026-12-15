// Renders the original uGUI canvases (exported from the game by tools/export_ui.py) as DOM.
// Rect transforms become CSS: every anchor/pivot/position is expressed relative to the parent box,
// so resizing a parent (or animating it) lays its children out the way Unity does.
import { loadSdfFont, sdfAvailable, SdfText, invalidateSdf, disposeSdf } from './sdftext.js';
const BASE = 'assets/ui/';
let SPR = {}, LANG = {}, DATA = {}, ANIMS = {}, MATS = {}, lang = 'en';
// the site owner's changes (custom.json, see dev/make_custom.py): texts by original text, links, added languages
const TEXTS = new Map(), LINKS = {}, ADMIN = { cheats: true, users: [] }, LANGS = [['en', 'English'], ['es', 'Español']];

// TextMeshPro font assets, drawn from the game's SDF atlases and materials by js/sdftext.js (sdf); where WebGL is
// missing, CSS text: family, line height (TMP face info), outline (material), glow
// (a text with characters the game's fonts lack, as a changed text may have, is CSS text too, those characters in
// the fallback fonts)
const FALLBACK = 'NeneFallback,"Apple SD Gothic Neo","Malgun Gothic","Noto Sans KR","Noto Sans CJK KR",sans-serif';
const FONTS = {
  ak: { fam: 'Alphakind,' + FALLBACK, lh: 1.219, ol: 0.034, sdf: 'ak' },
  ak2: { fam: 'Alphakind,' + FALLBACK, lh: 1.219, ol: 0.022, glow: 'rgba(255,193,112,.55)', sdf: 'ak2' },
  akm: { fam: 'Alphakind,' + FALLBACK, lh: 1.219, ol: 0, sdf: 'akm' },
  lib: { fam: '"Liberation Sans",Arial,Helvetica,' + FALLBACK, lh: 1.15, ol: 0, sdf: 'lib' },
  cmd: { fam: 'Alphakind,' + FALLBACK, lh: 1.219, ol: 0 },
};
const NAMED = { red: '#ff0000', lightblue: '#add8e6', blue: '#0000ff', grey: '#808080', black: '#000000', green: '#00ff00', white: '#ffffff', orange: '#ff8000', purple: '#a020f0', yellow: '#ffff00' };

export const UI = {
  async load() {
    const get = (f) => fetch(BASE + f).then((r) => { if (!r.ok) throw new Error(f + ' ' + r.status); return r.json(); });
    const sdf = Promise.all(['ak', 'ak2', 'akm', 'lib'].map(loadSdfFont)).catch((e) => console.warn('sdf font:', e.message));
    const custom = fetch('custom.json', { cache: 'no-cache' }).then((r) => (r.ok ? r.json() : null)).catch((e) => { console.warn('custom.json:', e.message); return null; });
    [SPR, LANG, DATA, ANIMS, MATS] = await Promise.all([get('sprites.json'), get('lang.json'), get('data.json'), get('anims.json'), get('mats.json')]);
    applyCustom(await custom);
    await sdf;
    const n = (navigator.language || 'en').toLowerCase().slice(0, 2);
    lang = LANG[n] ? n : 'en';
  },
  get data() { return DATA; },
  get lang() { return lang; },
  /** the languages the Language option offers: [code, name] */
  get languages() { return LANGS.filter((l) => LANG[l[0]]); },
  hasLang(l) { return !!LANG[l]; },
  setLang(l) { lang = LANG[l] ? l : 'en'; for (const c of Canvas.all) c.retranslate(); },
  tr(key, fallback) { return (LANG[lang] && LANG[lang][key]) ?? (LANG.en && LANG.en[key]) ?? fallback ?? key; },
  /** a text as the site owner changed it (custom.json "texts", by the original text) */
  text(s) { if (typeof s !== 'string' || !TEXTS.size) return s; const r = TEXTS.get(s.includes('\r') ? s.replace(/\r/g, '') : s); return r ?? s; },
  /** a link as the site owner changed it (custom.json "links"), else def */
  link(name, def) { return typeof LINKS[name] === 'string' ? LINKS[name] : def; },
  /** custom.json "admin": { cheats (false removes the cheat panel), users (more usernames that get it) } */
  get admin() { return ADMIN; },
  url(key) { return key ? `${BASE}spr/${key}.webp` : ''; },
  maskUrl(key) { return SPR[key] && SPR[key][7] ? `${BASE}spr/${key}.m.webp` : UI.url(key); },
  sprite(key) { return SPR[key]; },
};

const BOX_MASK = typeof CSS !== 'undefined' && CSS.supports('-webkit-mask-box-image', 'url(x.png) 1 / 1px stretch');
// A canvas is scaled to the screen with CSS zoom where the browser has standard zoom (its rects in screen pixels):
// then its layout is in device pixels and the texts land on whole pixels, where under a scale transform Chrome
// snaps them to the canvas's own pixel grid and resamples them. Elsewhere, a scale transform.
const ZOOM = (() => {
  if (typeof document === 'undefined' || !document.body || typeof CSS === 'undefined' || !CSS.supports('zoom', '2')) return false;
  const a = document.createElement('div'), b = document.createElement('div');
  a.style.cssText = 'position:absolute;left:0;top:0;zoom:2;visibility:hidden;pointer-events:none'; b.style.cssText = 'width:10px;height:10px';
  a.append(b); document.body.append(a);
  const ok = Math.abs(b.getBoundingClientRect().width - 20) < 0.01; a.remove();
  return ok;
})();
/** custom.json: phrases per language (added languages too), texts by original text, links */
function applyCustom(c) {
  if (!c || typeof c !== 'object') return;
  const str = (o) => (o && typeof o === 'object' && !Array.isArray(o) ? Object.entries(o).filter(([, v]) => typeof v === 'string') : []);
  for (const [code, table] of Object.entries(c.phrases || {})) {
    if (!/^[a-z]{2,3}(-[a-z0-9]+)?$/i.test(code)) continue;
    LANG[code] = Object.assign({}, LANG[code] || {}, Object.fromEntries(str(table)));
  }
  for (const [code, name] of str(c.languages)) { const l = LANGS.find((x) => x[0] === code); if (l) l[1] = name; else LANGS.push([code, name]); }
  for (const [k, v] of str(c.texts)) if (k !== v) TEXTS.set(k.replace(/\r/g, ''), v);
  for (const [k, v] of str(c.links)) LINKS[k] = v;
  const a = c.admin;
  if (a && typeof a === 'object') {
    if (typeof a.cheats === 'boolean') ADMIN.cheats = a.cheats;
    if (Array.isArray(a.users)) ADMIN.users = a.users.filter((u) => typeof u === 'string' && u).map((u) => u.toLowerCase());
  }
}
const css = (c, a = 1) => `rgba(${Math.round(c[0] * 255)},${Math.round(c[1] * 255)},${Math.round(c[2] * 255)},${+(c[3] * a).toFixed(3)})`;
// The game renders its UI in linear colour space, so a translucent colour blends in linear light, where
// browsers blend sRGB values. The alpha is remapped to match: exactly for black (the fades darken half as
// much as an sRGB blend would), and for white over dark backgrounds (the version text).
const linAlpha = (c, a) => {
  if (a >= 1 || a <= 0) return a;
  const L = 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
  return (1 - L) * (1 - Math.pow(1 - a, 1 / 2.2)) + L * Math.pow(a, 1 / 2.2);
};
const cssL = (c) => css([c[0], c[1], c[2], linAlpha(c, c[3])]);
const isWhite = (c) => !c || (c[0] > 0.999 && c[1] > 0.999 && c[2] > 0.999);
const esc = (s) => s.replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]));
const num = (x) => +(+x).toFixed(3);

// TMP rich text -> HTML (color, mspace, b, i, u, s, size, alpha, br, lowercase/uppercase)
export function richText(src, plain) {
  if (plain) return esc(src).replace(/\n/g, '<br>');
  let out = '', ms = 0; const stack = [];
  const re = /<(\/?)([a-z-]+)(?:=([^>]*))?>/gi; let i = 0, m;
  const text = (s) => {
    if (!s) return;
    if (ms) { for (const ch of s) out += ch === '\n' ? '<br>' : `<i class="ms" style="width:${ms}px">${esc(ch)}</i>`; }
    else out += esc(s).replace(/\n/g, '<br>');
  };
  while ((m = re.exec(src))) {
    text(src.slice(i, m.index)); i = re.lastIndex;
    const close = !!m[1], tag = m[2].toLowerCase(); let v = (m[3] || '').replace(/^"|"$/g, '');
    if (tag === 'br') { out += '<br>'; continue; }
    if (tag === 'mspace') { ms = close ? 0 : parseFloat(v) || 0; continue; }
    const tags = { color: 'span', b: 'b', i: 'em', u: 'u', s: 's', size: 'span', alpha: 'span', lowercase: 'span', uppercase: 'span', allcaps: 'span', cspace: 'span', mark: 'span', sup: 'sup', sub: 'sub' };
    if (!(tag in tags)) { out += ''; continue; }
    if (close) { while (stack.length) { const t = stack.pop(); out += `</${t}>`; if (t === tags[tag]) break; } continue; }
    let style = '';
    if (tag === 'color') { if (NAMED[v]) v = NAMED[v]; style = `color:${v};-webkit-text-fill-color:${v}`; }
    else if (tag === 'size') style = `font-size:${/%$/.test(v) ? v : /em$/.test(v) ? v : (parseFloat(v) || 0) + 'px'}`;
    else if (tag === 'alpha') style = `opacity:${parseInt(v.replace('#', ''), 16) / 255}`;
    else if (tag === 'lowercase') style = 'text-transform:lowercase';
    else if (tag === 'uppercase' || tag === 'allcaps') style = 'text-transform:uppercase';
    else if (tag === 'cspace') style = `letter-spacing:${parseFloat(v) || 0}px`;
    const t = tags[tag]; stack.push(t); out += style ? `<${t} style="${style}">` : `<${t}>`;
  }
  text(src.slice(i));
  while (stack.length) out += `</${stack.pop()}>`;
  return out;
}

const HA = { 1: 'start', 2: 'center', 4: 'end', 8: 'start', 16: 'start', 32: 'center' };
const VA = { 256: 'start', 512: 'center', 1024: 'end', 2048: 'end', 4096: 'center', 8192: 'center' };
// child alignment (0..8: upper/middle/lower x left/center/right)
const AL_X = ['start', 'center', 'end'], AL_Y = ['start', 'center', 'end'];

const ANIMATED = new Set();
// UI materials with a scrolling texture (MovingPattern1 / MovingPattern2: _MainTex tiled by its scale and
// scrolled by _Speed / _Speed2 per second, tinted by _Color or a ShaderColorComponent)
const PATTERNS = new Set(); let clock = 0;
// additive materials (Blend SrcAlpha One): TestUIMat, and the moving patterns' shader Unlit/UIMovingPattern
const additive = (name, m) => /^MovingPattern/.test(name) || !!(m && m.f && m.f._BUILTIN_DstBlend === 1);
// Unity streamed curve: on [t_i, t_i+1) value = ((c0*x + c1)*x + c2)*x + c3, x = t - t_i (the first key, at -1, is the initial value)
function evalCurve(k, t) {
  let i = 0; for (let j = 1; j < k.length; j++) { if (k[j][0] <= t) i = j; else break; }
  const e = k[i]; if (typeof e[4] !== 'number') return e[4];
  const x = e[0] < 0 ? 0 : t - e[0];
  return ((e[1] * x + e[2]) * x + e[3]) * x + e[4];
}

const notMaskable = (k) => !!((k.img && k.img.nm) || (k.raw && k.raw.nm) || (k.txt && k.txt.nm));

export class Node {
  holder(kd) { return this.box && !notMaskable(kd) ? this.box : this.el; }
  constructor(cv, d, parent) {
    this.cv = cv; this.d = d; this.parent = parent; this.name = d.n; this.kids = [];
    const el = this.el = document.createElement('div');
    el.className = 'un'; el.dataset.n = d.n;
    this.active = !d.off;
    if (d.r) this.r = d.r.slice(); else this.r = [0, 0, 1, 1, 0, 0, 0, 0, 0.5, 0.5];
    this.s = d.s ? d.s.slice() : [1, 1]; this.z = d.z || 0; this.ox = 0; this.oy = 0;
    if (d.cg != null) this.alpha = d.cg;
    // a nested Canvas that overrides sorting is drawn in its own batch, before or after its root canvas: the
    // selection's moving patterns (sort -7 and -5, root 1) go under everything else, the cursors' under the
    // character slots and the player boxes' under the boxes' own sprites
    if (parent && d.canvas && d.canvas.override) { const dz = Math.round(d.canvas.sort - ((cv.data.root.canvas || {}).sort || 0)); if (dz) el.style.zIndex = String(dz); }
    // a Mask clips its maskable children only: those go in a masked box, the rest beside it
    if (d.mask && !d.lay && (d.k || []).some(notMaskable)) { this.box = document.createElement('div'); this.box.className = 'um'; }
    if (d.img && !d.img.off) this.buildImage(d.img);
    if (d.raw && !d.raw.off) { this.rawEl = document.createElement('canvas'); this.rawEl.className = 'ug'; el.append(this.rawEl); }
    if (d.txt && !d.txt.off) this.buildText(d.txt);
    if (this.box) el.append(this.box);
    if (d.mask) this.applyMask();
    if (d.lay) el.classList.add('lay-' + d.lay.dir);
    for (const k of d.k || []) { const n = new Node(cv, k, this); this.kids.push(n); this.holder(k).append(n.el); }
    if (d.lay) this.applyLayoutGroup();
    this.place();
    if (!this.active) el.style.display = 'none';
  }

  // ---------------------------------------------------------------- rect transform -> css
  place() {
    const p = this.parent, st = this.el.style;
    if (this.sdf) this.sdf.dirty = true;
    if (p && p.d.lay && !p.d.lay.off && !(this.d.le && this.d.le.IgnoreLayout)) { this.placeInLayout(); return; }
    const [ax0, ay0, ax1, ay1, px, py, sx, sy, vx, vy] = this.r;
    const pc = (a) => num(a * 100);
    st.left = `calc(${pc(ax0)}% + ${num(px - sx * vx + this.ox)}px)`;
    st.top = `calc(${pc(1 - ay1)}% + ${num(-py - sy * (1 - vy) - this.oy)}px)`;
    st.width = ax1 !== ax0 ? `calc(${pc(ax1 - ax0)}% + ${num(sx)}px)` : `${num(sx)}px`;
    st.height = ay1 !== ay0 ? `calc(${pc(ay1 - ay0)}% + ${num(sy)}px)` : `${num(sy)}px`;
    this.applyTransform();
  }
  applyTransform() {
    const st = this.el.style, vx = this.r[8], vy = this.r[9];
    const t = [];
    if (this.z) t.push(`rotate(${num(-this.z)}deg)`);
    if (this.s[0] !== 1 || this.s[1] !== 1) t.push(`scale(${num(this.s[0])},${num(this.s[1])})`);
    st.transformOrigin = `${num(vx * 100)}% ${num((1 - vy) * 100)}%`;
    st.transform = t.join(' ');
    if (this.alpha != null) st.opacity = this.alpha;
  }
  placeInLayout() {
    const L = this.parent.d.lay, st = this.el.style;
    st.position = 'relative'; st.left = st.top = ''; st.flex = '0 0 auto';
    const [, , , , , , sx, sy] = this.r;
    if (L.dir === 'g') { st.width = L.cell[0] + 'px'; st.height = L.cell[1] + 'px'; this.applyTransform(); return; }
    const horiz = L.dir === 'h';
    const ctrlMain = horiz ? L.cw : L.ch, ctrlCross = horiz ? L.ch : L.cw, expMain = horiz ? L.ew : L.eh, expCross = horiz ? L.eh : L.ew;
    const main = horiz ? 'width' : 'height', cross = horiz ? 'height' : 'width';
    // a controlled child is its preferred size: the text's (an SDF text's from its layout, a CSS text's from the
    // page), an Image's (see imagePref) or none; across the group that is clamped to the group's inner size
    // (LayoutGroup: Clamp(inner, min, flexible > 0 ? inner : preferred))
    const css = this.t && !this.sdfOn, pref = this.sdfOn ? this.sdf.pref() : this.t ? null : this.imagePref();
    const pMain = pref ? pref[horiz ? 0 : 1] : 0, pCross = pref ? pref[horiz ? 1 : 0] : 0;
    st[main] = ctrlMain ? (css ? 'max-content' : `${num(pMain)}px`) : `${num(horiz ? sx : sy)}px`;
    if (ctrlMain && expMain) st.flex = `1 1 ${num(pMain)}px`;
    st[cross] = ctrlCross ? (expCross ? '100%' : (css ? 'max-content' : pCross ? `min(100%, ${num(pCross)}px)` : '0px')) : `${num(horiz ? sy : sx)}px`;
    if (css && ctrlMain) this.el.classList.add(horiz ? 'fitw' : 'fith');
    this.applyTransform();
  }
  // an enabled Image is an ILayoutElement: preferred size = the sprite's size (Simple, Filled) or its borders (Sliced,
  // Tiled) over pixelsPerUnit (sprite ppu / the canvas' reference 100, times the multiplier); min 0, no flexible
  imagePref() {
    const im = this.img, m = im && im.s && SPR[im.s]; if (!m) return null;
    const ppu = (m[6] || 100) / 100 * (im.ppum || 1);
    return im.t === 1 || im.t === 2 ? [(m[2] + m[4]) / ppu, (m[3] + m[5]) / ppu] : [m[0] / ppu, m[1] / ppu];
  }
  applyLayoutGroup() {
    const L = this.d.lay, st = this.el.style;
    if (L.off) return;
    const [pl, pr, pt, pb] = L.pad;
    st.padding = `${pt}px ${pr}px ${pb}px ${pl}px`; st.boxSizing = 'border-box';
    const ax = AL_X[L.al % 3], ay = AL_Y[Math.floor(L.al / 3)];
    if (L.dir === 'g') { this.gridLayout(); return; }
    st.display = this.disp = 'flex'; st.flexDirection = (L.dir === 'h' ? 'row' : 'column') + (L.rev ? '-reverse' : ''); st.gap = `${L.sp}px`;
    if (L.dir === 'h') { st.justifyContent = ax === 'start' ? 'flex-start' : ax === 'end' ? 'flex-end' : 'center'; st.alignItems = ay === 'start' ? 'flex-start' : ay === 'end' ? 'flex-end' : 'center'; }
    else { st.justifyContent = ay === 'start' ? 'flex-start' : ay === 'end' ? 'flex-end' : 'center'; st.alignItems = ax === 'start' ? 'flex-start' : ax === 'end' ? 'flex-end' : 'center'; }
  }
  // GridLayoutGroup (fixed column count, upper-left start, horizontal axis): absolute positions
  gridLayout() {
    const L = this.d.lay; const vis = this.kids.filter((k) => k.active);
    const cols = L.con === 1 ? L.cc : Math.max(1, vis.length), rows = Math.ceil(vis.length / cols);
    const W = cols * L.cell[0] + (cols - 1) * L.sp[0], H = rows * L.cell[1] + (rows - 1) * L.sp[1];
    const ax = (L.al % 3) / 2, ay = Math.floor(L.al / 3) / 2;
    const [pl, pr, pt, pb] = L.pad;
    vis.forEach((k, i) => {
      const c = i % cols, r = Math.floor(i / cols), st = k.el.style;
      st.position = 'absolute';
      st.left = `calc(${pl}px + (100% - ${pl + pr}px - ${W}px) * ${ax} + ${c * (L.cell[0] + L.sp[0])}px)`;
      st.top = `calc(${pt}px + (100% - ${pt + pb}px - ${H}px) * ${ay} + ${r * (L.cell[1] + L.sp[1])}px)`;
      st.width = L.cell[0] + 'px'; st.height = L.cell[1] + 'px';
    });
    this.el.style.padding = '0';
  }

  // ---------------------------------------------------------------- graphics
  buildImage(im) {
    const g = this.g = document.createElement('div'); g.className = 'ug';
    this.el.prepend(g); this.img = { ...im }; this.renderImage();
  }
  renderImage() {
    const im = this.img, g = this.g, st = g.style; const meta = im.s && SPR[im.s];
    st.cssText = '';
    const c = im.c || [1, 1, 1, 1];
    const mat = im.mat ? MATS[im.mat] : null;
    if (mat && additive(im.mat, mat)) st.mixBlendMode = 'plus-lighter';
    if (mat && mat.tex) { this.renderPattern(mat, c); return; }
    if (!im.s) { st.background = cssL(c); this.applyFill(); if (this.d.mask) this.applyMask(); return; }
    const u = `url("${UI.url(im.s)}")`;
    if (im.t === 1 && meta && (meta[2] || meta[3] || meta[4] || meta[5])) {
      const k = (100 / (meta[6] || 100)) / (im.ppum || 1);
      const [l, b, r, t] = [meta[2], meta[3], meta[4], meta[5]];
      st.borderStyle = 'solid'; st.borderImage = `${u} ${t} ${r} ${b} ${l} ${im.nofill ? '' : 'fill'} / ${num(t * k)}px ${num(r * k)}px ${num(b * k)}px ${num(l * k)}px stretch`;
      st.borderWidth = '0';
      if (!isWhite(c)) st.filter = `opacity(${c[3]})`; else if (c[3] < 1) st.opacity = c[3];
    } else {
      st.backgroundImage = u; st.backgroundRepeat = 'no-repeat'; st.backgroundPosition = 'center';
      st.backgroundSize = im.pa ? 'contain' : '100% 100%';
      if (!isWhite(c)) {
        st.backgroundColor = css([c[0], c[1], c[2], 1]); st.backgroundBlendMode = 'multiply';
        st.webkitMaskImage = st.maskImage = u; st.webkitMaskSize = st.maskSize = im.pa ? 'contain' : '100% 100%';
        st.webkitMaskRepeat = st.maskRepeat = 'no-repeat'; st.webkitMaskPosition = st.maskPosition = 'center';
      }
      if (c[3] < 1) st.opacity = c[3];
    }
    this.applyFill();
    if (this.d.mask && this._masked) this.applyMask();
  }
  renderPattern(mat, c) {
    const st = this.g.style, u = `url("${UI.url(mat.tex)}")`;
    const sc = this.script('ShaderColorComponent');
    const b = (sc && sc._colorValue) || (mat.c && mat.c._Color) || [1, 1, 1, 1];
    const k = [c[0] * b[0], c[1] * b[1], c[2] * b[2], c[3] * b[3]];
    st.backgroundImage = u; st.backgroundRepeat = 'repeat';
    if (!isWhite(k)) {
      st.backgroundColor = css([k[0], k[1], k[2], 1]); st.backgroundBlendMode = 'multiply';
      st.webkitMaskImage = st.maskImage = u; st.webkitMaskRepeat = st.maskRepeat = 'repeat';
    }
    if (k[3] < 1) st.opacity = num(k[3]);
    this.pat = { mat, w: 0, h: 0 }; PATTERNS.add(this); this.scrollPattern();
  }
  scrollPattern() {
    const p = this.pat; if (!p) return;
    if (!p.w) { p.w = this.g.offsetWidth; p.h = this.g.offsetHeight; if (!p.w) return; }
    const [scx, scy] = p.mat.scale || [1, 1], f = p.mat.f || {};
    const tw = p.w / (scx || 1), th = p.h / (scy || 1);
    const x = -((clock * (f._Speed || 0)) % 1) * tw, y = ((clock * (f._Speed2 || 0)) % 1) * th;
    const st = this.g.style, size = `${num(tw)}px ${num(th)}px`, pos = `${num(x)}px ${num(y)}px`;
    st.backgroundSize = size; st.backgroundPosition = pos;
    if (st.maskImage || st.webkitMaskImage) { st.webkitMaskSize = st.maskSize = size; st.webkitMaskPosition = st.maskPosition = pos; }
  }
  applyFill() {
    const im = this.img; if (!im || im.t !== 3) return;
    const f = Math.max(0, Math.min(1, im.fa ?? 1)), st = this.g.style, cut = num((1 - f) * 100);
    if (im.fm === 0) st.clipPath = im.fo ? `inset(0 0 0 ${cut}%)` : `inset(0 ${cut}% 0 0)`;
    else if (im.fm === 1) st.clipPath = im.fo ? `inset(0 0 ${cut}% 0)` : `inset(${cut}% 0 0 0)`;
    else {
      const deg = num(f * 360), from = [180, 270, 0, 90][im.fo || 0] ?? 0;
      const m = im.fc ? `conic-gradient(from ${from}deg, #000 ${deg}deg, transparent 0)` : `conic-gradient(from ${num(from - deg)}deg, #000 ${deg}deg, transparent 0)`;
      st.webkitMaskImage = st.maskImage = m;
    }
  }
  applyMask() {
    const m = this.d.mask, st = (this.box || this.el).style; this._masked = true;
    st.overflow = st.webkitMaskBoxImage = st.webkitMaskImage = st.maskImage = '';
    if (m === 2 || !this.img || !this.img.s) st.overflow = 'hidden';
    else {
      // stencil masks are binary (alpha > 0.001), so masks use the binary-alpha variant of the sprite
      const meta = SPR[this.img.s]; const u = `url("${UI.maskUrl(this.img.s)}")`;
      const sliced = this.img.t === 1 && meta && (meta[2] || meta[3] || meta[4] || meta[5]);
      if (sliced && BOX_MASK) {
        const k = 100 / (meta[6] || 100) / (this.img.ppum || 1);
        st.webkitMaskBoxImage = `${u} ${meta[5]} ${meta[4]} ${meta[3]} ${meta[2]} / ${num(meta[5] * k)}px ${num(meta[4] * k)}px ${num(meta[3] * k)}px ${num(meta[2] * k)}px stretch`;
      } else { st.webkitMaskImage = st.maskImage = u; st.webkitMaskSize = st.maskSize = this.img.pa ? 'contain' : '100% 100%'; st.webkitMaskRepeat = st.maskRepeat = 'no-repeat'; st.webkitMaskPosition = st.maskPosition = 'center'; }
    }
    if (this.g) this.g.style.visibility = m === 3 ? 'hidden' : '';
  }

  // ---------------------------------------------------------------- text
  buildText(tx) {
    // LeanLocalized text: the phrase, else the component's fallback text (trf), else what the text holds
    this.txt = { ...tx }; if (this.d.tr) this.txt.t = UI.tr(this.d.tr, this.d.trf ?? tx.t);
    this.txt.t = UI.text(this.txt.t);
    const t = this.t = document.createElement('div'); t.className = 'ut';
    const f = FONTS[tx.f] || FONTS.ak; this.font = f;
    const m = tx.m || [0, 0, 0, 0];
    const s = t.style;
    s.left = m[0] + 'px'; s.top = m[1] + 'px'; s.right = m[2] + 'px'; s.bottom = m[3] + 'px';
    s.fontFamily = f.fam; s.lineHeight = f.lh + (tx.ls ? tx.ls / 100 : 0);
    s.justifyItems = HA[tx.ha] || 'center'; s.alignItems = VA[tx.va] || 'center'; s.textAlign = { start: 'left', center: 'center', end: 'right' }[HA[tx.ha] || 'center'];
    if (tx.cs) s.letterSpacing = tx.cs / 100 + 'em';
    if (tx.st & 1) s.fontWeight = 'bold';
    if (tx.st & 2) s.fontStyle = 'italic';
    if (tx.st & 16) s.textTransform = 'uppercase'; else if (tx.st & 8) s.textTransform = 'lowercase';
    s.whiteSpace = tx.nowrap ? 'pre' : 'pre-wrap';
    if (tx.ovf === 3 || tx.ovf === 2) s.overflow = 'hidden';
    this.el.append(t);
    if (f.sdf && sdfAvailable(f.sdf)) { this.sdf = new SdfText(this, f.sdf); this.renderText(); return; }
    this.cssSpans();
    this.renderTextStyle(); this.renderText();
  }
  cssSpans() {
    if (this.tFill) return;
    const f = this.font, t = this.t;
    this.tFill = document.createElement('span'); this.tFill.className = 'tf';
    if (f.ol > 0 || f.glow) { this.tOut = document.createElement('span'); this.tOut.className = 'to'; this.tOut.setAttribute('aria-hidden', 'true'); t.append(this.tOut); }
    t.append(this.tFill);
  }
  /** the text is drawn by sdftext.js (not CSS text) */
  get sdfOn() { return !!this.sdf && !this.cssText; }
  /** a text the SDF font cannot draw (characters it lacks) is CSS text until it can */
  useCss(on) {
    this.cssText = on; this.sdf.off = on; this._html = null;
    if (on) { this.sdf.cv.style.display = 'none'; this.cssSpans(); this.renderTextStyle(); }
    else { this.tFill.innerHTML = ''; if (this.tOut) this.tOut.innerHTML = ''; this.t.style.fontSize = ''; this.sdf.dirty = true; }
  }
  renderTextStyle() {
    if (this.sdfOn) { this.sdf.dirty = true; return; }
    if (!this.tFill) return;
    const tx = this.txt, f = this.font; const c = tx.c || [1, 1, 1, 1];
    const fs = this.tFill.style;
    if (tx.g) {
      const g = tx.g, mul = (a) => [a[0] * c[0], a[1] * c[1], a[2] * c[2], a[3] * c[3]];
      const top = mul([(g[0][0] + g[1][0]) / 2, (g[0][1] + g[1][1]) / 2, (g[0][2] + g[1][2]) / 2, (g[0][3] + g[1][3]) / 2]);
      const bot = mul([(g[2][0] + g[3][0]) / 2, (g[2][1] + g[3][1]) / 2, (g[2][2] + g[3][2]) / 2, (g[2][3] + g[3][3]) / 2]);
      // (backgroundImage, not the background shorthand: that would reset the class's background-clip: text)
      if (Math.abs(top[0] - bot[0]) + Math.abs(top[1] - bot[1]) + Math.abs(top[2] - bot[2]) + Math.abs(top[3] - bot[3]) < 0.01) { fs.backgroundImage = ''; fs.color = cssL(top); fs.webkitTextFillColor = ''; this.tFill.classList.remove('grad'); }
      else { fs.color = cssL(top); fs.backgroundImage = `linear-gradient(${cssL(top)} 22%, ${cssL(bot)} 78%)`; this.tFill.classList.add('grad'); }
    } else { fs.backgroundImage = ''; fs.color = cssL(c); this.tFill.classList.remove('grad'); }
    if (this.tOut) {
      // TMP draws the outline as a band around the glyph edge: the face is not laid over a black copy,
      // so a translucent face (the version text) shows what is behind it, not black
      const os = this.tOut.style; os.webkitTextStroke = f.ol ? `${num(f.ol * 2)}em #000` : ''; os.color = 'transparent';
      os.textShadow = f.glow ? `0 0 .12em ${f.glow}, 0 0 .22em ${f.glow}` : '';
      os.opacity = c[3];
    }
  }
  renderText() {
    if (this.sdf) {
      this.sdf.changed();
      const css = !this.sdf.covers(); if (css !== !!this.cssText) this.useCss(css);
      if (!css) { this.sdfLayout(); return; }
    }
    const tx = this.txt; const html = richText(String(tx.t ?? ''), tx.plain);
    if (html === this._html) return; this._html = html;
    this.tFill.innerHTML = html;
    if (this.tOut) this.tOut.innerHTML = html.replace(/(color|-webkit-text-fill-color):[^;"]*;?/g, '');
    this.t.style.fontSize = (tx.auto ? tx.auto[1] : tx.sz) + 'px';
    if (tx.auto) this.cv.queueFit(this);
    if (this.sdf) this.sdfLayout();
  }
  // a layout group sizes an SDF text from its preferred size, which follows the text
  sdfLayout() { const p = this.parent; if (p && p.d.lay && !p.d.lay.off && p.d.lay.dir !== 'g' && !(this.d.le && this.d.le.IgnoreLayout)) this.placeInLayout(); }
  fit() {
    const tx = this.txt; if (!tx || !tx.auto || this.sdfOn || !this.t.isConnected) return;
    const box = this.t; const W = box.clientWidth, H = box.clientHeight; if (!W && !H) return;
    let lo = tx.auto[0], hi = tx.auto[1];
    const fits = (sz) => { box.style.fontSize = sz + 'px'; return this.tFill.scrollWidth <= W + 0.5 && this.tFill.offsetHeight <= H + 0.5; };
    if (fits(hi)) return;
    for (let i = 0; i < 9 && hi - lo > 0.25; i++) { const mid = (lo + hi) / 2; if (fits(mid)) lo = mid; else hi = mid; }
    box.style.fontSize = lo + 'px';
  }

  // ---------------------------------------------------------------- api
  setActive(on) {
    on = !!on; if (on === this.active) return this; this.active = on;
    this.el.style.display = on ? this.disp || '' : 'none';   // a layout group keeps its flex box
    if (this.parent && this.parent.d.lay && this.parent.d.lay.dir === 'g') this.parent.gridLayout();
    if (on) { this.cv.refit(this); this.autoPlay(); } else this.stopAnim();
    return this;
  }
  setText(s) { if (!this.txt) return this; this.txt.t = UI.text(s); this.renderText(); return this; }
  setTr(key, fb) { if (!this.txt) return this; this.d.tr = key; this.txt.t = UI.text(UI.tr(key, fb)); this.renderText(); return this; }
  setTextColor(c) { if (!this.txt) return this; this.txt.c = c; this.renderTextStyle(); return this; }
  setGradient(g) { if (!this.txt) return this; this.txt.g = g; this.renderTextStyle(); return this; }
  setSprite(key) { if (!this.img) this.buildImage({ s: key }); else { this.img.s = key; this.renderImage(); } return this; }
  setColor(c) { if (!this.img) return this; this.img.c = c; this.renderImage(); return this; }
  setFill(f) { if (!this.img) return this; this.img.fa = f; this.applyFill(); return this; }
  setAlpha(a) { this.alpha = a; this.el.style.opacity = a; return this; }
  setPos(x, y) { this.r[4] = x; this.r[5] = y; this.place(); return this; }
  setSize(w, h) { this.r[6] = w; this.r[7] = h; this.place(); if (this.txt && this.txt.auto) this.cv.queueFit(this); return this; }
  setScale(x, y = x) { this.s = [x, y]; this.applyTransform(); return this; }
  setRot(z) { this.z = z; this.applyTransform(); return this; }
  get pos() { return [this.r[4], this.r[5]]; }
  /** active up to the root, on a shown canvas */
  shown() { if (!this.cv.visible) return false; for (let n = this; n; n = n.parent) if (!n.active) return false; return true; }
  /** CSS px per local unit, across and down: the CanvasScaler's scale times the nodes' scales */
  screenScale() { let x = this.cv.scale || 1, y = x; for (let n = this; n; n = n.parent) { x *= Math.abs(n.s[0]); y *= Math.abs(n.s[1]); } return [x, y]; }
  turned() { for (let n = this; n; n = n.parent) if (n.z) return true; return false; }
  /**
   * the elements that scale this node's text, outermost first (the canvas when it is scaled with a transform, then
   * the scaled nodes), for sdftext.js; null when a scale is mirrored
   */
  scaleChain() {
    const out = [];
    for (let n = this; n; n = n.parent) {
      if (n.s[0] === 1 && n.s[1] === 1) continue;
      if (!(n.s[0] > 0 && n.s[1] > 0)) return null;
      out.push({ el: n.el, sx: n.s[0], sy: n.s[1], vx: n.r[8], vy: n.r[9] });
    }
    if (!ZOOM) out.push({ el: this.cv.inner, sx: this.cv.scale, sy: this.cv.scale, vx: 0, vy: 1 });
    return out.reverse();
  }
  get size() { return [this.r[6], this.r[7]]; }

  // ---------------------------------------------------------------- Animator (decoded clips, see tools/anim.py)
  get controller() { return this.d.anim ? ANIMS[this.d.anim] : null; }
  /** plays a clip (or an Animator state) of this node's controller */
  play(name, { speed = 1, loop, done, from = 0 } = {}) {
    const ctrl = this.controller; if (!ctrl) { done && done(); return this; }
    let c = ctrl.clips[name], lp = loop;
    if (!c && ctrl.states[name]) { const st = ctrl.states[name]; c = ctrl.clips[st.clip]; speed *= st.speed || 1; }
    if (!c) { done && done(); return this; }
    if (speed < 0 && !from) from = c.len || 0; // a negative state speed plays the clip backwards
    this._anim = { c, t: from, speed, loop: lp ?? !!c.loop, done };
    ANIMATED.add(this); this.applyClip(c, from);
    return this;
  }
  stopAnim() { if (this._anim) { ANIMATED.delete(this); this._anim = null; } return this; }
  autoPlay() { const ctrl = this.controller; if (ctrl && ctrl.default && ctrl.states[ctrl.default] && ctrl.states[ctrl.default].clip) this.play(ctrl.default); }
  stepAnim(dt) {
    const a = this._anim; if (!a) return;
    a.t += dt * a.speed; const L = a.c.len || 0;
    if (a.speed < 0 ? a.t <= 0 : a.t >= L) {
      if (a.loop && L > 0) a.t = ((a.t % L) + L) % L;
      else { this.applyClip(a.c, a.speed < 0 ? 0 : L); ANIMATED.delete(this); this._anim = null; a.done && a.done(); return; }
    }
    this.applyClip(a.c, a.t);
  }
  path(rel) { let n = this; for (const part of rel.split('/')) { n = n.kids.find((k) => k.name === part); if (!n) return null; } return n; }
  applyClip(c, t) {
    const dirty = new Set();
    for (const cv of c.curves) {
      if (!cv.k.length) continue;
      const n = cv.p ? this.path(cv.p) : this; if (!n) continue;
      if (n.animProp(cv.t, cv.a, evalCurve(cv.k, t))) dirty.add(n);
    }
    for (const n of dirty) n.flushAnim();
  }
  // returns true when the node needs a refresh
  animProp(type, a, v) {
    const f = this._fl || (this._fl = {});
    if (type === 'go') { if (a === 'm_IsActive') this.setActive(v > 0.5); return false; }
    if (type === 'cg') { if (a === 'm_Alpha') this.setAlpha(v); return false; }
    if (type === 'tf') {
      if (a === 'scale.x') this.s[0] = v; else if (a === 'scale.y') this.s[1] = v; else if (a === 'euler.z') this.z = v; else return false;
      f.tf = 1; return true;
    }
    if (type === 'rt') {
      const i = { 'm_AnchoredPosition.x': 4, 'm_AnchoredPosition.y': 5, 'm_SizeDelta.x': 6, 'm_SizeDelta.y': 7, 'm_AnchorMin.x': 0, 'm_AnchorMin.y': 1, 'm_AnchorMax.x': 2, 'm_AnchorMax.y': 3, 'm_Pivot.x': 8, 'm_Pivot.y': 9 }[a];
      if (i == null) return false; this.r[i] = v; f.place = 1; return true;
    }
    if (type !== 'mb' || typeof a !== 'string') return false;
    const ch = 'rgba'.indexOf(a[a.length - 1]);
    if (a.startsWith('m_Color.')) {
      if (this.img) { this.img.c = (this.img.c || [1, 1, 1, 1]).slice(); this.img.c[ch] = v; f.img = 1; return true; }
      if (this.rawEl) { this.rawEl.style.opacity = ch === 3 ? v : this.rawEl.style.opacity; } return false;
    }
    if (!this.txt && !this.img) return false;
    if (a.startsWith('m_fontColor.') && this.txt) { this.txt.c = (this.txt.c || [1, 1, 1, 1]).slice(); this.txt.c[ch] = v; f.txt = 1; return true; }
    if (a.startsWith('m_fontColorGradient.') && this.txt) {
      const corner = ['topLeft', 'topRight', 'bottomLeft', 'bottomRight'].indexOf(a.split('.')[1]);
      const g = this.txt.g ? this.txt.g.map((x) => x.slice()) : [[1, 1, 1, 1], [1, 1, 1, 1], [1, 1, 1, 1], [1, 1, 1, 1]];
      g[corner][ch] = v; this.txt.g = g; f.txt = 1; return true;
    }
    if (a === 'm_fontSize' && this.txt) { this.txt.sz = v; if (this.sdfOn) { this.sdf.dirty = true; if (!this.txt.auto) this.sdfLayout(); } else if (!this.txt.auto) this.t.style.fontSize = v + 'px'; return false; }
    if (a === 'm_characterSpacing' && this.txt) { this.txt.cs = v; if (this.sdfOn) { this.sdf.dirty = true; this.sdfLayout(); } else this.t.style.letterSpacing = v / 100 + 'em'; return false; }
    if (a === 'm_FillAmount' && this.img) { this.img.fa = v; this.applyFill(); return false; }
    if (a === 'm_Sprite' && this.img) { if (typeof v === 'string' && v !== this.img.s) { this.img.s = v; f.img = 1; return true; } return false; }
    if (a === 'm_Enabled') { const on = v > 0.5; if (this.g) this.g.style.display = on ? '' : 'none'; if (this.t && !this.g) this.t.style.display = on ? '' : 'none'; return false; }
    return false;
  }
  flushAnim() {
    const f = this._fl; if (!f) return; this._fl = null;
    if (f.place) this.place(); else if (f.tf) this.applyTransform();
    if (f.img) this.renderImage();
    if (f.txt) this.renderTextStyle();
  }

  // first descendant (breadth-first) whose path ends with `path` ("A/B/C" or just a name)
  find(path) {
    const parts = path.split('/');
    const match = (n, i) => {
      if (n.name !== parts[i]) return null;
      if (i === parts.length - 1) return n;
      for (const k of n.kids) { const r = match(k, i + 1); if (r) return r; }
      return null;
    };
    const stack = [...this.kids];
    while (stack.length) { const n = stack.shift(); const r = match(n, 0); if (r) return r; stack.push(...n.kids); }
    return null;
  }
  $(path) { const n = this.find(path); if (!n) throw new Error('ui: no node ' + path + ' under ' + this.name); return n; }
  all(fn, out = []) { for (const k of this.kids) { if (fn(k)) out.push(k); k.all(fn, out); } return out; }
  script(cls) { const s = (this.d.sc || []).find((x) => x[0] === cls); return s && s[1]; }
  rect() { return this.el.getBoundingClientRect(); }
  on(ev, fn) { this.el.style.pointerEvents = 'auto'; this.el.addEventListener(ev, fn); return this; }
  clone(parent = this.parent) {
    const d = JSON.parse(JSON.stringify(this.d)); d.off = 0;
    const n = new Node(this.cv, d, parent); parent.kids.push(n); parent.holder(d).append(n.el);
    if (parent.d.lay && parent.d.lay.dir === 'g') parent.gridLayout();
    this.cv.refit(n); return n;
  }
  remove() { const p = this.parent; if (p) p.kids.splice(p.kids.indexOf(this), 1); this.el.remove(); }
}

export class Canvas {
  static all = new Set();
  constructor(data, { z = 0, root = document.body, match } = {}) {
    this.data = data; this.ref = data.ref || [800, 600]; this.match = match ?? data.match ?? 1;
    this.el = document.createElement('div'); this.el.className = 'uic'; this.el.style.zIndex = z; this.el.dataset.canvas = data.name;
    this.inner = document.createElement('div'); this.inner.className = 'uii'; this.el.append(this.inner);
    this._fit = new Set();
    this.root = new Node(this, { ...data.root, r: [0, 0, 1, 1, 0, 0, 0, 0, 0, 0], s: null, z: 0, off: 0 }, null); // root scale is set by the CanvasScaler at runtime
    this.root.el.style.left = this.root.el.style.top = '0'; this.root.el.style.width = this.root.el.style.height = '100%';
    this.inner.append(this.root.el);
    root.append(this.el);
    Canvas.all.add(this);
    this.resize(); this.visible = true;
    const start = (n) => { if (!n.active) return; n.autoPlay(); n.kids.forEach(start); }; start(this.root);
  }
  resize() {
    const W = innerWidth, H = innerHeight, [rw, rh] = this.ref;
    // CanvasScaler "scale with screen size": log-blend of width and height ratios; never let the
    // reference rect overflow the screen (phones / 4:3 tablets), which is identical at 16:9
    const lw = Math.log2(W / rw), lh = Math.log2(H / rh);
    let k = 2 ** (lw + (lh - lw) * this.match); k = Math.min(k, W / rw, H / rh) || 1;
    this.scale = k;
    const st = this.inner.style; st.width = W / k + 'px'; st.height = H / k + 'px';
    if (ZOOM) st.zoom = k; else st.transform = `scale(${k})`;
    this.refit(this.root);
    for (const n of PATTERNS) if (n.cv === this) n.pat.w = 0;
    invalidateSdf(this);
  }
  show(on = true) { this.visible = on; this.el.style.display = on ? '' : 'none'; if (on) this.refit(this.root); return this; }
  find(p) { return this.root.find(p); }
  $(p) { return this.root.$(p); }
  queueFit(n) { this._fit.add(n); if (!this._raf) this._raf = requestAnimationFrame(() => { this._raf = 0; const s = [...this._fit]; this._fit.clear(); for (const x of s) x.fit(); }); }
  refit(n) { if (n.txt && n.txt.auto) this.queueFit(n); for (const k of n.kids) this.refit(k); }
  retranslate() { const walk = (n) => { if (n.d.tr && n.txt) n.setText(UI.tr(n.d.tr, n.d.trf ?? n.txt.t)); n.kids.forEach(walk); }; walk(this.root); }
  destroy() { Canvas.all.delete(this); for (const n of PATTERNS) if (n.cv === this) PATTERNS.delete(n); disposeSdf(this); this.el.remove(); }
}
addEventListener('resize', () => { for (const c of Canvas.all) c.resize(); });

export async function loadCanvas(name, opts) {
  const r = await fetch(`${BASE}${name}.json`); if (!r.ok) throw new Error(name + '.json ' + r.status);
  return new Canvas(await r.json(), opts);
}

// --------------------------------------------------------------------------- ScrollRect + SnappyScrollbar
// A vertical, Clamped ScrollRect without inertia whose scrollbar is AutoHideAndExpandViewport: the ScrollRect drives
// the viewport to fill the scroll view, less the bar's width and spacing while the content is taller than the view,
// and hides the bar otherwise (the menu's options panels store that driven viewport as 0 x 0). The content is as
// tall as its layout group's rows (ContentSizeFitter, preferred size). Selecting an element
// (UIFRSelectable.OnSelect -> SnappyScrollbar.SetValueOnElement) moves the bar a step at a time while the element
// is wholly above or below the SnappyScrollbar's _rect: value +- 1/steps, rounded to whole steps of 1/(steps - 1),
// steps = active rows - _maxElementsOnScreen + 1. The wheel moves the content m_ScrollSensitivity units a line
// (the Input System's UI module counts 20 pixels a line and Windows 120 a notch), and dragging moves it with
// the pointer.
export class ScrollView {
  constructor(sv) {
    const sr = sv.script('ScrollRect') || {};
    this.sv = sv; this.vp = sv.$('Viewport'); this.content = this.vp.$('Content');
    this.bar = sv.find('Scrollbar Vertical'); this.handle = this.bar && this.bar.find('Handle');
    const sn = (this.bar && this.bar.script('SnappyScrollbar')) || {};
    this.maxOn = sn._maxElementsOnScreen || 0; this.sens = sr.m_ScrollSensitivity ?? 1; this.gap = sr.m_VerticalScrollbarSpacing ?? 0;
    const name = (sn._rect || '').slice(1); let r = sv; while (r && name && r.name !== name) r = r.parent; this.rect = r || sv;
    const sb = (this.bar && this.bar.script('Scrollbar')) || {}; this.value = sb.m_Value ?? 1;
    this.viewH = 0; this.contentH = 0; this.need = false;
    // wheel and drag
    const el = this.vp.el; el.style.pointerEvents = 'auto';
    el.addEventListener('wheel', (e) => {
      if (!this.need) return; e.preventDefault();
      const notches = e.deltaMode === 1 ? e.deltaY / 3 : e.deltaMode === 2 ? Math.sign(e.deltaY) : e.deltaY / 100;
      this.setOffset(this.offset + notches * 6 * this.sens);
    }, { passive: false });
    let drag = null;
    el.addEventListener('pointerdown', (e) => { this.dragged = false; if (this.need && e.button === 0) drag = { id: e.pointerId, y: e.clientY, o: this.offset, on: false }; });
    el.addEventListener('pointermove', (e) => {
      if (!drag || e.pointerId !== drag.id) return;
      const dy = e.clientY - drag.y;
      if (!drag.on) { if (Math.abs(dy) < 10) return; drag.on = this.dragged = true; el.setPointerCapture(e.pointerId); } // EventSystem drag threshold
      this.setOffset(drag.o - dy / (this.sv.cv.scale || 1));
    });
    for (const ev of ['pointerup', 'pointercancel']) el.addEventListener(ev, (e) => { if (drag && e.pointerId === drag.id) drag = null; });
    // a drag is not a click on the row it started on
    el.addEventListener('click', (e) => { if (this.dragged) { this.dragged = false; e.stopPropagation(); e.preventDefault(); } }, true);
  }
  get range() { return Math.max(0, this.contentH - this.viewH); }
  get offset() { return (1 - this.value) * this.range; }
  /** lays the view out again (call it once the scroll view is shown) */
  refresh() {
    const L = this.content.d.lay || { pad: [0, 0, 0, 0], sp: 0 }, rows = this.content.kids.filter((k) => k.active);
    this.contentH = L.pad[2] + L.pad[3] + rows.reduce((h, k) => h + k.r[7], 0) + L.sp * Math.max(0, rows.length - 1);
    this.content.setSize(this.content.r[6], this.contentH);
    this.viewH = this.sv.el.offsetHeight;
    this.need = this.contentH > this.viewH + 0.01;
    if (this.bar) this.bar.setActive(this.need);
    const v = this.vp.r; v[0] = v[1] = v[4] = v[5] = 0; v[2] = v[3] = 1; v[7] = 0;
    v[6] = this.need && this.bar ? -(this.bar.r[6] + this.gap) : 0; this.vp.place();
    this.setValue(this.need ? this.value : 1);
  }
  setOffset(o) { const R = this.range; this.setValue(R ? 1 - Math.max(0, Math.min(R, o)) / R : 1); }
  setValue(v) {
    this.value = Math.max(0, Math.min(1, v));
    this.content.setPos(this.content.r[4], this.offset);
    if (this.handle) {
      const size = this.contentH ? Math.max(0, Math.min(1, this.viewH / this.contentH)) : 1, lo = this.value * (1 - size);
      const h = this.handle.r; h[0] = 0; h[2] = 1; h[1] = lo; h[3] = lo + size; this.handle.place();
    }
  }
  steps() { return this.content.kids.filter((k) => k.active).length - this.maxOn + 1; }
  snap(v) { const n = this.steps() - 1; if (n <= 0) return; this.setValue(Math.round(n * Math.max(0, Math.min(1, v))) / n); }
  /** SnappyScrollbar.SetValueOnElement */
  select(node) {
    if (!this.need) return;
    for (let guard = 0; guard < 64; guard++) {
      const rc = this.rect.rect(), ec = node.rect(), v0 = this.value; let moved = false;
      if (ec.bottom <= rc.top + 1) { this.snap(this.value + 1 / this.steps()); moved = true; }
      const pivot = () => { const q = node.rect(); return q.top + (1 - node.r[9]) * q.height; };
      if (pivot() >= rc.bottom - 1) { if (moved) return; this.snap(this.value - 1 / this.steps()); moved = true; }
      if (pivot() === rc.top || Math.abs(ec.top - rc.top) < 1e-3 || !moved || this.value === v0) return;
    }
  }
}

// --------------------------------------------------------------------------- tweens (DOTween-like)
const tweens = new Set();
export const Ease = {
  linear: (t) => t, outQuad: (t) => 1 - (1 - t) * (1 - t), inQuad: (t) => t * t, inOutQuad: (t) => (t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2),
  outCubic: (t) => 1 - (1 - t) ** 3, outBack: (t) => { const c1 = 1.70158, c3 = c1 + 1; return 1 + c3 * (t - 1) ** 3 + c1 * (t - 1) ** 2; }, outSine: (t) => Math.sin((t * Math.PI) / 2),
};
export function tween(dur, fn, { ease = Ease.outQuad, delay = 0, done, key } = {}) {
  if (key) for (const t of tweens) if (t.key === key) tweens.delete(t);
  const t = { dur: Math.max(dur, 1e-4), fn, ease, t: -delay, done, key }; tweens.add(t); return t;
}
export function stopTween(key) { for (const t of tweens) if (t.key === key) tweens.delete(t); }
export function updateTweens(dt) {
  clock += dt;
  for (const n of PATTERNS) if (n.cv.visible && n.active && n.g.isConnected) n.scrollPattern();
  for (const n of [...ANIMATED]) n.stepAnim(dt);
  for (const t of [...tweens]) {
    t.t += dt; if (t.t < 0) continue;
    const k = Math.min(1, t.t / t.dur); t.fn(t.ease(k), k);
    if (k >= 1) { tweens.delete(t); t.done && t.done(); }
  }
}
