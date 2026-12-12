// Package C, Wave 2 — Handle Stick move resolution (GP §7.3–7.6, §19 T7, T8 (server mapping), T9,
// T12 ball-loss part). Moves run through server/sim/moves.js on a real seeded Game (v3 bodies);
// outcomes are counted over seeded trials.
import test from 'node:test';
import assert from 'node:assert/strict';
import { DT, MOVES, attackX } from '../../../shared/constants.js';
import * as moves from '../../../server/sim/moves.js';
import { liveRoom } from '../server/_util.mjs';

// A room with the handler (ball) and one bot defender; every other body parked far away.
function scene(seed, { difficulty = 2, hnd = 80, def = 75, human = true } = {}) {
  const { room, g } = liveRoom(seed, { difficulty });
  const p = g.handler();
  const o = g.players.find((q) => q.side !== p.side);
  let i = 0;
  for (const q of g.players) if (q !== p && q !== o) { q.x = -12 + 3 * i++; q.z = 7.3; q.vx = q.vz = 0; q.state = 'free'; }
  p.ctrl = human ? (p.ctrl || { id: 99, curSeq: 0, prefs: {} }) : null;
  o.ctrl = null;
  p.r.hnd = hnd; o.r.def = def;
  return { room, g, p, o, hx: attackX(p.side) };
}
// Handler running at the rim at v0 m/s from x0, ball in hand R; defender idle or placed later.
function reset(g, p, hx, v0 = 5, x0 = null) {
  const s = Math.sign(hx);
  Object.assign(p, { x: x0 ?? hx - s * 9, z: 0, y: 0, vx: s * v0, vz: 0, vy: 0, spd: v0, hdg: Math.atan2(s, 0), state: 'free', move: null,
    hand: 'R', dribble: 'live', gas: 1, tank: 1, burst: 3, breakawayTimes: null, sizeupTicks: [], boostT: 0, slowT: 0 });
  const b = g.ball; b.state = 'held'; b.owner = p.id; b.pass = null;
}
const evs = (room, from, k) => room.events.slice(from).filter((e) => e.k === k);
// Tick the move FSM alone (no game tick) until pred() or the move ends.
function runMove(g, p, pred, max = 120) {
  for (let i = 0; i < max; i++) {
    g.tickN++;
    moves.tick(g, p);
    if (pred && pred()) return i + 1;
    if (p.state !== 'move') return i + 1;
  }
  return max;
}

test('T8 (server fallback FSM): stick sector → move, hand swap and mirroring', () => {
  const { g, p, hx } = scene(3);
  const s = Math.sign(hx);
  reset(g, p, hx, 0);
  // rim direction f = (s, 0); left = (0, −s); hand R → the ball side is the right (+s·z), FO = forward + off hand (left)
  const FO = [s * 0.7, -s * 0.7];
  assert.equal(moves.sectorOf(p, ...FO), 'FO');
  assert.equal(moves.resolveId(g, p, 'crossover', { rx: FO[0], rz: FO[1] }), 'cross');
  p.hand = 'L';
  assert.equal(moves.resolveId(g, p, 'crossover', { rx: FO[0], rz: -FO[1] }), 'cross', 'world-mirrored flick with the ball in L');
  p.hand = 'R';
  assert.equal(moves.resolveId(g, p, { type: 'FLICK', dir: 'K' }, {}), 'stepback');
  assert.equal(moves.resolveId(g, p, { type: 'HOLD', dir: 'B' }, {}), 'hesihold');
  assert.equal(moves.resolveId(g, p, { type: 'ROTATE', full: true }, {}), 'spin');
  assert.equal(moves.resolveId(g, p, { type: 'FLICK', dir: 'O' }, {}, { esc: true }), 'btl_esc');
  // a cross puts the ball in the other hand at u ≥ 0.5 and exits turned toward the cut
  reset(g, p, hx, 4);
  assert.ok(moves.start(g, p, 'cross', {}));
  const mv = p.move;
  assert.equal(p.hand, 'R');
  runMove(g, p, () => p.move && p.move.t / p.move.dur >= 0.5);
  assert.equal(p.hand, 'L');
  runMove(g, p);
  assert.equal(p.state, 'free');
  const turn = Math.atan2(p.vx, p.vz) - mv.hdg0;
  assert.ok(Math.abs(Math.abs(Math.atan2(Math.sin(turn), Math.cos(turn))) - 25 * Math.PI / 180) < 1e-6, 'exit heading turned 25°');
  assert.ok(Math.hypot(p.vx, p.vz) >= 0.9 * 4 - 1e-9, 'exit speed ≥ 0.9·v0');
});

