// Dribble moves and their outcome on the defender (GP §7).
// Wave 2: the Handle Stick move FSM (GP §7.3–7.4) — every MOVES entry (Probes, Breakaways, Feel-Out
// beats, Hip Tuck, Arm Bar, Hesi Hold) with hand-local lateral cuts, ball-hand swaps, stick-speed
// and handle rates, branch windows with the 150 ms buffer, misdirection, LS cancel, exit heading /
// speed / boost; Freeze & Drop with the read condition, chain and Feel-Out bonuses, tier bias and
// the R21 clamps (GP §7.6); ball loss on collision with a set defender (GP §7.5).
// The v2 crossover / spin resolvers stay below, unchanged, for rooms whose bodies carry no v3 press
// record (tests/v3/resolve/parity.test.mjs keeps proving them).
import { COURT, DT, ACTION_DUR, GP, MOVES, PAD, ANIM, DEFAULT_TIER, attackX } from '../../shared/constants.js';
import * as K from '../../shared/constants.js';
import * as MV from '../../shared/movement.js';
import { clamp, bodies, act, nearestDefender, spend, setAction, isHuman, profile, byId, rand, clearPress } from './index.js';
import * as shot from './shot.js';

// Start a dribble move ('crossover' | 'spin') toward the stick side (or away from the defender).
function startV2(g, p, kind, inp) {
  if (p.moveCd > 0) return;
  const sp = Math.hypot(p.vx, p.vz);
  let fx, fz;
  if (sp > 0.8) { fx = p.vx / sp; fz = p.vz / sp; } else { fx = Math.sin(p.facing); fz = Math.cos(p.facing); }
  let lx = fz, lz = -fx;
  const stickLat = (inp.mx || 0) * lx + (inp.mz || 0) * lz;
  let sign;
  if (Math.abs(stickLat) > 0.25) sign = Math.sign(stickLat);
  else if (kind === 'spin') {
    const o = nearestDefender(g, p);
    sign = ((o.x - p.x) * lx + (o.z - p.z) * lz) > 0 ? -1 : 1;
  } else { p.ai.crossSide = -(p.ai.crossSide || 1); sign = p.ai.crossSide; }
  lx *= sign; lz *= sign;
  // never cut toward a nearby boundary
  const ahead = (kind === 'crossover' ? 0.9 : 0.5);
  const nx = p.x + lx * ahead + fx * 0.8, nz = p.z + lz * ahead + fz * 0.8;
  if (Math.abs(nx) > COURT.HALF_L - 0.5 || Math.abs(nz) > COURT.HALF_W - 0.5) { lx = -lx; lz = -lz; }
  p.move = { kind, t: 0, dur: ACTION_DUR[kind], fx, fz, lx, lz, base: Math.max(sp, 2.2), checked: false };
  p.state = 'move';
  p.moveCd = 0.7;
  spend(g, p, GP.GAS.PROBE, 0.03);
  act(g, p, kind);
  g.event({ k: 'move', id: p.id, kind });
}

// Per-tick move update ('move' state): scripted velocity, the freeze check at u = 0.4, exit speed cap.
function tickV2(g, p) {
  const mv = p.move;
  if (!mv) { p.state = 'free'; return; }
  mv.t += DT;
  const u = Math.min(1, mv.t / mv.dur);
  let vx, vz;
  if (mv.kind === 'crossover') {
    const lat = 4.0 * Math.sin(Math.PI * u), fw = mv.base * 0.85;
    vx = mv.fx * fw + mv.lx * lat; vz = mv.fz * fw + mv.lz * lat;
  } else {
    const lat = 3.2 * Math.cos(Math.PI * u), fw = mv.base * 0.8 + 0.8;
    vx = mv.fx * fw + mv.lx * lat; vz = mv.fz * fw + mv.lz * lat;
  }
  p.vx = vx; p.vz = vz; p.x += vx * DT; p.z += vz * DT;
  if (!mv.checked && u >= 0.4) { mv.checked = true; freezeCheckV2(g, p, mv); }
  if (u >= 1) {
    p.state = 'free'; p.move = null;
    const l = Math.hypot(p.vx, p.vz), cap = Math.max(mv.base, 3);
    if (l > cap) { p.vx *= cap / l; p.vz *= cap / l; }
  }
}

// Ankle-breaker roll against the nearest grounded defender in front of the move.
function freezeCheckV2(g, p, mv) {
  let best = null, bd = 1.9;
  for (const o of bodies(g)) {
    if (o.side === p.side || o.state !== 'free' || o.y > 0.05) continue;
    const dx = o.x - p.x, dz = o.z - p.z, d = Math.hypot(dx, dz);
    if (d >= bd || d < 1e-3) continue;
    if ((dx * mv.fx + dz * mv.fz) / d < 0.1) continue;
    bd = d; best = o;
  }
  if (!best) return;
  const o = best;
  let pa = (mv.kind === 'crossover' ? 0.05 : 0.04) * (1 + ((p.r.speed + p.r.ovr) / 2 - o.r.def) / 30);
  const ov = o.vx * mv.lx + o.vz * mv.lz;
  if (ov < -1.0) pa *= 2.5;              // defender leaning the wrong way
  if (Math.hypot(o.vx, o.vz) > 3.5) pa *= 1.3;
  pa = clamp(pa, 0.01, 0.3);
  if (g.rng() < pa) stumble(g, o, p);
}

