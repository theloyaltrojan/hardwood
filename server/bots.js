// Sideline Mind bots (docs/v3/ai.md). Each bot produces the same input a human would ({mx, mz, rx, rz,
// b} with PAD bits and sub-frame edges `e`, plus an optional semantic `cmd` for flags, R3), so bots
// and humans go through one rules path. This file is the only AI import game.js uses (AI §4.1); the
// modules live in server/ai/*:
//   tune.js    Mindset tiers, Tuning Dials, profiles, every AI number
//   brain.js   TeamBrain / PossState, perception buffer, geometry, CPU meter
//   steer.js   stick helpers
//   grid.js    Floor Grid spacing, Floor Shift drive response, Timed Cuts
//   defense.js matchups, on-ball (Lockstance), Gravity Help, Collapse & Recover, closeouts, contests
//              timed to the shooter's release, rim protection, lane timer, swipes
//   handle.js  Handle Stick gestures in the ball-hand frame, move choice, Breakaways and chains
// Wave 2 (AI build steps 3–4): Collapse & Recover with tier delays, closeouts and contests through the
// pad (Hands High, Rise timed to the release), Floor Grid with Floor Shift and Timed Cuts, bots that
// handle with Handle Stick gestures and shoot with Clean Release (release at ideal + N(0, σ_tier) with
// the exact sub-frame edge), and the idle-seat takeover API (driveSeat / releaseSeat / seatFrame).
// The ball-handler decisions are still the v2 reads (Shot Diet and the Screen machine are later steps).
import {
  COURT, DT, PAD, GRAVITY, METER_FRAMES, METER_SWEET, METER_MAX, DRIVE_RANGE, EURO_RANGE,
  DEFAULT_TIER, LEGACY_DIFFICULTY_TIER, TICK_HZ, GP, FINISHES, attackX, isThree,
} from '../shared/constants.js';
import {
  PROFILES, TEAMMATE_PROFILE, DIFF, dialMul, tierProfile, TIER_TABLE, DIALS_CPU, DIALS_USER, GRID, HANDLE, LANE,
} from './ai/tune.js';
import {
  clamp, W, alongOf, dist, rimDist, gauss, jitter, see as seeMs, seeTicks, resetPerception, human,
  recordPerception as recordPerceptionRaw, createTeamBrain as createTeamBrainRaw, newPoss, aiPerf, metered, brainDue,
} from './ai/brain.js';
import { seek, keepInside, avoid, route } from './ai/steer.js';
import { SPOTS, spotPoint, pickShape, assignSpots, spotTarget, driveCheck, cutGate, stepCut } from './ai/grid.js';
import {
  computeMatchups, matchOf as matchOfRaw, defenseTick, onBall, gravityHelp, helpRole, laneEscape, exposureSwipe,
  defendingSide, usageOf, contestJumper, protectRim,
} from './ai/defense.js';
import {
  caps, observeCaps, handFrame, readDefender, pickMove, startMove as startHandleMove, moveRate, playGesture, gestureBusy,
  inBranch, inShotWindow,
} from './ai/handle.js';

const FRAME_MS = 1000 / TICK_HZ;
export { driveSeat, releaseSeat, seatFrame, isDriven } from './ai/human.js';
export { DIFF, PROFILES, TEAMMATE_PROFILE, dialMul, TIER_TABLE, DIALS_CPU, DIALS_USER, W, alongOf, spotPoint, SPOTS, aiPerf, resetPerception, seeMs as perceive };
const rnd = (g, a, b) => a + g.rng() * (b - a);

// ----------------------------------------------------------------- profiles (AI §5.1)
// Who gets which profile: a CPU side facing humans uses the room tier; bots on a team with a human use
// Teammate; with humans on both sides both use Teammate; with no humans both use the room tier.
export function profileFor(g, side) {
  let mine = false;
  for (const s of g.seats || []) if (s.side === side) { mine = true; break; }
  if (mine) return TEAMMATE_PROFILE;
  const t = g.settings ? g.settings.difficulty : DEFAULT_TIER;
  return tierProfile(t);
}

// Bot release frame for a jumper / FT on the v2 frame meter (R2): the sweet frame + N(0, σ_tier),
// σ from GP.TIER via the profile (Release Sharpness applied). Accepts a profile or a legacy level 0..3.
// kind 'ft' uses the FT σ.
export function releaseFrame(prof, rng, kind) {
  const P = typeof prof === 'number' ? PROFILES[LEGACY_DIFFICULTY_TIER[clamp(Math.round(prof), 0, 3)]] : prof;
  const sig = kind === 'ft' ? (P.noiseFt ?? P.noise) : P.noise;
  return clamp(Math.round(METER_SWEET * METER_FRAMES + gauss(rng) * sig), 8, METER_MAX - 1);
}

export function newAI() {
  return {
    prev: 0, out: { mx: 0, mz: 0, rx: 0, rz: 0, b: 0, e: null, cmd: null }, cmdObj: { stance: false, help: false, deny: false, handsUp: false }, holdT: 0, plan: null, decT: 0, releaseAt: 42,
    relFor: null, relMs: 0, tx: 0, tz: 0, cut: null, ftWait: 1, inbWait: 1, screen: false, rsArmed: true,
    ask: null, perc: null, percHead: 0, percN: 0, jit: 1, laneT: 0, laneEscT: 0, swipeKey: -1, wasDef: false, handsSent: false, crowdT: 0,
    // Handle Stick (handle.js): gesture in flight, Breakaway run, chain intent, last move / Feel-Out
    gest: null, escRun: 0, lastMoveT: -1e9, moveThen: null, chainLeft: 0, sizeupT: -99,
    // Clean Release: the press tick of the West the bot is holding, an RS-hold finish direction, FT arm
    pressT: -1e9, finRS: null, ftArm: null, ftArmN: -1, ftPressed: false, pumpT: -1e9,
    contest: null, rimDrive: null, rimJump: false,
  };
}
// Per-possession team state (kept for callers of the Wave-0 name).
export const newTeamAI = (rng) => newPoss(rng, -1);

// ----------------------------------------------------------------- brains (H3, H4, H7, H8)
export function createTeamBrain(g, side) {
  const tb = createTeamBrainRaw(g, side);
  tb.set = { onBall: 'auto', help: 'full', coverage: 'auto', defense: 'man', script: null, human: false };
  return tb;
}

function ensureBrains(g) {
  if (!g.tb) g.tb = [createTeamBrain(g, 0), createTeamBrain(g, 1)];
  if (!g.tai) g.tai = [g.tb[0].poss, g.tb[1].poss];
}

// Possession change (H4): fresh per-possession plans for both sides; persistent brains stay.
export function onPossession(g, side, how) {
  ensureBrains(g);
  for (const s of [side, 1 - side]) {
    const t = newPoss(g.rng, s);
    g.tai[s] = t;
    g.tb[s].poss = t;
    g.tb[s].scramble.clear();
  }
  const h = g.handler ? g.handler() : null;
  g.tb[side].shape = pickShape(g, side, h);
  for (const q of g.players) { q.ai.ask = null; q.ai.jit = jitter(g); q.ai.laneT = 0; q.ai.laneEscT = 0; q.ai.cut = null; }
}

// New period (H4): fresh plans, the scoring run resets, matchups are re-run.
export function onPeriod(g) {
  ensureBrains(g);
  for (let s = 0; s < 2; s++) {
    const t = newPoss(g.rng, s);
    g.tai[s] = t;
    const tb = g.tb[s];
    tb.poss = t; tb.period = g.quarter; tb.run = { side: -1, pts: 0, since: 0 };
    if (tb.set && tb.set.human) tb.set.human = false;
    computeMatchups(g, s);
  }
}

// Game event tap (H7): scoring runs, timeouts, subs (matchups and the Floor Grid shape are redone).
export function onEvent(g, e) {
  if (!g.tb || !e) return;
  if (e.k === 'score') {
    for (let s = 0; s < 2; s++) {
      const r = g.tb[s].run;
      if (r.side === e.team) r.pts += e.pts;
      else { r.side = e.team; r.pts = e.pts; }
      r.since = 0;
    }
  } else if (e.k === 'timeout') {
    for (let s = 0; s < 2; s++) g.tb[s].run = { side: -1, pts: 0, since: 0 };
  } else if (e.k === 'sub') {
    computeMatchups(g, 0); computeMatchups(g, 1);
    for (let s = 0; s < 2; s++) g.tb[s].shape = pickShape(g, s, g.handler ? g.handler() : null);
  }
}

