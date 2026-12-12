// Jump shots and free throws (GP §8).
// Wave 2: Clean Release (GP §8.2–8.8, R8, R12, CA-1, CA-7, CA-11, CA-12) — ms release timing from the
// press with sub-frame edges, an ideal shifted by gas / distance / burst / per-shot jitter, a window
// scaled by rating, distance, kind, Pressure Score, gas, burst, tier and meter preference;
// green-or-miss from Varsity up (whites only for humans on Walk-On / JV); miss flight by timing;
// FLIGHT_LAG launch; pump fake with defender bite rolls; shot cancel into a Handle Stick move;
// Line Routine free throws with the idle auto-release.
// The v2 meter resolvers stay below, unchanged, for rooms whose bodies carry no v3 press record
// (tests/v3/resolve/parity.test.mjs keeps proving them against the frozen v2 copy).
import { RIM, GRAVITY, DT, TICK_HZ, FT_LINE_X, GP, SHOTS, PAD, PLAYER_GRAVITY, DEFAULT_TIER, TIERS, attackX, isThree } from '../../shared/constants.js';
import * as K from '../../shared/constants.js';
import * as MV from '../../shared/movement.js';
import * as bots from '../bots.js';
import {
  STAT as S, clamp, r2, bodies, byId, rand, act, stat, profile, isHuman, nearestDefender, hasGas, clearPress,
  setAction, spend,
} from './index.js';
import * as finish from './finish.js';
import * as moves from './moves.js';
import { dials } from './whistle.js';
import { rise } from './defense.js';

// v2 meter constants (deprecated in shared/constants.js; frozen here so the v2 path keeps its
// exact numbers until Clean Release replaces it).
const METER_FRAMES = K.METER_FRAMES ?? 48;
const METER_SWEET = K.METER_SWEET ?? 0.88;
const METER_PERFECT_W = K.METER_PERFECT_W ?? 0.05;
const FT_PERFECT_W = K.FT_PERFECT_W ?? 0.09;
const METER_MAX = K.METER_MAX ?? Math.ceil(METER_FRAMES * 1.3);
const JUMP_FRAME = K.JUMP_FRAME ?? 21;
const STEPBACK_FRAMES = K.STEPBACK_FRAMES ?? 21;
const DRIVE_RANGE = K.DRIVE_RANGE ?? 3.4;
const EURO_RANGE = K.EURO_RANGE ?? 4.6;
const HOOK_RANGE = K.HOOK_RANGE ?? 4.5;

const tierOf = (g, side) => (g.tierOf ? g.tierOf(side) : profile(g, side).tier);
// Sideline Mind hook by name (package D's bots.js), null while D hasn't shipped it (§6 rule 3).
const hook = (name) => (typeof bots[name] === 'function' ? bots[name] : null);

// v2 shot type for a shoot press (shared/movement.js shotType, frozen copy).
// Returns 'drive' (layup/dunk), 'eurostep', 'stepback', 'hook' or 'jumper'.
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

// v2 meter grade (shared/movement.js gradeRelease(frames, perfectW), frozen copy).
export function gradeFrames(frames, perfectW) {
  const m = frames / METER_FRAMES;
  const diff = Math.abs(m - METER_SWEET);
  if (diff <= perfectW) return { m, diff, perfect: true, label: 'Perfect' };
  let label;
  if (m < METER_SWEET) label = diff < 0.12 ? 'Slightly Early' : diff < 0.3 ? 'Early' : 'Very Early';
  else label = diff < 0.12 ? 'Slightly Late' : diff < 0.25 ? 'Late' : 'Very Late';
  return { m, diff, perfect: false, label };
}

// ------------------------------------------------------------------ jumper
// Shoot press by the ball handler: picks the shot type and either hands off to a finish (layup,
// dunk, eurostep) or starts the jumper meter.
function startV2(g, p, inp, sprint) {
  const hx = attackX(p.side);
  const type = shotType(p.x, p.z, p.vx, p.vz, inp.mx, inp.mz, hx, p.post);
  p.post = false;
  const fresh = hasGas(g) ? p.gas > GP.GAS.SPRINT_MIN : p.stamina > 0.05;
  if (type === 'drive') return finish.start(g, p, sprint && p.r.dunk >= 50 && fresh ? 'dunk' : 'layup');
  if (type === 'eurostep') return finish.start(g, p, 'eurostep', inp);
  p.state = 'shoot';
  p.shootHold = 1;
  p.facing = Math.atan2(hx - p.x, -p.z);
  p.jumper = { type, hopT: type === 'stepback' ? 0 : 1, jumped: false, queued: false };
  if (type === 'stepback') {
    const dx = p.x - hx, dz = p.z, dl = Math.hypot(dx, dz) || 1;
    p.jumper.dx = dx / dl; p.jumper.dz = dz / dl;
    act(g, p, 'stepback');
    g.event({ k: 'move', id: p.id, kind: 'stepback' });
  } else act(g, p, 'jumpshot', 0, true);
  g.event({ k: 'gather', id: p.id });
  const og = hook('onShotStart') || hook('onGather');   // AI hook: shooter gathered
  if (og) og(g, p);
}

// Per-tick jumper update ('shoot' state): the step-back hop, take-off at JUMP_FRAME, clip phase.
function tickV2(g, p) {
  const j = p.jumper;
  if (!j) { p.state = 'free'; return; }
  if (j.type === 'stepback' && j.hopT < 0.35) {
    j.hopT += DT;
    const u = Math.min(1, j.hopT / 0.35);
    const v = 6.0 * (1 - u);
    p.vx = j.dx * v; p.vz = j.dz * v;
    p.x += p.vx * DT; p.z += p.vz * DT;
    if (u >= 1) {
      p.vx = p.vz = 0;
      act(g, p, 'jumpshot', 0.3, true);
      if (j.queued) { j.queued = false; releaseV2(g, p); return; }
    }
    return;
  }
  if (!j.jumped && p.shootHold >= JUMP_FRAME) {
    j.jumped = true;
    p.vy = (j.type === 'hook' ? 2.3 : 2.6) * (0.9 + 0.2 * p.vert);
  }
  const f = p.shootHold;
  p.actU = j.type === 'stepback'
    ? Math.min(0.5, 0.3 + Math.max(0, f - STEPBACK_FRAMES) / 12 * 0.2)
    : Math.min(0.5, (f / 33) * 0.5);
}

// Contest multiplier (1 = open) on a jumper from (x, z) by the defence of `side`'s opponents.
export function contestAt(g, side, height, x, z, hx) {
  let c = 1;
  const tx = hx - x, tz = -z, tl = Math.hypot(tx, tz) || 1;
  for (const o of bodies(g)) {
    if (o.side === side || o.state === 'stumble') continue;
    const dx = o.x - x, dz = o.z - z, d = Math.hypot(dx, dz);
    if (d > 3.4) continue;
    const front = d > 1e-3 ? (dx * tx + dz * tz) / (d * tl) : 1;
    let eff = d - (front < 0 ? 0.9 : front < 0.4 ? 0.4 : 0);
    eff -= (o.height - height) * 0.8;
    if (o.y > 0.12) eff -= 0.35;
    const k = clamp((2.5 - eff) / 2.1, 0, 1);
    const red = 0.2 * Math.pow(k, 1.2) * (0.75 + 0.5 * o.r.def / 100);
    c = Math.min(c, 1 - red);
  }
  return c;
}

// Open-look make odds from distance, rating and stamina.
export function jumperBase(p, d, three, type) {
  const r = p.r;
  const rating = type === 'hook' ? r.close : three ? r.three : d < 3 ? r.close : r.mid;
  let base;
  if (type === 'hook') base = 0.6 - Math.max(0, d - 1.5) * 0.06;
  else if (d < 1.0) base = 0.66;
  else if (d < 3) base = 0.66 - (d - 1) * 0.075;
  else if (!three) base = 0.51 - (d - 3) * 0.018;
  else base = Math.max(0.02, 0.49 - Math.max(0, d - 7.2) * 0.08);
  if (type === 'stepback') base *= 0.95;
  return base * (0.55 + 0.6 * rating / 100) * (0.88 + 0.12 * p.stamina);
}

