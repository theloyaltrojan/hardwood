// Package C, Wave 2 — Clean Release outcome bands (GP §8.3, §8.7, §19 T5/T6; V3_DESIGN CA-1, CA-11, CA-12).
// Every band is checked as an OUTCOME distribution over seeded release draws through the same
// functions the server grades with (CA-11), never as a single function value.
import test from 'node:test';
import assert from 'node:assert/strict';
import { GP, SHOTS } from '../../../shared/constants.js';
import { mulberry32, releaseJitter } from '../../../shared/movement.js';
import * as bots from '../../../server/bots.js';
import * as shot from '../../../server/sim/shot.js';

const TIER = { WalkOn: 0, JV: 1, Varsity: 2, Starter: 3, AllLeague: 4, Legend: 5 };
const botProf = (tier) => bots.profileFor({ settings: { difficulty: tier }, seats: [] }, 1);
function gauss(rng) { let u = 0; while (u === 0) u = rng(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * rng()); }

// One jumper through the pipeline: the shared jitter, ideal, width, release, grade, make.
// rel(rng, idealVis, ideal) → release time (ms since the press).
function shootMany(n, seed, row, rel) {
  const rng = mulberry32(seed);
  let makes = 0, pure = 0;
  for (let i = 0; i < n; i++) {
    const jit = releaseJitter(0xC0FFEE ^ seed, 7, i);
    const base = { kind: row.kind || 'set', d: row.d, gas: row.gas ?? 1, burst: 3, pace: 50 };
    const idealVis = shot.idealMs(base), ideal = shot.idealMs({ ...base, jitter: jit });
    const w = shot.widthMs({ kind: row.kind || 'set', rating: row.rating, d: row.d, three: !!row.three, P: row.P || 0, gas: row.gas ?? 1, burst: 3, human: !!row.human, tier: row.tier, meterOff: !!row.meterOff });
    const out = shot.resolveClean({ delta: rel(rng, idealVis, ideal, w) - ideal, w, P: row.P || 0, human: !!row.human, tier: row.tier, base: row.base ?? 0.45, rng });
    if (out.make) makes++;
    if (out.pure) pure++;
  }
  return { rate: makes / n, pure: pure / n };
}
const botRelease = (prof, kind = 'jumper') => (rng, idealVis, ideal) => bots.releaseMs(prof, rng, ideal, kind);
const pct = (x) => `${(100 * x).toFixed(1)}%`;

test('T5 bot calibration: release-solver make bands (4,000 shots per row)', () => {
  const N = 4000;
  const rows = [
    { name: 'open 75 three, Varsity', tier: TIER.Varsity, row: { rating: 75, d: 7.24, three: true }, band: [0.36, 0.44] },
    { name: 'Crowded three (P = 0.3), Varsity', tier: TIER.Varsity, row: { rating: 75, d: 7.24, three: true, P: 0.3 }, band: [0.15, 0.24] },
    { name: 'open close jumper, Varsity', tier: TIER.Varsity, row: { rating: 75, d: 2.5 }, band: [0.50, 0.60] },
    { name: 'Walk-On open three', tier: TIER.WalkOn, row: { rating: 75, d: 7.24, three: true }, band: [0.24, 0.32] },
  ];
  for (const [i, r] of rows.entries()) {
    const { rate } = shootMany(N, 101 + i, { ...r.row, tier: r.tier }, botRelease(botProf(r.tier)));
    assert.ok(rate >= r.band[0] && rate <= r.band[1], `${r.name}: ${pct(rate)} outside ${pct(r.band[0])}–${pct(r.band[1])}`);
  }
  // FT (ft 75) at Varsity through the Line Routine window and the bot FT σ
  const rng = mulberry32(77), prof = botProf(TIER.Varsity);
  let m = 0;
  for (let i = 0; i < N; i++) {
    const ideal = shot.ftIdealMsOf({ jitter: releaseJitter(5, 3, i) });
    const w = shot.ftWidthMsOf({ ft: 75, human: false, tier: TIER.Varsity });
    if (shot.resolveClean({ delta: bots.releaseMs(prof, rng, ideal, 'ft') - ideal, w, P: 0, human: false, tier: TIER.Varsity, rng }).make) m++;
  }
  assert.ok(m / N >= 0.60 && m / N <= 0.75, `FT ft75 Varsity ${pct(m / N)} outside 60–75%`);
});

