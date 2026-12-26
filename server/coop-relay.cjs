#!/usr/bin/env node
// Co-op relay for Enter The Nyangeon: a zero-dependency Node port of the ETN
// Coop mod's mod_sdk/coop_mod/server/relay_server.py with the same wire
// protocol, so web and desktop players can share rooms on either server.
//
//   node relay.js [port]          standalone (default 7716, any URL path)
//   require('./relay').attach(httpServer, { path: '/coop-relay' })
//
// Protocol: TEXT frames carry JSON control messages
//   client -> server  create_room | join_room | client_ready | leave_room
//   server -> client  room_created | join_prepared | join_admitted |
//                     peer_pending | peer_disconnected | error
// BINARY frames carry game data: le32(target) + payload from a client
// (0 = everyone else, -n = everyone but n), forwarded as le32(sender) + payload.
// The host is peer 1, clients get 2, 3, ... (4 players per room).
//
// Quick match (optional; servers without it answer "Unknown message: quick_match"):
//   client -> server  quick_match {game, max, player_name, token, caps}: joins the open room of that game with
//                     the most players that still has a place (answered like join_room: join_prepared, then
//                     client_ready), or creates a new open one with this client as its host (room_created).
//                     game is the game's tag (e.g. "fumoracing/1"), max the room size (2..4).
//   client -> server  room_open {open}: the host of a quick match room stops (false) or resumes (true) quick
//                     matching into it, e.g. while its players are racing.
//
// Optional capability, asked for with "caps" in create_room / join_room and confirmed with
// "caps" in room_created / join_prepared (clients that ask for none see no change):
//   stats  relay_stats control frames once a second: {rtt, host_rtt} network round trips in
//          ms measured with WebSocket pings (see RTT_PROBE_MS). Clients use them to show the
//          network delay and to thin out their own state updates when their link backs up.
'use strict';

const crypto = require('crypto');
const http = require('http');

const env = (name, def) => (process.env[name] !== undefined ? Number(process.env[name]) : def);

const MAX_CLIENTS_PER_ROOM = env('MAX_CLIENTS_PER_ROOM', 3);
const MAX_PLAYERS_PER_ROOM = 4;
const ROOM_TIMEOUT_MS = env('ROOM_TIMEOUT_MS', 30 * 60 * 1000);
const HEADER_SIZE = 4;
const WRITE_SOFT_WATER = 256 * 1024;
const WRITE_HARD_WATER = env('RELAY_WRITE_HARD_WATER', 4 * 1024 * 1024);
const WRITE_GRACE_MS = env('RELAY_WRITE_GRACE_SEC', 5) * 1000;
const PEER_TIMEOUT_MS = env('PEER_TIMEOUT_MSEC', 10000);
const HEARTBEAT_MS = env('HEARTBEAT_INTERVAL_SEC', 2) * 1000;
const MAX_FRAME_BYTES = (1 << 24) + HEADER_SIZE;
const MAX_BUFFER_BYTES = MAX_FRAME_BYTES + 65536 + 14;
const JOIN_TIMEOUT_MS = 35000;
// Network round trip per peer, measured with WebSocket pings (answered by the browser or
// engine itself, so game frame time is not included); sent to peers that ask for it.
const RTT_PROBE_MS = 1000;
const RTT_PROBE_TAG = 0x6e; // first payload byte of a probe ping ('n')
const FRAME_TIMEOUT_MS = 30000;
const MAX_ROOMS = env('MAX_ROOMS', 256);
const MAX_TOTAL_CLIENTS = env('MAX_TOTAL_CLIENTS', 512);
const JOIN_FAIL_WINDOW_MS = env('JOIN_FAIL_WINDOW_SEC', 60) * 1000;
const MAX_JOIN_FAILS_PER_PEER = env('MAX_JOIN_FAILS_PER_PEER', 8);
const MAX_JOIN_FAILS_PER_IP = env('MAX_JOIN_FAILS_PER_IP', 40);
const JOIN_BLOCK_MS = env('JOIN_BLOCK_SEC', 30) * 1000;
const DEBUG = /^(1|true|yes|on)$/i.test(process.env.RELAY_DEBUG || '');
// Per-room traffic and round trips every STATS_INTERVAL_MS (RELAY_STATS=1).
const STATS = /^(1|true|yes|on)$/i.test(process.env.RELAY_STATS || '');
const STATS_INTERVAL_MS = 10000;
const SUPPORTED_CAPS = ['stats'];
const ROOM_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