// Bot shot model (ratings + Mindset profile); bots also use it to value shots.
export function botShotProb(g, p, d, three, c, type = 'jumper', grade = null) {
  const open = jumperBase(p, d, three, type);
  if (isHuman(g, p)) return clamp(open * c, 0.01, 0.97);
  let prob = open * c * profile(g, p.side).shotMul;
  if (grade) prob *= (grade.perfect ? 1.1 : 1) * clamp(1 - Math.max(0, grade.diff - 0.12) * 1.5, 0.6, 1);
  return clamp(prob, 0.01, 0.97);
}

export function jumperProb(g, p, d, three, type, grade, c) {
  if (!isHuman(g, p)) return botShotProb(g, p, d, three, c, type, grade);
  const open = jumperBase(p, d, three, type);
  let prob;
  if (grade.perfect) prob = Math.min(0.97, open * 1.9) * (1 - (1 - c) * 0.45);
  else prob = open * c * clamp(1 - (grade.diff - METER_PERFECT_W) * 2.6, 0.12, 1);
  return clamp(prob, 0.01, 0.97);
}

// Shoot released (or auto-released at METER_MAX): grade, contest, closeout foul, make roll, launch.
function releaseV2(g, p) {
  const j = p.jumper;
  if (!j || p.state !== 'shoot') return;
  if (j.type === 'stepback' && j.hopT < 0.35) { j.queued = true; return; }
  const hx = attackX(p.side);
  const d = Math.hypot(hx - p.x, p.z);
  const grade = gradeFrames(p.shootHold, METER_PERFECT_W);
  const three = isThree(p.x, p.z, hx);
  const c = contestAt(g, p.side, p.height, p.x, p.z, hx);
  const prob = jumperProb(g, p, d, three, j.type, grade, c);
  // shooting foul from a closeout
  let foul = null;
  const o = nearestDefender(g, p);
  const od = Math.hypot(o.x - p.x, o.z - p.z);
  const W = dials(tierOf(g, o.side), g.settings).jumper;
  if (od < W.range && o.state !== 'stumble') {
    const lunging = o.y > W.lungeY || Math.hypot(o.vx, o.vz) > W.lungeSpeed;
    const pf = (three ? W.p3 : W.p2) + (lunging ? W.lunge : 0);
    if (g.rng() < pf) foul = o;
  }
  const make = g.rng() < (foul ? prob * W.makeMul : prob);
  p.state = 'recover';
  p.jumper = null;
  act(g, p, 'jumpshot', 0.55);
  launch(g, p, make, d, j.type === 'hook' ? 'hook' : 'jumper', three, foul, null);
  g.event({ k: 'release', id: p.id, label: grade.label, m: r2(grade.m), perfect: grade.perfect, prob: r2(prob), three, ft: false });
  p.shootHold = 0;
  clearPress(p);
}

// ------------------------------------------------------------------ ball flight
// Ballistic launch from (sx, sy, sz) landing on (tx, ty, tz) after T seconds.
export function launchBall(g, sx, sy, sz, tx, ty, tz, T) {
  const b = g.ball;
  Object.assign(b, { x: sx, y: sy, z: sz, vx: (tx - sx) / T, vz: (tz - sz) / T, vy: (ty - sy + 0.5 * GRAVITY * T * T) / T });
}

// Put a resolved attempt in the air: a make is aimed through the rim (sometimes off-centre so it
// catches iron and rolls in), a miss at front/back iron. Opens g.shot and books FGA/3PA/FTA.
export function launch(g, p, make, d, kind, three, foul, ftInfo, aim) {
  const b = g.ball;
  const hx = attackX(p.side);
  const fx = Math.sin(p.facing), fz = Math.cos(p.facing);
  const sx = p.x + fx * 0.22, sz = p.z + fz * 0.22, sy = p.y + p.height * 1.2 + 0.05;
  let tx = hx, tz = 0;
  if (aim) { tx = aim.tx; tz = aim.tz; } // v3: Clean Release aims by timing (aimFor)
  else if (!make) {
    // front or back iron; a miss that still finds the cylinder is spat out by boards.rimOut
    const phi = Math.atan2(p.z, p.x - hx) + (g.rng() < 0.55 ? 0 : Math.PI) + rand(g, -0.7, 0.7);
    const rr = rand(g, 0.26, 0.36);
    tx += Math.cos(phi) * rr; tz += Math.sin(phi) * rr;
  } else if (g.rng() < (kind === 'layup' ? 0.45 : kind === 'ft' ? 0.3 : 0.38)) {
    // not every make is a swish: aim off-centre so it catches iron, then rolls in (boards.rollIn)
    const phi = rand(g, -Math.PI, Math.PI), rr = rand(g, 0.08, 0.12);
    tx += Math.cos(phi) * rr; tz += Math.sin(phi) * rr;
  }
  const T = kind === 'ft' ? 0.95 : kind === 'layup' ? 0.42 : Math.max(0.55, 0.7 + d * 0.065);
  launchBall(g, sx, sy, sz, tx, RIM.Y, tz, T);
  Object.assign(b, { state: 'shot', owner: 0, pass: null, flightT: 0, rimTouched: false, boardTouched: false, lastSide: p.side, lastId: p.id, noPickId: p.id, noPickT: 0.35 });
  b.blockChecked = new Set();
  g.shot = { shooter: p.id, side: p.side, three, kind, foul: foul ? foul.id : 0, ft: ftInfo, resolved: false, make, ast: ftInfo ? 0 : assistFor(g, p) };
  g.reboundable = false;
  if (ftInfo) stat(g, p, S.FTA);
  else { stat(g, p, S.FGA); if (three) stat(g, p, S.TPA); }
}

// The passer credited if `p` scores: the last completed pass to p within 5 s.
export function assistFor(g, p) {
  const a = g.assist;
  if (a && a.to === p.id && a.side === p.side && g.tickN - a.tick < TICK_HZ * 5) return a.from;
  return 0;
}

// ------------------------------------------------------------------ free throws
// Bot FT release frame: D's releaseFrame (sweet frame plus the profile's timing noise); without the
// hook, the sweet frame itself (game.js's fallback).
function botReleaseFrame(g, p) {
  const rf = hook('releaseFrame');
  return rf ? rf(profile(g, p.side), g.rng) : Math.round(METER_SWEET * METER_FRAMES);
}

// Set up the current free throw (g.ft) for its shooter: ball in hand at the line, routine clip.
function ftStartV2(g) {
  const ft = g.ft;
  const p = byId(g, ft.shooter);
  const b = g.ball;
  const hx = attackX(p.side);
  b.state = 'held'; b.owner = p.id; b.pass = null; b.lastSide = p.side; b.lastId = p.id; b.vx = b.vy = b.vz = 0;
  g.resetBody(p, Math.sign(hx) * (FT_LINE_X - 0.25), 0, Math.atan2(hx - Math.sign(hx) * (FT_LINE_X - 0.25), 0));
  p.state = 'ft';
  ft.t = 0; ft.state = 'wait';
  p.ai.ftWait = rand(g, 0.9, 1.5);
  p.ai.releaseAt = botReleaseFrame(g, p);
  act(g, p, 'freethrow', 0, true);
  g.event({ k: 'ftstart', id: p.id, n: ft.n, of: ft.of });
}

// Shooter input during the FT wait: press starts the meter, release (or METER_MAX) shoots.
function ftInputV2(g, p, held, edge) {
  if (p.shootHold === 0) { if (edge) p.shootHold = 1; return; }
  if (held) { p.shootHold++; if (p.shootHold >= METER_MAX) ftReleaseV2(g, p); }
  else ftReleaseV2(g, p);
}

