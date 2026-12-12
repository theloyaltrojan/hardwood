// INT: a full headless bot game (default v3 room: 4 × 5:00, Varsity) from tip-off to the final
// event, through every package's server code (B game flow, C resolvers, D AI). Checks that the game
// ends, scores are basketball-shaped, every snapshot row decodes to finite numbers, stats are keyed
// by pid and add up to the score.
import test from 'node:test';
import assert from 'node:assert/strict';
import { makeRoom, runToFinal } from '../_harness.mjs';
import { decodeRow, ROW_LEN, TICK_HZ, QUARTERS } from '../../../shared/constants.js';

test('INT full bot game: default room plays to final with sane state', () => {
  const room = makeRoom({ seed: 20261210 });
  const g = room.game;
  let bad = 0, rows = 0, snaps = 0;
  const t0 = performance.now();
  // run in 2 s chunks of game time; the newest snapshot of each chunk is checked
  let fin = null, ticks = 0;
  const limit = TICK_HZ * 60 * 90;
  while (!fin && ticks < limit) {
    for (let i = 0; i < TICK_HZ * 2 && !fin; i++) { g.tick(); ticks++; if (room.events.length && room.events[room.events.length - 1].k === 'final') fin = room.events[room.events.length - 1]; }
    const s = room.lastSnap;
    if (s && Array.isArray(s.p)) {
      snaps++;
      for (const r of s.p) {
        rows++;
        if (r.length !== ROW_LEN) bad++;
        const o = decodeRow(r);
        for (const k of Object.keys(o)) if (typeof o[k] === 'number' && !Number.isFinite(o[k])) bad++;
      }
      if (!s.b || s.b.some((v) => typeof v === 'number' && !Number.isFinite(v))) bad++;
    }
  }
  const res = runToFinal(room, 1); // collects the final summary (already reached)
  const ms = performance.now() - t0;
  console.log(`  final ${res.score[0]}-${res.score[1]} after ${ticks} ticks (${(ticks / TICK_HZ / 60).toFixed(1)} game-min incl. breaks), ${room.events.length} events, ${snaps} snapshots / ${rows} rows checked, ${ms.toFixed(0)} ms wall`);
  assert.ok(fin, 'final event reached');
  assert.equal(g.phase, 'final');
  assert.ok(g.quarter >= QUARTERS, `played all ${QUARTERS} periods (q=${g.quarter})`);
  assert.equal(bad, 0, 'every snapshot row decodes to ROW_LEN finite fields');
  for (const s of [0, 1]) assert.ok(res.score[s] >= 25 && res.score[s] <= 200, `team ${s} score ${res.score[s]} in a plausible range`);
  assert.equal(fin.winner, res.score[0] > res.score[1] ? 0 : 1);
  // stats keyed by pid (§5.5) add up to the team scores
  const stats = g.statsMsg().players;
  const pts = [0, 0];
  for (const person of g.persons.values()) pts[person.side] += stats[person.pid][0];
  assert.deepEqual(pts, res.score, 'per-pid points add up to the score');
  const kinds = new Set(room.events.map((e) => e.k));
  for (const k of ['tip', 'score', 'rebound', 'buzzer', 'final']) assert.ok(kinds.has(k), `event ${k} seen`);
});