const OP_CONT = 0x0;
const OP_TEXT = 0x1;
const OP_BINARY = 0x2;
const OP_CLOSE = 0x8;
const OP_PING = 0x9;
const OP_PONG = 0xa;

const rooms = new Map(); // code -> Room
const peers = new Set();
const ipJoinFails = new Map(); // ip -> [timestamps]

const log = (...a) => console.log(...a);
const debug = (...a) => DEBUG && console.log(...a);

// ---------------------------------------------------------------- framing

function encodeFrame(opcode, payload = Buffer.alloc(0)) {
	const len = payload.length;
	let header;
	if (len < 126) {
		header = Buffer.from([0x80 | opcode, len]);
	} else if (len <= 0xffff) {
		header = Buffer.alloc(4);
		header[0] = 0x80 | opcode;
		header[1] = 126;
		header.writeUInt16BE(len, 2);
	} else {
		header = Buffer.alloc(10);
		header[0] = 0x80 | opcode;
		header[1] = 127;
		header.writeBigUInt64BE(BigInt(len), 2);
	}
	return Buffer.concat([header, payload]);
}

/** Returns {opcode, payload} or null if the buffer holds no complete frame. */
function parseFrame(peer) {
	const buf = peer.buffer;
	if (buf.length < 2) {
		return null;
	}
	const opcode = buf[0] & 0x0f;
	const masked = (buf[1] & 0x80) !== 0;
	let len = buf[1] & 0x7f;
	let off = 2;
	if (len === 126) {
		if (buf.length < off + 2) {
			return null;
		}
		len = buf.readUInt16BE(off);
		off += 2;
	} else if (len === 127) {
		if (buf.length < off + 8) {
			return null;
		}
		const big = buf.readBigUInt64BE(off);
		if (big > BigInt(MAX_FRAME_BYTES)) {
			throw new Error('frame too large');
		}
		len = Number(big);
		off += 8;
	}
	if (len > MAX_FRAME_BYTES) {
		throw new Error('frame too large');
	}
	if ((opcode === OP_CLOSE || opcode === OP_PING || opcode === OP_PONG) && len > 125) {
		throw new Error('control frame too large');
	}
	let mask = null;
	if (masked) {
		if (buf.length < off + 4) {
			return null;
		}
		mask = buf.subarray(off, off + 4);
		off += 4;
	}
	if (buf.length < off + len) {
		return null;
	}
	const payload = Buffer.from(buf.subarray(off, off + len));
	if (mask) {
		for (let i = 0; i < payload.length; i++) {
			payload[i] ^= mask[i & 3];
		}
	}
	peer.buffer = buf.subarray(off + len);
	return { opcode, payload };
}

// ---------------------------------------------------------------- sending

/** Queues one frame; drops slow peers like the Python relay (soft/hard watermarks). */
function send(peer, opcode, payload) {
	const sock = peer.socket;
	if (sock.destroyed || !sock.writable) {
		return false;
	}
	const buffered = sock.writableLength;
	if (buffered >= WRITE_HARD_WATER) {
		log(`[BACKPRESSURE] closing peer=${peer.id || '?'} role=${peer.role || '?'} buffered=${buffered} hard`);
		sock.destroy();
		return false;
	}
	if (buffered >= WRITE_SOFT_WATER) {
		const now = Date.now();
		if (peer.overSince === 0) {
			peer.overSince = now;
		} else if (now - peer.overSince >= WRITE_GRACE_MS) {
			log(`[BACKPRESSURE] closing peer=${peer.id || '?'} role=${peer.role || '?'} buffered=${buffered} over=${((now - peer.overSince) / 1000).toFixed(1)}s`);
			sock.destroy();
			return false;
		}
	} else {
		peer.overSince = 0;
	}
	sock.write(encodeFrame(opcode, payload));
	return true;
}

function sendControl(peer, message) {
	debug(`[SEND CONTROL] peer=${peer.id || '?'} type=${message.type}`, message);
	send(peer, OP_TEXT, Buffer.from(JSON.stringify(message), 'utf8'));
}

