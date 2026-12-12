// Quiet-window rule (CAM §8.1) and the Context Banner queue (CAM §8.2): the logic behind browser B1
// ("banner never visible while play is live").
import { load } from './_setup.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';

const C = await load('shared/constants.js');
const U = await load('client/ui/util.js');

const K = { PSTATE: C.PSTATE, BSTATE: C.BSTATE, ROW: C.ROW, attackX: C.attackX };
const side = (id) => (id < 5 ? 0 : 1); // ids 0-4 home (attack +x), 5-9 away
const row = (id, x, z, ps = 'free') => { const r = new Array(C.ROW_LEN).fill(0); r[0] = id; r[C.ROW.x] = x; r[C.ROW.z] = z; r[C.ROW.pstate] = C.PSTATE.indexOf(ps); return r; };
const snap = (o = {}) => ({
  ph: 'play', hd: 0, sc: 20, b: [0, 1, 0, C.BSTATE.indexOf('held'), 0, 0, 0, 0],
  p: [row(0, 2, 0), row(1, 5, 3), row(2, 6, -3), row(3, 8, 2), row(4, 9, -2), row(5, 3, 0.5), row(6, 6, 2), row(7, 7, -2), row(8, 9, 1), row(9, 10, -1)],
  ...o,
});

test('quiet: every dead phase, hold, dead ball and inbound is quiet', () => {
  for (const ph of ['pregame', 'ft', 'break', 'timeout', 'final']) assert.equal(U.computeQuiet(snap({ ph }), K, side), true, ph);
  assert.equal(U.computeQuiet(snap({ hd: 4.2 }), K, side), true, 'hold');
  const dead = snap(); dead.b[3] = C.BSTATE.indexOf('dead');
  assert.equal(U.computeQuiet(dead, K, side), true, 'dead ball');
  const inb = snap(); inb.p[2] = row(2, 6, 7.6, 'inbound');
  assert.equal(U.computeQuiet(inb, K, side), true, 'inbounder present');
  assert.equal(U.computeQuiet(null, K, side), true);
});

test('quiet: half-court live play, shots and passes are not quiet', () => {
  assert.equal(U.computeQuiet(snap(), K, side), false, 'frontcourt, defender 1.1 m');
  const shot = snap(); shot.b[3] = C.BSTATE.indexOf('shot');
  assert.equal(U.computeQuiet(shot, K, side), false);
  const pass = snap(); pass.b[3] = C.BSTATE.indexOf('pass');
  assert.equal(U.computeQuiet(pass, K, side), false);
});

test('quiet: unpressured walk-up in the backcourt with > 8 s on the shot clock', () => {
  const walk = snap(); walk.p[0] = row(0, -9, 0); // home attacks +x, so x < 0 is its backcourt
  assert.equal(U.computeQuiet(walk, K, side), true);
  const pressed = snap(); pressed.p[0] = row(0, -9, 0); pressed.p[5] = row(5, -8, 1);
  assert.equal(U.computeQuiet(pressed, K, side), false, 'defender within 3 m');
  const late = snap({ sc: 7 }); late.p[0] = row(0, -9, 0);
  assert.equal(U.computeQuiet(late, K, side), false, 'shot clock ≤ 8');
});

test('banner queue: starts only while quiet, ends at once when play goes live (B1)', () => {
  const q = new U.BannerQueue({ minMs: 0 });
  q.push({ type: 'scorer', main: 'a', key: 'a' }, 0);
  assert.equal(q.step(10, false), null, 'live: nothing starts');
  assert.equal(q.step(20, true, false), null, 'quiet but not settled: nothing starts');
  assert.equal(q.step(400, true, true).start.main, 'a');
  assert.equal(q.step(500, true), null, 'still showing');
  assert.equal(q.step(510, false).end.main, 'a', 'ends the frame quiet drops');
});

test('banner queue: 3.5 s show, max 2 queued, priority foul > run > streak > scorer > misc, TTL', () => {
  const q = new U.BannerQueue({ minMs: 0 });
  q.push({ type: 'misc', key: 'm' }, 0);
  q.push({ type: 'scorer', key: 's' }, 0);
  q.push({ type: 'foul', key: 'f' }, 0);
  assert.deepEqual(q.queue.map((i) => i.type).sort(), ['foul', 'scorer'], 'lowest priority dropped');
  assert.equal(q.step(0, true).start.type, 'foul');
  assert.equal(q.step(3499, true), null);
  assert.equal(q.step(3500, true).end.type, 'foul');
  assert.equal(q.step(3501, true).start.type, 'scorer');
  q.clear();
  q.push({ type: 'run', key: 'r' }, 0);
  assert.equal(q.step(6001, true), null, 'stale after 6 s');
  assert.equal(q.push({ type: 'run', key: 'r' }, 7000), true);
  q.step(7000, true);
  assert.equal(q.push({ type: 'run', key: 'r' }, 7100), false, 'same key as the showing banner is not re-queued');
});

test('grade labels map to our own wording (R12)', () => {
  assert.deepEqual(U.gradeView('Perfect'), { text: 'Pure', tone: 'pure' });
  assert.deepEqual(U.gradeView('Very Early'), { text: 'Way Early', tone: 'way' });
  assert.equal(U.gradeView('Slightly Late').tone, 'slight');
  assert.equal(U.gradeView('Late').tone, 'off');
});
