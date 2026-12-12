// B Wave 0/2: PAD dispatch on the server, Handle Stick FLICK (shared Feel Core), row v3
// bookkeeping (animSeq / actSeq / flags) and the legacy difficulty mapping.
import test from 'node:test';
import assert from 'node:assert/strict';
import { makeRoom, runUntil, fakeConn } from '../_harness.mjs';
import { PAD, FLAG, ANIM, decodeRow, attackX } from '../../../shared/constants.js';

function roomWithHandler(seed) {
  const room = makeRoom({ seed, quarter: 300 });
  const g = room.game;
  runUntil(room, () => g.phase === 'play' && g.ball.state === 'held' && g.handler().state === 'free' && !g.inb, 60 * 40);
  const h = g.handler();
  const seat = g.addHuman(fakeConn(), 'h', h.side, true);
  g.setControl(seat, h);
  return { room, g, seat, h };
}
function send(g, seat, inp) { g.onInput(seat, { s: seat.recvSeq + 1, mx: 0, mz: 0, rx: 0, rz: 0, b: 0, ...inp }); g.tick(); }
const rowOf = (g, id) => decodeRow(g.snapshot().p.find((r) => r[0] === id));

// World direction of a hand-local Handle Stick sector (0° = toward the rim, + = ball-hand side).
function sector(h, deg) {
  const hx = attackX(h.side), dx = hx - h.x, dz = -h.z, d = Math.hypot(dx, dz);
  const fx = dx / d, fz = dz / d;
  const hvx = h.hand === 'L' ? fz : -fz, hvz = h.hand === 'L' ? -fx : fx;
  const a = deg * Math.PI / 180;
  return { rx: fx * Math.cos(a) + hvx * Math.sin(a), rz: fz * Math.cos(a) + hvz * Math.sin(a) };
}

test('Handle Stick FLICK FO starts one Crossover; a held stick does not repeat it', () => {
  const { g, seat, h, room } = roomWithHandler(3);
  h.moveCd = 0;
  const seq0 = h.animSeq;
  const fo = sector(h, -45);
  // a flick: out for two frames, back to centre (GP §3.2: the FLICK is read on the return)
  send(g, seat, fo); send(g, seat, fo); send(g, seat, {});
  assert.equal(h.state, 'move');
  assert.equal(h.mv && h.mv.id, 'cross');
  const r = rowOf(g, h.id);
  assert.equal(r.animKey, ANIM.cross);
  assert.equal(r.animSeq, (seq0 + 1) & 255);
  assert.equal(r.actSeq, seat.recvSeq);
  assert.ok(room.events.some((e) => e.k === 'move' && e.kind === 'cross' && e.id === h.id));
  // held stick out the same way after the move: a hold, not a new flick — no second Crossover
  while (h.state === 'move') send(g, seat, {});
  for (let i = 0; i < 40; i++) send(g, seat, fo);
  assert.equal(room.events.filter((e) => e.k === 'move' && e.id === h.id && e.kind === 'cross').length, 1);
});

test('PAD.spin spins; PAD.lt posts; sprint sets the gas flag', () => {
  const { g, seat, h } = roomWithHandler(4);
  h.moveCd = 0;
  send(g, seat, { b: PAD.spin });
  assert.equal(h.mv && h.mv.id, 'spin');
  for (let i = 0; i < 40; i++) send(g, seat, {});
  send(g, seat, { mx: 0.3, mz: 0.3, b: PAD.lt | PAD.sprint });
  const r = rowOf(g, h.id);
  assert.ok(r.flags & FLAG.gas, 'gas flag');
  if (h.state === 'free') assert.ok(r.flags & FLAG.post, 'post flag');
});

test('West shoots with the ball and the shot hold is reported in ms', () => {
  const { g, seat, h } = roomWithHandler(5);
  // standing still ~6 m out on the rim line: West starts a metered jumper
  h.x = attackX(h.side) * 0.5; h.z = 0; h.vx = h.vz = 0;
  send(g, seat, {});
  h.vx = h.vz = 0;
  send(g, seat, { b: PAD.shoot });
  assert.equal(h.state, 'shoot');
  for (let i = 0; i < 9; i++) send(g, seat, { b: PAD.shoot });
  const r = rowOf(g, h.id);
  // ms from the West press edge (no e edge → sub-frame ms 0) to the end of the 10th held frame
  assert.ok(Math.abs(r.shotMs - (10 * 1000) / 60) <= 1, `shotMs ${r.shotMs} after 10 frames`);
  assert.equal(r.shotMs, h.shotMs);
  assert.equal(r.animKey, h.jumper.type === 'stepback' ? ANIM.stepback : h.jumper.type === 'hook' ? ANIM.hook : ANIM.jumper);
});

test('defender: West swipes, North jumps', () => {
  const room = makeRoom({ seed: 6, quarter: 300 });
  const g = room.game;
  runUntil(room, () => g.phase === 'play' && g.ball.state === 'held' && g.handler().state === 'free' && !g.inb, 60 * 40);
  const h = g.handler();
  const seat = g.addHuman(fakeConn(), 'd', 1 - h.side, true);
  const d = seat.body;
  d.stealCd = 0;
  send(g, seat, { b: PAD.shoot });
  assert.ok(room.events.some((e) => e.k === 'swipe' && e.id === d.id), 'swipe event');
  for (let i = 0; i < 50; i++) send(g, seat, {});
  d.jumpCd = 0;
  send(g, seat, { b: PAD.lob });
  send(g, seat, {});
  assert.ok(d.y > 0, 'defender left the floor');
});

test('legacy (v2) difficulty maps through R1; v3 tiers pass through', () => {
  assert.equal(makeRoom({ difficulty: 3 }, { legacy: true }).game.settings.difficulty, 4);
  assert.equal(makeRoom({ difficulty: 3 }).game.settings.difficulty, 3);
  assert.equal(makeRoom({ difficulty: 5 }).game.profileFor(0).name, 'Legend');
  const w = makeRoom({ seed: 1, difficulty: 4 }).game.welcomeMsg(null);
  // welcome echoes every room setting (§5.5) plus the per-game release-jitter seed (CA-1)
  assert.deepEqual(Object.keys(w.settings).sort(), ['away', 'difficulty', 'fatigue', 'home', 'pace', 'quarter', 'rules', 'seed', 'seed32', 'subs']);
  assert.equal(w.settings.quarter, 300);
  assert.equal(w.settings.difficulty, 4);
});

test('mask: bits above PAD_MASK are dropped', () => {
  const { g, seat } = roomWithHandler(7);
  g.onInput(seat, { s: seat.recvSeq + 1, mx: 0, mz: 0, b: 0xffff0 });
  assert.equal(seat.queue[seat.queue.length - 1].b & ~0x3fff, 0);
});
