// Camera director v3 (package G, docs/v3/camera.md §2).
//
// One pose {pos, look, fov} per frame, taken from the top of an override stack:
//   4 REPLAY  (Rewind Reel, replay.js)          3 SCENE (SceneDirector / legacy intro + break orbit)
//   2 MOMENT  (Moment Cuts)                     1 LINE  (FT Line Cam, internal: ph === 'ft')
//   0 RIG     (CourtSight / Tight / Sideline TV / Rafters / Ride-Along, or Lobby Drift before joining)
// Layer changes blend from the frozen outgoing pose into the live incoming pose (or cut).
//
// The gameplay rig is analytic: a critically damped, speed- and acceleration-capped focus point F.
// CourtSight and Tight are END views (measured from 2K26 default-cam frames, docs/research/
// 2k-camera-measured.md): the camera sits ~4 m up BEHIND the ball handler near the court's long
// axis, looks straight down the court at the attacked basket (no yaw toward the ball), trails the
// ball along the court but stops ~13.6 m short of the attacked rim, and follows the ball laterally
// only weakly (Corner Rule). Sideline TV / Rafters / Ride-Along keep the sideline rig (yaw ψc,
// pitch θ, distance D around F). Possession Swap turns the heading on possession changes only
// (events, with a snapshot `po` fallback), never on ball motion; the end view whips 180° round F.
// inputBasis(stickHeld) latches the stick's world direction while the camera swings.
//
// CourtMarks (courtmarks.js) can be attached with attachMarks(marks): the director then updates them
// after the final pose each frame (ctx.marks) and forwards events to them.
//
// Backwards compatible with the v2 call shape used by main.js: new CameraDirector(camera),
// label, cycle(), bump(number), update(dt, ctx with intro/replay/ftShooter), inputBasis().
import * as THREE from 'three';
import { K, clamp, lerp, attackX, warnOnce } from './util.js';

const DEG = Math.PI / 180;
const RIM_X = K.RIM.X;
const BASELINE_X = K.COURT.HALF_L;

// ------------------------------------------------------------------ tables (CAM §2.5)
export const LAYERS = ['RIG', 'LINE', 'MOMENT', 'SCENE', 'REPLAY'];
export const LAYER = Object.freeze({ RIG: 0, LINE: 1, MOMENT: 2, SCENE: 3, REPLAY: 4 });

// mode 'end' (CourtSight, Tight; MEASURED from 2K26, docs/research/2k-camera-measured.md):
//   back = metres the camera trails the focus along the attack axis, rmin = closest horizontal
//   distance to the attacked rim (the camera stops there), h0 = camera height, theta0 = pitch down,
//   fov = vertical degrees at 16:9. psi 90 = the heading turns a full 180° on a swap.
// mode 'side' (ESTIMATED): psi/theta0 in degrees, D0 in metres around F. Rafters D0 20.5 keeps its
//   default height under the 16 m gameplay ceiling (VIS §3.12).
// focus: x rule (§2.5). cull: Sightline Clear (R13). swingT / tipT: swap durations (s).
export const ANGLES = Object.freeze({
  courtsight: Object.freeze({ id: 'courtsight', label: 'CourtSight', mode: 'end', psi: 90, back: 6.5, rmin: 13.6, h0: 4.0, theta0: 14.4, fov: 42, D0: 13.6, focus: 'end', swap: true, style: 'swing', cull: true, swingT: 0.65, tipT: 0.8 }),
  tight: Object.freeze({ id: 'tight', label: 'CourtSight Tight', mode: 'end', psi: 90, back: 5.0, rmin: 12.6, h0: 3.4, theta0: 14.0, fov: 46, D0: 12.6, focus: 'end', swap: true, style: 'swing', cull: true, swingT: 0.65, tipT: 0.8 }),
  tv: Object.freeze({ id: 'tv', label: 'Sideline TV', mode: 'side', psi: 0, theta0: 20, D0: 24, fov: 32, focus: 'tv', swap: false, style: 'swing', cull: true }),
  rafters: Object.freeze({ id: 'rafters', label: 'Rafters', mode: 'side', psi: 0, theta0: 47, D0: 20.5, fov: 40, focus: 'rafters', swap: false, style: 'swing', cull: false }),
  ride: Object.freeze({ id: 'ride', label: 'Ride-Along', mode: 'side', psi: 70, theta0: 18, D0: 9, fov: 50, focus: 'ride', swap: true, style: 'snap', cull: false }),
});

// End-view rig constants (MEASURED where tagged in CAM §2.2, else ESTIMATED).
//   lat/latMax: lateral follow camZ = clamp(lat·ballZ, ±latMax) (Corner Rule: 2K26 moves ≤ ~0.5 m
//     between a centred and a corner ball handler). smin: soft blend width (m) between "trail the
//     ball" and "stop short of the rim". xMin: deepest camera position along the attack axis
//     (5 m behind our near baseline: a baseline inbound stands 0.45 m out of bounds, and an end view
//     needs ~4.5 m of floor in front of the lens to hold the inbounder; Sightline Clear hides the
//     seats and the hoop in between).
//   fClamp: focus x clamp. rMid/lift: a possession whip orbits F with radius ≤ rMid and rises lift m.
//   tipA/tipY: centred pre-tip view (camera along −Z·side, height tipY, looks at F).
//   cullD: near-end Sightline plane (seats more than cullD m behind centre court along the attack
//     axis are never drawn in the gameplay view).
// Ball Keeper (Wave 2 carry-over: inbounds and near plays dropped the ball out of frame). The end
// view keeps its height and stays square to the court; it only
//   1. trails further back when the ball is close and wide or low under the lens (needs fx/fy of
//      the half frame in front of the camera for the ball's floor point at refY),
//   2. widens the lateral follow for a ball wide AND close to the camera (near: nominal along
//      distance < nearF − nearSpan → full; ≥ nearF → none, so the frontcourt Corner Rule is intact):
//      camZ = lat·z + wide·max(0, |z| − wideFrom)·near, and at the deepest stop as far as the
//      ball needs (≤ latMaxWide),
//   3. when xMin holds it back, tilts down by at most pitchMax degrees (Elevation 10 adds 6°: the
//      result stays inside the player's own settings range, never a top-down crane).
export const END = Object.freeze({
  lat: 0.12, latMax: 1.0, smin: 2.0, xMin: -19.0, fClamp: 13.0, rMid: 7.0, lift: 1.0, tipA: -18.7, tipY: 10.5, cullD: 14.5,
  nearF: 12.0, nearSpan: 5.0, wide: 0.45, wideFrom: 4.0, latMaxWide: 3.8, latMaxOut: 5.0, fx: 0.84, fy: 0.84, refY: 0.15, pitchMax: 6.5, pitchUp: 8.0, pitchT: 0.16,
  keepMin: -21.0,
});
export const ANGLE_ORDER = Object.freeze(['courtsight', 'tight', 'tv', 'rafters', 'ride']);

const profile = (over = {}) => ({
  off: { distance: 5, elevation: 5 }, def: { distance: 5, elevation: 5 },
  pushIn: false, mirror: false, swap: true, lockElev: false, swapStyle: 'swing', ...over,
});
const deepFreeze = (o) => { for (const k in o) if (o[k] && typeof o[k] === 'object') deepFreeze(o[k]); return Object.freeze(o); };
// Persisted by hud.js under localStorage 'hh-pres-v3' (key 'cam'), pushed with cams.setSettings(cam).
export const CAM_DEFAULTS = deepFreeze({
  angle: 'courtsight',
  per: {
    courtsight: profile(),
    tight: profile(),
    tv: profile({ swap: false }),
    rafters: profile({ swap: false }),
    ride: profile({ swapStyle: 'snap' }),
  },
  jolt: 'auto', // 'auto' (on solo / off with >= 2 humans) | true | false
});

// Timing (CAM §2.1, §2.3; ESTIMATED; swing ≈ 0.5 s is SOURCED nba2klab via research §1). The
// side rigs use swing/tipSwing; the end view overrides them per angle (ANGLES.swingT / tipT).
export const TIMING = Object.freeze({
  grace: 0.15, deadHold: 3.0, swing: 0.55, tipSwing: 0.40, guard: 0.8, scoreDelay: 0.90, poFallback: 0.30, eventTrust: 1.0,
  lineIn: 0.40, lineOutMade: 0.50, lineOutMiss: 0.25, sceneOut: 0.60, angleChange: 0.35, profileBlend: 0.55,
  snapCut: 0.06, snapLatch: 0.25, basisRate: 180 * DEG, transition: 4.0, pushIn: 0.4, pushOut: 0.6,
});
// Focus follow (CAM §2.2 step 6, research §1: 12 m/s cap). ACCEL caps |Δv| per second so a skip pass
// or a possession flip never jerks the frame (CAM T5).
export const FOLLOW = Object.freeze({ stX: 0.22, stXFast: 0.12, stZ: 0.35, stY: 0.30, capX: 12, capZ: 6, capY: 4, speed: 12, accel: 30 });

