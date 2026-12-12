// VIS N2 (merged with CAM T15, R14): Arena Pulse pure model.
import test from 'node:test';
import assert from 'node:assert/strict';
import { CROWD } from './_vis.mjs';

const { pulseInit, pulseStep, PULSE } = CROWD;
const DT = 1 / 60;
const snap = (over = {}) => ({ ph: 'play', q: 2, c: 200, s: [40, 40], b: [0, 1, 0], ...over });
function run(s, seconds, snapFn = () => snap(), events = {}) {
  const n = Math.round(seconds / DT);
  for (let i = 0; i < n; i++) pulseStep(s, DT, snapFn(i * DT), events[i] || []);
  return s;
}

test('N2 made 3 → +0.10, then decays to baseline + 0.05 at 6 s (6 s half-life)', () => {
  const s = pulseInit();
  pulseStep(s, DT, snap(), [{ k: 'score', team: 0, pts: 3, kind: 'jumper' }]);
  assert.ok(Math.abs(s.home - (PULSE.base + 0.10)) < 0.005, `home ${s.home}`);
  let t = DT, at = null;
  while (t < 10) { pulseStep(s, DT, snap(), []); t += DT; if (at === null && s.home <= PULSE.base + 0.05) at = t; }
  assert.ok(Math.abs(at - 6) <= 0.3, `half-life crossing at ${at}`);
  assert.ok(Math.abs(s.away - PULSE.base) < 1e-9, 'away untouched');
});

test('N2 an 8–0 run lifts that side\'s baseline by 0.10 and clears on the answer', () => {
  const s = pulseInit();
  for (const pts of [2, 3, 3]) pulseStep(s, DT, snap(), [{ k: 'score', team: 1, pts }]);
  run(s, 40);
  assert.ok(Math.abs(s.base[1] - (PULSE.base + 0.10)) < 1e-9);
  assert.ok(Math.abs(s.away - (PULSE.base + 0.10)) < 0.01, 'decays to the raised baseline');
  pulseStep(s, DT, snap(), [{ k: 'score', team: 0, pts: 2 }]);
  run(s, 40);
  assert.ok(Math.abs(s.base[1] - PULSE.base) < 1e-9, 'cleared');
});

test('N2 clutch (Q4, ≤ 60 s, |diff| ≤ 5) → baseline 0.6; a blowout never sets clutch', () => {
  const s = pulseInit();
  run(s, 30, () => snap({ q: 4, c: 45, s: [80, 77] }));
  assert.equal(s.clutch, true);
  assert.ok(Math.abs(s.home - 0.6) < 0.01 && Math.abs(s.away - 0.6) < 0.01);
  assert.equal(s.level >= 0.59, true);
  const b = pulseInit();
  run(b, 30, () => snap({ q: 4, c: 30, s: [100, 78] }));
  assert.equal(b.clutch, false);
  const early = pulseInit();
  run(early, 5, () => snap({ q: 4, c: 90, s: [80, 79] }));
  assert.equal(early.clutch, false, 'outside the last minute');
});

test('N2 steal → fast-break impulse when the ball crosses half court within 3 s', () => {
  const s = pulseInit();
  // home (side 0) attacks +x; steal at x = -6, ball crosses to +2 by 1.5 s
  pulseStep(s, DT, snap({ b: [-6, 1, 0] }), [{ k: 'steal', id: 3, side: 0 }]);
  const afterSteal = s.home;
  assert.ok(Math.abs(afterSteal - (PULSE.base + PULSE.steal)) < 0.005);
  let fired = false, prev = s.home;
  for (let i = 1; i < 180; i++) {
    const x = -6 + i * DT * 5.5;
    pulseStep(s, DT, snap({ b: [x, 1, 0] }), []);
    if (s.home > prev + 0.05) fired = true;
    prev = s.home;
  }
  assert.ok(fired, 'fast-break impulse');
  // steal then a finish within 6 s adds the finish bonus
  const t = pulseInit();
  pulseStep(t, DT, snap({ b: [3, 1, 0] }), [{ k: 'steal', id: 3, side: 1 }]);
  run(t, 2, () => snap({ b: [3, 1, 0] }));
  const before = t.away;
  pulseStep(t, DT, snap(), [{ k: 'score', team: 1, pts: 2, kind: 'layup' }]);
  assert.ok(t.away - before > PULSE.made2 + PULSE.stealFinish - 0.01);
});

test('N2 dunk +0.15; a dunk with a foul on the same play counts as a poster (+0.25)', () => {
  const s = pulseInit();
  pulseStep(s, DT, snap(), [{ k: 'score', team: 0, pts: 2, kind: 'dunk' }]);
  assert.ok(Math.abs(s.home - (PULSE.base + 0.15)) < 0.005);
  const p = pulseInit();
  pulseStep(p, DT, snap(), [{ k: 'foul', id: 7, side: 1 }]);
  pulseStep(p, DT, snap(), [{ k: 'score', team: 0, pts: 2, kind: 'dunk' }]);
  assert.ok(Math.abs(p.home - (PULSE.base + 0.25)) < 0.01, `poster ${p.home}`);
});
