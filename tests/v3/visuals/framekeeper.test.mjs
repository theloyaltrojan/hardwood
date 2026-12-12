// VIS N5: Frame Keeper (dynamic resolution) pure step.
import test from 'node:test';
import assert from 'node:assert/strict';
import { GFX } from './_vis.mjs';

const { frameKeeperInit, frameKeeperStep } = GFX;
const BAND = [0.9, 1.4];

function run(s, ms, seconds, t0, opts) {
  let now = t0, changes = [], drop = false;
  const n = Math.round(seconds * 1000 / ms);
  for (let i = 0; i < n; i++) {
    now += ms;
    const r = frameKeeperStep(s, ms, now, BAND, opts);
    if (r.changed) changes.push({ now, pr: r.pr });
    drop = drop || r.drop;
  }
  return { now, changes, drop };
}

test('N5 30 ms frames for 1.5 s lower the ratio by 0.10', () => {
  const s = frameKeeperInit(1.4, 16.7);
  const r = run(s, 30, 1.5, 10000, {});
  assert.equal(r.changes.length, 1);
  assert.ok(Math.abs(r.changes[0].pr - 1.3) < 1e-9);
});

test('N5 fast frames raise by 0.05 only after 4 s, never above the band max', () => {
  const s = frameKeeperInit(1.2, 12);
  const r = run(s, 12, 3.9, 10000, { gpuTimer: true });
  assert.equal(r.changes.length, 0, 'no raise before 4 s');
  const r2 = run(s, 12, 30, r.now, { gpuTimer: true });
  assert.ok(r2.changes.length >= 1);
  assert.ok(Math.abs(r2.changes[0].pr - 1.25) < 1e-9);
  for (const c of r2.changes) assert.ok(c.pr <= BAND[1] + 1e-9);
  assert.ok(Math.abs(s.pr - 1.4) < 1e-9, 'ends at the band max');
});

test('N5 never changes the ratio twice within 2 s', () => {
  const s = frameKeeperInit(1.4, 16.7);
  const r = run(s, 40, 12, 10000, {});
  for (let i = 1; i < r.changes.length; i++) assert.ok(r.changes[i].now - r.changes[i - 1].now > 2000);
  assert.ok(Math.abs(s.pr - BAND[0]) < 1e-9, 'walks down to the floor');
});

test('N5 preset drop is requested only at the band floor after 5 s over budget', () => {
  const s = frameKeeperInit(1.0, 16.7);
  let r = run(s, 40, 4, 10000, {});
  assert.equal(r.drop, false, 'not before the floor + 5 s');
  r = run(s, 40, 8, r.now, {});
  assert.equal(r.drop, true);
  assert.ok(Math.abs(s.pr - BAND[0]) < 1e-9);
});

test('N5 rAF-only: a trial raise is reverted (and raises locked) when frames slow down', () => {
  const s = frameKeeperInit(1.2, 15);
  const r = run(s, 15, 4.5, 10000, {});
  assert.equal(r.changes.length, 1);
  assert.ok(Math.abs(s.pr - 1.25) < 1e-9);
  const r2 = run(s, 25, 1.9, r.now, {});
  assert.ok(r2.changes.some((c) => Math.abs(c.pr - 1.2) < 1e-9), 'reverted to 1.2');
  // the slow stretch may still push the ratio down; what matters is that nothing goes up again
  // until the 30 s lock (measured from the revert) has passed
  const revertAt = r2.changes.find((c) => Math.abs(c.pr - 1.2) < 1e-9).now;
  let prev = s.pr;
  const r3 = run(s, 15, 25, r2.now, {});
  for (const c of r3.changes) {
    if (c.now < revertAt + 30000) assert.ok(c.pr <= prev + 1e-9, 'raises locked for 30 s');
    prev = c.pr;
  }
});

test('N5 the keeper never touches the preset itself (it only reports drop)', () => {
  const s = frameKeeperInit(1.4);
  const r = frameKeeperStep(s, 10, 1000, BAND, { gpuTimer: true });
  assert.deepEqual(Object.keys(r).sort(), ['changed', 'drop', 'pr']);
});