// Defender o loses his footing (0.8 s) because of `by`; cancels whatever he was doing.
export function stumble(g, o, by) {
  o.state = 'stumble'; o.stumbleT = 0.8; o.vx *= 0.3; o.vz *= 0.3;
  o.jumper = null; o.drive = null; o.move = null; o.act = 0; o.actU = 0; o.actManual = false;
  o.animSeq = (o.animSeq + 1) & 255;
  g.event({ k: 'ankle', id: o.id, by: by.id });
}

// =================================================================================================
// Handle Stick moves (v3, GP §7). Runs for bodies with B's v3 press record.
// =================================================================================================

const ST = GP.STICK, FZ = GP.STICK.FREEZE;
const D2R = Math.PI / 180;
const FRAME_MS = 1000 / 60;
const lerp = (a, b, t) => a + (b - a) * t;
const smooth = (t) => { const x = clamp(t, 0, 1); return x * x * (3 - 2 * x); };
export const isV3 = (p) => !!p && 'press' in p;
const hndOf = (p) => (p.r && Number.isFinite(p.r.hnd) ? p.r.hnd : MV.deriveRatings ? MV.deriveRatings(p.r || {}, p.height || 2).hnd : 75);
const gasRow = (gas) => (typeof MV.gasEffects === 'function' ? MV.gasEffects(gas ?? 1) : GP.GAS.EFFECTS[0]);
const paceOf = (g) => (typeof MV.paceMul === 'function' ? MV.paceMul(g.settings ? g.settings.pace : 50) : 1);
const tierOfSide = (g, side) => { const pr = profile(g, side); return pr && Number.isFinite(pr.tier) ? pr.tier : DEFAULT_TIER; };
// game-clock seconds since tip-off (the Drop cooldown is "per 20 s of game clock")
const gameClock = (g) => { const q = g.settings && g.settings.quarter ? g.settings.quarter : 300; return ((g.quarter || 1) - 1) * q + (q - (g.clock ?? q)); };

// Gesture sectors in hand-local coordinates (GP §7.2): angle = atan2(side, fwd), + = toward the ball hand.
export const SECTORS = ['F', 'FB', 'B', 'KB', 'K', 'KO', 'O', 'FO'];
// FLICK sector → move (GP §7.3; KB is read as the Rewind Step, the nearest back gesture)
export const FLICK_MOVE = Object.freeze({ F: 'inout', FB: 'inout', B: 'hesi', KB: 'stepback', K: 'stepback', KO: 'btb', O: 'btl', FO: 'cross' });
const LATERAL = new Set(['cross', 'btl', 'btb', 'inout', 'halfspin', 'spin', 'sizeup']);
const TURN_EXIT = new Set(['cross', 'btl', 'btb', 'spin']);

// Attack frame for a body: f = unit vector to the rim, left = (fz, −fx), and the ball-hand vector.
export function handFrame(p) {
  const hx = attackX(p.side);
  let fx = hx - p.x, fz = -p.z;
  const l = Math.hypot(fx, fz) || 1; fx /= l; fz /= l;
  const lx = fz, lz = -fx;
  const s = p.hand === 'L' ? 1 : -1;               // ball hand: R = −left, L = +left
  return { fx, fz, lx, lz, hx: lx * s, hz: lz * s };
}
// Sector of a right-stick vector (world) for body p, or null under the dead zone.
export function sectorOf(p, rx, rz) {
  const m = Math.hypot(rx || 0, rz || 0);
  if (m < ST.DEAD) return null;
  const F = handFrame(p);
  const fwd = rx * F.fx + rz * F.fz, side = rx * F.hx + rz * F.hz;
  const a = Math.atan2(side, fwd) / D2R;
  return SECTORS[((Math.round(a / 45) % 8) + 8) % 8];
}

// Move id for a request. kind = a MOVES id | 'crossover' (game.js's v2 flick detector: the sector of
// the stick decides) | 'spin' | a recognizer gesture {type:'FLICK'|'HOLD'|'ROTATE'|'ROCK', dir, sign, full, rate}.
// RT (opt.esc, or the sprint bit in inp.b) picks the Breakaway; RT + back flick above 3 m/s = Snatchback.
export function resolveId(g, p, kind, inp = {}, opt = {}) {
  const esc = opt.esc != null ? !!opt.esc : ((inp.b | 0) & PAD.sprint) !== 0;
  const v0 = Math.hypot(p.vx || 0, p.vz || 0);
  let id = null;
  if (kind && typeof kind === 'object') {
    const d = kind.dir;
    if (kind.type === 'FLICK') id = FLICK_MOVE[d] || null;
    else if (kind.type === 'HOLD') id = d === 'B' ? 'hesihold' : d === 'F' || d === 'FB' ? 'inout' : null;
    else if (kind.type === 'ROTATE') id = kind.full ? 'spin' : 'halfspin';
    else if (kind.type === 'ROCK') id = 'sizeup';
  } else if (kind === 'crossover') {
    const sec = sectorOf(p, inp.rx || 0, inp.rz || 0);
    id = sec ? FLICK_MOVE[sec] : 'cross';
  } else if (typeof kind === 'string' && MOVES[kind]) id = kind;
  else if (kind === 'spin') id = 'spin';
  if (!id) return null;
  if (id.endsWith('_esc') || id === 'snatch') return id === 'snatch' && v0 <= (MOVES.snatch.minV0 || 3) ? 'stepback' : id;
  if (esc && id === 'stepback') return v0 > (MOVES.snatch.minV0 || 3) ? 'snatch' : 'stepback';
  if (esc && MOVES[`${id}_esc`]) return `${id}_esc`;
  if (id === 'sizeup' && v0 >= 1.5) return null;
  return id;
}

