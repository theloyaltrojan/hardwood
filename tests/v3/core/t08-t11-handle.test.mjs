// GP T8 (Handle Stick), T9 (chain buffer), T10 (pump fake), T11 (shot cancel) on the shared Feel
// Core (shared/handle.js feelFrame — what the server and the Predictor both run), and the same
// inputs through the client Predictor (client/world/predict.js, settings.feel = 2) so a move / fake /
// cancel starts on the input frame itself. FGA counting is the server's (package C) and is checked
// by the server suites once B wires feelFrame; here "no FGA" = no release from the shared flow.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as MV from '../../../shared/movement.js';
import { PAD, MOVES, ANIM, DT } from '../../../shared/constants.js';
import { handler, Rig, rsAt } from './_feel.mjs';
import { readyPredictor, stepP } from './_pred.mjs';

const flick = (rig, deg, n = 3, extra = {}) => { for (let k = 0; k < n; k++) rig.step({ ...extra, ...rsAt(rig.p, deg) }); return rig.step({ ...extra }); };

test('T8 handle-stick: synthetic RS samples → gestures → moves', () => {
  let p = handler(), r = new Rig(p);
  r.run(3); flick(r, -45); r.run(40);
  assert.deepEqual(r.moves(), ['cross'], 'flick FO, hand R → cross');
  assert.equal(p.hand, 'L', 'the crossover puts the ball in the left hand');
  p = handler({ hand: 'L' }); r = new Rig(p);
  r.run(3); flick(r, -45); r.run(40);
  assert.deepEqual(r.moves(), ['cross'], 'the world-mirrored flick with hand L → cross');
  assert.equal(p.hand, 'R');
  // mirrored: the hand-L flick goes to the other side of the court
  p = handler(); r = new Rig(p);
  r.run(3); for (let k = 0; k < 18; k++) r.step(rsAt(p, 90)); r.run(30);
  assert.deepEqual(r.moves(), ['hesihold'], 'hold B 300 ms → hesihold');
  assert.ok(r.log.some((x) => x.g && x.g.type === 'HOLD_END'), 'the release ends the Hesi Hold');
  p = handler(); r = new Rig(p);
  r.run(3); for (let k = 0; k < 15; k++) r.step(rsAt(p, 90 + (k * 220) / 14)); r.run(60);
  assert.deepEqual(r.moves(), ['spin'], '220° in 15 ticks → spin');
  p = handler(); r = new Rig(p);
  r.run(3); flick(r, 180); r.run(50);
  assert.deepEqual(r.moves(), ['stepback'], 'flick K → stepback');
  p = handler(); r = new Rig(p);
  r.run(3); flick(r, -90, 3, { b: PAD.sprint }); r.run(40, { b: PAD.sprint });
  assert.deepEqual(r.moves(), ['btl_esc'], 'RT + flick O → btl_esc');
  // keyboard (digital, GP §3.3): → ↑ ← with 60 ms gaps. The body attacks +x with the ball in the
  // right hand, so world → / ↑ / ← are F / B (ball side, +z… hand-local) / K in turn: the first key
  // starts its move on the press (one-frame response), the completed rotation chains the Twirl.
  p = handler(); r = new Rig(p);
  r.run(3);
  const key = (rx, rz, n) => { for (let k = 0; k < n; k++) r.step({ rx, rz, kd: 1 }); };
  key(1, 0, 4); key(0, 0, 4); key(0, 1, 4); key(0, 0, 4); key(-1, 0, 4); r.run(60);
  assert.equal(r.log.find((x) => x.move)?.seq, r.log[3].seq, 'the first key starts a move on its own frame');
  assert.equal(r.moves().at(-1), 'spin', `keyboard → ↑ ← ends in a Twirl (${r.moves()})`);
  assert.ok(r.log.some((x) => x.g && x.g.type === 'ROTATE' && x.g.full), 'a full digital rotation');
  // Swing Shot: flick K held 150 ms with stickShot on, with the ball
  p = handler(); r = new Rig(p); r.stickShot = true;
  r.run(3); for (let k = 0; k < 12; k++) r.step(rsAt(p, 180));
  assert.ok(r.log.some((x) => x.g && x.g.type === 'SWING_START'), 'SWING_START');
  assert.equal(p.state, 'shoot');
  // rock: opposite lateral flicks within 450 ms while standing → Feel-Out beat
  p = handler(); r = new Rig(p);
  r.run(3); flick(r, 90); r.run(14); flick(r, -90); r.run(30);
  assert.deepEqual(r.moves(), ['hesi', 'sizeup'], `rock → sizeup (${r.moves()})`);
  // the recognizer is plain numbers: save/load replays identically
  const a = new MV.HandleStick(), b = new MV.HandleStick();
  const seq = []; for (let k = 0; k < 40; k++) seq.push([Math.cos(k * 0.4), Math.sin(k * 0.4) * (k % 7 ? 1 : 0.1)]);
  const ga = [], gb = [];
  for (let k = 0; k < 20; k++) a.update(seq[k][0], seq[k][1], k, false, false, { fx: 1, fz: 0 }, 'R', false, true);
  b.load(a.save());
  for (let k = 20; k < 40; k++) { ga.push(JSON.stringify(a.update(seq[k][0], seq[k][1], k, false, false, { fx: 1, fz: 0 }, 'R', false, true))); gb.push(JSON.stringify(b.update(seq[k][0], seq[k][1], k, false, false, { fx: 1, fz: 0 }, 'R', false, true))); }
  assert.deepEqual(ga, gb);
});

