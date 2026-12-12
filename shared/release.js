// Clean Release timing model, Pressure Score and the Line Routine (package A; GP §8.1–8.8, R8, CA-1).
//
// Pure functions only. The server grades releases with them (package C calls them from
// server/sim/shot.js) and the client Predictor / ReleaseTimer runs the very same code, so the local
// grade the Release Bar shows on the release frame equals the server's (A-5). The only thing the
// client cannot know is live Pressure from other bodies at release; the server's `sw` / `release`
// values override it.
import { GP, SHOTS, TIERS, DEFAULT_TIER, DT, PAD } from './constants.js';

const SH = GP.SHOT, PR = GP.PRESSURE, FT = GP.FT, GS = GP.GAS, BU = GP.BURST;
const FRAME_MS = 1000 * DT;
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const lerp = (a, b, t) => a + (b - a) * t;

// Piecewise-linear lookup in [[x, y], ...] (clamped at both ends).
function pw(tab, x) {
  if (x <= tab[0][0]) return tab[0][1];
  for (let i = 1; i < tab.length; i++) {
    if (x <= tab[i][0]) {
      const [x0, y0] = tab[i - 1], [x1, y1] = tab[i];
      return y0 + (y1 - y0) * (x - x0) / (x1 - x0);
    }
  }
  return tab[tab.length - 1][1];
}
const tierIx = (tier) => clamp(Number.isInteger(tier) ? tier : DEFAULT_TIER, 0, TIERS.length - 1);

// ------------------------------------------------------------------------------------------------
// Ideal release (GP §8.3)
// ------------------------------------------------------------------------------------------------
function gasRow(gas) {
  const E = GS.EFFECTS;
  const g = Number.isFinite(gas) ? gas : 1;
  for (let i = 0; i < E.length; i++) if (g >= E[i][0]) return E[i];
  return E[E.length - 1];
}
export const gasShiftMs = (gas) => gasRow(gas)[3];
export const gasWindowMul = (gas) => gasRow(gas)[4];
export const paceMul = (pace) => GP.PACE.BASE + GP.PACE.K * (pace == null || !Number.isFinite(+pace) ? GP.PACE.DEFAULT : clamp(+pace, 0, 100));
export function distShiftMs(d) {
  const [a, b, lo, hi] = SH.DIST_SHIFT;
  return clamp((d - a) * b, lo, hi);
}

// Ideal release time in ms from the press. o: {kind, pace, gas, d (m to the rim), catchShift (ms),
// burst, jitter (ms; releaseJitter — 0 for the Release Bar's drawn ideal)}. Rounded to 0.001 ms so
// the server and the client agree to the bit whatever their evaluation order.
export function shotIdealMs(o = {}) {
  const def = SHOTS[o.kind] || SHOTS.set;
  const v = def.ideal / paceMul(o.pace) + gasShiftMs(o.gas) + distShiftMs(o.d ?? 6) + (o.catchShift || 0) +
    ((o.burst ?? BU.MAX) <= 0 ? BU.EMPTY_SHIFT : 0) + (o.jitter || 0);
  return Math.round(v * 1000) / 1000;
}

// ------------------------------------------------------------------------------------------------
// Window width (GP §8.3)
// ------------------------------------------------------------------------------------------------
// 0.75 @60, 1.00 @80, 1.20 @99, linear (extrapolated below 60), clamped 0.6..1.2.
export function ratingMul(r) {
  const T = SH.RATING_MUL;
  const x = Number.isFinite(r) ? r : 75;
  let v;
  if (x <= T[0][0]) v = T[0][1] + (T[1][1] - T[0][1]) * (x - T[0][0]) / (T[1][0] - T[0][0]);
  else v = pw(T, x);
  return clamp(v, SH.RATING_CLAMP[0], SH.RATING_CLAMP[1]);
}
// <3 m 1.35, 3–5 m 1.15, mid 1.0, three 0.95, beyond 8.2 m: 0.95 − 0.25·(d − 8.2), floor 0.3.
export function distMul(d, three) {
  const M = SH.DIST_MUL;
  if (d < M.close[0]) return M.close[1];
  if (d < M.short[0]) return M.short[1];
  if (!three) return M.mid;
  if (d > M.deepFrom) return Math.max(M.deepFloor, M.three - M.deepK * (d - M.deepFrom));
  return M.three;
}
// Which rating a jumper uses (GP §8.3).
export function shotRatingKey(d, three, kind) {
  if (kind === 'hook') return 'close';
  if (three) return 'three';
  return d < 3 ? 'close' : 'mid';
}
export const pressureMul = (P) => Math.exp(-PR.MUL[0] * Math.pow(clamp(P || 0, 0, 1), PR.MUL[1]));

