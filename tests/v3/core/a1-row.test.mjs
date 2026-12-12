// A-1: decodeRow(encodeRow(b)) round-trips all 18 fields; v2 rows still decode.
import test from 'node:test';
import assert from 'node:assert/strict';
import { encodeRow, decodeRow, ROW, ROW_LEN, ANIM, ANIM_KEYS, FLAG, PSTATE } from '../../../shared/constants.js';
import { makeRng } from '../_rng.mjs';

test('A-1 row v3 round-trips every field (500 random bodies)', () => {
  const r = makeRng(7);
  const keys = Object.keys(ROW);
  assert.equal(keys.length, ROW_LEN);
  for (let n = 0; n < 500; n++) {
    const b = {
      id: r.int(1, 10), x: r.range(-14, 14), z: r.range(-7.5, 7.5), y: r.range(0, 1.2), vx: r.range(-9, 9), vz: r.range(-9, 9),
      facing: r.range(-Math.PI, Math.PI), pstate: r.int(0, PSTATE.length - 1), gas: r(), shotMs: r.int(0, 1200),
      lastSeq: r.int(0, 2 ** 31), animU: r(), animKey: r.int(0, ANIM_KEYS.length - 1), flags: r.int(0, (1 << 22) - 1),
      animSeq: r.int(0, 255), burst: r.int(0, 3), energy: r.int(0, 100), actSeq: r.int(0, 2 ** 31),
    };
    const row = encodeRow(b);
    assert.equal(row.length, ROW_LEN);
    const d = decodeRow(row);
    for (const k of keys) {
      const tol = k === 'animU' ? 5e-4 : ['x', 'z', 'y', 'vx', 'vz', 'facing', 'gas'].includes(k) ? 5e-3 : 0;
      assert.ok(Math.abs(d[k] - b[k]) <= tol + 1e-12, `${k}: ${b[k]} → ${d[k]}`);
    }
    // encoding is stable: re-encoding the decoded row gives the same array
    assert.deepEqual(encodeRow(d), row);
  }
});

test('A-1 encodeRow accepts names for pstate and animKey and masks flags', () => {
  const row = encodeRow({ id: 3, pstate: 'shoot', animKey: 'jumper', flags: FLAG.gas | (1 << 30), animSeq: 300 });
  const d = decodeRow(row);
  assert.equal(PSTATE[d.pstate], 'shoot');
  assert.equal(d.animKey, ANIM.jumper);
  assert.equal(d.flags, FLAG.gas);
  assert.equal(d.animSeq, 300 & 255);
});

test('A-1 decodeRow reads a v2 13-field row', () => {
  const v2 = [4, 1.5, -2, 0, 3, 0, 1.57, 1, 0.8, 30, 77, 0.25, 1]; // act 1 = jumpshot
  const d = decodeRow(v2);
  assert.equal(d.id, 4); assert.equal(d.gas, 0.8); assert.equal(d.lastSeq, 77);
  assert.equal(d.shotMs, 500);
  assert.equal(d.animKey, ANIM.jumper);
  assert.equal(d.burst, 3); assert.equal(d.energy, 100);
});
