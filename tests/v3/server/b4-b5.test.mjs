// B-4: a 10-minute CPU-vs-CPU game (4 × 2:30) with a fixed seed gives identical event hashes twice.
// B-5: server tick p99 ≤ 2.0 ms with 10 bots (Node, this machine).
import test from 'node:test';
import assert from 'node:assert/strict';
import { makeRoom, runToFinal } from '../_harness.mjs';

const TEN_MIN = { seed: 424242, difficulty: 2, quarter: 150 };

test('B-4 seeded 10-minute CPU game: identical event hash, score and tick count twice', () => {
  const a = runToFinal(makeRoom(TEN_MIN));
  const b = runToFinal(makeRoom(TEN_MIN));
  assert.ok(a.final && b.final, 'both games reached the final');
  assert.ok(a.events > 100, `events ${a.events}`);
  assert.equal(a.ticks, b.ticks);
  assert.deepEqual(a.score, b.score);
  assert.equal(a.events, b.events);
  assert.equal(a.hash, b.hash, `hash ${a.hash.toString(16)} vs ${b.hash.toString(16)}`);
  console.log(`  B-4 final ${a.score.join('-')}, ${a.ticks} ticks, ${a.events} events, hash ${a.hash.toString(16)}`);
});

test('B-4 snapshots are identical too (positions, rows) at the same tick', () => {
  const snaps = (n) => {
    const room = makeRoom({ ...TEN_MIN });
    const out = [];
    for (let i = 0; i < n; i++) { room.game.tick(); if (i % 600 === 599) out.push(JSON.stringify(room.game.snapshot())); }
    return out;
  };
  assert.deepEqual(snaps(60 * 120), snaps(60 * 120));
});

test('B-5 server tick p99 ≤ 2.0 ms with 10 bots', () => {
  const room = makeRoom({ seed: 7, difficulty: 3, quarter: 300 });
  const g = room.game;
  for (let i = 0; i < 60 * 30; i++) g.tick(); // warm up (JIT) through the pregame and tip-off
  const N = 60 * 240; // four minutes of live game
  const t = new Float64Array(N);
  for (let i = 0; i < N; i++) {
    const t0 = process.hrtime.bigint();
    g.tick();
    t[i] = Number(process.hrtime.bigint() - t0) / 1e6;
  }
  const s = Array.from(t).sort((x, y) => x - y);
  const q = (f) => s[Math.min(s.length - 1, Math.floor(f * s.length))];
  const mean = s.reduce((x, y) => x + y, 0) / s.length;
  console.log(`  B-5 tick mean ${mean.toFixed(3)} ms, p50 ${q(0.5).toFixed(3)}, p99 ${q(0.99).toFixed(3)}, max ${s[s.length - 1].toFixed(3)} ms`);
  assert.ok(q(0.99) <= 2.0, `p99 ${q(0.99).toFixed(3)} ms`);
});
