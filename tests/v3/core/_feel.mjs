// Feel Core test helpers (package A): a ball-handler body and the shared per-input-frame recipe
// (feelFrame → locoTick when the move FSM didn't move the body → gravity), the same order
// server/game.js applyInput + updateBody and the client Predictor run it.
import * as MV from '../../../shared/movement.js';
import { DT, PAD, PLAYER_GRAVITY, attackX } from '../../../shared/constants.js';

export const HX = attackX(0);
export function handler(o = {}) {
  const p = {
    id: o.id ?? 1, side: 0, x: o.x ?? 0, z: o.z ?? 0, y: 0, vx: 0, vz: 0, vy: 0, facing: Math.PI / 2, height: o.height ?? 1.95,
    r: MV.deriveRatings({ ovr: 80, speed: 80, three: 80, mid: 80, close: 80, def: 70, ...(o.r || {}) }, o.height ?? 1.95),
    gas: 1, tank: 1, burst: 3, state: 'free', hand: o.hand ?? 'R', dribble: o.dribble ?? 'live', hasBall: true, locked: false,
  };
  MV.initLoco(p);
  return p;
}
// world stick for a hand-local angle (deg from F toward the ball hand) for a body attacking +x
export function rsAt(p, deg, mag = 1, hx = HX) {
  const f = MV.attackFrame(p.x, p.z, hx);
  const lx = f.fz, lz = -f.fx;                       // left
  const s = p.hand === 'L' ? 1 : -1;
  const hvx = lx * s, hvz = lz * s;
  const a = (deg * Math.PI) / 180;
  return { rx: mag * (Math.cos(a) * f.fx + Math.sin(a) * hvx), rz: mag * (Math.cos(a) * f.fz + Math.sin(a) * hvz) };
}
// A driver: frames(...) are input objects {mx, mz, rx, rz, b, e, eu, kd}. Returns a log per frame.
export class Rig {
  constructor(p, opt = {}) {
    this.p = p; this.seq = opt.seq0 ?? 100; this.prev = 0; this.log = []; this.hasBall = opt.hasBall ?? true;
    this.hx = opt.hx ?? HX; this.pace = opt.pace ?? 50; this.jit = opt.jit ?? 0; this.tier = opt.tier ?? 2;
    this.out = {};
  }
  ctx(inp) {
    const p = this.p, f = MV.attackFrame(p.x, p.z, this.hx);
    return {
      fx: f.fx, fz: f.fz, hx: this.hx, digital: !!inp.kd, stickShot: !!this.stickShot, hasBall: this.hasBall, seq: this.seq,
      nowS: this.seq * DT, pace: this.pace, real: true,
      shotFor: (q, a) => MV.jumperSetup(q, a.inp, { hx: this.hx, pace: this.pace, jit: this.jit, fromStep: a.fromStep, tier: this.tier }),
    };
  }
  step(inp = {}) {
    this.seq++;
    const p = this.p;
    const i = { mx: 0, mz: 0, rx: 0, rz: 0, b: 0, ...inp };
    const out = MV.feelFrame(p, i, this.prev, this.ctx(i), this.out);
    const rec = { seq: this.seq, g: out.gesture, move: out.move, shot: out.shot ? { ...out.shot } : null, release: out.release, fake: out.fake,
      cancel: out.cancel, through: out.through, ev: out.ev, moveEnd: out.moveEnd, state: p.state, id: p.mv ? p.mv.id : null, hand: p.hand, upgrade: out.upgrade };
    if (out.loco) {
      p.locked = MV.isLockedState(p.state, 'play'); p.hasBall = this.hasBall;
      MV.locoTick(p, { mx: i.mx, mz: i.mz, sprint: (i.b & PAD.sprint) !== 0, lt: false }, { phase: 'play', pace: this.pace }, true, null, DT);
    }
    if (p.y > 0 || p.vy > 0) { p.vy -= PLAYER_GRAVITY * DT; p.y += p.vy * DT; if (p.y <= 0) { p.y = 0; p.vy = 0; if (p.state === 'recover') p.state = 'free'; } }
    else if (p.state === 'recover') p.state = 'free';
    this.prev = i.b | 0;
    this.log.push(rec);
    return rec;
  }
  run(n, inp = {}) { const r = []; for (let k = 0; k < n; k++) r.push(this.step(typeof inp === 'function' ? inp(k) : inp)); return r; }
  moves() { return this.log.filter((r) => r.move).map((r) => r.move.id); }
}
