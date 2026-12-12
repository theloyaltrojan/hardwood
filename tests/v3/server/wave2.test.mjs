// Package B Wave 2: server authority for the Feel Core — sub-frame release timing (e / eu edges,
// never arrival time), release events to every seat (INT-6), pump fake (T10), shot cancel (T11),
// Handle Stick moves through the shared FSM, the CA-13 drift check, the FT Line Routine (idle
// release Late, no auto-perfect), Burst on the wire, the idle-seat autopilot, the baseline inbound.
import test from 'node:test';
import assert from 'node:assert/strict';
import { liveRoom, fakeConn, freezeBots, step, sentTo, clearAround, runUntil, makeRoom } from './_util.mjs';
import { PAD, GP, FLAG, COURT, INBOUND_MIN_MS, decodeRow, attackX } from '../../../shared/constants.js';

const FRAME = 1000 / 60;
const FGA = 6;

// A human on the ball handler, every other body a still dummy, the handler standing `d` m out on
// the rim line with nobody near.
function shooterRoom(seed, d = 6.5, opts = {}) {
  const { room, g } = liveRoom(seed);
  const h = g.handler();
  const conn = fakeConn();
  const seat = g.addHuman(conn, 'h', h.side, true);
  g.setControl(seat, h);
  const other = opts.second ? fakeConn() : null;
  const seat2 = other ? g.addHuman(other, 'd', 1 - h.side, true) : null;
  freezeBots(g);
  const hx = attackX(h.side);
  h.x = hx - Math.sign(hx) * d; h.z = 0; h.vx = h.vz = 0; h.spd = 0; h.dribble = 'live';
  clearAround(g, [h], h.x, h.z);
  for (let i = 0; i < 4; i++) step(g, seat, {});
  h.vx = h.vz = 0; h.spd = 0;
  return { room, g, h, seat, conn, other, seat2 };
}
// World direction of a hand-local Handle Stick sector for body h (F = to the rim, + = ball hand).
function sectorDir(h, deg) {
  const hx = attackX(h.side), dx = hx - h.x, dz = -h.z, d = Math.hypot(dx, dz);
  const fx = dx / d, fz = dz / d;
  const hvx = h.hand === 'L' ? fz : -fz, hvz = h.hand === 'L' ? -fx : fx;
  const a = deg * Math.PI / 180;
  return { rx: Math.round((fx * Math.cos(a) + hvx * Math.sin(a)) * 20) / 20, rz: Math.round((fz * Math.cos(a) + hvz * Math.sin(a)) * 20) / 20 };
}
// A quick analog flick: out for two frames, back to centre (the FLICK is emitted on the return).
function flick(g, seat, dir, extra = {}) { step(g, seat, { ...dir, ...extra }); step(g, seat, { ...dir, ...extra }); step(g, seat, { ...extra }); }
// Press West (sub-frame ms), hold for `frames` more frames, release with an up edge at `relMs`.
function holdShot(g, seat, frames, pressMs = 0, relMs = 0) {
  step(g, seat, { b: PAD.shoot, e: [[PAD.shoot, pressMs]] });
  for (let i = 0; i < frames - 1; i++) step(g, seat, { b: PAD.shoot });
  step(g, seat, { b: 0, e: [[PAD.shoot, relMs]] });
}
const releases = (room, id) => room.events.filter((e) => e.k === 'release' && e.id === id);

