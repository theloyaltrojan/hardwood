// C Wave 1 step 1 — behaviour parity of server/sim/* with the v2 resolvers.
// Every scenario builds the same seeded scene three times: V2Game runs the frozen v2 methods
// (fixtures/v2-resolvers.mjs), SimGame and BareGame run server/sim/*. After the scenario the full
// state (bodies, ball, shot, events, flow calls, timers, the next RNG draws) must be identical.
import test from 'node:test';
import assert from 'node:assert/strict';
import { DT, RIM, BALL_R, attackX } from '../../../shared/constants.js';
import * as sim from '../../../server/sim/index.js';
import { V2Game, SimGame, BareGame, populate, hold, stepFree, dump } from './_world.mjs';

const N = Number(process.env.PARITY_N) || 400;      // seeds per scenario
const METER_MAX = 63;

// One API, two implementations: the v2 Game methods vs the extracted modules.
const v2Api = (g) => ({
  shotStart: (p, inp, sprint) => g.startShot(p, inp, sprint),
  shotTick: (p) => g.updateJumper(p),
  shotRelease: (p) => g.releaseJumper(p),
  launch: (...a) => g.launchShot(...a),
  finishStart: (p, kind, inp) => g.startDrive(p, kind, inp),
  finishTick: (p) => g.updateDrive(p),
  moveStart: (p, kind, inp) => g.startMove(p, kind, inp),
  moveTick: (p) => g.updateMove(p),
  swipe: (p) => g.trySteal(p),
  rise: (p) => g.jump(p),
  pass: (p, t, lob) => g.passTo(p, t, lob),
  passTick: () => g.updatePass(),
  flight: () => g.updateBall(),
  contact: () => g.collidePlayers(),
  ftStart: () => g.beginFT(),
  ftInput: (p, held, edge) => g.ftInput(p, held, edge),
  // queries bots.js and game.js make
  contestAt: (...a) => g.contestAt(...a),
  botShotProb: (...a) => g.botShotProb(...a),
  jumperProb: (...a) => g.jumperProb(...a),
  jumperBase: (...a) => g.jumperBase(...a),
  alleyEligible: (p, t) => g.alleyEligible(p, t),
  contestRim: (p) => g.contestRim(p),
  driveY: (...a) => g.driveY(...a),
  drivePos: (...a) => g.drivePos(...a),
  assistFor: (p) => g.assistFor(p),
});
const simApi = (g) => ({
  shotStart: (p, inp, sprint) => sim.shot.start(g, p, inp, sprint),
  shotTick: (p) => sim.shot.tick(g, p),
  shotRelease: (p) => sim.shot.release(g, p),
  launch: (...a) => sim.shot.launch(g, ...a),
  finishStart: (p, kind, inp) => sim.finish.start(g, p, kind, inp),
  finishTick: (p) => sim.finish.tick(g, p),
  moveStart: (p, kind, inp) => sim.moves.start(g, p, kind, inp),
  moveTick: (p) => sim.moves.tick(g, p),
  swipe: (p) => sim.defense.swipe(g, p),
  rise: (p) => sim.defense.rise(g, p),
  pass: (p, t, lob) => sim.pass.throw(g, p, t, lob),
  passTick: () => sim.pass.tick(g),
  flight: () => sim.boards.flight(g),
  contact: () => sim.contact.resolvePairs(g),
  ftStart: () => sim.ft.start(g),
  ftInput: (p, held, edge) => sim.ft.input(g, p, held, edge),
  contestAt: (...a) => sim.shot.contestAt(g, ...a),
  botShotProb: (...a) => sim.shot.botShotProb(g, ...a),
  jumperProb: (...a) => sim.shot.jumperProb(g, ...a),
  jumperBase: (...a) => sim.shot.jumperBase(...a),
  alleyEligible: (p, t) => sim.pass.alleyEligible(g, p, t),
  contestRim: (p) => sim.finish.contestRim(g, p),
  driveY: (...a) => sim.finish.driveY(...a),
  drivePos: (...a) => sim.finish.drivePos(...a),
  assistFor: (p) => sim.shot.assistFor(g, p),
});

