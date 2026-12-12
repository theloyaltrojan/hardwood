// CourtMarks (CAM §7.1–7.3, R26, CA-8, CA-9): Footprint Marker with Burst diamonds and the Gas arc,
// other-human brackets, Pressure dashes, stance arc, Board Read chevrons, Assignment Pointer and Tag
// glyphs. Logic and data rules run in Node; the rendered shapes are checked in the browser suite
// (tests/v3/camera/browser/cb-suite.js cbMarks).
import test from 'node:test';
import assert from 'node:assert/strict';
import { THREE, makeCams, baseCtx, sim, DT } from './_cam.mjs';

const CM = await import('../../../client/world/courtmarks.js');
const { CourtMarks, MARK, MARK_COLORS, MARK_PALETTE, GLYPH_LABELS } = CM;

function rig(opts) {
  const scene = new THREE.Scene();
  const gfx = { reflection: { hidden: [] }, renderer: null };
  const marks = new CourtMarks(scene, gfx, opts);
  return { scene, gfx, marks };
}
const step = (marks, seconds, ctx) => { const n = Math.round(seconds / DT); for (let i = 0; i < n; i++) marks.update(DT, typeof ctx === 'function' ? ctx(i * DT) : ctx); };
const me = (o = {}) => ({ x: 2, z: 1, facing: 0.7, hasBall: false, ...o });
const hueOf = (hex) => {
  const c = new THREE.Color(hex); const hsl = {}; c.getHSL(hsl, THREE.SRGBColorSpace); return { h: hsl.h * 360, s: hsl.s };
};

test('CourtMarks builds four decal/billboard draws, kept out of the reflection, never writing depth', () => {
  const { scene, gfx, marks } = rig();
  assert.equal(marks.group.parent, scene);
  assert.ok(gfx.reflection.hidden.includes(marks.group), 'excluded from the planar reflection');
  assert.equal(marks.group.children.length, 4, 'Footprint, other humans, Assignment Pointer, Tag glyphs');
  for (const m of marks.group.children) {
    assert.equal(m.material.depthWrite, false, `${m.name} depthWrite`);
    assert.ok(m.renderOrder >= 3, `${m.name} renderOrder`);
    assert.equal(m.material.transparent, true);
  }
  // all four can be visible at once: at most 4 draw calls
  step(marks, 0.5, {
    me: me({ hasBall: true }), burst: 3, gas: 0.4, others: [{ x: 5, z: 0, facing: 0, color: '#1f3a93' }],
    defending: true, assignOn: true, assignTarget: { x: 8, z: 3 },
    glyphs: { device: 'kb', handler: true, mates: [1, 2, 3, 4].map((i) => ({ id: i + 10, slot: i, x: i, y: 0, z: 2, height: 2 })) },
  });
  assert.equal(marks.debug().drawCalls, 4);
  marks.dispose();
  assert.equal(marks.group.parent, null);
  assert.ok(!gfx.reflection.hidden.includes(marks.group));
});

test('Footprint: follows the user and his facing; opacity pulses 0.75–0.90 at 0.8 Hz, a steady 0.95 with the ball', () => {
  const { marks } = rig();
  const alphas = [];
  step(marks, 0.2, { me: me() });
  step(marks, 2.5, (t) => { alphas.push(marks.debug().alpha); return { me: me() }; });
  assert.ok(marks.foot.visible);
  assert.deepEqual([marks.foot.position.x, marks.foot.position.z], [2, 1]);
  assert.ok(Math.abs(marks.foot.rotation.y - 0.7) < 1e-9, 'rotated to facing');
  const lo = Math.min(...alphas), hi = Math.max(...alphas);
  assert.ok(lo >= 0.749 && lo <= 0.77 && hi >= 0.88 && hi <= 0.901, `pulse ${lo.toFixed(3)}–${hi.toFixed(3)}`);
  // period: count rising crossings of the midpoint over 2.5 s → 2 cycles at 0.8 Hz
  let ups = 0; for (let i = 1; i < alphas.length; i++) if (alphas[i - 1] < 0.825 && alphas[i] >= 0.825) ups++;
  assert.ok(ups === 2, `0.8 Hz → 2 rising crossings in 2.5 s, got ${ups}`);
  step(marks, 0.5, { me: me({ hasBall: true }) });
  assert.equal(marks.debug().alpha, 0.95);
  step(marks, 0.3, { me: null });
  assert.equal(marks.foot.visible, false, 'no user → no marker');
});

