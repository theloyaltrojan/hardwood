// B Wave 0 exit: a full headless bot game on a seeded room is bit-identical run to run (every random
// draw goes through g.rng), the snapshot carries v3 rows, and every tier plays a full game.
import test from 'node:test';
import assert from 'node:assert/strict';
import { makeRoom, runToFinal } from '../_harness.mjs';
import { ROW_LEN, decodeRow, PSTATE, ANIM_KEYS } from '../../../shared/constants.js';

const FULL = { seed: 12345, difficulty: 2, quarter: 300 };

test('seeded full bot game (4 × 5:00) is deterministic', () => {
  const a = runToFinal(makeRoom(FULL));
  const b = runToFinal(makeRoom(FULL));
  assert.ok(a.final, 'game A reached the final');
  assert.ok(b.final, 'game B reached the final');
  assert.ok(a.events > 200, `events: ${a.events}`);
  assert.equal(a.ticks, b.ticks);
  assert.deepEqual(a.score, b.score);
  assert.equal(a.hash, b.hash, `hash ${a.hash.toString(16)} vs ${b.hash.toString(16)}`);
  console.log(`  final ${a.score.join('-')} after ${a.ticks} ticks, ${a.events} events, hash ${a.hash.toString(16)}`);
});

test('a different seed plays a different game', () => {
  const q = { difficulty: 2, quarter: 60 };
  const a = runToFinal(makeRoom({ ...q, seed: 1 }));
  const b = runToFinal(makeRoom({ ...q, seed: 2 }));
  assert.notEqual(a.hash, b.hash);
});

test('snapshots carry 18-field v3 rows with valid state/animKey', () => {
  const room = makeRoom({ seed: 9, quarter: 60 });
  const seen = new Set();
  for (let i = 0; i < 60 * 90; i++) {
    room.game.tick();
    if (room.lastSnap && room.game.tickN % 3 === 0) {
      for (const r of room.lastSnap.p) {
        assert.equal(r.length, ROW_LEN);
        const d = decodeRow(r);
        assert.ok(d.pstate >= 0 && d.pstate < PSTATE.length);
        assert.ok(d.animKey >= 0 && d.animKey < ANIM_KEYS.length);
        assert.ok(d.animSeq >= 0 && d.animSeq < 256);
        if (d.animKey) seen.add(ANIM_KEYS[d.animKey]);
      }
    }
  }
  assert.ok(seen.size >= 4, `anim keys seen: ${[...seen].join(',')}`);
});

// Since Wave 2 every bot jumper / FT is a graded Clean Release (D's σ per tier against C's windows)
// instead of the v2 frame meter, so a 4 × 60 s game scores about 10–27 points per seed (Wave-1 code on
// the same seeds: 11–23). Per game: it finishes and the offence works (≥ 6 points); across the
// six tiers the mean stays above 10.
test('every tier 0..5 plays a full short game', () => {
  let total = 0;
  for (let t = 0; t < 6; t++) {
    const r = runToFinal(makeRoom({ seed: 100 + t, difficulty: t, quarter: 60 }));
    assert.ok(r.final, `tier ${t} reached the final`);
    assert.ok(r.score[0] + r.score[1] >= 6, `tier ${t} score ${r.score}`);
    total += r.score[0] + r.score[1];
  }
  assert.ok(total / 6 > 10, `mean points per game ${(total / 6).toFixed(1)}`);
});
