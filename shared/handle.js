// Handle Stick, move FSM, ball hand and the ball-handler frame (package A; GP §6–§8.6, R6, R21, R22).
//
// Pure and deterministic: the authoritative server and the client Predictor run exactly this code on
// the same inputs, so an unchallenged own move/shot prediction equals the server bit for bit. No
// Math.random — every roll (Freeze & Drop, ball loss) is the server's, through the pure probability
// functions at the end of this file.
//
// Per input frame of a ball handler (server game.js applyInput and Predictor.advance, same order):
//   g   = stickStep(p, inp, sctx)                 Handle Stick recognizer (every human body, every frame)
//   out = handlerStep(p, inp, prevBits, g, hctx)  gestures/buttons → moves, shots, pump fakes, cancels,
//                                                 Hip Tuck, the move FSM's own motion (moveTick)
//   (state 'move' skips locomotion; 'shoot'/'fake' run it locked — isLockedState)
// Server-only afterwards: the Freeze & Drop roll when out.ev has MOVE_EV.freeze, the collision
// ball-loss check on MOVE_EV.collide, the release grade (C: shot.release with out.release), events.
//
// Body fields used (created on first use): hand 'R'|'L', dribble 'triple'|'live'|'dead', stick
// (HandleStick), mv (= move: running move, mv.buf = buffered input), mvLast, boostT, shot, fake, fakeEndS,
// ltDown, breakawayTimes, gas/tank/burst (movement.js). feelSave/feelLoad snapshot all of them.
import { GP, MOVES, SHOTS, DT, PAD, PLAYER_GRAVITY, COURT, ANIM, FLAG, animKeyFor, isThree, HOOK_RANGE } from './constants.js';
import { shotSetup, shotRatingKey } from './release.js';

const S = GP.STICK, SH = GP.SHOT, L = GP.LOCO, BU = GP.BURST, GS = GP.GAS;
const R2D = 180 / Math.PI, D2R = Math.PI / 180;
const FRAME_MS = 1000 * DT;
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const lerp = (a, b, t) => a + (b - a) * t;
const wrapDeg = (a) => { a %= 360; return a > 180 ? a - 360 : a < -180 ? a + 360 : a; };
const wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a));
const msBetween = (seqA, msA, seqB, msB) => (seqB - seqA) * FRAME_MS + ((msB | 0) - (msA | 0));

// ------------------------------------------------------------------------------------------------
// Sectors and gestures (GP §7.2)
// ------------------------------------------------------------------------------------------------
// Hand-local angle (deg from F = toward the rim, positive toward the ball hand) → sector.
export const SECTORS = Object.freeze(['F', 'FB', 'B', 'KB', 'K', 'KO', 'O', 'FO']);
export const SECTOR_DEG = Object.freeze({ F: 0, FB: 45, B: 90, KB: 135, K: 180, KO: -135, O: -90, FO: -45 });
export const GESTURES = Object.freeze(['FLICK', 'ROCK', 'HOLD', 'HOLD_END', 'ROTATE', 'SWING_START', 'SWING_PUSH', 'SWING_TOP']);
const ST_IDLE = 0, ST_OUT = 1, ST_HOLD = 2, ST_SPENT = 3, ST_GAP = 4, ST_SWING = 5;

function sectorOf(ang, last) {
  if (last >= 0 && Math.abs(wrapDeg(ang - last * 45)) <= 22.5 + S.HYST_DEG) return last;
  return ((Math.round(ang / 45) % 8) + 8) % 8;
}
// Hand-local side the stick ended on: +1 ball side, −1 off side, 0 front/back.
const endSideOf = (ang) => { const s = Math.sin(ang * D2R); return s > 0.38 ? 1 : s < -0.38 ? -1 : 0; };
const latSideOf = (sec) => (sec === 2 ? 1 : sec === 6 ? -1 : 0); // B = ball side +1, O = off side −1

// Attack frame: f = unit vector from (x, z) to the rim at (hx, 0).
export function attackFrame(x, z, hx, out = {}) {
  const dx = hx - x, dz = -z, d = Math.hypot(dx, dz);
  if (d > 1e-6) { out.fx = dx / d; out.fz = dz / d; } else { out.fx = Math.sign(hx) || 1; out.fz = 0; }
  return out;
}
// Ball-hand vector of attack frame (fx, fz): toward the ball hand. left = (fz, −fx) (CONTRACT §1).
const handVecX = (fx, fz, hand) => (hand === 'L' ? fz : -fz);
const handVecZ = (fx, fz, hand) => (hand === 'L' ? -fx : fx);

// Handle Stick recognizer (GP §7.2), one per body, fed one sample per input frame. Holds only
// numbers (save()/load() for the Predictor's rewind).
//   update(rx, rz, frame, sprint, digital, attack, hand, stickShot, hasBall)  (GP §16.2 shape), or
//   update({rx, rz, sprint, digital, fx, fz, hand, stickShot, hasBall})
// rx, rz: right stick in world space; attack: {x, z} or {fx, fz} unit vector to the rim.
// Returns a gesture {type, dir, sec, rate, full, sign, ep, up, rock, side, age, endSide, t0, tick} or null.
//   FLICK      out and back within FLICK_TICKS (analog: emitted on the return; keyboard: on the press)
//   ROCK       a lateral (B / O) flick opposite to the previous one within ROCK_TICKS (Feel-Out beat
//              when standing; moveFor treats it as the plain flick at speed)
//   HOLD       held ≥ HOLD_TICKS without sweeping (keyboard: only B, as an upgrade of the press flick)
//   HOLD_END   a HOLD released
//   ROTATE     sweep ≥ ROT_HALF (half) / ≥ ROT_FULL (full); sign +1 = sweeping toward the ball hand
//   SWING_*    Swing Shot (§8.5): START (K held ≥ SWING_TICKS), PUSH (leaves the bottom), TOP (stroke end)
// `ep` numbers the stick episode (OUT entry); `up` marks a keyboard upgrade of that episode's flick.
export class HandleStick {
  constructor() { this.reset(); }
  reset() {
    this.st = ST_IDLE; this.age = 0; this.dir0 = 0; this.sweep = 0; this.lastAng = 0; this.lastSec = -1;
    this.t03 = -1; this.t09 = -1; this.tOut = 0; this.tick = 0; this.ep = 0; this.gap = 0; this.dig = 0;
    this.pushTick = -1; this.lastLatTick = -1e6; this.lastLatSide = 0; this.swingT0 = 0;
  }
  static get N() { return 17; }
  save(out) {
    const a = out || new Array(17);
    a[0] = this.st; a[1] = this.age; a[2] = this.dir0; a[3] = this.sweep; a[4] = this.lastAng; a[5] = this.lastSec;
    a[6] = this.t03; a[7] = this.t09; a[8] = this.tOut; a[9] = this.tick; a[10] = this.ep; a[11] = this.gap; a[12] = this.dig;
    a[13] = this.pushTick; a[14] = this.lastLatTick; a[15] = this.lastLatSide; a[16] = this.swingT0;
    return a;
  }
  load(a) {
    if (!a) { this.reset(); return this; }
    this.st = a[0]; this.age = a[1]; this.dir0 = a[2]; this.sweep = a[3]; this.lastAng = a[4]; this.lastSec = a[5];
    this.t03 = a[6]; this.t09 = a[7]; this.tOut = a[8]; this.tick = a[9]; this.ep = a[10]; this.gap = a[11]; this.dig = a[12];
    this.pushTick = a[13]; this.lastLatTick = a[14]; this.lastLatSide = a[15]; this.swingT0 = a[16];
    return this;
  }

  update(rx, rz, frame, sprint, digital, attack, hand, stickShot, hasBall) {
    if (rx && typeof rx === 'object') {
      const o = rx;
      return this.step(+o.rx || 0, +o.rz || 0, !!o.sprint, !!o.digital, o.fx ?? (o.attack && (o.attack.fx ?? o.attack.x)), o.fz ?? (o.attack && (o.attack.fz ?? o.attack.z)), o.hand, !!o.stickShot, o.hasBall !== false);
    }
    // attack frame: the `attack` argument, or an {x, z} / {fx, fz} object passed as `frame`
    const A = attack && typeof attack === 'object' ? attack : frame && typeof frame === 'object' ? frame : null;
    const ax = A ? (A.fx ?? A.x) : 1, az = A ? (A.fz ?? A.z) : 0;
    return this.step(+rx || 0, +rz || 0, !!sprint, !!digital, ax, az, hand, !!stickShot, hasBall !== false);
  }