test('Burst diamonds: lit = charges left; a spent one fades to 15% over 120 ms; hidden without data', () => {
  const { marks } = rig();
  step(marks, 0.3, { me: me() });
  assert.deepEqual(marks.debug().pips, [0, 0, 0], 'no `burst` field → hidden');
  step(marks, 0.3, { me: me(), burst: 3 });
  assert.deepEqual(marks.debug().pips, [1, 1, 1]);
  step(marks, 0.06, { me: me(), burst: 2 });
  const mid = marks.debug().pips[2];
  assert.ok(mid > 0.4 && mid < 0.7, `half-way through the fade: ${mid}`);
  step(marks, 0.07, { me: me(), burst: 2 });
  assert.deepEqual(marks.debug().pips, [1, 1, 0.15]);
  // refilled on the shot-clock reset
  step(marks, 0.2, { me: me(), burst: 3 });
  assert.deepEqual(marks.debug().pips, [1, 1, 1]);
  // event-only data (seat `burst{id, n}`) also drives the pips
  const r2 = rig(); r2.marks.update(DT, { meId: 4, me: me() });
  r2.marks.onEvent({ k: 'burst', id: 4, n: 1 });
  step(r2.marks, 0.3, { meId: 4, me: me() });
  assert.deepEqual(r2.marks.debug().pips, [1, 0.15, 0.15]);
});

test('Gas arc: shows below 0.60 or while sprinting, fades over 200 ms, amber → red below 0.30', () => {
  const { marks } = rig();
  step(marks, 0.5, { me: me(), gas: 0.8 });
  assert.equal(marks.debug().gasA, 0, 'full tank, walking: hidden');
  step(marks, 0.1, { me: me(), gas: 0.8, sprinting: true });
  const half = marks.debug().gasA;
  assert.ok(half > 0.3 && half < 0.6, `fading in over 200 ms (${half})`);
  step(marks, 0.15, { me: me(), gas: 0.8, sprinting: true });
  assert.ok(marks.debug().gasA > 0.9);
  assert.equal(marks.debug().gas, 0.8, 'length = gas fraction');
  step(marks, 0.3, { me: me(), gas: 0.5 });
  assert.ok(marks.debug().gasA > 0.9, 'below 0.60: visible without sprint');
  assert.equal(marks.debug().gasCol, new THREE.Color(MARK_COLORS.amber).getHexString().replace(/^/, '#'));
  step(marks, 0.1, { me: me(), gas: 0.2 });
  assert.equal(marks.debug().gasCol, new THREE.Color(MARK_PALETTE.gasRed).getHexString().replace(/^/, '#'));
  // energy 0..100 is accepted when gas is absent
  const r2 = rig(); step(r2.marks, 0.4, { me: me(), energy: 45 });
  assert.equal(r2.marks.debug().gas, 0.45);
});

test('Pressure dashes on the local shooter: live tier while the shot is held, the release tier for 0.7 s after', () => {
  const { marks } = rig();
  step(marks, 0.3, { me: me(), shooting: true, pressureTier: 3 });
  assert.equal(marks.debug().pressTier, 3);
  assert.ok(marks.debug().pressA > 0.85);
  step(marks, 0.6, { me: me(), shooting: false });
  assert.ok(marks.debug().pressA > 0.85, 'holds after release');
  step(marks, 0.4, { me: me() });
  assert.equal(marks.debug().pressA, 0);
  // Pressure Score → tier mapping (Clean < 0.03, Brushed, Bothered, Crowded, Buried > 0.40)
  assert.deepEqual([0, 0.05, 0.15, 0.3, 0.6].map(CM.tierOfPressure), [0, 1, 2, 3, 4]);
  // the server's release event (tier) for the local seat
  marks.update(DT, { meId: 3, me: me() });
  marks.onEvent({ k: 'release', id: 3, tier: 4, ft: false });
  step(marks, 0.2, { meId: 3, me: me() });
  assert.equal(marks.debug().pressTier, 4);
  marks.onEvent({ k: 'release', id: 9, tier: 1 });
  step(marks, 0.05, { meId: 3, me: me() });
  assert.equal(marks.debug().pressTier, 4, 'someone else\'s release does not draw on the user');
});

