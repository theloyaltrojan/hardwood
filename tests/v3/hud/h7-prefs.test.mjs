// CA-7 shooting prefs in game: the P panel markup reflects the HUD settings, and an in-game change is
// written back to the lobby store so the next lobby (and its join.prefs) carry it.
import { load } from './_setup.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';

const mem = new Map();
globalThis.localStorage = {
  getItem: (k) => (mem.has(k) ? mem.get(k) : null),
  setItem: (k, v) => mem.set(k, String(v)),
  removeItem: (k) => mem.delete(k),
};

const L = await load('client/ui/lobby.js');
const P = await load('client/ui/panels.js');

test('saveLobbyPrefs → lobbyState → lobbyOutput round trip (meter per family + feedback)', () => {
  mem.clear();
  L.saveLobbyPrefs({ meter: { jumper: 'off', finish: 'on', ft: 'on' }, feedback: 'full' });
  const st = L.lobbyState({}, JSON.parse(localStorage.getItem('hh-lobby-v3')));
  assert.deepEqual(st.meter, { jumper: 'off', finish: 'on', ft: 'on' });
  assert.equal(st.feedback, 'full');
  const out = L.lobbyOutput(st, { name: 'x', room: 'r' });
  assert.deepEqual(out.prefs.meter, { jumper: 'off', finish: 'on', ft: 'on' });
  assert.equal(out.prefs.feedback, 'full');
  // legacy strings still parse; bad feedback is ignored and other lobby fields survive
  L.saveLobbyPrefs({ meter: 'ft-only', feedback: 'loud' });
  const sv = JSON.parse(localStorage.getItem('hh-lobby-v3'));
  assert.deepEqual(sv.meter, { jumper: 'off', finish: 'off', ft: 'on' });
  assert.equal(sv.feedback, 'full');
  assert.equal(sv.v, 3);
});

test('saveLobbyPrefs keeps the rest of the stored lobby settings', () => {
  mem.clear();
  localStorage.setItem('hh-lobby-v3', JSON.stringify({ v: 3, quarter: 480, difficulty: 4, pace: 70 }));
  L.saveLobbyPrefs({ feedback: 'mine' });
  const st = L.lobbyState({}, JSON.parse(localStorage.getItem('hh-lobby-v3')));
  assert.equal(st.quarter, 480); assert.equal(st.difficulty, 4); assert.equal(st.pace, 70); assert.equal(st.feedback, 'mine');
});

test('P panel shows the current meter, Release Report and clutter choices', () => {
  const html = P.presentationPanelHTML({
    hud: { meter: { jumper: 'on', finish: 'off', ft: 'on' }, feedback: 'mine', clutter: 'competitive' },
    clutter: ['full', 'competitive', 'cinematic'], feedback: L.FEEDBACK_OPTS, gasUI: false,
  });
  const on = [...html.matchAll(/data-act="(\w+)" data-v="([\w-]+)" class="on"/g)].map((m) => `${m[1]}:${m[2]}`);
  assert.deepEqual(on.sort(), ['clutter:competitive', 'feedback:mine', 'meter:ft', 'meter:jumper'].sort());
  assert.match(html, /data-act="meter" data-v="finish" class=""[^>]*><b>Finishes<\/b><small>Hidden<\/small>/);
  assert.match(html, /data-act="gasui"[^>]*class=""/);
  for (const [v] of L.FEEDBACK_OPTS) assert.match(html, new RegExp(`data-act="feedback" data-v="${v}"`));
});
