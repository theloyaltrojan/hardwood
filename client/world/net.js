// WebSocket client: snapshot buffer with server-tick clock sync, interpolation sampling 100 ms in the
// past, event queue delayed by the same 100 ms, and a 12 s history for replays (CAM §7 buffer).
import { TICK_MS, INTERP_TICKS, K, clamp, decodeRow } from './util.js';

const HISTORY_TICKS = Math.round(12 * K.TICK_HZ);

// Find the snapshot pair bracketing `tick` in an ascending array.
export function sampleAt(S, tick) {
  if (!S.length) return null;
  if (tick <= S[0].k) return { a: S[0], b: S[0], t: 0, tick };
  const last = S[S.length - 1];
  if (tick >= last.k) return { a: last, b: last, t: 0, tick };
  let lo = 0, hi = S.length - 1;
  while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (S[mid].k <= tick) lo = mid; else hi = mid; }
  const a = S[lo], b = S[hi];
  return { a, b, t: b.k === a.k ? 0 : clamp((tick - a.k) / (b.k - a.k), 0, 1), tick };
}

export class Net {
  constructor(handlers) {
    this.h = handlers;
    this.ws = null;
    this.me = null;
    this.room = null;
    this.settings = null;
    this.snaps = [];       // interpolation buffer (~3 s)
    this.history = [];     // replay buffer (12 s)
    this.evHistory = [];   // [{k, e}] for replay visuals
    this.offset = null;    // performance.now() - tick * TICK_MS (min-filtered)
    this.latest = null;
    this.events = [];
    this.ping = 0;
    this.roster = null;
    this.stats = null;
    this.connected = false;
    this.pingTimer = 0;
  }

  connect(join) {
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    const ws = new WebSocket(`${proto}://${location.host}`);
    this.ws = ws;
    ws.onopen = () => { this.connected = true; this.send(join); this.sendPing(); };
    ws.onmessage = (e) => { let m; try { m = JSON.parse(e.data); } catch { return; } this.onMessage(m); };
    ws.onclose = () => { this.connected = false; clearInterval(this.pingTimer); if (this.h.onClose) this.h.onClose(); };
    this.pingTimer = setInterval(() => this.sendPing(), 2000);
  }

  sendPing() { this.send({ t: 'ping', c: performance.now() }); }

  send(o) { if (this.ws && this.ws.readyState === 1) this.ws.send(JSON.stringify(o)); }

  get open() { return !!this.ws && this.ws.readyState === 1; }

  serverTickNow(now = performance.now()) { return this.offset === null ? 0 : (now - this.offset) / TICK_MS; }

  onMessage(m) {
    const now = performance.now();
    switch (m.t) {
      case 's': {
        // decoded player rows (objects keyed like ROW); m.p keeps the raw arrays (ids/positions
        // at the same indices as v2, which the HUD reads directly)
        m.rows = Array.isArray(m.p) ? m.p.map((r) => decodeRow(r)) : [];
        const o = now - m.k * TICK_MS;
        if (this.offset === null || o < this.offset) this.offset = o; else this.offset += (o - this.offset) * 0.01;
        if (this.latest && m.k < this.latest.k - 30) { this.snaps = []; this.history = []; this.evHistory = []; } // server restarted the room
        this.snaps.push(m);
        while (this.snaps.length > 60) this.snaps.shift();
        this.history.push(m);
        while (this.history.length && m.k - this.history[0].k > HISTORY_TICKS) this.history.shift();
        while (this.evHistory.length && m.k - this.evHistory[0].k > HISTORY_TICKS) this.evHistory.shift();
        this.latest = m;
        if (this.h.onSnapshot) this.h.onSnapshot(m);
        break;
      }
      case 'ev': {
        const k = this.latest ? Math.max(this.latest.k, Math.round(this.serverTickNow(now))) : 0;
        this.evHistory.push({ k, e: m });
        this.events.push({ at: now + INTERP_TICKS * TICK_MS, k, e: m });
        if (this.h.onRawEvent) this.h.onRawEvent(m);
        break;
      }
      case 'welcome':
        this.me = m.you ?? null; this.room = m.room; this.settings = m.settings || null;
        if (this.h.onWelcome) this.h.onWelcome(m);
        break;
      case 'control':
        this.me = m.you ?? null;
        if (this.h.onControl) this.h.onControl(m);
        break;
      case 'roster':
        this.roster = m;
        if (this.h.onRoster) this.h.onRoster(m);
        break;
      case 'stats':
        this.stats = m;
        if (this.h.onStats) this.h.onStats(m);
        break;
      case 'pong':
        this.ping = Math.max(0, Math.round(now - m.c));
        if (this.h.onPing) this.h.onPing(this.ping);
        break;
    }
  }

  // Interpolated render time: INTERP_TICKS behind the newest server tick estimate.
  sample(now) {
    if (!this.snaps.length || this.offset === null) return null;
    return sampleAt(this.snaps, this.serverTickNow(now) - INTERP_TICKS);
  }

  dueEvents(now) {
    const out = [];
    while (this.events.length && this.events[0].at <= now) out.push(this.events.shift());
    return out;
  }
}
