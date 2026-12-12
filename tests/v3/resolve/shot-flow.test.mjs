// Package C, Wave 2 — jumper flow through game.js (GP §8.1–8.7, §19 T10, T11): pump fake, shot
// cancel, Through Step, pump-fake bites, the release graded on the input time, the FLIGHT_LAG launch,
// Pressure from a contest, and the Line Routine. A human seat drives the handler; bots are frozen.
import test from 'node:test';
import assert from 'node:assert/strict';
import { PAD, GP, attackX } from '../../../shared/constants.js';
import { STAT } from '../../../server/sim/index.js';
import * as shot from '../../../server/sim/shot.js';
import { liveRoom, humanOn, park, tick, standAt } from '../core/_sim.mjs';

function setup(seed, { x = 6, z = 1, ratings = { three: 80, mid: 80 }, dribble = 'live', difficulty = 2 } = {}) {
  const { room, g } = liveRoom(seed, { difficulty });
  const h = g.handler();
  const { seat } = humanOn(g, h);
  park(g, [h]);
  const hx = attackX(h.side), s = Math.sign(hx);
  standAt(h, s * x, z, ratings);
  h.dribble = dribble;
  for (let i = 0; i < 2; i++) tick(g, seat, {});
  h.dribble = dribble;
  return { room, g, h, seat, hx, s };
}
const since = (room, n, k) => room.events.slice(n).filter((e) => e.k === k);

test('T10 pump fake: shoot down 100 ms → fake, no FGA, dribble dead; from triple stays triple; 600 ms → jumper, FGA +1', () => {
  for (const from of ['live', 'triple']) {
    const { room, g, h, seat } = setup(21, { dribble: from });
    const fga = h.st[STAT.FGA], n0 = room.events.length;
    tick(g, seat, { b: PAD.shoot, e: [[PAD.shoot, 4]] });                       // press 4 ms into the frame
    for (let i = 0; i < 5; i++) tick(g, seat, { b: PAD.shoot });                 // ~96 ms held
    tick(g, seat, { b: 0, e: [[PAD.shoot, 8]] });                                // up edge
    assert.equal(h.state, 'fake', `from ${from}`);
    assert.equal(h.dribble, from === 'triple' ? 'triple' : 'dead');
    assert.equal(since(room, n0, 'pumpfake').length, 1);
    assert.equal(since(room, n0, 'release').length, 0);
    for (let i = 0; i < 40; i++) tick(g, seat, {});
    assert.equal(h.state, 'free', 'fake ends after 0.45 s');
    assert.equal(h.st[STAT.FGA], fga, 'no FGA');
  }
  const { room, g, h, seat } = setup(22);
  const fga = h.st[STAT.FGA], n0 = room.events.length;
  for (let i = 0; i < 36; i++) tick(g, seat, { b: PAD.shoot });
  tick(g, seat, {});
  const rel = since(room, n0, 'release');
  assert.equal(rel.length, 1);
  for (let i = 0; i < 10; i++) tick(g, seat, {});
  assert.equal(h.st[STAT.FGA], fga + 1);
  assert.equal(g.ball.state, 'shot');
});

test('release graded on the input time; the ball leaves FLIGHT_LAG later; idealVis ± (w/2 − 3) is Pure through the room', () => {
  const { room, g, h, seat } = setup(23, { x: 6.2, z: 0 });
  const n0 = room.events.length;
  tick(g, seat, { b: PAD.shoot, e: [[PAD.shoot, 0]] });
  const st = since(room, n0, 'shotstart')[0];
  assert.ok(st && st.kind === 'set', 'standing press → set shot');
  const j = h.jumper;
  // hold until the frame that contains idealVis, then let go on the exact ms (up edge in that frame)
  const target = j.idealVis;
  let t = 16.667;
  while (t + 16.667 <= target) { tick(g, seat, { b: PAD.shoot }); t += 16.667; }
  const ms = Math.round(target - t);
  const relTick = g.tickN;
  tick(g, seat, { b: 0, e: [[PAD.shoot, ms]] });
  const rel = since(room, n0, 'release')[0];
  assert.ok(rel, 'released');
  assert.ok(Math.abs(rel.d - (target - j.ideal)) <= 1, `graded delta ${rel.d} vs jitter ${target - j.ideal}`);
  assert.equal(rel.grade, 'Pure');
  assert.equal(g.ball.state, 'held', 'the ball is still in the hand on the release frame');
  let launched = -1;
  for (let i = 0; i < 10 && launched < 0; i++) { tick(g, seat, {}); if (g.ball.state === 'shot') launched = g.tickN; }
  assert.ok(launched > 0);
  const lagMs = (launched - relTick - 1) * 16.667;
  assert.ok(lagMs >= GP.SHOT.FLIGHT_LAG - 17 && lagMs <= GP.SHOT.FLIGHT_LAG + 17, `launch lag ${lagMs} ms`);
});