/** Pings a peer with a timestamp; the pong comes back with the same payload. */
function sendRttProbe(peer) {
	const payload = Buffer.alloc(9);
	payload[0] = RTT_PROBE_TAG;
	payload.writeBigUInt64BE(process.hrtime.bigint(), 1);
	send(peer, OP_PING, payload);
}

/** Handles a probe pong: records the round trip and reports it to the peer. */
function onRttProbe(peer, payload) {
	const ms = Number(process.hrtime.bigint() - payload.readBigUInt64BE(1)) / 1e6;
	if (!(ms >= 0 && ms < 60000)) {
		return;
	}
	peer.rtt = ms;
	if (peer.caps.has('stats')) {
		const host = peer.room && peer.room.host;
		sendControl(peer, {
			type: 'relay_stats',
			rtt: Math.round(ms * 10) / 10,
			host_rtt: host && host.rtt >= 0 ? Math.round(host.rtt * 10) / 10 : -1,
		});
	}
}

// Only clients that asked for capabilities see the field (others get the original replies).
const capsField = (peer) => (peer.caps.size ? { caps: [...peer.caps] } : {});
const parseCaps = (value) => new Set(Array.isArray(value) ? value.slice(0, 8).map((c) => String(c)).filter((c) => SUPPORTED_CAPS.includes(c)) : []);

function sendData(peer, senderId, payload) {
	const room = peer.room;
	const head = Buffer.alloc(HEADER_SIZE);
	head.writeInt32LE(senderId, 0);
	if (room) {
		room.stats.bytesOut += HEADER_SIZE + payload.length;
		room.stats.framesOut++;
	}
	send(peer, OP_BINARY, Buffer.concat([head, payload]));
}

function closePeer(peer) {
	if (!peer.socket.destroyed) {
		peer.socket.end();
		setTimeout(() => peer.socket.destroy(), 1000).unref();
	}
}

// ---------------------------------------------------------------- rooms

const roomPeers = (room) => (room.host ? [room.host] : []).concat([...room.clients]);
const allPeers = (room) => roomPeers(room).concat([...room.pending]);

function allocPeerId(room) {
	const used = new Set(allPeers(room).filter((p) => p.id > 0).map((p) => p.id));
	let id = 2;
	while (used.has(id)) {
		id++;
	}
	return id;
}

function generateRoomCode() {
	for (let attempt = 0; attempt < 1000; attempt++) {
		let code = '';
		for (let i = 0; i < 4; i++) {
			code += ROOM_ALPHABET[crypto.randomInt(ROOM_ALPHABET.length)];
		}
		if (!rooms.has(code)) {
			return code;
		}
	}
	throw new Error('room code exhausted');
}

function routePacket(peer, payload) {
	if (payload.length <= HEADER_SIZE || !peer.room) {
		return;
	}
	const room = peer.room;
	room.lastActive = Date.now();
	room.stats.bytesIn += payload.length;
	room.stats.framesIn++;
	const target = payload.readInt32LE(0);
	const data = payload.subarray(HEADER_SIZE);
	const receivers = roomPeers(room);
	if (target === 0) {
		receivers.forEach((r) => r.id !== peer.id && sendData(r, peer.id, data));
	} else if (target < 0) {
		const excluded = -target;
		receivers.forEach((r) => r.id !== peer.id && r.id !== excluded && sendData(r, peer.id, data));
	} else {
		const r = receivers.find((x) => x.id === target);
		if (r) {
			sendData(r, peer.id, data);
		}
	}
}

const newRoomStats = () => ({ bytesIn: 0, bytesOut: 0, framesIn: 0, framesOut: 0 });

function logRoomStats() {
	const secs = STATS_INTERVAL_MS / 1000;
	for (const room of rooms.values()) {
		const s = room.stats;
		const rtts = roomPeers(room).map((p) => `${p.id}:${p.rtt >= 0 ? p.rtt.toFixed(0) : '-'}`).join(' ');
		const queued = roomPeers(room).map((p) => `${p.id}:${(p.socket.writableLength / 1024).toFixed(0)}`).join(' ');
		log(`[${room.code}] stats ${secs}s: in ${(s.bytesIn / 1024 / secs).toFixed(1)} KB/s (${(s.framesIn / secs).toFixed(0)}/s) `
			+ `out ${(s.bytesOut / 1024 / secs).toFixed(1)} KB/s (${(s.framesOut / secs).toFixed(0)}/s) `
			+ `rtt ms ${rtts} queued KB ${queued}`);
		room.stats = newRoomStats();
	}
}

