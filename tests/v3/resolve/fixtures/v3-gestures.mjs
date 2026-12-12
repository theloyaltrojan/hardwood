// FROZEN COPY of the defensive gesture entries and setAction of server/game.js (package B's
// Wave 0/1 code, snapshot taken 2026-12-05), the reference side of tests/v3/resolve/gestures.test.mjs.
// Copied verbatim method by method; do not edit.
import { ANIM, GP } from '../../../../shared/constants.js';

export const V3_GESTURES = {
  setAction(p, key, dur, loop = false) {
    const k = typeof key === 'number' ? key : (ANIM[key] ?? 0);
    p.animSeq = (p.animSeq + 1) & 255;
    p.actSeq = p.ctrl ? p.ctrl.curSeq : 0;
    p.act = 0; p.akey = k; p.actT = 0; p.actDur = Math.max(1e-3, dur || 1); p.actU0 = 0; p.actU = 0;
    p.actManual = false; p.actLoop = !!loop;
  },
  startPlant(p) {
    if (p.state !== 'free' || p.y > 0.05) return;
    p.state = 'charge'; p.chargeT = 0; p.setFeetT = 0; p.vx = p.vz = 0; p.spd = 0;
    this.setAction(p, 'charge', 1.0, true);
  },
  wallStep(p, dir, lunge) {
    if (p.script || p.y > 0.05) return;
    const W2 = lunge ? GP.WALL.LUNGE : GP.WALL.STEP;
    const lx = Math.cos(p.facing) * dir, lz = -Math.sin(p.facing) * dir; // dir +1 = the body's left
    p.script = { kind: lunge ? 'lunge' : 'wall', t: 0, dur: W2.t, rec: W2.rec, v: W2.d / W2.t, lx, lz, side: dir > 0 ? 1 : 0 };
    if (W2.gas) p.gas = Math.max(0, p.gas - W2.gas);
    this.setAction(p, lunge ? 'lunge' : 'wall', W2.t + W2.rec);
  },
  intentionalFoul(def) {
    if (!def || this.phase !== 'play' || this.poss === def.side || this.poss < 0) return false;
    const b = this.ball;
    if (b.state !== 'held' && b.state !== 'pass') return false;
    const h = this.handler();
    let target = h && h.side !== def.side && Math.hypot(h.x - def.x, h.z - def.z) <= 2.0 ? h : null;
    if (!target) {
      let bd = 1.5;
      for (const o of this.players) {
        if (o.side === def.side) continue;
        const d = Math.hypot(o.x - def.x, o.z - def.z);
        if (d <= bd) { bd = d; target = o; }
      }
    }
    if (!target) return false;
    this.setAction(def, 'swipe', 0.38);
    this.callFoul(def, target, 'intentional', 0);
    return true;
  },
};
