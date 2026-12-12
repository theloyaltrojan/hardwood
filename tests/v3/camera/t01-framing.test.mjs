// CAM T1 (end-view framing vs the measured 2K26 default cam, docs/research/2k-camera-measured.md),
// T1c (Corner Rule) and T8 (4:3 aspect coverage).
import test from 'node:test';
import assert from 'node:assert/strict';
import { CAM, makeCams, baseCtx, sim, proj, RIM_X } from './_cam.mjs';

const inRange = (v, lo, hi, what) => assert.ok(v >= lo && v <= hi, `${what} = ${v.toFixed(4)} not in [${lo}, ${hi}]`);
const DEG = 180 / Math.PI;
const HALF_L = 14, HALF_W = 7.5;
const inFrame = (p, m = 0) => p.x >= m && p.x <= 1 - m && p.y >= m && p.y <= 1 - m && p.z < 1;
// heading (deg, 0 = −z, 90 = +x) and pitch (deg down) of the three.js camera
function aim(camera) {
  const f = camera.getWorldDirection(camera.position.clone());
  return { yaw: Math.atan2(f.x, -f.z) * DEG, pitch: -Math.asin(f.y) * DEG };
}

test('CAM T1 CourtSight end view at the measured 2K26 framing (16:9, ball at the top of the key)', () => {
  const { camera, cams } = makeCams(16 / 9);
  const ctx = baseCtx();
  sim(cams, 3, () => ctx);
  const st = cams.state, c = camera.position;
  assert.equal(st.layer, 'RIG');
  assert.equal(st.angle, 'courtsight');
  assert.equal(st.mode, 'end');
  // measured: height 3.97 m (MAD 0.67), pitch 14.4° (MAD 0.7), vFOV 42.3° (MAD 2.7), yaw ≈ 0
  inRange(c.y, 3.6, 4.4, 'camera y');
  const { yaw, pitch } = aim(camera);
  inRange(Math.abs(yaw - 90), 0, 0.5, '|yaw − straight down the court| (deg)');
  inRange(pitch, 13.9, 14.9, 'pitch (deg)');
  inRange(camera.fov, 41.5, 42.5, 'vertical FOV');
  // measured: camera 5.0–9.3 m behind the ball handler, 12.9–14.6 m from the rim (median 13.9)
  inRange(4.9 - c.x, 5.0, 9.3, 'camera behind the ball (m)');
  inRange(RIM_X - c.x, 12.9, 15.0, 'camera to rim (m)');
  inRange(Math.abs(c.z), 0, 0.05, 'camera z (ball centred)');
  // measured frame positions: rim (0.528, 0.233) [u 0.48–0.56, v 0.23–0.27], horizon v 0.161 [0.10–0.21]
  const rim = proj(camera, RIM_X, 3.05, 0);
  inRange(rim.x, 0.46, 0.56, 'rim x'); inRange(rim.y, 0.22, 0.29, 'rim y');
  const hor = proj(camera, c.x + 2000, c.y, c.z);
  inRange(hor.y, 0.13, 0.20, 'horizon y');
  // far baseline nearly level at v 0.43–0.50, both baseline corners in frame (full court width)
  const base = proj(camera, HALF_L, 0, 0);
  inRange(base.y, 0.42, 0.52, 'far baseline y');
  for (const z of [-HALF_W, HALF_W]) assert.ok(inFrame(proj(camera, HALF_L, 0, z), 0.05), `baseline corner z ${z} out of frame`);
  // ball handler: lower centre, 2 m body 0.27–0.39 H (measured 0.385 at 5 m, 0.272 at 9.3 m)
  const feet = proj(camera, 4.9, 0, 0), head = proj(camera, 4.9, 2.0, 0);
  inRange(feet.x, 0.45, 0.55, 'feet x'); inRange(feet.y, 0.80, 0.92, 'feet y');
  inRange(feet.y - head.y, 0.27, 0.39, '2 m body height (H)');
  // Sightline Clear: the near-end plane (seats behind our near baseline) — no sideline cull
  assert.equal(cams.nearCullZ, null);
  assert.deepEqual(st.nearCull, { x: -1, z: st.nearCull.z, d: 14.5 });
  assert.ok(Math.abs(st.nearCull.z) < 1e-9);
  assert.equal(CAM.sightViolation(camera.position), null);
  console.log(`T1 cam (${c.x.toFixed(2)}, ${c.y.toFixed(2)}, ${c.z.toFixed(2)}) · pitch ${pitch.toFixed(1)}° · rim (${rim.x.toFixed(3)}, ${rim.y.toFixed(3)}) · horizon ${hor.y.toFixed(3)} · baseline ${base.y.toFixed(3)} · body ${(feet.y - head.y).toFixed(3)} H`);
});

test('CAM T1b mirrored framing when the away team attacks −x', () => {
  const { camera, cams } = makeCams(16 / 9);
  const ctx = baseCtx({ po: 1, mySide: 1, ball: { x: -4.9, y: 1.2, z: 0 } });
  sim(cams, 3, () => ctx);
  const rim = proj(camera, -RIM_X, 3.05, 0);
  inRange(rim.x, 0.44, 0.56, 'rim x (mirrored)'); inRange(rim.y, 0.22, 0.29, 'rim y');
  inRange(Math.abs(aim(camera).yaw + 90), 0, 0.5, '|yaw + 90|');
  inRange(camera.position.x, 1.0, 3.0, 'camera x (behind the ball, mirrored)');
  assert.equal(cams.state.dir, -1);
  assert.equal(cams.state.nearCull.x, 1);
});

