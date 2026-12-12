// CAM T7 (input basis latch), T9 (Distance / Elevation settings + defense profile), T10 (FT Line Cam),
// plus the override stack (push/pop blends) and the R13 outputs (nearCullZ, sightYaw, fascia assert).
import test from 'node:test';
import assert from 'node:assert/strict';
import { CAM, THREE, makeCams, baseCtx, sim, proj, DT, RIM_X } from './_cam.mjs';

const sideOf = (id) => (id >= 6 ? 1 : 0);
const yawOfVec = (v) => Math.atan2(v.x, -v.z) * 180 / Math.PI;
const angDiff = (a, b) => { let d = a - b; while (d > 180) d -= 360; while (d < -180) d += 360; return d; };

function settled(over = {}, opts = {}) {
  const { camera, cams } = makeCams(16 / 9, opts);
  const ctx = baseCtx(over);
  sim(cams, 3, () => ctx);
  return { camera, cams, ctx };
}
// one 60 Hz frame the way main.js runs it: input step (basis) first, then the camera update
function frame(cams, ctx, held) {
  const b = cams.inputBasis(held).clone();
  cams.update(DT, ctx);
  return b;
}

test('CAM T7 basis latch: held through a swing → unchanged; released → live within 1 frame', () => {
  const { cams, ctx } = settled();
  const b0 = cams.inputBasis(false).clone();
  // end view: stick up = toward the attacked basket (+x)
  assert.ok(Math.abs(yawOfVec(b0) - 90) < 0.01, `live basis yaw ${yawOfVec(b0)}`);
  cams.onEvent({ k: 'rebound', id: 7, offensive: false }, sideOf);
  ctx.po = 1;
  let minDot = 1, sawSwing = false;
  for (let i = 0; i < 90; i++) {
    const b = frame(cams, ctx, true);
    if (cams.state.swinging) sawSwing = true;
    if (cams.state.swinging || cams.state.swapPhase === 'pending') minDot = Math.min(minDot, b.dot(b0));
  }
  assert.ok(sawSwing, 'the swing ran');
  assert.ok(minDot > 0.999, `basis moved during the swing (dot ${minDot.toFixed(5)})`);
  // release: the next input frame reads the live forward
  const live = cams.liveFwd.clone();
  const rel = cams.inputBasis(false);
  assert.ok(rel.dot(live) > 0.99999, 'released basis equals live forward');
  assert.ok(Math.abs(yawOfVec(rel) + 90) < 0.01, `live yaw after the flip ${yawOfVec(rel)}`);
});

test('CAM T7b held stick after the swing re-aligns at ≤ 180°/s and converges', () => {
  const { cams, ctx } = settled();
  cams.inputBasis(false);
  cams.onEvent({ k: 'steal', id: 9 }, sideOf);
  ctx.po = 1;
  let prev = yawOfVec(frame(cams, ctx, true)), maxRate = 0, done = null;
  for (let i = 0; i < 180; i++) {
    const y = yawOfVec(frame(cams, ctx, true));
    maxRate = Math.max(maxRate, Math.abs(angDiff(y, prev)) / DT);
    prev = y;
    if (done === null && !cams.state.swinging && Math.abs(angDiff(y, -90)) < 0.01) done = (i + 2) * DT;
  }
  assert.ok(maxRate <= 180 + 0.5, `re-alignment ${maxRate.toFixed(1)}°/s > 180`);
  assert.ok(done !== null, 'held basis converged to the live forward');
  // a 180° gap at ≤ 180°/s needs ≥ 1.0 s after the 0.80 s whip
  assert.ok(done >= 0.80 + 180 / 180 - 0.05, `converged too fast (${done.toFixed(3)} s)`);
  console.log(`T7 held re-align peak ${maxRate.toFixed(0)}°/s · converged at ${done.toFixed(2)} s`);
});

test('CAM T7c Snap style: basis holds for 0.25 s after the cut', () => {
  const { cams, ctx } = settled({}, { dip: () => {} });
  cams.setSettings({ per: { courtsight: { swapStyle: 'snap' } } });
  const b0 = cams.inputBasis(false).clone();
  cams.onEvent({ k: 'steal', id: 6 }, sideOf); ctx.po = 1;
  let cutAt = null, lastHeld = null;
  for (let i = 0; i < 60; i++) {
    const b = frame(cams, ctx, true);
    const t = (i + 1) * DT;
    if (cutAt === null && cams.state.yawDeg === -90) cutAt = t;
    if (cutAt !== null && t - cutAt < 0.25 - DT) assert.ok(b.dot(b0) > 0.999, `basis moved ${(t - cutAt).toFixed(3)} s after the snap`);
    lastHeld = b;
  }
  assert.ok(cutAt !== null, 'snap happened');
  assert.ok(lastHeld.dot(b0) < 0.999, 'held basis re-aligns after the snap latch');
});

