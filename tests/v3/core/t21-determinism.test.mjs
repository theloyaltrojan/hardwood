// GP T21: the client Predictor and the authoritative server run the same shared sim. 600 scripted
// inputs through a live seeded room (server/game.js) and through client/world/predict.js fed by the
// room's real snapshots with 6 ticks of downstream latency (so every frame is a rewind + replay of
// unacknowledged inputs). Positions must agree within 1e-9 on every frame; predicted action starts
// (input seq + ANIM key) must equal the server's actSeq / animKey.
import test from 'node:test';
import assert from 'node:assert/strict';
import '../alias.mjs';
import { PAD, attackX, decodeRow } from '../../../shared/constants.js';
import { makeRng } from '../_rng.mjs';
import { liveRoom, humanOn, park, standAt } from './_sim.mjs';

const { Predictor } = await import('/client/world/predict.js');

const LAT = 6;      // snapshot delivery delay (ticks)
const N = 600;      // input frames
const clone = (o) => JSON.parse(JSON.stringify(o));
const r2 = (v) => Math.round(v * 100) / 100;
const q20 = (v) => Math.round(Math.max(-1, Math.min(1, v)) * 20) / 20;

// Build a room, seat a human on `pick(g)`, place bodies, and attach a Predictor synced from a snapshot.
function setup(seed, pick, place) {
  const { room, g } = liveRoom(seed);
  const h = g.handler();
  const p = pick(g, h);
  const { seat } = humanOn(g, p);
  park(g, [p, h]);
  g.shotClock = 24;
  place(g, h, p);
  for (const b of [p, h]) { b.facing = b.hdg = b.exitHdg = 1.5; }
  // A defender off stance turns toward the ball, which the Predictor only sees through the snapshot
  // (1 cm quantized). Face a parked handler down +x with the ball in the right hand so its dribble
  // spot (shared dribbleBall: ±0.30 side, 0.22 forward) lands on the 1 cm grid, and sync the ball
  // before the first snapshot.
  if (p !== h) { h.facing = h.hdg = h.exitHdg = Math.PI / 2; h.hand = 'R'; }
  if (typeof g.updateBall === 'function') g.updateBall();
  const pred = new Predictor();
  pred.reset(p.id);
  pred.setRatings(p.r, p.side, { height: p.height });
  pred.setSettings(typeof g.welcomeMsg === 'function' ? g.welcomeMsg(seat).settings : g.settings); // the welcome carries seed32
  pred.setPrefs(seat.prefs);
  pred.setRoster(g.players.map((q) => ({ id: q.id, side: q.side })));
  const man = g.manOf(p);
  pred.man = man ? man.id : null;
  pred.reconcile(clone(g.snapshot()));
  return { room, g, h, p, seat, pred };
}

