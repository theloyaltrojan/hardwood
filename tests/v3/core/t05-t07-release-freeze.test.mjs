// GP T5 (bot calibration), T6 (Clean Release widths + make rules), T7 (Freeze & Drop calibration):
// the shared release solver / window maths / freeze odds (shared/release.js, shared/handle.js) that
// the server resolvers (package C) and the client Predictor both call. Seeded; no server needed.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as MV from '../../../shared/movement.js';
import { GP, LEGACY_DIFFICULTY_TIER, PAD, TIERS } from '../../../shared/constants.js';
import { makeRng } from '../_rng.mjs';
import { handler, Rig, rsAt } from './_feel.mjs';

const [ROOKIE, , ALLSTAR] = LEGACY_DIFFICULTY_TIER; // GP lvl names → Mindset tiers (R1)
const LEGEND = TIERS.indexOf('Legend');                 // T7 names the Mindset tier itself

// One bot release through the solver: ideal (with the shared jitter) + N(0, σ_tier); grade vs w.
function botMakeRate({ kind = 'set', rating = 75, d = 7.5, three = true, P = 0, tier = ALLSTAR, ft = false, n = 4000, seed = 1 }) {
  const rng = makeRng(seed);
  let makes = 0;
  for (let i = 0; i < n; i++) {
    const jit = MV.releaseJitter(seed, 3, i);
    const ideal = ft ? MV.ftIdealMs(jit) : MV.shotIdealMs({ kind, pace: 50, gas: 1, d, burst: 3, jitter: jit });
    const w = ft ? MV.ftWidthMs({ ft: rating, human: false }) : MV.shotWidthMs({ kind, rating, d, three, P, gas: 1, burst: 3, human: false });
    const hold = MV.botReleaseMs(ideal, tier, rng(), rng(), ft);
    if (MV.releaseOutcome({ holdMs: hold, ideal, w, P, human: false, tier }, rng()).make) makes++;
  }
  return makes / n;
}

test('T5 bot-calibration: 4,000 solver calls per row land in the GP §19 bands', () => {
  const rows = [
    ['open 75-rated three, All-Star', botMakeRate({ rating: 75, tier: ALLSTAR, seed: 11 }), 0.36, 0.44],
    ['Crowded three (P = 0.3), All-Star', botMakeRate({ rating: 75, P: 0.3, tier: ALLSTAR, seed: 12 }), 0.15, 0.24],
    ['open close jumper (2.5 m), All-Star', botMakeRate({ rating: 75, d: 2.5, three: false, tier: ALLSTAR, seed: 13 }), 0.50, 0.60],
    ['FT (ft 75), All-Star', botMakeRate({ rating: 75, ft: true, tier: ALLSTAR, seed: 14 }), 0.60, 0.75],
    ['open 75-rated three, Rookie', botMakeRate({ rating: 75, tier: ROOKIE, seed: 15 }), 0.24, 0.32],
  ];
  for (const [name, r, lo, hi] of rows) assert.ok(r >= lo && r <= hi, `${name}: ${(r * 100).toFixed(1)}% not in [${lo * 100}, ${hi * 100}]`);
});