test('T10 pump fake: a 100 ms tap fakes (no FGA, dribble picked up); a 600 ms hold is a shot (FGA +1)', () => {
  const { room, g, h, seat } = shooterRoom(101);
  const fga0 = h.st[FGA];
  holdShot(g, seat, 6); // 6 frames = 100 ms
  assert.equal(h.state, 'fake', 'pump fake state');
  assert.equal(h.dribble, 'dead', 'live dribble picked up');
  assert.ok(room.events.some((e) => e.k === 'pumpfake' && e.id === h.id), 'pumpfake event');
  assert.equal(releases(room, h.id).length, 0, 'no release');
  for (let i = 0; i < 60; i++) step(g, seat, {});
  assert.equal(h.st[FGA], fga0, 'no FGA for a fake');
  assert.equal(h.state, 'free', 'fake over after 0.45 s');
  // triple threat stays triple through a fake
  const b = shooterRoom(102);
  b.h.dribble = 'triple';
  holdShot(b.g, b.seat, 6);
  assert.equal(b.h.state, 'fake');
  assert.equal(b.h.dribble, 'triple', 'a fake out of triple threat keeps it');
  // 600 ms hold → graded release, the attempt counts
  const c = shooterRoom(103);
  const f0 = c.h.st[FGA];
  holdShot(c.g, c.seat, 36);
  const r = releases(c.room, c.h.id);
  assert.equal(r.length, 1, 'one release');
  assert.ok(Number.isFinite(r[0].d) && typeof r[0].grade === 'string', 'release carries d (ms) and the grade');
  runUntil(c.room, () => c.g.ball.state !== 'held', 120);
  assert.equal(c.h.st[FGA], f0 + 1, 'FGA +1');
});

test('T11 shot cancel: a FO flick at 250 ms becomes a Crossover (no FGA); at 450 ms it is ignored', () => {
  const { room, g, h, seat } = shooterRoom(111);
  const fga0 = h.st[FGA];
  step(g, seat, { b: PAD.shoot, e: [[PAD.shoot, 0]] });
  // hold to 200 ms, flick out for 2 frames; the return frame ends at 250 ms after the press
  for (let i = 0; i < 11; i++) step(g, seat, { b: PAD.shoot });
  const fo = sectorDir(h, -45);
  step(g, seat, { b: PAD.shoot, ...fo }); step(g, seat, { b: PAD.shoot, ...fo });
  step(g, seat, { b: PAD.shoot });
  assert.equal(h.state, 'move', 'cancelled into a move');
  assert.ok(h.mv && h.mv.id.startsWith('cross'), `move ${h.mv && h.mv.id}`);
  assert.ok(room.events.some((e) => e.k === 'shotcancel' && e.id === h.id), 'shotcancel event');
  assert.ok(room.events.some((e) => e.k === 'move' && e.id === h.id && e.kind === 'cross'), 'move event');
  for (let i = 0; i < 60; i++) step(g, seat, {});
  assert.equal(h.st[FGA], fga0, 'no FGA');
  assert.equal(releases(room, h.id).length, 0, 'no release');
  // the same flick at 450 ms (past 0.7·(ideal − 60) ≈ 350 ms) is ignored
  const b = shooterRoom(112);
  step(b.g, b.seat, { b: PAD.shoot, e: [[PAD.shoot, 0]] });
  for (let i = 0; i < 23; i++) step(b.g, b.seat, { b: PAD.shoot });
  const fo2 = sectorDir(b.h, -45);
  step(b.g, b.seat, { b: PAD.shoot, ...fo2 }); step(b.g, b.seat, { b: PAD.shoot, ...fo2 });
  step(b.g, b.seat, { b: PAD.shoot });
  assert.equal(b.h.state, 'shoot', 'still shooting');
  assert.ok(!b.room.events.some((e) => e.k === 'shotcancel'), 'no cancel');
});