// Sightline / fascia rules (R13, VIS §3.12): gameplay camera stays below 16 m and outside the
// ribbon-fascia band (d > 13.6 m from the court edge while 10.2 < y < 12.2).
export const SIGHT = Object.freeze({ cullZ: 8.5, maxY: 16, fasciaD: 13.6, fasciaLo: 10.2, fasciaHi: 12.2 });

// ------------------------------------------------------------------ pure helpers (exported for tests)
// Critically damped spring (Game Programming Gems 4 form), speed-capped.
export function smoothDamp(cur, target, vel /* {v} */, smoothTime, maxSpeed, dt) {
  const st = Math.max(1e-4, smoothTime), omega = 2 / st, x = omega * dt;
  const exp = 1 / (1 + x + 0.48 * x * x + 0.235 * x * x * x);
  let change = cur - target; const maxChange = maxSpeed * st;
  change = Math.max(-maxChange, Math.min(maxChange, change));
  const t = cur - change, temp = (vel.v + omega * change) * dt;
  vel.v = (vel.v - omega * temp) * exp;
  let out = t + (change + temp) * exp;
  if ((target - cur > 0) === (out > target)) { out = target; vel.v = (out - target) / dt; }
  return out;
}

// 1-D follower with the same speed / stopping-distance / acceleration caps as the focus (FOLLOW).
const _tmpV = { v: 0 };
export function cappedFollow(cur, target, vel /* {v} */, smoothTime, maxSpeed, accel, dt) {
  if (dt <= 0) return cur;
  _tmpV.v = vel.v;
  const n = smoothDamp(cur, target, _tmpV, smoothTime, maxSpeed, dt);
  let v = (n - cur) / dt;
  const e = target - cur, ae = Math.abs(e);
  if (ae > 1e-6) { const vStop = Math.sqrt(2 * 0.85 * accel * ae); if (v * Math.sign(e) > vStop) v = Math.sign(e) * vStop; }
  vel.v += clamp(v - vel.v, -accel * dt, accel * dt);
  return cur + vel.v * dt;
}

// Rig pose from focus F, yaw ψc (radians, already signed by attack direction) and side s (+1 near,
// −1 Mirror Side). p = {D, theta(rad)}. out = {pos, look}.
export function rigPose(p, F, yaw, side, out) {
  const hx = Math.sin(yaw), hz = -Math.cos(yaw) * side;
  const back = p.D * Math.cos(p.theta), up = p.D * Math.sin(p.theta);
  out.pos.set(F.x - back * hx, F.y + up, F.z - back * hz);
  out.look.set(F.x, F.y, F.z);
  return out;
}

// Aspect handling (CAM §2.2): keep 16:9 horizontal coverage on narrower screens.
export function effectiveFov(fov, aspect) {
  if (!(aspect > 0)) return fov;
  const hRef = 2 * Math.atan(Math.tan(fov * DEG / 2) * 16 / 9);
  const v = 2 * Math.atan(Math.tan(hRef / 2) / aspect) / DEG;
  return clamp(Math.max(fov, v), fov, Math.max(fov, 55));
}

// Distance (metres) from a floor point to the court rectangle.
export function courtEdgeDistance(x, z) {
  const dx = Math.max(0, Math.abs(x) - K.COURT.HALF_L), dz = Math.max(0, Math.abs(z) - K.COURT.HALF_W);
  return Math.hypot(dx, dz);
}
// R13 assert: true when a gameplay camera position is not allowed.
export function sightViolation(pos) {
  if (pos.y > SIGHT.maxY + 1e-6) return 'height';
  if (pos.y > SIGHT.fasciaLo && pos.y < SIGHT.fasciaHi && courtEdgeDistance(pos.x, pos.z) > SIGHT.fasciaD) return 'fascia';
  return null;
}

// Distance / Elevation (0..10) → rig numbers (CAM §2.2).
//   end:  k = lerp(1.25, 0.75, Distance/10); back = back0·k; rmin = rmin0·k (reported as D);
//         Elevation 0..5..10 → height ×0.75..1..1.5 and pitch −4°..0..+6°.
//   side: D = D0·k; θ = θ0 + lerp(−8°, +8°, Elevation/10).
export function rigParams(angle, s, out = {}) {
  const a = ANGLES[angle] || ANGLES.courtsight;
  const k = lerp(1.25, 0.75, clamp(+s.distance, 0, 10) / 10);
  const e = clamp(+s.elevation, 0, 10);
  if (a.mode === 'end') {
    out.back = a.back * k;
    out.rmin = a.rmin * k;
    out.D = out.rmin;
    out.h = a.h0 * (e <= 5 ? lerp(0.75, 1, e / 5) : lerp(1, 1.5, (e - 5) / 5));
    out.theta = (a.theta0 + (e <= 5 ? lerp(-4, 0, e / 5) : lerp(0, 6, (e - 5) / 5))) * DEG;
    return out;
  }
  out.D = a.D0 * k;
  out.theta = (a.theta0 + lerp(-8, 8, e / 10)) * DEG;
  out.back = 0; out.rmin = 0; out.h = 0;
  return out;
}

// Polynomial smooth minimum (C1, blend width k metres).
export function smin(a, b, k) {
  const h = Math.max(k - Math.abs(a - b), 0) / k;
  return Math.min(a, b) - h * h * k / 4;
}

// End view: signed offset of the camera from the focus along the attack heading (negative = behind)
// for a focus at Fp metres along the attack axis. p = {back, rmin}.
export function endAlong(Fp, p) {
  const raw = smin(-p.back, RIM_X - p.rmin - Fp, END.smin); // trail the ball, but stop rmin short of the rim
  return Math.min(Math.max(raw, END.xMin - Fp), -1.5);     // never deeper than xMin
}

// Ball Keeper (END): the closest the camera may be (horizontally, along its heading) to a floor
// point that sits `lat` metres off the camera's centre line and `drop` metres below the lens, for
// that point to stay inside fx/fy of the half frame at pitch th (rad). tanV/tanH = tan(half FOV).
export function keepDistance(lat, drop, th, tanV, tanH) {
  const c = Math.cos(th), s = Math.sin(th), kY = END.fy * tanV, kX = END.fx * tanH;
  const fVert = drop * (c - kY * s) / (s + kY * c);                // bottom edge
  const fLat = (Math.abs(lat) / kX - drop * s) / Math.max(0.2, c);  // side edge (depth ≥ |lat|/kX)
  return Math.max(fVert, fLat);
}
// Smallest pitch (rad) that keeps a point `drop` m below the lens and f m in front above the bottom
// fy of the half frame.
export function keepPitch(f, drop, tanV) {
  return Math.atan2(drop, Math.max(0.05, f)) - Math.atan(END.fy * tanV);
}
// Lateral follow for the end view (Corner Rule + Ball Keeper widening). near ∈ [0, 1].
export function endLateral(z, near) {
  const base = clamp(END.lat * z, -END.latMax, END.latMax);
  const wide = END.wide * Math.max(0, Math.abs(z) - END.wideFrom) * near;
  return clamp(base + Math.sign(z) * wide, -END.latMaxWide, END.latMaxWide);
}

const PAR_KEYS = ['D', 'theta', 'back', 'rmin', 'h'];
const easeInOutCubic = (u) => (u < 0.5 ? 4 * u * u * u : 1 - Math.pow(-2 * u + 2, 3) / 2);
// Swing ease: peak slope π/2 keeps the 60° swing under 250°/s (CAM T2).
const easeSwing = (u) => 0.5 - 0.5 * Math.cos(Math.PI * clamp(u, 0, 1));
const dirOfSide = (side) => (side === 0 || side === 1 ? Math.sign(attackX(side)) || 1 : 0);

function mergeSettings(base, patch) {
  const out = JSON.parse(JSON.stringify(base));
  if (!patch || typeof patch !== 'object') return out;
  if (typeof patch.angle === 'string' && ANGLES[patch.angle]) out.angle = patch.angle;
  if (patch.jolt === true || patch.jolt === false || patch.jolt === 'auto') out.jolt = patch.jolt;
  if (patch.per && typeof patch.per === 'object') {
    for (const id of ANGLE_ORDER) {
      const src = patch.per[id];
      if (!src || typeof src !== 'object') continue;
      const dst = out.per[id];
      for (const view of ['off', 'def']) {
        if (!src[view]) continue;
        for (const k of ['distance', 'elevation']) if (Number.isFinite(+src[view][k])) dst[view][k] = clamp(+src[view][k], 0, 10);
      }
      for (const k of ['pushIn', 'mirror', 'swap', 'lockElev']) if (typeof src[k] === 'boolean') dst[k] = src[k];
      if (src.swapStyle === 'swing' || src.swapStyle === 'snap') dst.swapStyle = src.swapStyle;
    }
  }
  return out;
}

