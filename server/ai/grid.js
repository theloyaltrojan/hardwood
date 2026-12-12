// Floor Grid (AI §6): 22 spacing spots, shapes, regret-greedy spot assignment that treats human
// attackers as occupied space, the drive response ("Floor Shift"), and Timed Cuts.
import { DT, attackX } from '../../shared/constants.js';
import { GRID_SPOTS, GRID, SHIFT, CUT, SCHED } from './tune.js';
import { W, alongOf, dist, rimDist, clamp, see, human } from './brain.js';

// Physical spots (signed lat). Index order is stable: unsided spots once, sided spots +lat then −lat.
export const SPOTS = (() => {
  const out = [];
  for (const [name, along, lat, ring, sided] of GRID_SPOTS) {
    if (!sided) out.push({ name, along, lat: 0, ring, sign: 0 });
    else {
      out.push({ name, along, lat, ring, sign: 1 });
      out.push({ name, along, lat: -lat, ring, sign: -1 });
    }
  }
  return Object.freeze(out.map((s, i) => Object.freeze({ ...s, i })));
})();
export const SPOT_N = SPOTS.length;
const byName = (name, sign) => SPOTS.find((s) => s.name === name && (s.sign === 0 || s.sign === sign));
export const spotIndex = (name, sign) => { const s = byName(name, sign); return s ? s.i : -1; };

const posCache = [new Array(SPOT_N), new Array(SPOT_N)];
for (let side = 0; side < 2; side++) for (const s of SPOTS) posCache[side][s.i] = W(side, s.along, s.lat);
// World position of spot i for the team attacking with `side`.
export const spotPoint = (side, i) => posCache[side][i] || W(side, 7, 0);

// ------------------------------------------------------------------ shapes (AI §6.2)
// Motion Mix: off-ball shooters (three ≥ 70) decide Five-Out / Four-Out One-In / Three-Out Two-In.
// Quotas count off-ball players per ring (P = perimeter, M/I = inside the arc).
const QUOTA = { five: { P: 4, MI: 0 }, four: { P: 3, MI: 1 }, three: { P: 2, MI: 2 } };
export function pickShape(g, side, h) {
  let n = 0;
  for (const p of g.players) if (p.side === side && p !== h && p.r.three >= GRID.SHAPE_THREE) n++;
  return n >= 4 ? 'five' : n === 3 ? 'four' : 'three';
}

// ------------------------------------------------------------------ assignment (AI §6.3)
const ringKey = (r) => (r === 'P' ? 'P' : 'MI');

function roleFit(p, s) {
  let c = 0;
  if (s.ring === 'P') {
    if (p.r.three >= GRID.SHOOTER_THREE) c += GRID.SHOOTER_P;
    if (p.r.three < GRID.NONSHOOTER_THREE) c += GRID.NONSHOOTER_P;
  }
  if (s.ring === 'I') {
    if (p.slot >= GRID.BIG_SLOT || p.r.close >= GRID.BIG_CLOSE) c += GRID.BIG_I;
    if (p.slot <= GRID.GUARD_SLOT) c += GRID.GUARD_I;
  }
  return c;
}

// Lateral distance of q from the segment a→b (and whether q projects inside it).
function segLat(q, ax, az, bx, bz) {
  const vx = bx - ax, vz = bz - az, L2 = vx * vx + vz * vz || 1;
  const t = ((q.x - ax) * vx + (q.z - az) * vz) / L2;
  if (t < 0 || t > 1) return 1e9;
  return Math.abs((q.x - ax) * vz - (q.z - az) * vx) / Math.sqrt(L2);
}

