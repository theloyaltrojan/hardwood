// CPU defense (AI §9): matchups, on-ball pressure (Lockstance through the PAD), Gravity Help, the
// Collapse & Recover help state machine, closeouts after a kick-out, the lane timer, and steal tries
// only in exposure windows. Every read of an opponent goes through the perception buffer.
import { DT, PAD, KEY, RIM, THREE_R, GP, PLAYER_GRAVITY, TICK_HZ, attackX } from '../../shared/constants.js';
import {
  ONBALL, GRAVITY_HELP as GH, LANE, HELP, CLOSEOUT, STEAL, USAGE, MATCH, SHADOW, CONTEST, ratingScale, oddsMul,
} from './tune.js';
import { clamp, dist, rimDist, alongOf, see, jitter, msToTicks, gauss, human, W } from './brain.js';
import { seek, slide } from './steer.js';

// ------------------------------------------------------------------ matchups (AI §9.1)
// The side that is (or will be) defending: the possession's opponent, or the opponent of the team
// that gets the next inbound during a dead ball.
export function defendingSide(g) {
  const o = g.ball && g.ball.state === 'dead' && g.nextPoss >= 0 ? g.nextPoss : g.poss;
  return o === 0 || o === 1 ? 1 - o : -1;
}

const PERMS5 = (() => {
  const out = [];
  const rec = (a, used) => {
    if (a.length === 5) { out.push(a.slice()); return; }
    for (let i = 0; i < 5; i++) if (!used[i]) { used[i] = true; a.push(i); rec(a, used); a.pop(); used[i] = false; }
  };
  rec([], []);
  return out;
})();

// Usage by ovr rank inside each five (AI §8.1).
export function usageOf(g, side) {
  const five = g.players.filter((p) => p.side === side).sort((a, b) => (b.r.ovr - a.r.ovr) || (a.slot - b.slot));
  const m = new Map();
  five.forEach((p, i) => m.set(p.id, USAGE[Math.min(i, USAGE.length - 1)]));
  return m;
}

// Brute-force the 120 permutations: Σ 3|Δh| + 0.04|Δspeed| − 0.03·def·usage (best stopper on the star).
export function computeMatchups(g, side) {
  const tb = g.tb && g.tb[side];
  if (!tb) return;
  const defs = g.players.filter((p) => p.side === side).sort((a, b) => a.slot - b.slot);
  const offs = g.players.filter((p) => p.side !== side).sort((a, b) => a.slot - b.slot);
  if (defs.length !== 5 || offs.length !== 5) return;
  const usage = usageOf(g, 1 - side);
  g.tb[1 - side].usage = usage;
  const C = defs.map((d) => offs.map((o) => MATCH.H * Math.abs(d.height - o.height) + MATCH.SPEED * Math.abs(d.r.speed - o.r.speed)
    - MATCH.STOPPER * d.r.def * (usage.get(o.id) || 1)));
  let best = null, bc = Infinity;
  for (const perm of PERMS5) {
    let c = 0;
    for (let i = 0; i < 5; i++) c += C[i][perm[i]];
    if (c < bc - 1e-9) { bc = c; best = perm; }
  }
  const before = new Map(tb.match);
  tb.match.clear();
  tb.scramble.clear();
  for (let i = 0; i < 5; i++) tb.match.set(defs[i].id, offs[best[i]].id);
  for (const d of defs) if (d.ctrl && before.get(d.id) !== tb.match.get(d.id)) g.event({ k: 'assign', id: d.id, man: tb.match.get(d.id) }, d);
}

const guardOf = (tb, id) => (tb.scramble.has(id) ? tb.scramble.get(id) : tb.match.get(id));

// p's matchup: for a body on the defending team, the man he guards; for an attacker, the defender
// guarding him. Never null while both fives are on the floor.
export function matchOf(g, p) {
  if (!p) return null;
  const tb = g.tb && g.tb[p.side];
  if (!tb) return g.players.find((o) => o.side !== p.side && o.slot === p.slot) || null;
  if (!tb.match.size) computeMatchups(g, p.side);
  const dSide = defendingSide(g);
  if (dSide === p.side || dSide < 0) {
    const id = guardOf(tb, p.id);
    const o = id ? g.byId(id) : null;
    if (o) return o;
  } else {
    const ot = g.tb[1 - p.side];
    if (!ot.match.size) computeMatchups(g, 1 - p.side);
    for (const [d, o] of ot.scramble) if (o === p.id) return g.byId(d);
    for (const [d, o] of ot.match) if (o === p.id && !ot.scramble.has(d)) return g.byId(d);
  }
  return g.players.find((o) => o.side !== p.side && o.slot === p.slot) || null;
}

// The defender currently responsible for attacker `a` (scramble first), as a body.
function defenderOf(g, tb, a) {
  for (const [d, o] of tb.scramble) if (o === a.id) return g.byId(d);
  for (const [d, o] of tb.match) if (o === a.id && !tb.scramble.has(d)) return g.byId(d);
  return null;
}

// ------------------------------------------------------------------ lane geometry
const PINCH_TICKS = 20; // a Pinch edge keeps the double on for 1/3 s (bots.js)
const BASE_ALONG = -(14 - RIM.X), FT_ALONG = KEY.LEN - (14 - RIM.X);
export const inLane = (offSide, p) => { const a = alongOf(offSide, p.x); return a > BASE_ALONG && a < FT_ALONG && Math.abs(p.z) < KEY.HALF_W; };
// Nearest point just outside the key for a defender standing in it.
function laneExit(offSide, p, out) {
  const a = alongOf(offSide, p.x);
  const dz = KEY.HALF_W + LANE.MARGIN - Math.abs(p.z);
  const da = FT_ALONG + LANE.MARGIN - a;
  if (dz <= da) { const w = W(offSide, a, (Math.sign(p.z) || 1) * (KEY.HALF_W + LANE.MARGIN)); out.x = w.x; out.z = w.z; }
  else { const w = W(offSide, FT_ALONG + LANE.MARGIN, p.z); out.x = w.x; out.z = w.z; }
  return out;
}

// ------------------------------------------------------------------ team defense tick (every tick)
const tmpA = {}, tmpB = {}, T2 = {};

// Rotation awareness 0..1 (Walk-On 0 … Starter+ 1) from the tier's rotateAware: gates the smart help
// reads (dunker discipline, early X-out, help-and-switch).
const awareOf = (prof) => clamp((prof.rotateAware - HELP.AWARE0) / (HELP.AWARE1 - HELP.AWARE0), 0, 1);

