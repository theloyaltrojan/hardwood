// Sightline Clear for the end view (R13): the camera's nearCull plane hides every seat behind our
// near baseline (between the camera and the court on a deep inbound, or behind it), the far and side
// bowls stay full, and no kept fan head covers the court from any end-view pose (half court, corner,
// deep inbound, mid-whip).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { makeCams, baseCtx, sim } from './_cam.mjs';

const CROWD = await import('../../../client/world/crowd.js');
const spots = JSON.parse(fs.readFileSync(new URL('../../../client/models/crowd_spots.json', import.meta.url))).map((s) => ({ x: +s.x, y: +s.y, z: +s.z }));
const sideOf = (id) => (id >= 6 ? 1 : 0);

function headHit(seat, cam, lift = 0) {
  const hy = seat.y + 1.25 + lift;
  if (hy >= cam.y) return null;
  const k = cam.y / (cam.y - hy);
  return { x: cam.x + (seat.x - cam.x) * k, z: cam.z + (seat.z - cam.z) * k };
}

function poses() {
  const out = [];
  for (const [name, ball, po] of [['half court', { x: 4.9, y: 1.2, z: 0 }, 0], ['corner', { x: 12.3, y: 1.2, z: -7 }, 0], ['deep inbound', { x: -13, y: 1.2, z: 0 }, 0], ['away half court', { x: -4.9, y: 1.2, z: 1 }, 1]]) {
    const { camera, cams } = makeCams();
    const ctx = baseCtx({ ball, po });
    sim(cams, 4, () => ctx);
    out.push({ name, cam: camera.position.clone(), cull: { ...cams.nearCull } });
  }
  // mid-whip after a defensive rebound under the home rim
  const { camera, cams } = makeCams();
  const ctx = baseCtx({ ball: { x: 11, y: 1.2, z: 1 } });
  sim(cams, 3, () => ctx);
  cams.onEvent({ k: 'rebound', id: 7 }, sideOf); ctx.po = 1;
  sim(cams, 0.15 + 0.33, () => ctx);
  assert.ok(cams.state.swinging, 'mid-whip sample');
  out.push({ name: 'mid-whip', cam: camera.position.clone(), cull: { ...cams.nearCull } });
  return out;
}

test('end-view nearCull hides the seats behind our near baseline and keeps the rest of the bowl', () => {
  for (const p of poses()) {
    let culledNear = 0, bad = 0, kept = 0;
    for (const seat of spots) {
      const along = -(seat.x * p.cull.x + seat.z * p.cull.z); // + = toward the attacked end
      for (const lift of [0, 0.36]) {
        const clear = CROWD.fanClear(seat, p.cam, p.cull, lift);
        if (clear < 0.02) { if (along < -p.cull.d) culledNear++; continue; }
        kept++;
        assert.ok(along >= -p.cull.d - 1e-6, `${p.name}: a seat behind the near plane survived`);
        const h = headHit(seat, p.cam, lift);
        if (h && Math.abs(h.x) < 16 && Math.abs(h.z) < 9.5) bad++;
      }
    }
    assert.equal(bad, 0, `${p.name}: ${bad} fan heads cover the court`);
    assert.ok(kept > spots.length, `${p.name}: the far and side bowls stay (kept ${kept})`);
    if (p.name !== 'mid-whip') assert.ok(culledNear > 500, `${p.name}: near-end rows culled ${culledNear}`);
    console.log(`end sightline ${p.name}: cam (${p.cam.x.toFixed(1)}, ${p.cam.y.toFixed(1)}, ${p.cam.z.toFixed(1)}) · kept ${kept} · near culled ${culledNear}`);
  }
});
