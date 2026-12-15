// Online menus (not in the original 0.2.1, whose Online button is greyed out): the dialogs of quick match and rooms by
// code, the banner over the online lobby (the selection screen) and short notices. Plain DOM over the game's canvases.
import { UI } from './ui.js';

// (dev/make_custom.py lists the texts of tx calls with a quoted text in custom.json: keep them literal)
const tx = (s) => UI.text(s);
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; if (tag === 'button') e.type = 'button'; return e; };
const stop = (e) => e.stopPropagation();
export const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';   // the relay's room code alphabet (4 characters)

export class NetUI {
  constructor() {
    // lobby banner: the room (with a Copy code button) and what happens next
    const bar = this.bar = el('div', 'netbar'); bar.hidden = true; bar.setAttribute('role', 'status');
    const row = el('div', 'row');
    this.barTitle = el('span', 'title'); this.barText = el('span', 'status'); this.copyBtn = el('button', 'copy', tx('Copy code'));
    this.copyBtn.addEventListener('click', (e) => { e.stopPropagation(); this.copy(); });
    for (const ev of ['pointerdown', 'pointerup', 'contextmenu']) bar.addEventListener(ev, stop);
    row.append(this.barTitle, this.copyBtn); bar.append(row, this.barText);
    this.note = el('div', 'netnote'); this.note.hidden = true; this.note.setAttribute('role', 'status');
    document.body.append(bar, this.note);
    this.code = ''; this.barKey = ''; this.fitKey = ''; this.noteT = 0; this.dlg = null;
  }

  /** the banner: a title line, with the Copy code button when there is a room code to copy, and a status line.
   *  Returns whether it changed. */
  setBar(title, status = '', code = '') {
    const key = title + '|' + status + '|' + code; if (key === this.barKey) return false; this.barKey = key;
    this.barTitle.textContent = title; this.barTitle.hidden = !title; this.barText.textContent = status; this.barText.hidden = !status;
    this.code = code; this.copyBtn.hidden = !code; this.bar.hidden = !title && !status; this.fitKey = '';
    return true;
  }
  hideBar() { this.setBar(''); }
  /**
   * Puts the banner in a free part of the screen: spot = { x, left, right, top, bottom } (CSS pixels: its centre line,
   * and the space it may take), else (null) in its place in game.css. Its text gets smaller until it fits.
   */
  place(spot) {
    if (this.bar.hidden) return;
    const key = spot ? [spot.x, spot.left, spot.right, spot.top, spot.bottom].map(Math.round).join(',') + '|' + innerWidth + 'x' + innerHeight : '-';
    if (key === this.fitKey) return; this.fitKey = key;
    const st = this.bar.style;
    st.fontSize = ''; st.maxWidth = ''; st.top = ''; st.left = ''; st.bottom = '';
    if (!spot) return;
    const w = Math.max(120, 2 * Math.min(spot.x - spot.left, spot.right - spot.x)), room = Math.max(24, spot.bottom - spot.top);
    st.left = spot.x + 'px'; st.top = spot.top + 'px'; st.bottom = 'auto'; st.maxWidth = w + 'px';
    let f = parseFloat(getComputedStyle(this.bar).fontSize) || 13, h = this.bar.offsetHeight;
    while (h > room && f > 9) { f -= 0.5; st.fontSize = f + 'px'; h = this.bar.offsetHeight; }
    st.top = spot.top + Math.max(0, (room - h) / 2) + 'px';
  }
  async copy() {
    const b = this.copyBtn, done = (ok) => { b.textContent = ok ? tx('Copied!') : this.code; setTimeout(() => { b.textContent = tx('Copy code'); }, 1600); };
    try { await navigator.clipboard.writeText(this.code); done(true); } catch { done(false); }
  }

  /** a notice at the top of the screen for a few seconds */
  notice(text, secs = 4) { this.note.textContent = text; this.note.hidden = false; this.noteT = secs; }
  update(dt) { if (this.noteT > 0 && (this.noteT -= dt) <= 0) this.note.hidden = true; }

  /**
   * A dialog over the game: { title, text, input: { value, placeholder } | null, busy (a spinner), buttons: [{ label, act, primary, cancel }] }.
   * Enter presses the primary button, Escape the cancel one. Returns { el, input, set(opts), close() }.
   */
  dialog(opts) {
    this.close();
    const dim = el('div', 'netdim'), box = el('div', 'netdlg'); box.setAttribute('role', 'dialog'); box.setAttribute('aria-modal', 'true');
    for (const ev of ['pointerdown', 'pointerup', 'click', 'contextmenu', 'wheel']) dim.addEventListener(ev, stop);
    dim.append(box); document.body.append(dim);
    const d = { el: dim, box, input: null, opts: null };
    const key = (e) => {
      if (e.key !== 'Enter' && e.key !== 'Escape') return;
      const b = (d.opts.buttons || []).find((x) => (e.key === 'Enter' ? x.primary : x.cancel));
      e.stopPropagation(); e.preventDefault();
      if (b && !e.repeat) b.act(d);
    };
    addEventListener('keydown', key, true);
    d.set = (o) => {
      d.opts = o; box.textContent = '';
      if (o.title) box.append(el('div', 't', o.title));
      if (o.busy) box.append(el('div', 'spin'));
      if (o.text) box.append(el('div', 'm', o.text));
      if (o.error) box.append(el('div', 'm err', o.error));
      d.input = null;
      if (o.input) {
        const i = d.input = el('input', 'code'); i.value = o.input.value || ''; i.placeholder = o.input.placeholder || '';
        i.maxLength = 4; i.autocomplete = 'off'; i.spellcheck = false; i.setAttribute('autocapitalize', 'characters'); i.setAttribute('aria-label', o.input.label || '');
        i.addEventListener('input', () => { const v = [...i.value.toUpperCase()].filter((c) => CODE_CHARS.includes(c)).join('').slice(0, 4); if (v !== i.value) i.value = v; });
        box.append(i);
        setTimeout(() => { if (d.input === i) i.focus(); }, 30);
      }
      const row = el('div', 'row');
      for (const b of o.buttons || []) {
        const x = el('button', b.primary ? 'p' : '', b.label); x.addEventListener('click', (e) => { e.stopPropagation(); b.act(d); }); row.append(x);
      }
      if (row.children.length) box.append(row);
      if (!o.input) setTimeout(() => { const f = row.querySelector('button.p') || row.querySelector('button'); if (f && d === this.dlg) f.focus({ preventScroll: true }); }, 30);
    };
    d.close = () => { if (this.dlg !== d) return; this.dlg = null; removeEventListener('keydown', key, true); dim.remove(); };
    this.dlg = d; d.set(opts);
    return d;
  }
  close() { if (this.dlg) this.dlg.close(); }
  get open() { return !!this.dlg; }
}