function removePeer(peer) {
	const room = peer.room;
	if (!room) {
		return;
	}
	const wasAdmitted = peer.admitted;
	peer.room = null;
	if (room.host === peer) {
		for (const c of [...room.clients, ...room.pending]) {
			sendControl(c, { type: 'peer_disconnected', peer_id: peer.id });
			send(c, OP_CLOSE, Buffer.alloc(0));
			c.room = null;
			closePeer(c);
		}
		rooms.delete(room.code);
		log(`[${room.code}] closed (host left)`);
		return;
	}
	room.pending.delete(peer);
	room.clients.delete(peer);
	// Only admitted peers were ever announced, so only they are announced as gone.
	if (wasAdmitted) {
		if (room.host) {
			sendControl(room.host, { type: 'peer_disconnected', peer_id: peer.id });
		}
		room.clients.forEach((c) => sendControl(c, { type: 'peer_disconnected', peer_id: peer.id }));
	}
	if (!room.host && room.clients.size === 0 && room.pending.size === 0) {
		rooms.delete(room.code);
	}
}

// Join attempts on unknown rooms are rate limited per connection and per IP
// (room codes only have 20 bits).
const prune = (stamps, now) => stamps.filter((t) => t > now - JOIN_FAIL_WINDOW_MS);

function joinBlockReason(peer) {
	const now = Date.now();
	if (peer.joinBlockedUntil > now) {
		return 'peer';
	}
	peer.joinFails = prune(peer.joinFails, now);
	if (peer.joinFails.length >= MAX_JOIN_FAILS_PER_PEER) {
		return 'peer';
	}
	if (peer.ip) {
		const stamps = prune(ipJoinFails.get(peer.ip) || [], now);
		if (stamps.length) {
			ipJoinFails.set(peer.ip, stamps);
		} else {
			ipJoinFails.delete(peer.ip);
		}
		if (stamps.length >= MAX_JOIN_FAILS_PER_IP) {
			return 'ip';
		}
	}
	return '';
}

function recordJoinFail(peer) {
	const now = Date.now();
	peer.joinFails = prune(peer.joinFails, now);
	peer.joinFails.push(now);
	if (peer.ip) {
		if (ipJoinFails.size > 4096) {
			for (const [ip, stamps] of ipJoinFails) {
				const kept = prune(stamps, now);
				if (kept.length) {
					ipJoinFails.set(ip, kept);
				} else {
					ipJoinFails.delete(ip);
				}
			}
		}
		const stamps = prune(ipJoinFails.get(peer.ip) || [], now);
		stamps.push(now);
		ipJoinFails.set(peer.ip, stamps);
	}
	if (peer.joinFails.length >= MAX_JOIN_FAILS_PER_PEER) {
		peer.joinBlockedUntil = now + JOIN_BLOCK_MS;
	}
}