function ftReleaseV2(g, p) {
  const ft = g.ft;
  if (!ft || ft.state !== 'wait' || ft.shooter !== p.id) return;
  const gr = gradeFrames(p.shootHold, FT_PERFECT_W);
  const base = 0.48 + 0.42 * (0.65 * p.r.mid + 0.35 * p.r.three) / 100;
  let prob;
  if (isHuman(g, p)) prob = gr.perfect ? 0.97 : clamp(base * 1.08 - (gr.diff - FT_PERFECT_W) * 2.2, 0.08, 0.95);
  else prob = clamp(base * profile(g, p.side).ftMul * (gr.perfect ? 1.06 : 1) * clamp(1 - Math.max(0, gr.diff - 0.12) * 1.2, 0.6, 1), 0.3, 0.95);
  const make = g.rng() < prob;
  const last = ft.n >= ft.of;
  const hx = attackX(p.side);
  p.facing = Math.atan2(hx - p.x, -p.z);
  launch(g, p, make, Math.hypot(hx - p.x, p.z), 'ft', false, null, { n: ft.n, of: ft.of, last });
  g.event({ k: 'release', id: p.id, label: gr.label, m: r2(gr.m), perfect: gr.perfect, prob: r2(prob), three: false, ft: true });
  p.shootHold = 0;
  clearPress(p);
  p.state = 'recover';
  act(g, p, 'freethrow', 0.625);
  ft.state = 'flight';
  if (last) {
    g.phase = 'play';
    g.ft = null;
    g.clockRun = false;
  }
}


// =================================================================================================
// Clean Release (v3, GP §8). Everything below runs for bodies with B's v3 press record; the
// entry points at the bottom dispatch between it and the v2 meter above.
// =================================================================================================

const FRAME_MS = 1000 / TICK_HZ;
const SH = GP.SHOT, PR = GP.PRESSURE, FTC = GP.FT, TIER = GP.TIER;
const GRADE_NAMES = ['Pure', 'Slightly Early', 'Slightly Late', 'Early', 'Late', 'Way Early', 'Way Late'];
const lerp = (a, b, t) => a + (b - a) * t;
const pwl = (tab, x) => {
  if (x <= tab[0][0]) return tab[0][1];
  for (let i = 1; i < tab.length; i++) if (x <= tab[i][0]) return lerp(tab[i - 1][1], tab[i][1], (x - tab[i - 1][0]) / (tab[i][0] - tab[i - 1][0]));
  return tab[tab.length - 1][1];
};
// piecewise linear that keeps the end slopes outside the table (ratingMul is "linear", then clamped)
const pwlx = (tab, x) => {
  const n = tab.length;
  if (x < tab[0][0]) return tab[0][1] + (x - tab[0][0]) * (tab[1][1] - tab[0][1]) / (tab[1][0] - tab[0][0]);
  if (x > tab[n - 1][0]) return tab[n - 1][1] + (x - tab[n - 1][0]) * (tab[n - 1][1] - tab[n - 2][1]) / (tab[n - 1][0] - tab[n - 2][0]);
  return pwl(tab, x);
};

// Pump-fake bite (GP §8.6 "pump-fake bite rules"; values ESTIMATED, 2K behaviour: CPU defenders in
// front of a shooter jump at a fake by IQ and distance, and stop biting on repeated fakes).
export const BITE = Object.freeze({
  range: 2.6, cos: 0.3, base: 0.30, near: 0.30, def: 0.004, defRef: 60, tier: 0.03, threat: 0.15,
  repeatS: 4, repeatMul: 0.5, min: 0.03, max: 0.70, react: [0.24, 0.13],
});

// ------------------------------------------------------------------ pure window maths (GP §8.3–8.4)
// Shared-module adoption: once package A exports the same maths from shared/movement.js the server
// switches to it (so the Predictor and the server grade with one implementation, CA-1) — but only
// if A's function reproduces these values on the probe set; otherwise this copy stays in charge.
const adopted = {};
function adopt(name, mine, probes) {
  const f = MV[name];
  if (typeof f !== 'function') return mine;
  try {
    for (const args of probes) {
      const a = f(...args), b = mine(...args);
      if (!(Math.abs(a - b) <= 1e-9)) return mine;
    }
  } catch { return mine; }
  adopted[name] = true;
  return f;
}

export function ratingMulOf(r) { return clamp(pwlx(SH.RATING_MUL, r), SH.RATING_CLAMP[0], SH.RATING_CLAMP[1]); }
export function pressureMulOf(P) { return Math.exp(-PR.MUL[0] * Math.pow(Math.max(0, P), PR.MUL[1])); }
export function ftMulOf(ft) { return pwl(FTC.FT_MUL, ft); }
const ratingMul = adopt('ratingMul', ratingMulOf, [[50], [60], [72], [80], [92], [99], [105]]);
const pressureMul = adopt('pressureMul', pressureMulOf, [[0], [0.075], [0.3], [0.9]]);
const ftMul = adopt('ftMul', ftMulOf, [[40], [50], [60], [75], [88], [99]]);
export { ratingMul, pressureMul, ftMul };

// Pressure tier index 0..4 and name (Clean, Brushed, Bothered, Crowded, Buried).
export function pressureTier(P) { let i = 0; while (i < PR.TIERS.length && P >= PR.TIERS[i]) i++; return i; }
export const pressureTierName = (P) => PR.TIER_NAMES[pressureTier(P)];

export function distMul(d, three) {
  const D = SH.DIST_MUL;
  if (three) return d > D.deepFrom ? Math.max(D.deepFloor, D.three - D.deepK * (d - D.deepFrom)) : D.three;
  if (d < D.close[0]) return D.close[1];
  if (d < D.short[0]) return D.short[1];
  return D.mid;
}
export const distShiftMs = (d) => clamp((d - SH.DIST_SHIFT[0]) * SH.DIST_SHIFT[1], SH.DIST_SHIFT[2], SH.DIST_SHIFT[3]);
const gasRow = (gas) => (typeof MV.gasEffects === 'function' ? MV.gasEffects(gas ?? 1) : GP.GAS.EFFECTS.find((e) => (gas ?? 1) >= e[0]) || GP.GAS.EFFECTS[3]);
export const gasShiftMs = (gas) => gasRow(gas)[3];
export const gasWindow = (gas) => gasRow(gas)[4];

// Ideal release (ms from the press). c = {kind, d, gas, burst, catchShift, pace, jitter} is the shared
// core (shared/release.js shotIdealMs once adopted); the server adds waitMs (the press came before
// the body could rise: the rest of a stepback hop) and repress (second press of a pump fake, −60).
export function idealCoreOf(c) {
  const S0 = SHOTS[c.kind] || SHOTS.set;
  const pm = typeof MV.paceMul === 'function' ? MV.paceMul(c.pace) : 1;
  return Math.round((S0.ideal / pm + gasShiftMs(c.gas) + distShiftMs(c.d) + (c.catchShift || 0)
    + ((c.burst ?? 3) <= 0 ? GP.BURST.EMPTY_SHIFT : 0) + (c.jitter || 0)) * 1000) / 1000;
}
// Window width (ms). c = {kind, rating, d, three, P, gas, burst, human, tier, meterOff}
export function widthMsOf(c) {
  const S0 = SHOTS[c.kind] || SHOTS.set;
  let w = SH.WIDTH * ratingMul(c.rating) * distMul(c.d, c.three) * S0.wMul * pressureMul(c.P || 0)
    * gasWindow(c.gas) * ((c.burst ?? 3) <= 0 ? GP.BURST.EMPTY_WINDOW : 1)
    * SH.HEAT_MUL * SH.ZONE_MUL * SH.TRAIT_MUL;
  if (c.human) w *= TIER.winHuman[clamp(c.tier ?? DEFAULT_TIER, 0, 5)] * (c.meterOff ? SH.METER_OFF : 1);
  return Math.max(SH.MIN_W, w);
}
// Line Routine (GP §8.7): c = {ft, human, tier, meterOff, clutch, jitter}
export function ftIdealMsOf(c = {}) { return FTC.IDEAL + (c.jitter || 0); }
function ftWidthMine(c) {
  let w = FTC.WIDTH * ftMul(c.ft ?? 75) * (c.clutch ? FTC.CLUTCH.mul : 1);
  if (c.human) w *= TIER.winHuman[clamp(c.tier ?? DEFAULT_TIER, 0, 5)] * (c.meterOff ? SH.METER_OFF : 1);
  return Math.max(SH.MIN_W, w);
}
export const ftWidthMsOf = adopt('ftWidthMs', ftWidthMine, [[{ ft: 75 }], [{ ft: 60, human: true, tier: 0, meterOff: true }], [{ ft: 92, human: false, tier: 5, clutch: true }], [{ ft: 40, human: true, tier: 5, meterOff: false, clutch: true }]]);
const IDEAL_PROBE = [[{ kind: 'set', d: 7.24, gas: 1, burst: 3, pace: 50, jitter: 1 }], [{ kind: 'fade', d: 4, gas: 0.15, burst: 0, pace: 50, jitter: -2 }],
  [{ kind: 'quick', d: 2.2, gas: 0.5, burst: 3, pace: 80, jitter: 0, catchShift: 20 }], [{ kind: 'stepjump', d: 9.1, gas: 0.3, burst: 1, pace: 20, jitter: 2 }]];