export const recordPerception = metered(recordPerceptionRaw);
// Wave-0 signature: see(p, ticksAgo) → {x, z, vx, vz, state, shootHold}.
export const see = seeTicks;

// Coach (H8): time since the last basket feeds the run tracker; expired asks and pinches are dropped.
const ASK_TICKS = 120;    // an ask expires after 2.0 s (AI §11.2)
const PINCH_TICKS = 20;   // a Pinch edge keeps the double on for 1/3 s; holding it refreshes it
export const coachTick = metered(function coachTick(g) {
  if (!g.tb) return;
  if (g.phase === 'play' && g.clockRun) for (let s = 0; s < 2; s++) g.tb[s].run.since += DT;
  for (let s = 0; s < 2; s++) {
    const t = g.tai[s];
    if (t.ask && g.tickN - t.ask.t > ASK_TICKS) t.ask = null;
    if (t.pinch && g.tickN - t.pinch.t > PINCH_TICKS) t.pinch = null;
  }
});

// Dead-ball coach call (H9): matchups are re-run (switch chains end at a dead ball, AI §9.8); a CPU
// side (no humans) facing an opponent run of its tier's runTO points calls a timeout. Subs on energy
// are a later build step.
export function coachDeadBall(g, kind) {
  const plan = { timeout: null, subs: [] };
  if (!g.tb) return plan;
  computeMatchups(g, 0); computeMatchups(g, 1);
  if (typeof g.startTimeout !== 'function') return plan;
  for (let s = 0; s < 2; s++) {
    if ((g.seats || []).some((st) => st.side === s)) continue;
    const tb = g.tb[s], prof = profileFor(g, s), r = tb.run;
    if (tb.timeouts > 0 && r.side === 1 - s && r.pts >= prof.runTO) { plan.timeout = { side: s, by: 'cpu', reason: 'run' }; break; }
  }
  return plan;
}

// Human coaching calls (CA-5): press / help rules apply now; coverage, shape and script are stored
// for the coverage, zone and Game Script steps. A human call holds until the next quarter.
export function applyCoach(g, side, call) {
  ensureBrains(g);
  const set = g.tb[side].set;
  if (call.press) set.onBall = call.press === 'neutral' ? 'neutral' : call.press;
  if (call.help) set.help = call.help;
  if (call.cover) set.coverage = call.cover;
  if (call.shape) set.defense = call.shape;
  if (call.script) set.script = call.script;
  set.human = true;
  return true;
}

// Matchup (H5).
export function matchOf(g, p) { return matchOfRaw(g, p); }

// ----------------------------------------------------------------- geometry helpers (offense)
function iconBit(g, p, t) {
  const mates = g.players.filter((m) => m.side === p.side && m !== p).sort((a, b) => a.slot - b.slot);
  const i = mates.indexOf(t);
  return i < 0 ? 0 : PAD.icon1 << i;
}

function nearestOpp(g, p, x = p.x, z = p.z) {
  let best = null, bd = 1e9;
  for (const o of g.players) {
    if (o.side === p.side) continue;
    const d = Math.hypot(o.x - x, o.z - z);
    if (d < bd) { bd = d; best = o; }
  }
  return { o: best, d: bd };
}

// Distance of the closest defender to the passing lane p -> m (and to the catch point).
function laneRisk(g, p, m) {
  const ax = m.x - p.x, az = m.z - p.z, L2 = ax * ax + az * az || 1;
  let best = 1e9;
  for (const o of g.players) {
    if (o.side === p.side) continue;
    let t = ((o.x - p.x) * ax + (o.z - p.z) * az) / L2;
    t = clamp(t, 0.12, 1);
    const d = Math.hypot(p.x + ax * t - o.x, p.z + az * t - o.z);
    if (d < best) best = d;
  }
  return best;
}

// Is there a clear path to the rim? Defenders who are beaten (behind the handler) don't count.
function laneInfo(g, p) {
  const hx = attackX(p.side);
  const dx = hx - p.x, dz = -p.z, d = Math.hypot(dx, dz) || 1, ux = dx / d, uz = dz / d;
  let blockers = 0, first = null, firstT = 1e9;
  for (const o of g.players) {
    if (o.side === p.side || o.state === 'stumble') continue;
    const rx = o.x - p.x, rz = o.z - p.z;
    const t = rx * ux + rz * uz, lat = Math.abs(rx * uz - rz * ux);
    if (t < -0.2 || t > d + 0.6) continue;
    if (lat < 1.0 + (t < 2 ? 0.25 : 0)) { blockers++; if (t < firstT) { firstT = t; first = o; } }
  }
  return { open: blockers === 0, blockers, first, firstT, ux, uz, d };
}

function shotEP(g, p, x, z, catchShoot) {
  const hx = attackX(p.side);
  const d = Math.hypot(hx - x, z);
  if (d > 9.6) return 0;
  const three = isThree(x, z, hx);
  const c = g.contestAt(p.side, p.height, x, z, hx);
  const prob = g.botShotProb(p, d, three, c);
  return prob * (three ? 3 : 2) * (catchShoot ? 1.03 : 1);
}

function towardRim(m) {
  const hx = attackX(m.side);
  const dx = hx - m.x, dz = -m.z, d = Math.hypot(dx, dz) || 1;
  const sp = Math.hypot(m.vx, m.vz);
  return sp > 0.5 ? (m.vx * dx + m.vz * dz) / (d * sp) : 0;
}

function bestPass(g, p, opts = {}) {
  let best = null;
  const hx = attackX(p.side);
  for (const m of g.players) {
    if (m.side !== p.side || m === p) continue;
    if (m.state !== 'free' && m.state !== 'recover') continue;
    if (Math.abs(m.x) > COURT.HALF_L - 0.2 || Math.abs(m.z) > COURT.HALF_W - 0.2) continue;
    const dm = dist(p, m);
    if (dm < 1.6 || dm > 17) continue;
    if (opts.aheadOnly && alongOf(p.side, m.x) > alongOf(p.side, p.x) - 4) continue;
    const risk = laneRisk(g, p, m);
    if (risk < 0.8) continue;
    const open = nearestOpp(g, m).d;
    let ep = shotEP(g, m, m.x + m.vx * 0.35, m.z + m.vz * 0.35, true);
    const dRim = Math.hypot(hx - m.x, m.z);
    if (dRim < 3.2 && open > 1.5) ep = Math.max(ep, 1.2 + 0.25 * (m.r.close / 100));
    let lob = false;
    if (m.r.dunk >= 68 && open > 1.1 && towardRim(m) > 0.5 && g.alleyEligible(p, m)) { ep = Math.max(ep, 1.45); lob = true; }
    if (open < 1.0) ep *= 0.75;
    const score = ep - (risk < 1.25 ? 0.25 : 0) - dm * 0.008;
    if (!best || score > best.score) best = { to: m, score, lob };
  }
  return best;
}

function predictLanding(b) {
  const H = 2.5;
  if (b.y > H) {
    const t = (b.vy + Math.sqrt(Math.max(0, b.vy * b.vy + 2 * GRAVITY * (b.y - H)))) / GRAVITY;
    const tt = Math.min(t, 1.4);
    return { x: b.x + b.vx * tt, z: b.z + b.vz * tt };
  }
  return { x: b.x + b.vx * 0.25, z: b.z + b.vz * 0.25 };
}

// ----------------------------------------------------------------- team planning (every tick)
export const teamThink = metered(function teamThink(g) {
  if (g.phase !== 'play') return;
  ensureBrains(g);
  const b = g.ball;
  const h = b.state === 'held' ? g.byId(b.owner) : null;
  for (let side = 0; side < 2; side++) {
    const tai = g.tai[side];
    const prof = profileFor(g, side);
    if (g.poss === side) tai.possT += DT;
    const passTo = b.state === 'pass' && b.pass ? g.byId(b.pass.to) : null;
    const offense = (h && h.side === side) || (passTo && passTo.side === side);
    if (offense) offenseThink(g, side, tai, h, prof);
    if (g.poss === 1 - side) defenseTick(g, side, h, prof);
    else { tai.helper = 0; tai.helpRoll = null; }
  }
});