function chooseHelper(g, side, tb, spot, exclude, prof, kind) {
  let best = null, bc = Infinity;
  for (const d of g.players) {
    if (d.side !== side || human(d) || exclude.has(d.id) || d.state !== 'free') continue;
    const man = guardOf(tb, d.id);
    const m = man ? g.byId(man) : null;
    // help rule 'stay': nobody leaves a corner shooter (AI §9.5, DEF §10)
    if (tb.set && tb.set.help === 'stay' && m && alongOf(m.side, m.x) < 1.2 && Math.abs(m.z) > 6.0) continue;
    const threat = m && m.r.three / 99 >= HELP.THREAT_SHOOTER && rimDist(m, m.side) > THREE_R - 0.5 ? HELP.THREAT_PENALTY : 0;
    // leaving a dunker opens a lob: the low man comes from elsewhere when he is about as close
    // (a cut is helped from the weak side: the dunker's man helps last, AI §9.5 "low man")
    let dunker = 0;
    if (m && rimDist(m, m.side) < HELP.INSIDE_R && dist(m, spot) > 1.0) {
      // low tiers help off the dunker naively; the penalty scales from DUNKER_NAIVE to 1 with awareness
      const aw = awareOf(prof);
      dunker = (kind === 'cut' ? HELP.DUNKER_PENALTY_CUT : HELP.DUNKER_PENALTY) * (HELP.DUNKER_NAIVE + (1 - HELP.DUNKER_NAIVE) * aw);
      // a smart defense does not leave a dunker nobody can reach: the penalty grows when the nearest
      // other defender is more than COVER_R from him (scaled by the tier's rotation awareness)
      let cover = Infinity;
      for (const o of g.players) if (o.side === side && o !== d && !exclude.has(o.id)) cover = Math.min(cover, dist(o, m));
      if (cover > HELP.COVER_R) dunker += HELP.UNCOVERED_PEN * aw;
    }
    const c = dist(d, spot) + threat + dunker;
    if (c < bc) { bc = c; best = d; }
  }
  return best;
}

// Help trigger on the TRUE state (the helper's perception delay is applied as the commit delay):
// returns {kind, target} or null.
function helpTrigger(g, side, tb, h) {
  const offSide = 1 - side, rx = attackX(offSide);
  if (h && h.side === offSide && h.state !== 'inbound') {
    const px = h.x + h.vx * HELP.PROJ_S, pz = h.z + h.vz * HELP.PROJ_S;
    const pr = Math.hypot(rx - px, pz);
    const onD = defenderOf(g, tb, h);
    if (pr < HELP.BEAT_R && onD) {
      const dh = rimDist(h, offSide);
      const behind = rimDist(onD, offSide) > dh + HELP.BEAT_BEHIND;
      const ux = (rx - h.x) / (dh || 1), uz = -h.z / (dh || 1);
      const lat = Math.abs((onD.x - h.x) * uz - (onD.z - h.z) * ux);
      if (behind || lat > HELP.BEAT_LAT || onD.state === 'stumble' || onD.state === 'freeze') return { kind: dh < HELP.POST_R && Math.hypot(h.vx, h.vz) < 1 ? 'post' : 'drive', target: h };
    }
    // free roller (the v2 screen action exposes its roll phase)
    const pnr = g.tai[offSide] && g.tai[offSide].pnr;
    if (pnr && pnr.phase === 'roll') {
      const r = g.byId(pnr.scr);
      if (r && rimDist(r, offSide) < HELP.ROLL_R && !g.players.some((d) => d.side === side && dist(d, r) < HELP.ROLL_FREE)) return { kind: 'roll', target: r };
    }
    // cutter with a step on his defender
    for (const c of g.players) {
      if (c.side !== offSide || c === h) continue;
      const cr = rimDist(c, offSide);
      if (cr > HELP.CUT_R) continue;
      const cd = defenderOf(g, tb, c);
      // only a real cut: moving at the rim (radial speed) or running a Timed Cut
      const vr = ((rx - c.x) * c.vx + (-c.z) * c.vz) / (cr || 1);
      if (!(c.ai && c.ai.cut) && vr < HELP.CUT_VR) continue;
      if (cd && dist(cd, c) > HELP.CUT_STEP && rimDist(cd, offSide) > cr) return { kind: 'cut', target: c };
    }
  }
  return null;
}

// Help spot: 1.2 m in front of the threat on its path to the rim.
function helpSpot(t, offSide, out) {
  const rx = attackX(offSide), d = rimDist(t, offSide) || 1;
  const k = Math.min(HELP.SPOT_AHEAD, d * 0.6);
  out.x = t.x + ((rx - t.x) / d) * k; out.z = t.z + (-t.z / d) * k;
  return out;
}

