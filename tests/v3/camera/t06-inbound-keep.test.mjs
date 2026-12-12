// Wave 2 carry-over (package G): the END view keeps the ball in frame through every inbound.
// v2/Wave 1 craned to y ≈ 6 over the paint on a baseline inbound after a make and lost the inbounder
// (ball off-frame on 3.6% of live samples); sideline inbounds dropped the ball off the frame edge.
// The Ball Keeper (cameras.js END) trails further back, widens the lateral follow only for a ball that
// is wide AND close to the lens, and tilts by at most 6.5° when the deepest stop holds it — the view
// stays a 2K-style end view (same height, square to the court, never top-down).
// Inbound spots match server/game.js setupInbound: baseline ±(14 + 0.45), ball 0.3 m in; sideline
// z ±(7.5 + 0.45), ball 0.3 m in.
import test from 'node:test';
import assert from 'node:assert/strict';
import { makeCams, baseCtx, sim, proj, RIM_X } from './_cam.mjs';

const DEG = 180 / Math.PI;
const sideOf = (id) => (id >= 6 ? 1 : 0);
const inFrame = (p, m = 0) => p.x >= m && p.x <= 1 - m && p.y >= m && p.y <= 1 - m && p.z < 1;
function aim(camera) {
  const f = camera.getWorldDirection(camera.position.clone());
  return { yaw: Math.atan2(f.x, -f.z) * DEG, pitch: -Math.asin(f.y) * DEG };
}
const fmt = (p) => `(${p.x.toFixed(3)}, ${p.y.toFixed(3)})`;

// A made basket by `scorer` (0: attacks +x), then the other team's baseline inbound, the inbound pass
// and the bring-up. Returns per-frame samples of the ball's screen position.
function makeThenInbound(scorer, zs, lowDribble = false) {
  const { camera, cams } = makeCams();
  const dS = scorer === 0 ? 1 : -1;           // scorer's attack direction
  const inbSide = 1 - scorer, dI = -dS;       // inbounding team attacks the other way
  const ctx = baseCtx({ po: scorer, mySide: 0, ball: { x: dS * 6, y: 1.2, z: 0.5 } });
  sim(cams, 3, () => ctx);
  const ix = dS * (14 + 0.45), iz = zs * 1.5;                 // inbounder behind the scorer's baseline
  const bx = ix - dS * 0.3;                                   // ball 0.3 m in front of him
  const rx = ix + dI * 4, rz = iz + 1.5 * zs;                 // receiver (setupInbound: 4 m in, 1.5 m over)
  const ball = { x: dS * RIM_X, y: 3.0, z: 0 };
  ctx.ball = ball;
  ctx.bodies = [{ id: inbSide ? 7 : 2, x: ix, y: 0, z: iz, side: inbSide }, { id: inbSide ? 6 : 1, x: rx, y: 0, z: rz, side: inbSide }];
  cams.onEvent({ k: 'score', team: scorer, pts: 2, kind: 'jumper' }, sideOf);
  const samples = [];
  let maxY = 0, maxPitch = 0, settledYawErr = 0, phase = '', feetP = null;
  sim(cams, 9, (t) => {
    if (t < 0.7) { phase = 'net'; ball.x = dS * RIM_X; ball.y = Math.max(0.12, 3.0 - 6 * t); ball.z = 0; }
    else if (t < 1.0) { phase = 'dead'; ball.x = dS * (RIM_X + 0.6); ball.y = 0.3; }
    else if (t < 2.6) { phase = 'inbound'; ctx.po = inbSide; ball.x = bx; ball.y = lowDribble ? 0.12 : 1.2; ball.z = iz; }
    else if (t < 3.1) { // inbound pass, 0.5 s flight
      phase = 'pass';
      if (!ctx.passSent) { ctx.passSent = true; cams.onEvent({ k: 'pass', id: ctx.bodies[0].id, to: ctx.bodies[1].id }, sideOf); }
      const u = (t - 2.6) / 0.5;
      ball.x = bx + (rx - bx) * u; ball.y = 1.2; ball.z = iz + (rz - iz) * u;
    } else { // bring-up at 5 m/s with a dribble
      phase = 'bring-up';
      if (!ctx.caught) { ctx.caught = true; cams.onEvent({ k: 'catch', id: ctx.bodies[1].id }, sideOf); }
      const u = t - 3.1;
      ball.x = rx + dI * 5 * u; ball.z = rz; ball.y = 0.15 + Math.abs(Math.sin(u * 9)) * 0.9;
    }
    ctx.bstate = phase === 'pass' ? 'pass' : phase === 'net' || phase === 'dead' ? 'dead' : 'held';
    return ctx;
  }, (t) => {
    const p = proj(camera, ball.x, ball.y, ball.z);
    samples.push({ t, phase, p, ball: { ...ball } });
    if (phase === 'inbound') feetP = proj(camera, ix, 0, iz);
    const st = cams.state;
    maxY = Math.max(maxY, camera.position.y);
    if (!st.swinging && t > 1.0) {
      const a = aim(camera);
      maxPitch = Math.max(maxPitch, a.pitch);
      if (st.dir !== 0) settledYawErr = Math.max(settledYawErr, Math.abs(Math.abs(a.yaw) - 90));
    }
  });
  return { camera, cams, samples, maxY, maxPitch, settledYawErr, ix, iz, feetP };
}