function offenseThink(g, side, tai, h, prof) {
  // Floor Grid: every 0.5 s, and at once when the ball changes hands or a cut ends
  const owner = h ? h.id : 0;
  if (owner !== tai.lastOwner) { tai.lastOwner = owner; tai.gridDirty = true; }
  tai.spotT -= DT;
  if (tai.gridDirty || tai.spotT <= 0) assignSpots(g, side, h);
  if (!h || h.side !== side) return;
  driveCheck(g, side, h, prof);
  const hAlong = alongOf(side, h.x);
  const half = hAlong < 10;
  if (half && brainDue(g, side)) cutGate(g, side, h, prof);
  // pick-and-roll (v2 screen action until the Screen machine lands)
  const pnr = tai.pnr;
  if (pnr) {
    pnr.t += DT;
    const scr = g.byId(pnr.scr);
    // the action belongs to its handler: once the ball is in anyone else's hands (a kick-out during the
    // roll included) the roller rejoins the Floor Grid instead of finishing a roll into the new spacing
    if (h.id !== pnr.h || (pnr.phase !== 'roll' && scr.state !== 'free')) { endPnr(g, tai, scr); return; }
    if (pnr.phase === 'go' && pnr.t > 3.5) { endPnr(g, tai, scr); return; }
    if (pnr.phase === 'set') {
      const hd = rimDist(h, side), sd = rimDist(scr, side);
      if (hd < sd - 0.2 || pnr.t > 1.7) { pnr.phase = 'roll'; pnr.t = 0; scr.ai.screen = false; }
    } else if (pnr.phase === 'roll' && pnr.t > 2.4) endPnr(g, tai, scr);
    return;
  }
  tai.pnrCd -= DT;
  tai.pnrCheck -= DT;
  // a ball screen waits for a running cut to finish (two actions would share the lane)
  if (tai.pnrCd <= 0 && tai.pnrCheck <= 0 && half && hAlong > 5 && hAlong < 9.5 && g.shotClock > 7 && h.state === 'free' && !g.players.some((q) => q.side === side && q.ai.cut)) {
    tai.pnrCheck = 1;
    if (g.rng() < 0.55) {
      const scr = [4, 3].map((s) => g.players.find((p) => p.side === side && p.slot === s))
        .find((p) => p && p !== h && !p.ctrl && p.state === 'free' && !p.ai.cut);
      if (scr) startPnr(g, side, h, scr);
    }
  }
}

// The body the ball screen is set on: the handler's defender while he is guarding him; when the
// defender has sagged off (help, a switch in flight) the screen goes 1.5 m ahead of the handler toward
// the rim instead of chasing a defender who is nowhere near the ball.
const SCREEN_ON_R = 2.5;
function screenAnchor(g, h, ux, uz) {
  const hd = matchOf(g, h);
  if (hd && dist(hd, h) < SCREEN_ON_R) return hd;
  return { x: h.x + ux * 1.5, z: h.z + uz * 1.5 };
}

function startPnr(g, side, h, scr) {
  const hx = attackX(side);
  const dx = hx - h.x, dz = -h.z, dl = Math.hypot(dx, dz) || 1;
  const n0z = dx / dl;
  const dir = n0z * h.z > 0 ? -1 : 1;
  // the screen point (same geometry screener() uses) must be clear: a spacer parked there would be run
  // over by the screen and the roll, so the action waits for the next read instead
  const ux = dx / dl, uz = dz / dl, nx = -uz * dir, nz = ux * dir, hd = screenAnchor(g, h, ux, uz);
  const spot = { x: hd.x + nx * 0.75 - ux * 0.1, z: hd.z + nz * 0.75 - uz * 0.1 };
  for (const q of g.players) if (q.side === side && q !== h && q !== scr && dist(q, spot) < GRID.SCREEN_CLEAR) return;
  g.tai[side].pnr = { scr: scr.id, h: h.id, phase: 'go', t: 0, dir, pop: scr.r.three >= 72 && g.rng() < 0.5, spot };
  scr.ai.cut = null;
  g.tai[side].gridDirty = true;
}

function endPnr(g, tai, scr) {
  tai.pnr = null; tai.pnrCd = rnd(g, 3, 6);
  tai.gridDirty = true;
  if (scr) scr.ai.screen = false;
}

// Shot start hook (AI §13): kept for game.js. Contests are perception-driven now (defense.js
// contestJumper reads the shooter through contestMs), so nothing is decided here.
export function onShotStart() {}
export const onGather = onShotStart;

// ----------------------------------------------------------------- per-player brain
export const botThink = metered(function botThink(g, p) {
  const ai = p.ai, out = ai.out;
  out.mx = 0; out.mz = 0; out.rx = 0; out.rz = 0; out.b = 0; out.e = null; out.cmd = null;
  const ph = g.phase, b = g.ball;
  if (ph === 'pregame' || ph === 'break' || ph === 'final' || ph === 'timeout') { ai.gest = null; return out; }
  observeCaps(g, p);
  if (ph === 'ft') { if (g.ft && g.ft.shooter === p.id) ftShooter(g, p, out); return out; }
  if (g.tipLive) { tipoff(g, p, out); return out; }
  switch (p.state) {
    case 'shoot': shooterHold(g, p, out); playGesture(p, out); return out;
    case 'drive': finisherHold(g, p, out); return out;
    case 'move': moveHold(g, p, out); return out;
    case 'fake': fakeHold(g, p, out); return out;
    case 'stumble': case 'freeze': case 'stagger': case 'catch': case 'plant': playGesture(p, out); return out;
    case 'inbound': inbounder(g, p, out); return out;
    default: break;
  }
  if (b.state === 'dead') { offCmd(p, out); deadBall(g, p, out); return out; }
  if (b.state === 'held' && b.owner === p.id) {
    offCmd(p, out);
    handler(g, p, out);
    keepInside(p, out);
    playGesture(p, out);
    return out;
  }
  ai.gest = null; ai.escRun = 0;
  if (b.state === 'pass') {
    const to = g.byId(b.pass.to);
    if (to === p) { offCmd(p, out); receive(g, p, out); return out; }
    if (to.side === p.side) { offCmd(p, out); offBall(g, p, out); } else defend(g, p, out);
    return out;
  }
  if (b.state === 'shot' || b.state === 'loose') { offCmd(p, out); reboundPlay(g, p, out); return out; }
  const h = g.byId(b.owner);
  if (h.side === p.side) { offCmd(p, out); offBall(g, p, out); } else defend(g, p, out);
  return out;
});

// Defensive command frame: Lockstance / Hands High / help / deny are re-sent every defending tick.
// Fixed-shape objects (no `delete`) keep the per-tick command monomorphic.
function defCmd(p, out) {
  const c = p.ai.cmdObj;
  c.stance = false; c.help = false; c.deny = false; c.handsUp = false;
  out.cmd = c;
  p.ai.wasDef = true;
  return c;
}
// Leaving defense: clear the persistent defensive flags once.
const OFF_CMD = Object.freeze({ stance: false, help: false, deny: false, handsUp: false });
function offCmd(p, out) {
  const ai = p.ai;
  if (!ai.wasDef && !ai.handsSent) return;
  out.cmd = OFF_CMD;
  ai.wasDef = false; ai.handsSent = false;
}
function finishDefCmd(p, out) {
  const c = out.cmd;
  if (c) p.ai.handsSent = !!c.handsUp;
}

// ----------------------------------------------------------------- Clean Release (R2, GP §8.3, §17.1.3)
// Bot release σ by family; Release Sharpness already divides it (tune.js makeProfile).
export function releaseMs(prof, rng, idealMs, kind = 'jumper') {
  const sig = kind === 'ft' ? prof.sigFt : kind === 'finish' ? prof.sigFinish : prof.sigJumper;
  return Math.max(0, idealMs + gauss(rng) * sig);
}
// Hold West through a timed action and let go at relMs with the exact sub-frame edge, like a human
// client's input pipeline (GP §3.4): p.shotMs is the ms since the press at the start of this frame,
// so the release lands in this frame when shotMs + 16.7 > relMs, at ms = relMs − shotMs.
function timedRelease(g, p, out, ref, ideal, kind, bit = PAD.shoot) {
  const ai = p.ai;
  if (ai.relFor !== ref) { ai.relFor = ref; ai.relMs = releaseMs(profileFor(g, p.side), g.rng, ideal, kind); }
  const start = Number.isFinite(p.shotMs) ? p.shotMs : 0;
  if (start + FRAME_MS <= ai.relMs) { out.b |= bit; return false; }
  if (bit) out.e = [[bit, clamp(Math.round(ai.relMs - start), 0, Math.floor(FRAME_MS))]];
  return true;
}
// The timed jumper the server is running: v3 Clean Release (`p.shot`, or the jumper with an ideal) or
// null on the v2 frame meter.
const timedShot = (p) => (p.shot && Number.isFinite(p.shot.ideal) ? p.shot : p.jumper && Number.isFinite(p.jumper.ideal) ? p.jumper : null);

