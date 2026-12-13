// Web Audio with the original's mixer groups (Master, SFX, Ambient, Music, UI, Engine, Item, Explosion: the
// Options > Audio sliders), looping music with the MusicData loop points, the synced selection-screen layers
// (MusicLayerChanger) and the engine loops.
const BASE = 'assets/audio/';
export const GROUPS = ['master', 'sfx', 'ambient', 'music', 'ui', 'engine', 'item', 'explosion'];

export class Audio {
  constructor() {
    this.ctx = null; this.buffers = new Map(); this.loading = new Map();
    this.vol = Object.fromEntries(GROUPS.map((g) => [g, 1]));
    this.g = {}; this.music = null; this.engine = null; this.enabled = true;
  }
  /** Must be called from a user gesture (tap / key). */
  unlock() {
    if (!this.ctx) {
      const AC = window.AudioContext || window.webkitAudioContext; if (!AC) { this.enabled = false; return; }
      this.ctx = new AC();
      this.g.master = this.ctx.createGain(); this.g.master.connect(this.ctx.destination);
      for (const k of GROUPS) if (k !== 'master') { this.g[k] = this.ctx.createGain(); this.g[k].connect(this.g.master); }
      for (const k of GROUPS) this.g[k].gain.value = this.vol[k];
    }
    if (this.ctx.state !== 'running') this.ctx.resume?.();
  }
  get ready() { return !!this.ctx; }
  volume(k) { return this.vol[k] ?? 1; }
  setVolume(k, v) { this.vol[k] = v; if (this.g[k]) this.g[k].gain.value = v; }
  suspend(on) { if (!this.ctx) return; on ? this.ctx.suspend() : this.ctx.resume(); }

  async load(name) {
    if (!this.ctx) return null;
    if (this.buffers.has(name)) return this.buffers.get(name);
    if (this.loading.has(name)) return this.loading.get(name);
    const p = (async () => {
      try {
        const res = await fetch(`${BASE}${name}.m4a`); if (!res.ok) throw new Error(res.status);
        const ab = await res.arrayBuffer();
        const buf = await new Promise((ok, no) => this.ctx.decodeAudioData(ab, ok, no));
        this.buffers.set(name, buf); return buf;
      } catch (e) { console.warn('audio load failed', name, e); return null; }
    })();
    this.loading.set(name, p);
    return p;
  }
  preload(names) { return Promise.all(names.map((n) => this.load(n))); }

  sfx(name, { vol = 1, rate = 1, delay = 0, group = 'sfx' } = {}) {
    if (!this.ctx || !this.enabled || !name) return null;
    const b = this.buffers.get(name); if (!b) { this.load(name); return null; } // not loaded yet: loads for next time
    const s = this.ctx.createBufferSource(); s.buffer = b; s.playbackRate.value = rate;
    const g = this.ctx.createGain(); g.gain.value = vol; s.connect(g); g.connect(this.g[group] || this.g.sfx);
    s.start(this.ctx.currentTime + delay); return s;
  }

