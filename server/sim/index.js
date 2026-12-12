// Outcome resolvers (package C, V3_DESIGN §5.9). Every function takes the Game `g` first.
// Wave 1 step 1: the v2 resolvers extracted from game.js with identical behaviour
// (tests/v3/resolve/parity.test.mjs proves it draw for draw against a frozen copy of the v2 methods).
// The v3 resolvers (Clean Release, Finish Window, Dish System, Contact Resolver, Board Read …)
// replace them module by module in Waves 2–4 behind the same entry points.
// Where B has already moved a v2 resolver body onto v3 body fields (Gas Tank via g.spendGas, the
// timed press record p.press/p.shotMs, the onShotStart hook), the module follows game.js when the
// room provides them and the frozen v2 rule otherwise; tests/v3/resolve/ingame-switch.test.mjs
// proves the live Game plays the identical seeded game either way.
//
// Wave 2 (v3 bodies = bodies with B's `press` field; v2 bodies keep the frozen rules above):
//   shot.js  — Clean Release (GP §8): launcher kinds, ideal/width (shared/release.js when it agrees),
//              Pressure Score, grade + whites, FLIGHT_LAG launch, pump fake + bites, shot cancel,
//              Through Step, Line Routine FTs (ftIdle), expectedMake, swOf.
//   moves.js — Freeze & Drop (freezeCheck on the shared p.mv), collision ball loss (collisionCheck),
//              and a server move FSM for rooms without the shared handler step.
//
// Call-site map for game.js (v2 Game method → this module):
//   startShot(p, inp, sprint)      → shot.start(g, p, inp, sprint)
//   updateJumper(p)                → shot.tick(g, p)
//   releaseJumper(p, rel)          → shot.release(g, p, rel)   (rel = {at} | {t} | {seq, ms})
//   launchShot(p, make, d, kind, three, foul, ft) → shot.launch(g, ...)
//   launchBall(sx..tz, T)          → shot.launchBall(g, ...)
//   contestAt / jumperBase / botShotProb / jumperProb / assistFor → shot.* (same args, g first;
//                                    jumperBase is pure: shot.jumperBase(p, d, three, type))
//   startDrive(p, kind, inp)       → finish.start(g, p, kind, inp)
//   updateDrive(p)                 → finish.tick(g, p)
//   finishDrive(p)                 → finish.release(g, p)
//   rollDriveFoul / contestRim     → finish.rollFoul / finish.contestRim (g first)
//   driveY(kind, u, vert) / drivePos(dr, u) → finish.driveY / finish.drivePos (pure)
//   startMove(p, kind, inp)        → moves.start(g, p, kind, inp)
//   updateMove(p)                  → moves.tick(g, p)
//   ankleCheck(p, mv) / stumble(o, by) → moves.freezeCheck / moves.stumble (g first)
//   jump(p)                        → defense.rise(g, p)
//   trySteal(p)                    → defense.swipe(g, p)
//   checkBlock(b)                  → defense.blockCheck(g, b)
//   checkDriveBlock(p)             → defense.driveBlockCheck(g, p)
//   wallStep(p, dir, lunge)        → defense.wallStep(g, p, dir, lunge)
//   startPlant(p)                  → defense.plant(g, p)
//   intentionalFoul(def)           → defense.hack(g, def)
//   beginFT()                      → ft.start(g)
//   ftInput(p, held, edge)         → ft.input(g, p, held, edge)
//   releaseFT(p)                   → ft.release(g, p)
//   alleyEligible(p, t)            → pass.alleyEligible(g, p, t)
//   passTo(p, t, lob)              → pass.throw(g, p, t, lob)  (v2 3-arg form; the inbound tag is B's)
//   throwAlleyOop(p, t)            → pass.alleyOop(g, p, t)
//   catchPass(t)                   → pass.catch(g, t)
//   interceptCheck(o, P)           → pass.intercept(g, o, P)
//   updatePass()                   → pass.tick(g)
//   collidePlayers()               → contact.resolvePairs(g)
//   contactFoul(a, c)              → contact.foul(g, a, c)
//   updateBall()                   → game.js keeps the held-ball carry (B's dribble ball) and, as v2
//                                    does, clears ball.stuck for held/pass; 'pass' → pass.tick(g);
//                                    'shot'/'loose'/'dead' → boards.flight(g)
//   rimOut / rollIn / unstickRim / collideRim / collideBoard → boards.* (g first); collideRim is
//                                    also exported as boards.onRimHit
//   shotMissed()                   → boards.miss(g)
//   tryPickup(b)                   → boards.claim(g, b)
//   (foul odds)                    → whistle.dials(tier, room)
// §5.9 names with no v2 code path yet (moves.collisionCheck, defense.handSwipe, defense.laneJump,
// boards.goaltend) are added by the Wave 2–3 resolvers; until then game.js has nothing to call.
//
// Game members used (all on the v2 Game today; the v3 names of §5.9 are used when the v2 one is gone):
//   state  g.bodies|g.players, g.ball, g.phase, g.clock, g.shotClock, g.settings, g.tickN, g.poss,
//          g.shot, g.assist, g.deflect, g.reboundable, g.scOff, g.ft, g.clockRun, g.tipLive
//   calls  g.rng(), g.event(e), g.later(sec, fn, tag), g.give(p, how), g.callFoul(def, off, kind, fts),
//          g.setControl(seat, body), g.resetBody(p, x, z, f), g.doTip(p), g.nextFT(), g.scoreBasket(hx),
//          g.startAction|g.setAction, g.stat|g.statAdd, g.profileFor(side), g.byId(id), g.isHuman(p)
// No Math.random anywhere under server/sim (C-1): every draw goes through the room's seeded g.rng.
import { ACTIONS, ACTION_DUR, ANIM } from '../../shared/constants.js';
import * as bots from '../bots.js';
import * as shotM from './shot.js';

