// GP T14 (§11.1): Lockstance — LT held, stick lateral (defender speed 75, lat 75): facing error to the
// handler < 10°, lateral top ∈ [3.2, 4.0] m/s, reversal plant ∈ [0.10, 0.24] s by `lat`
// (lerp(0.24, 0.10, lat/99)). Runs on the shared sim and on a human defender in game.js.
import test from 'node:test';
import assert from 'node:assert/strict';
import { PAD, GP, attackX } from '../../../shared/constants.js';
import { body, liveRoom, humanOn, park, tick, standAt, DT, wrap, D2R } from './_sim.mjs';
import { stepMovement } from '../../../shared/movement.js';

// script: per-frame lateral stick sign (+1 / −1) relative to the defender's right while facing the
// target. Returns per-frame samples {t, vLat, facingErr, slideT, mode}.
function sharedRun(ratings, script, frames) {
  const target = { x: 0, z: 0, side: 0 };
  const p = body({ x: -2.5, z: 0, facing: Math.PI / 2, r: { speed: 75, ...ratings } });
  const out = [];
  for (let i = 0; i < frames; i++) {
    const s = script(i);
    // lateral (defender's right) of facing +x is −z
    stepMovement(p, { mx: 0, mz: -s, sprint: false, lt: true }, { phase: 'play', pace: GP.PACE.DEFAULT, target, guardX: attackX(target.side), assist: 0 }, DT);
    out.push(sample(p, target, i));
  }
  return out;
}

function serverRun(ratings, script, frames, seed) {
  const { g } = liveRoom(seed);
  const h = g.handler();
  const p = g.players.find((q) => q.side !== h.side);
  const { seat } = humanOn(g, p, { stanceAssist: 0 });
  park(g, [p, h]);
  const sx = Math.sign(attackX(h.side));
  standAt(h, sx * 5, 0, {}, h.height);
  standAt(p, sx * 7.5, 0, { speed: 75, ...ratings }, 1.95);
  p.facing = p.hdg = sx > 0 ? -Math.PI / 2 : Math.PI / 2;
  const out = [];
  for (let i = 0; i < frames; i++) {
    const s = script(i);
    // defender's right while facing the handler: facing −x (sx > 0) → right is +z; facing +x → −z
    tick(g, seat, { mx: 0, mz: sx > 0 ? s : -s, b: PAD.lt });
    out.push(sample(p, h, i));
  }
  return out;
}

function sample(p, t, i) {
  const fx = Math.sin(p.facing), fz = Math.cos(p.facing);
  const vLat = p.vx * fz + p.vz * -fx;
  const want = Math.atan2(t.x - p.x, t.z - p.z);
  return { t: (i + 1) * DT, vLat, speed: Math.hypot(p.vx, p.vz), facingErr: Math.abs(wrap(p.facing - want)) / D2R, slideT: p.slideT, mode: p.mode };
}

// Reversal plant length, from the velocity alone: a plant frame has zero acceleration and the
// velocity vector decays toward 0 at REV_DECAY (|v| drops by min(|v|, REV_DECAY·dt), 0 once
// stopped); the first frame that accelerates toward the new side (slide accel 16 m/s²) ends it.
function plantLength(samples, flipAt) {
  const decay = GP.STANCE.REV_DECAY * DT;
  let n = 0;
  for (let i = flipAt; i < samples.length; i++) {
    const a = samples[i - 1].speed, b = samples[i].speed;
    if (Math.abs((a - b) - Math.min(a, decay)) > 1e-6) break;
    n++;
  }
  return n * DT;
}

for (const [name, runner] of [['shared', (r, s, n) => sharedRun(r, s, n)], ['server', (r, s, n) => serverRun(r, s, n, 77)]]) {
  test(`T14 Lockstance (${name}): speed 75 / lat 75 → facing error < 10°, lateral top ∈ [3.2, 4.0] m/s`, () => {
    const S = runner({ lat: 75 }, () => 1, 50);
    assert.ok(S.every((s) => s.mode === 'stance'), `stance held (modes ${[...new Set(S.map((s) => s.mode))]})`);
    const top = Math.max(...S.map((s) => Math.abs(s.vLat)));
    const err = Math.max(...S.slice(6).map((s) => s.facingErr));
    assert.ok(top >= 3.2 && top <= 4.0, `lateral top ${top.toFixed(3)} m/s`);
    assert.ok(err < 10, `facing error ${err.toFixed(2)}°`);
  });

  test(`T14 reversal plant (${name}): lat 0 / 75 / 99 → plant ∈ [0.10, 0.24] s, = lerp(0.24, 0.10, lat/99) ± 1 frame, shorter for better lat`, () => {
    let last = Infinity;
    for (const lat of [0, 75, 99]) {
      const flip = 40;
      const S = runner({ lat }, (i) => (i < flip ? 1 : -1), flip + 40);
      const len = plantLength(S, flip);
      const want = GP.STANCE.REV_T[0] + (GP.STANCE.REV_T[1] - GP.STANCE.REV_T[0]) * (lat / 99);
      assert.ok(len >= 0.10 - DT / 2 && len <= 0.24 + DT / 2, `lat ${lat}: plant ${len.toFixed(3)} s`);
      assert.ok(Math.abs(len - want) <= DT + 1e-9, `lat ${lat}: plant ${len.toFixed(3)} s, want ${want.toFixed(3)} s`);
      assert.ok(len < last, `lat ${lat}: not shorter than the lower rating`);
      last = len;
      const after = S.slice(flip).map((s) => s.vLat);
      assert.ok(Math.min(...after) < -2.5, `lat ${lat}: slides back the other way`);
    }
  });
}