export function defenseTick(g, side, h, prof) {
  const tb = g.tb[side], poss = g.tai[side], D = poss.def, offSide = 1 - side;
  const b = g.ball;
  if (!tb.match.size) computeMatchups(g, side);
  const live = g.phase === 'play' && (b.state === 'held' || b.state === 'pass') && g.poss === offSide;
  // --- lane timer (AI §9.4, CA-4): leave the key before the 3-second call
  for (const d of g.players) {
    if (d.side !== side) continue;
    const ai = d.ai;
    if (ai.laneEscT > 0) ai.laneEscT = Math.max(0, ai.laneEscT - DT);
    if (!live || !inLane(offSide, d)) { ai.laneT = 0; continue; }
    let near = false;
    for (const o of g.players) if (o.side === offSide && Math.hypot(o.x - d.x, o.z - d.z) < LANE.NEAR) { near = true; break; }
    if (near) { ai.laneT = 0; continue; }
    ai.laneT = (ai.laneT || 0) + DT;
    if (!human(d) && ai.laneT >= LANE.TRIGGER && !(ai.laneEscT > 0)) { ai.laneEscT = LANE.ESCAPE_S + 0.6; tb.stats.laneEscapes++; }
    // still inside past HARD (another job held him there): the escape is re-armed and outranks it
    if (!human(d) && ai.laneT >= LANE.HARD && ai.laneEscT < 0.6) ai.laneEscT = 0.6;
  }
  if (!live) { clearHelp(g, poss); return; }
  // --- RECOVER on a pass: the defender closest to the catch point closes out after closeoutMs; the
  // rest take the nearest unguarded attackers (scramble).
  const passing = b.state === 'pass';
  if (passing && !D.wasPass) onPassOut(g, side, tb, poss, prof);
  D.wasPass = passing;
  // --- Collapse & Recover triggers (AI §9.5)
  const pinch = poss.pinch && g.tickN - poss.pinch.t <= PINCH_TICKS && h && h.side === offSide;
  const trig = pinch ? { kind: 'pinch', target: h } : helpTrigger(g, side, tb, h);
  if (trig) {
    D.clearT = 0;
    if (!D.beat || D.beat.target !== trig.target.id) {
      const spot = helpSpot(trig.target, offSide, tmpA);
      const ex = new Set();
      const onD = defenderOf(g, tb, trig.target);
      if (onD) ex.add(onD.id);
      const helper = chooseHelper(g, side, tb, spot, ex, prof, trig.kind);
      if (helper) {
        // a human Pinch call commits at once; a read of the floor waits out the help delay
        const ms = trig.kind === 'pinch' ? 0 : prof.helpMs * ratingScale(helper.r.def) * jitter(g);
        D.beat = { kind: trig.kind, target: trig.target.id, tick: g.tickN, helper: helper.id, commitTick: g.tickN + msToTicks(ms), ms, pre: null };
        planRotation(g, side, tb, D.beat, helper, prof);
      } else D.beat = null;
    }
  } else if (D.beat) {
    D.clearT = (D.clearT || 0) + DT;
    // a committed TAG/ROTATE holds for ROT_HOLD_S: the rotation finishes even when the drive stalls
    const held = D.beat.commitT != null && g.tickN - D.beat.commitT < HELP.ROT_HOLD_S * 60;
    if (D.clearT > HELP.CLEAR_S && !held) endHelp(g, poss);
  }
  const bt = D.beat;
  if (bt && !D.tagger && g.tickN >= bt.commitTick) commitHelp(g, side, tb, poss, bt, prof);
  if (D.tagger && bt) {
    // second helper: the driver keeps coming inside 2.5 m and the primary is beaten
    const t = g.byId(bt.target), tg = g.byId(D.tagger);
    if (t && tg && !D.tagger2 && rimDist(t, offSide) < HELP.SECOND_R && rimDist(tg, offSide) > rimDist(t, offSide) + 0.3) {
      const ex = new Set([D.tagger, D.rotator]);
      const onD = defenderOf(g, tb, t);
      if (onD) ex.add(onD.id);
      const h2 = chooseHelper(g, side, tb, helpSpot(t, offSide, tmpB), ex, prof, bt.kind);
      if (h2) D.tagger2 = h2.id;
    }
  }
  poss.helper = D.tagger || 0;
  // --- dunker shadow: who sinks toward a parked dunker while the ball attacks
  pickShadow(g, side, tb, D, h);
  // --- reset: the ball stops outside the arc → everybody back to GUARD
  if (h && h.side === offSide && rimDist(h, offSide) > THREE_R && Math.hypot(h.vx, h.vz) < HELP.RESET_SPD) {
    D.stillT = (D.stillT || 0) + DT;
    if (D.stillT > HELP.RESET_HOLD + HELP.RESET_S) { if (D.tagger || D.rotator) endHelp(g, poss); D.closeout = null; }
  } else D.stillT = 0;
  // --- scram switch back: two cross-matched defenders both near each other's original men
  if (tb.scramble.size) unscramble(g, tb);
  // --- closeout bookkeeping
  const co = D.closeout;
  if (co && g.tickN - co.startTick > CLOSEOUT.DONE_S * 60) D.closeout = null;
}

// The parked dunker nearest the rim (an attacker other than the handler inside HELP.INSIDE_R, slower
// than SHADOW.SPEED) and the defender who shadows him: the closest off-ball defender who is neither his
// own defender nor the ball's defender, with a penalty for leaving a shooter one pass away.
function pickShadow(g, side, tb, D, h) {
  D.shadow = 0; D.shadowOn = 0; D.shadowThreat = 0;
  if (!h || h.side === side) return;
  const offSide = 1 - side;
  let dk = null, dr = HELP.INSIDE_R;
  for (const a of g.players) {
    if (a.side !== offSide || a === h || Math.hypot(a.vx, a.vz) > SHADOW.SPEED) continue;
    const r = rimDist(a, offSide);
    if (r < dr) { dr = r; dk = a; }
  }
  if (!dk) return;
  // threat distance: the ball, or the nearest attacker running at the rim (a cutter)
  let thr = rimDist(h, offSide);
  for (const a of g.players) {
    if (a.side !== offSide || a === dk || a === h) continue;
    const r = rimDist(a, offSide);
    if (r < thr && ((attackX(offSide) - a.x) * a.vx - a.z * a.vz) / (r || 1) > HELP.CUT_VR) thr = r;
  }
  D.shadowThreat = thr;
  const own = defenderOf(g, tb, dk), onB = defenderOf(g, tb, h);
  let best = null, bc = Infinity;
  for (const d of g.players) {
    if (d.side !== side || d === own || d === onB || human(d) || d.state !== 'free') continue;
    if (D.tagger === d.id || D.tagger2 === d.id) continue;
    const mId = guardOf(tb, d.id), m = mId ? g.byId(mId) : null;
    const shooter = m && dist(m, h) <= GH.ONE_PASS && m.r.three >= GH.DENY_THREE ? SHADOW.SHOOTER_PEN : 0;
    const c = dist(d, dk) + shooter;
    if (c < bc) { bc = c; best = d; }
  }
  if (best) { D.shadow = best.id; D.shadowOn = dk.id; }
}

// Early X-out (AI §9.5): when the planned helper guards a parked dunker, the rotation is decided as the
// beat is seen. The rotator (nearest other defender, never the ball's own defender on a drive) reads the
// beat after his on-ball delay and starts sinking to the dunker while the helper is still committing,
// so the dunker is covered as the TAG lands. One roll of rotateAware decides it (reused at commit).
function planRotation(g, side, tb, bt, helper, prof) {
  const manId = guardOf(tb, helper.id), man = manId ? g.byId(manId) : null;
  if (!man || rimDist(man, man.side) >= HELP.INSIDE_R) return;
  if (tb.set && tb.set.help === 'norotate') return;
  if (prof.rotateAware < HELP.AWARE0) return;   // anticipation is an upper-tier trait (Walk-On reacts late)
  const target = g.byId(bt.target);
  const onD = target ? defenderOf(g, tb, target) : null;
  let rot = null, bd = Infinity;
  for (const d of g.players) {
    if (d.side !== side || human(d) || d === helper || d.state !== 'free' || (d.ai.laneT || 0) >= LANE.HARD) continue;
    if (d === onD && bt.kind !== 'cut' && bt.kind !== 'roll') continue;
    const dd = dist(d, man) + (d.y > 0.05 ? HELP.AIR_PEN : 0);   // a body in the air can't start a run
    if (dd < bd) { bd = dd; rot = d; }
  }
  if (!rot) return;
  const go = g.rng() < prof.rotateAware;
  bt.pre = { id: rot.id, man: man.id, go, at: g.tickN + msToTicks(prof.onBallMs * ratingScale(rot.r.def) * (rot.ai.jit || 1)) };
}

