// Sightline Clear JS mirrors (R13): no fan head and no bowl surface may project into the court
// (+2 m) from a CourtSight camera; the near-bowl plane from cams.nearCullZ removes the near rows.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { CROWD, MAT } from './_vis.mjs';

const spots = JSON.parse(fs.readFileSync(new URL('../../../client/models/crowd_spots.json', import.meta.url)));
const CAMS = {
  courtsight: { x: -4.45, y: 10.73, z: 16.2 },
  flip: { x: 5.85, y: 10.73, z: -15.3 },
  broadcast: { x: 0, y: 8.4, z: 20.8 },
};

function headHit(seat, cam, lift = 0) {
  const hy = seat.y + 1.25 + lift;
  if (hy >= cam.y) return null;
  const k = cam.y / (cam.y - hy);
  return { x: cam.x + (seat.x - cam.x) * k, z: cam.z + (seat.z - cam.z) * k };
}

test('every fan kept by fanClear projects outside the court + 2 m from each gameplay pose', () => {
  for (const [name, cam] of Object.entries(CAMS)) {
    let kept = 0, bad = 0;
    for (const s of spots) {
      const seat = { x: +s.x, y: +s.y, z: +s.z };
      for (const lift of [0, 0.36]) {
        const clear = CROWD.fanClear(seat, cam, null, lift);
        if (clear < 0.02) continue;
        kept++;
        const h = headHit(seat, cam, lift);
        if (h && Math.abs(h.x) < 16 && Math.abs(h.z) < 9.5) bad++;
      }
    }
    assert.equal(bad, 0, `${name}: ${bad} fans cover the court`);
    assert.ok(kept > spots.length, `${name}: the far bowl stays full (${kept})`);
  }
});

test('setCull plane removes the near rows only', () => {
  const cam = CAMS.courtsight;
  let near = 0, far = 0;
  for (const s of spots) {
    const seat = { x: +s.x, y: +s.y, z: +s.z };
    if (CROWD.fanClear(seat, cam, 8.5) === 0) { if (seat.z > 8.5) near++; else far++; }
  }
  assert.equal(far, 0);
  assert.ok(near > 500, `near rows culled: ${near}`);
});

test('bowl surfaces: sightHidden marks points between the camera and the court', () => {
  const cam = CAMS.courtsight;
  assert.equal(MAT.sightHidden({ x: -2, y: 5, z: 12.5 }, cam), true, 'near lower bowl seat in front of the court');
  assert.equal(MAT.sightHidden({ x: 0, y: 4, z: -14 }, cam), false, 'far bowl never hidden');
  assert.equal(MAT.sightHidden({ x: 0, y: 0, z: 0 }, cam), false, 'the floor itself');
  assert.equal(MAT.sightHidden({ x: 0, y: 12, z: 18 }, cam), false, 'above the camera');
});

test('Bowl Falloff ladder in the shader mirror: courtside ≈ 1, lower bowl ≈ uBowlLow, upper ≈ low × up', () => {
  const f = (x, y, z) => MAT.bowlFactor({ x, y, z }, 0.42, 0.40, 1);
  assert.ok(f(0, 0.5, 9.0) > 0.95);
  assert.ok(Math.abs(f(0, 5, 20) - 0.42) < 1e-6);
  assert.ok(Math.abs(f(0, 15, 25) - 0.42 * 0.40) < 1e-6);
});

// Bowl Fan Grade (Wave 1 fix "screenshots-dark-bowl"): fans past the courtside ring go dark and
// muted, the courtside ring keeps its colour and exposure, and the first riser rows keep some lift.
test('Bowl Fan Grade mirror: ring fans untouched, bowl fans dimmed and desaturated, lift only near the floor', () => {
  const sat = (c) => (Math.max(...c) - Math.min(...c)) / Math.max(...c);
  const lum = (c) => c[0] * 0.2126 + c[1] * 0.7152 + c[2] * 0.0722;
  const blue = [0.04, 0.08, 0.6];
  const ring = MAT.fanGrade({ x: 0, y: 0.5, z: 9.5 }, blue); // courtside chair, 2 m off the sideline
  for (let i = 0; i < 3; i++) assert.ok(Math.abs(ring[i] - blue[i]) < 1e-9, 'courtside ring fan changed');
  const dim = MAT.SHARED.uFanDim.value, s = MAT.SHARED.uFanSat.value;
  const far = MAT.fanGrade({ x: 26, y: 8, z: 0 }, blue); // far-end stands, the END view's top band
  assert.ok(Math.abs(lum(far) / lum(blue) - dim) < 1e-6, `far fan luma ×${(lum(far) / lum(blue)).toFixed(3)}`);
  assert.ok(sat(far) < sat(blue) * 0.75, `far fan saturation ${sat(far).toFixed(2)} vs ${sat(blue).toFixed(2)}`);
  const low = MAT.fanGrade({ x: 22, y: 1.4, z: 0 }, blue); // first riser row: lifted toward the court
  assert.ok(lum(low) / lum(blue) > lum(far) / lum(blue) * 1.8, 'no near-floor lift');
  assert.ok(lum(low) / lum(blue) <= Math.min(1, 2 * dim) + 1e-9);
  assert.ok(dim <= 0.3 && s <= 0.5, `grade defaults dim ${dim} sat ${s}`);
});
