// Shared deterministic sim (package A). The server runs these functions authoritatively and the
// client runs the exact same code to predict its own body. Pure and allocation-light; no
// Math.random (randomness is server-only, through g.rng).
import {
  MOVE, COURT, DT, TICK_HZ, GP, FLAG, DRIVE_RANGE, EURO_RANGE, HOOK_RANGE, METER_FRAMES, METER_SWEET,
} from './constants.js';

// v3 row codec and the gameplay → animation key mapping live next to the tables they read
// (constants.js); they are part of this module's contract (V3_DESIGN §5.4), so re-export them.
export { encodeRow, decodeRow, animKeyFor, bounceProfile } from './constants.js';
import { gradeDelta } from './release.js';
// Feel Core (Wave 2): Handle Stick + move FSM + ball hand, and the Clean Release maths. Both modules
// import only constants.js, so there is no cycle; everything they export is part of this module.
export * from './handle.js';
export * from './release.js';

// Seeded PRNG (mulberry32): deterministic stream in [0, 1). The server's g.rng and every test use it.
export function mulberry32(seed) {
  let a = seed >>> 0;
  return function rng() {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// 32-bit string hash (FNV-1a), used to derive a room seed from its id.
export function hash32(str) {
  let h = 0x811c9dc5;
  const s = String(str);
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return h >>> 0;
}

const L = GP.LOCO, ST = GP.STANCE, GS = GP.GAS, TK = GP.TANK, BU = GP.BURST;
const D2R = Math.PI / 180;
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const lerp = (a, b, t) => a + (b - a) * t;
const wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a));
const approach = (v, t, d) => (v < t ? Math.min(t, v + d) : Math.max(t, v - d));
const FRAME_MS = 1000 / TICK_HZ;

// =================================================================================================
// Ratings (GP §4, R23)
// =================================================================================================

// Fill every gameplay rating that is missing. `r` keeps whatever it already has; `height` in m;
// `vert01` = the v2 0..1 vertical (optional). Returns a new object. Derivations ESTIMATED (GP §4).
export function deriveRatings(r = {}, height = 2.0, vert01) {
  const t = clamp((height - 1.85) / 0.35, 0, 1);
  const ovr = r.ovr ?? 75, speed = r.speed ?? 75, def = r.def ?? 75, dunk = r.dunk ?? 75, mid = r.mid ?? 75, three = r.three ?? 75;
  const o = { ...r };
  const put = (k, v) => { if (o[k] == null || !Number.isFinite(o[k])) o[k] = Math.round(v); };
  put('hnd', clamp(ovr + 18 - 40 * t + 0.2 * (speed - 70), 35, 99));
  put('str', clamp(45 + 45 * t + 0.15 * (dunk - 70), 30, 99));
  put('lat', clamp(0.6 * speed + 0.4 * def - 8 * t, 30, 99));
  put('stl', clamp(def + 6 - 18 * t, 30, 99));
  put('blk', clamp(def - 10 + 30 * t, 25, 99));
  put('pas', clamp(ovr + 10 - 30 * t, 35, 99));
  put('vert', clamp((vert01 ?? clamp((dunk * 0.6 + speed * 0.4) / 100, 0.3, 1)) * 99, 0, 99));
  put('sta', clamp(70 + 0.2 * (ovr - 70), 50, 95));
  put('ft', 0.65 * mid + 0.35 * three);
  if (o.kg == null) o.kg = Math.round(85 + 100 * (height - 1.85));
  return o;
}

// One rating of a body with the GP §4 fallback (no allocation). Bodies carry ratings in `p.r`.
function rating(p, key) {
  const r = p.r;
  if (r && r[key] != null && Number.isFinite(r[key])) return r[key];
  const h = p.height || 2.0;
  const t = clamp((h - 1.85) / 0.35, 0, 1);
  const ovr = r?.ovr ?? 75, def = r?.def ?? 75;
  let speed = r?.speed;
  if (speed == null) speed = p.speedMul ? clamp((p.speedMul - 0.7) / 0.004, 0, 99) : 75; // v2 speedMulFor inverse
  switch (key) {
    case 'speed': return speed;
    case 'hnd': return Math.round(clamp(ovr + 18 - 40 * t + 0.2 * (speed - 70), 35, 99));
    case 'lat': return Math.round(clamp(0.6 * speed + 0.4 * def - 8 * t, 30, 99));
    case 'sta': return Math.round(clamp(70 + 0.2 * (ovr - 70), 50, 95));
    default: return 75;
  }
}

// =================================================================================================
// Gas Tank and Burst Charges (GP §6, R4)
// =================================================================================================