function storedSettings() {
  try {
    if (typeof localStorage === 'undefined') return null;
    const raw = JSON.parse(localStorage.getItem('hh-pres-v3') || 'null');
    return raw && raw.cam ? raw.cam : null;
  } catch { return null; }
}

const newPose = () => ({ pos: new THREE.Vector3(), look: new THREE.Vector3(0, 1, 0), fov: 36 });
const copyPose = (dst, src) => { dst.pos.copy(src.pos); dst.look.copy(src.look); dst.fov = src.fov; return dst; };

// ------------------------------------------------------------------ internal pose providers
const INTRO_PATH = new THREE.CatmullRomCurve3([
  new THREE.Vector3(-30, 17, 24), new THREE.Vector3(-18, 12, 27), new THREE.Vector3(-4, 7.5, 22),
  new THREE.Vector3(6, 4.5, 14), new THREE.Vector3(10, 3.2, 6), new THREE.Vector3(4, 5.5, 15), new THREE.Vector3(0, 8.6, 20.5),
], false, 'centripetal');

// Lobby Drift / legacy break-final overview orbit.
class DriftShot {
  constructor() { this.a = 0; this.legacy = true; }
  pose(dt, out) {
    this.a += dt * 0.07;
    out.pos.set(Math.sin(this.a) * 27, 13.5, Math.cos(this.a) * 21);
    out.look.set(0, 1, 0);
    out.fov = 44;
    return out;
  }
}
// Legacy v2 pregame flyover (ctx.intro) until the SceneDirector's Tip-Off Show lands.
class IntroShot {
  constructor() { this.t = 0; this.dur = 7; this.legacy = true; }
  pose(dt, out) {
    const u = clamp(this.t / this.dur, 0, 1), e = u * u * (3 - 2 * u);
    INTRO_PATH.getPointAt(e, out.pos);
    out.look.set(0, lerp(5, 1.0, e), 0);
    out.fov = lerp(48, 34, e);
    return out;
  }
}
// Legacy v2 replay orbit (ctx.replay) until replay.js pushes its own providers.
class LegacyReplayShot {
  constructor(director) { this.d = director; this.r = null; this.legacy = true; }
  pose(dt, out) {
    const r = this.r, ball = this.d._ball;
    if (!r) return out;
    const f = r.focus, a = (r.startAngle || 0) + r.t * 0.3, R = 6.4 + Math.sin(r.t * 0.35) * 0.8;
    out.pos.set(f.x + Math.sin(a) * R, 2.3 + Math.sin(r.t * 0.5) * 0.7, f.z + Math.cos(a) * R);
    out.look.set(lerp(f.x, ball.x, 0.55), lerp(f.y, ball.y, 0.5), lerp(f.z, ball.z, 0.55));
    out.fov = 34;
    return out;
  }
}
// FT Line Cam (CAM §2.5), MEASURED from the 2K26 free-throw camera: on the long axis, 9.55 m behind
// the shooter, 4.14 m up, looking straight at the attacked basket, pitch 13.8° down, vertical FOV 39°.
// Used in every angle.
export const FT_CAM = Object.freeze({ back: 9.55, h: 4.14, pitch: 13.8, fov: 39 });
class LineShot {
  constructor(director) { this.d = director; this.x = 0; this.z = 0; this.dir = 1; }
  // the shooter faces the rim on his own half: side → attack direction, else the sign of x
  set(x, z, side) { this.x = x; this.z = z; this.dir = dirOfSide(side) || Math.sign(x) || 1; }
  pose(dt, out) {
    const d = this.dir, th = FT_CAM.pitch * DEG, L = 10;
    out.pos.set(this.x - FT_CAM.back * d, FT_CAM.h, 0);
    out.look.set(out.pos.x + d * Math.cos(th) * L, FT_CAM.h - Math.sin(th) * L, 0);
    out.fov = FT_CAM.fov;
    return out;
  }
}

// ------------------------------------------------------------------ director
const _fwd = new THREE.Vector3(), _right = new THREE.Vector3(), _up = new THREE.Vector3(0, 1, 0), _tmp = new THREE.Vector3();
const NO_BALL = new THREE.Vector3(0, 1, 0);

export class CameraDirector {
  // opts: { dip(ms) } — Snap swaps call it (hud.dip). Can also be set later via cams.onDip = fn.
  constructor(camera, opts = {}) {
    this.cam = camera;
    this.onDip = typeof opts.dip === 'function' ? opts.dip : null;
    this.settings = mergeSettings(CAM_DEFAULTS, opts.settings || storedSettings());
    this.time = 0;

    // output pose and the per-layer stack
    this.out = newPose();
    this.pos = this.out.pos;            // v2 compatibility: public pos / look / fov
    this.look = this.out.look;
    this.fov = camera.fov;
    this.stack = [null, null, null, null, null]; // [{provider, pose, exit}]
    this.top = 0;
    this.blend = { active: false, t: 0, T: 0, from: newPose() };
    this.rigPose = newPose();
    this.layerPose = newPose();
    this._first = true;

    // rig state
    this.F = new THREE.Vector3(0, 1, 0);
    this.Fv = { x: { v: 0 }, y: { v: 0 }, z: { v: 0 } };
    this.Fvel = new THREE.Vector3();
    this.T = new THREE.Vector3(0, 1, 0);
    this.par = { D: 13.6, theta: 14.4 * DEG, back: 6.5, rmin: 13.6, h: 4 };
    this.parFrom = { D: 13.6, theta: 14.4 * DEG, back: 6.5, rmin: 13.6, h: 4 };
    this.parBlend = 1;
    this.parKey = '';
    this._parSnap = true;
    this.parTarget = null;
    this.pushK = 1;
    this.rimW = 0.25;
    this._side = 1;
    this._ball = NO_BALL;
    this.ballV = new THREE.Vector3();
    this.ballPrev = new THREE.Vector3();
    this.ballPrevOk = false;
    this.fovRig = 42;
    this.Deff = 13.6;
    // end view: current along-axis offset / height, and their values frozen at a swing start
    this._aCur = END.tipA; this._yCur = END.tipY; this.swA0 = END.tipA; this.swY0 = END.tipY;
    this.endHeading = new THREE.Vector2(0, -1); // end view heading (x, z) on the floor
    this.cx = 0; this.cxv = { v: 0 }; this._cxDir = 0; // settled end view: camera along-axis coordinate
    this.pitchX = 0; this.pitchXv = { v: 0 }; // Ball Keeper extra pitch (rad)
    this._keepBall = false; this._aspect = 16 / 9;
    this.sightHits = 0;
    this.drift = new DriftShot();
    this.wasJoined = false;

    // Possession Swap (yawU = ψc / ψ in [-1, 1])
    this.swap = { phase: 'settled', dir: 0, from: 0, to: 0, t: 0, T: 0, grace: 0, guard: 0, yawU: 0, snapAt: -1, snapPending: 0, lastSnap: -1e9, maxRate: 0 };
    this.desiredSide = null;
    this.possChangeT = -1e9;
    this.lastEventDesireT = -1e9;
    this.scheduled = [];     // [{at, side}]
    this.poMismatch = 0;
    this.tipWait = false;
    this.lastPh = null;

    // ball-state hints from events (fallbacks when ctx.bstate / ctx.ballVel are absent)
    this.passTo = null; this.passT = -1e9; this.passEndT = -1e9;
    this.shot = null;        // {x, z, dir, t}
    this.ft = { id: null, last: false, made: false, outT: TIMING.lineOutMade };

    // Screen Jolt
    this.jolt = 0; this.joltT = 0; this.humans = 1;

    // input basis latch
    this.basisLatched = new THREE.Vector3(0, 0, -1);
    this.basisOut = new THREE.Vector3(0, 0, -1);
    this.liveFwd = new THREE.Vector3(0, 0, -1);
    this.stickHeld = false;

    // providers
    this.line = new LineShot(this);
    this.intro = new IntroShot();
    this.legacyReplay = new LegacyReplayShot(this);
    this.overview = new DriftShot();

    this.nearCullZ = null;   // side rigs: signed near-sideline plane z (legacy output)
    this.nearCull = null;    // every rig: {x, z, d} seats with x·sx + z·sz > d are hidden (R13)
    this.sightYaw = 0;
    this.focusDist = 20;
    this.marks = null;       // CourtMarks (courtmarks.js), driven after the pose: attachMarks()
    this.marksMs = 0;
  }