  step(rx, rz, sprint, digital, fx, fz, hand, stickShot, hasBall) {
    this.tick++;
    let fl = Math.hypot(fx || 0, fz || 0);
    if (!(fl > 1e-9)) { fx = 1; fz = 0; fl = 1; }
    fx /= fl; fz /= fl;
    const mag = Math.hypot(rx, rz);
    const hvx = handVecX(fx, fz, hand), hvz = handVecZ(fx, fz, hand);
    const fwd = rx * fx + rz * fz, side = rx * hvx + rz * hvz;
    const ang = mag > 1e-9 ? Math.atan2(side, fwd) * R2D : this.lastAng;
    // stick-speed rate: ticks from 0.3 to 0.9 magnitude
    if (mag < 0.3) { this.t03 = -1; this.t09 = -1; } else {
      if (this.t03 < 0) this.t03 = this.tick;
      if (mag >= 0.9 && this.t09 < 0) this.t09 = this.tick;
    }
    if (mag >= S.DEAD) this.lastSec = sectorOf(ang, this.lastSec); else if (this.st === ST_IDLE) this.lastSec = -1;
    let g = null;
    switch (this.st) {
      case ST_IDLE:
        if (mag >= S.OUT) g = this.enterOut(ang, digital);
        break;
      case ST_GAP: {
        this.gap++;
        if (mag >= S.OUT) {
          const d = Math.abs(wrapDeg(ang - this.lastAng));
          // an adjacent key (≤ 90°; + half a sector for the attack frame turning under the body)
          if (d > 22.5 && d <= 112.5 && this.age + this.gap <= S.ROT_TICKS_DIG) {
            // next key of a keyboard rotation: the episode continues
            this.age += this.gap; this.gap = 0; this.st = ST_OUT;
            this.sweep += wrapDeg(ang - this.lastAng); this.lastAng = ang;
            g = this.checkRotate(true);
          } else {
            g = this.endEpisode();
            const g2 = this.enterOut(ang, digital);
            if (!g) g = g2;
          }
        } else if (this.gap > S.DIGITAL_GAP) g = this.endEpisode();
        break;
      }
      case ST_OUT: {
        this.age++;
        if (mag >= S.SWEEP_MAG) { this.sweep += wrapDeg(ang - this.lastAng); this.lastAng = ang; }
        const dig = this.dig === 1;
        g = this.checkRotate(dig);
        if (g) break;
        if (this.age >= S.HOLD_TICKS && Math.abs(this.sweep) < 45 && mag >= S.BACK) {
          if (!dig || this.dir0 === 2) g = this.gesture('HOLD', { up: dig });
          this.st = ST_HOLD;
          break;
        }
        if (this.dir0 === 4 && this.age >= S.SWING_TICKS && stickShot && hasBall && !sprint && mag >= S.BACK) {
          this.st = ST_SWING; this.pushTick = -1; this.swingT0 = this.tOut;
          g = this.gesture('SWING_START', {});
          break;
        }
        if (mag < S.BACK) {
          if (dig) { this.st = ST_GAP; this.gap = 0; break; }
          this.st = ST_IDLE;
          if (this.age <= S.FLICK_TICKS) {
            if (Math.abs(this.sweep) >= S.ROT_HALF) g = this.gesture('ROTATE', { full: false, sign: Math.sign(this.sweep) });
            else g = this.flick();
          }
        }
        break;
      }
      case ST_HOLD:
        if (mag < S.BACK) { this.st = ST_IDLE; if (this.dig !== 1 || this.dir0 === 2) g = this.gesture('HOLD_END', {}); }
        break;
      case ST_SWING: {
        if (this.pushTick < 0) {
          if (fwd > SH.SWING.push * Math.max(mag, 1e-9) || mag < S.BACK) { this.pushTick = this.tick; g = this.gesture('SWING_PUSH', {}); }
        } else {
          const stroke = this.tick - this.pushTick;
          if (fwd > SH.SWING.top) { this.st = ST_SPENT; g = this.gesture('SWING_TOP', { stroke }); }
          else if (mag < S.BACK || stroke * FRAME_MS >= SH.SWING.maxStrokeMs) { this.st = mag < S.BACK ? ST_IDLE : ST_SPENT; g = this.gesture('SWING_TOP', { stroke: -1 }); }
        }
        break;
      }
      case ST_SPENT:
        if (mag < S.BACK) this.st = ST_IDLE;
        break;
      default: this.st = ST_IDLE;
    }
    return g;
  }

  enterOut(ang, digital) {
    this.st = ST_OUT; this.age = 0; this.sweep = 0; this.lastAng = ang; this.tOut = this.tick; this.ep++;
    this.dir0 = sectorOf(ang, this.lastSec); this.lastSec = this.dir0;
    this.dig = digital ? 1 : 0;
    return digital ? this.flick() : null;
  }
  // Keyboard episode end (the gap ran out): a half rotation is emitted now as an upgrade.
  endEpisode() {
    const sw = Math.abs(this.sweep);
    this.st = ST_IDLE;
    if (sw >= S.ROT_HALF && sw < S.ROT_FULL_DIG && this.age <= S.ROT_TICKS_DIG) return this.gesture('ROTATE', { full: false, sign: Math.sign(this.sweep), up: true });
    return null;
  }
  checkRotate(dig) {
    const full = dig ? S.ROT_FULL_DIG : S.ROT_FULL, ticks = dig ? S.ROT_TICKS_DIG : S.ROT_TICKS;
    if (Math.abs(this.sweep) >= full && this.age <= ticks) {
      this.st = ST_SPENT;
      return this.gesture('ROTATE', { full: true, sign: Math.sign(this.sweep), up: dig });
    }
    return null;
  }
  flick() {
    let rate = 1;
    if (this.dig !== 1) {
      const t1 = this.t09 >= 0 ? this.t09 : this.tOut;
      const n = this.t03 >= 0 ? Math.max(0, t1 - this.t03) : S.RATE_MID[0];
      rate = n <= S.RATE_FAST[0] ? S.RATE_FAST[1] : n <= S.RATE_MID[0] ? S.RATE_MID[1] : S.RATE_SLOW;
    }
    const side = latSideOf(this.dir0);
    let rock = false;
    if (side !== 0) {
      rock = this.lastLatSide === -side && this.tick - this.lastLatTick <= S.ROCK_TICKS;
      this.lastLatSide = side; this.lastLatTick = this.tick;
    }
    return this.gesture(rock ? 'ROCK' : 'FLICK', { rate, rock, side });
  }
  gesture(type, o) {
    return {
      type, dir: SECTORS[this.dir0], sec: this.dir0, rate: o.rate ?? 1, full: !!o.full, sign: o.sign || 0, ep: this.ep,
      up: !!o.up, rock: !!o.rock, side: o.side ?? latSideOf(this.dir0), age: this.age, stroke: o.stroke ?? 0, t0: this.tOut, tick: this.tick,
      endSide: endSideOf(this.lastAng),
    };
  }
}

// ------------------------------------------------------------------------------------------------
// Moves (GP §7.3–7.4). The motion, durations, hand swaps, chaining and exit rules are the same as
// server/sim/moves.js (package C) so a server on either code path and the Predictor agree; one
// source once moves.js calls these (requests.md [A → C]).
// ------------------------------------------------------------------------------------------------
// Through Step out of a pump fake (GP §8.6): a 0.9 m hop at the rim, the dribble stays dead.
export const THROUGH_MOVE = Object.freeze({
  name: 'Through Step', dur: S.THROUGH.dur, latDisp: 0, fwd: Object.freeze({ k: 'm', v: S.THROUGH.d }), handAfter: 'same',
  branchOpen: null, shotOpen: null, animKey: 'hopstep',
});
export const moveDef = (id) => (id === 'through' ? THROUGH_MOVE : MOVES[id] || null);
// FLICK sector → move (GP §7.3; KB reads as the Rewind Step, the nearest back gesture)
export const FLICK_MOVE = Object.freeze({ F: 'inout', FB: 'inout', B: 'hesi', KB: 'stepback', K: 'stepback', KO: 'btb', O: 'btl', FO: 'cross' });
const LATERAL = new Set(['cross', 'btl', 'btb', 'inout', 'halfspin', 'spin', 'sizeup']);
const TURN_EXIT = new Set(['cross', 'btl', 'btb', 'spin']);
const smooth = (t) => { const x = clamp(t, 0, 1); return x * x * (3 - 2 * x); };

// Gesture (FLICK / HOLD / ROTATE / ROCK object), 'spin' (X key), 'tuck' (LT tap) or a MOVES id →
// MOVES id, or null (GP §7.3). ctx: {sprint (RT held), spd (= v0, speed now), dribble}. RT picks the
// Breakaway; RT + a back flick above 3 m/s is the Snatchback. A ROCK at speed is the plain flick.
export function moveFor(g, ctx = {}) {
  if (!g || ctx.dribble === 'dead') return null;
  const v0 = ctx.v0 ?? ctx.spd ?? 0, esc = !!ctx.sprint;
  let id = null;
  if (typeof g === 'string') id = g === 'SPIN' ? 'spin' : g === 'TUCK' ? 'tuck' : MOVES[g] ? g : null;
  else if (g.type === 'FLICK') id = FLICK_MOVE[g.dir] || null;
  else if (g.type === 'ROCK') id = v0 < MOVES.sizeup.maxSpd ? 'sizeup' : FLICK_MOVE[g.dir] || null;
  else if (g.type === 'HOLD') id = g.dir === 'B' ? 'hesihold' : g.dir === 'F' || g.dir === 'FB' ? 'inout' : null;
  else if (g.type === 'ROTATE') id = g.full ? 'spin' : 'halfspin';
  if (!id) return null;
  if (id.endsWith('_esc') || id === 'snatch') return id === 'snatch' && v0 <= MOVES.snatch.minV0 ? 'stepback' : id;
  if (esc && id === 'stepback') return v0 > MOVES.snatch.minV0 ? 'snatch' : 'stepback';
  if (esc && MOVES[`${id}_esc`]) return `${id}_esc`;
  if (id === 'sizeup' && v0 >= MOVES.sizeup.maxSpd) return null;
  return id;
}