function handleControl(peer, payload) {
	let message;
	try {
		message = JSON.parse(payload.toString('utf8'));
	} catch (e) {
		sendControl(peer, { type: 'error', message: 'Invalid JSON' });
		return;
	}
	if (!message || typeof message !== 'object') {
		sendControl(peer, { type: 'error', message: 'Invalid JSON' });
		return;
	}
	const type = String(message.type || '');
	const name = String(message.player_name || 'Player').slice(0, 24);
	const token = String(message.token || '').slice(0, 64);
	debug(`[RECV CONTROL] peer=${peer.id || '?'} type=${type}`, message);

	if (type === 'create_room') {
		if (peer.room) {
			sendControl(peer, { type: 'error', message: 'Already in room' });
			return;
		}
		if (rooms.size >= MAX_ROOMS) {
			log(`[ROOM LIMIT] reject create_room: rooms=${rooms.size}`);
			sendControl(peer, { type: 'error', message: 'Server full' });
			return;
		}
		const code = generateRoomCode();
		const room = { code, host: peer, clients: new Set(), pending: new Set(), lastActive: Date.now(), stats: newRoomStats() };
		rooms.set(code, room);
		Object.assign(peer, { room, role: 'host', id: 1, name, token, admitted: true, caps: parseCaps(message.caps) });
		log(`[${code}] created by ${name}; host peer_id=1`);
		sendControl(peer, Object.assign({ type: 'room_created', room_code: code, peer_id: 1 }, capsField(peer)));
		return;
	}

	if (type === 'quick_match') {
		if (peer.room) {
			sendControl(peer, { type: 'error', message: 'Already in room' });
			return;
		}
		const game = String(message.game || '');
		if (!/^[A-Za-z0-9_./-]{1,40}$/.test(game)) {
			sendControl(peer, { type: 'error', message: 'Invalid game' });
			return;
		}
		const max = Math.max(2, Math.min(MAX_PLAYERS_PER_ROOM, 1 + MAX_CLIENTS_PER_ROOM, Math.floor(Number(message.max)) || MAX_PLAYERS_PER_ROOM));
		let best = null;
		for (const room of rooms.values()) {
			const n = 1 + room.clients.size + room.pending.size;
			if (room.quick !== game || !room.open || !room.host || n >= room.max) {
				continue;
			}
			if (!best || n > best.n || (n === best.n && room.created < best.room.created)) {
				best = { room, n };
			}
		}
		if (best) {
			const room = best.room;
			Object.assign(peer, { room, role: 'client', id: allocPeerId(room), name, token, admitted: false, caps: parseCaps(message.caps) });
			room.pending.add(peer);
			const others = roomPeers(room).filter((p) => p.id !== peer.id).map((p) => ({ peer_id: p.id, name: p.name || '' }));
			log(`[${room.code}] quick match: ${name} joins (${game})`);
			sendControl(peer, Object.assign({ type: 'join_prepared', room_code: room.code, peer_id: peer.id, peers: others, quick: true }, capsField(peer)));
			return;
		}
		if (rooms.size >= MAX_ROOMS) {
			log(`[ROOM LIMIT] reject quick_match: rooms=${rooms.size}`);
			sendControl(peer, { type: 'error', message: 'Server full' });
			return;
		}
		const code = generateRoomCode();
		const room = { code, host: peer, clients: new Set(), pending: new Set(), lastActive: Date.now(), stats: newRoomStats(), quick: game, open: true, max, created: Date.now() };
		rooms.set(code, room);
		Object.assign(peer, { room, role: 'host', id: 1, name, token, admitted: true, caps: parseCaps(message.caps) });
		log(`[${code}] quick match room for ${game} created by ${name}; host peer_id=1`);
		sendControl(peer, Object.assign({ type: 'room_created', room_code: code, peer_id: 1, quick: true }, capsField(peer)));
		return;
	}

	if (type === 'room_open') {
		if (!peer.room || peer.room.host !== peer) {
			sendControl(peer, { type: 'error', message: 'room_open from a client' });
			return;
		}
		peer.room.open = !!message.open && !!peer.room.quick;
		return;
	}

	if (type === 'join_room') {
		if (peer.room) {
			sendControl(peer, { type: 'error', message: 'Already in room' });
			return;
		}
		const block = joinBlockReason(peer);
		if (block) {
			log(`[JOIN LIMIT] reject join_room ip=${peer.ip || '-'} reason=${block}`);
			sendControl(peer, { type: 'error', message: 'Too many join attempts' });
			if (block === 'peer') {
				closePeer(peer);
			}
			return;
		}
		const code = String(message.room_code || '').trim().toUpperCase();
		const room = rooms.get(code);
		if (!room || !room.host) {
			recordJoinFail(peer);
			sendControl(peer, { type: 'error', message: 'Room not found' });
			return;
		}
		// Same token = the same player reconnecting: drop the stale connection first.
		if (token) {
			for (const old of allPeers(room)) {
				if (old.token === token && old !== room.host) {
					log(`[REJOIN] replacing stale peer=${old.id} room=${code}`);
					removePeer(old);
					closePeer(old);
				}
			}
		}
		const maxClients = Math.min(MAX_CLIENTS_PER_ROOM, MAX_PLAYERS_PER_ROOM - 1);
		if (room.clients.size + room.pending.size >= maxClients) {
			sendControl(peer, { type: 'error', message: 'Room full' });
			return;
		}
		Object.assign(peer, { room, role: 'client', id: allocPeerId(room), name, token, admitted: false, caps: parseCaps(message.caps) });
		room.pending.add(peer);
		const others = roomPeers(room).filter((p) => p.id !== peer.id).map((p) => ({ peer_id: p.id, name: p.name || '' }));
		sendControl(peer, Object.assign({ type: 'join_prepared', room_code: code, peer_id: peer.id, peers: others }, capsField(peer)));
		return;
	}

	if (type === 'client_ready') {
		if (!peer.room || peer.role !== 'client') {
			sendControl(peer, { type: 'error', message: 'client_ready before join_room' });
			return;
		}
		if (peer.admitted) {
			return;
		}
		const room = peer.room;
		// Members admitted while this client was pending must be known before it is admitted.
		roomPeers(room).forEach((p) => p !== peer && sendControl(peer, { type: 'peer_pending', peer_id: p.id, name: p.name }));
		room.pending.delete(peer);
		room.clients.add(peer);
		peer.admitted = true;
		sendControl(peer, { type: 'join_admitted' });
		roomPeers(room).forEach((p) => p !== peer && sendControl(p, { type: 'peer_pending', peer_id: peer.id, name: peer.name }));
		log(`[${room.code}] ${peer.name} admitted as peer ${peer.id}`);
		return;
	}

	if (type === 'peer_admitted') {
		return; // informational
	}

	if (type === 'leave_room') {
		removePeer(peer);
		return;
	}

	sendControl(peer, { type: 'error', message: `Unknown message: ${type}` });
}