test('Stance arc: subtle (35%) and only for a defender in Lockstance', () => {
  const { marks } = rig();
  step(marks, 0.4, { me: me(), stance: true });
  assert.equal(marks.debug().stanceA, MARK.stanceAlpha);
  step(marks, 0.4, { me: me({ hasBall: true }), stance: true });
  assert.equal(marks.debug().stanceA, 0);
});

test('Board Read (CA-8): two amber chevrons slide inward 0.8 → 0.3 m over 150 ms, then fade; a miss shows nothing', () => {
  const { marks } = rig();
  marks.update(DT, { meId: 5, me: me() });
  marks.onEvent({ k: 'boardread', id: 5, q: 'miss' });
  step(marks, 0.05, { meId: 5, me: me() });
  assert.equal(marks.debug().boardA, 0);
  marks.onEvent({ k: 'boardread', id: 5, q: 'perfect' });
  step(marks, 0.05, { meId: 5, me: me() });
  const r0 = marks.debug().boardR;
  assert.ok(r0 < 0.8 && r0 > 0.3, `sliding (${r0})`);
  step(marks, 0.12, { meId: 5, me: me() });
  assert.equal(marks.debug().boardR, 0.3);
  assert.ok(marks.debug().boardA > 0.9);
  step(marks, 0.5, { meId: 5, me: me() });
  assert.equal(marks.debug().boardA, 0, 'gone after slide + hold + fade');
  assert.equal(MARK_PALETTE.board, MARK_COLORS.amber);
});

test('Other humans get the brackets only, team glow at 45%; bots are never passed in', () => {
  const { marks } = rig();
  step(marks, 0.1, { me: me(), others: [{ x: 4, z: -2, facing: 1, color: '#e8590c' }, { x: -3, z: 2, facing: 0, color: 0x1f3a93 }, { x: NaN, z: 0 }] });
  assert.equal(marks.debug().others, 2);
  assert.ok(Math.abs(marks.otherCol.getW(0) - MARK.otherAlpha) < 1e-6);
  const m = new THREE.Matrix4(); marks.others.getMatrixAt(0, m);
  const p = new THREE.Vector3().setFromMatrixPosition(m);
  assert.deepEqual([p.x, p.z], [4, -2]);
});

test('Assignment Pointer: 1.5 s when the team turns to defense, and while > 4 m from the man for > 1.5 s; off by default above JV', () => {
  const { marks } = rig();
  const base = { me: me({ x: 0, z: 0 }), assignTarget: { x: 6, z: 0 }, assignOn: true };
  step(marks, 0.3, { ...base, defending: false });
  assert.equal(marks.debug().pointer, 0);
  step(marks, 0.3, { ...base, defending: true });
  assert.ok(marks.debug().pointer > 0.5, 'shown on the switch to defense');
  step(marks, 1.4, { ...base, defending: true, assignTarget: { x: 2, z: 0 } });
  assert.equal(marks.debug().pointer, 0, 'gone after 1.5 s when close');
  step(marks, 1.2, { ...base, defending: true });
  assert.equal(marks.debug().pointer, 0, 'far for < 1.5 s: still hidden');
  step(marks, 0.6, { ...base, defending: true });
  assert.ok(marks.debug().pointer > 0.5, 'far for > 1.5 s: shown');
  // assign events resolve the man through ctx.bodies
  const r2 = rig();
  r2.marks.update(DT, { meId: 2, me: me() });
  r2.marks.onEvent({ k: 'assign', id: 2, man: 8 });
  step(r2.marks, 0.4, { meId: 2, me: me({ x: 0, z: 0 }), defending: true, assignOn: true, bodies: [{ id: 8, x: -5, z: 3 }] });
  assert.ok(r2.marks.debug().pointer > 0.5);
  // default (no assignOn, difficulty ≥ Varsity): off; the Presentation option overrides
  const r3 = rig();
  step(r3.marks, 0.4, { me: me({ x: 0, z: 0 }), defending: true, assignTarget: { x: 6, z: 0 } });
  assert.equal(r3.marks.debug().pointer, 0);
  r3.marks.setOptions({ assign: true });
  step(r3.marks, 2.0, { me: me({ x: 0, z: 0 }), defending: true, assignTarget: { x: 6, z: 0 } });
  assert.ok(r3.marks.debug().pointer > 0.5);
});