// Forward + lateral velocity of a running move at progress u (GP §7.4): the forward profile runs
// along the start heading (fx, fz), the lateral sin bump toward (lx, lz) (unit, signed). mv = {id,
// dur, v0, fx, fz, lx, lz, latScale} — or {hdg0, latSign} (+1 = the body's left) without fx…lz.
// Writes out.x, out.z (m/s). R7: animation root motion samples this same function.
export function moveVelocity(mv, u, out = { x: 0, z: 0 }) {
  const M = moveDef(mv.id) || mv.def;
  if (!M) { out.x = out.z = out.vx = out.vz = 0; return out; }
  const dur = mv.dur > 1e-9 ? mv.dur : 1e-9, t = u * dur;
  let f = 0;
  const F = M.fwd, v0 = mv.v0 || 0;
  if (F.k === 'v0') f = F.v * v0;
  else if (F.k === 'decel') f = v0 * lerp(1, F.v, smooth(u / 0.45));
  else if (F.k === 'stop') f = v0 * Math.max(0, 1 - u / 0.25);
  else if (F.k === 'm') {
    if (M.hop) { const hop = M.hop * (dur / M.dur); f = t < hop ? (F.v * Math.PI / (2 * hop)) * Math.sin(Math.PI * t / hop) : 0; }
    else f = (F.v * Math.PI / (2 * dur)) * Math.sin(Math.PI * u);
  }
  const Ld = (M.latDisp || 0) * (mv.latScale ?? 1);
  const lat = M.latReturn ? (Ld * Math.PI / dur) * Math.sin(2 * Math.PI * u) : (Ld * Math.PI / (2 * dur)) * Math.sin(Math.PI * u);
  let fx = mv.fx, fz = mv.fz, lx = mv.lx, lz = mv.lz;
  if (fx == null) { fx = Math.sin(mv.hdg0 || 0); fz = Math.cos(mv.hdg0 || 0); }
  if (lx == null) { const s = mv.latSign ?? 1; lx = fz * s; lz = -fx * s; }
  out.x = fx * f + lx * lat; out.z = fz * f + lz * lat;
  out.vx = out.x; out.vz = out.z; // the same velocity under the {vx, vz} names (F's bake harness)
  return out;
}

function paceMulOf(pace) {
  const P = GP.PACE;
  return P.BASE + P.K * (pace == null || !Number.isFinite(+pace) ? P.DEFAULT : clamp(+pace, 0, 100));
}
function ratingOf(p, key) {
  const r = p.r;
  if (r && Number.isFinite(r[key])) return r[key];
  const h = p.height || 2.0, t = clamp((h - 1.85) / 0.35, 0, 1), ovr = r?.ovr ?? 75, speed = r?.speed ?? 75;
  if (key === 'hnd') return Math.round(clamp(ovr + 18 - 40 * t + 0.2 * (speed - 70), 35, 99));
  if (key === 'sta') return Math.round(clamp(70 + 0.2 * (ovr - 70), 50, 95));
  if (key === 'speed') return speed;
  return 75;
}
// = movement.js gasSpend (amount ≥ 0)
function gasCost(p, amount) {
  if (!(amount > 0)) return;
  if (p.tank == null || !Number.isFinite(p.tank)) p.tank = 1;
  if (p.gas == null || !Number.isFinite(p.gas)) p.gas = p.stamina ?? 1;
  const sm = GS.STA_MUL[0] - GS.STA_MUL[1] * ratingOf(p, 'sta') / 99;
  p.gas = clamp(p.gas - amount * sm, 0, p.tank);
  p.stamina = p.gas;
}
// = movement.js breakawayBurst
function chainBurst(p, nowS) {
  let t = p.breakawayTimes;
  if (!Array.isArray(t) || t.length !== BU.CHAIN_N) t = p.breakawayTimes = new Array(BU.CHAIN_N).fill(-1e9);
  for (let i = 0; i < t.length - 1; i++) t[i] = t[i + 1];
  t[t.length - 1] = nowS;
  if (nowS - t[0] > BU.CHAIN_S + 1e-9) return false;
  for (let i = 0; i < t.length; i++) t[i] = -1e9;
  if (p.burst == null) p.burst = BU.MAX;
  if (p.burst <= 0) return false;
  p.burst = Math.max(0, p.burst - 1);
  return true;
}

// Effective duration of move `id` for body p (GP §7.3 "Rate"): dur / (stick rate · handle rate) /
// pace; held moves keep their table length (their maximum).
export function moveDuration(id, p, rate = 1, pace) {
  const M = moveDef(id);
  if (!M) return 0;
  const hnd = ratingOf(p, 'hnd');
  const stickRate = clamp(rate ?? 1, S.RATE_SLOW, S.RATE_FAST[1]);
  const hndRate = clamp(0.9 + 0.2 * (hnd - 50) / 49, S.RATE_HND[0], S.RATE_HND[1]);
  let base = M.dur;
  if (id === 'sizeup' && M.durHnd) { const [h0, d0, h1, d1] = M.durHnd; base = lerp(d0, d1, clamp((hnd - h0) / (h1 - h0), 0, 1)); }
  if (base == null) base = S.ARMBAR_MAX_S ?? 30;
  if (id === 'through') return base / paceMulOf(pace);
  return M.held ? base : base / (stickRate * hndRate) / paceMulOf(pace);
}

// Start move `id` on body p (GP §7.4). ctx: {nowS (game seconds: input seq·DT / tick·DT), hx (rim
// x), pace, rate (stick-speed rate), sign (rotation sign, +1 = toward the body's left), defender
// ({x, z} nearest, for an unsigned Twirl's side and the Arm Bar's far hand), ep (stick episode), seq}.
// prev = the move this one chains out of (or null). Returns {id, animKey, side ('L'|'R'), esc,
// burst, chainN, handTo, dur} or null.
export function startMove(p, id, ctx = {}, prev = null) {
  const M = moveDef(id);
  if (!M) return null;
  const hx = Number.isFinite(ctx.hx) ? ctx.hx : 12.6;
  const sp = Math.hypot(p.vx || 0, p.vz || 0);
  const v0 = id === 'through' ? 0 : prev ? Math.max(sp, prev.v0 * 0.85) : sp;
  const hdg0 = id === 'through' ? Math.atan2(hx - p.x, -p.z) : sp > S.STAND_SPD ? Math.atan2(p.vx, p.vz) : prev ? prev.hdg0 : Math.atan2(hx - p.x, -p.z);
  const fx = Math.sin(hdg0), fz = Math.cos(hdg0);
  const leftx = fz, leftz = -fx;
  const hand = p.hand === 'L' ? 'L' : 'R';
  // lateral direction (+1 = the body's left): toward the off hand; Twirls by rotation sign, else away
  // from the nearest defender
  let latSign = hand === 'R' ? 1 : -1;
  const d = ctx.defender;
  if (M.arc) {
    if (ctx.sign) latSign = ctx.sign > 0 ? 1 : -1;
    else if (d) latSign = ((d.x - p.x) * leftx + (d.z - p.z) * leftz) > 0 ? -1 : 1;
  }
  let lx = leftx * latSign, lz = leftz * latSign;
  // stay in bounds: Twirls flip, the rest shorten their cut
  const fwdDisp = M.fwd.k === 'm' ? M.fwd.v : M.fwd.k === 'v0' ? M.fwd.v * v0 * (M.dur || 0) : 0;
  let latScale = 1;
  const inside = (s) => { const ex = p.x + lx * M.latDisp * s + fx * fwdDisp, ez = p.z + lz * M.latDisp * s + fz * fwdDisp; return Math.abs(ex) <= COURT.HALF_L - 0.3 && Math.abs(ez) <= COURT.HALF_W - 0.3; };
  if (M.latDisp > 0 && !inside(1)) {
    if (M.arc) { lx = -lx; lz = -lz; latSign = -latSign; }
    else { latScale = 0; for (let s = 0.9; s > 0; s -= 0.1) if (inside(s)) { latScale = s; break; } }
  }
  const hnd = ratingOf(p, 'hnd');
  const stickRate = clamp(ctx.rate ?? 1, S.RATE_SLOW, S.RATE_FAST[1]);
  const hndRate = clamp(0.9 + 0.2 * (hnd - 50) / 49, S.RATE_HND[0], S.RATE_HND[1]);
  const dur = moveDuration(id, p, stickRate, ctx.pace);
  let handTo = hand;
  if (M.handAfter === 'swap') handTo = hand === 'R' ? 'L' : 'R';
  else if (M.handAfter === 'far' && d) handTo = ((d.x - p.x) * leftx + (d.z - p.z) * leftz) > 0 ? 'R' : 'L';
  const pm = prev ? moveDef(prev.id) : null;
  const prevLat = pm && pm.latDisp > 0 ? prev.latSign : 0;
  const nowS = Number.isFinite(ctx.nowS) ? ctx.nowS : 0;
  const mv = {
    v3: true, id, kind: id, t: 0, dur, v0, hdg0, fx, fz, lx, lz, latSign, latScale, esc: !!M.esc,
    chainN: prev ? prev.chainN + 1 : 0, prevRead: prev ? !!prev.read : false, read: false, checked: false, hit: [],
    handFrom: hand, handTo, swapped: false, held: !!M.held, holdEnd: false, buf: null, misdir: false, cut: false,
    rate: stickRate * hndRate, startS: nowS, ep: ctx.ep ?? -1, seq: ctx.seq | 0,
  };
  if (id === 'through') mv.def = THROUGH_MOVE;
  p.mv = mv; p.move = mv;
  p.state = 'move';
  if (id !== 'through') p.dribble = 'live';
  if (id !== 'tuck' && id !== 'armbar' && id !== 'through') gasCost(p, Math.abs(M.esc ? GS.BREAKAWAY : GS.PROBE));
  const burst = id !== 'through' && (M.esc || (prevLat !== 0 && M.latDisp > 0 && latSign === -prevLat)) ? chainBurst(p, nowS) : false;
  const key = handTo !== hand && M.animKeySwap ? M.animKeySwap : M.animKey;
  return { id, animKey: key ? ANIM[key] ?? 0 : 0, side: latSign > 0 ? 'L' : 'R', esc: !!M.esc, burst, chainN: mv.chainN, handTo, dur };
}