const scratch = { cost: new Float64Array(SPOT_N) };
// Re-assign every free AI attacker of `side` to a spot. Humans, the handler, the active screener and
// cutters are not assigned; humans and the others count as occupied space.
export function assignSpots(g, side, h) {
  const poss = g.tai[side];
  const tb = g.tb[side];
  const now = g.tickN;
  const ballP = h ? h : g.ball;
  const rx = attackX(side);
  const occ = [];
  const paths = [];          // flat [ax, az, bx, bz, ...] runs that spot holders keep clear of
  const forbidden = new Set();
  const list = [];
  for (const p of g.players) {
    if (p.side !== side || p === h) continue;
    const screener = poss.pnr && poss.pnr.scr === p.id;
    if (human(p)) {
      occ.push(p);
      let bi = -1, bd = 1e9;
      for (const s of SPOTS) {
        const sp = spotPoint(side, s.i), d = dist(sp, p);
        if (d < GRID.OCCUPY_R) forbidden.add(s.i);
        if (d < bd) { bd = d; bi = s.i; }
      }
      forbidden.add(bi);
      poss.spots.delete(p.id);
      continue;
    }
    if (screener || p.ai.cut) {
      // a screener or cutter owns the ground he stands on and the ground he is headed for. Only his
      // destination crowds nearby spots: his moving body would reshuffle the floor every re-score
      // (the stick-level avoidance keeps spot holders clear of him on the way).
      const dest = p.ai.cut ? p.ai.cut : screener ? poss.pnr.dest || poss.pnr.spot : null;
      // the run itself is a lane to keep clear: from him to his destination, and for a screener who has
      // not rolled yet, on from the screen point to the rim
      if (dest) paths.push(p.x, p.z, dest.x, dest.z);
      if (screener && !poss.pnr.dest && poss.pnr.spot) { const r = W(side, 1.3, 0); paths.push(poss.pnr.spot.x, poss.pnr.spot.z, r.x, r.z); }
      for (const s of SPOTS) {
        const sp = spotPoint(side, s.i);
        if (dist(sp, p) < GRID.MOVER_R || (dest && dist(sp, dest) < GRID.DEST_R)) forbidden.add(s.i);
      }
      if (dest) occ.push(dest);
      continue;
    }
    list.push(p);
  }
  const quota = QUOTA[tb.shape] || QUOTA.four;
  const used = new Set();
  const placed = [];          // assigned spot positions
  const ringN = { P: 0, MI: 0 };
  const take = (p, i) => {
    used.add(i); placed.push(spotPoint(side, i)); ringN[ringKey(SPOTS[i].ring)]++;
    if (poss.spots.get(p.id) !== i) poss.commit.set(p.id, now + Math.round(GRID.COMMIT_S * 60));
    poss.spots.set(p.id, i);
  };
  const ballNear = (i, r) => dist(spotPoint(side, i), ballP) < r;
  const tooClose = (i) => { const sp = spotPoint(side, i); for (const q of placed) if (dist(q, sp) < GRID.HARD_R) return true; return false; };
  // a screener's or cutter's run passing over a committed spot breaks the commitment: holding it would
  // park the spacer in the lane the mover is running through (the cost below then prices the lane)
  const onPath = (i) => { const sp = spotPoint(side, i); for (let k = 0; k < paths.length; k += 4) if (segLat(sp, paths[k], paths[k + 1], paths[k + 2], paths[k + 3]) < GRID.PATH_LAT) return true; return false; };
  // committed players keep their spot (commitUntil, AI §6.3) unless it became unusable
  const free = [];
  for (const p of list) {
    const cur = poss.spots.get(p.id);
    if (cur !== undefined && cur >= 0 && (poss.commit.get(p.id) || 0) > now && !forbidden.has(cur) && !used.has(cur) && !ballNear(cur, GRID.KEEP_BALL_R) && !tooClose(cur) && !onPath(cur)) take(p, cur);
    else free.push(p);
  }
  const cost = (p, i) => {
    if (used.has(i) || forbidden.has(i)) return Infinity;
    const s = SPOTS[i], sp = spotPoint(side, i);
    let c = GRID.TRAVEL * dist(sp, p) + roleFit(p, s);
    // the ball crowds a spot inside BALL_R; the player already on it keeps it until KEEP_BALL_R
    if (dist(sp, ballP) < (poss.spots.get(p.id) === i ? GRID.KEEP_BALL_R : GRID.BALL_R)) c += GRID.BALL;
    if (h && segLat(sp, h.x, h.z, rx, 0) < GRID.CORRIDOR_LAT) c += GRID.CORRIDOR;
    for (const q of placed) {
      const dq = dist(q, sp);
      if (dq < GRID.HARD_R) return Infinity;          // two spots this close are one spot
      if (dq < GRID.CROWD_R) c += GRID.CROWD;
    }
    for (const q of occ) if (dist(q, sp) < GRID.CROWD_R) c += GRID.CROWD;
    for (let k = 0; k < paths.length; k += 4) if (segLat(sp, paths[k], paths[k + 1], paths[k + 2], paths[k + 3]) < GRID.PATH_LAT) { c += GRID.PATH; break; }
    const rk = ringKey(s.ring);
    if (ringN[rk] + 1 > quota[rk]) c += GRID.SHAPE;
    if (poss.spots.get(p.id) === i) c += GRID.STICK;
    return c;
  };
  // regret-greedy: the player who would lose most by not getting his best spot picks first
  while (free.length) {
    let pick = -1, pickSpot = -1, pickRegret = -Infinity;
    for (let k = 0; k < free.length; k++) {
      const p = free[k];
      let b1 = Infinity, b2 = Infinity, bi = -1;
      for (let i = 0; i < SPOT_N; i++) {
        const c = cost(p, i);
        if (c < b1) { b2 = b1; b1 = c; bi = i; } else if (c < b2) b2 = c;
      }
      const regret = (b2 === Infinity ? 1e6 : b2 - b1);
      if (bi >= 0 && regret > pickRegret) { pickRegret = regret; pick = k; pickSpot = bi; }
    }
    if (pick < 0) { for (const p of free) poss.spots.set(p.id, -1); break; }
    take(free[pick], pickSpot);
    free.splice(pick, 1);
  }
  uncross(g, side, list, poss, now);
  poss.gridDirty = false;
  poss.spotT = SCHED.GRID_S;
}