// Effects row for a gas level: [minGas, top×, accel×, releaseShiftMs, window×, ballSecurity×].
export function gasEffects(gas) {
  const E = GS.EFFECTS;
  for (let i = 0; i < E.length; i++) if (gas >= E[i][0]) return E[i];
  return E[E.length - 1];
}

// Drain multiplier from stamina: (1.35 − 0.5·sta/99).
export const staminaMul = (p) => GS.STA_MUL[0] - GS.STA_MUL[1] * rating(p, 'sta') / 99;

const initGas = (p) => {
  if (p.tank == null || !Number.isFinite(p.tank)) p.tank = 1;
  if (p.gas == null || !Number.isFinite(p.gas)) p.gas = p.stamina != null && Number.isFinite(p.stamina) ? p.stamina : 1;
};

// Short-term gas for one tick, from the locomotion state stepMovement left on the body
// (p.mode, p.quick, p.sprinting, p.spd, p.hasBall). live = false during dead balls / FTs / breaks.
// Writes p.gas and mirrors it into p.stamina (v2 readers). gas never exceeds tank.
export function gasStep(p, dt = DT, live = true) {
  initGas(p);
  let d;
  if (!live) d = GS.DEAD;
  else if (p.mode === 'stance') d = p.quick ? GS.QUICK : GS.STANCE;
  else if (p.sprinting) d = p.hasBall ? GS.SPRINT_BALL : GS.SPRINT;
  else if ((p.spd ?? Math.hypot(p.vx || 0, p.vz || 0)) < GS.WALK_SPD) d = GS.STAND;
  else d = GS.JOG;
  if (d < 0) d *= staminaMul(p);
  p.gas = clamp(p.gas + d * dt, 0, p.tank);
  p.stamina = p.gas;
  return p.gas;
}

// One-off gas cost (move, jump, bump …; GP §6.1 table, positive amount = drain).
export function gasSpend(p, amount) {
  initGas(p);
  p.gas = clamp(p.gas - amount * staminaMul(p), 0, p.tank);
  p.stamina = p.gas;
  return p.gas;
}

// fatigueScale = clamp(720 / quarterSec, 1, 3)^0.6 (R4).
export const fatigueScale = (quarterSec) =>
  Math.pow(clamp(TK.FATIGUE_REF / (quarterSec || 300), TK.FATIGUE_MIN, TK.FATIGUE_MAX), TK.FATIGUE_EXP);

// Long-term tank (= AI energy, R4) for one tick of game time.
// ctx: { onCourt (default true), clock (game clock running, default true), quarter (s, default 300),
//        fatigue (room setting, default true), contact (body in contact/post this tick) }.
export function tankStep(p, dt = DT, ctx = {}) {
  initGas(p);
  if (ctx.fatigue === false) { p.tank = 1; return p.tank; }
  const fs = fatigueScale(ctx.quarter);
  if (ctx.onCourt === false) p.tank += TK.BENCH * fs * dt;
  else if (ctx.clock === false) p.tank += TK.DEAD * dt;
  else {
    let rate;
    if (ctx.contact || p.mode === 'stance') rate = TK.CONTACT;
    else if (p.sprinting) rate = p.hasBall ? TK.SPRINT_BALL : TK.SPRINT;
    else if ((p.spd ?? Math.hypot(p.vx || 0, p.vz || 0)) >= GS.WALK_SPD) rate = TK.JOG;
    else rate = TK.STAND;
    p.tank -= rate * staminaMul(p) * fs * dt;
  }
  p.tank = clamp(p.tank, TK.FLOOR, 1);
  if (p.gas > p.tank) { p.gas = p.tank; p.stamina = p.gas; }
  return p.tank;
}

// One-shot recovery: kind = 'timeout' | 'quarter' | 'half'.
export function tankBonus(p, kind) {
  initGas(p);
  const add = kind === 'timeout' ? TK.TIMEOUT : kind === 'half' ? TK.HALF : kind === 'quarter' ? TK.QUARTER : 0;
  p.tank = clamp(p.tank + add, TK.FLOOR, 1);
  return p.tank;
}

export const energyOf = (p) => Math.round(100 * clamp(p.tank ?? 1, 0, 1));

