// ANIM T2 — bake QA (node --test tests/anim/bakeqa.test.mjs)
// 1. The per-clip QA the bake writes into anims.json (blender/player_anims.py sample_clip/foot_qa)
//    is inside the ANIM §10 thresholds: stance-foot skate, ball grip gap, floor bounce error, sole
//    penetration, IK over-reach and mirror error.
// 2. Root motion (R7): every rm table that claims a server scenario is re-derived here by running
//    the same scenario through shared/movement.js; translation must agree to ~1 mm and the clip
//    must end facing the server's travel heading.
// 3. Foot contacts / sync markers are consistent (foot-down markers sit at contact starts).
// HH_ANIM_DIR=<dir> points the test at another output folder.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as M from '../../shared/movement.js';
import * as C from '../../shared/constants.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const DIR = process.env.HH_ANIM_DIR ? path.resolve(process.env.HH_ANIM_DIR) : path.join(ROOT, 'client/models');
const J = JSON.parse(fs.readFileSync(path.join(DIR, 'anims.json'), 'utf8'));
const D2R = Math.PI / 180;
const wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a));

const TH = {
  skate: 0.03,      // m/s, planted sole point vs the court
  gap: 0.006,       // m, palm-to-ball surface while held
  floorErr: 0.004,  // m, ball centre at a bounce vs BALL_R
  soleMin: -0.005,  // m, lowest sole point (penetration)
  over: 0.002,      // m, IK over-reach (a goal the limb cannot reach)
  mirror: 0.1,      // deg, mirrored clip vs reflected source pose
};

// Dribble-move root motion (R7, GP §7.4) -- the same code as RM_SIM_JS gp74 / shared / simMove in
// blender/player_anims.py: velocity(u) = fwdProfile(u) along the start heading + latDisp·π/(2·dur)·sin(πu)
// toward the off hand (+x for a right-hand move); shared/movement.js moveVelocity() when it exists and
// agrees with those signs.
function gp74(def, dur, v0, u) {
  const f = def.fwd || { k: 'stop' };
  let fwd = 0;
  if (f.k === 'v0') fwd = f.v * v0;
  else if (f.k === 'decel') { const a = Math.min(1, u / 0.45), e = a * a * (3 - 2 * a); fwd = v0 * (1 + (f.v - 1) * e); }
  else if (f.k === 'm') fwd = (f.v * Math.PI / (2 * dur)) * Math.sin(Math.PI * u);
  const L = def.latDisp || 0;
  const lat = def.latReturn ? (L * Math.PI / dur) * Math.sin(2 * Math.PI * u) : (L * Math.PI / (2 * dur)) * Math.sin(Math.PI * u);
  return [lat, fwd];
}
function sharedMove(id, def, dur, v0, u) {
  if (typeof M.moveVelocity !== 'function') return null;
  try {
    const o = { vx: NaN, vz: NaN };
    const r = M.moveVelocity({ id, def, dur, v0, hdg0: 0, latSign: 1, t: u * dur, u }, u, o);
    const vx = r && Number.isFinite(r.vx) ? r.vx : Array.isArray(r) ? r[0] : o.vx;
    const vz = r && Number.isFinite(r.vz) ? r.vz : Array.isArray(r) ? r[1] : o.vz;
    return Number.isFinite(vx) && Number.isFinite(vz) ? [vx, vz] : null;
  } catch { return null; }
}
const PROFILE = (() => {
  const d = C.MOVES.cross, a = sharedMove('cross', d, d.dur, 2, 0.5), b = gp74(d, d.dur, 2, 0.5);
  return a && Math.sign(a[0]) === Math.sign(b[0]) && Math.sign(a[1]) === Math.sign(b[1]) ? 'moveVelocity' : 'gp74';
})();
function simMove(s) {
  const def = C.MOVES[s.move], dur = def.dur, v0 = s.v0 || 0, dt = C.DT;
  const n = Math.ceil(s.dur / dt) + 1, rows = [];
  let x = 0, z = 0, spd = v0;
  for (let i = 0; i < n; i++) {
    rows.push({ t: i * dt, x, z, hdg: 0, spd });
    const u = Math.min(1, ((i + 1) * dt) / dur);
    const v = (PROFILE === 'moveVelocity' && sharedMove(s.move, def, dur, v0, u)) || gp74(def, dur, v0, u);
    x += v[0] * dt; z += v[1] * dt; spd = Math.hypot(v[0], v[1]);
  }
  return { dt, rows, move: true };
}

