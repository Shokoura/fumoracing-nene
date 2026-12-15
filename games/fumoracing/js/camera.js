// The race camera: the original's PlayerCamera (its prefab and the decompiled LateUpdate, FixedUpdate, NextCamera,
// LookBack / LookForward and OnEndedRace), with FPPlayerHiding for the first-person view. Its rig, in Unity's terms:
//
//   PlayerCamera            follows the kart and turns towards its flat heading (towards its flight when airborne)
//    VerticalPivot          pitches with the slope (dips a little while falling)
//     LookBehindPivot       turned 180 degrees while "look behind" is held
//      SpeedPivot           pulled back with speed, swung sideways by drifts
//       Main Camera         local (0, 2.4, -6.5), pitched 6 degrees, field of view from the options (default 60);
//                           a sphere cast pulls it in front of walls; first person (the V key): (0, 0.83, -0.5) from
//                           the fumo, which is then hidden; at the end of the race the Animator plays cameraRaceEnd
//
// Everything is computed in three.js coordinates (Unity's mirrored on X: yaw and roll angles change sign, pitch does
// not). Unity's Lerp clamps t to [0, 1] and Quaternion.Lerp is a normalised lerp.
import * as THREE from '../assets/vendor/three.module.min.js';
import { T } from './kart.js';

const DEG = Math.PI / 180;
const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);
const clamp01 = (x) => (x < 0 ? 0 : x > 1 ? 1 : x);

// PlayerCamera's serialized values
const P = {
  camPos: [0, 2.4, -6.5], camPitch: 6,     // Main Camera
  fpPos: [0, 0.83, -0.5],                  // _firstPersonPosition
  smoothSpeed: 3, ampSpeed: 2, baseSpeed: 150,
  driftAngle: 10, baseDriftAngle: 15, driftSmooth: 2,
  followSpeed: 9999999, turnFollowSpeed: 4, turnVerticalFollowSpeed: 5,
  gravityAmp: 0.25, gravityAngle: 2,
  smoothClip: 24, radius: 0.3, castDist: 6.8,
  fixedDt: 0.02,                           // FixedUpdate (Time.fixedDeltaTime)
};

// cameraRaceEnd (2 s, Main Camera's local position and Euler angles): per curve, segments [t, c0, c1, c2, c3]
// with value = ((c0 x + c1) x + c2) x + c3, x = time - t (Unity's streamed Hermite curves)
const END_CLIP = {
  len: 2,
  px: [[0, 106.49, -57.996, 0, 0], [0.33333, -2.112, 4.752, -3.168, -2.5], [0.83333, -15.255, 15.255, 0, -3.16], [1.5, 0, 0, 0, -0.9]],
  py: [[0, 10.394, -6.8864, 0, 2.4], [0.33333, 0.21266, -0.087291, -1.1263, 2.0198], [0.83333, 2.1602, -1.3696, -1.0541, 1.4614], [1.5, 0, 0, 0, 0.79]],
  pz: [[0, -71.744, 46.852, 0, -6.5], [0.33333, -4.8405, 1.9858, 7.32, -3.9514], [0.83333, -7.9527, 3.696, 5.6755, -0.4], [1.5, 0, 0, 0, 2.67]],
  ey: [[0, -928.04, 618.8, 0, 0], [0.33333, 0.59656, -0.25027, 103.19, 34.384], [0.83333, -233.2, 155.66, 103.39, 85.99], [1.5, 0, 0, 0, 155]],
  ex: 6, ez: 0,
};
function curve(keys, t) {
  let k = keys[0];
  for (const s of keys) if (t >= s[0]) k = s;
  const x = t - k[0];
  return ((k[1] * x + k[2]) * x + k[3]) * x + k[4];
}

const _v = new THREE.Vector3(), _v2 = new THREE.Vector3(), _q = new THREE.Quaternion(), _m = new THREE.Matrix4(), _e = new THREE.Euler();
const Y180 = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI);
const UP = new THREE.Vector3(0, 1, 0);

