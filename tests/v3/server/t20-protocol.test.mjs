// GP T20 (protocol): snapshot row length 18; `in` frames with rx/rz/e/eu parsed and sanitized; PAD
// bits masked to 0x3fff. Plus the v3 snapshot top-level fields (to, hd, hw, sw) and the welcome echo.
import test from 'node:test';
import assert from 'node:assert/strict';
import { liveRoom, fakeConn, freezeBots, step, makeRoom, runUntil } from './_util.mjs';
import { PAD, PAD_MASK, ROW_LEN, decodeRow, TIMEOUTS, attackX } from '../../../shared/constants.js';
import { HOLD_WHY } from '../../../server/game.js';

test('T20 snapshot: 10 rows × 18 fields, v3 top-level fields', () => {
  const { g } = liveRoom(21);
  const s = g.snapshot();
  assert.equal(s.p.length, 10);
  for (const r of s.p) {
    assert.equal(r.length, ROW_LEN);
    for (const v of r) assert.ok(Number.isFinite(v), `row value ${v}`);
    const d = decodeRow(r);
    assert.ok(d.energy >= 0 && d.energy <= 100);
    assert.ok(d.burst >= 0 && d.burst <= 3);
  }
  assert.deepEqual(s.to, [TIMEOUTS, TIMEOUTS]);
  assert.equal(s.hd, 0);
  assert.ok(Number.isInteger(s.hw) && s.hw >= 0 && s.hw < HOLD_WHY.length);
  assert.equal(s.sw, undefined, 'no sw without a human shooter');
  assert.ok(Array.isArray(s.b) && s.b.length === 8);
});

test('T20 input parse: sticks clamped and quantized, bits masked, edges sanitized', () => {
  const { g } = liveRoom(22);
  const seat = g.addHuman(fakeConn(), 'p', 0, true, {});
  const s0 = seat.recvSeq;
  g.onInput(seat, {
    s: s0 + 1, mx: 0.333, mz: -2, rx: 0.52, rz: -0.13, b: PAD.shoot | 0x10000 | 0x4000,
    e: [[PAD.shoot, 7.6], [PAD.pass, 3], [PAD.sprint, 5], [3, 1], [PAD.shoot, 2]],
    eu: [[PAD.lob, 20]],
  });
  const a = seat.queue[seat.queue.length - 1];
  assert.equal(a.seq, s0 + 1);
  assert.equal(a.mx, 0.333);
  assert.equal(a.mz, -1);
  assert.equal(a.rx, 0.5);
  assert.equal(a.rz, -0.15);
  assert.equal(a.b, PAD.shoot, 'bits outside PAD_MASK dropped');
  assert.equal(a.b & ~PAD_MASK, 0);
  // shoot went down: kept (ms rounded); pass didn't change: dropped; sprint isn't a timing bit;
  // 3 isn't a single bit; a second shoot edge is ignored
  assert.deepEqual(a.e, [[PAD.shoot, 8]]);
  assert.equal(a.eu, null, 'lob was never down, so no latched up-edge');
  // next frame: shoot released inside the previous frame (latched tap) → eu kept, ms clamped to 16
  g.onInput(seat, { s: s0 + 2, mx: 0, mz: 0, rx: 0, rz: 0, b: 0, e: [[PAD.shoot, -4]], eu: [[PAD.shoot, 20]] });
  const c = seat.queue[seat.queue.length - 1];
  assert.deepEqual(c.e, [[PAD.shoot, 0]]);
  assert.deepEqual(c.eu, [[PAD.shoot, 16]]);
  // duplicate / old seq ignored
  const n = seat.queue.length;
  g.onInput(seat, { s: s0 + 2, b: PAD.pass });
  g.onInput(seat, { s: 'x', b: PAD.pass });
  assert.equal(seat.queue.length, n);
  // missing rx/rz → 0
  g.onInput(seat, { s: s0 + 3, mx: 0, mz: 0, b: 0 });
  const d = seat.queue[seat.queue.length - 1];
  assert.equal(d.rx, 0); assert.equal(d.rz, 0);
});

