// Shared helpers for the Sideline Mind tests (package D): headless seeded rooms and a per-tick
// observer that walks a game until a predicate holds.
import { Game } from '../../server/game.js';
import { attackX, RIM, KEY } from '../../shared/constants.js';

export const along = (side, x) => (attackX(side) - x) * Math.sign(attackX(side));
export const rimDist = (p, side) => Math.hypot(attackX(side) - p.x, p.z);
export const dist = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);
const BASE = -(14 - RIM.X), FT = KEY.LEN - (14 - RIM.X);
export const inLane = (offSide, p) => { const a = along(offSide, p.x); return a > BASE && a < FT && Math.abs(p.z) < KEY.HALF_W; };

export function room(seed, tier, extra = {}) {
  const events = [];
  const g = new Game(`ai-${seed}-${tier}`, (m) => { if (m.t === 'ev') events.push(m); }, { seed, difficulty: tier, quarter: 300, home: seed % 8, away: (seed + 3) % 8, ...extra });
  return { g, events };
}

// Tick until onTick(g) returns true or maxTicks pass.
export function walk(g, maxTicks, onTick) {
  for (let i = 0; i < maxTicks; i++) {
    g.tick();
    if (onTick(g) === true) return i + 1;
    if (g.phase === 'final') return i + 1;
  }
  return maxTicks;
}

// Set half court with the ball held (AI §15 sampling rule).
export function halfCourt(g) {
  if (g.phase !== 'play' || g.ball.state !== 'held') return null;
  const h = g.byId(g.ball.owner);
  if (!h || h.state === 'inbound') return null;
  const side = h.side;
  if (along(side, h.x) >= 9.0) return null;
  for (const q of g.players) if (along(side, q.x) >= 13.5) return null;
  return h;
}

export const pct = (a, b) => (b ? ((100 * a) / b).toFixed(1) + '%' : 'n/a');