// Drive one scenario. policy(p, i, rng) → {mx, mz, b, rx?, rz?}. Returns per-frame errors and action starts.
function drive(S, policy, seed) {
  const { room, g, p, seat, pred } = S;
  const rng = makeRng(seed);
  const inbox = [];
  let snaps = room.snaps, maxErr = 0, maxErrY = 0, worst = null, compared = 0;
  const predStarts = [], srvStarts = [];
  let lastPredAct = pred.actSeq, lastSrvSeq = p.animSeq, lastSrvAct = p.actSeq;
  let dirty = false;
  for (let i = 0; i < N; i++) {
    while (inbox.length && inbox[0].at <= i) pred.reconcile(inbox.shift().snap);
    const pol = policy(p, i, rng);
    const s = seat.recvSeq + 1;
    // the right stick goes on the wire in 1/20 steps (input.js q20 = game.js onInput q20)
    const inp = { seq: s, s, mx: pol.mx || 0, mz: pol.mz || 0, rx: q20(pol.rx || 0), rz: q20(pol.rz || 0), b: pol.b | 0 };
    if (pol.e) inp.e = pol.e;
    if (pol.eu) inp.eu = pol.eu;
    if (pol.kd) inp.kd = 1;
    inp.bits = inp.b;
    pred.step(clone(inp));
    if (pred.actSeq !== lastPredAct && pred.actSeq === s) { predStarts.push([s, pred.animKey]); lastPredAct = pred.actSeq; }
    g.onInput(seat, inp);
    g.tick();
    const row = decodeRow(g.rowOf(p));
    if (p.animSeq !== lastSrvSeq || p.actSeq !== lastSrvAct) {
      if (row.actSeq === s && row.animKey) srvStarts.push([row.actSeq, row.animKey]);
      lastSrvSeq = p.animSeq; lastSrvAct = p.actSeq;
    }
    // positions are compared while both sides run the shared sim (not during server-scripted moves)
    if (['move', 'drive', 'stumble', 'stagger', 'freeze'].includes(p.state)) dirty = true;
    if (!dirty) {
      const e = Math.max(Math.abs(pred.x - p.x), Math.abs(pred.z - p.z));
      const ey = Math.abs(pred.y - p.y);
      compared++;
      if (e > maxErr) { maxErr = e; worst = { i, seq: s, pred: [pred.x, pred.z], srv: [p.x, p.z], mode: p.mode, state: p.state }; }
      maxErrY = Math.max(maxErrY, ey);
    }
    if (room.snaps !== snaps) { snaps = room.snaps; inbox.push({ at: i + 1 + LAT, snap: clone(room.lastSnap) }); }
  }
  return { maxErr, maxErrY, worst, compared, predStarts, srvStarts, p, g };
}

// Hold a stick direction for a random number of frames; steer home when too far from it.
function wander(home, radius, opts) {
  let hold = 0, mx = 0, mz = 0, b = 0;
  return (p, i, rng) => {
    if (hold <= 0) {
      hold = rng.int(4, 32);
      const a = rng.range(-Math.PI, Math.PI), m = rng() < 0.15 ? 0 : rng() < 0.3 ? rng.range(0.3, 0.9) : 1;
      mx = r2(Math.sin(a) * m); mz = r2(Math.cos(a) * m);
      b = 0;
      if (rng() < opts.sprint) b |= PAD.sprint;
      if (opts.lt && rng() < opts.lt) b |= PAD.lt;
    }
    hold--;
    const H = home();
    const dx = H.x - p.x, dz = H.z - p.z, d = Math.hypot(dx, dz);
    let ox = mx, oz = mz;
    if (d > radius) { ox = r2(dx / d); oz = r2(dz / d); }
    let bits = b;
    if (opts.jump && rng() < opts.jump) bits |= PAD.lob;
    if (opts.spin && i % opts.spin === opts.spin - 1) bits |= PAD.spin;
    return { mx: ox, mz: oz, b: bits };
  };
}

test('T21 (a) defender: 600 inputs with stick, sprint, Lockstance/Quickslide (LT) and Rise (North) — predictor = server within 1e-9 every frame; Rise starts match', () => {
  for (const seed of [7, 19]) {
    const S = setup(seed, (g, h) => g.players.find((q) => q.side !== h.side), (g, h, p) => {
      const sx = Math.sign(attackX(h.side));
      standAt(h, sx * 5, 0, {}, h.height);
      standAt(p, sx * 8, 0, { speed: 80 }, p.height);
    });
    const sx = Math.sign(attackX(S.h.side));
    const r = drive(S, wander(() => ({ x: sx * 8, z: 0 }), 1.6, { sprint: 0.4, lt: 0.6, jump: 0.012 }), 100 + seed);
    assert.ok(r.compared === N, `compared ${r.compared}/${N} frames`);
    assert.ok(r.maxErr <= 1e-9, `seed ${seed}: max |Δpos| ${r.maxErr} at ${JSON.stringify(r.worst)}`);
    assert.ok(r.maxErrY <= 1e-9, `seed ${seed}: max |Δy| ${r.maxErrY}`);
    assert.ok(r.srvStarts.length >= 3, `seed ${seed}: only ${r.srvStarts.length} server action starts`);
    assert.deepEqual(r.predStarts, r.srvStarts, `seed ${seed}: action starts`);
  }
});

