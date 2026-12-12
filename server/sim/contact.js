// Body contact (GP §12). Wave 1 step 1: the v2 resolver extracted unchanged — pairwise
// separation weighted by what each body is doing, and the rare blocking foul when a handler runs
// into a defender still sliding. The v3 Contact Resolver (contactBias per tier, Hip Lock, Whistle
// Model dials, `contact` events) replaces resolvePairs in Wave 3.
import { profile, bodies } from './index.js';
import { dials } from './whistle.js';
import { sweep as shotSweep } from './shot.js';
import { sweep as moveSweep } from './moves.js';

const tierOf = (g, side) => (g.tierOf ? g.tierOf(side) : profile(g, side).tier);

// Body radius for separation (MOVE.RADIUS scaled by height; 0.36 m for a 2.0 m player).
export function radius(p) { return 0.36 * (p.height / 2); }

// Weight in the separation split: scripted bodies don't get pushed, screeners and shooters barely.
function weight(p) {
  return p.state === 'drive' || p.state === 'move' ? 0 : p.ai.screen ? 0.25 : p.state === 'shoot' || p.state === 'inbound' || p.state === 'ft' ? 0.2 : 1;
}

// Separate every overlapping pair once per tick; opponents in live play go to the foul check.
// game.js calls this once per tick after the bodies moved, so it also runs the Wave 2 per-tick
// sweeps game.js has no call site for yet (pump-fake timers, exit boost / post-Freeze slow decay);
// both are no-ops on v2 bodies and idempotent when game.js steps them itself.
export function resolvePairs(g) {
  shotSweep(g);
  moveSweep(g);
  const ps = bodies(g);
  for (let i = 0; i < ps.length; i++) for (let j = i + 1; j < ps.length; j++) {
    const a = ps[i], c = ps[j];
    const dx = c.x - a.x, dz = c.z - a.z, d = Math.hypot(dx, dz);
    const min = radius(a) + radius(c);
    if (d < 1e-4 || d >= min) continue;
    const wa = weight(a), wc = weight(c);
    if (wa + wc === 0) continue;
    const push = min - d, nx = dx / d, nz = dz / d;
    const ka = wa / (wa + wc), kc = wc / (wa + wc);
    a.x -= nx * push * ka; a.z -= nz * push * ka;
    c.x += nx * push * kc; c.z += nz * push * kc;
    if (a.side !== c.side && g.phase === 'play') foul(g, a, c);
  }
}

// Ball handler barrelling into a defender who's still sliding → blocking foul (rare).
export function foul(g, a, c) {
  const b = g.ball;
  if (b.state !== 'held') return;
  const h = b.owner === a.id ? a : b.owner === c.id ? c : null;
  if (!h || h.state !== 'free') return;
  const d = h === a ? c : a;
  if (h.foulCd > 0) return;
  const W = dials(tierOf(g, d.side), g.settings).blocking;
  h.foulCd = W.cooldown;
  const hs = Math.hypot(h.vx, h.vz), ds = Math.hypot(d.vx, d.vz);
  if (hs > W.handlerSpeed && ds > W.defenderSpeed && g.rng() < W.p) g.callFoul(d, h, 'blocking', 0);
}
