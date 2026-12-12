// R3: bot semantic commands run through the same gated entry points as human inputs and never set
// positions or outcomes. CA-5: {t:'coach'} manual subs queue to the next dead ball; bad pids and
// floods are ignored.
import test from 'node:test';
import assert from 'node:assert/strict';
import { liveRoom, fakeConn, freezeBots, step } from './_util.mjs';
import { attackX } from '../../../shared/constants.js';

const cmdFrame = (g, cmd) => ({ seq: g.tickN, mx: 0, mz: 0, rx: 0, rz: 0, b: 0, cmd });

test('R3 handler commands: move, shot, pass go through the gates; a dead dribble cannot move', () => {
  const { g } = liveRoom(51);
  const h = g.handler();
  freezeBots(g);
  h.ctrl = null; // drive this body by commands only
  const x0 = h.x, z0 = h.z;
  g.applyInput(h, cmdFrame(g, { move: 'cross' }), false, true, false);
  assert.equal(h.state, 'move', 'crossover started');
  // a command never teleports the body: only the move FSM's own first tick (the same tick a Handle
  // Stick gesture gets when handlerStep starts a move) displaces it, at most one frame of top speed
  assert.ok(Math.hypot(h.x - x0, h.z - z0) <= 9.5 / 60, `moved ${Math.hypot(h.x - x0, h.z - z0)} m`);
  g.applyInput(h, cmdFrame(g, { shot: 'set' }), false, true, false);
  assert.equal(h.state, 'move', 'no shot while a move runs (shot gate)');
  while (h.state === 'move') g.tick();
  h.dribble = 'dead';
  g.applyInput(h, cmdFrame(g, { move: 'spin' }), false, true, false);
  assert.notEqual(h.state, 'move', 'dead dribble: no move');
  const mate = g.players.find((p) => p.side === h.side && p !== h);
  const other = g.players.find((p) => p.side !== h.side);
  g.applyInput(h, cmdFrame(g, { pass: { to: other.id, type: 'chest' } }), false, true, false);
  assert.equal(g.ball.state, 'held', 'no pass to an opponent');
  g.applyInput(h, cmdFrame(g, { pass: { to: mate.id, type: 'bounce' } }), false, true, false);
  assert.equal(g.ball.state, 'pass');
  assert.equal(g.ball.pass.to, mate.id);
});

test('R3 defender commands: stance (via the shared sim), handsUp, plant, wall, rise, swipe', () => {
  const { g } = liveRoom(52);
  const h = g.handler();
  freezeBots(g);
  const d = g.players.find((p) => p.side !== h.side && p.slot === h.slot);
  d.ctrl = null;
  d.x = h.x + Math.sign(attackX(h.side)) * 2; d.z = h.z; d.y = 0; d.vy = 0; d.vx = d.vz = 0; d.spd = 0;
  g.applyInput(d, cmdFrame(g, { stance: true, handsUp: true }), false, true, true);
  assert.equal(d.mode, 'stance');
  assert.equal(d.hands, 2);
  d.jumpCd = 0;
  g.applyInput(d, cmdFrame(g, { wall: -1 }), false, true, true);
  assert.ok(d.script && d.script.kind === 'wall', 'Wall Step from stance');
  while (d.script) g.tick();
  g.applyInput(d, cmdFrame(g, { stance: false, rise: true }), false, true, true);
  assert.ok(d.vy > 0, 'Rise left the floor');
  while (d.y > 0 || d.vy > 0) g.tick();
  d.stealCd = 0;
  g.applyInput(d, cmdFrame(g, { swipe: 'l' }), false, true, true);
  assert.ok(d.stealCd > 0, 'Swipe attempted');
  g.applyInput(d, cmdFrame(g, { plant: true }), false, true, true);
  if (g.handler()) assert.equal(d.state, 'charge');
  g.applyInput(d, cmdFrame(g, { plant: false }), false, true, true);
  g.applyInput(d, cmdFrame(g, {}), false, true, true);
  assert.notEqual(d.state, 'charge', 'Plant released');
});

