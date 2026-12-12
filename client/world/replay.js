// Instant replay: snapshots from the last 8 s are replayed in slow motion around a highlight.
import * as THREE from 'three';
import { K } from './util.js';
import { sampleAt } from './net.js';

const PRE = 3.0, POST = 1.3, DELAY = 1.5, COOLDOWN = 9;

export class ReplayDirector {
  constructor(net) {
    this.net = net;
    this.pending = null;
    this.active = null;
    this.lastEnd = -1e9;
  }

  get isActive() { return !!this.active; }

  // Schedule a replay of the moment at server tick `eventTick`.
  request(now, eventTick, focus, kind) {
    if (this.active || this.pending) return false;
    if (now - this.lastEnd < COOLDOWN * 1000) return false;
    this.pending = { at: now + DELAY * 1000, eventTick, focus: focus.clone(), kind };
    return true;
  }

  begin() {
    const p = this.pending;
    this.pending = null;
    const H = this.net.history;
    if (H.length < 10) return false;
    const snaps = H.slice();
    const startTick = Math.max(snaps[0].k, p.eventTick - PRE * K.TICK_HZ);
    const endTick = Math.min(snaps[snaps.length - 1].k, p.eventTick + POST * K.TICK_HZ);
    if (endTick - startTick < K.TICK_HZ) return false;
    const evs = this.net.evHistory.filter((x) => x.k >= startTick && x.k <= endTick).map((x) => ({ k: x.k, e: x.e, fired: false }));
    this.active = {
      snaps, evs, tick: startTick, startTick, endTick, eventTick: p.eventTick, focus: p.focus, kind: p.kind,
      t: 0, startAngle: Math.PI * (0.15 + Math.random() * 0.4) * (Math.random() < 0.5 ? -1 : 1),
    };
    return true;
  }

  // Returns { sample, speed, firedEvents } while a replay runs, or null.
  update(dt, now) {
    if (!this.active && this.pending && now >= this.pending.at) {
      if (!this.begin()) return null;
    }
    const r = this.active;
    if (!r) return null;
    const fromEvent = Math.abs(r.tick - r.eventTick) / K.TICK_HZ;
    const speed = fromEvent < 0.9 ? 0.32 : 0.7;
    r.tick += dt * K.TICK_HZ * speed;
    r.t += dt;
    const fired = [];
    for (const ev of r.evs) if (!ev.fired && ev.k <= r.tick) { ev.fired = true; fired.push(ev.e); }
    if (r.tick >= r.endTick) { this.stop(now); return null; }
    return { sample: sampleAt(r.snaps, r.tick), speed, fired, t: r.t, focus: r.focus, startAngle: r.startAngle };
  }

  stop(now = performance.now()) {
    if (!this.active && !this.pending) return false;
    const was = !!this.active;
    this.active = null;
    this.pending = null;
    if (was) this.lastEnd = now;
    return was;
  }
}

