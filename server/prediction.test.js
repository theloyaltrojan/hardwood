// The client Predictor (client/world/predict.js, the shared Truestep sim on its own body) against the
// authoritative server with the same inputs, and the server's input pacing (late / bunched / flooded
// inputs can't buy movement). Run: node --test server/prediction.test.js
// The full 600-input determinism check (GP T21) is tests/v3/core/t21-determinism.test.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import '../tests/v3/alias.mjs';
import { Game } from './game.js';
import { PAD } from '../shared/constants.js';

const { Predictor } = await import('/client/world/predict.js');
const conn = { send() {}, readyState: 1 };
const clone = (o) => JSON.parse(JSON.stringify(o));

function untilPlayWithBall(g) {
  for (let i = 0; i < 60 * 30 && !(g.phase === 'play' && g.ball.state === 'held' && g.handler().state === 'free'); i++) g.tick();
  assert.equal(g.phase, 'play');
}

// Everyone except `keep` (and the ball handler) to the far end, so contact can't push the tested body.
function clearArea(g, keep) {
  for (const o of g.players) if (o !== keep && !(g.ball.state === 'held' && g.ball.owner === o.id)) { o.x = -12 * Math.sign(keep.x || 1); o.z = (o.slot - 2) * 1.5; o.vx = o.vz = 0; }
}
function pinOthers(g, keep) {
  for (const o of g.players) if (o !== keep) { o.x = 9; o.z = (o.slot - 2) * 1.4 + (o.side ? 0.7 : 0); o.vx = o.vz = 0; }
}

// A Predictor for seat's body, synced from a snapshot (the welcome/roster data main.js passes).
function predictorFor(g, seat) {
  const p = seat.body;
  const pred = new Predictor();
  pred.reset(p.id);
  pred.setRatings(p.r, p.side, { height: p.height });
  pred.setSettings(g.settings);
  pred.setPrefs(seat.prefs);
  pred.setRoster(g.players.map((q) => ({ id: q.id, side: q.side })));
  pred.reconcile(clone(g.snapshot()));
  return pred;
}

// Step the Predictor and the server with the same inputs; every tick the server's snapshot is
// reconciled (zero latency), so any difference is a prediction mismatch on that very frame.
function runScenario(g, seat, frames) {
  const p = seat.body;
  // start from wire-exact values so the first sync is lossless
  p.x = Math.round(p.x * 100) / 100; p.z = Math.round(p.z * 100) / 100; p.facing = Math.round(p.facing * 100) / 100;
  p.hdg = p.exitHdg = p.facing; p.spd = 0; p.vx = p.vz = 0; p.y = 0; p.vy = 0; p.mode = 'run'; p.gas = 1; p.tank = 1; p.stamina = 1;
  const pred = predictorFor(g, seat);
  let worst = 0, maxY = 0, seq = seat.recvSeq;
  for (let f = 0; f < frames.length; f++) {
    const inp = { s: ++seq, seq, ...frames[f] };
    const man = g.manOf(p);
    pred.onEvent({ k: 'assign', id: p.id, man: man ? man.id : null }); // what the seat's assign events carry
    pred.step({ ...inp, bits: inp.b });
    g.onInput(seat, inp);
    g.tick();
    pred.reconcile(clone(g.snapshot()));
    maxY = Math.max(maxY, p.y);
    if (seat.body !== p || pred.p.serverDriven) continue;
    worst = Math.max(worst, Math.hypot(pred.x - p.x, pred.z - p.z), Math.abs(pred.y - p.y));
  }
  return { worst, maxY, pred };
}

test('predictor matches server: defender jumps (North = Rise) while holding the stick', () => {
  const g = new Game('t1', () => {}, { seed: 101 });
  untilPlayWithBall(g);
  const seat = g.addHuman(conn, 'd', 1 - g.handler().side, true);
  const p = seat.body; p.x = 0; p.z = -4;
  clearArea(g, p);
  const frames = Array.from({ length: 70 }, (_, i) => ({ mx: i < 30 ? 0 : 1, mz: 1, b: i === 5 || i === 40 ? PAD.lob : 0 }));
  const { worst, maxY } = runScenario(g, seat, frames);
  assert.ok(maxY > 0.3, 'the defender should have jumped');
  assert.ok(worst < 1e-9, `max per-step error ${worst}`);
});