// Move FSM events (bitmask) from moveTick / endMove.
export const MOVE_EV = Object.freeze({ freeze: 1, handSwap: 2, end: 4, boost: 8, collide: 16, buffer: 32 });

// One frame of a running move (server: once per tick; the Predictor per input frame — the same with
// one input per tick): root motion, the hand swap at u = 0.5, the Freeze check flag at FREEZE_U
// (moves with freezeCheck), `collide` each tick (server: collision ball-loss check), `buffer` when a
// buffered input's window opened (the caller fires it), and the exit at u = 1. Held moves (Hesi
// Hold, Arm Bar) stop and last until released (endHeld) or their maximum. ctx.holdLive: the Arm Bar
// is still held this frame. Returns MOVE_EV bits.
const VEL = { x: 0, z: 0 };
export function moveTick(p, dt = DT, ctx = {}) {
  const mv = p.mv;
  if (!mv || p.state !== 'move') return 0;
  const M = moveDef(mv.id) || mv.def;
  mv.t += dt;
  let ev = 0;
  if (mv.held) {
    const live = !mv.holdEnd && mv.t < mv.dur && (mv.id !== 'armbar' || ctx.holdLive !== false);
    if (M.fwd.k === 'v0') { p.vx = mv.fx * M.fwd.v * mv.v0; p.vz = mv.fz * M.fwd.v * mv.v0; }
    else { p.vx *= 0.8; p.vz *= 0.8; }
    p.x += p.vx * dt; p.z += p.vz * dt;
    p.spd = Math.hypot(p.vx, p.vz);
    if (!live) ev |= endHeld(p);
    return ev;
  }
  const u = Math.min(1, mv.t / mv.dur);
  moveVelocity(mv, u, VEL);
  p.vx = VEL.x; p.vz = VEL.z;
  p.x += p.vx * dt; p.z += p.vz * dt;
  p.spd = Math.hypot(p.vx, p.vz);
  if (p.spd > 0.05) p.hdg = Math.atan2(p.vx, p.vz);
  if (!mv.swapped && u >= 0.5) { mv.swapped = true; if (p.hand !== mv.handTo) ev |= MOVE_EV.handSwap; p.hand = mv.handTo; }
  if (mv.def) { if (u >= 1) ev |= exitMove(p, mv); return ev; }
  ev |= MOVE_EV.collide;
  if (!mv.checked && M.freezeCheck && u >= S.FREEZE_U) { mv.checked = true; ev |= MOVE_EV.freeze; }
  const buf = mv.buf;
  if (buf && mv.t + 1e-9 >= (buf.shot ? (M.shotOpen ?? 1) : (M.branchOpen ?? 1)) * mv.dur) return ev | MOVE_EV.buffer;
  if (u >= 1) ev |= exitMove(p, mv);
  return ev;
}

// A held move released (HOLD_END / LT up / its maximum): Hesi Hold explodes out of it (freeze check).
export function endHeld(p) {
  const mv = p.mv;
  if (!mv) return 0;
  mv.holdEnd = true;
  let ev = 0;
  if (mv.id === 'hesihold' && !mv.checked) { mv.checked = true; ev |= MOVE_EV.freeze; }
  return ev | exitMove(p, mv);
}

// Natural end of a move (GP §7.4 exit rule): the lateral moves leave 25° toward the cut at
// max(0.9·v0, 2.2) (Breakaways max(v0, 3.0)); Breakaways and the Hesi Hold start the exit boost
// (+10 %, +12 % at hnd ≥ 85, 0.4 s); the Hip Tuck walks out at ×0.75 for the rest of its 0.4 s.
export function exitMove(p, mv = p.mv) {
  if (!mv) return 0;
  const M = moveDef(mv.id) || mv.def;
  let ev = MOVE_EV.end;
  if (!mv.swapped) { mv.swapped = true; if (p.hand !== mv.handTo) ev |= MOVE_EV.handSwap; p.hand = mv.handTo; }
  p.mvLast = { id: mv.id, chainN: mv.chainN, endS: (mv.startS || 0) + mv.t, latSign: mv.latSign, read: !!mv.read };
  p.mv = null; p.move = null;
  p.state = 'free';
  const base = M.base || mv.id;
  let spd;
  if (mv.def) spd = 0;
  else if (mv.id === 'tuck' || mv.id === 'armbar') spd = M.fwd.v * mv.v0;
  else if (M.esc) spd = Math.max(mv.v0, S.EXIT_MIN_ESC);
  else if (mv.id === 'hesihold' || M.fwd.k === 'v0' || M.fwd.k === 'decel') spd = Math.max(0.9 * mv.v0, S.EXIT_MIN);
  else spd = Math.hypot(p.vx, p.vz);
  let hdg = mv.hdg0;
  if (TURN_EXIT.has(base)) hdg += mv.latSign * S.EXIT_TURN_DEG * D2R;
  if (spd > 0.05) {
    p.vx = Math.sin(hdg) * spd; p.vz = Math.cos(hdg) * spd;
    p.hdg = hdg; if (p.exitHdg != null) p.exitHdg = hdg;
  }
  p.spd = spd;
  if (p.mode === 'plant' || p.mode === 'hipturn') p.mode = 'run';
  if (mv.id === 'tuck' && M.fwd.t > mv.t) { p.slowT = M.fwd.t - mv.t; p.slowMul = M.fwd.v; }
  if (M.esc || mv.id === 'hesihold') {
    p.boostT = S.BOOST_T;
    p.boostMul = 1 + (ratingOf(p, 'hnd') >= S.ELITE_HND ? S.BOOST_ELITE : S.BOOST);
    ev |= MOVE_EV.boost;
  }
  return ev;
}

// End the running move now for a shot / pass (no exit motion): the hand swap counts once past u 0.5.
export function endMove(p, toShot = false) {
  const mv = p.mv;
  if (!mv) return 0;
  if (!mv.swapped && mv.handTo !== mv.handFrom && mv.t / mv.dur >= 0.5) p.hand = mv.handTo;
  p.mvLast = { id: mv.id, chainN: mv.chainN, endS: (mv.startS || 0) + mv.t, latSign: mv.latSign, read: !!mv.read };
  p.mv = null; p.move = null;
  if (!toShot) p.state = 'free';
  return MOVE_EV.end;
}

