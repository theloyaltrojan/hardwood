// B-1: during a Dead-Ball Hold no body, ball or clock changes for its duration.
// B-2: Skip Vote ends a hold only after every human votes and the minimum time has passed.
// B-3: no inbound pass (human or bot) before the setup has been up INBOUND_MIN_MS.
import test from 'node:test';
import assert from 'node:assert/strict';
import { liveRoom, fakeConn, freezeBots, step, makeRoom, runUntil } from './_util.mjs';
import { PAD, HOLD, INBOUND_MIN_MS, DT } from '../../../shared/constants.js';

const frozenState = (g) => JSON.stringify({
  p: g.players.map((p) => [p.x, p.z, p.y, p.vx, p.vz, p.vy, p.facing, p.state, p.gas, p.tank]),
  b: [g.ball.x, g.ball.y, g.ball.z, g.ball.vx, g.ball.vy, g.ball.vz, g.ball.state, g.ball.owner],
  c: [g.clock, g.shotClock, g.score[0], g.score[1], g.quarter],
});

test('B-1 a timeout hold freezes bodies, ball and clocks for its whole duration', () => {
  const { g, room } = liveRoom(41);
  const h = g.handler();
  const seat = g.addHuman(fakeConn(), 'h', h.side, true, {});
  g.setControl(seat, h);
  assert.ok(g.requestTimeout(seat));
  const ev = room.events.find((e) => e.k === 'hold');
  assert.equal(ev.why, 'timeout');
  assert.equal(ev.dur, HOLD.timeoutSolo);
  const s0 = frozenState(g);
  const n = Math.round(HOLD.timeoutSolo / DT) - 2;
  for (let i = 0; i < n; i++) {
    // inputs sent during the hold are dropped, not banked
    step(g, seat, { mx: 1, mz: 0, b: i % 2 ? PAD.sprint | PAD.shoot : PAD.pass });
    assert.ok(g.hold, `hold still on at tick ${i}`);
    assert.equal(frozenState(g), s0, `state changed at hold tick ${i}`);
  }
  runUntil({ game: g }, () => !g.hold, 10);
  assert.equal(g.hold, null);
  assert.ok(room.events.some((e) => e.k === 'resume' && e.why === 'timeout'));
});

test('B-2 Skip Vote: every human must vote, and never before the minimum', () => {
  const { g, room } = liveRoom(42);
  const h = g.handler();
  const a = g.addHuman(fakeConn(), 'a', h.side, true, {});
  const b = g.addHuman(fakeConn(), 'b', 1 - h.side, true, {});
  g.setControl(a, h);
  assert.ok(g.requestTimeout(a));
  assert.equal(g.hold.dur, HOLD.timeoutMulti, '2 humans → the shorter hold');
  g.skipVote(a);
  for (let i = 0; i < 60; i++) g.tick();
  assert.ok(g.hold, 'one vote of two does not end it');
  g.skipVote(b);
  g.tick();
  assert.ok(g.hold, 'all voted but < timeoutMin');
  const t = runUntil({ game: g }, () => !g.hold, 60 * 10);
  const ended = room.events.filter((e) => e.k === 'resume').length;
  assert.equal(ended, 1);
  // the hold ended at the minimum (3.0 s), not at its full length
  assert.ok(Math.abs(61 * DT + t * DT - HOLD.timeoutMin) <= 2 * DT + 1e-9, `ended after ${(61 + t) * DT} s`);
});

test('B-2 pregame Skip Vote needs ≥ replayMin and every human', () => {
  const room = makeRoom({ seed: 43 });
  const g = room.game;
  const a = g.addHuman(fakeConn(), 'a', 0, true, { scenes: 'full' });
  assert.equal(g.pregameLen(), HOLD.pregameFull);
  g.skipVote(a);
  g.tick();
  assert.equal(g.phase, 'pregame', 'too early');
  runUntil(room, () => g.phase !== 'pregame', 60 * 30);
  assert.ok(g.preT >= HOLD.replayMin && g.preT < HOLD.replayMin + 0.05, `tipped at ${g.preT}`);
});

test('B-3 a human inbounder cannot pass before setup + 450 ms', () => {
  const { g, room } = liveRoom(44);
  const seat = g.addHuman(fakeConn(), 'i', 0, true, {});
  g.deadBall();
  g.setupInbound(0, 'base');
  const inb = g.byId(g.inb.by);
  g.setControl(seat, inb);
  freezeBots(g);
  const t0 = g.tickN;
  let passTick = -1;
  for (let i = 0; i < 60 && passTick < 0; i++) {
    step(g, seat, { b: i % 2 ? PAD.pass : 0 });
    if (room.events.some((e) => e.k === 'pass' && e.from === inb.id && e.k)) passTick = g.tickN;
  }
  assert.ok(passTick > 0, 'the inbound pass went');
  const ms = (passTick - t0) * DT * 1000;
  assert.ok(ms >= INBOUND_MIN_MS, `passed after ${ms.toFixed(0)} ms`);
  assert.ok(ms < INBOUND_MIN_MS + 3 * DT * 1000, `but promptly (${ms.toFixed(0)} ms)`);
});

test('B-3 a bot pass command on the inbound is refused before 450 ms', () => {
  const { g } = liveRoom(45);
  g.deadBall();
  g.setupInbound(1, 'base');
  const inb = g.byId(g.inb.by);
  const recv = g.byId(g.inb.recv);
  g.tick();
  const cmdIn = { seq: g.tickN, mx: 0, mz: 0, rx: 0, rz: 0, b: 0, cmd: { pass: { to: recv.id, type: 'chest' } } };
  g.applyInput(inb, cmdIn, false, true);
  assert.equal(inb.state, 'inbound', 'refused at < 450 ms');
  g.inb.t = INBOUND_MIN_MS / 1000;
  g.applyInput(inb, { ...cmdIn, seq: g.tickN + 1 }, false, true);
  assert.equal(g.ball.state, 'pass');
});
