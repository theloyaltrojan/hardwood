// Package I, Wave 2: Lite glint de-haloing helpers and the stanchion-level LED ad ribbon content.
import test from 'node:test';
import assert from 'node:assert/strict';
import './hooks.mjs';

const ARENA = await import('../../../client/world/arena.js');
const SCREENS = await import('../../../client/world/screens.js');

test('glints: grazing weight keeps top-down views dim and grazing views bright', () => {
  const { glintGrazing } = ARENA;
  assert.ok(glintGrazing(1.0) <= 0.16, 'looking straight down: no hot spot');
  assert.ok(glintGrazing(0.1) >= 0.99, 'grazing: full streak');
  let prev = -1;
  for (let n = 1; n >= 0; n -= 0.05) { const v = glintGrazing(n); assert.ok(v >= prev - 1e-9, 'monotone toward grazing'); prev = v; }
});

test('glints: a glint under a player body is suppressed (no halo round the feet)', () => {
  const { glintOcclusion } = ARENA;
  assert.equal(glintOcclusion(0, 0), 0);
  assert.equal(glintOcclusion(0.3, 0.4), 0, 'within 0.6 m of a body');
  assert.equal(glintOcclusion(1.5, 0), 1, 'clear floor');
  assert.ok(glintOcclusion(0.9, 0) > 0 && glintOcclusion(0.9, 0) < 1, 'soft edge');
});

const hsl = (hex) => {
  const n = parseInt(hex.slice(1), 16), r = (n >> 16) / 255, g = ((n >> 8) & 255) / 255, b = (n & 255) / 255;
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b), l = (mx + mn) / 2, d = mx - mn;
  const s = d === 0 ? 0 : d / (1 - Math.abs(2 * l - 1));
  let h = 0;
  if (d) h = mx === r ? 60 * (((g - b) / d) % 6) : mx === g ? 60 * ((b - r) / d + 2) : 60 * ((r - g) / d + 4);
  return { h: (h + 360) % 360, s, l };
};

test('ad ribbon: fictional brands only, no green/mint (CA-8), readable contrast', () => {
  const { AD_BRANDS, ADS_HOLD, ADS_WIPE } = SCREENS;
  assert.ok(AD_BRANDS.length >= 6);
  assert.equal(new Set(AD_BRANDS.map((b) => b.name)).size, AD_BRANDS.length, 'unique names');
  const banned = /\b(nba|nike|adidas|jordan|gatorade|pepsi|coca|coke|sprite|state farm|spalding|wilson|2k|kia|toyota|lakers|celtics|warriors|bulls|knicks|nets|spurs|rockets|mavericks|suns|bucks|raptors|clippers|nuggets)\b/i;
  for (const b of AD_BRANDS) {
    if (b.name !== 'HARDWOOD HEAT') assert.ok(!banned.test(`${b.name} ${b.line}`), `${b.name}: real-world name`);
    for (const c of [b.bg, b.fg]) {
      const { h, s, l } = hsl(c);
      assert.ok(!(h >= 75 && h <= 170 && s > 0.25 && l > 0.12 && l < 0.92), `${b.name} ${c}: green/mint`);
    }
    assert.ok(Math.abs(hsl(b.fg).l - hsl(b.bg).l) >= 0.3, `${b.name}: fg/bg contrast`);
  }
  assert.ok(ADS_HOLD >= 5 && ADS_WIPE > 0 && ADS_WIPE < 1);
});
