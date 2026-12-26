// Arcade kart physics. Units are metres and seconds. The kart state is (speed along heading, lateral slip) on the
// ground plane, which makes handling predictable on slopes while still allowing drifts.
import * as THREE from '../assets/vendor/three.module.min.js';

export const T = {
  vmax: 41,          // top speed on road (m/s, about 145 km/h like the original KartStats)
  // from the original KartStats (km/h per second -> m/s^2): acceleration 45, brakeForce 50, frictionGrass 40
  acc: 20,           // 45 km/h/s = 12.5 m/s^2 at launch; scaled up because acceleration here tapers towards top speed
  brake: 14,
  grassDrag: 11,
  reverse: 9,
  coast: 3.2,
  offroadMul: 0.62,  // top speed on grass vs road (90 / 145)
  gravity: 34,
  radius: 0.8,
  bodyLift: 0.55,    // collision sphere centre above the feet
  stepOffset: 0.5,   // PlayerKart's CharacterController: obstacles lower than this are stepped over
  skin: 0.08,        // ...give or take its skin width (Unity's default), so a kerb of exactly 0.5 m is climbed too
  originLift: 0.2,   // ...and its capsule (centre 0.8, height 2, radius 0.8) holds the kart's origin this far above the ground
  boostMul: 1.32,
  driftLevels: [0.85, 1.8, 2.9],
  driftBoost: [0.55, 1.05, 1.6],
};
// KartStats, the reference the numbers above were tuned against; other vehicles scale from it
const REF = { top: 145, grass: 90, acc: 45, brake: 50 };

// BunnyBehaviour's steering curve: how the bunny pulls at the wheel over its 3 seconds (time 0-1, value; times 4 in the game)
const GRAB_T = 3, GRAB = [[0, 0], [0.143, 0.651], [0.236, -0.91], [0.358, -0.116], [0.546, -0.782], [0.587, 0.701], [0.677, 0.419], [0.784, -0.88], [0.87, 0.306], [1, 0]];
const grabSteer = (u) => { let i = 1; while (i < GRAB.length - 1 && u > GRAB[i][0]) i++; const a = GRAB[i - 1], b = GRAB[i]; return 4 * (a[1] + (b[1] - a[1]) * (u - a[0]) / (b[0] - a[0])); };

const UP = new THREE.Vector3(0, 1, 0);
const _fwd = new THREE.Vector3(), _right = new THREE.Vector3(), _v = new THREE.Vector3(), _n = new THREE.Vector3(), _c = new THREE.Vector3(), _tmp = new THREE.Vector3();
const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);

export class Kart {
  constructor(id, opts = {}) {
    this.id = id;
    this.charId = opts.charId || 'reimu';
    this.name = opts.name || id;
    this.isPlayer = !!opts.isPlayer;
    this.speedScale = opts.speedScale ?? 1;
    this.pos = new THREE.Vector3();
    this.vel = new THREE.Vector3();
    this.up = new THREE.Vector3(0, 1, 0);
    this.normal = new THREE.Vector3(0, 1, 0);
    this.yaw = 0;
    this.speed = 0; this.lat = 0;
    this.grounded = false;
    this.surface = 0;
    this.drift = { on: false, dir: 0, t: 0, level: 0, armed: false };
    this.boost = 0; this.boostMul = 1;
    this.star = 0; this.spin = 0; this.spinTotal = 1; this.spinAngle = 0;
    this.invuln = 0;
    this.hold = 0;             // frozen at spawn / after respawn
    this.fallT = 0;            // >0 while "falling out of the world" before respawning
    this.item = null; this.itemT = 0; this.itemUsed = {}; this.chain = null; this.shield = null; this.slash = 0; this.frozen = 0; this.frogT = 0; this.reversed = 0; this.itemLock = 0; this.useN = 0;
    this.lap = 0; this.cpNext = 0; this.finished = false; this.finishTime = 0; this.lapStart = 0; this.lapTimes = []; this.best = Infinity;
    this.wp = 0; this.progress = 0; this.rank = 1; this.wrongWay = 0;
    this.lastCp = -1; this.respawnPoint = new THREE.Vector3(); this.respawnYaw = 0;
    this.bump = 0; this.events = [];
    this.cheatMul = 1; this.god = false;   // admin cheats (js/admin.js): speed multiplier, invincible
    this.steerVis = 0; this.roll = 0; this.hop = 0; this.turn = 0;
    this.lastPos = new THREE.Vector3();
    this.applyStats(null, null);
  }