test('Inbound after a make: ball in frame on every frame (both ends, both sides of the rim, high and low ball), no crane, no yaw toward the ball', () => {
  for (const scorer of [0, 1]) for (const zs of [-1, 1]) for (const low of [false, true]) {
    const r = makeThenInbound(scorer, zs, low);
    const off = r.samples.filter((s) => !inFrame(s.p));
    const tag = `scorer ${scorer} z ${zs > 0 ? '+' : '−'} ${low ? 'low' : 'chest'}`;
    assert.equal(off.length, 0, `${tag}: ball off frame on ${off.length}/${r.samples.length} frames, first at t ${off[0] && off[0].t.toFixed(2)} s (${off[0] && off[0].phase}) ${off[0] && fmt(off[0].p)}`);
    // the inbound itself sits comfortably inside the frame, the inbounder's feet too
    const inb = r.samples.filter((s) => s.phase === 'inbound' && s.t > 2.2);
    for (const s of inb) assert.ok(inFrame(s.p, 0.04), `${tag}: inbound ball near the edge ${fmt(s.p)}`);
    const feet = r.feetP;
    assert.ok(inFrame(feet, 0), `${tag}: inbounder feet ${fmt(feet)}`);
    // end view character: height of the measured rig (+ the whip's 1 m rise), pitch inside the
    // player's own Elevation range (≤ 20.9°), square to the court once settled
    assert.ok(r.maxY <= 5.05, `${tag}: camera rose to ${r.maxY.toFixed(2)} m (no crane)`);
    assert.ok(r.maxPitch <= 14.4 + 6.5 + 0.05, `${tag}: pitch ${r.maxPitch.toFixed(2)}° (≤ 20.9°)`);
    assert.ok(r.settledYawErr <= 0.5, `${tag}: yawed ${r.settledYawErr.toFixed(2)}° toward the ball`);
    console.log(`make→inbound ${tag}: off 0/${r.samples.length} · inbound ball ${fmt(inb[inb.length - 1].p)} · inbounder feet ${fmt(feet)} · peak y ${r.maxY.toFixed(2)} m · peak pitch ${r.maxPitch.toFixed(1)}°`);
  }
});

test('Baseline inbound, settled: camera ≤ 5 m behind the baseline at the measured height, inbounder and ball in frame', () => {
  for (const [po, d] of [[0, 1], [1, -1]]) for (const zs of [-1, 1]) {
    const { camera, cams } = makeCams();
    const ix = -d * 14.45, iz = zs * 1.5;
    const ctx = baseCtx({ po, ball: { x: ix + d * 0.3, y: 1.2, z: iz } });
    sim(cams, 4, () => ctx);
    const c = camera.position, a = aim(camera);
    assert.ok(c.x * -d >= 14 && c.x * -d <= 19.01, `camera along ${(c.x * -d).toFixed(2)} m behind centre`);
    assert.ok(Math.abs(c.y - 4.0) < 0.05, `camera y ${c.y.toFixed(2)} (measured 4.0, no crane)`);
    assert.ok(a.pitch <= 20.95, `pitch ${a.pitch.toFixed(2)}°`);
    assert.ok(Math.abs(Math.abs(a.yaw) - 90) <= 0.5, `yaw ${a.yaw.toFixed(2)}°`);
    const ball = proj(camera, ctx.ball.x, ctx.ball.y, ctx.ball.z), low = proj(camera, ctx.ball.x, 0.12, ctx.ball.z);
    const feet = proj(camera, ix, 0, iz), head = proj(camera, ix, 2.0, iz);
    assert.ok(inFrame(ball, 0.05) && inFrame(low, 0.03), `ball ${fmt(ball)} / low ${fmt(low)}`);
    assert.ok(inFrame(feet, 0) && inFrame(head, 0.02), `inbounder feet ${fmt(feet)} head ${fmt(head)}`);
    // the attacked rim still reads at the top of the frame
    const rim = proj(camera, d * RIM_X, 3.05, 0);
    assert.ok(inFrame(rim, 0.05), `attacked rim ${fmt(rim)}`);
    console.log(`baseline inbound dir ${d} z ${zs}: cam (${c.x.toFixed(2)}, ${c.y.toFixed(2)}, ${c.z.toFixed(2)}) pitch ${a.pitch.toFixed(1)}° · ball ${fmt(ball)} · feet ${fmt(feet)} · rim ${fmt(rim)}`);
  }
});