// Shot window of the current move (s into the move), or null.
export function shotOpenS(p) {
  const mv = p.move;
  if (!mv || !mv.v3) return null;
  const M = MOVES[mv.id];
  if (!M) return null;                       // Through Step hop: no shot until it lands
  if (M.shotOpen == null) return mv.held ? 0 : null;
  return M.shotOpen * mv.dur;
}
export const canShoot = (p) => { const s = shotOpenS(p); return s != null && p.move.t + 1e-9 >= s; };
export const canPass = canShoot;
// Landing of a Rewind Step / Snatchback hop (s into the move).
export function landingS(mv) {
  const M = MOVES[mv.id];
  return M.hop ? M.hop * (mv.dur / M.dur) : mv.dur * 0.55;
}
// Steal exposure of the ball right now (GP §7.3 exposure; Swipe reads it in Wave 3).
export function exposure(p) {
  const mv = p.move;
  const M = mv && mv.v3 ? MOVES[mv.id] : null;
  if (!M) return p.dribble === 'live' ? GP.SWIPE.EXPOSURE.live : GP.SWIPE.EXPOSURE.twoHand;
  const u = mv.t / mv.dur;
  return u >= M.exposure[0] && u <= M.exposure[1] ? M.exposure[2] : GP.SWIPE.EXPOSURE.live;
}

// Start (or chain, buffer, misdirect) a Handle Stick move. Returns true when the request was taken.
export function start(g, p, kind, inp = {}, opt = {}) {
  if (!isV3(p)) return startV2(g, p, kind, inp);
  const b = g.ball;
  if (b.state !== 'held' || b.owner !== p.id || p.dribble === 'dead') return false;
  const id = resolveId(g, p, kind, inp, opt);
  if (!id) return false;
  if (p.state === 'move' && p.move && p.move.v3) return p.move.def ? false : chain(g, p, id, kind, inp, opt);
  if (p.state !== 'free') return false;
  return begin(g, p, id, inp, opt, null);
}

function chain(g, p, id, kind, inp, opt) {
  const mv = p.move, M = MOVES[mv.id];
  if (mv.held) { endHeld(g, p); if (p.state !== 'free') return false; return begin(g, p, id, inp, opt, mv); }
  const esc = opt.esc != null ? !!opt.esc : ((inp.b | 0) & PAD.sprint) !== 0;
  // Misdirection (GP §7.4): RT + an opposite-direction flick within 0.22 s of a Breakaway start mirrors it
  if (mv.esc && esc && !mv.misdir && mv.t <= ST.MISDIRECT_S + 1e-9 && LATERAL.has(M.base || mv.id) && opposite(p, mv, kind, inp)) {
    mv.lx = -mv.lx; mv.lz = -mv.lz; mv.latSign = -mv.latSign; mv.misdir = true;
    burstChain(g, p, true);
    g.event({ k: 'move', id: p.id, kind: mv.id, hand: mv.handTo, side: mv.latSign > 0 ? 'L' : 'R', esc: true, misdirect: true });
    return true;
  }
  const open = M.branchOpen != null ? M.branchOpen * mv.dur : mv.dur;
  if (mv.t + 1e-9 >= open) return begin(g, p, id, inp, opt, mv);
  if (open - mv.t <= ST.BUFFER_MS / 1000 + 1e-9) { mv.buf = { id, inp: { ...inp }, opt: { ...opt } }; return true; }
  return false;   // too early: dropped (GP §7.4)
}
function opposite(p, mv, kind, inp) {
  const rx = inp.rx || 0, rz = inp.rz || 0, m = Math.hypot(rx, rz);
  if (m > 0.5) return (rx * mv.lx + rz * mv.lz) / m < -0.3;
  if (kind && typeof kind === 'object' && kind.dir) return ['B', 'FB', 'KB'].includes(kind.dir);
  return false;
}
// Breakaway / lateral-reversal chain → Burst Charge (GP §6.2); seat-only `burst` on a spend.
function burstChain(g, p, count) {
  if (!count || typeof MV.breakawayBurst !== 'function') return;
  if (MV.breakawayBurst(p, g.tickN / 60)) g.event({ k: 'burst', id: p.id, n: p.burst }, p.id);
}