  /** VehicleStats of the racer's vehicle (km/h, like the original) and the Custom Race modifiers (fractions) */
  applyStats(s, custom) {
    const c = custom || {};
    const top = (s && s._topSpeed) || REF.top, grass = (s && s._topSpeedGrass) || REF.grass;
    this.topKmh = top * (c.topSpeed ?? 1);                  // SpeedometerUI fills against this
    this.vmax = this.topKmh / 3.6;
    this.offroad = clamp(grass / top, 0.3, 1);
    this.accMul = ((s && s._acceleration) || REF.acc) / REF.acc * (c.accel ?? 1);
    this.brakeMul = ((s && s._brakeForce) || REF.brake) / REF.brake;
    this.coastMul = c.friction ?? 1;
    this.steerMul = c.steering ?? 1;
    this.gravMul = c.gravity ?? 1;
    // VehicleCharacter's turn values (VehicleStats; _turnLowMult is the PlayerKart prefab's): they drive `turn` below
    this.ts = { force: (s && s._turnForce) ?? 90, low: 0.5, max: (s && s._turnMax) ?? 25, friction: (s && s._turnFriction) ?? 110, auto: (s && s._driftAutoIntensity) ?? 90, gain: (s && s._driftSteerGain) ?? 0 };
  }

  /**
   * VehicleCharacter._currentTurn (degrees, + = right), updated as the original's Update does: it falls back towards 0
   * at _turnFriction when not steering (or steering against it), a drift pushes it at _driftAutoIntensity, and
   * steering adds _turnForce up to |wishTurn| * (_turnMax + slow-speed extra + drift gain). Here only the race camera
   * reads it (its drift swing); the kart's own steering is this port's model.
   */
  updateTurn(dt, wish) {
    const ts = this.ts, kmh = this.speed * 3.6;
    const driftX = this.drift.on ? -this.drift.dir : 0;          // _driftXDir: +1 drifting to the right
    const delta = wish * (this.speed < -0.5 ? -1 : 1) * ts.force * dt;
    const low = ts.low * ts.max * (1 - clamp(kmh / 15, 0, 1));
    let ct = this.turn;
    if (wish === 0 || Math.abs(ct) > Math.abs(ct + delta)) {
      const f = ts.friction * dt;
      ct = f >= Math.abs(ct) ? 0 : ct - Math.sign(ct) * f;
    }
    ct += ts.auto * dt * driftX;
    const lim = clamp(Math.abs(wish), 0, 1) * (ts.max + low + Math.abs(driftX) * ts.gain);
    const grows = Math.abs(ct + delta) - Math.abs(ct) > 0;
    if (lim > Math.abs(ct + delta)) ct += delta;
    if (grows && Math.abs(ct) > lim) ct = (ct >= 0 ? 1 : -1) * lim;
    this.turn = ct;
  }

  place(p, yaw) {
    this.pos.copy(p); this.lastPos.copy(p); this.vel.set(0, 0, 0); this.yaw = yaw; this.speed = 0; this.lat = 0; this.grounded = false;
    this.up.set(0, 1, 0); this.normal.set(0, 1, 0);
    this.drift.on = false; this.drift.t = 0; this.drift.level = 0; this.boost = 0; this.spin = 0; this.star = 0; this.fallT = 0; this.hop = 0; this.turn = 0;
    this.respawnPoint.copy(p); this.respawnYaw = yaw;
  }