test('T6 Clean Release: window widths and the pure edge (human, Varsity, rating 80 three, meter off)', () => {
  const c = { kind: 'set', rating: 80, d: 7.24, three: true, gas: 1, burst: 3, human: true, tier: TIER.Varsity, meterOff: true };
  const w0 = shot.widthMs({ ...c, P: 0 }), w9 = shot.widthMs({ ...c, P: 0.9 });
  assert.ok(w0 >= 41 && w0 <= 43, `width(P=0) ${w0}`);
  assert.ok(w9 >= 6 && w9 <= 6.5, `width(P=0.9) ${w9}`);
  // CA-1: the visible ideal (no jitter) ± (w/2 − 3) → 200/200; ± (w/2 + 3) → 0/200 at Varsity and up
  for (const sign of [-1, 1]) {
    const inside = shootMany(200, 11, { ...c, P: 0 }, (rng, idealVis, ideal, w) => idealVis + sign * (w / 2 - 3));
    assert.equal(inside.rate, 1, `inside edge (${sign}) made ${inside.rate * 200}/200`);
    for (const tier of [TIER.Varsity, TIER.Starter, TIER.AllLeague, TIER.Legend]) {
      const out = shootMany(200, 12, { ...c, P: 0, tier }, (rng, idealVis, ideal, w) => idealVis + sign * (w / 2 + 3));
      assert.equal(out.rate, 0, `outside edge (${sign}) tier ${tier} made ${out.rate * 200}/200`);
    }
    const rookie = shootMany(200, 13, { ...c, P: 0, tier: TIER.WalkOn }, (rng, idealVis, ideal, w) => idealVis + sign * (w / 2 + 3));
    assert.ok(rookie.rate > 0, 'Walk-On whites can fall just outside the window');
  }
  // GP's original wording, graded against the jittered ideal the server uses: ± (w/2 − 1) → 200/200
  const exact = shootMany(200, 14, { ...c, P: 0 }, (rng, idealVis, ideal, w) => ideal + (rng() < 0.5 ? -1 : 1) * (w / 2 - 1));
  assert.equal(exact.rate, 1);
});

test('C-2 pressureMul shape and grade bands', () => {
  assert.ok(Math.abs(shot.pressureMul(0) - 1) < 1e-12);
  assert.ok(Math.abs(shot.pressureMul(0.075) - 0.78) < 0.01);
  assert.ok(Math.abs(shot.pressureMul(0.3) - 0.457) < 0.01);
  const w = 40;
  assert.equal(shot.gradeMs(0, w).label, 'Pure');
  assert.equal(shot.gradeMs(-20, w).label, 'Pure');
  assert.equal(shot.gradeMs(-25, w).label, 'Slightly Early');
  assert.equal(shot.gradeMs(31, w).label, 'Slightly Late');
  assert.equal(shot.gradeMs(-50, w).label, 'Early');
  assert.equal(shot.gradeMs(55, w).label, 'Late');
  assert.equal(shot.gradeMs(-70, w).label, 'Way Early');
  assert.equal(shot.gradeMs(90, w).label, 'Way Late');
  assert.equal(shot.pressureTierName(0.02), 'Clean');
  assert.equal(shot.pressureTierName(0.45), 'Buried');
});

test('C-4 (CA-11) Pressure calibration as outcomes: 92 three, Legend, meter on, human σ 23 ms', () => {
  const N = 20000;
  const rows = [
    { P: 0, band: [0.54, 0.62], sourced: 0.581 },
    { P: 0.075, band: [0.41, 0.49], sourced: 0.450 },
    { P: 0.30, band: [0.23, 0.31], sourced: 0.267 },
  ];
  const res = [];
  for (const [i, r] of rows.entries()) {
    const { rate } = shootMany(N, 900 + i, { rating: 92, d: 7.24, three: true, P: r.P, human: true, tier: TIER.Legend, meterOff: false },
      (rng, idealVis) => idealVis + 23 * gauss(rng));
    res.push(`P=${r.P}: ${pct(rate)} (band ${pct(r.band[0])}–${pct(r.band[1])}, sourced ${pct(r.sourced)})`);
    assert.ok(rate >= r.band[0] && rate <= r.band[1], res.join('; '));
  }
  // Lab core: Varsity, rating 80, open, releases within ±4 ms of the visible ideal → ≥ 95 %
  const core = shootMany(N, 950, { rating: 80, d: 7.24, three: true, P: 0, human: true, tier: TIER.Varsity }, (rng, idealVis) => idealVis + (rng() * 8 - 4));
  assert.ok(core.rate >= 0.95, `±4 ms core ${pct(core.rate)}`);
});

