// H-1 and the Wave 2 shooting HUD model (client/ui/release.js):
//  - Release Report grade text equals `release.grade` for 50 synthetic events (R12: the server grade wins);
//  - grade bands from (d, w) match GP §8.3 / R12; v2 labels still read in our words;
//  - feedback modes (CA-7): off / mine / simple / full, the 400 ms pressure line, teammates only in Full;
//  - Splash Flash only for the local user's Pure releases;
//  - Release Bar timeline: source priority, live Pocket from `sw`, v2 fallback in ms, tick geometry (CA-9).
import { load } from './_setup.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';

const C = await load('shared/constants.js');
const R = await load('client/ui/release.js');

// deterministic PRNG for the synthetic events
let seed = 12345;
const rnd = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296);
const pick = (a) => a[Math.floor(rnd() * a.length)];

function synthetic(i, id = 3) {
  const w = 6 + rnd() * 50;
  const grade = pick(R.GRADES);
  const p = rnd() * 0.7;
  const d = Math.round((rnd() - 0.5) * 160);
  return { k: 'release', id, kind: pick(['set', 'pullup', 'fade', 'quick']), grade, d, w, p, tier: R.pressureTier(undefined, p).name, pure: grade === 'Pure', three: rnd() < 0.4, ft: false, label: grade, perfect: grade === 'Pure', seq: i };
}

test('H-1 Release Report text equals release.grade for 50 synthetic events (every feedback mode that shows it)', () => {
  for (const feedback of ['mine', 'simple', 'full']) {
    seed = 777;
    for (let i = 0; i < 50; i++) {
      const e = synthetic(i);
      const rep = R.reportFor(e, { meId: 3, mySide: 0, sideOf: () => 0, feedback });
      assert.ok(rep, `report for event ${i}`);
      assert.equal(rep.text, e.grade, `event ${i} (${feedback})`);
      assert.equal(rep.pure, e.grade === 'Pure');
      assert.equal(rep.tone, e.grade === 'Pure' ? 'pure' : /^Slightly/.test(e.grade) ? 'slight' : /^Way/.test(e.grade) ? 'way' : 'off');
    }
  }
});

test('grade bands from (d, w) follow R12 (Pure ≤ w/2, Slightly ≤ +12, Early/Late ≤ +40, else Way)', () => {
  const w = 40;
  const cases = [[0, 'Pure'], [20, 'Pure'], [-20, 'Pure'], [21, 'Slightly Late'], [-32, 'Slightly Early'], [33, 'Late'], [-60, 'Early'],
    [61, 'Way Late'], [-200, 'Way Early']];
  for (const [d, g] of cases) assert.equal(R.gradeFromDelta(d, w), g, `d=${d}`);
  assert.equal(R.GRADE_SLIGHT, C.GP.SHOT.GRADE_SLIGHT);
  assert.equal(R.GRADE_NEAR, C.GP.SHOT.GRADE_NEAR);
  // an event without `grade` is graded from d and w
  const rep = R.reportFor({ k: 'release', id: 1, d: -25, w: 30 }, { meId: 1, feedback: 'mine' });
  assert.equal(rep.text, 'Slightly Early');
});

test('v2 release labels read in our words (Perfect → Pure, Very → Way)', () => {
  const o = { meId: 2, feedback: 'simple' };
  assert.equal(R.reportFor({ k: 'release', id: 2, label: 'Perfect', perfect: true }, o).text, 'Pure');
  assert.equal(R.reportFor({ k: 'release', id: 2, label: 'Very Late' }, o).text, 'Way Late');
  assert.equal(R.reportFor({ k: 'release', id: 2, label: 'Slightly Early' }, o).text, 'Slightly Early');
  assert.equal(R.reportFor({ k: 'release', id: 2, label: 'Slightly Early' }, o).line2, '', 'no pressure data, no second line');
});

