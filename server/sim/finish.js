// Finishes at the rim (GP §9): layup, dunk, eurostep and the alley-oop finish. Wave 1 step 1: the
// v2 drive resolvers extracted unchanged — scripted path and height profile, foul roll at the
// start, block checks while airborne, make roll at the release point. The v3 Finish Window
// (gather timing, contact gates, Sky Feed, Glass Toss) replaces them in Wave 4.
import { RIM, DT, ACTION_DUR, GP, attackX } from '../../shared/constants.js';
import { STAT as S, clamp, bodies, byId, rand, act, stat, profile, isHuman, spend, clearPress } from './index.js';
import { launch, assistFor } from './shot.js';
import { driveBlockCheck } from './defense.js';
import { dials } from './whistle.js';

const tierOf = (g, side) => (g.tierOf ? g.tierOf(side) : profile(g, side).tier);

// Start a drive finish of `kind` ('layup' | 'dunk' | 'eurostep'); inp gives the euro side.
export function start(g, p, kind, inp) {
  const hx = attackX(p.side);
  const dx = p.x - hx, dz = p.z, d = Math.hypot(dx, dz) || 1, ux = dx / d, uz = dz / d;
  const dr = { kind, t: 0, sx: p.x, sz: p.z, released: false, foul: 0, bc: new Set(), euro: null, preT: 0, passQ: 1 };
  if (kind === 'eurostep') {
    const lx = -uz, lz = ux;
    const sideSign = inp && ((inp.mx || 0) * lx + (inp.mz || 0) * lz) < 0 ? -1 : 1;
    const E = { x: hx + ux * 1.6 - lx * sideSign * 0.35, z: uz * 1.6 - lz * sideSign * 0.35 };
    const M = { x: (p.x + E.x) / 2 + lx * sideSign * 0.6, z: (p.z + E.z) / 2 + lz * sideSign * 0.6 };
    dr.euro = { P0: { x: p.x, z: p.z }, M, E };
    dr.ex = hx + ux * 0.7; dr.ez = uz * 0.7;
    act(g, p, 'eurostep');
  } else {
    const endR = kind === 'dunk' ? 0.45 : 0.7;
    dr.ex = hx + ux * endR; dr.ez = uz * endR;
    act(g, p, kind);
  }
  p.state = 'drive';
  p.drive = dr;
  p.facing = Math.atan2(hx - p.x, -p.z);
  dr.foul = rollFoul(g, p);
  spend(g, p, GP.GAS.JUMP, kind === 'dunk' ? 0.03 : 0);   // v2: only a dunk cost stamina
  clearPress(p);   // a drive is not a timed jumper (Finish Window lands in Wave 4)
  g.event({ k: 'drive', id: p.id, kind });
}

// Defender (id) who will be called for a foul on this drive, or 0. One roll at the start.
export function rollFoul(g, p) {
  const hx = attackX(p.side);
  const ux = hx - p.x, uz = -p.z, ul = Math.hypot(ux, uz) || 1;
  let best = null, bs = 0;
  for (const o of bodies(g)) {
    if (o.side === p.side || o.state === 'stumble') continue;
    const W = dials(tierOf(g, o.side), g.settings).drive;
    const rx = o.x - p.x, rz = o.z - p.z, d = Math.hypot(rx, rz);
    const t = (rx * ux + rz * uz) / ul, lat = Math.abs(rx * uz - rz * ux) / ul;
    const inPath = t > W.pathBack && t < ul + W.pathAhead && lat < W.pathLat;
    if (d > W.near && !inPath) continue;
    const moving = Math.hypot(o.vx, o.vz) > W.moving;
    const s = (inPath ? W.inPath : W.offPath) + (moving ? W.movingAdd : 0) + (o.y > W.airY ? W.airAdd : 0);
    if (s > bs) { bs = s; best = o; }
  }
  return best && g.rng() < bs ? best.id : 0;
}