test('release timing: graded from the e / eu edges, never from arrival time', () => {
  // A: one frame per tick; release up edge at ms 11 of frame +33
  const A = shooterRoom(121);
  step(A.g, A.seat, { b: PAD.shoot, e: [[PAD.shoot, 5]] });
  const ideal = A.h.jumper.ideal;
  for (let i = 0; i < 32; i++) step(A.g, A.seat, { b: PAD.shoot });
  step(A.g, A.seat, { b: 0, e: [[PAD.shoot, 11]] });
  const ra = releases(A.room, A.h.id)[0];
  assert.ok(ra && A.h.rel, 'released');
  // the ms off ideal is the press → release edge time (33 frames + 11 − 5 ms) minus the ideal
  assert.equal(ra.d, Math.round(33 * FRAME + 11 - 5 - ideal));
  // B: same frames, but delivered in bursts of two per two ticks (arrival time differs)
  const B = shooterRoom(121);
  const frames = [{ b: PAD.shoot, e: [[PAD.shoot, 5]] }];
  for (let i = 0; i < 32; i++) frames.push({ b: PAD.shoot });
  frames.push({ b: 0, e: [[PAD.shoot, 11]] });
  for (let i = 0; i < frames.length; i += 2) {
    for (const f of frames.slice(i, i + 2)) B.g.onInput(B.seat, { s: B.seat.recvSeq + 1, mx: 0, mz: 0, rx: 0, rz: 0, ...f });
    B.g.tick(); B.g.tick();
  }
  const rb = releases(B.room, B.h.id)[0];
  assert.ok(rb, 'released B');
  assert.equal(rb.d, ra.d, 'same ms off ideal regardless of arrival');
  assert.equal(rb.grade, ra.grade);
  // C: a latched tap — the up edge arrives in eu of the next frame (timed from the previous frame)
  const C = shooterRoom(121);
  step(C.g, C.seat, { b: PAD.shoot, e: [[PAD.shoot, 5]] });
  for (let i = 0; i < 32; i++) step(C.g, C.seat, { b: PAD.shoot });
  step(C.g, C.seat, { b: PAD.shoot });                       // frame +33 still reads held...
  step(C.g, C.seat, { b: 0, eu: [[PAD.shoot, 11]] });          // ...its up edge latched into +34
  const rc = releases(C.room, C.h.id)[0];
  assert.ok(rc, 'released C');
  assert.equal(rc.d, ra.d, 'eu edge = the same release instant as an e edge one frame earlier');
});

test('INT-6: the release event is a broadcast (one message every seat gets), never seat-only', () => {
  // index.js sends every broadcast as one JSON string to every client of the room (the emit callback);
  // seat-only events go through sendTo (the fake connection). tests/v3/server/int6-live.mjs checks two
  // real WebSocket clients against a running server.
  const { room, g, h, seat, conn, other, seat2 } = shooterRoom(131, 6.5, { second: true });
  assert.ok(seat2, 'second seat');
  holdShot(g, seat, 34);
  const r = releases(room, h.id);
  assert.equal(r.length, 1, 'one broadcast release');
  assert.ok(Number.isFinite(r[0].d) && r[0].grade, 'd (ms off ideal) and grade');
  assert.equal(sentTo(conn, 'release').length, 0, 'not seat-only to the shooter');
  assert.equal(sentTo(other, 'release').length, 0, 'not seat-only to the other seat');
});

test('CA-13: a release whose claimed hold disagrees with arrival by > 250 ms is graded Way Late', () => {
  const { room, g, h, seat } = shooterRoom(141);
  step(g, seat, { b: PAD.shoot, e: [[PAD.shoot, 0]] });
  for (let i = 0; i < 40; i++) g.tick(); // 40 ticks with no packets (the held West carries over)
  const s0 = seat.recvSeq;
  for (let i = 1; i <= 17; i++) g.onInput(seat, { s: s0 + i, mx: 0, mz: 0, rx: 0, rz: 0, b: PAD.shoot });
  g.onInput(seat, { s: s0 + 18, mx: 0, mz: 0, rx: 0, rz: 0, b: 0, e: [[PAD.shoot, 0]] });
  runUntil(room, () => releases(room, h.id).length > 0, 120);
  const r = releases(room, h.id)[0];
  assert.ok(r, 'released');
  assert.equal(r.grade, 'Way Late', `grade ${r.grade} d ${r.d}`);
  assert.ok(h.rel && h.rel.drift, 'drift flagged');
});

