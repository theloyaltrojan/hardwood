// AI §15 spacing: in set half court (ball held, handler inside 9 m, everyone inside 13.5 m) the
// off-ball attackers' nearest-teammate distance averages ≥ 4.5 m with p10 ≥ 3.8 m, and no off-ball
// pair stays under 3 m for more than 1.0 s. Varsity, 8 seeds × 6 minutes of live CPU play.
import test from 'node:test';
import assert from 'node:assert/strict';
import { room, walk, halfCourt, dist } from './_ai.mjs';

const SEEDS = 8, TICKS = 60 * 60 * 6;

test('spacing: mean min off-ball pair ≥ 4.5 m, p10 ≥ 3.8 m, no pair < 3 m for > 1.0 s', () => {
  const mins = [];
  let longPairs = 0, pairSamples = 0, closeSamples = 0;
  const examples = [];
  for (let s = 0; s < SEEDS; s++) {
    const { g } = room(3100 + s, 2);
    const closeT = new Map();
    walk(g, TICKS, () => {
      const h = halfCourt(g);
      if (!h) { closeT.clear(); return false; }
      const off = g.players.filter((q) => q.side === h.side && q !== h);
      // continuous close-pair clock (every tick)
      for (let i = 0; i < off.length; i++) for (let j = i + 1; j < off.length; j++) {
        const k = off[i].id * 16 + off[j].id;
        if (dist(off[i], off[j]) < 3) {
          const t = (closeT.get(k) || 0) + 1 / 60;
          if (t > 1.0 && (closeT.get(k) || 0) <= 1.0) { longPairs++; if (examples.length < 5) examples.push({ seed: 3100 + s, tick: g.tickN, a: off[i].id, b: off[j].id }); }
          closeT.set(k, t);
        } else closeT.delete(k);
      }
      if (g.tickN % 15) return false;
      for (const a of off) {
        let m = 1e9;
        for (const c of off) if (c !== a) m = Math.min(m, dist(a, c));
        mins.push(m);
      }
      for (let i = 0; i < off.length; i++) for (let j = i + 1; j < off.length; j++) { pairSamples++; if (dist(off[i], off[j]) < 3) closeSamples++; }
      return false;
    });
  }
  mins.sort((a, b) => a - b);
  const mean = mins.reduce((a, b) => a + b, 0) / mins.length;
  const p10 = mins[Math.floor(mins.length * 0.1)];
  console.log(`  ${mins.length} samples: mean min pair ${mean.toFixed(2)} m, p10 ${p10.toFixed(2)} m, pairs < 3 m ${(100 * closeSamples / pairSamples).toFixed(1)}% of pair-samples, episodes > 1.0 s: ${longPairs} (${(longPairs / SEEDS).toFixed(1)} per 6 min)`);
  if (examples.length) console.log(`  first long close pairs: ${JSON.stringify(examples)}`);
  assert.ok(mins.length > 1000, `only ${mins.length} samples`);
  assert.ok(mean >= 4.5, `mean ${mean.toFixed(2)}`);
  assert.ok(p10 >= 3.8, `p10 ${p10.toFixed(2)}`);
  assert.equal(longPairs, 0, `${longPairs} pairs stayed under 3 m for more than 1.0 s`);
});

// The strict clause across the Mindset ladder: other tiers run other help, cut and shift timings, so
// the no-long-close-pair rule is checked at Walk-On, Starter and Legend too (4 seeds × 4 minutes).
for (const tier of [0, 3, 5]) {
  test(`spacing tier ${tier}: no off-ball pair < 3 m for > 1.0 s`, () => {
    let longPairs = 0, samples = 0;
    const examples = [];
    for (let s = 0; s < 4; s++) {
      const { g } = room(3300 + 17 * tier + s, tier);
      const closeT = new Map();
      walk(g, 60 * 60 * 4, () => {
        const h = halfCourt(g);
        if (!h) { closeT.clear(); return false; }
        samples++;
        const off = g.players.filter((q) => q.side === h.side && q !== h);
        for (let i = 0; i < off.length; i++) for (let j = i + 1; j < off.length; j++) {
          const k = off[i].id * 16 + off[j].id;
          if (dist(off[i], off[j]) < 3) {
            const t = (closeT.get(k) || 0) + 1 / 60;
            if (t > 1.0 && (closeT.get(k) || 0) <= 1.0) { longPairs++; if (examples.length < 5) examples.push({ seed: 3300 + 17 * tier + s, tick: g.tickN, a: off[i].id, b: off[j].id }); }
            closeT.set(k, t);
          } else closeT.delete(k);
        }
        return false;
      });
    }
    console.log(`  tier ${tier}: ${samples} half-court ticks, episodes > 1.0 s: ${longPairs}${examples.length ? ' ' + JSON.stringify(examples) : ''}`);
    assert.ok(samples > 3000, `only ${samples} half-court ticks`);
    assert.equal(longPairs, 0, `${longPairs} pairs stayed under 3 m for more than 1.0 s`);
  });
}
