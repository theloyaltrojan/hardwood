// Defensive actions (GP §11). Wave 1 step 1: the v2 resolvers extracted unchanged — the jump
// (block / rebound contest), the on-ball swipe with its reach-in foul, and the two block checks
// (a jumper in flight, a finisher in the air). Also the defensive gesture entries game.js already
// runs on the v3 pad (Wall Step / Lunge Wall, Plant, Hack), extracted with identical behaviour.
// The v3 Swipe/Hand Swipe/Rip hit-tests, Wall Step resolution, Rise/Hammer Rise, Lane Jump, the
// charge call on a Plant and the Hack whistle arrive in Wave 3 behind these entry points.
import { attackX, GP, PLAYER_GRAVITY } from '../../shared/constants.js';
import { STAT as S, clamp, bodies, byId, rand, act, stat, profile, isHuman, handTop, handler, setAction, spend } from './index.js';
import { dials } from './whistle.js';
import { miss } from './boards.js';

const tierOf = (g, side) => (g.tierOf ? g.tierOf(side) : profile(g, side).tier);

// Jump off the floor (North off the ball): a block clip near a shot or drive, else a rebound clip.
export function rise(g, p) {
  if (p.y > 0 || p.jumpCd > 0) return;
  // v3 bodies use GP.RISE (vy = 2.9 + 0.8·vert, the number the Sideline Mind times contests with);
  // v2 bodies keep the frozen v2 jump (parity suite)
  const v3 = 'press' in p && GP.RISE;
  p.vy = v3 ? GP.RISE.VY[0] + GP.RISE.VY[1] * p.vert : 3.2 + 0.75 * p.vert;
  p.jumpCd = v3 ? GP.RISE.CD : 0.55;
  // v3 bodies: when the Rise left the floor and its air time, for the Pressure Score's hand state
  // (GP §8.4: airborne at release ±120 ms, or landed early)
  if ('press' in p) p.riseAt = { tick: g.tickN, air: 2 * p.vy / PLAYER_GRAVITY };
  spend(g, p, GP.GAS.JUMP);
  const b = g.ball;
  const blockCtx = (b.state === 'shot' && b.flightT < 0.5) ||
    bodies(g).some((o) => o.side !== p.side && (o.state === 'shoot' || o.state === 'drive') && Math.hypot(o.x - p.x, o.z - p.z) < 2.6);
  act(g, p, blockCtx ? 'block' : 'rebound');
}

// On-ball swipe: clean steal, strip into a loose ball, reach-in foul, or nothing.
export function swipe(g, p) {
  if (p.stealCd > 0) return;
  p.stealCd = 0.75;
  p.stealPressT = 0.3;
  act(g, p, 'steal');
  g.event({ k: 'swipe', id: p.id });
  const b = g.ball;
  const h = handler(g);
  if (!h || h.side === p.side) return;
  if (!(h.state === 'free' || h.state === 'move' || (h.state === 'shoot' && h.shootHold < 10))) return;
  const dx = h.x - p.x, dz = h.z - p.z, d = Math.hypot(dx, dz);
  if (d > 1.5) return;
  if ((dx * Math.sin(p.facing) + dz * Math.cos(p.facing)) / (d || 1) < -0.2) return;
  const behind = ((p.x - h.x) * Math.sin(h.facing) + (p.z - h.z) * Math.cos(h.facing)) / (d || 1) < -0.3;
  let ps = 0.08 + 0.2 * (p.r.def - 40) / 60 - 0.08 * (h.r.ovr - 70) / 30 + (h.state === 'move' ? 0.07 : 0) - (h.post ? 0.05 : 0) + (behind ? 0.06 : 0);
  ps = clamp(ps, 0.03, 0.38) * (d > 1.2 ? 0.6 : 1);
  if (!isHuman(g, p)) ps *= profile(g, p.side).stealSuccess;
  const W = dials(tierOf(g, p.side), g.settings).reach;
  const pf = (W.base + (behind ? W.behind : 0) + (d > W.farD ? W.far : 0)) * (h.state === 'shoot' ? W.shootingMul : 1);
  const r = g.rng();
  if (r < ps) {
    if (h.state === 'shoot' || h.state === 'move') { h.state = 'free'; h.jumper = null; h.move = null; h.shootHold = 0; h.actManual = false; h.act = 0; }
    if (g.rng() < 0.45) {
      g.give(p, 'steal');
      stat(g, p, S.STL);
      g.event({ k: 'steal', id: p.id, from: h.id, pick: false });
    } else {
      const nx = (p.x - h.x) / (d || 1), nz = (p.z - h.z) / (d || 1);
      Object.assign(b, {
        state: 'loose', owner: 0, x: h.x + nx * 0.35, y: 0.8, z: h.z + nz * 0.35, vx: nx * 3 + rand(g, -1.5, 1.5), vy: 1.4, vz: nz * 3 + rand(g, -1.5, 1.5),
        lastSide: p.side, lastId: p.id, flightT: 0, rimTouched: false, noPickId: h.id, noPickT: 0.2,
      });
      g.shot = null;
      g.deflect = { by: p.id, from: h.id, pick: false }; // stripped dribble
    }
  } else if (r < ps + pf) {
    g.callFoul(p, h, 'reach', 0);
  }
}

