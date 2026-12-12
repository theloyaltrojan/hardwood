// AI §15.2 closeout: a kick-out to a spot-up receiver whose own defender sagged into the lane. The
// closer starts after closeoutMs·ratingScale(def) ±25 %, arrives under control (≤ 2.5 m/s in ≥ 80 %
// at All-League and Legend) and stops 0.9 ± 0.3 m off a three-85 shooter, 2.0 ± 0.4 m off a three-55
// non-shooter. Scripted scenes: the offense is frozen (dummies), the defense is the live AI.
import test from 'node:test';
import assert from 'node:assert/strict';
import { scene } from './_scene.mjs';
import { dist } from './_ai.mjs';
import { profileFor } from '../../server/bots.js';
import { ratingScale } from '../../server/ai/tune.js';

const SEEDS = 16, TICKS = 150;

// handler top, receiver on the left wing, others spread; the receiver's defender sags to the nail
function place(off, def, dOf) {
  const [h, r, c1, c2, big] = off;
  const S = [[h, 7.6, 0.5], [r, 6.4, -4.6], [c1, 0.3, 6.6], [c2, 1.0, -6.7], [big, 1.2, 2.4]];
  const g = [[dOf(h), 6.6, 0.4], [dOf(r), 3.4, -1.2], [dOf(c1), 0.9, 5.6], [dOf(c2), 1.4, -5.6], [dOf(big), 1.0, 1.5]];
  return [...S, ...g];
}

function run(seed, tier, three) {
  const sc = scene(seed, tier, place);
  if (!sc) return null;
  const { g, off } = sc;
  const r = off[1];
  r.r.three = three;
  g.passTo(off[0], r, false, 'chest');
  const t0 = g.tickN;
  let co = null, closer = null, onset = null, arrive = null, minD = Infinity, onsetWant = null;
  for (let i = 0; i < TICKS; i++) {
    g.tick();
    const D = g.tai[1 - r.side].def;
    if (!co && D.closeout && D.closeout.on === r.id) {
      co = D.closeout; closer = g.byId(co.by);
      onsetWant = profileFor(g, closer.side).closeoutMs * ratingScale(closer.r.def);
    }
    if (!closer) continue;
    const o = closer.ai.out;
    if (onset == null && Math.hypot(o.mx, o.mz) > 0.05) onset = ((g.tickN - (co.seenTick ?? t0 + 1)) * 1000) / 60;
    const caught = g.ball.state === 'held' && g.ball.owner === r.id;
    // the closeout's own stop: measured while it runs (on-ball guarding takes over after it)
    if (!caught || D.closeout !== co) continue;
    const d = dist(closer, r);
    minD = Math.min(minD, d);
    if (arrive == null && d <= co.stopD + 0.35) arrive = Math.hypot(closer.vx, closer.vz);
  }
  if (!co) return null;
  return { onset, onsetWant, arrive, minD, stopD: co.stopD };
}

for (let tier = 0; tier < 6; tier++) {
  test(`closeout tier ${tier}: start delay, arrival speed, stop distance`, () => {
    const res = [];
    for (let s = 0; s < SEEDS; s++) for (const three of [85, 55]) {
      const x = run(3100 + s, tier, three);
      if (x) res.push({ ...x, three, seed: 3100 + s });
    }
    assert.ok(res.length >= SEEDS, `only ${res.length} closeouts observed`);
    const badOnset = res.filter((x) => x.onset == null || x.onset < x.onsetWant * 0.75 - 17 || x.onset > x.onsetWant * 1.25 + 17);
    const arr = res.filter((x) => x.arrive != null);
    const slow = arr.filter((x) => x.arrive <= 2.5).length / (arr.length || 1);
    const hard = res.filter((x) => x.three === 85), short = res.filter((x) => x.three === 55);
    const badHard = hard.filter((x) => Math.abs(x.minD - 0.9) > 0.3), badShort = short.filter((x) => Math.abs(x.minD - 2.0) > 0.4);
    const m = (a, k) => (a.reduce((s, x) => s + x[k], 0) / (a.length || 1)).toFixed(2);
    console.log(`  tier ${tier}: n ${res.length}, onset/want ${m(res.map((x) => ({ q: x.onset / x.onsetWant })), 'q')}, arrive ≤2.5 ${(100 * slow).toFixed(0)}% (n ${arr.length}), stop three85 ${m(hard, 'minD')} m, three55 ${m(short, 'minD')} m, bad onset ${badOnset.length} hard ${badHard.length} short ${badShort.length}`);
    assert.equal(badOnset.length, 0, JSON.stringify(badOnset.slice(0, 3)));
    if (tier >= 4) assert.ok(slow >= 0.8, `arrival ≤ 2.5 m/s only ${(100 * slow).toFixed(0)}%`);
    assert.ok(badHard.length <= Math.floor(hard.length * 0.1), `three-85 stops off: ${JSON.stringify(badHard.slice(0, 4).map((x) => [x.seed, x.minD.toFixed(2)]))}`);
    assert.ok(badShort.length <= Math.floor(short.length * 0.1), `three-55 stops off: ${JSON.stringify(badShort.slice(0, 4).map((x) => [x.seed, x.minD.toFixed(2)]))}`);
  });
}