test('Sideline inbounds along the whole court: ball and inbounder in frame, camera square to the court at its height', () => {
  for (const asp of [16 / 9, 4 / 3]) for (const [po, d] of [[0, 1], [1, -1]]) for (const xa of [-12.5, -10, -9, -6, -3, 0, 3.825, 6, 9, 12]) for (const zs of [-1, 1]) {
    const { camera, cams } = makeCams(asp);
    const ix = d * xa, iz = zs * 7.95;
    const ctx = baseCtx({ po, ball: { x: ix, y: 1.2, z: iz - zs * 0.3 } });
    sim(cams, 4, () => ctx);
    const c = camera.position, a = aim(camera);
    const ball = proj(camera, ctx.ball.x, ctx.ball.y, ctx.ball.z), low = proj(camera, ctx.ball.x, 0.12, ctx.ball.z);
    const feet = proj(camera, ix, 0, iz);
    const tag = `${asp > 1.5 ? '16:9' : '4:3'} dir ${d} along ${xa} z ${zs > 0 ? '+' : '−'}`;
    assert.ok(inFrame(ball, 0.04) && inFrame(low, 0.02), `${tag}: ball ${fmt(ball)} low ${fmt(low)}`);
    assert.ok(inFrame(feet, 0), `${tag}: inbounder feet ${fmt(feet)}`);
    assert.ok(Math.abs(c.y - 4.0) < 0.05, `${tag}: camera y ${c.y.toFixed(2)}`);
    assert.ok(Math.abs(Math.abs(a.yaw) - 90) <= 0.5, `${tag}: yaw ${a.yaw.toFixed(2)}°`);
    assert.ok(Math.abs(c.z) <= 3.81, `${tag}: camera slid ${c.z.toFixed(2)} m`);
  }
  // live case (browser CB-BALL, 4:3): the inbounder stepped back to z 8.5 with the ball at 8.2, deep in our corner
  for (const asp of [16 / 9, 4 / 3]) for (const [po, d] of [[0, 1], [1, -1]]) for (const zs of [-1, 1]) {
    const { camera, cams } = makeCams(asp);
    const ctx = baseCtx({ po, ball: { x: -13.27 * d, y: 0.94, z: 8.2 * zs } });
    sim(cams, 4, () => ctx);
    const ball = proj(camera, ctx.ball.x, ctx.ball.y, ctx.ball.z), feet = proj(camera, -13.3 * d, 0, 8.5 * zs);
    const tag = `${asp > 1.5 ? '16:9' : '4:3'} dir ${d} stepped-back corner inbound z ${zs > 0 ? '+' : '−'}`;
    assert.ok(inFrame(ball, 0.02), `${tag}: ball ${fmt(ball)}`);
    assert.ok(inFrame(feet, 0), `${tag}: feet ${fmt(feet)}`);
    assert.ok(Math.abs(camera.position.z) <= 5.01 && Math.abs(camera.position.y - 4) < 0.05, `${tag}: camera ${camera.position.z.toFixed(2)}`);
    assert.ok(Math.abs(Math.abs(aim(camera).yaw) - 90) <= 0.5, `${tag}: yaw`);
  }
});

test('Ball Keeper leaves the measured framing alone: T1 (top of the key) and the frontcourt Corner Rule are unchanged', () => {
  const { camera, cams } = makeCams();
  sim(cams, 3, () => baseCtx());
  assert.ok(Math.abs(camera.position.x - (12.425 - 13.6 - 0.0)) < 0.8, `T1 camera x ${camera.position.x.toFixed(2)}`);
  assert.ok(Math.abs(aim(camera).pitch - 14.4) < 0.05, 'T1 pitch untouched');
  for (const zs of [-1, 1]) {
    const k = makeCams();
    sim(k.cams, 4, () => baseCtx({ ball: { x: 12.3, y: 1.2, z: 7 * zs } }));
    assert.ok(Math.abs(k.camera.position.z) <= 0.85, `corner camera z ${k.camera.position.z.toFixed(2)}`);
    assert.ok(Math.abs(aim(k.camera).pitch - 14.4) < 0.05, 'corner pitch untouched');
  }
});