const WIDTH_PROBE = [[{ kind: 'set', rating: 80, d: 7.24, three: true, P: 0, gas: 1, burst: 3, human: true, tier: 2, meterOff: true }],
  [{ kind: 'set', rating: 92, d: 7.24, three: true, P: 0.075, gas: 1, burst: 3, human: true, tier: 5, meterOff: false }],
  [{ kind: 'fade', rating: 55, d: 9.4, three: true, P: 0.9, gas: 0.15, burst: 3, human: true, tier: 0, meterOff: false }],
  [{ kind: 'hook', rating: 75, d: 2.0, three: false, P: 0.2, gas: 1, burst: 3, human: false, tier: 2, meterOff: false }],
  [{ kind: 'pullup', rating: 66, d: 2.5, three: false, P: 0.3, gas: 0.3, burst: 0, human: false, tier: 5, meterOff: false }]];
const idealCore = adopt('shotIdealMs', idealCoreOf, IDEAL_PROBE);
export const widthMs = adopt('shotWidthMs', widthMsOf, WIDTH_PROBE);
export const idealMs = (c) => idealCore(c) + (c.waitMs || 0) + (c.repress ? SH.FAKE_REPRESS : 0);
export const idealMsOf = (c) => idealCoreOf(c) + (c.waitMs || 0) + (c.repress ? SH.FAKE_REPRESS : 0);

// Release grade (R12 bands; ESTIMATED): Pure ≤ w/2, Slightly ≤ w/2+12, Early/Late ≤ w/2+40, else Way.
export function gradeMs(delta, w) {
  const a = Math.abs(delta), h = w / 2;
  if (a <= h) return { pure: true, label: 'Pure', i: 0 };
  const late = delta > 0 ? 1 : 0;
  const i = a <= h + SH.GRADE_SLIGHT ? 1 + late : a <= h + SH.GRADE_NEAR ? 3 + late : 5 + late;
  return { pure: false, label: GRADE_NAMES[i], i };
}

// Non-pure make chance on whites tiers (GP §8.3; humans only — bots are green-or-miss on every
// tier, their difficulty is the σ of R2). base = the v2 open-look odds (jumperBase).
export function whiteChance(base, P, delta, w, white) {
  if (!(white > 0)) return 0;
  return clamp(base * (1 - SH.WHITE.pressure * P) * clamp(1 - (Math.abs(delta) - w / 2) / SH.WHITE.falloffMs, 0, 1) * white, 0, 1);
}

// One release, resolved: grade, make, swish. c = {delta, w, P, human, tier, base, rng}. Draws the
// RNG only when a white is possible. The T5/T6/C-4 calibration tests call this directly.
export function resolveClean(c) {
  const gr = gradeMs(c.delta, c.w);
  let make = gr.pure;
  if (!make && c.human) {
    const wc = whiteChance(c.base ?? 0.45, c.P || 0, c.delta, c.w, TIER.white[clamp(c.tier ?? DEFAULT_TIER, 0, 5)]);
    if (wc > 0) make = c.rng() < wc;
  }
  const swish = gr.pure && Math.abs(c.delta) <= SH.MISS.swishFrac * c.w / 2 && (c.P || 0) < SH.MISS.swishP;
  return { ...gr, make, swish, white: make && !gr.pure };
}

// Normal CDF (Abramowitz–Stegun 7.1.26) for expectedMake.
function phi(x) {
  const t = 1 / (1 + 0.3275911 * Math.abs(x) / Math.SQRT2);
  const y = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-x * x / 2);
  return 0.5 * (1 + (x >= 0 ? y : -y));
}