test('T8 predictor: the move starts on the input frame of the gesture (hand-local, ball hand from the row)', () => {
  const pred = readyPredictor();
  stepP(pred);
  for (let k = 0; k < 3; k++) stepP(pred, { rx: Math.SQRT1_2, rz: -Math.SQRT1_2 });
  stepP(pred);                                                    // the flick returns: FLICK FO
  assert.equal(pred.state, 'move');
  assert.equal(pred.animKey, ANIM.cross);
  assert.equal(pred.actSeq, pred.seq, 'actSeq = the gesture frame');
  // keyboard: the move starts on the key's own frame
  const k = readyPredictor();
  stepP(k);
  stepP(k, { rx: 0, rz: 1, kd: 1 });
  assert.equal(k.state, 'move', 'keyboard flick → move on the press frame');
  assert.equal(k.actSeq, k.seq);
});

test('T9 chain-buffer: a gesture 120 ms before branchOpen starts exactly at branchOpen; 200 ms before is dropped', () => {
  for (const [early, starts] of [[0.12, true], [0.2, false]]) {
    const p = handler({ x: -6 }), r = new Rig(p);
    r.run(20, { mx: 1 });
    flick(r, -135, 3, { mx: 1 });                                 // KO → btb (branch window ≈ 0.33 s in)
    const mv = p.mv;
    assert.equal(mv.id, 'btb');
    const open = MOVES.btb.branchOpen * mv.dur;
    // the second flick (O → btl) returns when the first move has `early` s left to its branch window
    // the gesture is read on its return frame, after its 3 OUT frames have ticked the move
    const lead = 3;
    while (mv.t + lead * DT < open - early - 1e-9) r.step({ mx: 1 });
    const t0 = mv.t;
    flick(r, -90, 3, { mx: 1 });
    const gAt = r.log.at(-1);
    const lead0 = open - (t0 + lead * DT);
    assert.ok(lead0 <= early + 1e-9 && lead0 > early - DT, `gesture ${(lead0 * 1000).toFixed(0)} ms early`);
    r.run(60, { mx: 1 });
    const second = r.log.find((x) => x.seq > gAt.seq - 1 && x.move && x.move.id !== 'btb');
    if (!starts) { assert.equal(second, undefined, '200 ms early → dropped'); continue; }
    assert.ok(second, '120 ms early → buffered');
    // the buffered move starts on the first frame whose tick reaches branchOpen
    const ticksToOpen = Math.ceil((open - 1e-9) / DT);
    assert.equal(second.move.id, 'btl');
    assert.equal(second.seq, r.log.find((x) => x.move && x.move.id === 'btb').seq + ticksToOpen - 1, 'fires at branchOpen');
  }
});