test('predictor matches server: LT + sprint without the ball and no stance target in range', () => {
  const g = new Game('t2', () => {}, { seed: 102 });
  untilPlayWithBall(g);
  const seat = g.addHuman(conn, 'd', 1 - g.handler().side, true);
  const p = seat.body; p.x = 0; p.z = -4;
  clearArea(g, p);
  const h = g.handler(); h.x = 9; h.z = 5; h.vx = h.vz = 0; // out of Lockstance range (other bodies are never predicted)
  const { worst } = runScenario(g, seat, Array.from({ length: 60 }, () => ({ mx: 0.3, mz: 1, b: PAD.lt | PAD.sprint })));
  assert.ok(worst < 1e-9, `max per-step error ${worst}`);
});

test('predictor matches server: ball handler jogging, sprinting (Burst launch) and posting up (LT)', () => {
  const g = new Game('t3', () => {}, { seed: 103 });
  untilPlayWithBall(g);
  const side = g.handler().side;
  const seat = g.addHuman(conn, 'h', side, false);
  assert.ok(g.ball.owner === seat.body.id, 'seat should take the ball handler');
  const p = seat.body;
  const away = side === 0 ? -1 : 1;
  p.x = 4 * away; p.z = 0;
  clearArea(g, p);
  const frames = Array.from({ length: 90 }, (_, i) => ({ mx: i < 45 ? 0 : -away, mz: i < 45 ? 1 : 0, b: i < 30 ? 0 : i < 60 ? PAD.sprint : PAD.lt | PAD.sprint }));
  const { worst, pred } = runScenario(g, seat, frames);
  assert.ok(g.ball.owner === p.id, 'still dribbling');
  assert.ok(worst < 1e-9, `max per-step error ${worst}`);
  assert.equal(pred.burst, p.burst, 'burst charges agree');
});

test('late and bunched inputs are applied 1:1 (no extra server-side movement)', () => {
  const run = (jitter) => {
    const g = new Game('t4', () => {}, { seed: 104 });
    const seat = g.addHuman(conn, 'd', 1, true);
    while (g.phase !== 'play') g.tick();
    const p = seat.body; p.x = -12; p.z = 0; p.vx = p.vz = 0; p.spd = 0; p.facing = p.hdg = p.exitHdg = 1.5; p.mode = 'run';
    pinOthers(g, p);
    const pred = predictorFor(g, seat); // synced once, then predicts alone (no snapshots)
    const held = [];
    for (let s = 1; s <= 100; s++) {
      const inp = { s, seq: s, mx: s <= 80 ? 1 : 0, mz: 0, b: 0 };
      pred.step({ ...inp, bits: 0 });
      if (jitter === 'late' && s % 10 === 0) held.push(inp);
      else if (jitter === 'stall' && s > 20 && s <= 45) held.push(inp);
      else { for (const h of held.splice(0)) g.onInput(seat, h); g.onInput(seat, inp); } // TCP: in order
      pinOthers(g, p);
      g.tick();
    }
    for (const h of held.splice(0)) g.onInput(seat, h);
    for (let i = 0; i < 40; i++) { pinOthers(g, p); g.tick(); }
    return { server: p.x, predicted: pred.x, lastSeq: seat.lastSeq };
  };
  for (const j of ['none', 'late', 'stall']) {
    const r = run(j);
    assert.equal(r.lastSeq, 100, `${j}: all inputs applied`);
    assert.ok(Math.abs(r.server - r.predicted) < 0.02, `${j}: server ${r.server} vs predicted ${r.predicted}`);
  }
});

test('flooding inputs does not buy extra speed', () => {
  const dist = (perTick) => {
    const g = new Game('t5', () => {}, { seed: 105 });
    const seat = g.addHuman(conn, 'c', 1, true);
    let seq = 0;
    while (g.phase !== 'play') { for (let k = 0; k < perTick; k++) g.onInput(seat, { s: ++seq, mx: 0, mz: 0, b: 0 }); g.tick(); }
    const p = seat.body; p.x = -12; p.z = 0;
    const x0 = p.x;
    for (let t = 0; t < 120; t++) { for (let k = 0; k < perTick; k++) g.onInput(seat, { s: ++seq, mx: 1, mz: 0, b: 0 }); pinOthers(g, p); g.tick(); }
    return p.x - x0;
  };
  const legit = dist(1);
  for (const n of [2, 3, 10]) assert.ok(dist(n) < legit * 1.08, `${n} inputs/tick moved ${dist(n)} vs ${legit}`);
  // replayed / non-increasing seqs are ignored
  const g = new Game('t6', () => {}, { seed: 106 });
  const seat = g.addHuman(conn, 'c', 1, true);
  g.onInput(seat, { s: 5, mx: 1, mz: 0, b: 0 });
  g.onInput(seat, { s: 5, mx: 1, mz: 0, b: 0 });
  g.onInput(seat, { s: 3, mx: 1, mz: 0, b: 0 });
  assert.equal(seat.queue.length, 1);
});