// Same harness as RM_SIM_JS in blender/player_anims.py (server tick, stick keys).
function simulate(s) {
  if (s.move) return simMove(s);
  const p = { x: 0, z: 0, y: 0, vy: 0, facing: 0, height: s.height || 2.0, r: { ...(s.r || {}) }, hasBall: !!s.ball, gas: 1, tank: 1, burst: 3 };
  const a0 = ((s.init && s.init.dir) || 0) * D2R, v0 = (s.init && s.init.spd) || 0;
  p.vx = Math.sin(a0) * v0; p.vz = Math.cos(a0) * v0;
  if (s.init && s.init.vel) { p.vx = s.init.vel[0]; p.vz = s.init.vel[1]; }
  M.initLoco(p);
  if (s.init && s.init.mode) p.mode = s.init.mode;
  const dt = C.DT, n = Math.ceil(s.dur / dt) + 1, rows = [];
  for (let i = 0; i < n; i++) {
    rows.push({ t: i * dt, x: p.x, z: p.z, hdg: p.hdg, spd: p.spd });
    let k = s.stick[0];
    for (const kk of s.stick) if (kk[0] <= i * dt + 1e-9) k = kk;
    const [, ang, mag, sprint, lt] = k;
    const inp = { mx: Math.sin(ang * D2R) * mag, mz: Math.cos(ang * D2R) * mag, sprint: !!sprint, lt: !!lt };
    M.stepMovement(p, inp, s.target ? { target: { x: s.target[0], z: s.target[1] } } : {}, dt);
  }
  return { dt, rows };
}
function at(sim, t, key) {
  const { rows, dt } = sim;
  const f = Math.min(Math.max(t / dt, 0), rows.length - 1.000001);
  const i = Math.floor(f), u = f - i;
  return rows[i][key] + (rows[i + 1][key] - rows[i][key]) * u;
}

function hdgAt(sim, t) {
  const { rows, dt } = sim;
  const f = Math.min(Math.max(t / dt, 0), rows.length - 1.000001);
  const i = Math.floor(f), u = f - i;
  return rows[i].hdg + wrap(rows[i + 1].hdg - rows[i].hdg) * u;
}

describe('ANIM T2 — bake QA thresholds', () => {
  const names = Object.keys(J.clips);
  test('every clip has a QA record', () => {
    for (const n of names) assert.ok(J.qa[n], `${n}: no qa`);
  });
  for (const n of names) {
    test(`${n}: skate/gap/floor/sole/over/mirror`, () => {
      const q = J.qa[n];
      assert.ok(q.skate <= TH.skate, `skate ${q.skate} m/s > ${TH.skate}`);
      assert.ok(Math.abs(q.gap) <= TH.gap, `ball gap ${q.gap}`);
      assert.ok(q.floorErr <= TH.floorErr, `floor ${q.floorErr}`);
      assert.ok(q.soleMin >= TH.soleMin, `sole ${q.soleMin}`);
      assert.ok(q.over <= TH.over, `over-reach ${q.over}`);
      assert.ok(q.mirror <= TH.mirror, `mirror ${q.mirror} deg`);
    });
  }
});