function commitHelp(g, side, tb, poss, bt, prof) {
  const D = poss.def, offSide = 1 - side;
  const helper = g.byId(bt.helper);
  if (!helper || human(helper) || helper.state !== 'free') { D.beat = null; return; }
  D.tagger = helper.id;
  bt.commitT = g.tickN;
  tb.stats.tags++;
  // ROTATE (X-out): with P(rotateAware) the next-closest defender covers the tagger's man when he is
  // a dunker/roller/cutter, or sinks between the two weak-side shooters; otherwise he stays home.
  const manId = guardOf(tb, helper.id);
  const man = manId ? g.byId(manId) : null;
  bt.left = manId || 0;   // the man the TAG leaves (read by tests and the Floor IQ logger)
  if (!man) return;
  const target = g.byId(bt.target);
  let rot = null, bd = Infinity;
  for (const d of g.players) {
    if (d.side !== side || human(d) || d === helper || d.state !== 'free' || (d.ai.laneT || 0) >= LANE.HARD) continue;
    // the ball's own defender keeps chasing a driver; a beaten cutter's or roller's defender switches
    // onto the man the tagger left (X-out)
    if (target && (bt.kind === 'drive' || bt.kind === 'post' || bt.kind === 'pinch') && defenderOf(g, tb, target) === d) continue;
    const dd = dist(d, man) + (d.y > 0.05 ? HELP.AIR_PEN : 0);
    if (dd < bd) { bd = dd; rot = d; }
  }
  // help-and-switch: a beaten ball defender trailing the drive toward the rim is often the closest body
  // to a dunker the tagger left. He takes the dunker and the tagger keeps the driver (scramble swap).
  const inside = rimDist(man, offSide) < HELP.INSIDE_R;
  let swapD = null;
  if (inside && target && bt.kind === 'drive' && awareOf(prof) > 0) {
    const onD = defenderOf(g, tb, target);
    if (onD && !human(onD) && onD !== helper && onD.state === 'free' && dist(onD, man) < bd - HELP.SWITCH_EDGE) { rot = onD; bd = dist(onD, man); swapD = onD; }
  }
  // an early X-out already running keeps its man unless the switch is clearly better
  const pre = bt.pre && bt.pre.man === man.id ? bt.pre : null;
  if (pre && !swapD) { const pr = g.byId(pre.id); if (pr && pr.state === 'free' && pr !== helper) rot = pr; }
  if (!rot) return;
  if (tb.set && tb.set.help === 'norotate') { D.rotator = 0; return; }
  if (pre ? pre.go : g.rng() < prof.rotateAware) {
    D.rotator = rot.id;
    tb.stats.rotations++;
    if (inside && target) {
      // X-out triangle: the tagger keeps the threat, the rotator owns the dunker, and the beaten
      // defender of the threat runs to the man the rotator left (boxouts and closeouts follow the map)
      const onD = defenderOf(g, tb, target);
      const rotMan = guardOf(tb, rot.id);
      tb.scramble.set(rot.id, man.id); tb.scramble.set(helper.id, target.id);
      if (!swapD && onD && onD !== rot && onD !== helper && !human(onD) && rotMan && rotMan !== target.id) tb.scramble.set(onD.id, rotMan);
      for (const [d, o] of tb.scramble) if (tb.match.get(d) === o) tb.scramble.delete(d);
      for (const d of [rot, helper, onD]) if (d && d.ctrl) g.event({ k: 'assign', id: d.id, man: guardOf(tb, d.id) }, d);
    }
    if (inside) { D.rotTarget = man.id; D.rotPt = null; }
    else {
      // sink and split the two weak-side shooters (1/3 from their midpoint toward the rim)
      const ball = target || g.ball;
      const weak = g.players.filter((a) => a.side === offSide && a !== target && Math.sign(a.z || 1) !== Math.sign(ball.z || 1))
        .sort((a, c) => dist(a, ball) - dist(c, ball)).slice(-2);
      const rx = attackX(offSide);
      if (weak.length === 2) {
        const mx = (weak[0].x + weak[1].x) / 2, mz = (weak[0].z + weak[1].z) / 2;
        D.rotPt = { x: mx + (rx - mx) / 3, z: mz * (2 / 3) };
      } else D.rotPt = { x: man.x + (rx - man.x) * 0.4, z: man.z * 0.6 };
      D.rotTarget = 0;
    }
  } else { D.rotator = 0; tb.stats.rotateHome++; }
}

function endHelp(g, poss) {
  const D = poss.def;
  D.beat = null; D.tagger = 0; D.tagger2 = 0; D.rotator = 0; D.rotTarget = 0; D.rotPt = null; D.clearT = 0;
  poss.helper = 0;
}
function clearHelp(g, poss) {
  const D = poss.def;
  if (D.beat || D.tagger || D.closeout) { endHelp(g, poss); D.closeout = null; }
  D.wasPass = false; D.shadow = 0; D.shadowOn = 0;
}