  // ---------------------------------------------------------------- CourtMarks glue (CAM §7)
  // The director drives the under-foot marks once per frame, after the final pose: the Tag glyphs
  // size themselves against this frame's projection, and every mark hides under MOMENT / SCENE /
  // REPLAY. Events reach them through onEvent. ctx.marks (see courtmarks.js) carries the user's data;
  // without it the Footprint still follows ctx.me, facing the attacked basket.
  attachMarks(marks) {
    this.marks = marks && typeof marks.update === 'function' ? marks : null;
    return this.marks;
  }

  _driveMarks(dt, ctx) {
    const m = this.marks;
    if (!m) return;
    const t0 = typeof performance !== 'undefined' ? performance.now() : 0;
    let mc = ctx.marks;
    if (!mc || typeof mc !== 'object') {
      mc = this._marksFallback || (this._marksFallback = { me: null, layer: 'RIG' });
      const me = ctx.me;
      if (me && Number.isFinite(me.x)) {
        const f = mc.meBody || (mc.meBody = { x: 0, z: 0, facing: 0, hasBall: false });
        const d = this.swap.dir || 1;
        f.x = me.x; f.z = me.z; f.facing = Number.isFinite(me.facing) ? me.facing : (d > 0 ? Math.PI / 2 : -Math.PI / 2);
        mc.me = f;
      } else mc.me = null;
      mc.live = !ctx.ph || ctx.ph === 'play' || ctx.ph === 'ft' || ctx.ph === 'pregame';
    }
    mc.layer = LAYERS[this.top];
    try { m.update(dt, mc, this.cam); } catch (err) { warnOnce('cam.marks', 'CourtMarks.update threw', err); }
    if (t0) this.marksMs = performance.now() - t0;
  }

  // ---------------------------------------------------------------- settings / angles
  get angle() { return this.settings.angle; }
  get angleDef() { return ANGLES[this.settings.angle] || ANGLES.courtsight; }
  get label() { return this.angleDef.label; }
  get mode() { return this.settings.angle; }

  setSettings(cam) {
    const prev = this.settings.angle;
    this.settings = mergeSettings(this.settings, cam);
    if (this.settings.angle !== prev) { this._parSnap = true; this._rigChanged(TIMING.angleChange); }
    return this.settings; // D/θ changes within an angle blend over the profile time
  }

  cycle() {
    const i = ANGLE_ORDER.indexOf(this.settings.angle);
    this.settings.angle = ANGLE_ORDER[(i + 1) % ANGLE_ORDER.length];
    this._parSnap = true; // new angle: snap D/θ, blend the pose instead
    this._rigChanged(TIMING.angleChange);
    return this.label;
  }

  _rigChanged(T) {
    if (this.top === LAYER.RIG && !this._first) this._startBlend(T);
  }

  // ---------------------------------------------------------------- override stack
  static layerIndex(layer) {
    if (typeof layer === 'number') return clamp(layer | 0, 0, 4);
    const i = LAYERS.indexOf(String(layer).toUpperCase());
    return i < 0 ? -1 : i;
  }

  // provider: { pose(dt, out:{pos, look, fov}) }. enter: {type:'cut'|'blend', t:sec}.
  push(layer, provider, enter = { type: 'cut', t: 0 }) {
    const i = CameraDirector.layerIndex(layer);
    if (i <= 0 || !provider || typeof provider.pose !== 'function') return false;
    const slot = this.stack[i] || { provider: null, pose: newPose() };
    slot.provider = provider;
    this.stack[i] = slot;
    // prime the incoming pose so a blend starts from a valid target
    try { provider.pose(0, slot.pose); } catch (err) { warnOnce('cam.push', 'camera provider threw', err); }
    if (i >= this.top) {
      const blend = enter && enter.type === 'blend' && enter.t > 0;
      if (blend) this._startBlend(enter.t); else this.blend.active = false;
      this.top = i;
      if (i >= LAYER.MOMENT) this._finishSwingUnderCut();
    }
    return true;
  }

  pop(layer, exit = { type: 'cut', t: 0 }) {
    const i = CameraDirector.layerIndex(layer);
    if (i <= 0 || !this.stack[i] || !this.stack[i].provider) return false;
    this.stack[i].provider = null;
    if (i === this.top) {
      let nt = 0;
      for (let j = i - 1; j > 0; j--) if (this.stack[j] && this.stack[j].provider) { nt = j; break; }
      const blend = exit && exit.type === 'blend' && exit.t > 0;
      if (blend) this._startBlend(exit.t); else this.blend.active = false;
      this.top = nt;
    }
    return true;
  }

  has(layer) { const i = CameraDirector.layerIndex(layer); return i === 0 || !!(this.stack[i] && this.stack[i].provider); }

  _startBlend(T) {
    copyPose(this.blend.from, this.out);
    this.blend.active = true; this.blend.t = 0; this.blend.T = T;
  }

  // ---------------------------------------------------------------- events (delayed, game time)
  // sideOf(id) → 0 | 1 | null
  onEvent(e, sideOf) {
    if (!e || !e.k) return;
    if (this.marks && typeof this.marks.onEvent === 'function') { try { this.marks.onEvent(e, sideOf); } catch (err) { warnOnce('cam.marksEvent', 'CourtMarks.onEvent threw', err); } }
    if (typeof sideOf === 'function') this._sideOf = sideOf;
    const side = (id) => { if (typeof sideOf !== 'function' || id == null) return null; const s = sideOf(id); return s === 0 || s === 1 ? s : null; };
    switch (e.k) {
      case 'rebound': this._desire(side(e.id), 0); this.shot = null; this.passTo = null; break;
      case 'steal': this._desire(side(e.id), 0); this.shot = null; this.passTo = null; break;
      case 'turnover': this._desire(e.team === 0 || e.team === 1 ? e.team : null, 0); this.shot = null; this.passTo = null; break;
      case 'score':
        // a made FT (pts 1) only swaps on the last attempt: the ftresult handler owns that case
        if ((e.team === 0 || e.team === 1) && e.pts !== 1) this._desire(1 - e.team, TIMING.scoreDelay);
        this.shot = null; this.passTo = null;
        if (e.kind === 'dunk' || e.kind === 'alleyoop') this.bump('dunk');
        break;
      case 'ftresult': {
        const last = e.n != null && e.of != null ? e.n >= e.of : false;
        if (last) {
          this.ft.last = true; this.ft.made = !!e.make;
          this.ft.outT = e.make ? TIMING.lineOutMade : TIMING.lineOutMiss;
          const s = side(e.id);
          if (e.make && s !== null) this._desire(1 - s, TIMING.scoreDelay);
        }
        break;
      }
      case 'ftstart': this.ft.id = e.id; this.ft.last = false; this.ft.made = false; this.ft.outT = TIMING.lineOutMade; break;
      case 'tip': this.tipWait = true; this.desiredSide = null; this.scheduled.length = 0; break;
      case 'pass': if (e.to != null) { this.passTo = e.to; this.passT = this.time; } break;
      case 'catch': this.passTo = null; break;
      case 'release':
        if (!e.ft) this.shot = { x: this._ball.x, z: this._ball.z, dir: this._focusDir(), t: this.time };
        break;
      case 'block': this.bump('block'); this.shot = null; break;
      case 'rim': case 'board': break;
      case 'foul': if (e.kind === 'charge') this.bump('charge'); break;
      default: break;
    }
  }

  _desire(side, delay) {
    if (side !== 0 && side !== 1) return;
    if (delay > 0) { this.scheduled.push({ at: this.time + delay, side }); return; }
    this._setDesired(side, true);
  }

  _setDesired(side, fromEvent) {
    if (fromEvent) this.lastEventDesireT = this.time;
    this.poMismatch = 0;
    if (side === this.desiredSide) return;
    this.desiredSide = side;
    this.possChangeT = this.time;
  }

  // ---------------------------------------------------------------- Screen Jolt (CAM §2.5)
  bump(kind) {
    const on = this.settings.jolt === true || (this.settings.jolt === 'auto' && this.humans <= 1);
    if (!on) return;
    let a;
    if (typeof kind === 'number') a = 0.035 * clamp(kind / 0.8, 0, 1.5);
    else a = kind === 'block' ? 0.025 : kind === 'charge' ? 0.030 : 0.035;
    if (a > this.jolt) { this.jolt = a; this.joltT = 0; }
  }

  // ---------------------------------------------------------------- input basis latch (CAM §2.4)
  // stickHeld: movement magnitude > 0.3 on the previous input frame (input.stickHeld). When the
  // caller doesn't know (v2 main.js passes nothing), assume held: the basis then never jumps.
  inputBasis(stickHeld) {
    const held = stickHeld === undefined ? true : !!stickHeld;
    this.stickHeld = held;
    if (!held) this.basisLatched.copy(this.liveFwd);
    return this.basisOut.copy(this.basisLatched);
  }