test('Handle Stick: FO flick → Crossover through the shared FSM; ball hand swaps (FLAG.ballL); X → Twirl', () => {
  const { room, g, h, seat } = shooterRoom(151, 8);
  const hand0 = h.hand;
  const seq0 = h.animSeq;
  flick(g, seat, sectorDir(h, -45));
  assert.equal(h.state, 'move');
  assert.equal(h.mv.id, 'cross');
  assert.equal(h.animSeq, (seq0 + 1) & 255, 'animSeq bumped');
  for (let i = 0; i < 40 && h.state === 'move'; i++) step(g, seat, {});
  assert.notEqual(h.hand, hand0, 'ball in the other hand');
  const row = decodeRow(g.snapshot().p.find((r) => r[0] === h.id));
  assert.equal(!!(row.flags & FLAG.ballL), h.hand === 'L', 'FLAG.ballL follows the hand');
  for (let i = 0; i < 20; i++) step(g, seat, {});
  step(g, seat, { b: PAD.spin });
  assert.equal(h.state, 'move');
  assert.ok(h.mv.id === 'spin', `X → ${h.mv && h.mv.id}`);
  const moves = room.events.filter((e) => e.k === 'move' && e.id === h.id).map((e) => e.kind);
  assert.deepEqual(moves, ['cross', 'spin']);
});

test('Burst on the wire: a Breakaway chain spends a charge — seat-only burst event and row burst', () => {
  const { room, g, h, seat, conn } = shooterRoom(161, 9);
  const b0 = h.burst;
  const rt = { b: PAD.sprint };
  for (let k = 0; k < 4 && h.burst === b0; k++) {
    // flick FO with RT held; chain the next one once the branch window is open and past misdirection
    flick(g, seat, sectorDir(h, -45), rt);
    for (let i = 0; i < 30 && h.state === 'move' && h.mv && h.mv.t < Math.max(0.24, 0.6 * h.mv.dur); i++) step(g, seat, rt);
  }
  assert.ok(h.burst < b0, `burst ${b0} → ${h.burst}`);
  const ev = sentTo(conn, 'burst').filter((e) => e.id === h.id);
  assert.ok(ev.length >= 1, 'seat got a burst event');
  assert.equal(ev[ev.length - 1].n, h.burst);
  assert.ok(!room.events.some((e) => e.k === 'burst'), 'burst is seat-only (not broadcast)');
  const row = decodeRow(g.snapshot().p.find((r) => r[0] === h.id));
  assert.equal(row.burst, h.burst, 'row burst');
});

// A game in the FT phase with a human shooter (bots everywhere else, not frozen).
function ftRoom(seed) {
  const { room, g } = liveRoom(seed);
  const h = g.handler();
  const conn = fakeConn();
  const seat = g.addHuman(conn, 'h', h.side, true);
  g.setControl(seat, h);
  freezeBots(g);
  g.startFTs(h, 2);
  return { room, g, h, seat, conn };
}

test('FT Line Routine: press / hold / release graded from the edges; 10 s idle → released Late, no auto-perfect', () => {
  const { room, g, h, seat } = ftRoom(171);
  assert.equal(g.phase, 'ft');
  for (let i = 0; i < 30; i++) step(g, seat, {});
  holdShot(g, seat, 36, 0, 0); // 600 ms
  const r = room.events.filter((e) => e.k === 'release' && e.ft);
  assert.equal(r.length, 1, 'FT release');
  assert.ok(Math.abs(r[0].d) <= GP.SHOT.JITTER + 1, `600 ms hold is at the 600 ms ideal (d ${r[0].d})`);
  // second FT: no input at all → not released at 9 s (old auto-perfect), released at 10 s as Late
  runUntil(room, () => g.ft && g.ft.state === 'wait' && g.ft.n === 2, 600);
  const t0 = g.ft.t;
  while (g.ft && g.ft.t - t0 < 9.5) step(g, seat, {});
  assert.equal(room.events.filter((e) => e.k === 'release' && e.ft).length, 1, 'nothing at 9 s');
  runUntil(room, () => room.events.filter((e) => e.k === 'release' && e.ft).length === 2, 120);
  const r2 = room.events.filter((e) => e.k === 'release' && e.ft)[1];
  assert.ok(r2, 'idle release');
  assert.ok(/Late/.test(r2.grade) && r2.d > 0, `idle grade ${r2.grade} d ${r2.d}`);
});

