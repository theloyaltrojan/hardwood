// B Wave 1: the server drives every body through package A's shared Truestep sim (stepMovement →
// gasStep → stepFacing), with the v3 body modes (plant, stance, Quickslide, hip turn), row flags,
// the Gas Tank / tank (R4) and the seat-only `burst` event.
import test from 'node:test';
import assert from 'node:assert/strict';
import { liveRoom, fakeConn, freezeBots, step, sentTo, clearAround } from './_util.mjs';
import { PAD, FLAG, ANIM, GP, decodeRow, attackX } from '../../../shared/constants.js';
import * as MV from '../../../shared/movement.js';

const rowOf = (g, id) => decodeRow(g.snapshot().p.find((r) => r[0] === id));
const SIM_V3 = typeof MV.speedProfile === 'function' && typeof MV.gasStep === 'function';

function humanOn(g, body) {
  const conn = fakeConn();
  const seat = g.addHuman(conn, 'u', body.side, true, {});
  g.setControl(seat, body);
  freezeBots(g);
  return { seat, conn };
}

test('Lockstance: LT near the handler → stance mode + flag; LT+RT → Quickslide; RT alone → hip turn', { skip: !SIM_V3 && 'shared Truestep sim not present' }, () => {
  const { g } = liveRoom(31);
  const h = g.handler();
  const d = g.players.find((p) => p.side !== h.side && p.slot === h.slot);
  const { seat } = humanOn(g, d);
  clearAround(g, [h, d], h.x, h.z);
  d.x = h.x + Math.sign(attackX(h.side)) * 2.0; d.z = h.z; d.vx = d.vz = 0; d.spd = 0;
  step(g, seat, { b: PAD.lt });
  assert.equal(d.mode, 'stance');
  assert.equal(d.stance, true);
  let r = rowOf(g, d.id);
  assert.ok(r.flags & FLAG.stance, 'stance flag');
  assert.ok(!(r.flags & FLAG.quick));
  // slide laterally: facing stays on the handler
  for (let i = 0; i < 30; i++) step(g, seat, { mx: 0, mz: 1, b: PAD.lt });
  const want = Math.atan2(h.x - d.x, h.z - d.z);
  const err = Math.abs(Math.atan2(Math.sin(want - d.facing), Math.cos(want - d.facing)));
  assert.ok(err < (10 * Math.PI) / 180, `facing error ${(err * 180 / Math.PI).toFixed(1)}°`);
  assert.ok(Math.hypot(d.vx, d.vz) > 2.5, `slide speed ${Math.hypot(d.vx, d.vz).toFixed(2)}`);
  step(g, seat, { mx: 0, mz: 1, b: PAD.lt | PAD.sprint });
  r = rowOf(g, d.id);
  assert.ok(r.flags & FLAG.quick, 'Quickslide flag');
  // RT alone out of stance → hip turn (animKey hipturn while it lasts), then run
  step(g, seat, { mx: 0, mz: 1, b: PAD.sprint });
  assert.equal(d.mode, 'hipturn');
  assert.equal(d.stance, false);
  r = rowOf(g, d.id);
  assert.ok(!(r.flags & FLAG.stance));
  assert.equal(r.animKey, ANIM.hipturn);
  for (let i = 0; i < 12; i++) step(g, seat, { mx: 0, mz: 1, b: PAD.sprint });
  assert.equal(d.mode, 'run');
});

test('LT does nothing out of range, and never with the ball (post-up instead)', { skip: !SIM_V3 && 'shared Truestep sim not present' }, () => {
  const { g } = liveRoom(32);
  const h = g.handler();
  const d = g.players.find((p) => p.side !== h.side && p.slot === h.slot);
  const { seat } = humanOn(g, d);
  clearAround(g, [h, d], h.x, h.z);
  d.x = h.x + Math.sign(attackX(h.side)) * 6; d.z = h.z;
  const man = g.manOf(d);
  if (man) { man.x = h.x; man.z = h.z + 0.5; }
  step(g, seat, { b: PAD.lt });
  assert.notEqual(d.mode, 'stance');
});

test('Plant cut: a hard reversal at speed enters plant (flag 12), the velocity never flips during it', { skip: !SIM_V3 && 'shared Truestep sim not present' }, () => {
  const { g } = liveRoom(33);
  const h = g.handler();
  const runner = g.players.find((p) => p.side === h.side && p !== h);
  const { seat } = humanOn(g, runner);
  clearAround(g, [h, runner], 0, 0);
  runner.x = -6; runner.z = 0; runner.vx = runner.vz = 0; runner.spd = 0; runner.hdg = Math.PI / 2;
  for (let i = 0; i < 90; i++) step(g, seat, { mx: 1, mz: 0, b: PAD.sprint });
  assert.ok(runner.vx > 4.0, `top speed ${runner.vx.toFixed(2)}`);
  step(g, seat, { mx: -1, mz: 0, b: PAD.sprint });
  assert.equal(runner.mode, 'plant');
  assert.ok(rowOf(g, runner.id).flags & FLAG.plant, 'plant flag');
  let t = 0;
  while (runner.mode === 'plant' && t < 60) {
    assert.ok(runner.vx >= -1e-9, 'velocity never points back during the plant');
    step(g, seat, { mx: -1, mz: 0, b: PAD.sprint }); t++;
  }
  assert.ok(t >= 10 && t <= 15, `plant lasted ${t} ticks`);
  for (let i = 0; i < 30; i++) step(g, seat, { mx: -1, mz: 0, b: PAD.sprint });
  assert.ok(runner.vx < -3, `re-launched ${runner.vx.toFixed(2)}`);
});

