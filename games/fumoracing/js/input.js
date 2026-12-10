// Keyboard, gamepad and touch input -> { steer -1..1 (right +), accel, brake, drift, item }
const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);

export class Input {
  constructor(root) {
    this.root = root;
    this.keys = new Set();
    this.touch = { left: false, right: false, gas: false, brake: false, drift: false, item: false, nitro: false, stick: 0 };
    this.itemPressed = false; this._itemPrev = false;
    this.pauseRequested = false;
    this.settings = { auto: true, style: 'buttons', tilt: false };
    this.tiltVal = 0; this.tiltOn = false;
    this.isTouch = matchMedia('(pointer:coarse)').matches || 'ontouchstart' in window;
    this.onAnyKey = null; this.onNav = null;
    this._bind();
  }
  _bind() {
    addEventListener('keydown', (e) => {
      if (e.repeat) { if (this._isGameKey(e.code)) e.preventDefault(); return; }
      this.keys.add(e.code);
      if (this._isGameKey(e.code)) e.preventDefault();
      if (e.code === 'Escape' || e.code === 'KeyP') this.pauseRequested = true;
      if (e.code === 'KeyE' || e.code === 'ShiftRight' || e.code === 'KeyC') this.itemPressed = true;
      this.onNav?.(e);
    });
    addEventListener('keyup', (e) => { this.keys.delete(e.code); });
    addEventListener('blur', () => { this.keys.clear(); this._resetTouch(); });
    this._bindTouch();
    addEventListener('deviceorientation', (e) => {
      if (!this.tiltOn || e.gamma == null) return;
      const land = (screen.orientation?.angle ?? window.orientation ?? 0);
      let v = e.gamma; // portrait: left/right tilt
      if (land === 90 || land === -270) v = -e.beta; else if (land === 270 || land === -90) v = e.beta;
      this.tiltVal = clamp(v / 28, -1, 1);
    });
  }
  _isGameKey(c) { return ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space', 'KeyW', 'KeyA', 'KeyS', 'KeyD'].includes(c); }
  _resetTouch() { for (const k of Object.keys(this.touch)) this.touch[k] = k === 'stick' ? 0 : false; }

  async enableTilt() {
    try {
      const D = window.DeviceOrientationEvent;
      if (D && typeof D.requestPermission === 'function') { const r = await D.requestPermission(); if (r !== 'granted') return false; }
      this.tiltOn = true; return true;
    } catch { return false; }
  }

  /** wires up the on-screen controls (elements with data-t="left|right|gas|brake|drift|nitro|item") */
  _bindTouch() {
    const area = document.getElementById('touch'); if (!area) return;
    const hold = (el, key) => {
      const down = (e) => { e.preventDefault(); this.touch[key] = true; el.classList.add('on'); if (key === 'item') this.itemPressed = true; try { el.setPointerCapture(e.pointerId); } catch { /* */ } };
      const up = (e) => { e.preventDefault(); this.touch[key] = false; el.classList.remove('on'); };
      el.addEventListener('pointerdown', down); el.addEventListener('pointerup', up); el.addEventListener('pointercancel', up); el.addEventListener('lostpointercapture', up);
      el.addEventListener('contextmenu', (e) => e.preventDefault());
    };
    area.querySelectorAll('[data-t]').forEach((el) => hold(el, el.dataset.t));
    // analogue steering zone (left half of the screen)
    const zone = document.getElementById('stickzone'), knob = document.getElementById('stickknob'), base = document.getElementById('stickbase');
    if (zone) {
      let id = null, ox = 0;
      const R = 70;
      const move = (e) => { if (e.pointerId !== id) return; const dx = clamp(e.clientX - ox, -R, R); this.touch.stick = dx / R; knob.style.transform = `translate(${dx}px,0)`; };
      zone.addEventListener('pointerdown', (e) => { if (id !== null) return; id = e.pointerId; ox = e.clientX; zone.setPointerCapture(id); base.style.left = `${e.clientX - zone.getBoundingClientRect().left}px`; base.style.top = `${e.clientY - zone.getBoundingClientRect().top}px`; base.classList.add('on'); knob.style.transform = 'translate(0,0)'; e.preventDefault(); });
      zone.addEventListener('pointermove', move);
      const end = (e) => { if (e.pointerId !== id) return; id = null; this.touch.stick = 0; base.classList.remove('on'); };
      zone.addEventListener('pointerup', end); zone.addEventListener('pointercancel', end);
    }
  }

  gamepad() {
    const pads = navigator.getGamepads ? navigator.getGamepads() : []; const p = [...pads].find((x) => x && x.connected);
    if (!p) return null;
    const dz = (v) => (Math.abs(v) < 0.14 ? 0 : v);
    const b = (i) => (p.buttons[i] ? p.buttons[i].value : 0);
    const out = { steer: dz(p.axes[0] || 0), accel: Math.max(b(7), b(0)), brake: Math.max(b(6), b(1)), drift: b(5) > 0.4 || b(4) > 0.4 || b(2) > 0.5, item: b(3) > 0.5 || b(2) > 0.5 && false };
    if (b(14)) out.steer = -1; if (b(15)) out.steer = 1;
    if (b(9) && !this._startPrev) this.pauseRequested = true; this._startPrev = !!b(9);
    if (out.item && !this._gpItem) this.itemPressed = true; this._gpItem = out.item;
    return out;
  }

  /** current driving command; call once per frame */
  read() {
    const k = this.keys; const t = this.touch;
    let steer = 0, accel = 0, brake = 0, drift = false, nitro = k.has('KeyX') || k.has('KeyN') || k.has('ControlLeft');
    if (k.has('ArrowLeft') || k.has('KeyA')) steer -= 1;
    if (k.has('ArrowRight') || k.has('KeyD')) steer += 1;
    if (k.has('ArrowUp') || k.has('KeyW')) accel = 1;
    if (k.has('ArrowDown') || k.has('KeyS')) brake = 1;
    if (k.has('Space') || k.has('ShiftLeft') || k.has('KeyZ')) drift = true;
    // touch
    if (this.isTouch) {
      if (this.settings.style === 'stick') steer += t.stick;
      else { if (t.left) steer -= 1; if (t.right) steer += 1; }
      if (this.tiltOn && this.settings.tilt) steer += this.tiltVal * 1.2;
      if (t.gas) accel = 1; if (t.brake) brake = 1; if (t.drift) drift = true; if (t.nitro) nitro = true;
      if (this.settings.auto && !t.brake) accel = Math.max(accel, 1);
    }
    const gp = this.gamepad();
    if (gp) { if (Math.abs(gp.steer) > Math.abs(steer)) steer = gp.steer; accel = Math.max(accel, gp.accel); brake = Math.max(brake, gp.brake); drift = drift || gp.drift; }
    steer = clamp(steer, -1, 1);
    const item = this.itemPressed; this.itemPressed = false;
    const pause = this.pauseRequested; this.pauseRequested = false;
    return { steer, accel, brake, drift, nitro, item, pause };
  }
}