// ------------------------------------------------------------------ Pressure Score (GP §8.4)
// Pure: shooter s, candidate defenders, ctx = {hx, nowTick, tMs (ms since the press), isUser(d)}.
// Returns {P, closing}. Rise timing reads d.riseAt = {tick, air} (defense.rise stamps it).
export function pressureScoreOf(s, defenders, ctx) {
  const hx = ctx.hx;
  const rx = hx - s.x, rz = -s.z, rl = Math.hypot(rx, rz) || 1;
  let prod = 1, closing = 0;
  for (const d of defenders) {
    if (d.side === s.side || d.state === 'stumble' || d.state === 'freeze') continue;
    const dx = d.x - s.x, dz = d.z - s.z, dist = Math.hypot(dx, dz);
    if (dist > PR.RANGE) continue;
    const cosA = dist > 1e-3 ? (dx * rx + dz * rz) / (dist * rl) : 1;
    const fDist = Math.pow(clamp((PR.DIST[0] - dist) / PR.DIST[1], 0, 1), PR.DIST[2]);
    if (fDist <= 0) continue;
    const fAngle = lerp(PR.ANGLE[0], PR.ANGLE[1], clamp((cosA + PR.ANGLE[2]) / 1.0, 0, 1));
    // closing speed of d toward the shooter
    const cl = dist > 1e-3 ? Math.max(0, -((d.vx || 0) * dx + (d.vz || 0) * dz) / dist) : 0;
    if (cl > closing) closing = cl;
    const fHand = handFactor(d, s, dist, cosA, ctx);
    const fHeight = 1 + PR.HEIGHT[0] * clamp(((d.height || 2) - (s.height || 2)) * 100 / 2.54 + ((d.y || 0) - (s.y || 0)) * PR.HEIGHT[2], -PR.HEIGHT[1], PR.HEIGHT[1]);
    const def = d.r ? d.r.def ?? 75 : 75;
    const fRating = PR.RATING[0] + PR.RATING[1] * def / 99;
    let Pd = PR.BASE * fDist * fAngle * fHand * fHeight * fRating * (ctx.isUser && ctx.isUser(d) ? PR.USER : 1);
    if (fHand === PR.HAND.down && cl < PR.GHOST[1]) Pd = Math.min(Pd, PR.GHOST[2]);
    prod *= 1 - clamp(Pd, 0, 1);
  }
  return { P: 1 - prod, closing };
}
// Defender hand state → factor (GP §8.4 fHand).
function handFactor(d, s, dist, cosA, ctx) {
  const H = PR.HAND;
  const ra = d.riseAt;
  if (ra && Number.isFinite(ra.tick)) {
    const sinceMs = (ctx.nowTick - ra.tick) * FRAME_MS, airMs = (ra.air || 0) * 1000;
    if (sinceMs >= -H.riseMs && sinceMs <= airMs + H.riseMs) return H.rise;           // airborne at the sample ±120 ms
    if (sinceMs > airMs + H.landedMs && sinceMs < airMs + 600) return H.riseLanded;  // jumped early and came down
  } else if ((d.y || 0) > 0.05) return H.rise;
  if ((d.hands || 0) >= 2) return H.high;
  const A = PR.AUTO_UP;
  if (dist <= A.range && cosA > A.cos) {
    const toS = Math.atan2(s.x - d.x, s.z - d.z);
    const fe = Math.abs(Math.atan2(Math.sin(toS - (d.facing || 0)), Math.cos(toS - (d.facing || 0)))) * 180 / Math.PI;
    const def = d.r ? d.r.def ?? 75 : 75;
    if (fe < A.facingDeg && (ctx.tMs ?? 1e9) >= lerp(A.reactMs[0], A.reactMs[1], def / 99)) return H.autoUp;
  }
  return H.down;
}
// A's shared pressureScore(shooter, defenders, ctx) is adopted when it returns the same {P} on probe
// scenes (an open look, a hands-high closeout, a rising contest from the side).
const PROBE_S = { id: 1, side: 0, x: 6, z: 1, y: 0, vx: 0, vz: 0, height: 1.95 };
const PROBE_D = [
  [{ id: 6, side: 1, x: 9.5, z: 4, y: 0, vx: 0, vz: 0, height: 2.0, facing: 0, hands: 0, r: { def: 70 } }],
  [{ id: 6, side: 1, x: 7.1, z: 1.2, y: 0, vx: -2, vz: 0, height: 2.05, facing: -Math.PI / 2, hands: 2, r: { def: 85 } }],
  [{ id: 7, side: 1, x: 6.4, z: 2.0, y: 0.3, vx: 0, vz: -1, height: 2.1, facing: Math.PI, hands: 0, r: { def: 60 }, riseAt: { tick: 995, air: 0.6 } },
    { id: 8, side: 1, x: 7.0, z: 0.2, y: 0, vx: -0.2, vz: 0, height: 1.9, facing: -Math.PI / 2, hands: 0, r: { def: 90 } }],
];
function adoptPressure() {
  const f = MV.pressureScore;
  if (typeof f !== 'function') return pressureScoreOf;
  try {
    for (const ds of PROBE_D) {
      const ctx = { hx: RIM.X, nowTick: 1000, tMs: 400, isUser: () => false };
      const a = f(PROBE_S, ds, ctx), b = pressureScoreOf(PROBE_S, ds, ctx);
      const aP = typeof a === 'number' ? a : a && a.P;
      if (!(Math.abs(aP - b.P) <= 1e-9)) return pressureScoreOf;
    }
  } catch { return pressureScoreOf; }
  adopted.pressureScore = true;
  return (s, ds, ctx) => { const a = f(s, ds, ctx); return typeof a === 'number' ? { P: a, closing: pressureScoreOf(s, ds, ctx).closing } : a; };
}
export const pressureScore = adoptPressure();

// Release-weighted Pressure (GP §8.4): P = (1 − w_r)·P(gather) + w_r·P(release).
export function weightedP(P0, P1, closing) {
  // w_r = clamp(0.5 + 0.5·closing/3, 0.5, 0.9); WEIGHT = [floor, cap, speed scale] (the slope equals the floor)
  const wr = clamp(PR.WEIGHT[0] + 0.5 * closing / PR.WEIGHT[2], PR.WEIGHT[0], PR.WEIGHT[1]);
  return (1 - wr) * P0 + wr * P1;
}

// ------------------------------------------------------------------ helpers bound to the room
export const isV3 = (p) => !!p && 'press' in p;
const humanTier = (g) => { const t = Math.round(Number(g.settings && g.settings.difficulty)); return Number.isFinite(t) ? clamp(t, 0, TIERS.length - 1) : DEFAULT_TIER; };
const botTier = (g, p) => { const t = profile(g, p.side); return t && Number.isFinite(t.tier) ? t.tier : humanTier(g); };
export const tierFor = (g, p) => (isHuman(g, p) ? humanTier(g) : botTier(g, p));
const prefsOf = (g, p) => (g.prefsOf ? g.prefsOf(p) : p.ctrl && p.ctrl.prefs) || null;
// meter family off? (CA-7: {jumper, finish, ft}; legacy strings 'on' | 'off' | 'ft-only')
export function meterOff(g, p, fam) {
  if (!isHuman(g, p)) return false;
  const pr = prefsOf(g, p);
  const m = pr && pr.meter;
  if (!m) return false;
  if (typeof m === 'string') return m === 'off' || (m === 'ft-only' && fam !== 'ft');
  return m[fam] === 'off';
}
const seedOf = (g) => (g.seed32 ?? (g.settings && g.settings.seed32) ?? 0) >>> 0;
const jitterFor = (g, p, seq) => (typeof MV.releaseJitter === 'function' ? MV.releaseJitter(seedOf(g), p.id, seq | 0) : 0);
const nowSeq = (g, p) => (p.ctrl ? p.ctrl.curSeq : g.tickN);
// ms since the press at the end of the current frame (B's msSincePress, computed here so the value
// is current inside this frame's tick).
function msNow(g, p) {
  const pr = p.press;
  if (!pr) return p.jumper ? (g.tickN - p.jumper.t0Tick + 1) * FRAME_MS : 0;
  return Math.max(0, (nowSeq(g, p) - pr.seq + 1) * FRAME_MS - (pr.ms | 0));
}
// The release instant (ms since the press). rel = {at} (absolute ms, auto releases) | {seq, ms} (the
// input edge, passed by game.js) | undefined (read the frame game.js is applying, else frame start).
function releaseMsOf(g, p, rel, t0Tick) {
  if (rel && Number.isFinite(rel.at)) return rel.at;
  if (rel && Number.isFinite(rel.t)) return rel.t;     // B's contract: t = msBetween(press, up edge)
  const pr = p.press;
  if (!pr) return (g.tickN - t0Tick) * FRAME_MS;
  let seq, ms = 0;
  if (rel && Number.isFinite(rel.seq)) { seq = rel.seq; ms = rel.ms | 0; }
  else {
    const F = g._frame;
    if (F && F.p === p && Number.isFinite(F.frame)) {
      seq = F.frame;
      const up = typeof MV.upEdgeMs === 'function' ? MV.upEdgeMs(F.inp, PAD.shoot) : -1;
      if (up >= 0) { seq -= 1; ms = up; } else { const e = typeof MV.edgeMs === 'function' ? MV.edgeMs(F.inp, PAD.shoot) : -1; ms = e >= 0 ? e : 0; }
    } else seq = nowSeq(g, p);
  }
  return Math.max(0, (seq - pr.seq) * FRAME_MS + (ms - (pr.ms | 0)));
}
const userCheck = (g) => (d) => isHuman(g, d);
export function pressureNow(g, p, tMs) {
  return pressureScore(p, bodies(g), { hx: attackX(p.side), nowTick: g.tickN, tMs, isUser: userCheck(g) });
}
function ratingFor(p, kind, d, three) {
  const r = p.r || {};
  if (kind === 'hook') return r.close ?? 75;
  if (three) return r.three ?? 75;
  return d < 3 ? r.close ?? 75 : r.mid ?? 75;
}

