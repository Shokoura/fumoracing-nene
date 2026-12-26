// Kart physics, after the original's VehicleCharacter.Update. Units are metres and seconds. The kart state is (speed along
// heading, lateral slip) on the ground plane, which makes handling predictable on slopes while still allowing drifts.
import * as THREE from '../assets/vendor/three.module.min.js';

/**
 * How fast this port runs, next to the original (1 = the same). The original's numbers are metres (and degrees) per second:
 * every speed is multiplied by it, and every rate of change, so a kart takes the same line through a bend, only sooner.
 */
export const SPEED = 1.2;
// PlayerRacingController.OnAccelerate and AIController give the kart half throttle at most, so it drives at half of its
// VehicleStats _topSpeed: KartStats' 145 is 72.5 m/s on the road (the original's speedometer shows 73) and 45 on grass
const THROTTLE = 0.5;
const DEG = Math.PI / 180;

export const T = {
  reverse: 12,
  gravity: 25 * SPEED * SPEED,   // PlayerKart's _gravity (jumps keep their length)
  radius: 0.8,
  bodyLift: 0.55,    // collision sphere centre above the feet
  stepOffset: 0.5,   // PlayerKart's CharacterController: obstacles lower than this are stepped over
  skin: 0.08,        // ...give or take its skin width (Unity's default), so a kerb of exactly 0.5 m is climbed too
  originLift: 0.2,   // ...and its capsule (centre 0.8, height 2, radius 0.8) holds the kart's origin this far above the ground
  slopeLimit: 65 * DEG,
  crash: 20 * SPEED, crashFade: 6 * SPEED, crashEvery: 0.1,   // _crashFactor, _forceFriction: karts bounce off each other
  driftLevels: [0.85, 1.8, 2.9],
  driftBoost: [0.55, 1.05, 1.6],
};
// KartStats (VehicleStats), for racers without their own
const KART = { _topSpeed: 145, _topSpeedGrass: 90, _acceleration: 45, _brakeForce: 50, _friction: 2, _frictionGrass: 40, _smooth: 3,
  _turnForce: 125, _turnMax: 25, _turnFriction: 160, _turnLoseSpeed: 45, _driftAutoIntensity: 90, _driftSteerGain: 4, _driftSpeedGain: 15,
  _slopeSpeedGain: 25, _slopeAccelGain: 25, _gravityOverride: 0 };

// BunnyBehaviour's steering curve: how the bunny pulls at the wheel over its 3 seconds (time 0-1, value; times 4 in the game)
const GRAB_T = 3, GRAB = [[0, 0], [0.143, 0.651], [0.236, -0.91], [0.358, -0.116], [0.546, -0.782], [0.587, 0.701], [0.677, 0.419], [0.784, -0.88], [0.87, 0.306], [1, 0]];
const grabSteer = (u) => { let i = 1; while (i < GRAB.length - 1 && u > GRAB[i][0]) i++; const a = GRAB[i - 1], b = GRAB[i]; return 4 * (a[1] + (b[1] - a[1]) * (u - a[0]) / (b[0] - a[0])); };

