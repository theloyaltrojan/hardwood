// CAM T2 (Possession Swap timing), T3 (grace on a quick revert), T4 (never flips on ball velocity),
// plus the snapshot `po` fallback, Snap style and the tip swing. CourtSight is an end view: its yaw is
// ±90° (looking down the court toward ±x) and a swap whips 180° round the focus in 0.65 s.
import test from 'node:test';
import assert from 'node:assert/strict';
import { makeCams, baseCtx, sim, proj, DT, RIM_X } from './_cam.mjs';

const sideOf = (id) => (id >= 6 ? 1 : 0); // ids 1–5 home, 6–10 away
const PSI = 90;

function settled() {
  const { camera, cams } = makeCams();
  const ctx = baseCtx();
  sim(cams, 3, () => ctx);
  assert.equal(cams.state.dir, 1);
  assert.ok(Math.abs(cams.state.yawDeg - PSI) < 1e-6);
  return { camera, cams, ctx };
}

test('CAM T2 swap: grace 0.15 s, 180° whip ends 0.80 ± 0.06 s after the rebound, ≤ 450°/s, focus stays in frame, mirrored framing', () => {
  const { camera, cams, ctx } = settled();
  // the defensive rebounder is under the home rim; the away team now attacks −x
  ctx.ball = { x: 11.0, y: 1.2, z: 1.0 };
  cams.onEvent({ k: 'rebound', id: 7, offensive: false }, sideOf);
  ctx.po = 1;
  let firstMove = null, done = null, prev = cams.state.yawDeg, maxRate = 0, minMargin = 1, maxY = 0;
  sim(cams, 1.5, () => ctx, (t) => {
    const y = cams.state.yawDeg;
    if (firstMove === null && Math.abs(y - PSI) > 1e-6) firstMove = t;
    maxRate = Math.max(maxRate, Math.abs(y - prev) / DT); prev = y;
    if (done === null && !cams.state.swinging && Math.abs(y + PSI) < 1e-6) done = t;
    if (cams.state.swinging) {
      const F = cams.state.F, f = proj(camera, F.x, F.y, F.z);
      minMargin = Math.min(minMargin, f.x, f.y, 1 - f.x, 1 - f.y);
      maxY = Math.max(maxY, camera.position.y);
    }
  });
  assert.ok(firstMove !== null && firstMove >= 0.15 - 1e-9, `yaw moved at ${firstMove}s (grace 0.15 s)`);
  assert.ok(done !== null && Math.abs(done - 0.80) <= 0.06, `swing finished at ${done}s`);
  assert.ok(maxRate <= 450, `max yaw rate ${maxRate.toFixed(1)}°/s`);
  assert.ok(minMargin > 0.1, `the play focus left the frame during the whip (margin ${minMargin.toFixed(3)})`);
  assert.ok(maxY < 6.5, `whip rose to ${maxY.toFixed(2)} m`);
  assert.equal(cams.state.dir, -1);
  assert.ok(cams.state.yawDeg < 0, 'yaw sign flipped');
  // after the flip: offense at the mirrored top of the key frames like T1, mirrored in x
  ctx.ball = { x: -4.9, y: 1.2, z: 0 };
  sim(cams, 5, () => ctx);
  const rim = proj(camera, -RIM_X, 3.05, 0), feet = proj(camera, -4.9, 0, 0);
  assert.ok(rim.x >= 0.44 && rim.x <= 0.56 && rim.y >= 0.22 && rim.y <= 0.29, `rim (${rim.x.toFixed(3)}, ${rim.y.toFixed(3)})`);
  assert.ok(feet.x >= 0.45 && feet.x <= 0.55 && feet.y >= 0.80 && feet.y <= 0.92, `feet (${feet.x.toFixed(3)}, ${feet.y.toFixed(3)})`);
  console.log(`T2 first yaw change ${firstMove.toFixed(3)} s · settled ${done.toFixed(3)} s · peak ${maxRate.toFixed(0)}°/s · focus margin ${minMargin.toFixed(2)} · peak height ${maxY.toFixed(2)} m`);
});

test('CAM T2b swap is driven by possession + attack basket the same way on offense and defense', () => {
  for (const mySide of [0, 1]) {
    const { camera, cams } = makeCams();
    const ctx = baseCtx({ mySide, me: { x: 5.5, y: 0, z: 1 } });
    sim(cams, 3, () => ctx);
    assert.equal(cams.state.dir, 1, `mySide ${mySide}: looks at the basket being attacked (+x)`);
    const rim = proj(camera, RIM_X, 3.05, 0);
    assert.ok(rim.x >= 0.44 && rim.x <= 0.56 && rim.y >= 0.22 && rim.y <= 0.29, `mySide ${mySide}: rim (${rim.x.toFixed(3)}, ${rim.y.toFixed(3)})`);
  }
});