test('T21 (b) ball handler: 600 inputs of stick + sprint (Truestep, plants, Burst launches) — predictor = server within 1e-9 every frame', () => {
  for (const seed of [3, 11]) {
    const S = setup(seed, (g, h) => h, (g, h) => {
      const sx = Math.sign(attackX(h.side));
      standAt(h, sx * 4, 1, { speed: 92 }, h.height);
    });
    const sx = Math.sign(attackX(S.h.side));
    const burst0 = S.p.burst;
    const r = drive(S, wander(() => ({ x: sx * 5, z: 0 }), 2.2, { sprint: 0.6 }), 200 + seed);
    assert.ok(r.compared === N, `compared ${r.compared}/${N} frames (ball lost or scripted state)`);
    assert.ok(r.maxErr <= 1e-9, `seed ${seed}: max |Δpos| ${r.maxErr} at ${JSON.stringify(r.worst)}`);
    assert.ok(Math.abs(S.pred.gas - S.p.gas) <= 1e-9, `gas pred ${S.pred.gas} srv ${S.p.gas}`);
    assert.equal(S.pred.burst, S.p.burst, 'burst charges');
    assert.ok(S.p.burst <= burst0, 'burst bookkeeping ran');
  }
});

test('T21 (c) ball handler with Spin presses every 70 frames: predicted move ids and start seqs equal the server actSeq / animKey', () => {
  const S = setup(5, (g, h) => h, (g, h) => {
    const sx = Math.sign(attackX(h.side));
    standAt(h, sx * 4, 1, { speed: 85 }, h.height);
  });
  const sx = Math.sign(attackX(S.h.side));
  const r = drive(S, wander(() => ({ x: sx * 5, z: 0 }), 2.2, { sprint: 0.3, spin: 70 }), 305);
  assert.ok(r.srvStarts.length >= 5, `server started ${r.srvStarts.length} moves`);
  assert.deepEqual(r.predStarts, r.srvStarts, 'move starts (seq, ANIM key)');
});

test('T21 (d) correction mid-air: with its history lost, the Predictor re-derives vy from two snapshots (vy is not on the wire) and tracks the fall', () => {
  const S = setup(13, (g, h) => g.players.find((q) => q.side !== h.side), (g, h, p) => {
    const sx = Math.sign(attackX(h.side));
    standAt(h, sx * 5, 0, {}, h.height);
    standAt(p, sx * 8, 0, {}, p.height);
  });
  const { g, p, seat, room } = S;
  let wiped = false, top = 0, yAtWipe = 0, errAfter = 0, land = { srv: null, pred: null };
  for (let i = 0; i < 90; i++) {
    const s = seat.recvSeq + 1;
    const inp = { seq: s, s, mx: 0, mz: 0, rx: 0, rz: 0, b: i === 3 ? PAD.lob : 0 };
    inp.bits = inp.b;
    S.pred.step({ ...inp });
    g.onInput(seat, inp);
    g.tick();
    if (room.lastSnap && room.lastSnap.k === g.tickN) {
      // on the way down, drop the history right before a snapshot: the row path must rebuild vy
      if (!wiped && i >= 40) { S.pred.hist.fill(-1); S.pred.p.vy = 0; wiped = true; yAtWipe = p.y; }
      S.pred.reconcile(clone(room.lastSnap));
    }
    top = Math.max(top, p.y);
    if (wiped) errAfter = Math.max(errAfter, Math.abs(S.pred.y - p.y));
    if (i > 5 && land.srv === null && p.y === 0) land.srv = i;
    if (i > 5 && land.pred === null && S.pred.y === 0) land.pred = i;
  }
  assert.ok(top > 0.3 && yAtWipe > 0.1, `server body jumped (top ${top.toFixed(2)} m, y at the wipe ${yAtWipe.toFixed(2)} m)`);
  assert.ok(errAfter <= 0.03, `max |Δy| after the correction ${errAfter.toFixed(3)} m`);
  assert.ok(land.srv > 40 && Math.abs(land.pred - land.srv) <= 1, `landing tick pred ${land.pred} vs server ${land.srv}`);
});