// Do two segments a→b and c→d cross (proper intersection)?
function crosses(ax, az, bx, bz, cx, cz, dx, dz) {
  const o = (px, pz, qx, qz, rx, rz) => Math.sign((qx - px) * (rz - pz) - (qz - pz) * (rx - px));
  return o(ax, az, bx, bz, cx, cz) * o(ax, az, bx, bz, dx, dz) < 0 && o(cx, cz, dx, dz, ax, az) * o(cx, cz, dx, dz, bx, bz) < 0;
}
// 2-opt pass over the assignment (AI §6.3 "Arrive"): two players whose runs cross, or who would both
// travel less by trading spots, trade them. Crossing runs are what put two spacers shoulder to
// shoulder in the middle of the floor.
function uncross(g, side, list, poss, now) {
  const fit = (p, i) => GRID.TRAVEL * dist(spotPoint(side, i), p) + roleFit(p, SPOTS[i]);
  for (let pass = 0; pass < 2; pass++) {
    let swapped = false;
    for (let a = 0; a < list.length; a++) for (let b = a + 1; b < list.length; b++) {
      const p = list[a], q = list[b];
      const i = poss.spots.get(p.id), j = poss.spots.get(q.id);
      if (i === undefined || j === undefined || i < 0 || j < 0) continue;
      const si = spotPoint(side, i), sj = spotPoint(side, j);
      const c0 = fit(p, i) + fit(q, j), c1 = fit(p, j) + fit(q, i);
      const x = crosses(p.x, p.z, si.x, si.z, q.x, q.z, sj.x, sj.z);
      if (!(c1 < c0 - GRID.SWAP_GAIN || (x && c1 < c0 + GRID.SWAP_CROSS))) continue;
      poss.spots.set(p.id, j); poss.spots.set(q.id, i);
      const until = now + Math.round(GRID.COMMIT_S * 60);
      poss.commit.set(p.id, until); poss.commit.set(q.id, until);
      swapped = true;
    }
    if (!swapped) break;
  }
}

