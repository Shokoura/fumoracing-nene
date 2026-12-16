// Input with the original game's bindings (Unity Input System, "Normal" and "Driving" maps):
//   arrows: navigate / steer        Z: accept / accelerate      X: cancel / brake
//   C: jump (hold to drift)         Space: use item             Left Ctrl: look behind
//   V: change camera                Esc: pause
// Gamepads use the usual layout. On touch screens the race shows on-screen controls (#touch, wired in main.js): a steering
// pad, Drift, Item, Brake and Pause, and the kart accelerates by itself until a key or a gamepad is used; menus are tapped
// directly (see nav.js). Those are the only additions to the original controls.
const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);

const KEYS = {
  up: ['ArrowUp'], down: ['ArrowDown'], left: ['ArrowLeft'], right: ['ArrowRight'],
  ok: ['KeyZ', 'Enter', 'NumpadEnter'], cancel: ['KeyX', 'Backspace', 'Escape'], use: ['Space'],
  accel: ['KeyZ'], brake: ['KeyX'], jump: ['KeyC'], item: ['Space'], behind: ['ControlLeft'], view: ['KeyV'], pause: ['Escape'],
};
const GAME_KEYS = new Set(['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space', 'KeyZ', 'KeyX', 'KeyC', 'KeyV', 'ControlLeft', 'Backspace']);
// standard gamepad: 0 A, 1 B, 2 X, 3 Y, 4 LB, 5 RB, 6 LT, 7 RT, 8 Back, 9 Start, 12-15 d-pad
const PAD = {
  up: [12], down: [13], left: [14], right: [15], ok: [0], cancel: [1], use: [2],
  accel: [0, 7], brake: [1, 6], jump: [4, 5], item: [2, 3], behind: [], view: [8], pause: [9],
};
const NAV = ['up', 'down', 'left', 'right'];

// a mouse hover counts only after the mouse really moved: browsers also send pointerenter when a page
// changes under a resting pointer, which would move the selection on its own
let lastMove = -1e9;
addEventListener('pointermove', (e) => { if (e.pointerType === 'mouse' && (e.movementX || e.movementY)) lastMove = performance.now(); }, { capture: true, passive: true });
export const mouseHover = (e) => e.pointerType === 'mouse' && performance.now() - lastMove < 250;
const typing = (e) => { const t = e.target; return !!t && (t.tagName === 'INPUT' && t.type !== 'range' && t.type !== 'checkbox' || t.tagName === 'TEXTAREA' || t.isContentEditable); };

export class Input {
  constructor() {
    this.keys = new Set();
    this.tapped = new Set(); // keys pressed since the last frame (a tap shorter than a frame still counts)
    this.held = Object.create(null); this.prev = Object.create(null); this.hits = Object.create(null);
    this.virt = Object.create(null); this.virtHold = Object.create(null);
    this.repeat = { a: null, t: 0 };
    this.isTouch = matchMedia('(pointer:coarse)').matches || 'ontouchstart' in window;
    this.stick = 0; // touch steering (-1..1)
    this.touchDrive = this.isTouch; // driving with the on-screen controls: the kart accelerates unless braking
    addEventListener('keydown', (e) => {
      if (typing(e)) return;   // (the room code field of the online menu)
      this.touchDrive = false;
      if (GAME_KEYS.has(e.code)) e.preventDefault();
      if (e.repeat) return;
      this.keys.add(e.code); this.tapped.add(e.code);
    });
    addEventListener('keyup', (e) => { this.keys.delete(e.code); });
    addEventListener('blur', () => { this.keys.clear(); this.tapped.clear(); for (const k in this.virtHold) this.virtHold[k] = false; this.stick = 0; });
    // right click is Cancel, like in the original; a long press on a touch screen is not
    let lastPointer = 'mouse';
    addEventListener('pointerdown', (e) => {
      lastPointer = e.pointerType;
      if (e.pointerType === 'touch') this.touchDrive = true; else if (e.pointerType === 'mouse') this.touchDrive = false;
    }, { capture: true, passive: true });
    addEventListener('contextmenu', (e) => { e.preventDefault(); if ((e.pointerType || lastPointer) === 'mouse') this.press('cancel'); });
  }

  /** one-shot press of an action (tap on a prompt, mouse click...) */
  press(a) { this.virt[a] = true; }
  /** touch buttons hold an action down */
  hold(a, on) { this.virtHold[a] = !!on; }

  _pad() {
    const pads = navigator.getGamepads ? navigator.getGamepads() : [];
    for (const p of pads) if (p && p.connected && p.mapping === 'standard') return p;
    for (const p of pads) if (p && p.connected) return p;
    return null;
  }

  /** call once per frame before reading */
  update(dt) {
    const p = this._pad();
    const ax = p ? (p.axes[0] || 0) : 0, ay = p ? (p.axes[1] || 0) : 0;
    this.padSteer = Math.abs(ax) > 0.15 ? ax : 0;
    if (p && this.touchDrive && (this.padSteer || p.buttons.some((b) => b && b.value > 0.5))) this.touchDrive = false;
    for (const a of Object.keys(KEYS)) {
      let on = KEYS[a].some((k) => this.keys.has(k) || this.tapped.has(k)) || !!this.virtHold[a];
      if (p) {
        on = on || PAD[a].some((i) => p.buttons[i] && p.buttons[i].value > 0.5);
        if (a === 'left' && ax < -0.5) on = true; if (a === 'right' && ax > 0.5) on = true;
        if (a === 'up' && ay < -0.5) on = true; if (a === 'down' && ay > 0.5) on = true;
      }
      this.prev[a] = this.held[a]; this.held[a] = on;
      this.hits[a] = (on && !this.prev[a]) || !!this.virt[a];
      this.virt[a] = false;
    }
    this.tapped.clear();
    // menu navigation repeats while held (InputSystemUIInputModule: 0.5 s delay, 0.1 s rate)
    const r = this.repeat; const nav = NAV.find((a) => this.held[a]);
    if (!nav) r.a = null;
    else if (r.a !== nav) { r.a = nav; r.t = 0.5; }
    else { r.t -= dt; if (r.t <= 0) { r.t += 0.1; this.hits[nav] = true; } }
  }
  down(a) { return !!this.held[a]; }
  hit(a) { return !!this.hits[a]; }
  /** swallow this frame's presses (after a screen change, so one key press does not act twice) */
  consume() { for (const a in this.hits) this.hits[a] = false; }

  /** driving command for this frame */
  drive() {
    let steer = 0;
    if (this.held.left) steer -= 1; if (this.held.right) steer += 1;
    if (Math.abs(this.padSteer) > Math.abs(steer)) steer = this.padSteer;
    if (this.stick) steer = this.stick;
    const pad = this._pad();
    const trig = (i) => (pad && pad.buttons[i] ? pad.buttons[i].value : 0);
    return {
      steer: clamp(steer, -1, 1),
      accel: this.held.accel || (this.touchDrive && !this.held.brake) ? 1 : trig(7),
      brake: this.held.brake ? 1 : trig(6),
      drift: !!this.held.jump, jump: this.hits.jump,
      item: this.hits.item, behind: !!this.held.behind, view: this.hits.view, pause: this.hits.pause,
    };
  }
}