// LS cancel (GP §7.4): the LS flicked in the move's lateral direction after branchOpen ends it 30 %
// early. Run every input frame of a move (before the tick).
export function steerMove(p, inp) {
  const mv = p.mv;
  if (p.state !== 'move' || !mv || mv.held) return false;
  const M = moveDef(mv.id);
  if (!M || mv.cut || M.branchOpen == null || !(M.latDisp > 0)) return false;
  const mx = +inp.mx || 0, mz = +inp.mz || 0, m = Math.hypot(mx, mz);
  if (m < 0.8 || mv.t < M.branchOpen * mv.dur) return false;
  if ((mx * mv.lx + mz * mv.lz) / m < S.LS_CANCEL_DOT) return false;
  mv.cut = true;
  mv.dur = Math.max(mv.t + DT, mv.dur * (1 - S.LS_CANCEL));
  return true;
}

// A new move request while a move runs (GP §7.4). → 'start' (now, out of the branch window),
// 'mirror' (RT misdirection flipped the running Breakaway), 'buffer' (≤ 150 ms early: fires when the
// window opens), or null (too early: dropped). esc = RT held; g = the gesture (for misdirection).
export function chainMove(p, id, g, inp, esc, nowS) {
  const mv = p.mv, M = moveDef(mv.id);
  if (mv.def) return null;
  if (mv.held) return 'start';
  if (mv.esc && esc && !mv.misdir && mv.t <= S.MISDIRECT_S + 1e-9 && LATERAL.has(M.base || mv.id) && opposite(mv, g, inp)) {
    mv.lx = -mv.lx; mv.lz = -mv.lz; mv.latSign = -mv.latSign; mv.misdir = true;
    chainBurst(p, nowS);
    return 'mirror';
  }
  const open = M.branchOpen != null ? M.branchOpen * mv.dur : mv.dur;
  if (mv.t + 1e-9 >= open) return 'start';
  if (open - mv.t <= S.BUFFER_MS / 1000 + 1e-9) { mv.buf = { id, g: g ? { ...g } : null }; return 'buffer'; }
  return null;
}
function opposite(mv, g, inp) {
  const rx = +inp.rx || 0, rz = +inp.rz || 0, m = Math.hypot(rx, rz);
  if (m > 0.5) return (rx * mv.lx + rz * mv.lz) / m < -0.3;
  if (g && g.dir) return ['B', 'FB', 'KB'].includes(g.dir);
  return false;
}
// West press inside a move before its shot window: buffered if within 150 ms of it.
export function bufferShotIn(p) {
  const mv = p.mv, M = mv ? moveDef(mv.id) : null;
  if (!M || M.shotOpen == null) return false;
  const open = M.shotOpen * mv.dur;
  if (open - mv.t > S.BUFFER_MS / 1000 + 1e-9) return false;
  mv.buf = { shot: true };
  return true;
}
export const shotOpenIn = (p) => { const mv = p.mv, M = mv ? moveDef(mv.id) : null; return !!(M && M.shotOpen != null && mv.t + 1e-9 >= M.shotOpen * mv.dur); };

export const moveU = (p) => (p.mv && p.mv.dur > 0 ? Math.min(1, p.mv.t / p.mv.dur) : -1);
// Steal exposure of the running move (GP §7.3 exposure column), or 0.
export function moveExposure(p) {
  const mv = p.mv, m = mv ? moveDef(mv.id) : null;
  if (!m || !m.exposure) return 0;
  const u = mv.t / mv.dur;
  return u >= m.exposure[0] && u <= m.exposure[1] ? m.exposure[2] : 0;
}

// ------------------------------------------------------------------------------------------------
// Shot launchers and the press → release flow (GP §8.1, §8.2, §8.5, §8.6)
// ------------------------------------------------------------------------------------------------
// Which jumper a West press starts (GP §8.1). ctx: {spd, awaySpd (velocity component away from the
// rim, m/s), lsAway (LS · direction away from the rim, −1..1 … positive = away), dribble, quick
// (LT held at the catch, press ≤ 400 ms after it), fromStep (out of a stepback/snatch at shotOpen),
// post, d (to the rim), backcourt (shooter behind half court)}.
export function shotKind(ctx = {}) {
  const K = SH.KIND;
  if (ctx.backcourt || (ctx.d ?? 0) > K.heaveD) return 'heave';
  if (ctx.fromStep) return 'stepjump';
  if (ctx.post) return 'hook';
  const spd = ctx.spd ?? 0;
  if (ctx.quick && spd < K.quickSpd) return 'quick';
  if ((ctx.awaySpd ?? 0) > K.fadeAway || (ctx.lsAway ?? 0) > -K.fadeLs) return 'fade';
  if (spd >= K.setSpd && ctx.dribble !== 'dead' && ctx.dribble !== 'triple') return 'pullup';
  return 'set';
}

// Everything a West press needs to start a jumper, from the body and the input frame alone (so the
// server and the Predictor agree on kind and ideal). ctx: {hx (rim x), pace, jit (releaseJitter of
// the press), fromStep, quick, post, catchShift, P (Pressure at the press; server: real, client:
// estimate), human, tier, meterOff}. → shotSetup result + {d, three, rating}.
export function jumperSetup(p, inp, ctx = {}) {
  const hx = Number.isFinite(ctx.hx) ? ctx.hx : 12.6;
  const dx = hx - p.x, dz = -p.z, d = Math.hypot(dx, dz) || 1e-6, ux = dx / d, uz = dz / d;
  const vx = p.vx || 0, vz = p.vz || 0, spd = Math.hypot(vx, vz);
  const mx = +inp?.mx || 0, mz = +inp?.mz || 0, ml = Math.hypot(mx, mz);
  const kind = shotKind({
    spd, awaySpd: -(vx * ux + vz * uz), lsAway: ml > 0.3 ? -(mx * ux + mz * uz) / ml : 0, dribble: p.dribble,
    quick: !!ctx.quick, fromStep: !!ctx.fromStep, post: !!ctx.post && d < HOOK_RANGE, d, backcourt: p.x * Math.sign(hx) < 0,
  });
  const three = isThree(p.x, p.z, hx);
  const rk = shotRatingKey(d, three, kind);
  const rating = ratingOf(p, rk);
  const o = shotSetup({
    kind, pace: ctx.pace, gas: p.gas ?? 1, d, catchShift: ctx.catchShift || 0, burst: p.burst ?? BU.MAX, jitter: ctx.jit | 0,
    rating, three, P: ctx.P || 0, human: ctx.human !== false, tier: ctx.tier, meterOff: !!ctx.meterOff,
  });
  o.d = d; o.three = three; o.rating = rating;
  return o;
}

// Start a jumper (GP §8.2). ctx: {seq, ms (press sub-frame), kind (else shotKind from ctx), idealMs
// (the full ideal with jitter, from release.js shotIdealMs), idealBar (without jitter), jit, noDip,
// swing, hx}. Sets p.shot and p.state 'shoot'. Returns p.shot.
export function startShot(p, ctx) {
  const kind = SHOTS[ctx.kind] ? ctx.kind : 'set';
  const def = SHOTS[kind];
  let ideal = ctx.idealMs, bar = ctx.idealBar ?? ideal;
  if (ctx.noDip) { ideal += SH.FAKE_REPRESS; bar += SH.FAKE_REPRESS; }
  const take = Math.max(0, ideal - Math.min(def.takeoffMs, ideal));
  p.shot = {
    kind, pressSeq: ctx.seq | 0, pressMs: ctx.ms | 0, ideal, idealBar: bar, jit: ctx.jit | 0, takeoffAt: take,
    jumped: 0, fromLive: p.dribble === 'live' ? 1 : 0, swing: ctx.swing ? 1 : 0, released: 0, relSeq: -1, relMs: 0,
    pushSeq: -1, noDip: ctx.noDip ? 1 : 0,
    // the release window and Pressure at the press (the snapshot's sw reads them while the shot runs)
    w: Number.isFinite(ctx.w) ? ctx.w : null, P: Number.isFinite(ctx.P) ? ctx.P : 0,
  };
  if (p.mv) endMove(p, true);
  p.state = 'shoot';
  if (Number.isFinite(ctx.hx)) p.facing = Math.atan2(ctx.hx - p.x, -p.z);
  p.fake = null;
  return p.shot;
}

// ms from the press to the end of input frame `seq` (row field shotMs; game.js msSincePress).
export const shotHeldMs = (s, seq) => Math.max(0, (seq - s.pressSeq + 1) * FRAME_MS - s.pressMs);

// Swing Shot tempo multiplier (GP §8.5): strokeMs vs the signature sigMs = lerp(60, 160, 1 − speed/99);
// good push timing (|delta| ≤ w/2) widens the tolerance. strokeMs < 0 = no stroke (worst).
export function swingTempoMul(strokeMs, speed = 75, goodPush = false) {
  const W = SH.SWING;
  if (!(strokeMs > 0)) return W.worst;
  const sig = lerp(W.sig[0], W.sig[1], 1 - clamp(speed, 0, 99) / 99);
  const err = Math.abs(strokeMs / sig - 1);
  const tol = goodPush ? W.grace : W.tol;
  if (err <= tol) return W.good;
  return lerp(1.0, W.worst, clamp((err - tol) / W.span, 0, 1));
}
export function swingRate(strokeMs, speed = 75) {
  const W = SH.SWING;
  const sig = lerp(W.sig[0], W.sig[1], 1 - clamp(speed, 0, 99) / 99);
  return strokeMs > 0 ? clamp(sig / strokeMs, W.rate[0], W.rate[1]) : 1;
}

