// Sideline Mind core (AI §4): the persistent TeamBrain, the per-possession PossState, the perception
// buffer ("delays, not dice", AI §4.3), shared geometry, and the AI CPU-time meter used by aisim.
import { DT, PSTATE, TIMEOUTS, attackX } from '../../shared/constants.js';
import { PERC, SCHED } from './tune.js';

export const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
export const sgn = (side) => Math.sign(attackX(side));
// Point in the frame of the hoop `side` attacks: along = metres out from the rim toward half court.
export const W = (side, along, lat) => ({ x: attackX(side) - sgn(side) * along, z: lat });
export const alongOf = (side, x) => (attackX(side) - x) * sgn(side);
export const dist = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);
export const rimDist = (p, side) => Math.hypot(attackX(side) - p.x, p.z);
// A body a person is steering right now. A seat whose idle body the AI drives (driveSeat) counts as
// a bot for every team decision; its client still gets its seat-only events (assign).
export const human = (p) => !!(p && p.ctrl && !p.ctrl.aiDriven);
export const gauss = (rng) => {
  let u = 0, v = 0;
  while (u === 0) u = rng();
  while (v === 0) v = rng();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
};
// Symmetric jitter factor 1 ± j (drawn once per event, AI §4.3).
export const jitter = (g, j = PERC.JITTER) => 1 + (g.rng() * 2 - 1) * j;
export const msToTicks = (ms) => Math.max(0, Math.round((ms * 60) / 1000));

// ------------------------------------------------------------------ TeamBrain / PossState (AI §4.2)
export function newPoss(rng, side) {
  const r = (a, b) => a + rng() * (b - a);
  return {
    side,
    possT: 0,
    // Floor Grid
    spots: new Map(), commit: new Map(), spotT: 0, shift: null, driveSeen: false, gridDirty: true,
    // v2 screen action (pick-and-roll), kept until the Screen machine lands (AI step 5)
    pnr: null, pnrCd: r(1.5, 3.5), pnrCheck: 0,
    // Timed Cuts
    cutT: 0, cutters: 0, watch: new Map(), gateT: new Map(),
    // handler patience
    minT: r(14, 19), walkUp: false,
    // defense (Collapse & Recover state, AI §9.5)
    helper: 0, helpRoll: null,
    def: {
      beat: null,          // {kind, target, tick, commitTick, helper, cleared}
      tagger: 0, tagger2: 0, rotator: 0, rotTarget: 0, rotPt: null,
      shadow: 0, shadowOn: 0, shadowThreat: 0,  // dunker shadow (defender id, dunker id, threat distance)
      closeout: null,      // {by, on, startTick, d0}
      stillT: 0,
    },
    ask: null, pinch: null,
  };
}

export function createTeamBrain(g, side) {
  return {
    side,
    poss: newPoss(g.rng, side),
    match: new Map(),      // defender body id → offensive body id (AI §9.1)
    scramble: new Map(),   // temporary cross-matches after a rotation (§9.5 RECOVER)
    timeouts: TIMEOUTS,
    run: { side: -1, pts: 0, since: 0 },
    period: 1,
    shape: 'motion',       // Floor Grid shape for the current possession
    usage: new Map(),      // body id → usage multiplier (AI §8.1)
    stats: { tags: 0, rotations: 0, rotateHome: 0, closeouts: 0, cuts: 0, shifts: 0, laneEscapes: 0, swipeWindows: 0, swipes: 0 },
  };
}

// ------------------------------------------------------------------ perception buffer (AI §4.3)
// Each body owns a ring of PERC.N samples [x, z, vx, vz, stateCode, shootHold, y], one per tick.
// see(p, ms, out) reads the sample from `ms` ago. A body that teleports (inbound setups, period
// starts) gets its whole ring refilled so nobody "perceives" where it stood before the reset.
const N = PERC.N, WD = PERC.W;
function fill(ai, p, all) {
  const a = ai.perc, st = Math.max(0, PSTATE.indexOf(p.state));
  if (all) {
    for (let i = 0; i < N; i++) {
      const o = i * WD;
      a[o] = p.x; a[o + 1] = p.z; a[o + 2] = p.vx; a[o + 3] = p.vz; a[o + 4] = st; a[o + 5] = p.shootHold || 0; a[o + 6] = p.y || 0;
    }
    ai.percN = N;
    return;
  }
  const o = ai.percHead * WD;
  a[o] = p.x; a[o + 1] = p.z; a[o + 2] = p.vx; a[o + 3] = p.vz; a[o + 4] = st; a[o + 5] = p.shootHold || 0; a[o + 6] = p.y || 0;
  ai.percN = Math.min(N, (ai.percN || 0) + 1);
}

