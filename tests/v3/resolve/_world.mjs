// Test world for the resolver parity suite: a minimal Game with the v2 infrastructure methods the
// resolvers call (the same object type on both sides of a comparison), a seeded state generator,
// and a canonical state dump. Only the resolver code differs between the two sides:
//   V2Game   — the frozen v2 methods (fixtures/v2-resolvers.mjs) mixed into the prototype;
//   SimGame  — no resolver methods at all; the test calls server/sim/* directly;
//   BareGame — SimGame minus startAction/stat/profileFor/tierOf/byId/isHuman/players, so the sim
//              falls back to its own helpers (v3 member names: bodies, no v2 extras).
import { ACTIONS, ACTION_DUR, SHOT_CLOCK, ROLES, TEAM_SIZE, attackX } from '../../../shared/constants.js';
import { mulberry32 } from '../../../shared/movement.js';
import * as bots from '../../../server/bots.js';
import { V2_RESOLVERS } from './fixtures/v2-resolvers.mjs';

const ACT = Object.fromEntries(ACTIONS.map((a, i) => [a, i]));

export class MiniGame {
  constructor(seed, difficulty = 2) {
    this.rng = mulberry32(seed);
    this.settings = { home: 0, away: 1, quarter: 300, difficulty };
    this.players = [];
    this.seats = [];
    this.tickN = 1000;
    this.phase = 'play';
    this.clock = 200; this.shotClock = 14; this.poss = 0;
    this.shot = null; this.assist = null; this.deflect = null; this.reboundable = false; this.scOff = false;
    this.ft = null; this.clockRun = true; this.tipLive = false; this.inb = null;
    this.tf = [0, 0];
    this.timers = [];
    this.events = [];
    this.log = [];
    this.statsDirty = false;
    this.ball = {
      x: 0, y: 1, z: 0, vx: 0, vy: 0, vz: 0, state: 'dead', owner: 0, flightT: 0, rimTouched: false, boardTouched: false,
      lastSide: -1, lastId: 0, pass: null, blockChecked: new Set(), noPickId: 0, noPickT: 0, bounceT: 0,
    };
  }
  // --- v2 infrastructure (verbatim semantics from game.js; shared by every side of a comparison)
  byId(id) { return this.players.find((p) => p.id === id); }
  handler() { return this.ball.state === 'held' ? this.byId(this.ball.owner) : null; }
  handTop(p) { return p.y + p.height * 1.33 + 0.12; }
  rand(a, b) { return a + this.rng() * (b - a); }
  isHuman(p) { return !!p.ctrl; }
  nearestDefender(p) {
    let best = null, bd = 1e9;
    for (const o of this.players) {
      if (o.side === p.side) continue;
      const d = Math.hypot(o.x - p.x, o.z - p.z);
      if (d < bd) { bd = d; best = o; }
    }
    return best;
  }
  profileFor(side) { return bots.profileFor(this, side); }
  tierOf(side) { return this.profileFor(side).tier; }
  event(e) { this.events.push(e); }
  later(sec, fn, tag) { this.timers.push({ t: sec, fn, tag }); }
  stat(p, k, n = 1) { if (p) { p.st[k] += n; this.statsDirty = true; } }
  startAction(p, name, u0 = 0, manual = false) {
    if (!(p.act === ACT[name] && u0 > 0)) p.animSeq = (p.animSeq + 1) & 255;
    p.actSeq = p.ctrl ? p.ctrl.curSeq : 0;
    p.act = ACT[name]; p.actT = 0; p.actDur = ACTION_DUR[name]; p.actU0 = u0; p.actU = u0;
    p.actManual = manual; p.actLoop = name === 'celebrate';
  }
  resetBody(p, x, z, facing) {
    Object.assign(p, {
      x, z, y: 0, vx: 0, vz: 0, vy: 0, facing: facing ?? p.facing, state: 'free', post: false,
      shootHold: 0, jumper: null, drive: null, move: null, stumbleT: 0, act: 0, actU: 0, actManual: false, actLoop: false,
    });
    p.ai.plan = null; p.ai.cut = null; p.ai.screen = false;
  }
  // Flow calls owned by game.js: recorded (and the ball state they set), identical on both sides.
  give(p, how) {
    const b = this.ball;
    b.state = 'held'; b.owner = p.id; b.pass = null; b.lastSide = p.side; b.lastId = p.id;
    b.vx = b.vy = b.vz = 0;
    this.deflect = null;
    if (p.side !== this.poss) { this.poss = p.side; this.shotClock = SHOT_CLOCK; this.assist = null; }
    this.log.push(['give', p.id, how]);
  }
  callFoul(def, off, kind, fts) {
    def.st[11]++; this.statsDirty = true;
    this.tf[def.side]++;
    this.log.push(['foul', def.id, off.id, kind, fts]);
    const b = this.ball; b.state = 'dead'; b.owner = 0; b.pass = null;
    this.shot = null;
  }
  setControl(seat, body) { this.log.push(['control', seat.id, body.id]); return true; }
  doTip(p) { this.log.push(['tip', p.id]); this.tipLive = false; }
  nextFT() { this.log.push(['nextFT']); }
  scoreBasket(hx) {
    this.log.push(['score', hx, this.shot ? this.shot.shooter : 0]);
    const b = this.ball; b.state = 'dead'; b.owner = 0; b.vx *= 0.15; b.vz *= 0.15;
    this.shot = null; this.reboundable = false;
  }
}