  _updateBasis(dt) {
    const s = this.swap;
    const swinging = s.phase === 'swinging' || s.snapPending > 0 || (this.time - s.lastSnap) < TIMING.snapLatch;
    if (!this.stickHeld) { this.basisLatched.copy(this.liveFwd); return; }
    if (swinging) return;
    const a = Math.atan2(this.basisLatched.x, -this.basisLatched.z);
    const b = Math.atan2(this.liveFwd.x, -this.liveFwd.z);
    let d = Math.atan2(Math.sin(b - a), Math.cos(b - a));
    const m = TIMING.basisRate * dt;
    d = clamp(d, -m, m);
    const n = a + d;
    this.basisLatched.set(Math.sin(n), 0, -Math.cos(n));
  }

  // ---------------------------------------------------------------- possession swap (CAM §2.3)
  _swapEnabled() {
    const per = this.settings.per[this.settings.angle];
    return !!(per && per.swap);
  }
  _swapStyle() {
    const per = this.settings.per[this.settings.angle];
    return per && per.swapStyle === 'snap' ? 'snap' : 'swing';
  }
  _swingT() { return this.angleDef.swingT || TIMING.swing; }
  _tipT() { return this.angleDef.tipT || TIMING.tipSwing; }
  _possDir() { return this.desiredSide === null ? 0 : dirOfSide(this.desiredSide); }
  _focusDir() { return this._swapEnabled() ? this.swap.dir : this._possDir(); }

  _yawTargetDir(ctx) {
    if (this.desiredSide === null) return 0;
    if (this._swapEnabled()) return this._possDir();
    const ms = ctx && (ctx.mySide === 0 || ctx.mySide === 1) ? ctx.mySide : null;
    return ms === null ? 1 : dirOfSide(ms);
  }

  _finishSwingUnderCut() {
    const s = this.swap;
    if (s.phase === 'swinging') { s.yawU = s.to; s.phase = 'settled'; s.guard = TIMING.guard; }
  }

  _startSwing(to) {
    const s = this.swap;
    const fromTip = s.dir === 0;
    s.phase = 'swinging'; s.from = s.yawU; s.to = to; s.t = 0;
    s.T = fromTip ? this._tipT() : this._swingT() * Math.abs(to - s.yawU) / 2;
    s.dir = to;
    this.swA0 = this._aCur; this.swY0 = this._yCur;
    if (this.top >= LAYER.MOMENT) { this._finishSwingUnderCut(); return; } // hidden under a cut
    if (!fromTip && this._swapStyle() === 'snap') {
      s.phase = 'settled'; s.guard = TIMING.guard;
      if (this.onDip) { try { this.onDip(120); } catch (err) { warnOnce('cam.dip', 'dip callback threw', err); } s.snapPending = TIMING.snapCut; }
      else { s.yawU = to; s.lastSnap = this.time; this._snapFocus(); }
    }
  }

  _snapFocus() { this._snapNext = true; }
  _deadOut(ctx) {
    const b = this._ball;
    return ctx.bstate === 'dead' && (Math.abs(b.x) > BASELINE_X || Math.abs(b.z) > K.COURT.HALF_W);
  }

  _updateSwap(dt, ctx) {
    const s = this.swap;
    if (s.snapPending > 0) {
      s.snapPending -= dt;
      if (s.snapPending <= 0) { s.snapPending = 0; s.yawU = s.dir; s.lastSnap = this.time; this._snapFocus(); }
    }
    const want = this._yawTargetDir(ctx);
    if (s.phase === 'settled') {
      if (s.guard > 0) { s.guard -= dt; if (s.guard > 0) return; s.guard = 0; if (want !== s.dir && want !== 0) { this._startSwing(want); } return; }
      if (want !== s.dir) {
        if (want === 0) { s.dir = 0; s.yawU = 0; return; } // new game: back to centre
        if (s.dir === 0) { this._startSwing(want); return; }
        s.phase = 'pending'; s.t = 0; s.grace = TIMING.grace;
      }
      return;
    }
    if (s.phase === 'pending') {
      if (want === s.dir) { s.phase = 'settled'; return; }
      s.t += dt;
      // a turnover out of bounds: hold the end while the dead ball rolls away past the lines; the
      // swing runs once the ball is reset to the inbound spot (≤ deadHold)
      if (s.t < TIMING.deadHold && this._deadOut(ctx)) return;
      if (s.t >= s.grace) this._startSwing(want);
      return;
    }
    // swinging
    if (want !== s.to && want !== 0) {
      s.from = s.yawU; s.to = want; s.dir = want; s.t = 0;
      s.T = this._swingT() * Math.abs(want - s.yawU) / 2;
      this.swA0 = this._aCur; this.swY0 = this._yCur;
    }
    s.t += dt;
    const prev = s.yawU;
    const u = s.T > 0 ? s.t / s.T : 1;
    s.yawU = u >= 1 ? s.to : s.from + (s.to - s.from) * easeSwing(u);
    if (dt > 0) s.maxRate = Math.max(s.maxRate, Math.abs(s.yawU - prev) * this.angleDef.psi / dt);
    if (u >= 1) { s.phase = 'settled'; s.guard = TIMING.guard; }
  }

  _updatePossession(dt, ctx) {
    // scheduled event desires (score / last FT made)
    for (let i = this.scheduled.length - 1; i >= 0; i--) {
      const e = this.scheduled[i];
      if (this.time >= e.at) { this.scheduled.splice(i, 1); this._setDesired(e.side, true); }
    }
    const ph = ctx.ph;
    if (ph === 'pregame' && this.lastPh !== 'pregame') { this.desiredSide = null; this.scheduled.length = 0; this.tipWait = false; }
    this.lastPh = ph;
    if (ph === 'pregame') { this.poMismatch = 0; return; }
    const po = ctx.po === 0 || ctx.po === 1 ? ctx.po : null;
    if (po === null) { this.poMismatch = 0; return; }
    if (this.desiredSide === null || this.tipWait) { this.tipWait = false; this._setDesired(po, false); return; }
    const trusting = this.scheduled.length > 0 || (this.time - this.lastEventDesireT) < TIMING.eventTrust;
    if (po !== this.desiredSide && !trusting) {
      this.poMismatch += dt;
      if (this.poMismatch > TIMING.poFallback) this._setDesired(po, false);
    } else this.poMismatch = 0;
  }

  // ---------------------------------------------------------------- focus pipeline (CAM §2.2)
  _ballState(ctx) {
    if (typeof ctx.bstate === 'string') return ctx.bstate;
    if (this.passTo != null && this.time - this.passT < 1.6) return 'pass';
    if (this.shot && this.time - this.shot.t < 2.5) return 'shot';
    return 'held';
  }

  _bodyPos(ctx, id) {
    if (id == null) return null;
    if (typeof ctx.bodyPos === 'function') { const p = ctx.bodyPos(id); if (p) return p; }
    const list = ctx.bodies;
    if (list) for (let i = 0; i < list.length; i++) if (list[i].id === id) return list[i];
    return null;
  }

  _updateBallVel(dt, ctx) {
    const b = this._ball;
    const dx = b.x - this.ballPrev.x, dz = b.z - this.ballPrev.z;
    const jump = this.ballPrevOk && dt > 0 && dx * dx + dz * dz > 9; // teleport (inbound reset, period start, replay jump)
    if (jump) this._teleport = true;
    if (ctx.ballVel && Number.isFinite(ctx.ballVel.x)) { this.ballV.set(ctx.ballVel.x, ctx.ballVel.y || 0, ctx.ballVel.z); }
    else if (jump) this.ballV.set(0, 0, 0);
    else if (this.ballPrevOk && dt > 0) {
      const k = 1 - Math.exp(-dt / 0.08);
      this.ballV.x += (clamp(dx / dt, -20, 20) - this.ballV.x) * k;
      this.ballV.z += (clamp(dz / dt, -20, 20) - this.ballV.z) * k;
    }
    this.ballPrev.copy(b); this.ballPrevOk = true;
  }