// Body height over the finish (u = 0..1 of the clip) for a finish kind and vertical rating.
export function driveY(kind, u, vert) {
  const prof = kind === 'layup'
    ? { t0: 0.22, tp: 0.5, t1: 0.85, h: 0.45 + 0.4 * vert, hang: 0 }
    : kind === 'dunk'
      ? { t0: 0.22, tp: 0.52, t1: 0.98, h: 0.7 + 0.35 * vert, hang: 0.82 }
      : { t0: 0.1, tp: 0.4, t1: 0.98, h: 0.75 + 0.3 * vert, hang: 0.82 };
  if (u <= prof.t0 || u >= prof.t1) return 0;
  if (u < prof.tp) return prof.h * Math.sin(((u - prof.t0) / (prof.tp - prof.t0)) * Math.PI / 2);
  if (prof.hang && u < prof.hang) return prof.h * (1 - 0.1 * (u - prof.tp) / (prof.hang - prof.tp));
  const from = prof.hang || prof.tp, h0 = prof.hang ? prof.h * 0.9 : prof.h;
  return h0 * Math.cos(((u - from) / (prof.t1 - from)) * Math.PI / 2);
}

// Ground position along the drive path at u (eased over the first 60 %).
export function drivePos(dr, u) {
  const e = 1 - Math.pow(1 - clamp(u / 0.6, 0, 1), 2);
  return { x: dr.sx + (dr.ex - dr.sx) * e, z: dr.sz + (dr.ez - dr.sz) * e };
}

// Per-tick drive update ('drive' state): euro path, alley-oop approach and catch, path and
// height, airborne block checks, release at relU, landing.
export function tick(g, p) {
  const dr = p.drive;
  if (!dr) { p.state = 'free'; return; }
  const b = g.ball;
  dr.t += DT;
  if (dr.euro) {
    const u = Math.min(1, dr.t / ACTION_DUR.eurostep);
    const { P0, M, E } = dr.euro, k = 1 - u;
    const nx = k * k * P0.x + 2 * u * k * M.x + u * u * E.x, nz = k * k * P0.z + 2 * u * k * M.z + u * u * E.z;
    p.vx = (nx - p.x) / DT; p.vz = (nz - p.z) / DT; p.x = nx; p.z = nz; p.y = 0;
    p.actU = u;
    if (u >= 1) {
      dr.euro = null; dr.kind = 'layup'; dr.wasEuro = true; dr.t = 0; dr.sx = p.x; dr.sz = p.z;
      act(g, p, 'layup');
    }
    return;
  }
  if (dr.kind === 'alleyoop' && dr.preT > 0) {
    dr.preT -= DT;
    const k = Math.min(1, DT / Math.max(DT, dr.preT + DT));
    const nx = p.x + (dr.sx - p.x) * k, nz = p.z + (dr.sz - p.z) * k;
    p.vx = (nx - p.x) / DT; p.vz = (nz - p.z) / DT; p.x = nx; p.z = nz; p.y = 0;
    p.facing = Math.atan2(attackX(p.side) - p.x, -p.z);
    if (dr.preT <= 0) { dr.t = 0; act(g, p, 'alleyoop'); }
    else { p.act = 0; p.actU = 0; dr.t = 0; }
    return;
  }
  const dur = ACTION_DUR[dr.kind];
  const u = Math.min(1, dr.t / dur);
  const pos = drivePos(dr, u);
  p.vx = (pos.x - p.x) / DT; p.vz = (pos.z - p.z) / DT; p.x = pos.x; p.z = pos.z;
  p.y = driveY(dr.kind, u, p.vert);
  if (dr.kind === 'alleyoop') {
    p.actU = u;
    if (!dr.caught && u >= 0.35) {
      dr.caught = true;
      if (b.state === 'pass' && b.pass && b.pass.alley && b.pass.to === p.id) {
        const hy = p.y + p.height * 1.2;
        if (Math.hypot(b.x - p.x, b.y - hy, b.z - p.z) < 1.5) { g.give(p, 'pass'); g.assist = { from: dr.from, to: p.id, tick: g.tickN, side: p.side }; }
      }
    }
  }
  const holding = b.state === 'held' && b.owner === p.id;
  if (!dr.released && holding && p.y > 0.05) driveBlockCheck(g, p);
  const relU = dr.kind === 'layup' ? 0.55 : 0.6;
  if (!dr.released && u >= relU) {
    dr.released = true;
    if (b.state === 'held' && b.owner === p.id) release(g, p);
  }
  if (u >= 1) {
    p.state = 'free'; p.drive = null; p.y = 0; p.vy = 0; p.vx *= 0.3; p.vz *= 0.3;
    p.actManual = false;
  }
}

