// GP T1–T4 (with CA-2): Truestep locomotion — launch, top speeds, plant cut, turn radius.
// Each scenario runs twice: on a bare shared-sim body (shared/movement.js) and on a human-controlled
// body inside the authoritative server (game.js), which must use the same sim.
import test from 'node:test';
import assert from 'node:assert/strict';
import { PAD, attackX } from '../../../shared/constants.js';
import { body, run, liveRoom, humanOn, park, tick, standAt, fitRadius, DT, wrap } from './_sim.mjs';

// Scenario drivers: `drive(ratings, inputFn, frames, onFrame)` runs one scenario and calls
// onFrame(p, i) with the body state after frame i. Two implementations: shared sim and server.
function sharedDriver(start) {
  return (ratings, inputFn, frames, onFrame) => {
    const p = body({ ...start, r: ratings });
    run(p, (q, i) => { const f = inputFn(q, i); return { mx: f.mx, mz: f.mz, sprint: !!f.sprint }; }, frames, {}, onFrame);
    return p;
  };
}
function serverDriver(start, seed) {
  return (ratings, inputFn, frames, onFrame) => {
    const { g } = liveRoom(seed);
    const h = g.handler();
    const p = g.players.find((q) => q.side === h.side && q !== h);
    const { seat } = humanOn(g, p);
    park(g, [p]);
    h.x = Math.sign(attackX(h.side)) * 3; h.z = 6.6;
    standAt(p, start.x, start.z, ratings, 1.95);
    for (let i = 0; i < frames; i++) {
      const f = inputFn(p, i);
      tick(g, seat, { mx: f.mx, mz: f.mz, b: f.sprint ? PAD.sprint : 0 });
      if (onFrame && onFrame(p, i) === false) break;
    }
    return p;
  };
}
const DRIVERS = [
  ['shared', (start) => sharedDriver(start)],
  ['server', (start, seed) => serverDriver(start, seed)],
];

for (const [name, mk] of DRIVERS) {
  test(`T1 launch (${name}): 0.76 m in [0.40, 0.55] s; court width 15.24 m in [3.05, 3.35] s (speed 99), [3.20, 3.55] s (speed 60)`, () => {
    for (const [speed, lo, hi] of [[99, 3.05, 3.35], [60, 3.20, 3.55]]) {
      let t076 = null, tw = null;
      const drive = mk({ x: -12, z: -3 }, 11 + speed);
      let x0 = null;
      drive({ speed }, () => ({ mx: 1, mz: 0, sprint: true }), 300, (p, i) => {
        if (x0 === null) x0 = -12;
        const d = p.x - x0, t = (i + 1) * DT;
        if (t076 === null && d >= 0.76) t076 = t;
        if (tw === null && d >= 15.24) { tw = t; return false; }
        return true;
      });
      assert.ok(t076 >= 0.40 && t076 <= 0.55, `speed ${speed}: 0.76 m at ${t076?.toFixed(3)} s`);
      assert.ok(tw >= lo && tw <= hi, `speed ${speed}: 15.24 m at ${tw?.toFixed(3)} s (want [${lo}, ${hi}])`);
    }
  });

  test(`T2 top speeds (${name}): sprint 5.27/5.6 ± 0.1, jog 4.57/5.0 ± 0.1 at speed 60/99, gas ≥ 0.6`, () => {
    for (const [speed, sprintTop, jogTop] of [[60, 5.27, 4.57], [99, 5.6, 5.0]]) {
      for (const [sprint, want] of [[true, sprintTop], [false, jogTop]]) {
        let top = 0, gasMin = 1;
        mk({ x: -13, z: -3 }, 21 + speed)({ speed }, () => ({ mx: 1, mz: 0, sprint }), 200, (p) => {
          top = Math.max(top, Math.hypot(p.vx, p.vz)); gasMin = Math.min(gasMin, p.gas ?? 1);
        });
        assert.ok(gasMin >= 0.6, `gas fell to ${gasMin}`);
        assert.ok(Math.abs(top - want) <= 0.1, `speed ${speed} ${sprint ? 'sprint' : 'jog'} top ${top.toFixed(3)} (want ${want} ± 0.1)`);
      }
    }
  });

  test(`T3 plant cut (${name}): full sprint, stick reversed → plant; velocity never backwards before 0.20 s; ≥ 3 m/s the other way within 0.6 s`, () => {
    for (const speed of [60, 99]) {
      let planted = false, firstBack = null, three = null;
      mk({ x: -13, z: -3 }, 31 + speed)({ speed }, (p, i) => (i < 150 ? { mx: 1, mz: 0, sprint: true } : { mx: -1, mz: 0, sprint: true }), 150 + 60, (p, i) => {
        if (i < 150) return true;
        const t = (i - 149) * DT;
        if (p.mode === 'plant') planted = true;
        if (firstBack === null && p.vx < -1e-9) firstBack = t;
        if (three === null && p.vx <= -3) three = t;
        return true;
      });
      assert.ok(planted, `speed ${speed}: no plant`);
      assert.ok(firstBack !== null && firstBack >= 0.20, `speed ${speed}: velocity reversed at ${firstBack} s`);
      assert.ok(three !== null && three <= 0.6, `speed ${speed}: 3 m/s the other way at ${three} s`);
    }
  });

  test(`T4 turn radius (${name}): full sprint, stick 90° to the velocity → path radius in [2.1, 2.7] m (99), [1.9, 2.5] m (60)`, () => {
    for (const [speed, lo, hi] of [[99, 2.1, 2.7], [60, 1.9, 2.5]]) {
      const pts = [];
      let h0 = null;
      mk({ x: -13, z: -5 }, 41 + speed)({ speed }, (p, i) => (i < 110 ? { mx: 1, mz: 0, sprint: true } : { mx: 0, mz: 1, sprint: true }), 110 + 90, (p, i) => {
        if (i < 109) return true;
        if (h0 === null) { h0 = Math.atan2(p.vx, p.vz); pts.push([p.x, p.z]); return true; }
        pts.push([p.x, p.z]);
        return Math.abs(wrap(Math.atan2(p.vx, p.vz) - h0)) < Math.PI / 2;
      });
      const r = fitRadius(pts);
      assert.ok(pts.length > 10, 'turn sampled');
      assert.ok(r >= lo && r <= hi, `speed ${speed}: radius ${r.toFixed(3)} m (want [${lo}, ${hi}])`);
    }
  });
}
