// Headless room runner for v3 tests: a seeded Game, its emitted messages, an event hash, and
// run-until helpers. Uses only B's public Game API (new Game, addHuman, onInput, tick).
import { Game } from '../../server/game.js';
import { TICK_HZ } from '../../shared/constants.js';

export const fakeConn = () => ({ sent: [], readyState: 1, send(d) { this.sent.push(d); } });

// FNV-1a over a string, continued from h.
export function fnv(str, h = 0x811c9dc5) {
  for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return h >>> 0;
}

// settings: room settings (seed, difficulty, quarter, ...). opts: Game constructor opts ({legacy}).
export function makeRoom(settings = {}, opts = {}) {
  const room = { msgs: [], events: [], snaps: 0, hash: 0x811c9dc5, lastSnap: null };
  room.game = new Game(settings.id || 'h', (m) => {
    if (m.t === 'ev') { room.events.push(m); room.hash = fnv(JSON.stringify(m), room.hash); }
    else if (m.t === 's') { room.snaps++; room.lastSnap = m; }
    else room.msgs.push(m);
  }, settings, opts);
  return room;
}

// Tick until pred(game) is true or maxTicks pass. Returns the ticks run.
export function runUntil(room, pred, maxTicks = TICK_HZ * 60 * 60) {
  let n = 0;
  while (n < maxTicks && !pred(room.game)) { room.game.tick(); n++; }
  return n;
}

// Full bot game: tip-off through every period to the 'final' event.
export function runToFinal(room, maxTicks) {
  const ticks = runUntil(room, () => room.events.some((e) => e.k === 'final'), maxTicks);
  const fin = room.events.find((e) => e.k === 'final') || null;
  return { ticks, final: fin, hash: room.hash, events: room.events.length, score: [...room.game.score] };
}