test('T20 the West edge ms reaches the press clock (shotMs) and sw is sent while a human shoots', () => {
  const { g } = liveRoom(23);
  const h = g.handler();
  const seat = g.addHuman(fakeConn(), 'h', h.side, true, {});
  g.setControl(seat, h);
  freezeBots(g);
  h.x = attackX(h.side) * 0.5; h.z = 0; h.vx = h.vz = 0; h.spd = 0;
  step(g, seat, {});
  const s = step(g, seat, { b: PAD.shoot, e: [[PAD.shoot, 10]] });
  assert.equal(h.state, 'shoot');
  assert.deepEqual(h.press, { seq: s, ms: 10 });
  for (let i = 0; i < 5; i++) step(g, seat, { b: PAD.shoot });
  const row = decodeRow(g.snapshot().p.find((r) => r[0] === h.id));
  // 6 frames since the press frame began; the press came 10 ms into it
  assert.equal(row.shotMs, Math.round(6 * (1000 / 60) - 10));
  const snap = g.snapshot();
  assert.ok(Array.isArray(snap.sw), 'sw present');
  assert.equal(snap.sw.length, 4);
  assert.equal(snap.sw[0], h.id);
  assert.ok(snap.sw[1] > 300 && snap.sw[1] < 900, `ideal ${snap.sw[1]}`);
  assert.ok(snap.sw[2] > 0, `w ${snap.sw[2]}`);
  assert.ok(snap.sw[3] >= 0 && snap.sw[3] <= 1);
  step(g, seat, {});
  assert.notEqual(h.state, 'shoot');
  assert.equal(g.snapshot().sw, undefined);
  assert.equal(decodeRow(g.snapshot().p.find((r) => r[0] === h.id)).shotMs, 0);
});

test('T20 welcome echoes every room setting; prefs are per seat', () => {
  const room = makeRoom({ seed: 5, quarter: 'x', difficulty: 9, pace: 70, subs: 'off', fatigue: false, rules: { eight: false, three: 1 } });
  const g = room.game;
  const seat = g.addHuman(fakeConn(), 'a', 0, false, { meter: 'ft-only', stanceAssist: 300, scenes: 'quick', bogus: 1 });
  const w = g.welcomeMsg(seat);
  assert.equal(w.settings.quarter, 300, 'default quarter 5:00 (R24)');
  assert.equal(w.settings.difficulty, 5);
  assert.equal(w.settings.pace, 70);
  assert.equal(w.settings.subs, 'off');
  assert.equal(w.settings.fatigue, false);
  assert.deepEqual(w.settings.rules, { eight: false, backcourt: true, three: true, goaltend: true, def3: true });
  assert.ok(Number.isInteger(w.settings.seed32));
  assert.deepEqual(w.prefs.meter, { jumper: 'off', finish: 'off', ft: 'on' });
  assert.equal(w.prefs.stanceAssist, 100);
  assert.equal(w.prefs.scenes, 'quick');
  assert.equal(w.prefs.bogus, undefined);
  g.setPrefs(seat, { meter: { jumper: 'on' }, autoSwap: true });
  assert.deepEqual(seat.prefs.meter, { jumper: 'on', finish: 'off', ft: 'on' });
  assert.equal(seat.prefs.autoSwap, true);
  assert.equal(seat.prefs.scenes, 'quick');
});

test('T20 hold fields: a timeout shows ph timeout, hd counting down, hw = timeout, to decremented', () => {
  const { g } = liveRoom(24);
  const h = g.handler();
  const seat = g.addHuman(fakeConn(), 'h', h.side, true, {});
  g.setControl(seat, h);
  assert.ok(g.requestTimeout(seat));
  g.tick();
  const s = g.snapshot();
  assert.equal(s.ph, 'timeout');
  assert.equal(s.hw, HOLD_WHY.indexOf('timeout'));
  assert.ok(s.hd > 7 && s.hd <= 8, `hd ${s.hd}`);
  assert.equal(s.to[h.side], TIMEOUTS - 1);
  runUntil({ game: g }, () => !g.hold, 60 * 10);
  assert.equal(g.snapshot().hd, 0);
});
