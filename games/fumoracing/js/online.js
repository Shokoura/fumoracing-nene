// Online races over the nenecookie launcher's relay (ws(s)://<host>/coop-relay, signed-in players only).
// Control messages are JSON text frames; game data is JSON in binary frames: le32(target) + payload
// (0 = everyone else, n = peer n). The room host is peer 1: it owns the AI karts and runs the lobby.
// Rooms: create_room (a code to share) / join_room (by code), and quick_match, which the relay has once
// server-patches/coop-relay-quick-match.patch is applied (it joins the fullest open room of the game, else opens one).
import { UI } from './ui.js';

const enc = new TextEncoder(), dec = new TextDecoder();
// (dev/make_custom.py lists the texts of tx calls with a quoted text in custom.json: keep them literal)
const tx = (s) => UI.text(s);

export const MAX_HUMANS = 4;

export function relayURL() {
  return (location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/coop-relay';
}

function token() {
  try {
    let t = sessionStorage.getItem('fumoracing.tok');
    if (!t) { t = Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) => b.toString(16).padStart(2, '0')).join(''); sessionStorage.setItem('fumoracing.tok', t); }
    return t;
  } catch { return ''; }
}

export class Relay {
  constructor() { this.ws = null; this.peer = 0; this.code = ''; this.isHost = false; this.quick = false; this.h = { control: [], data: [], close: [] }; this.closed = false; }
  on(type, fn) { this.h[type].push(fn); return () => { this.h[type] = this.h[type].filter((f) => f !== fn); }; }
  emit(type, ...a) { for (const f of this.h[type].slice()) { try { f(...a); } catch (e) { console.error(e); } } }

  connect() {
    return new Promise((resolve, reject) => {
      let ws;
      try { ws = new WebSocket(relayURL()); } catch (e) { reject(e); return; }
      ws.binaryType = 'arraybuffer'; this.ws = ws;
      let open = false;
      const fail = () => reject(new Error(tx('Could not reach the online server. Online races need you to be signed in to nenecookie.')));
      const timer = setTimeout(() => { if (!open) { try { ws.close(); } catch { /* ignore */ } fail(); } }, 9000);
      ws.onopen = () => { open = true; clearTimeout(timer); resolve(); };
      ws.onerror = () => { if (!open) { clearTimeout(timer); fail(); } };
      ws.onclose = () => { if (!open) { clearTimeout(timer); fail(); return; } if (this.ws === ws) { this.ws = null; if (!this.closed) this.emit('close'); } };
      ws.onmessage = (e) => this._msg(e.data);
    });
  }

  _msg(d) {
    if (typeof d === 'string') {
      let m; try { m = JSON.parse(d); } catch { return; }
      if (m && typeof m === 'object') this.emit('control', m);
      return;
    }
    if (!(d instanceof ArrayBuffer) || d.byteLength < 6 || d.byteLength > 65536) return;
    const from = new DataView(d).getInt32(0, true);
    let m; try { m = JSON.parse(dec.decode(new Uint8Array(d, 4))); } catch { return; }
    if (m && typeof m === 'object' && typeof m.t === 'string') this.emit('data', from, m);
  }

  control(m) { if (this.ws && this.ws.readyState === 1) this.ws.send(JSON.stringify(m)); }
  send(m, target = 0) {
    if (!this.ws || this.ws.readyState !== 1) return;
    if (this.ws.bufferedAmount > 512 * 1024 && m.t === 's') return;   // link backed up: drop state updates, keep events
    const b = enc.encode(JSON.stringify(m)); const out = new Uint8Array(4 + b.length);
    new DataView(out.buffer).setInt32(0, target, true); out.set(b, 4);
    this.ws.send(out);
  }

  waitFor(types, ms = 10000) {
    return new Promise((resolve, reject) => {
      const off = this.on('control', (m) => {
        if (types.includes(m.type)) { done(); resolve(m); }
        else if (m.type === 'error') { done(); const e = new Error(nice(m.message)); e.raw = String(m.message || ''); reject(e); }
      });
      const offc = this.on('close', () => { done(); reject(new Error(tx('Disconnected from the online server.'))); });
      const timer = setTimeout(() => { done(); reject(new Error(tx('The online server did not answer.'))); }, ms);
      const done = () => { off(); offc(); clearTimeout(timer); };
    });
  }

  async create(name) {
    await this.connect();
    this.control({ type: 'create_room', player_name: name, token: token() });
    const m = await this.waitFor(['room_created']);
    this.peer = 1; this.code = String(m.room_code || ''); this.isHost = true;
    return this.code;
  }

  async join(code, name) {
    await this.connect();
    this.control({ type: 'join_room', room_code: code, player_name: name, token: token() });
    const m = await this.waitFor(['join_prepared']);
    return this.admit(m, code);
  }