// ------------------------------------------------------------------------------------------------
// The ball-handler frame
// ------------------------------------------------------------------------------------------------
// Feed the Handle Stick for one input frame. sctx: {fx, fz (attack frame), digital, stickShot,
// hasBall}. Creates p.stick on first use. Returns the gesture or null.
export function stickStep(p, inp, sctx = {}) {
  if (!(p.stick instanceof HandleStick)) p.stick = new HandleStick();
  const sprint = (((inp.b ?? inp.bits) | 0) & PAD.sprint) !== 0;
  const digital = sctx.digital ?? !!(inp.dg || inp.kd);
  return p.stick.step(+inp.rx || 0, +inp.rz || 0, sprint, !!digital, sctx.fx ?? 1, sctx.fz ?? 0, p.hand, !!sctx.stickShot, sctx.hasBall !== false);
}

const PASS_BITS = [PAD.icon1, PAD.icon2, PAD.icon3, PAD.icon4, PAD.lob, PAD.pass, PAD.bounce];

// Output of handlerStep (one shared object per caller: pass `out` to keep your own).
function freshOut(o) {
  o.move = null; o.moveEnd = 0; o.ev = 0; o.shot = null; o.release = null; o.fake = false; o.through = false;
  o.cancel = false; o.pass = 0; o.canPass = false; o.busy = false; o.tuck = false; o.mirror = false; o.buffered = false;
  o.moved = false; o.ltTap = false; o.gesture = null; o.loco = true;
  return o;
}

// One input frame of the ball handler (and of a body finishing a move / shot / fake it started with
// the ball). g = this frame's Handle Stick gesture (stickStep). prevBits = the previous frame's bits.
// hctx: {seq, nowS (seq·DT for humans, tick·DT for bots), hasBall, hx (rim x), fx, fz (attack frame),
//        pace, real (fresh input; false = a starved repeat), defender ({x, z} nearest opponent: an
//        unsigned Twirl goes away from it), shotFor(p, {fromStep, pressSeq, pressMs, inp, noDip}) →
//        jumperSetup result or null (null = not a jumper here: the caller's finish / drive logic)}
// Returns out: {move: startMove info | null, ev (MOVE_EV of this frame's move tick / exit), shot:
// p.shot when a jumper started, release: {kind, holdMs, relSeq, relMs, ideal, idealBar, d, auto, swing,
// strokeMs, tempoMul, pressSeq, pressMs} on the West release (or the Swing Shot stroke), fake (pump
// fake), through (Through Step), cancel (jumper cancelled into a move), tuck, mirror (misdirection),
// buffered (an input was buffered), pass (PAD bit of a pass to throw now), canPass, busy, moved (the
// move FSM moved the body this frame: skip locomote)}.
const OUT = {};
const MCTX = { nowS: 0, hx: 0, pace: 50, seq: 0, rate: 1, sign: 0, defender: null, ep: -1 };
function mctxOf(hctx, nowS, seq) {
  MCTX.nowS = nowS; MCTX.hx = hctx.hx; MCTX.pace = hctx.pace; MCTX.seq = seq; MCTX.rate = 1; MCTX.sign = 0;
  MCTX.defender = hctx.defender || null; MCTX.ep = -1;
  return MCTX;
}
function withGesture(m, g) { m.rate = g ? g.rate || 1 : 1; m.sign = g && g.type === 'ROTATE' ? g.sign : 0; m.ep = g ? g.ep : -1; return m; }
function tickMv(p, out, mctx) { out.moved = true; const ev = moveTick(p, DT, mctx); out.ev |= ev; return ev; }

export function handlerStep(p, inp, prevBits, g, hctx = {}, out = OUT) {
  freshOut(out);
  const bits = (inp.b ?? inp.bits) | 0;
  const real = hctx.real !== false;
  const edge = (m) => real && (bits & m) !== 0 && (prevBits & m) === 0;
  const up = (m) => real && (bits & m) === 0 && (prevBits & m) !== 0;
  const held = (m) => (bits & m) !== 0;
  const seq = hctx.seq | 0;
  const nowS = Number.isFinite(hctx.nowS) ? hctx.nowS : seq * DT;
  const hasBall = !!hctx.hasBall;
  const sprint = held(PAD.sprint);
  if (!p.hand) p.hand = 'R';
  if (!p.dribble) p.dribble = 'live';
  if (hasBall && p.dribble === 'triple' && p.state === 'free' && Math.hypot(+inp.mx || 0, +inp.mz || 0) > GP.DRIBBLE.TRIPLE_LS) p.dribble = 'live';
  // LT: a tap (< LT_TAP_MS, timed on its edges) is the Hip Tuck; holding it is the post-up / Arm Bar
  let ltTap = false;
  if (edge(PAD.lt)) p.ltDown = { seq, ms: edgeOf(inp, PAD.lt) };
  else if (up(PAD.lt) && p.ltDown) {
    const lu = upEdgeOf(inp, PAD.lt);
    ltTap = msBetween(p.ltDown.seq, p.ltDown.ms, lu >= 0 ? seq - 1 : seq, lu >= 0 ? lu : edgeOf(inp, PAD.lt)) < S.LT_TAP_MS;
    p.ltDown = null;
  } else if (!held(PAD.lt)) p.ltDown = null;
  out.ltTap = ltTap;
  const mctx = mctxOf(hctx, nowS, seq);
  let passEdge = 0;
  for (const m of PASS_BITS) if (edge(m)) { passEdge = m; break; }
  const v0 = Math.hypot(p.vx || 0, p.vz || 0);
  // the move a gesture / X / LT tap asks for this frame
  const want = () => {
    if (p.dribble === 'dead') return null;
    if (g && (g.type === 'FLICK' || g.type === 'ROCK' || g.type === 'ROTATE' || g.type === 'HOLD')) return moveFor(g, { sprint, v0, dribble: p.dribble });
    if (edge(PAD.spin)) return moveFor('spin', { sprint, v0, dribble: p.dribble });
    if (ltTap) return 'tuck';
    return null;
  };

  switch (p.state) {
    case 'free': {
      if (!hasBall) break;
      if (edge(PAD.shoot) && !(p.stick && p.stick.st === ST_SWING)) { beginShot(p, inp, hctx, out, seq, edgeOf(inp, PAD.shoot), false, false, nowS); break; }
      if (g && g.type === 'SWING_START') { beginShot(p, inp, hctx, out, g.t0 - g.tick + seq, 0, true, false, nowS); break; }
      if (passEdge) { out.pass = passEdge; out.canPass = true; break; }
      const id = want();
      if (id) {
        out.move = startMove(p, id, withGesture(mctx, g && !edge(PAD.spin) && !ltTap ? g : null), null);
        if (out.move) { out.tuck = id === 'tuck'; tickMv(p, out, mctx); break; }
      }
      out.canPass = true;
      break;
    }
    case 'move': {
      out.busy = true;
      const mv = p.mv;
      if (!mv) { p.state = 'free'; break; }
      if (mv.def) { tickMv(p, out, mctx); break; }      // Through Step: a scripted hop, no inputs
      if (mv.held && g && g.type === 'HOLD_END') {
        out.ev |= endHeld(p);
        break;
      }
      steerMove(p, inp);
      if (edge(PAD.shoot)) {
        if (shotOpenIn(p)) { endMove(p, true); beginShot(p, inp, hctx, out, seq, edgeOf(inp, PAD.shoot), false, false, nowS); break; }
        if (bufferShotIn(p)) out.buffered = true;
      } else if (passEdge && shotOpenIn(p)) {
        endMove(p, false); out.pass = passEdge; out.canPass = true; break;
      } else {
        const id = want();
        if (id) {
          const r = chainMove(p, id, g, inp, sprint, nowS);
          if (r === 'start') {
            const prev = p.mv;
            if (prev.held) endHeld(p);
            out.move = startMove(p, id, withGesture(mctx, g && !edge(PAD.spin) && !ltTap ? g : null), prev);
            out.tuck = id === 'tuck';
          } else if (r === 'mirror') out.mirror = true;
          else if (r === 'buffer') out.buffered = true;
        }
      }
      const ev = tickMv(p, out, mctx);
      if (ev & MOVE_EV.buffer) {
        const cur = p.mv, b = cur.buf;
        cur.buf = null;
        if (b.shot) { endMove(p, true); beginShot(p, inp, hctx, out, seq, 0, false, false, nowS); }
        else { out.move = startMove(p, b.id, withGesture(mctx, b.g), cur); out.tuck = b.id === 'tuck'; }
      }
      out.canPass = p.state === 'move' && shotOpenIn(p);
      break;
    }
    case 'shoot': {
      out.busy = true;
      shotFrame(p, inp, prevBits, g, hctx, out, seq, nowS, mctx, edge, up, held, sprint, ltTap, v0);
      break;
    }
    case 'fake': {
      out.busy = true;
      const f = p.fake || (p.fake = { t: 0, fromTriple: 0 });
      f.t += DT;
      if (edge(PAD.shoot)) { beginShot(p, inp, hctx, out, seq, edgeOf(inp, PAD.shoot), false, true, nowS); break; }
      if (g && (g.type === 'FLICK' || g.type === 'ROCK') && (g.dir === 'F' || g.dir === 'FB' || g.dir === 'FO')) {
        p.fake = null;
        const keep = p.dribble;
        out.move = startMove(p, 'through', mctx, null);
        p.dribble = keep === 'triple' ? 'live' : 'dead';
        out.through = !!out.move;
        if (out.move) tickMv(p, out, mctx);
        break;
      }
      if (f.t >= SH.FAKE_CANCEL - 1e-9) {
        if (passEdge) { p.fake = null; p.state = 'free'; p.fakeEndS = nowS; out.pass = passEdge; out.canPass = true; break; }
        const id = want();
        if (id) {
          p.fake = null; p.state = 'free';
          out.move = startMove(p, id, withGesture(mctx, g && !edge(PAD.spin) && !ltTap ? g : null), null);
          if (out.move) { out.tuck = id === 'tuck'; tickMv(p, out, mctx); }
          break;
        }
      }
      if (f.t >= SH.FAKE_T - 1e-9) { p.fake = null; p.state = 'free'; p.fakeEndS = nowS; out.canPass = true; }
      break;
    }
    default: break;
  }
  return out;
}

