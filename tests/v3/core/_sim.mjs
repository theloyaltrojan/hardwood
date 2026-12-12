// Package A test helpers: bare shared-sim bodies, and scripted server rooms (frozen bots, one fake
// human seat) for running the same scenarios through game.js.
import { makeRoom, runUntil, fakeConn } from '../_harness.mjs';
import { sanitizePrefs } from '../../../server/game.js';
import { DT, decodeRow } from '../../../shared/constants.js';
import { stepMovement } from '../../../shared/movement.js';

export { DT, decodeRow, fakeConn };
export const D2R = Math.PI / 180;
export const wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a));

// A fresh body for the shared sim: no ball, full gas, standing at (x, z) facing +x.
export function body(o = {}) {
  return { id: 1, x: -10, z: 0, y: 0, vx: 0, vz: 0, vy: 0, facing: Math.PI / 2, height: 1.95, gas: 1, tank: 1, burst: 3, hasBall: false, locked: false, ...o, r: { speed: 75, ...(o.r || {}) } };
}

// Step a shared-sim body with a constant (or per-frame) input for n frames; onFrame(p, i) after each.
export function run(p, inp, n, ctx = {}, onFrame) {
  for (let i = 0; i < n; i++) {
    const f = typeof inp === 'function' ? inp(p, i) : inp;
    stepMovement(p, f, ctx, DT);
    if (onFrame && onFrame(p, i) === false) break;
  }
  return p;
}

// Idle dummy seats on every bot (no input → the body holds still).
export function freezeBots(g) {
  for (const p of g.players) {
    if (p.ctrl) continue;
    p.ctrl = {
      id: -p.id, dummy: true, conn: null, name: 'bot', lock: true, side: p.side, body: p, queue: [],
      last: { seq: 0, mx: 0, mz: 0, rx: 0, rz: 0, b: 0, e: null, eu: null },
      lastSeq: 0, curSeq: 0, recvSeq: 0, recvB: 0, budget: 0, prev: 0, starve: 0, tickDone: -1, rsArmed: true,
      prefs: sanitizePrefs({}), g: { down: {}, lastTap: {}, tagsUntil: -1 }, skip: true, coachT: [],
    };
  }
}

// A seeded room in live play with a held ball and a free handler.
export function liveRoom(seed, settings = {}) {
  const room = makeRoom({ seed, quarter: 300, ...settings });
  const g = room.game;
  runUntil(room, () => g.phase === 'play' && g.ball.state === 'held' && g.handler() && g.handler().state === 'free' && g.handler().y === 0 && !g.inb && !g.hold, 60 * 90);
  for (const p of g.players) if (p.state === 'free' && p !== g.handler()) { p.y = 0; p.vy = 0; }
  return { room, g };
}

// Seat a human on `body` and freeze every other body.
export function humanOn(g, b, prefs = {}) {
  const conn = fakeConn();
  const seat = g.addHuman(conn, 'u', b.side, true, prefs);
  if (seat.body !== b) g.setControl(seat, b);
  freezeBots(g);
  return { seat, conn };
}

// Park every body except `keep` along the far sideline (z = +7), spread in x, away from (x0, z0).
export function park(g, keep) {
  let i = 0;
  for (const o of g.players) {
    if (keep.includes(o)) continue;
    o.x = -12 + i * 3; o.z = 7.2; o.vx = o.vz = 0; o.spd = 0; o.y = 0; o.vy = 0;
    i++;
  }
}

// One input frame for `seat` and one server tick. Returns the seq used.
export function tick(g, seat, inp = {}) {
  const s = seat.recvSeq + 1;
  g.onInput(seat, { s, mx: 0, mz: 0, rx: 0, rz: 0, b: 0, ...inp });
  g.tick();
  return s;
}

// Reset a server body to a standing start with the given ratings.
export function standAt(p, x, z, ratings = {}, height = 1.95) {
  Object.assign(p, { x, z, vx: 0, vz: 0, y: 0, vy: 0, spd: 0, hdg: Math.PI / 2, facing: Math.PI / 2, mode: 'run', plantT: 0, launchT: 0,
    hipT: 0, slideT: 0, gas: 1, tank: 1, stamina: 1, burst: 3, height, state: 'free', exitHdg: Math.PI / 2, plantSpd: 0, latSign: 0,
    burstLaunch: false, quick: false, stance: false, sprinting: false, sprintHeld: false, breakawayTimes: null, stanceTarget: null, stanceWant: false });
  p._lvx = 0; p._lvz = 0;
  Object.assign(p.r, ratings);
}

// Least-squares (Kåsa) circle fit through points [[x, z], …] → radius.
export function fitRadius(pts) {
  let sx = 0, sz = 0;
  for (const [x, z] of pts) { sx += x; sz += z; }
  const mx = sx / pts.length, mz = sz / pts.length;
  let suu = 0, svv = 0, suv = 0, suuu = 0, svvv = 0, suvv = 0, svuu = 0;
  for (const [x, z] of pts) {
    const u = x - mx, v = z - mz;
    suu += u * u; svv += v * v; suv += u * v; suuu += u * u * u; svvv += v * v * v; suvv += u * v * v; svuu += v * u * u;
  }
  const a1 = suu, b1 = suv, c1 = 0.5 * (suuu + suvv), a2 = suv, b2 = svv, c2 = 0.5 * (svvv + svuu);
  const det = a1 * b2 - a2 * b1;
  const uc = (c1 * b2 - c2 * b1) / det, vc = (a1 * c2 - a2 * c1) / det;
  return Math.sqrt(uc * uc + vc * vc + (suu + svv) / pts.length);
}