function begin(g, p, id, inp, opt, prev) {
  const M = MOVES[id];
  if (!M) return false;
  const hx = attackX(p.side);
  const sp = Math.hypot(p.vx || 0, p.vz || 0);
  const v0 = prev ? Math.max(sp, prev.v0 * 0.85) : sp;
  const hdg0 = sp > (ST.STAND_SPD ?? 0.5) ? Math.atan2(p.vx, p.vz) : prev ? prev.hdg0 : Math.atan2(hx - p.x, -p.z);
  const fx = Math.sin(hdg0), fz = Math.cos(hdg0);
  const leftx = fz, leftz = -fx;
  const hand = p.hand === 'L' ? 'L' : 'R';
  // lateral direction (+1 = the body's left): toward the off hand; Twirls by rotation sign, else
  // away from the nearest defender
  let latSign = hand === 'R' ? 1 : -1;
  if (M.arc) {
    if (opt.sign) latSign = opt.sign > 0 ? 1 : -1;
    else {
      const o = nearestDefender(g, p);
      if (o) latSign = ((o.x - p.x) * leftx + (o.z - p.z) * leftz) > 0 ? -1 : 1;
    }
  }
  let lx = leftx * latSign, lz = leftz * latSign;
  // stay in bounds: Twirls flip, the rest shorten their cut
  const fwdDisp = M.fwd.k === 'm' ? M.fwd.v : M.fwd.k === 'v0' ? M.fwd.v * v0 * M.dur : 0;
  let latScale = 1;
  const inside = (s) => { const ex = p.x + lx * M.latDisp * s + fx * fwdDisp, ez = p.z + lz * M.latDisp * s + fz * fwdDisp; return Math.abs(ex) <= COURT.HALF_L - 0.3 && Math.abs(ez) <= COURT.HALF_W - 0.3; };
  if (M.latDisp > 0 && !inside(1)) {
    if (M.arc) { lx = -lx; lz = -lz; latSign = -latSign; }
    else { latScale = 0; for (let s = 0.9; s > 0; s -= 0.1) if (inside(s)) { latScale = s; break; } }
  }
  const hnd = hndOf(p);
  const stickRate = clamp(opt.rate ?? stickRateOf(opt.ticks), ST.RATE_SLOW, ST.RATE_FAST[1]);
  const hndRate = clamp(0.9 + 0.2 * (hnd - 50) / 49, ST.RATE_HND[0], ST.RATE_HND[1]);
  let baseDur = M.dur;
  if (id === 'sizeup' && M.durHnd) { const [h0, d0, h1, d1] = M.durHnd; baseDur = lerp(d0, d1, clamp((hnd - h0) / (h1 - h0), 0, 1)); }
  if (baseDur == null) baseDur = ST.ARMBAR_MAX_S ?? 30;   // Arm Bar: "while held" (re-armed every frame by moves.hold)
  const dur = M.held ? baseDur : baseDur / (stickRate * hndRate) / paceOf(g);
  let handTo = hand;
  if (M.handAfter === 'swap') handTo = hand === 'R' ? 'L' : 'R';
  else if (M.handAfter === 'far') {
    const o = nearestDefender(g, p);
    if (o) handTo = ((o.x - p.x) * leftx + (o.z - p.z) * leftz) > 0 ? 'R' : 'L';
  }
  const prevLat = prev && MOVES[prev.id].latDisp > 0 ? prev.latSign : 0;
  p.move = {
    v3: true, id, kind: id, t: 0, dur, v0, hdg0, fx, fz, lx, lz, latSign, latScale, esc: !!M.esc,
    chainN: prev ? prev.chainN + 1 : 0, prevRead: prev ? !!prev.read : false, read: false, checked: false, hit: [],
    handFrom: hand, handTo, swapped: false, held: !!M.held, holdEnd: false, holdTick: g.tickN, buf: null, misdir: false,
    cut: false, startTick: g.tickN, rate: stickRate * hndRate,
  };
  p.state = 'move';
  p.dribble = 'live';
  if (id !== 'tuck' && id !== 'armbar') spend(g, p, M.esc ? GP.GAS.BREAKAWAY : GP.GAS.PROBE, 0.03);
  burstChain(g, p, M.esc || (prevLat !== 0 && M.latDisp > 0 && latSign === -prevLat));
  if (id === 'sizeup') {
    const now = g.tickN;
    p.sizeupTicks = (p.sizeupTicks || []).filter((t) => (now - t) / 60 <= 1.5);
    p.sizeupTicks.push(now);
  }
  if (id === 'tuck') p.tuckTick = g.tickN;
  const key = handTo !== hand && M.animKeySwap ? M.animKeySwap : M.animKey;
  if (key) setAction(g, p, key, dur, !!M.held);
  g.event({ k: 'move', id: p.id, kind: id, hand: handTo, side: latSign > 0 ? 'L' : 'R', esc: !!M.esc });
  return true;
}

// Stick-speed rate (GP §7.4) from the ticks a flick took from rest to the outer ring: ≤ 2 → fast
// (×1.15), ≤ 7 → ×1.0, slower → ×0.85. Unknown (bots, keyboard) → ×1.0.
export function stickRateOf(ticks) {
  if (!Number.isFinite(ticks)) return 1;
  return ticks <= ST.RATE_FAST[0] ? ST.RATE_FAST[1] : ticks <= ST.RATE_MID[0] ? ST.RATE_MID[1] : ST.RATE_SLOW;
}

