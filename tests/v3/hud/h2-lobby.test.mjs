// H-2: the lobby sends `difficulty` 0..5 (six Mindset tiers, R1), 5:00 default quarters (R24),
// the full v3 join.settings (subs, fatigue, pace, rules) and the R25/CA-7 `prefs` object.
import { load } from './_setup.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';

const C = await load('shared/constants.js');
const U = await load('client/ui/util.js');
const L = await load('client/ui/lobby.js');

test('H-2 tier list matches the shared TIERS and defaults to Varsity', () => {
  assert.deepEqual(U.TIER_INFO.map((t) => t.name), C.TIERS);
  assert.equal(U.TIER_INFO.length, 6);
  const st = L.lobbyState({}, null, C.TEAMS.length);
  assert.equal(st.difficulty, C.DEFAULT_TIER);
  assert.equal(C.TIERS[st.difficulty], 'Varsity');
});

test('H-2 quarter default is 5:00 and the choices span 2-12 min', () => {
  const st = L.lobbyState({ quarter: 180, difficulty: 1 }, null, 8); // v2 caller values are ignored
  assert.equal(st.quarter, 300);
  assert.equal(st.difficulty, 2);
  assert.equal(Math.min(...U.QUARTER_CHOICES), 120);
  assert.equal(Math.max(...U.QUARTER_CHOICES), 720);
  assert.ok(U.QUARTER_CHOICES.includes(300));
});

test('H-2 every tier 0..5 round-trips into join.settings.difficulty; out-of-range values clamp', () => {
  for (let d = 0; d < 6; d++) {
    const st = L.lobbyState({}, { v: 3, difficulty: d }, 8);
    const out = L.lobbyOutput(st, { name: 'A', room: 'r' });
    assert.equal(out.settings.difficulty, d);
    assert.equal(out.difficulty, d);
    assert.ok(Number.isInteger(out.settings.difficulty) && out.settings.difficulty >= 0 && out.settings.difficulty <= 5);
  }
  assert.equal(L.lobbyState({}, { v: 3, difficulty: 9 }, 8).difficulty, 5);
  assert.equal(L.lobbyState({}, { v: 3, difficulty: -3 }, 8).difficulty, 0);
  assert.equal(L.lobbyState({}, { v: 2, difficulty: 4 }, 8).difficulty, 2, 'a v2 store is not trusted');
});

test('H-2 join.settings carries subs, fatigue, pace and rules', () => {
  const st = L.lobbyState({ home: 3, away: 5 }, { v: 3, quarter: 480, pace: 70, subs: false, fatigue: false, rules: { eight: false } }, 8);
  const out = L.lobbyOutput(st, { name: 'A', room: 'r' });
  assert.deepEqual(out.settings, {
    home: 3, away: 5, quarter: 480, difficulty: 2, pace: 70, subs: 'off', fatigue: false,
    rules: { eight: false, backcourt: true, three: true, goaltend: true },
  });
  const def = L.lobbyOutput(L.lobbyState({}, null, 8), { name: 'A', room: 'r' }).settings;
  assert.equal(def.subs, 'auto'); assert.equal(def.fatigue, true); assert.equal(def.pace, 50); assert.equal(def.quarter, 300);
  assert.equal(L.paceLabel(20), 'Relaxed'); assert.equal(L.paceLabel(50), 'Standard'); assert.equal(L.paceLabel(90), 'Quick');
});

test('H-2 prefs follow R25 + CA-7 (per-family meter, feedback mode)', () => {
  const out = L.lobbyOutput(L.lobbyState({}, null, 8), { name: 'A', room: 'r' });
  const p = out.prefs;
  for (const k of ['meter', 'feedback', 'stickShot', 'stanceAssist', 'holdAssist', 'autoSwap', 'reel', 'scenes', 'clutter']) assert.ok(k in p, `prefs.${k}`);
  assert.deepEqual(p.meter, { jumper: 'on', finish: 'on', ft: 'on' });
  assert.equal(p.feedback, 'simple');
  assert.equal(p.stanceAssist, C.GP.STANCE.ASSIST_DEFAULT);
  assert.equal(p.holdAssist, 40);
  assert.equal(p.autoSwap, false);
  // legacy meter strings still parse (CA-7)
  assert.deepEqual(U.normalizeMeterPref('off'), { jumper: 'off', finish: 'off', ft: 'off' });
  assert.deepEqual(U.normalizeMeterPref('ft-only'), { jumper: 'off', finish: 'off', ft: 'on' });
  assert.deepEqual(U.normalizeMeterPref('on'), { jumper: 'on', finish: 'on', ft: 'on' });
  const st = L.lobbyState({}, { v: 3, meter: { jumper: 'off', finish: 'on', ft: 'off' }, feedback: 'full' }, 8);
  const o2 = L.lobbyOutput(st, { name: 'A', room: 'r', storedPrefs: { reel: 2, scenes: 'quick', clutter: 'cinematic', stanceAssist: 'x' } });
  assert.deepEqual(o2.prefs.meter, { jumper: 'off', finish: 'on', ft: 'off' });
  assert.equal(o2.prefs.feedback, 'full');
  assert.equal(o2.prefs.reel, 2); assert.equal(o2.prefs.scenes, 'quick'); assert.equal(o2.prefs.clutter, 'cinematic');
  assert.equal(o2.prefs.stanceAssist, C.GP.STANCE.ASSIST_DEFAULT, 'wrong-typed stored values are ignored');
  assert.equal(L.lobbyState({}, { v: 3, feedback: 'loud' }, 8).feedback, 'simple');
});

test('H-2 graphics picker keeps the Chromebook/Lite path', () => {
  assert.equal(L.lobbyOutput(L.lobbyState({ gfx: 'chromebook' }, null, 8), {}).gfx, 'lite');
  assert.equal(L.lobbyOutput(L.lobbyState({ gfx: 'lite' }, null, 8), {}).gfx, 'lite');
  assert.equal(L.lobbyOutput(L.lobbyState({ gfx: 'auto' }, null, 8), {}).gfx, 'auto');
  assert.equal(L.lobbyOutput(L.lobbyState({ gfx: 1 }, null, 8), { gfxNumeric: true }).gfx, 1);
});
