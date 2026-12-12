// Scripted half-court scenes for the Sideline Mind tests (package D): a live room is walked to a set
// half court, then all ten bodies are placed by hand (side-relative along / lat), perception rings are
// reset (no teleport ghosts) and chosen offensive bodies are frozen as dummies (zero input every tick)
// while the defense keeps running the real AI through the normal input path.
import { room, walk, halfCourt } from './_ai.mjs';
import { resetPerception, W } from '../../server/ai/brain.js';
import { computeMatchups } from '../../server/ai/defense.js';

const NO = Object.freeze({ mx: 0, mz: 0, rx: 0, rz: 0, b: 0 });

// place(off, def, dOf) → [[body, along, lat], ...]; dOf(attacker) = his matched defender.
// Returns {g, off, def, side, frozen, dOf} with offense side `side` holding the ball (handler = off[0]) or null.
// opts.frozen(off) → bodies to freeze (default: all five attackers); opts.script = Map(body → fn(g) → input).
export function scene(seed, tier, place, opts = {}) {
  const { g } = room(seed, tier);
  let h = null;
  walk(g, 60 * 60, () => { h = halfCourt(g); return !!h && g.shotClock > 12; });
  if (!h) return null;
  const side = h.side;
  const off = g.players.filter((p) => p.side === side).sort((a, b) => a.slot - b.slot);
  const def = g.players.filter((p) => p.side !== side).sort((a, b) => a.slot - b.slot);
  // the handler is off[0] in the scene: give him the ball
  if (h !== off[0]) { g.ball.owner = off[0].id; }
  const frozen = new Set(opts.frozen ? opts.frozen(off) : off);
  const script = opts.script ? opts.script(off) : new Map();
  const dSide = 1 - side, tb = g.tb && g.tb[dSide];
  if (tb) { tb.scramble.clear(); tb.match.clear(); computeMatchups(g, dSide); }
  const dOf = (o) => { if (tb) for (const [d, m] of tb.match) if (m === o.id) return g.byId(d); return def[off.indexOf(o)]; };
  const spots = place(off, def, dOf);
  for (const [p, a, z] of spots) {
    const w = W(side, a, z);
    g.resetBody(p, w.x, w.z, Math.atan2(-w.x, -w.z));
  }
  g.ball.state = 'held'; g.ball.owner = off[0].id;
  off[0].dribble = 'live';
  for (const p of g.players) { p.ai.plan = null; p.ai.decT = 0; p.ai.gest = null; p.ai.contest = null; p.ai.laneT = 0; p.ai.laneEscT = 0; }
  const oP = g.tai[side];
  if (oP) { oP.spots.clear(); oP.commit.clear(); oP.shift = null; oP.driveSeen = false; oP.gridDirty = true; oP.pnr = null; oP.spotT = 0; }
  for (const p of off) { p.ai.cut = null; p.ai.screen = false; p.ai.holdT = 0; }
  const tai = g.tai[1 - side];
  if (tai && tai.def) { tai.def.beat = null; tai.def.tagger = null; tai.def.rotator = null; tai.def.closeout = null; tai.def.wasPass = false; }
  resetPerception(g);
  const orig = g.processBody;
  g.processBody = function (p, fz) {
    const sf = script.get(p);
    if (sf) { this.applyInput(p, { ...NO, ...sf(this, p), seq: this.tickN }, fz, true); return; }
    if (frozen.has(p)) { this.applyInput(p, { ...NO, seq: this.tickN }, fz, true); return; }
    return orig.call(this, p, fz);
  };
  g.shotClock = 24;
  return { g, off, def, side, frozen, script, dOf };
}
