// Idle-seat takeover (package B's AFK rule): the Sideline Mind drives a seated body while its person
// is away, through the seat's own input path. A driven seat produces human-shaped input frames: the
// bot's PAD bits and sticks, with every R3 command a person has no button for translated into the
// buttons a person would press (Lockstance = LT held, Hands High = RS held, Plant = East held, screen =
// East held off the ball, Rise = North, Swipe = West). Commands with no human input (help / deny
// posture flags, hold-ground) are dropped, so a driven seat can do exactly what its person could.
//
// Contract for game.js (processBody), see docs/v3/requests.md [D → B]:
//   driveSeat(g, seat)   start driving (idempotent). Marks seat.aiDriven; team AI treats the body as a bot.
//   seatFrame(g, seat)   the frame for this tick: {seq, mx, mz, rx, rz, b, e, eu, ai: true}. Apply it as a
//                        real input frame (real = true) instead of draining seat.queue. seq runs in its
//                        own series from the seat's last seq so press timing (msSincePress) advances;
//                        it is not an ack of client input (keep R.lastSeq on the client's own seq).
//   releaseSeat(g, seat) hand the body back: persistent bot flags cleared, seq series restored.
//   isDriven(seat)       true while driven.
import { PAD } from '../../shared/constants.js';
import { botThink } from '../bots.js';

const RS_HANDS = 0.6;          // RS magnitude for Hands High: ≥ the hold threshold (0.5), below a flick (0.75 / 0.85)

export const isDriven = (seat) => !!(seat && seat.aiDriven);

export function driveSeat(g, seat) {
  if (!seat || !seat.body) return false;
  if (seat.aiDriven) return true;
  const p = seat.body;
  seat.aiDriven = true;
  seat.aiSince = g.tickN;
  seat.aiSeq = Math.max(seat.curSeq | 0, seat.lastSeq | 0);
  seat.aiSeq0 = seat.aiSeq;
  seat.aiHeld = { stance: false, hands: false, plant: false };
  // the bot starts from a clean slate: no stale plan, gesture or hold from earlier bot control
  const ai = p.ai;
  ai.plan = null; ai.gest = null; ai.decT = 0; ai.holdT = 0; ai.relFor = null; ai.finRS = null; ai.pressT = -1e9;
  ai.contest = null; ai.escRun = 0;
  return true;
}

export function releaseSeat(g, seat) {
  if (!seat || !seat.aiDriven) return false;
  seat.aiDriven = false;
  const p = seat.body;
  if (p) {
    const ai = p.ai;
    ai.plan = null; ai.gest = null; ai.stanceCmd = false; ai.plantCmd = false; ai.finRS = null;
    p.deny = false; p.help = false; p.holdGround = null;
  }
  // back on the client's seq series: the next client frame is newer than anything it sent before
  seat.curSeq = seat.lastSeq;
  seat.aiHeld = null;
  return true;
}

const FRAME = () => ({ seq: 0, mx: 0, mz: 0, rx: 0, rz: 0, b: 0, e: null, eu: null, ai: true });

// One human-shaped frame for the driven seat's body.
export function seatFrame(g, seat) {
  const p = seat.body;
  const f = seat.aiFrame || (seat.aiFrame = FRAME());
  f.seq = ++seat.aiSeq;
  f.mx = 0; f.mz = 0; f.rx = 0; f.rz = 0; f.b = 0; f.e = null; f.eu = null;
  if (!p || !seat.aiDriven) return f;
  const out = botThink(g, p);
  f.mx = out.mx; f.mz = out.mz; f.rx = out.rx; f.rz = out.rz; f.b = out.b & 0x3fff;
  f.e = out.e ? out.e.map((x) => [x[0], x[1]]) : null;
  const H = seat.aiHeld || (seat.aiHeld = { stance: false, hands: false, plant: false });
  const c = out.cmd;
  if (c) {
    if ('stance' in c) H.stance = !!c.stance;
    if ('handsUp' in c) H.hands = !!c.handsUp;
    if ('plant' in c) H.plant = !!c.plant;
    if (c.rise) f.b |= PAD.lob;
    if (c.swipe) f.b |= PAD.shoot;
  }
  const b = g.ball, hasBall = b.state === 'held' && b.owner === p.id;
  const defending = g.poss >= 0 && g.poss !== p.side && !hasBall;
  if (defending) {
    if (H.stance) f.b |= PAD.lt;
    if (H.plant) f.b |= PAD.bounce;
    // Hands High: RS held toward the nearest opponent, unless the bot is already using the stick
    if (H.hands && Math.hypot(f.rx, f.rz) < 0.05) {
      let o = null, od = Infinity;
      for (const q of g.players) if (q.side !== p.side) { const d = Math.hypot(q.x - p.x, q.z - p.z); if (d < od) { od = d; o = q; } }
      const dx = o ? o.x - p.x : 1, dz = o ? o.z - p.z : 0, l = Math.hypot(dx, dz) || 1;
      f.rx = (dx / l) * RS_HANDS; f.rz = (dz / l) * RS_HANDS;
    }
  } else {
    H.stance = false; H.plant = false; H.hands = false;
    // a set screen is East held off the ball (game.js offenseOff)
    if (p.ai.screen && !hasBall) f.b |= PAD.bounce;
  }
  return f;
}