// Width in ms. o: {kind, rating (the shot rating 0–99), d, three, P, gas, burst, human, tier,
// meterOff}. Humans get the Mindset tier window (winHuman); bots don't (their σ carries the tier).
export function shotWidthMs(o = {}) {
  const def = SHOTS[o.kind] || SHOTS.set;
  let w = SH.WIDTH * ratingMul(o.rating) * distMul(o.d ?? 6, !!o.three) * def.wMul * pressureMul(o.P) *
    gasWindowMul(o.gas) * ((o.burst ?? BU.MAX) <= 0 ? BU.EMPTY_WINDOW : 1) *
    SH.HEAT_MUL * SH.ZONE_MUL * SH.TRAIT_MUL;
  if (o.human) w *= GP.TIER.winHuman[tierIx(o.tier)];
  if (o.meterOff) w *= SH.METER_OFF;
  return Math.max(SH.MIN_W, w);
}

// ------------------------------------------------------------------------------------------------
// Grade (GP §8.3) — 7 steps, Release Report labels
// ------------------------------------------------------------------------------------------------
export const GRADE_LABELS = Object.freeze(['Way Early', 'Early', 'Slightly Early', 'Pure', 'Slightly Late', 'Late', 'Way Late']);
// delta = releaseMs − idealMs (ms), w = widthMs. → {grade (−3..3), label, pure, d, w, early}.
export function gradeDelta(delta, w) {
  const h = w / 2, a = Math.abs(delta);
  let step;
  if (a <= h) step = 0;
  else if (a <= h + SH.GRADE_SLIGHT) step = 1;
  else if (a <= h + SH.GRADE_NEAR) step = 2;
  else step = 3;
  const grade = step === 0 ? 0 : delta < 0 ? -step : step;
  return { grade, label: GRADE_LABELS[grade + 3], pure: step === 0, d: delta, w, early: delta < 0 };
}

// Non-pure make chance (whites, GP §8.3): only Walk-On/JV (white[tier] > 0). base = jumperBase
// (open make chance of the shot, server/sim/shot.js); 0 on All-Star and up (green or miss).
export function whiteChance(base, P, delta, w, tier) {
  const wt = GP.TIER.white[tierIx(tier)];
  if (!(wt > 0)) return 0;
  return clamp(base * (1 - SH.WHITE.pressure * (P || 0)) * clamp(1 - (Math.abs(delta) - w / 2) / SH.WHITE.falloffMs, 0, 1) * wt, 0, 1);
}