test('T9 chain buffer (server fallback FSM): 120 ms before branchOpen starts at branchOpen; 200 ms before is dropped', () => {
  const { g, p, hx } = scene(4);
  for (const [early, expect] of [[0.12, 'btl'], [0.2, null]]) {
    reset(g, p, hx, 4);
    assert.ok(moves.start(g, p, 'cross', {}));
    const mv = p.move, open = MOVES.cross.branchOpen * mv.dur;
    runMove(g, p, () => p.move.t >= open - early - 1e-9);
    const took = moves.start(g, p, 'btl', {});
    if (!expect) {
      assert.equal(took, false, 'too early: dropped');
      runMove(g, p);
      assert.equal(p.state, 'free');
      assert.equal(p.move, null);
      continue;
    }
    assert.equal(took, true, 'buffered');
    assert.equal(p.move, mv, 'still the first move');
    let tAtSwitch = null;
    runMove(g, p, () => { if (p.move !== mv) { tAtSwitch = mv.t; return true; } return false; });
    assert.equal(p.move.id, expect);
    assert.ok(tAtSwitch >= open - 1e-9 && tAtSwitch < open + DT, `started at ${tAtSwitch} vs branchOpen ${open}`);
    assert.equal(p.move.chainN, 1);
  }
});

// One T7 run: 2,000 scripted chains on a room seeded `seed`. → {any, drop, chains}.
function t7Run(seed, N = 2000) {
  const { room, g, p, o, hx } = scene(seed, { difficulty: 5, hnd: 92, def: 80 });
  const s = Math.sign(hx);
  let stun = 0, drop = 0, chains = 0;
  const follow = () => {
    // defender stays 1.2 m in front of the handler, in a stance-reversal plant (the forced read)
    if (o.state === 'free') { o.x = p.x + s * 1.2; o.z = p.z; o.vx = o.vz = 0; o.mode = 'plant'; o.y = 0; }
    return false;
  };
  for (let t = 0; t < N; t++) {
    reset(g, p, hx, 5, -s * 2);
    Object.assign(o, { state: 'free', lock: null, stumbleT: 0, lastDrop: undefined, script: null, slowT: 0 });
    follow();
    const e0 = room.events.length;
    const seq = ['btb_esc', 'cross_esc', 'snatch'];
    assert.ok(moves.start(g, p, seq[0], {}));
    const got = [p.move.id];
    for (const id of seq.slice(1)) {
      const mv = p.move;
      if (!mv) break;
      runMove(g, p, () => (follow(), p.move !== mv || p.move.t >= MOVES[mv.id].branchOpen * mv.dur - 1e-9));
      if (p.state !== 'move') break;
      if (moves.start(g, p, id, {})) got.push(p.move.id);
    }
    runMove(g, p, follow);
    if (got.join() === seq.join()) chains++;
    const f = evs(room, e0, 'freeze').length, a = evs(room, e0, 'ankle').length;
    if (f + a > 0) stun++;
    if (a > 0) drop++;
  }
  return { any: stun / N, drop: drop / N, chains: chains / N };
}

// The design odds put the expected drop at 4.0 % (0.12 × the per-move stun chance), near the band's
// 5 % edge, so a single 2,000-trial run sits outside it on some seeds (seed 7: 5.1 %). Each run's
// any-stun is held to the band; drop is held to it on the pooled 5 × 2,000 trials, and each run
// must stay within 2σ of the band.
test('T7 Freeze & Drop: btb_esc → cross_esc → snatch vs an 80-def bot, read forced, hnd 92, Legend (5 × 2,000 trials)', () => {
  const runs = [7, 8, 21, 33, 45].map((sd) => ({ sd, ...t7Run(sd) }));
  const msg = runs.map((r) => `seed ${r.sd}: any ${(100 * r.any).toFixed(1)}% drop ${(100 * r.drop).toFixed(1)}%`).join('; ');
  for (const r of runs) {
    assert.ok(r.chains === 1, `scripted chain btb_esc → cross_esc → snatch ran every trial (${msg})`);
    assert.ok(r.any >= 0.22 && r.any <= 0.36, `any-stun outside 22–36%: ${msg}`);
    assert.ok(r.drop >= 0.01 - 0.009 && r.drop <= 0.05 + 0.009, `drop outside 1–5% ± 2σ: ${msg}`);
  }
  const pooled = runs.reduce((a, r) => a + r.drop, 0) / runs.length;
  assert.ok(pooled >= 0.01 && pooled <= 0.05, `pooled drop ${(100 * pooled).toFixed(2)}%: ${msg}`);
});

