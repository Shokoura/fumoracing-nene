// Online play (not in the original 0.2.1, whose Online button is greyed out): quick match and rooms by code over the
// launcher's relay (js/online.js), with the selection screen as the lobby.
//  - The room host (peer 1) runs the lobby: it collects every player's pick, starts the race (quick match: on a
//    timer once two players are in, sooner when all are ready; a room: when the host picks the circuit), fills the
//    grid with AI karts and drives them.
//  - Every player drives their own kart and sends its state 15 times a second; the others draw it (js/race.js
//    stepRemote). Items and item boxes are events; each player takes their own hits.
//  - A player who leaves hands their kart to the host's AI; when the host leaves, the room closes and the race goes
//    on offline with the AI driving everyone else.
import { UI } from './ui.js';
import { Relay, MAX_HUMANS, packKart, applyKart } from './online.js';
import { Pick } from './select.js';
import { NetUI, CODE_CHARS } from './netui.js';

// (dev/make_custom.py lists the texts of tx calls with a quoted text in custom.json: keep them literal)
const tx = (s) => UI.text(s);
const fill = (s, v) => s.replace(/\{(\w+)\}/g, (m, k) => (k in v ? String(v[k]) : m));
const has = (o, k) => typeof k === 'string' && Object.prototype.hasOwnProperty.call(o, k);
const rnd = (a) => a[(Math.random() * a.length) | 0];
const shuffle = (a) => { for (let i = a.length - 1; i > 0; i--) { const j = (Math.random() * (i + 1)) | 0; [a[i], a[j]] = [a[j], a[i]]; } return a; };

export const GAME = 'fumoracing/1';   // the quick match tag: rooms of this game and protocol version
const V = 1;                          // protocol version (also checked in rooms by code)
const GRID = 8;                       // racers: the players, then AI karts (Quick Race's _maxPlayers)
const SEND_HZ = 15;                   // kart states a second
const QUICK_WAIT = 45;                // quick match: the race starts this long after a second player came in...
const QUICK_READY = 3;                // ...or this long after everyone is ready
const LOAD_WAIT = 30;                 // the host starts without the players that have not loaded by then
const LOBBY_EVERY = 2;                // the host repeats the lobby this often (seconds), every second while counting down

/** a player name as it may be shown: no control characters, no rich text tags */
export function cleanName(s) {
  const t = String(s ?? '').replace(/[\u0000-\u001f\u007f-\u009f<>​-‏‪-‮⁦-⁩]/g, '').trim().slice(0, 24);
  return t || tx('Player');
}
/** a racer pick from the network, checked against the game data (null when the character does not exist) */
export function validPick(p) {
  if (!p || typeof p !== 'object' || !has(UI.data.Characters, p.char)) return null;
  const vs = Pick.vehicles(p.char), ss = Pick.skins(p.char);
  return { char: p.char, vehicle: vs.includes(p.vehicle) ? p.vehicle : vs[0], skin: ss.includes(p.skin) ? p.skin : null };
}

export class Net {
  /**
   * @param {object} app  playerName(), aiRacers(n, exclude) -> [{char, skin, vehicle, name}], onlineStart(msg),
   *                      onlineLobby(), onlineLost(text), race (the race being played), state (app state),
   *                      selMode and sel (the selection screen: its step, and the free space for the banner)
   */
  constructor(app) {
    this.app = app; this.ui = new NetUI();
    this.relay = null; this.reset();
  }
  reset() {
    this.isHost = false; this.quick = false; this.me = 0; this.code = ''; this.kind = '';
    this.players = new Map(); this.seq = 0;
    this.pick = null; this.ready = false; this.pickDirty = false; this.pickT = 0;
    this.phase = 'lobby';          // the room's: lobby | race (a race is being played)
    this.timer = -1;               // quick match: seconds before the race starts (-1: not counting)
    this.raceId = 0; this.race = null; this.inRace = false; this.goPending = false; this.goSent = false; this.loadT = 0;
    this.dirty = false; this.lobbyT = 0; this.sendT = 0; this.spotT = 0; this.hostLeft = false; this.laps = 5;
  }
  get on() { return !!this.relay; }
  get name() { const p = this.players.get(this.me); return p ? p.name : cleanName(this.app.playerName()); }