test('CAM T1c Corner Rule: a ball handler in either corner stays in frame near the edge; the camera does not slide or turn', () => {
  const centred = makeCams();
  sim(centred.cams, 3, () => baseCtx());
  const zC = centred.camera.position.z;
  for (const zs of [-1, 1]) {
    const { camera, cams } = makeCams();
    const ball = { x: 12.3, y: 1.2, z: 7.0 * zs };
    const ctx = baseCtx({ ball });
    sim(cams, 4, () => ctx);
    const c = camera.position;
    // the camera stays on (or very near) the long axis and keeps looking straight down the court
    inRange(Math.abs(c.z - zC), 0, 1.0, `camera z offset vs centred (corner ${zs})`);
    inRange(Math.abs(aim(camera).yaw - 90), 0, 0.5, `|yaw| toward the ball (corner ${zs})`);
    inRange(RIM_X - c.x, 13.0, 14.2, 'camera to rim (m)');
    // the player sits near the frame edge, whole body in frame (measured u 0.19 for a left-corner shooter)
    const feet = proj(camera, ball.x, 0, ball.z), head = proj(camera, ball.x, 2.0, ball.z);
    assert.ok(inFrame(feet, 0.02) && inFrame(head, 0.02), `corner ${zs}: player out of frame feet (${feet.x.toFixed(3)}, ${feet.y.toFixed(3)})`);
    if (zs < 0) inRange(feet.x, 0.08, 0.30, 'left-corner feet x'); else inRange(feet.x, 0.70, 0.92, 'right-corner feet x');
    // the whole half-court width stays in frame: both baseline corners, both corner-3 breaks, the arc top
    for (const [x, z, what] of [[HALF_L, -HALF_W, 'left baseline corner'], [HALF_L, HALF_W, 'right baseline corner'],
      [HALF_L - 4.27, -6.6, 'left corner-3 break'], [HALF_L - 4.27, 6.6, 'right corner-3 break'], [RIM_X - 7.24, 0, 'arc top']]) {
      assert.ok(inFrame(proj(camera, x, 0, z), 0.01), `corner ${zs}: ${what} out of frame`);
    }
    const rim = proj(camera, RIM_X, 3.05, 0);
    inRange(rim.x, 0.42, 0.58, 'rim x'); inRange(rim.y, 0.22, 0.29, 'rim y');
    console.log(`T1c corner ${zs > 0 ? 'R' : 'L'}: cam z ${c.z.toFixed(2)} (centred ${zC.toFixed(2)}) · feet (${feet.x.toFixed(3)}, ${feet.y.toFixed(3)}) · rim (${rim.x.toFixed(3)}, ${rim.y.toFixed(3)})`);
  }
});

test('CAM T8 aspect 4:3 keeps the 16:9 horizontal coverage (full court width in frame)', () => {
  const aspect = 4 / 3;
  const { camera, cams } = makeCams(aspect);
  const ctx = baseCtx();
  sim(cams, 3, () => ctx);
  const hfov = 2 * Math.atan(Math.tan(camera.fov * Math.PI / 360) * aspect) * 180 / Math.PI;
  assert.ok(hfov >= 68, `horizontal FOV ${hfov.toFixed(2)}° < 68°`);
  for (const [x, y, z, what] of [[RIM_X, 3.05, 0, 'rim'], [5.675, 0, 0, 'top-of-key arc'], [HALF_L, 0, -HALF_W, 'left baseline corner'], [HALF_L, 0, HALF_W, 'right baseline corner']]) {
    const p = proj(camera, x, y, z);
    assert.ok(inFrame(p), `${what} outside the 4:3 frame: (${p.x.toFixed(3)}, ${p.y.toFixed(3)})`);
  }
  // wider than 16:9 never narrows below the angle's own FOV
  assert.equal(CAM.effectiveFov(42, 21 / 9), 42);
  assert.ok(CAM.effectiveFov(42, 3 / 2) > 42 && CAM.effectiveFov(42, 3 / 2) < CAM.effectiveFov(42, 4 / 3));
});

test('Deep inbound: the camera stops at most 5 m past our baseline at the measured height (no crane) and keeps the play in frame', () => {
  const { camera, cams } = makeCams();
  const ctx = baseCtx({ ball: { x: -13, y: 1.2, z: 0 } });
  sim(cams, 4, () => ctx);
  const c = camera.position;
  inRange(c.x, -19.01, -18.5, 'camera x');
  inRange(c.y, 3.95, 4.05, 'camera y (measured height, no crane)');
  inRange(aim(camera).pitch, 13.9, 20.95, 'pitch (deg)');
  const feet = proj(camera, -13, 0, 0), ball = proj(camera, -13, 1.2, 0);
  assert.ok(inFrame(feet, 0.02) && inFrame(ball, 0.05), `inbounder out of frame (${feet.x.toFixed(3)}, ${feet.y.toFixed(3)})`);
});
