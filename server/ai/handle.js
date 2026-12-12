// Bot ball handling through the Handle Stick (GP §7, AI §3 principle 1): a bot never asks the server
// for a move by name. It plays the same right-stick gesture a human thumb makes, in the ball-hand
// frame the shared recognizer reads (GP §7.2: f = unit vector to the rim, left = (fz, −fx), hand
// vector = −left for the right hand, +left for the left), plus RT for Breakaways and X for a Twirl
// when the server is still on the v2 flick detector. This module holds:
//   - the gesture vocabulary (FLICK / ROTATE / ROCK per MOVES gesture column),
//   - the per-bot gesture player (one stick sample per tick, written into the bot's output frame),
//   - the move chooser (which move beats the defender the handler perceives), with the Burst rule
//     (≤ 2 Breakaways in a row, never the last charge) and chaining inside branch windows.
import { PAD, MOVES, GP, attackX } from '../../shared/constants.js';
import { HANDLE } from './tune.js';
import { clamp, see, rimDist } from './brain.js';

const DEG = Math.PI / 180;
const ST = GP.STICK;

// ------------------------------------------------------------------ capability detection
// The server grows v3 mechanics in place (moves FSM `p.mv`, Clean Release `p.shot` / jumper ideal,
// timed finishes `p.fin`). A bot switches to the v3 inputs for a family only once it has seen that
// family's v3 state on a body, so it never sends a gesture the running server would misread (a v2
// server turns any flick into a crossover and grades a 16 ms West tap as a release).
const CAPS = new WeakMap();
export function caps(g) {
  let c = CAPS.get(g);
  if (!c) { c = { moves: false, shot: false, fin: false, ft: false }; CAPS.set(g, c); }
  return c;
}
// Called once per bot tick with the body it thinks for: records which v3 families exist.
export function observeCaps(g, p) {
  const c = caps(g);
  if (!c.moves && p.mv && typeof p.mv === 'object' && typeof p.mv.id === 'string') c.moves = true;
  if (!c.shot && ((p.shot && Number.isFinite(p.shot.ideal)) || (p.jumper && Number.isFinite(p.jumper.ideal)))) c.shot = true;
  if (!c.fin && p.fin && typeof p.fin === 'object' && 'ideal' in p.fin) c.fin = true;
  if (!c.ft && g.ft && Number.isFinite(g.ft.ideal)) c.ft = true;
  return c;
}

// ------------------------------------------------------------------ the ball-hand frame (GP §7.2)
// f = unit vector to the attacked rim; handVec points toward the ball hand. A local stick sample
// (fwd, side) maps to world f·fwd + handVec·side; positive side = toward the ball hand.
export function handFrame(p, out) {
  const rx = attackX(p.side), dx = rx - p.x, dz = -p.z, d = Math.hypot(dx, dz) || 1;
  out.fx = dx / d; out.fz = dz / d;
  const lx = out.fz, lz = -out.fx;                 // left of f
  const s = handOf(p) === 'L' ? 1 : -1;
  out.hx = lx * s; out.hz = lz * s;
  return out;
}
export const handOf = (p) => (p.hand === 'L' ? 'L' : 'R');
// Hand-local coordinates of a world offset (dx, dz): fwd along f, side toward the ball hand.
export function toLocal(F, dx, dz, out) {
  out.fwd = dx * F.fx + dz * F.fz;
  out.side = dx * F.hx + dz * F.hz;
  return out;
}

// Sector angles (deg from F, positive toward the ball hand), GP §7.2: F, FB, B, KB, K, KO, O, FO.
export const SECTOR = Object.freeze({ F: 0, FB: 45, B: 90, KB: 135, K: 180, KO: -135, O: -90, FO: -45 });

// ------------------------------------------------------------------ gesture vocabulary (GP §7.3)
// A gesture is a list of samples {a: local angle in degrees (NaN = stick at rest), m: magnitude}
// plus flags: rt (hold RT through it: Breakaway), btn (a PAD bit pressed on the first sample).
const REST = Object.freeze({ a: NaN, m: 0 });
const out_ = (a) => ({ a, m: 1 });
// FLICK: OUT for HANDLE.FLICK_OUT ticks (≤ FLICK max 11), then back to rest.
function flick(sector) { const a = SECTOR[sector]; const s = []; for (let i = 0; i < HANDLE.FLICK_OUT; i++) s.push(out_(a)); s.push(REST); return s; }
// ROTATE: a sweep of `deg` (signed: + toward the ball hand) from sector `from` over `ticks` ticks.
function rotate(from, deg, ticks) {
  const a0 = SECTOR[from], s = [];
  for (let i = 0; i <= ticks; i++) s.push(out_(a0 + (deg * i) / ticks));
  s.push(REST);
  return s;
}
// ROCK (Feel-Out): a lateral flick to the ball side, then the opposite one inside the ROCK window.
function rock() { return [...flick('B'), REST, REST, ...flick('O'), REST]; }