  // ------------------------------------------------------------------ rooms
  /** kind: 'quick' | 'create' | 'join' (with the room code). Throws an Error with a message to show. */
  async connect(kind, code = '') {
    this.leave();
    const r = new Relay(), name = cleanName(this.app.playerName());
    this.relay = r; this.connecting = r;
    try {
      if (kind === 'quick') await r.quickMatch(GAME, name, MAX_HUMANS);
      else if (kind === 'create') await r.create(name);
      else await r.join(code, name);
    } catch (e) {
      if (this.relay === r) this.relay = null;
      r.close(); throw e;
    } finally { if (this.connecting === r) this.connecting = null; }
    if (this.relay !== r) { r.close(); const e = new Error('cancelled'); e.cancelled = true; throw e; }
    this.reset(); this.relay = r; this.kind = kind;
    this.isHost = r.isHost; this.quick = r.quick; this.me = r.peer; this.code = r.code;
    this.addPlayer(this.me, name);
    this.laps = (((UI.data.GameModes.QuickRace || [])[0] || [])[1] || {})._defaultLaps || 5;
    r.on('control', (m) => { if (this.relay === r) this.onControl(m); });
    r.on('data', (from, m) => { if (this.relay === r) this.onData(from, m); });
    r.on('close', () => { if (this.relay === r) this.onClose(); });
    if (!this.isHost) this.send({ t: 'hello', v: V, name, pick: this.pick, ready: this.ready }, 1);
  }
  /** stops a connect() that is still waiting */
  cancel() { const r = this.connecting; if (r && this.relay === r) { this.relay = null; r.close(); } }
  /** leaves the room (the host's leaving closes it) */
  leave() {
    const r = this.relay; this.relay = null; this.connecting = null;
    if (r) r.close();
    this.reset(); this.ui.hideBar();
  }

  addPlayer(peer, name) {
    let p = this.players.get(peer);
    if (!p) { p = { peer, name: cleanName(name), pick: null, ready: false, order: this.seq++, inRace: false, loaded: false }; this.players.set(peer, p); }
    this.dirty = true; return p;
  }
  removePlayer(peer) {
    const p = this.players.get(peer); if (!p) return;
    this.players.delete(peer); this.dirty = true;
    if (this.race) {
      const k = this.race.karts.find((x) => x.peer === peer);
      if (k && this.isHost) this.race.takeOver(k);   // the host's AI drives it on (the others now take its states from the host)
    }
    if (p.inRace && this.app.state !== 'select') this.ui.notice(fill(tx('{name} left.'), { name: p.name }), 3);
    if (this.isHost) this.checkGo();
    this.app.onlineLobby();
  }
  /** the other players, in the order they came in */
  others() { return [...this.players.values()].filter((p) => p.peer !== this.me).sort((a, b) => a.order - b.order); }

  onControl(m) {
    if (m.type === 'peer_pending') { if (this.isHost) { this.addPlayer(m.peer_id | 0, m.name); this.app.onlineLobby(); } }
    else if (m.type === 'peer_disconnected') {
      const id = m.peer_id | 0;
      if (id === 1 && !this.isHost) { this.hostLeft = true; return; }   // the relay closes the room next
      this.removePlayer(id);
    } else if (m.type === 'error') console.warn('relay:', m.message);
  }
  onClose() {
    const host = this.hostLeft;
    this.relay = null; this.ui.hideBar();
    this.app.onlineLost(host ? tx('The host left the room.') : tx('Disconnected from the online server.'));
    this.reset();
  }

  send(m, target = 0) { if (this.relay) this.relay.send(m, target); }