export class V2Game extends MiniGame {}
Object.assign(V2Game.prototype, V2_RESOLVERS);

export class SimGame extends MiniGame {}

// v3-shaped room: `bodies`, `statAdd`, `setAction`-only names; none of the v2 helpers the sim can
// replace locally. Proves the fallbacks in server/sim/index.js are the v2 behaviour too.
export class BareGame extends MiniGame {
  get bodies() { return this.players; }
  statAdd(pid, col, n) { const p = this.players.find((q) => q.id === pid); p.st[col] += n; this.statsDirty = true; }
}
for (const k of ['byId', 'startAction', 'stat', 'profileFor', 'tierOf', 'isHuman', 'handler', 'handTop', 'rand', 'nearestDefender']) {
  Object.defineProperty(BareGame.prototype, k, { value: undefined, writable: true, configurable: true });
}

// ------------------------------------------------------------------ seeded state generator
export function makeBody(side, slot) {
  return {
    id: side * TEAM_SIZE + slot + 1, side, slot, role: ROLES[slot].role, height: ROLES[slot].height,
    r: { ovr: 75, three: 75, mid: 75, close: 75, dunk: 75, speed: 75, def: 75, reb: 75 },
    x: 0, z: 0, y: 0, vx: 0, vz: 0, vy: 0, facing: 0, stamina: 1, vert: 0.7, post: false,
    state: 'free', act: 0, actT: 0, actDur: 1, actU0: 0, actU: 0, actManual: false, actLoop: false,
    shootHold: 0, jumper: null, drive: null, move: null, stumbleT: 0,
    stealCd: 0, moveCd: 0, jumpCd: 0, stealPressT: 0, foulCd: 0,
    ctrl: null, ai: bots.newAI ? bots.newAI() : { prev: 0, plan: null, screen: false }, st: new Array(13).fill(0),
    animSeq: 0, actSeq: 0,
  };
}