// Burst Charges (GP §6.2): 3 per possession, refilled on a change of possession and on every
// shot-clock reset; no regeneration inside a possession.
export function burstReset(p) {
  p.burst = BU.MAX; p.burstLaunch = false;
  const t = p.breakawayTimes;
  if (t) for (let i = 0; i < t.length; i++) t[i] = -1e9;
  return p.burst;
}
// Spend n charges if there are any. Returns true when a charge was actually spent.
export function burstSpend(p, n = 1) {
  if (p.burst == null) p.burst = BU.MAX;
  if (p.burst <= 0) return false;
  p.burst = Math.max(0, p.burst - n);
  return true;
}
// Chained Breakaways (GP §6.2): call once per Breakaway or lateral reversal at time `nowS` (game
// seconds, any monotonic clock). The CHAIN_N-th one inside CHAIN_S seconds costs a charge; the chain
// then starts over. Returns true when a charge was spent. State: p.breakawayTimes (ring of CHAIN_N).
export function breakawayBurst(p, nowS) {
  let t = p.breakawayTimes;
  if (!t || t.length !== BU.CHAIN_N) { t = p.breakawayTimes = new Array(BU.CHAIN_N).fill(-1e9); }
  for (let i = 0; i < t.length - 1; i++) t[i] = t[i + 1];
  t[t.length - 1] = nowS;
  if (nowS - t[0] > BU.CHAIN_S + 1e-9) return false;
  for (let i = 0; i < t.length; i++) t[i] = -1e9;
  return burstSpend(p, 1);
}
// Empty-bar penalties (GP §6.2): at 0 charges the shot window shrinks and the ideal shifts later.
export const burstShotMul = (p) => ((p.burst ?? BU.MAX) <= 0 ? BU.EMPTY_WINDOW : 1);
export const burstShotShiftMs = (p) => ((p.burst ?? BU.MAX) <= 0 ? BU.EMPTY_SHIFT : 0);

// =================================================================================================
// Locomotion: Truestep sim (GP §5) + Lockstance / Quickslide (GP §11.1)
// =================================================================================================

// Speed-limited yaw rate (rad/s) for a ground speed v (m/s); GP.LOCO.YAW is piecewise linear in deg/s.
export function yawRate(v, big = false) {
  const Y = L.YAW;
  let deg;
  if (v <= Y[0][0]) deg = Y[0][1];
  else if (v >= Y[Y.length - 1][0]) deg = Y[Y.length - 1][1];
  else {
    let i = 1;
    while (v > Y[i][0]) i++;
    const [v0, d0] = Y[i - 1], [v1, d1] = Y[i];
    deg = d0 + (d1 - d0) * (v - v0) / (v1 - v0);
  }
  return deg * D2R * (big ? L.BIG_YAW : 1);
}

export const paceMul = (pace) => GP.PACE.BASE + GP.PACE.K * (pace == null || !Number.isFinite(+pace) ? GP.PACE.DEFAULT : clamp(+pace, 0, 100));

// Per-body speed profile (GP §5.2, §6.1, §6.2, §11.1). Returns a shared scratch object (copy it if
// you need to keep it). ctx: { pace }.
const PROF = { jog: 0, sprint: 0, launch: 0, sustain: 0, yawBig: false, latTop: 0, backTop: 0, fwdTop: 0, slideAccel: 0, topMul: 1, accelMul: 1 };
export function speedProfile(p, ctx = {}) {
  const speed = rating(p, 'speed');
  const big = (p.height || 0) >= L.BIG_H;
  const fx = gasEffects(p.gas ?? p.stamina ?? 1);
  const pm = paceMul(ctx.pace);
  let top = fx[1] * pm * (big ? L.BIG_TOP : 1);
  if (p.hasBall) top *= lerp(L.BALL_MUL[0], L.BALL_MUL[1], rating(p, 'hnd') / 99);
  const acc = fx[2] * pm * (big ? L.BIG_ACCEL : 1);
  // exit boost after a Breakaway / Hesi Hold release (GP §7.4): +10 % top speed (+12 % hnd ≥ 85)
  if (p.boostT > 0) top *= 1 + (rating(p, 'hnd') >= GP.STICK.ELITE_HND ? GP.STICK.BOOST_ELITE : GP.STICK.BOOST);
  PROF.topMul = top; PROF.accelMul = acc; PROF.yawBig = big;
  PROF.jog = lerp(L.JOG[0], L.JOG[1], speed / 99) * top;
  PROF.sprint = lerp(L.SPRINT[0], L.SPRINT[1], speed / 99) * top;
  PROF.launch = L.LAUNCH * acc * ((p.burst ?? BU.MAX) <= 0 ? L.NO_BURST_LAUNCH : 1);
  PROF.sustain = L.SUSTAIN * acc;
  const jogBase = lerp(L.JOG[0], L.JOG[1], speed / 99) * fx[1] * pm * (big ? L.BIG_TOP : 1);
  PROF.latTop = jogBase * ST.LAT[0] * lerp(ST.LAT[1], ST.LAT[2], rating(p, 'lat') / 99);
  PROF.backTop = PROF.latTop * ST.BACK;
  PROF.fwdTop = PROF.latTop * ST.FWD;
  PROF.slideAccel = ST.ACCEL * acc;
  return PROF;
}