function shooterHold(g, p, out) {
  const ai = p.ai, sh = timedShot(p);
  if (sh) { timedRelease(g, p, out, sh, sh.ideal, 'jumper'); return; }
  if (p.shootHold < ai.releaseAt) out.b |= PAD.shoot;
}

// Finish Window (GP §9.4): a timed finish is released at its ideal + N(0, σ_finish) (West, or the RS
// for an RS-hold finish); untimed slams just keep the button down. The stick keeps pointing at the rim.
function finisherHold(g, p, out) {
  const ai = p.ai, f = p.fin;
  const rx = attackX(p.side), dx = rx - p.x, dz = -p.z, d = Math.hypot(dx, dz) || 1;
  out.mx = dx / d; out.mz = dz / d;
  if (f && f.timed !== false && Number.isFinite(f.ideal) && !f.released) {
    if (ai.finRS) {
      if (!timedRelease(g, p, out, f, f.ideal, 'finish', 0)) { out.rx = ai.finRS.x; out.rz = ai.finRS.z; }
      else ai.finRS = null;
    } else timedRelease(g, p, out, f, f.ideal, 'finish');
    return;
  }
  if (ai.finRS && f && !f.released) { out.rx = ai.finRS.x; out.rz = ai.finRS.z; return; }
  ai.finRS = null;
  out.b |= PAD.shoot;
}

// Line Routine (GP §8.7): press after the pre-shot wait, release at the FT ideal + N(0, σ_ft). The v2
// meter path holds to the profile's release frame.
function ftShooter(g, p, out) {
  const ft = g.ft, ai = p.ai;
  if (ft.state !== 'wait') return;
  // a new attempt (new routine object, next shot of the trip, or its wait clock restarted) re-arms
  if (ai.ftArm !== ft || ai.ftArmN !== ft.n || ft.t < (ai.ftLastT ?? 0)) { ai.ftArm = ft; ai.ftArmN = ft.n; ai.ftPressed = false; }
  ai.ftLastT = ft.t;
  const ideal = Number.isFinite(ft.ideal) ? ft.ideal : p.shot && p.shot.ft && Number.isFinite(p.shot.ideal) ? p.shot.ideal : null;
  if (!ai.ftPressed && !(p.shootHold > 0)) {
    if (ft.t >= ai.ftWait) { out.b |= PAD.shoot; ai.ftPressed = true; ai.relFor = null; }
    return;
  }
  ai.ftPressed = true;
  if (ideal != null) { timedRelease(g, p, out, ft, ideal, 'ft')  /* relFor was cleared at the press: one draw per attempt */; return; }
  if (p.shootHold < ai.releaseAt) out.b |= PAD.shoot;
}

// A move in flight: the left stick keeps the line (toward the rim, or away from it for a Rewind
// Step), the gesture finishes, a chained move is sent inside the branch window (the server buffers it
// BUFFER_MS), and a Rewind Step goes up into the jumper once the shot window opens.
function moveHold(g, p, out) {
  const ai = p.ai;
  const rx = attackX(p.side), dx = rx - p.x, dz = -p.z, d = Math.hypot(dx, dz) || 1;
  const back = ai.moveThen === 'shoot';
  out.mx = (back ? -dx : dx) / d; out.mz = (back ? -dz : dz) / d;
  if (playGesture(p, out)) return;
  const hasBall = g.ball.state === 'held' && g.ball.owner === p.id;
  if (!hasBall) return;
  const c = caps(g);
  if (back && c.moves && inShotWindow(p)) { pressWest(g, p, out); ai.moveThen = null; return; }
  if (ai.chainLeft > 0 && c.moves && inBranch(p)) {
    ai.chainLeft--;
    const prof = profileFor(g, p.side);
    const F = handFrame(p, HF);
    const rd = readDefender(g, p, matchOf(g, p), prof, F);
    const mv = pickMove(g, p, prof, rd, { spd: Math.hypot(p.vx, p.vz), rimD: d, v3: true, chain: true });
    if (mv) startHandleMove(g, p, mv, true);
  }
}
const HF = {};

// Pump fake in flight (GP §8.6): the defender who left his feet gets the jumper (a second press
// starts it 60 ms quicker); otherwise the handler rides the fake into a drive.
function fakeHold(g, p, out) {
  const ai = p.ai, prof = profileFor(g, p.side);
  const def = matchOf(g, p);
  const rx = attackX(p.side), dx = rx - p.x, dz = -p.z, d = Math.hypot(dx, dz) || 1;
  out.mx = dx / d; out.mz = dz / d;
  if (def) {
    const dp = seeMs(def, prof.offReadMs, FK);
    if (dp.y > 0.25 && dist(dp, p) < 2.6 && g.tickN - ai.pumpT > 6) { pressWest(g, p, out); ai.plan = null; return; }
  }
  out.b |= PAD.sprint;
  ai.plan = { type: 'drive' };
}
const FK = {};

// West press with the ball (jumper or finish start), remembered so the button is not dropped before
// the server's timed action shows up (a v3 finish gather can begin a few ticks after the press).
function pressWest(g, p, out) {
  out.b |= PAD.shoot;
  p.ai.pressT = g.tickN;
  p.ai.relFor = null;
}
const PRESS_GRACE = 24; // ticks the bot keeps West down waiting for the shot / finish state

function tipoff(g, p, out) {
  const b = g.ball;
  if (p.slot === 4) {
    seek(p, out, b.x, b.z, { arrive: 0.5, sprint: false });
    const lvl = profileFor(g, p.side).lvl;
    if (p.y === 0 && b.vy < 1.0 && b.y > 3.0 && g.rng() < 0.18 + 0.08 * lvl) out.b |= PAD.lob; // North = Rise (tip)
  }
}

function inbounder(g, p, out) {
  const inb = g.inb;
  if (!inb || inb.t < p.ai.inbWait) return;
  const recv = g.byId(inb.recv);
  let target = recv;
  if (nearestOpp(g, recv).d < 1.1 || dist(p, recv) > 8 || inb.t > 2.4) {
    const bp = bestPass(g, p);
    if (bp) target = bp.to;
  }
  out.b |= iconBit(g, p, target);
}

function receive(g, p, out) {
  const b = g.ball;
  if (b.pass.lob) {
    const L = predictLanding({ x: b.x, y: b.y, z: b.z, vx: b.vx, vy: b.vy, vz: b.vz });
    seek(p, out, L.x, L.z, { arrive: 0.15 });
  } else {
    const dx = b.x - p.x, dz = b.z - p.z, d = Math.hypot(dx, dz) || 1;
    out.mx = (dx / d) * 0.45; out.mz = (dz / d) * 0.45;
  }
}

function deadBall(g, p, out) {
  if (g.ftSpots && g.ftSpots.has(p.id)) {
    const s = g.ftSpots.get(p.id);
    seek(p, out, s.x, s.z, { arrive: 0.15, sprint: false });
    return;
  }
  const side = g.nextPoss >= 0 ? g.nextPoss : g.poss;
  if (side === p.side) {
    // drift toward the frontcourt spots, unhurried
    const i = g.tai[side].spots.get(p.id);
    const t = i >= 0 && i !== undefined ? spotPoint(side, i) : W(side, 7 + p.slot, (p.slot - 2) * 2.5);
    const mid = { x: (t.x + 0) * 0.5, z: t.z };
    seek(p, out, mid.x, mid.z, { sprint: false, arrive: 0.6 });
  } else if (side === 0 || side === 1) {
    const offSide = 1 - p.side;
    const man = matchOf(g, p);
    const hp = W(offSide, 4.5, clamp((man ? man.z : 0) * 0.5, -4, 4));
    seek(p, out, hp.x, hp.z, { sprint: alongOf(offSide, p.x) > 12, arrive: 0.6 });
  }
}