function onPassOut(g, side, tb, poss, prof) {
  const D = poss.def, offSide = 1 - side, b = g.ball;
  const r = b.pass ? g.byId(b.pass.to) : null;
  if (!r) return;
  const helping = !!(D.tagger || D.beat);
  const ownD = defenderOf(g, tb, r);
  // a kick-out from a collapse, or a receiver whose own defender is far off: closeout + scramble
  if (!helping && (!ownD || dist(ownD, r) < 3.0)) return;
  const cx = r.x, cz = r.z;
  let by = null, bd = Infinity;
  for (const d of g.players) {
    if (d.side !== side || human(d)) continue;
    const dd = Math.hypot(d.x - cx, d.z - cz);
    if (dd < bd) { bd = dd; by = d; }
  }
  endHelp(g, poss);
  if (!by) return;
  const ms = prof.closeoutMs * ratingScale(by.r.def) * jitter(g);
  D.closeout = { by: by.id, on: r.id, seenTick: g.tickN, startTick: g.tickN + msToTicks(ms), d0: bd, stopD: closeoutStop(r) };
  tb.stats.closeouts++;
  // scramble: the closer takes the receiver; every other AI defender takes the nearest unguarded man
  const taken = new Set([r.id]);
  const map = new Map([[by.id, r.id]]);
  for (const d of g.players) if (d.side === side && human(d)) { const m = guardOf(tb, d.id); if (m) { taken.add(m); map.set(d.id, m); } }
  const free = g.players.filter((d) => d.side === side && !human(d) && d !== by);
  // own man first when he is still unguarded and close, then nearest
  free.sort((a, c) => a.slot - c.slot);
  for (let pass = 0; pass < 2; pass++) {
    for (const d of free) {
      if (map.has(d.id)) continue;
      const own = guardOf(tb, d.id);
      if (pass === 0) { if (own && !taken.has(own) && dist(d, g.byId(own)) < 4.0) { map.set(d.id, own); taken.add(own); } continue; }
      let best = null, bc = Infinity;
      for (const a of g.players) {
        if (a.side !== offSide || taken.has(a.id)) continue;
        const c = dist(d, a);
        if (c < bc) { bc = c; best = a; }
      }
      if (best) { map.set(d.id, best.id); taken.add(best.id); }
    }
  }
  tb.scramble.clear();
  for (const [d, o] of map) if (tb.match.get(d) !== o) tb.scramble.set(d, o);
  for (const [d, o] of tb.scramble) { const db = g.byId(d); if (db && db.ctrl) g.event({ k: 'assign', id: d, man: o }, db); }
}

function unscramble(g, tb) {
  for (const [a, oa] of tb.scramble) {
    const ma = tb.match.get(a);
    if (ma === oa) { tb.scramble.delete(a); continue; }
    // b originally guarded oa; does b now guard a's original man?
    for (const [bId, ob] of tb.scramble) {
      if (bId === a || tb.match.get(bId) !== oa || ob !== ma) continue;
      const A = g.byId(a), B = g.byId(bId), OA = g.byId(ma), OB = g.byId(oa);
      if (A && B && OA && OB && dist(A, OA) < 2.5 && dist(B, OB) < 2.5) { tb.scramble.delete(a); tb.scramble.delete(bId); return; }
    }
  }
}

// ------------------------------------------------------------------ per-defender steering
const P_H = {}, P_M = {}, P_B = {}, P_K = {}, T = {};

// Auto Assignment Card pressure (AI §9.2) on the handler.
function pressureFor(g, side, prof, h) {
  const set = g.tb[side].set;
  if (set && set.onBall && set.onBall !== 'auto') return set.onBall;
  if (!prof.teammate && prof.tier >= ONBALL.HOUND_TIER && h.r.ovr >= ONBALL.HOUND_OVR) return 'hound';
  if (h.r.three >= ONBALL.PRESS_THREE) return 'press';
  if (h.r.three < ONBALL.SAG_THREE) return 'sag';
  return 'neutral';
}

// On-ball (AI §9.3). Returns true when it wrote the output.
export function onBall(g, p, out, h, prof) {
  const offSide = h.side, rx = attackX(offSide);
  const ms = prof.onBallMs * ratingScale(p.r.def) * (p.ai.jit || 1);
  const hp = see(h, ms, P_H);
  const tx = hp.x + hp.vx * ONBALL.LEAD_S, tz = hp.z + hp.vz * ONBALL.LEAD_S;
  const dh = Math.hypot(rx - tx, tz) || 1;
  const press = pressureFor(g, p.side, prof, h);
  let gap = ONBALL.GAP[press] - ONBALL.INSIDE_ARC * Math.max(0, THREE_R - dh);
  gap = Math.max(ONBALL.MIN_GAP, gap);
  if (dh > ONBALL.FAR_R && press !== 'hound') gap += ONBALL.FAR_PLUS;
  const ux = (rx - tx) / dh, uz = -tz / dh;
  const k = Math.min(gap, Math.max(0.3, dh - 0.3));
  let px = tx + ux * k, pz = tz + uz * k;
  // pick up around the arc + 2 m unless hounding
  const pr = Math.hypot(rx - px, pz);
  if (press !== 'hound' && pr > ONBALL.PICKUP_R) { px = rx + ((px - rx) / pr) * ONBALL.PICKUP_R; pz = (pz / pr) * ONBALL.PICKUP_R; }
  // shade toward the sideline so the drive goes to the help (Auto force)
  if (Math.abs(tz) > 1.0) {
    let nx = -uz, nz = ux;
    if (nz * Math.sign(tz) < 0) { nx = -nx; nz = -nz; }
    px += nx * ONBALL.SHADE; pz += nz * ONBALL.SHADE;
  }
  // beaten along the drive axis (true state: the defender feels being beaten) → sprint to cut him off
  const beatBy = rimDist(p, offSide) - rimDist(h, offSide);
  if (beatBy > ONBALL.BEATEN) {
    const d = rimDist(h, offSide) || 1;
    seek(p, out, h.x + ((rx - h.x) / d) * 0.9, h.z + (-h.z / d) * 0.9, { sprint: true, arrive: 0.1, minSta: 0.05 });
    return true;
  }
  const err = Math.hypot(px - p.x, pz - p.z);
  if (err < ONBALL.SLIDE_MAX && dist(p, h) <= ONBALL.STANCE_R) {
    slide(p, out, px, pz, ONBALL.QUICK_D);
    out.cmd.stance = true;
  } else seek(p, out, px, pz, { sprint: err > 2.4, arrive: 0.12, slow: 0.5 });
  return true;
}

