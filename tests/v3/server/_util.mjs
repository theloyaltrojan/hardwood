// Package B test helpers (server authority): scripted rooms with frozen bots and a fake human seat.
import { makeRoom, runUntil, fakeConn } from '../_harness.mjs';
import { sanitizePrefs } from '../../../server/game.js';

export { makeRoom, runUntil, fakeConn };

// Replace every bot's brain with an idle dummy seat (no inputs → the body holds still), so a test
// controls exactly what moves. Bodies already controlled by a human are left alone.
export function freezeBots(g) {
  for (const p of g.players) {
    if (p.ctrl) continue;
    p.ctrl = {
      id: -p.id, dummy: true, conn: null, name: 'bot', lock: true, side: p.side, body: p, queue: [],
      last: { seq: 0, mx: 0, mz: 0, rx: 0, rz: 0, b: 0, e: null, eu: null },
      lastSeq: 0, curSeq: 0, recvSeq: 0, recvB: 0, budget: 0, prev: 0, starve: 0, tickDone: -1,
      prefs: sanitizePrefs({}), g: { down: {}, lastTap: {}, tagsUntil: -1 }, skip: true, coachT: [],
    };
  }
}

// A seeded room advanced to live play with a held ball and a free handler, no inbound pending.
export function liveRoom(seed, settings = {}) {
  const room = makeRoom({ seed, quarter: 300, ...settings });
  const g = room.game;
  runUntil(room, () => g.phase === 'play' && g.ball.state === 'held' && g.handler().state === 'free' && g.handler().y === 0 && !g.inb && !g.hold, 60 * 60);
  for (const p of g.players) if (p.state === 'free' && p !== g.handler()) { p.y = 0; p.vy = 0; }
  return { room, g };
}

// Send one input frame for `seat` and run one server tick. Returns the seq used.
export function step(g, seat, inp = {}) {
  const s = seat.recvSeq + 1;
  g.onInput(seat, { s, mx: 0, mz: 0, rx: 0, rz: 0, b: 0, ...inp });
  g.tick();
  return s;
}

// Messages a fake connection received, parsed, filtered by type / event kind.
export const sentTo = (conn, k) => conn.sent.map((d) => JSON.parse(d)).filter((m) => m.t === 'ev' && (!k || m.k === k));

// Park every body except `keep` far from (x, z) so contact can't interfere.
export function clearAround(g, keep, x = 0, z = 0) {
  for (const o of g.players) {
    if (keep.includes(o)) continue;
    const s = x >= 0 ? -1 : 1;
    o.x = s * 12.5; o.z = (o.slot - 2) * 1.4 + (o.side ? 0.7 : 0); o.vx = o.vz = 0; o.spd = 0;
  }
}
