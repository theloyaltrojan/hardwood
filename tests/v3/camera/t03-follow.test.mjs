// CAM T5 (skip pass: speed cap, jerk-free, receiver anticipation) and T6 (fast-break look-ahead).
import test from 'node:test';
import assert from 'node:assert/strict';
import { makeCams, baseCtx, sim, DT } from './_cam.mjs';

const sideOf = (id) => (id >= 6 ? 1 : 0); // ids 1–5 home, 6–10 away

function settledAt(ball, over = {}) {
  const { camera, cams } = makeCams();
  const ctx = baseCtx({ ball: { ...ball }, ...over });
  sim(cams, 3, () => ctx);
  return { camera, cams, ctx };
}

// Run one skip pass and record focus speed, camera acceleration and the post-catch error.
function skipPass(from, to, flight = 0.6) {
  const passer = { id: 2, side: 0, x: from.x, y: 0, z: from.z };
  const recv = { id: 4, side: 0, x: to.x, y: 0, z: to.z };
  const { camera, cams, ctx } = settledAt({ x: from.x, y: 1.2, z: from.z }, { bodies: [passer, recv] });
  // the framing target for the receiver holding the ball (steady state, no pass in flight)
  const ref = settledAt({ x: to.x, y: 1.2, z: to.z }, { bodies: [passer, recv] }).cams.state.F;

  cams.onEvent({ k: 'pass', from: 2, to: 4, lob: false }, sideOf);
  let prevF = { ...cams.state.F }, prevPos = camera.position.clone(), prevVel = null;
  let maxSpeed = 0, maxAcc = 0;
  const step = (t) => {
    const F = cams.state.F;
    maxSpeed = Math.max(maxSpeed, Math.hypot(F.x - prevF.x, F.z - prevF.z) / DT);
    prevF = { ...F };
    const vel = camera.position.clone().sub(prevPos).divideScalar(DT);
    if (prevVel) maxAcc = Math.max(maxAcc, vel.clone().sub(prevVel).length() / DT);
    prevVel = vel; prevPos = camera.position.clone();
  };
  sim(cams, flight, (t) => {
    const u = Math.min(1, t / flight);
    ctx.ball = { x: from.x + (to.x - from.x) * u, y: 1.2, z: from.z + (to.z - from.z) * u };
    return ctx;
  }, step);
  cams.onEvent({ k: 'catch', id: 4 }, sideOf);
  ctx.ball = { x: to.x, y: 1.2, z: to.z };
  sim(cams, 0.6, () => ctx, step);
  const F = cams.state.F;
  const err = Math.hypot(F.x - ref.x, F.z - ref.z);
  return { maxSpeed, maxAcc, err, ref, F };
}

test('CAM T5 skip pass 9 m across: focus ≤ 12 m/s, camera ≤ 30 m/s², on the receiver 0.6 s after the catch', () => {
  const cases = [
    ['wing → wing (z −4.5 → +4.5)', { x: 6.5, z: -4.5 }, { x: 6.5, z: 4.5 }],
    ['top → corner (x −1.5 → 7.5)', { x: -1.5, z: 0 }, { x: 7.5, z: 0 }],
    ['cross-court diagonal', { x: 1.0, z: 5.0 }, { x: 7.5, z: -1.2 }],
  ];
  for (const [what, from, to] of cases) {
    const r = skipPass(from, to);
    assert.ok(r.maxSpeed <= 12 + 1e-6, `${what}: focus speed ${r.maxSpeed.toFixed(2)} m/s > 12`);
    assert.ok(r.maxAcc <= 30 + 1e-3, `${what}: camera acceleration ${r.maxAcc.toFixed(2)} m/s² > 30`);
    assert.ok(r.err <= 1.2, `${what}: focus ${r.err.toFixed(3)} m from the receiver framing 0.6 s after the catch`);
    console.log(`T5 ${what}: peak focus ${r.maxSpeed.toFixed(2)} m/s · peak cam accel ${r.maxAcc.toFixed(1)} m/s² · post-catch error ${r.err.toFixed(3)} m`);
  }
});