// Off-ball Gravity Help (AI §9.4).
export function gravityHelp(g, p, out, man, h, prof) {
  const offSide = man.side, rx = attackX(offSide);
  const ms = prof.onBallMs * ratingScale(p.r.def) * (p.ai.jit || 1);
  const mp = see(man, ms, P_M);
  let bx, bz;
  if (h) { const bp = see(h, ms, P_B); bx = bp.x; bz = bp.z; } else { bx = g.ball.x; bz = g.ball.z; }
  const dBall = Math.hypot(rx - bx, bz);
  const ballThreat = clamp(1 - dBall / GH.BALL_R, 0, 1);
  const mRim = Math.hypot(rx - mp.x, mp.z);
  const perim = mRim > THREE_R - 0.3, inside = mRim < GH.INSIDE_R;
  const arc = man.r.three / 99, rimT = (man.r.speed + man.r.dunk + man.r.close) / 297;
  const shootThreat = perim ? arc : inside ? rimT : 0.8 * man.r.mid / 99;
  const mb = Math.hypot(bx - mp.x, bz - mp.z);
  const manThreat = shootThreat * clamp(1 - mb / GH.MAN_R, 0, 1);
  let helpW = ballThreat * prof.helpEager * (1 - manThreat);
  // one pass away with a clean lane → stay attached
  let clean = mb <= GH.ONE_PASS;
  if (clean) {
    const vx = mp.x - bx, vz = mp.z - bz, L2 = vx * vx + vz * vz || 1;
    for (const o of g.players) {
      if (o.side === offSide || o === p) continue;
      const t = ((o.x - bx) * vx + (o.z - bz) * vz) / L2;
      if (t < 0.1 || t > 0.95) continue;
      if (Math.abs((o.x - bx) * vz - (o.z - bz) * vx) / Math.sqrt(L2) < GH.LANE_CLEAN) { clean = false; break; }
    }
  }
  helpW = Math.min(helpW, clean ? GH.CAP_ONE : GH.CAP_TWO);
  const deny = clean && man.r.three >= GH.DENY_THREE && perim;
  const f = deny ? GH.F_OFF.deny : GH.F_OFF.neutral;
  // the off-ball gap toward the ball is capped: a defender stays attached to a man parked at the rim
  const fk = mb > 0 ? Math.min(f, (inside ? GH.IN_MAX_OFF : GH.MAX_OFF) / mb) : f;
  const dx = mp.x + (bx - mp.x) * fk, dz = mp.z + (bz - mp.z) * fk;
  // help point: 3 m from the rim toward the ball, 0.6 m to the man's side
  const brx = bx - rx, brz = bz, bl = Math.hypot(brx, brz) || 1;
  let nx = -brz / bl, nz = brx / bl;
  if ((mp.x - rx) * nx + mp.z * nz < 0) { nx = -nx; nz = -nz; }
  const hx = rx + (brx / bl) * GH.HELP_PT + nx * GH.HELP_PERP, hz = (brz / bl) * GH.HELP_PT + nz * GH.HELP_PERP;
  let tx = dx + (hx - dx) * helpW, tz = dz + (hz - dz) * helpW;
  // dunker shadow: sink to a point SHADOW.OFF off the dunker toward the ball as the ball attacks
  const D = g.tai[p.side].def;
  let shadowing = false;
  if (D.shadow === p.id && D.shadowOn) {
    const dk = g.byId(D.shadowOn);
    if (dk) {
      const kp = see(dk, ms, P_K);
      const aware = clamp((prof.rotateAware - SHADOW.AWARE0) / (SHADOW.AWARE1 - SHADOW.AWARE0), 0, 1);
      const ws = aware * clamp((SHADOW.BALL_R - Math.min(dBall, D.shadowThreat || dBall)) / (SHADOW.BALL_R - SHADOW.FULL_R), 0, 1);
      if (ws > 0) {
        const kx = bx - kp.x, kz = bz - kp.z, kl = Math.hypot(kx, kz) || 1;
        const sx = kp.x + (kx / kl) * SHADOW.OFF, sz = kp.z + (kz / kl) * SHADOW.OFF;
        tx += (sx - tx) * ws; tz += (sz - tz) * ws;
        out.cmd.help = true;
        shadowing = ws > 0.5;
      }
    }
  }
  // one helper anchors the key while the ball is outside: anyone else whose help point lands in the
  // lane, or whose lane clock is running, waits on the lane line instead (AI §9.4 lane timer).
  T2.x = tx; T2.z = tz;
  // The dunker shadow is that helper while the ball attacks (he is the X-out); only his own lane clock
  // moves him out.
  if (inLane(offSide, T2) && (dBall > LANE.DEEP_BALL || (p.ai.laneT || 0) > LANE.TRIGGER - 0.6)) {
    const myR = Math.hypot(rx - p.x, p.z);
    let other = (p.ai.laneT || 0) > LANE.TRIGGER - 0.6;
    if (!other && !shadowing) for (const q of g.players) {
      if (q.side !== p.side || q === p || !inLane(offSide, q)) continue;
      if (Math.hypot(rx - q.x, q.z) < myR || (q.ai.laneT || 0) > (p.ai.laneT || 0)) { other = true; break; }
    }
    if (other) { laneExit(offSide, T2, T2); tx = T2.x; tz = T2.z; }
  }
  out.cmd.deny = deny;
  out.cmd.help = out.cmd.help || helpW > 0.3;
  const d = Math.hypot(tx - p.x, tz - p.z);
  seek(p, out, tx, tz, { sprint: d > 2.4, arrive: 0.15, slow: 0.6 });
  return true;
}

// Collapse & Recover roles and closeouts for one defender. Returns true when it wrote the output.
// The X-out run: to the rim side of the dunker, led by his motion (a rotator meets a moving dunker
// where he is going, not where he was).
function rotateTo(p, out, m, offSide) {
  const lx = m.x + (m.vx || 0) * HELP.ROT_LEAD, lz = m.z + (m.vz || 0) * HELP.ROT_LEAD;
  const rx = attackX(offSide), d = Math.hypot(rx - lx, lz) || 1;
  const tx = lx + ((rx - lx) / d) * 0.6, tz = lz + (-lz / d) * 0.6;
  // a fast run that points away from a close target orbits it: let go of RT and ease the stick so the
  // body sheds speed and turns tight onto the dunker
  const v = Math.hypot(p.vx, p.vz), ex = tx - p.x, ez = tz - p.z, e = Math.hypot(ex, ez) || 1;
  const cos = v > 0.5 ? (p.vx * ex + p.vz * ez) / (v * e) : 1;
  const brake = e < HELP.ROT_BRAKE_R && v > HELP.ROT_BRAKE_V && cos < HELP.ROT_BRAKE_COS;
  seek(p, out, tx, tz, { sprint: !brake, arrive: 0.1, minSta: 0.05, mag: brake ? HELP.ROT_BRAKE_MAG : 1 });
  out.cmd.help = true;
}