test('Gas drains while sprinting, refills standing; tank (energy) falls on court and rises on the bench', () => {
  const { g } = liveRoom(34);
  const h = g.handler();
  const runner = g.players.find((p) => p.side === h.side && p !== h);
  const { seat } = humanOn(g, runner);
  clearAround(g, [h, runner], 0, 0);
  runner.x = -10; runner.z = 0;
  const gas0 = runner.gas, tank0 = runner.tank;
  for (let i = 0; i < 240; i++) step(g, seat, { mx: i < 120 ? 1 : -1, mz: 0, b: PAD.sprint });
  assert.ok(runner.gas < gas0 - 0.1, `gas ${gas0} → ${runner.gas}`);
  assert.ok(runner.tank < tank0, `tank ${tank0} → ${runner.tank}`);
  assert.ok(Number.isFinite(runner.tank) && runner.gas <= runner.tank + 1e-12);
  assert.equal(rowOf(g, runner.id).energy, Math.round(100 * runner.tank));
  assert.equal(rowOf(g, runner.id).gas, Math.round(runner.gas * 100) / 100);
  const gasLow = runner.gas;
  for (let i = 0; i < 120; i++) step(g, seat, {});
  assert.ok(runner.gas > gasLow, 'gas refills while standing');
  // bench persons recover (R4)
  // (a bench person built through the Game's own person factory, so this doesn't depend on the
  // roster size package D ships)
  let pid = g.bench[0][0];
  if (pid == null) {
    const extra = g.makePerson(0, 9, { pid: 99, name: 'Bench Test', ratings: { ...[...g.persons.values()].find((q) => q.side === 0).r } });
    g.persons.set(extra.pid, extra);
    g.bench[0].push(extra.pid);
    pid = extra.pid;
  }
  const q = g.persons.get(pid);
  q.tank = 0.5;
  for (let i = 0; i < 120; i++) step(g, seat, {});
  assert.ok(q.tank > 0.5, `bench tank ${q.tank}`);
  for (const p of g.players) assert.ok(Number.isFinite(p.tank) && p.tank >= 0.3 && p.tank <= 1, `tank ${p.id} ${p.tank}`);
});

test('one-off gas costs always drain (GP.GAS drains are negative rates, GP.WALL costs positive)', () => {
  const { g } = liveRoom(38);
  const h = g.handler();
  const d = g.players.find((p) => p.side !== h.side);
  freezeBots(g);
  d.gas = 0.5; d.tank = 1; d.jumpCd = 0; d.y = 0; d.vy = 0;
  g.spendGas(d, GP.GAS.JUMP);
  assert.ok(d.gas < 0.5, `negative-rate cost drained: ${d.gas}`);
  const g1 = d.gas;
  g.spendGas(d, GP.WALL.LUNGE.gas);
  assert.ok(d.gas < g1, `positive cost drained: ${d.gas}`);
  assert.equal(d.stamina, d.gas);
  const g2 = d.gas;
  g.jump(d);
  assert.ok(d.gas < g2, `Rise costs gas: ${g2} → ${d.gas}`);
});

test('fatigue:false pins tank at 1', () => {
  const { g } = liveRoom(35, { fatigue: false });
  for (let i = 0; i < 600; i++) g.tick();
  for (const p of g.players) assert.equal(p.tank, 1);
});

test('Burst: a sprint launch with the ball spends a charge; the burst event goes to that seat only', { skip: !SIM_V3 && 'shared Truestep sim not present' }, () => {
  const { g, room } = liveRoom(36);
  const h = g.handler();
  const { seat, conn } = humanOn(g, h);
  clearAround(g, [h], h.x, h.z);
  h.vx = h.vz = 0; h.spd = 0; h.burst = 3;
  for (let i = 0; i < 3; i++) step(g, seat, {});
  const before = room.events.length;
  step(g, seat, { mx: Math.sign(attackX(h.side)), mz: 0, b: PAD.sprint });
  assert.equal(h.burst, 2);
  const ev = sentTo(conn, 'burst');
  assert.equal(ev.length, 1);
  assert.deepEqual([ev[0].id, ev[0].n], [h.id, 2]);
  assert.ok(!room.events.slice(before).some((e) => e.k === 'burst'), 'not broadcast');
  assert.equal(rowOf(g, h.id).burst, 2);
});

test('pace scales top speed (room setting 0..100)', { skip: !SIM_V3 && 'shared Truestep sim not present' }, () => {
  const top = (pace) => {
    const { g } = liveRoom(37, { pace });
    const h = g.handler();
    const runner = g.players.find((p) => p.side === h.side && p !== h);
    const { seat } = humanOn(g, runner);
    clearAround(g, [h, runner], 0, 0);
    runner.x = -10; runner.z = 0; runner.vx = runner.vz = 0; runner.spd = 0;
    let v = 0;
    for (let i = 0; i < 150; i++) { step(g, seat, { mx: 1, mz: 0 }); v = Math.max(v, runner.vx); }
    return v;
  };
  const slow = top(0), mid = top(50), fast = top(100);
  assert.ok(slow < mid && mid < fast, `${slow} ${mid} ${fast}`);
  assert.ok(Math.abs(fast / slow - (0.85 + 0.3) / 0.85) < 0.02, `ratio ${fast / slow}`);
});