test('T6 clean-release: human All-Star, 80-rated three, meter off — widths and the green-or-miss rule', () => {
  const W = (P) => MV.shotWidthMs({ kind: 'set', rating: 80, d: 7.5, three: true, P, gas: 1, burst: 3, human: true, tier: ALLSTAR, meterOff: true });
  const w0 = W(0), w9 = W(0.9);
  assert.ok(w0 >= 41 && w0 <= 43, `width(P=0) ${w0}`);
  assert.ok(w9 >= 6 && w9 <= 6.5, `width(P=0.9) ${w9}`);
  // GP §8.4 expected widths and the pressureMul calibration checks
  for (const [P, want] of [[0.02, 38.4], [0.3, 19.1], [0.6, 10.5]]) assert.ok(Math.abs(W(P) - want) < 0.1, `w(${P}) = ${W(P)} ≠ ${want}`);
  assert.ok(Math.abs(MV.pressureMul(0.075) - 0.78) < 0.005 && Math.abs(MV.pressureMul(0.3) - 0.46) < 0.005);
  const rng = makeRng(6);
  const run = (off, tier) => {
    let makes = 0;
    for (let i = 0; i < 200; i++) {
      const ideal = MV.shotIdealMs({ kind: 'set', pace: 50, gas: 1, d: 7.5, burst: 3, jitter: MV.releaseJitter(99, 1, i) });
      const w = MV.shotWidthMs({ kind: 'set', rating: 80, d: 7.5, three: true, P: 0, gas: 1, burst: 3, human: true, tier, meterOff: true });
      const hold = ideal + (i % 2 ? 1 : -1) * (w / 2 + off);
      if (MV.releaseOutcome({ holdMs: hold, ideal, w, P: 0, human: true, tier, base: 0.42 }, rng()).make) makes++;
    }
    return makes;
  };
  assert.equal(run(-1, ALLSTAR), 200, 'ideal ± (w/2 − 1) must always make');
  assert.equal(run(3, ALLSTAR), 0, 'ideal ± (w/2 + 3) misses on All-Star (green or miss)');
  assert.ok(run(3, ROOKIE) > 0, 'Rookie keeps whites');
  // grade labels (R12) and the polymorphic gradeRelease (v3 ms vs v2 frames)
  assert.equal(MV.gradeRelease(0, 40).label, 'Pure');
  assert.equal(MV.gradeRelease(-25, 40).label, 'Slightly Early');
  assert.equal(MV.gradeRelease(45, 40).label, 'Late');
  assert.equal(MV.gradeRelease(-80, 40).label, 'Way Early');
  assert.equal(MV.gradeRelease(42, 0.05).perfect, true, 'v2 frames shape still graded by the meter');
  // Pressure tiers (our names)
  assert.deepEqual([0, 0.05, 0.15, 0.3, 0.6].map(MV.pressureTierName), ['Clean', 'Brushed', 'Bothered', 'Crowded', 'Buried']);
  // Line Routine width: ftMul piecewise (0.55 @50, 0.80 @65, 1.00 @75, 1.35 @95), clutch ×0.9
  assert.ok(Math.abs(MV.ftWidthMs({ ft: 65 }) - 34 * 0.8) < 1e-9 && Math.abs(MV.ftWidthMs({ ft: 95, clutch: true }) - 34 * 1.35 * 0.9) < 1e-9);
});

test('T7 freeze-calibration: btb_esc → cross_esc → snatch vs an 80-def defender, read forced, hnd 92, Legend', () => {
  // the scripted chain through the move FSM flags one Freeze check per move
  const p = handler({ r: { hnd: 92 }, x: -4 });
  const rig = new Rig(p);
  const sprint = PAD.sprint;
  rig.run(20, { mx: 1, mz: 0, b: sprint });                      // get going (> 3 m/s for the Snatchback)
  const flick = (deg, n = 3) => { for (let k = 0; k < n; k++) rig.step({ mx: 1, b: sprint, ...rsAt(p, deg) }); rig.step({ mx: 1, b: sprint }); };
  flick(-135);                                                    // KO → btb_esc
  while (p.mv && p.mv.t < MV.moveDef(p.mv.id).branchOpen * p.mv.dur) rig.step({ mx: 1, b: sprint });
  flick(-45);                                                     // FO → cross_esc (chained)
  while (p.mv && p.mv.t < MV.moveDef(p.mv.id).branchOpen * p.mv.dur) rig.step({ mx: 1, b: sprint });
  flick(180);                                                     // K + RT above 3 m/s → snatch
  rig.run(60, { b: sprint });
  const ids = rig.moves();
  assert.deepEqual(ids, ['btb_esc', 'cross_esc', 'snatch'], `chain ${ids}`);
  const checks = rig.log.filter((r) => r.ev & MV.MOVE_EV.freeze).length;
  assert.equal(checks, 3, 'one Freeze check per move');
  // 2,000 seeded trials of the server roll with the shared odds
  const d = { x: 0, z: 0, vx: 0, vz: 0, r: { def: 80 } };
  const h = { r: { hnd: 92 } };
  const bias = GP.TIER.freezeBias[LEGEND];
  const rng = makeRng(7);
  let stun = 0, drop = 0;
  for (let t = 0; t < 2000; t++) {
    let s = false, dr = false;
    for (let k = 0; k < 3; k++) {
      const c = MV.freezeChance(h, d, { read: true, chainRead: k > 0, bias });
      const u = rng();
      if (u < c.drop) { dr = true; s = true; break; }
      if (u < c.any) { s = true; break; }
    }
    if (s) stun++;
    if (dr) drop++;
  }
  assert.ok(stun / 2000 >= 0.22 && stun / 2000 <= 0.36, `any-stun ${stun / 20}%`);
  assert.ok(drop / 2000 >= 0.01 && drop / 2000 <= 0.05, `drop ${drop / 20}%`);
  // R21 clamps on the stun lengths
  assert.ok(MV.freezeDuration(0) >= 0.39 && MV.freezeDuration(1) <= 0.52 && MV.dropDuration(0) >= 1.22 && MV.dropDuration(1) <= 1.60);
});