// ---------------------------------------------------------------- connections

function handleUpgrade(req, socket, head) {
	const key = req.headers['sec-websocket-key'];
	if (!key || String(req.headers.upgrade || '').toLowerCase() !== 'websocket') {
		socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
		return;
	}
	const accept = crypto.createHash('sha1').update(key + WS_GUID).digest('base64');
	socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n'
		+ `Sec-WebSocket-Accept: ${accept}\r\n\r\n`);
	socket.setNoDelay(true);

	if (peers.size >= MAX_TOTAL_CLIENTS) {
		log(`[SERVER LIMIT] reject connection: peers=${peers.size}`);
		socket.end(encodeFrame(OP_TEXT, Buffer.from(JSON.stringify({ type: 'error', message: 'Server full' }))));
		return;
	}

	const forwarded = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
	const peer = {
		socket,
		room: null,
		role: '',
		id: 0,
		name: '',
		token: '',
		admitted: false,
		buffer: head && head.length ? Buffer.from(head) : Buffer.alloc(0),
		lastSeen: Date.now(),
		connectedAt: Date.now(),
		frameStarted: 0,
		overSince: 0,
		ip: (attachOptions.trustProxy && forwarded) || socket.remoteAddress || '',
		joinFails: [],
		joinBlockedUntil: 0,
		caps: new Set(),
		rtt: -1,
	};
	peers.add(peer);
	debug(`[CONNECT] ${peer.ip}`);

	let closed = false;
	const finish = () => {
		if (closed) {
			return;
		}
		closed = true;
		peers.delete(peer);
		debug(`[DISCONNECT] peer=${peer.id || '?'} role=${peer.role || '?'}`);
		removePeer(peer);
		socket.destroy();
	};

	const onData = (chunk) => {
		peer.lastSeen = Date.now();
		if (peer.buffer.length + chunk.length > MAX_BUFFER_BYTES) {
			throw new Error('receive buffer too large');
		}
		peer.buffer = peer.buffer.length ? Buffer.concat([peer.buffer, chunk]) : chunk;
		if (!peer.frameStarted) {
			peer.frameStarted = Date.now();
		}
		for (;;) {
			const frame = parseFrame(peer);
			if (!frame) {
				break;
			}
			peer.frameStarted = peer.buffer.length ? Date.now() : 0;
			const { opcode, payload } = frame;
			if (opcode === OP_CLOSE) {
				send(peer, OP_CLOSE, payload);
				finish();
				return;
			}
			if (opcode === OP_PING) {
				send(peer, OP_PONG, payload);
			} else if (opcode === OP_PONG) {
				// lastSeen already updated
				if (payload.length === 9 && payload[0] === RTT_PROBE_TAG) {
					onRttProbe(peer, payload);
				}
			} else if (opcode === OP_TEXT) {
				handleControl(peer, payload);
			} else if (opcode === OP_BINARY || opcode === OP_CONT) {
				routePacket(peer, payload);
			}
			if (closed) {
				return;
			}
		}
	};

	socket.on('data', (chunk) => {
		try {
			onData(chunk);
		} catch (err) {
			debug(`[PROTOCOL ERROR] ${err.message}`);
			finish();
		}
	});
	socket.on('error', finish);
	socket.on('close', finish);
	if (peer.buffer.length) {
		socket.emit('data', Buffer.alloc(0));
	}
}

