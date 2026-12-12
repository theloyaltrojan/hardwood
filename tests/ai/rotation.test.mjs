// AI §15 rotation: when the tagger leaves a dunker (his man inside 4 m of the rim), some other defender
// is within 1.5 m of that dunker within 0.7 s of the TAG in ≥ 80% of cases at Starter and above, and
// in ≤ 55% at Walk-On (50 seeds per tier, live CPU-vs-CPU play).
import test from 'node:test';
import assert from 'node:assert/strict';
import { room, walk, rimDist, dist } from './_ai.mjs';

// a good defense rarely leaves a dunker, so each seed plays up to 4 game-minutes to find 6 such TAGs
// (the rate sits a few points above 80 % at Starter+: a larger sample keeps the check from being a coin flip)
const SEEDS = 100, PER_SEED = 6, MAX_TICKS = 60 * 240, WINDOW = 42, COVER = 1.5, INSIDE = 4.0;

function rate(tier) {
  let tags = 0, covered = 0;
  for (let s = 0; s < SEEDS; s++) {
    const { g } = room(9000 + s, tier);
    const pending = [];
    const seen = [new WeakSet(), new WeakSet()];
    let n = 0;
    walk(g, MAX_TICKS, () => {
      for (let side = 0; side < 2; side++) {
        const D = g.tai[side].def, bt = D.beat, tb = g.tb[side];
        if (!bt || bt.commitT !== g.tickN || seen[side].has(bt) || !D.tagger) continue;
        seen[side].add(bt);
        // the man the TAG left (bt.left; the scramble map already shows the tagger on the threat)
        const manId = bt.left != null ? bt.left : tb.scramble.has(D.tagger) ? tb.scramble.get(D.tagger) : tb.match.get(D.tagger);
        const man = manId ? g.byId(manId) : null;
        // a dunker is parked: inside 4 m and not on the move (a moving man is a cutter, not a dunker)
        if (!man || man.id === bt.target || rimDist(man, man.side) > INSIDE || Math.hypot(man.vx, man.vz) > 1.5) continue;
        pending.push({ side, man, tagger: D.tagger, until: g.tickN + WINDOW, ok: false });
      }
      for (let i = pending.length - 1; i >= 0; i--) {
        const e = pending[i];
        if (!e.ok) for (const d of g.players) if (d.side === e.side && d.id !== e.tagger && dist(d, e.man) <= COVER) { e.ok = true; break; }
        if (e.ok || g.tickN >= e.until) { tags++; if (e.ok) covered++; n++; pending.splice(i, 1); }
      }
      return n >= PER_SEED && !pending.length;
    });
  }
  return { tags, covered, rate: covered / (tags || 1) };
}

const results = {};
for (const tier of [0, 3, 4, 5]) {
  test(`rotation tier ${tier}: dunker covered ≤ ${COVER} m within 0.7 s of the TAG`, () => {
    const r = rate(tier);
    results[tier] = r;
    console.log(`  tier ${tier}: ${r.covered}/${r.tags} covered (${(100 * r.rate).toFixed(1)}%)`);
    assert.ok(r.tags >= 25, `only ${r.tags} dunker tags observed`);
    if (tier >= 3) assert.ok(r.rate >= 0.8, `Starter+ cover rate ${(100 * r.rate).toFixed(1)}% < 80%`);
    else assert.ok(r.rate <= 0.55, `Walk-On cover rate ${(100 * r.rate).toFixed(1)}% > 55%`);
  });
}