describe('ANIM T2 — root motion matches shared/movement.js (R7)', () => {
  const sims = {};
  for (const [name, s] of Object.entries(J.rmScenarios)) sims[name] = simulate(s);
  const withSrc = Object.entries(J.clips).filter(([, e]) => e.rmSrc);

  test('move scenarios: profile recorded, entry speed and clip length match MOVES', () => {
    for (const [n, e] of withSrc) {
      const sc = J.rmScenarios[e.rmSrc.scenario];
      if (!sc.move) continue;
      assert.ok(C.MOVES[sc.move], `${n}: unknown move ${sc.move}`);
      assert.ok(['gp74', 'moveVelocity'].includes(e.rmSrc.profile), `${n}: rm profile ${e.rmSrc.profile}`);
      assert.equal(e.rmSrc.profile, PROFILE, `${n}: baked with ${e.rmSrc.profile}, tests run ${PROFILE}`);
      assert.ok(Math.abs(sc.len - e.len) < 1e-6 && sc.dur >= e.len, `${n}: scenario length`);
      assert.ok(Math.abs(e.len - C.MOVES[sc.move].dur) <= 0.01, `${n}: len ${e.len} vs MOVES.${sc.move}.dur ${C.MOVES[sc.move].dur}`);
    }
  });

  test('scenario table is used and the server tick matches', () => {
    assert.ok(withSrc.length >= 10);
    assert.ok(Math.abs(J.dt - C.DT) < 1e-12, `anims.json dt ${J.dt} vs DT ${C.DT}`);
    for (const [, e] of withSrc) assert.ok(J.rmScenarios[e.rmSrc.scenario], e.rmSrc.scenario);
  });

  for (const [n, e] of withSrc) {
    test(`${n}: rm translation within 1 mm of the server path (${e.rmSrc.scenario}${e.rmSrc.mirror ? ', mirrored' : ''})`, () => {
      const sim = sims[e.rmSrc.scenario];
      const sx = e.rmSrc.mirror ? -1 : 1;
      let worst = 0, wt = 0;
      for (const [t, dx, dz] of e.rm) {
        const err = Math.hypot(dx - sx * at(sim, t, 'x'), dz - at(sim, t, 'z'));
        if (err > worst) { worst = err; wt = t; }
      }
      assert.ok(worst <= 0.0011, `max error ${(worst * 1000).toFixed(2)} mm at ${wt}s`);
      assert.ok(Math.abs(e.rm[e.rm.length - 1][0] - e.len) < 1e-6, 'rm must end at the clip end');
    });
    test(`${n}: ends facing the server travel heading`, () => {
      const sim = sims[e.rmSrc.scenario];
      const sx = e.rmSrc.mirror ? -1 : 1;
      const last = e.rm[e.rm.length - 1];
      const spd = at(sim, e.len, 'spd');
      // a moving body faces its travel heading (absolute: every scenario starts facing +z);
      // a stopped one keeps its start facing; a dribble move ends on the server exit heading
      // (start heading + exitYaw toward the off hand, GP §7.4)
      const sc = J.rmScenarios[e.rmSrc.scenario];
      const want = sc.move ? sx * (sc.exitYaw || 0) * D2R : spd > 0.4 ? sx * hdgAt(sim, e.len) : 0;
      const d = Math.abs(wrap(last[3] - want)) / D2R;
      assert.ok(d <= 2.0, `end yaw ${(last[3] / D2R).toFixed(1)} vs server ${(want / D2R).toFixed(1)} deg`);
    });
  }

  test('rm rows are 20 Hz, monotone in time, start at the origin', () => {
    for (const [n, e] of Object.entries(J.clips)) {
      if (!e.rm) continue;
      assert.ok(e.rm[0][0] === 0 && e.rm[0].slice(1).every((v) => Math.abs(v) < 1e-9), `${n} rm start`);
      for (let i = 1; i < e.rm.length; i++) {
        const dtr = e.rm[i][0] - e.rm[i - 1][0];
        assert.ok(dtr > 0 && dtr <= 0.05 + 1e-6, `${n} rm step ${dtr}`);
      }
    }
  });
});