test('feedback modes: off hides, mine = grade only, simple adds the pressure line at 400 ms, full adds ms', () => {
  const e = { k: 'release', id: 4, grade: 'Late', d: 31, w: 30, p: 0.153, tier: 'Bothered' };
  assert.equal(R.reportFor(e, { meId: 4, feedback: 'off' }), null);
  assert.equal(R.reportFor(e, { meId: 4, feedback: 'mine' }).line2, '');
  const s = R.reportFor(e, { meId: 4, feedback: 'simple' });
  assert.equal(s.line2, 'Bothered · 15%');
  assert.equal(s.line2At, 400);
  assert.equal(s.until, 1600);
  assert.equal(R.reportFor(e, { meId: 4, feedback: 'full' }).line2, 'Bothered · 15% · +31 ms');
  assert.equal(R.reportFor({ ...e, d: -7 }, { meId: 4, feedback: 'full' }).line2, 'Bothered · 15% · −7 ms');
  // tier from p when the event has no tier name; a numeric tier (ambiguous) is ignored
  assert.equal(R.reportFor({ k: 'release', id: 4, grade: 'Pure', p: 0.45, tier: 2 }, { meId: 4, feedback: 'simple' }).line2, 'Buried · 45%');
  assert.equal(R.reportFor({ k: 'release', id: 4, grade: 'Pure', p: 0.0 }, { meId: 4, feedback: 'simple' }).line2, 'Clean · 0%');
});

test('pressure tiers use GP.PRESSURE cuts and names', () => {
  assert.deepEqual(R.TIER_NAMES, C.GP.PRESSURE.TIER_NAMES);
  const at = (p) => R.pressureTier(undefined, p).name;
  assert.equal(at(0.0), 'Clean'); assert.equal(at(0.029), 'Clean'); assert.equal(at(0.03), 'Brushed');
  assert.equal(at(0.1), 'Bothered'); assert.equal(at(0.25), 'Crowded'); assert.equal(at(0.9), 'Buried');
  assert.equal(R.pressureTier('crowded').name, 'Crowded');
  assert.equal(R.pressureTier(undefined, undefined), null);
});

test('teammates get a report only in Full, and never opponents', () => {
  const side = (id) => (id < 5 ? 0 : 1);
  const e = { k: 'release', id: 2, grade: 'Early', p: 0.05 };
  for (const fb of ['mine', 'simple']) assert.equal(R.reportFor(e, { meId: 0, mySide: 0, sideOf: side, feedback: fb }), null, fb);
  const r = R.reportFor(e, { meId: 0, mySide: 0, sideOf: side, feedback: 'full' });
  assert.equal(r.mine, false); assert.equal(r.text, 'Early');
  assert.equal(R.reportFor({ ...e, id: 7 }, { meId: 0, mySide: 0, sideOf: side, feedback: 'full' }), null, 'opponent');
  assert.equal(R.reportFor(e, { meId: null, mySide: null, sideOf: side, feedback: 'full' }), null, 'spectator');
});

test('Splash Flash: local Pure only, never with feedback off', () => {
  const o = { meId: 1, feedback: 'simple' };
  assert.equal(R.splashFor({ id: 1, grade: 'Pure' }, o), true);
  assert.equal(R.splashFor({ id: 1, grade: 'Slightly Late' }, o), false);
  assert.equal(R.splashFor({ id: 2, grade: 'Pure' }, o), false, 'not mine');
  assert.equal(R.splashFor({ id: 1, grade: 'Pure' }, { ...o, feedback: 'off' }), false);
  assert.equal(R.splashFor({ id: 1, d: 3, w: 10 }, o), true);
  assert.equal(R.splashFor({ id: 1, d: 6, w: 10 }, o), false);
  assert.equal(R.splashFor({ id: 1, label: 'Perfect', perfect: true }, o), true, 'v2');
  // the server's grade wins over a contradicting `pure` flag (R12)
  assert.equal(R.splashFor({ id: 1, grade: 'Late', pure: true }, o), false);
});

test('CA-1: the local ReleaseTimer grade stands in for the server only when it is in sync', () => {
  const r = { active: false, tMs: 572, ideal: 570, w: 38, grade: 'Pure', pure: true, kind: 'set' };
  assert.equal(R.localReleaseEvent(r, 3), null, 'no sync flag → wait for the server');
  const e = R.localReleaseEvent({ ...r, sync: true }, 3);
  assert.equal(e.grade, 'Pure'); assert.equal(e.d, 2); assert.equal(e.id, 3); assert.equal(e.local, true);
  assert.equal(R.localReleaseEvent({ ...r, sync: true, active: true }, 3), null, 'still timing');
});