test('idle seat autopilot: 6 s with the ball → the bot brain drives it; any input hands it back without a jump', () => {
  const { room, g } = liveRoom(181);
  const h = g.handler();
  const conn = fakeConn();
  const seat = g.addHuman(conn, 'h', h.side, true);
  g.setControl(seat, h);
  let ticks = 0;
  while (!seat.auto && ticks < 60 * 7) { step(g, seat, {}); ticks++; }
  assert.ok(seat.auto, 'autopilot on');
  assert.ok(ticks >= 60 * 6 - 2 && ticks <= 60 * 6 + 2, `after ~6 s (${ticks} ticks)`);
  assert.ok(sentTo(conn, 'autopilot').some((e) => e.on === true), 'seat told');
  assert.ok(!room.events.some((e) => e.k === 'autopilot'), 'seat-only');
  // the bot plays on: within a few seconds the body moves or the ball changes hands
  const p0 = { x: seat.body.x, z: seat.body.z }, b0 = g.ball.owner;
  for (let i = 0; i < 180; i++) step(g, seat, {});
  const moved = Math.hypot(seat.body.x - p0.x, seat.body.z - p0.z) > 0.5 || g.ball.owner !== b0;
  assert.ok(moved, 'the game did not stall');
  // hand back: any real input; no teleport on the switch tick
  const body = seat.body;
  const x0 = body.x, z0 = body.z;
  step(g, seat, { mx: 0.5, mz: 0 });
  assert.ok(!seat.auto, 'handed back');
  assert.ok(Math.hypot(body.x - x0, body.z - z0) <= 10 * (1 / 60) + 1e-6, 'no jump on the hand-back');
  assert.ok(sentTo(conn, 'autopilot').some((e) => e.on === false));
});

test('idle seat autopilot off the ball needs 10 s', () => {
  const { g } = liveRoom(182);
  const h = g.handler();
  const conn = fakeConn();
  const seat = g.addHuman(conn, 'd', 1 - h.side, true);
  let ticks = 0;
  while (!seat.auto && ticks < 60 * 11) { step(g, seat, {}); ticks++; }
  assert.ok(seat.auto, 'autopilot on');
  assert.ok(ticks >= 60 * 10 - 2, `not before 10 s (${ticks} ticks)`);
});

test('baseline inbound after a make: legal spot out of bounds behind the end line, clear of the stanchion, ≥ 450 ms before the pass', () => {
  const room = makeRoom({ seed: 191, quarter: 300 });
  const g = room.game;
  let checked = 0;
  for (let k = 0; k < 6; k++) {
    const n0 = room.events.filter((e) => e.k === 'score').length;
    runUntil(room, () => room.events.filter((e) => e.k === 'score').length > n0, 60 * 120);
    runUntil(room, () => !!g.inb, 60 * 3);
    if (g.inb && g.inb.kind !== 'base') continue;
    if (!g.inb) continue;
    const p = g.byId(g.inb.by);
    const ax = Math.abs(p.x);
    assert.ok(ax > COURT.HALF_L && ax <= COURT.HALF_L + 1.0, `behind the end line (|x| ${ax.toFixed(2)})`);
    assert.ok(Math.abs(p.z) >= 1.0 && Math.abs(p.z) <= COURT.HALF_W - 1.0, `beside the stanchion base (z ${p.z.toFixed(2)})`);
    assert.ok(ax < 16.0 - 0.5, 'in front of the stanchion base and the CourtSight end-view stop (x = 16)');
    const t0 = g.tickN;
    runUntil(room, () => g.ball.state !== 'held' || g.ball.owner !== p.id, 60 * 6);
    assert.ok((g.tickN - t0) * FRAME >= INBOUND_MIN_MS - FRAME, 'inbound pass not before 450 ms');
    checked++;
  }
  assert.ok(checked >= 2, `checked ${checked} inbounds`);
});