test('Tag glyphs: icon order by slot skipping the user; keyboard 1–4 at 55% for the handler, flash 100% for 400 ms; pad A B X Y only while RB is held, pop 0.7 → 1 in 120 ms; hidden while shooting', () => {
  const { marks } = rig();
  const mates = [{ id: 1, slot: 0 }, { id: 3, slot: 2 }, { id: 2, slot: 1 }, { id: 5, slot: 4 }, { id: 4, slot: 3 }].map((m) => ({ ...m, x: m.slot, y: 0, z: 0, height: 2 }));
  const ctx = (o = {}) => ({ meId: 2, me: me(), glyphs: { device: 'kb', handler: true, mates, ...o } });
  step(marks, 0.3, ctx());
  let d = marks.debug();
  assert.equal(d.glyphs, 4);
  assert.deepEqual(d.glyphLabels, GLYPH_LABELS.kb);
  // slot order skipping id 2 (the user): ids 1, 3, 4, 5 → glyph heights at x = slot
  const xs = [0, 1, 2, 3].map((i) => { const m = new THREE.Matrix4(); marks.glyphs.getMatrixAt(i, m); return new THREE.Vector3().setFromMatrixPosition(m); });
  assert.deepEqual(xs.map((v) => v.x), [0, 2, 3, 4]);
  assert.ok(xs.every((v) => Math.abs(v.y - (2 + MARK.glyph.above)) < 1e-5), '0.35 m above the head');
  assert.deepEqual(d.glyphA, [0.55, 0.55, 0.55, 0.55]);
  marks.pulse('tag', 1);
  step(marks, 0.2, ctx());
  assert.equal(marks.debug().glyphA[1], 1, 'digit press flashes to 100%');
  step(marks, 0.35, ctx());
  assert.equal(marks.debug().glyphA[1], 0.55, 'back to 55% after 400 ms');
  step(marks, 0.3, ctx({ handler: false }));
  assert.equal(marks.debug().glyphs, 0, 'keyboard: only while the user has the ball');
  // pad: RB held → A B X Y pop in within 80 ms, scale 0.7 → 1 over 120 ms
  step(marks, 0.3, ctx({ device: 'pad', mod: false }));
  assert.equal(marks.debug().glyphs, 0);
  step(marks, 2 * DT, ctx({ device: 'pad', mod: true }));
  d = marks.debug();
  assert.equal(d.glyphs, 4, 'visible within 2 frames (≤ 80 ms) of RB');
  assert.ok(d.glyphScale[0] > 0.7 && d.glyphScale[0] < 0.95, `popping (${d.glyphScale[0]})`);
  step(marks, 0.12, ctx({ device: 'pad', mod: true }));
  d = marks.debug();
  assert.deepEqual(d.glyphLabels, GLYPH_LABELS.pad);
  assert.equal(d.glyphScale[0], 1);
  assert.equal(d.glyphA[0], 1);
  step(marks, 0.3, { ...ctx({ device: 'pad', mod: true }), shooting: true });
  assert.equal(marks.debug().glyphs, 0, 'hidden while the Release Bar is up');
});