  _focusTarget(ctx, dt) {
    const a = this.angleDef, per = this.settings.per[a.id], ball = this._ball, T = this.T;
    const dir = this._focusDir();
    if (dir === 0) { T.set(0, 1, 0); this.transitionOn = false; return T; }
    const bst = this._ballState(ctx);
    let tx = ball.x, tz = ball.z;
    if (bst === 'pass' && this.passTo != null) {
      const r = this._bodyPos(ctx, this.passTo);
      if (r) {
        tx = r.x; tz = r.z;
        // no ball-state feed: the pass is over once the ball reaches the receiver
        if (typeof ctx.bstate !== 'string' && (ball.x - r.x) ** 2 + (ball.z - r.z) ** 2 < 1) this.passTo = null;
      }
    } else if (bst === 'shot') {
      if (!this.shot) this.shot = { x: ball.x, z: ball.z, dir, t: this.time };
      const sd = this.shot.dir || dir;
      tx = lerp(this.shot.x, sd * RIM_X, 0.5); tz = lerp(this.shot.z, 0, 0.5);
    }
    if (bst !== 'shot' && this.shot && typeof ctx.bstate === 'string') this.shot = null;
    if (bst !== 'pass' && this.passTo != null && typeof ctx.bstate === 'string') this.passTo = null;
    if (bst === 'pass') this.passEndT = this.time;

    // Transition: a fresh possession still in the back half, or a carried ball going fast. Ball
    // speed only counts while dribbled (not during a pass, nor for 0.3 s after one: the receiver
    // anticipation already leads, and a pass's speed is not the break's speed).
    const carried = bst === 'held' && this.time - this.passEndT > 0.3;
    const fresh = (this.time - this.possChangeT) < TIMING.transition;
    const transition = fresh && (ball.x * dir < 0 || (carried && Math.abs(this.ballV.x) > 4));
    this.transitionOn = transition;
    // rim bias fades out on the break so the look-ahead leads the ball instead (CAM T6)
    const rimGoal = transition ? 0 : 0.25;
    this.rimW += (rimGoal - this.rimW) * (1 - Math.exp(-dt / 0.25));
    switch (a.focus) {
      // end view: the focus is the play itself (camera trails it); z only drives the weak lateral follow
      case 'end': tx = clamp(tx, -END.fClamp, END.fClamp); tz = this._endLatKeep(dir, endLateral(tz, this._endNear(dir))); break;
      case 'tv': tx = clamp(0.85 * tx + 1.8 * dir, -11, 11); tz = clamp(0.30 * tz, -2.5, 2.5); break;
      case 'rafters': tx = 0.6 * tx; tz = clamp(0.30 * tz, -2.5, 2.5); break;
      case 'ride': tz = clamp(0.8 * tz, -6, 6); break;
      default: tx = clamp(lerp(tx, dir * RIM_X, this.rimW), -9, 9); tz = clamp(0.30 * tz, -2.5, 2.5);
    }
    // defense view: the local user defends near the ball
    if (a.focus === 'rim' && ctx.me && this._defending(ctx)) {
      const dx = ctx.me.x - ball.x, dz = ctx.me.z - ball.z;
      if (dx * dx + dz * dz < 64) { tx = lerp(tx, ctx.me.x, 0.20); tz = lerp(tz, 0.30 * ctx.me.z, 0.20); }
    }
    if (transition && carried) {
      // CAM §2.2 step 4: lead the break by 0.35 s of ball travel (≤ 2.5 m). The 0.12 s transition
      // spring trails a moving target by v·st, which would eat ~0.85 m of that lead at 7 m/s and
      // leave the frame short of the outlet (CAM T6). Feed the spring lag forward so the settled
      // focus sits the full look-ahead in front of the ball, not look-ahead minus lag.
      const lead = clamp(this.ballV.x * 0.35, -2.5, 2.5);
      const lag = clamp(this.ballV.x * FOLLOW.stXFast, -1.2, 1.2);
      tx += lead + lag;
    }
    if (a.focus === 'rim') tx = clamp(tx, -9.5, 9.5); // the look-ahead never leads past the rim area
    else if (a.focus === 'end') tx = clamp(tx, -END.fClamp, END.fClamp);
    const ty = 1.0 + (per.lockElev ? 0 : 0.30 * Math.max(0, (ball.y || 0) - 2.5));
    return T.set(tx, ty, tz);
  }

  _defending(ctx) {
    const ms = ctx.mySide === 0 || ctx.mySide === 1 ? ctx.mySide : null;
    return ms !== null && this.desiredSide !== null && this.desiredSide !== ms;
  }

  _followFocus(dt, T) {
    const F = this.F, v = this.Fv;
    if (this._snapNext || this._first) {
      this._snapNext = false;
      F.copy(T); v.x.v = v.y.v = v.z.v = 0; this.Fvel.set(0, 0, 0);
      this._cxDir = 0; // re-seed the end-view follower too
      return;
    }
    if (dt <= 0) return;
    const fast = this.transitionOn;
    const nx = smoothDamp(F.x, T.x, v.x, fast ? FOLLOW.stXFast : FOLLOW.stX, FOLLOW.capX, dt);
    const nz = smoothDamp(F.z, T.z, v.z, FOLLOW.stZ, FOLLOW.capZ, dt);
    const ny = smoothDamp(F.y, T.y, v.y, FOLLOW.stY, FOLLOW.capY, dt);
    // velocity implied by the springs → speed cap + acceleration cap (jerk-free frame)
    let vx = (nx - F.x) / dt, vy = (ny - F.y) / dt, vz = (nz - F.z) / dt;
    const sp = Math.hypot(vx, vz);
    if (sp > FOLLOW.speed) { vx *= FOLLOW.speed / sp; vz *= FOLLOW.speed / sp; }
    // stopping-distance bound: never approach faster than the acceleration cap can brake from,
    // so a capped focus lands on the target instead of overshooting it
    const ex = T.x - F.x, ey = T.y - F.y, ez = T.z - F.z, dist = Math.hypot(ex, ey, ez);
    if (dist > 1e-6) {
      const along = (vx * ex + vy * ey + vz * ez) / dist, vStop = Math.sqrt(2 * 0.85 * FOLLOW.accel * dist);
      if (along > vStop) { const k = (along - vStop) / dist; vx -= ex * k; vy -= ey * k; vz -= ez * k; }
    }
    let ax = vx - this.Fvel.x, ay = vy - this.Fvel.y, az = vz - this.Fvel.z;
    const am = Math.hypot(ax, ay, az), lim = FOLLOW.accel * dt;
    if (am > lim) { const k = lim / am; ax *= k; ay *= k; az *= k; }
    this.Fvel.set(this.Fvel.x + ax, this.Fvel.y + ay, this.Fvel.z + az);
    v.x.v = this.Fvel.x; v.y.v = this.Fvel.y; v.z.v = this.Fvel.z;
    F.x += this.Fvel.x * dt; F.y += this.Fvel.y * dt; F.z += this.Fvel.z * dt;
  }

  // D/θ for the active profile (offense / defense), blended over 0.55 s on a profile change.
  _updateParams(dt, ctx) {
    const a = this.angleDef, per = this.settings.per[a.id];
    const view = this._defending(ctx) ? 'def' : 'off';
    const key = a.id + ':' + view + ':' + per[view].distance + ':' + per[view].elevation;
    if (key !== this.parKey) {
      const tgt = rigParams(a.id, per[view], {});
      if (this._parSnap || !this.parKey || this._first) { for (const k of PAR_KEYS) this.par[k] = tgt[k]; this.parBlend = 1; }
      else { for (const k of PAR_KEYS) this.parFrom[k] = this.par[k]; this.parBlend = 0; }
      this._parSnap = false;
      this.parTarget = tgt;
      this.parKey = key;
    }
    if (this.parBlend < 1 && this.parTarget) {
      this.parBlend = Math.min(1, this.parBlend + dt / TIMING.profileBlend);
      const u = easeInOutCubic(this.parBlend);
      for (const k of PAR_KEYS) this.par[k] = lerp(this.parFrom[k], this.parTarget[k], u);
    }
    // Paint Push-In (default Off)
    const b = this._ball;
    const inLane = per.pushIn && Math.abs(b.x) >= 8.2 && Math.abs(b.z) <= 2.45;
    const goal = inLane ? 0.85 : 1;
    const rate = 0.15 / (inLane ? TIMING.pushIn : TIMING.pushOut);
    this.pushK = goal < this.pushK ? Math.max(goal, this.pushK - rate * dt) : Math.min(goal, this.pushK + rate * dt);
  }

  _rigPose(dt, ctx, out) {
    const a = this.angleDef, per = this.settings.per[a.id];
    this._side = per.mirror ? -1 : 1;
    if (!ctx.joined) {
      this.drift.pose(dt, out);
      this.fovRig = out.fov;
      return out;
    }
    this._updateParams(dt, ctx);
    this._followFocus(dt, this._focusTarget(ctx, dt));
    if (a.mode === 'end') return this._endPose(out, per, dt);
    const yaw = this.swap.yawU * a.psi * DEG;
    const p = this._pp || (this._pp = { D: 0, theta: 0 });
    p.D = this.par.D * this.pushK; p.theta = this.par.theta;
    rigPose(p, this.F, yaw, this._side, out);
    // R13 assert: never inside the fascia band or above 16 m — pull the camera in along its ray
    if (sightViolation(out.pos)) {
      this.sightHits++;
      let lo = 0.3, hi = 1, D0 = p.D;
      for (let i = 0; i < 14; i++) {
        const m = (lo + hi) / 2; p.D = D0 * m; rigPose(p, this.F, yaw, this._side, out);
        if (sightViolation(out.pos)) hi = m; else lo = m;
      }
      p.D = D0 * lo; rigPose(p, this.F, yaw, this._side, out);
    }
    this.Deff = p.D;
    out.fov = a.fov;
    this.fovRig = a.fov;
    return out;
  }