// Player states where the stick does nothing (scripted motion or dead-ball lock).
const LOCKED = new Set(['shoot', 'drive', 'move', 'stumble', 'ft', 'inbound', 'freeze', 'stagger', 'catch', 'fake', 'charge', 'screen']);
export function isLockedState(stateName, phase) {
  return LOCKED.has(stateName) || phase === 'pregame' || phase === 'break' || phase === 'ft' || phase === 'timeout';
}

// Lockstance target (GP §11.1): the ball handler if within range, else the assigned man if within
// range, else null. handler / man = bodies (or {x,z}) or null.
export function stanceTarget(p, handler, man) {
  const R2 = ST.RANGE * ST.RANGE;
  const ok = (o) => o && o !== p && (o.x - p.x) ** 2 + (o.z - p.z) ** 2 <= R2;
  return ok(handler) ? handler : ok(man) ? man : null;
}

// Events returned by stepMovement (bitmask).
export const LOCO_EV = Object.freeze({ plant: 1, burst: 2, stanceOn: 4, stanceOff: 8, hipturn: 16, launch: 32 });

// Fill the Truestep fields of a body that doesn't have them yet (v2 bodies, fresh predictor state).
export function initLoco(p) {
  if (p.spd == null || !Number.isFinite(p.spd)) p.spd = Math.hypot(p.vx || 0, p.vz || 0);
  if (p.hdg == null || !Number.isFinite(p.hdg)) p.hdg = p.spd > 1e-6 ? Math.atan2(p.vx, p.vz) : (p.facing || 0);
  if (typeof p.mode !== 'string') p.mode = 'run';
  if (p.plantT == null) p.plantT = 0;
  if (p.launchT == null) p.launchT = 0;
  if (p.exitHdg == null) p.exitHdg = p.hdg;
  if (p.plantSpd == null) p.plantSpd = 0;
  if (p.hipT == null) p.hipT = 0;
  if (p.slideT == null) p.slideT = 0;
  if (p.burst == null) p.burst = BU.MAX;
  if (p.facing == null) p.facing = p.hdg;
  p._lvx = p.vx || 0; p._lvz = p.vz || 0;
  p._loco = true;
}

// Re-derive speed/heading when something other than stepMovement changed the velocity (scripted
// moves, gathers, collisions, a reconcile). Exact compare: stepMovement records what it wrote.
function resync(p) {
  if (p.vx === p._lvx && p.vz === p._lvz) return;
  p.spd = Math.hypot(p.vx, p.vz);
  if (p.spd > 1e-6) p.hdg = Math.atan2(p.vx, p.vz);
  if (p.mode === 'plant' || p.mode === 'hipturn') p.mode = 'run';
  p.plantT = 0; p.hipT = 0;
}

function writeVel(p) {
  p.vx = Math.sin(p.hdg) * p.spd;
  p.vz = Math.cos(p.hdg) * p.spd;
}

// Vector approach of (vx, vz) to (tx, tz) by at most d.
function approachVec(p, tx, tz, d) {
  const dx = tx - p.vx, dz = tz - p.vz, dl = Math.hypot(dx, dz);
  if (dl <= d) { p.vx = tx; p.vz = tz; } else { p.vx += (dx / dl) * d; p.vz += (dz / dl) * d; }
}

function syncFromVel(p) {
  p.spd = Math.hypot(p.vx, p.vz);
  if (p.spd > 1e-6) p.hdg = Math.atan2(p.vx, p.vz);
}