// Idle, half-open and slow-handshake connections; inactive rooms.
let timersStarted = false;
function startTimers() {
	if (timersStarted) {
		return;
	}
	timersStarted = true;
	setInterval(() => {
		const now = Date.now();
		for (const peer of peers) {
			if (now - peer.lastSeen > PEER_TIMEOUT_MS
				|| (!peer.room && now - peer.connectedAt > JOIN_TIMEOUT_MS)
				|| (peer.frameStarted && now - peer.frameStarted > FRAME_TIMEOUT_MS)) {
				debug(`[TIMEOUT] peer=${peer.id || '?'}`);
				peer.socket.destroy();
			}
		}
	}, 1000).unref();
	setInterval(() => peers.forEach((p) => send(p, OP_PING, Buffer.alloc(0))), HEARTBEAT_MS).unref();
	setInterval(() => peers.forEach((p) => p.room && p.caps.size && sendRttProbe(p)), RTT_PROBE_MS).unref();
	if (STATS) {
		setInterval(logRoomStats, STATS_INTERVAL_MS).unref();
	}
	setInterval(() => {
		const now = Date.now();
		for (const room of [...rooms.values()]) {
			if (now - room.lastActive > ROOM_TIMEOUT_MS) {
				allPeers(room).forEach((p) => p.socket.destroy());
				rooms.delete(room.code);
			}
		}
	}, 30000).unref();
}

let attachOptions = { trustProxy: false };

/**
 * Serves the relay on an existing http(s) server.
 * @param {http.Server} server
 * @param {object} [opts]
 * @param {string} [opts.path] only upgrades to this URL path are taken (others are
 *     left to other listeners); omit to take all
 * @param {boolean} [opts.trustProxy] use X-Forwarded-For for per-IP join limits
 * @param {function(http.IncomingMessage): (boolean|Promise<boolean>)} [opts.authorize]
 *     called before the handshake; false answers 401 (e.g. require a signed-in user)
 */
function attach(server, opts = {}) {
	attachOptions = { trustProxy: !!opts.trustProxy };
	const path = opts.path ? opts.path.replace(/\/+$/, '') : null;
	server.on('upgrade', (req, socket, head) => {
		const pathname = new URL(req.url, 'http://x').pathname.replace(/\/+$/, '');
		if (path !== null && pathname !== path) {
			if (server.listenerCount('upgrade') === 1) {
				socket.destroy(); // nobody else handles WebSocket upgrades
			}
			return;
		}
		if (!opts.authorize) {
			handleUpgrade(req, socket, head);
			return;
		}
		Promise.resolve()
			.then(() => opts.authorize(req))
			.then((ok) => {
				if (socket.destroyed) {
					return;
				}
				if (ok) {
					handleUpgrade(req, socket, head);
				} else {
					socket.end('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
				}
			}, () => socket.destroy());
	});
	startTimers();
	return server;
}

module.exports = { attach, stats: () => ({ rooms: rooms.size, peers: peers.size }) };

if (require.main === module) {
	const port = Number(process.argv[2]) || env('PORT', 7716);
	const host = process.env.RELAY_BIND_ADDRESS || '0.0.0.0';
	const server = http.createServer((req, res) => {
		res.writeHead(200, { 'Content-Type': 'text/plain' }).end('Enter The Nyangeon relay is running.\n');
	});
	attach(server, { trustProxy: /^(1|true|yes|on)$/i.test(process.env.TRUST_PROXY || '') });
	server.listen(port, host, () => log(`Relay server listening on ws://${host}:${port}`));
}
