// Ball off the rim and rebounds (GP §11.8, §12.3). Wave 1 step 1: the v2 resolvers extracted
// unchanged — free-ball flight with rim and glass contact (the iron enforces the make/miss roll:
// rolled makes hop in, rolled misses rattle out), the stuck-ball rescue, the miss bookkeeping and
// the loose-ball claim. The v3 Board Read (prediction sim on the first rim hit, claim resolution,
// Hold Ground, over-the-back, goaltending) replaces claim and adds onRimHit/goaltend in Wave 3.
import { RIM, BOARD, BALL_R, GRAVITY, DT, SHOT_CLOCK_OREB, attackX } from '../../shared/constants.js';
import { STAT as S, r2, bodies, byId, rand, act, stat, handTop } from './index.js';
import { blockCheck } from './defense.js';

// A ball resting on the rim (e.g. wedged between the back iron and the glass) is knocked loose
// after this long so play can't freeze.
export const RIM_STUCK_T = 0.5;
// States that can't pick up a loose ball. The v2 set plus the v3 lock states game.js already uses
// (freeze, stagger, charge never occur on the v2 path, so v2 parity is unaffected).
const NO_PICK = new Set(['shoot', 'drive', 'stumble', 'inbound', 'ft', 'freeze', 'stagger', 'charge']);

// One tick of a free ball (state 'shot', 'loose' or 'dead'; game.js keeps 'held' and hands 'pass'
// to pass.tick): block window, 4 substeps of gravity, rim, glass, the scoring plane, floor bounces
// and walls; then the stuck rescue, the miss, the claim.
export function flight(g) {
  const b = g.ball;
  if (b.state !== 'shot' && b.state !== 'loose') b.stuck = null;
  b.flightT += DT;
  b.noPickT = Math.max(0, b.noPickT - DT);
  b.bounceT = Math.max(0, b.bounceT - DT);
  if (b.state === 'shot' && b.flightT < 0.45) blockCheck(g, b);
  const N = 4, h = DT / N;
  for (let i = 0; i < N; i++) {
    const py = b.y;
    b.vy -= GRAVITY * h;
    b.x += b.vx * h; b.y += b.vy * h; b.z += b.vz * h;
    for (const hx of [RIM.X, -RIM.X]) {
      collideRim(g, b, hx);
      collideBoard(g, b, hx);
      if ((b.state === 'shot' || b.state === 'loose') && py >= RIM.Y && b.y < RIM.Y && b.vy < 0 && Math.hypot(b.x - hx, b.z) < RIM.R - 0.04) {
        const sh = g.shot;
        // the server rolled this attempt as a miss: it rattles out instead of dropping
        if (b.state === 'shot' && sh && !sh.resolved && sh.make === false && attackX(sh.side) === hx) rimOut(g, b, hx);
        else g.scoreBasket(hx);
      }
    }
    if (b.y < BALL_R) {
      b.y = BALL_R;
      if (b.vy < 0) {
        if (b.vy < -1.5 && b.bounceT <= 0) { g.event({ k: 'bounce', v: r2(-b.vy) }); b.bounceT = 0.12; }
        b.vy = -b.vy * 0.72; if (b.vy < 0.5) b.vy = 0;
        b.vx *= 0.88; b.vz *= 0.88;
      }
      if (b.vy === 0) { b.vx *= 0.985; b.vz *= 0.985; }
    }
    if (Math.abs(b.x) > 17.5) { b.x = Math.sign(b.x) * 17.5; b.vx *= -0.5; }
    if (Math.abs(b.z) > 10.5) { b.z = Math.sign(b.z) * 10.5; b.vz *= -0.5; }
  }
  unstickRim(g, b);
  if (b.state === 'shot' && b.vy < 0 && b.y < RIM.Y - 0.25) { b.state = 'loose'; miss(g); }
  if (b.state === 'loose') claim(g, b);
}

// A rolled miss that found the cylinder: pop it back over the iron and out (never into the glass).
export function rimOut(g, b, hx) {
  const s = Math.sign(hx);
  let ox = b.x - hx, oz = b.z, ol = Math.hypot(ox, oz);
  if (ol < 0.03) { const a = rand(g, -1.2, 1.2); ox = -s * Math.cos(a); oz = Math.sin(a); ol = 1; }
  ox /= ol; oz /= ol;
  if (ox * s > 0) ox = -ox * 0.6;
  ol = Math.hypot(ox, oz); ox /= ol; oz /= ol;
  const sp = rand(g, 1.6, 2.1);
  b.y = RIM.Y + BALL_R + RIM.TUBE + 0.02;
  b.vx = ox * sp; b.vz = oz * sp; b.vy = rand(g, 1.8, 2.4);
  b.rimTouched = true;
  g.scOff = true;
  g.event({ k: 'rim', v: 2, hx });
}

// A rolled make that caught iron above the rim plane: hop it so it drops through the middle.
export function rollIn(g, b, hx) {
  const vy = 1.2;
  const t = (vy + Math.sqrt(vy * vy + 2 * GRAVITY * Math.max(0, b.y - RIM.Y))) / GRAVITY;
  const a = rand(g, -Math.PI, Math.PI), r = rand(g, 0, 0.05);
  b.vx = (hx + Math.cos(a) * r - b.x) / t; b.vz = (Math.sin(a) * r - b.z) / t; b.vy = vy;
}

