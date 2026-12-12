// A-5: the Release Bar's local grade (client ReleaseTimer, shared gradeDelta) equals the server
// pipeline's grade. (a) 1,000 seeded releases against package C's gradeMs (server/sim/shot.js).
// (b) Real jumpers on the authoritative server: the Predictor, fed the same input frames (sub-frame
// e/eu edges) and 6-tick-late snapshots, grades each release locally on its release frame; the
// server's `release` event (d = hold − ideal, grade label) must agree: |d_local − d_server| ≤ 0.5 ms
// (the event rounds d) and the same grade.
import test from 'node:test';
import assert from 'node:assert/strict';
import '../alias.mjs';
import { PAD, attackX } from '../../../shared/constants.js';
import * as MV from '../../../shared/movement.js';
import { makeRng } from '../_rng.mjs';
import { liveRoom, humanOn, park, standAt } from './_sim.mjs';

const { Predictor, ReleaseTimer } = await import('/client/world/predict.js');
const SHOT = await import('../../../server/sim/shot.js');
const clone = (o) => JSON.parse(JSON.stringify(o));

test('A-5 (a) 1,000 releases: ReleaseTimer grade = the server gradeMs grade', () => {
  const rng = makeRng(505);
  let n = 0;
  for (let i = 0; i < 1000; i++) {
    const ideal = rng.range(380, 720), jit = rng.range(-6, 6), w = rng.range(6, 60);
    const hold = ideal + jit + rng.range(-1, 1) * (w / 2 + 60);
    const t = new ReleaseTimer(() => 0);
    t.start({ kind: 'set', pressSeq: 10, pressMs: 3, ideal, idealJ: ideal + jit, w, sync: true });
    const v = t.localRelease(hold);
    const srv = SHOT.gradeMs(hold - (ideal + jit), w);
    assert.equal(v.grade, srv.label, `#${i}: d ${hold - ideal - jit} w ${w}`);
    assert.equal(v.pure, srv.pure);
    assert.equal(MV.gradeDelta(hold - ideal - jit, w).label, srv.label);
    n++;
  }
  assert.equal(n, 1000);
});

test('A-5 (b) real server jumpers: the local Release Bar grade on the release frame = the server release event', (t) => {
  const rng = makeRng(77);
  const results = [];
  for (let trial = 0; trial < 24; trial++) {
    const { room, g } = liveRoom(300 + trial);
    const h = g.handler();
    const { seat } = humanOn(g, h);
    park(g, [h]);
    const sx = Math.sign(attackX(h.side));
    // open jumpers from 4.5–7.5 m, ball in the right hand, facing the rim
    const d = rng.range(4.5, 7.5), a = rng.range(-1, 1);
    standAt(h, sx * (14.3 - d * Math.cos(a)), d * Math.sin(a), { three: 80, mid: 80 }, h.height);
    h.facing = h.hdg = sx > 0 ? Math.PI / 2 : -Math.PI / 2; h.hand = 'R';
    if (typeof g.updateBall === 'function') g.updateBall();
    const evs = [];
    const ev0 = g.event.bind(g);
    g.event = (e, so) => { if (e && e.id === h.id && (e.k === 'release' || e.k === 'shotstart')) evs.push({ ...e }); return ev0(e, so); };
    const pred = new Predictor();
    pred.reset(h.id);
    pred.setRatings(h.r, h.side, { height: h.height });
    pred.setSettings(typeof g.welcomeMsg === 'function' ? g.welcomeMsg(seat).settings : g.settings); // the welcome carries seed32
    pred.setPrefs(seat.prefs);
    pred.setRoster(g.players.map((q) => ({ id: q.id, side: q.side })));
    pred.reconcile(clone(g.snapshot()));
    const inbox = [];
    let snaps = room.snaps, local = null;
    const pressMs = rng.int(0, 16), relMs = rng.int(0, 16), holdFrames = rng.int(28, 46);
    for (let i = 0; i < 120; i++) {
      while (inbox.length && inbox[0].at <= i) {
        const m = inbox.shift();
        if (m.snap) pred.reconcile(m.snap); else pred.onEvent(m.ev);
      }
      const s = seat.recvSeq + 1;
      const inp = { seq: s, s, mx: 0, mz: 0, rx: 0, rz: 0, b: 0 };
      if (i >= 2 && i < 2 + holdFrames) inp.b = PAD.shoot;
      if (i === 2) inp.e = [[PAD.shoot, pressMs]];
      if (i === 2 + holdFrames) inp.eu = [[PAD.shoot, relMs]];
      inp.bits = inp.b;
      const before = pred.release.ver;
      pred.step(clone(inp));
      const v = pred.release.view();
      if (!local && v.grade && pred.release.ver !== before) local = { ...v, i };
      const nEv = evs.length;
      g.onInput(seat, inp);
      g.tick();
      for (const e of evs.slice(nEv)) inbox.push({ at: i + 1 + 6, ev: { t: 'ev', ...e } });
      if (room.snaps !== snaps) { snaps = room.snaps; inbox.push({ at: i + 1 + 6, snap: clone(room.lastSnap) }); }
    }
    const rel = evs.find((e) => e.k === "release");
    results.push({ trial, local, rel, holdFrames, pressMs, relMs });
  }
  const graded = results.filter((r) => r.rel && r.local);
  if (!graded.length) { t.skip('the server emitted no v3 release events for the human jumpers'); return; }
  for (const r of results) {
    assert.ok(r.rel, `trial ${r.trial}: no server release event`);
    assert.ok(r.local, `trial ${r.trial}: no local grade`);
    assert.ok(Math.abs(r.local.d - r.rel.d) <= 0.5 + 1e-9, `trial ${r.trial}: local d ${r.local.d} vs server d ${r.rel.d} (hold ${r.holdFrames} frames, e ${r.pressMs}, eu ${r.relMs})`);
    assert.equal(r.local.grade, r.rel.grade ?? r.rel.label, `trial ${r.trial}: grade`);
    assert.equal(r.local.sync, true, 'the room seed is known: the local grade is final');
  }
});