// Fill g with a random but reproducible scene: offence (side `off`) around its attacking half,
// defence nearby, ratings/heights/velocities/air time spread, 0–2 human seats.
export function populate(g, seed, off = 0) {
  const R = mulberry32(seed ^ 0x5bd1e995);
  const u = (a, b) => a + R() * (b - a);
  const hx = attackX(off), s = Math.sign(hx);
  g.poss = off;
  for (let side = 0; side < 2; side++) for (let slot = 0; slot < TEAM_SIZE; slot++) {
    const p = makeBody(side, slot);
    for (const k in p.r) p.r[k] = Math.round(u(35, 99));
    p.height = u(1.82, 2.16);
    p.vert = u(0.3, 1);
    p.stamina = u(0.2, 1);
    // offence 0.5–9 m from its rim, defence a little closer to the rim
    const d = side === off ? u(0.6, 9) : u(0.4, 7.5), a = u(-1.45, 1.45);
    p.x = hx - s * Math.cos(a) * d; p.z = Math.sin(a) * d;
    p.facing = u(-Math.PI, Math.PI);
    const sp = u(0, 7.5), va = u(-Math.PI, Math.PI);
    p.vx = Math.cos(va) * sp; p.vz = Math.sin(va) * sp;
    if (R() < 0.25) { p.y = u(0.05, 0.9); p.vy = u(-2, 3); }
    if (R() < 0.06) p.state = 'stumble';
    p.ai.screen = R() < 0.1;
    p.stealPressT = R() < 0.2 ? 0.2 : 0;
    p.moveCd = R() < 0.15 ? 0.3 : 0;
    p.foulCd = R() < 0.3 ? 0.5 : 0;
    p.animSeq = Math.floor(u(0, 255));
    g.players.push(p);
  }
  const humans = Math.floor(u(0, 3));
  for (let i = 0; i < humans; i++) {
    const p = g.players[Math.floor(u(0, 10))];
    if (p.ctrl) continue;
    const seat = { id: i + 1, side: p.side, lock: R() < 0.3, curSeq: Math.floor(u(1, 5000)), name: 'S' + i };
    p.ctrl = seat;
    g.seats.push(seat);
  }
  g.tickN = Math.floor(u(500, 50000));
  if (R() < 0.4) g.assist = { from: 1 + Math.floor(u(0, 5)) + off * 5, to: 1 + Math.floor(u(0, 5)) + off * 5, tick: g.tickN - Math.floor(u(0, 400)), side: off };
  return R;
}

// Put the ball in p's hands (no hooks).
export function hold(g, p) {
  const b = g.ball;
  Object.assign(b, { state: 'held', owner: p.id, pass: null, lastSide: p.side, lastId: p.id, vx: 0, vy: 0, vz: 0, x: p.x, y: 1, z: p.z });
}

// Simple shared body integration for bodies the resolvers don't script (airborne defenders fall).
export function stepFree(g, DT) {
  for (const p of g.players) {
    if (p.state === 'drive') continue;
    if (p.y > 0 || p.vy > 0) { p.vy -= 8 * DT; p.y += p.vy * DT; if (p.y <= 0) { p.y = 0; p.vy = 0; } }
    for (const k of ['stealCd', 'moveCd', 'jumpCd', 'stealPressT', 'foulCd']) p[k] = Math.max(0, p[k] - DT);
  }
}

// ------------------------------------------------------------------ canonical dump
function canon(v, seen = new Set()) {
  if (v === null || typeof v !== 'object') return typeof v === 'function' ? '[fn]' : v;
  if (v instanceof Set) return { $set: [...v].sort() };
  if (Array.isArray(v)) return v.map((x) => canon(x, seen));
  const o = {};
  for (const k of Object.keys(v).sort()) {
    if (k === 'ctrl') { o.ctrl = v.ctrl ? v.ctrl.id : null; continue; }
    if (k === 'fn') continue;
    o[k] = canon(v[k], seen);
  }
  return o;
}

// Everything a resolver can touch, plus the next three RNG draws (equal draws ⇒ equal draw count).
export function dump(g) {
  for (const t of g.timers) t.fn();
  const ahead = [g.rng(), g.rng(), g.rng()];
  return canon({
    players: g.players, ball: g.ball, shot: g.shot, assist: g.assist, deflect: g.deflect,
    reboundable: g.reboundable, scOff: g.scOff, ft: g.ft, phase: g.phase, clockRun: g.clockRun, tipLive: g.tipLive,
    inb: g.inb, shotClock: g.shotClock, poss: g.poss, tf: g.tf, statsDirty: g.statsDirty,
    timers: g.timers.map((t) => [t.t, t.tag]), events: g.events, log: g.log, ahead,
  });
}
