// Idle-seat takeover API (package D → B): driveSeat / seatFrame / releaseSeat. A seated body driven by
// the Sideline Mind goes through the seat's own input path (human-shaped frames, no R3 commands) and
// plays like a bot: it moves, shoots and releases its jumpers (no hold-cap auto releases), guards its
// man with Lockstance and Hands High, and its teammates treat it as a bot. releaseSeat hands the body
// back: the next client frames steer it again. game.js does not call the API yet ([D → B] request),
// so the test stands in for processBody's driven-seat branch.
import test from 'node:test';
import assert from 'node:assert/strict';
import { room, walk, dist } from './_ai.mjs';
import { driveSeat, releaseSeat, seatFrame, isDriven, matchOf } from '../../server/bots.js';
import { human } from '../../server/ai/brain.js';
import { PAD } from '../../shared/constants.js';

const conn = () => ({ sent: [], readyState: 1, send(d) { this.sent.push(d); } });

// the processBody branch B is asked to add: a driven seat applies seatFrame() as its real frame
function withTakeover(g) {
  const orig = g.processBody;
  g.processBody = function (p, fz) {
    const seat = p.ctrl;
    if (seat && seat.aiDriven) {
      if (seat.tickDone === this.tickN) return;
      seat.tickDone = this.tickN;
      const f = seatFrame(this, seat);
      seat.curSeq = f.seq;
      this.applyInput(p, f, fz, true);
      seat.last = f;
      seat.queue.length = 0;
      return;
    }
    return orig.call(this, p, fz);
  };
}

test('driven seat: frames are human-shaped and the body plays like a bot (3 seeds × 4 min)', () => {
  let moved = 0, shots = 0, capped = 0, defTicks = 0, ltTicks = 0, rsTicks = 0, cmdFrames = 0, nearMan = 0;
  let mateDef = 0, mateStance = 0, mateNear = 0;
  for (const seed of [611, 612, 613]) {
    const { g } = room(seed, 2);
    withTakeover(g);
    const seat = g.addHuman(conn(), 'Tester', 0, true);
    assert.ok(seat && seat.body, 'seat joined');
    const p = seat.body;
    assert.equal(human(p), true);
    assert.equal(driveSeat(g, seat), true);
    assert.equal(isDriven(seat), true);
    assert.equal(human(p), false, 'team AI treats a driven seat as a bot');
    const mates = g.players.filter((q) => q.side === p.side && q !== p);
    let last = { x: p.x, z: p.z }, prevState = p.state;
    walk(g, 60 * 60 * 4, () => {
      const f = seat.last;
      if (f && f.cmd) cmdFrames++;
      if (dist(p, last) > 0.001) moved++;
      last = { x: p.x, z: p.z };
      if (prevState !== 'shoot' && p.state === 'shoot') shots++;
      if (prevState === 'shoot' && p.state !== 'shoot' && p.rel && p.rel.auto) capped++;
      prevState = p.state;
      const defending = g.phase === 'play' && g.poss >= 0 && g.poss !== p.side && g.ball.state === 'held';
      if (defending) {
        defTicks++;
        if (f.b & PAD.lt) ltTicks++;
        if (Math.hypot(f.rx, f.rz) >= 0.5) rsTicks++;
        const m = matchOf(g, p);
        if (m && dist(p, m) < 3.5) nearMan++;
        for (const q of mates) { mateDef++; if (q.ai.stanceCmd) mateStance++; const mq = matchOf(g, q); if (mq && dist(q, mq) < 3.5) mateNear++; }
      }
      return false;
    });
  }
  const mateLT = mateStance / (mateDef || 1), mateN = mateNear / (mateDef || 1);
  console.log(`  bot teammates: Lockstance ${(100 * mateLT).toFixed(0)}% of defending ticks, within 3.5 m of man ${(100 * mateN).toFixed(0)}%`);
  console.log(`  driven seat: moved ${moved} ticks, shots ${shots} (hold-capped ${capped}), defending ${defTicks} ticks: LT ${(100 * ltTicks / defTicks).toFixed(0)}%, RS held ${rsTicks}, within 3.5 m of man ${(100 * nearMan / (defTicks || 1)).toFixed(0)}%`);
  assert.equal(cmdFrames, 0, 'no R3 commands in a seat frame');
  assert.ok(moved > 3 * 60 * 60, `body barely moved (${moved} ticks)`);
  assert.ok(shots >= 2, `took ${shots} shots`);
  assert.equal(capped, 0, 'every jumper released by the bot, none by the hold cap');
  // as a bot would: Lockstance and staying with his man at rates comparable to his bot teammates
  assert.ok(ltTicks / defTicks > mateLT * 0.4, `Lockstance (LT) on ${ltTicks}/${defTicks} defending ticks vs bots ${(100 * mateLT).toFixed(0)}%`);
  assert.ok(rsTicks > 0, 'Hands High through the RS');
  assert.ok(nearMan / defTicks > mateN * 0.7, 'guards his man');
});

test('releaseSeat: client frames steer the body again; flags cleared', () => {
  const { g } = room(612, 2);
  withTakeover(g);
  const seat = g.addHuman(conn(), 'Tester', 1, true);
  const p = seat.body;
  driveSeat(g, seat);
  walk(g, 60 * 40, () => false);
  const seqAI = seat.curSeq;
  assert.ok(seqAI > 0, 'driven frames advance the seat seq series');
  assert.equal(releaseSeat(g, seat), true);
  assert.equal(isDriven(seat), false);
  assert.equal(human(p), true);
  assert.equal(p.ai.stanceCmd, false);
  // a client frame stream: stick held toward +z for 1 s
  const x0 = p.x, z0 = p.z;
  let moved = 0;
  for (let i = 0; i < 60; i++) {
    const seq = seat.recvSeq + 1;
    g.onInput(seat, { t: 'in', s: seq, mx: 0, mz: 1, rx: 0, rz: 0, b: 0 });
    g.tick();
    if (dist(p, { x: x0, z: z0 }) > 0.5) moved++;
  }
  console.log(`  released at seq ${seqAI}, client frames moved the body on ${moved} ticks`);
  assert.ok(moved > 0 || g.phase !== 'play', 'client input steers the body after release');
});
