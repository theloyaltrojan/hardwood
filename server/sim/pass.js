// Passing (GP §10). Wave 1 step 1: the v2 pass resolvers extracted unchanged — homing bullet
// passes, ballistic lobs, the alley-oop throw, interceptions and the catch. The v3 Dish System
// (ballistic lead passes, accuracy, catch radius and dwell, passive deflection, Lane Jump, REL_MS)
// replaces throw/tick in Wave 4.
import { GRAVITY, BALL_R, DT, ACTION_DUR, PAD, attackX } from '../../shared/constants.js';
import { STAT as S, clamp, bodies, byId, rand, act, stat, profile, isHuman, handTop } from './index.js';
import { launchBall } from './shot.js';
import { drivePos, driveY } from './finish.js';

// Can `t` (a teammate of passer p) finish a lob from here as an alley-oop?
export function alleyEligible(g, p, t) {
  if (!t || t.side !== p.side || t === p || t.state !== 'free' || t.r.dunk < 50) return false;
  const hx = attackX(t.side);
  const dRim = Math.hypot(hx - t.x, t.z);
  if (dRim > 6.0 || dRim < 1.0) return false;
  const dx = hx - t.x, dz = -t.z, sp = Math.hypot(t.vx, t.vz);
  const toward = sp > 0.5 ? (t.vx * dx + t.vz * dz) / (sp * dRim) : 0;
  return (sp > 2 && toward > 0.5) || dRim < 3.5;
}

// Pass from p to teammate t (lob = North held / lob button). Also the inbound pass.
function throwPass(g, p, t, lob) {
  if (!t || t === p) return;
  const b = g.ball;
  const fromInbound = p.state === 'inbound';
  if (fromInbound) { p.state = 'free'; g.inb = null; }
  if (lob && !fromInbound && alleyEligible(g, p, t)) { alleyOop(g, p, t); return; }
  p.facing = Math.atan2(t.x - p.x, t.z - p.z);
  const d = Math.hypot(t.x - p.x, t.z - p.z);
  const sx = p.x + Math.sin(p.facing) * 0.35, sz = p.z + Math.cos(p.facing) * 0.35, sy = p.y + p.height * 0.68;
  Object.assign(b, { state: 'pass', owner: 0, flightT: 0, lastSide: p.side, lastId: p.id, x: sx, y: sy, z: sz, vx: 0, vy: 0, vz: 0 });
  b.pass = { from: p.id, to: t.id, lob: !!lob, alley: false, t: 0, T: 0, checked: new Set(), speed: clamp(10 + d * 0.5, 11, 17), inbound: fromInbound };
  if (lob) {
    const T = 0.55 + d * 0.05;
    const lx = t.x + t.vx * T * 0.8, lz = t.z + t.vz * T * 0.8;
    launchBall(g, sx, sy, sz, lx, t.height * 1.1, lz, T);
    b.pass.T = T;
  }
  act(g, p, 'pass', 0.5);
  g.event({ k: 'pass', from: p.id, to: t.id, lob: !!lob });
  if (p.ctrl && !p.ctrl.lock && !t.ctrl) g.setControl(p.ctrl, t);
}
export { throwPass as throw };

// Lob to a cutter who takes off for an alley-oop finish timed to meet the ball at u = 0.35.
export function alleyOop(g, p, t) {
  const b = g.ball;
  const hx = attackX(t.side);
  const dx = t.x - hx, dz = t.z, dl = Math.hypot(dx, dz) || 1, ux = dx / dl, uz = dz / dl;
  const TP = { x: hx + ux * 2.3, z: uz * 2.3 };
  const preT = clamp(Math.hypot(t.x - TP.x, t.z - TP.z) / 6.5, 0.15, 0.8);
  const dr = { kind: 'alleyoop', t: 0, preT, sx: TP.x, sz: TP.z, ex: hx + ux * 0.45, ez: uz * 0.45, released: false, foul: 0, bc: new Set(), euro: null, passQ: 0.88 + 0.12 * p.r.ovr / 100, from: p.id, caught: false };
  t.state = 'drive'; t.drive = dr; t.post = false;
  t.facing = Math.atan2(hx - t.x, -t.z);
  t.act = 0; t.actU = 0;
  // where his hands will be at the catch (u = 0.35)
  const C = drivePos({ sx: TP.x, sz: TP.z, ex: dr.ex, ez: dr.ez }, 0.35);
  const cy = driveY('alleyoop', 0.35, t.vert) + t.height * 1.2;
  const T = preT + 0.35 * ACTION_DUR.alleyoop;
  p.facing = Math.atan2(t.x - p.x, t.z - p.z);
  const sx = p.x + Math.sin(p.facing) * 0.35, sz = p.z + Math.cos(p.facing) * 0.35, sy = p.y + p.height * 1.0;
  Object.assign(b, { state: 'pass', owner: 0, flightT: 0, lastSide: p.side, lastId: p.id, x: sx, y: sy, z: sz });
  launchBall(g, sx, sy, sz, C.x, cy, C.z, T);
  b.pass = { from: p.id, to: t.id, lob: true, alley: true, t: 0, T, checked: new Set(), speed: 0, inbound: false };
  act(g, p, 'pass', 0.5);
  g.event({ k: 'pass', from: p.id, to: t.id, lob: true });
  g.event({ k: 'alleyoop', from: p.id, to: t.id });
  g.event({ k: 'drive', id: t.id, kind: 'alleyoop' });
  if (p.ctrl && !p.ctrl.lock && !t.ctrl) g.setControl(p.ctrl, t);
}