test('Freeze & Drop: rolled at u = FREEZE_U against the defender in front (C freezeCheck); Freeze has a slow tail', () => {
  const { room, g, h, seat } = shooterRoom(201, 8);
  const o = g.players.find((q) => q.side !== h.side);
  const hx = attackX(h.side), s = Math.sign(hx - h.x);
  o.x = h.x + s * 1.5; o.z = h.z; o.vx = o.vz = 0; o.spd = 0; o.y = 0; o.vy = 0; o.state = 'free';
  const rng = g.rng;
  g.rng = () => 0.001; // inside the Freeze & Drop band even with no read (0.25 × the 0.02 floor)
  flick(g, seat, sectorDir(h, -45));
  for (let i = 0; i < 30 && !room.events.some((e) => e.k === 'freeze' || e.k === 'ankle'); i++) step(g, seat, {});
  g.rng = rng;
  const ev = room.events.find((e) => (e.k === 'freeze' || e.k === 'ankle') && e.id === o.id);
  assert.ok(ev, 'Freeze & Drop rolled');
  if (ev.k === 'freeze') {
    assert.equal(o.state, 'freeze');
    while (o.state === 'freeze') step(g, seat, {});
    assert.ok(o.slowT > 0, 'slow tail after the Freeze');
  } else assert.equal(o.state, 'stumble');
  // nobody in front → no roll
  const b = shooterRoom(202, 8);
  b.g.rng = () => 0;
  flick(b.g, b.seat, sectorDir(b.h, -45));
  for (let i = 0; i < 30; i++) step(b.g, b.seat, {});
  assert.ok(!b.room.events.some((e) => e.k === 'freeze' || e.k === 'ankle'), 'no defender, no roll');
});

test('collision ball loss: a move whose ball runs into a set defender can be fumbled (C collisionCheck)', () => {
  const { room, g, h, seat } = shooterRoom(211, 8);
  const o = g.players.find((q) => q.side !== h.side);
  const hx = attackX(h.side), s = Math.sign(hx - h.x);
  // a still (set) defender just off the hand the Crossover carries the ball into: the ball, crossing
  // in front of the body, ends inside his reach (bodies themselves stay apart, the contact resolver)
  const fo = sectorDir(h, -45);
  const fx = s, sTo = h.hand === 'L' ? -1 : 1;
  o.x = h.x + fx * 0.25; o.z = h.z - fx * sTo * 0.7; o.vx = o.vz = 0; o.spd = 0; o.y = 0; o.state = 'free';
  void s; void hx;
  const rng = g.rng;
  // the Freeze & Drop roll misses (a stunned defender cannot strip); every collision roll is a loss
  let inFreeze = false;
  const mf = g.moveFreeze.bind(g);
  g.moveFreeze = (...a) => { inFreeze = true; try { return mf(...a); } finally { inFreeze = false; } };
  g.rng = () => (inFreeze ? 0.999 : 0);
  flick(g, seat, fo);
  for (let i = 0; i < 30 && !room.events.some((e) => e.k === 'fumble'); i++) step(g, seat, {});
  g.rng = rng;
  assert.ok(room.events.some((e) => e.k === 'fumble' && e.id === h.id && e.by === o.id), 'fumble event');
  assert.ok(!(g.ball.state === 'held' && g.ball.owner === h.id), 'ball knocked out of the handler\'s hands');
  assert.notEqual(h.state, 'move', 'move over');
});

test('autopilot plays timed shots on the tick clock: its releases are graded like a bot\'s, not capped', () => {
  const { room, g } = liveRoom(185);
  const h = g.handler();
  const conn = fakeConn();
  const seat = g.addHuman(conn, 'h', h.side, true);
  g.setControl(seat, h);
  const body = seat.body;
  let n = 0;
  while (n < 60 * 120 && room.events.filter((e) => e.k === 'release' && e.id === body.id).length < 3) { step(g, seat, {}); n++; }
  const rel = room.events.filter((e) => e.k === 'release' && e.id === body.id);
  assert.ok(seat.auto, 'on autopilot');
  assert.ok(rel.length >= 1, `autopilot body shot (${rel.length} releases in ${n} ticks)`);
  for (const r of rel) assert.ok(Math.abs(r.d) < 150, `graded near its ideal like a bot (d ${r.d})`);
});