// Deterministic locomotion step (GP §5.1, §11.1). The server runs it for every body each tick
// (except in scripted states) and the client runs the same code to predict its own body.
//
//   stepMovement(p, inp, ctx, dt)      v3 call
//   stepMovement(p, inp, dt)           v2 call shape (still supported): ctx = {}, and gasStep runs
//                                      inside (live), so a v2 caller keeps its stamina bookkeeping.
//
// p (body):  x, z, vx, vz, y, vy, facing, height, r (ratings), hasBall, locked, gas, burst; Truestep
//            fields spd, hdg, mode, plantT, launchT (+ internal exitHdg, plantSpd, hipT, slideT) are
//            created on first use. Writes x, z, vx, vz, spd, hdg, mode, sprinting, sprintHeld,
//            quick, and facing while in Lockstance.
// inp:       { mx, mz, sprint, lt }  (stick in world space, |m| ≤ 1; sprint = RT, lt = LT held)
// ctx:       { phase, pace (0–100), target: {x,z}|null (Lockstance target, see stanceTarget),
//              guardX (x of the rim the target attacks, for Stance Assist), assist (0–100) }
// Returns a LOCO_EV bitmask (plant entered, burst spent on a sprint launch, stance on/off, hip turn).
export function stepMovement(p, inp, ctx, dt) {
  let legacy = false;
  if (typeof ctx === 'number') { dt = ctx; ctx = null; legacy = true; }
  if (!ctx) ctx = NO_CTX;
  if (!(dt > 0)) dt = DT;
  if (!p._loco) initLoco(p);
  if (p.gas == null) initGas(p);
  resync(p);
  let ev = 0;
  let mx = inp.mx || 0, mz = inp.mz || 0;
  let mag = Math.hypot(mx, mz);
  if (mag > 1) { mx /= mag; mz /= mag; mag = 1; }
  const prof = speedProfile(p, ctx);
  const sprintHeld = !!inp.sprint;
  const gasOK = (p.gas ?? 1) >= GS.SPRINT_MIN;
  p.sprintHeld = sprintHeld;
  p.sprinting = false;
  p.quick = false;
  const airborne = (p.y || 0) > 1e-6 || (p.vy || 0) > 1e-6;

  if (airborne) {
    // no air control: horizontal velocity is kept (GP §5.1)
    if (p.mode !== 'air') { p.mode = 'air'; p.plantT = 0; p.hipT = 0; p.slideT = 0; }
  } else if (p.locked) {
    if (p.mode === 'stance') ev |= LOCO_EV.stanceOff;
    p.mode = 'run'; p.plantT = 0; p.hipT = 0; p.slideT = 0;
    approachVec(p, 0, 0, L.LOCKED_STOP * dt);
    syncFromVel(p);
  } else {
    if (p.mode === 'air') p.mode = 'run';
    const tgt = ctx.target;
    const inStanceRange = !!tgt && !p.hasBall && inp.lt && (tgt.x - p.x) ** 2 + (tgt.z - p.z) ** 2 <= ST.RANGE * ST.RANGE;
    if (inStanceRange) {
      if (p.mode !== 'stance') { p.mode = 'stance'; p.slideT = 0; p.plantT = 0; p.hipT = 0; p.latSign = 0; ev |= LOCO_EV.stanceOn; }
    } else if (p.mode === 'stance') {
      ev |= LOCO_EV.stanceOff;
      if (sprintHeld && !inp.lt) { p.mode = 'hipturn'; p.hipT = ST.HIPTURN_T; ev |= LOCO_EV.hipturn; } else p.mode = 'run';
      syncFromVel(p);
    }
    if (p.hasBall && p.dribble === 'dead' && p.mode !== 'stance') {
      // dead dribble (GP §7.1): pivot foot only — no translation, the stick turns the body
      if (p.mode === 'plant' || p.mode === 'hipturn') p.mode = 'run';
      p.plantT = 0; p.hipT = 0; p.launchT = 0;
      approachVec(p, 0, 0, L.HARD_STOP * dt);
      syncFromVel(p);
      if (mag >= L.DEADZONE) {
        const want = Math.atan2(mx, mz), step = DEAD_PIVOT * dt;
        p.facing = wrap(p.facing + clamp(wrap(want - p.facing), -step, step));
      }
    } else if (p.mode === 'stance') stepStance(p, mx, mz, mag, sprintHeld && gasOK, prof, ctx, dt);
    else if (p.mode === 'hipturn') stepHipturn(p, mx, mz, mag, dt);
    else ev |= stepRun(p, mx, mz, mag, sprintHeld && gasOK, prof, dt);
  }

  p.x += p.vx * dt;
  p.z += p.vz * dt;
  const bx = COURT.HALF_L + L.BOUNDS, bz = COURT.HALF_W + L.BOUNDS;
  let hit = false;
  if (p.x > bx) { p.x = bx; p.vx = 0; hit = true; } else if (p.x < -bx) { p.x = -bx; p.vx = 0; hit = true; }
  if (p.z > bz) { p.z = bz; p.vz = 0; hit = true; } else if (p.z < -bz) { p.z = -bz; p.vz = 0; hit = true; }
  if (hit) syncFromVel(p);
  p._lvx = p.vx; p._lvz = p.vz;
  if (p.boostT > 0) p.boostT = Math.max(0, p.boostT - dt);
  if (legacy) gasStep(p, dt, true);
  return ev;
}
const NO_CTX = Object.freeze({});
const DEAD_PIVOT = 540 * D2R; // rad/s facing turn on a dead dribble (GP §7.1); ESTIMATED