// Receiver t catches the pass in flight; the passer is lined up for the assist.
function catchPass(g, t) {
  const P = g.ball.pass;
  g.give(t, 'pass');
  // v3 bodies: catch time and LT at the catch for the Quick Pocket Catch launcher (GP §8.1)
  if ('press' in t) { const c = t.ctrl || t.ai; t.catchTick = g.tickN; t.catchLT = !!(c && ((c.prev | 0) & PAD.lt)); }
  g.assist = { from: P.from, to: t.id, tick: g.tickN, side: t.side };
}
export { catchPass as catch };

// Defender o reached the pass: steal it, tip it loose, or miss. Returns true if the pass is over.
export function intercept(g, o, P) {
  let prob = (0.12 + 0.3 * (o.r.def - 50) / 50) * (o.stealPressT > 0 ? 2.2 : 1) * (isHuman(g, o) ? 1 : profile(g, o.side).intercept);
  if (P.lob) prob = 0.45;
  if (g.rng() >= clamp(prob, 0.02, 0.8)) return false;
  const b = g.ball;
  const passer = byId(g, P.from);
  if (g.rng() < 0.5 && o.state === 'free') {
    g.give(o, 'steal');
    stat(g, o, S.STL);
    g.event({ k: 'steal', id: o.id, from: P.from, pick: true });
  } else {
    Object.assign(b, { state: 'loose', vx: b.vx * -0.3 + rand(g, -2, 2), vy: rand(g, 0.5, 2), vz: b.vz * -0.3 + rand(g, -2, 2), lastSide: o.side, lastId: o.id, flightT: 0, rimTouched: false, noPickId: 0 });
    b.pass = null;
    g.shot = null;
    g.deflect = { by: o.id, from: passer ? passer.id : 0, pick: true }; // deflected pass
  }
  return true;
}

// Per-tick pass flight (ball state 'pass'): homing bullet or ballistic lob, interceptions, catch.
export function tick(g) {
  const b = g.ball, P = b.pass;
  const t = byId(g, P.to);
  P.t += DT; b.flightT += DT;
  if (!P.lob) {
    const ty = t.y + t.height * 0.65;
    const dx = t.x - b.x, dy = ty - b.y, dz = t.z - b.z, d = Math.hypot(dx, dy, dz);
    const step = P.speed * DT;
    if (d < step + 0.35 && t.state !== 'drive' && t.state !== 'shoot') { catchPass(g, t); return; }
    b.vx = (dx / d) * P.speed; b.vy = (dy / d) * P.speed; b.vz = (dz / d) * P.speed;
    b.x += b.vx * DT; b.y += b.vy * DT; b.z += b.vz * DT;
    for (const o of bodies(g)) {
      if (o.side === t.side || P.checked.has(o.id) || o.state === 'stumble' || o.state === 'drive') continue;
      if (Math.hypot(o.x - b.x, o.z - b.z) < 0.6 + (o.y > 0.1 ? 0.15 : 0) && b.y < handTop(o)) {
        P.checked.add(o.id);
        if (intercept(g, o, P)) return;
      }
    }
    if (P.t > 2.5) { b.state = 'loose'; b.pass = null; }
    return;
  }
  // lob / alley-oop: ballistic
  b.vy -= GRAVITY * DT;
  b.x += b.vx * DT; b.y += b.vy * DT; b.z += b.vz * DT;
  for (const o of bodies(g)) {
    if (o.side === t.side || P.checked.has(o.id) || o.y < 0.15) continue;
    if (Math.hypot(o.x - b.x, o.z - b.z) < 0.7 && handTop(o) >= b.y) {
      P.checked.add(o.id);
      if (intercept(g, o, P)) return;
    }
  }
  if (!P.alley && P.t > P.T * 0.5 && t.state !== 'drive' && t.state !== 'shoot') {
    const hy = t.y + t.height;
    if (Math.hypot(b.x - t.x, b.y - hy, b.z - t.z) < 0.95) { catchPass(g, t); return; }
  }
  if (b.y < BALL_R + 0.02 || (P.alley && (P.t > P.T + 0.25 || !t.drive))) {
    if (b.y < BALL_R) { b.y = BALL_R; b.vy = Math.abs(b.vy) * 0.6; }
    b.state = 'loose'; b.pass = null; b.flightT = 0;
  }
}
