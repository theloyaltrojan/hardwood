// FROZEN COPY of the v2 resolver methods of server/game.js (snapshot taken 2026-12-05 before the
// v3 extraction), used as the reference side of tests/v3/resolve/parity.test.mjs. Generated
// verbatim, method by method; do not edit — the point is that it does not change while game.js
// and server/sim/* do. The free functions they call (shotType, gradeRelease, the deprecated meter
// constants, onGather, releaseFrame) are pinned to their v2 definitions below.
import {
  COURT, RIM, BOARD, BALL_R, GRAVITY, DT, TICK_HZ, FT_LINE_X, SHOT_CLOCK_OREB, ACTION_DUR, attackX, isThree,
} from '../../../../shared/constants.js';
import * as bots from '../../../../server/bots.js';

const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const r2 = (v) => Math.round(v * 100) / 100;
const S = { PTS: 0, REB: 1, AST: 2, STL: 3, BLK: 4, FGM: 5, FGA: 6, TPM: 7, TPA: 8, FTM: 9, FTA: 10, PF: 11, MIN: 12 };
const NO_PICK = new Set(['shoot', 'drive', 'stumble', 'inbound', 'ft']);
const RIM_STUCK_T = 0.5;
function MOVE_R(p) { return 0.36 * (p.height / 2); }

// v2 meter constants and shot-type ranges (shared/constants.js, 2026-12-05).
const METER_FRAMES = 48, METER_SWEET = 0.88, METER_PERFECT_W = 0.05, FT_PERFECT_W = 0.09;
const METER_MAX = Math.ceil(METER_FRAMES * 1.3), JUMP_FRAME = 21, STEPBACK_FRAMES = 21;
const DRIVE_RANGE = 3.4, EURO_RANGE = 4.6, HOOK_RANGE = 4.5;

// shared/movement.js shotType / gradeRelease (v2).
function shotType(x, z, vx, vz, mx, mz, hoopX, post) {
  const dx = hoopX - x, dz = -z, d = Math.hypot(dx, dz) || 1e-6;
  const ux = dx / d, uz = dz / d;
  const sp = Math.hypot(vx, vz);
  const toward = sp > 0.1 ? (vx * ux + vz * uz) / sp : 0;
  const ml = Math.hypot(mx || 0, mz || 0);
  const lat = ml > 0.3 ? Math.abs((mx * uz - mz * ux) / ml) : 0;
  if (post && d < HOOK_RANGE) return 'hook';
  if (sp > 1.5 && toward > 0.3) {
    if (d < EURO_RANGE && d > 2.0 && lat > 0.6) return 'eurostep';
    if (d < DRIVE_RANGE) return 'drive';
  }
  if (sp > 1.2 && toward < -0.35 && d > 2.5) return 'stepback';
  return 'jumper';
}
function gradeRelease(frames, perfectW) {
  const m = frames / METER_FRAMES;
  const diff = Math.abs(m - METER_SWEET);
  if (diff <= perfectW) return { m, diff, perfect: true, label: 'Perfect' };
  let label;
  if (m < METER_SWEET) label = diff < 0.12 ? 'Slightly Early' : diff < 0.3 ? 'Early' : 'Very Early';
  else label = diff < 0.12 ? 'Slightly Late' : diff < 0.25 ? 'Late' : 'Very Late';
  return { m, diff, perfect: false, label };
}

// bots.js hooks the v2 resolvers call (package D's; same call on both sides of the parity test).
const onGather = (g, p) => { if (bots.onGather) bots.onGather(g, p); };
function releaseFrame(prof, rng) {
  if (bots.releaseFrame) return bots.releaseFrame(prof, rng);
  let u = 0, v = 0;
  while (u === 0) u = rng();
  while (v === 0) v = rng();
  const n = Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
  return clamp(Math.round(METER_SWEET * METER_FRAMES + n * prof.noise), 8, METER_MAX - 1);
}