// Launcher kind for a press (GP §8.1). from = {move} when pressed out of a Handle Stick move.
export function kindFor(g, p, inp = {}, from = {}) {
  const hx = attackX(p.side);
  const d = Math.hypot(hx - p.x, p.z);
  const spd = Math.hypot(p.vx || 0, p.vz || 0);
  const ux = (hx - p.x) / (d || 1), uz = -p.z / (d || 1);
  if ((Math.sign(p.x) !== Math.sign(hx) && Math.abs(p.x) > 0.3) || d > 14.5) return 'heave';
  const mv = from.move;
  if (mv && (mv.id === 'stepback' || mv.id === 'snatch')) return 'stepjump';
  const recentCatch = Number.isFinite(p.catchTick) && (g.tickN - p.catchTick) * FRAME_MS <= 400;
  if (recentCatch && p.catchLT && spd < 1.0) return 'quick';
  if (p.post && d < HOOK_RANGE) return 'hook';
  const toward = spd > 0.1 ? (p.vx * ux + p.vz * uz) : 0;
  const ml = Math.hypot(inp.mx || 0, inp.mz || 0);
  const lsAway = ml > 0.3 && ((inp.mx || 0) * ux + (inp.mz || 0) * uz) / ml < -0.6;
  if (toward < -1.5 || lsAway) return 'fade';
  if (spd >= 1.0 && p.dribble === 'live') return 'pullup';
  return 'set';
}

// Pump-fake bite rolls (GP §8.6): every grounded bot defender in front of the shooter may Rise.
function biteRolls(g, p) {
  const hx = attackX(p.side);
  const rx = hx - p.x, rz = -p.z, rl = Math.hypot(rx, rz) || 1;
  const now = g.tickN;
  const repeat = Number.isFinite(p.lastFakeTick) && (now - p.lastFakeTick) * FRAME_MS <= BITE.repeatS * 1000;
  p.lastFakeTick = now;
  const d0 = Math.hypot(rx, rz);
  const three = isThree(p.x, p.z, hx);
  const rating = ratingFor(p, 'set', d0, three);
  const threat = clamp((rating - 60) / 35, 0, 1);
  for (const o of bodies(g)) {
    if (o.side === p.side || isHuman(g, o) || o.state !== 'free' || (o.y || 0) > 0.02 || (o.jumpCd || 0) > 0) continue;
    const dx = o.x - p.x, dz = o.z - p.z, dist = Math.hypot(dx, dz);
    if (dist > BITE.range || dist < 1e-3) continue;
    if ((dx * rx + dz * rz) / (dist * rl) < BITE.cos) continue;
    const def = o.r ? o.r.def ?? 75 : 75;
    const tier = botTier(g, o);
    let pb = BITE.base + BITE.near * clamp((BITE.range - dist) / BITE.range, 0, 1) - BITE.def * (def - BITE.defRef) - BITE.tier * tier + BITE.threat * threat;
    if (repeat) pb *= BITE.repeatMul;
    pb = clamp(pb, BITE.min, BITE.max);
    if (g.rng() >= pb) continue;
    const delay = lerp(BITE.react[0], BITE.react[1], def / 99);
    const oid = o.id, pid = p.id;
    g.later(delay, () => {
      const d2 = byId(g, oid), s2 = byId(g, pid);
      if (!d2 || !s2 || g.phase !== 'play' || d2.state !== 'free' || (d2.y || 0) > 0.02) return;
      if (s2.state !== 'fake' && s2.state !== 'shoot') return;
      rise(g, d2);
      g.event({ k: 'bite', id: oid, by: pid });
    }, 'bite');
  }
}

// ------------------------------------------------------------------ jumper (v3)
function startV3(g, p, inp = {}, sprint, opt = {}) {
  const hx = attackX(p.side);
  const fromFake = p.state === 'fake' || !!opt.repress;
  const mv = p.state === 'move' ? p.move : null;
  if (mv) {
    // a press inside a Handle Stick move: from its shot window, buffered 150 ms ahead of it (GP §7.4)
    const open = moves.shotOpenS(p);
    if (open == null) return false;
    if (mv.t + 1e-9 < open) return moves.bufferShot(g, p, inp, sprint);
  } else if (p.state === 'fake') {
    if (p.fake && p.fake.t + 1e-9 < SH.FAKE_CANCEL) return false;
  } else if (p.state !== 'free') return false;
  const b = g.ball;
  if (b.state !== 'held' || b.owner !== p.id) return false;
  if (!fromFake && !mv) {
    const type = shotType(p.x, p.z, p.vx, p.vz, inp.mx, inp.mz, hx, p.post);
    const fresh = hasGas(g) ? p.gas > GP.GAS.SPRINT_MIN : p.stamina > 0.05;
    if (type === 'drive') { clearPress(p); return finish.start(g, p, sprint && p.r.dunk >= 50 && fresh ? 'dunk' : 'layup'); }
    if (type === 'eurostep') { clearPress(p); return finish.start(g, p, 'eurostep', inp); }
  }
  if (!p.press) p.press = { seq: nowSeq(g, p), ms: 0 };
  const kind = opt.kind && SHOTS[opt.kind] ? opt.kind : kindFor(g, p, inp, { move: mv });
  // ms the body still needs before it can rise: the rest of a stepback hop (GP §8.1 stepjump: "from
  // the later of press and landing"), measured from the press
  let waitMs = 0;
  if (mv) {
    const landS = mv.id === 'stepback' || mv.id === 'snatch' ? moves.landingS(mv) : mv.t;
    waitMs = Math.max(0, (landS - mv.t) * 1000);
    moves.end(g, p, true);
  }
  const dribbleAtPress = p.dribble || 'live';
  if (p.state === 'fake') p.fake = null;
  p.post = false;
  p.state = 'shoot';
  p.shootHold = 1;
  p.facing = Math.atan2(hx - p.x, -p.z);
  const d = Math.hypot(hx - p.x, p.z);
  const three = isThree(p.x, p.z, hx);
  const human = isHuman(g, p);
  const tier = tierFor(g, p);
  const off = meterOff(g, p, 'jumper');
  const jit = jitterFor(g, p, p.press.seq);
  const base = { kind, d, gas: p.gas ?? 1, burst: p.burst ?? 3, catchShift: p.catchShift || 0, pace: g.settings ? g.settings.pace : 50, waitMs, repress: fromFake };
  const idealVis = idealMs(base);
  const ideal = idealMs({ ...base, jitter: jit });
  const P0 = pressureNow(g, p, 0).P;
  const rating = ratingFor(p, kind, d, three);
  const wc = { kind, rating, d, three, P: P0, gas: base.gas, burst: base.burst, human, tier, meterOff: off };
  const w0 = widthMs(wc);
  const S0 = SHOTS[kind];
  p.jumper = {
    v3: true, kind, type: kind === 'hook' ? 'hook' : 'jumper', ideal, idealVis, jitter: jit, d, three, rating, human, tier,
    meterOff: off, wc, w0, wLive: w0, P0, Plive: P0, closing: 0, t0Tick: g.tickN, pressSeq: p.press.seq,
    takeoffAt: ideal - S0.takeoffMs, takeoffMs: S0.takeoffMs, tookOff: false, released: false, launchTick: 0,
    fromLive: dribbleAtPress === 'live', dribbleAtPress, hopT: 1, jumped: false, queued: false, sw: [r1(idealVis), r1(w0), r2(P0)],
  };
  setAction(g, p, S0.animKey || 'jumper', (idealVis + 600) / 1000);
  g.event({ k: 'shotstart', id: p.id, kind, ideal: Math.round(idealVis), w: r1(w0), seq: p.press.seq });
  g.event({ k: 'gather', id: p.id });
  const og = hook('onShotStart') || hook('onGather');
  if (og) og(g, p);
  return true;
}
const r1 = (v) => Math.round(v * 10) / 10;

function tickV3(g, p) {
  const j = p.jumper;
  const t = msNow(g, p);
  if (!j.released) {
    // live Pressure / window for the Release Bar (snapshot sw, GP §8.8)
    const pr = pressureNow(g, p, t);
    j.Plive = weightedP(j.P0, pr.P, pr.closing);
    j.closing = pr.closing;
    j.wLive = widthMs({ ...j.wc, P: j.Plive });
    j.sw[1] = r1(j.wLive); j.sw[2] = r2(j.Plive);
    if (!j.tookOff && t >= j.takeoffAt) {
      j.tookOff = j.jumped = true;
      if ((p.y || 0) <= 0.001) p.vy = PLAYER_GRAVITY * j.takeoffMs / 1000;
      spend(g, p, GP.GAS.JUMP);
    }
    if (t >= j.idealVis + SH.AUTO_RELEASE) releaseV3(g, p, { at: j.idealVis + SH.AUTO_RELEASE, auto: true });
    return;
  }
  if (g.tickN >= j.launchTick) launchV3(g, p);
}