// The whole Feel Core input frame of one body, in the order the server (game.js applyInput) and the
// Predictor both run it: the Handle Stick sample, then — for the ball handler or a body still in a
// move / jumper / pump fake — handlerStep. ctx = stickStep ctx ∪ handlerStep hctx (fx, fz, hx,
// digital, stickShot, hasBall, seq, nowS, pace, real, shotFor, defender). Returns handlerStep's out
// plus {gesture, loco}: loco = false when the move FSM moved the body this frame (skip locomote).
export function feelFrame(p, inp, prevBits, ctx, out = OUT) {
  const g = stickStep(p, inp, ctx);
  if (ctx.hasBall || p.state === 'move' || p.state === 'shoot' || p.state === 'fake') handlerStep(p, inp, prevBits, g, ctx, out);
  else freshOut(out);
  out.gesture = g;
  out.loco = !out.moved;
  return out;
}

function edgeOf(inp, bit) {
  const e = inp && inp.e;
  if (e) for (let i = 0; i < e.length; i++) if (e[i][0] === bit) return clamp(e[i][1] | 0, 0, 16);
  return 0;
}
function upEdgeOf(inp, bit) {
  const e = inp && inp.eu;
  if (e) for (let i = 0; i < e.length; i++) if (e[i][0] === bit) return clamp(e[i][1] | 0, 0, 16);
  return -1;
}

// West press → jumper (shotFor supplies the timing so this module stays free of the release maths).
function beginShot(p, inp, hctx, out, pressSeq, pressMs, swing, fromFake, nowS) {
  const last = p.mvLast;
  const fromStep = !!(last && (last.id === 'stepback' || last.id === 'snatch') && Math.abs(last.endS - nowS) < 1e-6);
  const noDip = !!fromFake || (p.dribble === 'dead' && Number.isFinite(p.fakeEndS) && nowS - p.fakeEndS <= SH.FAKE_REPRESS_S + 1e-9);
  const setup = typeof hctx.shotFor === 'function' ? hctx.shotFor(p, { fromStep, pressSeq, pressMs, inp, noDip }) : null;
  if (!setup) { if (p.state === 'shoot') p.state = 'free'; return; }
  startShot(p, { seq: pressSeq, ms: pressMs, kind: setup.kind, idealMs: setup.idealMs, idealBar: setup.idealBar, jit: setup.jit, w: setup.w, P: setup.P, noDip, swing, hx: hctx.hx });
  out.shot = p.shot;
}

function shotFrame(p, inp, prevBits, g, hctx, out, seq, nowS, mctx, edge, up, held, sprint, ltTap, v0) {
  const s = p.shot;
  if (!s) { p.state = 'free'; return; }
  const heldMs = shotHeldMs(s, seq);
  // cancel (GP §8.6): a jumper from a live dribble, before 0.7·(ideal − 60) ms
  if (s.fromLive && !s.jumped && !s.swing && heldMs < SH.CANCEL_FRAC * (s.ideal - SH.SET_BEFORE)) {
    const id = g && (g.type === 'FLICK' || g.type === 'ROCK' || g.type === 'ROTATE') ? moveFor(g, { sprint, v0, dribble: 'live' }) : ltTap ? 'tuck' : null;
    if (id) {
      p.shot = null; p.state = 'free'; p.dribble = 'live';
      out.cancel = true;
      out.move = startMove(p, id, withGesture(mctx, ltTap ? null : g), null);
      out.tuck = id === 'tuck';
      if (out.move) { out.moved = true; out.ev |= moveTick(p, DT, mctx); }
      return;
    }
  }
  // release
  let rel = false, relSeq = -1, relMs = 0, auto = false;
  if (s.swing) {
    if (g && g.type === 'SWING_PUSH' && s.pushSeq < 0) { s.pushSeq = seq; s.relSeq = seq; s.relMs = 0; }
    if (g && g.type === 'SWING_TOP' && s.pushSeq >= 0) {
      rel = true; relSeq = s.relSeq; relMs = 0;
      s.strokeMs = g.stroke > 0 ? g.stroke * FRAME_MS : -1;
    } else if (s.pushSeq >= 0 && msBetween(s.pushSeq, 0, seq, 16) >= SH.SWING.maxStrokeMs) { rel = true; relSeq = s.pushSeq; relMs = 0; s.strokeMs = -1; }
  } else if (up(PAD.shoot)) {
    rel = true;
    const lu = upEdgeOf(inp, PAD.shoot);
    if (lu >= 0) { relSeq = seq - 1; relMs = lu; } else { relSeq = seq; relMs = edgeOf(inp, PAD.shoot); }
  }
  if (!rel && heldMs >= s.ideal + SH.AUTO_RELEASE) { rel = true; auto = true; }
  if (rel) {
    const holdMs = auto ? s.ideal + SH.AUTO_RELEASE : msBetween(s.pressSeq, s.pressMs, relSeq, relMs);
    // pump fake: a tap shorter than PUMP_MS before the takeoff
    if (!auto && !s.swing && holdMs < SH.PUMP_MS && !s.jumped) {
      const fromTriple = p.dribble === 'triple';
      p.shot = null; p.state = 'fake'; p.fake = { t: 0, fromTriple: fromTriple ? 1 : 0 };
      p.dribble = fromTriple ? 'triple' : 'dead';
      out.fake = true;
      return;
    }
    s.released = 1; s.relSeq = auto ? -1 : relSeq; s.relMs = relMs;
    if (!s.jumped) { s.jumped = 1; p.vy = PLAYER_GRAVITY * Math.min(0.15, s.ideal / 1000 * 0.25); gasCost(p, Math.abs(GS.JUMP)); }
    p.dribble = 'dead';
    p.state = 'recover';
    out.release = {
      kind: s.kind, holdMs, relSeq: s.relSeq, relMs, ideal: s.ideal, idealBar: s.idealBar, d: holdMs - s.ideal, auto, swing: !!s.swing,
      strokeMs: s.swing ? s.strokeMs : undefined, tempoMul: s.swing ? swingTempoMul(s.strokeMs, ratingOf(p, 'speed')) : 1, pressSeq: s.pressSeq, pressMs: s.pressMs,
    };
    return;
  }
  // takeoff so the apex lands on the ideal (GP §8.2)
  if (!s.jumped && heldMs >= s.takeoffAt) {
    s.jumped = 1;
    p.vy = PLAYER_GRAVITY * Math.min(SHOTS[s.kind].takeoffMs, s.ideal) / 1000;
    gasCost(p, Math.abs(GS.JUMP));
  }
}

// ------------------------------------------------------------------------------------------------
// Ball hand on a catch, dribble ball model (GP §7.1, R22)
// ------------------------------------------------------------------------------------------------
// Ball hand away from the nearest defender (catch). facing = the catcher's facing.
export function handOnCatch(p, defender) {
  if (!defender) return p.hand || 'R';
  const lx = Math.cos(p.facing || 0), lz = -Math.sin(p.facing || 0);
  p.hand = ((defender.x - p.x) * lx + (defender.z - p.z) * lz) > 0 ? 'R' : 'L';
  return p.hand;
}
// Server ball position while dribbling (GP §7.1): ball-hand side 0.30 m, forward 0.22 m, bounce
// y = 0.12 + 0.75·|cos(π·dribT/period)|·(h/2). period from bounceProfile. Writes out.{x, y, z}.
export function dribbleBall(p, period, out = {}) {
  const D = GP.DRIBBLE;
  const f = p.facing || 0, fx = Math.sin(f), fz = Math.cos(f);
  const hvx = handVecX(fx, fz, p.hand), hvz = handVecZ(fx, fz, p.hand);
  out.x = p.x + hvx * D.SIDE + fx * D.FWD;
  out.z = p.z + hvz * D.SIDE + fz * D.FWD;
  const per = period > 0 ? period : 0.25;
  out.y = D.Y0 + D.AMP * Math.abs(Math.cos(Math.PI * (p.dribT || 0) / per)) * ((p.height || 2) / 2);
  return out;
}