export * as shot from './shot.js';
export * as finish from './finish.js';
export * as pass from './pass.js';
export * as moves from './moves.js';
export * as defense from './defense.js';
export * as contact from './contact.js';
export * as boards from './boards.js';
export * as whistle from './whistle.js';

// Free-throw entry points live in shot.js (they share the release grade and launchShot).
export const ft = Object.freeze({ start: shotM.ftStart, input: shotM.ftInput, release: shotM.ftRelease });

// Stat array layout of the 'stats' message (CONTRACT §5): pts reb ast stl blk fgm fga tpm tpa ftm fta pf min.
export const STAT = Object.freeze({ PTS: 0, REB: 1, AST: 2, STL: 3, BLK: 4, FGM: 5, FGA: 6, TPM: 7, TPA: 8, FTM: 9, FTA: 10, PF: 11, MIN: 12, TOV: 13 });

const ACT = Object.fromEntries(ACTIONS.map((a, i) => [a, i]));

// ------------------------------------------------------------------ shared helpers (pure or g-routed)
export function clamp(v, a, b) { return v < a ? a : v > b ? b : v; }
export function r2(v) { return Math.round(v * 100) / 100; }

// All ten bodies (v3 name `bodies`, v2 name `players`).
export function bodies(g) { return g.bodies || g.players; }

export function byId(g, id) {
  if (g.byId) return g.byId(id);
  for (const p of bodies(g)) if (p.id === id) return p;
  return undefined;
}

// Uniform draw in [a, b) from the room RNG (one g.rng() call, exactly like v2 Game.rand).
export function rand(g, a, b) { return a + g.rng() * (b - a); }

export function isHuman(g, p) { return g.isHuman ? g.isHuman(p) : !!p.ctrl; }

// Mindset profile driving `side`'s bots (D's profileFor; Game.profileFor wraps it).
export function profile(g, side) { return g.profileFor ? g.profileFor(side) : bots.profileFor(g, side); }

export function handTop(p) { return p.y + p.height * 1.33 + 0.12; }

export function handler(g) { return g.ball.state === 'held' ? byId(g, g.ball.owner) : null; }

export function nearestDefender(g, p) {
  let best = null, bd = 1e9;
  for (const o of bodies(g)) {
    if (o.side === p.side) continue;
    const d = Math.hypot(o.x - p.x, o.z - p.z);
    if (d < bd) { bd = d; best = o; }
  }
  return best;
}

// Box-score increment. v2 Game.stat(p, col, n); v3 g.statAdd(pid, col, n); else write the row.
export function stat(g, p, k, n = 1) {
  if (g.stat) { g.stat(p, k, n); return; }
  if (!p) return;
  if (g.statAdd) { g.statAdd(p.id, k, n); return; }
  p.st[k] += n; g.statsDirty = true;
}

// Start an action clip on a body (v2 Game.startAction semantics: name from ACTIONS, start phase u0,
// manual = the resolver drives actU). Uses B's implementation when present so animSeq/actSeq
// bookkeeping stays in one place; otherwise the identical v2 body.
export function act(g, p, name, u0 = 0, manual = false) {
  if (g.startAction) { g.startAction(p, name, u0, manual); return; }
  if (!(p.act === ACT[name] && u0 > 0)) p.animSeq = (p.animSeq + 1) & 255;
  p.actSeq = p.ctrl ? p.ctrl.curSeq : 0;
  p.act = ACT[name]; p.actT = 0; p.actDur = ACTION_DUR[name]; p.actU0 = u0; p.actU = u0;
  p.actManual = manual; p.actLoop = name === 'celebrate';
}

// Start a v3 action by ANIM key (name or index) lasting `dur` s — B's g.setAction (§5.9) when
// present, otherwise the identical body (bumps animSeq, stamps actSeq with the input seq).
export function setAction(g, p, key, dur, loop = false) {
  if (g.setAction) { g.setAction(p, key, dur, loop); return; }
  const k = typeof key === 'number' ? key : (ANIM[key] ?? 0);
  p.animSeq = (p.animSeq + 1) & 255;
  p.actSeq = p.ctrl ? p.ctrl.curSeq : 0;
  p.act = 0; p.akey = k; p.actT = 0; p.actDur = Math.max(1e-3, dur || 1); p.actU0 = 0; p.actU = 0;
  p.actManual = false; p.actLoop = !!loop;
}

// Energy (GP §6): a room running the Gas Tank exposes B's g.spendGas(p, amount); the v2 room
// spends stamina directly. `amount` uses the GP.GAS sign convention (B's spendGas owns it).
export function hasGas(g) { return typeof g.spendGas === 'function'; }
export function spend(g, p, amount, v2Stamina) {
  if (hasGas(g)) g.spendGas(p, amount);
  else if (v2Stamina) p.stamina = Math.max(0, p.stamina - v2Stamina);
}

// The timed press record (row shotMs, GP §3.4) ends with the action that consumed it. Only bodies
// that carry one (B's v3 body fields) are touched.
export function clearPress(p) { if ('press' in p) { p.press = null; p.shotMs = 0; } }