// Spot target for an off-ball AI attacker this tick, with the passing-lane drift (AI §6.3 "Arrive").
export function spotTarget(g, p, out) {
  const side = p.side, poss = g.tai[side];
  const i = poss.spots.get(p.id);
  if (i === undefined || i < 0) { const w = W(side, 6.5, clamp((p.slot - 2) * 2.8, -6.5, 6.5)); out.x = w.x; out.z = w.z; return out; }
  const sp = spotPoint(side, i);
  out.x = sp.x; out.z = sp.z;
  // drift away from a defender sitting in the ball→spot lane
  const b = g.ball, h = g.handler();
  const bx = h ? h.x : b.x, bz = h ? h.z : b.z;
  const vx = sp.x - bx, vz = sp.z - bz, L = Math.hypot(vx, vz) || 1;
  const nx = -vz / L, nz = vx / L;
  let push = 0;
  for (const o of g.players) {
    if (o.side === side) continue;
    const t = ((o.x - bx) * vx + (o.z - bz) * vz) / (L * L);
    if (t < 0.2 || t > 1) continue;
    const lat = (o.x - bx) * nx + (o.z - bz) * nz;
    if (Math.abs(lat) < GRID.DRIFT_LANE) push -= Math.sign(lat || 1) * (GRID.DRIFT_LANE - Math.abs(lat)) / GRID.DRIFT_LANE;
  }
  if (push) {
    const d = clamp(push, -1, 1) * GRID.DRIFT;
    out.x += nx * d; out.z += nz * d;
  }
  out.x = clamp(out.x, -(14 - GRID.OOB), 14 - GRID.OOB);
  out.z = clamp(out.z, -(7.5 - GRID.OOB), 7.5 - GRID.OOB);
  return out;
}

// ------------------------------------------------------------------ Floor Shift (AI §6.4)
// The handler attacks the rim (> 2.0 m/s toward it, inside 7.6 m): after the tier's floorShiftMs the
// off-ball players lift, drift, dunker-slide and fill the safety valve.
export function driveCheck(g, side, h, prof) {
  const poss = g.tai[side];
  if (!h || h.side !== side) { poss.driveSeen = false; return; }
  const rx = attackX(side);
  const d = rimDist(h, side);
  const ux = (rx - h.x) / (d || 1), uz = -h.z / (d || 1);
  const vToward = h.vx * ux + h.vz * uz;
  const driving = d < SHIFT.DRIVE_R && vToward > SHIFT.DRIVE_SPD;
  if (driving) poss.lastDriveT = g.tickN;
  if (driving && !poss.driveSeen) {
    poss.driveSeen = true;
    poss.shift = { at: g.tickN + Math.round((prof.floorShiftMs * 60) / 1000), sign: Math.abs(h.z) < 0.5 ? 1 : Math.sign(h.z), done: false };
  } else if (!driving && d > SHIFT.DRIVE_R) poss.driveSeen = false;
  const sh = poss.shift;
  if (sh && !sh.done && g.tickN >= sh.at) {
    // the response lands only if the drive is still on (or already deep): a probe that stopped short
    // during the read delay leaves the floor as it is
    if (driving || d < SHIFT.STILL_R) { applyShift(g, side, h, sh); sh.done = true; g.tb[side].stats.shifts++; }
    else poss.shift = null;
  }
  if (sh && sh.done && g.tickN > sh.at + Math.round(SHIFT.HOLD_S * 60)) poss.shift = null;
}