// ------------------------------------------------------------------------------------------------
// Server-side outcome inputs (pure; the server rolls with g.rng)
// ------------------------------------------------------------------------------------------------
// Ball security multiplier of a gas level (GP §6.1 table).
function gasSecurity(gas) {
  const E = GS.EFFECTS;
  for (let i = 0; i < E.length; i++) if (gas >= E[i][0]) return E[i][5];
  return E[E.length - 1][5];
}
// Is a defender "set" for the collision ball-loss check (Lockstance, nearly still, or in a Wall Step)?
export const defenderSet = (d) => !!(d.stance || d.mode === 'stance' || (d.spd ?? Math.hypot(d.vx || 0, d.vz || 0)) < 1.5 || d.script);
// Collision ball loss (GP §7.5): the chance the handler loses the ball against defender d this
// tick of a move (0 when the ball sphere doesn't touch the set defender). ballPos = dribbleBall().
// Checked once per move per defender (the caller keeps mv.checked).
export function collisionLossP(h, d, ballPos) {
  if (!d || !defenderSet(d)) return 0;
  const rDef = GP.CONTACT.CAPSULE[0] * ((d.height || 2) / 2) * ((h.burst ?? BU.MAX) <= 0 && h.mv && h.mv.esc ? BU.EMPTY_ESCAPE_R : 1);
  const dist = Math.hypot(ballPos.x - d.x, ballPos.z - d.z);
  if (dist >= rDef + 0.12) return 0;
  const sec = (S.LOSS_SEC[0] + S.LOSS_SEC[1] * ratingOf(h, 'hnd') / 99) * gasSecurity(h.gas ?? 1);
  return clamp(S.LOSS_BASE * (1 - sec) * S.ESCAPE_COLLISION_SCALE, 0, 1);
}
// Freeze & Drop read condition (GP §7.6): the defender bit on the fake. mv = the handler's move.
export function freezeRead(h, d, mv) {
  if (!mv) return false;
  const vFake = -((d.vx || 0) * mv.lx + (d.vz || 0) * mv.lz); // velocity along the fake direction (−lateral)
  if (vFake > S.FREEZE.readV) return true;
  if (d.script && d.script.lx != null && d.script.lx * mv.lx + d.script.lz * mv.lz < 0) return true; // Wall Step the wrong way
  if ((d.slideT || 0) > 0) return true; // stance reversal plant
  return false;
}
// Freeze & Drop chances (GP §7.6). ctx: {read (freezeRead), chainRead (2nd/3rd chained move whose
// predecessor was read), sizeupBeats (Feel-Out beats in the last 1.5 s), bias (GP.TIER.freezeBias of
// the tier when a human handles vs a bot defender, else 0)}. → {any, drop}.
export function freezeChance(h, d, ctx = {}) {
  const F = S.FREEZE;
  const hnd = ratingOf(h, 'hnd'), def = d.r && Number.isFinite(d.r.def) ? d.r.def : 75;
  let any = F.base + F.hnd * (hnd - 70) - F.def * (def - 50) + (ctx.chainRead ? F.chain : 0) +
    Math.min(F.sizeupMax, F.sizeup * (ctx.sizeupBeats | 0)) + (ctx.bias || 0);
  any = clamp(any, F.min, F.max);
  if (!ctx.read) any *= F.noRead;
  return { any, drop: any * F.drop };
}
// Stun lengths from a uniform u ∈ [0, 1), clamped to the Deck's time-warp range (R21).
export const freezeDuration = (u) => clamp(lerp(S.FREEZE_T[0], S.FREEZE_T[1], u), S.FREEZE_CLAMP[0], S.FREEZE_CLAMP[1]);
export const dropDuration = (u) => clamp(lerp(S.DROP_T[0], S.DROP_T[1], u), S.DROP_CLAMP[0], S.DROP_CLAMP[1]);
// Arm Bar eligibility (GP §7.3): LT held, a defender behind (angle > 120° from facing) within 1.2 m.
export function armBarEligible(p, d) {
  if (!d) return false;
  const dx = d.x - p.x, dz = d.z - p.z, dist = Math.hypot(dx, dz);
  if (dist > 1.2 || dist < 1e-6) return false;
  const c = (dx * Math.sin(p.facing || 0) + dz * Math.cos(p.facing || 0)) / dist;
  return c < Math.cos(120 * D2R);
}

// ------------------------------------------------------------------------------------------------
// Flags and animation keys of the Feel Core state (row v3, §5.6)
// ------------------------------------------------------------------------------------------------
// Hand / dribble / move-side / boost / protect flag bits for a body (OR into the row flags).
// hasBall: the body holds the ball now.
export function feelFlags(p, hasBall) {
  let f = 0;
  if (hasBall && p.hand === 'L') f |= FLAG.ballL;
  if (hasBall && p.dribble === 'dead') f |= FLAG.dead;
  if (hasBall && p.dribble === 'triple') f |= FLAG.triple;
  if (p.boostT > 0) f |= FLAG.boost;
  const mv = p.mv;
  if (mv && p.state === 'move') {
    if (mv.latSign > 0) f |= FLAG.side;
    if (mv.id === 'tuck') f |= FLAG.protect;
    if (mv.esc && mv.id === 'inout_esc') f |= FLAG.gas;
  }
  return f;
}
export const FEEL_FLAGS = FLAG.ballL | FLAG.dead | FLAG.triple | FLAG.boost | FLAG.side | FLAG.protect;
// ANIM key + progress + duration of the Feel Core action the body is in, or null (free / other).
export function feelAction(p) {
  if (p.state === 'move' && p.mv) {
    const mv = p.mv;
    return { key: animKeyFor({ fam: 'move', id: mv.id }, { handSwap: mv.handTo !== mv.handFrom }), u: Math.min(1, mv.t / mv.dur), dur: mv.dur, seq: mv.seq };
  }
  if (p.state === 'shoot' && p.shot) return { key: ANIM[SHOTS[p.shot.kind].animKey] ?? ANIM.jumper, u: 0, dur: (p.shot.ideal + 300) / 1000, seq: p.shot.pressSeq };
  if (p.state === 'fake' && p.fake) return { key: ANIM.pump, u: Math.min(1, p.fake.t / SH.FAKE_T), dur: SH.FAKE_T, seq: 0 };
  return null;
}

// ------------------------------------------------------------------------------------------------
// Snapshot / restore of every Feel Core field (Predictor rewind). Plain arrays/objects, deep-copied.
// ------------------------------------------------------------------------------------------------
const cp = (o) => (o ? { ...o } : null);
export function feelSave(p, out = {}) {
  out.hand = p.hand; out.dribble = p.dribble; out.boostT = p.boostT || 0; out.fakeEndS = p.fakeEndS;
  out.ltDown = cp(p.ltDown); out.mv = cp(p.mv); out.mvLast = cp(p.mvLast); out.fake = cp(p.fake);
  out.shot = cp(p.shot);
  out.slowT = p.slowT || 0; out.slowMul = p.slowMul ?? 1; out.boostMul = p.boostMul ?? 1;
  out.sprinting = p.sprinting; // stale through a move (no locomotion) and read by tankStep
  out.bt = Array.isArray(p.breakawayTimes) ? p.breakawayTimes.slice() : null;
  out.stick = p.stick instanceof HandleStick ? p.stick.save(out.stick) : null;
  return out;
}
export function feelLoad(p, s) {
  if (!s) return p;
  p.hand = s.hand; p.dribble = s.dribble; p.boostT = s.boostT; p.fakeEndS = s.fakeEndS;
  p.ltDown = cp(s.ltDown); p.mv = cp(s.mv); p.move = p.mv; p.mvLast = cp(s.mvLast); p.fake = cp(s.fake); p.shot = cp(s.shot);
  p.slowT = s.slowT || 0; p.slowMul = s.slowMul ?? 1; p.boostMul = s.boostMul ?? 1;
  if (s.sprinting !== undefined) p.sprinting = s.sprinting;
  p.breakawayTimes = s.bt ? s.bt.slice() : [];
  if (!(p.stick instanceof HandleStick)) p.stick = new HandleStick();
  if (s.stick) p.stick.load(s.stick); else p.stick.reset();
  return p;
}