test('C-5 (CA-12) fatigue timing: gas 1.0 vs 0.15 shifts ideal +40 ms and narrows ×0.65; tank floor 0.30 → +25 ms', () => {
  const base = { kind: 'set', d: 7.24, burst: 3, pace: 50 };
  const shift = shot.idealMs({ ...base, gas: 0.15 }) - shot.idealMs({ ...base, gas: 1.0 });
  assert.ok(Math.abs(shift - 40) <= 1, `shift ${shift}`);
  const wc = { kind: 'set', rating: 80, d: 7.24, three: true, P: 0, burst: 3, human: true, tier: TIER.Varsity };
  const ratio = shot.widthMs({ ...wc, gas: 0.15 }) / shot.widthMs({ ...wc, gas: 1.0 });
  assert.ok(Math.abs(ratio - 0.65) < 0.005, `width ratio ${ratio}`);
  const floor = shot.idealMs({ ...base, gas: 0.30 }) - shot.idealMs({ ...base, gas: 1.0 });
  assert.ok(Math.abs(floor - 25) <= 1, `tank-floor shift ${floor}`);
  // the same release offset: 10 ms late of the rested ideal is Pure rested, a miss when gassed
  assert.equal(shot.gradeMs(10, shot.widthMs({ ...wc, gas: 1.0 })).pure, true);
  const lateGassed = shot.gradeMs(10 - 40, shot.widthMs({ ...wc, gas: 0.15 }));   // released on the rested timing
  assert.equal(lateGassed.pure, false);
});

test('FT Line Routine: width by ft rating, clutch, human tier; bots by σ_ft', () => {
  const w = (ft, o = {}) => shot.ftWidthMsOf({ ft, human: false, tier: 2, ...o });
  assert.ok(w(50) < w(75) && w(75) < w(95));
  assert.ok(Math.abs(w(75) - GP.FT.WIDTH) < 1e-9);
  assert.ok(Math.abs(w(75, { clutch: true }) - 0.9 * GP.FT.WIDTH) < 1e-9);
  assert.ok(w(75, { human: true, tier: 0 }) > w(75, { human: true, tier: 5 }));
  // Walk-On bot ft 75: lower make than Legend bot (σ 26 vs 14)
  const rate = (tier) => {
    const rng = mulberry32(31 + tier), prof = botProf(tier);
    let m = 0;
    for (let i = 0; i < 4000; i++) if (shot.resolveClean({ delta: bots.releaseMs(prof, rng, 600, 'ft') - 600, w: w(75, { tier }), P: 0, human: false, tier, rng }).make) m++;
    return m / 4000;
  };
  assert.ok(rate(0) < rate(5) - 0.15, `Walk-On ${rate(0)} vs Legend ${rate(5)}`);
});

test('launcher ideals: stepjump, quick, heave and the empty-Burst shift', () => {
  const b = { d: 6, gas: 1, burst: 3, pace: 50 };
  for (const k of Object.keys(SHOTS)) assert.ok(Number.isFinite(shot.idealMs({ ...b, kind: k })), k);
  assert.ok(shot.idealMs({ ...b, kind: 'quick' }) < shot.idealMs({ ...b, kind: 'set' }));
  assert.equal(shot.idealMs({ ...b, kind: 'set', burst: 0 }) - shot.idealMs({ ...b, kind: 'set' }), GP.BURST.EMPTY_SHIFT);
  assert.equal(shot.idealMs({ ...b, kind: 'set', repress: true }) - shot.idealMs({ ...b, kind: 'set' }), GP.SHOT.FAKE_REPRESS);
  // deep threes narrow to the 0.3 floor
  const w = (d) => shot.widthMs({ kind: 'set', rating: 80, d, three: true, P: 0, gas: 1, burst: 3, human: false, tier: 2 });
  assert.ok(w(9.5) < w(7.24) && w(14) >= 40 * 0.3 * SHOTS.set.wMul - 1e-9);
});

test('expectedMake matches the bot Monte Carlo', () => {
  const g = { settings: { difficulty: 2, pace: 50 }, seats: [], players: [], tickN: 0 };
  const p = { id: 9, side: 1, x: -12.425 + 7.24, z: 0, r: { three: 75, mid: 75, close: 75 }, gas: 1, burst: 3 };
  g.profileFor = (side) => bots.profileFor(g, side);
  const e = shot.expectedMake(g, p, { P: 0, three: true, d: 7.24 });
  const { rate } = shootMany(20000, 5, { rating: 75, d: 7.24, three: true, tier: 2 }, botRelease(botProf(2)));
  assert.ok(Math.abs(e - rate) < 0.02, `expected ${e} vs MC ${rate}`);
});