// Per-move velocity at phase u (GP §7.4): forward profile along hdg0 + lateral sin bump toward lat.
export function moveVelocity(mv, u, out = { x: 0, z: 0 }) {
  const M = MOVES[mv.id] || mv.def;
  const dur = mv.dur, t = u * dur;
  let f = 0;
  const F = M.fwd;
  if (F.k === 'v0') f = F.v * mv.v0;
  else if (F.k === 'decel') f = mv.v0 * lerp(1, F.v, smooth(u / 0.45));
  else if (F.k === 'stop') f = mv.v0 * Math.max(0, 1 - u / 0.25);
  else if (F.k === 'm') {
    if (M.hop) { const hop = M.hop * (dur / M.dur); f = t < hop ? (F.v * Math.PI / (2 * hop)) * Math.sin(Math.PI * t / hop) : 0; }
    else f = (F.v * Math.PI / (2 * dur)) * Math.sin(Math.PI * u);
  }
  const L = (M.latDisp || 0) * (mv.latScale ?? 1);
  const lat = M.latReturn ? (L * Math.PI / dur) * Math.sin(2 * Math.PI * u) : (L * Math.PI / (2 * dur)) * Math.sin(Math.PI * u);
  out.x = mv.fx * f + mv.lx * lat; out.z = mv.fz * f + mv.lz * lat;
  return out;
}

// Root motion: the shared moveVelocity (shared/handle.js) when package A ships it, so the client's
// Predictor and the server move the handler identically; this module's copy otherwise. The
// out-of-bounds shortening scales the lateral vector handed to it.
const VMV = { id: '', dur: 1, v0: 0, fx: 0, fz: 0, lx: 0, lz: 0 };
function velocity(mv, u, out) {
  if (typeof MV.moveVelocity !== 'function') return moveVelocity(mv, u, out);
  const k = mv.latScale ?? 1;
  VMV.id = mv.id; VMV.dur = mv.dur; VMV.v0 = mv.v0; VMV.fx = mv.fx; VMV.fz = mv.fz; VMV.lx = mv.lx * k; VMV.lz = mv.lz * k;
  return MV.moveVelocity(VMV, u, out);
}
const V = { x: 0, z: 0 };
export function tick(g, p) {
  const mv = p.move;
  if (!mv) { p.state = 'free'; return; }
  if (!mv.v3) return tickV2(g, p);
  const M = MOVES[mv.id] || mv.def;
  mv.t += DT;
  if (mv.held) {
    // held move (Hesi Hold / Arm Bar): stops, lasts while held (moves.hold) up to its max
    const live = !mv.holdEnd && mv.t < mv.dur && (mv.id !== 'armbar' || g.tickN - mv.holdTick <= 1);
    if (M.fwd.k === 'v0') { p.vx = mv.fx * M.fwd.v * mv.v0; p.vz = mv.fz * M.fwd.v * mv.v0; }   // Arm Bar walks it at ×0.9
    else { p.vx *= 0.8; p.vz *= 0.8; }                                                           // Hesi Hold: stopped
    p.x += p.vx * DT; p.z += p.vz * DT;
    p.spd = Math.hypot(p.vx, p.vz);
    if (!live) endHeld(g, p);
    return;
  }
  const u = Math.min(1, mv.t / mv.dur);
  velocity(mv, u, V);
  p.vx = V.x; p.vz = V.z;
  p.x += p.vx * DT; p.z += p.vz * DT;
  p.spd = Math.hypot(p.vx, p.vz);
  if (p.spd > 0.05) p.hdg = Math.atan2(p.vx, p.vz);
  if (!mv.swapped && u >= 0.5) { mv.swapped = true; p.hand = mv.handTo; }
  if (mv.def) { if (u >= 1) exit(g, p, mv); return; }   // scripted hop (Through Step): no checks
  if (collisionCheck(g, p, mv)) return;
  if (!mv.checked && M.freezeCheck && u >= ST.FREEZE_U) { mv.checked = true; freezeCheck(g, p, mv); }
  const buf = mv.buf;
  if (buf) {
    const open = buf.shot ? (M.shotOpen ?? 1) * mv.dur : (M.branchOpen ?? 1) * mv.dur;
    if (mv.t + 1e-9 >= open) {
      mv.buf = null;
      if (buf.shot) { if (shot.start(g, p, buf.inp, buf.sprint)) return; }
      else if (begin(g, p, buf.id, buf.inp, buf.opt, mv)) return;
    }
  }
  if (u >= 1) exit(g, p, mv);
}

// Shot pressed inside a move before its shot window: buffered if within 150 ms of it (GP §7.4).
export function bufferShot(g, p, inp, sprint) {
  const mv = p.move;
  if (!mv || !mv.v3) return false;
  const M = MOVES[mv.id];
  if (!M || M.shotOpen == null) return false;
  const open = M.shotOpen * mv.dur;
  if (open - mv.t > ST.BUFFER_MS / 1000 + 1e-9) return false;
  mv.buf = { shot: true, inp: { ...inp }, sprint: !!sprint };
  return true;
}