test('CAM T9 settings: Distance 0/10 → rim stop 17.0/10.2 m, Elevation 0/10 → height 3/6 m, pitch 10.4°/20.4°; def profile when defending', () => {
  const { camera, cams, ctx } = settled();
  const check = (patch, D, th, h, what) => {
    cams.setSettings({ per: { courtsight: { off: patch } } });
    sim(cams, 1.5, () => ctx);
    assert.ok(Math.abs(cams.state.D - D) <= 0.01, `${what}: D ${cams.state.D}`);
    assert.ok(Math.abs(cams.state.theta - th) <= 0.01, `${what}: θ ${cams.state.theta}`);
    assert.ok(Math.abs(cams.state.h - h) <= 0.01 && Math.abs(camera.position.y - h) <= 0.01, `${what}: h ${cams.state.h} / cam y ${camera.position.y}`);
  };
  check({ distance: 0, elevation: 5 }, 17.0, 14.4, 4.0, 'Distance 0');
  check({ distance: 10, elevation: 5 }, 10.2, 14.4, 4.0, 'Distance 10');
  check({ distance: 5, elevation: 0 }, 13.6, 10.4, 3.0, 'Elevation 0');
  check({ distance: 5, elevation: 10 }, 13.6, 20.4, 6.0, 'Elevation 10');
  // defense profile: user on side 1 while side 0 has the ball, user within 8 m of the ball
  cams.setSettings({ per: { courtsight: { off: { distance: 5, elevation: 5 }, def: { distance: 10, elevation: 0 } } } });
  ctx.mySide = 1; ctx.me = { x: 5.5, y: 0, z: 1 };
  sim(cams, 1.0, () => ctx);
  assert.ok(Math.abs(cams.state.D - 10.2) <= 0.01 && Math.abs(cams.state.theta - 10.4) <= 0.01, `def profile not used: D ${cams.state.D} θ ${cams.state.theta}`);
  // profile change blends over 0.55 s (no pop)
  ctx.mySide = 0;
  const Ds = [];
  sim(cams, 0.7, () => ctx, () => Ds.push(cams.state.D));
  assert.ok(Ds[0] < 10.8 && Math.abs(Ds[Ds.length - 1] - 13.6) < 0.01, 'offense profile back after the blend');
  // eased (cubic) 0.55 s blend: the largest step is ΔD·3·dt/0.55, never a one-frame pop
  const maxStep = (13.6 - 10.2) * 3 * DT / 0.55 + 1e-3;
  for (let i = 1; i < Ds.length; i++) assert.ok(Math.abs(Ds[i] - Ds[i - 1]) <= maxStep, `profile change pops (${(Ds[i] - Ds[i - 1]).toFixed(3)} m in one frame)`);
  const blendFrames = Ds.findIndex((d) => Math.abs(d - 13.6) < 1e-3) + 1;
  assert.ok(Math.abs(blendFrames * DT - 0.55) <= 0.035, `profile blend took ${(blendFrames * DT).toFixed(3)} s`);
  // every Distance / Elevation combination stays legal (R13: ≤ 16 m, outside the fascia band)
  const { camera: cam2, cams: c2 } = settled();
  for (let d = 0; d <= 10; d += 2) for (let e = 0; e <= 10; e += 2) {
    c2.setSettings({ per: { courtsight: { off: { distance: d, elevation: e } } } });
    sim(c2, 0.8, () => baseCtx());
    assert.equal(CAM.sightViolation(cam2.position), null, `D${d} E${e} at ${cam2.position.toArray().map((v) => v.toFixed(2))}`);
  }
});