// One game tick of the resolver-driven parts, in game.js order: bodies (jumper/drive/move), then
// the ball (pass flight or free flight; a held ball stays put).
function tickAll(g, A) {
  stepFree(g, DT);
  for (const p of g.players) {
    if (p.state === 'shoot') A.shotTick(p);
    else if (p.state === 'drive') A.finishTick(p);
    else if (p.state === 'move') A.moveTick(p);
    else if (p.state === 'stumble') { p.stumbleT -= DT; if (p.stumbleT <= 0) p.state = 'free'; }
  }
  const b = g.ball;
  if (b.state === 'pass') A.passTick();
  else if (b.state !== 'held') A.flight();
}

const off = (g) => g.players.filter((p) => p.side === g.poss);
const def = (g) => g.players.filter((p) => p.side !== g.poss);
const pick = (R, arr) => arr[Math.floor(R() * arr.length)];

// Defenders rise at random moments (blocks, contests, lob deflections).
function maybeRise(g, A, R, rate) {
  for (const o of def(g)) if (R() < rate) A.rise(o);
}

const SCENARIOS = {
  // Shoot press → meter → release (or a drive/euro/hook/step-back), then the flight to the end.
  jumper(g, A, R) {
    const p = pick(R, off(g));
    p.state = 'free'; p.y = 0; p.vy = 0;
    p.post = R() < 0.2;
    hold(g, p);
    const inp = { mx: R() * 2 - 1, mz: R() * 2 - 1 };
    A.shotStart(p, inp, R() < 0.5);
    const releaseAt = 2 + Math.floor(R() * 66);
    for (let t = 0; t < 170; t++) {
      if (p.state === 'shoot') {
        if (p.jumper && p.jumper.queued) { /* release queued during the hop */ } else if (p.shootHold < releaseAt) { p.shootHold++; if (p.shootHold >= METER_MAX) A.shotRelease(p); } else A.shotRelease(p);
      }
      maybeRise(g, A, R, 0.01);
      tickAll(g, A);
    }
  },
  // A drive finish of a forced kind with defenders around the rim.
  drive(g, A, R) {
    const p = pick(R, off(g));
    p.state = 'free'; p.y = 0; p.vy = 0;
    const hx = attackX(p.side), s = Math.sign(hx);
    const d = 1.2 + R() * 3.6, a = R() * 2.4 - 1.2;
    p.x = hx - s * Math.cos(a) * d; p.z = Math.sin(a) * d;
    for (const o of def(g)) if (R() < 0.5) { o.x = hx - s * (0.4 + R() * 2); o.z = R() * 2.4 - 1.2; o.y = R() < 0.5 ? 0.2 + R() * 0.6 : 0; o.vy = R() * 2; }
    hold(g, p);
    A.finishStart(p, pick(R, ['layup', 'dunk', 'eurostep', 'layup', 'dunk']), { mx: R() * 2 - 1, mz: R() * 2 - 1 });
    for (let t = 0; t < 150; t++) { maybeRise(g, A, R, 0.04); tickAll(g, A); }
  },
  // Bullet, lob, inbound and alley-oop passes through traffic.
  pass(g, A, R) {
    const p = pick(R, off(g));
    p.state = R() < 0.15 ? 'inbound' : 'free'; p.y = 0; p.vy = 0;
    const t = pick(R, off(g).filter((m) => m !== p));
    t.state = 'free';
    if (R() < 0.4) {                      // alley-oop candidate: a dunker cutting at the rim
      const hx = attackX(t.side), s = Math.sign(hx);
      t.r.dunk = 50 + Math.floor(R() * 49);
      t.x = hx - s * (1.5 + R() * 4); t.z = R() * 4 - 2; t.y = 0; t.vy = 0;
      const sp = 2.5 + R() * 4; t.vx = s * sp; t.vz = -Math.sign(t.z) * R() * 1.5;
    }
    for (const o of def(g)) {             // someone in the lane
      if (R() < 0.35) { const k = R(); o.x = p.x + (t.x - p.x) * k + R() * 0.8 - 0.4; o.z = p.z + (t.z - p.z) * k + R() * 0.8 - 0.4; o.state = 'free'; }
    }
    hold(g, p);
    A.pass(p, t, R() < 0.45);
    for (let k = 0; k < 160; k++) { maybeRise(g, A, R, 0.02); tickAll(g, A); }
  },
  // Crossover / spin with a defender in front (the freeze roll), boundary flips included.
  move(g, A, R) {
    const p = pick(R, off(g));
    p.state = 'free'; p.y = 0; p.vy = 0;
    if (R() < 0.2) { p.x = Math.sign(p.x || 1) * (13.2 + R() * 0.6); p.z = R() * 14 - 7; }
    hold(g, p);
    const o = pick(R, def(g));
    const sp = Math.hypot(p.vx, p.vz) || 1, fx = sp > 0.8 ? p.vx / sp : Math.sin(p.facing), fz = sp > 0.8 ? p.vz / sp : Math.cos(p.facing);
    const d = 0.5 + R() * 1.6;
    o.x = p.x + fx * d + R() * 0.6 - 0.3; o.z = p.z + fz * d + R() * 0.6 - 0.3; o.y = 0; o.vy = 0; o.state = 'free';
    const lean = R() * 8 - 4; o.vx = -fz * lean; o.vz = fx * lean;
    A.moveStart(p, R() < 0.55 ? 'crossover' : 'spin', R() < 0.5 ? { mx: R() * 2 - 1, mz: R() * 2 - 1 } : { mx: 0, mz: 0 });
    for (let t = 0; t < 50; t++) tickAll(g, A);
  },
  // On-ball swipe from every angle against a dribbling / moving / gathering handler.
  swipe(g, A, R) {
    const h = pick(R, off(g));
    h.y = 0; h.vy = 0;
    const st = R();
    if (st < 0.6) h.state = 'free';
    else if (st < 0.8) { h.state = 'move'; h.move = { kind: 'crossover', t: 0.1, dur: 0.45, fx: 1, fz: 0, lx: 0, lz: 1, base: 3, checked: false }; }
    else { h.state = 'shoot'; h.shootHold = Math.floor(R() * 16); h.jumper = { type: 'jumper', hopT: 1, jumped: false, queued: false }; }
    h.post = R() < 0.2;
    hold(g, h);
    const o = pick(R, def(g));
    const a = R() * Math.PI * 2, d = R() * 1.7;
    o.x = h.x + Math.cos(a) * d; o.z = h.z + Math.sin(a) * d;
    o.facing = Math.atan2(h.x - o.x, h.z - o.z) + (R() * 3 - 1.5);
    o.stealCd = R() < 0.1 ? 0.2 : 0;
    A.swipe(o);
    if (R() < 0.3) A.swipe(o);           // second press inside the cooldown
    for (let t = 0; t < 60; t++) tickAll(g, A);
  },
  // Crowded bodies drifting into each other (separation + blocking fouls).
  contact(g, A, R) {
    const h = pick(R, off(g));
    hold(g, h);
    const cx = h.x, cz = h.z;
    for (const p of g.players) {
      p.x = cx + R() * 2.4 - 1.2; p.z = cz + R() * 2.4 - 1.2; p.foulCd = R() < 0.7 ? 0 : 0.4;
      if (R() < 0.15) p.state = pick(R, ['drive', 'move', 'shoot', 'inbound', 'ft', 'free']);
    }
    h.state = 'free';
    const hs = 4 + R() * 4, ha = R() * 6.3; h.vx = Math.cos(ha) * hs; h.vz = Math.sin(ha) * hs;
    for (const o of def(g)) { const s = 2 + R() * 4, a = R() * 6.3; o.vx = Math.cos(a) * s; o.vz = Math.sin(a) * s; }
    for (let t = 0; t < 40; t++) {
      for (const p of g.players) { p.x += p.vx * DT; p.z += p.vz * DT; p.foulCd = Math.max(0, p.foulCd - DT); }
      A.contact();
    }
  },
  // Launch a resolved attempt (make/miss, jumper/layup/hook/ft) and fly it to the end: rim, glass,
  // roll-in, rattle-out, blocks in the first 0.45 s, rebound claim.
  flight(g, A, R) {
    const p = pick(R, off(g));
    p.y = R() < 0.5 ? 0.3 + R() * 0.4 : 0;
    const hx = attackX(p.side);
    p.facing = Math.atan2(hx - p.x, -p.z) + R() * 0.4 - 0.2;
    for (const o of def(g)) if (R() < 0.25) { o.x = p.x + Math.sin(p.facing) * (0.5 + R()); o.z = p.z + Math.cos(p.facing) * (0.5 + R()); o.y = 0.3 + R() * 0.7; o.vy = 1 + R() * 2; o.height = 2 + R() * 0.2; }
    const kind = pick(R, ['jumper', 'jumper', 'layup', 'hook', 'ft']);
    const ft = kind === 'ft' ? { n: 1, of: 1 + Math.floor(R() * 3), last: R() < 0.5 } : null;
    const foul = R() < 0.2 ? pick(R, def(g)) : null;
    g.reboundable = false;
    A.launch(p, R() < 0.5, Math.hypot(hx - p.x, p.z), kind, R() < 0.3, foul, ft);
    for (let t = 0; t < 260; t++) { maybeRise(g, A, R, 0.01); tickAll(g, A); }
  },
  // Free loose balls: rebounds, strips (deflect credit), tip-off taps, a ball wedged on the iron.
  loose(g, A, R) {
    const b = g.ball;
    const hx = attackX(g.poss), s = Math.sign(hx);
    const mode = R();
    if (mode < 0.25) {
      // wedged on the back iron, not moving
      Object.assign(b, { state: R() < 0.5 ? 'shot' : 'loose', x: hx + s * (RIM.R + 0.03), y: RIM.Y + BALL_R + RIM.TUBE + 0.01, z: R() < 0.3 ? 0 : R() * 0.2 - 0.1, vx: 0, vy: 0, vz: 0, lastSide: g.poss, lastId: off(g)[0].id, flightT: 1, noPickId: 0, noPickT: 0 });
      g.shot = { shooter: off(g)[0].id, side: g.poss, three: false, kind: 'jumper', foul: 0, ft: null, resolved: false, make: R() < 0.5, ast: 0 };
    } else {
      const p = pick(R, g.players);
      Object.assign(b, { state: 'loose', x: p.x + R() * 2 - 1, y: 0.2 + R() * 3, z: p.z + R() * 2 - 1, vx: R() * 6 - 3, vy: R() * 4 - 2, vz: R() * 6 - 3, lastSide: R() < 0.5 ? 0 : 1, lastId: p.id, flightT: 0, rimTouched: R() < 0.5, noPickId: p.id, noPickT: R() < 0.5 ? 0.2 : 0 });
      g.reboundable = R() < 0.5;
      g.shot = R() < 0.5 ? { shooter: off(g)[1].id, side: g.poss, three: R() < 0.4, kind: 'jumper', foul: 0, ft: null, resolved: true, make: false, ast: 0 } : null;
      g.deflect = R() < 0.3 ? { by: def(g)[0].id, from: off(g)[0].id, pick: R() < 0.5 } : null;
      g.tipLive = R() < 0.1;
    }
    for (let t = 0; t < 200; t++) tickAll(g, A);
  },
  // Free throws: setup, press/hold/release from a human or the bot timing, flight to the result.
  ft(g, A, R) {
    const p = pick(R, off(g));
    g.phase = 'ft';
    const of = 1 + Math.floor(R() * 3);
    g.ft = { shooter: p.id, side: p.side, n: 1 + Math.floor(R() * of), of, t: 0, state: 'wait' };
    A.ftStart();
    const press = Math.floor(R() * 30), let0 = press + 1 + Math.floor(R() * 75);
    for (let t = 0; t < 120; t++) {
      if (g.ft && g.ft.state === 'wait' && g.ft.shooter === p.id) {
        const held = t >= press && t < let0;
        A.ftInput(p, held, t === press);
      }
      tickAll(g, A);
    }
  },
  // Pure queries game.js and bots.js make (values pushed to the log).
  queries(g, A, R) {
    for (let i = 0; i < 12; i++) {
      const p = pick(R, g.players), t = pick(R, g.players);
      const hx = attackX(p.side), d = Math.hypot(hx - p.x, p.z), three = R() < 0.4;
      const type = pick(R, ['jumper', 'stepback', 'hook']);
      const c = A.contestAt(p.side, p.height, p.x, p.z, hx);
      const grade = R() < 0.5 ? null : { perfect: R() < 0.3, diff: R() * 0.5 };
      g.log.push(['q', c, A.botShotProb(p, d, three, c, type, grade), A.jumperBase(p, d, three, type), A.alleyEligible(p, t), A.contestRim(p), A.assistFor(p),
        A.driveY(pick(R, ['layup', 'dunk', 'alleyoop']), R(), R()), A.drivePos({ sx: p.x, sz: p.z, ex: hx, ez: 0 }, R())]);
      if (grade) g.log.push(['jp', A.jumperProb(p, d, three, type, grade, c)]);
    }
  },
};