// Ball resting on a rim (e.g. wedged between the back iron and the glass, a gap narrower than
// the ball): after RIM_STUCK_T knock it off sideways and resolve the shot as a miss.
export function unstickRim(g, b) {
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
  const zs = Math.abs(b.z) > 0.01 ? Math.sign(b.z) : (g.rng() < 0.5 ? -1 : 1);
  b.vx = -s * rand(g, 0.3, 0.6); b.vz = zs * rand(g, 1.2, 1.6); b.vy = rand(g, 1.0, 1.5);
  b.rimTouched = true;
  g.event({ k: 'rim', v: 1, hx });
  if (b.state === 'shot') { g.scOff = true; b.state = 'loose'; miss(g); }
}

// Ball against the rim torus at hoop hx: push out, restitution, rim event; rolled makes hop in.
export function collideRim(g, b, hx) {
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
    if (!b.rimTouched || -vn > 1.5) g.event({ k: 'rim', v: r2(-vn), hx });
    b.rimTouched = true;
    if (b.state === 'shot') g.scOff = true;
  }
  const sh = g.shot;
  if (b.state === 'shot' && sh && !sh.resolved && sh.make && b.y > RIM.Y && attackX(sh.side) === hx) rollIn(g, b, hx);
}

// §5.9 name of the rim-contact resolver. Wave 3's Board Read hooks its prediction sim in here.
export { collideRim as onRimHit };

// Ball against the glass at hoop hx.
export function collideBoard(g, b, hx) {
  const s = Math.sign(hx), bx = s * BOARD.X;
  if (b.y < BOARD.Y0 - BALL_R || b.y > BOARD.Y1 + BALL_R || Math.abs(b.z) > BOARD.HALF_W + BALL_R) return;
  const front = (bx - b.x) * s;
  if (front < BALL_R && front > -0.1) {
    b.x = bx - s * BALL_R; // never let the rim push the ball into the glass
    if (b.vx * s > 0) {
      b.vx = -b.vx * 0.6; b.vy *= 0.9; b.vz *= 0.9;
      if (!b.boardTouched) g.event({ k: 'board', hx });
      b.boardTouched = true;
    }
  }
}

// The current shot is a miss: FT bookkeeping, shooting foul on the miss, or a live rebound.
export function miss(g) {
  const sh = g.shot;
  if (!sh || sh.resolved) return;
  sh.resolved = true;
  const p = byId(g, sh.shooter);
  if (sh.ft) {
    g.event({ k: 'ftresult', id: p.id, make: false, n: sh.ft.n, of: sh.ft.of });
    if (!sh.ft.last) {
      g.ball.state = 'dead';
      g.later(1.0, () => g.nextFT(), 'ft');
    } else g.reboundable = true;
    return;
  }
  if (sh.foul) {
    // fouled on the miss: not an FGA, shoot 2 or 3
    p.st[S.FGA]--; if (sh.three) p.st[S.TPA]--;
    g.callFoul(byId(g, sh.foul), p, 'shooting', sh.three ? 3 : 2);
    return;
  }
  g.reboundable = true;
}

// Loose ball: the best-placed body within reach claims it (rebound, recovered strip, tip-off tap).
export function claim(g, b) {
  let best = null, bs = -1;
  for (const p of bodies(g)) {
    if (NO_PICK.has(p.state)) continue;
    if (p.id === b.noPickId && b.noPickT > 0) continue;
    const d = Math.hypot(p.x - b.x, p.z - b.z);
    if (d > 0.8) continue;
    if (b.y > handTop(p) + 0.05) continue;
    if (g.tipLive && (p.y < 0.15 || b.y < 2.2)) continue;
    const sc = (1 - d / 0.8) * (0.7 + 0.6 * p.r.reb / 100) + (p.y > 0.1 ? 0.25 : 0) + (g.reboundable && g.shot && p.side !== g.shot.side ? 0.2 : 0) + g.rng() * 0.35;
    if (sc > bs) { bs = sc; best = p; }
  }
  if (g.tipLive && b.vy < 0 && b.y < 2.2) g.tipLive = false;
  if (!best) return;
  if (g.tipLive) { g.doTip(best); return; }
  const wasReb = g.reboundable;
  const shotSide = g.shot ? g.shot.side : -1;
  const rimT = b.rimTouched;
  const defl = g.deflect;
  g.reboundable = false;
  g.give(best, 'loose');
  if (wasReb) {
    stat(g, best, S.REB);
    const offensive = best.side === shotSide;
    g.event({ k: 'rebound', id: best.id, offensive });
    if (offensive && rimT) g.shotClock = SHOT_CLOCK_OREB;
    if (best.y > 0.1) act(g, best, 'rebound', 0.5);
  } else if (defl) {
    const by = byId(g, defl.by);
    if (by && by.side === best.side) { stat(g, by, S.STL); g.event({ k: 'steal', id: by.id, from: defl.from, pick: !!defl.pick }); }
  }
  g.shot = null;
}