test('CAM T10 FT Line Cam (measured 2K26 FT cam): LINE after a 0.40 s blend, rim top-centre, back to RIG after the last FT', () => {
  const shooter = { id: 3, side: 0, x: 7.8, y: 0, z: 0 };
  const { camera, cams, ctx } = settled({ bodies: [shooter] });
  cams.onEvent({ k: 'ftstart', id: 3, n: 1, of: 2 }, sideOf);
  ctx.ph = 'ft'; ctx.ball = { x: 7.8, y: 1.2, z: 0 }; // v3 path: shooter from ctx.bodies by id
  let blendEnd = null;
  sim(cams, 1.0, () => ctx, (t) => { if (blendEnd === null && cams.state.layer === 'LINE' && !cams.state.blending) blendEnd = t; });
  assert.equal(cams.state.layer, 'LINE');
  assert.ok(blendEnd !== null && Math.abs(blendEnd - 0.40) <= 0.05, `LINE blend finished at ${blendEnd}`);
  // measured: on the long axis, 9.55 m behind the shooter, 4.14 m up, pitch 13.8°, vFOV 39°;
  // rim at (0.50, 0.27) and the shooter's feet at v 0.75 of a 16:9 frame
  assert.ok(Math.abs(camera.position.x - (7.8 - 9.55)) < 0.01 && Math.abs(camera.position.y - 4.14) < 0.01 && Math.abs(camera.position.z) < 0.01, `FT cam at ${camera.position.toArray()}`);
  assert.ok(Math.abs(camera.fov - 39) < 0.01, `FT fov ${camera.fov}`);
  const rim = proj(camera, RIM_X, 3.05, 0), feet = proj(camera, 7.8, 0, 0);
  assert.ok(rim.x >= 0.47 && rim.x <= 0.53 && rim.y >= 0.22 && rim.y <= 0.32, `rim at (${rim.x.toFixed(3)}, ${rim.y.toFixed(3)})`);
  assert.ok(feet.y >= 0.70 && feet.y <= 0.80, `shooter feet v ${feet.y.toFixed(3)}`);
  assert.equal(cams.nearCull, null, 'Sightline Clear off on the LINE layer');
  // first FT made: no possession swap scheduled (the shooter's team still shoots)
  cams.onEvent({ k: 'score', team: 0, pts: 1, by: 3 }, sideOf);
  cams.onEvent({ k: 'ftresult', id: 3, make: true, n: 1, of: 2 }, sideOf);
  sim(cams, 1.5, () => ctx);
  assert.equal(cams.state.layer, 'LINE');
  assert.equal(cams.state.desiredSide, 0, 'first made FT must not flip the camera');
  // last FT made → back to RIG with the 0.50 s blend, then the swap to the other team
  cams.onEvent({ k: 'score', team: 0, pts: 1, by: 3 }, sideOf);
  cams.onEvent({ k: 'ftresult', id: 3, make: true, n: 2, of: 2 }, sideOf);
  ctx.ph = 'play'; ctx.po = 1;
  let rigAt = null, blendDone = null;
  sim(cams, 2.5, () => ctx, (t) => {
    if (rigAt === null && cams.state.layer === 'RIG') rigAt = t;
    if (rigAt !== null && blendDone === null && !cams.state.blending) blendDone = t - rigAt + DT;
  });
  assert.ok(rigAt !== null && rigAt <= DT + 1e-9, `RIG back at ${rigAt}`);
  assert.ok(blendDone !== null && Math.abs(blendDone - 0.50) <= 0.05, `LINE → RIG blend ${blendDone}`);
  assert.equal(cams.state.dir, -1, 'the other team attacks after the last make');
  assert.ok(cams.nearCull && cams.nearCull.d === 14.5, 'Sightline Clear back on the RIG');
});

test('CAM T10b FT Line Cam (v2 ctx.ftShooter, away shooter) and missed last FT exits in 0.25 s', () => {
  const { camera, cams, ctx } = settled({ po: 1, mySide: 1, ball: { x: -4.9, y: 1.2, z: 0 } });
  ctx.ph = 'ft'; ctx.ftShooter = { x: -7.8, z: 0, side: 1 };
  sim(cams, 1.0, () => ctx);
  const rim = proj(camera, -RIM_X, 3.05, 0);
  assert.ok(rim.x >= 0.47 && rim.x <= 0.53 && rim.y >= 0.22 && rim.y <= 0.32, `rim at (${rim.x.toFixed(3)}, ${rim.y.toFixed(3)})`);
  cams.onEvent({ k: 'ftresult', id: 8, make: false, n: 1, of: 1 }, sideOf);
  ctx.ph = 'play'; ctx.ftShooter = null;
  let n = 0;
  sim(cams, 0.6, () => ctx, () => { if (cams.state.blending) n++; });
  assert.ok(Math.abs(n * DT - 0.25) <= 0.035, `miss exit blend ${n * DT}`);
});

