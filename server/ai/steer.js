// Steering (AI §4.1): every helper writes the stick ({mx, mz}) and buttons into a bot's output frame,
// exactly what a human seat would send. Nothing here moves a body.
import { COURT, PAD } from '../../shared/constants.js';
import { clamp } from './brain.js';

// Walk/jog/sprint to (tx, tz). o: {arrive, slow, sprint, minSta, noClamp, mag}. Returns the distance.
export function seek(p, out, tx, tz, o = {}) {
  if (!o.noClamp) {
    const lim = 0.35;
    tx = clamp(tx, -(COURT.HALF_L - lim), COURT.HALF_L - lim);
    tz = clamp(tz, -(COURT.HALF_W - lim), COURT.HALF_W - lim);
  }
  const dx = tx - p.x, dz = tz - p.z, d = Math.hypot(dx, dz);
  if (d < (o.arrive ?? 0.2)) { out.mx = 0; out.mz = 0; return d; }
  const m = Math.min(o.mag ?? 1, d / (o.slow ?? 0.8));
  out.mx = (dx / d) * m; out.mz = (dz / d) * m;
  const sprint = o.sprint ?? d > 3.5;
  if (sprint && (p.stamina ?? 1) > (o.minSta ?? 0.22)) out.b |= PAD.sprint;
  return d;
}

// Lockstance slide toward (tx, tz): LT held (+ the stance command), RT added (Quickslide) when the
// error is large. The shared sim turns the stick into a stance slide in the defender's frame.
export function slide(p, out, tx, tz, quickD) {
  const dx = tx - p.x, dz = tz - p.z, d = Math.hypot(dx, dz);
  out.b |= PAD.lt;
  if (d < 0.08) { out.mx = 0; out.mz = 0; return d; }
  const m = Math.min(1, d / 0.35);
  out.mx = (dx / d) * m; out.mz = (dz / d) * m;
  if (d > quickD && (p.stamina ?? 1) > 0.3) out.b |= PAD.sprint;
  return d;
}

// One-tick Handle Stick flick (unit vector). The server fires a stick flick when |rs| ≥ 0.85 after
// the stick was back under 0.3, and botThink zeroes rx/rz every tick, so each call is one flick.
export function flick(out, x, z) {
  const l = Math.hypot(x, z) || 1;
  out.rx = x / l; out.rz = z / l;
}

// Teammate avoidance on the stick (AI §6.3 "spacing on the move"): every off-ball teammate whose
// position LOOK seconds ahead falls inside R of ours pushes the stick away, weighted (R − d)/R. A body
// standing on its spot steps aside for a cutter or screener and drifts back once he has passed.
// `skip` is a body that never repels (the ball handler). Returns the push magnitude.
export function avoid(g, p, out, R, K, LOOK, skip) {
  const px = p.x + p.vx * LOOK, pz = p.z + p.vz * LOOK;
  let ax = 0, az = 0;
  for (const q of g.players) {
    if (q.side !== p.side || q === p || q === skip) continue;
    let dx = px - (q.x + q.vx * LOOK), dz = pz - (q.z + q.vz * LOOK), d = Math.hypot(dx, dz);
    const dn = Math.hypot(p.x - q.x, p.z - q.z);
    if (dn < d) { dx = p.x - q.x; dz = p.z - q.z; d = dn; }   // whichever is closer: now or soon
    if (d >= R) continue;
    if (d < 1e-3) { dx = p.id < q.id ? 1 : -1; dz = 0; d = 1; }
    const w = (R - d) / R;
    let ux = dx / d, uz = dz / d;
    // a teammate running at us (or along our line) is sidestepped: push off his path, perpendicular to
    // his run, instead of straight ahead of him (which would herd us down the floor in front of him)
    const qs = Math.hypot(q.vx, q.vz);
    if (qs > 1.5) {
      const vx = q.vx / qs, vz = q.vz / qs;
      if (ux * vx + uz * vz > 0.3) {
        const side = ux * vz - uz * vx >= 0 ? 1 : -1;      // which side of his path we are on
        ux = vz * side; uz = -vx * side;
      }
    }
    ax += ux * w; az += uz * w;
  }
  if (!ax && !az) return 0;
  out.mx += ax * K; out.mz += az * K;
  const l = Math.hypot(out.mx, out.mz);
  if (l > 1) { out.mx /= l; out.mz /= l; }
  return Math.hypot(ax, az);
}

// Route around teammates (AI §6.3 "Arrive"): when the straight run from p to (tx, tz) passes within R of
// an off-ball teammate, aim at a waypoint beside that teammate instead (R out, on p's side of him).
// Writes the waypoint (or the target itself) into `out` and returns it.
export function route(g, p, tx, tz, R, skip, out) {
  out.x = tx; out.z = tz;
  const vx = tx - p.x, vz = tz - p.z, L = Math.hypot(vx, vz);
  if (L < R * 0.5) return out;
  const ux = vx / L, uz = vz / L;
  let worst = null, wl = R, wt = 0, ws = 0;
  for (const q of g.players) {
    if (q.side !== p.side || q === p || q === skip) continue;
    const t = (q.x - p.x) * ux + (q.z - p.z) * uz;
    if (t < 0.3 || t > L - 0.3) continue;
    const lat = (q.x - p.x) * uz - (q.z - p.z) * ux;           // + = q on the right of the run
    if (Math.abs(lat) < wl) { wl = Math.abs(lat); worst = q; wt = t; ws = Math.sign(lat) || 1; }
  }
  if (!worst) return out;
  // pass on the far side from him: shift the waypoint R from him, opposite his lateral offset
  out.x = worst.x - uz * ws * R + ux * 0.6;
  out.z = worst.z + ux * ws * R + uz * 0.6;
  return out;
}

// Keep a body's stick from walking it out of bounds (with the ball the line is a turnover).
export function keepInside(p, out, margin = 0.9) {
  const ex = Math.abs(p.x) - (COURT.HALF_L - margin), ez = Math.abs(p.z) - (COURT.HALF_W - margin);
  if (ex > 0) out.mx -= Math.sign(p.x) * Math.min(1, ex * 2);
  if (ez > 0) out.mz -= Math.sign(p.z) * Math.min(1, ez * 2);
}