/** Unity's Quaternion.Lerp: normalised lerp along the shorter arc, t clamped to [0, 1]. */
function nlerp(a, b, t) {
  t = clamp01(t);
  const s = a.x * b.x + a.y * b.y + a.z * b.z + a.w * b.w < 0 ? -1 : 1;
  a.set(a.x + (b.x * s - a.x) * t, a.y + (b.y * s - a.y) * t, a.z + (b.z * s - a.z) * t, a.w + (b.w * s - a.w) * t).normalize();
  return a;
}
/** Quaternion.Euler(x, y, z) in degrees, as a three.js rotation */
function uEuler(x, y, z, out = new THREE.Quaternion()) { return out.setFromEuler(_e.set(x * DEG, -y * DEG, -z * DEG, 'YXZ')); }
/** Quaternion.LookRotation(dir) (up = world up), as a three.js rotation: z = dir, x = up x dir, y = dir x x */
function lookRotation(dir, out) {
  const z = _v.copy(dir).normalize();
  const x = _v2.crossVectors(UP, z);
  if (x.lengthSq() < 1e-10) return out;      // straight up or down: keep the rotation
  x.normalize();
  const y = new THREE.Vector3().crossVectors(z, x);
  return out.setFromRotationMatrix(_m.makeBasis(x, y, z));
}

export class RaceCamera {
  /**
   * @param {THREE.PerspectiveCamera} camera
   * @param {object} race  the Race (its player kart, visuals and collision world)
   * @param {{fov?: number}} o  QualityManager._fov (the options' Field of View, 40-150, default 60)
   */
  constructor(camera, race, o = {}) {
    this.camera = camera; this.race = race; this.k = race.player;
    this.fov = clamp(Math.round(o.fov || 60), 40, 150);
    this.rootPos = new THREE.Vector3(); this.rootQ = new THREE.Quaternion();
    this.vpQ = new THREE.Quaternion();                    // VerticalPivot local rotation
    this.lbQ = new THREE.Quaternion();                    // LookBehindPivot local rotation
    this.spPos = new THREE.Vector3(); this.spQ = new THREE.Quaternion();   // SpeedPivot local position / rotation
    this.camPos = new THREE.Vector3(-P.camPos[0], P.camPos[1], P.camPos[2]); // Main Camera local position
    this.camQ = uEuler(P.camPitch, 0, 0);                 // Main Camera local rotation
    this.desiredZ = P.camPos[2];
    this.fp = false; this.amp = P.ampSpeed; this.smoothV = new THREE.Vector3();
    this.ended = false; this.endT = 0;
    this.fixedT = 0; this.behind = false;
    this.target(this.rootPos, this.rootQ);                // Awake: the camera starts on the kart, facing its way
    const f = _v.set(0, 0, 1).applyQuaternion(this.rootQ); f.y = 0;
    if (f.lengthSq() > 1e-8) lookRotation(f, this.rootQ);
    this.apply();
  }

  /** the kart's transform (PlayerKart: its origin is held 0.2 m above the ground by its CharacterController) */
  target(pos, q) {
    const k = this.k, v = this.race.visuals.get(k);
    pos.copy(k.pos); pos.y += T.originLift;
    if (v) q.copy(v.grp.quaternion);
    else { const f = k.forward(_v); q.setFromRotationMatrix(_m.makeBasis(_v2.crossVectors(k.up, f).normalize(), k.up, f)); }
    return pos;
  }

  /** NextCamera (V): third person <-> first person */
  toggleView() {
    this.fp = !this.fp;
    if (this.fp) { this.camPos.set(-P.fpPos[0], P.fpPos[1], P.fpPos[2]); this.amp = 0; }
    else { this.camPos.set(-P.camPos[0], P.camPos[1], P.camPos[2]); this.amp = P.ampSpeed; }
    this.hideFumo(this.fp);
  }
  /** FPPlayerHiding: the player's fumo is not drawn by the race camera in first person (nor its shadow) */
  hideFumo(on) { const v = this.race.visuals.get(this.k); if (v && v.fumo) v.fumo.visible = !on; }

  /** OnEndedRace: the Animator plays cameraRaceEnd */
  end() { if (this.ended) return; this.ended = true; this.endT = 0; }

  dispose() { this.hideFumo(false); }

  /** FixedUpdate: how far back the camera can go before a wall (layer 9) is behind it */
  cast() {
    const w = this.race.world; if (!w.sphereCast) return;
    // the SpeedPivot's world position, 2.4 m up, cast backwards from the PlayerCamera's heading
    const o = _v.copy(this.spPos).applyQuaternion(_q.copy(this.rootQ).multiply(this.vpQ).multiply(this.lbQ)).add(this.rootPos);
    o.y += P.camPos[1];
    const d = new THREE.Vector3(0, 0, -1).applyQuaternion(this.rootQ);
    const h = w.sphereCast(o, d, P.radius, P.castDist);
    this.desiredZ = h >= 0 ? -h : P.camPos[2];
  }