test('CA-5 coach: a manual sub waits for the next dead ball; invalid ones are ignored; rate limit 4/s', () => {
  const { g, room } = liveRoom(53);
  const h = g.handler();
  const side = 1 - h.side; // the defending team's coach
  const seat = g.addHuman(fakeConn(), 'c', side, true, {});
  // make sure the side has a bench person (roster size is package D's)
  if (!g.bench[side].length) {
    const extra = g.makePerson(side, 9, { pid: side * 100 + 9, name: 'Bench Test', ratings: { ...[...g.persons.values()].find((q) => q.side === side).r } });
    g.persons.set(extra.pid, extra);
    g.bench[side].push(extra.pid);
  }
  const inPid = g.bench[side][0];
  const outBody = g.players.find((p) => p.side === side && !p.ctrl);
  const otherBench = g.bench[1 - side][0];
  const tries = [
    [{ sub: { out: outBody.pid, in: 12345 } }, 'unknown pid'],
    [{ sub: { out: seat.body.pid, in: inPid } }, 'human body is never subbed'],
    [{ cover: 'bogus' }, 'unknown enum'],
  ];
  if (otherBench != null) tries.push([{ sub: { out: outBody.pid, in: otherBench } }, 'other team']);
  while (tries.length < 4) tries.push([{ sub: { out: outBody.pid, in: -1 } }, 'bad pid']);
  for (const [m, why] of tries) assert.equal(g.coach(seat, m), false, why);
  // 4 messages this second already (invalid ones count too): the 5th is dropped even though it's valid
  assert.equal(g.coach(seat, { sub: { out: outBody.pid, in: inPid } }), false, 'rate limit: 4 per second');
  for (let i = 0; i < 61; i++) g.tick();
  assert.equal(g.coach(seat, { sub: { out: outBody.pid, in: inPid } }), true);
  assert.equal(g.coach(seat, { cover: 'show', press: 'hound' }), true);
  // live ball: nothing happens yet
  for (let i = 0; i < 30 && g.ball.state !== 'dead'; i++) g.tick();
  const pidBefore = outBody.pid;
  if (g.ball.state !== 'dead') assert.equal(outBody.pid, pidBefore, 'no sub while the ball is live');
  // next dead ball: the sub applies (after the check-in cut the inbound resumes)
  g.turnover(side, 'test', { x: 0, z: 7 });
  assert.equal(outBody.pid, inPid, 'subbed at the dead ball');
  const ev = room.events.find((e) => e.k === 'sub' && e.in === inPid);
  assert.ok(ev && ev.out === pidBefore && ev.side === side);
  assert.ok(g.bench[side].includes(pidBefore));
});

test('subs:off: the coach never subs on his own, foul-outs still happen', () => {
  const { g, room } = liveRoom(54, { subs: 'off' });
  freezeBots(g);
  for (let i = 0; i < 6; i++) g.turnover(i % 2, 'test', { x: 0, z: 7 });
  assert.ok(!room.events.some((e) => e.k === 'sub'), 'no auto subs');
  const p = g.players.find((q) => !q.ctrl.lock || q.ctrl.dummy);
  p.ctrl = null;
  p.st[11] = 6;
  if (!g.bench[p.side].length) {
    const extra = g.makePerson(p.side, 9, { pid: p.side * 100 + 9, name: 'Bench Test', ratings: { ...[...g.persons.values()].find((q) => q.side === p.side).r } });
    g.persons.set(extra.pid, extra);
    g.bench[p.side].push(extra.pid);
  }
  g.turnover(1 - p.side, 'test', { x: 0, z: 7 });
  assert.ok(room.events.some((e) => e.k === 'foulout'));
  assert.ok(room.events.some((e) => e.k === 'sub' && e.body === p.id));
});