  onData(from, m) {
    switch (m.t) {
      case 'hello': if (this.isHost && from > 1) this.onHello(from, m); break;
      case 'pick': if (this.isHost && from > 1) this.onPick(from, m); break;
      case 'lobby': if (!this.isHost && from === 1) this.onLobby(m); break;
      case 'start': if (!this.isHost && from === 1) this.onStart(m); break;
      case 'loaded': if (this.isHost && m.r === this.raceId) this.onLoaded(from); break;
      case 'go': if (!this.isHost && from === 1 && m.r === this.raceId) this.onGo(); break;
      case 's': this.onState(from, m); break;
      case 'i': this.onItem(from, m); break;
      case 'b': if (this.race && m.r === this.raceId && Number.isInteger(m.i)) this.race.boxTaken(m.i); break;
      default: break;
    }
  }

  // ------------------------------------------------------------------ lobby
  /** the local player's pick (the racer the selection shows), and whether it is final */
  setLocal(pick, ready) {
    const p = validPick(pick); if (!p) return;
    const same = this.pick && p.char === this.pick.char && p.vehicle === this.pick.vehicle && p.skin === this.pick.skin && ready === this.ready;
    if (same) return;
    this.pick = p; this.ready = !!ready;
    const me = this.players.get(this.me); if (me) { me.pick = p; me.ready = this.ready; }
    if (this.isHost) this.dirty = true; else this.pickDirty = true;
  }
  onHello(from, m) {
    const p = this.addPlayer(from, m.name);
    if (m.v !== V) { this.send({ t: 'lobby', v: V }, from); return; }
    p.pick = validPick(m.pick) || p.pick; p.ready = !!m.ready && !!p.pick;
    this.send(this.lobbyMsg(), from); this.app.onlineLobby();
  }
  onPick(from, m) {
    const p = this.players.get(from); if (!p) return;
    p.pick = validPick(m.pick) || p.pick; p.ready = !!m.ready && !!p.pick; this.dirty = true;
    this.app.onlineLobby();
  }
  lobbyMsg() {
    return {
      t: 'lobby', v: V, phase: this.phase, timer: this.timer >= 0 ? Math.ceil(this.timer) : -1,
      players: [...this.players.values()].sort((a, b) => a.order - b.order).map((p) => ({ peer: p.peer, name: p.name, pick: p.pick, ready: p.ready, race: p.inRace })),
    };
  }
  onLobby(m) {
    if (m.v !== V) { this.app.onlineLost(tx('This room plays another version of the game.')); this.leave(); return; }
    if (!Array.isArray(m.players) || m.players.length > MAX_HUMANS + 2) return;
    const old = this.players, next = new Map(); let i = 0;
    for (const x of m.players) {
      if (!x || typeof x !== 'object') continue;
      const peer = x.peer | 0; if (peer < 1 || next.has(peer)) continue;
      const prev = old.get(peer);
      const p = { peer, name: cleanName(x.name), pick: validPick(x.pick), ready: !!x.ready, order: i++, inRace: !!x.race, loaded: false };
      if (peer === this.me && prev) { p.pick = prev.pick; p.ready = prev.ready; }   // (ours is newer here)
      next.set(peer, p);
    }
    if (!next.has(this.me)) next.set(this.me, old.get(this.me) || { peer: this.me, name: this.name, pick: this.pick, ready: this.ready, order: i++ });
    this.players = next;
    this.phase = m.phase === 'race' ? 'race' : 'lobby';
    this.timer = typeof m.timer === 'number' && m.timer >= 0 ? Math.min(m.timer, 99) : -1;
    this.app.onlineLobby();
  }