test('Every mark hides under MOMENT / SCENE / REPLAY and with the Presentation option off', () => {
  const { marks } = rig();
  for (const layer of ['MOMENT', 'SCENE', 'REPLAY']) {
    step(marks, 0.2, { me: me(), layer });
    assert.equal(marks.group.visible, false, layer);
  }
  step(marks, 0.2, { me: me(), layer: 'LINE' });
  assert.equal(marks.group.visible, true);
  marks.setOptions({ visible: false });
  step(marks, 0.1, { me: me() });
  assert.equal(marks.group.visible, false);
  marks.setOptions({ visible: true, color: 'violet', size: 130 });
  step(marks, 0.1, { me: me() });
  assert.equal(marks.debug().color, MARK_COLORS.violet);
  assert.equal(marks.debug().size, 1.3);
});

test('CA-8 / CA-9: no green or mint anywhere in CourtMarks; the Footprint is two 70° brackets, not a ring with a pointer', () => {
  const all = [...Object.values(MARK_COLORS), ...Object.entries(MARK_PALETTE).flatMap(([k, v]) => (Array.isArray(v) ? v : [v]))];
  for (const hex of all) {
    const { h, s } = hueOf(hex);
    assert.ok(s < 0.2 || h < 75 || h > 175, `${hex} hue ${h.toFixed(0)}° is in the forbidden 75–175° band`);
  }
  assert.deepEqual(Object.keys(MARK_COLORS), ['amber', 'violet', 'ice', 'rose']);
  // two brackets at ±50° spanning 70° each: 140° of the inner circle, a 30° front gap for the chevron
  assert.equal(MARK.bracketAt, 50); assert.equal(MARK.bracketHalf * 2, 70);
  const cover = 2 * (MARK.bracketHalf * 2), frontGap = 2 * (MARK.bracketAt - MARK.bracketHalf);
  assert.ok(cover <= 140 && frontGap === 30, `inner coverage ${cover}°, front gap ${frontGap}°`);
  // Burst diamonds behind the feet, the Gas arc on the left
  assert.deepEqual(MARK.pipAngles, [150, 180, 210]);
  assert.equal(MARK.gasCentre, -90);
});

test('CameraDirector glue: attachMarks → updated after the pose every frame with the layer; events forwarded; fallback follows ctx.me', () => {
  const { camera, cams } = makeCams();
  const { marks } = rig();
  cams.attachMarks(marks);
  const ctx = baseCtx({ me: { x: 3, y: 0, z: -1 } });
  sim(cams, 1, () => ctx);
  assert.ok(marks.foot.visible, 'fallback ctx from ctx.me');
  assert.deepEqual([marks.foot.position.x, marks.foot.position.z], [3, -1]);
  assert.ok(Math.abs(marks.foot.rotation.y - Math.PI / 2) < 1e-9, 'faces the attacked basket (+x) without facing data');
  // explicit ctx.marks wins, and the director stamps its layer
  ctx.marks = { meId: 6, me: { x: -2, z: 2, facing: 0, hasBall: true }, burst: 3 };
  sim(cams, 0.3, () => ctx);
  assert.equal(ctx.marks.layer, 'RIG');
  assert.deepEqual([marks.foot.position.x, marks.foot.position.z], [-2, 2]);
  cams.onEvent({ k: 'boardread', id: 6, q: 'good' }, () => 0);
  sim(cams, 0.1, () => ctx);
  assert.ok(marks.debug().boardA > 0, 'event forwarded');
  // a pushed REPLAY layer hides the marks
  cams.push('REPLAY', { pose(dt, out) { out.pos.set(0, 3, 10); out.look.set(0, 1, 0); out.fov = 40; return out; } });
  sim(cams, 0.1, () => ctx);
  assert.equal(marks.group.visible, false);
  cams.pop('REPLAY');
  sim(cams, 0.1, () => ctx);
  assert.equal(marks.group.visible, true);
  assert.ok(cams.marksMs >= 0);
});
