// Predictor harness for Feel Core tests (package A): a Predictor seated on body 1 (home, attacking
// +x) holding the ball in live play, fed a synthetic snapshot so it is ready, then stepped with
// input frames only (no server). Used by the T8–T11 / A-5 predictor checks.
import '../alias.mjs';
import { encodeRow, PSTATE, FLAG, BSTATE } from '../../../shared/constants.js';

const { Predictor, ReleaseTimer } = await import('/client/world/predict.js');
export { Predictor, ReleaseTimer };

const BS = (n) => (Array.isArray(BSTATE) ? Math.max(0, BSTATE.indexOf(n)) : 1);
export function readyPredictor(o = {}) {
  const pred = new Predictor();
  pred.reset(1);
  pred.setRatings({ ovr: 80, speed: 80, three: 80, mid: 80, close: 80, ...(o.r || {}) }, 0, { height: 1.95 });
  pred.setSettings({ pace: 50, seed32: o.seed32 ?? 12345, feel: o.feel ?? 2, difficulty: o.tier ?? 2 });
  if (o.prefs) pred.setPrefs(o.prefs);
  pred.setRoster([{ id: 1, side: 0 }, { id: 6, side: 1 }]);
  const row = (id, x, z, flags = 0) => {
    const r = { id, x, z, y: 0, vx: 0, vz: 0, facing: Math.PI / 2, pstate: 0, gas: 1, shotMs: 0, lastSeq: o.seq0 ?? 100, animU: 0, animKey: 0,
      flags, animSeq: 0, burst: 3, energy: 100, actSeq: 0 };
    return encodeRow(r);
  };
  const fl = (o.dribble === 'triple' ? FLAG.triple : o.dribble === 'dead' ? FLAG.dead : 0) | (o.hand === 'L' ? FLAG.ballL : 0);
  const snap = { t: 's', k: 1, ph: 'play', c: 600, po: 0, b: [o.x ?? 0, 1, o.z ?? 0, BS('held'), 1], p: [row(1, o.x ?? 0, o.z ?? 0, fl), row(6, o.dx ?? 30, o.dz ?? 0)] };
  pred.reconcile(snap);
  pred.seq = o.seq0 ?? 100;
  pred.bits = 0;
  return pred;
}
// Step one input frame. inp: {mx, mz, rx, rz, b, e, eu, kd, vt}
export function stepP(pred, inp = {}) {
  const seq = pred.seq + 1;
  const i = { seq, mx: 0, mz: 0, rx: 0, rz: 0, b: 0, ...inp };
  i.bits = i.b;
  pred.step(i);
  return pred;
}