describe('ANIM T2 — contacts and sync markers', () => {
  for (const [n, e] of Object.entries(J.clips)) {
    if (!e.contacts) continue;
    test(`${n}: contacts in range${e.sync ? ', sync markers at foot-downs' : ''}`, () => {
      for (const s of ['l', 'r']) {
        for (const [t0, t1] of e.contacts[s]) {
          assert.ok(t0 >= 0 && t0 <= e.len + 1e-9 && t1 >= t0, `${s} [${t0}, ${t1}]`);
          assert.ok(e.loop ? t1 <= t0 + e.len + 1e-9 : t1 <= e.len + 1e-9, `${s} contact past the clip end`);
        }
      }
      if (!e.sync) return;
      const near = (t, s) => e.contacts[s].some(([t0]) => {
        const d = Math.abs(t - t0);
        return Math.min(d, e.loop ? e.len - d : d) <= 0.05;
      });
      if (e.syncKind === 'anchor') {
        // push anchors: each one is a foot-down of one of the feet, half a loop apart
        for (const t of [e.sync.lfd, e.sync.rfd]) assert.ok(near(t, 'l') || near(t, 'r'), `anchor ${t}`);
        assert.ok(Math.abs(Math.abs(e.sync.rfd - e.sync.lfd) - e.len / 2) < 0.011, 'anchors half a loop apart');
      } else {
        assert.ok(near(e.sync.lfd, 'l'), `lfd ${e.sync.lfd} is not a left foot-down (${JSON.stringify(e.contacts.l)})`);
        assert.ok(near(e.sync.rfd, 'r'), `rfd ${e.sync.rfd} is not a right foot-down (${JSON.stringify(e.contacts.r)})`);
        if (e.loop) assert.ok(Math.abs(Math.abs(e.sync.rfd - e.sync.lfd) - e.len / 2) < 0.011, 'feet half a cycle apart');
      }
    });
  }
  test('gait loops all carry sync markers (Stride Sync)', () => {
    for (const [n, e] of Object.entries(J.clips)) {
      if (e.loop && e.speed > 0 && e.cat !== 'idle') assert.ok(e.sync, `${n}: no sync`);
    }
  });
});

describe('ANIM T2 — ball events (clips[*].ball and legacyBall)', () => {
  const sets = [...Object.entries(J.clips).filter(([, e]) => e.ball).map(([n, e]) => [n, e.ball, e.len, e.loop])];
  const LEG = { idle_ball: [1.0, true], run_ball: [0.72, true], sprint_ball: [0.60, true], jumpshot: [1.1, false],
    layup: [0.9, false], dunk: [1.0, false], alleyoop: [1.0, false], crossover: [0.35, false], pass: [0.4, false],
    freethrow: [1.6, false] };
  test('ballFormat documented; legacy v2 ball clips carry events', () => {
    assert.equal(typeof J.ballFormat, 'string');
    for (const n of Object.keys(LEG)) assert.ok(J.legacyBall[n], `legacyBall.${n} missing`);
  });
  for (const [n, b] of Object.entries(J.legacyBall || {})) if (LEG[n]) sets.push([`legacy ${n}`, b, LEG[n][0], LEG[n][1]]);
  for (const [n, b, len, loop] of sets) {
    test(`${n}: held windows sorted, in range, ball off the hands at every bounce`, () => {
      for (const s of ['l', 'r']) {
        let prev = -1;
        for (const [t0, t1] of b.held[s]) {
          assert.ok(t0 >= prev && t1 >= t0 && t0 <= len + 1e-9, `${s} [${t0}, ${t1}]`);
          assert.ok(loop ? t1 <= t0 + len + 1e-9 : t1 <= len + 1e-9, `${s} window past the end`);
          prev = t0;
        }
      }
      const inHand = (t) => ['l', 'r'].some((s) => b.held[s].some(([a, c]) => (t >= a && t <= c) || (loop && t + len >= a && t + len <= c)));
      for (const f of b.floor) assert.ok(!inHand(f), `bounce at ${f}s inside a grip window`);
      for (const tp of b.top) assert.ok(inHand(tp) || inHand(tp + 0.01) || inHand(tp - 0.01), `top ${tp}s not in a grip window`);
      assert.ok(b.yHand > 0.3 && b.yHand < 3.2, `yHand ${b.yHand}`);
      assert.ok(['l', 'r'].includes(b.hand.start) && ['l', 'r'].includes(b.hand.end));
    });
    if (loop && b.period) {
      test(`${n}: dribble phase markers (in hand at 0 / 0.5, floor at 0.25 / 0.75 of the bounce pair)`, () => {
        const T2 = 2 * b.period;
        const ph = (t) => ((((t - b.top[0]) % T2) + T2) % T2) / T2;
        const fl = b.floor.map(ph).sort();
        assert.ok(Math.abs(fl[0] - 0.25) <= 0.01 + 1e-9 && Math.abs(fl[1] - 0.75) <= 0.01 + 1e-9, `floor phases ${fl}`);
        const tp = b.top.map(ph).sort();
        assert.ok(Math.abs(tp[0]) <= 0.01 && Math.abs(tp[1] - 0.5) <= 0.01, `top phases ${tp}`);
      });
    }
  }
});
