// AI §15 determinism: the same seed gives the identical box score and event hash twice, at every
// Mindset tier; a different seed gives a different game; and no AI or roster code draws from
// Math.random (every random draw goes through the room RNG, AI H1).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { makeRoom, runToFinal } from '../v3/_harness.mjs';

const SHORT = { quarter: 45 };
const box = (room) => JSON.stringify([...room.game.persons.values()].map((p) => [p.pid, ...p.st]));

for (let tier = 0; tier < 6; tier++) {
  test(`determinism tier ${tier}: same seed → identical score, box score and event hash`, () => {
    const s = { ...SHORT, seed: 777 + tier, difficulty: tier, home: tier, away: 7 - tier };
    const ra = makeRoom(s), rb = makeRoom(s);
    const a = runToFinal(ra), b = runToFinal(rb);
    assert.ok(a.final && b.final, 'both reached the final');
    assert.deepEqual(a.score, b.score);
    assert.equal(a.ticks, b.ticks);
    assert.equal(a.events, b.events);
    assert.equal(a.hash, b.hash);
    assert.equal(box(ra), box(rb));
    assert.equal(JSON.stringify(ra.game.tb.map((t) => t.stats)), JSON.stringify(rb.game.tb.map((t) => t.stats)));
    console.log(`  tier ${tier}: ${a.score.join('-')} in ${a.ticks} ticks, ${a.events} events, hash ${a.hash.toString(16)}`);
  });
}

test('determinism: a different seed plays a different game', () => {
  const a = runToFinal(makeRoom({ ...SHORT, seed: 1, difficulty: 2 }));
  const b = runToFinal(makeRoom({ ...SHORT, seed: 2, difficulty: 2 }));
  assert.notEqual(a.hash, b.hash);
});

test('determinism: no Math.random in the AI or roster code', () => {
  const root = fileURLToPath(new URL('../../server/', import.meta.url));
  const files = ['bots.js', 'roster.js', ...readdirSync(root + 'ai').filter((f) => f.endsWith('.js')).map((f) => 'ai/' + f)];
  for (const f of files) assert.ok(!/Math\.random/.test(readFileSync(root + f, 'utf8')), `${f} uses Math.random`);
});