// ----------------------------------------------------------------- ball handler
// v2 reads (shoot / pass / drive / probe / post / pick-and-roll) plus Wave 2's Handle Stick moves,
// pump fakes and Clean Release presses. Shot Diet replaces the reads in AI step 6.
const RS_GRACE = 40; // ticks an RS-hold finish is held waiting for the gather (GP §9.1 buffer 600 ms)
function handler(g, p, out) {
  const ai = p.ai, side = p.side, prof = profileFor(g, side), lvl = prof.lvl;
  const hx = attackX(side);
  ai.holdT += DT;
  const d = Math.hypot(hx - p.x, p.z);
  const along = alongOf(side, p.x);
  const sp = Math.hypot(p.vx, p.vz);
  const ux = (hx - p.x) / (d || 1), uz = -p.z / (d || 1);
  // a West press (or RS-hold finish) waiting for the server's timed action keeps its input down
  if (ai.finRS && g.tickN - ai.pressT < RS_GRACE) { out.mx = ux; out.mz = uz; out.rx = ai.finRS.x; out.rz = ai.finRS.z; return; }
  if (g.tickN - ai.pressT < PRESS_GRACE && g.tickN - ai.pumpT > PRESS_GRACE) { out.mx = ux; out.mz = uz; out.b |= PAD.shoot; return; }
  ai.finRS = null;
  // a gesture in flight owns the right stick; the left keeps the line
  if (gestureBusy(p)) { const L = laneInfo(g, p); out.mx = L.ux; out.mz = L.uz; return; }
  const sc = g.shotClock;
  const clockShort = g.clock < sc;
  const urgent = (g.clockRun || sc < 23) && (sc < 2.3 || (clockShort && g.clock < 2.3));

  if (urgent && (!ai.plan || ai.plan.type !== 'shoot')) ai.plan = { type: 'shoot' };
  ai.decT--;
  if (!ai.plan || (ai.decT <= 0 && ai.plan.type !== 'stepback' && ai.plan.type !== 'post' && ai.plan.type !== 'pnr')) {
    ai.decT = Math.round((prof.decideMs * 60) / 1000) + Math.floor(g.rng() * 6);
    ai.plan = decideHandler(g, p, d, along, urgent, lvl, prof);
  }
  const plan = ai.plan;
  switch (plan.type) {
    case 'shoot': {
      pressWest(g, p, out);
      ai.releaseAt = releaseFrame(prof, g.rng);
      if (sp > 1.5 && towardRim(p) > 0.3 && d < DRIVE_RANGE && p.r.dunk >= 60 && p.stamina > 0.1) out.b |= PAD.sprint;
      ai.plan = null; ai.escRun = 0;
      return;
    }
    case 'pump': {
      // tap West (< PUMP_MS): the server turns it into a pump fake; fakeHold rides it
      out.b |= PAD.shoot;
      ai.pumpT = g.tickN;
      ai.relFor = 'pump'; ai.relMs = 0;   // a tap: B grades a bot release at relMs (0 = pump fake)
      ai.plan = { type: 'drive' };
      return;
    }
    case 'pass': {
      out.b |= iconBit(g, p, plan.to) | (plan.lob ? PAD.lob : 0);
      ai.plan = null; ai.escRun = 0;
      return;
    }
    case 'move': {
      // Handle Stick: the gesture goes out over the next ticks (botThink plays it after this)
      const L = laneInfo(g, p);
      out.mx = L.ux; out.mz = L.uz;
      startHandleMove(g, p, plan.mv, caps(g).moves);
      ai.plan = plan.mv.then === 'drive' ? { type: 'drive' } : null;
      return;
    }
    case 'stepback': {
      // v2 server only (no move FSM): LS away from the rim + West = step-back jumper
      plan.t++;
      const L = laneInfo(g, p);
      out.mx = -L.ux; out.mz = -L.uz;
      if (sp > 1.3 && towardRim(p) < -0.4) { pressWest(g, p, out); ai.releaseAt = releaseFrame(prof, g.rng); ai.plan = null; }
      else if (plan.t > 25) ai.plan = null;
      return;
    }
    case 'post': {
      plan.t += DT;
      out.b |= PAD.lt;
      const L = laneInfo(g, p);
      seek(p, out, hx - L.ux * 1.4, -L.uz * 1.4, { sprint: false });
      if (d < 2.7 || plan.t > 2.6) { pressWest(g, p, out); ai.releaseAt = releaseFrame(prof, g.rng); ai.plan = null; }
      return;
    }
    case 'drive': return driveAtRim(g, p, out, d, lvl, prof);
    case 'push': {
      const t = W(side, 6.8, clamp(p.z * 0.6, -4, 4));
      const tai = g.tai[side];
      seek(p, out, t.x, t.z, { sprint: !tai.walkUp && tai.possT < 5, minSta: 0.15 });
      return;
    }
    case 'pnr': {
      const pnr = g.tai[side].pnr;
      if (!pnr || pnr.h !== p.id) { ai.plan = null; return; }
      const scr = g.byId(pnr.scr);
      if (pnr.phase === 'go') { seek(p, out, p.x, p.z, { arrive: 0.5 }); return; }
      if (pnr.phase === 'set') {
        const nx = -uz * pnr.dir, nz = ux * pnr.dir;
        seek(p, out, scr.x + nx * 1.1 + ux * 1.6, scr.z + nz * 1.1 + uz * 1.6, { sprint: true });
        return;
      }
      ai.plan = null;
      return;
    }
    case 'probe':
    default: {
      plan.t = (plan.t || 0) + DT;
      seek(p, out, plan.x, plan.z, { sprint: false, arrive: 0.4 });
      if (plan.t > plan.dur) ai.plan = null;
    }
  }
}

const HFD = {}, PF = {};
// Handle Stick read: a defender squared up in front → maybe a move (rate by tier and handle).
function moveRead(g, p, prof, d) {
  const ai = p.ai;
  if (d > 9.5 || ai.holdT < 0.5 || (g.tickN - ai.lastMoveT) / TICK_HZ < HANDLE.GAP_S) return null;
  if (p.dribble === 'dead' || p.moveCd > 0 || g.rng() >= moveRate(p, prof)) return null;
  const F = handFrame(p, HFD);
  const rd = readDefender(g, p, matchOf(g, p), prof, F);
  return pickMove(g, p, prof, rd, { spd: Math.hypot(p.vx, p.vz), rimD: d, v3: caps(g).moves, chain: false });
}

// Pump-fake read (GP §8.6, AI §9.6 fly-by): just caught, a closer running at the handler faster than
// PUMP_CLOSE_V inside PUMP_R. Only once the server runs Clean Release (a v2 tap would shoot).
function pumpRead(g, p, prof, d) {
  if (!caps(g).shot || p.ai.holdT > HANDLE.PUMP_HOLD_T || d < 4.5) return false;
  const def = matchOf(g, p);
  if (!def) return false;
  const dp = seeMs(def, prof.offReadMs, PF);
  const dd = dist(dp, p);
  if (dd > HANDLE.PUMP_R || dd < 0.6) return false;
  const closing = ((p.x - dp.x) * dp.vx + (p.z - dp.z) * dp.vz) / dd;
  return closing > HANDLE.PUMP_CLOSE_V && g.rng() < HANDLE.PUMP_P * prof.discipline;
}