  // End view (CAM §2.2). Heading ψ = yawU·90° (yawU ±1 = looking down the court toward ±x, 0 = the
  // centred pre-tip view across the court). The camera sits at F + heading·A (A < 0: behind the focus)
  // at height Y; pitch is fixed (measured) once settled, and looks at F mid-swing / at the tip.
  // Ball Keeper (END comment): the along offset and the pitch also keep the ball's floor point in frame.

  // How close the ball is to where the nominal end view would put the camera (1 = close, 0 = far):
  // drives the wide lateral follow. Uses the nominal camera only, so there is no feedback loop.
  _endNear(dir) {
    const b = this._ball, p = this._pn || (this._pn = { back: 0, rmin: 0 });
    p.back = this.par.back * this.pushK; p.rmin = this.par.rmin * this.pushK;
    const Fp = this.F.x * dir, fNom = b.x * dir - (Fp + endAlong(Fp, p));
    return clamp((END.nearF - fNom) / END.nearSpan, 0, 1);
  }
  // Ball Keeper, lateral: when the deepest stop (xMin) leaves too little floor in front of the lens
  // for a wide ball, slide the camera sideways (still square to the court) just enough to keep the
  // ball inside fx of the half frame. cz = the wanted lateral position.
  _endLatKeep(dir, cz) {
    if (!this._keepBall) return cz;
    const b = this._ball, p = this._pn || (this._pn = { back: 0, rmin: 0 });
    p.back = this.par.back * this.pushK; p.rmin = this.par.rmin * this.pushK;
    const Fp = this.F.x * dir, f = b.x * dir - (Fp + endAlong(Fp, p));
    const th = this.par.theta, drop = Math.max(0.5, this.par.h - END.refY);
    const depth = Math.max(0.5, f * Math.cos(th) + drop * Math.sin(th));
    const half = END.fx * this._tanHalf().tanH * depth;
    // an inbounder stepping back past the sideline with the ball may take the camera a little wider
    const cap = Math.abs(b.z) > K.COURT.HALF_W ? END.latMaxOut : END.latMaxWide;
    return clamp(clamp(cz, b.z - half, b.z + half), -cap, cap);
  }
  _tanHalf() {
    const a = this.angleDef, aspect = this._aspect || 16 / 9;
    const tanV = Math.tan(effectiveFov(a.fov, aspect) * DEG / 2);
    return { tanV, tanH: tanV * aspect };
  }
  // Settled camera along-axis coordinate (in attack-direction coordinates) for side d: the nominal
  // trail/stop position, pulled back so the ball stays in frame, never deeper than xMin.
  _endAlongOf(d, p, Y) {
    if (d === 0) return END.tipA;
    const Fp = this.F.x * d;
    let xt = Fp + endAlong(Fp, p);
    const b = this._ball;
    if (this._keepBall) {
      const { tanV, tanH } = this._tanHalf();
      const lat = b.z - this.F.z; // settled, the camera shares F's z (the heading has no z component)
      const need = keepDistance(lat, Math.max(0.5, Y - END.refY), this.par.theta, tanV, tanH);
      const kept = Math.min(xt, b.x * d - need);
      // the keep pull-back may go past xMin (to keepMin) only for a ball behind our baseline
      // (a loose ball or a save out of bounds); inbounds and play inside the lines stop at xMin
      const stop = b.x * d < -(BASELINE_X + 0.5) ? END.keepMin : END.xMin;
      return Math.max(kept, Math.min(xt, stop)) - Fp;
    }
    return Math.max(xt, END.xMin) - Fp;
  }
  _endPose(out, per, dt) {
    const a = this.angleDef, s = this.swap, F = this.F;
    const p = this._pe || (this._pe = { back: 0, rmin: 0 });
    p.back = this.par.back * this.pushK; p.rmin = this.par.rmin * this.pushK;
    const lift = per.lockElev ? 0 : Math.max(0, F.y - 1.0);
    const yOf = (d) => (d === 0 ? END.tipY : this.par.h) + lift;
    let A, Y;
    if (s.phase === 'swinging') {
      const u = s.T > 0 ? clamp(s.t / s.T, 0, 1) : 1, e = easeSwing(u);
      Y = lerp(this.swY0, yOf(s.to), e);
      A = lerp(this.swA0, this._endAlongOf(s.to, p, yOf(s.to)), e);
      if (s.from * s.to < -0.25) {
        // possession whip: orbit F on the near side, radius ≤ rMid, rising `lift` m at mid-swing
        const sn = Math.sin(Math.PI * u), r = Math.abs(A);
        A = -(r - Math.max(0, r - END.rMid) * sn);
        Y += END.lift * sn;
      }
    } else {
      const d = s.yawU > 0.5 ? 1 : s.yawU < -0.5 ? -1 : 0; // settled / pending / snap dip: the shown side
      Y = yOf(d);
      A = this._endAlongOf(d, p, Y);
      if (d !== 0) {
        // the soft stop bends the camera path: re-cap its along-court acceleration (CAM T5)
        const Fp = F.x * d, xt = Fp + A;
        if (this._cxDir !== d) { this.cx = xt; this.cxv.v = 0; this._cxDir = d; }
        else this.cx = cappedFollow(this.cx, xt, this.cxv, 0.10, FOLLOW.speed + 1, FOLLOW.accel * 0.92, dt); // leaves room for the lateral follow
        A = this.cx - Fp;
      }
    }
    if (s.phase === 'swinging' || s.yawU === 0) this._cxDir = 0;
    this._aCur = A; this._yCur = Y;
    const psi = s.yawU * a.psi * DEG;
    const hx = Math.sin(psi), hz = -Math.cos(psi) * this._side;
    out.pos.set(F.x + hx * A, Y, F.z + hz * A);
    // pitch: measured θ when settled on a side; look at F at the tip and through the whip. Ball
    // Keeper: when xMin holds the camera closer than the keep distance, tilt down (≤ pitchMax).
    const w = Math.min(1, Math.abs(s.yawU));
    const thF = Math.atan2(Y - F.y, Math.max(1, Math.abs(A)));
    let extra = 0;
    const dShown = s.phase === 'swinging' ? s.to : (s.yawU > 0.5 ? 1 : s.yawU < -0.5 ? -1 : 0);
    if (this._keepBall && dShown !== 0) {
      const f = this._ball.x * dShown - (F.x * dShown + A);
      const tanV = this._tanHalf().tanV;
      const need = keepPitch(f, Math.max(0.5, Y - END.refY), tanV);
      extra = clamp(need - this.par.theta, 0, END.pitchMax * DEG);
      // a ball in the air above the lens close in front (a jumper or a lob near the camera): nod up
      // just enough to keep it under the top edge, ≤ pitchUp
      const by = this._ball.y || 0;
      if (extra === 0 && by > Y && f > 0.5) {
        const thMax = Math.atan(END.fy * tanV) - Math.atan2(by - Y, f);
        if (thMax < this.par.theta) extra = Math.max(-END.pitchUp * DEG, thMax - this.par.theta);
      }
    }
    // smooth the tilt (critically damped) so a pass or a bounce never pops the horizon
    this.pitchX = dt > 0 ? smoothDamp(this.pitchX, extra, this.pitchXv, extra < this.pitchX ? END.pitchT * 0.5 : END.pitchT, 60 * DEG, dt) : extra;
    const th = lerp(thF, this.par.theta + this.pitchX, w * w);
    const L = Math.max(4, Math.abs(A)) / Math.max(0.2, Math.cos(th));
    out.look.set(out.pos.x + hx * Math.cos(th) * L, Y - Math.sin(th) * L, out.pos.z + hz * Math.cos(th) * L);
    this.Deff = Math.abs(A);
    this.endHeading.set(hx, hz);
    out.fov = a.fov;
    this.fovRig = a.fov;
    return out;
  }

