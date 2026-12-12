// VIS N4: PRESET_CFG shape (VIS §3.1).
import test from 'node:test';
import assert from 'node:assert/strict';
import { GFX } from './_vis.mjs';

const { PRESET_CFG, PRESETS, normalizePreset } = GFX;

test('N4 lite: no composer, no shadow map, 0 spots, refl off, lo atlas, std mats', () => {
  const c = PRESET_CFG.lite;
  assert.equal(c.composer, 'none');
  assert.equal(c.shadow, 0);
  assert.equal(c.spots, 0);
  assert.equal(c.refl, 0);
  assert.equal(c.crowdAtlas, 'lo');
  assert.equal(c.matTier, 'std');
  assert.equal(c.bowlMat, 'lambert');
  assert.equal(c.ao, false);
  assert.equal(c.bloom, null);
  assert.equal(c.glints, true, 'Rig Glints replace the mirror on Lite');
  assert.equal(c.cssVignette, true);
});

test('N4 every preset has a valid pixel-ratio band that contains its start ratio', () => {
  for (const k of PRESETS) {
    const c = PRESET_CFG[k];
    assert.ok(c.prBand[0] < c.prBand[1], k);
    assert.ok(c.pr >= c.prBand[0] && c.pr <= c.prBand[1], k);
  }
  assert.deepEqual(PRESET_CFG.lite.prBand, [0.55, 0.80]);
});

test('N4 high has GTAO and a half-res mirror; medium no GTAO; low finish-only composer', () => {
  assert.equal(PRESET_CFG.high.ao, true);
  assert.equal(PRESET_CFG.high.refl, 0.5);
  assert.equal(PRESET_CFG.medium.ao, false);
  assert.equal(PRESET_CFG.medium.refl, 0.35);
  assert.equal(PRESET_CFG.low.composer, 'finish');
  assert.equal(PRESET_CFG.low.reflEvery, 2);
  assert.equal(PRESET_CFG.low.spots, 4);
  for (const k of PRESETS) assert.ok(Object.isFrozen(PRESET_CFG[k]));
});

test('normalizePreset accepts lobby forms', () => {
  assert.equal(normalizePreset('med'), 'medium');
  assert.equal(normalizePreset(0), 'lite');
  assert.equal(normalizePreset('chromebook'), 'lite');
  assert.equal(normalizePreset('???'), 'high');
});
