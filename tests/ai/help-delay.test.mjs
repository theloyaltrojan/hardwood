// AI §15 help-delay: on every beat (drive / roll / cut) the help commit lands helpMs × ratingScale(helper
// def) after the beat, within [0.6, 1.4] of it, at every Mindset tier (40 seeds each). Measured on
// live CPU-vs-CPU play: the beat tick is when the defense first sees the threat, the commit tick is when
// the tagger is named (and his FLAG.help goes up).
import test from 'node:test';
import assert from 'node:assert/strict';
import { room, walk } from './_ai.mjs';
import { profileFor } from '../../server/bots.js';
import { ratingScale, TIER_TABLE } from '../../server/ai/tune.js';

const SEEDS = 40, PER_SEED = 3, MAX_TICKS = 60 * 75;

for (let tier = 0; tier < 6; tier++) {
  test(`help-delay tier ${tier}: commit − beat within helpMs·ratingScale·[0.6, 1.4]`, () => {
    const samples = [];
    let outside = [];
    for (let s = 0; s < SEEDS; s++) {
      const { g } = room(5000 + s, tier);
      const seen = [new WeakSet(), new WeakSet()];
      let n = 0;
      walk(g, MAX_TICKS, () => {
        for (let side = 0; side < 2; side++) {
          const bt = g.tai[side].def.beat;
          if (!bt || bt.kind === 'pinch' || bt.commitT !== g.tickN || seen[side].has(bt)) continue;
          seen[side].add(bt);
          const helper = g.byId(bt.helper);
          const want = profileFor(g, side).helpMs * ratingScale(helper.r.def);
          const got = ((bt.commitT - bt.tick) * 1000) / 60;
          const ratio = got / want;
          samples.push(ratio);
          // one tick of slack each way for the 60 Hz quantisation
          if (got < want * 0.6 - 17 || got > want * 1.4 + 17) outside.push({ seed: 5000 + s, got: Math.round(got), want: Math.round(want) });
          n++;
        }
        return n >= PER_SEED;
      });
    }
    const mean = samples.reduce((a, b) => a + b, 0) / (samples.length || 1);
    console.log(`  tier ${tier} (helpMs ${TIER_TABLE.helpMs[tier]}): ${samples.length} commits, mean ratio ${mean.toFixed(3)}, min ${Math.min(...samples).toFixed(2)}, max ${Math.max(...samples).toFixed(2)}, outside ${outside.length}`);
    assert.ok(samples.length >= SEEDS, `only ${samples.length} help commits observed`);
    assert.equal(outside.length, 0, JSON.stringify(outside.slice(0, 5)));
  });
}

test('help-delay ordering: higher tiers help sooner (mean commit delay strictly falls)', () => {
  const means = [];
  for (let tier = 0; tier < 6; tier++) {
    let sum = 0, n = 0;
    for (let s = 0; s < 12; s++) {
      const { g } = room(7000 + s, tier);
      walk(g, MAX_TICKS, () => {
        for (let side = 0; side < 2; side++) {
          const bt = g.tai[side].def.beat;
          if (bt && bt.kind !== 'pinch' && bt.commitT === g.tickN) { sum += ((bt.commitT - bt.tick) * 1000) / 60; n++; }
        }
        return n >= (s + 1) * 2;
      });
    }
    means.push(sum / (n || 1));
  }
  console.log(`  mean commit delay by tier (ms): ${means.map((m) => m.toFixed(0)).join(', ')}`);
  for (let i = 1; i < 6; i++) assert.ok(means[i] < means[i - 1], `tier ${i} ${means[i]} ≥ tier ${i - 1} ${means[i - 1]}`);
});