// ---------------------------------------------------------------- Feel Core (Wave 2)
// (e) The Feel Core inside the Predictor's rewind / replay: Predictor A receives, 6 ticks late, the
// rows of an identical Predictor B that never rewinds (B = the shared sim run straight through, the
// same code the server runs per §5.9). Every snapshot rewinds A to the acknowledged seq (exact state
// from its history ring, Feel state included: stick, move FSM, jumper, pump fake, hand, dribble) and
// replays the unacknowledged inputs. A must equal B within 1e-9 on every frame and start the same
// moves / jumpers / fakes on the same input seqs.
const { readyPredictor } = await import('./_pred.mjs');
const { encodeRow: encRow, PSTATE: PST, BSTATE: BST } = await import('../../../shared/constants.js');

function rowOfPred(B, seq) {
  const q = B.p;
  return encRow({ id: 1, x: q.x, z: q.z, y: q.y, vx: q.vx, vz: q.vz, facing: q.facing, pstate: Math.max(0, PST.indexOf(q.state)), gas: q.gas,
    shotMs: q.shotMs, lastSeq: seq, animU: q.animU, animKey: q.animKey, flags: q.flags, animSeq: 0, burst: q.burst, energy: Math.round((q.tank ?? 1) * 100), actSeq: q.actSeq });
}
// A handler policy that exercises the Feel Core: dribbling around, flicks (all sectors), rotations,
// holds, keyboard taps, West taps (pump fakes) and holds (jumpers), LT taps, RT.
function feelPolicy(rng) {
  let plan = [], hold = 0, mx = 0, mz = 0, sprint = 0;
  return (pred, i) => {
    if (hold-- <= 0) {
      hold = rng.int(6, 30);
      const a = rng.range(-Math.PI, Math.PI), m = rng() < 0.2 ? 0 : 1;
      mx = r2(Math.sin(a) * m); mz = r2(Math.cos(a) * m);
      sprint = rng() < 0.4 ? PAD.sprint : 0;
      // home: stay inside 6 m of x = 4
      const dx = 4 - pred.x, dz = -pred.z;
      if (Math.hypot(dx, dz) > 6) { const d = Math.hypot(dx, dz); mx = r2(dx / d); mz = r2(dz / d); }
    }
    if (!plan.length && i > 10 && rng() < 0.06) {
      // West (pump fake / jumper) only late: a fake kills the dribble for the rest of the run
      const kind = i > 420 ? rng.int(0, 6) : rng.pick([0, 1, 2, 3, 4, 6]);
      const ang = rng.range(-Math.PI, Math.PI), rx = r2(Math.cos(ang)), rz = r2(Math.sin(ang));
      if (kind <= 1) plan = [...Array(rng.int(2, 6)).fill({ rx, rz }), {}];                                  // flick
      else if (kind === 2) plan = Array.from({ length: 15 }, (_, k) => ({ rx: r2(Math.cos(ang + k * 0.27)), rz: r2(Math.sin(ang + k * 0.27)) })).concat([{}]); // rotation
      else if (kind === 3) plan = [...Array(rng.int(14, 24)).fill({ rx, rz }), {}];                         // hold
      else if (kind === 4) plan = [...Array(rng.int(2, 4)).fill({ rx: Math.sign(rx), rz: 0, kd: 1 }), {}]; // keyboard tap
      else if (kind === 5) { const n = rng() < 0.5 ? rng.int(2, 7) : rng.int(25, 45); plan = [{ b: PAD.shoot, e: [[PAD.shoot, rng.int(0, 16)]] }, ...Array(n).fill({ b: PAD.shoot }), { eu: [[PAD.shoot, rng.int(0, 16)]] }]; } // West
      else plan = [{ b: PAD.lt, e: [[PAD.lt, 3]] }, { b: PAD.lt }, {}];                                     // LT tap
    }
    const step = plan.length ? plan.shift() : {};
    return { mx, mz, rx: 0, rz: 0, ...step, b: (step.b | 0) | sprint };
  };
}