const tally = new Map();
function countEvents(name, events, log) {
  const t = tally.get(name) || new Map();
  for (const e of events) t.set(e.k, (t.get(e.k) || 0) + 1);
  for (const l of log) t.set('@' + l[0], (t.get('@' + l[0]) || 0) + 1);
  tally.set(name, t);
}

function runSide(Cls, seed, name, api) {
  const g = new Cls(seed * 7919 + 13, seed % 6);
  const R = populate(g, seed, seed % 2);
  SCENARIOS[name](g, api(g), R);
  return g;
}

for (const name of Object.keys(SCENARIOS)) {
  test(`parity: ${name} × ${N} seeds (v2 methods vs server/sim, and sim on a v3-shaped room)`, () => {
    for (let seed = 1; seed <= N; seed++) {
      const a = runSide(V2Game, seed, name, v2Api);
      const da = dump(a);                 // fires the pending timers (nextFT etc.) into the log
      const evA = a.events.slice(), logA = a.log.slice();
      const db = dump(runSide(SimGame, seed, name, simApi));
      assert.deepStrictEqual(db, da, `${name} seed ${seed}: SimGame differs from v2`);
      const dc = dump(runSide(BareGame, seed, name, simApi));
      assert.deepStrictEqual(dc, da, `${name} seed ${seed}: BareGame (sim fallbacks) differs from v2`);
      countEvents(name, evA, logA);
    }
  });
}