// An RS flick toward sector `dir` for a handler with the ball in R, in world axes: f = rim direction
// (s, 0), left = (0, −s); hand R → the off hand is the left.
const flickVec = (s, dir) => ({ FO: [0.7071 * s, -0.7071 * s], F: [s, 0], K: [-s, 0] })[dir];

test('T11 shot cancel (through the room input): flick FO at 250 ms → cross, no FGA; the same flick at 450 ms → ignored', () => {
  for (const [atMs, expect] of [[250, 'cross'], [450, null]]) {
    const { room, g, h, seat, s } = setup(24);
    h.hand = 'R';
    const fga = h.st[STAT.FGA], n0 = room.events.length;
    tick(g, seat, { b: PAD.shoot });
    while (h.state === 'shoot' && (h.shotMs || 0) + 16.7 < atMs) tick(g, seat, { b: PAD.shoot });
    const [rx, rz] = flickVec(s, 'FO');
    tick(g, seat, { b: PAD.shoot, rx, rz });
    tick(g, seat, { b: PAD.shoot, rx, rz });
    tick(g, seat, { b: 0 });
    if (expect) {
      assert.equal(since(room, n0, 'shotcancel').length, 1, 'cancelled');
      const mv = since(room, n0, 'move');
      assert.ok(mv.length >= 1 && mv[0].kind === expect, `move ${mv.map((e) => e.kind)}`);
      for (let i = 0; i < 60; i++) tick(g, seat, {});
      assert.equal(since(room, n0, 'release').length, 0);
      assert.equal(h.st[STAT.FGA], fga, 'no FGA');
    } else {
      assert.equal(since(room, n0, 'shotcancel').length, 0, 'ignored');
      assert.equal(since(room, n0, 'move').length, 0);
      for (let i = 0; i < 40; i++) tick(g, seat, {});
      assert.equal(h.st[STAT.FGA], fga + 1, 'the jumper went up');
    }
  }
  // C's own cancel entry (rooms without the shared handler step) keeps the same 0.7·(ideal − 60) gate
  const { g, h, seat } = setup(29);
  tick(g, seat, { b: PAD.shoot });
  const gate = GP.SHOT.CANCEL_FRAC * (h.jumper.idealVis - GP.SHOT.SET_BEFORE);
  assert.ok(gate > 250 && gate < 450, `gate ${gate}`);
});

test('Through Step (through the room input): RS toward the rim during a pump fake hops ~0.9 m, dribble dead', () => {
  const { room, g, h, seat, s } = setup(25);
  h.hand = 'R';
  tick(g, seat, { b: PAD.shoot });
  tick(g, seat, { b: PAD.shoot });
  tick(g, seat, {});
  assert.equal(h.state, 'fake');
  const x0 = h.x, n0 = room.events.length;
  const [rx, rz] = flickVec(s, 'F');
  for (let i = 0; i < 14; i++) tick(g, seat, {});              // past the 0.20 s fake-cancel point
  tick(g, seat, { rx, rz });
  tick(g, seat, { rx, rz });
  for (let i = 0; i < 40; i++) tick(g, seat, {});
  const mv = since(room, n0, 'move');
  assert.ok(mv.some((e) => e.kind === 'through'), `moves ${mv.map((e) => e.kind)}`);
  const hop = (h.x - x0) * s;
  assert.ok(hop > 0.7 && hop < 1.2, `hop ${hop.toFixed(2)} m toward the rim`);
  assert.equal(h.dribble, 'dead');
});