const DRIFT_BOOST = 40;   // this port's drift boost, on top of the vehicle's _topSpeed (Power, the item, gives 50)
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
    this.boost = 0; this.boostMul = 1; this.boostAcc = 0;
    this.pushX = 0; this.pushZ = 0; this.crashT = 0;   // knocked aside by another kart (m/s, fades)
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

  /** VehicleStats of the racer's vehicle and the Custom Race modifiers (fractions) */
  applyStats(s, custom) {
    const c = custom || {}, v = (n) => (s && s[n] != null ? s[n] : KART[n]);
    this.top = v('_topSpeed');
    this.topKmh = this.top * (c.topSpeed ?? 1) * SPEED;     // SpeedometerUI fills against this
    this.vmax = this.topKmh * THROTTLE;                     // m/s, and the number on the speedometer
    this.offroad = clamp(v('_topSpeedGrass') / this.top, 0.3, 1);
    this.acc = v('_acceleration') * (c.accel ?? 1) * SPEED;
    this.brakeF = (v('_brakeForce') || KART._brakeForce) * SPEED;
    this.friction = v('_friction') * (c.friction ?? 1) * SPEED; this.frictionGrass = v('_frictionGrass') * (c.friction ?? 1) * SPEED;
    this.slopeTop = v('_slopeSpeedGain') * THROTTLE * SPEED; this.slopeAcc = v('_slopeAccelGain') * SPEED;
    this.driftTop = v('_driftSpeedGain') * THROTTLE * SPEED;
    this.steerMul = c.steering ?? 1;
    this.gravMul = (c.gravity ?? 1) * ((v('_gravityOverride') || 25) / 25);
    // VehicleCharacter's turn values (_turnLowMult is the PlayerKart prefab's): they drive `turn` below
    this.ts = { force: v('_turnForce'), low: 0.5, max: v('_turnMax'), friction: v('_turnFriction'), auto: v('_driftAutoIntensity'), gain: v('_driftSteerGain'), lose: v('_turnLoseSpeed') };
    this.turnK = v('_smooth') * DEG * SPEED * this.steerMul;   // heading change (rad/s) per degree of `turn`
    this.yawMax = this.ts.max * this.turnK;                    // rad/s at full lock (KartStats: 90 degrees a second)
    // a drift turns by itself, tighter than the wheels can: steered from `mid - amp` to `mid + amp` (rad/s)
    const most = Math.max(1.2, Math.min(1.5, 1 + this.ts.gain / this.ts.max)) * this.yawMax;
    this.driftMid = most * 0.65; this.driftAmp = most * 0.35;
  }

  /**
   * VehicleCharacter._currentTurn (degrees, + = right), updated as the original's Update does: it falls back towards 0
   * at _turnFriction when not steering (or steering against it), a drift pushes it at _driftAutoIntensity, and
   * steering adds _turnForce up to |wishTurn| * (_turnMax + slow-speed extra + drift gain). The kart turns at `turnK`
   * times it (outside a drift, which has this port's own steering), and the race camera swings with it.
   */
  updateTurn(dt, wish) {
    const ts = this.ts, kmh = Math.abs(this.speed); dt *= SPEED;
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
    this.pushX = this.pushZ = this.crashT = 0;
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

  /** `add`: km/h on top of the vehicle's _topSpeed, `acc`: on top of its _acceleration (the original's units) */
  giveBoost(t, add = 50, acc = 100) { this.boost = Math.max(this.boost, t); this.boostMul = 1 + add / this.top; this.boostAcc = acc * SPEED; this.events.push('boost'); }
  hit(time = 1.3) {
    if (this.invuln > 0 || this.star > 0 || this.god) return false;
    this.spin = time; this.spinTotal = time; this.invuln = time + 0.9;
    this.drift.on = false; this.drift.t = 0; this.boost = 0;
    this.speed *= 0.3; this.lat = 0;
    this.events.push('hit');
    return true;
  }

  update(dt, inp, world) {
    this.lastPos.copy(this.pos);
    if (this.invuln > 0) this.invuln -= dt;
    if (this.star > 0) this.star -= dt;
    if (this.crashT > 0) this.crashT -= dt;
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
        if (this.vel.y < -14) { this.events.push('land'); this.speed *= 0.97; }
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
    const off = this.surface & 1;
    this.forward(_fwd);
    // slopes speed a kart up downhill and never slow it uphill (VehicleCharacter.Update clamps the slope's part at 0)
    const down = clamp(-Math.asin(clamp(_fwd.y, -1, 1)) / T.slopeLimit, 0, 1) * this.gravMul;
    const top = ((this.maxSpeed * (off ? this.offroad : 1) + down * this.slopeTop + (this.drift.on && !off ? this.driftTop : 0) * this.speedScale)
      * (this.boost > 0 ? this.boostMul : 1) * (this.star > 0 ? 1.12 : 1)) * (this.cheatMul > 0 ? 1 : 0);
    if (this.grounded) {
      let speed = this.speed;
      // VehicleCharacter.Update: _currentSpeed moves towards the throttle's share of the top speed at _acceleration; above it
      // (after a boost, or coasting) it only falls by _friction, on grass by _frictionGrass
      const want = top * clamp(inp.accel, 0, 1);
      if (speed < 0) { if (want > 0) speed += this.acc * dt; else if (inp.brake <= 0.01) speed = Math.min(0, speed + this.acc * 0.3 * dt); }
      else if (speed < want) speed = Math.min(want, speed + ((off && this.boost <= 0 ? Math.min(this.acc, this.frictionGrass) : this.acc + (this.boost > 0 ? this.boostAcc : 0)) * Math.max(1, this.cheatMul) + down * this.slopeAcc) * dt);
      else speed = Math.max(want, speed - (off ? this.frictionGrass : this.friction) * dt);
      if (inp.brake > 0.01) {
        if (speed > 0.6) speed = Math.max(0, speed - this.brakeF * inp.brake * dt);
        else speed = Math.max(speed - this.acc * 0.6 * inp.brake * dt, -T.reverse);
      }
      // turning costs speed (_turnLoseSpeed), except in a drift
      if (!this.drift.on && speed > 0) speed -= Math.min(1, Math.abs(this.turn) / this.ts.max) * this.ts.lose * speed / this.top * dt;
      // drift hop/arming
      const d = this.drift;
      if (inp.drift && !d.on && !spinning && speed > 18) {
        if (!d.armed) { this.hop = 1; d.armed = true; this.vel.y = 0; }
        if (Math.abs(inp.steer) > 0.25) { d.on = true; d.dir = -Math.sign(inp.steer); d.t = 0; d.level = 0; }
      }
      if (!inp.drift) {
        if (d.on) { // release
          if (d.level > 0) this.giveBoost(T.driftBoost[d.level - 1], DRIFT_BOOST, 60);
          d.on = false; d.t = 0; d.level = 0;
        }
        d.armed = false;
      }
      if (d.on) {
        if (speed < 14 || spinning) { d.on = false; d.t = 0; d.level = 0; }
        else {
          d.t += dt * (0.8 + 0.4 * clamp(-inp.steer * d.dir * 0.5 + 0.5, 0, 1));
          const lv = d.t > T.driftLevels[2] ? 3 : d.t > T.driftLevels[1] ? 2 : d.t > T.driftLevels[0] ? 1 : 0;
          if (lv !== d.level) { d.level = lv; if (lv > 0) this.events.push('driftlevel'); }
        }
      }
      // steering: Update turns the kart by _smooth * _currentTurn; a drift has its own rate, steered tighter or wider
      this.updateTurn(dt, spinning ? 0 : inp.steer || 0);
      let yawRate;
      if (d.on) yawRate = d.dir * (this.driftMid - this.driftAmp * clamp(inp.steer * d.dir, -1, 1));
      else yawRate = -this.turn * this.turnK * clamp(Math.abs(speed) / 5, 0, 1);
      if (spinning) yawRate = 0;
      else if (this.cheatMul > 1) yawRate *= Math.sqrt(this.cheatMul);
      this.yaw += yawRate * dt;
      this.steerVis += (inp.steer - this.steerVis) * Math.min(1, 12 * dt);
      // lateral slip
      let latTarget = 0, k = 11;
      if (d.on) { latTarget = d.dir * speed * (0.2 + 0.06 * (-inp.steer * d.dir * 0.5 + 0.5)); k = 5; }
      this.lat += (latTarget - this.lat) * (1 - Math.exp(-k * dt));
      this.speed = speed;
      // world velocity (tangent to the ground)
      this.forward(_fwd); _right.crossVectors(_fwd, UP); _right.addScaledVector(this.normal, -_right.dot(this.normal)).normalize();
      this.vel.copy(_fwd).multiplyScalar(this.speed).addScaledVector(_right, this.lat);
      this.hop = Math.max(0, this.hop - dt * 5);
    } else {
      // airborne
      this.vel.y -= T.gravity * this.gravMul * dt;
      if (this.vel.y < -80) this.vel.y = -80;
      this.updateTurn(dt, inp.steer || 0);
      this.yaw += -inp.steer * 0.7 * dt;
      this.drift.armed = !!inp.drift;
      this.normal.lerp(UP, Math.min(1, 3 * dt)).normalize();
    }

    // ---------- move ----------
    this.pos.addScaledVector(this.vel, dt);
    if (this.pushX || this.pushZ) {
      this.pos.x += this.pushX * dt; this.pos.z += this.pushZ * dt;
      const f = Math.exp(-T.crashFade * dt); this.pushX *= f; this.pushZ *= f;
      if (Math.abs(this.pushX) + Math.abs(this.pushZ) < 0.05) this.pushX = this.pushZ = 0;
    }

    // ---------- walls ----------
    _c.copy(this.pos); _c.y += T.bodyLift;
    if (world.wall(_c, T.radius, _n, this.pos.y + T.stepOffset + T.skin)) {
      this.pos.x = _c.x; this.pos.z = _c.z; this.pos.y = Math.max(this.pos.y, _c.y - T.bodyLift);
      const pn = this.pushX * _n.x + this.pushZ * _n.z; if (pn < 0) { this.pushX -= _n.x * pn; this.pushZ -= _n.z * pn; }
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
        if (-vn > 10) { this.bump = 1; this.events.push('bump'); }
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