// ------------------------------------------------------------------------------------------------
// Pressure Score (GP §8.4)
// ------------------------------------------------------------------------------------------------
export const HAND_STATES = Object.freeze(['down', 'autoUp', 'high', 'rise', 'riseLanded']);
// Hand state of defender d for a shooter s at time msSinceShot (ms since the press). d.hands: 2 =
// Hands High; d.riseMs: ms between d's takeoff and the release (+ airborne at release); d.landedMs:
// ms since d landed (≥ 0) at the release. hx = x of the attacked rim.
export function handState(d, s, hx, msSinceShot = 0) {
  const H = PR.HAND;
  const air = (d.y || 0) > 0.05 || (d.vy || 0) > 0.05;
  if (air && Math.abs(d.riseMs ?? 0) <= H.riseMs) return 'rise';
  if (!air && Number.isFinite(d.landedMs) && d.landedMs > H.landedMs) return 'riseLanded';
  if ((d.hands | 0) >= 2) return 'high';
  if (autoUp(d, s, hx, msSinceShot)) return 'autoUp';
  return 'down';
}
// autoUp: within 2.2 m, in the shooter's front cone (cosA > 0.3), facing the shooter within 60°,
// after react = lerp(300, 120, def/99) ms from the shot start.
export function autoUp(d, s, hx, msSinceShot) {
  const A = PR.AUTO_UP;
  const dx = d.x - s.x, dz = d.z - s.z, dist = Math.hypot(dx, dz);
  if (dist > A.range || dist < 1e-6) return false;
  const rx = hx - s.x, rz = -s.z, rl = Math.hypot(rx, rz) || 1;
  if ((dx * rx + dz * rz) / (dist * rl) <= A.cos) return false;
  const fx = Math.sin(d.facing || 0), fz = Math.cos(d.facing || 0);
  if ((-dx * fx - dz * fz) / dist < Math.cos(A.facingDeg * Math.PI / 180)) return false;
  const def = d.r && Number.isFinite(d.r.def) ? d.r.def : 75;
  return msSinceShot >= lerp(A.reactMs[0], A.reactMs[1], clamp(def, 0, 99) / 99);
}
// One defender's P_d. d: {x, z, y, height, r:{def}, ctrl (user-controlled), hand (HAND_STATES),
// closing (m/s toward the shooter)}; s: shooter {x, z, y, height}; hx = rim x.
export function pressureOf(d, s, hx) {
  const dx = d.x - s.x, dz = d.z - s.z, dist = Math.hypot(dx, dz);
  if (dist > PR.RANGE) return 0;
  const [d0, span, ex] = PR.DIST;
  const fDist = Math.pow(clamp((d0 - dist) / span, 0, 1), ex);
  if (fDist <= 0) return 0;
  const rx = hx - s.x, rz = -s.z, rl = Math.hypot(rx, rz) || 1;
  const cosA = dist > 1e-6 ? (dx * rx + dz * rz) / (dist * rl) : 1;
  const [a0, a1, ao] = PR.ANGLE;
  const fAngle = lerp(a0, a1, clamp((cosA + ao) / 1.0, 0, 1));
  const fHand = PR.HAND[d.hand] ?? PR.HAND.down;
  const [hk, hc, yk] = PR.HEIGHT;
  const fHeight = 1 + hk * clamp(((d.height || 2) - (s.height || 2)) * 100 / 2.54 + ((d.y || 0) - (s.y || 0)) * yk, -hc, hc);
  const def = d.r && Number.isFinite(d.r.def) ? d.r.def : 75;
  const fRating = PR.RATING[0] + PR.RATING[1] * clamp(def, 0, 99) / 99;
  let P = PR.BASE * fDist * fAngle * fHand * fHeight * fRating * (d.ctrl ? PR.USER : 1);
  // ghost-contest guard: hands down and not closing
  if (fHand === PR.HAND.down && (d.closing ?? 0) < PR.GHOST[1]) P = Math.min(P, PR.GHOST[2]);
  return clamp(P, 0, 1);
}
// P(t) = 1 − Π(1 − P_d) over defenders (array of the objects pressureOf takes).
export function pressureAt(defs, s, hx) {
  let q = 1;
  for (const d of defs) q *= 1 - pressureOf(d, s, hx);
  return clamp(1 - q, 0, 1);
}
// Gather/release mix: w_r = clamp(0.5 + 0.5·closing/3, 0.5, 0.9).
export function pressureMix(Pg, Pr, closing = 0) {
  const [w0, w1, cs] = PR.WEIGHT;
  const wr = clamp(w0 + 0.5 * closing / cs, w0, w1);
  return (1 - wr) * (Pg || 0) + wr * (Pr || 0);
}
export function pressureTier(P) {
  const T = PR.TIERS;
  let i = 0;
  while (i < T.length && P >= T[i]) i++;
  return i; // 0 Clean … 4 Buried
}
export const pressureTierName = (P) => PR.TIER_NAMES[pressureTier(P)];

// ------------------------------------------------------------------------------------------------
// Release time and bots (GP §8.3)
// ------------------------------------------------------------------------------------------------
export const releaseMsOf = (pressSeq, pressMs, relSeq, relMs) => (relSeq - pressSeq) * FRAME_MS + ((relMs | 0) - (pressMs | 0));
// Bot release: ideal + N(0, σ_tier) from two uniforms of the server rng (Box–Muller).
export function botReleaseMs(ideal, tier, u1, u2, ft = false) {
  const sig = (ft ? GP.TIER.sigFt : GP.TIER.sigJumper)[tierIx(tier)];
  const n = Math.sqrt(-2 * Math.log(Math.max(1e-12, u1))) * Math.cos(2 * Math.PI * u2);
  return ideal + n * sig;
}

// ------------------------------------------------------------------------------------------------
// Line Routine (GP §8.7)
// ------------------------------------------------------------------------------------------------
export const ftMul = (ft) => pw(FT.FT_MUL, Number.isFinite(ft) ? ft : 75);
export function isClutch(quarter, clockS, margin) {
  const C = FT.CLUTCH;
  return quarter >= C.q && clockS <= C.clock && Math.abs(margin) <= C.margin;
}
// o: {ft, human, tier, meterOff, clutch}
export function ftWidthMs(o = {}) {
  let w = FT.WIDTH * ftMul(o.ft);
  if (o.human) w *= GP.TIER.winHuman[tierIx(o.tier)];
  if (o.meterOff) w *= SH.METER_OFF;
  if (o.clutch) w *= FT.CLUTCH.mul;
  return Math.max(SH.MIN_W, w);
}
export const ftIdealMs = (jitter = 0) => FT.IDEAL + (jitter || 0);