function decideHandler(g, p, d, along, urgent, lvl, prof) {
  const side = p.side, tai = g.tai[side];
  if (urgent) return { type: 'shoot' };
  const ask = askFor(g, p);
  if (ask) return ask;
  const sc = g.shotClock;
  if (along > 10.5) {
    if (tai.possT < 6 && !tai.walkUp) {
      const ahead = bestPass(g, p, { aheadOnly: true });
      if (ahead && ahead.score > 1.2) return { type: 'pass', to: ahead.to, lob: ahead.lob };
    }
    return { type: 'push' };
  }
  if (tai.pnr && tai.pnr.h === p.id && tai.pnr.phase !== 'roll') return { type: 'pnr' };
  if (pumpRead(g, p, prof, d)) return { type: 'pump' };
  // a real break needs a numbers edge: fewer than 3 defenders back between the ball and the rim
  let back = 0;
  for (const o of g.players) if (o.side !== side && alongOf(side, o.x) < along - 0.5) back++;
  const early = tai.possT < 4 && !tai.walkUp && back < 3;               // transition chance
  const setup = !early && sc > 14;
  const myEP = shotEP(g, p, p.x, p.z, false);
  const sp = Math.hypot(p.vx, p.vz);
  // patience: until the set has run (minT seconds) only great looks go up
  const patient = !early && tai.possT < tai.minT && sc > 6;
  const thr = patient ? 1.15 : early ? 1.0 : sc > 12 ? 0.95 : sc > 6 ? 0.84 : 0.5;
  const openD = nearestOpp(g, p).d;
  if (myEP >= thr && (!patient || openD > 3.0) && p.ai.holdT > 0.3 && d > 3.0 && (d > EURO_RANGE || sp < 1.5)) return { type: 'shoot' };
  const bp = bestPass(g, p);
  if (bp && bp.score > Math.max(myEP, patient ? 1.15 : 0.86) + 0.1 && p.ai.holdT > 0.45) return { type: 'pass', to: bp.to, lob: bp.lob };
  // early in the set the ball moves: swing it to a reasonable look before forcing a drive
  if (patient && p.ai.holdT > 1.0 && bp && bp.score > 0.6 && g.rng() < 0.45) return { type: 'pass', to: bp.to, lob: false };
  const lane = laneInfo(g, p);
  if (d < 8 && lane.open && p.stamina > 0.12 && (early || (!patient && (!setup || p.ai.holdT > 1.2)) || (patient && p.ai.holdT > 2.5 && g.rng() < 0.3))) return { type: 'drive' };
  // Handle Stick: a defender squared up in front
  const mv = moveRead(g, p, prof, d);
  if (mv) return { type: 'move', mv };
  const { o: def, d: dd } = nearestOpp(g, p);
  if (!caps(g).moves && def && dd < 1.4 && d > 6.1 && d < 7.0 && p.r.three >= 76 && g.rng() < 0.07) return { type: 'stepback', t: 0 };
  if ((p.slot >= 3 || p.r.close >= 82) && d < 5.0 && g.rng() < 0.3) return { type: 'post', t: 0 };
  if (p.ai.holdT > 2.0 && bp && bp.score > 0.5 && g.rng() < (setup ? 0.6 : 0.35)) return { type: 'pass', to: bp.to, lob: false };
  if (!patient && d < 9 && g.rng() < 0.2 + (sc < 8 ? 0.35 : 0)) return { type: 'drive' };
  // probe just behind the arc, unhurried
  const r = rnd(g, 7.0, 7.6), th = clamp(Math.atan2(p.z, Math.max(0.5, along)) + rnd(g, -0.5, 0.5), -1.05, 1.05);
  const t = W(side, r * Math.cos(th), r * Math.sin(th));
  return { type: 'probe', x: t.x, z: t.z, t: 0, dur: rnd(g, 0.7, 1.4) };
}

const RIMP = {};
// Attack the rim. The finish starts at the gather range: v3 = takeoff + speed·0.45 s (GP §9.1), v2 =
// DRIVE_RANGE. A rim protector set in the lane at floater range gets the Teardrop (RS down hold) on a
// v3 server; the West button is contextual there (Glide / Zag / Hammer with RT).
function driveAtRim(g, p, out, d, lvl, prof) {
  const hx = attackX(p.side);
  const L = laneInfo(g, p);
  let tx = hx - L.ux * 0.8, tz = -L.uz * 0.8;
  if (L.first && L.firstT < 2.4 && d > DRIVE_RANGE) {
    // sidestep the first defender in the lane
    const side = ((L.first.x - p.x) * L.uz - (L.first.z - p.z) * L.ux) > 0 ? -1 : 1;
    tx = p.x + L.ux * 2 + L.uz * side * 1.6;
    tz = p.z + L.uz * 2 - L.ux * side * 1.6;
  }
  seek(p, out, tx, tz, { sprint: p.stamina > 0.18, minSta: 0.1 });
  const sp = Math.hypot(p.vx, p.vz);
  const tw = towardRim(p);
  const c = caps(g);
  if (sp > 1.8 && tw > 0.4) {
    const def = L.first;
    if (c.fin) {
      // Teardrop over a set rim protector (RS down = away from the rim, held to the release)
      if (def && d > FINISHES.teardrop.range[0] + 0.3 && d < FINISHES.teardrop.range[1] - 0.2 && L.firstT < 2.2 && (p.r.close ?? 60) >= 60) {
        const dp = seeMs(def, prof.offReadMs, RIMP);
        if (Math.hypot(dp.vx, dp.vz) < 1.2 && g.rng() < 0.5) {
          out.mx = L.ux; out.mz = L.uz;
          p.ai.finRS = { x: -L.ux, z: -L.uz };
          out.rx = p.ai.finRS.x; out.rz = p.ai.finRS.z;
          p.ai.pressT = g.tickN; p.ai.relFor = null;
          out.b &= ~PAD.sprint;
          p.ai.plan = null;
          return;
        }
      }
      const gather = FINISHES.glide.takeoff + sp * GP.FINISH.GATHER_LOOK + 0.1;
      if (d < Math.min(gather, DRIVE_RANGE + 0.8)) {
        out.mx = L.ux; out.mz = L.uz;
        pressWest(g, p, out);
        if (p.r.dunk >= 60 && (p.gas ?? p.stamina) > 0.08 && g.rng() < 0.4 + p.r.dunk / 200) out.b |= PAD.sprint;
        else out.b &= ~PAD.sprint;
        p.ai.plan = null;
        return;
      }
    } else {
      if (d < EURO_RANGE - 0.1 && d > 2.3 && def && L.firstT < 1.8 && g.rng() < 0.05) {
        out.mx = L.uz; out.mz = -L.ux;              // lateral stick → eurostep (v2 rule)
        out.mx += L.ux * 0.2; out.mz += L.uz * 0.2;
        pressWest(g, p, out);
        p.ai.plan = null;
        return;
      }
      if (d < DRIVE_RANGE - 0.15) {
        out.mx = L.ux; out.mz = L.uz;
        pressWest(g, p, out);
        if (p.r.dunk >= 60 && p.stamina > 0.08 && g.rng() < 0.4 + p.r.dunk / 200) out.b |= PAD.sprint;
        else out.b &= ~PAD.sprint;
        p.ai.plan = null;
        return;
      }
    }
  }
  if (p.ai.holdT > 7) p.ai.plan = null;
}

// ----------------------------------------------------------------- off-ball offence (Floor Grid)
const TGT = {}, WPT = {}, WPT_S = {};
function offBall(g, p, out) {
  const side = p.side, tai = g.tai[side];
  if (g.inb && g.inb.recv === p.id) {
    const inbody = g.byId(g.inb.by);
    const ix = -Math.sign(inbody.x) * (Math.abs(inbody.x) > COURT.HALF_L ? 1 : 0);
    const iz = -Math.sign(inbody.z) * (Math.abs(inbody.z) > COURT.HALF_W ? 1 : 0);
    const wig = Math.sin(g.tickN * 0.05 + p.id) * 1.4;
    seek(p, out, inbody.x + ix * 3.2 + iz * wig, inbody.z + iz * 3.2 + ix * wig, { sprint: false });
    return;
  }
  const pnr = tai.pnr;
  if (pnr && pnr.scr === p.id) { screener(g, p, out, pnr); return; }
  if (p.ai.cut) {
    // a Timed Cut runs until it times out or fills out (then the spot below takes over); a requested
    // cut or screen point (no kind) is held until its clock runs out
    const c = p.ai.cut;
    let live;
    if (c.kind) live = stepCut(g, p);
    else {
      c.t -= DT;
      live = c.t > 0;
      if (!live) { p.ai.cut = null; p.ai.screen = false; tai.gridDirty = true; }
    }
    if (live) {
      seek(p, out, c.x, c.z, { sprint: true });
      // a cutter bends around spacers (lighter than a spacer's own give: the cut keeps its line)
      avoid(g, p, out, GRID.MOVER_SEP_R, GRID.MOVER_SEP_K, GRID.SEP_LOOK, g.handler());
      return;
    }
  }
  const t = spotTarget(g, p, TGT);
  const far = Math.hypot(t.x - p.x, t.z - p.z);
  // spacing on the move (AI §6.3): route the run around off-ball teammates, then steer around anyone
  // who still gets close (and step aside for cutters and screeners)
  const b = g.ball, h = b.state === 'held' ? g.byId(b.owner) : null;
  const w = route(g, p, t.x, t.z, GRID.ROUTE_R, h, WPT);
  seek(p, out, w.x, w.z, { sprint: far > GRID.SPRINT_D, arrive: GRID.ARRIVE, slow: w.x === t.x && w.z === t.z ? 0.8 : 0.1 });
  avoid(g, p, out, GRID.SEP_R, GRID.SEP_K, GRID.SEP_LOOK, h);
  // and never run through the ball: keep HANDLER_R off the handler (his screen and his drive need it)
  if (h && h !== p) {
    const dx = p.x - h.x, dz = p.z - h.z, d = Math.hypot(dx, dz);
    if (d < GRID.HANDLER_R && d > 1e-3) {
      const w = (GRID.HANDLER_R - d) / GRID.HANDLER_R * GRID.SEP_K;
      out.mx += (dx / d) * w; out.mz += (dz / d) * w;
      const l = Math.hypot(out.mx, out.mz);
      if (l > 1) { out.mx /= l; out.mz /= l; }
    }
  }
  unpin(g, p, out, h, t, far);
}