test('pump-fake bites: a close bot defender Rises on some fakes, less on a repeat fake', () => {
  let bites = 0, repeatBites = 0, trials = 0;
  for (let seed = 40; seed < 80; seed++) {
    const { room, g, h, seat, s } = setup(seed);
    const o = g.players.find((q) => q.side !== h.side);
    o.ctrl = null;                                       // a real bot defender in front, 1.3 m
    Object.assign(o, { x: h.x + s * 1.3, z: h.z, vx: 0, vz: 0, y: 0, vy: 0, state: 'free', jumpCd: 0 });
    o.ai.plan = null;
    const freezeO = () => { if (o.state === 'free' && o.y <= 0.001) { o.x = h.x + s * 1.3; o.z = h.z; o.vx = o.vz = 0; } };
    for (const rep of [0, 1]) {
      const n0 = room.events.length;
      tick(g, seat, { b: PAD.shoot }); freezeO();
      tick(g, seat, { b: PAD.shoot }); freezeO();
      tick(g, seat, {}); freezeO();
      for (let i = 0; i < 40; i++) { tick(g, seat, {}); freezeO(); }
      const b = since(room, n0, 'bite').length;
      if (rep === 0) bites += b; else repeatBites += b;
      if (rep === 0) trials++;
      Object.assign(o, { y: 0, vy: 0, jumpCd: 0, state: 'free' });
      if (h.state !== 'free') break;
    }
  }
  const p1 = bites / trials, p2 = repeatBites / trials;
  assert.ok(p1 > 0.25 && p1 < 0.75, `first-fake bite ${(100 * p1).toFixed(0)}%`);
  assert.ok(p2 < p1, `repeat fake bites less (${(100 * p2).toFixed(0)}% vs ${(100 * p1).toFixed(0)}%)`);
});

test('Pressure from a hands-high closeout narrows the window and grades as contested', () => {
  const { room, g, h, seat, s } = setup(26, { x: 6.2, z: 0 });
  const o = g.players.find((q) => q.side !== h.side);
  Object.assign(o, { x: h.x + s * 0.9, z: 0, vx: 0, vz: 0, y: 0, hands: 2, facing: Math.atan2(-s, 0) });
  const n0 = room.events.length;
  for (let i = 0; i < 34; i++) tick(g, seat, { b: PAD.shoot });
  tick(g, seat, {});
  const rel = since(room, n0, 'release')[0];
  assert.ok(rel && rel.p >= 0.2, `P ${rel && rel.p}`);
  assert.ok(['Bothered', 'Crowded', 'Buried'].includes(rel.tier), rel.tier);
  assert.ok(rel.w < 30, `w ${rel.w}`);
});

test('Line Routine through the room: a press and release on 600 ms grades Pure; idle → Late', () => {
  const { room, g } = liveRoom(27);
  const h = g.handler();
  const { seat } = humanOn(g, h);
  g.ft = { shooter: h.id, n: 1, of: 2, t: 0, state: 'wait' };
  g.phase = 'ft';
  shot.ftStart(g);
  assert.equal(h.state, 'ft');
  const n0 = room.events.length;
  tick(g, seat, { b: PAD.shoot, e: [[PAD.shoot, 0]] });
  const fs = h.ftShot;
  assert.ok(fs, 'Line Routine started on the press');
  let t = 16.667;
  while (t + 16.667 <= GP.FT.IDEAL) { tick(g, seat, { b: PAD.shoot }); t += 16.667; }
  tick(g, seat, { b: 0, e: [[PAD.shoot, Math.round(GP.FT.IDEAL - t)]] });
  const rel = since(room, n0, 'release').find((e) => e.ft);
  assert.ok(rel, 'FT released');
  assert.equal(rel.grade, 'Pure');
  assert.equal(rel.w, Math.round(fs.w * 10) / 10);
  // idle: no press until GP.FT.IDLE_S → goes up Late
  const r2 = liveRoom(28);
  const h2 = r2.g.handler();
  r2.g.ft = { shooter: h2.id, n: 1, of: 1, t: 0, state: 'wait' };
  r2.g.phase = 'ft';
  shot.ftStart(r2.g);
  r2.g.ft.t = GP.FT.IDLE_S;
  const m0 = r2.room.events.length;
  assert.ok(shot.ftIdle(r2.g));
  const idle = r2.room.events.slice(m0).find((e) => e.k === 'release');
  assert.ok(idle && /Late/.test(idle.grade), idle && idle.grade);
});