  // ---------------------------------------------------------------- legacy ctx layers (v2 main.js)
  _legacyLayers(dt, ctx) {
    // FT Line Cam: internal LINE layer while ph === 'ft' and the shooter is known
    // shooter: ctx.ftShooter (v2 main.js), else the `ftstart` id looked up in ctx.bodies / ctx.bodyPos
    let shooter = ctx.ftShooter || null;
    if (!shooter && ctx.ph === 'ft' && this.ft.id != null) {
      const b = this._bodyPos(ctx, this.ft.id);
      if (b) shooter = { x: b.x, z: b.z, side: b.side != null ? b.side : (this._sideOf ? this._sideOf(this.ft.id) : null) };
    }
    const ftOn = ctx.joined && ctx.ph === 'ft' && shooter && !ctx.replay;
    const lineSlot = this.stack[LAYER.LINE];
    const lineCur = lineSlot && lineSlot.provider;
    if (lineCur && lineCur !== this.line) { /* an external LINE provider owns the layer */ }
    else if (ftOn) {
      this.line.set(shooter.x, shooter.z, shooter.side);
      if (!lineCur) { this.ft.last = false; this.push(LAYER.LINE, this.line, { type: 'blend', t: TIMING.lineIn }); }
    } else if (lineCur) {
      const loose = ctx.bstate === 'loose' || (this.ft.last && !this.ft.made);
      this.pop(LAYER.LINE, { type: 'blend', t: loose ? TIMING.lineOutMiss : this.ft.outT });
    }
    // SCENE: legacy intro flyover and break / final overview (only when no real scene owns it)
    const scene = this.stack[LAYER.SCENE];
    const sceneFree = !scene || !scene.provider || scene.provider.legacy;
    if (sceneFree) {
      let want = null;
      if (ctx.intro) { this.intro.t = ctx.intro.t; this.intro.dur = ctx.intro.dur || 7; want = this.intro; }
      else if (ctx.joined && (ctx.ph === 'break' || ctx.ph === 'final')) want = this.overview;
      const cur = scene && scene.provider;
      if (want !== cur) {
        // the break overview hands back to live play with a cut (the next possession starts from a
        // dead-ball inbound, 2K cuts there); the legacy intro still blends down into the rig
        if (cur) this.pop(LAYER.SCENE, cur === this.overview ? { type: 'cut' } : { type: 'blend', t: TIMING.sceneOut });
        if (want) this.push(LAYER.SCENE, want, want === this.overview ? { type: 'blend', t: 1.0 } : { type: 'cut' });
      }
    }
    // REPLAY: legacy v2 orbit replay (ctx.replay) until replay.js pushes its own providers
    const rep = this.stack[LAYER.REPLAY];
    const repFree = !rep || !rep.provider || rep.provider.legacy;
    if (repFree) {
      const cur = rep && rep.provider;
      if (ctx.replay) { this.legacyReplay.r = ctx.replay; if (!cur) this.push(LAYER.REPLAY, this.legacyReplay, { type: 'cut' }); }
      else if (cur) this.pop(LAYER.REPLAY, { type: 'cut' });
    }
  }

  // ---------------------------------------------------------------- per frame
  // ctx (v2 fields): { ball, bodies:[{x,y,z,side,id?}], me, mySide, ph, po, ftShooter, intro, replay, joined }
  // ctx (v3 optional): { bstate, ballVel:{x,z}, bodyPos(id), humans, aspect }
  update(dt, ctx = {}) {
    dt = Math.max(0, Math.min(0.1, dt || 0));
    this.time += dt;
    this._ball = ctx.ball || NO_BALL;
    this._keepBall = !!(ctx.ball && ctx.joined);
    this._aspect = ctx.aspect || this.cam.aspect || 16 / 9;
    if (Number.isFinite(ctx.humans)) this.humans = ctx.humans;
    const joined = !!ctx.joined;
    if (joined !== this.wasJoined && !this._first) { this.wasJoined = joined; if (this.top === LAYER.RIG) this._startBlend(TIMING.sceneOut); }
    this.wasJoined = joined;

    this._teleport = false;
    this._updateBallVel(dt, ctx);
    // a dead-ball reset puts the ball somewhere else (inbound spot, period start): cut the gameplay
    // focus there instead of dragging it across the court at the 12 m/s follow cap
    if (this._teleport && joined && !ctx.replay) this._snapFocus();
    this._updatePossession(dt, ctx);
    this._updateSwap(dt, ctx);
    this._legacyLayers(dt, ctx);

    // rig (always live: basis + swaps), then every pushed provider
    this._rigPose(dt, ctx, this.rigPose);
    let top = this.rigPose;
    for (let i = 1; i < 5; i++) {
      const s = this.stack[i];
      if (!s || !s.provider) continue;
      try { s.provider.pose(dt, s.pose); } catch (err) { warnOnce('cam.pose', 'camera provider threw', err); }
      if (i === this.top) top = s.pose;
    }
    if (!this.stack[this.top] && this.top !== 0) this.top = 0;

    // live input forward = the gameplay rig's horizontal view direction
    _fwd.subVectors(this.rigPose.look, this.rigPose.pos); _fwd.y = 0;
    if (_fwd.lengthSq() > 1e-8) this.liveFwd.copy(_fwd.normalize());
    this._updateBasis(dt);

    // blend between layers / rigs
    const out = this.out;
    const bl = this.blend;
    if (bl.active && !this._first) {
      bl.t += dt;
      const u = bl.T > 0 ? easeInOutCubic(clamp(bl.t / bl.T, 0, 1)) : 1;
      out.pos.lerpVectors(bl.from.pos, top.pos, u);
      out.look.lerpVectors(bl.from.look, top.look, u);
      out.fov = lerp(bl.from.fov, top.fov, u);
      if (bl.t >= bl.T) bl.active = false;
    } else { copyPose(out, top); bl.active = false; }
    this._first = false;

    // Sightline Clear value (R13): only while the gameplay rig shapes the frame
    const rigShown = this.top === LAYER.RIG || (bl.active && this._blendFromRig);
    const cullOn = !!(ctx.joined && rigShown && this.angleDef.cull);
    if (!cullOn) { this.nearCullZ = null; this.nearCull = null; }
    else if (this.angleDef.mode === 'end') {
      // end view: everything behind the near end of the court (seats, between the camera and the
      // court when it trails past the baseline, or behind it) is hidden; rotates with the whip
      this.nearCullZ = null;
      const c = this._cullOut || (this._cullOut = { x: 0, z: 0, d: 0 });
      c.x = -this.endHeading.x; c.z = -this.endHeading.y; c.d = END.cullD;
      this.nearCull = c;
    } else {
      this.nearCullZ = SIGHT.cullZ * this._side;
      const c = this._cullOut || (this._cullOut = { x: 0, z: 0, d: 0 });
      c.x = 0; c.z = this._side; c.d = SIGHT.cullZ;
      this.nearCull = c;
    }
    this._blendFromRig = this.top === LAYER.RIG ? true : (bl.active ? this._blendFromRig : false);

    // apply to the three.js camera (+ Screen Jolt in camera right/up space)
    const cam = this.cam;
    cam.position.copy(out.pos);
    if (this.jolt > 1e-4) {
      this.joltT += dt;
      this.jolt *= Math.exp(-dt / 0.25);
      _fwd.subVectors(out.look, out.pos).normalize();
      _right.crossVectors(_fwd, _up).normalize();
      _tmp.crossVectors(_right, _fwd);
      const t = this.joltT;
      cam.position.addScaledVector(_right, this.jolt * Math.sin(53 * t)).addScaledVector(_tmp, this.jolt * 0.8 * Math.sin(71 * t + 1));
    } else this.jolt = 0;
    cam.lookAt(out.look);
    const aspect = ctx.aspect || cam.aspect || 16 / 9;
    const fov = effectiveFov(out.fov, aspect);
    this.fov = fov;
    if (Math.abs(cam.fov - fov) > 0.01) { cam.fov = fov; cam.updateProjectionMatrix(); }

    _fwd.subVectors(out.look, out.pos);
    this.focusDist = _fwd.length();
    this.sightYaw = Math.atan2(_fwd.x, -_fwd.z);
    this._driveMarks(dt, ctx);
    return LAYERS[this.top];
  }

  // ---------------------------------------------------------------- debug / tests
  get state() {
    const s = this.swap;
    return {
      layer: LAYERS[this.top], angle: this.settings.angle, dir: s.dir, yawDeg: s.yawU * this.angleDef.psi,
      swinging: s.phase === 'swinging', swapPhase: s.phase, desiredSide: this.desiredSide,
      F: { x: this.F.x, y: this.F.y, z: this.F.z }, D: this.par.D, Deff: this.Deff, theta: this.par.theta / DEG,
      fov: this.fov, blending: this.blend.active, nearCullZ: this.nearCullZ, sightYaw: this.sightYaw,
      mode: this.angleDef.mode, along: this._aCur, camH: this._yCur, back: this.par.back, rmin: this.par.rmin, h: this.par.h,
      nearCull: this.nearCull ? { x: this.nearCull.x, z: this.nearCull.z, d: this.nearCull.d } : null,
      transition: !!this.transitionOn, sightHits: this.sightHits, maxYawRate: s.maxRate,
    };
  }
}