// Personal space (AI §15: no off-ball pair under 3 m for long). The separation pushes are radial, so a
// spacer caught between two bodies (the handler on one side, a screener or roller running past on the
// other) gets pushes that cancel and he stands still inside both radii. When a non-handler teammate is
// inside ESC_R for ESC_T while the two are not already parting at ESC_PART m/s (a cutter running past,
// or a roller sliding by a parked dunker, is gone by then and the spacer keeps his spot), steer toward the open direction instead: of 8 headings, the one
// whose 1.2 m step ends farthest from every teammate (the handler included, each 0.4 s ahead),
// tie-broken toward the spot.
const ESC_R = 3.1, ESC_T = 0.4, ESC_STEP = 1.2, ESC_LOOK = 0.4, ESC_SPRINT_R = 2.6, ESC_PART = 1.0;
const ESC_DIR = Array.from({ length: 8 }, (_, k) => [Math.cos((k * Math.PI) / 4), Math.sin((k * Math.PI) / 4)]);
function unpin(g, p, out, h, t, far) {
  let nd = Infinity, nq = null;
  for (const q of g.players) if (q.side === p.side && q !== p && q !== h) { const d = dist(p, q); if (d < nd) { nd = d; nq = q; } }
  if (nd >= ESC_R) { p.ai.crowdT = 0; return; }
  // a pair already pulling apart (a cutter running past a parked dunker) resolves itself: no clock
  const sep = ((p.x - nq.x) * (p.vx - nq.vx) + (p.z - nq.z) * (p.vz - nq.vz)) / (nd || 1);
  if (sep > ESC_PART) return;
  p.ai.crowdT += DT;
  if (p.ai.crowdT < ESC_T) return;
  let bx = 0, bz = 0, best = -Infinity;
  const tx = far > 1e-3 ? (t.x - p.x) / far : 0, tz = far > 1e-3 ? (t.z - p.z) / far : 0;
  for (const [cx, cz] of ESC_DIR) {
    const x = p.x + cx * ESC_STEP, z = p.z + cz * ESC_STEP;
    if (Math.abs(x) > COURT.HALF_L - 0.6 || Math.abs(z) > COURT.HALF_W - 0.6) continue;
    let m = Infinity;
    for (const q of g.players) {
      if (q.side !== p.side || q === p) continue;
      m = Math.min(m, Math.hypot(x - (q.x + q.vx * ESC_LOOK), z - (q.z + q.vz * ESC_LOOK)));
    }
    const score = Math.min(m, ESC_R + 0.5) + 0.25 * (cx * tx + cz * tz);
    if (score > best) { best = score; bx = cx; bz = cz; }
  }
  if (best === -Infinity) return;
  const k = clamp((ESC_R - nd) / 0.8, 0.35, 1);
  out.mx = out.mx * (1 - k) + bx * k; out.mz = out.mz * (1 - k) + bz * k;
  const l = Math.hypot(out.mx, out.mz);
  if (l > 1e-6) { out.mx /= l; out.mz /= l; }
  // shoulder to shoulder: get out at full speed (the clock on a stacked pair is short)
  if (nd < ESC_SPRINT_R && (p.stamina ?? 1) > 0.15) out.b |= PAD.sprint;
}

function screener(g, p, out, pnr) {
  const side = p.side, hx = attackX(side);
  const h = g.byId(pnr.h);
  const dx = hx - h.x, dz = -h.z, dl = Math.hypot(dx, dz) || 1, ux = dx / dl, uz = dz / dl;
  const nx = -uz * pnr.dir, nz = ux * pnr.dir;
  const hd = screenAnchor(g, h, ux, uz);
  if (pnr.phase === 'go') {
    const tx = hd.x + nx * 0.75 - ux * 0.1, tz = hd.z + nz * 0.75 - uz * 0.1;
    // the Floor Grid keeps spacers off the screen point while he gets there
    const sp = pnr.spot || (pnr.spot = { x: tx, z: tz });
    if (Math.hypot(sp.x - tx, sp.z - tz) > 1.5) { sp.x = tx; sp.z = tz; g.tai[side].gridDirty = true; }
    // on the way, the run bends around spacers in its line (a screener who runs through a spacer pins
    // him between the screen and the ball); the last 1.5 m goes straight onto the screen point
    const d = Math.hypot(tx - p.x, tz - p.z);
    if (d > 1.5) {
      const w = route(g, p, tx, tz, GRID.ROUTE_R, h, WPT_S);
      seek(p, out, w.x, w.z, { arrive: 0.1 });
      avoid(g, p, out, GRID.MOVER_SEP_R, GRID.MOVER_SEP_K, GRID.SEP_LOOK, h);
    } else seek(p, out, tx, tz, { arrive: 0.1 });
    if (d < 0.45) { pnr.phase = 'set'; pnr.t = 0; p.ai.screen = true; }
  } else if (pnr.phase === 'set') {
    p.ai.screen = true;
  } else {
    p.ai.screen = false;
    if (!pnr.dest) {
      // roll to the open side of the rim (a dunker already parked there keeps his spot), or pop
      let t = W(side, 6.9, pnr.dir * Math.sign(nz || 1) * 4.5);
      if (!pnr.pop) {
        let best = -1;
        for (const c of [W(side, 1.3, nz * 0.8), W(side, 1.3, -nz * 0.8), W(side, 2.2, 0)]) {
          let m = 1e9;
          for (const q of g.players) if (q.side === side && q !== p && q !== h) m = Math.min(m, dist(q, c));
          if (m > best + 0.5) { best = m; t = c; }
        }
      }
      pnr.dest = t; g.tai[side].gridDirty = true; // the Floor Grid clears his landing spot
    }
    const t = pnr.dest;
    const w = route(g, p, t.x, t.z, GRID.ROUTE_R, h, WPT_S);
    seek(p, out, w.x, w.z, { sprint: true });
    avoid(g, p, out, GRID.MOVER_SEP_R, GRID.MOVER_SEP_K, GRID.SEP_LOOK, h);
  }
}