// Shoot released: pump fake (< 140 ms, before takeoff), else grade, foul roll, outcome, and the
// launch FLIGHT_LAG later (R8: graded on the input time, the ball leaves on the push).
function releaseV3(g, p, rel) {
  const j = p.jumper;
  if (p.state !== 'shoot' || !j || j.released) return;
  const tMs = releaseMsOf(g, p, rel, j.t0Tick);
  if (tMs < SH.PUMP_MS && !j.tookOff && !(rel && rel.auto)) { startFake(g, p); return; }
  const hx = attackX(p.side);
  const pr = pressureNow(g, p, tMs);
  const P = weightedP(j.P0, pr.P, pr.closing);
  const w = widthMs({ ...j.wc, P });
  const delta = tMs - j.ideal;
  const out = resolveClean({ delta, w, P, human: j.human, tier: j.tier, base: jumperBase(p, j.d, j.three, j.type), rng: g.rng });
  // shooting foul from a closeout (Whistle Model dials; the v3 Whistle Model lands in Wave 3)
  let foul = null;
  const o = nearestDefender(g, p);
  if (o) {
    const od = Math.hypot(o.x - p.x, o.z - p.z);
    const W = dials(tierOf(g, o.side), g.settings).jumper;
    if (od < W.range && o.state !== 'stumble' && o.state !== 'freeze') {
      const lunging = o.y > W.lungeY || Math.hypot(o.vx, o.vz) > W.lungeSpeed;
      const pf = (j.three ? W.p3 : W.p2) + (lunging ? W.lunge : 0);
      if (g.rng() < pf) foul = o;
    }
  }
  let make = out.make;
  if (foul && make) make = g.rng() < W_MAKE(g, o);
  j.released = true;
  j.relMs = tMs;
  j.out = { ...out, make, delta, w, P };
  j.foul = foul ? foul.id : 0;
  j.launchTick = g.tickN + Math.max(1, Math.round(SH.FLIGHT_LAG / FRAME_MS));
  j.sw[1] = r1(w); j.sw[2] = r2(P);
  g.event({
    k: 'release', id: p.id, kind: j.kind, grade: out.label, label: out.label, d: Math.round(delta), w: r1(w), p: r2(P),
    tier: pressureTierName(P), pure: out.pure, perfect: out.pure, three: j.three, ft: false,
  });
  p.shootHold = 0;
}
const W_MAKE = (g, o) => dials(tierOf(g, o.side), g.settings).jumper.makeMul;

// FLIGHT_LAG after the release: the ball leaves the hand (if it is still there).
function launchV3(g, p) {
  const j = p.jumper;
  const b = g.ball;
  p.jumper = null;
  clearPress(p);
  p.state = 'recover';
  if (b.state !== 'held' || b.owner !== p.id || g.phase !== 'play') return;
  const hx = attackX(p.side);
  const o = j.out;
  const foul = j.foul ? byId(g, j.foul) : null;
  launch(g, p, o.make, j.d, j.type === 'hook' ? 'hook' : 'jumper', j.three, foul, null, aimFor(g, p, hx, o));
  if (g.shot) { g.shot.grade = o.label; g.shot.pure = o.pure; g.shot.kind3 = j.kind; }
}

// Rim-plane aim by timing (GP §8.3 miss flight): pure → centre (≤ 0.05 m; swish ≤ 0.02 m),
// white → off-centre roll-in, early → short (front iron), late → long (back iron), way → 0.40–0.65 m.
export function aimFor(g, p, hx, o) {
  let sx = p.x - hx, sz = p.z;
  const sl = Math.hypot(sx, sz) || 1; sx /= sl; sz /= sl;            // rim → shooter (the front of the rim)
  const lx = -sz, lz = sx;                                            // across the rim
  const M = SH.MISS;
  let along = 0, across = 0;
  if (o.pure) {
    const r = rand(g, 0, o.swish ? 0.02 : M.pure), a = rand(g, -Math.PI, Math.PI);
    along = Math.cos(a) * r; across = Math.sin(a) * r;
  } else if (o.make) {
    const r = rand(g, 0.08, 0.12), a = rand(g, -Math.PI, Math.PI);
    along = Math.cos(a) * r; across = Math.sin(a) * r;
  } else {
    const way = o.i >= 5, late = o.delta > 0;
    const m = way ? rand(g, M.way[0], M.way[1]) : rand(g, M.near[0], M.near[1]);
    along = late ? -m : m;                                            // + = toward the shooter (short)
    across = rand(g, -0.08, 0.08);
  }
  return { tx: hx + sx * along + lx * across, tz: sz * along + lz * across };
}

// ------------------------------------------------------------------ pump fake, Through Step, cancel
function startFake(g, p) {
  const j = p.jumper;
  const fromTriple = j && j.dribbleAtPress === 'triple';
  p.jumper = null;
  clearPress(p);
  p.shootHold = 0;
  p.state = 'fake';
  p.fake = { t: 0, tick: -1, fromTriple };
  p.dribble = fromTriple ? 'triple' : 'dead';
  p.vy = 0;
  setAction(g, p, 'pump', SH.FAKE_T);
  g.event({ k: 'pumpfake', id: p.id });
  biteRolls(g, p);
}

function fakeTick(g, p) {
  const f = p.fake;
  if (!f) { p.state = 'free'; return; }
  if (f.tick === g.tickN) return;   // already stepped this tick (game.js route + the contact sweep)
  f.tick = g.tickN;
  f.t += DT;
  if (f.t >= SH.FAKE_T) { p.state = 'free'; p.fake = null; }
}

// Through Step (GP §8.6): an RS flick toward the rim during a fake hops 0.9 m at the rim; the dribble
// stays dead (finish, shot or pass only). Returns true when it started.
export function throughStep(g, p) {
  if (p.state !== 'fake' || !p.fake) return false;
  const b = g.ball;
  if (b.state !== 'held' || b.owner !== p.id) return false;
  p.fake = null;
  p.dribble = 'dead';
  return moves.through(g, p);
}

// Shot cancel (GP §8.6): a jumper started off a live dribble breaks into a Handle Stick move (or
// LT tap → Hip Tuck) before 0.7 × (ideal − 60) ms. Returns true when the move started.
export function cancel(g, p, kind, inp = {}, opt = {}) {
  const j = p.jumper;
  if (p.state !== 'shoot' || !j || !j.v3 || j.released || !j.fromLive) return false;
  const t = msNow(g, p) - FRAME_MS;  // the press-relative time of this input frame's start
  if (t >= SH.CANCEL_FRAC * (j.idealVis - SH.SET_BEFORE)) return false;
  p.jumper = null;
  clearPress(p);
  p.shootHold = 0;
  p.state = 'free';
  p.vy = Math.min(p.vy || 0, 0);
  p.dribble = 'live';
  g.event({ k: 'shotcancel', id: p.id });
  if (!moves.start(g, p, kind, inp, { ...opt, fromCancel: true })) { p.state = 'free'; return false; }
  return true;
}

// Expected make of a jumper from here for a bot (R2 σ against the Clean Release window), for the
// Shot Diet's valuation. opts = {kind, P (else measured now), d, three}.
export function expectedMake(g, p, opts = {}) {
  const hx = attackX(p.side);
  const d = opts.d ?? Math.hypot(hx - p.x, p.z);
  const three = opts.three ?? isThree(p.x, p.z, hx);
  const kind = opts.kind || 'set';
  const P = opts.P ?? pressureNow(g, p, 1e9).P;
  const tier = tierFor(g, p);
  const w = widthMs({ kind, rating: ratingFor(p, kind, d, three), d, three, P, gas: p.gas ?? 1, burst: p.burst ?? 3, human: false, tier });
  const prof = profile(g, p.side);
  const sig = (prof && prof.sigJumper) || TIER.sigJumper[tier];
  return clamp(2 * phi(w / 2 / sig) - 1, 0, 1);
}

