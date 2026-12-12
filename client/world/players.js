// Motion Deck (v3, package E): player views and the animation runtime.
//
//   snapshot row / prediction ─► MotionDeck (pure logic: state machine, Stride Sync, direction blend,
//                                 time warp, body yaw, Lean, transitions; fixed 120 Hz sub-steps)
//                                    │ LayerPlan {base, upper, full, switches, overlays}
//   ClipBank (packed tracks) ─────► own sampler (no AnimationMixer) → mask merge → inertialization
//                                    │
//                                 overlays: Lean → upper catch-up twist → Gaze → Truestep (foot lock +
//                                 two-bone leg IK, procedural re-steps) → Handle Stream ball
//
// The pure core (MotionDeck, ClipBank catalog, KEY_TABLE, GAIT, solveTwoBone) imports nothing from the
// DOM and is used by tests/anim/deck.test.mjs in Node. Until package F's anims_core.glb / anims.json
// land, every v3 clip name resolves to the v2 clips in player.glb through LEGACY_ALIAS (ANIM §4.8).
import * as THREE from 'three';
import { clone as skeletonClone } from 'three/addons/utils/SkeletonUtils.js';
import * as C from '../../shared/constants.js';
import * as MAT from './materials.js';

// =================================================================================================
// small helpers (kept local so this module also loads in Node)
// =================================================================================================
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const lerp = (a, b, t) => a + (b - a) * t;
const wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a));
const frac = (x) => x - Math.floor(x);
const smoothstep = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
const D2R = Math.PI / 180;
function hash01(n) {
  let x = (n | 0) ^ 0x9e3779b9;
  x = Math.imul(x ^ (x >>> 16), 0x85ebca6b);
  x = Math.imul(x ^ (x >>> 13), 0xc2b2ae35);
  x ^= x >>> 16;
  return (x >>> 0) / 4294967296;
}
const warned = new Set();
function warnOnce(key, ...msg) {
  if (warned.has(key)) return;
  warned.add(key);
  console.warn('[hardwood-heat]', ...msg);
}
// critically damped spring toward `target` (closed form, exact for a constant target over dt)
function spring(s, target, w, dt) {
  const y = s.x - target, j = s.v + y * w, e = Math.exp(-w * dt);
  s.x = target + (y + j * dt) * e;
  s.v = (s.v - j * w * dt) * e;
  return s.x;
}
const IS_BROWSER = typeof window !== 'undefined' && typeof document !== 'undefined';

// =================================================================================================
// contract constants (namespace import, so a missing export degrades instead of breaking linking)
// =================================================================================================
const ANIM_KEYS = C.ANIM_KEYS || ['none'];
const ANIM = C.ANIM || Object.fromEntries(ANIM_KEYS.map((k, i) => [k, i]));
const FL = C.FLAG || {
  ballL: 1, side: 2, stance: 4, quick: 8, handsUp: 16, hold: 32, post: 64, screen: 128, deny: 256, gas: 512,
  armbar: 1024, hipride: 2048, plant: 4096, help: 8192, tired: 16384,
};
const BALL_R = C.BALL_R ?? 0.12;
const SHOT_GP = (C.GP && C.GP.SHOT) || { DIP_MS: 150, SET_BEFORE: 60 };
const FT_IDEAL = (C.GP && C.GP.FT && C.GP.FT.IDEAL) || 600;
const TEAMS = C.TEAMS || [{ name: 'Home', primary: '#1d428a', secondary: '#ffc72c' }, { name: 'Away', primary: '#ce1141', secondary: '#000000' }];
const LAYER_REFLECT = 2; // client/world/reflect.js LAYER_REFLECT (contract §5.1)
const V2_ACTION_KEY = { jumpshot: 'jumper', layup: 'layup', dunk: 'dunk2', alleyoop: 'oop2', eurostep: 'euro', crossover: 'cross',
  spin: 'spin', stepback: 'stepback', pass: 'pass_chest', steal: 'swipe', block: 'block', rebound: 'rebound', freethrow: 'ft', celebrate: 'celebrate' };

// =================================================================================================
// skeleton tables
// =================================================================================================
export const BONES = Object.freeze(['root', 'pelvis', 'spine_01', 'spine_02', 'spine_03', 'neck', 'head',
  'clavicle_l', 'upperarm_l', 'lowerarm_l', 'hand_l', 'fingers_l', 'thumb_l',
  'clavicle_r', 'upperarm_r', 'lowerarm_r', 'hand_r', 'fingers_r', 'thumb_r',
  'thigh_l', 'calf_l', 'foot_l', 'toe_l', 'thigh_r', 'calf_r', 'foot_r', 'toe_r', 'ball']);
const NB = BONES.length;
const BI = Object.freeze(Object.fromEntries(BONES.map((n, i) => [n, i])));
const PARENT_NAME = { root: null, pelvis: 'root', spine_01: 'pelvis', spine_02: 'spine_01', spine_03: 'spine_02', neck: 'spine_03',
  head: 'neck', clavicle_l: 'spine_03', upperarm_l: 'clavicle_l', lowerarm_l: 'upperarm_l', hand_l: 'lowerarm_l', fingers_l: 'hand_l',
  thumb_l: 'hand_l', clavicle_r: 'spine_03', upperarm_r: 'clavicle_r', lowerarm_r: 'upperarm_r', hand_r: 'lowerarm_r', fingers_r: 'hand_r',
  thumb_r: 'hand_r', thigh_l: 'pelvis', calf_l: 'thigh_l', foot_l: 'calf_l', toe_l: 'foot_l', thigh_r: 'pelvis', calf_r: 'thigh_r',
  foot_r: 'calf_r', toe_r: 'foot_r', ball: 'root' };