function applyShift(g, side, h, sh) {
  const poss = g.tai[side], s = sh.sign;
  const until = g.tickN + Math.round(SHIFT.HOLD_S * 60);
  const taken = new Set();
  // a drive owns the lane: cutters headed for the paint (or the drive's line) peel off and take part
  // in the shift (AI §6.6 rule 2: no cut into a live drive lane)
  const rx0 = attackX(side);
  for (const p of g.players) {
    const c = p.side === side && p !== h && !human(p) ? p.ai.cut : null;
    if (!c) continue;
    if (Math.hypot(rx0 - c.x, c.z) < CUT.RIM_AREA + 0.8 || segLat(c, h.x, h.z, rx0, 0) < CUT.CORRIDOR) { p.ai.cut = null; poss.gridDirty = true; g.tb[side].stats.cutsPeeled = (g.tb[side].stats.cutsPeeled || 0) + 1; }
  }
  const mates = g.players.filter((p) => p.side === side && p !== h && !human(p) && !p.ai.cut && !(poss.pnr && poss.pnr.scr === p.id));
  const occupiedNear = (name, sign) => {
    const sp = spotPoint(side, spotIndex(name, sign));
    return g.players.some((q) => q.side === side && q !== h && dist(q, sp) < SHIFT.CORNER_EMPTY_R);
  };
  // the perceived tagging helper: the opponent (not the handler's defender) nearest the drive path
  let helperSign = 0;
  {
    let bd = 1e9;
    const rx = attackX(side);
    for (const o of g.players) {
      if (o.side === side) continue;
      const lat = segLat(o, h.x, h.z, rx, 0);
      if (lat < bd && dist(o, h) > 0.9) { bd = lat; helperSign = Math.sign(o.z) || s; }
    }
  }
  // spots already claimed in this shift, plus the ground held by humans, screeners and cutters
  const claimed = [];
  for (const q of g.players) if (q.side === side && q !== h && !mates.includes(q)) claimed.push(q.ai && q.ai.cut ? q.ai.cut : q);
  const assign = (p, name, sign) => {
    const i = spotIndex(name, sign);
    if (i < 0 || taken.has(i)) return false;
    const sp = spotPoint(side, i);
    for (const c of claimed) if (dist(c, sp) < GRID.HARD_R) return false;
    taken.add(i); claimed.push(sp); poss.spots.set(p.id, i); poss.commit.set(p.id, until);
    return true;
  };
  // order: corners first (they stay), then wings, the big, the top
  const cls = (p) => {
    const i = poss.spots.get(p.id);
    const sp = i !== undefined && i >= 0 ? SPOTS[i] : null;
    const along = alongOf(side, p.x);
    const strong = Math.sign((sp ? sp.lat : p.z) || s) === s;
    const name = sp ? sp.name : '';
    // inside and the post spots slide to the dunker spot; a MIDWING man is a wing (he drifts)
    if (sp ? sp.ring === 'I' || name === 'ELBOW' || name === 'HIGH' || name === 'SC' : along < 4.0 && Math.abs(p.z) < 4.8) return 'big';
    if (name === 'CORNER' || name === 'CLIFT' || (!sp && along < 1.5)) return strong ? 'cornerS' : 'cornerW';
    if (name === 'TOP' || name === 'SLOT' || (!sp && along > 7.2)) return 'top';
    return strong ? 'wingS' : 'wingW';
  };
  const order = { cornerS: 0, cornerW: 1, wingS: 2, wingW: 3, big: 4, top: 5 };
  mates.sort((a, b) => order[cls(a)] - order[cls(b)]);
  for (const p of mates) {
    let ok = true;
    switch (cls(p)) {
      case 'cornerS': ok = assign(p, 'CORNER', s) || assign(p, 'CLIFT', s); break;  // drift lock
      case 'cornerW': ok = assign(p, 'CORNER', -s) || assign(p, 'CLIFT', -s); break; // weak corner stays home
      case 'wingS': ok = (!occupiedNear('CORNER', s) && assign(p, 'CORNER', s)) || assign(p, 'WINGHI', s) || assign(p, 'SLOT', s); break;
      case 'wingW': ok = (!occupiedNear('CORNER', -s) && assign(p, 'CORNER', -s)) || assign(p, 'WING', -s) || assign(p, 'WINGHI', -s); break;
      case 'big': ok = assign(p, 'DUNK', helperSign ? -helperSign : -s) || assign(p, 'DUNK', helperSign || s) || assign(p, 'SC', -s); break;
      default: ok = assign(p, 'SLOT', s) || assign(p, 'TOP', 0) || assign(p, 'SLOT', -s); break;
    }
    // no shift spot left that keeps HARD_R: hold the current spot if it is still clear, else let the
    // next Floor Grid re-score place him
    if (!ok) {
      const cur = poss.spots.get(p.id);
      const sp = cur !== undefined && cur >= 0 ? spotPoint(side, cur) : null;
      if (sp && !taken.has(cur) && !claimed.some((c) => dist(c, sp) < GRID.HARD_R)) { taken.add(cur); claimed.push(sp); poss.commit.set(p.id, until); }
      else { poss.spots.delete(p.id); poss.gridDirty = true; }
    }
  }
}