// Frame input while a move runs (game.js may call it every frame): LS cancel (GP §7.4: LS flicked in
// the move's lateral direction after branchOpen ends it 30 % early) and the held-move refresh.
export function steer(g, p, inp = {}) {
  const mv = p.move;
  if (p.state !== 'move' || !mv || !mv.v3) return;
  if (mv.held) { if (((inp.b | 0) & (PAD.lt)) || mv.id !== 'armbar') hold(g, p); return; }
  const M = MOVES[mv.id];
  if (!M || mv.cut || M.branchOpen == null || M.latDisp <= 0) return;
  const m = Math.hypot(inp.mx || 0, inp.mz || 0);
  if (m < 0.8 || mv.t < M.branchOpen * mv.dur) return;
  if (((inp.mx || 0) * mv.lx + (inp.mz || 0) * mv.lz) / m < (ST.LS_CANCEL_DOT ?? 0.7)) return;
  mv.cut = true;
  mv.dur = Math.max(mv.t + DT, mv.dur * (1 - ST.LS_CANCEL));
}
// Held move still held this frame (Arm Bar needs it every frame; Hesi Hold lasts to its max).
export function hold(g, p) { const mv = p.move; if (mv && mv.v3 && mv.held) mv.holdTick = g.tickN; }
// Held move released (HOLD_END / LT up): Hesi Hold explodes out of it.
export function release(g, p) { const mv = p.move; if (p.state === 'move' && mv && mv.v3 && mv.held) endHeld(g, p); }

function endHeld(g, p) {
  const mv = p.move;
  if (!mv) return;
  mv.holdEnd = true;
  if (mv.id === 'hesihold' && !mv.checked) { mv.checked = true; if (freezeCheck(g, p, mv) === 'loss') return; }
  exit(g, p, mv);
}

// End the current move now (a shot out of the move's window takes the ball up).
export function end(g, p, toShot = false) {
  const mv = p.move;
  if (!mv) return;
  if (!mv.swapped && mv.handTo !== mv.handFrom && mv.t / mv.dur >= 0.5) p.hand = mv.handTo;
  p.move = null;
  if (!toShot) p.state = 'free';
}

function exit(g, p, mv) {
  const M = MOVES[mv.id] || mv.def;
  if (!mv.swapped) { mv.swapped = true; p.hand = mv.handTo; }
  p.move = null;
  p.state = 'free';
  const base = M.base || mv.id;
  let spd;
  if (mv.def) spd = 0;
  else if (mv.id === 'tuck' || mv.id === 'armbar') spd = M.fwd.v * mv.v0;            // protect: no burst out of it
  else if (M.esc) spd = Math.max(mv.v0, ST.EXIT_MIN_ESC);
  else if (mv.id === 'hesihold' || M.fwd.k === 'v0' || M.fwd.k === 'decel') spd = Math.max(0.9 * mv.v0, ST.EXIT_MIN);
  else spd = Math.hypot(p.vx, p.vz);
  let hdg = mv.hdg0;
  if (TURN_EXIT.has(base)) hdg += mv.latSign * ST.EXIT_TURN_DEG * D2R;
  if (spd > 0.05) {
    p.vx = Math.sin(hdg) * spd; p.vz = Math.cos(hdg) * spd;
    p.hdg = hdg; if (p.exitHdg != null) p.exitHdg = hdg;
  }
  p.spd = spd;
  if (p.mode === 'plant' || p.mode === 'hipturn') p.mode = 'run';
  // Hip Tuck: ×0.75 speed for 0.4 s from its start (GP §7.3), the rest of it after the move
  if (mv.id === 'tuck' && M.fwd.t > mv.t) { p.slowT = M.fwd.t - mv.t; p.slowMul = M.fwd.v; p.slowSet = { t: p.slowT, tick: g.tickN }; }
  if (M.esc || mv.id === 'hesihold') {
    p.boostT = ST.BOOST_T;
    p.boostMul = 1 + (hndOf(p) >= ST.ELITE_HND ? ST.BOOST_ELITE : ST.BOOST);
    p.boostSet = { t: ST.BOOST_T, tick: g.tickN };
  }
}

// Through Step (GP §8.6): a 0.9 m hop at the rim out of a pump fake; the dribble stays dead.
const THROUGH = Object.freeze({ dur: ST.THROUGH ? ST.THROUGH.dur : 0.35, latDisp: 0, fwd: Object.freeze({ k: 'm', v: ST.THROUGH ? ST.THROUGH.d : 0.9 }), handAfter: 'same' });
export function through(g, p) {
  const hx = attackX(p.side);
  const hdg0 = Math.atan2(hx - p.x, -p.z);
  p.move = {
    v3: true, id: 'through', def: THROUGH, kind: 'through', t: 0, dur: THROUGH.dur / paceOf(g), v0: 0, hdg0,
    fx: Math.sin(hdg0), fz: Math.cos(hdg0), lx: 0, lz: 0, latSign: 1, latScale: 0, esc: false, chainN: 0, hit: [],
    handFrom: p.hand, handTo: p.hand, swapped: true, held: false, checked: true, buf: null, startTick: g.tickN,
  };
  p.state = 'move';
  p.dribble = 'dead';
  setAction(g, p, 'hopstep', p.move.dur);
  g.event({ k: 'move', id: p.id, kind: 'through', hand: p.hand, side: 'L', esc: false });
  return true;
}

