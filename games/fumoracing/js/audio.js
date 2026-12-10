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

  // ---- engine: the game's own idle / accelerate loops, cross-faded and pitch-shifted by speed (like the Unity AudioSources) ----
  async startEngine() {
    if (!this.ctx || this.engine) return;
    this.engine = { pending: true };
    const [idle, accel, dirt, skid] = await Promise.all([this.load('engine_idle'), this.load('engine_accel'), this.load('sfx_dirt'), this.load('sfx_skid')]);
    if (!this.engine || !this.engine.pending) return;
    const c = this.ctx, mk = (buf, vol) => { if (!buf) return null; const s = c.createBufferSource(); s.buffer = buf; s.loop = true; const g = c.createGain(); g.gain.value = 0; s.connect(g); g.connect(this.sfxGain); s.start(0, Math.random() * buf.duration * 0.5); return { s, g, vol }; };
    this.engine = { idle: mk(idle, 0.5), accel: mk(accel, 0.55), dirt: mk(dirt, 0.6), skid: mk(skid, 0.5) };
  }
  updateEngine(speed01, accel, drifting, onGrass) {
    const e = this.engine; if (!e || e.pending) return; const t = this.ctx.currentTime;
    const sp = Math.min(1.3, speed01), load = accel > 0.1 ? 1 : 0.55;
    const set = (n, v, rate) => { if (!n) return; n.g.gain.setTargetAtTime(v * n.vol, t, 0.07); if (rate) n.s.playbackRate.setTargetAtTime(rate, t, 0.08); };
    const mix = Math.min(1, sp * 2.6);
    set(e.idle, (1 - mix) * 1.0, 0.9 + sp * 0.5);
    set(e.accel, mix * load, 0.62 + sp * 0.95);
    set(e.dirt, onGrass ? Math.min(1, sp * 1.6) : 0, 0.8 + sp * 0.5);
    set(e.skid, drifting ? 0.8 : 0, 1);
  }
  stopEngine() {
    const e = this.engine; if (!e) return; this.engine = null; if (!this.ctx) return;
    const t = this.ctx.currentTime;
    for (const k of ['idle', 'accel', 'dirt', 'skid']) { const n = e[k]; if (!n) continue; n.g.gain.setTargetAtTime(0, t, 0.05); setTimeout(() => { try { n.s.stop(); } catch { /* */ } }, 400); }
  }
}
