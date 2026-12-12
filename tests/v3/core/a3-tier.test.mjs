// A-3: GP.TIER has 6 tiers per R1, legacy difficulty maps 0..3 → [0,1,2,4], and every tier array is
// complete.
import test from 'node:test';
import assert from 'node:assert/strict';
import { GP, TIERS, DEFAULT_TIER, LEGACY_DIFFICULTY_TIER } from '../../../shared/constants.js';
import { normalizeSettings } from '../../../server/game.js';
import { PROFILES, TEAMMATE_PROFILE } from '../../../server/bots.js';

test('A-3 six tiers, default Varsity', () => {
  assert.deepEqual(TIERS, ['Walk-On', 'JV', 'Varsity', 'Starter', 'All-League', 'Legend']);
  assert.equal(DEFAULT_TIER, 2);
  assert.deepEqual(LEGACY_DIFFICULTY_TIER, [0, 1, 2, 4]);
});

test('A-3 every GP.TIER row has one value per tier', () => {
  const walk = (o, path) => {
    for (const [k, v] of Object.entries(o)) {
      if (Array.isArray(v)) assert.equal(v.length, TIERS.length, `${path}.${k}`);
      else if (v && typeof v === 'object') walk(v, `${path}.${k}`);
    }
  };
  assert.ok(Object.keys(GP.TIER).length > 0);
  walk(GP.TIER, 'GP.TIER');
  assert.ok(Object.isFrozen(GP));
});

test('A-3 settings accept 0..5 and map legacy 0..3', () => {
  for (let t = 0; t < 6; t++) assert.equal(normalizeSettings({ difficulty: t }).difficulty, t);
  assert.equal(normalizeSettings({}).difficulty, 2);
  assert.equal(normalizeSettings({ difficulty: 9 }).difficulty, 5);
  for (let l = 0; l < 4; l++) assert.equal(normalizeSettings({ difficulty: l }, { legacy: true }).difficulty, LEGACY_DIFFICULTY_TIER[l]);
});

test('A-3 Mindset profiles: one per tier, monotone legacy dials, Teammate = Starter', () => {
  assert.equal(PROFILES.length, 6);
  for (let t = 1; t < 6; t++) {
    assert.ok(PROFILES[t].shotMul >= PROFILES[t - 1].shotMul);
    assert.ok(PROFILES[t].noise <= PROFILES[t - 1].noise);
    assert.ok(PROFILES[t].onBallMs <= PROFILES[t - 1].onBallMs);
  }
  assert.equal(TEAMMATE_PROFILE.lvl, PROFILES[3].lvl);
  assert.equal(TEAMMATE_PROFILE.teammate, true);
});