// ----------------------------------------------------------------- defence
function defend(g, p, out) {
  const ai = p.ai;
  const offSide = 1 - p.side;
  const hx = attackX(offSide);
  const prof = profileFor(g, p.side), lvl = prof.lvl;
  const man = matchOf(g, p);
  const b = g.ball;
  const h = b.state === 'held' ? g.byId(b.owner) : null;
  defCmd(p, out);

  // defensive three seconds (CA-4): past LANE.HARD the escape outranks every other job
  if ((ai.laneT || 0) >= LANE.HARD && laneEscape(g, p, out)) { finishDefCmd(p, out); return; }
  // contest a shooter (AI §9.6): perceived through contestMs, Rise timed to the release. The X-out
  // rotator who owns a dunker stays on him (the tagger contests the driver).
  const D = g.tai[p.side].def;
  const onDunker = D.rotator === p.id && D.rotTarget;
  if (contestJumper(g, p, out, prof, man, onDunker)) { finishDefCmd(p, out); return; }
  // the X-out rotator is already running at the man the tagger left: finish the rotation first
  if ((D.rotator === p.id || (D.beat && D.beat.pre && D.beat.pre.id === p.id)) && helpRole(g, p, out, prof)) { finishDefCmd(p, out); return; }
  // rim protection vs finishes
  if (protectRim(g, p, out, prof)) { finishDefCmd(p, out); return; }
  // leave the key before the 3-second call
  if (laneEscape(g, p, out)) { finishDefCmd(p, out); return; }
  // Collapse & Recover roles: tag, rotate, closeout
  if (helpRole(g, p, out, prof)) { exposureSwipe(g, p, out, h, prof); finishDefCmd(p, out); return; }
  // transition: get back first
  const ballAlong = alongOf(offSide, b.x);
  if (g.tai[offSide].possT < 4.5 && alongOf(offSide, p.x) > ballAlong + 1.0 && ballAlong > 3) {
    const t = W(offSide, 3.2, clamp((man ? man.z : 0) * 0.4, -3, 3));
    seek(p, out, t.x, t.z, { sprint: true, minSta: 0.1 });
    finishDefCmd(p, out);
    return;
  }
  if (h && man === h) {
    onBall(g, p, out, h, prof);
    exposureSwipe(g, p, out, h, prof);
  } else if (man) gravityHelp(g, p, out, man, h, prof);
  else seek(p, out, b.x, b.z, { sprint: false });
  finishDefCmd(p, out);
}

// ----------------------------------------------------------------- rebounds / loose balls
function reboundPlay(g, p, out) {
  const b = g.ball;
  const sh = g.shot;
  const shotSide = sh ? sh.side : b.lastSide;
  const hx = attackX(shotSide);
  const offense = p.side === shotSide;
  const L = b.state === 'loose' && b.y < 1.2 ? { x: b.x + b.vx * 0.15, z: b.z + b.vz * 0.15 } : predictLanding(b);
  const myD = Math.hypot(L.x - p.x, L.z - p.z);
  let rank = 0;
  for (const m of g.players) if (m.side === p.side && m !== p && Math.hypot(L.x - m.x, L.z - m.z) < myD) rank++;

  if (b.state === 'shot' && !b.rimTouched && b.flightT < 0.55 && sh && !sh.ft) {
    if (offense) {
      if (p.slot === 4 || (p.slot === 3 && (g.tickN + p.id) % 2 === 0) || (rank === 0 && myD < 3)) { const t = W(shotSide, 1.7, (p.z >= 0 ? 1 : -1) * 1.3); seek(p, out, t.x, t.z, { sprint: true }); }
      else if (p.slot <= 1) { const t = W(1 - shotSide, 8, p.z * 0.5); seek(p, out, t.x, t.z, { sprint: false }); }
      return;
    }
    const man = matchOf(g, p) || p;
    const dx = hx - man.x, dz = -man.z, dl = Math.hypot(dx, dz) || 1;
    // a defender out of position (a rotator still closing on the dunker he took) sprints to the box-out
    if (dl < 7.5) { const bx = man.x + (dx / dl) * 0.85, bz = man.z + (dz / dl) * 0.85; seek(p, out, bx, bz, { sprint: Math.hypot(bx - p.x, bz - p.z) > 1.5, arrive: 0.1 }); }
    else { const t = W(shotSide, 3, man.z * 0.4); seek(p, out, t.x, t.z, { sprint: false }); }
    return;
  }
  if (rank < (offense ? 1 : 2) || myD < 2.0) {
    seek(p, out, L.x, L.z, { sprint: myD > 1.5, arrive: 0.1, minSta: 0.05 });
    const bd = Math.hypot(b.x - p.x, b.z - p.z);
    const top = p.height * 1.33 + 0.12;
    if (p.y === 0 && bd < 1.2 && b.y > top - 0.1 && b.y < top + 0.9 && b.vy < 1.5) out.b |= PAD.lob; // North = Rise (rebound)
    return;
  }
  if (offense && p.slot <= 1) { const t = W(1 - shotSide, 9, p.z * 0.5); seek(p, out, t.x, t.z, { sprint: false }); return; }
  const t = W(shotSide, 4.5, (p.slot - 2) * 2.2);
  seek(p, out, t.x, t.z, { sprint: false, arrive: 0.5 });
}

// ----------------------------------------------------------------- Court Command hooks (H13, H18)
// Human off the ball asks for something (H13): 'ball' | 'lob' | 'screen'.
export function humanAsk(g, p, kind) {
  if (kind !== 'ball' && kind !== 'lob' && kind !== 'screen') return;
  ensureBrains(g);
  const tai = g.tai[p.side];
  p.ai.ask = { kind, t: g.tickN };
  tai.ask = { id: p.id, kind, t: g.tickN };
  g.event({ k: 'ask', id: p.id, kind });
  const h = g.handler();
  if (kind === 'screen') {
    // the nearest free AI big pins down on the human's defender
    const def = matchOf(g, p);
    const scr = g.players.filter((m) => m.side === p.side && m !== p && m !== h && !m.ctrl && m.state === 'free')
      .sort((a, c) => (c.slot - a.slot) || (dist(a, def) - dist(c, def)))[0];
    if (scr && def) {
      const ux = p.x - def.x, uz = p.z - def.z, l = Math.hypot(ux, uz) || 1;
      scr.ai.cut = { x: def.x + (ux / l) * 0.6, z: def.z + (uz / l) * 0.6, t: 1.6, kind: null };
      scr.ai.screen = true;
      tai.gridDirty = true;
    }
    tai.ask = null;
  } else if (h && h.side === p.side && !h.ctrl) h.ai.decT = 0; // the AI handler re-reads now
}

// The AI handler's answer to a fresh ask: pass when the lane is safe (≥ 0.8 m margin), else hold it.
function askFor(g, p) {
  const tai = g.tai[p.side], ask = tai.ask;
  if (!ask || ask.id === p.id || g.tickN - ask.t > ASK_TICKS) return null;
  const m = g.byId(ask.id);
  if (!m || m.side !== p.side || (m.state !== 'free' && m.state !== 'recover')) return null;
  if (p.state === 'drive' && rimDist(p, p.side) < 4) return null;
  if (laneRisk(g, p, m) < 0.8) return null;
  tai.ask = null; m.ai.ask = null;
  return { type: 'pass', to: m, lob: ask.kind === 'lob' && g.alleyEligible(p, m) };
}

// Human handler snap call (H13): k = icon index of the screener (0..3) or null → best big (slot 4, 3).
export function humanSnapCall(g, p, k) {
  ensureBrains(g);
  const side = p.side, tai = g.tai[side];
  if (!(g.ball.state === 'held' && g.ball.owner === p.id)) return false;
  const mates = g.players.filter((m) => m.side === side && m !== p).sort((a, b) => a.slot - b.slot);
  let scr = Number.isInteger(k) ? mates[k] : null;
  if (!scr) scr = [4, 3, 2].map((s) => mates.find((m) => m.slot === s)).find((m) => m && !m.ctrl && m.state === 'free');
  if (!scr || scr.ctrl || scr.state !== 'free') return false;
  if (tai.pnr) endPnr(g, tai, g.byId(tai.pnr.scr));
  startPnr(g, side, p, scr);
  g.event({ k: 'call', side, name: 'Ball Screen', family: 'Screen_ball' });
  return true;
}

// Human defender Pinch (H13): edge/hold keeps a double on the handler; release lets it lapse. The
// help machine treats an active Pinch as a committed help on the handler (the best helper goes).
export function humanPinch(g, p, held) {
  ensureBrains(g);
  const tai = g.tai[p.side];
  if (held) tai.pinch = { by: p.id, t: g.tickN };
  else if (tai.pinch && tai.pinch.by === p.id) tai.pinch = null;
}

// Tag swap (H18): a defending seat takes control of teammate k (icon order = slot order).
export function tagSwap(g, seat, k) {
  if (!seat || !seat.body || seat.lock) return false;
  const mates = g.players.filter((m) => m.side === seat.side && m !== seat.body).sort((a, b) => a.slot - b.slot);
  const t = mates[k];
  return t ? g.setControl(seat, t) : false;
}

export { defendingSide, usageOf, computeMatchups };