// Line Routine input flow for one input frame. ft: {phase 'wait'|'hold'|'done', waitS, pressSeq,
// pressMs, ideal} (create with ftStart). Returns null or {release: true, holdMs, relSeq, relMs, auto,
// d} once; or {press: true} on the press frame. bits/prevBits = PAD bits; inp may carry e/eu.
export function ftStart(ideal = FT.IDEAL) { return { phase: 'wait', waitS: 0, pressSeq: -1, pressMs: 0, ideal }; }
export function ftStep(ft, inp, prevBits, seq, real = true) {
  if (!ft || ft.phase === 'done') return null;
  const bits = (inp.b ?? inp.bits) | 0;
  const down = (bits & PAD.shoot) !== 0, was = (prevBits & PAD.shoot) !== 0;
  if (ft.phase === 'wait') {
    ft.waitS += DT;
    if (real && down && !was) {
      ft.phase = 'hold'; ft.pressSeq = seq; ft.pressMs = edgeIn(inp.e, PAD.shoot, 0);
      return { press: true, pressSeq: seq, pressMs: ft.pressMs };
    }
    if (ft.waitS >= FT.IDLE_S - 1e-9) {
      // idle: the routine releases itself, Late
      ft.phase = 'done';
      const holdMs = ft.ideal + FT.IDLE_LATE;
      return { release: true, holdMs, relSeq: -1, relMs: 0, auto: true, idle: true, d: holdMs - ft.ideal };
    }
    return null;
  }
  // hold
  const heldMs = (seq - ft.pressSeq + 1) * FRAME_MS - ft.pressMs;
  if (real && !down && was) {
    const lu = edgeIn(inp.eu, PAD.shoot, -1);
    const relSeq = lu >= 0 ? seq - 1 : seq, relMs = lu >= 0 ? lu : edgeIn(inp.e, PAD.shoot, 0);
    ft.phase = 'done';
    const holdMs = releaseMsOf(ft.pressSeq, ft.pressMs, relSeq, relMs);
    return { release: true, holdMs, relSeq, relMs, auto: false, d: holdMs - ft.ideal };
  }
  if (heldMs >= ft.ideal + SH.AUTO_RELEASE) {
    ft.phase = 'done';
    const holdMs = ft.ideal + SH.AUTO_RELEASE;
    return { release: true, holdMs, relSeq: -1, relMs: 0, auto: true, d: holdMs - ft.ideal };
  }
  return null;
}
function edgeIn(list, bit, dflt) {
  if (list) for (let i = 0; i < list.length; i++) if (list[i][0] === bit) return clamp(list[i][1] | 0, 0, 16);
  return dflt;
}

// ------------------------------------------------------------------------------------------------
// Jumper setup (the timing a press starts with; GP §8.1–8.3)
// ------------------------------------------------------------------------------------------------
// o: {kind, pace, gas, d, catchShift, burst, jitter, rating, three, P, human, tier, meterOff}
// → {kind, idealMs (with jitter, used for the grade), idealBar (no jitter, drawn by the Release Bar),
//    jit, w (width at the press)}. The client computes the same numbers on the press frame.
export function shotSetup(o = {}) {
  const jit = o.jitter | 0;
  const idealBar = shotIdealMs({ ...o, jitter: 0 });
  const idealMs = jit ? shotIdealMs(o) : idealBar;
  const w = shotWidthMs(o);
  return { kind: SHOTS[o.kind] ? o.kind : 'set', idealMs, idealBar, jit, w };
}

// The full release grade (server and client): o = shotSetup inputs + {holdMs, P (mixed)}.
export function gradeShot(ideal, w, holdMs) {
  return gradeDelta(holdMs - ideal, w);
}

// Release solver (server outcome of one release; GP §8.3). o: {holdMs, ideal (with jitter), w, P,
// human, tier, base (jumperBase open make chance, for whites)}; u = one uniform from the server rng.
// → {grade, label, pure, d, w, make}. Pure always makes; a non-pure human release on Walk-On/JV can
// still fall (whites); bots are green-or-miss (their tier is in σ).
export function releaseOutcome(o, u) {
  const g = gradeDelta(o.holdMs - o.ideal, o.w);
  g.make = g.pure || (!!o.human && u < whiteChance(o.base ?? 0, o.P || 0, g.d, g.w, o.tier));
  return g;
}