  /**
   * Plays music. `names` is one file or several synced layers (all start together, only `layer` is heard).
   * loopStart / loopEnd in seconds (loopEnd <= loopStart: loop the whole file; loop false: play once).
   */
  async playMusic(names, loopStart, loopEnd, { fade = 0.5, startAt = 0, layer = 0, loop = true, onEnd } = {}) {
    if (!this.ctx) return;
    const list = Array.isArray(names) ? names : [names];
    const key = list.join('+');
    if (this.music && this.music.key === key && !this.music.stopping) { this.setLayer(layer); return; }
    this.stopMusic(0.4);
    const token = (this._tok = (this._tok || 0) + 1);
    const bufs = await Promise.all(list.map((n) => this.load(n))); if (token !== this._tok || bufs.some((b) => !b)) return;
    const c = this.ctx, at = c.currentTime + 0.05, out = c.createGain(); out.connect(this.g.music);
    out.gain.setValueAtTime(0, c.currentTime); out.gain.linearRampToValueAtTime(1, c.currentTime + Math.max(0.01, fade));
    const srcs = bufs.map((buf, i) => {
      const s = c.createBufferSource(); s.buffer = buf;
      if (loop) { s.loop = true; if (loopEnd > loopStart) { s.loopStart = loopStart; s.loopEnd = Math.min(loopEnd, buf.duration); } }
      const g = c.createGain(); g.gain.value = i === layer ? 1 : 0; s.connect(g); g.connect(out); s.start(at, startAt);
      return { s, g };
    });
    if (!loop && onEnd) srcs[0].s.onended = () => { if (this.music && this.music.srcs === srcs) { this.music = null; onEnd(); } };
    this.music = { key, srcs, out, layer, startT: at - startAt };
  }
  /** MusicLayerChanger: fades to another synced layer */
  setLayer(i, fade = 0.5) {
    const m = this.music; if (!m || m.layer === i || !m.srcs[i]) return; m.layer = i;
    const t = this.ctx.currentTime;
    m.srcs.forEach((x, j) => { x.g.gain.cancelScheduledValues(t); x.g.gain.setValueAtTime(x.g.gain.value, t); x.g.gain.linearRampToValueAtTime(j === i ? 1 : 0, t + fade); });
  }
  stopMusic(fade = 0.5) {
    this._tok = (this._tok || 0) + 1;
    const m = this.music; if (!m || !this.ctx) return; this.music = null; m.stopping = true;
    const t = this.ctx.currentTime; m.out.gain.cancelScheduledValues(t); m.out.gain.setValueAtTime(m.out.gain.value, t); m.out.gain.linearRampToValueAtTime(0, t + fade);
    for (const x of m.srcs) { x.s.onended = null; try { x.s.stop(t + fade + 0.05); } catch { /* already stopped */ } }
  }

  // ---- engine: the vehicle's idle / accelerate loops, cross-faded and pitch-shifted by speed (like the Unity AudioSources) ----
  async startEngine(kind = 'kart') {
    if (!this.ctx || this.engine) return;
    this.engine = { pending: true };
    const set = { kart: ['engine_idle', 'engine_accel'], bike: ['engine_bike_idle', 'engine_bike_accel'], skate: ['engine_skate', 'engine_skate'], cart: ['engine_cart', 'engine_cart'] }[kind] || ['engine_idle', 'engine_accel'];
    const [idle, accel, dirt, skid] = await Promise.all([this.load(set[0]), this.load(set[1]), this.load('sfx_dirt'), this.load('sfx_skid')]);
    if (!this.engine || !this.engine.pending) return;
    const c = this.ctx, mk = (buf, vol, g = 'engine') => { if (!buf) return null; const s = c.createBufferSource(); s.buffer = buf; s.loop = true; const gn = c.createGain(); gn.gain.value = 0; s.connect(gn); gn.connect(this.g[g]); s.start(0, Math.random() * buf.duration * 0.5); return { s, g: gn, vol }; };
    this.engine = { idle: mk(idle, 0.5), accel: set[0] === set[1] ? null : mk(accel, 0.55), dirt: mk(dirt, 0.6, 'sfx'), skid: mk(skid, 0.5, 'sfx'), single: set[0] === set[1] };
  }
  updateEngine(speed01, accel, drifting, onGrass) {
    const e = this.engine; if (!e || e.pending) return; const t = this.ctx.currentTime;
    const sp = Math.min(1.3, speed01), load = accel > 0.1 ? 1 : 0.55;
    const set = (n, v, rate) => { if (!n) return; n.g.gain.setTargetAtTime(v * n.vol, t, 0.07); if (rate) n.s.playbackRate.setTargetAtTime(rate, t, 0.08); };
    if (e.single) set(e.idle, 0.6 + 0.4 * Math.min(1, sp * 2), 0.8 + sp * 0.6);
    else {
      const mix = Math.min(1, sp * 2.6);
      set(e.idle, (1 - mix) * 1.0, 0.9 + sp * 0.5);
      set(e.accel, mix * load, 0.62 + sp * 0.95);
    }
    set(e.dirt, onGrass ? Math.min(1, sp * 1.6) : 0, 0.8 + sp * 0.5);
    set(e.skid, drifting ? 0.8 : 0, 1);
  }
  stopEngine() {
    const e = this.engine; this.engine = null; if (!e || e.pending || !this.ctx) return;
    const t = this.ctx.currentTime;
    for (const k of ['idle', 'accel', 'dirt', 'skid']) { const n = e[k]; if (!n) continue; n.g.gain.setTargetAtTime(0, t, 0.05); setTimeout(() => { try { n.s.stop(); } catch { /* */ } }, 400); }
  }
}