const PARENT = Int8Array.from(BONES.map((n) => (PARENT_NAME[n] ? BI[PARENT_NAME[n]] : -1)));
const MIRROR = Int8Array.from(BONES.map((n) => BI[n.replace(/_l$/, '_#').replace(/_r$/, '_l').replace(/_#$/, '_r')]));
// Upper mask (ANIM §2.1): spine_01 half, spine_02 up + arms + ball full.
export const UPPER = (() => {
  const m = new Float32Array(NB);
  for (let i = 0; i < NB; i++) {
    const n = BONES[i];
    if (n === 'spine_01') m[i] = 0.5;
    else if (/^(spine_0[23]|neck|head|clavicle|upperarm|lowerarm|hand|fingers|thumb|ball)/.test(n)) m[i] = 1;
  }
  return m;
})();
const ALL_MASK = new Float32Array(NB).fill(1);
const DESC = (() => { // subtree of every bone, in topological order (BONES is parent-first)
  const d = BONES.map(() => []);
  for (let i = 0; i < NB; i++) for (let j = i; j < NB; j++) {
    let p = j;
    while (p >= 0 && p !== i) p = PARENT[p];
    if (p === i) d[i].push(j);
  }
  return d.map((a) => Int8Array.from(a));
})();

// =================================================================================================
// quaternion / vector helpers on flat Float32Arrays (x, y, z, w)
// =================================================================================================
function qmul(o, oi, a, ai, b, bi) {
  const ax = a[ai], ay = a[ai + 1], az = a[ai + 2], aw = a[ai + 3], bx = b[bi], by = b[bi + 1], bz = b[bi + 2], bw = b[bi + 3];
  o[oi] = ax * bw + aw * bx + ay * bz - az * by;
  o[oi + 1] = ay * bw + aw * by + az * bx - ax * bz;
  o[oi + 2] = az * bw + aw * bz + ax * by - ay * bx;
  o[oi + 3] = aw * bw - ax * bx - ay * by - az * bz;
}
function qnorm(o, oi) {
  const l = Math.hypot(o[oi], o[oi + 1], o[oi + 2], o[oi + 3]) || 1;
  o[oi] /= l; o[oi + 1] /= l; o[oi + 2] /= l; o[oi + 3] /= l;
}
function qconj(o, oi, a, ai) { o[oi] = -a[ai]; o[oi + 1] = -a[ai + 1]; o[oi + 2] = -a[ai + 2]; o[oi + 3] = a[ai + 3]; }
function qrot(q, qi, x, y, z, o, oi) {
  const qx = q[qi], qy = q[qi + 1], qz = q[qi + 2], qw = q[qi + 3];
  const tx = 2 * (qy * z - qz * y), ty = 2 * (qz * x - qx * z), tz = 2 * (qx * y - qy * x);
  o[oi] = x + qw * tx + (qy * tz - qz * ty);
  o[oi + 1] = y + qw * ty + (qz * tx - qx * tz);
  o[oi + 2] = z + qw * tz + (qx * ty - qy * tx);
}
function qlog(q, qi, o, oi) { // shortest-arc rotation vector (axis * angle)
  let x = q[qi], y = q[qi + 1], z = q[qi + 2], w = q[qi + 3];
  if (w < 0) { x = -x; y = -y; z = -z; w = -w; }
  const s = Math.hypot(x, y, z);
  if (s < 1e-9) { o[oi] = 2 * x; o[oi + 1] = 2 * y; o[oi + 2] = 2 * z; return; }
  const k = (2 * Math.atan2(s, w)) / s;
  o[oi] = x * k; o[oi + 1] = y * k; o[oi + 2] = z * k;
}
function qexp(v, vi, o, oi) {
  const x = v[vi], y = v[vi + 1], z = v[vi + 2], th = Math.hypot(x, y, z);
  if (th < 1e-9) { o[oi] = x / 2; o[oi + 1] = y / 2; o[oi + 2] = z / 2; o[oi + 3] = 1; qnorm(o, oi); return; }
  const s = Math.sin(th / 2) / th;
  o[oi] = x * s; o[oi + 1] = y * s; o[oi + 2] = z * s; o[oi + 3] = Math.cos(th / 2);
}
function qaxis(o, oi, ax, ay, az, ang) {
  const l = Math.hypot(ax, ay, az) || 1, s = Math.sin(ang / 2) / l;
  o[oi] = ax * s; o[oi + 1] = ay * s; o[oi + 2] = az * s; o[oi + 3] = Math.cos(ang / 2);
}
function qslerpTo(o, oi, b, bi, t) { // o = nlerp(o, b, t)
  if (t <= 0) return;
  if (t >= 1) { o[oi] = b[bi]; o[oi + 1] = b[bi + 1]; o[oi + 2] = b[bi + 2]; o[oi + 3] = b[bi + 3]; return; }
  const d = o[oi] * b[bi] + o[oi + 1] * b[bi + 1] + o[oi + 2] * b[bi + 2] + o[oi + 3] * b[bi + 3];
  const s = d < 0 ? -t : t, u = 1 - t;
  o[oi] = o[oi] * u + b[bi] * s; o[oi + 1] = o[oi + 1] * u + b[bi + 1] * s;
  o[oi + 2] = o[oi + 2] * u + b[bi + 2] * s; o[oi + 3] = o[oi + 3] * u + b[bi + 3] * s;
  qnorm(o, oi);
}
const _q4 = new Float32Array(16), _v3 = new Float32Array(12);

// Two-bone analytic IK (ANIM §6.1; theorangeduck "simple two joint IK"). All inputs in one space:
// a = root joint, b = mid joint, c = end joint, t = target, aGr/bGr = global rotations of a and b,
// pole = fallback bend direction for a straight limb. Returns local post-multipliers
// {ra, rb} (quaternions as [x,y,z,w]) so that  aLocal' = aLocal·ra  and  bLocal' = bLocal·rb.
export function solveTwoBone(a, b, c, t, aGr, bGr, pole = [0, 0, 1], out = { ra: [0, 0, 0, 1], rb: [0, 0, 0, 1], reach: 0 }) {
  const sub = (p, q) => [p[0] - q[0], p[1] - q[1], p[2] - q[2]];
  const len = (v) => Math.hypot(v[0], v[1], v[2]);
  const dot = (p, q) => p[0] * q[0] + p[1] * q[1] + p[2] * q[2];
  const cross = (p, q) => [p[1] * q[2] - p[2] * q[1], p[2] * q[0] - p[0] * q[2], p[0] * q[1] - p[1] * q[0]];
  const nrm = (v) => { const l = len(v) || 1; return [v[0] / l, v[1] / l, v[2] / l]; };
  const acosC = (x) => Math.acos(clamp(x, -1, 1));
  const eps = 1e-4;
  const ab = sub(b, a), cb = sub(b, c), ac = sub(c, a), at = sub(t, a);
  const lab = len(ab), lcb = len(cb), lat = clamp(len(at), Math.abs(lab - lcb) + eps, lab + lcb - eps);
  out.reach = len(at) - (lab + lcb);
  const acab0 = acosC(dot(nrm(ac), nrm(ab)));
  const babc0 = acosC(dot(nrm(sub(a, b)), nrm(sub(c, b))));
  const acat0 = acosC(dot(nrm(ac), nrm(at)));
  const acab1 = acosC((lcb * lcb - lab * lab - lat * lat) / (-2 * lab * lat));
  const babc1 = acosC((lat * lat - lab * lab - lcb * lcb) / (-2 * lab * lcb));
  let axis0 = cross(ac, ab);
  if (len(axis0) < 1e-6) axis0 = cross(ac, pole);
  axis0 = nrm(axis0);
  let axis1 = cross(ac, at);
  const hasA1 = len(axis1) > 1e-9;
  axis1 = hasA1 ? nrm(axis1) : [1, 0, 0];
  const invRot = (q, v) => { // rotate v by conj(q)
    _q4[0] = -q[0]; _q4[1] = -q[1]; _q4[2] = -q[2]; _q4[3] = q[3];
    qrot(_q4, 0, v[0], v[1], v[2], _v3, 0);
    return [_v3[0], _v3[1], _v3[2]];
  };
  const qa = (ax, ang, o) => { qaxis(_q4, 4, ax[0], ax[1], ax[2], ang); o[0] = _q4[4]; o[1] = _q4[5]; o[2] = _q4[6]; o[3] = _q4[7]; return o; };
  const r0 = qa(invRot(aGr, axis0), acab1 - acab0, [0, 0, 0, 1]);
  const r2 = qa(invRot(aGr, axis1), hasA1 ? acat0 : 0, [0, 0, 0, 1]);
  qa(invRot(bGr, axis0), babc1 - babc0, out.rb);
  // ra = r0 * r2
  _q4[8] = r0[0]; _q4[9] = r0[1]; _q4[10] = r0[2]; _q4[11] = r0[3];
  _q4[12] = r2[0]; _q4[13] = r2[1]; _q4[14] = r2[2]; _q4[15] = r2[3];
  qmul(_q4, 0, _q4, 8, _q4, 12);
  out.ra[0] = _q4[0]; out.ra[1] = _q4[1]; out.ra[2] = _q4[2]; out.ra[3] = _q4[3];
  return out;
}

// =================================================================================================
// gaits (ANIM §3.2–3.7, R19)
// =================================================================================================
const S = (a, clip, speed, len) => Object.freeze({ a, clip, speed, len });
export const GAIT = Object.freeze({
  walk: Object.freeze([S(0, 'walk_f', 1.5, 1.1), S(90, 'walk_l', 1.2, 1.1), S(-90, 'walk_r', 1.2, 1.1), S(180, 'walk_b', 1.2, 1.2)]),
  jog: Object.freeze([S(0, 'jog_f', 3.0, 0.84), S(45, 'jog_fl', 3.0, 0.84), S(-45, 'jog_fr', 3.0, 0.84), S(90, 'jog_l', 2.8, 0.8),
    S(-90, 'jog_r', 2.8, 0.8), S(135, 'jog_bl', 2.6, 0.8), S(-135, 'jog_br', 2.6, 0.8), S(180, 'jog_b', 2.6, 0.8)]),
  run: Object.freeze([S(0, 'run_f', 4.4, 0.72)]),       // R19: re-authored at 4.4 m/s
  sprint: Object.freeze([S(0, 'sprint_f', 5.6, 0.60)]), // R19: 5.6 m/s, chosen by the gas flag
  stance: Object.freeze([S(0, 'df_press', 1.0, 1.0), S(90, 'df_slide_l', 3.4, 0.5), S(-90, 'df_slide_r', 3.4, 0.5),
    S(135, 'df_drop_l', 2.8, 0.55), S(-135, 'df_drop_r', 2.8, 0.55), S(180, 'df_back', 2.4, 0.6)]),
  RATE: Object.freeze([0.8, 1.25]),
  STANCE_RATE: Object.freeze([0.8, 1.3]),
  SPRINT_MIN: 4.2,          // R19: sprint gait needs the gas flag and s' >= 4.2
  SPRINT_BLEND: 0.25,       // s
  FWD_ONLY: 40,             // deg: run/sprint are forward-only, fade to jog directions above this
  MOONWALK: 67.5,           // deg: forward clip weight is 0 beyond this
  YAW: Object.freeze({ walk: 720, jog: 360, run: 300, sprint: 170, stance: 540, pivot: 400, turn: 600, act: 720 }),
});
const FWD_CLIPS = new Set(['walk_f', 'jog_f', 'run_f', 'sprint_f', 'df_press']);
const HS_FOR = { idle: 'hs_stand', walk: 'hs_walk', jog: 'hs_jog', run: 'hs_run', sprint: 'hs_sprint' };
const TRANS_LEN = { start_f: 0.40, start_l90: 0.45, start_r90: 0.45, start_l180: 0.55, start_r180: 0.55, stop_jog_lf: 0.45, stop_jog_rf: 0.45,
  stop_sprint_lf: 0.60, stop_sprint_rf: 0.60, plant_45_l: 0.22, plant_45_r: 0.22, plant_90_l: 0.26, plant_90_r: 0.26, plant_135_l: 0.30,
  plant_135_r: 0.30, plant_180_l: 0.34, plant_180_r: 0.34, turn_90_l: 0.45, turn_90_r: 0.45, turn_180_l: 0.60, turn_180_r: 0.60,
  land_soft: 0.30, land_hard: 0.40, df_hipturn_l: 0.25, df_hipturn_r: 0.25 };

// =================================================================================================
// v2 clips (player.glb) — metadata MEASURED from the GLB by FK (foot contacts, sync, ball markers)
// =================================================================================================
const BOTH = (a, b) => ({ l: [[a, b]], r: [[a, b]] });
const LEGACY_META = Object.freeze({
  idle: { len: 2.0, loop: true, cat: 'loco', contacts: BOTH(0, 2.0) },
  idle_ball: { len: 1.0, loop: true, cat: 'handle', contacts: BOTH(0, 1.0), ball: { floor: [0.25, 0.75], yHand: 0.80, period: 0.50 } },
  run: { len: 0.72, loop: true, cat: 'loco', gait: 'run', speed: 4.6, sync: { lfd: 0.16, rfd: 0.52 }, contacts: { l: [[0.16, 0.32]], r: [[0.52, 0.68]] } },
  run_ball: { len: 0.72, loop: true, cat: 'handle', speed: 4.6, sync: { lfd: 0.16, rfd: 0.52 }, contacts: { l: [[0.16, 0.32]], r: [[0.52, 0.68]] }, ball: { floor: [0.18, 0.54], yHand: 0.95, period: 0.36 } },
  sprint: { len: 0.60, loop: true, cat: 'loco', gait: 'sprint', speed: 7.1, sync: { lfd: 0.14, rfd: 0.44 }, contacts: { l: [[0.14, 0.23]], r: [[0.44, 0.53]] } },
  sprint_ball: { len: 0.60, loop: true, cat: 'handle', speed: 7.1, sync: { lfd: 0.14, rfd: 0.44 }, contacts: { l: [[0.14, 0.23]], r: [[0.44, 0.53]] }, ball: { floor: [0.15, 0.45], yHand: 1.0, period: 0.30 } },
  defense: { len: 1.2, loop: true, cat: 'stance', contacts: BOTH(0, 1.2) },
  defense_move: { len: 0.5, loop: true, cat: 'stance', contacts: { l: [[0, 0.05], [0.21, 0.5]], r: [[0, 0.30], [0.46, 0.5]] } },
  celebrate: { len: 2.0, loop: true, cat: 'flow', contacts: BOTH(0, 2.0) },
  jumpshot: { len: 1.1, cat: 'shot', ev: { dipEnd: 0.15, set: 0.50, rel: 0.55 }, contacts: { l: [[0, 0.27], [0.94, 1.1]], r: [[0, 0.27], [0.94, 1.1]] }, ownLean: 1 },
  freethrow: { len: 1.6, cat: 'shot', ev: { dipEnd: 0.60, set: 0.90, rel: 1.0 }, contacts: { l: [[0, 0.95], [1.14, 1.6]], r: [[0, 0.95], [1.14, 1.6]] }, ownLean: 1 },
  layup: { len: 0.9, cat: 'finish', ev: { off: 0.22, rel: 0.55 }, contacts: { l: [[0.07, 0.14], [0.78, 0.9]], r: [[0.77, 0.9]] }, ownLean: 1 },
  dunk: { len: 1.0, cat: 'finish', ev: { slam: 0.60 }, contacts: { l: [[0.03, 0.16], [0.97, 1.0]], r: [[0.03, 0.16], [0.97, 1.0]] }, ownLean: 1 },
  alleyoop: { len: 1.0, cat: 'finish', ev: { catch: 0.35, slam: 0.60 }, contacts: { l: [[0, 0.05], [0.97, 1.0]], r: [[0, 0.05], [0.97, 1.0]] }, ownLean: 1 },
  eurostep: { len: 0.7, cat: 'finish', contacts: { l: [[0.2, 0.29]], r: [[0.39, 0.68]] }, ownLean: 1 },
  crossover: { len: 0.35, cat: 'move', hand: { start: 'r', end: 'r' }, contacts: BOTH(0, 0.35), ball: { floor: [0.09, 0.26] }, ownLean: 1 },
  spin: { len: 0.5, cat: 'move', hand: { start: 'r', end: 'r' }, contacts: BOTH(0.40, 0.5), ownLean: 1 },
  stepback: { len: 0.35, cat: 'move', hand: { start: 'r', end: 'r' }, contacts: { l: [[0, 0.02], [0.24, 0.35]], r: [[0.24, 0.35]] }, ownLean: 1 },
  pass: { len: 0.4, cat: 'pass', ev: { rel: 0.20 }, contacts: { l: [[0, 0.05], [0.15, 0.4]], r: [[0, 0.15], [0.32, 0.4]] } },
  steal: { len: 0.4, cat: 'def', contacts: { l: [[0, 0.4]], r: [[0.14, 0.4]] }, ownLean: 1 },
  block: { len: 0.9, cat: 'def', contacts: { l: [[0, 0.06], [0.8, 0.9]], r: [[0, 0.06], [0.8, 0.9]] }, ownLean: 1 },
  rebound: { len: 0.9, cat: 'board', contacts: { l: [[0, 0.06], [0.8, 0.9]], r: [[0, 0.06], [0.8, 0.9]] }, ownLean: 1 },
  stumble: { len: 0.8, cat: 'react', contacts: { l: [[0, 0.05], [0.45, 0.8]], r: [[0.14, 0.41], [0.61, 0.8]] }, ownLean: 1 },
});

// v3 clip name → v2 clip (ANIM §4.8 step 4). `_l` names are looked up through their `_r` twin and
// played mirrored. ampOf: the v2 clip is blended toward idle so its stride matches the logical gait
// speed; reverse: played backwards (backpedal); proc: the feet are stepped by Truestep (no authored
// directional footwork in v2); tfix: fixed time (s); tmap: [t0, t1] range for the logical clip;
// ping: there-and-back over the first part of the clip (fakes).
const LA = (clip, o) => Object.freeze({ clip, ...(o || {}) });
const LEGACY_ALIAS = Object.freeze({
  idle: LA('idle'), idle_b: LA('idle'), idle_tired: LA('idle'), 'idle@ball': LA('idle_ball'),
  walk_f: LA('run', { ampOf: 1 }), jog_f: LA('run', { ampOf: 1 }), jog_fr: LA('run', { ampOf: 1 }),
  walk_b: LA('run', { ampOf: 1, reverse: 1 }), jog_b: LA('run', { ampOf: 1, reverse: 1 }), jog_br: LA('run', { ampOf: 1, reverse: 1 }),
  walk_r: LA('idle', { proc: 1 }), jog_r: LA('idle', { proc: 1 }),
  run_f: LA('run'), sprint_f: LA('sprint'),
  df_stance: LA('defense'), df_press: LA('defense', { proc: 1 }), df_slide_r: LA('defense', { proc: 1 }), df_drop_r: LA('defense', { proc: 1 }),
  df_back: LA('defense', { proc: 1 }), df_help: LA('defense'), df_deny_r: LA('defense'), df_anchor: LA('defense'),
  df_hands: LA('block', { tfix: 0.42 }), df_wall_r: LA('defense_move'), df_lunge_r: LA('defense_move'), df_closeout: LA('defense_move'),
  df_charge: LA('defense'), df_charge_fall: LA('stumble'), df_swipe_r: LA('steal'), df_overreach_r: LA('steal'), df_lanejump_r: LA('steal'),
  df_pullchair_r: LA('steal'), df_block_r: LA('block'), df_contest: LA('block'), df_vert: LA('block'), df_chase_r: LA('block'),
  hs_stand_r: LA('idle_ball'), hs_walk_r: LA('idle_ball'), hs_live_r: LA('idle_ball'), hs_jog_r: LA('run_ball'), hs_run_r: LA('run_ball'),
  hs_sprint_r: LA('sprint_ball'), hs_armbar_r: LA('idle_ball'), hs_triple: LA('idle_ball', { tfix: 0 }), hs_protect_r: LA('idle_ball', { tfix: 0 }),
  hs_pickup_r: LA('idle_ball', { tfix: 0 }),
  mv_spin_r: LA('spin'), bk_spin_r: LA('spin'), mv_halfspin_r: LA('spin', { tmap: [0, 0.32] }),
  mv_stepback_r: LA('stepback'), mv_snatchback_r: LA('stepback'),
  sh_ft: LA('freethrow'), ft_routine: LA('idle_ball'), sh_pump: LA('jumpshot', { tmap: [0, 0.38], ping: 1 }),
  fn_euro_r: LA('eurostep'), dk_oop_2h: LA('alleyoop'), dk_oop_1h_r: LA('alleyoop'), dk_hang_r: LA('dunk', { tfix: 0.70 }),
  rb_tip_r: LA('rebound'), ps_fake: LA('pass', { tmap: [0, 0.2], ping: 1 }), ib_hold: LA('idle_ball', { tfix: 0 }),
  rb_swim_r: LA('steal'), rb_seal: LA('defense'), rb_seal_r: LA('defense_move'),
  air: LA('rebound', { tmap: [0.15, 0.62] }),
  gf_flex: LA('celebrate'), gf_skypoint: LA('celebrate'), gf_shimmy: LA('celebrate'), gf_wings: LA('celebrate'), gf_hi5_r: LA('celebrate'),
  gf_chestbump: LA('celebrate'), gf_jump_center: LA('rebound'),
});
const LEGACY_PREFIX = [['mv_', 'crossover'], ['bk_', 'crossover'], ['fn_', 'layup'], ['dk_', 'dunk'], ['sh_', 'jumpshot'],
  ['ps_', 'pass'], ['ib_', 'pass'], ['df_', 'defense'], ['rb_', 'rebound'], ['cx_', 'stumble'], ['gf_', 'idle'], ['po_', 'idle_ball'],
  ['sc_', 'defense']];
const LEGACY_NONE = /^(start_|stop_|plant_|turn_|land_|df_hipturn|cx_flinch|cx_getup|cx_airbump|rb_land_chin|ct_|ob_|hs_switch)/;

export function swapSide(n) {
  let m;
  if ((m = /^(.*_)(l|r)(\d*)$/.exec(n))) return m[1] + (m[2] === 'l' ? 'r' : 'l') + m[3];
  if ((m = /^(.*_[fb])(l|r)$/.exec(n))) return m[1] + (m[2] === 'l' ? 'r' : 'l');
  if ((m = /^(.*_)(l|r)f$/.exec(n))) return m[1] + (m[2] === 'l' ? 'r' : 'l') + 'f';
  return null;
}
function sideOf(n) {
  let m;
  if ((m = /_(l|r)\d*$/.exec(n)) || (m = /_[fb](l|r)$/.exec(n)) || (m = /_(l|r)f$/.exec(n))) return m[1];
  return null;
}
// family defaults (ANIM §4.8 step 3), for v3 packs
function familyOf(n) {
  const side = sideOf(n) || 'r';
  const sided = (b) => (side === 'l' ? swapSide(b) : b);
  if (n.startsWith('mv_')) return sided('mv_cross_r');
  if (n.startsWith('bk_')) return sided('bk_cross_r');
  if (n.startsWith('fn_')) return sided('fn_layup_r');
  if (n.startsWith('dk_')) return 'dk_2h';
  if (n.startsWith('sh_')) return 'sh_set_a';
  if (n.startsWith('ps_')) return 'ps_chest';
  if (n.startsWith('df_') && !/^df_(hipturn|hands)/.test(n)) return 'df_stance';
  if (n.startsWith('gf_')) return 'idle';
  if (n.startsWith('hs_') && n !== 'hs_switch_r' && n !== 'hs_switch_l') return sided('hs_stand_r');
  if (n.startsWith('rb_')) return 'rb_2h';
  if (n === 'idle_b' || n === 'idle_tired') return 'idle';
  return null;
}

// =================================================================================================
// KEY_TABLE: ANIM key → clip base + layer/priority (ANIM §5.1, §5.3)
// =================================================================================================
const TOP_PRI = { REACT_HEAVY: 1, FINISH: 2, SHOT: 3, REACT: 4, MOVE: 5, DEFACT: 6, PASS: 7, BOARD: 8, FLOW: 9, TRANSITION: 10, STANCE: 11, LOCO: 12, UPPER: 13, ADD: 14 };
const DEFAULT_DUR = { REACT_HEAVY: 1.2, FINISH: 1.0, SHOT: 1.1, REACT: 0.45, MOVE: 0.45, DEFACT: 0.5, PASS: 0.4, BOARD: 0.9, FLOW: 1.6, UPPER: 0.3, ADD: 0.2 };
export const KEY_TABLE = (() => {
  const T = {};
  const put = (top, list, o = {}) => {
    for (const item of list.trim().split(/\s+/)) {
      const [key, clip] = item.split(':');
      T[key] = { key, clip, top, pri: TOP_PRI[top], ...o };
    }
  };
  put('MOVE', 'hesi:mv_hesi inout:mv_inout cross:mv_cross btl:mv_btl btb:mv_btb spin:mv_spin halfspin:mv_halfspin stepback:mv_stepback snatchback:mv_snatchback rock:mv_rock rock_x:mv_rock_x jab:mv_jab rip:mv_rip protect:hs_protect', { handed: true });
  put('MOVE', 'bk_cross:bk_cross bk_btl:bk_btl bk_btb:bk_btb bk_hesi:bk_hesi bk_spin:bk_spin', { handed: true, legs: 'loco' });
  put('MOVE', 'pickup:hs_pickup handswitch:hs_switch', { handed: true, mask: 'upper' });
  put('MOVE', 'triple:hs_triple', { loop: true });
  put('MOVE', 'pump:sh_pump catch_dip:ct_dip');
  put('SHOT', 'jumper:sh_set', { variants: ['a', 'b', 'c'] });
  put('SHOT', 'quick:sh_quick fade:sh_fade hop:sh_hop postfade:sh_postfade ft:sh_ft ft_routine:ft_routine');
  put('SHOT', 'pullup:sh_pullup_f', { hand1: true });
  put('SHOT', 'hook:sh_hook', { sided: true });
  put('FINISH', 'gather:fn_gather layup:fn_layup reverse:fn_reverse floater:fn_floater scoop:fn_scoop euro:fn_euro hopstep:fn_hop spinlay:fn_spin cradle:fn_cradle airswitch:fn_switch dunk1:dk_1h tomahawk:dk_tomahawk oop1:dk_oop_1h tip:rb_tip', { handed: true });
  put('FINISH', 'hang:dk_hang', { handed: true, loop: true });
  put('FINISH', 'dunk2:dk_2h standdunk:dk_stand oop2:dk_oop_2h putback:dk_putback');
  put('PASS', 'pass_chest:ps_chest pass_bounce:ps_bounce pass_overhead:ps_overhead pass_jump:ps_jump inbound_pass:ib_pass passfake:ps_fake');
  put('PASS', 'pass_push:ps_push pass_lob:ps_lob pass_wrap:ps_wrap pass_btb:ps_btb handoff:ps_handoff', { handed: true });
  put('FLOW', 'inbound_hold:ib_hold', { loop: true });
  put('UPPER', 'catch:ct_chest catch_high:ct_high catch_low:ct_low');
  put('UPPER', 'call:ob_call', { sided: true });
  put('DEFACT', 'closeout:df_closeout contest:df_contest vert:df_vert charge:df_charge');
  put('DEFACT', 'wall:df_wall lunge:df_lunge hipturn:df_hipturn block:df_block chase:df_chase swipe:df_swipe overreach:df_overreach lanejump:df_lanejump pullchair:df_pullchair', { sided: true });
  put('REACT_HEAVY', 'charge_fall:df_charge_fall drop:cx_drop fall:cx_fall_back getup:cx_getup');
  put('BOARD', 'rebound:rb_2h chin:rb_land_chin screen_set:sc_set pop:sc_pop slip:sc_slip');
  put('BOARD', 'rebound1:rb_1h swim:rb_swim roll:sc_roll screen_turn:sc_turn45', { sided: true });
  put('BOARD', 'dropstep:po_dropstep postspin:po_spin posthop:po_hop shimmy:po_shimmy faceup:po_faceup', { handed: true });
  put('BOARD', 'backdown:po_backdown', { handed: true, loop: true });
  put('REACT', 'bump:cx_bump stagger:cx_stagger', { dir4: true });
  put('REACT', 'freeze:cx_freeze');
  put('REACT', 'fumble:cx_fumble', { handed: true });
  put('ADD', 'flinch:cx_flinch', { dir4: true });
  put('FLOW', 'jumpball:gf_jump_center foul_ack:gf_foul_ack palms:gf_palms chestbump:gf_chestbump');
  put('FLOW', 'jumpring:gf_jump_ring dejected:gf_dejected', { loop: true });
  put('FLOW', 'celebrate:gf_flex', { loop: true, alts: ['gf_flex', 'gf_skypoint', 'gf_shimmy', 'gf_wings'] });
  put('FLOW', 'hi5:gf_hi5', { sided: true });
  // gameplay durations (constants are the single source of timing, R6/R7)
  const durOf = {};
  for (const tab of [C.MOVES, C.PASSES]) if (tab) for (const m of Object.values(tab)) {
    if (!m.animKey || !m.dur || m.held) continue;
    if (!(m.animKey in durOf)) durOf[m.animKey] = m.dur;
    if (m.animKeySwap && !(m.animKeySwap in durOf)) durOf[m.animKeySwap] = m.dur; // Feel-Out beat: rock / rock_x share one duration
  }
  for (const k in T) { T[k].dur = durOf[k] ?? DEFAULT_DUR[T[k].top] ?? 0.5; Object.freeze(T[k]); }
  return Object.freeze(T);
})();
const DUR_FROM_CONST = new Set([C.MOVES, C.PASSES].flatMap((t) => (t ? Object.values(t).filter((m) => m.animKey && m.dur && !m.held).flatMap((m) => (m.animKeySwap ? [m.animKey, m.animKeySwap] : [m.animKey])) : [])));
const SHOT_IDEAL = (() => {
  const o = { ft: FT_IDEAL, ft_routine: FT_IDEAL };
  if (C.SHOTS) for (const s of Object.values(C.SHOTS)) if (s.animKey && !(s.animKey in o)) o[s.animKey] = s.ideal;
  return o;
})();
// ball hand after each move key (constants are the single source, R6/R7): a Feel-Out beat keeps the
// hand on `rock` and swaps it on its between-the-legs variant `rock_x` (animKeySwap)
const MOVE_SWAP = (() => {
  const o = { rock: false, rock_x: true, handswitch: true };
  if (C.MOVES) for (const m of Object.values(C.MOVES)) {
    if (!m.animKey) continue;
    if (m.animKeySwap) { o[m.animKey] = false; o[m.animKeySwap] = true; continue; }
    if (!(m.animKey in o) || m.handAfter === 'swap') o[m.animKey] = m.handAfter === 'swap';
  }
  for (const k of ['cross', 'btl', 'btb', 'bk_cross', 'bk_btl', 'bk_btb']) if (!(k in o)) o[k] = true;
  return o;
})();
// Hand-aware ball path for moves whose clip carries no authored ball data (v2 stand-ins, or a v3 clip
// without `ball`): fractions of the move for the ball leaving the start hand, the floor contact and the
// catch, plus where the floor contact sits (ANIM §4.4 bodies): front = under the knees, legs = between
// the feet, back = behind the heels, side = beside the end hand (spin pull), same = start-hand side.
// keys not listed keep the ball in the start hand (pocket moves, Hip Tuck, pickups, shots).
const MOVE_BALL = Object.freeze({
  cross: { out: 0.20, floor: 0.40, in: 0.60, at: 'front' }, bk_cross: { out: 0.20, floor: 0.40, in: 0.60, at: 'front' },
  btl: { out: 0.24, floor: 0.42, in: 0.62, at: 'legs' }, bk_btl: { out: 0.24, floor: 0.42, in: 0.62, at: 'legs' },
  btb: { out: 0.28, floor: 0.46, in: 0.66, at: 'back' }, bk_btb: { out: 0.28, floor: 0.46, in: 0.66, at: 'back' },
  rock_x: { out: 0.28, floor: 0.48, in: 0.70, at: 'legs' }, handswitch: { out: 0.0, floor: 0.5, in: 1.0, at: 'front' },
  spin: { out: 0.48, floor: 0.62, in: 0.76, at: 'side' }, bk_spin: { out: 0.48, floor: 0.62, in: 0.76, at: 'side' },
  hesi: { out: 0.14, floor: 0.36, in: 0.58, at: 'same' }, bk_hesi: { out: 0.14, floor: 0.36, in: 0.58, at: 'same' },
  inout: { out: 0.10, floor: 0.30, in: 0.52, at: 'same' }, rock: { out: 0.15, floor: 0.45, in: 0.75, at: 'same' },
  halfspin: { out: 0.40, floor: 0.58, in: 0.76, at: 'same' }, snatchback: { out: 0.12, floor: 0.34, in: 0.56, at: 'same' },
  stepback: { out: 0.08, floor: 0.26, in: 0.44, at: 'same' },
});
const FLIGHT_LAG = ((C.GP && C.GP.SHOT && C.GP.SHOT.FLIGHT_LAG) || 60) / 1000; // R8: ball launch after the release input (s)
const AIR_TOPS = new Set(['FINISH', 'SHOT', 'DEFACT', 'BOARD', 'REACT_HEAVY']);
const OWN_LEAN_TOPS = new Set(['MOVE', 'SHOT', 'FINISH', 'DEFACT', 'REACT', 'REACT_HEAVY', 'BOARD']);

const PRED_HALF_LIFE = 0.035;   // inertialization half-life of a local predicted act start (ANIM §7.3, T6)
function halfLifeFor(from, to) {
  if (to === 'REACT' || to === 'REACT_HEAVY') return 0.04;
  if (to === 'FLOW') return 0.15;
  if (to === 'SHOT' || to === 'FINISH' || to === 'TRANSITION') return 0.06;
  if (to === 'MOVE' || to === 'DEFACT' || to === 'PASS' || to === 'BOARD') return 0.05;
  if (from === 'SHOT' || from === 'FINISH') return 0.12;
  return 0.10;
}

// =================================================================================================
// ClipBank: clip catalog (meta) + compiled tracks; name resolution with fallbacks (ANIM §4.8)
// =================================================================================================
function normMeta(name, m) {
  const o = { ...m };
  o.name = name;
  o.len = +o.len || 1;
  o.loop = !!o.loop;
  if (o.loop == null) o.loop = false;
  return o;
}
export class ClipBank {
  // meta: anims.json object ({clips:{...}}), or null for the v2 clips only (Node tests).
  constructor(meta = null, opts = {}) {
    this.meta = new Map();
    this.tracks = new Map();
    this.requireTracks = !!opts.requireTracks;
    this.rev = 0;
    this._cache = new Map();
    this.rest = null;
    this.hasV3 = false;
    if (!opts.noLegacy) for (const [n, m] of Object.entries(LEGACY_META)) this.meta.set(n, normMeta(n, { ...m, legacy: true }));
    if (meta) this.addMeta(meta);
  }
  static legacyMeta() { return { version: 2, clips: JSON.parse(JSON.stringify(LEGACY_META)) }; }

  addMeta(meta) {
    const clips = meta && (meta.clips || meta);
    if (!clips || typeof clips !== 'object') return;
    for (const [n, m] of Object.entries(clips)) {
      if (!m || typeof m !== 'object' || !('len' in m)) continue;
      this.meta.set(n, normMeta(n, m));
      if (!LEGACY_META[n]) this.hasV3 = true;
    }
    this._bump();
  }

  // Compile THREE.AnimationClips (player.glb legacy clips or an anims pack) into flat tracks.
  addClips(animations) {
    if (!animations || !animations.length) return;
    for (const clip of animations) {
      const rot = new Array(NB).fill(null);
      let pel = null, ball = null;
      for (const tr of clip.tracks) {
        const dot = tr.name.lastIndexOf('.');
        const node = tr.name.slice(0, dot), prop = tr.name.slice(dot + 1);
        const bi = BI[node];
        if (bi === undefined) continue;
        const data = { t: Float32Array.from(tr.times), v: Float32Array.from(tr.values) };
        if (prop === 'quaternion') rot[bi] = data;
        else if (prop === 'position') { if (bi === BI.pelvis) pel = data; else if (bi === BI.ball) ball = data; }
      }
      this.tracks.set(clip.name, { name: clip.name, len: clip.duration, rot, pel, ball });
      if (!this.meta.has(clip.name)) this.meta.set(clip.name, normMeta(clip.name, { len: clip.duration, loop: false }));
      const m = this.meta.get(clip.name);
      if (ball && m.ball && m.ball.yHand == null) m.ball.yHand = ball.v[1];
      if (!LEGACY_META[clip.name]) this.hasV3 = true;
    }
    this.requireTracks = true;
    this._bump();
  }

  setRest(q, p) { if (!this.rest) this.rest = { q: Float32Array.from(q), p: Float32Array.from(p) }; }
  _bump() { this.rev++; this._cache.clear(); }
  has(n) { return this.meta.has(n) && (!this.requireTracks || this.tracks.has(n)); }
  info(n) { return this.meta.get(n) || null; }

  // → {name, want, mirror, meta, src, amp?, ampOf?, reverse?, proc?, tfix?, tmap?, ping?, legacy} or null
  resolve(want) {
    if (this._cache.has(want)) return this._cache.get(want);
    const d = this._resolve(want);
    if (d && d.src !== 'exact' && d.src !== 'legacy-direct') {
      const core = d.legacy ? 'legacy' : d.src;
      if (this.hasV3 && core === 'legacy' && !LEGACY_NONE.test(want)) warnOnce('clip:' + want, `animation clip "${want}" missing — using v2 "${d.name}"`);
    }
    this._cache.set(want, d);
    return d;
  }
  _exact(n, want, mirror, src) {
    if (!n || !this.has(n)) return null;
    const meta = this.meta.get(n);
    return Object.freeze({ name: n, want, mirror, meta, src, legacy: !!meta.legacy });
  }
  _resolve(want) {
    if (want.endsWith('@ball')) {
      const base = want.slice(0, -5);
      if (this.hasV3 && this.has('hs_stand_r')) return this._resolve(base);
      return this._legacy(want) || this._resolve(base);
    }
    let d = (!LEGACY_META[want] && this._exact(want, want, false, 'exact'));
    if (d) return d;
    const sw = swapSide(want);
    if (sw && !LEGACY_META[sw]) { d = this._exact(sw, want, true, 'mirror'); if (d) return d; }
    const fam = familyOf(want);
    if (fam && fam !== want && !LEGACY_META[fam]) {
      // an unsided family stand-in (df_stance for df_wall_l, sh_set_a for a lefty jumper…) plays
      // mirrored for the left-side want, so _l/_r stay true mirror images of each other
      d = this._exact(fam, want, !swapSide(fam) && sideOf(want) === 'l', 'family');
      if (d) return d;
      const fs = swapSide(fam);
      if (fs) { d = this._exact(fs, want, true, 'family'); if (d) return d; }
    }
    if (LEGACY_META[want] && this.has(want)) return this._exact(want, want, false, 'legacy-direct');
    return this._legacy(want);
  }
  _legacy(want) {
    if (LEGACY_NONE.test(want)) return null;
    let a = LEGACY_ALIAS[want], mirror = false;
    if (!a) {
      const sw = swapSide(want);
      if (sw && LEGACY_ALIAS[sw]) { a = LEGACY_ALIAS[sw]; mirror = sideOf(want) === 'l' || /_[fb]l$/.test(want); }
    }
    if (!a) {
      const p = LEGACY_PREFIX.find(([pre]) => want.startsWith(pre));
      if (p) { a = { clip: p[1] }; mirror = sideOf(want) === 'l'; }
    }
    if (!a || !this.has(a.clip)) return null;
    const meta = this.meta.get(a.clip);
    return Object.freeze({ name: a.clip, want, mirror, meta, src: 'legacy', legacy: true,
      ampOf: !!a.ampOf, reverse: !!a.reverse, proc: !!a.proc, tfix: a.tfix, tmap: a.tmap, ping: !!a.ping });
  }
}

// =================================================================================================
// clip timing helpers (pure)
// =================================================================================================
// stride phase (0 = left foot down, 0.5 = right foot down) → clip time (ANIM §3.3 marker warp)
function phaseTime(phi, d) {
  const m = d.meta, len = m.len;
  phi = frac(phi);
  if (d.reverse) {
    const cl = m.contacts && m.contacts[d.mirror ? 'r' : 'l'];
    const lEnd = cl && cl[0] ? cl[0][1] : 0;
    return frac((lEnd - phi * len) / len) * len;
  }
  const sy = m.sync;
  if (!sy) return phi * len;
  let lfd = d.mirror ? sy.rfd : sy.lfd, rfd = d.mirror ? sy.lfd : sy.rfd;
  if (rfd < lfd) rfd += len;
  const t = phi < 0.5 ? lfd + (rfd - lfd) * (phi / 0.5) : rfd + (lfd + len - rfd) * ((phi - 0.5) / 0.5);
  return frac(t / len) * len;
}
// one-shot logical time t of a logical length L → resolved clip time
function actTime(d, t, L, loop) {
  const len = d.meta.len;
  if (d.tfix != null) return Math.min(d.tfix, len);
  if (loop) return frac(t / len) * len;
  let u = clamp(t / (L || len), 0, 1);
  if (d.ping) u = 1 - Math.abs(1 - 2 * u);
  if (d.tmap) return lerp(d.tmap[0], Math.min(d.tmap[1], len), u);
  return Math.min(u * len, len - 1e-4);
}
function inContact(d, t, side, pad = 0) {
  const c = d.meta.contacts;
  if (!c) return d.meta.cat === 'loco' || d.meta.cat === 'stance' || d.meta.cat === 'handle' ? 1 : 0;
  const iv = c[d.mirror ? (side === 'l' ? 'r' : 'l') : side];
  if (!iv) return 0;
  const len = d.meta.len;
  for (const [a, b] of iv) {
    const a2 = a - pad, b2 = b + pad;
    if (t >= a2 && t <= b2) return 1;
    if (d.meta.loop && (t + len >= a2 && t + len <= b2 || t - len >= a2 && t - len <= b2)) return 1;
  }
  return 0;
}

// direction blend over sample angles (deg) with the anti-moonwalk warp (ANIM §3.4)
function dirBlend(samples, phi, out) {
  out.length = 0;
  const n = samples.length;
  if (n === 1) { out.push([0, 1]); return out; }
  // samples sorted by angle in (-180, 180]
  const idx = samples.map((s, i) => i).sort((a, b) => samples[a].a - samples[b].a);
  let lo = idx[n - 1], hi = idx[0], aLo = samples[lo].a - 360, aHi = samples[hi].a;
  for (let i = 0; i < n; i++) {
    const a = samples[idx[i]].a;
    if (a <= phi) { lo = idx[i]; aLo = a; hi = idx[(i + 1) % n]; aHi = i + 1 < n ? samples[hi].a : samples[hi].a + 360; }
  }
  if (phi < samples[idx[0]].a) { lo = idx[n - 1]; aLo = samples[lo].a - 360; hi = idx[0]; aHi = samples[hi].a; }
  let t = aHi > aLo ? (phi - aLo) / (aHi - aLo) : 0;
  const fLo = samples[lo].a === 0, fHi = samples[hi].a === 0;
  if ((fLo || fHi) && Math.abs(aHi - aLo) >= 89) {
    const side = clamp(Math.abs(phi) / GAIT.MOONWALK, 0, 1);
    t = fLo ? side : 1 - side;
  }
  if (t <= 1e-6) out.push([lo, 1]);
  else if (t >= 1 - 1e-6) out.push([hi, 1]);
  else { out.push([lo, 1 - t]); out.push([hi, t]); }
  return out;
}

// =================================================================================================
// MotionDeck — pure logic core
// =================================================================================================
const SUB = 1 / 120;          // fixed logic sub-step (game time), so replays at any speed match
const MAX_SUBS = 36;
const DISCRETE = ['animKey', 'animSeq', 'flags', 'hasBall', 'defending', 'pstate', 'ph', 'local', 'ballHand', 'live', 'stick', 'shotHeld', 'guard'];
const other = (h) => (h === 'l' ? 'r' : 'l');
const HS_LIVE_DIST = 2.0;    // m: a defender this close turns the stand/walk dribble into hs_live (ANIM §4.3)
const HS_LIVE_BLEND = 0.25;  // s

function newEntry() { return { want: '', d: null, w: 0, t: 0, rate: 0, speed: 0, len: 0, kind: '', amp: 1, pad: 0, group: '' }; }

export class MotionDeck {
  // meta: anims.json object, a ClipBank, or null (v2 clips). opts: {id, heightScale, bounceScale}
  constructor(meta = null, opts = {}) {
    this.bank = meta instanceof ClipBank ? meta : new ClipBank(meta);
    this.id = opts.id | 0;
    this.k = opts.heightScale || 1;
    this.bounceScale = opts.bounceScale || 1;
    this.lefty = !!opts.lefty;
    this._lefty = new Map();
    this._loco = Array.from({ length: 16 }, newEntry);
    this._plan = { base: [], upper: [], full: [], wU: 0, wF: 0, fullMask: 'all', switches: [], bodyYaw: 0, twist: 0,
      lean: { roll: 0, pitch: 0 }, dip: 0, contact: { l: 1, r: 1 }, proc: 0, tsW: 1, gazeW: 1, ball: null, ev: null, top: 'LOCO' };
    this._pool = Array.from({ length: 24 }, newEntry);
    this._pi = 0;
    this._db = [];
    this.reset(opts);
  }

  reset(opts = {}) {
    if (opts.id != null) this.id = opts.id | 0;
    if (opts.heightScale) this.k = opts.heightScale;
    if (opts.lefty != null) this.lefty = !!opts.lefty;
    this.style = hash01(this.id * 977 + 13);
    this.time = 0; this.subN = -1; this.prevIn = null; this.cur = {}; this.si = {};
    this.px = 0; this.pz = 0; this.py = 0;
    this.vx = 0; this.vz = 0; this.s = 0; this.sp = 0; this.heading = 0; this.phi = 0;
    this.svx = { x: 0, v: 0 }; this.svz = { x: 0, v: 0 }; this.svy = { x: 0, v: 0 };
    this.hb = new Float32Array(64 * 3); this.hbN = 0; this.hbI = 0; // ring: time, heading, speed
    this.phiS = hash01(this.id * 7); this.f = 0;
    this.tIdle = hash01(this.id * 3) * 2; this.tDef = hash01(this.id * 5) * 1.2; this.tLoop = 0;
    this.phiD = 0; this.fd = 0; this.ballPrev = false;
    this.bodyYaw = 0; this.yawInit = false; this.moving = false; this.turnHold = 0;
    this.twist = { x: 0, v: 0 }; this.roll = { x: 0, v: 0 }; this.pitch = { x: 0, v: 0 }; this.dip = { x: 0, v: 0 };
    this.sprintW = 0; this.gw = { idle: 1, walk: 0, jog: 0, run: 0, sprint: 0 };
    this.act = null; this.trans = null; this.upperOv = null; this.add = null;
    this.lastKey = 0; this.lastSeq = -1;
    this.top = 'LOCO';
    this.stanceOn = false; this.stanceBroken = false; this.hipT = 0; this.stanceWas = false;
    this.idleTime = 1; this.idleBefore = 1; this.fastAgo = 9; this.peakS = 0; this.peakSprint = 0; this.prevSp = 0;
    this.plantPrev = false; this.plantCool = 0;
    this.air = false; this.airPeakVy = 0; this.airT = 0;
    this.visHand = 'r'; this.logHand = 'r'; this.handErrT = 0; this.handSwitch = false; this.hsw = null;
    this.liveW = 0; this.holdT = 0; this.holdKind = ''; this.releaseReq = false;
    this.lastContact = { l: 1, r: 1 };
    this.switches = [];
    this.ev = { bounced: 0, rim: 0, footfall: [], land: 0 };
    this.counters = { plants: 0, starts: 0, stops: 0, turns: 0, violations: 0, lowerPri: 0, warpJumps: 0, predAdopt: 0, predMiss: 0 };
    this.lastPlan = null;
  }

  setHeightScale(k) { if (k > 0) this.k = k; }

  // ------------------------------------------------------------------ frame entry
  // inp: {x,z,y, vx?,vz?, speed?, facing, animKey, animU, animSeq, flags, hasBall, ballHand?, pstate, shotMs,
  //       shotIdeal?, ph, defending?, local?, live?, stick?}
  step(dt, inp) {
    const I = this._copyIn(inp, this.cur);
    if (!this.prevIn) {
      this.prevIn = this._copyIn(I, {});
      this.px = I.x; this.pz = I.z; this.py = I.y;
      this.bodyYaw = I.facing || 0; this.yawInit = true;
      this.time = 0; this.subN = 0;
      this._runSub(0, I, I, 1, true);
      return this._build(0, I);
    }
    dt = Math.max(0, +dt || 0);
    const t0 = this.time, t1 = t0 + dt;
    let nEnd = Math.floor(t1 / SUB + 1e-7);
    let n = this.subN + 1;
    if (nEnd - n + 1 > MAX_SUBS) n = nEnd - MAX_SUBS + 1;
    for (; n <= nEnd; n++) {
      const tau = n * SUB;
      const a = dt > 0 ? clamp((tau - t0) / dt, 0, 1) : 1;
      this._runSub(tau, this.prevIn, I, a, tau > t1 - SUB + 1e-7);
    }
    this.subN = nEnd;
    this.time = t1;
    this._copyIn(I, this.prevIn);
    return this._build(t1 - nEnd * SUB, I);
  }

  _copyIn(src, o) {
    o.x = +src.x || 0; o.z = +src.z || 0; o.y = +src.y || 0;
    o.hasVel = src.vx != null && src.vz != null;
    o.vx = +src.vx || 0; o.vz = +src.vz || 0;
    o.speed = src.speed != null ? +src.speed : null;
    o.facing = +src.facing || 0;
    o.animU = +(src.animU ?? src.actionU) || 0;
    o.shotMs = src.shotMs != null ? +src.shotMs : (src.shootHold ? (src.shootHold * 1000) / 60 : 0);
    o.shotIdeal = src.shotIdeal || 0;
    o.animKey = src.animKey != null ? src.animKey | 0 : this._legacyKey(src);
    o.animSeq = src.animSeq != null ? src.animSeq | 0 : (o.animKey ? 1 : 0);
    o.flags = src.flags != null ? src.flags | 0 : 0;
    o.hasBall = !!src.hasBall; o.defending = !!src.defending; o.pstate = src.pstate || 'free'; o.ph = src.ph || 'play';
    o.local = !!src.local; o.ballHand = src.ballHand || null; o.live = !!src.live; o.stick = +src.stick || 0;
    o.shotHeld = src.shotHeld == null ? null : !!src.shotHeld;
    o.guard = src.guard == null || !Number.isFinite(+src.guard) ? null : +src.guard;
    return o;
  }
  _legacyKey(src) {
    const a = src.action;
    if (a && a !== 'none' && V2_ACTION_KEY[a]) return ANIM[V2_ACTION_KEY[a]] | 0;
    if (src.pstate === 'stumble') return ANIM.drop | 0;
    if (src.pstate === 'shoot') return ANIM.jumper | 0;
    if (src.pstate === 'ft' && src.shootHold > 0) return ANIM.ft | 0;
    return 0;
  }

  // last: this is the frame's last sub-step (the grid point within one SUB before the frame end)
  _runSub(tau, P, I, a, last) {
    const si = this.si;
    si.x = lerp(P.x, I.x, a); si.z = lerp(P.z, I.z, a); si.y = lerp(P.y, I.y, a);
    si.hasVel = I.hasVel; si.vx = lerp(P.vx, I.vx, a); si.vz = lerp(P.vz, I.vz, a);
    si.speed = I.speed == null ? null : lerp(P.speed ?? I.speed, I.speed, a);
    si.facing = P.facing + wrap(I.facing - P.facing) * a;
    si.animU = lerp(P.animU, I.animU, a); si.shotMs = lerp(P.shotMs, I.shotMs, a); si.shotIdeal = I.shotIdeal;
    // discrete fields (flags, keys, ball, phase) take the frame's new values on its last sub-step
    // (the grid point floor(t1 / SUB)·SUB, fixed by the frame end alone, so replays at any speed
    // still match). Holding them until a sub-step landed exactly on the frame end delayed every
    // edge to the next rendered frame whenever t1 was off the 1/120 s grid (a predicted plant
    // showed on frame +2, ANIM T6).
    const D = last || a >= 1 ? I : P;
    for (const k of DISCRETE) si[k] = D[k];
    this.subTime = tau;
    this._I = si;
    this._sub(SUB, si);
  }

  // ------------------------------------------------------------------ one fixed sub-step
  _sub(dt, I) {
    const k = this.k;
    // ---- kinematics
    let vx, vz;
    const jump = Math.hypot(I.x - this.px, I.z - this.pz);
    if (jump > 1.5) { this.px = I.x; this.pz = I.z; this.ev.teleport = 1; }
    if (I.hasVel) { vx = I.vx; vz = I.vz; }
    else {
      vx = (I.x - this.px) / dt; vz = (I.z - this.pz) / dt;
      const m = Math.hypot(vx, vz);
      if (I.speed != null) {
        if (m > 0.05) { vx *= I.speed / m; vz *= I.speed / m; }
        else if (I.speed > 0.05) { vx = Math.sin(this.heading) * I.speed; vz = Math.cos(this.heading) * I.speed; }
        else { vx = 0; vz = 0; }
      }
    }
    const vm = Math.hypot(vx, vz);
    if (vm > 12) { vx *= 12 / vm; vz *= 12 / vm; }
    this.px = I.x; this.pz = I.z;
    this.vx = vx; this.vz = vz; this.s = Math.hypot(vx, vz); this.sp = this.s / k;
    spring(this.svx, vx, 12, dt); spring(this.svz, vz, 12, dt);
    if (this.sp > 0.3) this.heading = Math.atan2(vx, vz);
    // heading/speed history (0.5 s)
    const hi = this.hbI * 3;
    this.hb[hi] = this.subTime; this.hb[hi + 1] = this.heading; this.hb[hi + 2] = this.sp;
    this.hbI = (this.hbI + 1) % 64; this.hbN = Math.min(64, this.hbN + 1);
    // vertical
    const dy = (I.y - this.py) / dt; this.py = I.y;
    spring(this.svy, clamp(dy, -12, 12), 20, dt);
    // local velocity angle (deg, + = player's left)
    const by = this.bodyYaw, fx = Math.sin(by), fz = Math.cos(by), lx = Math.cos(by), lz = -Math.sin(by);
    this.phi = this.sp > 0.05 ? Math.atan2(vx * lx + vz * lz, vx * fx + vz * fz) / D2R : 0;

    // ---- stance
    const F = I.flags | 0;
    if (F & FL.stance) MotionDeck.serverStance = true;
    const stanceWant = !!(F & FL.stance) || (!MotionDeck.serverStance && I.defending && !I.hasBall && this.sp < 3.8 && !(F & FL.gas));
    if (!stanceWant || this.sp < 2.0) this.stanceBroken = false;
    if (stanceWant && !this.stanceWas && this.sp < 2.0) this.stanceBroken = false;
    this.stanceWas = stanceWant;

    // ---- discrete anims, act clock
    this._anim(dt, I);
    this._advanceAct(dt, I);
    this._advanceOverlays(dt, I);

    // ---- air / land
    this._air(dt, I);

    // ---- stance hip-turn (ANIM §3.7) and stance state
    const stanceNow = stanceWant && !this.stanceBroken;
    if (stanceNow && this.sp > 3.0 && (Math.abs(this.phi) > 150 || this.sp > 4.4)) {
      this.hipT += dt;
      if (this.hipT > 0.15) { this.stanceBroken = true; this.hipT = 0; this._startTrans(`df_hipturn_${this.phi >= 0 ? 'l' : 'r'}`, 'hipturn', { yawTo: this.heading, yawRate: 720 }); }
    } else this.hipT = 0;
    if (!stanceWant && this.stanceOn && this.sp > 3 && !this.act) this._startTrans(`df_hipturn_${this.phi >= 0 ? 'l' : 'r'}`, 'hipturn', { yawTo: this.heading, yawRate: 720 });
    const st = stanceWant && !this.stanceBroken;
    if (st !== this.stanceOn && !this.act) this._switch('all', 0.10);
    this.stanceOn = st;

    // ---- kinematic transitions (LOCO/STANCE only)
    this._kinematics(dt, I, F);

    // ---- body yaw
    this._bodyYaw(dt, I);

    // ---- gait weights + Stride Sync
    this._gait(dt, I, F);

    // ---- Handle Stream dribble clock
    this._dribble(dt, I);

    // ---- Lean / twist / landing dip springs
    this._springs(dt, I);

    this.top = this.act && !this.act.done ? this.act.top : this.trans ? 'TRANSITION' : this.air ? 'AIR' : this.stanceOn ? 'STANCE' : 'LOCO';
    this.prevSp = this.sp;
  }

  _switch(mask, h) { this.switches.push({ mask, h }); }

  // ------------------------------------------------------------------ discrete animation keys (ANIM §5.2)
  _anim(dt, I) {
    const key = I.animKey | 0, seq = I.animSeq | 0;
    const first = this.lastSeq < 0;
    const newSeq = !first && seq !== this.lastSeq, keyChanged = key !== this.lastKey;
    if (first) {
      if (key) this._startAct(key, seq, I, false, true);
    } else if (key && (newSeq || keyChanged)) {
      const a = this.act;
      if (a && a.pending && a.key === key && newSeq && this.subTime - a.predAt <= 0.3 + dt) {
        a.pending = false; a.seq = seq; a.adoptT = this.subTime; a.u0 = I.animU || 0; a.uT0 = this.subTime; this.counters.predAdopt++;
      } else {
        if (a && a.pending) { this.counters.predMiss++; }
        this._startAct(key, seq, I, false, false, a && a.pending ? 0.06 : null);
      }
    } else if (keyChanged && !key && this.act && !this.act.pending && !this.act.done) {
      const a = this.act;
      const left = a.L - a.t;
      if (a.loop || a.top === 'SHOT' && a.holding || left > 0.15 || a.top === 'FLOW') this._endAct(a);
    }
    this.lastKey = key; this.lastSeq = seq;
  }

  _clipName(e, hand, side, seq) {
    let n = e.clip;
    if (e.alts) n = e.alts[Math.floor(hash01(this.id * 131 + seq) * e.alts.length)];
    if (e.variants) n += '_' + e.variants[Math.floor(this.style * e.variants.length)];
    if (e.handed) n += '_' + hand;
    else if (e.hand1) n += hand;
    else if (e.sided) n += '_' + side;
    else if (e.dir4) n += '_' + (this.contactDir || 'f');
    return n;
  }

  // ball hand: explicit field > server flag (once the server is known to send it) > logical chain of moves
  _serverHand(I) {
    if (I.ballHand) return I.ballHand;
    if (I.flags & FL.ballL) MotionDeck.serverBallL = true;
    if (MotionDeck.serverBallL) return (I.flags & FL.ballL) ? 'l' : 'r';
    return this.logHand;
  }

  // Ball hand a new act starts from (hand-aware moves): a chained move starts from where the previous
  // one left the ball (its end hand once the ball passed the floor contact), a move out of the Handle
  // Stream from the visual dribble hand (the server may already have flipped the flag on the press
  // tick), otherwise the server hand.
  _startHand(I) {
    const prev = this.act && !this.act.done ? this.act : null;
    if (prev && prev.top === 'MOVE' && prev.ballMove) {
      const f = prev.bp ? prev.bp.floor : 0.5;
      return prev.t >= prev.L * f ? prev.endHand : prev.hand;
    }
    if (I.hasBall && this.ballPrev) return this.hsw ? this.hsw.to : this.visHand;
    return this._serverHand(I);
  }
  // lefty shooters play the mirrored shot set (ANIM §4.5); the cached copy keeps resolve() frozen
  _mirrored(d) {
    if (!d) return d;
    let m = this._lefty.get(d);
    if (!m) { m = Object.freeze({ ...d, mirror: !d.mirror }); this._lefty.set(d, m); }
    return m;
  }

  _startAct(key, seq, I, predicted, joined = false, hForce = null) {
    const name = typeof key === 'number' ? ANIM_KEYS[key] : key;
    const e = KEY_TABLE[name];
    if (!e) return null;
    const keyIdx = ANIM[name] | 0;
    const hand = this._startHand(I);
    const side = (I.flags & FL.side) ? 'l' : 'r';
    if (e.top === 'SHOT') this.releaseReq = false;
    const lefty = this.lefty && e.top === 'SHOT';
    const want = this._clipName(e, lefty && e.hand1 ? other(hand) : hand, side, seq | 0);
    let d = this.bank.resolve(want);
    if (lefty) d = this._mirrored(d);
    if (e.top === 'UPPER') {
      this.upperOv = { key: keyIdx, name, e, want, d, t: 0, L: d ? d.meta.len : e.dur, seq };
      this._switch('upper', 0.08);
      return this.upperOv;
    }
    if (e.top === 'ADD') { this.add = { key: keyIdx, name, e, want, d, t: 0, L: d ? d.meta.len : e.dur, seq }; return this.add; }
    const exact = this.bank.info(want);
    let L = exact && !exact.legacy ? exact.len : e.dur;
    if (e.top === 'SHOT' || (e.top === 'FINISH' && !(exact && !exact.legacy))) L = d ? d.meta.len : L;
    if (e.loop && d) L = d.meta.len;
    const prev = this.act && !this.act.done ? this.act : null;
    const fromTop = prev ? prev.top : this.trans ? 'TRANSITION' : this.stanceOn ? 'STANCE' : 'LOCO';
    if (prev && prev.pri < e.pri) this.counters.lowerPri++;
    // end hand: the clip's authored hand data when it has it (v3), else the constants (handAfter)
    let endHand = MOVE_SWAP[name] ? other(hand) : hand;
    if (d && !d.legacy && d.meta.hand && d.meta.hand.end && d.meta.hand.end !== 'pocket') endHand = d.mirror ? other(d.meta.hand.end) : d.meta.hand.end;
    const authoredBall = !!(d && !d.legacy && d.meta.ball && d.meta.ball.held);
    const ballMove = e.top === 'MOVE' && !!I.hasBall && e.handed;
    const a = {
      key: keyIdx, name, e, want, d, L, t: predicted ? -(this.time - this.subTime) : (joined ? (I.animU || 0) * L : 0),
      seq, top: e.top, pri: e.pri, loop: !!e.loop, pending: !!predicted, predAt: this.time, hand, endHand,
      rate: 1, warpJumps: 0, uSeen: false, u0: I.animU || 0, uT0: this.subTime, lEst: false, done: false, holding: false,
      released: false, rimFired: false, legs: e.legs || 'own',
      ballMove, bp: ballMove && !authoredBall ? MOVE_BALL[name] || null : null, floorFired: false, relT: 0,
    };
    if (ballMove) { this.hsw = null; this.handErrT = 0; this.handSwitch = false; }
    if (!predicted && !joined && (I.animU || 0) > 0.02 && !e.loop) a.t = (I.animU || 0) * L;
    a.fixedL = e.top === 'SHOT' || (e.dur != null && DUR_FROM_CONST.has(name));
    this.act = a;
    this.trans = null;
    if (e.top === 'MOVE' && e.handed) this.logHand = endHand;
    // a local predicted start (own press) blends in faster: with the table's 0.05–0.10 s the first
    // rendered frame moved only 10–20 % toward the move, often < 2° (F §1.6: visible ≤ 1 frame)
    const hl = hForce ?? halfLifeFor(fromTop, e.top);
    this._switch(this._actMask(a), predicted ? Math.min(hl, PRED_HALF_LIFE) : hl);
    if (e.top === 'FINISH' && /^dk_|^dunk|putback|oop/.test(want)) this.ev.dunk = 1;
    return a;
  }

  _actMask(a) {
    if (a.e.mask === 'upper') return 'upper';
    if (a.legs === 'loco' && this.sp > 2.5) return 'upper';
    if (a.name === 'bump' && this.sp > 1.5) return 'upper';
    if (a.top === 'PASS' && this.sp > 1.5) return 'upper';
    return 'all';
  }

  _endAct(a) {
    if (a.top === 'MOVE' && a.endHand) {
      this.visHand = a.endHand;
      // the move hands the ball back to the Handle Stream in the palm (phase 0 = in hand)
      if (a.ballMove) { this.phiD = 0; this.handErrT = 0; }
    }
    a.done = true;
    this.act = null;
    this._switch(this._actMask(a), halfLifeFor(a.top, this.stanceOn ? 'STANCE' : 'LOCO'));
  }

  // release input of the shot in progress (server `release` event or the local ReleaseTimer)
  release() {
    const a = this.act && !this.act.done ? this.act : null;
    if (a && a.top === 'SHOT' && !a.released) this.releaseReq = true;
  }

  // local anticipation (ANIM §7.3): start the clip now; adopt the server's echo within 300 ms
  predict(key, flags = 0, opts = {}) {
    const k = typeof key === 'number' ? key : ANIM[key];
    if (!k) return false;
    const I = { ...this.cur, flags: flags | 0, ballHand: opts.ballHand || null, animU: 0 };
    const a = this._startAct(k, -1, I, true);
    if (a) this.counters.predicted = (this.counters.predicted || 0) + 1;
    return !!a;
  }

  _advanceAct(dt, I) {
    const a = this.act;
    if (!a) return;
    if (a.pending && this.subTime - a.predAt > 0.3) { // no echo: hand back to the server state
      this.counters.predMiss++;
      this.act = null;
      this._switch('all', 0.06);
      if ((I.animKey | 0) && (I.animKey | 0) !== a.key) this._startAct(I.animKey, I.animSeq, I, false, true, 0.06);
      return;
    }
    // shots (R8): the timing window comes from SHOTS[kind].ideal, never from the clip. While West is
    // held the shot clock maps [0, ideal − 60 ms] onto the clip's [0, ev.set] (then the loaded hover);
    // the release input (local ReleaseTimer / shotHeld, server pstate, or view.release() on the
    // `release` event) plays ev.set → ev.rel in exactly GP.SHOT.FLIGHT_LAG, so the ball leaves the
    // hand when the server launches it, then the follow-through at 1.0×.
    if (a.top === 'SHOT') {
      let hold;
      if (I.local && I.shotHeld != null) hold = I.shotHeld;
      else if (a.pending) hold = !a.released;
      else hold = I.pstate === 'shoot' || (I.pstate === 'ft' && I.shotMs > 0 && !(I.animU > 0));
      if (this.releaseReq) hold = false;
      if (hold && !a.released) {
        const ms = I.local && I.shotMs > 0 ? I.shotMs : a.pending ? (this.subTime - a.predAt) * 1000 : I.shotMs;
        a.t = this._shotHoldTime(a, ms, I);
        a.holding = true;
        return;
      }
      const ev = this._shotEv(a);
      if (!a.released) {
        a.holding = false; a.released = true; this.releaseReq = false; a.relAt = this.subTime;
        if (a.t < ev.set - 0.02) this._switch(this._actMask(a), 0.04); // early release: straight to the set point
        a.t = Math.max(a.t, ev.set);
      }
      const seg = ev.rel - ev.set;
      if (a.t < ev.rel && seg > 1e-3) {
        const r = seg / FLIGHT_LAG, tNext = a.t + dt * r;
        if (tNext <= ev.rel) { a.rate = r; a.t = tNext; }
        else { const used = (ev.rel - a.t) / r; a.t = ev.rel + (dt - used); a.rate = 1; }
      } else { a.rate = 1; a.t += dt; }
      if (!a.relFired && a.t >= ev.rel) { a.relFired = true; this.ev.shotRel = 1; }
      if (a.t >= a.L && !a.pending) this._endAct(a);
      else if (a.t >= a.L + 0.3) this._endAct(a);
      return;
    }
    const u = I.animU || 0;
    if (!a.pending && u > a.u0 + 0.02) a.uSeen = true;
    if (a.loop) { a.t += dt; return; }
    if (a.uSeen && !a.pending) {
      // Server action clock: a line through the interpolated animU samples (decaying weights, τ 1.5 s). Its
      // slope starts at the known 1/L and blends toward the measured least-squares slope as the baseline grows
      // (stick-speed scaling 0.85–1.15×, R21 freeze/drop timing), so snapshot jitter is averaged out instead of
      // chased, and a fast or slow server clock is fed forward instead of trailed.
      const x = this.subTime - a.uT0, dec = Math.exp(-dt / 1.5);
      if (u > 0.001 && u < 0.999) {
        a.sN = (a.sN || 0) * dec + 1; a.sT = (a.sT || 0) * dec + x; a.sU = (a.sU || 0) * dec + u;
        a.sTT = (a.sTT || 0) * dec + x * x; a.sTU = (a.sTU || 0) * dec + x * u;
      }
      let target = u * a.L, base = 1;
      if (a.sN >= 2) {
        const den = a.sN * a.sTT - a.sT * a.sT;
        const ls = den > 1e-9 ? (a.sN * a.sTU - a.sT * a.sU) / den : 1 / a.L;
        // L for keys whose server duration is not in the constants (finishes, boards, reactions): adopted once
        // from the measured slope when it is > 5% off; time is rescaled so the pose does not jump
        if (!a.lEst && x >= 0.3) {
          if (!a.fixedL && ls > 0.25 && ls < 6.7 && Math.abs(1 / ls - a.L) / a.L > 0.05) { const nl = 1 / ls; a.t *= nl / a.L; a.L = nl; }
          a.lEst = true;
        }
        const prior = 1 / a.L, w = a.fixedL ? 0.6 * clamp((x - 0.3) / 0.4, 0, 1) : clamp((x - 0.25) / 0.35, 0, 1);
        const slope = prior + (clamp(ls, prior * 0.8, prior * 1.2) - prior) * w;
        const icpt = (a.sU - slope * a.sT) / a.sN;
        target = clamp(icpt + slope * x, 0, 1) * a.L;
        base = clamp(slope * a.L, 0.85, 1.15);
      }
      // time warp (ANIM §7.2): forward only; jump past 0.12 s, else rate 0.85–1.15 (fed forward by the
      // measured server clock rate)
      const err = target - a.t;
      if (err > 0.12) { a.t = target; a.warpJumps++; this.counters.warpJumps++; this._switch(this._actMask(a), 0.04); a.rate = 1; }
      else { a.rate = clamp(base + err * 4, 0.85, 1.15); a.t += dt * a.rate; }
    } else { a.rate = 1; a.t += dt; }
    // hand-aware move: the synthesised ball touches the floor (bounce sfx)
    if (a.bp && !a.floorFired && a.t >= a.bp.floor * a.L) { a.floorFired = true; this.ev.bounced++; }
    // rim contact event at ev.slam
    const ev = a.d && a.d.meta.ev;
    if (ev && ev.slam != null && !a.rimFired && a.t >= ev.slam * (a.L / a.d.meta.len)) { a.rimFired = true; this.ev.rim = 1; }
    if (a.t >= a.L && !a.pending) this._endAct(a);
    else if (a.t >= a.L + 0.3) this._endAct(a);
  }

  // shot events in act time (s): dip end, set point, ball release
  _shotEv(a) {
    const d = a.d, m = d && d.meta.ev;
    const sc = d ? a.L / d.meta.len : 1;
    if (m && m.set != null) {
      const set = m.set * sc;
      const rel = m.rel != null ? m.rel * sc : set + FLIGHT_LAG;
      const noDip = a.name === 'quick' || (m.dipEnd == null && !d.legacy);
      return { dip: noDip ? 0 : (m.dipEnd ?? 0.15) * sc, set, rel: Math.max(rel, set + 1e-3) };
    }
    const set = a.L * 0.45;
    return { dip: a.name === 'quick' ? 0 : Math.min(0.15, set * 0.3), set, rel: set + FLIGHT_LAG };
  }
  _shotHoldTime(a, ms, I) {
    const { dip, set } = this._shotEv(a);
    const ideal = I.shotIdeal || SHOT_IDEAL[a.name] || 560;
    const DIP = dip > 0 ? SHOT_GP.DIP_MS || 150 : 0, SET = Math.max(DIP + 1, ideal - (SHOT_GP.SET_BEFORE || 60));
    if (DIP > 0 && ms <= DIP) return dip * clamp(ms / DIP, 0, 1);
    if (ms <= SET) return dip + (set - dip) * clamp((ms - DIP) / Math.max(1, SET - DIP), 0, 1);
    const tau = (ms - SET) / 1000; // loaded hover: oscillate inside [set − 0.06, set] (0.18 s sine)
    return set - 0.03 + 0.03 * Math.cos((2 * Math.PI * tau) / 0.18);
  }

  _advanceOverlays(dt, I) {
    const F = I.flags | 0;
    if (this.upperOv) { this.upperOv.t += dt; if (this.upperOv.t >= this.upperOv.L) { this.upperOv = null; this._switch('upper', 0.08); } }
    if (this.add) { this.add.t += dt; if (this.add.t >= this.add.L) this.add = null; }
    // Hands High (flag) → df_hands upper hold while no act and no ball
    const hands = !!(F & FL.handsUp) && !I.hasBall && !(this.act && !this.act.done);
    if (hands !== !!this.handsOn) { this.handsOn = hands; this._switch('upper', 0.08); }
  }

  _air(dt, I) {
    const a = this.act && !this.act.done ? this.act : null;
    const inAirAct = a && AIR_TOPS.has(a.top);
    if (I.y > 0.15 && !inAirAct) {
      if (!this.air) { this.air = true; this.airT = 0; this.trans = null; this._switch('all', 0.08); }
      this.airT += dt;
      this.airPeakVy = Math.min(this.airPeakVy, this.svy.x);
    }
    if (I.y > 0.15) this.airborne = true;
    if (this.airborne && I.y <= 0.02) {
      const vy = Math.min(this.svy.x, this.airPeakVy);
      this.airborne = false;
      const D = clamp(0.03 + 0.02 * Math.abs(vy), 0, 0.14);
      this.dip.v -= D * 14 * Math.E; // peak dip ≈ D (critically damped impulse)
      this.ev.land = 1;
      if (this.air) {
        this.air = false; this.airPeakVy = 0;
        if (!inAirAct) this._startTrans(vy < -3.5 ? 'land_hard' : 'land_soft', 'land');
      }
    }
    if (inAirAct && this.air) { this.air = false; this.airPeakVy = 0; }
  }

  // ------------------------------------------------------------------ kinematic transitions (ANIM §3.5, R20)
  _startTrans(want, kind, o = {}) {
    const d = this.bank.resolve(want);
    const info = this.bank.info(want);
    const L = info && !info.legacy ? info.len : (TRANS_LEN[want] || 0.3);
    const from = this.trans ? 'TRANSITION' : this.stanceOn ? 'STANCE' : 'LOCO';
    this.trans = { want, kind, d, t: 0, L, yawTo: o.yawTo ?? null, yawRate: o.yawRate || 600, deg: o.deg || 0, side: o.side || '' };
    if (d) this._switch(this._I && this._I.hasBall ? 'lower' : 'all', halfLifeFor(from, 'TRANSITION'));
    if (kind === 'plant') this.counters.plants++;
    else if (kind === 'start') this.counters.starts++;
    else if (kind === 'stop') this.counters.stops++;
    else if (kind === 'turn') this.counters.turns++;
  }

  _headingChange(window, minSp) { // max signed heading change vs samples within `window` s
    let best = 0;
    const now = this.subTime;
    for (let i = 0; i < this.hbN; i++) {
      const j = ((this.hbI - 1 - i + 128) % 64) * 3;
      if (now - this.hb[j] > window) break;
      if (this.hb[j + 2] < minSp) continue;
      const d = wrap(this.heading - this.hb[j + 1]);
      if (Math.abs(d) > Math.abs(best)) best = d;
    }
    return best / D2R;
  }
  _speedAgo(t) {
    const now = this.subTime;
    for (let i = 0; i < this.hbN; i++) {
      const j = ((this.hbI - 1 - i + 128) % 64) * 3;
      if (now - this.hb[j] >= t - 1e-6) return this.hb[j + 2];
    }
    return this.hbN ? this.hb[((this.hbI - this.hbN + 64) % 64) * 3 + 2] : this.sp;
  }

  _kinematics(dt, I, F) {
    const sp = this.sp;
    // bookkeeping
    if (sp < 0.25) { this.idleTime += dt; } else if (this.prevSp < 0.25) { this.idleBefore = this.idleTime; this.idleTime = 0; }
    if (sp >= 2.5) { this.fastAgo = 0; this.peakS = Math.max(this.peakS, sp); this.peakSprint = Math.max(this.peakSprint, this.sprintW); }
    else { this.fastAgo += dt; if (this.fastAgo > 0.6) { this.peakS = 0; this.peakSprint = 0; } }
    this.plantCool = Math.max(0, this.plantCool - dt);
    const plantFlag = !!(F & FL.plant);
    if (plantFlag) MotionDeck.serverPlant = true;
    const plantRise = plantFlag && !this.plantPrev;
    this.plantPrev = plantFlag;

    // running transition: advance, upgrade plants, cancel
    const tr = this.trans;
    if (tr) {
      tr.t += dt;
      if (tr.kind === 'plant' && (tr.t < 0.12 || plantRise)) { // upgrade the bucket while the cut is still widening
        const dh = this._headingChange(0.25, 1.0);
        const srv = tr.server || plantRise;
        const b = this._plantBucket(this._plantAngle(dh), srv);
        if (b > tr.deg) { const t0 = tr.t; this._startTrans(`plant_${b}_${dh >= 0 ? 'l' : 'r'}`, 'plant', { deg: b }); this.trans.t = Math.min(t0, 0.02); this.counters.plants--; }
        this.trans.server = srv;
        if (plantRise) this.plantCool = 0.3;
      }
      const T = this.trans;
      const cancel = (T.kind === 'start' && sp < 0.25) || (T.kind === 'stop' && sp > 1.8) || (T.kind === 'turn' && sp > 1.0);
      if (T.t >= T.L || cancel) {
        const ex = T.d && T.d.meta.exitPhase;
        if (ex != null && !cancel && !T.d.legacy) {
          // The transition clip planted its own feet while the loco phase ran underneath; a forward snap
          // to the clip's exit phase passes those foot-downs, so emit their markers (a backward snap of
          // under half a stride re-plays nothing). Keeps the l/r stream alternating across the hand-off.
          const from = frac(this.phiS), d = frac(ex - from);
          if (d > 0 && d <= 0.5) {
            if (from < 0.5 && from + d >= 0.5) this.ev.footfall.push('r');
            if (from + d >= 1) this.ev.footfall.push('l');
          }
          this.phiS = ex;
        }
        this.trans = null;
        if (T.d) this._switch(this._I && this._I.hasBall ? 'lower' : 'all', 0.10);
      }
    }
    if (this.act && !this.act.done) return;
    if (this.air) return;
    const canStart = !this.trans || (this.trans.kind !== 'plant' && this.trans.kind !== 'hipturn');

    // plant-cut: server flag (> 110°, R20) or cosmetic carve 45–110° above 3 m/s; derived > 110° on old servers
    if (canStart && this.plantCool <= 0 && !this.stanceOn) {
      const dh = this._headingChange(0.20, 1.0);
      const adh = Math.abs(dh);
      if (plantRise) {
        const ang = Math.max(adh, Math.abs(wrap(I.facing - this._headingAgo(0.2))) / D2R);
        const b = this._plantBucket(Math.max(ang, this._plantAngle(dh)), true);
        this._startTrans(`plant_${b}_${(adh > 20 ? dh : wrap(I.facing - this.heading)) >= 0 ? 'l' : 'r'}`, 'plant', { deg: b });
        this.trans.server = true; this.plantCool = 0.3;
      } else if (!MotionDeck.serverPlant && adh > 110 && this._speedAgo(0.2) > 0.55 * 4.4) {
        const b = this._plantBucket(this._plantAngle(dh), true);
        this._startTrans(`plant_${b}_${dh >= 0 ? 'l' : 'r'}`, 'plant', { deg: b });
        this.trans.server = true; this.plantCool = 0.3;
      } else if (adh >= 45 && adh <= 110 && sp > 3 && this._speedAgo(0.2) > 3) {
        const b = this._plantBucket(this._plantAngle(dh), false);
        this._startTrans(`plant_${b}_${dh >= 0 ? 'l' : 'r'}`, 'plant', { deg: b });
        this.plantCool = 0.35;
      }
    }
    if (this.trans) return;
    // start
    if (this.prevSp < 0.6 && sp >= 0.6 && this.idleBefore + this.idleTime >= 0.15) {
      const acc = (sp - this._speedAgo(0.05)) / 0.05;
      if (acc > 3 || I.stick >= 0.6 || I.local) {
        const dlt = wrap(this.heading - this.bodyYaw) / D2R, ad = Math.abs(dlt), side = dlt >= 0 ? 'l' : 'r';
        const want = this.stanceOn ? null : ad < 45 ? 'start_f' : ad < 135 ? `start_${side}90` : `start_${side}180`;
        if (want) this._startTrans(want, 'start', ad >= 45 ? { yawTo: this.heading, yawRate: ad / 0.3 } : {});
        this.idleBefore = 0;
        return;
      }
    }
    // stop
    if (this.prevSp >= 1.0 && sp < 1.0 && this.fastAgo <= 0.35 && this.peakS >= 2.5 && !this.stanceOn) {
      const foot = frac(this.phiS) >= 0.25 && frac(this.phiS) < 0.75 ? 'rf' : 'lf';
      this._startTrans(this.peakSprint > 0.5 ? `stop_sprint_${foot}` : `stop_jog_${foot}`, 'stop');
      this.trans.phase = this.phiS;
      this.peakS = 0; this.peakSprint = 0;
      return;
    }
    // turn in place
    if (sp < 0.4 && !this.stanceOn) {
      const dlt = wrap(I.facing - this.bodyYaw) / D2R, ad = Math.abs(dlt);
      if (ad > 50) this.turnHold += dt; else this.turnHold = 0;
      if (this.turnHold >= 0.08) {
        this.turnHold = 0;
        this._startTrans(`turn_${ad > 120 ? 180 : 90}_${dlt >= 0 ? 'l' : 'r'}`, 'turn', { yawTo: I.facing, yawRate: ad / ((ad > 120 ? 0.6 : 0.45) * 0.8) });
      }
    } else this.turnHold = 0;
  }
  _headingAgo(t) {
    const now = this.subTime;
    for (let i = 0; i < this.hbN; i++) {
      const j = ((this.hbI - 1 - i + 128) % 64) * 3;
      if (now - this.hb[j] >= t - 1e-6) return this.hb[j + 1];
    }
    return this.heading;
  }
  // turn angle so far plus where the current heading rate takes it in the next 60 ms (a cut is picked
  // early enough that the plant foot lands on time)
  _plantAngle(dh) {
    const w = Math.abs(wrap(this.heading - this._headingAgo(1 / 30))) / D2R * 30;
    return Math.min(180, Math.abs(dh) + w * 0.06);
  }
  _plantBucket(ang, big) {
    if (big) return ang >= 157.5 ? 180 : 135;
    return ang >= 157.5 ? 180 : ang >= 112.5 ? 135 : ang >= 67.5 ? 90 : 45;
  }

  // ------------------------------------------------------------------ body yaw (ANIM §3.6)
  _bodyYaw(dt, I) {
    const fac = I.facing, sp = this.sp;
    let target = this.bodyYaw, rate = 0;
    const a = this.act && !this.act.done ? this.act : null;
    this.moving = sp >= 0.6 || (this.moving && sp >= 0.4);
    if (a) { target = fac; rate = GAIT.YAW.act; }
    else if (this.trans && this.trans.yawTo != null) { target = this.trans.yawTo; rate = this.trans.yawRate; }
    else if (this.stanceOn) { target = fac; rate = GAIT.YAW.stance; }
    else if (this.moving) {
      const g = this.gw, Y = GAIT.YAW;
      rate = g.idle * Y.walk + g.walk * Y.walk + g.jog * Y.jog + g.run * Y.run + g.sprint * Y.sprint;
      target = sp > 3.9 ? this.heading : fac;
      if (this.trans && this.trans.kind === 'plant') rate = Math.max(rate, 900);
    } else {
      const d = Math.abs(wrap(fac - this.bodyYaw)) / D2R;
      if (d > 15 || this.pivoting) { this.pivoting = d > 2; target = fac; rate = d > 50 ? GAIT.YAW.turn : GAIT.YAW.pivot; }
    }
    if (this.air) rate = Math.max(rate, 360);
    const step = rate * D2R * dt;
    this.bodyYaw = wrap(this.bodyYaw + clamp(wrap(target - this.bodyYaw), -step, step));
  }

  // ------------------------------------------------------------------ gait weights + Stride Sync (ANIM §3.2–3.4, R19)
  _gait(dt, I, F) {
    const E = this._loco; let n = 0;
    const sp = this.sp, phi = this.phi, aphi = Math.abs(phi);
    const put = (want, w, speed, len, kind, group) => {
      if (w <= 1e-6) return null;
      const e = E[n++];
      e.want = want; e.d = this.bank.resolve(want); e.w = w; e.speed = speed; e.kind = kind; e.group = group; e.amp = 1; e.pad = 0;
      e.len = e.d && !e.d.proc && e.d.meta ? e.d.meta.len : len;
      if (e.d && e.d.ampOf && e.d.meta.speed) { e.amp = clamp(speed / e.d.meta.speed, 0.05, 1); e.pad = (1 - e.amp) * 0.22 * e.len; }
      if (e.d && !e.d.ampOf && !e.d.proc && e.d.meta.speed && kind === 'move') e.speed = e.d.meta.speed;
      return e;
    };
    const db = this._db;
    const g = this.gw; g.idle = 0; g.walk = 0; g.jog = 0; g.run = 0; g.sprint = 0;
    let rateLo = GAIT.RATE[0], rateHi = GAIT.RATE[1];
    if (this.stanceOn) {
      rateLo = GAIT.STANCE_RATE[0]; rateHi = GAIT.STANCE_RATE[1];
      const smp = GAIT.stance;
      dirBlend(smp, phi, db);
      let v = 0; for (const [i, w] of db) v += w * smp[i].speed;
      const amp = sp < 0.05 ? 0 : clamp(sp / (0.8 * v), 0, 1);
      put('df_stance', 1 - amp, 0, 1.2, 'idle', 'idle');
      for (const [i, w] of db) put(smp[i].clip, amp * w, smp[i].speed, smp[i].len, 'move', 'walk');
      g.idle = 1 - amp; g.walk = amp;
    } else {
      const idleName = I.hasBall ? 'idle@ball' : this._phaseIdle(I);
      const W = GAIT.walk, J = GAIT.jog;
      const dW = dirBlend(W, phi, []), dJ = dirBlend(J, phi, []);
      let vW = 0, vJ = 0;
      for (const [i, w] of dW) vW += w * W[i].speed;
      for (const [i, w] of dJ) vJ += w * J[i].speed;
      const vR = this._speedOf('run_f', GAIT.run[0].speed), vS = this._speedOf('sprint_f', GAIT.sprint[0].speed);
      const band = (va, vb) => { let lo = 1.25 * va, hi = 0.8 * vb; if (lo > hi) { const m = (lo + hi) / 2; lo = m - 0.25; hi = m + 0.25; } return [lo, hi]; };
      const [wjLo, wjHi] = band(vW, vJ), [jrLo, jrHi] = band(vJ, 4.4);
      let wIdle = 0, wWalk = 0, wJog = 0, wRun = 0;
      if (sp < 0.05) wIdle = 1;
      else if (sp < wjLo) { const a = clamp(sp / (0.8 * vW), 0, 1); wWalk = a; wIdle = 1 - a; }
      else if (sp < wjHi) { const t = (sp - wjLo) / (wjHi - wjLo); wWalk = 1 - t; wJog = t; }
      else if (sp < jrLo) wJog = 1;
      else if (sp < jrHi) { const t = (sp - jrLo) / (jrHi - jrLo); wJog = 1 - t; wRun = t; }
      else wRun = 1;
      const sprintTarget = ((F & FL.gas) && sp >= GAIT.SPRINT_MIN) || sp > 1.25 * vR ? 1 : 0;
      this.sprintW += clamp(sprintTarget - this.sprintW, -dt / GAIT.SPRINT_BLEND, dt / GAIT.SPRINT_BLEND);
      let wSpr = wRun * this.sprintW; wRun -= wSpr;
      // run/sprint are forward-only: fade into the jog direction set off-axis
      const fade = smoothstep(GAIT.FWD_ONLY, GAIT.MOONWALK, aphi);
      if (fade > 0) { wJog += (wRun + wSpr) * fade; wRun *= 1 - fade; wSpr *= 1 - fade; }
      put(idleName, wIdle, 0, 2, 'idle', 'idle');
      for (const [i, w] of dW) put(W[i].clip, wWalk * w, W[i].speed, W[i].len, 'move', 'walk');
      for (const [i, w] of dJ) put(J[i].clip, wJog * w, J[i].speed, J[i].len, 'move', 'jog');
      put('run_f', wRun, vR, GAIT.run[0].len, 'move', 'run');
      put('sprint_f', wSpr, vS, GAIT.sprint[0].len, 'move', 'sprint');
      g.idle = wIdle; g.walk = wWalk; g.jog = wJog; g.run = wRun; g.sprint = wSpr;
    }
    // Stride Sync: one phase, f = s' / Σ w·speed·len  (rate_i = f·len_i), average rate clamped
    let sWSL = 0, sWL = 0, sW = 0;
    for (let i = 0; i < n; i++) { const e = E[i]; if (e.kind !== 'move') continue; sWSL += e.w * e.speed * e.len; sWL += e.w * e.len; sW += e.w; }
    let f = 0;
    if (sp >= 0.05 && sWSL > 1e-6) {
      f = sp / sWSL;
      const rbar = (f * sWL) / sW, rc = clamp(rbar, rateLo, rateHi);
      if (rc !== rbar) f = (rc * sW) / sWL;
    }
    this.f = f;
    const prev = this.phiS;
    this.phiS = frac(this.phiS + f * dt);
    for (let i = 0; i < n; i++) E[i].rate = E[i].kind === 'move' ? f * E[i].len : 1;
    this._locoN = n;
    this.tIdle += dt; this.tDef += dt; this.tLoop += dt;
    // footfall stream (stride-phase markers) for tests/probe
    if (f > 0) {
      if (prev < 0.5 && this.phiS >= 0.5) this.ev.footfall.push('r');
      if (this.phiS < prev) this.ev.footfall.push('l');
    }
    // anti-moonwalk audit
    if (sp > 1 && aphi > GAIT.MOONWALK) for (let i = 0; i < n; i++) if (FWD_CLIPS.has(E[i].want) && E[i].w > 0) { this.counters.violations++; break; }
  }
  _speedOf(name, def) {
    const d = this.bank.resolve(name);
    return d && d.meta && d.meta.speed && !d.ampOf && !d.legacy ? d.meta.speed : d && d.legacy && d.meta.speed && !d.ampOf ? d.meta.speed : def;
  }
  _phaseIdle(I) {
    if (I.ph === 'pregame' || I.ph === 'break' || I.ph === 'timeout' || I.ph === 'final') return (I.flags & FL.tired) ? 'idle_tired' : 'gf_wait';
    if (I.ph === 'ft') {
      const ax = Math.abs(this.px), az = Math.abs(this.pz);
      return az >= 1.8 && az <= 3.0 && ax >= 9.0 && ax <= 12.4 ? 'gf_lane' : 'gf_wait';
    }
    return 'idle';
  }

  // ------------------------------------------------------------------ Handle Stream dribble clock (ANIM §6.4)
  // Upper-layer clip list of the Handle Stream: gait groups × (stand|live) × hand, or the Arm Bar loop;
  // during a hand switch both hands' clips, cross-faded around the floor contact.
  _hsList(I, out) {
    out.length = 0;
    const g = this.gw;
    const hands = this.hsw ? [[this.hsw.from, 1 - this._hswW()], [this.hsw.to, this._hswW()]] : [[this.visHand, 1]];
    if (I.flags & FL.armbar) {
      for (const [h, hw] of hands) if (hw > 1e-4) out.push([`hs_armbar_${h}`, hw]);
      return out;
    }
    for (const grp of ['idle', 'walk', 'jog', 'run', 'sprint']) {
      const w = this.stanceOn ? (grp === 'idle' ? 1 : 0) : g[grp];
      if (w <= 1e-4) continue;
      const live = grp === 'idle' || grp === 'walk' ? this.liveW : 0;
      for (const [h, hw] of hands) {
        if (hw <= 1e-4) continue;
        if (live < 1) out.push([`${HS_FOR[grp]}_${h}`, w * hw * (1 - live)]);
        if (live > 0) out.push([`hs_live_${h}`, w * hw * live]);
      }
    }
    return out;
  }
  _hswW() { return this.hsw ? smoothstep(0.3, 0.7, this.hsw.t / this.hsw.L) : 0; }

  _dribble(dt, I) {
    const has = I.hasBall;
    const serverHand = this._serverHand(I);
    if (!has) { this.ballPrev = false; this.handErrT = 0; this.hsw = null; this.holdKind = ''; this.liveW = 0; return; }
    const fresh = !this.ballPrev;
    if (fresh) { this.visHand = serverHand; this.phiD = 0; this.handErrT = 0; this.handSwitch = false; this.hsw = null; }
    this.ballPrev = true;
    const a = this.act && !this.act.done ? this.act : null;
    // Live dribble: a defender within 2 m (st.guard) → low, quick hs_live
    const liveT = I.guard != null && I.guard < HS_LIVE_DIST ? 1 : 0;
    this.liveW += clamp(liveT - this.liveW, -dt / HS_LIVE_BLEND, dt / HS_LIVE_BLEND);
    // no dribble: triple threat (catch), a picked-up dribble or the Hip Tuck pocket → hold poses, the
    // bounce clock stops
    const hold = (I.flags & FL.triple) ? 'triple' : (I.flags & FL.dead) ? 'dead' : (I.flags & FL.protect) ? 'protect' : '';
    if (hold !== this.holdKind) {
      if (!a) this._switch(hold === 'triple' && this.sp < 0.6 ? 'all' : 'upper', hold === 'dead' ? 0.06 : 0.1);
      this.holdKind = hold; this.holdT = 0; this.hsw = null;
    }
    if (hold) { this.holdT += dt; this.phiD = 0; this.fd = 0; if (!a) this.visHand = serverHand; return; }
    // blended bounce period from the Handle Stream clips by gait group weights
    let per = 0, wsum = 0;
    for (const [want, w] of this._hsList(I, this._hsl || (this._hsl = []))) {
      const d = this.bank.resolve(want);
      const p = d ? (d.meta.ball && d.meta.ball.period) || d.meta.len / 2 : 0.4;
      per += w * p; wsum += w;
    }
    per = wsum > 0 ? per / wsum : 0.45;
    const auth = per;
    per = clamp(per * this.bounceScale, auth / 1.3, auth / 0.8);
    let rate = 1 / per;
    // catch on the move: start the bounce clock so the first floor contact lands on a foot-down
    if (fresh && this.sp >= 1.9 && this.f > 0) {
      const tauS = (1 - frac(2 * this.phiS)) * (0.5 / this.f);
      this.phiD = frac(0.5 - tauS * rate + 1);
    }
    // soft lock to the stride at jog and above: floor contacts land on foot-downs.
    // The base rate is the stride's foot-down rate (one bounce per foot-down, or per stride) when that
    // fits inside the Bounce Profile band; a proportional phase nudge (≤ ±20%) then pulls the contacts
    // onto the feet. Without the matched base the nudge would spend its whole range fighting the
    // clip/stride rate mismatch (v3 jog strides are slower than the v2 dribble) and never converge.
    if (this.sp >= 1.9 && this.f > 0 && !a && !this.hsw) {
      const half = 0.5 / this.f;
      const lo = 0.8 / auth, hi = 1.3 / auth;
      let base = rate, best = Infinity;
      for (const n of [1, 2]) {
        const r = 1 / (n * half);
        if (r >= lo && r <= hi && Math.abs(r - rate) < best) { best = Math.abs(r - rate); base = r; }
      }
      const perB = 1 / base;
      const tauS = (1 - frac(2 * this.phiS)) * half;
      const tauD = frac(0.5 - frac(this.phiD) + 1) * perB;
      let err = tauD - tauS;
      err -= Math.round(err / half) * half;
      rate = base * (1 + clamp((2 * err) / perB, -0.2, 0.2));
    }
    this.fd = rate;
    const p0 = frac(this.phiD);
    this.phiD += rate * dt;
    const p1 = frac(this.phiD);
    const crossedFloor = (p0 < 0.5 && p1 >= 0.5) || (p1 < p0 && p0 < 0.5);
    const backInHand = p1 < p0;
    if (crossedFloor && !a) this.ev.bounced++;
    // hand switch (flag and visual hand disagree > 0.15 s: cancelled move, reconnect, server-side
    // swap): one crossover dribble from the next in-hand point, hs_switch when authored, else the two
    // hands' stream clips cross-faded around the floor contact with a synthesised ball path
    if (this.hsw) {
      this.hsw.t += dt;
      if (this.hsw.t >= this.hsw.L) { this.visHand = this.hsw.to; this.hsw = null; this.handErrT = 0; }
    } else if (!a && this.visHand !== serverHand) {
      this.handErrT += dt;
      if (this.handErrT > 0.15) this.handSwitch = true;
      if (this.handSwitch && (backInHand || p1 < 0.06)) {
        this.handSwitch = false;
        const sw = `hs_switch_${this.visHand}`, dsw = this.bank.resolve(sw);
        this.hsw = { from: this.visHand, to: serverHand, t: 0, L: 1 / rate, want: dsw && !dsw.legacy ? sw : null, d: dsw && !dsw.legacy ? dsw : null };
        this.phiD = Math.floor(this.phiD);
        this._switch('upper', 0.06);
      }
    } else { this.handErrT = 0; this.handSwitch = false; }
  }

  // ------------------------------------------------------------------ Lean (§3.8), upper catch-up twist (§3.6), landing dip (§6.5)
  _springs(dt, I) {
    const by = this.bodyYaw, fx = Math.sin(by), fz = Math.cos(by), lx = Math.cos(by), lz = -Math.sin(by);
    const ax = this.svx.v, az = this.svz.v;
    const lon = ax * fx + az * fz, lat = ax * lx + az * lz;
    const cap = this.stanceOn ? 6 : lerp(8, 14, this.sprintW);
    const a = this.act && !this.act.done ? this.act : null;
    const own = a && OWN_LEAN_TOPS.has(a.top) ? 1 : 0;
    const w = (1 - own) * (this.air ? 0 : 1);
    spring(this.roll, w * clamp(0.6 * Math.atan(lat / 9.8), -cap * D2R, cap * D2R), 12, dt);
    spring(this.pitch, w * clamp(0.5 * Math.atan(lon / 9.8), -8 * D2R, 10 * D2R), 12, dt);
    const tw = !a && !this.air ? clamp(wrap(I.facing - this.bodyYaw), -35 * D2R, 35 * D2R) : 0;
    spring(this.twist, tw, 14, dt);
    spring(this.dip, 0, 14, dt);
  }

  // ------------------------------------------------------------------ LayerPlan (sampling list for the view)
  _e() { const e = this._pool[this._pi++] || newEntry(); return e; }
  _build(rem, I) {
    this._pi = 0;
    const P = this._plan;
    P.base.length = 0; P.upper.length = 0; P.full.length = 0; P.wU = 0; P.wF = 0; P.fullMask = 'all';
    P.switches = this.switches; this.switches = [];
    P.bodyYaw = this.bodyYaw; P.twist = this.twist.x;
    P.lean.roll = this.roll.x; P.lean.pitch = this.pitch.x; P.dip = this.dip.x;
    P.ev = this.ev; this.ev = { bounced: 0, rim: 0, footfall: [], land: 0 };
    const a = this.act && !this.act.done ? this.act : null;
    P.top = this.top; P.local = I.local;
    // base: locomotion entries
    const E = this._loco, phi = this.phiS + this.f * rem;
    let cl = 0, cr = 0, cw = 0, proc = 0;
    for (let i = 0; i < this._locoN; i++) {
      const L = E[i];
      if (!L.d) continue;
      let t;
      if (L.kind === 'idle') t = this._loopT(L.d, L.want.startsWith('df_') ? this.tDef + rem : this.tIdle + rem);
      else if (L.d.proc) t = this._loopT(L.d, (L.d.name === 'defense' ? this.tDef : this.tIdle) + rem);
      else t = phaseTime(phi, L.d);
      if (L.d.tfix != null) t = L.d.tfix;
      if (L.amp < 1) {
        const ref = this.bank.resolve(I.hasBall ? 'idle@ball' : 'idle');
        this._push(P.base, L.d, L.want, t, L.w * L.amp, L.rate);
        if (ref) this._push(P.base, ref, 'idle', this._loopT(ref, this.tIdle + rem), L.w * (1 - L.amp), 1);
      } else this._push(P.base, L.d, L.want, t, L.w, L.rate);
      // Truestep contacts at the logical level
      if (L.d.proc) proc += L.w;
      else { cl += L.w * inContact(L.d, t, 'l', L.pad); cr += L.w * inContact(L.d, t, 'r', L.pad); cw += L.w; }
    }
    let wsum = cw + proc;
    let contL = wsum > 0 ? (cl + proc) / wsum : 1, contR = wsum > 0 ? (cr + proc) / wsum : 1;
    P.proc = wsum > 0 ? proc / wsum : 0;
    // transition clip (Full, or Base under the Handle Stream when dribbling)
    const T = this.trans;
    if (T && T.d && !a) {
      const t = actTime(T.d, T.t + rem, T.L, false);
      if (I.hasBall) { P.base.length = 0; this._push(P.base, T.d, T.want, t, 1, 1); }
      else { this._push(P.full, T.d, T.want, t, 1, 1); P.wF = 1; }
      contL = inContact(T.d, t, 'l'); contR = inContact(T.d, t, 'r'); P.proc = 0;
    }
    // air
    if (this.air && !a) {
      const d = this.bank.resolve('air');
      if (d) {
        const ta = 0.30 - 0.30 * clamp(this.svy.x / 4.5, -1, 1);
        this._push(P.full, d, 'air', actTime(d, ta, 0.6, false), 1, 0); P.wF = 1;
      }
      contL = 0; contR = 0;
    }
    // act
    if (a) {
      if (a.d) {
        const tt = a.holding ? a.t : a.t + a.rate * rem;
        const t = actTime(a.d, Math.max(0, tt), a.L, a.loop);
        this._push(P.full, a.d, a.want, t, 1, a.rate);
        P.wF = 1; P.fullMask = this._actMask(a);
        const fc = (s) => inContact(a.d, t, s);
        if (P.fullMask === 'all') { contL = fc('l'); contR = fc('r'); P.proc = 0; }
      }
    }
    // hand-aware moves: synthesised ball path start hand → floor → end hand (MOVE_BALL), or the ball kept
    // in the start hand's palm for pocket moves played on a v2 stand-in
    let actBall = null;
    if (a && a.ballMove && I.hasBall) {
      const u = clamp((a.t + a.rate * rem) / a.L, 0, 1);
      if (a.bp) actBall = { move: true, from: a.hand, to: a.endHand, u, out: a.bp.out, floor: a.bp.floor, in: a.bp.in, at: a.bp.at, seq: a.seq };
      else if (a.d && a.d.legacy) actBall = { hold: true, palm: true, hand: a.hand };
    }
    // upper: Handle Stream while dribbling in loco / stance / transition
    P.ball = actBall;
    if (I.hasBall && !a && this.holdKind) {
      // triple threat (full body while standing) / picked-up dribble (hs_pickup, then its last pose)
      const triple = this.holdKind === 'triple';
      const want = triple ? 'hs_triple' : this.holdKind === 'protect' ? `hs_protect_${this.visHand}` : `hs_pickup_${this.visHand}`;
      const d = this.bank.resolve(want);
      if (d) {
        const t = d.tfix != null ? d.tfix : triple || this.holdKind === 'protect' ? this._loopT(d, this.tLoop + rem) : Math.min(this.holdT + rem, d.meta.len - 1e-4);
        if (triple && this.sp < 0.6 && !this.trans && !this.air) { this._push(P.full, d, want, t, 1, 1); P.wF = 1; P.fullMask = 'all'; }
        else { this._push(P.upper, d, want, t, 1, 1); P.wU = 1; }
      }
      // v2 stand-ins (idle_ball) still bounce the ball: pin it to the palm instead
      P.ball = { hold: true, hand: this.visHand, palm: !d || !!d.legacy };
    } else if (I.hasBall && !a) {
      const pd = this.phiD + this.fd * rem;
      let yH = 0, ws = 0;
      if (this.hsw && this.hsw.d) { // authored hand switch
        const d = this.hsw.d;
        this._push(P.upper, d, this.hsw.want, clamp((this.hsw.t + rem) / this.hsw.L, 0, 1) * d.meta.len, 1, d.meta.len / this.hsw.L);
        yH = (d.meta.ball && d.meta.ball.yHand) || 0.85; ws = 1;
      } else {
        for (const [want, w] of this._hsList(I, this._hsl || (this._hsl = []))) {
          const d = this.bank.resolve(want);
          if (!d) continue;
          const t = d.tfix != null ? d.tfix : frac(pd / 2) * d.meta.len;
          this._push(P.upper, d, want, t, w, this.fd * d.meta.len / 2);
          yH += w * ((d.meta.ball && d.meta.ball.yHand) || 0.85); ws += w;
        }
      }
      if (ws > 0) {
        P.wU = 1;
        const s = 1 - 2 * Math.abs(frac(pd) - 0.5);
        const yHand = yH / ws, yFloor = BALL_R / this.k;
        P.ball = { stream: true, phase: frac(pd), s, hand: this.visHand, yHand, y: yHand - (yHand - yFloor) * s * s, sw: null };
        if (this.hsw && !this.hsw.d) P.ball.sw = { move: true, from: this.hsw.from, to: this.hsw.to, u: clamp((this.hsw.t + rem) / this.hsw.L, 0, 1), out: 0, floor: 0.5, in: 1, at: 'front', seq: -1 };
      }
    } else if (!a && this.upperOv && this.upperOv.d) {
      const o = this.upperOv;
      this._push(P.upper, o.d, o.want, actTime(o.d, o.t + rem, o.L, false), 1, 1); P.wU = 1;
    } else if (!a && this.handsOn) {
      const d = this.bank.resolve('df_hands');
      if (d) { this._push(P.upper, d, 'df_hands', d.tfix != null ? d.tfix : this._loopT(d, this.tLoop + rem), 1, 1); P.wU = 1; }
    }
    P.contact.l = contL; P.contact.r = contR;
    // overlay weights
    P.tsW = this.air ? 0 : a ? (a.top === 'REACT' ? 0.6 : a.legs === 'loco' && this.sp > 2.5 ? 0.8 : 1) : 1;
    if (a && (a.top === 'FINISH' || a.top === 'SHOT' || a.top === 'BOARD' || a.top === 'DEFACT') && I.y > 0.05) P.tsW = 0;
    P.gazeW = a ? (a.top === 'SHOT' || a.top === 'FINISH' ? 1 : 0.35) : 1;
    this.lastPlan = P;
    return P;
  }
  _loopT(d, t) { return frac(t / d.meta.len) * d.meta.len; }
  _push(arr, d, want, t, w, rate) {
    if (w <= 1e-5) return;
    const e = this._e();
    e.d = d; e.want = want; e.t = t; e.w = w; e.rate = rate;
    arr.push(e);
  }

  // ------------------------------------------------------------------ debug / tests
  get state() {
    const a = this.act && !this.act.done ? this.act : null;
    const P = this.lastPlan;
    const list = (arr) => (arr || []).map((e) => ({ want: e.want, clip: e.d ? e.d.name : null, mirror: !!(e.d && e.d.mirror), t: e.t, w: e.w }));
    const loco = [];
    for (let i = 0; i < (this._locoN || 0); i++) { const e = this._loco[i]; loco.push({ want: e.want, clip: e.d ? e.d.name : null, w: e.w, speed: e.speed, len: e.len, rate: e.rate, amp: e.amp, kind: e.kind }); }
    return {
      top: this.top, sub: this.trans ? this.trans.kind : a ? a.name : null,
      act: a ? { key: a.name, want: a.want, clip: a.d ? a.d.name : null, mirror: !!(a.d && a.d.mirror), t: a.t, L: a.L, rate: a.rate, pending: a.pending, seq: a.seq, hand: a.hand, endHand: a.endHand, warpJumps: a.warpJumps, holding: a.holding, released: a.released, relFired: !!a.relFired, ballMove: a.ballMove, bp: a.bp ? { ...a.bp } : null } : null,
      trans: this.trans ? { want: this.trans.want, kind: this.trans.kind, clip: this.trans.d ? this.trans.d.name : null, t: this.trans.t, phase: this.trans.phase ?? null, deg: this.trans.deg } : null,
      clip: a ? a.want : this.trans ? this.trans.want : null,
      t: a ? a.t : this.trans ? this.trans.t : 0,
      phase: this.phiS, f: this.f, dribblePhase: this.phiD, fd: this.fd, bodyYaw: this.bodyYaw, phi: this.phi, sp: this.sp,
      stance: this.stanceOn, sprintW: this.sprintW, gait: { ...this.gw }, visHand: this.visHand, k: this.k,
      hsw: this.hsw ? { from: this.hsw.from, to: this.hsw.to, t: this.hsw.t, L: this.hsw.L, w: this._hswW() } : null, liveW: this.liveW, hold: this.holdKind,
      loco, base: list(P && P.base), upper: list(P && P.upper), full: list(P && P.full),
      wF: P ? P.wF : 0, wU: P ? P.wU : 0, ballY: P && P.ball ? P.ball.y : null, ball: P && P.ball ? { ...P.ball } : null,
      lean: { roll: this.roll.x, pitch: this.pitch.x }, twist: this.twist.x, contact: P ? { ...P.contact } : null, proc: P ? P.proc : 0,
      counters: { ...this.counters },
    };
  }
}
MotionDeck.serverStance = false;
MotionDeck.serverPlant = false;
MotionDeck.serverBallL = false;
MotionDeck.resetServerCaps = () => { MotionDeck.serverStance = false; MotionDeck.serverPlant = false; MotionDeck.serverBallL = false; };

// =================================================================================================
// sampler (browser side; plain arrays)
// =================================================================================================
function sampleTrack(tr, t, out, oi, n) {
  const T = tr.t, V = tr.v, m = T.length;
  if (m === 1 || t <= T[0]) { for (let c = 0; c < n; c++) out[oi + c] = V[c]; return; }
  if (t >= T[m - 1]) { const b = (m - 1) * n; for (let c = 0; c < n; c++) out[oi + c] = V[b + c]; return; }
  let lo = 0, hi = m - 1;
  while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (T[mid] <= t) lo = mid; else hi = mid; }
  const f = (t - T[lo]) / (T[hi] - T[lo] || 1), a = lo * n, b = hi * n;
  if (n === 4) {
    const d = V[a] * V[b] + V[a + 1] * V[b + 1] + V[a + 2] * V[b + 2] + V[a + 3] * V[b + 3];
    const s = d < 0 ? -f : f, u = 1 - f;
    out[oi] = V[a] * u + V[b] * s; out[oi + 1] = V[a + 1] * u + V[b + 1] * s;
    out[oi + 2] = V[a + 2] * u + V[b + 2] * s; out[oi + 3] = V[a + 3] * u + V[b + 3] * s;
    qnorm(out, oi);
  } else for (let c = 0; c < n; c++) out[oi + c] = V[a + c] + (V[b + c] - V[a + c]) * f;
}
class Pose {
  constructor() { this.q = new Float32Array(NB * 4); this.pp = new Float32Array(3); this.pb = new Float32Array(3); this.w = new Float32Array(NB); }
  copy(o) { this.q.set(o.q); this.pp.set(o.pp); this.pb.set(o.pb); return this; }
}
const _sq = new Float32Array(4), _sp = new Float32Array(3);
// accumulate one clip sample (weight w) into acc (weighted, hemisphere-aligned sum; normalized later)
function accumulate(bank, acc, d, t, w) {
  const tr = bank.tracks.get(d.name);
  const R = bank.rest;
  for (let b = 0; b < NB; b++) {
    const src = d.mirror ? MIRROR[b] : b;
    const trk = tr && tr.rot[src];
    if (trk) {
      sampleTrack(trk, t, _sq, 0, 4);
      if (d.mirror) { _sq[1] = -_sq[1]; _sq[2] = -_sq[2]; }
    } else { _sq[0] = R.q[b * 4]; _sq[1] = R.q[b * 4 + 1]; _sq[2] = R.q[b * 4 + 2]; _sq[3] = R.q[b * 4 + 3]; }
    const o = b * 4;
    const dt = acc.q[o] * _sq[0] + acc.q[o + 1] * _sq[1] + acc.q[o + 2] * _sq[2] + acc.q[o + 3] * _sq[3];
    const s = dt < 0 ? -w : w;
    acc.q[o] += _sq[0] * s; acc.q[o + 1] += _sq[1] * s; acc.q[o + 2] += _sq[2] * s; acc.q[o + 3] += _sq[3] * s;
  }
  const P = (trk, rb, out) => {
    if (trk) { sampleTrack(trk, t, _sp, 0, 3); if (d.mirror) _sp[0] = -_sp[0]; } else { _sp[0] = R.p[rb * 3]; _sp[1] = R.p[rb * 3 + 1]; _sp[2] = R.p[rb * 3 + 2]; }
    out[0] += _sp[0] * w; out[1] += _sp[1] * w; out[2] += _sp[2] * w;
  };
  P(tr && tr.pel, BI.pelvis, acc.pp);
  P(tr && tr.ball, BI.ball, acc.pb);
}
// sample a layer list into pose `out`; returns total weight (0 = layer empty)
function sampleLayer(bank, list, out, shift = 0) {
  out.q.fill(0); out.pp.fill(0); out.pb.fill(0);
  let W = 0;
  for (const e of list) {
    if (!e.d || !bank.tracks.has(e.d.name)) continue;
    let t = e.t - e.rate * shift;
    const len = e.d.meta.len;
    t = e.d.meta.loop ? frac(t / len) * len : clamp(t, 0, len);
    accumulate(bank, out, e.d, t, e.w);
    W += e.w;
  }
  if (W <= 0) return 0;
  for (let b = 0; b < NB; b++) qnorm(out.q, b * 4);
  for (let c = 0; c < 3; c++) { out.pp[c] /= W; out.pb[c] /= W; }
  return W;
}

// =================================================================================================
// PlayerFactory / PlayerView
// =================================================================================================
const SKIN = ['#f1c9a5', '#e0ac69', '#c68642', '#8d5524', '#5c3a21'];
const HAIR_COLOR = '#16100c';
const FONT = '"Barlow Condensed", "Arial Narrow", "Roboto Condensed", "Helvetica Neue", Arial, sans-serif';
const colorFrom = MAT.colorFrom || ((hex) => new THREE.Color(hex));
function teamOf(idx) {
  if (idx && typeof idx === 'object') return idx;
  return TEAMS[((idx | 0) % TEAMS.length + TEAMS.length) % TEAMS.length] || TEAMS[0];
}
function canvasTex(w, h) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.flipY = false;
  tex.anisotropy = 4;
  return { c, g: c.getContext('2d'), tex };
}
function drawNumber(t, num, fill, stroke) {
  const { g, c } = t;
  g.clearRect(0, 0, c.width, c.height);
  g.textAlign = 'center'; g.textBaseline = 'middle';
  const s = String(num ?? '');
  g.font = `800 ${s.length > 1 ? 178 : 200}px ${FONT}`;
  g.lineJoin = 'round';
  g.lineWidth = 16; g.strokeStyle = stroke; g.strokeText(s, c.width / 2, c.height / 2 + 8);
  g.fillStyle = fill; g.fillText(s, c.width / 2, c.height / 2 + 8);
  t.tex.needsUpdate = true;
}
function drawName(t, name, fill, stroke) {
  const { g, c } = t;
  g.clearRect(0, 0, c.width, c.height);
  g.textAlign = 'center'; g.textBaseline = 'middle';
  const s = String(name || '').toUpperCase().split('').join(String.fromCharCode(8202));
  let size = 70;
  g.font = `800 ${size}px ${FONT}`;
  while (g.measureText(s).width > c.width * 0.92 && size > 20) { size -= 4; g.font = `800 ${size}px ${FONT}`; }
  g.lineJoin = 'round'; g.lineWidth = 7; g.strokeStyle = stroke; g.strokeText(s, c.width / 2, c.height / 2 + 4);
  g.fillStyle = fill; g.fillText(s, c.width / 2, c.height / 2 + 4);
  t.tex.needsUpdate = true;
}

// =================================================================================================
// Merged player mesh (VIS B8 / VB8): the 22 skinned parts of player.glb / player_lod.glb become one
// SkinnedMesh per player (plus one blended decal mesh on the physical tiers), drawn with one material
// shared by every player of a factory:
//   - per-vertex part attribute hhPart = (kind, roughness, normal scale, sheen); kinds pick the texture
//     set (fabric / skin / hair normal maps, skin albedo, eye texture, decal atlas) in the shader;
//   - per-player colours (team, skin, socks, shoes) live in the per-view `color` attribute, hidden parts
//     (hair styles, beard, accessories) are left out of the per-view index buffer, so toggles cost
//     nothing per frame and need no shader branch;
//   - jersey numbers and names are drawn into one shared canvas atlas (one texture for all players);
//     the decal vertices carry their atlas cell (pixels) in the colour attribute.
// 'std' material tier (Lite / Low, LOD model): one draw call per player (decals inline, alpha-tested
// and pushed 3 mm out along the normal). 'phys' tiers: body + decal mesh = 2 draw calls (the decals keep
// blended edges and skip the shadow and reflection passes). ?nomerge restores the per-part meshes.
// =================================================================================================
const MERGE_OFF = IS_BROWSER && /[?&]nomerge\b/.test(location.search);
const KIND = { fabric: 0, skin: 1, hair: 2, eye: 3, plain: 4, decal: 5, shoe: 6 };
const MAT_LOOK = { // material → [kind, roughness, sheen] (the v2 toPhysical parameters)
  Skin: [KIND.skin, 0.5, 0.35], Jersey: [KIND.fabric, 0.68, 0.55], Shorts: [KIND.fabric, 0.68, 0.55],
  JerseyTrim: [KIND.fabric, 0.6, 0.4], ShortsTrim: [KIND.fabric, 0.6, 0.4], Accent: [KIND.fabric, 0.6, 0.4],
  Hair: [KIND.hair, 0.78, 0.5], Shoe: [KIND.shoe, 0.45, 0], ShoeSole: [KIND.plain, 0.55, 0], Sock: [KIND.fabric, 0.85, 0],
  Eye: [KIND.eye, 0.12, 0], NumberFront: [KIND.decal, 0.65, 0], NumberBack: [KIND.decal, 0.65, 0], NameBack: [KIND.decal, 0.65, 0],
};
const DECAL_SUB = { NumberFront: 0, NumberBack: 0, NameBack: 1 }; // hhPart.y for decals: 0 = number cell, 1 = name cell
// decal atlas cell (px): name strip on top, number square below
const CELL = { w: 320, h: 220, nameW: 320, nameH: 60, num: 160 };
const ATLAS = { cols: 4, rows: 6, canvas: null, g: null, tex: null, free: [], size: null };
function atlasInit() {
  if (ATLAS.canvas) return ATLAS;
  ATLAS.canvas = document.createElement('canvas');
  ATLAS.canvas.width = ATLAS.cols * CELL.w; ATLAS.canvas.height = ATLAS.rows * CELL.h;
  ATLAS.g = ATLAS.canvas.getContext('2d');
  ATLAS.tex = new THREE.CanvasTexture(ATLAS.canvas);
  ATLAS.tex.colorSpace = THREE.SRGBColorSpace;
  ATLAS.tex.flipY = false;
  ATLAS.tex.anisotropy = 4;
  ATLAS.size = { value: new THREE.Vector2(ATLAS.canvas.width, ATLAS.canvas.height) };
  ATLAS.cell = { value: new THREE.Vector4(CELL.nameW, CELL.nameH, CELL.num, 0) };
  for (let i = ATLAS.cols * ATLAS.rows - 1; i >= 0; i--) ATLAS.free.push(i);
  return ATLAS;
}
function atlasAlloc() {
  const A = atlasInit();
  if (!A.free.length) { // grow by 3 rows (the old cells keep their pixel positions)
    const old = A.canvas, rows = A.rows + 3;
    const c = document.createElement('canvas');
    c.width = old.width; c.height = rows * CELL.h;
    c.getContext('2d').drawImage(old, 0, 0);
    for (let i = rows * A.cols - 1; i >= A.rows * A.cols; i--) A.free.push(i);
    A.rows = rows; A.canvas = c; A.g = c.getContext('2d');
    A.tex.dispose(); A.tex.image = c; A.tex.needsUpdate = true;
    A.size.value.set(c.width, c.height);
  }
  const i = A.free.pop();
  return { i, x: (i % A.cols) * CELL.w, y: Math.floor(i / A.cols) * CELL.h };
}
function atlasFree(slot) {
  if (!slot || !ATLAS.canvas) return;
  ATLAS.g.clearRect(slot.x, slot.y, CELL.w, CELL.h);
  ATLAS.tex.needsUpdate = true;
  ATLAS.free.push(slot.i);
}
function drawNumberAt(g, x, y, size, num, fill, stroke) {
  const s = String(num ?? ''), k = size / 256;
  g.save();
  g.beginPath(); g.rect(x, y, size, size); g.clip();
  g.clearRect(x, y, size, size);
  g.textAlign = 'center'; g.textBaseline = 'middle';
  g.font = `800 ${Math.round((s.length > 1 ? 178 : 200) * k)}px ${FONT}`;
  g.lineJoin = 'round';
  g.lineWidth = 16 * k; g.strokeStyle = stroke; g.strokeText(s, x + size / 2, y + size / 2 + 8 * k);
  g.fillStyle = fill; g.fillText(s, x + size / 2, y + size / 2 + 8 * k);
  g.restore();
}
function drawNameAt(g, x, y, w, h, name, fill, stroke) {
  const s = String(name || '').toUpperCase().split('').join(String.fromCharCode(8202)), k = h / 96;
  g.save();
  g.beginPath(); g.rect(x, y, w, h); g.clip();
  g.clearRect(x, y, w, h);
  g.textAlign = 'center'; g.textBaseline = 'middle';
  let size = 70 * k;
  g.font = `800 ${Math.round(size)}px ${FONT}`;
  while (g.measureText(s).width > w * 0.92 && size > 20 * k) { size -= 4 * k; g.font = `800 ${Math.round(size)}px ${FONT}`; }
  g.lineJoin = 'round'; g.lineWidth = 7 * k; g.strokeStyle = stroke; g.strokeText(s, x + w / 2, y + h / 2 + 4 * k);
  g.fillStyle = fill; g.fillText(s, x + w / 2, y + h / 2 + 4 * k);
  g.restore();
}

const MERGED_VERT_PARS = /* glsl */`
attribute vec4 hhPart;
varying vec4 vHhPart;
uniform float hhDecalPush;
`;
const MERGED_FRAG_PARS = /* glsl */`
varying vec4 vHhPart;
uniform sampler2D hhHairN;
uniform sampler2D hhSkinN;
uniform sampler2D hhEye;
uniform sampler2D hhDecal;
uniform vec2 hhAtlas;
uniform vec4 hhCell;
float hhKind() { return floor( vHhPart.x + 0.5 ); }
`;
const MERGED_NORMAL_PARS = /* glsl */`
#ifdef USE_NORMALMAP
vec4 hhNormalTex( vec2 uv ) {
	float k = hhKind();
	if ( k < 0.5 || ( k > 5.5 && k < 6.5 ) ) return texture2D( normalMap, uv );
	if ( k < 1.5 ) return texture2D( hhSkinN, uv );
	if ( k < 2.5 ) return texture2D( hhHairN, uv );
	return vec4( 0.5, 0.5, 1.0, 1.0 );
}
#endif
`;
const MERGED_MAP = /* glsl */`
{
	float hhK = hhKind();
	if ( hhK > 4.5 && hhK < 5.5 ) {
		vec2 sub = vHhPart.w < 0.5 ? vec2( 0.0, hhCell.y ) : vec2( 0.0 );
		vec2 sz = vHhPart.w < 0.5 ? vec2( hhCell.z ) : hhCell.xy;
		vec4 dc = texture2D( hhDecal, ( vColor.rg + sub + clamp( vMapUv, 0.0, 1.0 ) * sz ) / hhAtlas );
		#ifdef HH_DECAL_BLEND
			if ( dc.a < 0.02 ) discard;
			diffuseColor = vec4( dc.rgb, dc.a * opacity );
		#else
			if ( dc.a < 0.25 ) discard;
			diffuseColor.rgb = dc.rgb;
		#endif
	} else {
		diffuseColor.rgb *= vColor.rgb;
		if ( hhK > 0.5 && hhK < 1.5 ) diffuseColor *= texture2D( map, vMapUv );
		else if ( hhK > 2.5 && hhK < 3.5 ) diffuseColor *= texture2D( hhEye, vMapUv );
	}
}
`;
// Material shared by every merged player of one factory and tier (decal: the blended decal variant).
function mergedMaterial(tpl, tier, decal) {
  const phys = tier !== 'std';
  const m = phys ? new THREE.MeshPhysicalMaterial() : new THREE.MeshStandardMaterial();
  m.name = decal ? 'PlayerDecals' : 'PlayerMerged';
  m.vertexColors = true;
  m.map = tpl.tex.skinAlbedo || null;
  m.normalMap = decal ? null : (tpl.tex.fabricN || null);
  m.normalScale = new THREE.Vector2(1, 1);
  m.roughness = 0.65; m.metalness = 0;
  if (!decal && tpl.dbl) { m.side = THREE.DoubleSide; m.shadowSide = THREE.FrontSide; }
  if (phys && !decal) { m.sheen = 1; m.sheenColor = new THREE.Color(1, 1, 1); m.sheenRoughness = 0.5; m.clearcoat = 1; m.clearcoatRoughness = 0.4; }
  if (decal) {
    m.transparent = true; m.depthWrite = true;
    m.polygonOffset = true; m.polygonOffsetFactor = -2; m.polygonOffsetUnits = -2;
  }
  const A = atlasInit();
  const white = tpl.tex.white;
  m.onBeforeCompile = (sh) => {
    sh.uniforms.hhHairN = { value: tpl.tex.hairN || tpl.tex.fabricN || white };
    sh.uniforms.hhSkinN = { value: tpl.tex.skinN || tpl.tex.fabricN || white };
    sh.uniforms.hhEye = { value: tpl.tex.eye || white };
    sh.uniforms.hhDecal = { get value() { return ATLAS.tex; } };
    sh.uniforms.hhAtlas = A.size;
    sh.uniforms.hhCell = A.cell;
    sh.uniforms.hhDecalPush = { value: decal ? 0.002 : 0.003 };
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\n' + MERGED_VERT_PARS)
      .replace('#include <begin_vertex>', '#include <begin_vertex>\n\tvHhPart = hhPart;\n\tif ( hhPart.x > 4.5 && hhPart.x < 5.5 ) transformed += normal * hhDecalPush;');
    let nfm = THREE.ShaderChunk.normal_fragment_maps.split('texture2D( normalMap, vNormalMapUv )').join('hhNormalTex( vNormalMapUv )');
    nfm = nfm.replace('mapN.xy *= normalScale;', 'mapN.xy *= normalScale * vHhPart.z;');
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', '#include <common>\n' + MERGED_FRAG_PARS)
      .replace('#include <normalmap_pars_fragment>', '#include <normalmap_pars_fragment>\n' + MERGED_NORMAL_PARS)
      .replace('#include <map_fragment>', MERGED_MAP)
      .replace('#include <color_fragment>', '')
      .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = vHhPart.y;')
      .replace('#include <normal_fragment_maps>', nfm)
      .replace('#include <lights_physical_fragment>', `#include <lights_physical_fragment>
#ifdef USE_SHEEN
	material.sheenColor *= vHhPart.w * ( hhKind() > 0.5 && hhKind() < 1.5 ? vec3( 1.0, 0.56, 0.44 ) : vec3( 1.0 ) );
#endif
#ifdef USE_CLEARCOAT
	material.clearcoat *= hhKind() > 0.5 && hhKind() < 1.5 ? 0.12 : ( hhKind() > 5.5 ? 0.35 : 0.0 );
#endif`);
    if (decal) sh.fragmentShader = '#define HH_DECAL_BLEND\n' + sh.fragmentShader;
  };
  m.customProgramCacheKey = () => `hhPlayerMerged|${phys ? 'p' : 's'}|${decal ? 'd' : 'b'}`;
  return m;
}

// One template per player source scene: concatenated shared attributes plus each part's index range.
const TEMPLATES = new WeakMap();
function mergeTemplate(scene) {
  if (TEMPLATES.has(scene)) return TEMPLATES.get(scene);
  const parts = [];
  scene.updateMatrixWorld(true);
  let ref = null;
  scene.traverse((o) => {
    if (!o.isSkinnedMesh || !o.geometry || Array.isArray(o.material)) return;
    if (!ref) ref = o;
    parts.push(o);
  });
  if (!parts.length || parts.some((o) => o.skeleton !== ref.skeleton && o.skeleton.bones.length !== ref.skeleton.bones.length)) { TEMPLATES.set(scene, null); return null; }
  const refInv = ref.bindMatrix.clone().invert();
  const tex = {};
  const build = (list) => {
    let nv = 0, ni = 0;
    for (const o of list) { nv += o.geometry.attributes.position.count; ni += o.geometry.index ? o.geometry.index.count : o.geometry.attributes.position.count; }
    const pos = new Float32Array(nv * 3), nrm = new Float32Array(nv * 3), uv = new Float32Array(nv * 2), tan = new Float32Array(nv * 4);
    const si = new Uint16Array(nv * 4), sw = new Float32Array(nv * 4), part = new Float32Array(nv * 4);
    const idx = new Uint32Array(ni);
    const ranges = [];
    let v0 = 0, i0 = 0;
    const M = new THREE.Matrix4(), N = new THREE.Matrix3(), p = new THREE.Vector3(), n = new THREE.Vector3();
    for (const o of list) {
      const G = o.geometry, A = G.attributes, c = A.position.count, mat = o.material;
      M.multiplyMatrices(refInv, o.bindMatrix);
      const ident = M.equals(new THREE.Matrix4());
      N.getNormalMatrix(M);
      const look = MAT_LOOK[mat.name] || [KIND.fabric, mat.roughness ?? 0.6, 0];
      const kind = look[0];
      const nScale = kind === KIND.decal || kind === KIND.eye || kind === KIND.plain || !mat.normalMap ? 0 : Math.abs(mat.normalScale ? mat.normalScale.x : 1);
      for (let i = 0; i < c; i++) {
        const j = v0 + i;
        p.fromBufferAttribute(A.position, i); if (!ident) p.applyMatrix4(M);
        pos[j * 3] = p.x; pos[j * 3 + 1] = p.y; pos[j * 3 + 2] = p.z;
        if (A.normal) { n.fromBufferAttribute(A.normal, i); if (!ident) n.applyMatrix3(N).normalize(); nrm[j * 3] = n.x; nrm[j * 3 + 1] = n.y; nrm[j * 3 + 2] = n.z; }
        if (A.uv) { uv[j * 2] = A.uv.getX(i); uv[j * 2 + 1] = A.uv.getY(i); }
        if (A.tangent) {
          n.set(A.tangent.getX(i), A.tangent.getY(i), A.tangent.getZ(i)); if (!ident) n.transformDirection(M);
          tan[j * 4] = n.x; tan[j * 4 + 1] = n.y; tan[j * 4 + 2] = n.z; tan[j * 4 + 3] = A.tangent.getW(i);
        } else { tan[j * 4] = 1; tan[j * 4 + 3] = 1; }
        for (let k = 0; k < 4; k++) { si[j * 4 + k] = A.skinIndex.getComponent(i, k); sw[j * 4 + k] = A.skinWeight.getComponent(i, k); }
        part[j * 4] = kind; part[j * 4 + 1] = look[1]; part[j * 4 + 2] = nScale; part[j * 4 + 3] = kind === KIND.decal ? DECAL_SUB[mat.name] ?? 0 : look[2];
      }
      const ic = G.index ? G.index.count : c;
      for (let i = 0; i < ic; i++) idx[i0 + i] = v0 + (G.index ? G.index.getX(i) : i);
      ranges.push({ name: o.name, mat: mat.name, kind, v0, vc: c, i0, ic, color: mat.color ? mat.color.clone() : new THREE.Color(1, 1, 1) });
      // texture set (shared by every player of this source)
      if (mat.name === 'Skin') { tex.skinAlbedo = mat.map || tex.skinAlbedo; tex.skinN = mat.normalMap || tex.skinN; }
      else if (mat.name === 'Hair' && mat.normalMap) tex.hairN = mat.normalMap;
      else if (mat.name === 'Eye' && mat.map) tex.eye = mat.map;
      else if (kind === KIND.fabric && mat.normalMap && !tex.fabricN) tex.fabricN = mat.normalMap;
      v0 += c; i0 += ic;
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('normal', new THREE.BufferAttribute(nrm, 3));
    geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    geo.setAttribute('tangent', new THREE.BufferAttribute(tan, 4));
    geo.setAttribute('skinIndex', new THREE.BufferAttribute(si, 4));
    geo.setAttribute('skinWeight', new THREE.BufferAttribute(sw, 4));
    geo.setAttribute('hhPart', new THREE.BufferAttribute(part, 4));
    geo.computeBoundingSphere();
    return { geo, idx, ranges, nv };
  };
  const isDecal = (o) => (MAT_LOOK[o.material.name] || [])[0] === KIND.decal;
  const white = new THREE.DataTexture(new Uint8Array([128, 128, 255, 255]), 1, 1);
  white.needsUpdate = true;
  tex.white = white;
  const tpl = {
    ref, tex,
    all: build(parts),                                   // 'std': everything in one mesh
    body: build(parts.filter((o) => !isDecal(o))),       // 'phys': body …
    decal: build(parts.filter(isDecal)),                 // … + blended decals
    mats: new Map(),
    // jersey, shorts, socks and accents are authored double-sided (open hems, armholes): the merged
    // body keeps that, or the inside of a hem shows through
    dbl: parts.some((o) => !isDecal(o) && o.material.side === THREE.DoubleSide),
  };
  TEMPLATES.set(scene, tpl);
  return tpl;
}
function mergedMat(tpl, tier, decal) {
  const key = (tier === 'std' ? 's' : 'p') + (decal ? 'd' : 'b');
  if (!tpl.mats.has(key)) tpl.mats.set(key, mergedMaterial(tpl, tier, decal));
  return tpl.mats.get(key);
}
// Per-view mesh over a template part set: shared attributes, own colour attribute and index.
function mergedMesh(set, mat, skeleton, bindMatrix) {
  const g = new THREE.BufferGeometry();
  for (const n of ['position', 'normal', 'uv', 'tangent', 'skinIndex', 'skinWeight', 'hhPart']) g.setAttribute(n, set.geo.attributes[n]);
  const col = new THREE.BufferAttribute(new Float32Array(set.nv * 3), 3);
  g.setAttribute('color', col);
  g.setIndex(new THREE.BufferAttribute(set.nv > 65535 ? new Uint32Array(set.idx.length) : new Uint16Array(set.idx.length), 1));
  g.boundingSphere = set.geo.boundingSphere;
  const mesh = new THREE.SkinnedMesh(g, mat);
  mesh.bind(skeleton, bindMatrix);
  mesh.frustumCulled = false;
  return { mesh, set, col };
}

// One ClipBank per animation source (player.glb clips): the full and LOD factories share it.
const BANKS = new WeakMap();
let packsPromise = null;
function bankFor(gltf) {
  const key = gltf && gltf.animations ? gltf.animations : null;
  if (key && BANKS.has(key)) return BANKS.get(key);
  const bank = new ClipBank(null);
  if (key) { bank.addClips(key); BANKS.set(key, bank); }
  return bank;
}
// Optional self-load of the v3 packs when the integrator did not pass them (ANIM X-CLI-1 fallback).
function autoLoadPacks() {
  if (packsPromise) return packsPromise;
  packsPromise = (async () => {
    let meta = null;
    try {
      const r = await fetch('/models/anims.json', { cache: 'no-cache' });
      if (r.ok) meta = await r.json();
    } catch { meta = null; }
    if (!meta || !meta.clips) return null;
    const { GLTFLoader } = await import('three/addons/loaders/GLTFLoader.js');
    const loader = new GLTFLoader();
    const load = (f) => new Promise((res) => loader.load(`/models/${f}`, res, undefined, () => res(null)));
    const packs = meta.packs || { core: 'anims_core.glb', ext: 'anims_ext.glb' };
    const core = await load(packs.core || 'anims_core.glb');
    return { meta, core, ext: () => load(packs.ext || 'anims_ext.glb') };
  })();
  return packsPromise;
}

export class PlayerFactory {
  // gltf: player.glb (or {scene: lod.scene, animations: player.animations}); animPacks: [gltf] (anims_core,
  // anims_ext); meta: anims.json. Missing packs → v2 clips through aliases.
  constructor(gltf, animPacks = null, meta = null) {
    this.gltf = gltf;
    this.bank = bankFor(gltf);
    this.clips = new Map();
    if (!gltf) { warnOnce('player:none', 'player.glb missing — players rendered as capsules'); return; }
    for (const c of gltf.animations || []) this.clips.set(c.name, c);
    let skinned = false;
    gltf.scene.traverse((o) => { if (o.isSkinnedMesh) skinned = true; });
    if (!skinned) warnOnce('player:skin', 'player.glb has no skinned meshes — animation disabled');
    for (const n of ['root', 'pelvis', 'head', 'neck', 'ball', 'thigh_l', 'calf_l', 'foot_l']) if (!gltf.scene.getObjectByName(n)) warnOnce('bone:' + n, `player.glb: bone "${n}" missing`);
    // rest pose (bind-time local transforms) for bones a clip leaves untouched
    if (!this.bank.rest) {
      const q = new Float32Array(NB * 4), p = new Float32Array(NB * 3);
      for (let i = 0; i < NB; i++) {
        const b = gltf.scene.getObjectByName(BONES[i]);
        if (b) { q.set([b.quaternion.x, b.quaternion.y, b.quaternion.z, b.quaternion.w], i * 4); p.set([b.position.x, b.position.y, b.position.z], i * 3); }
        else q[i * 4 + 3] = 1;
      }
      this.bank.setRest(q, p);
    }
    if (meta) this.bank.addMeta(meta);
    for (const pk of animPacks || []) if (pk && pk.animations) this.bank.addClips(pk.animations);
    if (!meta && IS_BROWSER && !PlayerFactory.noAutoLoad && !this.bank.hasV3Meta) {
      this.bank.hasV3Meta = true;
      autoLoadPacks().then((r) => {
        if (!r) return;
        this.bank.addMeta(r.meta);
        if (r.core) this.bank.addClips(r.core.animations);
        setTimeout(() => r.ext().then((g) => { if (g) this.bank.addClips(g.animations); }), PlayerFactory.extDelayMs);
      }).catch((err) => warnOnce('anims:load', 'animation packs failed to load — using v2 clips', err && err.message));
    }
  }
  addPack(gltf) { if (gltf && gltf.animations) this.bank.addClips(gltf.animations); }
  setMeta(meta) { if (meta) { this.bank.hasV3Meta = true; this.bank.addMeta(meta); } }
  clipFor(name) { const d = this.bank.resolve(name); return d ? d.name : null; }
  create(scene, info, teams) { return new PlayerView(this, scene, info, teams); }
}
PlayerFactory.noAutoLoad = false;
PlayerFactory.merge = true;     // VB8 merged player meshes (?nomerge turns them off)
PlayerFactory.extDelayMs = 15000;

// ---------------------------------------------------------------- probe (?animprobe)
const PROBE = IS_BROWSER && /[?&]animprobe\b/.test(location.search) ? (() => {
  const P = { views: new Set(), frame: [], cur: 0, drift: [], forced: 0, contacts: 0, gap: [], below: 0, clips: new Map(), viol: 0, bounces: 0, cnt: {} };
  const tick = () => { if (P.cur > 0) { P.frame.push(P.cur); if (P.frame.length > 4000) P.frame.splice(0, 1000); } P.cur = 0; requestAnimationFrame(tick); };
  requestAnimationFrame(tick);
  const pct = (a, p) => { if (!a.length) return 0; const s = [...a].sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.floor(p * s.length))]; };
  P.stats = () => {
    let plants = 0, starts = 0, stops = 0, viol = 0;
    for (const v of P.views) { const c = v.deck.counters; plants += c.plants; starts += c.starts; stops += c.stops; viol += c.violations; }
    return {
      frames: P.frame.length, msP50: pct(P.frame, 0.5), msP95: pct(P.frame, 0.95),
      driftP95: pct(P.drift, 0.95), driftMax: P.drift.length ? Math.max(...P.drift) : 0, contacts: P.contacts, forced: P.forced,
      gapP95: pct(P.gap, 0.95), ballBelow: P.below, clips: P.clips.size, clipCounts: Object.fromEntries(P.clips), moonwalk: viol,
      plants, starts, stops, bounces: P.bounces,
    };
  };
  P.reset = () => { P.frame.length = 0; P.drift.length = 0; P.gap.length = 0; P.forced = 0; P.contacts = 0; P.below = 0; P.clips.clear(); P.bounces = 0; };
  window.__hhAnim = P;
  return P;
})() : null;

const _m3 = new Float32Array(3), _ra = [0, 0, 0, 1], _ikOut = { ra: [0, 0, 0, 1], rb: [0, 0, 0, 1], reach: 0 };
const _qa = new Float32Array(8);
const LEG = { l: [BI.thigh_l, BI.calf_l, BI.foot_l, BI.toe_l], r: [BI.thigh_r, BI.calf_r, BI.foot_r, BI.toe_r] };
const ARM = { l: [BI.upperarm_l, BI.lowerarm_l, BI.hand_l], r: [BI.upperarm_r, BI.lowerarm_r, BI.hand_r] };
const VIEWS = new Set();   // live views (nearest-defender fallback for the live dribble)
// model-space floor contact of a hand-aware move (x + = player's left, z + = forward; unscaled model units)
const BALL_FLOOR = { front: [0, 0.38], legs: [0, 0.03], back: [0, -0.28], side: [0.30, 0.16], same: [0.30, 0.34] };
const _palmA = new Float32Array(3), _palmB = new Float32Array(3);
const HANDS = [BI.hand_l, BI.hand_r];

export class PlayerView {
  constructor(factory, scene, info, teams) {
    this.f = factory;
    this.bank = factory.bank;
    this.scene = scene;
    this.teams = teams;
    this.root = new THREE.Group();
    this.root.name = `player-${info.id}`;
    scene.add(this.root);
    this.mats = {};
    this.parts = {};
    if (factory.gltf) {
      this.model = skeletonClone(factory.gltf.scene);
      this.skeleton = shareSkeleton(this.model);
    } else {
      this.model = new THREE.Mesh(new THREE.CapsuleGeometry(0.28, 1.3, 6, 12), new THREE.MeshStandardMaterial({ name: 'Jersey' }));
      this.model.position.y = 0.95;
    }
    this.root.add(this.model);
    this.merged = null;
    if (factory.gltf && !MERGE_OFF && PlayerFactory.merge) {
      try { this._mergeParts(factory); } catch (err) { warnOnce('player:merge', 'player mesh merge failed — per-part meshes', err && err.message); this.merged = null; }
    }
    this.model.traverse((o) => {
      if (o.isMesh) {
        const decal = !!(o.userData && o.userData.hhDecal);
        o.castShadow = !decal; o.receiveShadow = true;
        if (!decal) o.layers.enable(LAYER_REFLECT);
        if (o.isSkinnedMesh) o.frustumCulled = false;
        if (!(o.userData && o.userData.hhMerged)) {
          const mats = Array.isArray(o.material) ? o.material : [o.material];
          const cloned = mats.map((m) => this.cloneMat(m));
          o.material = Array.isArray(o.material) ? cloned : cloned[0];
        }
      }
      if (o.name) this.parts[o.name] = this.parts[o.name] || o;
    });
    this.look = null;
    if (!this.merged && typeof MAT.PlayerLook === 'function') {
      try { this.look = new MAT.PlayerLook(this.mats); } catch (err) { warnOnce('look:ctor', 'PlayerLook failed — plain materials', err && err.message); }
    }
    this.bones = { head: this.parts.head || null, neck: this.parts.neck || null, ball: this.parts.ball || null };
    this.B = BONES.map((n) => this.parts[n] || null);
    this.rig = !!factory.gltf && this.B.every((b) => b) && !!this.bank.rest && this.bank.tracks.size > 0;
    if (factory.gltf && this.B.some((b) => !b)) warnOnce('rig:bones', 'player rig is missing bones — animation limited');
    if (this.merged) { this.numTex = null; this.nameTex = null; }
    else {
      this.numTex = canvasTex(256, 256);
      this.nameTex = canvasTex(512, 96);
      for (const n of ['NumberFront', 'NumberBack']) if (this.mats[n]) this.bindDecal(this.mats[n], this.numTex.tex);
      if (this.mats.NameBack) this.bindDecal(this.mats.NameBack, this.nameTex.tex);
    }

    // ---- animation state
    this.P = { base: new Pose(), upper: new Pose(), full: new Pose(), out: new Pose(), prev: new Pose(), prev2: new Pose(), tmp: new Pose(), tmp2: new Pose() };
    if (this.rig) { this.P.out.copy({ q: this.bank.rest.q, pp: this.bank.rest.p.subarray(3, 6), pb: this.bank.rest.p.subarray(BI.ball * 3, BI.ball * 3 + 3) }); this.P.prev.copy(this.P.out); this.P.prev2.copy(this.P.out); }
    this.inert = { x: new Float32Array(NB * 3), v: new Float32Array(NB * 3), s: new Float32Array(NB).fill(9), y: new Float32Array(NB).fill(1),
      px: new Float32Array(6), pv: new Float32Array(6), ps: new Float32Array(2).fill(9), py: new Float32Array(2).fill(1) };
    this.Lp = new Float32Array(NB * 3); this.Wq = new Float32Array(NB * 4); this.Wp = new Float32Array(NB * 3);
    this.legLen = { l: [0.465, 0.473], r: [0.465, 0.473] };
    if (this.bank.rest) {
      this.Lp.set(this.bank.rest.p);
      const L = (i) => Math.hypot(this.bank.rest.p[i * 3], this.bank.rest.p[i * 3 + 1], this.bank.rest.p[i * 3 + 2]);
      this.legLen = { l: [L(BI.calf_l), L(BI.foot_l)], r: [L(BI.calf_r), L(BI.foot_r)] };
    }
    this.ts = { l: this._foot(), r: this._foot() };
    this.gaze = { yaw: { x: 0, v: 0 }, pitch: { x: 0, v: 0 }, sac: 0, lastYaw: 0 };
    this.prevDt = 1 / 60; this.frameN = 0; this.ms = 0;
    this.ballModel = new Float32Array(3);
    this.ballHeld = false;
    this.facing = 0; this.x = 0; this.y = 0; this.z = 0; this.speed = 0; this.pstate = 'free';
    this.bounced = false;
    this.onFootstrike = null; this.onRimContact = null;
    this.info = null;
    this.applyInfo(info, teams);
    this.deck = new MotionDeck(this.bank, { id: info.id, heightScale: this.height / 2.0, bounceScale: this._bounceScale(info), lefty: !!info.lefty });
    this._inp = {};
    this._bp = { seq: null, u: -1, p0: new Float32Array(3), has: false };
    this._predShot = false;
    VIEWS.add(this);
    if (PROBE) PROBE.views.add(this);
  }

  _foot() { return { locked: false, x: 0, y: 0, z: 0, w: 0, yaw: 0, swing: null, wasC: false }; }

  // ---- merged mesh (VB8): replace the cloned per-part SkinnedMeshes by 1 ('std') or 2 ('phys') meshes
  _mergeParts(factory) {
    const tpl = mergeTemplate(factory.gltf.scene);
    if (!tpl) return;
    const tier = (globalThis.__hh && globalThis.__hh.gfx && globalThis.__hh.gfx.cfg && globalThis.__hh.gfx.cfg.matTier) || PlayerFactory.matTier || 'phys';
    const one = tier === 'std';
    const old = [];
    this.model.traverse((o) => { if (o.isSkinnedMesh) old.push(o); });
    const ref = old.find((o) => o.name === tpl.ref.name) || old[0];
    if (!ref) return;
    const skel = this.skeleton || ref.skeleton;
    const meshes = [];
    const add = (set, decal) => {
      if (!set.nv) return;
      const e = mergedMesh(set, mergedMat(tpl, tier, decal), skel, ref.bindMatrix);
      e.mesh.name = decal ? 'PlayerDecals' : 'PlayerBody';
      e.mesh.userData.hhMerged = true; e.mesh.userData.hhDecal = decal;
      e.mesh.position.copy(ref.position); e.mesh.quaternion.copy(ref.quaternion); e.mesh.scale.copy(ref.scale);
      ref.parent.add(e.mesh);
      meshes.push(e);
    };
    if (one) add(tpl.all, false);
    else { add(tpl.body, false); add(tpl.decal, true); }
    for (const o of old) if (o.parent) o.parent.remove(o);
    const vis = {}, mats = {};
    for (const set of one ? [tpl.all] : [tpl.body, tpl.decal]) for (const r of set.ranges) {
      vis[r.name] = true;
      if (!mats[r.mat]) mats[r.mat] = { name: r.mat, color: r.color.clone() };
    }
    this.mats = mats;
    this.merged = { meshes, vis, slot: atlasAlloc(), tier, dirty: true, stats: { meshes: meshes.length, tier, verts: meshes.reduce((a, e) => a + e.set.nv, 0) } };
  }
  _mergedRefresh() {
    const M = this.merged;
    if (!M) return;
    for (const e of M.meshes) {
      const c = e.col.array, idx = e.mesh.geometry.index.array, src = e.set.idx;
      let n = 0;
      for (const r of e.set.ranges) {
        if (r.kind === KIND.decal) for (let v = r.v0; v < r.v0 + r.vc; v++) { c[v * 3] = M.slot.x; c[v * 3 + 1] = M.slot.y; c[v * 3 + 2] = 0; }
        else {
          const col = (this.mats[r.mat] && this.mats[r.mat].color) || r.color;
          for (let v = r.v0; v < r.v0 + r.vc; v++) { c[v * 3] = col.r; c[v * 3 + 1] = col.g; c[v * 3 + 2] = col.b; }
        }
        if (M.vis[r.name] === false) continue;
        for (let i = 0; i < r.ic; i++) idx[n + i] = src[r.i0 + i];
        n += r.ic;
      }
      e.col.needsUpdate = true;
      e.mesh.geometry.index.needsUpdate = true;
      e.mesh.geometry.setDrawRange(0, n);
      e.mesh.visible = n > 0;
    }
    M.dirty = false;
    M.stats.tris = M.meshes.reduce((a, e) => a + e.mesh.geometry.drawRange.count / 3, 0);
  }

  cloneMat(m) {
    if (!m) return m;
    if (this.mats[m.name]) return this.mats[m.name];
    let c = null;
    if (typeof MAT.makePlayerMaterial === 'function') {
      const tier = (globalThis.__hh && globalThis.__hh.gfx && globalThis.__hh.gfx.cfg && globalThis.__hh.gfx.cfg.matTier) || PlayerFactory.matTier || 'phys';
      try { c = MAT.makePlayerMaterial(m.name, m, tier) || null; } catch (err) { warnOnce('mat:make', 'makePlayerMaterial failed — v2 materials', err && err.message); c = null; }
    }
    if (!c) {
      const toPhysical = MAT.toPhysical || ((src) => src.clone());
      switch (m.name) {
        case 'Skin': c = toPhysical(m, { roughness: 0.5, sheen: 0.35, sheenRoughness: 0.55, clearcoat: 0.12, clearcoatRoughness: 0.45 }); if (c.sheenColor) c.sheenColor.set('#ff8f70').multiplyScalar(0.35); break;
        case 'Jersey': case 'Shorts': c = toPhysical(m, { roughness: 0.68, sheen: 0.55, sheenRoughness: 0.5 }); break;
        case 'JerseyTrim': case 'ShortsTrim': case 'Accent': c = toPhysical(m, { roughness: 0.6, sheen: 0.4 }); break;
        case 'Hair': c = toPhysical(m, { roughness: 0.78, sheen: 0.5, sheenRoughness: 0.4 }); break;
        case 'Shoe': c = toPhysical(m, { roughness: 0.45, clearcoat: 0.35, clearcoatRoughness: 0.3 }); break;
        default: c = m.clone();
      }
    }
    this.mats[m.name] = c;
    return c;
  }

  bindDecal(mat, tex) {
    mat.map = tex;
    if (mat.color) mat.color.set(0xffffff);
    mat.transparent = true;
    mat.alphaTest = 0.25;
    mat.depthWrite = true;
    mat.polygonOffset = true; mat.polygonOffsetFactor = -2; mat.polygonOffsetUnits = -2;
    mat.needsUpdate = true;
  }

  setColor(name, hex) {
    const m = this.mats[name];
    if (m && m.color) m.color.copy(colorFrom(hex));
  }

  applyInfo(info, teams) {
    const prev = this.info;
    this.info = info;
    if (teams) this.teams = teams;
    const team = teamOf(teams ? teams[info.side] : info.side);
    const key = `${team.key || team.name}|${info.number}|${info.name}|${info.skin}|${info.hair}|${info.beard}|${info.acc}|${info.height}`;
    if (prev && key === this.key) return;
    this.key = key;
    const h = hash01(info.id * 97 + 5);
    this.setColor('Jersey', team.primary);
    this.setColor('Shorts', team.primary);
    this.setColor('JerseyTrim', team.secondary);
    this.setColor('ShortsTrim', team.secondary);
    this.setColor('Accent', h < 0.55 ? team.secondary : '#f5f5f5');
    this.setColor('Skin', SKIN[clamp(info.skin | 0, 0, SKIN.length - 1)]);
    this.setColor('Hair', HAIR_COLOR);
    this.setColor('Sock', hash01(info.id * 11) < 0.7 ? '#f4f4f2' : '#141414');
    const shoe = hash01(info.id * 13);
    this.setColor('Shoe', shoe < 0.4 ? team.primary : shoe < 0.75 ? '#f2f2f2' : '#121212');
    this.setColor('ShoeSole', hash01(info.id * 17) < 0.8 ? '#f5f5f0' : '#b0773c');
    if (this.merged) {
      const A = atlasInit(), sl = this.merged.slot;
      drawNameAt(A.g, sl.x, sl.y, CELL.nameW, CELL.nameH, info.name, team.secondary, team.accent || '#000000');
      drawNumberAt(A.g, sl.x, sl.y + CELL.nameH, CELL.num, info.number, team.secondary, team.accent || '#000000');
      A.tex.needsUpdate = true;
    } else {
      drawNumber(this.numTex, info.number, team.secondary, team.accent || '#000000');
      drawName(this.nameTex, info.name, team.secondary, team.accent || '#000000');
    }
    const hair = info.hair | 0;
    for (let i = 0; i < 3; i++) this.toggle(`Hair_${i}`, hair === i);
    this.toggle('Beard', !!info.beard);
    const acc = info.acc | 0;
    this.toggle('Headband', !!(acc & 1));
    this.toggle('ArmSleeve_R', !!(acc & 2));
    this.toggle('KneeSleeve_L', !!(acc & 4));
    this.toggle('Wristband_L', !!(acc & 8));
    this.toggle('Wristband_R', !!(acc & 8));
    const height = +info.height || 2.0;
    this.height = height;
    this.model.scale.setScalar(height / 2.0); // CONTRACT §2: uniform scale by height / 2.00
    if (this.merged) this._mergedRefresh();
    if (this.deck) { this.deck.setHeightScale(height / 2.0); this.deck.bounceScale = this._bounceScale(info); this.deck.lefty = !!info.lefty; }
  }

  // Substitution: a different person takes this view (AI X8). Re-dress and restart the motion state.
  reskin(info, teams) {
    this.key = null;
    this.applyInfo(info, teams || this.teams);
    this.root.name = `player-${info.id}`;
    this.deck.reset({ id: info.id, heightScale: this.height / 2.0, lefty: !!info.lefty });
    this.ts = { l: this._foot(), r: this._foot() };
    this.inert.s.fill(9); this.inert.ps.fill(9);
  }

  // Bounce Profile (R22): shared bounceProfile() when package A exports it, else from ratings/role.
  _bounceScale(info) {
    const r = (info && info.ratings) || {};
    let per = 0.27;
    if (typeof C.bounceProfile === 'function') { try { per = C.bounceProfile(r, info.role) || per; } catch { per = 0.27; } }
    else {
      const hnd = r.hnd ?? r.handle ?? 70, spd = r.speed ?? 70;
      per = hnd >= 90 && spd >= 85 ? 0.21 : hnd >= 80 ? 0.23 : spd >= 80 ? 0.25 : (info && (info.role === 'C' || info.role === 'PF') && hnd < 60) ? 0.30 : 0.27;
    }
    return clamp(per / 0.27, 0.78, 1.12);
  }

  toggle(name, on) {
    if (this.merged) {
      if (!(name in this.merged.vis)) { warnOnce('part:' + name, `player.glb: object "${name}" missing`); return; }
      if (this.merged.vis[name] !== on) { this.merged.vis[name] = on; this.merged.dirty = true; }
      return;
    }
    const o = this.parts[name];
    if (!o) { if (this.f.gltf) warnOnce('part:' + name, `player.glb: object "${name}" missing`); return; }
    o.visible = on;
  }

  // ------------------------------------------------------------------ public per-frame update
  // st (main.js): {x,y,z,facing,pstate,action,actionU,speed,hasBall,defending,shootHold,look,
  //   animKey,animSeq,flags} plus optional v3 fields {vx,vz,animU,shotMs,shotIdeal,ballHand,ph,tier,local,
  //   predKey,predSeq,stick,live,ball,rim,gazeMan,stamina}
  update(dt, st) {
    const t0 = PROBE ? performance.now() : 0;
    this.x = st.x; this.y = st.y; this.z = st.z; this.speed = st.speed ?? 0; this.pstate = st.pstate;
    if (!this.rig && this.bank.tracks.size > 0 && this.bank.rest && this.f.gltf && this.B.every((b) => b)) this.rig = true;
    const I = this._inp;
    for (const k in I) delete I[k];
    Object.assign(I, st);
    if (st.animU == null && st.actionU != null) I.animU = st.actionU;
    // nearest opponent (live dribble) when main.js does not pass st.guard
    if (st.guard == null && st.hasBall && this.info) {
      let best = Infinity;
      for (const v of VIEWS) if (v !== this && v.info && v.info.side !== this.info.side) best = Math.min(best, Math.hypot(v.x - st.x, v.z - st.z));
      I.guard = best;
    }
    // local release input: st.shotHeld, else ReleaseTimer.view().active, else the Predictor's shot press
    if (st.local && st.shotHeld == null) {
      let sh = null;
      if (st.release && typeof st.release.active === 'boolean') sh = st.release.active;
      else {
        const ps = globalThis.__hh && globalThis.__hh.pred ? globalThis.__hh.pred.shot : undefined;
        if (ps) { this._predShot = true; sh = true; }
        else if (this._predShot) {
          sh = false;
          const a = this.deck.act;
          if (!(a && !a.done && a.top === 'SHOT' && !a.released)) this._predShot = false;
        }
      }
      I.shotHeld = sh;
    }
    if (st.local && st.predKey != null && st.predSeq !== this._predSeq) { this._predSeq = st.predSeq; this.deck.predict(st.predKey, st.flags | 0); }
    const plan = this.deck.step(dt, I);
    this.facing = plan.bodyYaw;
    this.bounced = plan.ev.bounced > 0;
    if (PROBE && plan.ev.bounced) PROBE.bounces += plan.ev.bounced;
    if (plan.ev.teleport) this.ts = { l: this._foot(), r: this._foot() };
    this.root.position.set(st.x, Math.max(0, st.y), st.z);
    this.root.rotation.y = plan.bodyYaw;
    if (this.look) {
      try { this.look.update(dt, { onCourt: true, live: (st.ph || 'play') === 'play', speed: this.speed, stamina: st.stamina ?? 1, rootVel: this.speed, ph: st.ph }); } catch (err) { warnOnce('look:update', 'PlayerLook.update failed', err && err.message); this.look = null; }
      if (plan.ev.dunk && this.look && this.look.pump) this.look.pump();
    }
    if (plan.ev.rim && this.onRimContact) this.onRimContact(this);
    if (!this.rig) { this.root.updateMatrixWorld(true); return; }
    const tier = st.tier === 'C' || st.tier === 2 ? 'C' : st.tier === 'B' || st.tier === 1 ? 'B' : 'A';
    this.frameN++;
    if (tier === 'C' && (this.frameN & 1) && this.posed) { this.root.updateMatrixWorld(true); this.prevDt += dt; return; }
    this._pose(plan, this.prevDt + (tier === 'C' && this.posed ? 0 : 0), dt, tier, st);
    this.posed = true;
    this.prevDt = dt;
    if (PROBE) { const ms = performance.now() - t0; PROBE.cur += ms; this.ms = ms; for (const e of plan.full) PROBE.clips.set(e.want, (PROBE.clips.get(e.want) || 0) + 1); for (const e of plan.base) if (e.w > 0.3) PROBE.clips.set(e.want, (PROBE.clips.get(e.want) || 0) + 1); }
  }

  predict(key, flags = 0, opts) { return this.deck.predict(key, flags, opts); }
  // release input of this player's shot (server `release` event; the local seat uses st.shotHeld)
  release() { this.deck.release(); }

  // ------------------------------------------------------------------ pose pipeline
  _pose(plan, dtPrev, dt, tier, st) {
    const bank = this.bank, P = this.P;
    // 1. sample layers
    const wB = sampleLayer(bank, plan.base, P.base);
    if (wB <= 0) P.base.copy(P.out);
    let out = P.tmp2.copy(P.base);
    const lite = tier === 'C';
    if (!lite && plan.wU > 0 && sampleLayer(bank, plan.upper, P.upper) > 0) this._merge(out, P.upper, UPPER, plan.wU);
    if (plan.wF > 0 && sampleLayer(bank, plan.full, P.full) > 0) this._merge(out, P.full, plan.fullMask === 'upper' ? UPPER : ALL_MASK, plan.wF, plan.fullMask === 'upper');
    // Handle Stream ball: horizontal from the clips, vertical re-synthesised as a true bounce
    this.ballHeld = false;
    if (plan.ball && plan.ball.stream) { out.pb[1] = plan.ball.y; this.ballHeld = plan.ball.s < 0.12; }
    // 2. inertialization (switches captured against last frame's output)
    if (plan.switches.length) this._capture(plan, out, dt);
    this._inertialize(out, dt);
    // 3. remember pre-overlay output for the next switch
    P.prev2.copy(P.prev); P.prev.copy(out);
    P.out.copy(out);
    // 4. FK in model space, overlays
    const Q = P.out.q;
    this.Lp.set(this.bank.rest.p);
    this.Lp[BI.pelvis * 3] = P.out.pp[0]; this.Lp[BI.pelvis * 3 + 1] = P.out.pp[1] + plan.dip / this.deck.k; this.Lp[BI.pelvis * 3 + 2] = P.out.pp[2];
    this.Lp[BI.ball * 3] = P.out.pb[0]; this.Lp[BI.ball * 3 + 1] = P.out.pb[1]; this.Lp[BI.ball * 3 + 2] = P.out.pb[2];
    this._fk(0);
    // hands before overlays (ball follows the holding hand through overlays)
    const hb = this._handsSnap();
    if (!lite) {
      this._lean(plan);
      this._twist(plan);
    }
    this._gaze(plan, dt, st, tier);
    if (!lite) this._truestep(plan, dt, tier);
    this._ballFollow(hb);
    // hand-aware ball: synthesised move / hand-switch path, or palm-held on v2 stand-ins
    const bpath = plan.ball && (plan.ball.move ? plan.ball : plan.ball.sw);
    if (bpath) this._movePath(bpath, !lite && plan.ball.move);
    else if (plan.ball && plan.ball.palm) { this._palm(plan.ball.hand, _palmA); this._setBall(_palmA); }
    // 5. write bones
    for (let b = 0; b < NB; b++) { const bone = this.B[b]; bone.quaternion.set(Q[b * 4], Q[b * 4 + 1], Q[b * 4 + 2], Q[b * 4 + 3]); }
    const pel = this.B[BI.pelvis], ball = this.B[BI.ball];
    pel.position.set(this.Lp[BI.pelvis * 3], this.Lp[BI.pelvis * 3 + 1], this.Lp[BI.pelvis * 3 + 2]);
    ball.position.set(this.Lp[BI.ball * 3], this.Lp[BI.ball * 3 + 1], this.Lp[BI.ball * 3 + 2]);
    this.root.updateMatrixWorld(true);
    if (PROBE && plan.ball && plan.ball.stream) {
      const yW = Math.max(0, this.y) + this.Lp[BI.ball * 3 + 1] * this.deck.k;
      if (yW < BALL_R - 0.001) PROBE.below++;
      if (this.ballHeld) PROBE.gap.push(this._ballHandGap(plan.ball.hand));
    }
  }

  _merge(out, src, mask, w, legsKeep = false) {
    for (let b = 0; b < NB; b++) {
      const m = mask[b] * w;
      if (m > 0) qslerpTo(out.q, b * 4, src.q, b * 4, m);
    }
    const pm = legsKeep ? 0 : w;
    if (pm > 0) for (let c = 0; c < 3; c++) out.pp[c] = lerp(out.pp[c], src.pp[c], pm);
    for (let c = 0; c < 3; c++) out.pb[c] = lerp(out.pb[c], src.pb[c], w * mask[BI.ball]);
  }

  // ---- inertialization (ANIM §2.2): per-bone offset x0 = log(prev·new⁻¹), velocity v0 = ω_prev − ω_new
  _capture(plan, out, dt) {
    const P = this.P, I = this.inert;
    let hmin = 1;
    const mask = new Float32Array(NB);
    let posAll = false;
    for (const s of plan.switches) {
      hmin = Math.min(hmin, s.h);
      for (let b = 0; b < NB; b++) {
        const m = s.mask === 'upper' ? UPPER[b] : s.mask === 'lower' ? 1 - UPPER[b] : 1;
        if (m > 0) mask[b] = Math.max(mask[b], m);
      }
      if (s.mask !== 'upper') posAll = true;
    }
    // new pose dt earlier (ω_new) — same plan, clip times shifted back
    const shifted = P.tmp;
    const wB = sampleLayer(this.bank, plan.base, shifted, dt);
    if (wB <= 0) shifted.copy(out);
    else {
      if (plan.wU > 0 && sampleLayer(this.bank, plan.upper, P.upper, dt) > 0) this._merge(shifted, P.upper, UPPER, plan.wU);
      if (plan.wF > 0 && sampleLayer(this.bank, plan.full, P.full, dt) > 0) this._merge(shifted, P.full, plan.fullMask === 'upper' ? UPPER : ALL_MASK, plan.wF, plan.fullMask === 'upper');
    }
    const dp = Math.max(1e-3, this.prevDt), dn = Math.max(1e-3, dt);
    const y = (1.386 / hmin);
    for (let b = 0; b < NB; b++) {
      if (mask[b] <= 0) continue;
      const o = b * 4, v = b * 3;
      // current displayed (prev already includes any running offset)
      qconj(_qa, 0, out.q, o); qmul(_qa, 4, P.prev.q, o, _qa, 0); qlog(_qa, 4, I.x, v);
      qconj(_qa, 0, P.prev2.q, o); qmul(_qa, 4, P.prev.q, o, _qa, 0); qlog(_qa, 4, _m3, 0);
      const wpx = _m3[0] / dp, wpy = _m3[1] / dp, wpz = _m3[2] / dp;
      qconj(_qa, 0, shifted.q, o); qmul(_qa, 4, out.q, o, _qa, 0); qlog(_qa, 4, _m3, 0);
      const cl = (x) => clamp(x, -20, 20);
      I.v[v] = cl(wpx - _m3[0] / dn); I.v[v + 1] = cl(wpy - _m3[1] / dn); I.v[v + 2] = cl(wpz - _m3[2] / dn);
      for (let c = 0; c < 3; c++) I.x[v + c] *= mask[b];
      I.s[b] = 0; I.y[b] = y;
    }
    if (posAll) {
      for (let c = 0; c < 3; c++) {
        I.px[c] = P.prev.pp[c] - out.pp[c]; I.pv[c] = 0;
        I.px[3 + c] = P.prev.pb[c] - out.pb[c]; I.pv[3 + c] = 0;
      }
      if (Math.hypot(I.px[3], I.px[4], I.px[5]) > 0.6) I.px.fill(0, 3, 6);
      I.ps[0] = 0; I.ps[1] = 0; I.py[0] = y; I.py[1] = y;
    }
  }
  _inertialize(out, dt) {
    const I = this.inert;
    for (let b = 0; b < NB; b++) {
      if (I.s[b] > 8) continue;
      I.s[b] += dt;
      const s = I.s[b], y = I.y[b];
      if (s > 4 * (1.386 / y)) { I.s[b] = 9; continue; }
      const e = Math.exp(-y * s), v = b * 3;
      for (let c = 0; c < 3; c++) _m3[c] = (I.x[v + c] + (I.v[v + c] + I.x[v + c] * y) * s) * e;
      qexp(_m3, 0, _qa, 0);
      qmul(out.q, b * 4, _qa, 0, out.q, b * 4);
    }
    for (let j = 0; j < 2; j++) {
      if (I.ps[j] > 8) continue;
      I.ps[j] += dt;
      const s = I.ps[j], y = I.py[j];
      if (s > 4 * (1.386 / y)) { I.ps[j] = 9; continue; }
      const e = Math.exp(-y * s), arr = j === 0 ? out.pp : out.pb;
      if (j === 1 && this.ballHeld) continue;
      for (let c = 0; c < 3; c++) arr[c] += (I.px[j * 3 + c] + (I.pv[j * 3 + c] + I.px[j * 3 + c] * y) * s) * e;
    }
  }

  // ---- model-space FK from bone `from` (and its subtree)
  _fk(from) {
    const Q = this.P.out.q, Lp = this.Lp, Wq = this.Wq, Wp = this.Wp;
    for (const b of DESC[from]) {
      const p = PARENT[b];
      if (p < 0) { Wq.set(Q.subarray(b * 4, b * 4 + 4), b * 4); Wp[b * 3] = Lp[b * 3]; Wp[b * 3 + 1] = Lp[b * 3 + 1]; Wp[b * 3 + 2] = Lp[b * 3 + 2]; continue; }
      qmul(Wq, b * 4, Wq, p * 4, Q, b * 4);
      qrot(Wq, p * 4, Lp[b * 3], Lp[b * 3 + 1], Lp[b * 3 + 2], Wp, b * 3);
      Wp[b * 3] += Wp[p * 3]; Wp[b * 3 + 1] += Wp[p * 3 + 1]; Wp[b * 3 + 2] += Wp[p * 3 + 2];
    }
  }
  // rotate bone b about its pivot by model-space rotation r (x,y,z,w in _qa[4..7]) scaled by frac
  _rotModel(b, ax, ay, az, ang) {
    if (Math.abs(ang) < 1e-6) return;
    const Q = this.P.out.q, Wq = this.Wq, p = PARENT[b];
    qaxis(_qa, 4, ax, ay, az, ang);
    // local' = inv(Wparent) · r · Wparent · local
    qconj(_qa, 0, Wq, p * 4);
    const t = _q4;
    qmul(t, 8, _qa, 4, Wq, p * 4);
    qmul(t, 12, _qa, 0, t, 8);
    qmul(t, 0, t, 12, Q, b * 4);
    Q[b * 4] = t[0]; Q[b * 4 + 1] = t[1]; Q[b * 4 + 2] = t[2]; Q[b * 4 + 3] = t[3];
    qnorm(Q, b * 4);
  }

  _handsSnap() {
    const W = this.Wp, b = this.ballModel;
    const bx = this.Lp[BI.ball * 3], byy = this.Lp[BI.ball * 3 + 1], bz = this.Lp[BI.ball * 3 + 2];
    let best = -1, bd = 1e9;
    for (const h of HANDS) { const d = Math.hypot(W[h * 3] - bx, W[h * 3 + 1] - byy, W[h * 3 + 2] - bz); if (d < bd) { bd = d; best = h; } }
    b[0] = bx; b[1] = byy; b[2] = bz;
    return best >= 0 && bd < 0.32 ? { h: best, w: 1 - bd / 0.32, x: W[best * 3], y: W[best * 3 + 1], z: W[best * 3 + 2] } : null;
  }
  _ballFollow(hb) {
    if (!hb) return;
    const W = this.Wp, h = hb.h;
    const lb = this.deck.lastPlan && this.deck.lastPlan.ball;
    const k = hb.w * (this.ballHeld || !lb || !lb.stream ? 1 : 1 - lb.s);
    this.Lp[BI.ball * 3] += (W[h * 3] - hb.x) * k;
    this.Lp[BI.ball * 3 + 1] += (W[h * 3 + 1] - hb.y) * k;
    this.Lp[BI.ball * 3 + 2] += (W[h * 3 + 2] - hb.z) * k;
    this.Wp[BI.ball * 3] = this.Lp[BI.ball * 3]; this.Wp[BI.ball * 3 + 1] = this.Lp[BI.ball * 3 + 1]; this.Wp[BI.ball * 3 + 2] = this.Lp[BI.ball * 3 + 2];
  }
  _ballHandGap(hand) {
    const h = hand === 'l' ? BI.hand_l : BI.hand_r, W = this.Wp, k = this.deck.k;
    // palm centre ≈ 9 cm along the hand bone; ball surface gap
    qrot(this.Wq, h * 4, 0, 0.09, 0, _m3, 0);
    const px = W[h * 3] + _m3[0], py = W[h * 3 + 1] + _m3[1], pz = W[h * 3 + 2] + _m3[2];
    const d = Math.hypot(px - this.Lp[BI.ball * 3], py - this.Lp[BI.ball * 3 + 1], pz - this.Lp[BI.ball * 3 + 2]) * k;
    return Math.max(0, d - BALL_R);
  }

  // ---- hand-aware ball (ANIM §6.4 for moves): palm point of a hand (ball centre under the palm)
  _palm(h, o) {
    const b = h === 'l' ? BI.hand_l : BI.hand_r, W = this.Wp;
    qrot(this.Wq, b * 4, 0, 0.09, 0, _m3, 0);
    o[0] = W[b * 3] + _m3[0]; o[1] = W[b * 3 + 1] + _m3[1] - (BALL_R / this.deck.k + 0.01); o[2] = W[b * 3 + 2] + _m3[2];
    return o;
  }
  _setBall(p) {
    const i = BI.ball * 3;
    this.Lp[i] = p[0]; this.Lp[i + 1] = Math.max(p[1], BALL_R / this.deck.k); this.Lp[i + 2] = p[2];
    this.Wp[i] = this.Lp[i]; this.Wp[i + 1] = this.Lp[i + 1]; this.Wp[i + 2] = this.Lp[i + 2];
  }
  // two-bone arm reach toward a model-space point (Hand Reach, ANIM §6.3)
  _reachArm(side, tx, ty, tz, w) {
    if (w <= 1e-3) return;
    const [ua, la, ha] = ARM[side], W = this.Wp, Wq = this.Wq, Q = this.P.out.q;
    const a = [W[ua * 3], W[ua * 3 + 1], W[ua * 3 + 2]], b = [W[la * 3], W[la * 3 + 1], W[la * 3 + 2]], c = [W[ha * 3], W[ha * 3 + 1], W[ha * 3 + 2]];
    const t = [lerp(c[0], tx, w), lerp(c[1], ty, w), lerp(c[2], tz, w)];
    if (Math.hypot(t[0] - c[0], t[1] - c[1], t[2] - c[2]) < 1e-4) return;
    const aG = [Wq[ua * 4], Wq[ua * 4 + 1], Wq[ua * 4 + 2], Wq[ua * 4 + 3]], bG = [Wq[la * 4], Wq[la * 4 + 1], Wq[la * 4 + 2], Wq[la * 4 + 3]];
    solveTwoBone(a, b, c, t, aG, bG, [0, 0, -1], _ikOut);
    _qa.set(_ikOut.ra, 0); qmul(Q, ua * 4, Q, ua * 4, _qa, 0); qnorm(Q, ua * 4);
    _qa.set(_ikOut.rb, 0); qmul(Q, la * 4, Q, la * 4, _qa, 0); qnorm(Q, la * 4);
    this._fk(ua);
  }
  // start hand → (out) → floor contact → (in) → end hand. The catching arm reaches for its dribble
  // point over the last quarter before the catch, so a v2 stand-in clip still hands the ball over.
  _movePath(b, reach) {
    const k = this.deck.k, r = BALL_R / k, sg = (h) => (h === 'l' ? 1 : -1);
    const S = this._bp;
    if (S.seq !== b.seq || b.u < S.u - 1e-6) { S.seq = b.seq; S.has = false; }
    S.u = b.u;
    if (reach && b.from !== b.to) {
      const w = smoothstep(b.in - 0.25, b.in, b.u);
      this._reachArm(b.to, sg(b.to) * 0.30, 0.92, 0.26, w);
    }
    const u = b.u;
    if (u < b.out) { this._setBall(this._palm(b.from, _palmA)); return; }
    if (!S.has) { this._palm(b.from, S.p0); S.has = true; }
    const F = BALL_FLOOR[b.at] || BALL_FLOOR.front;
    const fx = (b.at === 'side' ? sg(b.to) : b.at === 'same' ? sg(b.from) : 1) * F[0], fz = F[1];
    if (u < b.floor) {
      const s = (u - b.out) / Math.max(1e-3, b.floor - b.out), P0 = S.p0;
      _palmA[0] = lerp(P0[0], fx, s); _palmA[2] = lerp(P0[2], fz, s);
      _palmA[1] = P0[1] - (P0[1] - r) * s * s;
      this._setBall(_palmA);
      return;
    }
    const T = this._palm(b.to, _palmB);
    if (u < b.in) {
      const s = (u - b.floor) / Math.max(1e-3, b.in - b.floor), q = 1 - s;
      _palmA[0] = lerp(fx, T[0], s); _palmA[2] = lerp(fz, T[2], s);
      _palmA[1] = r + (T[1] - r) * (1 - q * q);
      this._setBall(_palmA);
      return;
    }
    this._setBall(T);
  }

  // ---- Lean (§3.8): pelvis 40%, spine 20% each; roll about body forward, pitch about body right
  _lean(plan) {
    const r = plan.lean.roll, p = plan.lean.pitch;
    if (Math.abs(r) < 1e-4 && Math.abs(p) < 1e-4) return;
    const parts = [[BI.pelvis, 0.4], [BI.spine_01, 0.2], [BI.spine_02, 0.2], [BI.spine_03, 0.2]];
    for (const [b, f] of parts) {
      this._rotModel(b, 0, 0, 1, -r * f);
      this._rotModel(b, 1, 0, 0, p * f);
      this._fk(b);
    }
  }
  // ---- upper catch-up (§3.6): leftover facing − bodyYaw (±35°) into the spine
  _twist(plan) {
    const t = plan.twist;
    if (Math.abs(t) < 1e-4) return;
    for (const [b, f] of [[BI.spine_01, 0.2], [BI.spine_02, 0.35], [BI.spine_03, 0.45]]) { this._rotModel(b, 0, 1, 0, t * f); this._fk(b); }
  }
  // ---- Gaze (§6.2): head/neck (+ spine_03 past 45°), ±75° yaw, drop beyond ±110°, spring ω 10 (saccade 18)
  _gaze(plan, dt, st, tier) {
    const g = this.gaze, look = st.look;
    let yaw = 0, pitch = 0;
    const H = BI.head, W = this.Wp, k = this.deck.k;
    if (look && look.x != null) {
      const by = plan.bodyYaw, c = Math.cos(-by), s = Math.sin(-by);
      const wx = (look.x - this.x) / k, wy = (look.y - Math.max(0, this.y)) / k, wz = (look.z - this.z) / k;
      const mx = wx * c + wz * s, mz = -wx * s + wz * c;
      const dx = mx - W[H * 3], dy = wy - W[H * 3 + 1], dz = mz - W[H * 3 + 2];
      yaw = Math.atan2(dx, dz) - plan.twist;
      pitch = Math.atan2(dy, Math.hypot(dx, dz));
      if (Math.abs(yaw) > 110 * D2R) { yaw = 0; pitch = 0; }
      yaw = clamp(yaw, -75 * D2R, 75 * D2R);
      pitch = clamp(pitch, -35 * D2R, 40 * D2R);
    }
    if (Math.abs(yaw - g.lastYaw) > 30 * D2R) g.sac = 0.15;
    g.lastYaw = yaw;
    g.sac = Math.max(0, g.sac - dt);
    const w = g.sac > 0 ? 18 : 10;
    spring(g.yaw, yaw * plan.gazeW, w, dt);
    spring(g.pitch, pitch * plan.gazeW, w, dt);
    const Y = g.yaw.x, Pt = g.pitch.x;
    if (Math.abs(Y) < 1e-4 && Math.abs(Pt) < 1e-4) return;
    let rest = Y;
    if (Math.abs(Y) > 45 * D2R && tier !== 'C') {
      const s3 = clamp(0.25 * Y, -20 * D2R, 20 * D2R);
      this._rotModel(BI.spine_03, 0, 1, 0, s3); this._fk(BI.spine_03);
      rest -= s3;
    }
    for (const [b, f] of [[BI.neck, 0.4], [BI.head, 0.6]]) {
      this._rotModel(b, 0, 1, 0, rest * f);
      // pitch about the yawed right axis
      const yy = rest * f;
      this._rotModel(b, Math.cos(yy), 0, -Math.sin(yy), -Pt * f);
      this._fk(b);
    }
  }

  // ---- Truestep (§6.1): foot lock + two-bone leg IK + pelvis drop + procedural re-steps
  _truestep(plan, dt, tier) {
    const k = this.deck.k, W = this.Wp;
    const wState = plan.tsW;
    const by = plan.bodyYaw, cb = Math.cos(by), sb = Math.sin(by);
    const rx = this.root.position.x, ry = this.root.position.y, rz = this.root.position.z;
    const toWorld = (i, o) => { const x = W[i * 3] * k, y = W[i * 3 + 1] * k, z = W[i * 3 + 2] * k; o.x = rx + x * cb + z * sb; o.y = ry + y; o.z = rz - x * sb + z * cb; return o; };
    const toModel = (x, y, z, o) => { const dx = (x - rx) / k, dz = (z - rz) / k; o[0] = dx * cb - dz * sb; o[1] = (y - ry) / k; o[2] = dx * sb + dz * cb; return o; };
    if (wState <= 0) { for (const s of ['l', 'r']) { const f = this.ts[s]; f.locked = false; f.swing = null; f.w = Math.max(0, f.w - dt / 0.1); } return; }
    const proc = plan.proc > 0.5;
    const cap = 0.13 * k, hard = 0.30 * k;
    const vx = this.deck.vx, vz = this.deck.vz;
    const goals = {};
    const A = { x: 0, y: 0, z: 0 };
    for (const s of ['l', 'r']) {
      const f = this.ts[s], o = s === 'l' ? 'r' : 'l', fo = this.ts[o];
      const foot = LEG[s][2];
      toWorld(foot, A);
      const c = proc ? (f.swing ? 0 : 1) : plan.contact[s];
      const inC = c >= 0.5;
      // contact start → lock
      if (inC && !f.locked && !f.swing) {
        f.locked = true; f.x = A.x; f.y = A.y; f.z = A.z; f.w = Math.min(f.w, 0.999); f.yaw = this._footYaw(foot) + by;
        if (PROBE) PROBE.contacts++;
        if (this.onFootstrike) this.onFootstrike(s, this.deck.s);
      }
      if (f.locked) {
        f.w = Math.min(1, f.w + dt / 0.06);
        const drift = Math.hypot(A.x - f.x, A.z - f.z);
        const otherBusy = !!fo.swing || (proc && !fo.locked);
        if (!inC && !proc) { f.locked = false; }
        else if (drift > cap && (!otherBusy || drift > hard)) {
          // re-step: swing the foot to where the clip foot will be when it lands (body motion lead)
          const dur = clamp(0.16 - this.deck.s * 0.008, 0.11, 0.16);
          f.swing = { fx: f.x, fy: f.y, fz: f.z, t: 0, dur };
          f.locked = false;
          if (PROBE && drift > hard) PROBE.forced++;
        }
      } else if (!f.swing) f.w = Math.max(0, f.w - dt / 0.10);
      let gx = A.x, gy = A.y, gz = A.z;
      if (f.swing) {
        const sw = f.swing;
        sw.t += dt;
        const u = clamp(sw.t / sw.dur, 0, 1), e = u * u * (3 - 2 * u);
        const lead = (sw.dur - sw.t) + 0.06;
        const tx = A.x + vx * lead, tz = A.z + vz * lead, ty = A.y;
        gx = lerp(sw.fx, tx, e); gz = lerp(sw.fz, tz, e); gy = lerp(sw.fy, ty, u) + 0.07 * k * Math.sin(Math.PI * u);
        f.w = 1;
        if (u >= 1) { f.swing = null; f.locked = true; f.x = gx; f.y = ty; f.z = gz; f.yaw = this._footYaw(foot) + by; if (PROBE) PROBE.contacts++; if (this.onFootstrike) this.onFootstrike(s, this.deck.s); }
      } else if (f.locked || f.w > 0) {
        gx = lerp(A.x, f.x, f.w); gy = lerp(A.y, f.y, f.w); gz = lerp(A.z, f.z, f.w);
      }
      const wt = wState * (tier === 'C' ? 0 : 1);
      gx = lerp(A.x, gx, wt); gy = lerp(A.y, gy, wt); gz = lerp(A.z, gz, wt);
      gy = Math.max(gy, ry + 0.085 * k); // floor guard (ankle above the floor)
      goals[s] = toModel(gx, gy, gz, [0, 0, 0]);
      goals[s].lockW = f.locked ? f.w * wt : 0; goals[s].lx = f.x; goals[s].ly = f.y; goals[s].lz = f.z;
    }
    // pelvis drop so both goals stay reachable (≤ 6 cm)
    let deficit = 0;
    for (const s of ['l', 'r']) {
      const [th] = LEG[s], g = goals[s], L = this.legLen[s];
      const d = Math.hypot(g[0] - W[th * 3], g[1] - W[th * 3 + 1], g[2] - W[th * 3 + 2]) - 0.995 * (L[0] + L[1]);
      deficit = Math.max(deficit, d);
    }
    deficit = clamp(deficit, 0, 0.06 / k);
    if (deficit > 0) { this.Lp[BI.pelvis * 3 + 1] -= deficit; this._fk(BI.pelvis); }
    // solve each leg
    const Q = this.P.out.q, Wq = this.Wq;
    for (const s of ['l', 'r']) {
      const [th, ca, ft] = LEG[s], g = goals[s];
      const a = [W[th * 3], W[th * 3 + 1], W[th * 3 + 2]], b = [W[ca * 3], W[ca * 3 + 1], W[ca * 3 + 2]], c = [W[ft * 3], W[ft * 3 + 1], W[ft * 3 + 2]];
      if (Math.hypot(g[0] - c[0], g[1] - c[1], g[2] - c[2]) < 1e-4) continue;
      const footWq = [Wq[ft * 4], Wq[ft * 4 + 1], Wq[ft * 4 + 2], Wq[ft * 4 + 3]];
      const aG = [Wq[th * 4], Wq[th * 4 + 1], Wq[th * 4 + 2], Wq[th * 4 + 3]], bG = [Wq[ca * 4], Wq[ca * 4 + 1], Wq[ca * 4 + 2], Wq[ca * 4 + 3]];
      solveTwoBone(a, b, c, g, aG, bG, [0, 0, 1], _ikOut);
      _qa.set(_ikOut.ra, 0); qmul(Q, th * 4, Q, th * 4, _qa, 0); qnorm(Q, th * 4);
      _qa.set(_ikOut.rb, 0); qmul(Q, ca * 4, Q, ca * 4, _qa, 0); qnorm(Q, ca * 4);
      this._fk(th);
      // keep the clip's foot orientation in model space, yaw-corrected toward the lock (50%)
      _qa.set(footWq, 4);
      if (g.lockW > 0) {
        const cur = Math.atan2(2 * (footWq[3] * footWq[1] + footWq[0] * footWq[2]), 1 - 2 * (footWq[1] * footWq[1] + footWq[2] * footWq[2]));
        const want = this.ts[s].yaw - by;
        const dy = wrap(want - cur) * 0.5 * g.lockW;
        if (Math.abs(dy) > 1e-4) { qaxis(_q4, 0, 0, 1, 0, clamp(dy, -0.6, 0.6)); qmul(_qa, 4, _q4, 0, _qa, 4); }
      }
      qconj(_q4, 0, Wq, ca * 4); qmul(Q, ft * 4, _q4, 0, _qa, 4); qnorm(Q, ft * 4);
      this._fk(ft);
      if (PROBE && g.lockW > 0.99) {
        const fw = toWorld(ft, { x: 0, y: 0, z: 0 });
        PROBE.drift.push(Math.hypot(fw.x - g.lx, fw.z - g.lz));
        if (PROBE.drift.length > 20000) PROBE.drift.splice(0, 5000);
      }
    }
  }
  _footYaw(ft) {
    const q = this.Wq, o = ft * 4;
    // model-space heading of the foot's toe direction (bone +y axis projected on the floor)
    qrot(q, o, 0, 1, 0, _m3, 0);
    return Math.atan2(_m3[0], _m3[2]);
  }

  // ------------------------------------------------------------------ queries
  // World position of the held ball: post-IK, Handle-Stream synthesised while dribbling.
  ballWorld(out) {
    if (!this.bones.ball) return false;
    if (!this.rig) { this.bones.ball.getWorldPosition(out); if (out.y < BALL_R) out.y = BALL_R; return true; }
    const k = this.deck.k, by = this.root.rotation.y, c = Math.cos(by), s = Math.sin(by);
    const x = this.Lp[BI.ball * 3] * k, y = this.Lp[BI.ball * 3 + 1] * k, z = this.Lp[BI.ball * 3 + 2] * k;
    out.set(this.root.position.x + x * c + z * s, this.root.position.y + y, this.root.position.z - x * s + z * c);
    if (out.y < BALL_R) out.y = BALL_R;
    return true;
  }
  handWorld(side, out) {
    const b = this.B[side === 'l' ? BI.hand_l : BI.hand_r];
    if (!b) return false;
    b.getWorldPosition(out);
    return true;
  }
  footWorld(side, out) {
    const b = this.B[side === 'l' ? BI.foot_l : BI.foot_r];
    if (!b) { out.set(this.x, 0, this.z); return false; }
    b.getWorldPosition(out);
    return true;
  }
  animDebug() {
    const s = this.deck.state;
    return { ...s, ms: this.ms, feet: { l: { locked: this.ts.l.locked, swing: !!this.ts.l.swing, w: this.ts.l.w }, r: { locked: this.ts.r.locked, swing: !!this.ts.r.swing, w: this.ts.r.w } }, bank: { rev: this.bank.rev, v3: this.bank.hasV3, clips: this.bank.tracks.size } };
  }

  // Take over the motion state of a view being replaced (model swap on a preset change), plus the
  // bookkeeping main.js keeps on views, so nothing pops.
  adopt(old) {
    for (const k of ['x', 'y', 'z', 'speed', 'pstate', 'facing', 'src', 'srcOff', 'sqT', 'pvx', 'pvz', 'dribbleT', 'onFootstrike', 'onRimContact', 'posed', 'prevDt', '_predSeq']) {
      if (old[k] !== undefined) this[k] = old[k];
    }
    if (old.deck) { this.deck = old.deck; this.deck.bank = this.bank; this.deck.setHeightScale(this.height / 2.0); }
    if (old.P && this.rig && old.rig) for (const n of Object.keys(this.P)) this.P[n].copy(old.P[n]);
    if (old.inert) for (const n of Object.keys(this.inert)) this.inert[n].set(old.inert[n]);
    if (old.ts) this.ts = { l: { ...old.ts.l }, r: { ...old.ts.r } };
    if (old.gaze) this.gaze = { yaw: { ...old.gaze.yaw }, pitch: { ...old.gaze.pitch }, sac: old.gaze.sac, lastYaw: old.gaze.lastYaw };
    if (old.Lp) this.Lp.set(old.Lp);
    this.root.position.copy(old.root.position);
    this.root.rotation.y = old.root.rotation.y;
    this.root.updateMatrixWorld(true);
  }

  dispose() {
    VIEWS.delete(this);
    if (PROBE) PROBE.views.delete(this);
    this.scene.remove(this.root);
    if (this.numTex) { this.numTex.tex.dispose(); this.nameTex.tex.dispose(); }
    if (this.merged) {
      for (const e of this.merged.meshes) {
        const g = e.mesh.geometry;
        // the shared template attributes stay on the GPU for the other players
        for (const n of ['position', 'normal', 'uv', 'tangent', 'skinIndex', 'skinWeight', 'hhPart']) g.deleteAttribute(n);
        g.dispose();
      }
      atlasFree(this.merged.slot);
      this.merged.slot = null;
    }
    if (this.look && this.look.dispose) { try { this.look.dispose(); } catch { /* ignore */ } }
    if (!this.merged) for (const m of Object.values(this.mats)) if (m && m.dispose) m.dispose();
    if (this.skeleton) this.skeleton.dispose();
    if (!this.f.gltf) { this.model.geometry.dispose(); }
  }
}

// SkeletonUtils.clone gives every SkinnedMesh its own Skeleton copy, even though all parts of
// player.glb use one skin. Rebind them to a single skeleton so three.js updates and uploads one
// bone texture per player instead of one per mesh part.
function shareSkeleton(model) {
  let shared = null;
  model.traverse((o) => {
    if (!o.isSkinnedMesh || !o.skeleton) return;
    if (!shared) { shared = o.skeleton; return; }
    const sk = o.skeleton;
    if (sk === shared || sk.bones.length !== shared.bones.length) return;
    for (let i = 0; i < sk.bones.length; i++) {
      if (sk.bones[i] !== shared.bones[i] || !sk.boneInverses[i].equals(shared.boneInverses[i])) return;
    }
    o.bind(shared, o.bindMatrix);
  });
  return shared;
}