export function recordPerception(g) {
  const head = g.tickN % N;
  for (const p of g.players) {
    const ai = p.ai;
    if (!ai.perc) { ai.perc = new Float32Array(N * WD); ai.percN = 0; }
    const prev = (ai.percHead || 0) * WD;
    // a teleport, or ticks with no recording (holds freeze the sim), refills the ring
    const gap = ai.percTick == null || g.tickN - ai.percTick !== 1;
    const jumped = ai.percN > 0 && Math.hypot(ai.perc[prev] - p.x, ai.perc[prev + 1] - p.z) > PERC.TELEPORT;
    ai.percHead = head; ai.percTick = g.tickN;
    fill(ai, p, jumped || gap || !ai.percN);
  }
}

// Refill every ring with the current state (tests and scripted resets).
export function resetPerception(g) {
  for (const p of g.players) {
    const ai = p.ai;
    if (!ai.perc) ai.perc = new Float32Array(N * WD);
    ai.percHead = g.tickN % N; ai.percTick = g.tickN;
    fill(ai, p, true);
  }
}

// What `p` looked like `ms` ago (clamped to the ring). Writes into `out` (allocation-free).
export function see(p, ms, out = {}) {
  const ai = p.ai;
  if (!ai.perc || !ai.percN) {
    out.x = p.x; out.z = p.z; out.vx = p.vx; out.vz = p.vz; out.state = p.state; out.shootHold = p.shootHold; out.y = p.y || 0;
    return out;
  }
  const k = clamp(msToTicks(ms), 0, ai.percN - 1);
  const o = (((ai.percHead - k) % N + N) % N) * WD, a = ai.perc;
  out.x = a[o]; out.z = a[o + 1]; out.vx = a[o + 2]; out.vz = a[o + 3]; out.state = PSTATE[a[o + 4]]; out.shootHold = a[o + 5]; out.y = a[o + 6];
  return out;
}
// Legacy signature from Wave 0: see(p, ticksAgo) → new object.
export function seeTicks(p, ticksAgo = 0) { return see(p, (ticksAgo * 1000) / 60, {}); }

// Team brains run at 10 Hz, staggered by side (AI §4.4).
export const brainDue = (g, side) => g.tickN % SCHED.BRAIN_EVERY === SCHED.BRAIN_OFFSET[side];

// ------------------------------------------------------------------ AI CPU meter (AI §3 principle 5)
// aisim turns it on; every AI entry point adds its wall time to the current tick.
export const aiPerf = {
  on: false, samples: [], cur: 0, tick: -1,
  reset(on = false) { this.on = on; this.samples = []; this.cur = 0; this.tick = -1; },
  add(tickN, ms) {
    if (tickN !== this.tick) { if (this.tick >= 0) this.samples.push(this.cur); this.tick = tickN; this.cur = 0; }
    this.cur += ms;
  },
  summary() {
    const s = this.samples.slice();
    if (this.tick >= 0) s.push(this.cur);
    if (!s.length) return { meanMs: 0, p99Ms: 0, ticks: 0 };
    let sum = 0;
    for (const v of s) sum += v;
    s.sort((a, b) => a - b);
    return { meanMs: sum / s.length, p99Ms: s[Math.min(s.length - 1, Math.floor(s.length * 0.99))], ticks: s.length };
  },
};
const now = () => performance.now();
// Wrap an AI entry point so its time is metered when aiPerf.on.
export function metered(fnc) {
  return function (g, ...a) {
    if (!aiPerf.on) return fnc(g, ...a);
    const t0 = now();
    const r = fnc(g, ...a);
    aiPerf.add(g.tickN, now() - t0);
    return r;
  };
}

export const tickDT = DT;