// The scenarios must actually reach the branches they claim to cover.
test('parity scenarios cover the resolver outcomes', () => {
  const need = {
    jumper: ['release', 'gather', 'drive', 'move', '@score', 'rim', 'rebound', 'block', '@foul'],
    drive: ['drive', 'block', '@score', 'rim', 'rebound', '@foul'],
    pass: ['pass', 'alleyoop', 'steal', '@give', '@control', '@score'],
    move: ['move', 'ankle'],
    swipe: ['swipe', 'steal', '@foul', '@give'],
    contact: ['@foul'],
    flight: ['rim', 'board', '@score', 'rebound', 'block', 'bounce', 'ftresult', '@foul', '@nextFT'],
    loose: ['rim', 'rebound', 'steal', '@tip', '@give'],
    ft: ['ftstart', 'release', 'ftresult', '@score'],
    queries: ['@q', '@jp'],
  };
  const lines = [];
  for (const [name, keys] of Object.entries(need)) {
    const t = tally.get(name) || new Map();
    lines.push(`${name}: ` + keys.map((k) => `${k}=${t.get(k) || 0}`).join(' ') + '   | all: ' + [...t].map(([k, v]) => `${k}=${v}`).join(' '));
  }
  console.log('  ' + lines.join('\n  '));
  for (const [name, keys] of Object.entries(need)) {
    const t = tally.get(name) || new Map();
    for (const k of keys) assert.ok((t.get(k) || 0) > 0, `${name} never produced ${k}`);
  }
});
