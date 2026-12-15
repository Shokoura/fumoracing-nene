// Admin cheats. Not part of the original game: a panel that only the site's administrators get, that is the
// launcher's Nene.user.isAdmin (administrators, and Milk users an admin picked for this game) and the usernames listed
// in custom.json "admin.users". custom.json "admin.cheats": false removes it. It opens from the wrench button at the
// left edge of the screen, or with the ` key.
// The cheats apply to solo races (Race reads `cheats` every step) and are off in online races. A race in which one
// was on saves no Time Trials record and unlocks nothing.
import { UI } from './ui.js';

/** read by Race every step: speed of the player and of the rivals (multipliers), infinite items, invincible, star power */
export const cheats = { speed: 1, rivals: 1, infItems: false, god: false, star: false };

// (dev/make_custom.py lists the texts of tx calls with a quoted text in custom.json: keep them literal)
const tx = (s) => UI.text(s);
const itemName = (id) => id.replace(/([a-z])([A-Z0-9])/g, '$1 $2');
const WRENCH = '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M22.7 19.3l-9.1-9.1c.9-2.3.4-5-1.5-6.9-2-2-5-2.4-7.4-1.3L9 6.3 6 9.3 1.7 5.1C.6 7.5 1 10.5 3 12.5c1.9 1.9 4.6 2.4 6.9 1.5l9.1 9.1c.4.4 1 .4 1.4 0l2.3-2.3c.4-.4.4-1 0-1.4z"/></svg>';

export class Admin {
  /**
   * @param {object} api  race(): the solo race being played, else null; online(): whether an online race is on;
   *                      items(): [[id, icon url]]; canFinish(); give(id); finish(); unlockAll(): how many it unlocked
   */
  constructor(api) { this.api = api; this.on = false; this.open = false; this.btn = null; this.panel = null; this.timer = 0; }

  /** shows the button when the player may use the cheats */
  async init() {
    const cfg = UI.admin; if (!cfg.cheats) return;
    // ?admin works on a local test server only
    let ok = /^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname) && new URLSearchParams(location.search).has('admin');
    if (!ok && window.Nene && Nene.inLauncher) {
      try {
        const u = await Nene.ready;
        ok = !!u && (u.isAdmin === true || u.role === 'admin' || cfg.users.includes(String(u.username || '').toLowerCase()));
      } catch { /* not an admin */ }
    }
    if (ok) { this.on = true; this.build(); }
  }

  build() {
    const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; if (tag === 'button') e.type = 'button'; return e; };
    const b = this.btn = el('button', 'admbtn'); b.innerHTML = WRENCH; b.title = tx('Admin cheats'); b.setAttribute('aria-label', b.title);
    b.addEventListener('click', (e) => { e.stopPropagation(); this.toggle(); b.blur(); });
    b.addEventListener('pointerdown', (e) => e.stopPropagation());
    const p = this.panel = el('div', 'adm'); p.hidden = true; p.setAttribute('role', 'dialog'); p.setAttribute('aria-label', tx('Admin cheats'));
    const head = el('div', 'hd'), close = el('button', 'x', '×'); close.setAttribute('aria-label', tx('Close'));
    close.addEventListener('click', () => this.toggle(false));
    head.append(el('b', null, tx('Admin cheats')), close); p.append(head);
    const slider = (key, text, min, max) => {
      const row = el('label', 'sl'), r = el('input'), o = el('output');
      r.type = 'range'; r.min = min; r.max = max; r.step = 0.25; r.value = cheats[key];
      const show = () => { o.textContent = `${+(+r.value).toFixed(2)}×`; };
      r.addEventListener('input', () => { cheats[key] = +r.value; show(); });
      r.addEventListener('pointerup', () => r.blur());     // (keyboard users keep it to adjust it with the arrows)
      show(); row.append(el('span', null, text), r, o); return row;
    };
    const check = (key, text) => {
      const row = el('label', 'ck'), c = el('input'); c.type = 'checkbox'; c.checked = cheats[key];
      c.addEventListener('change', () => { cheats[key] = c.checked; c.blur(); });
      row.append(c, el('span', null, text)); return row;
    };
    p.append(slider('speed', tx('Speed'), 0.5, 3), slider('rivals', tx("Rivals' speed"), 0, 2),
      check('infItems', tx('Infinite items')), check('god', tx('Invincible')), check('star', tx('Star power')), el('div', 'sub', tx('Get an item')));
    const grid = this.grid = el('div', 'items');
    for (const [id, icon] of this.api.items()) {
      const ib = el('button'); ib.title = tx(itemName(id)); ib.setAttribute('aria-label', ib.title);
      if (icon) ib.style.backgroundImage = `url("${icon}")`;
      ib.addEventListener('click', () => { this.api.give(id); ib.blur(); });
      grid.append(ib);
    }
    const acts = el('div', 'acts'), fin = this.finBtn = el('button', null, tx('Finish the race in 1st place')), un = el('button', null, tx('Unlock all characters'));
    fin.addEventListener('click', () => { this.api.finish(); fin.blur(); this.refresh(); });
    un.addEventListener('click', () => { un.textContent = this.api.unlockAll() ? tx('Characters unlocked') : tx('All characters are unlocked'); un.disabled = true; });
    acts.append(fin, un);
    p.append(grid, acts, this.note = el('p', 'note'));
    // keep the panel's input away from the game (right click is Cancel there, and it reads the keys on the window)
    for (const ev of ['pointerdown', 'click', 'contextmenu', 'wheel']) p.addEventListener(ev, (e) => e.stopPropagation());
    p.addEventListener('keydown', (e) => {
      if (e.code === 'Escape') { e.preventDefault(); e.stopPropagation(); this.toggle(false); }
      else if (e.target.type === 'range' && /^(Arrow|Page|Home|End)/.test(e.code)) e.stopPropagation();
    });
    addEventListener('keydown', (e) => { if (e.code === 'Backquote' && !e.repeat) { e.preventDefault(); this.toggle(); } });
    document.body.append(b, p);
  }

  toggle(on = !this.open) {
    if (!this.panel) return;
    this.open = on; this.panel.hidden = !on; this.btn.classList.toggle('on', on);
    clearInterval(this.timer);
    if (on) { this.refresh(); this.timer = setInterval(() => this.refresh(), 400); }
    else if (this.panel.contains(document.activeElement)) document.activeElement.blur();
  }

  /** enables what applies now: items and finishing need a solo race */
  refresh() {
    const race = this.api.race();
    for (const b of this.grid.children) b.disabled = !race;
    this.finBtn.disabled = !race || !this.api.canFinish();
    const t = this.api.online() ? tx('Cheats are off in online races.')
      : race && race.cheated ? tx('This race saves no record and unlocks nothing.')
        : tx('For solo races. A race with a cheat on saves no record and unlocks nothing.');
    if (this.note.textContent !== t) this.note.textContent = t;
  }
}