test('Override stack: push/pop with cut and blend; REPLAY over LINE; outputs per layer', () => {
  const { camera, cams, ctx } = settled();
  assert.equal(cams.nearCullZ, null);
  assert.deepEqual([cams.nearCull.x, Math.abs(cams.nearCull.z) < 1e-9, cams.nearCull.d], [-1, true, 14.5]);
  assert.ok(Math.abs(cams.sightYaw * 180 / Math.PI - 90) < 0.01, `sightYaw ${cams.sightYaw}`);
  assert.ok(cams.focusDist > 6 && cams.focusDist < 9, `focusDist ${cams.focusDist}`);
  const fixed = { pose(dt, out) { out.pos.set(10, 2, 4); out.look.set(12.4, 3, 0); out.fov = 30; return out; } };
  assert.equal(cams.push('MOMENT', fixed, { type: 'cut' }), true);
  cams.update(DT, ctx);
  assert.equal(cams.state.layer, 'MOMENT');
  assert.deepEqual(camera.position.toArray(), [10, 2, 4]);
  assert.equal(cams.nearCullZ, null);
  assert.equal(cams.nearCull, null);
  assert.ok(Math.abs(cams.focusDist - Math.hypot(2.4, 1, 4)) < 1e-6);
  // a lower layer pushed under a higher one does not take over
  const other = { pose(dt, out) { out.pos.set(0, 5, 10); out.look.set(0, 0, 0); out.fov = 40; return out; } };
  cams.push('LINE', other, { type: 'blend', t: 0.4 });
  cams.update(DT, ctx);
  assert.equal(cams.state.layer, 'MOMENT');
  cams.pop('MOMENT', { type: 'blend', t: 0.3 });
  let frames = 0;
  sim(cams, 0.5, () => ctx, () => { if (cams.state.blending) frames++; });
  assert.equal(cams.state.layer, 'LINE');
  assert.ok(Math.abs(frames * DT - 0.3) < 0.035, `pop blend ${frames * DT}`);
  cams.pop('LINE');
  cams.update(DT, ctx);
  assert.equal(cams.state.layer, 'RIG');
  assert.equal(cams.nearCull.d, 14.5);
  // a provider that throws never kills the frame
  cams.push(4, { pose() { throw new Error('boom'); } });
  cams.update(DT, ctx);
  assert.equal(cams.state.layer, 'REPLAY');
  cams.pop(4);
  // Mirror Side: the end-view whip passes the far side; the sideline rigs flip their cull sign
  cams.setSettings({ per: { courtsight: { mirror: true } } });
  sim(cams, 1, () => ctx);
  cams.onEvent({ k: 'steal', id: 7 }, sideOf); ctx.po = 1;
  let minZ = 0;
  sim(cams, 1.2, () => ctx, () => { if (cams.state.swinging) minZ = Math.min(minZ, camera.position.z); });
  assert.ok(minZ < -2, `mirrored whip stayed on the near side (min z ${minZ.toFixed(2)})`);
  const tv = settled();
  tv.cams.setSettings({ angle: 'tv', per: { tv: { mirror: true } } });
  sim(tv.cams, 1.5, () => tv.ctx);
  assert.equal(tv.cams.nearCullZ, -8.5);
  assert.deepEqual([tv.cams.nearCull.x, tv.cams.nearCull.z, tv.cams.nearCull.d], [0, -1, 8.5]);
  assert.ok(tv.camera.position.z < 0, 'mirrored sideline camera sits on the far side');
});

test('Angles: every angle frames the play, stays legal, and cull matches the table', () => {
  for (const id of CAM.ANGLE_ORDER) {
    const { camera, cams } = makeCams();
    cams.setSettings({ angle: id });
    const ctx = baseCtx();
    sim(cams, 3, () => ctx);
    assert.equal(cams.state.angle, id);
    assert.equal(CAM.sightViolation(camera.position), null, `${id} at ${camera.position.toArray().map((v) => v.toFixed(2))}`);
    const a = CAM.ANGLES[id];
    assert.equal(cams.nearCullZ, a.cull && a.mode === 'side' ? 8.5 : null, `${id} sideline cull`);
    assert.equal(cams.nearCull ? cams.nearCull.d : null, a.cull ? (a.mode === 'end' ? 14.5 : 8.5) : null, `${id} cull plane`);
    const ball = proj(camera, 4.9, 1.2, 0);
    assert.ok(ball.x > 0.05 && ball.x < 0.95 && ball.y > 0.05 && ball.y < 0.95, `${id}: ball off screen (${ball.x.toFixed(2)}, ${ball.y.toFixed(2)})`);
  }
  // cycle() walks the table and blends (no cut)
  const { cams, ctx } = settled();
  const label = cams.cycle();
  assert.equal(label, 'CourtSight Tight');
  cams.update(DT, ctx);
  assert.equal(cams.state.blending, true);
});

test('Lite budget: cams.update mean ≤ 0.15 ms', () => {
  const { cams, ctx } = settled({ bodies: Array.from({ length: 10 }, (_, i) => ({ id: i + 1, side: i < 5 ? 0 : 1, x: i - 5, y: 0, z: 0 })) });
  const N = 6000;
  const t0 = performance.now();
  for (let i = 0; i < N; i++) {
    ctx.ball = { x: 4 * Math.sin(i / 50), y: 1.2, z: 2 * Math.cos(i / 70) };
    if (i % 900 === 0) { cams.onEvent({ k: 'steal', id: i % 1800 ? 7 : 2 }, sideOf); ctx.po = i % 1800 ? 1 : 0; }
    cams.update(DT, ctx);
  }
  const ms = (performance.now() - t0) / N;
  assert.ok(ms <= 0.15, `cams.update ${ms.toFixed(4)} ms`);
  console.log(`cams.update mean ${(ms * 1000).toFixed(1)} µs`);
});