// Run mode (GP §5.1).
function stepRun(p, mx, mz, mag, sprintOK, prof, dt) {
  let ev = 0;
  const big = prof.yawBig;
  const want = mag < L.DEADZONE ? 0 : mag * (sprintOK ? prof.sprint : prof.jog);
  if (want > 0 && sprintOK) p.sprinting = true;
  // Burst: a sprint launch from (near) standstill costs one charge (GP §6.2)
  if (p.spd < BU.LAUNCH_SPD) {
    const launching = sprintOK && mag >= BU.LAUNCH_STICK && (!BU.LAUNCH_BALL_ONLY || p.hasBall);
    if (launching && !p.burstLaunch) {
      p.burstLaunch = true;
      ev |= LOCO_EV.launch;
      if (burstSpend(p, 1)) ev |= LOCO_EV.burst;
    } else if (!launching) p.burstLaunch = false;
  }
  if (p.mode === 'plant') {
    // the plant foot: decelerate hard along the old heading; velocity never flips during it
    p.spd = approach(p.spd, 0, L.HARD_STOP * dt);
    p.plantT -= dt;
    if (p.plantT <= 1e-9) {
      p.hdg = p.exitHdg;
      p.spd = L.PLANT_EXIT * p.plantSpd;
      p.mode = 'run'; p.plantT = 0; p.launchT = L.LAUNCH_T;
    }
    writeVel(p);
    return ev;
  }
  if (want > 0) {
    const desired = Math.atan2(mx, mz);
    const dh = wrap(desired - p.hdg);
    const adh = Math.abs(dh);
    if (adh > L.PLANT_ANGLE * D2R && p.spd > L.PLANT_MIN_JOG * prof.jog) {
      p.mode = 'plant'; p.plantT = L.PLANT_T; p.exitHdg = desired; p.plantSpd = p.spd;
      ev |= LOCO_EV.plant;
      p.spd = approach(p.spd, 0, L.HARD_STOP * dt);
      p.plantT -= dt;
      writeVel(p);
      return ev;
    }
    if (p.spd <= L.PIVOT_SPD) p.hdg = desired; // pivot foot: a standing body faces the stick at once
    else {
      const yawMax = yawRate(p.spd, big) * dt;
      p.hdg = wrap(p.hdg + clamp(dh, -yawMax, yawMax));
    }
    const rem = Math.abs(wrap(desired - p.hdg));
    if (rem > L.REV_BRAKE_DEG * D2R) {
      p.spd = approach(p.spd, 0, L.BRAKE * dt); // still turning hard: shed speed first
    } else {
      let accel = p.spd < BU.LAUNCH_SPD || p.launchT > 0 ? prof.launch : prof.sustain;
      if (want < p.spd) accel = L.BRAKE * 0.6;
      p.spd = approach(p.spd, want, accel * dt);
      if (adh > L.CARVE_DEG * D2R && p.spd > L.CARVE_MIN_SPD) {
        p.spd = Math.max(0, p.spd - L.TURN_BLEED * ((adh - L.CARVE_DEG * D2R) / (120 * D2R)) * dt);
      }
    }
  } else {
    p.spd = approach(p.spd, 0, L.BRAKE * dt);
  }
  if (p.launchT > 0) p.launchT = Math.max(0, p.launchT - dt);
  writeVel(p);
  return ev;
}

// Lockstance / Quickslide (GP §11.1): vector acceleration in the defender's facing frame.
function stepStance(p, mx, mz, mag, quick, prof, ctx, dt) {
  const tgt = ctx.target;
  const tf = Math.atan2(tgt.x - p.x, tgt.z - p.z);
  const turn = ST.TURN * D2R * dt;
  p.facing = wrap(p.facing + clamp(wrap(tf - p.facing), -turn, turn));
  p.quick = quick;
  const fx = Math.sin(p.facing), fz = Math.cos(p.facing);
  const lx = fz, lz = -fx; // lateral axis (defender's right)
  const q = quick ? ST.QUICK : 1;
  let tx = 0, tz = 0, dLat = 0;
  if (mag >= L.DEADZONE) {
    dLat = mx * lx + mz * lz;
    const dDep = mx * fx + mz * fz;
    const lat = dLat * prof.latTop * q;
    const dep = dDep * (dDep >= 0 ? prof.fwdTop : prof.backTop) * q;
    tx = lx * lat + fx * dep; tz = lz * lat + fz * dep;
  } else {
    // Stance Assist: drift to the cushion point on the target → rim line
    const assist = clamp((ctx.assist ?? ST.ASSIST_DEFAULT) / 100, 0, 1);
    if (assist > 0 && ctx.guardX != null) {
      const rx = ctx.guardX - tgt.x, rz = -tgt.z, rl = Math.hypot(rx, rz) || 1;
      const cx = tgt.x + (rx / rl) * ST.CUSHION, cz = tgt.z + (rz / rl) * ST.CUSHION;
      const ex = cx - p.x, ez = cz - p.z, el = Math.hypot(ex, ez);
      if (el > 0.05) {
        const s = Math.min(ST.ASSIST_SPD * assist, el * 4);
        tx = (ex / el) * s; tz = (ez / el) * s;
      }
    }
  }
  // Reversal plant: the desired lateral direction flips while sliding fast
  const vLat = p.vx * lx + p.vz * lz;
  const sgn = Math.abs(dLat) > 0.3 ? Math.sign(dLat) : 0;
  if (p.slideT > 0) {
    // the plant lasts round(plantT / dt) frames: a remainder under half a frame ends it
    p.slideT -= dt;
    if (p.slideT < dt * 0.5) p.slideT = 0;
    approachVec(p, 0, 0, ST.REV_DECAY * dt);
  } else if (sgn !== 0 && sgn === -(p.latSign || Math.sign(vLat)) && sgn === -Math.sign(vLat) && Math.abs(vLat) > ST.REV_V) {
    // once per flip of the desired lateral side (latSign = the last non-zero desired side; on stance
    // entry, the side the body is already sliding to)
    p.slideT = lerp(ST.REV_T[0], ST.REV_T[1], rating(p, 'lat') / 99) - dt;
    approachVec(p, 0, 0, ST.REV_DECAY * dt);
  } else {
    approachVec(p, tx, tz, prof.slideAccel * dt);
  }
  if (sgn !== 0) p.latSign = sgn;
  syncFromVel(p);
}