test('Freeze & Drop: no read → ×0.25; Drop at most once per defender per 20 s; durations within R21 clamps', () => {
  const base = { hnd: 92, def: 80, chained: false, sizeups: 0, bias: 0 };
  const r = moves.freezeOdds({ ...base, read: true }), n = moves.freezeOdds({ ...base, read: false });
  assert.ok(Math.abs(n.pAny - 0.25 * r.pAny) < 1e-12);
  assert.ok(Math.abs(r.pDrop - 0.12 * r.pAny) < 1e-12);
  assert.equal(moves.freezeOdds({ hnd: 99, def: 30, read: true, chained: true, sizeups: 5, bias: 0.3 }).pAny, 0.45);
  assert.equal(moves.freezeOdds({ hnd: 40, def: 99, read: true, bias: -0.04 }).pAny, 0.02);
  const { room, g, p, o } = scene(9);
  for (let i = 0; i < 50; i++) {
    const e0 = room.events.length;
    moves.freeze(g, o, p);
    assert.ok(o.lock.dur >= 0.39 && o.lock.dur <= 0.52);
    o.state = 'free';
    moves.drop(g, o, p);
    assert.ok(o.stumbleT >= 1.22 && o.stumbleT <= 1.60);
    assert.equal(evs(room, e0, 'ankle').length, 1);
    o.state = 'free';
  }
  // a roll that would Drop the same defender again inside 20 s of game clock is a Freeze instead
  const R0 = g.rng;
  g.rng = () => 0.001;
  Object.assign(p, { x: 0, z: 0, hand: 'R' });
  Object.assign(o, { x: 1.2, z: 0, y: 0, state: 'free', mode: 'plant', vx: 0, vz: 0, lock: null });
  const mv = { v3: true, id: 'cross', fx: 1, fz: 0, lx: 0, lz: -1, chainN: 0, prevRead: false };
  assert.equal(moves.freezeCheck(g, p, mv), 'freeze', 'cooldown downgrades the Drop');
  Object.assign(o, { state: 'free', lock: null, lastDrop: o.lastDrop - 21 });
  assert.equal(moves.freezeCheck(g, p, mv), 'drop', 'after 20 s it can Drop again');
  g.rng = R0;
});

test('T12 (ball-loss part): a cross into a set defender, hnd 75 → loss 8–20% (500 trials)', () => {
  const { room, g, p, o, hx } = scene(12, { hnd: 75 });
  const s = Math.sign(hx);
  let lost = 0, touched = 0;
  for (let t = 0; t < 500; t++) {
    reset(g, p, hx, 3, -s * 2);
    Object.assign(o, { state: 'free', x: p.x + s * 0.75, z: 0.12, vx: 0, vz: 0, stance: true, mode: 'stance', lock: null, y: 0 });
    const e0 = room.events.length;
    assert.ok(moves.start(g, p, 'cross', {}));
    const mv = p.move;
    runMove(g, p);
    if (mv.hit.length) touched++;
    if (evs(room, e0, 'fumble').length) { lost++; assert.equal(g.ball.state, 'loose'); }
  }
  assert.ok(touched > 450, `ball reached the defender in ${touched}/500`);
  const rate = lost / 500;
  console.log(`T12 ball loss ${(100 * rate).toFixed(1)}% (${lost}/500, touched ${touched})`);
  assert.ok(rate >= 0.08 && rate <= 0.20, `loss ${(100 * rate).toFixed(1)}%`);
  assert.ok(Math.abs(moves.lossChance(75, 1) - 0.6 * (1 - (0.4 + 0.5 * 75 / 99))) < 1e-12);
});

test('held moves, LS cancel, misdirection and the shot window', () => {
  const { g, p, hx } = scene(14);
  // Hesi Hold: stops, lasts while held, explodes out with the exit boost on release
  reset(g, p, hx, 4);
  assert.ok(moves.start(g, p, { type: 'HOLD', dir: 'B' }, {}));
  assert.equal(p.move.id, 'hesihold');
  for (let i = 0; i < 20; i++) { g.tickN++; moves.tick(g, p); }
  assert.ok(Math.hypot(p.vx, p.vz) < 0.2, 'stopped');
  moves.release(g, p);
  assert.equal(p.state, 'free');
  assert.ok(p.boostT > 0 && Math.hypot(p.vx, p.vz) >= 2.2);
  // LS cancel: LS flicked along the cut after branchOpen ends the move 30 % early
  reset(g, p, hx, 4);
  moves.start(g, p, 'cross', {});
  const mv = p.move, full = mv.dur;
  runMove(g, p, () => p.move.t >= MOVES.cross.branchOpen * full);
  moves.steer(g, p, { mx: mv.lx, mz: mv.lz });
  assert.ok(Math.abs(mv.dur - full * 0.7) < 1e-9);
  // misdirection: RT + an opposite flick within 0.22 s mirrors a Breakaway
  reset(g, p, hx, 4);
  moves.start(g, p, 'cross_esc', {});
  const m2 = p.move, lx0 = m2.lx;
  g.tickN++; moves.tick(g, p);
  assert.ok(moves.start(g, p, 'cross', { rx: -m2.lx, rz: -m2.lz }, { esc: true }));
  assert.equal(p.move, m2);
  assert.equal(m2.lx, -lx0);
  // shot window: a stepback opens at shotOpen; earlier presses buffer only within 150 ms
  reset(g, p, hx, 4);
  moves.start(g, p, 'stepback', {});
  assert.equal(moves.canShoot(p), false);
  runMove(g, p, () => p.move.t >= MOVES.stepback.shotOpen * p.move.dur);
  assert.equal(moves.canShoot(p), true);
});