// ------------------------------------------------------------------ Freeze & Drop (GP §7.6)
// The defender's read: he bit on the fake if he moves along the fake direction (> 0.8 m/s), is in a
// Wall Step that way, or is in a stance reversal plant. Fake direction (ESTIMATED): opposite the cut
// for lateral moves; toward the rim for a Rewind Step / Snatchback (he bit on the drive); at the
// handler for a hesitation (he stepped up on the stop).
export function readCondition(o, mv) {
  let ax, az;
  const base = (MOVES[mv.id] && MOVES[mv.id].base) || mv.id;
  if (base === 'stepback' || base === 'snatch') { ax = mv.fx; az = mv.fz; }
  else if (base === 'hesi' || base === 'hesihold') { ax = -mv.fx; az = -mv.fz; }
  else { ax = -mv.lx; az = -mv.lz; }
  if ((o.vx || 0) * ax + (o.vz || 0) * az > FZ.readV) return true;
  const s = o.script;
  if (s && (s.lx || 0) * ax + (s.lz || 0) * az > 0.5) return true;
  if (o.mode === 'plant' || (o.mode === 'stance' && (o.slideT || 0) > 0)) return true;
  return false;
}

// Odds of a stun on this move (pure; calibration tests call it). c = {hnd, def, chained (2nd/3rd
// chained move whose previous move was read), sizeups (Feel-Out beats in the last 1.5 s), bias, read}
export function freezeOdds(c) {
  let pAny = FZ.base + FZ.hnd * (c.hnd - 70) - FZ.def * (c.def - 50) + (c.chained ? FZ.chain : 0)
    + Math.min(FZ.sizeupMax, FZ.sizeup * (c.sizeups || 0)) + (c.bias || 0);
  pAny = clamp(pAny, FZ.min, FZ.max);
  if (!c.read) pAny *= FZ.noRead;
  return { pAny, pDrop: pAny * FZ.drop };
}

// Roll Freeze & Drop against the nearest grounded defender in front within 1.9 m. Returns
// 'freeze' | 'drop' | null.
export function freezeCheck(g, p, mv) {
  if (!mv || !mv.v3) return freezeCheckV2(g, p, mv);
  let best = null, bd = ST.FREEZE_RANGE;
  for (const o of bodies(g)) {
    if (o.side === p.side || o.state !== 'free' || (o.y || 0) > 0.05) continue;
    const dx = o.x - p.x, dz = o.z - p.z, d = Math.hypot(dx, dz);
    if (d >= bd || d < 1e-3) continue;
    if ((dx * mv.fx + dz * mv.fz) / d < 0.1) continue;
    bd = d; best = o;
  }
  if (!best) return null;
  const o = best;
  const read = readCondition(o, mv);
  mv.read = read;
  const now = g.tickN;
  const sizeups = (p.sizeupTicks || []).filter((t) => (now - t) / 60 <= 1.5).length;
  const bias = isHuman(g, p) && !isHuman(g, o) ? GP.TIER.freezeBias[tierOfSide(g, o.side)] : 0;
  const { pAny, pDrop } = freezeOdds({ hnd: hndOf(p), def: o.r ? o.r.def ?? 75 : 75, chained: mv.chainN >= 1 && mv.prevRead, sizeups, bias, read });
  const r = g.rng();
  if (r >= pAny) return null;
  const gc = gameClock(g);
  if (r < pDrop && !(Number.isFinite(o.lastDrop) && gc - o.lastDrop < ST.DROP_COOLDOWN && gc >= o.lastDrop)) {
    drop(g, o, p);
    return 'drop';
  }
  freeze(g, o, p);
  return 'freeze';
}

// Freeze: the defender's feet stick for 0.35–0.55 s (clamped to the Deck's 0.39–0.52 s, R21), stick
// ignored, then 0.3 s at 70 % speed.
export function freeze(g, o, by) {
  const dur = clamp(rand(g, ST.FREEZE_T[0], ST.FREEZE_T[1]), ST.FREEZE_CLAMP[0], ST.FREEZE_CLAMP[1]);
  if (g.stagger) g.stagger(o, dur, 0, 'freeze');
  else {
    o.state = 'freeze'; o.lock = { t: 0, dur, mul: 0 };
    o.jumper = null; o.move = null; o.script = null; o.stance = false;
    setAction(g, o, 'freeze', dur);
  }
  o.slowT = dur + ST.FREEZE_SLOW[0]; o.slowMul = ST.FREEZE_SLOW[1]; o.slowSet = { t: o.slowT, tick: g.tickN };
  g.event({ k: 'freeze', id: o.id, by: by.id });
}

// Drop: the defender goes down for 1.2–1.6 s (clamped 1.22–1.60 s, R21); one per defender per 20 s
// of game clock.
export function drop(g, o, by) {
  const dur = clamp(rand(g, ST.DROP_T[0], ST.DROP_T[1]), ST.DROP_CLAMP[0], ST.DROP_CLAMP[1]);
  o.state = 'stumble'; o.stumbleT = dur; o.vx *= 0.3; o.vz *= 0.3;
  o.jumper = null; o.drive = null; o.move = null; o.script = null; o.stance = false; o.lock = null;
  o.act = 0; o.actU = 0; o.actManual = false;
  setAction(g, o, 'drop', dur);
  o.lastDrop = gameClock(g);
  g.event({ k: 'ankle', id: o.id, by: by.id });
}