// Block check on a jumper in its first 0.45 s of flight: each airborne defender near the ball once.
export function blockCheck(g, b) {
  for (const o of bodies(g)) {
    if (o.side === b.lastSide || o.y < 0.2 || b.blockChecked.has(o.id)) continue;
    if (Math.hypot(o.x - b.x, o.z - b.z) > 0.55) continue;
    if (handTop(o) < b.y - 0.1) continue;
    b.blockChecked.add(o.id);
    const sh = g.shot ? byId(g, g.shot.shooter) : null;
    let prob = 0.1 + 0.15 * (o.r.def - 50) / 50 + (sh ? (o.height - sh.height) * 0.4 : 0);
    prob = clamp(prob, 0.02, 0.3) * (g.shot && g.shot.three ? 0.25 : g.shot && g.shot.kind === 'hook' ? 0.8 : 0.55) * (isHuman(g, o) ? 1.1 : profile(g, o.side).blockMul);
    if (g.rng() >= prob) continue;
    const s = Math.sign(attackX(b.lastSide));
    Object.assign(b, { state: 'loose', vx: -s * rand(g, 3, 6), vy: rand(g, 1, 3), vz: rand(g, -3, 3), lastSide: o.side, lastId: o.id, flightT: 0 });
    stat(g, o, S.BLK);
    g.event({ k: 'block', id: o.id, shooter: sh ? sh.id : 0 });
    miss(g);
    return;
  }
}

// Block check on a finisher in the air with the ball: each airborne defender in reach once.
export function driveBlockCheck(g, p) {
  const b = g.ball;
  const ballY = p.y + p.height * 1.15;
  for (const o of bodies(g)) {
    if (o.side === p.side || o.y < 0.15 || p.drive.bc.has(o.id)) continue;
    if (Math.hypot(o.x - p.x, o.z - p.z) > 1.1) continue;
    if (handTop(o) < ballY - 0.15) continue;
    p.drive.bc.add(o.id);
    let prob = 0.08 + 0.18 * (o.r.def - 50) / 50 + (o.height - p.height) * 0.5 - (p.drive.kind === 'dunk' ? 0.08 * p.r.dunk / 100 : 0);
    prob = clamp(prob, 0.03, 0.32) * (isHuman(g, o) ? 1.15 : profile(g, o.side).blockMul);
    if (g.rng() >= prob) continue;
    const hx = attackX(p.side);
    const ox = p.x - hx, oz = p.z, ol = Math.hypot(ox, oz) || 1, sp = rand(g, 3, 5);
    Object.assign(b, {
      state: 'loose', owner: 0, x: p.x, y: ballY, z: p.z, vx: (ox / ol) * sp + rand(g, -1.5, 1.5), vy: rand(g, 0.5, 2.5), vz: (oz / ol) * sp + rand(g, -1.5, 1.5),
      lastSide: o.side, lastId: o.id, flightT: 0, rimTouched: false, noPickId: p.id, noPickT: 0.4,
    });
    g.shot = { shooter: p.id, side: p.side, three: false, kind: p.drive.kind, foul: 0, ft: null, resolved: true, ast: 0 };
    stat(g, p, S.FGA);
    stat(g, o, S.BLK);
    g.reboundable = true;
    p.drive.released = true;
    g.event({ k: 'block', id: o.id, shooter: p.id });
    return;
  }
}

// Wall Step (dir +1 = the body's left) or Lunge Wall (lunge): a short scripted lateral slide plus
// recovery that game.js's updateScript plays out (GP §11.2). Grounded, unscripted bodies only.
export function wallStep(g, p, dir, lunge) {
  if (p.script || p.y > 0.05) return;
  const W2 = lunge ? GP.WALL.LUNGE : GP.WALL.STEP;
  const lx = Math.cos(p.facing) * dir, lz = -Math.sin(p.facing) * dir;
  p.script = { kind: lunge ? 'lunge' : 'wall', t: 0, dur: W2.t, rec: W2.rec, v: W2.d / W2.t, lx, lz, side: dir > 0 ? 1 : 0 };
  if (W2.gas) p.gas = Math.max(0, p.gas - W2.gas);
  setAction(g, p, lunge ? 'lunge' : 'wall', W2.t + W2.rec);
}

// Plant (take a charge, GP §11.7): feet set, velocity zeroed, 'charge' state that game.js holds
// while East is held. Grounded free bodies only.
export function plant(g, p) {
  if (p.state !== 'free' || p.y > 0.05) return;
  p.state = 'charge'; p.chargeT = 0; p.setFeetT = 0; p.vx = p.vz = 0; p.spd = 0;
  setAction(g, p, 'charge', 1.0, true);
}

// Hack (intentional foul, GP §11.7): in live play against the offence holding or passing the ball,
// foul the handler within 2.0 m, else the nearest opponent within 1.5 m. Returns true if called.
export function hack(g, def) {
  if (!def || g.phase !== 'play' || g.poss === def.side || g.poss < 0) return false;
  const b = g.ball;
  if (b.state !== 'held' && b.state !== 'pass') return false;
  const h = handler(g);
  let target = h && h.side !== def.side && Math.hypot(h.x - def.x, h.z - def.z) <= 2.0 ? h : null;
  if (!target) {
    let bd = 1.5;
    for (const o of bodies(g)) {
      if (o.side === def.side) continue;
      const d = Math.hypot(o.x - def.x, o.z - def.z);
      if (d <= bd) { bd = d; target = o; }
    }
  }
  if (!target) return false;
  setAction(g, def, 'swipe', 0.38);
  g.callFoul(def, target, 'intentional', 0);
  return true;
}