// Hip turn out of Lockstance (RT alone): no control for HIPTURN_T, then run with a launch.
function stepHipturn(p, mx, mz, mag, dt) {
  approachVec(p, 0, 0, L.HIP_DECAY * dt);
  p.hipT -= dt;
  if (p.hipT <= 1e-9) {
    p.hipT = 0;
    const sp = Math.hypot(p.vx, p.vz);
    if (mag >= L.DEADZONE) {
      p.hdg = Math.atan2(mx, mz);
      p.spd = Math.max(0, p.vx * Math.sin(p.hdg) + p.vz * Math.cos(p.hdg));
    } else {
      p.spd = sp;
      if (sp > 1e-6) p.hdg = Math.atan2(p.vx, p.vz);
    }
    p.mode = 'run'; p.launchT = L.LAUNCH_T;
    writeVel(p);
    return;
  }
  syncFromVel(p);
}

// Facing rules outside Lockstance (GP §5.1). ctx: { hasBall, hx (rim this body attacks),
// defending (bool), ball: {x,z} }. Lockstance facing is set inside stepMovement.
export function stepFacing(p, ctx = {}, dt = DT) {
  if (p.mode === 'stance') return p.facing;
  const sp = p.spd ?? Math.hypot(p.vx || 0, p.vz || 0);
  let target, rate;
  if (ctx.hasBall) {
    if (sp > 1.5) { p.facing = p.hdg; return p.facing; }
    target = ctx.hx != null ? Math.atan2(ctx.hx - p.x, -p.z) : p.hdg; rate = L.BALL_TURN;
  } else if (!ctx.defending) {
    if (sp > 0.4) { p.facing = p.hdg; return p.facing; }
    return p.facing;
  } else {
    // defense outside stance: v2 rule (watch the ball unless running), rate-limited
    if (ctx.ball && sp < 5.2) target = Math.atan2(ctx.ball.x - p.x, ctx.ball.z - p.z);
    else if (sp > 0.4) target = p.hdg;
    else return p.facing;
    rate = L.DEF_TURN;
  }
  const m = rate * D2R * dt;
  p.facing = wrap(p.facing + clamp(wrap(target - p.facing), -m, m));
  return p.facing;
}

// One locomotion frame for a body, in the exact order the server runs it (game.js locomote) and the
// client Predictor replays it for its own body:
//   stepMovement(p, mi, mctx, dt) → gasStep(p, dt, live) → gas ≤ tank → stepFacing(p, fctx, dt).
// mi = { mx, mz, sprint, lt }; mctx = stepMovement ctx; live = phase 'play' and the ball not dead;
// fctx = stepFacing ctx, or null to skip facing (frozen, post, Hold Ground, Plant, inbound).
// Also mirrors p.stance (= Lockstance mode). Returns stepMovement's LOCO_EV bitmask.
export function locoTick(p, mi, mctx, live, fctx, dt = DT) {
  const ev = stepMovement(p, mi, mctx, dt);
  p.stance = p.mode === 'stance';
  gasStep(p, dt, live);
  if (p.tank != null && p.gas > p.tank) p.gas = p.tank;
  p.stamina = p.gas;
  if (fctx) stepFacing(p, fctx, dt);
  return ev;
}

// Locomotion / energy flag bits for the snapshot row (FLAG, §5.6). OR this into the row flags.
export function locoFlags(p) {
  let f = 0;
  if (p.mode === 'stance') { f |= FLAG.stance; if (p.quick) f |= FLAG.quick; }
  if (p.mode === 'plant') f |= FLAG.plant;
  const gas = p.gas ?? p.stamina ?? 1;
  if (p.sprintHeld && gas >= GS.SPRINT_MIN) f |= FLAG.gas;
  if (gas < GS.TIRED) f |= FLAG.tired;
  return f;
}
export const LOCO_FLAGS = FLAG.stance | FLAG.quick | FLAG.plant | FLAG.gas | FLAG.tired;