// ------------------------------------------------------------------ free throws: Line Routine (v3)
const isClutch = (g, p) => (g.quarter || 0) >= FTC.CLUTCH.q && (g.clock ?? 1e9) <= FTC.CLUTCH.clock
  && Array.isArray(g.score) && Math.abs(g.score[0] - g.score[1]) <= FTC.CLUTCH.margin;

function ftStartV3(g) {
  const ft = g.ft;
  const p = byId(g, ft.shooter);
  const b = g.ball;
  const hx = attackX(p.side);
  b.state = 'held'; b.owner = p.id; b.pass = null; b.lastSide = p.side; b.lastId = p.id; b.vx = b.vy = b.vz = 0;
  g.resetBody(p, Math.sign(hx) * (FT_LINE_X - 0.25), 0, Math.atan2(hx - Math.sign(hx) * (FT_LINE_X - 0.25), 0));
  p.state = 'ft';
  p.ftShot = null;
  ft.t = 0; ft.state = 'wait';
  p.ai.ftWait = rand(g, 0.9, 1.5);
  // bot release (R2): ideal + N(0, σ_ft) ms, held as a frame count for the bot's FT routine
  const rm = hook('releaseMs');
  if (rm && !isHuman(g, p)) p.ai.releaseAt = Math.max(1, Math.round(rm(profile(g, p.side), g.rng, FTC.IDEAL, 'ft') / FRAME_MS));
  else p.ai.releaseAt = botReleaseFrame(g, p);
  act(g, p, 'freethrow', 0, true);
  g.event({ k: 'ftstart', id: p.id, n: ft.n, of: ft.of });
}

function ftBegin(g, p) {
  if (!p.press) p.press = { seq: nowSeq(g, p), ms: 0 };
  const human = isHuman(g, p);
  const tier = tierFor(g, p);
  const ftR = (p.r && (p.r.ft ?? Math.round(0.65 * (p.r.mid ?? 75) + 0.35 * (p.r.three ?? 75)))) || 75;
  const jit = jitterFor(g, p, p.press.seq);
  const w = ftWidthMsOf({ ft: ftR, human, tier, meterOff: meterOff(g, p, 'ft'), clutch: isClutch(g, p) });
  p.ftShot = { ideal: ftIdealMsOf({ jitter: jit }), idealVis: ftIdealMsOf(), w, human, tier, ft: ftR, t0Tick: g.tickN, sw: [FTC.IDEAL, r1(w), 0] };
  g.event({ k: 'shotstart', id: p.id, kind: 'ft', ideal: FTC.IDEAL, w: r1(w), seq: p.press.seq });
  return p.ftShot;
}

function ftInputV3(g, p, held, edge) {
  if (p.shootHold === 0) { if (edge) { p.shootHold = 1; ftBegin(g, p); } return; }
  if (!p.ftShot) ftBegin(g, p);
  if (held) {
    p.shootHold++;
    const t = msNow(g, p);
    if (t >= p.ftShot.idealVis + SH.AUTO_RELEASE) ftReleaseV3(g, p, { at: p.ftShot.idealVis + SH.AUTO_RELEASE });
  } else ftReleaseV3(g, p);
}

function ftReleaseV3(g, p, rel) {
  const ft = g.ft;
  if (!ft || ft.state !== 'wait' || ft.shooter !== p.id) return;
  let fs = p.ftShot, tMs;
  if (!fs) { fs = ftBegin(g, p); tMs = fs.idealVis + FTC.IDLE_LATE; }   // idle auto-release: Late
  else tMs = releaseMsOf(g, p, rel, fs.t0Tick);
  const delta = tMs - fs.ideal;
  const base = 0.48 + 0.42 * fs.ft / 100;
  const out = resolveClean({ delta, w: fs.w, P: 0, human: fs.human, tier: fs.tier, base, rng: g.rng });
  const last = ft.n >= ft.of;
  const hx = attackX(p.side);
  p.facing = Math.atan2(hx - p.x, -p.z);
  launch(g, p, out.make, Math.hypot(hx - p.x, p.z), 'ft', false, null, { n: ft.n, of: ft.of, last }, aimFor(g, p, hx, { ...out, delta }));
  g.event({ k: 'release', id: p.id, kind: 'ft', grade: out.label, label: out.label, d: Math.round(delta), w: r1(fs.w), p: 0, tier: PR.TIER_NAMES[0], pure: out.pure, perfect: out.pure, three: false, ft: true });
  p.shootHold = 0;
  p.ftShot = null;
  clearPress(p);
  p.state = 'recover';
  act(g, p, 'freethrow', 0.625);
  ft.state = 'flight';
  if (last) {
    g.phase = 'play';
    g.ft = null;
    g.clockRun = false;
  }
}

// Idle Line Routine (GP §8.7): after GP.FT.IDLE_S without a press the shot goes up Late.
export function ftIdle(g) {
  const ft = g.ft;
  if (!ft || ft.state !== 'wait') return false;
  const p = byId(g, ft.shooter);
  if (!p || !isV3(p) || p.shootHold > 0 || ft.t < FTC.IDLE_S) return false;
  ftReleaseV3(g, p);
  return true;
}

// ------------------------------------------------------------------ entry points (v2 | v3)
// Shoot press by the ball handler: a finish (drive / eurostep, v2 finish rules until Wave 4) or a
// Clean Release jumper. opt = {kind} forces a launcher (bot cmd {shot: kind}).
export function start(g, p, inp = {}, sprint = false, opt) {
  if (!isV3(p)) return startV2(g, p, inp, sprint);
  return startV3(g, p, inp, sprint, opt);
}
// Per-tick update of a body in 'shoot' (and 'fake', which game.js may route here too).
export function tick(g, p) {
  if (p.state === 'fake') return fakeTick(g, p);
  const j = p.jumper;
  if (!j) { p.state = 'free'; return; }
  if (!j.v3) return tickV2(g, p);
  return tickV3(g, p);
}
// Shoot released. rel (v3, optional) = {seq, ms} of the up edge; game.js may omit it (the frame
// being applied is read instead).
export function release(g, p, rel) {
  const j = p.jumper;
  if (j && j.v3) return releaseV3(g, p, rel);
  return releaseV2(g, p);
}
export function ftStart(g) {
  const p = g.ft ? byId(g, g.ft.shooter) : null;
  return p && isV3(p) ? ftStartV3(g) : ftStartV2(g);
}
export function ftInput(g, p, held, edge) { return isV3(p) ? ftInputV3(g, p, held, edge) : ftInputV2(g, p, held, edge); }
export function ftRelease(g, p, rel) { return isV3(p) ? ftReleaseV3(g, p, rel) : ftReleaseV2(g, p); }

// Bodies left in a pump fake when game.js has no 'fake' route yet (it calls contact.resolvePairs
// every tick, which calls this). Already-stepped fakes are skipped, so routing both ways is safe.
export function sweep(g) {
  for (const p of bodies(g)) if (p.state === 'fake') fakeTick(g, p);
}
// Snapshot sw = [id, ideal, w, P] for a human in a timed shot or FT (GP §8.8), or null.
export function swOf(g, p) {
  if (p.state === 'shoot' && p.jumper && p.jumper.v3) return [p.id, ...p.jumper.sw];
  if (p.state === 'ft' && p.ftShot) return [p.id, ...p.ftShot.sw];
  return null;
}
// Which shared functions this module adopted from shared/movement.js (diagnostics / tests).
export const adoptedShared = () => ({ ...adopted });