test('CAM T5b anticipation: during the pass the focus heads for the receiver, not the ball', () => {
  const passer = { id: 2, side: 0, x: 2, y: 0, z: 0 };
  const recv = { id: 5, side: 0, x: 8.5, y: 0, z: 0 };
  const { cams, ctx } = settledAt({ x: 2, y: 1.2, z: 0 }, { bodies: [passer, recv] });
  const F0 = cams.state.F.x;
  cams.onEvent({ k: 'pass', from: 2, to: 5 }, sideOf);
  // ball barely moves for 0.25 s (wind-up): the focus already moves toward the receiver
  sim(cams, 0.25, () => ctx);
  assert.ok(cams.state.F.x > F0 + 0.3, `focus did not lead toward the receiver (${F0.toFixed(2)} → ${cams.state.F.x.toFixed(2)})`);
});

test('CAM T6 fast-break look-ahead: 0.5 s after a steal, ball at −8 going +x at 7 m/s → F.x − ball.x ∈ [1.4, 2.6] after 1.0 s', () => {
  // away team (−x attack) has the ball at its end; home steals at t0
  const { cams, ctx } = settledAt({ x: -8, y: 1.2, z: 0 }, { po: 1, mySide: 0 });
  assert.equal(cams.state.dir, -1);
  const v = 7, x0 = -8 - v * 0.5; // the ball passes x = −8 at t0 + 0.5 s
  let x = x0;
  ctx.ball = { x, y: 1.2, z: 0 };
  cams.onEvent({ k: 'steal', id: 3, from: 8 }, sideOf);
  ctx.po = 0;
  const lead = [];
  sim(cams, 1.5, (t) => { x = x0 + v * t; ctx.ball = { x, y: 1.2, z: 0 }; return ctx; }, (t) => lead.push([t, cams.state.F.x - x]));
  const at = (T) => lead.reduce((b, r) => (Math.abs(r[0] - T) < Math.abs(b[0] - T) ? r : b))[1];
  const d1 = at(1.0), d15 = at(1.5);
  assert.equal(cams.state.dir, 1);
  assert.ok(cams.state.transition, 'transition flag on during the break');
  // spec timing (camera.md §15 T6): the lead is in band 1.0 s after the steal, and stays there
  assert.ok(d1 >= 1.4 && d1 <= 2.6, `F.x − ball.x = ${d1.toFixed(3)} at t0 + 1.0 s`);
  assert.ok(d15 >= 1.4 && d15 <= 2.6, `F.x − ball.x = ${d15.toFixed(3)} at t0 + 1.5 s`);
  const settled = lead.filter((r) => r[0] >= 1.0).map((r) => r[1]);
  assert.ok(Math.max(...settled) <= 2.6, `lead overshoots to ${Math.max(...settled).toFixed(3)} m after t0 + 1.0 s`);
  console.log(`T6 lead at t0+1.0 s ${d1.toFixed(2)} m · at t0+1.5 s ${d15.toFixed(2)} m (ball x ${x.toFixed(2)})`);
});

test('Half-court (no transition): no look-ahead; the end-view focus is the ball itself', () => {
  const { cams, ctx } = settledAt({ x: 4.9, y: 1.2, z: 0 });
  sim(cams, 5, () => ctx);
  assert.equal(cams.state.transition, false);
  assert.ok(Math.abs(cams.state.F.x - 4.9) < 0.02, `F.x ${cams.state.F.x}`);
});

test('Bring-up: the camera trails the ball handler along the court and stops ~13.6 m short of the rim', () => {
  // walk the ball from our backcourt to the paint at 4 m/s; the camera x is monotone and never passes rim − 13.0
  const { camera, cams, ctx } = settledAt({ x: -8, y: 1.2, z: 0 });
  sim(cams, 2, () => ctx); // past the 4 s transition window (its look-ahead is tested in T6)
  let prev = camera.position.x, minBehind = 1e9;
  sim(cams, 4.5, (t) => { ctx.ball = { x: -8 + 4 * t, y: 1.2, z: 0 }; return ctx; }, () => {
    assert.ok(camera.position.x >= prev - 1e-6, 'camera backed up while the ball advanced');
    prev = camera.position.x;
    minBehind = Math.min(minBehind, ctx.ball.x - camera.position.x);
  });
  sim(cams, 2, () => ctx);
  assert.ok(12.425 - camera.position.x >= 13.0, `camera too close to the rim (${(12.425 - camera.position.x).toFixed(2)} m)`);
  assert.ok(minBehind > 4, `camera within ${minBehind.toFixed(2)} m of the ball handler`);
});
