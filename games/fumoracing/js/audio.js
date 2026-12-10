// Web Audio: looping music with loop points, one-shot effects, and a synthesised engine hum.
const BASE = 'assets/audio/';

export class Audio {
  constructor() {
    this.ctx = null; this.buffers = new Map(); this.loading = new Map();
    this.musicVol = 0.7; this.sfxVol = 0.8; this.music = null; this.engine = null; this.enabled = true;
  }
  /** Must be called from a user gesture (tap / key). */
  unlock() {
    if (!this.ctx) {
      const AC = window.AudioContext || window.webkitAudioContext; if (!AC) { this.enabled = false; return; }
      this.ctx = new AC();
      this.master = this.ctx.createGain(); this.master.connect(this.ctx.destination);
      this.musicGain = this.ctx.createGain(); this.musicGain.gain.value = this.musicVol; this.musicGain.connect(this.master);
      this.sfxGain = this.ctx.createGain(); this.sfxGain.gain.value = this.sfxVol; this.sfxGain.connect(this.master);
    }
    if (this.ctx.state !== 'running') this.ctx.resume?.();
  }
  setVolumes(music, sfx) {
    this.musicVol = music; this.sfxVol = sfx;
    if (this.ctx) { this.musicGain.gain.value = music; this.sfxGain.gain.value = sfx; }
  }
  suspend(on) { if (!this.ctx) return; on ? this.ctx.suspend() : this.ctx.resume(); }

  async load(name) {
    if (!this.ctx) return null;
    if (this.buffers.has(name)) return this.buffers.get(name);
    if (this.loading.has(name)) return this.loading.get(name);
    const p = (async () => {
      try {
        const res = await fetch(`${BASE}${name}.m4a`); const ab = await res.arrayBuffer();
        const buf = await new Promise((ok, no) => this.ctx.decodeAudioData(ab, ok, no));
        this.buffers.set(name, buf); return buf;
      } catch (e) { console.warn('audio load failed', name, e); return null; }
    })();
    this.loading.set(name, p);
    return p;
  }
  preload(names) { return Promise.all(names.map((n) => this.load(n))); }

  sfx(name, { vol = 1, rate = 1, delay = 0 } = {}) {
    if (!this.ctx || !this.enabled) return null;
    const b = this.buffers.get(name); if (!b) { this.load(name); return null; }
    const s = this.ctx.createBufferSource(); s.buffer = b; s.playbackRate.value = rate;
    const g = this.ctx.createGain(); g.gain.value = vol; s.connect(g); g.connect(this.sfxGain);
    s.start(this.ctx.currentTime + delay); return s;
  }

  async playMusic(name, loopStart, loopEnd, { fade = 0.6, startAt = 0 } = {}) {
    if (!this.ctx) return;
    this.stopMusic(0.4);
    const token = (this._tok = (this._tok || 0) + 1);
    const buf = await this.load(name); if (!buf || token !== this._tok) return;
    const s = this.ctx.createBufferSource(); s.buffer = buf;
    if (loopEnd > loopStart) { s.loop = true; s.loopStart = loopStart; s.loopEnd = Math.min(loopEnd, buf.duration); } else s.loop = true;
    const g = this.ctx.createGain(); g.gain.setValueAtTime(0, this.ctx.currentTime); g.gain.linearRampToValueAtTime(1, this.ctx.currentTime + fade);
    s.connect(g); g.connect(this.musicGain); s.start(0, startAt);
    this.music = { s, g, name };
  }
  stopMusic(fade = 0.5) {
    this._tok = (this._tok || 0) + 1;
    const m = this.music; if (!m || !this.ctx) return; this.music = null;
    const t = this.ctx.currentTime; m.g.gain.cancelScheduledValues(t); m.g.gain.setValueAtTime(m.g.gain.value, t); m.g.gain.linearRampToValueAtTime(0, t + fade);
    try { m.s.stop(t + fade + 0.05); } catch { /* already stopped */ }
  }

  // ---- engine: two detuned oscillators through a low-pass filter ----
  startEngine() {
    if (!this.ctx || this.engine) return;
    const c = this.ctx;
    const o1 = c.createOscillator(), o2 = c.createOscillator(); o1.type = 'sawtooth'; o2.type = 'square';
    const f = c.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = 500; f.Q.value = 2;
    const g = c.createGain(); g.gain.value = 0;
    o1.connect(f); o2.connect(f); f.connect(g); g.connect(this.sfxGain); o1.start(); o2.start();
    this.engine = { o1, o2, f, g };
  }
  updateEngine(speed01, accel, drifting, onGrass) {
    const e = this.engine; if (!e) return; const t = this.ctx.currentTime;
    const base = 52 + speed01 * 120 + (accel > 0.1 ? 14 : 0);
    e.o1.frequency.setTargetAtTime(base, t, 0.06); e.o2.frequency.setTargetAtTime(base * 0.5 * (1.003), t, 0.06);
    e.f.frequency.setTargetAtTime(380 + speed01 * 900 + (onGrass ? -150 : 0), t, 0.08);
    e.g.gain.setTargetAtTime(0.045 + speed01 * 0.05 + (drifting ? 0.015 : 0), t, 0.08);
  }
  stopEngine() {
    const e = this.engine; if (!e) return; this.engine = null;
    const t = this.ctx.currentTime; e.g.gain.setTargetAtTime(0, t, 0.05); setTimeout(() => { try { e.o1.stop(); e.o2.stop(); } catch { /* */ } }, 300);
  }
}