// Gesture for move id (base or *_esc), with the lateral sign for the rotations (+1 = toward the ball
// hand, −1 = toward the off hand). v3 = the server reads gestures (moves FSM seen); otherwise the v2
// detector is fed: a flick (crossover) or the X button (spin).
export function gestureFor(id, sign = -1, v3 = true) {
  const m = MOVES[id];
  const base = m && m.base ? m.base : id;
  const rt = !!(m && m.esc) || id === 'snatch';
  let s;
  switch (base) {
    case 'hesi': s = flick('B'); break;
    case 'inout': s = flick('F'); break;
    case 'cross': s = flick('FO'); break;
    case 'btl': s = flick('O'); break;
    case 'btb': s = flick('KO'); break;
    case 'stepback': case 'snatch': s = flick('K'); break;
    case 'halfspin': s = rotate('F', sign * HANDLE.HALF_DEG, HANDLE.HALF_TICKS); break;
    case 'spin':
      // the recognizer reads the spin's side from where the stick is when the sweep passes ROT_FULL:
      // start on the far side (B for an off-hand spin) so it ends on the side the move goes to
      if (v3) s = rotate(sign < 0 ? 'B' : 'O', sign * HANDLE.FULL_DEG, HANDLE.FULL_TICKS);
      else return { s: [REST, REST], rt, btn: PAD.spin, id, base };
      break;
    case 'sizeup': s = rock(); break;
    default: return null;
  }
  return { s, rt, btn: 0, id, base };
}

// ------------------------------------------------------------------ gesture player
// ai.gest = {g: gesture, i, F: frame captured at the start, lat: v2 LS lateral hint}.
export function startGesture(p, gest, latHint = 0) {
  if (!gest) return false;
  const F = handFrame(p, {});
  p.ai.gest = { g: gest, i: 0, F, lat: latHint };
  return true;
}
export const gestureBusy = (p) => !!p.ai.gest;

// Writes this tick's sample into `out` (rx, rz and the RT/button bits). Returns true while playing.
export function playGesture(p, out) {
  const G = p.ai.gest;
  if (!G) return false;
  const gs = G.g, smp = gs.s[G.i];
  if (!smp) { p.ai.gest = null; return false; }
  const F = G.F;
  if (smp.m > 0 && Number.isFinite(smp.a)) {
    const fwd = Math.cos(smp.a * DEG) * smp.m, side = Math.sin(smp.a * DEG) * smp.m;
    out.rx = F.fx * fwd + F.hx * side;
    out.rz = F.fz * fwd + F.hz * side;
  } else { out.rx = 0; out.rz = 0; }
  if (G.i === 0 && gs.btn) out.b |= gs.btn;
  // Breakaway: RT through the gesture; a plain move lets go of RT for it
  if (gs.rt) out.b |= PAD.sprint; else out.b &= ~PAD.sprint;
  // v2 crossover reads its direction from the LS lateral: lean the stick toward the move's side
  if (G.i === 0 && G.lat) {
    out.mx += F.hx * G.lat * HANDLE.V2_LAT; out.mz += F.hz * G.lat * HANDLE.V2_LAT;
    const l = Math.hypot(out.mx, out.mz);
    if (l > 1) { out.mx /= l; out.mz /= l; }
  }
  G.i++;
  if (G.i >= gs.s.length) p.ai.gest = null;
  return true;
}

// ------------------------------------------------------------------ move chooser
const L = {}, DP = {};
// Perceived on-ball defender in the handler's ball-hand frame: {d, fwd, side, def} or null.
export function readDefender(g, p, def, prof, F) {
  if (!def) return null;
  const dp = see(def, prof.offReadMs, DP);
  toLocal(F, dp.x - p.x, dp.z - p.z, L);
  return { def, d: Math.hypot(dp.x - p.x, dp.z - p.z), fwd: L.fwd, side: L.side, vx: dp.vx, vz: dp.vz };
}

const hndOf = (p) => (p.r.hnd ?? p.r.ovr ?? 70);
// Probability a handler with a defender squared up starts a move on this decision (AI §8: the Shot
// Diet's iso branch; tier and handle raise it).
export function moveRate(p, prof) {
  return clamp(HANDLE.RATE0 + HANDLE.RATE_TIER * prof.tier + HANDLE.RATE_HND * (hndOf(p) - 70), HANDLE.RATE_MIN, HANDLE.RATE_MAX);
}

