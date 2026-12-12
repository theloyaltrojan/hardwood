// Bot Handle Stick and Clean Release mechanics (AI §3 principle 1, GP §7.2–7.3, §8.3, §17.1):
// every move gesture a bot plays is read by the shared Handle Stick recognizer (package A) as that
// move, for both ball hands and any attack direction; and bot releases land at ideal + N(0, σ_tier).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { HandleStick, moveFor } from '../../shared/handle.js';
import { PAD, attackX } from '../../shared/constants.js';
import { gestureFor, startGesture, playGesture } from '../../server/ai/handle.js';
import { releaseMs, newAI } from '../../server/bots.js';
import { tierProfile } from '../../server/ai/tune.js';
import { mulberry32 } from '../../shared/movement.js';

// Play bot move `id` through a fresh recognizer; returns {id: recognized move, sign: latSign hint}.
function playThrough(id, sign, hand, side, x, z, spd = 2.5) {
  const p = { x, z, side, hand, ai: newAI(), vx: 0, vz: 0 };
  const hs = new HandleStick();
  startGesture(p, gestureFor(id, sign, true));
  const fx0 = attackX(side) - x, fz0 = -z, fl = Math.hypot(fx0, fz0);
  const out = { mx: 0, mz: 0, rx: 0, rz: 0, b: 0 };
  // a few rest frames first (the stick starts centred), then the gesture, then rest
  for (let i = 0; i < 40; i++) {
    out.rx = 0; out.rz = 0; out.b = 0; out.mx = 0; out.mz = 0;
    if (i >= 3) playGesture(p, out);
    const g = hs.update(out.rx, out.rz, i, (out.b & PAD.sprint) !== 0, false, { fx: fx0 / fl, fz: fz0 / fl }, hand, false, true);
    if (g && g.type !== 'HOLD_END') {
      const mv = moveFor(g, { sprint: (out.b & PAD.sprint) !== 0, spd, dribble: 'live' });
      if (mv) return { id: mv, g };
    }
  }
  return { id: null };
}

const POS = [[-4, 2.5, 0], [3, -5, 1], [-8, 0, 0], [6.5, 4, 1]];
for (const hand of ['R', 'L']) {
  test(`bot gestures read as the intended move (${hand} hand)`, () => {
    for (const [x, z, side] of POS) {
      for (const id of ['hesi', 'inout', 'cross', 'btl', 'btb', 'stepback', 'halfspin', 'spin', 'cross_esc', 'hesi_esc', 'btl_esc', 'spin_esc', 'inout_esc']) {
        const r = playThrough(id, -1, hand, side, x, z);
        assert.equal(r.id, id, `${id} at (${x},${z}) side ${side} hand ${hand} → ${r.id}`);
      }
      // snatch: RT + K at speed
      assert.equal(playThrough('snatch', 0, hand, side, x, z, 4.5).id, 'snatch');
    }
  });
  test(`spin direction matches the bot's sign (${hand} hand)`, () => {
    for (const [x, z, side] of POS) for (const id of ['spin', 'halfspin']) for (const sign of [-1, 1]) {
      const r = playThrough(id, sign, hand, side, x, z);
      assert.equal(r.id, id);
      // rotSign: ended on the ball side → move toward the ball hand (latSign −1); sign −1 = off hand
      const latSign = r.g.endSide === 1 ? -1 : 1;
      assert.equal(latSign, sign < 0 ? 1 : -1, `${id} sign ${sign} → endSide ${r.g.endSide}`);
    }
  });
}

test('bot release timing: mean ≈ ideal, σ = tier σ (Release Sharpness 50)', () => {
  for (const tier of [0, 2, 5]) {
    const prof = tierProfile(tier);
    const rng = mulberry32(1234 + tier);
    for (const [kind, sig] of [['jumper', prof.sigJumper], ['ft', prof.sigFt], ['finish', prof.sigFinish]]) {
      const n = 4000, xs = [];
      for (let i = 0; i < n; i++) xs.push(releaseMs(prof, rng, 600, kind));
      const m = xs.reduce((a, b) => a + b, 0) / n;
      const sd = Math.sqrt(xs.reduce((a, b) => a + (b - m) ** 2, 0) / n);
      assert.ok(Math.abs(m - 600) < 3 * sig / Math.sqrt(n) + 1, `tier ${tier} ${kind} mean ${m}`);
      assert.ok(Math.abs(sd - sig) / sig < 0.06, `tier ${tier} ${kind} sd ${sd} vs ${sig}`);
    }
  }
});