// Method names below are the v2 Game method names; mix them into a Game-like prototype.
export const V2_RESOLVERS = {
  // ------------------------------------------------------------------ shooting
  startShot(p, inp, sprint) {
    const hx = attackX(p.side);
    const type = shotType(p.x, p.z, p.vx, p.vz, inp.mx, inp.mz, hx, p.post);
    p.post = false;
    if (type === 'drive') return this.startDrive(p, sprint && p.r.dunk >= 50 && p.stamina > 0.05 ? 'dunk' : 'layup');
    if (type === 'eurostep') return this.startDrive(p, 'eurostep', inp);
    p.state = 'shoot';
    p.shootHold = 1;
    p.facing = Math.atan2(hx - p.x, -p.z);
    p.jumper = { type, hopT: type === 'stepback' ? 0 : 1, jumped: false, queued: false };
    if (type === 'stepback') {
      const dx = p.x - hx, dz = p.z, dl = Math.hypot(dx, dz) || 1;
      p.jumper.dx = dx / dl; p.jumper.dz = dz / dl;
      this.startAction(p, 'stepback');
      this.event({ k: 'move', id: p.id, kind: 'stepback' });
    } else this.startAction(p, 'jumpshot', 0, true);
    this.event({ k: 'gather', id: p.id });
    onGather(this, p);
  },
  updateJumper(p) {
    const j = p.jumper;
    if (!j) { p.state = 'free'; return; }
    if (j.type === 'stepback' && j.hopT < 0.35) {
      j.hopT += DT;
      const u = Math.min(1, j.hopT / 0.35);
      const v = 6.0 * (1 - u);
      p.vx = j.dx * v; p.vz = j.dz * v;
      p.x += p.vx * DT; p.z += p.vz * DT;
      if (u >= 1) {
        p.vx = p.vz = 0;
        this.startAction(p, 'jumpshot', 0.3, true);
        if (j.queued) { j.queued = false; this.releaseJumper(p); return; }
      }
      return;
    }
    if (!j.jumped && p.shootHold >= JUMP_FRAME) {
      j.jumped = true;
      p.vy = (j.type === 'hook' ? 2.3 : 2.6) * (0.9 + 0.2 * p.vert);
    }
    const f = p.shootHold;
    p.actU = j.type === 'stepback'
      ? Math.min(0.5, 0.3 + Math.max(0, f - STEPBACK_FRAMES) / 12 * 0.2)
      : Math.min(0.5, (f / 33) * 0.5);
  },
  contestAt(side, height, x, z, hx) {
    let c = 1;
    const tx = hx - x, tz = -z, tl = Math.hypot(tx, tz) || 1;
    for (const o of this.players) {
      if (o.side === side || o.state === 'stumble') continue;
      const dx = o.x - x, dz = o.z - z, d = Math.hypot(dx, dz);
      if (d > 3.4) continue;
      const front = d > 1e-3 ? (dx * tx + dz * tz) / (d * tl) : 1;
      let eff = d - (front < 0 ? 0.9 : front < 0.4 ? 0.4 : 0);
      eff -= (o.height - height) * 0.8;
      if (o.y > 0.12) eff -= 0.35;
      const k = clamp((2.5 - eff) / 2.1, 0, 1);
      const red = 0.2 * Math.pow(k, 1.2) * (0.75 + 0.5 * o.r.def / 100);
      c = Math.min(c, 1 - red);
    }
    return c;
  },
  jumperBase(p, d, three, type) {
    const r = p.r;
    const rating = type === 'hook' ? r.close : three ? r.three : d < 3 ? r.close : r.mid;
    let base;
    if (type === 'hook') base = 0.6 - Math.max(0, d - 1.5) * 0.06;
    else if (d < 1.0) base = 0.66;
    else if (d < 3) base = 0.66 - (d - 1) * 0.075;
    else if (!three) base = 0.51 - (d - 3) * 0.018;
    else base = Math.max(0.02, 0.49 - Math.max(0, d - 7.2) * 0.08);
    if (type === 'stepback') base *= 0.95;
    return base * (0.55 + 0.6 * rating / 100) * (0.88 + 0.12 * p.stamina);
  },
  // Bot shot model (ratings + difficulty); also used by bots to value shots.
  botShotProb(p, d, three, c, type = 'jumper', grade = null) {
    const open = this.jumperBase(p, d, three, type);
    if (p.ctrl) return clamp(open * c, 0.01, 0.97);
    let prob = open * c * this.profileFor(p.side).shotMul;
    if (grade) prob *= (grade.perfect ? 1.1 : 1) * clamp(1 - Math.max(0, grade.diff - 0.12) * 1.5, 0.6, 1);
    return clamp(prob, 0.01, 0.97);
  },
  jumperProb(p, d, three, type, grade, c) {
    if (!p.ctrl) return this.botShotProb(p, d, three, c, type, grade);
    const open = this.jumperBase(p, d, three, type);
    let prob;
    if (grade.perfect) prob = Math.min(0.97, open * 1.9) * (1 - (1 - c) * 0.45);
    else prob = open * c * clamp(1 - (grade.diff - METER_PERFECT_W) * 2.6, 0.12, 1);
    return clamp(prob, 0.01, 0.97);
  },
  releaseJumper(p) {
    const j = p.jumper;
    if (!j || p.state !== 'shoot') return;
    if (j.type === 'stepback' && j.hopT < 0.35) { j.queued = true; return; }
    const hx = attackX(p.side);
    const d = Math.hypot(hx - p.x, p.z);
    const grade = gradeRelease(p.shootHold, METER_PERFECT_W);
    const three = isThree(p.x, p.z, hx);
    const c = this.contestAt(p.side, p.height, p.x, p.z, hx);
    const prob = this.jumperProb(p, d, three, j.type, grade, c);
    // shooting foul from a closeout
    let foul = null;
    const o = this.nearestDefender(p);
    const od = Math.hypot(o.x - p.x, o.z - p.z);
    if (od < 1.0 && o.state !== 'stumble') {
      const lunging = o.y > 0.1 || Math.hypot(o.vx, o.vz) > 2.5;
      const pf = (three ? 0.045 : 0.075) + (lunging ? 0.06 : 0);
      if (this.rng() < pf) foul = o;
    }
    const make = this.rng() < (foul ? prob * 0.7 : prob);
    p.state = 'recover';
    p.jumper = null;
    this.startAction(p, 'jumpshot', 0.55);
    this.launchShot(p, make, d, j.type === 'hook' ? 'hook' : 'jumper', three, foul, null);
    this.event({ k: 'release', id: p.id, label: grade.label, m: r2(grade.m), perfect: grade.perfect, prob: r2(prob), three, ft: false });
    p.shootHold = 0;
  },
  launchBall(sx, sy, sz, tx, ty, tz, T) {
    const b = this.ball;
    Object.assign(b, { x: sx, y: sy, z: sz, vx: (tx - sx) / T, vz: (tz - sz) / T, vy: (ty - sy + 0.5 * GRAVITY * T * T) / T });
  },
  launchShot(p, make, d, kind, three, foul, ftInfo) {
    const b = this.ball;
    const hx = attackX(p.side);
    const fx = Math.sin(p.facing), fz = Math.cos(p.facing);
    const sx = p.x + fx * 0.22, sz = p.z + fz * 0.22, sy = p.y + p.height * 1.2 + 0.05;
    let tx = hx, tz = 0;
    if (!make) {
      // front or back iron; a miss that still finds the cylinder is spat out in updateBall (rimOut)
      const phi = Math.atan2(p.z, p.x - hx) + (this.rng() < 0.55 ? 0 : Math.PI) + this.rand(-0.7, 0.7);
      const rr = this.rand(0.26, 0.36);
      tx += Math.cos(phi) * rr; tz += Math.sin(phi) * rr;
    } else if (this.rng() < (kind === 'layup' ? 0.45 : kind === 'ft' ? 0.3 : 0.38)) {
      // not every make is a swish: aim off-centre so it catches iron, then rolls in (rollIn)
      const phi = this.rand(-Math.PI, Math.PI), rr = this.rand(0.08, 0.12);
      tx += Math.cos(phi) * rr; tz += Math.sin(phi) * rr;
    }
    const T = kind === 'ft' ? 0.95 : kind === 'layup' ? 0.42 : Math.max(0.55, 0.7 + d * 0.065);
    this.launchBall(sx, sy, sz, tx, RIM.Y, tz, T);
    Object.assign(b, { state: 'shot', owner: 0, pass: null, flightT: 0, rimTouched: false, boardTouched: false, lastSide: p.side, lastId: p.id, noPickId: p.id, noPickT: 0.35 });
    b.blockChecked = new Set();
    this.shot = { shooter: p.id, side: p.side, three, kind, foul: foul ? foul.id : 0, ft: ftInfo, resolved: false, make, ast: ftInfo ? 0 : this.assistFor(p) };
    this.reboundable = false;
    if (ftInfo) this.stat(p, S.FTA);
    else { this.stat(p, S.FGA); if (three) this.stat(p, S.TPA); }
  },
  assistFor(p) {
    const a = this.assist;
    if (a && a.to === p.id && a.side === p.side && this.tickN - a.tick < TICK_HZ * 5) return a.from;
    return 0;
  },
  // ------------------------------------------------------------------ drives (layup / dunk / euro / alley-oop)
  startDrive(p, kind, inp) {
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
      this.startAction(p, 'eurostep');
    } else {
      const endR = kind === 'dunk' ? 0.45 : 0.7;
      dr.ex = hx + ux * endR; dr.ez = uz * endR;
      this.startAction(p, kind);
    }
    p.state = 'drive';
    p.drive = dr;
    p.facing = Math.atan2(hx - p.x, -p.z);
    dr.foul = this.rollDriveFoul(p);
    if (kind === 'dunk') p.stamina = Math.max(0, p.stamina - 0.03);
    this.event({ k: 'drive', id: p.id, kind });
  },
  rollDriveFoul(p) {
    const hx = attackX(p.side);
    const ux = hx - p.x, uz = -p.z, ul = Math.hypot(ux, uz) || 1;
    let best = null, bs = 0;
    for (const o of this.players) {
      if (o.side === p.side || o.state === 'stumble') continue;
      const rx = o.x - p.x, rz = o.z - p.z, d = Math.hypot(rx, rz);
      const t = (rx * ux + rz * uz) / ul, lat = Math.abs(rx * uz - rz * ux) / ul;
      const inPath = t > -0.3 && t < ul + 0.5 && lat < 1.1;
      if (d > 1.6 && !inPath) continue;
      const moving = Math.hypot(o.vx, o.vz) > 2;
      const s = (inPath ? 0.12 : 0.07) + (moving ? 0.05 : 0) + (o.y > 0.1 ? 0.03 : 0);
      if (s > bs) { bs = s; best = o; }
    }
    return best && this.rng() < bs ? best.id : 0;
  },
  driveY(kind, u, vert) {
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
  },
  drivePos(dr, u) {
    const e = 1 - Math.pow(1 - clamp(u / 0.6, 0, 1), 2);
    return { x: dr.sx + (dr.ex - dr.sx) * e, z: dr.sz + (dr.ez - dr.sz) * e };
  },
  updateDrive(p) {
    const dr = p.drive;
    if (!dr) { p.state = 'free'; return; }
    const b = this.ball;
    dr.t += DT;
    if (dr.euro) {
      const u = Math.min(1, dr.t / ACTION_DUR.eurostep);
      const { P0, M, E } = dr.euro, k = 1 - u;
      const nx = k * k * P0.x + 2 * u * k * M.x + u * u * E.x, nz = k * k * P0.z + 2 * u * k * M.z + u * u * E.z;
      p.vx = (nx - p.x) / DT; p.vz = (nz - p.z) / DT; p.x = nx; p.z = nz; p.y = 0;
      p.actU = u;
      if (u >= 1) {
        dr.euro = null; dr.kind = 'layup'; dr.wasEuro = true; dr.t = 0; dr.sx = p.x; dr.sz = p.z;
        this.startAction(p, 'layup');
      }
      return;
    }
    if (dr.kind === 'alleyoop' && dr.preT > 0) {
      dr.preT -= DT;
      const k = Math.min(1, DT / Math.max(DT, dr.preT + DT));
      const nx = p.x + (dr.sx - p.x) * k, nz = p.z + (dr.sz - p.z) * k;
      p.vx = (nx - p.x) / DT; p.vz = (nz - p.z) / DT; p.x = nx; p.z = nz; p.y = 0;
      p.facing = Math.atan2(attackX(p.side) - p.x, -p.z);
      if (dr.preT <= 0) { dr.t = 0; this.startAction(p, 'alleyoop'); }
      else { p.act = 0; p.actU = 0; dr.t = 0; }
      return;
    }
    const dur = ACTION_DUR[dr.kind];
    const u = Math.min(1, dr.t / dur);
    const pos = this.drivePos(dr, u);
    p.vx = (pos.x - p.x) / DT; p.vz = (pos.z - p.z) / DT; p.x = pos.x; p.z = pos.z;
    p.y = this.driveY(dr.kind, u, p.vert);
    if (dr.kind === 'alleyoop') {
      p.actU = u;
      if (!dr.caught && u >= 0.35) {
        dr.caught = true;
        if (b.state === 'pass' && b.pass && b.pass.alley && b.pass.to === p.id) {
          const hy = p.y + p.height * 1.2;
          if (Math.hypot(b.x - p.x, b.y - hy, b.z - p.z) < 1.5) { this.give(p, 'pass'); this.assist = { from: dr.from, to: p.id, tick: this.tickN, side: p.side }; }
        }
      }
    }
    const holding = b.state === 'held' && b.owner === p.id;
    if (!dr.released && holding && p.y > 0.05) this.checkDriveBlock(p);
    const relU = dr.kind === 'layup' ? 0.55 : 0.6;
    if (!dr.released && u >= relU) {
      dr.released = true;
      if (b.state === 'held' && b.owner === p.id) this.finishDrive(p);
    }
    if (u >= 1) {
      p.state = 'free'; p.drive = null; p.y = 0; p.vy = 0; p.vx *= 0.3; p.vz *= 0.3;
      p.actManual = false;
    }
  },
  contestRim(p) {
    let c = 1;
    for (const o of this.players) {
      if (o.side === p.side || o.state === 'stumble') continue;
      const dd = Math.hypot(o.x - p.x, o.z - p.z);
      if (dd > 2.3) continue;
      const eff = dd - (o.height - p.height) * 0.8 - (o.y > 0.15 ? 0.45 : 0);
      const k = clamp((2.2 - eff) / 1.8, 0, 1);
      c = Math.min(c, 1 - 0.42 * k * (0.7 + 0.6 * o.r.def / 100));
    }
    return c;
  },
  finishDrive(p) {
    const dr = p.drive;
    const b = this.ball;
    const hx = attackX(p.side);
    const c = this.contestRim(p);
    const kind = dr.kind;
    const slam = kind === 'dunk' || (kind === 'alleyoop' && p.r.dunk >= 55);
    let prob;
    if (kind === 'dunk') prob = (0.88 + 0.1 * p.r.dunk / 100) * (1 - (1 - c) * 0.45);
    else if (kind === 'alleyoop') prob = (0.8 + 0.15 * p.r.dunk / 100) * (1 - (1 - c) * 0.4) * dr.passQ;
    else prob = (0.58 + 0.3 * p.r.close / 100) * (dr.wasEuro ? 1 - (1 - c) * 0.55 : c);
    if (!p.ctrl) prob *= this.profileFor(p.side).shotMul;
    if (dr.foul) prob *= 0.6;
    prob = clamp(prob, 0.05, 0.98);
    const make = this.rng() < prob;
    const shotKind = kind === 'alleyoop' ? 'alleyoop' : kind === 'dunk' ? 'dunk' : 'layup';
    const foul = dr.foul ? this.byId(dr.foul) : null;
    if (slam) {
      const ox = p.x - hx, oz = p.z, ol = Math.hypot(ox, oz) || 1;
      if (make) Object.assign(b, { x: hx + (ox / ol) * 0.05, y: RIM.Y + 0.22, z: (oz / ol) * 0.05, vx: 0, vy: -4.5, vz: 0 });
      else Object.assign(b, { x: hx + (ox / ol) * 0.3, y: RIM.Y + 0.16, z: (oz / ol) * 0.3, vx: (ox / ol) * 2.6 + this.rand(-0.8, 0.8), vy: 2.8, vz: (oz / ol) * 2.6 + this.rand(-0.8, 0.8) });
      // a slam always hits iron (made or not)
      Object.assign(b, { state: 'shot', owner: 0, pass: null, flightT: 0, rimTouched: true, boardTouched: false, lastSide: p.side, lastId: p.id, noPickId: p.id, noPickT: 0.35 });
      b.blockChecked = new Set(this.players.map((q) => q.id));
      this.shot = { shooter: p.id, side: p.side, three: false, kind: shotKind, foul: foul ? foul.id : 0, ft: null, resolved: false, make, ast: kind === 'alleyoop' ? dr.from : this.assistFor(p) };
      this.reboundable = false;
      this.stat(p, S.FGA);
      if (!make) this.event({ k: 'rim', v: 3, hx });
    } else {
      const d = Math.hypot(hx - p.x, p.z);
      this.launchShot(p, make, d, 'layup', false, foul, null);
      this.shot.kind = shotKind;
      if (kind === 'alleyoop') this.shot.ast = dr.from;
      b.blockChecked = new Set(this.players.map((q) => q.id));
    }
  },
  checkDriveBlock(p) {
    const b = this.ball;
    const ballY = p.y + p.height * 1.15;
    for (const o of this.players) {
      if (o.side === p.side || o.y < 0.15 || p.drive.bc.has(o.id)) continue;
      if (Math.hypot(o.x - p.x, o.z - p.z) > 1.1) continue;
      if (this.handTop(o) < ballY - 0.15) continue;
      p.drive.bc.add(o.id);
      let prob = 0.08 + 0.18 * (o.r.def - 50) / 50 + (o.height - p.height) * 0.5 - (p.drive.kind === 'dunk' ? 0.08 * p.r.dunk / 100 : 0);
      prob = clamp(prob, 0.03, 0.32) * (o.ctrl ? 1.15 : this.profileFor(o.side).blockMul);
      if (this.rng() >= prob) continue;
      const hx = attackX(p.side);
      const ox = p.x - hx, oz = p.z, ol = Math.hypot(ox, oz) || 1, sp = this.rand(3, 5);
      Object.assign(b, {
        state: 'loose', owner: 0, x: p.x, y: ballY, z: p.z, vx: (ox / ol) * sp + this.rand(-1.5, 1.5), vy: this.rand(0.5, 2.5), vz: (oz / ol) * sp + this.rand(-1.5, 1.5),
        lastSide: o.side, lastId: o.id, flightT: 0, rimTouched: false, noPickId: p.id, noPickT: 0.4,
      });
      this.shot = { shooter: p.id, side: p.side, three: false, kind: p.drive.kind, foul: 0, ft: null, resolved: true, ast: 0 };
      this.stat(p, S.FGA);
      this.stat(o, S.BLK);
      this.reboundable = true;
      p.drive.released = true;
      this.event({ k: 'block', id: o.id, shooter: p.id });
      return;
    }
  },
  // ------------------------------------------------------------------ dribble moves
  startMove(p, kind, inp) {
    if (p.moveCd > 0) return;
    const sp = Math.hypot(p.vx, p.vz);
    let fx, fz;
    if (sp > 0.8) { fx = p.vx / sp; fz = p.vz / sp; } else { fx = Math.sin(p.facing); fz = Math.cos(p.facing); }
    let lx = fz, lz = -fx;
    const stickLat = (inp.mx || 0) * lx + (inp.mz || 0) * lz;
    let sign;
    if (Math.abs(stickLat) > 0.25) sign = Math.sign(stickLat);
    else if (kind === 'spin') {
      const o = this.nearestDefender(p);
      sign = ((o.x - p.x) * lx + (o.z - p.z) * lz) > 0 ? -1 : 1;
    } else { p.ai.crossSide = -(p.ai.crossSide || 1); sign = p.ai.crossSide; }
    lx *= sign; lz *= sign;
    // never cut toward a nearby boundary
    const ahead = (kind === 'crossover' ? 0.9 : 0.5);
    const nx = p.x + lx * ahead + fx * 0.8, nz = p.z + lz * ahead + fz * 0.8;
    if (Math.abs(nx) > COURT.HALF_L - 0.5 || Math.abs(nz) > COURT.HALF_W - 0.5) { lx = -lx; lz = -lz; }
    p.move = { kind, t: 0, dur: ACTION_DUR[kind], fx, fz, lx, lz, base: Math.max(sp, 2.2), checked: false };
    p.state = 'move';
    p.moveCd = 0.7;
    p.stamina = Math.max(0, p.stamina - 0.03);
    this.startAction(p, kind);
    this.event({ k: 'move', id: p.id, kind });
  },
  updateMove(p) {
    const mv = p.move;
    if (!mv) { p.state = 'free'; return; }
    mv.t += DT;
    const u = Math.min(1, mv.t / mv.dur);
    let vx, vz;
    if (mv.kind === 'crossover') {
      const lat = 4.0 * Math.sin(Math.PI * u), fw = mv.base * 0.85;
      vx = mv.fx * fw + mv.lx * lat; vz = mv.fz * fw + mv.lz * lat;
    } else {
      const lat = 3.2 * Math.cos(Math.PI * u), fw = mv.base * 0.8 + 0.8;
      vx = mv.fx * fw + mv.lx * lat; vz = mv.fz * fw + mv.lz * lat;
    }
    p.vx = vx; p.vz = vz; p.x += vx * DT; p.z += vz * DT;
    if (!mv.checked && u >= 0.4) { mv.checked = true; this.ankleCheck(p, mv); }
    if (u >= 1) {
      p.state = 'free'; p.move = null;
      const l = Math.hypot(p.vx, p.vz), cap = Math.max(mv.base, 3);
      if (l > cap) { p.vx *= cap / l; p.vz *= cap / l; }
    }
  },
  ankleCheck(p, mv) {
    let best = null, bd = 1.9;
    for (const o of this.players) {
      if (o.side === p.side || o.state !== 'free' || o.y > 0.05) continue;
      const dx = o.x - p.x, dz = o.z - p.z, d = Math.hypot(dx, dz);
      if (d >= bd || d < 1e-3) continue;
      if ((dx * mv.fx + dz * mv.fz) / d < 0.1) continue;
      bd = d; best = o;
    }
    if (!best) return;
    const o = best;
    let pa = (mv.kind === 'crossover' ? 0.05 : 0.04) * (1 + ((p.r.speed + p.r.ovr) / 2 - o.r.def) / 30);
    const ov = o.vx * mv.lx + o.vz * mv.lz;
    if (ov < -1.0) pa *= 2.5;              // defender leaning the wrong way
    if (Math.hypot(o.vx, o.vz) > 3.5) pa *= 1.3;
    pa = clamp(pa, 0.01, 0.3);
    if (this.rng() < pa) this.stumble(o, p);
  },
  stumble(o, by) {
    o.state = 'stumble'; o.stumbleT = 0.8; o.vx *= 0.3; o.vz *= 0.3;
    o.jumper = null; o.drive = null; o.move = null; o.act = 0; o.actU = 0; o.actManual = false;
    o.animSeq = (o.animSeq + 1) & 255;
    this.event({ k: 'ankle', id: o.id, by: by.id });
  },
  // ------------------------------------------------------------------ defence actions
  jump(p) {
    if (p.y > 0 || p.jumpCd > 0) return;
    p.vy = 3.2 + 0.75 * p.vert;
    p.jumpCd = 0.55;
    const b = this.ball;
    const blockCtx = (b.state === 'shot' && b.flightT < 0.5) ||
      this.players.some((o) => o.side !== p.side && (o.state === 'shoot' || o.state === 'drive') && Math.hypot(o.x - p.x, o.z - p.z) < 2.6);
    this.startAction(p, blockCtx ? 'block' : 'rebound');
  },
  trySteal(p) {
    if (p.stealCd > 0) return;
    p.stealCd = 0.75;
    p.stealPressT = 0.3;
    this.startAction(p, 'steal');
    this.event({ k: 'swipe', id: p.id });
    const b = this.ball;
    const h = this.handler();
    if (!h || h.side === p.side) return;
    if (!(h.state === 'free' || h.state === 'move' || (h.state === 'shoot' && h.shootHold < 10))) return;
    const dx = h.x - p.x, dz = h.z - p.z, d = Math.hypot(dx, dz);
    if (d > 1.5) return;
    if ((dx * Math.sin(p.facing) + dz * Math.cos(p.facing)) / (d || 1) < -0.2) return;
    const behind = ((p.x - h.x) * Math.sin(h.facing) + (p.z - h.z) * Math.cos(h.facing)) / (d || 1) < -0.3;
    let ps = 0.08 + 0.2 * (p.r.def - 40) / 60 - 0.08 * (h.r.ovr - 70) / 30 + (h.state === 'move' ? 0.07 : 0) - (h.post ? 0.05 : 0) + (behind ? 0.06 : 0);
    ps = clamp(ps, 0.03, 0.38) * (d > 1.2 ? 0.6 : 1);
    if (!p.ctrl) ps *= this.profileFor(p.side).stealSuccess;
    const pf = (0.045 + (behind ? 0.1 : 0) + (d > 1.2 ? 0.03 : 0)) * (h.state === 'shoot' ? 2 : 1);
    const r = this.rng();
    if (r < ps) {
      if (h.state === 'shoot' || h.state === 'move') { h.state = 'free'; h.jumper = null; h.move = null; h.shootHold = 0; h.actManual = false; h.act = 0; }
      if (this.rng() < 0.45) {
        this.give(p, 'steal');
        this.stat(p, S.STL);
        this.event({ k: 'steal', id: p.id, from: h.id, pick: false });
      } else {
        const nx = (p.x - h.x) / (d || 1), nz = (p.z - h.z) / (d || 1);
        Object.assign(b, {
          state: 'loose', owner: 0, x: h.x + nx * 0.35, y: 0.8, z: h.z + nz * 0.35, vx: nx * 3 + this.rand(-1.5, 1.5), vy: 1.4, vz: nz * 3 + this.rand(-1.5, 1.5),
          lastSide: p.side, lastId: p.id, flightT: 0, rimTouched: false, noPickId: h.id, noPickT: 0.2,
        });
        this.shot = null;
        this.deflect = { by: p.id, from: h.id, pick: false }; // stripped dribble
      }
    } else if (r < ps + pf) {
      this.callFoul(p, h, 'reach', 0);
    }
  },
  beginFT() {
    const ft = this.ft;
    const p = this.byId(ft.shooter);
    const b = this.ball;
    const hx = attackX(p.side);
    b.state = 'held'; b.owner = p.id; b.pass = null; b.lastSide = p.side; b.lastId = p.id; b.vx = b.vy = b.vz = 0;
    this.resetBody(p, Math.sign(hx) * (FT_LINE_X - 0.25), 0, Math.atan2(hx - Math.sign(hx) * (FT_LINE_X - 0.25), 0));
    p.state = 'ft';
    ft.t = 0; ft.state = 'wait';
    p.ai.ftWait = this.rand(0.9, 1.5);
    p.ai.releaseAt = releaseFrame(this.profileFor(p.side), this.rng);
    this.startAction(p, 'freethrow', 0, true);
    this.event({ k: 'ftstart', id: p.id, n: ft.n, of: ft.of });
  },
  ftInput(p, held, edge) {
    if (p.shootHold === 0) { if (edge) p.shootHold = 1; return; }
    if (held) { p.shootHold++; if (p.shootHold >= METER_MAX) this.releaseFT(p); }
    else this.releaseFT(p);
  },
  releaseFT(p) {
    const ft = this.ft;
    if (!ft || ft.state !== 'wait' || ft.shooter !== p.id) return;
    const g = gradeRelease(p.shootHold, FT_PERFECT_W);
    const base = 0.48 + 0.42 * (0.65 * p.r.mid + 0.35 * p.r.three) / 100;
    let prob;
    if (p.ctrl) prob = g.perfect ? 0.97 : clamp(base * 1.08 - (g.diff - FT_PERFECT_W) * 2.2, 0.08, 0.95);
    else prob = clamp(base * this.profileFor(p.side).ftMul * (g.perfect ? 1.06 : 1) * clamp(1 - Math.max(0, g.diff - 0.12) * 1.2, 0.6, 1), 0.3, 0.95);
    const make = this.rng() < prob;
    const last = ft.n >= ft.of;
    const hx = attackX(p.side);
    p.facing = Math.atan2(hx - p.x, -p.z);
    this.launchShot(p, make, Math.hypot(hx - p.x, p.z), 'ft', false, null, { n: ft.n, of: ft.of, last });
    this.event({ k: 'release', id: p.id, label: g.label, m: r2(g.m), perfect: g.perfect, prob: r2(prob), three: false, ft: true });
    p.shootHold = 0;
    p.state = 'recover';
    this.startAction(p, 'freethrow', 0.625);
    ft.state = 'flight';
    if (last) {
      this.phase = 'play';
      this.ft = null;
      this.clockRun = false;
    }
  },
  // ------------------------------------------------------------------ passing
  alleyEligible(p, t) {
    if (!t || t.side !== p.side || t === p || t.state !== 'free' || t.r.dunk < 50) return false;
    const hx = attackX(t.side);
    const dRim = Math.hypot(hx - t.x, t.z);
    if (dRim > 6.0 || dRim < 1.0) return false;
    const dx = hx - t.x, dz = -t.z, sp = Math.hypot(t.vx, t.vz);
    const toward = sp > 0.5 ? (t.vx * dx + t.vz * dz) / (sp * dRim) : 0;
    return (sp > 2 && toward > 0.5) || dRim < 3.5;
  },
  passTo(p, t, lob) {
    if (!t || t === p) return;
    const b = this.ball;
    const fromInbound = p.state === 'inbound';
    if (fromInbound) { p.state = 'free'; this.inb = null; }
    if (lob && !fromInbound && this.alleyEligible(p, t)) { this.throwAlleyOop(p, t); return; }
    p.facing = Math.atan2(t.x - p.x, t.z - p.z);
    const d = Math.hypot(t.x - p.x, t.z - p.z);
    const sx = p.x + Math.sin(p.facing) * 0.35, sz = p.z + Math.cos(p.facing) * 0.35, sy = p.y + p.height * 0.68;
    Object.assign(b, { state: 'pass', owner: 0, flightT: 0, lastSide: p.side, lastId: p.id, x: sx, y: sy, z: sz, vx: 0, vy: 0, vz: 0 });
    b.pass = { from: p.id, to: t.id, lob: !!lob, alley: false, t: 0, T: 0, checked: new Set(), speed: clamp(10 + d * 0.5, 11, 17), inbound: fromInbound };
    if (lob) {
      const T = 0.55 + d * 0.05;
      const lx = t.x + t.vx * T * 0.8, lz = t.z + t.vz * T * 0.8;
      this.launchBall(sx, sy, sz, lx, t.height * 1.1, lz, T);
      b.pass.T = T;
    }
    this.startAction(p, 'pass', 0.5);
    this.event({ k: 'pass', from: p.id, to: t.id, lob: !!lob });
    if (p.ctrl && !p.ctrl.lock && !t.ctrl) this.setControl(p.ctrl, t);
  },
  throwAlleyOop(p, t) {
    const b = this.ball;
    const hx = attackX(t.side);
    const dx = t.x - hx, dz = t.z, dl = Math.hypot(dx, dz) || 1, ux = dx / dl, uz = dz / dl;
    const TP = { x: hx + ux * 2.3, z: uz * 2.3 };
    const preT = clamp(Math.hypot(t.x - TP.x, t.z - TP.z) / 6.5, 0.15, 0.8);
    const dr = { kind: 'alleyoop', t: 0, preT, sx: TP.x, sz: TP.z, ex: hx + ux * 0.45, ez: uz * 0.45, released: false, foul: 0, bc: new Set(), euro: null, passQ: 0.88 + 0.12 * p.r.ovr / 100, from: p.id, caught: false };
    t.state = 'drive'; t.drive = dr; t.post = false;
    t.facing = Math.atan2(hx - t.x, -t.z);
    t.act = 0; t.actU = 0;
    // where his hands will be at the catch (u = 0.35)
    const C = this.drivePos({ sx: TP.x, sz: TP.z, ex: dr.ex, ez: dr.ez }, 0.35);
    const cy = this.driveY('alleyoop', 0.35, t.vert) + t.height * 1.2;
    const T = preT + 0.35 * ACTION_DUR.alleyoop;
    p.facing = Math.atan2(t.x - p.x, t.z - p.z);
    const sx = p.x + Math.sin(p.facing) * 0.35, sz = p.z + Math.cos(p.facing) * 0.35, sy = p.y + p.height * 1.0;
    Object.assign(b, { state: 'pass', owner: 0, flightT: 0, lastSide: p.side, lastId: p.id, x: sx, y: sy, z: sz });
    this.launchBall(sx, sy, sz, C.x, cy, C.z, T);
    b.pass = { from: p.id, to: t.id, lob: true, alley: true, t: 0, T, checked: new Set(), speed: 0, inbound: false };
    this.startAction(p, 'pass', 0.5);
    this.event({ k: 'pass', from: p.id, to: t.id, lob: true });
    this.event({ k: 'alleyoop', from: p.id, to: t.id });
    this.event({ k: 'drive', id: t.id, kind: 'alleyoop' });
    if (p.ctrl && !p.ctrl.lock && !t.ctrl) this.setControl(p.ctrl, t);
  },
  catchPass(t) {
    const P = this.ball.pass;
    this.give(t, 'pass');
    this.assist = { from: P.from, to: t.id, tick: this.tickN, side: t.side };
  },
  interceptCheck(o, P) {
    let prob = (0.12 + 0.3 * (o.r.def - 50) / 50) * (o.stealPressT > 0 ? 2.2 : 1) * (o.ctrl ? 1 : this.profileFor(o.side).intercept);
    if (P.lob) prob = 0.45;
    if (this.rng() >= clamp(prob, 0.02, 0.8)) return false;
    const b = this.ball;
    const passer = this.byId(P.from);
    if (this.rng() < 0.5 && o.state === 'free') {
      this.give(o, 'steal');
      this.stat(o, S.STL);
      this.event({ k: 'steal', id: o.id, from: P.from, pick: true });
    } else {
      Object.assign(b, { state: 'loose', vx: b.vx * -0.3 + this.rand(-2, 2), vy: this.rand(0.5, 2), vz: b.vz * -0.3 + this.rand(-2, 2), lastSide: o.side, lastId: o.id, flightT: 0, rimTouched: false, noPickId: 0 });
      b.pass = null;
      this.shot = null;
      this.deflect = { by: o.id, from: passer ? passer.id : 0, pick: true }; // deflected pass
    }
    return true;
  },
  updatePass() {
    const b = this.ball, P = b.pass;
    const t = this.byId(P.to);
    P.t += DT; b.flightT += DT;
    if (!P.lob) {
      const ty = t.y + t.height * 0.65;
      const dx = t.x - b.x, dy = ty - b.y, dz = t.z - b.z, d = Math.hypot(dx, dy, dz);
      const step = P.speed * DT;
      if (d < step + 0.35 && t.state !== 'drive' && t.state !== 'shoot') { this.catchPass(t); return; }
      b.vx = (dx / d) * P.speed; b.vy = (dy / d) * P.speed; b.vz = (dz / d) * P.speed;
      b.x += b.vx * DT; b.y += b.vy * DT; b.z += b.vz * DT;
      for (const o of this.players) {
        if (o.side === t.side || P.checked.has(o.id) || o.state === 'stumble' || o.state === 'drive') continue;
        if (Math.hypot(o.x - b.x, o.z - b.z) < 0.6 + (o.y > 0.1 ? 0.15 : 0) && b.y < this.handTop(o)) {
          P.checked.add(o.id);
          if (this.interceptCheck(o, P)) return;
        }
      }
      if (P.t > 2.5) { b.state = 'loose'; b.pass = null; }
      return;
    }
    // lob / alley-oop: ballistic
    b.vy -= GRAVITY * DT;
    b.x += b.vx * DT; b.y += b.vy * DT; b.z += b.vz * DT;
    for (const o of this.players) {
      if (o.side === t.side || P.checked.has(o.id) || o.y < 0.15) continue;
      if (Math.hypot(o.x - b.x, o.z - b.z) < 0.7 && this.handTop(o) >= b.y) {
        P.checked.add(o.id);
        if (this.interceptCheck(o, P)) return;
      }
    }
    if (!P.alley && P.t > P.T * 0.5 && t.state !== 'drive' && t.state !== 'shoot') {
      const hy = t.y + t.height;
      if (Math.hypot(b.x - t.x, b.y - hy, b.z - t.z) < 0.95) { this.catchPass(t); return; }
    }
    if (b.y < BALL_R + 0.02 || (P.alley && (P.t > P.T + 0.25 || !t.drive))) {
      if (b.y < BALL_R) { b.y = BALL_R; b.vy = Math.abs(b.vy) * 0.6; }
      b.state = 'loose'; b.pass = null; b.flightT = 0;
    }
  },
  collidePlayers() {
    const ps = this.players;
    const weight = (p) => (p.state === 'drive' || p.state === 'move' ? 0 : p.ai.screen ? 0.25 : p.state === 'shoot' || p.state === 'inbound' || p.state === 'ft' ? 0.2 : 1);
    for (let i = 0; i < ps.length; i++) for (let j = i + 1; j < ps.length; j++) {
      const a = ps[i], c = ps[j];
      const dx = c.x - a.x, dz = c.z - a.z, d = Math.hypot(dx, dz);
      const min = MOVE_R(a) + MOVE_R(c);
      if (d < 1e-4 || d >= min) continue;
      const wa = weight(a), wc = weight(c);
      if (wa + wc === 0) continue;
      const push = min - d, nx = dx / d, nz = dz / d;
      const ka = wa / (wa + wc), kc = wc / (wa + wc);
      a.x -= nx * push * ka; a.z -= nz * push * ka;
      c.x += nx * push * kc; c.z += nz * push * kc;
      if (a.side !== c.side && this.phase === 'play') this.contactFoul(a, c);
    }
  },
  // Ball handler barrelling into a defender who's still sliding → blocking foul (rare).
  contactFoul(a, c) {
    const b = this.ball;
    if (b.state !== 'held') return;
    const h = b.owner === a.id ? a : b.owner === c.id ? c : null;
    if (!h || h.state !== 'free') return;
    const d = h === a ? c : a;
    if (h.foulCd > 0) return;
    h.foulCd = 1.2;
    const hs = Math.hypot(h.vx, h.vz), ds = Math.hypot(d.vx, d.vz);
    if (hs > 4.2 && ds > 2.4 && this.rng() < 0.015) this.callFoul(d, h, 'blocking', 0);
  },
  // ------------------------------------------------------------------ ball physics
  updateBall() {
    const b = this.ball;
    if (b.state !== 'shot' && b.state !== 'loose') b.stuck = null;
    if (b.state === 'held') {
      const p = this.byId(b.owner);
      const f = p.facing;
      if (p.state === 'shoot' || p.state === 'ft' || p.state === 'drive') {
        const u = p.state === 'drive' ? clamp(p.actU, 0, 1) : 0.5;
        b.x = p.x + Math.sin(f) * 0.2; b.z = p.z + Math.cos(f) * 0.2; b.y = p.y + p.height * (0.95 + 0.25 * u);
      } else if (p.state === 'inbound') {
        b.x = p.x + Math.sin(f) * 0.3; b.z = p.z + Math.cos(f) * 0.3; b.y = p.height * 0.6;
      } else {
        b.x = p.x + Math.sin(f + 0.6) * 0.38; b.z = p.z + Math.cos(f + 0.6) * 0.38; b.y = (p.post ? 0.7 : 0.85) * (p.height / 2) + p.y;
      }
      b.vx = p.vx; b.vz = p.vz; b.vy = p.vy;
      return;
    }
    if (b.state === 'pass') { this.updatePass(); return; }
    b.flightT += DT;
    b.noPickT = Math.max(0, b.noPickT - DT);
    b.bounceT = Math.max(0, b.bounceT - DT);
    if (b.state === 'shot' && b.flightT < 0.45) this.checkBlock(b);
    const N = 4, h = DT / N;
    for (let i = 0; i < N; i++) {
      const py = b.y;
      b.vy -= GRAVITY * h;
      b.x += b.vx * h; b.y += b.vy * h; b.z += b.vz * h;
      for (const hx of [RIM.X, -RIM.X]) {
        this.collideRim(b, hx);
        this.collideBoard(b, hx);
        if ((b.state === 'shot' || b.state === 'loose') && py >= RIM.Y && b.y < RIM.Y && b.vy < 0 && Math.hypot(b.x - hx, b.z) < RIM.R - 0.04) {
          const sh = this.shot;
          // the server rolled this attempt as a miss: it rattles out instead of dropping
          if (b.state === 'shot' && sh && !sh.resolved && sh.make === false && attackX(sh.side) === hx) this.rimOut(b, hx);
          else this.scoreBasket(hx);
        }
      }
      if (b.y < BALL_R) {
        b.y = BALL_R;
        if (b.vy < 0) {
          if (b.vy < -1.5 && b.bounceT <= 0) { this.event({ k: 'bounce', v: r2(-b.vy) }); b.bounceT = 0.12; }
          b.vy = -b.vy * 0.72; if (b.vy < 0.5) b.vy = 0;
          b.vx *= 0.88; b.vz *= 0.88;
        }
        if (b.vy === 0) { b.vx *= 0.985; b.vz *= 0.985; }
      }
      if (Math.abs(b.x) > 17.5) { b.x = Math.sign(b.x) * 17.5; b.vx *= -0.5; }
      if (Math.abs(b.z) > 10.5) { b.z = Math.sign(b.z) * 10.5; b.vz *= -0.5; }
    }
    this.unstickRim(b);
    if (b.state === 'shot' && b.vy < 0 && b.y < RIM.Y - 0.25) { b.state = 'loose'; this.shotMissed(); }
    if (b.state === 'loose') this.tryPickup(b);
  },
  // A rolled miss that found the cylinder: pop it back over the iron and out (never into the glass).
  rimOut(b, hx) {
    const s = Math.sign(hx);
    let ox = b.x - hx, oz = b.z, ol = Math.hypot(ox, oz);
    if (ol < 0.03) { const a = this.rand(-1.2, 1.2); ox = -s * Math.cos(a); oz = Math.sin(a); ol = 1; }
    ox /= ol; oz /= ol;
    if (ox * s > 0) ox = -ox * 0.6;
    ol = Math.hypot(ox, oz); ox /= ol; oz /= ol;
    const sp = this.rand(1.6, 2.1);
    b.y = RIM.Y + BALL_R + RIM.TUBE + 0.02;
    b.vx = ox * sp; b.vz = oz * sp; b.vy = this.rand(1.8, 2.4);
    b.rimTouched = true;
    this.scOff = true;
    this.event({ k: 'rim', v: 2, hx });
  },
  // A rolled make that caught iron above the rim plane: hop it so it drops through the middle.
  rollIn(b, hx) {
    const vy = 1.2;
    const t = (vy + Math.sqrt(vy * vy + 2 * GRAVITY * Math.max(0, b.y - RIM.Y))) / GRAVITY;
    const a = this.rand(-Math.PI, Math.PI), r = this.rand(0, 0.05);
    b.vx = (hx + Math.cos(a) * r - b.x) / t; b.vz = (Math.sin(a) * r - b.z) / t; b.vy = vy;
  },
  // Ball resting on a rim (e.g. wedged between the back iron and the glass, a gap narrower than
  // the ball): after RIM_STUCK_T knock it off sideways and resolve the shot as a miss.
  unstickRim(b) {
    if (b.state !== 'shot' && b.state !== 'loose') { b.stuck = null; return; }
    const hx = b.x >= 0 ? RIM.X : -RIM.X;
    const near = Math.hypot(b.x - hx, b.z) < RIM.R + BALL_R + 0.2 && b.y > RIM.Y - 0.2 && b.y < RIM.Y + 0.45;
    if (!near) { b.stuck = null; return; }
    const st = b.stuck;
    if (!st || Math.hypot(b.x - st.x, b.y - st.y, b.z - st.z) > 0.12) { b.stuck = { x: b.x, y: b.y, z: b.z, t: 0 }; return; }
    st.t += DT;
    if (st.t < RIM_STUCK_T) return;
    b.stuck = null;
    const s = Math.sign(hx);
    const zs = Math.abs(b.z) > 0.01 ? Math.sign(b.z) : (this.rng() < 0.5 ? -1 : 1);
    b.vx = -s * this.rand(0.3, 0.6); b.vz = zs * this.rand(1.2, 1.6); b.vy = this.rand(1.0, 1.5);
    b.rimTouched = true;
    this.event({ k: 'rim', v: 1, hx });
    if (b.state === 'shot') { this.scOff = true; b.state = 'loose'; this.shotMissed(); }
  },
  collideRim(b, hx) {
    const dx = b.x - hx, dz = b.z, hd = Math.hypot(dx, dz);
    const min = BALL_R + RIM.TUBE;
    if (Math.abs(b.y - RIM.Y) > min || Math.abs(hd - RIM.R) > min) return;
    const k = hd > 1e-6 ? RIM.R / hd : 0;
    const cx = hd > 1e-6 ? hx + dx * k : hx + RIM.R, cz = dz * k;
    const ox = b.x - cx, oy = b.y - RIM.Y, oz = b.z - cz, d = Math.hypot(ox, oy, oz);
    if (d >= min || d < 1e-6) return;
    const nx = ox / d, ny = oy / d, nz = oz / d;
    b.x += nx * (min - d); b.y += ny * (min - d); b.z += nz * (min - d);
    const vn = b.vx * nx + b.vy * ny + b.vz * nz;
    if (vn < 0) {
      b.vx -= 1.55 * vn * nx; b.vy -= 1.55 * vn * ny; b.vz -= 1.55 * vn * nz;
      b.vx *= 0.9; b.vy *= 0.9; b.vz *= 0.9;
      if (!b.rimTouched || -vn > 1.5) this.event({ k: 'rim', v: r2(-vn), hx });
      b.rimTouched = true;
      if (b.state === 'shot') this.scOff = true;
    }
    const sh = this.shot;
    if (b.state === 'shot' && sh && !sh.resolved && sh.make && b.y > RIM.Y && attackX(sh.side) === hx) this.rollIn(b, hx);
  },
  collideBoard(b, hx) {
    const s = Math.sign(hx), bx = s * BOARD.X;
    if (b.y < BOARD.Y0 - BALL_R || b.y > BOARD.Y1 + BALL_R || Math.abs(b.z) > BOARD.HALF_W + BALL_R) return;
    const front = (bx - b.x) * s;
    if (front < BALL_R && front > -0.1) {
      b.x = bx - s * BALL_R; // never let the rim push the ball into the glass
      if (b.vx * s > 0) {
        b.vx = -b.vx * 0.6; b.vy *= 0.9; b.vz *= 0.9;
        if (!b.boardTouched) this.event({ k: 'board', hx });
        b.boardTouched = true;
      }
    }
  },
  checkBlock(b) {
    for (const o of this.players) {
      if (o.side === b.lastSide || o.y < 0.2 || b.blockChecked.has(o.id)) continue;
      if (Math.hypot(o.x - b.x, o.z - b.z) > 0.55) continue;
      if (this.handTop(o) < b.y - 0.1) continue;
      b.blockChecked.add(o.id);
      const sh = this.shot ? this.byId(this.shot.shooter) : null;
      let prob = 0.1 + 0.15 * (o.r.def - 50) / 50 + (sh ? (o.height - sh.height) * 0.4 : 0);
      prob = clamp(prob, 0.02, 0.3) * (this.shot && this.shot.three ? 0.25 : this.shot && this.shot.kind === 'hook' ? 0.8 : 0.55) * (o.ctrl ? 1.1 : this.profileFor(o.side).blockMul);
      if (this.rng() >= prob) continue;
      const s = Math.sign(attackX(b.lastSide));
      Object.assign(b, { state: 'loose', vx: -s * this.rand(3, 6), vy: this.rand(1, 3), vz: this.rand(-3, 3), lastSide: o.side, lastId: o.id, flightT: 0 });
      this.stat(o, S.BLK);
      this.event({ k: 'block', id: o.id, shooter: sh ? sh.id : 0 });
      this.shotMissed();
      return;
    }
  },
  shotMissed() {
    const sh = this.shot;
    if (!sh || sh.resolved) return;
    sh.resolved = true;
    const p = this.byId(sh.shooter);
    if (sh.ft) {
      this.event({ k: 'ftresult', id: p.id, make: false, n: sh.ft.n, of: sh.ft.of });
      if (!sh.ft.last) {
        this.ball.state = 'dead';
        this.later(1.0, () => this.nextFT(), 'ft');
      } else this.reboundable = true;
      return;
    }
    if (sh.foul) {
      // fouled on the miss: not an FGA, shoot 2 or 3
      p.st[S.FGA]--; if (sh.three) p.st[S.TPA]--;
      this.callFoul(this.byId(sh.foul), p, 'shooting', sh.three ? 3 : 2);
      return;
    }
    this.reboundable = true;
  },
  tryPickup(b) {
    let best = null, bs = -1;
    for (const p of this.players) {
      if (NO_PICK.has(p.state)) continue;
      if (p.id === b.noPickId && b.noPickT > 0) continue;
      const d = Math.hypot(p.x - b.x, p.z - b.z);
      if (d > 0.8) continue;
      if (b.y > this.handTop(p) + 0.05) continue;
      if (this.tipLive && (p.y < 0.15 || b.y < 2.2)) continue;
      const sc = (1 - d / 0.8) * (0.7 + 0.6 * p.r.reb / 100) + (p.y > 0.1 ? 0.25 : 0) + (this.reboundable && this.shot && p.side !== this.shot.side ? 0.2 : 0) + this.rng() * 0.35;
      if (sc > bs) { bs = sc; best = p; }
    }
    if (this.tipLive && b.vy < 0 && b.y < 2.2) this.tipLive = false;
    if (!best) return;
    if (this.tipLive) { this.doTip(best); return; }
    const wasReb = this.reboundable;
    const shotSide = this.shot ? this.shot.side : -1;
    const rimT = b.rimTouched;
    const defl = this.deflect;
    this.reboundable = false;
    this.give(best, 'loose');
    if (wasReb) {
      this.stat(best, S.REB);
      const offensive = best.side === shotSide;
      this.event({ k: 'rebound', id: best.id, offensive });
      if (offensive && rimT) this.shotClock = SHOT_CLOCK_OREB;
      if (best.y > 0.1) this.startAction(best, 'rebound', 0.5);
    } else if (defl) {
      const by = this.byId(defl.by);
      if (by && by.side === best.side) { this.stat(by, S.STL); this.event({ k: 'steal', id: by.id, from: defl.from, pick: !!defl.pick }); }
    }
    this.shot = null;
  },
};

export const V2_RESOLVER_NAMES = Object.freeze(Object.keys(V2_RESOLVERS));