// Which move beats the perceived defender. ctx: {spd, toward, rimD, v3, chain}. Returns
// {id, sign, then} (then: 'drive' | 'shoot' | null) or null when no move helps.
export function pickMove(g, p, prof, rd, ctx) {
  if (!rd || rd.d > HANDLE.READ_R || rd.fwd < HANDLE.FRONT) return null;
  const hnd = hndOf(p), three = p.r.three ?? 70, r = g.rng();
  const ai = p.ai, now = g.tickN / 60;
  const big = p.slot >= 3;
  const ballSide = rd.side > HANDLE.SHADE, offSide = rd.side < -HANDLE.SHADE;
  // Rewind Step into the jumper: a shooter just outside the arc with a defender up on him
  if (ctx.v3 && !ctx.chain && three >= HANDLE.STEPBACK_THREE && ctx.rimD > HANDLE.STEPBACK_R[0] && ctx.rimD < HANDLE.STEPBACK_R[1]
    && rd.d < HANDLE.STEPBACK_D && ctx.spd < 3.5 && r < HANDLE.STEPBACK_P) return { id: ctx.spd > 3.0 ? 'snatch' : 'stepback', sign: 0, then: 'shoot' };
  // Feel-Out: standing handler sizes up before attacking (never twice inside SIZEUP_GAP)
  if (ctx.v3 && ctx.spd < MOVES.sizeup.maxSpd && !ctx.chain && hnd >= HANDLE.SIZEUP_HND && now - (ai.sizeupT ?? -99) > HANDLE.SIZEUP_GAP && r < HANDLE.SIZEUP_P) {
    ai.sizeupT = now;
    return { id: 'sizeup', sign: 0, then: 'chain' };
  }
  let id;
  if (ballSide) id = hnd >= HANDLE.BTB_HND && rd.d < 1.3 && r < 0.4 ? 'btb' : ctx.spd < 2.0 && r < 0.5 ? 'btl' : 'cross';
  else if (offSide) id = r < 0.5 ? 'inout' : 'hesi';
  else if (ctx.spd >= HANDLE.HESI_SPD && r < 0.45) id = 'hesi';
  else if ((big || hnd < 60) && rd.d < 1.4 && r < 0.6) id = r < 0.3 ? 'halfspin' : 'spin';
  else id = r < 0.5 ? 'cross' : 'btl';
  // spin away from the defender's side: defender toward the ball hand → sweep to the off hand
  const sign = rd.side >= 0 ? -1 : 1;
  // a v2 server knows two moves: any flick is its crossover, X its spin (no Burst, no chains)
  if (!ctx.v3) return { id: id === 'spin' || id === 'halfspin' ? 'spin' : 'cross', sign, then: 'drive' };
  // Breakaway (RT): at speed, with a charge to spare, never more than ESC_RUN in a row
  const escable = MOVES[id + '_esc'];
  if (escable && ctx.spd >= HANDLE.ESC_SPD && (p.burst ?? GP.BURST.MAX) >= HANDLE.ESC_MIN_BURST && (ai.escRun || 0) < HANDLE.ESC_RUN && g.rng() < HANDLE.ESC_P) id += '_esc';
  return { id, sign, then: 'drive' };
}

// Start the chosen move: gesture + bookkeeping (Breakaway run, chain intent).
export function startMove(g, p, mv, v3) {
  const gest = gestureFor(mv.id, mv.sign, v3);
  if (!gest) return false;
  const lat = mv.id.startsWith('cross') || mv.id.startsWith('btl') || mv.id.startsWith('btb') ? -1 : mv.id.startsWith('spin') || mv.id.startsWith('halfspin') ? mv.sign : 0;
  startGesture(p, gest, v3 ? 0 : lat);
  const ai = p.ai;
  ai.escRun = MOVES[mv.id] && MOVES[mv.id].esc ? (ai.escRun || 0) + 1 : 0;
  ai.lastMoveT = g.tickN;
  ai.moveThen = mv.then;
  ai.chainLeft = !v3 ? 0 : mv.then === 'chain' ? 1 : (hndOf(p) >= HANDLE.CHAIN_HND && g.rng() < HANDLE.CHAIN_P ? 1 : 0);
  g.tb && g.tb[p.side] && g.tb[p.side].stats && (g.tb[p.side].stats.moves = (g.tb[p.side].stats.moves || 0) + 1);
  return true;
}

// Progress of the running move (u = t / dur) and its table entry, from the v3 FSM (p.mv) or v2 (p.move).
export function moveProgress(p) {
  const mv = p.mv || p.move;
  if (!mv || !(mv.dur > 0)) return null;
  const id = mv.id || (mv.kind === 'crossover' ? 'cross' : mv.kind);
  return { u: mv.t / mv.dur, t: mv.t, dur: mv.dur, def: MOVES[id] || null, id };
}

// Is a gesture sent now early enough to land in the branch window (the server buffers inputs up to
// BUFFER_MS before it opens)?
export function inBranch(p) {
  const m = moveProgress(p);
  if (!m || !m.def || m.def.branchOpen == null) return false;
  return m.t * 1000 >= m.def.branchOpen * m.dur * 1000 - ST.BUFFER_MS + HANDLE.BUFFER_SAFETY_MS;
}
export function inShotWindow(p) {
  const m = moveProgress(p);
  if (!m || !m.def || m.def.shotOpen == null) return false;
  return m.u >= m.def.shotOpen;
}
export const rimD = rimDist;