  // ------------------------------------------------------------------ starting a race
  /** the race starts with everyone in the room (a room's host picked the circuit, or the quick match timer ran out) */
  hostStart(circuit) {
    if (!this.isHost || !this.relay || this.phase !== 'lobby') return false;
    if (!has(UI.data.Circuits, circuit)) circuit = rnd(Object.keys(UI.data.Circuits));
    const humans = [...this.players.values()].sort((a, b) => a.order - b.order).slice(0, MAX_HUMANS);
    for (const h of humans) if (!h.pick) h.pick = validPick(this.app.aiRacers(1, [])[0]);
    const ai = this.app.aiRacers(GRID - humans.length, humans.map((h) => h.pick.char)).map((r) => ({ ...r, peer: 0 }));
    // the AI karts take the front of the grid, the players the back (in the original the player starts last)
    const back = shuffle(humans.map((h) => ({ ...h.pick, name: h.name, peer: h.peer })));
    const roster = [...ai, ...back].map((r, i) => ({ char: r.char, skin: r.skin || null, vehicle: r.vehicle, name: r.name, peer: r.peer, slot: i }));
    const m = { t: 'start', v: V, r: this.raceId + 1, circuit, laps: this.laps, roster };
    this.phase = 'race'; this.timer = -1; this.relay.setOpen(false);
    for (const p of this.players.values()) { p.inRace = humans.includes(p); p.loaded = false; p.ready = false; }
    this.send(m); this.begin(m); this.dirty = true;
    return true;
  }
  onStart(m) {
    if (m.v !== V || !has(UI.data.Circuits, m.circuit) || !Array.isArray(m.roster) || m.roster.length < 1 || m.roster.length > 16) return;
    const peers = new Set(); const roster = [];
    for (const x of m.roster) {
      const p = validPick(x); if (!p) return;
      const peer = Math.max(0, x.peer | 0); if (peer && peers.has(peer)) return; if (peer) peers.add(peer);
      roster.push({ ...p, name: peer ? cleanName(x.name) : null, peer, slot: x.slot | 0 });
    }
    this.phase = 'race'; this.raceId = Math.max(0, m.r | 0);
    for (const p of this.players.values()) { p.inRace = peers.has(p.peer); p.ready = false; }
    if (!peers.has(this.me)) { this.inRace = false; this.app.onlineLobby(); return; }   // (came in during the start: the next race)
    this.begin({ ...m, laps: Math.max(1, Math.min(9, m.laps | 0 || 5)), roster });
  }
  begin(m) {
    this.raceId = m.r; this.inRace = true; this.race = null; this.goPending = false; this.goSent = false; this.loadT = 0;
    this.ready = false; const me = this.players.get(this.me); if (me) me.ready = false;
    this.app.onlineStart(m);
  }
  /** the race is loaded (js/main.js): wait for the host's go */
  loaded(race) {
    this.race = race;
    if (this.isHost) { const me = this.players.get(this.me); if (me) me.loaded = true; this.checkGo(); }
    else { this.send({ t: 'loaded', r: this.raceId }, 1); if (this.goPending) { this.goPending = false; race.begin(); } }
  }
  onLoaded(from) {
    const p = this.players.get(from); if (!p) return;
    p.loaded = true;
    if (this.goSent) this.send({ t: 'go', r: this.raceId }, from);   // (late: it starts on its own)
    else this.checkGo();
  }
  checkGo() {
    if (!this.isHost || this.goSent || !this.race) return;
    if ([...this.players.values()].some((p) => p.inRace && !p.loaded)) return;
    this.go();
  }
  go() { this.goSent = true; this.send({ t: 'go', r: this.raceId }); if (this.race) this.race.begin(); }
  onGo() { if (this.race) this.race.begin(); else this.goPending = true; }
  /** the Race's hooks: this player's (and the host's AI's) item uses and item boxes */
  hooks() {
    return {
      item: (k, id, behind) => this.send({ t: 'i', r: this.raceId, k: k.idx, id, b: behind ? 1 : 0 }),
      box: (i) => this.send({ t: 'b', r: this.raceId, i }),
    };
  }
  /** who sends a kart's state: its player while they are in the room, else the host (the AI karts too) */
  owner(k) { return k.peer > 0 && this.players.has(k.peer) ? k.peer : 1; }
  onState(from, m) {
    const race = this.race; if (!race || m.r !== this.raceId || !Array.isArray(m.k) || m.k.length > 16) return;
    const now = performance.now();
    for (const a of m.k) {
      if (!Array.isArray(a)) continue;
      const k = race.karts[a[0]]; if (!k || !k.remote || this.owner(k) !== from) continue;
      applyKart(k, a, now);
    }
  }
  onItem(from, m) {
    const race = this.race; if (!race || m.r !== this.raceId || typeof m.id !== 'string') return;
    const k = race.karts[m.k]; if (!k || !k.remote || this.owner(k) !== from) return;
    race.remoteItem(k, m.id, !!m.b);
  }
  /** back in the lobby after the results */
  toLobby() {
    this.race = null; this.inRace = false;
    if (this.isHost && this.phase === 'race') {
      this.phase = 'lobby'; this.timer = -1; this.relay.setOpen(true);
      for (const p of this.players.values()) { p.inRace = false; p.loaded = false; }
      this.dirty = true;
    }
  }