// ------------------------------------------------------------------ Timed Cuts (AI §6.6)
const DEG = Math.PI / 180;
const tmpD = {};
export function cutGate(g, side, h, prof) {
  const poss = g.tai[side];
  if (!h || h.side !== side || h.state === 'move' || h.state === 'drive' || h.state === 'inbound') return;
  if (rimDist(h, side) < CUT.HANDLER_RIM || poss.shift) return;
  if (poss.lastDriveT != null && g.tickN - poss.lastDriveT < CUT.NO_DRIVE_S * 60) return;
  for (const p of g.players) if (p.side === side && p.ai.cut) return; // one cutter at a time
  // no cut through a live ball screen: the roll and the drive own the lane (AI §6.6 rule 2)
  if (poss.pnr) return;
  const rx = attackX(side);
  const dt = 0.1;
  for (const c of g.players) {
    if (c.side !== side || c === h || human(c) || c.state !== 'free' || (poss.pnr && poss.pnr.scr === c.id)) continue;
    if (alongOf(side, c.x) < CUT.MIN_ALONG) continue;
    const d = g.manOf(c);
    if (!d || d.side === side) continue;
    const dp = see(d, prof.offReadMs, tmpD);
    const dd = dist(dp, c);
    // overplay: the defender sits in the c→ball lane, close, well off the c→rim line → backdoor
    const rimAng = Math.abs(Math.atan2((dp.x - c.x) * -c.z - (dp.z - c.z) * (rx - c.x), (dp.x - c.x) * (rx - c.x) + (dp.z - c.z) * -c.z));
    const laneD = segLat(dp, c.x, c.z, h.x, h.z);
    let kind = null;
    if (dd <= CUT.DENY_R && laneD <= CUT.DENY_LANE && rimAng > CUT.DENY_DEG * DEG) kind = 'backdoor';
    // ball-watching: facing the ball for > 0.8 s and > 2.5 m off his man → basket cut
    const toBall = Math.atan2(h.x - d.x, h.z - d.z);
    const off = Math.abs(Math.atan2(Math.sin(toBall - d.facing), Math.cos(toBall - d.facing)));
    const w = off < CUT.WATCH_DEG * DEG && dd > CUT.WATCH_R ? (poss.watch.get(c.id) || 0) + dt : 0;
    poss.watch.set(c.id, w);
    if (!kind && w > CUT.WATCH_S) kind = 'basket';
    if (!kind) { poss.gateT.delete(c.id); continue; }
    // a gate is rolled once per opening (re-rolled if it stays open REARM_S)
    const last = poss.gateT.get(c.id);
    if (last != null && g.tickN - last < CUT.REARM_S * 60) continue;
    poss.gateT.set(c.id, g.tickN);
    const sign = Math.sign(c.z) || 1;
    const t = kind === 'backdoor' ? W(side, 1.0, 2.1 * sign) : W(side, -0.2, 1.6 * sign);
    // nobody in the 1.2 m corridor
    let blocked = false;
    for (const q of g.players) {
      if (q === c || q.side !== side) continue;
      if (segLat(q, c.x, c.z, t.x, t.z) < CUT.CORRIDOR / 2 || dist(q, t) < CUT.END_CLEAR) { blocked = true; break; }
    }
    if (blocked || g.rng() >= prof.cutIQ) continue;
    c.ai.cut = { x: t.x, z: t.z, t: CUT.MAX_S, kind, fillT: -1 };
    poss.spots.delete(c.id);
    poss.gridDirty = true;
    g.tb[side].stats.cuts++;
    return;
  }
}

// Cutter steering state: returns true while the cut is still running.
export function stepCut(g, p) {
  const c = p.ai.cut;
  c.t -= DT;
  if (c.fillT < 0 && (rimDist(p, p.side) < CUT.RIM_AREA || dist(p, c) < 0.4)) c.fillT = CUT.FILL_S;
  if (c.fillT >= 0) c.fillT -= DT;
  if (c.t <= 0 || (c.fillT >= 0 && c.fillT <= 0)) {
    p.ai.cut = null;
    g.tai[p.side].gridDirty = true; // fill out to an empty spot; the next man replaces (AI §6.6)
    return false;
  }
  return true;
}