// ------------------------------------------------------------------ ball loss on collision (GP §7.5)
// Ball position during a move (GP §7.1: ball-hand side 0.30 m, forward 0.22 m; carried across the
// body over the exposure window of a hand-swapping move).
export function ballPos(p, mv, out = { x: 0, z: 0 }) {
  const M = MOVES[mv.id] || mv.def;
  const u = mv.t / mv.dur;
  const sFrom = mv.handFrom === 'L' ? 1 : -1, sTo = mv.handTo === 'L' ? 1 : -1;
  const e = M.exposure || [0.3, 0.6];
  const k = sFrom === sTo ? 0 : smooth((u - e[0]) / Math.max(1e-3, e[1] - e[0]));
  const s = lerp(sFrom, sTo, k);
  const leftx = mv.fz, leftz = -mv.fx;
  out.x = p.x + leftx * 0.30 * s + mv.fx * 0.22;
  out.z = p.z + leftz * 0.30 * s + mv.fz * 0.22;
  return out;
}
// Loss chance against a set defender: 0.6·(1 − sec)·scale, sec = (0.4 + 0.5·hnd/99)·gas security.
export function lossChance(hnd, gas) {
  const sec = (ST.LOSS_SEC[0] + ST.LOSS_SEC[1] * hnd / 99) * gasRow(gas)[5];
  return clamp(ST.LOSS_BASE * (1 - sec) * ST.ESCAPE_COLLISION_SCALE, 0, 1);
}
const BP = { x: 0, z: 0 };
export function collisionCheck(g, p, mv = p.mv || p.move) {
  if (!mv || !mv.v3 || mv.def || !mv.hit) return false;
  const b = g.ball;
  if (b.state !== 'held' || b.owner !== p.id) return false;
  const M = MOVES[mv.id];
  ballPos(p, mv, BP);
  let R = (GP.CONTACT.CAPSULE[0] || 0.30) + 0.12;
  if (M.esc && (p.burst ?? 3) <= 0) R *= GP.BURST.EMPTY_ESCAPE_R;
  for (const o of bodies(g)) {
    if (o.side === p.side || mv.hit.includes(o.id)) continue;
    if (o.state === 'stumble' || o.state === 'freeze' || (o.y || 0) > 0.3) continue;
    const set = !!o.stance || o.mode === 'stance' || Math.hypot(o.vx || 0, o.vz || 0) < 1.5 || !!o.script;
    if (!set) continue;
    if (Math.hypot(BP.x - o.x, BP.z - o.z) >= R) continue;
    mv.hit.push(o.id);
    if (g.rng() < lossChance(hndOf(p), p.gas ?? 1)) { fumble(g, p, o, mv); return true; }
  }
  return false;
}
function fumble(g, p, o, mv) {
  const b = g.ball;
  let dx = mv.lx * 0.8 + mv.fx * 0.6, dz = mv.lz * 0.8 + mv.fz * 0.6;
  const dl = Math.hypot(dx, dz) || 1; dx /= dl; dz /= dl;
  const sp = rand(g, 2.5, 3.5);
  const pos = { x: BP.x, y: 0.6, z: BP.z }, vel = { x: dx * sp, y: 1.0, z: dz * sp };
  if (g.looseBall) g.looseBall(pos, vel, p);
  else Object.assign(b, { state: 'loose', owner: 0, pass: null, x: pos.x, y: pos.y, z: pos.z, vx: vel.x, vy: vel.y, vz: vel.z, flightT: 0, rimTouched: false, lastSide: p.side, lastId: p.id });
  b.noPickId = p.id; b.noPickT = 0.25;
  g.shot = null;
  g.deflect = { by: o.id, from: p.id, pick: true };
  if (!mv.swapped) p.hand = mv.handFrom;
  p.move = null;
  p.state = 'free';
  setAction(g, p, 'fumble', 0.45);
  g.event({ k: 'fumble', id: p.id, by: o.id });
}

// Per-tick housekeeping game.js does not do yet (called from contact.resolvePairs): the exit boost
// and the post-Freeze slow run out on the clock they were set with. Values another owner already
// lowered (e.g. the shared sim decaying boostT itself) are never raised back.
export function sweep(g) {
  for (const p of bodies(g)) {
    const bs = p.boostSet;
    if (bs) {
      const left = Math.max(0, bs.t - (g.tickN - bs.tick) / 60);
      if ((p.boostT || 0) > left) p.boostT = left;
      if (left <= 0) { p.boostSet = null; p.boostMul = 1; }
    }
    const ss = p.slowSet;
    if (ss) {
      const left = Math.max(0, ss.t - (g.tickN - ss.tick) / 60);
      if ((p.slowT || 0) > left) p.slowT = left;
      if (left <= 0) { p.slowSet = null; p.slowMul = 1; }
    }
  }
}