  // ------------------------------------------------------------------ frame
  update(dt) {
    this.ui.update(dt);
    if (!this.relay || this.connecting) return;
    const app = this.app;
    if (this.race && this.race !== app.race) this.race = null;   // (the race was left)
    if (this.isHost) {
      // quick match: the countdown to the next race
      if (this.quick && this.phase === 'lobby') {
        const ps = [...this.players.values()];
        if (ps.length >= 2) {
          if (this.timer < 0) { this.timer = QUICK_WAIT; this.dirty = true; }
          if (ps.every((p) => p.ready) && this.timer > QUICK_READY) { this.timer = QUICK_READY; this.dirty = true; }
          const before = Math.ceil(this.timer); this.timer -= dt;
          if (Math.ceil(this.timer) !== before) this.lobbyT = Math.min(this.lobbyT, 0);
          if (this.timer <= 0) this.hostStart(null);
        } else if (this.timer >= 0) { this.timer = -1; this.dirty = true; }
      }
      // loading: start without the players that take too long
      if (this.phase === 'race' && this.race && !this.goSent && (this.loadT += dt) > LOAD_WAIT) this.go();
      this.lobbyT -= dt;
      if (this.dirty || this.lobbyT <= 0) {
        this.dirty = false; this.lobbyT = this.timer >= 0 ? 1 : LOBBY_EVERY;
        this.send(this.lobbyMsg());
      }
    } else {
      if (this.timer > 0) this.timer = Math.max(0, this.timer - dt);
      this.pickT -= dt;
      if (this.pickDirty && this.pickT <= 0) { this.pickDirty = false; this.pickT = 0.12; this.send({ t: 'pick', pick: this.pick, ready: this.ready }, 1); }
    }
    // the karts this player drives (the host: the AI karts too)
    const race = this.race;
    if (race && (this.sendT -= dt) <= 0) {
      this.sendT = 1 / SEND_HZ;
      const mine = race.karts.filter((k) => !k.remote);
      if (mine.length) this.send({ t: 's', r: this.raceId, k: mine.map(packKart) });
    }
    this.updateBar(dt);
  }

  /** the banner over the lobby (and over a race that waits for the other players), in the space the screen leaves it */
  updateBar(dt) {
    const app = this.app, st = app.state, n = this.players.size, lobby = st === 'select' && app.selMode === 'Online';
    let title = '', status = '';
    if (lobby) {
      title = `${this.quick ? tx('Quick Match') : fill(tx('Room {code}'), { code: this.code })}  ·  ${fill(tx('{n}/{max} players'), { n, max: MAX_HUMANS })}`;
      if (app.sel.mod === 'cup') status = '';   // (a room's host picks the circuit)
      else if (this.phase === 'race') status = tx('A race is on. You will be in the next one.');
      else if (this.quick) status = n < 2 ? tx('Waiting for other players...') : this.timer >= 0 ? fill(tx('The race starts in {s}'), { s: Math.max(0, Math.ceil(this.timer)) }) : '';
      else if (this.isHost) status = n < 2 ? tx('Share the code with your friends.') : tx('Pick your racer, then the circuit.');
      else status = tx('Waiting for the host to start the race.');
    } else if (st === 'race' && this.race && this.race.state === 'waiting') status = tx('Waiting for the other players...');
    const changed = this.ui.setBar(title, status, lobby && !this.quick ? this.code : '');
    if (changed || (this.spotT -= dt) <= 0) { this.spotT = 0.25; this.ui.place(lobby ? app.sel.barSpot() : null); }
  }
}

/** the room code typed in: the relay's alphabet, 4 characters */
export const validCode = (s) => typeof s === 'string' && s.length === 4 && [...s].every((c) => CODE_CHARS.includes(c));