  respawn() {
    this.place(this.respawnPoint, this.respawnYaw);
    this.invuln = 2.2; this.hold = 0.8;
    this.events.push('respawn');
  }

  forward(out = _fwd) {
    out.set(Math.sin(this.yaw), 0, Math.cos(this.yaw));
    out.addScaledVector(this.normal, -out.dot(this.normal));
    return out.normalize();
  }

  get maxSpeed() { return this.vmax * this.speedScale * this.cheatMul; }

  giveBoost(t, mul = T.boostMul) { this.boost = Math.max(this.boost, t); this.boostMul = mul; this.events.push('boost'); }
  hit(time = 1.3) {
    if (this.invuln > 0 || this.star > 0 || this.god) return false;
    this.spin = time; this.spinTotal = time; this.invuln = time + 0.9;
    this.drift.on = false; this.drift.t = 0; this.boost = 0;
    this.speed *= 0.3; this.lat = 0;
    this.events.push('hit');
    return true;
  }

  update(dt, inp, world) {
    this.events.length = 0;
    this.lastPos.copy(this.pos);
    if (this.invuln > 0) this.invuln -= dt;
    if (this.star > 0) this.star -= dt;
    if (this.boost > 0) { this.boost -= dt; if (this.boost <= 0) this.boostMul = 1; }
    if (this.hold > 0) { this.hold -= dt; this.vel.set(0, 0, 0); this.speed = 0; this.lat = 0; this.updateGround(world, dt, true); return; }
    if (this.fallT > 0) { this.fallT -= dt; this.vel.y -= T.gravity * this.gravMul * dt; this.pos.addScaledVector(this.vel, dt); if (this.fallT <= 0) this.respawn(); return; }

    if (this.frozen > 0) inp = { steer: 0, accel: 0, brake: 0.9, drift: false };
    const spinning = this.spin > 0;
    if (spinning) {
      this.spin -= dt;
      this.spinAngle = (this.spin > 0 ? (1 - this.spin / this.spinTotal) : 1) * Math.PI * 4;
      inp = { steer: 0, accel: 0, brake: 0, drift: false };
    } else {
      this.spinAngle = 0;
      // Reisen's Insanity reverses the steering; a bunny on board pulls the wheel left and right
      if (this.reversed > 0 || this.frogT > 0) {
        let s = inp.steer || 0; if (this.reversed > 0) s = -s;
        if (this.frogT > 0) s = clamp(s + grabSteer(clamp(1 - this.frogT / GRAB_T, 0, 1)), -1, 1);
        inp = { ...inp, steer: s };
      }
    }

    // ---------- ground contact ----------
    const probeDown = this.grounded ? 0.55 + Math.abs(this.speed) * dt * 0.9 : Math.max(0, -this.vel.y * dt) + 0.04;
    const g = world.ground(this.pos.x, this.pos.y, this.pos.z, 0.6, probeDown);
    const wasGrounded = this.grounded;
    if (g.found && (this.grounded || this.vel.y <= 0.5 || g.y > this.pos.y - 0.02)) {
      this.grounded = true; this.surface = g.tag;
      this.normal.set(g.nx, g.ny, g.nz);
      this.pos.y = g.y;
      if (!wasGrounded) {      // landing
        const hs = Math.hypot(this.vel.x, this.vel.z);
        this.forward(_fwd); _right.crossVectors(_fwd, UP).normalize();
        this.speed = this.vel.x * _fwd.x + this.vel.z * _fwd.z;
        this.lat = this.vel.x * _right.x + this.vel.z * _right.z;
        if (this.vel.y < -9) { this.events.push('land'); this.speed *= 0.97; }
        this.vel.y = 0;
        this.hop = 0;
      }
    } else {
      if (this.grounded) { // leaving the ground: keep the slope velocity
        this.forward(_fwd); _right.crossVectors(_fwd, UP).normalize();
        this.vel.copy(_fwd).multiplyScalar(this.speed).addScaledVector(_right, this.lat);
      }
      this.grounded = false; this.surface = 0;
    }

    // ---------- driving ----------
    const off = (this.surface & 1) ? this.offroad : 1;
    let vmax = this.maxSpeed * off * (this.boost > 0 ? this.boostMul : 1) * (this.star > 0 ? 1.12 : 1);
    if (this.grounded) {
      let speed = this.speed;
      if (inp.accel > 0.01) {
        if (speed < vmax && vmax > 0) {             // (vmax is 0 when the rivals' speed cheat stops them)
          const k = 1 - Math.max(0, speed) / vmax;
          speed += T.acc * this.accMul * this.cheatMul * (0.3 + 0.7 * k) * inp.accel * dt * (this.boost > 0 ? 2.4 : 1) * (off < 1 ? 0.8 : 1);
        } else speed -= (speed - vmax) * Math.min(1, 2.2 * dt);
      } else if (speed > vmax) speed -= (speed - vmax) * Math.min(1, 2.2 * dt);
      if (inp.brake > 0.01) {
        if (speed > 0.6) speed -= T.brake * this.brakeMul * inp.brake * dt;
        else speed = Math.max(speed - T.acc * 0.6 * inp.brake * dt, -T.reverse);
      }
      if (inp.accel <= 0.01 && inp.brake <= 0.01) speed -= Math.sign(speed) * Math.min(Math.abs(speed), T.coast * this.coastMul * dt);
      if (off < 1 && speed > vmax) speed -= Math.min(speed - vmax, T.grassDrag * dt) + (speed - vmax) * Math.min(1, 2 * dt);
      // slopes speed a kart up downhill and never slow it uphill (VehicleCharacter.Update clamps the slope's part at 0)
      this.forward(_fwd);
      if (_fwd.y < 0 || speed < 0) speed -= _fwd.y * T.gravity * this.gravMul * 0.5 * dt;
      // drift hop/arming
      const d = this.drift;
      if (inp.drift && !d.on && !spinning && speed > 10) {
        if (!d.armed) { this.hop = 1; d.armed = true; this.vel.y = 0; }
        if (Math.abs(inp.steer) > 0.25) { d.on = true; d.dir = -Math.sign(inp.steer); d.t = 0; d.level = 0; }
      }
      if (!inp.drift) {
        if (d.on) { // release
          if (d.level > 0) { this.giveBoost(T.driftBoost[d.level - 1], 1.28); speed = Math.max(speed, Math.min(vmax * 1.1, speed + 4)); }
          d.on = false; d.t = 0; d.level = 0;
        }
        d.armed = false;
      }
      if (d.on) {
        if (speed < 8 || spinning) { d.on = false; d.t = 0; d.level = 0; }
        else {
          d.t += dt * (0.8 + 0.4 * clamp(-inp.steer * d.dir * 0.5 + 0.5, 0, 1));
          const lv = d.t > T.driftLevels[2] ? 3 : d.t > T.driftLevels[1] ? 2 : d.t > T.driftLevels[0] ? 1 : 0;
          if (lv !== d.level) { d.level = lv; if (lv > 0) this.events.push('driftlevel'); }
        }
      }
      // steering
      const sy = -inp.steer;                          // + = turn left (yaw increases)
      const sf = clamp(Math.abs(speed) / 5, 0, 1);
      let yawRate;
      if (d.on) {
        const rel = sy * d.dir;                      // +1 steering into the drift
        yawRate = d.dir * (1.2 + 0.55 * rel) * this.steerMul;
      } else {
        const r = 2.15 - 1.0 * clamp(Math.abs(speed) / this.vmax, 0, 1);
        yawRate = sy * r * sf * (speed < -0.5 ? -1 : 1) * (off < 1 ? 0.92 : 1) * this.steerMul;
      }
      if (spinning) yawRate = 0;
      else if (this.cheatMul > 1) yawRate *= Math.sqrt(this.cheatMul);
      this.yaw += yawRate * dt;
      this.steerVis += (inp.steer - this.steerVis) * Math.min(1, 12 * dt);
      // lateral slip
      let latTarget = 0, k = 11;
      if (d.on) { latTarget = d.dir * speed * (0.36 + 0.1 * (-inp.steer * d.dir * 0.5 + 0.5)); k = 4; }
      this.lat += (latTarget - this.lat) * (1 - Math.exp(-k * dt));
      this.speed = speed;
      // world velocity (tangent to the ground)
      this.forward(_fwd); _right.crossVectors(_fwd, UP); _right.addScaledVector(this.normal, -_right.dot(this.normal)).normalize();
      this.vel.copy(_fwd).multiplyScalar(this.speed).addScaledVector(_right, this.lat);
      this.hop = Math.max(0, this.hop - dt * 5);
    } else {
      // airborne
      this.vel.y -= T.gravity * this.gravMul * dt;
      if (this.vel.y < -60) this.vel.y = -60;
      this.yaw += -inp.steer * 0.7 * dt;
      this.drift.armed = !!inp.drift;
      this.normal.lerp(UP, Math.min(1, 3 * dt)).normalize();
    }

    this.updateTurn(dt, spinning ? 0 : inp.steer || 0);

    // ---------- move ----------
    this.pos.addScaledVector(this.vel, dt);

    // ---------- walls ----------
    _c.copy(this.pos); _c.y += T.bodyLift;
    if (world.wall(_c, T.radius, _n, this.pos.y + T.stepOffset + T.skin)) {
      this.pos.x = _c.x; this.pos.z = _c.z; this.pos.y = Math.max(this.pos.y, _c.y - T.bodyLift);
      const vn = this.vel.x * _n.x + this.vel.z * _n.z;      // <0 when driving into the wall
      if (vn < 0) {
        const hs = Math.hypot(this.vel.x, this.vel.z) || 1;
        const head = clamp(-vn / hs, 0, 1);
        this.vel.x -= _n.x * vn * 1.25; this.vel.z -= _n.z * vn * 1.25;
        if (this.grounded) {
          this.forward(_fwd); _right.crossVectors(_fwd, UP).normalize();
          this.speed = (this.vel.x * _fwd.x + this.vel.z * _fwd.z) * (1 - 0.45 * head);
          this.lat = (this.vel.x * _right.x + this.vel.z * _right.z);
          // glance off: nudge heading along the wall
          const cross = _fwd.x * _n.z - _fwd.z * _n.x;
          this.yaw += clamp(cross, -1, 1) * head * 0.35;
        } else { this.vel.multiplyScalar(0.8); }
        if (-vn > 6) { this.bump = 1; this.events.push('bump'); }
        if (this.drift.on && head > 0.3) { this.drift.on = false; this.drift.t = 0; this.drift.level = 0; }
      }
    }

    // ---------- ground follow after moving ----------
    if (this.grounded) {
      const g2 = world.ground(this.pos.x, this.pos.y + 0.2, this.pos.z, 0.55, 0.9 + Math.abs(this.speed) * dt * 0.9);
      if (g2.found) { this.pos.y = g2.y; this.normal.set(g2.nx, g2.ny, g2.nz); this.surface = g2.tag; }
      else { this.grounded = false; this.forward(_fwd); }
    }
    // visual up vector
    this.up.lerp(this.grounded ? this.normal : UP, Math.min(1, (this.grounded ? 12 : 2.5) * dt)).normalize();
    if (this.bump > 0) this.bump = Math.max(0, this.bump - dt * 4);
  }

  updateGround(world, dt, snap) {
    const g = world.ground(this.pos.x, this.pos.y + 1, this.pos.z, 0.5, 4);
    if (g.found) { this.pos.y = g.y; this.normal.set(g.nx, g.ny, g.nz); this.grounded = true; this.surface = g.tag; }
    this.up.lerp(this.normal, Math.min(1, 10 * dt)).normalize();
  }
}