// =================================================================================================
// Input timing (GP §3.4, §15.1)
// =================================================================================================

// Milliseconds from edge A (input seq, ms offset inside that frame) to edge B.
export const msBetween = (seqA, msA, seqB, msB) => (seqB - seqA) * FRAME_MS + ((msB | 0) - (msA | 0));

// Per-shot release jitter (CA-1): an integer in [−GP.SHOT.JITTER, +GP.SHOT.JITTER] ms, hashed from
// the game's seed32 (welcome.settings.seed32), the shooter id and the input seq of the press. The
// server and the Predictor call the same function, so local and server grades agree.
export function releaseJitter(gameSeed, shooterId, pressSeq) {
  const J = GP.SHOT.JITTER | 0;
  if (J <= 0) return 0;
  let h = (gameSeed >>> 0) ^ Math.imul((shooterId | 0) + 0x632be5ab, 0x9e3779b1);
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b) ^ Math.imul((pressSeq | 0) + 0x5bd1e995, 0xc2b2ae35);
  const r = mulberry32(h >>> 0)();
  return Math.min(J, Math.floor(r * (2 * J + 1)) - J);
}

// The ms offset of `bit`'s edge inside an input frame ({e:[[bit,ms],...]}), or -1 if none.
export function edgeMs(inp, bit) {
  const e = inp && inp.e;
  if (!e) return -1;
  for (let i = 0; i < e.length; i++) if (e[i][0] === bit) return clamp(e[i][1] | 0, 0, 16);
  return -1;
}
// The ms offset (from the previous frame's start) of a latched up-edge carried in `eu`, or -1.
export function upEdgeMs(inp, bit) {
  const e = inp && inp.eu;
  if (!e) return -1;
  for (let i = 0; i < e.length; i++) if (e[i][0] === bit) return clamp(e[i][1] | 0, 0, 16);
  return -1;
}

// =================================================================================================
// v2 helpers kept until their v3 replacements land (Wave 2: Clean Release / Finish)
// =================================================================================================

// Top-speed multiplier from the 0..99 speed rating (v2; the Truestep sim reads p.r.speed directly).
export const speedMulFor = (speedRating) => 0.7 + 0.004 * (speedRating == null ? 75 : speedRating);

// What a shoot press does for the ball handler (v2). Returns 'drive', 'eurostep', 'stepback',
// 'hook' or 'jumper'.
export function shotType(x, z, vx, vz, mx, mz, hoopX, post) {
  const dx = hoopX - x, dz = -z, d = Math.hypot(dx, dz) || 1e-6;
  const ux = dx / d, uz = dz / d;
  const sp = Math.hypot(vx, vz);
  const toward = sp > 0.1 ? (vx * ux + vz * uz) / sp : 0;
  const ml = Math.hypot(mx || 0, mz || 0);
  const lat = ml > 0.3 ? Math.abs((mx * uz - mz * ux) / ml) : 0;
  if (post && d < HOOK_RANGE) return 'hook';
  if (sp > 1.5 && toward > 0.3) {
    if (d < EURO_RANGE && d > 2.0 && lat > 0.6) return 'eurostep';
    if (d < DRIVE_RANGE) return 'drive';
  }
  if (sp > 1.2 && toward < -0.35 && d > 2.5) return 'stepback';
  return 'jumper';
}
export const hasMeter = (type) => type === 'jumper' || type === 'stepback' || type === 'hook';

// Release grade. v3 (Clean Release, GP §8.3): gradeRelease(deltaMs, widthMs) → {grade −3..3, label,
// pure, perfect, d, w, early}. v2 (frames held, perfectW a meter fraction < 1) is kept for old callers:
// the shapes are told apart by the second argument (a width in ms is ≥ 1; a v2 perfectW is < 1).
export function gradeRelease(a, b) {
  if (b >= 1) { const g = gradeDelta(a, b); g.perfect = g.pure; return g; }
  return gradeReleaseV2(a, b);
}
function gradeReleaseV2(frames, perfectW) {
  const m = frames / METER_FRAMES;
  const diff = Math.abs(m - METER_SWEET);
  if (diff <= perfectW) return { m, diff, perfect: true, label: 'Perfect' };
  let label;
  if (m < METER_SWEET) label = diff < 0.12 ? 'Slightly Early' : diff < 0.3 ? 'Early' : 'Very Early';
  else label = diff < 0.12 ? 'Slightly Late' : diff < 0.25 ? 'Late' : 'Very Late';
  return { m, diff, perfect: false, label };
}

// v2 constant kept so old importers still link.
export const LEGACY_MOVE = MOVE;