// Contest multiplier (1 = open) at the rim around finisher p.
export function contestRim(g, p) {
  let c = 1;
  for (const o of bodies(g)) {
    if (o.side === p.side || o.state === 'stumble') continue;
    const dd = Math.hypot(o.x - p.x, o.z - p.z);
    if (dd > 2.3) continue;
    const eff = dd - (o.height - p.height) * 0.8 - (o.y > 0.15 ? 0.45 : 0);
    const k = clamp((2.2 - eff) / 1.8, 0, 1);
    c = Math.min(c, 1 - 0.42 * k * (0.7 + 0.6 * o.r.def / 100));
  }
  return c;
}

// Release point of a finish: make roll, then a slam (ball placed at the iron) or a layup flight.
export function release(g, p) {
  const dr = p.drive;
  const b = g.ball;
  const hx = attackX(p.side);
  const c = contestRim(g, p);
  const kind = dr.kind;
  const slam = kind === 'dunk' || (kind === 'alleyoop' && p.r.dunk >= 55);
  let prob;
  if (kind === 'dunk') prob = (0.88 + 0.1 * p.r.dunk / 100) * (1 - (1 - c) * 0.45);
  else if (kind === 'alleyoop') prob = (0.8 + 0.15 * p.r.dunk / 100) * (1 - (1 - c) * 0.4) * dr.passQ;
  else prob = (0.58 + 0.3 * p.r.close / 100) * (dr.wasEuro ? 1 - (1 - c) * 0.55 : c);
  if (!isHuman(g, p)) prob *= profile(g, p.side).shotMul;
  const foul = dr.foul ? byId(g, dr.foul) : null;
  if (dr.foul) prob *= dials(tierOf(g, foul ? foul.side : 1 - p.side), g.settings).drive.makeMul;
  prob = clamp(prob, 0.05, 0.98);
  const make = g.rng() < prob;
  const shotKind = kind === 'alleyoop' ? 'alleyoop' : kind === 'dunk' ? 'dunk' : 'layup';
  if (slam) {
    const ox = p.x - hx, oz = p.z, ol = Math.hypot(ox, oz) || 1;
    if (make) Object.assign(b, { x: hx + (ox / ol) * 0.05, y: RIM.Y + 0.22, z: (oz / ol) * 0.05, vx: 0, vy: -4.5, vz: 0 });
    else Object.assign(b, { x: hx + (ox / ol) * 0.3, y: RIM.Y + 0.16, z: (oz / ol) * 0.3, vx: (ox / ol) * 2.6 + rand(g, -0.8, 0.8), vy: 2.8, vz: (oz / ol) * 2.6 + rand(g, -0.8, 0.8) });
    // a slam always hits iron (made or not)
    Object.assign(b, { state: 'shot', owner: 0, pass: null, flightT: 0, rimTouched: true, boardTouched: false, lastSide: p.side, lastId: p.id, noPickId: p.id, noPickT: 0.35 });
    b.blockChecked = new Set(bodies(g).map((q) => q.id));
    g.shot = { shooter: p.id, side: p.side, three: false, kind: shotKind, foul: foul ? foul.id : 0, ft: null, resolved: false, make, ast: kind === 'alleyoop' ? dr.from : assistFor(g, p) };
    g.reboundable = false;
    stat(g, p, S.FGA);
    if (!make) g.event({ k: 'rim', v: 3, hx });
  } else {
    const d = Math.hypot(hx - p.x, p.z);
    launch(g, p, make, d, 'layup', false, foul, null);
    g.shot.kind = shotKind;
    if (kind === 'alleyoop') g.shot.ast = dr.from;
    b.blockChecked = new Set(bodies(g).map((q) => q.id));
  }
}
