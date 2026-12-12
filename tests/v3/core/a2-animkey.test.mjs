// A-2: animKeyFor covers every MOVES / SHOTS / FINISHES / PASSES id (no 'none' for a valid action),
// and the v2 fallback maps every v2 action.
import test from 'node:test';
import assert from 'node:assert/strict';
import { animKeyFor, MOVES, SHOTS, FINISHES, PASSES, ANIM, ANIM_KEYS, ACTIONS } from '../../../shared/constants.js';

const fams = [['move', MOVES], ['shot', SHOTS], ['finish', FINISHES], ['pass', PASSES]];

for (const [fam, table] of fams) {
  test(`A-2 animKeyFor covers every ${fam} id`, () => {
    for (const id of Object.keys(table)) {
      if (table[id].flagOnly) continue; // e.g. armbar: a flag, not a clip
      const k = animKeyFor({ fam, id });
      assert.ok(k > 0 && k < ANIM_KEYS.length, `${fam}.${id} → ${k}`);
    }
  });
}

test('A-2 v2 fallback: every v2 action maps to a real key', () => {
  for (const a of ACTIONS) {
    const k = animKeyFor({ act: ACTIONS.indexOf(a), state: 'free' });
    if (a === 'none') assert.equal(k, ANIM.none);
    else assert.ok(k > 0, `${a} → ${k}`);
  }
  assert.equal(animKeyFor({ act: 'jumpshot', variant: 'hook' }), ANIM.hook);
  assert.equal(animKeyFor({ act: 0, state: 'stumble' }), ANIM.drop);
  assert.equal(animKeyFor({ animKey: 17 }), 17);
});