test('CAM T3 grace: possession change reverted after 0.10 s → no swing (events and po)', () => {
  // event path: away rebound, then a home steal 0.10 s later
  {
    const { cams, ctx } = settled();
    cams.onEvent({ k: 'rebound', id: 8, offensive: false }, sideOf);
    ctx.po = 1;
    let maxDev = 0;
    sim(cams, 0.10, () => ctx, () => { maxDev = Math.max(maxDev, Math.abs(cams.state.yawDeg - PSI)); });
    cams.onEvent({ k: 'steal', id: 2 }, sideOf);
    ctx.po = 0;
    sim(cams, 2.0, () => ctx, () => { maxDev = Math.max(maxDev, Math.abs(cams.state.yawDeg - PSI)); });
    assert.ok(maxDev <= 0.5, `yaw moved ${maxDev.toFixed(3)}°`);
    assert.equal(cams.state.dir, 1);
  }
  // snapshot path only (no events wired): po flickers for 0.10 s
  {
    const { cams, ctx } = settled();
    let maxDev = 0;
    ctx.po = 1;
    sim(cams, 0.10, () => ctx, () => { maxDev = Math.max(maxDev, Math.abs(cams.state.yawDeg - PSI)); });
    ctx.po = 0;
    sim(cams, 2.0, () => ctx, () => { maxDev = Math.max(maxDev, Math.abs(cams.state.yawDeg - PSI)); });
    assert.ok(maxDev <= 0.5, `yaw moved ${maxDev.toFixed(3)}° on a po flicker`);
  }
});

test('CAM T4 no velocity flip: ball flying −x at 10 m/s keeps the yaw', () => {
  const { cams, ctx } = settled();
  let x = 6;
  sim(cams, 1.5, () => { x -= 10 * DT; ctx.ball = { x, y: 1.2, z: 0 }; return ctx; }, () => {
    assert.ok(cams.state.yawDeg > 0, 'yaw sign flipped on ball velocity');
  });
  assert.equal(cams.state.dir, 1);
});

test('Possession Swap fallback: po disagreeing for > 0.30 s swaps without any event', () => {
  const { cams, ctx } = settled();
  ctx.po = 1;
  let start = null;
  sim(cams, 1.5, () => ctx, (t) => { if (start === null && cams.state.swinging) start = t; });
  assert.ok(start !== null && start > 0.30 && start < 0.52, `fallback swing began at ${start}`);
  assert.equal(cams.state.dir, -1);
});

test('Score holds the make 0.90 s before swinging; guard queues a change during the 0.8 s settle', () => {
  const { cams, ctx } = settled();
  cams.onEvent({ k: 'score', team: 0, pts: 2, kind: 'jumper' }, sideOf);
  ctx.po = 1; // server may flip po at once; the scheduled event wins
  let start = null;
  sim(cams, 2.0, () => ctx, (t) => { if (start === null && cams.state.swinging) start = t; });
  assert.ok(start !== null && Math.abs(start - (0.90 + 0.15)) < 0.03, `swing began at ${start} (0.90 hold + 0.15 grace)`);
  // guard: a change right after a settle is queued, then runs with no grace
  const { cams: c2, ctx: x2 } = settled();
  c2.onEvent({ k: 'steal', id: 9 }, sideOf); x2.po = 1;
  let end = null;
  sim(c2, 1.0, () => x2, (t) => { if (end === null && c2.state.swapPhase === 'settled' && c2.state.dir === -1) end = t; });
  c2.onEvent({ k: 'steal', id: 3 }, sideOf); x2.po = 0;
  let s2 = null;
  sim(c2, 2.0, () => x2, (t) => { if (s2 === null && c2.state.swinging) s2 = t; });
  assert.ok(s2 !== null && s2 >= 0.8 - (1.0 - end) - 0.02, `queued swing started too early (${s2})`);
});

test('Tip: centred view in pregame, first possession swings from 0 to the end view in 0.80 s', () => {
  const { cams } = makeCams();
  const ctx = baseCtx({ ph: 'pregame', po: -1, ball: { x: 0, y: 1.5, z: 0 } });
  sim(cams, 1, () => ctx);
  assert.equal(cams.state.dir, 0); assert.equal(cams.state.yawDeg, 0);
  assert.ok(Math.hypot(cams.state.F.x, cams.state.F.z) < 1e-6);
  cams.onEvent({ k: 'tip' }, sideOf);
  ctx.ph = 'play'; ctx.po = 1;
  let done = null;
  sim(cams, 1.5, () => ctx, (t) => { if (done === null && Math.abs(cams.state.yawDeg + PSI) < 1e-6) done = t; });
  assert.ok(done !== null && Math.abs(done - 0.80) < 0.03, `tip swing finished at ${done}`);
});

test('Swap Style Snap: dip(120) then a cut, no swing frames; Swap Off freezes the yaw on the user team', () => {
  const dips = [];
  const { cams, ctx } = (() => { const r = makeCams(16 / 9, { dip: (ms) => dips.push(ms) }); const c = baseCtx(); sim(r.cams, 3, () => c); return { ...r, ctx: c }; })();
  cams.setSettings({ per: { courtsight: { swapStyle: 'snap' } } });
  cams.onEvent({ k: 'steal', id: 6 }, sideOf); ctx.po = 1;
  const yaws = [];
  sim(cams, 1.0, () => ctx, () => yaws.push(cams.state.yawDeg));
  assert.deepEqual(dips, [120]);
  assert.ok(yaws.every((y) => Math.abs(y) === PSI), 'snap must not show intermediate yaw');
  assert.equal(yaws[yaws.length - 1], -PSI);

  const { cams: c2, ctx: x2 } = settled();
  c2.setSettings({ per: { courtsight: { swap: false } } });
  c2.onEvent({ k: 'steal', id: 6 }, sideOf); x2.po = 1;
  sim(c2, 2.0, () => x2);
  assert.equal(c2.state.yawDeg, PSI, 'Swap Off: yaw stays on the user team attack direction');
});