export function helpRole(g, p, out, prof) {
  const poss = g.tai[p.side], D = poss.def, offSide = 1 - p.side;
  if (D.tagger === p.id || D.tagger2 === p.id) {
    const t = D.beat ? g.byId(D.beat.target) : null;
    if (t) {
      const s = helpSpot(t, offSide, T);
      seek(p, out, s.x, s.z, { sprint: true, arrive: 0.1, minSta: 0.05 });
      out.cmd.handsUp = dist(p, t) < 2.0;
      out.cmd.help = true;
      return true;
    }
  }
  // early X-out before the TAG lands
  const pre = D.beat && !D.tagger ? D.beat.pre : null;
  if (pre && pre.go && pre.id === p.id && g.tickN >= pre.at) {
    const m = g.byId(pre.man);
    if (m) {
      rotateTo(p, out, m, offSide);
      return true;
    }
  }
  if (D.rotator === p.id) {
    if (D.rotTarget) {
      const m = g.byId(D.rotTarget);
      if (m) {
        rotateTo(p, out, m, offSide);
        return true;
      }
    } else if (D.rotPt) {
      seek(p, out, D.rotPt.x, D.rotPt.z, { sprint: true, arrive: 0.15 });
      out.cmd.help = true;
      return true;
    }
  }
  const co = D.closeout;
  if (co && co.by === p.id) {
    if (g.tickN < co.startTick) { out.mx = 0; out.mz = 0; return true; }   // still reading the pass
    const r = g.byId(co.on);
    if (r) return closeout(g, p, out, r, prof);
  }
  return false;
}

// Closeout profile (AI §9.6): run at 85% to 70% of the distance, then chop at ≤ 2.2 m/s, hands up
// for the last 1.2 m; stop 0.9 m off a shooter, 2.0 m off a non-shooter.
// Closeout stop distance off receiver r (AI §9.6): 0.9 m off a shooter (three ≥ HARD_THREE), 2.0 m off
// a non-shooter (three < SHORT_THREE), linear between; a catch at the rim is met body to body.
export function closeoutStop(r) {
  const three = r.r.three ?? 70;
  if (rimDist(r, r.side) < HELP.INSIDE_R) return CLOSEOUT.HARD;
  if (three >= CLOSEOUT.HARD_THREE) return CLOSEOUT.HARD;
  if (three < CLOSEOUT.SHORT_THREE) return CLOSEOUT.SHORT;
  return CLOSEOUT.SHORT + (CLOSEOUT.HARD - CLOSEOUT.SHORT) * (three - CLOSEOUT.SHORT_THREE) / (CLOSEOUT.HARD_THREE - CLOSEOUT.SHORT_THREE);
}
export function closeout(g, p, out, r, prof) {
  const offSide = r.side, rx = attackX(offSide);
  const stop = closeoutStop(r);
  const dr = rimDist(r, offSide) || 1;
  const tx = r.x + ((rx - r.x) / dr) * stop, tz = r.z + (-r.z / dr) * stop;
  const d = Math.hypot(tx - p.x, tz - p.z);
  const co = g.tai[p.side].def.closeout;
  const d0 = Math.max(co ? co.d0 : d, 0.5);
  // All-League and Legend brake for the stop: chop where the body can shed its speed down to
  // CHOP_SPD before the stop point (v² − c²) / 2·DECEL, plus a reaction margin
  const v = Math.hypot(p.vx, p.vz);
  const chopAt = prof.tier >= CLOSEOUT.CHOP_EARLY_TIER && !prof.teammate
    ? Math.max(CLOSEOUT.CHOP_EARLY, (1 - CLOSEOUT.CHOP_AT) * d0, (v * v - CLOSEOUT.CHOP_SPD ** 2) / (2 * CLOSEOUT.DECEL) + CLOSEOUT.BRAKE_MARGIN)
    : (1 - CLOSEOUT.CHOP_AT) * d0;
  out.cmd.handsUp = dist(p, r) < stop + CLOSEOUT.HANDS_R;
  if (d > chopAt) seek(p, out, tx, tz, { sprint: true, arrive: 0.1, mag: CLOSEOUT.SPRINT_FRAC });
  else {
    // chop: stick scaled so the body's top speed is ≈ CHOP_SPD
    const jog = 3.9 + 1.1 * (p.r.speed / 99);
    seek(p, out, tx, tz, { sprint: false, arrive: 0.12, mag: clamp(CLOSEOUT.CHOP_SPD / jog, 0.2, 1), slow: 0.4 });
    if (d < 0.25 && co) co.startTick = -1e9; // arrived: the closeout is done, on-ball takes over
  }
  return true;
}

// Lane escape target while the lane timer runs out. Returns true when it wrote the output.
export function laneEscape(g, p, out) {
  if (!(p.ai.laneEscT > 0)) return false;
  const offSide = 1 - p.side;
  if (!inLane(offSide, p) && p.ai.laneEscT < 0.6) return false;
  const e = laneExit(offSide, p, T);
  seek(p, out, e.x, e.z, { sprint: true, arrive: 0.05, slow: 0.3 });
  return true;
}

// Swipe only in exposure windows (AI §9.9): the handler mid-move within 1.3 m and in front, or
// picking up his dribble. One roll per window at stealTry × Reach Itch.
export function exposureSwipe(g, p, out, h, prof) {
  if (!h || p.stealCd > 0 || p.state !== 'free') return;
  const d = dist(p, h);
  if (d > STEAL.R) { return; }
  const rx = attackX(h.side), dr = rimDist(h, h.side) || 1;
  const front = ((p.x - h.x) * (rx - h.x) + (p.z - h.z) * -h.z) / (dr * (d || 1));
  const moving = h.state === 'move';
  const dead = h.dribble === 'dead';
  if (!(moving && front > STEAL.FRONT) && !dead) return;
  const key = h.id * 1000 + (h.animSeq | 0) * 2 + (dead ? 1 : 0);
  if (p.ai.swipeKey === key) return;
  p.ai.swipeKey = key;
  const tb = g.tb[p.side];
  tb.stats.swipeWindows++;
  if (g.rng() < oddsMul(prof.stealTry, prof.dials.reach)) { out.b |= PAD.shoot; tb.stats.swipes++; }
}

// ------------------------------------------------------------------ contests (AI §9.6)
// The shooter's timed action as the defense can read it: the ideal release (ms after the press) and
// the ms already elapsed. Clean Release exposes the ideal on the shot (it is what the body shows: the
// dip, the set point); the v2 frame meter releases about V2_IDEAL_MS after the press.
export function shotTiming(o) {
  const sh = o.shot && Number.isFinite(o.shot.ideal) ? o.shot : o.jumper && Number.isFinite(o.jumper.ideal) ? o.jumper : null;
  const ideal = sh ? sh.ideal : CONTEST.V2_IDEAL_MS;
  const ms = Number.isFinite(o.shotMs) && o.shotMs > 0 ? o.shotMs : Math.max(0, ((o.shootHold || 1) - 1) * 1000 / TICK_HZ);
  return { ref: sh || o.jumper || o.press || o, ideal, ms };
}
// Rise apex time (ms): vy from GP.RISE when present, else the v2 jump.
export function riseApexMs(p) {
  const vert = p.vert ?? 0.6;
  const vy = GP.RISE && GP.RISE.VY ? GP.RISE.VY[0] + GP.RISE.VY[1] * vert : 3.2 + 0.75 * vert;
  return (vy / PLAYER_GRAVITY) * 1000;
}