test('T10 pump-fake: a 100 ms West tap → fake (dribble dead; triple stays triple); 600 ms → jumper release', () => {
  for (const dribble of ['live', 'triple']) {
    const p = handler({ dribble, x: 5 }), r = new Rig(p);
    r.run(3);
    r.step({ b: PAD.shoot, e: [[PAD.shoot, 4]] });
    r.run(5, { b: PAD.shoot });
    r.step({ b: 0, eu: [[PAD.shoot, 0]] });                       // held 6 frames: 100 − 4 ms
    assert.equal(p.state, 'fake');
    assert.equal(p.dribble, dribble === 'triple' ? 'triple' : 'dead');
    assert.ok(!r.log.some((x) => x.release), 'no release → no FGA');
    r.run(30);
    assert.equal(p.state, 'free', 'the fake ends after 0.45 s');
  }
  const p = handler({ x: 5 }), r = new Rig(p);
  r.run(3);
  r.step({ b: PAD.shoot, e: [[PAD.shoot, 2]] });
  r.run(35, { b: PAD.shoot });
  const rel = r.step({ b: 0, eu: [[PAD.shoot, 0]] }).release;
  assert.ok(rel && Math.abs(rel.holdMs - (35 * 1000 / 60 - 2)) < 1e-9, 'a 600 ms hold is a release, timed from the e/eu edges');
  // a second press out of the fake starts the jumper without the dip (ideal − 60)
  const q = handler({ x: 5 }), s = new Rig(q);
  s.run(3); s.step({ b: PAD.shoot }); s.run(3, { b: PAD.shoot }); s.step({ b: 0 });
  assert.equal(q.state, 'fake');
  s.run(4); const st = s.step({ b: PAD.shoot }).shot;
  const fresh = MV.jumperSetup(q, {}, { hx: s.hx, pace: 50 });
  assert.ok(st && Math.abs(st.ideal - (fresh.idealMs - 60)) < 1e-6, 're-press: ideal − 60');
  // predictor: the fake starts on the release frame
  const pred = readyPredictor({ x: 5 });
  stepP(pred); stepP(pred, { b: PAD.shoot, e: [[PAD.shoot, 4]] });
  for (let k = 0; k < 4; k++) stepP(pred, { b: PAD.shoot });
  stepP(pred, { b: 0, eu: [[PAD.shoot, 3]] });
  assert.equal(pred.state, 'fake');
  assert.equal(pred.animKey, ANIM.pump);
  assert.equal(pred.release.view().active, false, 'the Release Bar stops on a pump fake');
});

test('T11 shot-cancel: jumper from a live dribble, flick FO at 250 ms → cross; at 450 ms → ignored', () => {
  for (const [atMs, cancels] of [[250, true], [450, false]]) {
    const p = handler({ x: 5 }), r = new Rig(p);
    r.run(3);
    r.step({ b: PAD.shoot });
    const pressSeq = r.seq;
    // the flick's return (its emission frame) lands at atMs after the press
    const retSeq = pressSeq + Math.round(atMs / (1000 / 60));
    while (r.seq < retSeq - 4) r.step({ b: PAD.shoot });
    for (let k = 0; k < 3; k++) r.step({ b: PAD.shoot, ...rsAt(p, -45) });
    const last = r.step({ b: PAD.shoot });
    if (cancels) {
      assert.ok(last.cancel, `${atMs} ms: cancelled`);
      assert.equal(last.move && last.move.id, 'cross');
      assert.equal(p.dribble, 'live');
      r.run(5, { b: PAD.shoot });
      assert.ok(!r.log.some((x) => x.release), 'no release → no FGA');
    } else {
      assert.ok(!last.cancel && p.state === 'shoot', `${atMs} ms: ignored (state ${p.state})`);
    }
  }
  // predictor: the cancel starts the crossover on the gesture frame
  const pred = readyPredictor({ x: 5 });
  stepP(pred); stepP(pred, { b: PAD.shoot });
  for (let k = 0; k < 8; k++) stepP(pred, { b: PAD.shoot });
  for (let k = 0; k < 3; k++) stepP(pred, { b: PAD.shoot, rx: Math.SQRT1_2, rz: -Math.SQRT1_2 });
  stepP(pred, { b: PAD.shoot });
  assert.equal(pred.state, 'move');
  assert.equal(pred.animKey, ANIM.cross);
  assert.equal(pred.release.view().active, false);
});