  /** Quick match: `game` tags the rooms that match (it also versions the protocol), `max` players a room. Fails with
   *  e.oldRelay set where the relay has no quick_match yet (then rooms by code still work). */
  async quickMatch(game, name, max = MAX_HUMANS) {
    await this.connect();
    this.control({ type: 'quick_match', game, player_name: name, token: token(), max });
    let m;
    try { m = await this.waitFor(['room_created', 'join_prepared']); } catch (e) {
      if (/^Unknown message/.test(e.raw || '')) { const o = new Error(tx('Quick match needs an update of the online server. Create a room and share its code instead.')); o.oldRelay = true; throw o; }
      throw e;
    }
    this.quick = true;
    if (m.type === 'room_created') { this.peer = 1; this.code = String(m.room_code || ''); this.isHost = true; return this.code; }
    return this.admit(m, '');
  }

  async admit(m, code) {
    this.peer = m.peer_id | 0; this.code = String(m.room_code || code); this.isHost = false;
    this.control({ type: 'client_ready' });
    await this.waitFor(['join_admitted']);
    return this.code;
  }

  /** quick match rooms: whether the relay may put more players in (the host closes it while a race is on) */
  setOpen(open) { if (this.quick && this.isHost) this.control({ type: 'room_open', open: !!open }); }

  close() {
    if (this.closed) return;
    this.closed = true;
    try { this.control({ type: 'leave_room' }); this.ws?.close(); } catch { /* ignore */ }
    this.ws = null;
    this.emit('close');   // (ends the waits)
  }
}

function nice(msg) {
  const m = String(msg || 'Error');
  if (m === 'Room not found') return tx('No room with that code.');
  if (m === 'Room full') return tx('That room is full.');
  if (m === 'Server full') return tx('The online server is full. Try again later.');
  if (m === 'Too many join attempts') return tx('Too many tries. Wait a moment.');
  return m;
}

// ------------------------------------------------------------------ kart state
const r2 = (x) => Math.round(x * 100) / 100;
const r3 = (x) => Math.round(x * 1000) / 1000;
const F = { drift: 1, boost: 2, star: 4, unused: 8, frozen: 16, frog: 32, shield: 64, slash: 128, finished: 256, grounded: 512, fall: 1024, invuln: 2048, spin: 4096, offroad: 8192 };
export const STATE_LEN = 23;

/** One kart as a flat array of numbers (index first). */
export function packKart(k) {
  const f = (k.drift.on ? F.drift : 0) | (k.boost > 0 ? F.boost : 0) | (k.star > 0 ? F.star : 0) | 
    (k.frozen > 0 ? F.frozen : 0) | (k.frogT > 0 ? F.frog : 0) | (k.shield ? F.shield : 0) | (k.slash > 0 ? F.slash : 0) |
    (k.finished ? F.finished : 0) | (k.grounded ? F.grounded : 0) | (k.fallT > 0 ? F.fall : 0) | (k.invuln > 0 ? F.invuln : 0) |
    (k.spin > 0 ? F.spin : 0) | (k.surface & 1 ? F.offroad : 0);
  return [k.idx, r2(k.pos.x), r2(k.pos.y), r2(k.pos.z), r3(k.yaw), r2(k.speed), r2(k.vel.x), r2(k.vel.y), r2(k.vel.z),
    r3(k.up.x), r3(k.up.y), r3(k.up.z), f, k.drift.dir | 0, k.drift.level | 0, r2(k.spinAngle), r2(k.steerVis), r2(k.hop),
    k.shield ? k.shield.n | 0 : 0, r3(k.progress), k.lap | 0, r3(k.finishTime || 0), 0];
}

/** Applies a packed state to a remote kart (validated: the data comes from another player). */
export function applyKart(k, a, now) {
  if (!Array.isArray(a) || a.length !== STATE_LEN) return false;
  for (const x of a) if (typeof x !== 'number' || !Number.isFinite(x) || Math.abs(x) > 1e6) return false;
  const f = a[12] | 0;
  k.net = { p: [a[1], a[2], a[3]], yaw: a[4], v: [a[6], a[7], a[8]], at: now };
  k.speed = a[5];
  const ul = Math.hypot(a[9], a[10], a[11]) || 1; k.up.set(a[9] / ul, a[10] / ul, a[11] / ul); k.normal.copy(k.up);
  k.drift.on = !!(f & F.drift); k.drift.dir = Math.sign(a[13]); k.drift.level = Math.max(0, Math.min(3, a[14] | 0));
  k.boost = f & F.boost ? 0.2 : 0; k.star = f & F.star ? 0.2 : 0;
  k.frozen = f & F.frozen ? 0.2 : 0; k.frogT = f & F.frog ? 0.2 : 0; k.slash = f & F.slash ? 0.2 : 0;
  k.shield = f & F.shield ? { n: Math.max(0, Math.min(4, a[18] | 0)), t: 1 } : null;
  k.grounded = !!(f & F.grounded); k.fallT = f & F.fall ? 0.5 : 0; k.invuln = f & F.invuln ? 0.2 : 0; k.spin = f & F.spin ? 0.2 : 0;
  k.surface = f & F.offroad ? 1 : 0;
  k.spinAngle = a[15]; k.steerVis = Math.max(-1.5, Math.min(1.5, a[16])); k.hop = Math.max(0, Math.min(1, a[17]));
  k.progress = a[19]; k.lap = Math.max(0, a[20] | 0);
  k.netFinished = !!(f & F.finished); k.netFinishTime = Math.max(0, a[21]);
  return true;
}