  update(dt, { behind = false, view = false } = {}) {
    const k = this.k;
    if (view) this.toggleView();
    if (behind !== this.behind) { this.behind = behind; this.lbQ.copy(behind ? Y180 : new THREE.Quaternion()); } // LookBack / LookForward
    this.fixedT += dt;
    if (this.fixedT >= P.fixedDt) { this.fixedT %= P.fixedDt; this.cast(); }
    if (this.ended) this.endT += dt;

    const tPos = this.target(new THREE.Vector3(), _q);
    const fwd = new THREE.Vector3(0, 0, 1).applyQuaternion(_q);
    const flat = new THREE.Vector3(fwd.x, 0, fwd.z);
    const vel = k.vel, vxz = Math.hypot(vel.x, vel.z);

    // the Animator (before LateUpdate): cameraRaceEnd drives Main Camera's local transform once the race is over
    if (this.ended) {
      const t = Math.min(this.endT, END_CLIP.len);
      this.camPos.set(-curve(END_CLIP.px, t), curve(END_CLIP.py, t), curve(END_CLIP.pz, t));
      uEuler(END_CLIP.ex, curve(END_CLIP.ey, t), END_CLIP.ez, this.camQ);
    }
    // 1. Main Camera's distance (or its first-person place above the fumo)
    if (this.fp) {
      const v = this.race.visuals.get(k);
      if (v && v.fumo) {
        v.fumo.getWorldPosition(_v);
        const inv = new THREE.Quaternion().copy(_q).invert();
        const local = _v.sub(tPos).applyQuaternion(inv);              // target.InverseTransformPoint
        this.smoothV.lerp(local, clamp01(dt * 12));
      }
      this.camPos.set(-P.fpPos[0], P.fpPos[1], P.fpPos[2]).add(this.smoothV);
    } else if (!this.ended) {
      this.camPos.z += (this.desiredZ - this.camPos.z) * clamp01(dt * P.smoothClip);
    }
    // 2. follow the kart
    this.rootPos.lerp(tPos, clamp01(dt * P.followSpeed));
    // 3. turn towards its heading (its flight while airborne and moving)
    const air = !k.grounded && vxz > 0.5;
    const dir = air ? new THREE.Vector3(vel.x, clamp(vel.y * P.gravityAmp, -P.gravityAngle, 0), vel.z) : flat;
    if (dir.lengthSq() > 1e-8) nlerp(this.rootQ, lookRotation(dir, new THREE.Quaternion().copy(this.rootQ)), dt * P.turnFollowSpeed);
    // 4. pitch with the slope (Vector3.SignedAngle(flat, forward, right): + when the nose points down)
    let a = 0;
    if (k.grounded) { const l = flat.length(); a = l > 1e-6 ? Math.atan2(-fwd.y, l) / DEG : 0; }
    else if (vxz > 0.5) a = clamp(vel.y * P.gravityAmp, -P.gravityAngle, 0);
    nlerp(this.vpQ, uEuler(a, 0, 0, new THREE.Quaternion()), dt * P.turnVerticalFollowSpeed);
    // 5. pulled back with speed
    if (this.fp) this.spPos.set(0, 0, 0);
    else this.spPos.z += ((this.ended ? 0 : -(k.speed * 3.6) / P.baseSpeed * this.amp) - this.spPos.z) * clamp01(dt * P.smoothSpeed);
    // 6. swung by drifts: |_currentTurn| / _baseDriftAngle * _driftAngle degrees, towards the drift
    const driftX = k.drift.on ? -k.drift.dir : 0;
    const yaw = k.drift.on && !this.ended ? Math.abs(k.turn) / P.baseDriftAngle * P.driftAngle * driftX : 0;
    nlerp(this.spQ, uEuler(0, yaw, 0, new THREE.Quaternion()), dt * P.driftSmooth);
    this.apply();
  }

  /** the rig's world transform onto the three.js camera (which looks down its -Z, Unity's down +Z) */
  apply() {
    const c = this.camera;
    const q = _q.copy(this.rootQ).multiply(this.vpQ).multiply(this.lbQ);
    const sp = _v.copy(this.spPos).applyQuaternion(q).add(this.rootPos);
    q.multiply(this.spQ);
    c.position.copy(this.camPos).applyQuaternion(q).add(sp);
    c.quaternion.copy(q).multiply(this.camQ).multiply(Y180);
    // the field of view is vertical, as in Unity; on a portrait screen (where the original never ran) it is widened so
    // the view is not a narrow slit: towards the same horizontal angle, up to 90 degrees vertically
    let fov = this.fov;
    if (c.aspect < 1) fov = Math.max(fov, Math.min(90, 2 * Math.atan(Math.tan(fov * DEG / 2) / c.aspect) / DEG));
    if (Math.abs(c.fov - fov) > 1e-3) { c.fov = fov; c.updateProjectionMatrix(); }
  }
}