const SC = {}, SR = {};
// Jumper contest for defender p. Returns true when it wrote the output. The defender reacts to what
// he perceived contestMs ago (the shooter in 'shoot'), decides once per shot whether to contest
// (contestRate, Contest Bite dial on the odds), runs at the shooter with Hands High, and Rises so the
// apex meets the release, off by N(0, contestSigmaMs). Vertical contests stop the feet first.
export function contestJumper(g, p, out, prof, man, onDunker) {
  const ai = p.ai;
  const ms = prof.contestMs * ratingScale(p.r.def) * (ai.jit || 1);
  let o = null, od = Infinity;
  for (const q of g.players) {
    if (q.side === p.side || (q.state !== 'shoot' && q.state !== 'fake')) continue;
    if (onDunker && q.id !== onDunker) continue;
    const sp = see(q, ms, SC);
    if (sp.state !== 'shoot' && sp.state !== 'fake') continue;       // not perceived yet
    const d = Math.hypot(sp.x - p.x, sp.z - p.z);
    if (d > CONTEST.CHASE_R) continue;
    if (g.nearestDefender(q) !== p && q !== man) continue;
    if (d < od) { od = d; o = q; }
  }
  if (!o) { if (ai.contest && ai.contest.on) ai.contest = null; return false; }
  const tm = shotTiming(o);
  let c = ai.contest;
  if (!c || c.ref !== tm.ref) {
    const pressTick = g.tickN - Math.round((tm.ms * TICK_HZ) / 1000);
    const go = od <= CONTEST.JUMPER_R && g.rng() < oddsMul(prof.contestRate, prof.dials.contest);
    const aim = tm.ideal - riseApexMs(p) + gauss(g.rng) * prof.contestSigmaMs;
    c = ai.contest = {
      on: o.id, ref: tm.ref, go, vertical: g.rng() < prof.vertical, bite: null,
      jumpTick: Math.max(g.tickN, pressTick + Math.round((aim * TICK_HZ) / 1000)), jumped: false,
    };
    const tb = g.tb[p.side];
    tb.stats.contests = (tb.stats.contests || 0) + (go ? 1 : 0);
  }
  const sp = see(o, ms, SR);
  const rx = attackX(o.side), dr = Math.hypot(rx - sp.x, sp.z) || 1;
  const tx = sp.x + ((rx - sp.x) / dr) * CONTEST.ARRIVE, tz = sp.z + (-sp.z / dr) * CONTEST.ARRIVE;
  seek(p, out, tx, tz, { sprint: true, arrive: 0.1, minSta: 0.05 });
  const d = dist(p, o);
  out.cmd.handsUp = d < CONTEST.HANDS_R + 0.6;
  if (c.go && !c.jumped) {
    const stopAt = c.jumpTick - Math.round(CONTEST.VERT_STOP_S * TICK_HZ);
    if (c.vertical && g.tickN >= stopAt && d < CONTEST.JUMP_R + 0.4) { out.mx = 0; out.mz = 0; out.b &= ~PAD.sprint; }
    if (g.tickN >= c.jumpTick && d <= CONTEST.JUMP_R && p.y <= 0 && !(p.jumpCd > 0)) {
      // a pump fake seen before he leaves the floor: he bites with BITE0 − BITE_DEF·def/99
      let leave = true;
      if (sp.state === 'fake') {
        if (c.bite === null) c.bite = g.rng() < CONTEST.BITE0 - CONTEST.BITE_DEF * ((p.r.def ?? 70) / 99);
        leave = c.bite;
      }
      if (leave) { out.b |= PAD.lob; c.jumped = true; }      // North = Rise (contest)
    }
  }
  return true;
}

// Rim protection (AI §9.6): meet the driver RIM_MEET in front of his rim path; once he is perceived
// airborne within RIM_JUMP_R, Rise with P = (RIM_P0 + RIM_P_TIER·tier)·(blk scale), one roll per drive.
export function protectRim(g, p, out, prof) {
  const ms = prof.contestMs * ratingScale(p.r.def) * (p.ai.jit || 1);
  const D = g.tai[p.side].def, tb = g.tb[p.side];
  for (const o of g.players) {
    if (o.side === p.side || o.state !== 'drive') continue;
    const d = dist(p, o);
    if (d > CONTEST.RIM_R) continue;
    // one rim protector per drive: the tagger, else the defender nearest the rim; the driver's own
    // defender chases from behind. Everyone else keeps his job (a rotator in the air covers no one).
    const own = defenderOf(g, tb, o) === p;
    let protector = D.tagger ? D.tagger === p.id : true;
    if (!D.tagger) {
      const rx = attackX(o.side);
      const mine = Math.hypot(rx - p.x, p.z);
      for (const q of g.players) if (q.side === p.side && q !== p && q.state === 'free' && dist(q, o) <= CONTEST.RIM_R && Math.hypot(rx - q.x, q.z) < mine - 0.05) { protector = false; break; }
    }
    if (!protector && !own) continue;
    const op = see(o, ms, SR);
    const rx = attackX(o.side), dr = Math.hypot(rx - op.x, op.z) || 1;
    seek(p, out, op.x + ((rx - op.x) / dr) * CONTEST.RIM_MEET, op.z + (-op.z / dr) * CONTEST.RIM_MEET, { sprint: true, arrive: 0.1 });
    out.cmd.handsUp = true;
    const key = o.drive || o.fin || o;
    if (p.ai.rimDrive !== key) {
      p.ai.rimDrive = key;
      const blk = (p.r.blk ?? p.r.def ?? 70) / 99;
      p.ai.rimJump = g.rng() < clamp((CONTEST.RIM_P0 + CONTEST.RIM_P_TIER * prof.tier) * (CONTEST.RIM_BLK[0] + CONTEST.RIM_BLK[1] * blk), 0, CONTEST.RIM_P_MAX);
    }
    if (d < CONTEST.RIM_JUMP_R && p.y <= 0 && op.y > 0.08 && p.ai.rimJump) out.b |= PAD.lob; // North = Rise (block)
    return true;
  }
  return false;
}