test('T21 (e) Feel Core: a 6-tick-late Predictor (rewind + replay every frame) equals the straight shared sim within 1e-9; move / jumper / fake starts equal', () => {
  for (const seed of [21, 34, 55]) {
    const A = readyPredictor({ x: 3, z: 1, seed32: seed }), B = readyPredictor({ x: 3, z: 1, seed32: seed });
    const rng = makeRng(seed), policy = feelPolicy(rng);
    const inbox = [];
    let maxErr = 0, worst = null, c = 600;
    const aStarts = [], bStarts = [];
    let la = A.actSeq, lb = B.actSeq;
    const ids = new Set();
    for (let i = 0; i < N; i++) {
      while (inbox.length && inbox[0].at <= i) A.reconcile(inbox.shift().snap);
      const seq = B.seq + 1;
      const inp = { seq, ...policy(B, i) };
      inp.bits = inp.b;
      B.step(JSON.parse(JSON.stringify(inp)));
      A.step(JSON.parse(JSON.stringify(inp)));
      if (B.p.mv) ids.add(B.p.mv.id);
      if (B.actSeq !== lb) { bStarts.push([B.actSeq, B.animKey]); lb = B.actSeq; }
      if (A.actSeq !== la) { aStarts.push([A.actSeq, A.animKey]); la = A.actSeq; }
      const e = Math.max(Math.abs(A.x - B.x), Math.abs(A.z - B.z), Math.abs(A.y - B.y));
      if (e > maxErr) { maxErr = e; worst = { i, seq, a: [A.x, A.z, A.state], b: [B.x, B.z, B.state] }; }
      c -= 1 / 60;
      inbox.push({ at: i + 1 + LAT, snap: { t: 's', k: i + 2, ph: 'play', c, po: 0, b: [B.x, 1, B.z, BST.indexOf('held'), 1], p: [rowOfPred(B, seq), encRow({ id: 6, x: 30, z: 0, lastSeq: 0, burst: 3, energy: 100 })] } });
    }
    assert.ok(maxErr <= 1e-9, `seed ${seed}: max |Δ| ${maxErr} at ${JSON.stringify(worst)}`);
    assert.ok(bStarts.length >= 8, `seed ${seed}: only ${bStarts.length} action starts`);
    assert.ok(ids.size >= 4, `seed ${seed}: only moves ${[...ids]}`);
    console.log(`T21(e) seed ${seed}: ${bStarts.length} starts, moves ${[...ids]}, max |Δ| ${maxErr}`);
    // A's starts (dedup: a replayed press keeps its seq) equal B's
    assert.deepEqual(aStarts.filter((s, k) => !k || s[0] !== aStarts[k - 1][0] || s[1] !== aStarts[k - 1][1]), bStarts, `seed ${seed}: action starts`);
  }
});

// (f) The same against the authoritative server once it runs the shared Feel Core (B wires
// MV.feelFrame and advertises welcome.settings.feel = 2, requests.md [A → B]).
test('T21 (f) Feel Core vs the server: ball handler flicks / rotations / jumpers — predicted move ids and start seqs equal the server', (t) => {
  const probe = liveRoom(1).g;
  if (!(probe.settings && probe.settings.feel >= 2) && typeof probe.handlerFrame !== 'function') { t.skip('server does not run the shared Feel Core yet (B: call MV.feelFrame per input, requests.md [A → B])'); return; }
  const S = setup(13, (g, h) => h, (g, h) => { standAt(h, Math.sign(attackX(h.side)) * 3, 1, { speed: 85 }, h.height); });
  const rng = makeRng(13), policy = feelPolicy(rng);
  const r = drive(S, (p, i) => policy(S.pred, i), 313);
  assert.ok(r.srvStarts.length >= 6, `only ${r.srvStarts.length} server starts`);
  assert.deepEqual(r.predStarts, r.srvStarts, 'action starts');
});