test('Release Bar timeline: ReleaseTimer first, live Pocket from sw, frames + shotstart, then the v2 meter', () => {
  const me = 6;
  // 1. ReleaseTimer view
  let m = R.meterModel({ r: { active: true, tMs: 300, ideal: 571, w: 38, kind: 'pullup' }, m: { active: true, frames: 10 }, meId: me });
  assert.deepEqual([m.t, m.ideal, m.w, m.kind, m.src], [300, 571, 38, 'pullup', 'timer']);
  // sw narrows the Pocket live (and carries pressure)
  m = R.meterModel({ r: { active: true, tMs: 300, ideal: 571, w: 38 }, sw: [me, 571, 19.1, 0.3], meId: me });
  assert.equal(m.w, 19.1); assert.equal(m.p, 0.3);
  m = R.meterModel({ r: { active: true, tMs: 300, ideal: 571, w: 38 }, sw: [2, 571, 19.1, 0.3], meId: me });
  assert.equal(m.w, 38, 'sw for another shooter is ignored');
  // 2. v2 frame clock + v3 shotstart
  m = R.meterModel({ m: { active: true, frames: 30 }, shot: { ideal: 600, w: 36.8, kind: 'pullup' }, meId: me, v3: true });
  assert.ok(Math.abs(m.t - 500) < 1e-9); assert.equal(m.ideal, 600); assert.equal(m.w, 36.8); assert.equal(m.src, 'frames+v3');
  m = R.meterModel({ m: { active: true, frames: 30 }, meId: me, v3: true });
  assert.equal(m.ideal, C.SHOTS.set.ideal); assert.equal(m.w, C.GP.SHOT.WIDTH);
  m = R.meterModel({ m: { active: true, frames: 30, ft: true }, meId: me, v3: true });
  assert.equal(m.ideal, C.GP.FT.IDEAL); assert.equal(m.w, C.GP.FT.WIDTH); assert.equal(m.ft, true);
  // 3. v2 server: 0.88 of 48 frames, ±0.05 (FT ±0.09) → ms
  m = R.meterModel({ m: { active: true, frames: 42 }, meId: me });
  assert.ok(Math.abs(m.ideal - 0.88 * 48 * 1000 / 60) < 1e-9);
  assert.ok(Math.abs(m.w - 0.1 * 48 * 1000 / 60) < 1e-9);
  assert.equal(m.src, 'frames');
  // a ReleaseTimer view on its first frame (ideal / w not known yet) falls back to the shared defaults
  m = R.meterModel({ r: { active: true, tMs: 5, ideal: 0, w: 0, p: 0.2 }, meId: me });
  assert.deepEqual([m.ideal, m.w, m.p], [C.SHOTS.set.ideal, C.GP.SHOT.WIDTH, 0.2]);
  // nothing active → null
  assert.equal(R.meterModel({ r: { active: false, grade: 'Pure' }, m: { active: false }, meId: me }), null);
});

test('CA-9 Heat Line geometry: ticks start at the ends, meet at the ideal, sit inside the Pocket iff |ideal − t| ≤ w/2', () => {
  const ideal = 560, w = 40, half = 32;
  const gap = R.pocketPx(w, ideal);
  assert.ok(gap >= 2 && gap <= 9);
  assert.equal(R.tickOffset(0, ideal, w, gap, half), half);
  assert.equal(R.tickOffset(ideal, ideal, w, gap, half), 0);
  assert.ok(Math.abs(R.tickOffset(ideal - w / 2, ideal, w, gap, half) - gap) < 1e-9);
  assert.ok(Math.abs(R.tickOffset(ideal + w / 2, ideal, w, gap, half) + gap) < 1e-9);
  let prev = Infinity;
  for (let t = 0; t <= ideal + 300; t += 5) {
    const o = R.tickOffset(t, ideal, w, gap, half);
    assert.ok(o <= prev + 1e-9, `monotonic at ${t}`);
    prev = o;
    const inside = Math.abs(ideal - t) <= w / 2;
    assert.equal(Math.abs(o) <= gap + 1e-9, inside, `pocket rule at t=${t}`);
    assert.ok(o >= -half - 1e-9);
  }
  // a narrower window (defender closing) draws a narrower Pocket, never below 2 px
  assert.ok(R.pocketPx(19, ideal) < R.pocketPx(40, ideal));
  assert.equal(R.pocketPx(6, ideal), 2);
  assert.ok(R.pocketPx(80, 704) <= 9);
});

test('meter families (CA-7): jumpers, finishes and free throws map to their own prefs', () => {
  for (const k of ['set', 'pullup', 'fade', 'quick', 'stepjump', 'hook', 'heave', 'jumper']) assert.equal(R.familyOf(k, false), 'jumper', k);
  for (const k of Object.keys(C.FINISHES)) assert.equal(R.familyOf(k, false), 'finish', k);
  assert.equal(R.familyOf('set', true), 'ft');
  assert.equal(R.familyOf('ft'), 'ft');
});