// T10 / T11 on the authoritative server (game.js runs the shared Feel Core): a pump fake and a
// cancelled jumper are not attempts (no `release`, FGA unchanged); a held jumper is one.
test('T10/T11 server: pump fake and shot cancel count no FGA; a released jumper counts one', async () => {
  await import('../alias.mjs');
  const { liveRoom, humanOn, park, standAt } = await import('./_sim.mjs');
  const { attackX } = await import('../../../shared/constants.js');
  const FGA = 6;
  const run = (seed, script) => {
    const { g } = liveRoom(seed);
    const h = g.handler();
    const { seat } = humanOn(g, h);
    park(g, [h]);
    const sx = Math.sign(attackX(h.side));
    standAt(h, sx * 8.5, 1, { three: 80, mid: 80 }, h.height);
    h.facing = h.hdg = sx > 0 ? Math.PI / 2 : -Math.PI / 2; h.hand = 'R'; h.dribble = 'live';
    const evs = [];
    const ev0 = g.event.bind(g);
    g.event = (e, so) => { if (e && e.id === h.id) evs.push(e.k); return ev0(e, so); };
    const fga0 = g.persons.get(h.pid).st[FGA];
    for (const inp of script(h)) { g.onInput(seat, { s: seat.recvSeq + 1, mx: 0, mz: 0, rx: 0, rz: 0, b: 0, ...inp }); g.tick(); }
    return { evs, fga: g.persons.get(h.pid).st[FGA] - fga0, h };
  };
  const hold = (n, extra = {}) => Array.from({ length: n }, () => ({ b: PAD.shoot, ...extra }));
  const idle = (n) => Array.from({ length: n }, () => ({}));
  const fake = run(41, () => [...idle(3), { b: PAD.shoot, e: [[PAD.shoot, 4]] }, ...hold(5), { eu: [[PAD.shoot, 2]] }, ...idle(60)]);
  assert.ok(!fake.evs.includes('release'), `pump fake: ${fake.evs}`);
  assert.equal(fake.fga, 0, 'pump fake: no FGA');
  const flick = (h) => { const a = (h.facing || 0); return { rx: Math.round(Math.sin(a - Math.PI / 4) * 20) / 20, rz: Math.round(Math.cos(a - Math.PI / 4) * 20) / 20 }; };
  let fo;
  const cancel = run(42, (h) => { fo = flick(h); return [...idle(3), { b: PAD.shoot, e: [[PAD.shoot, 4]] }, ...hold(10), ...hold(3, fo), ...hold(1), ...hold(20), { eu: [[PAD.shoot, 0]] }, ...idle(60)]; });
  assert.ok(cancel.evs.includes('shotcancel'), `cancel: ${cancel.evs}`);
  assert.ok(!cancel.evs.includes('release'), 'cancel: no release');
  assert.equal(cancel.fga, 0, 'shot cancel: no FGA');
  const shot = run(43, () => [...idle(3), { b: PAD.shoot, e: [[PAD.shoot, 4]] }, ...hold(33), { eu: [[PAD.shoot, 5]] }, ...idle(150)]);
  assert.ok(shot.evs.includes('release'), `jumper: ${shot.evs}`);
  assert.equal(shot.fga, 1, 'a released jumper is one FGA');
});
