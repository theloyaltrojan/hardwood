// AI §15.2 drive-response (Floor Shift, AI §6.4): the handler drives baseline from WING.s. Within
// 0.35 s of the drive the shift is on: the CORNER.s man has moved ≤ 0.5 m (drift lock), the weak wing
// is sent to CORNER.w (WING.w when that corner is taken), the big to a DUNK spot; during the 1.6 s
// hold the weak wing reaches that spot ± 1 m and the big DUNK ± 1.5 m (bodies in the paint). Roles are read from the settled spots. Scripted scenes: the handler is a scripted dummy driving at the rim, his four
// teammates and the defense are the live AI.
import test from 'node:test';
import assert from 'node:assert/strict';
import { scene } from './_scene.mjs';
import { dist } from './_ai.mjs';
import { SPOTS, spotIndex, spotPoint } from '../../server/ai/grid.js';
import { attackX } from '../../shared/constants.js';

const SEEDS = 16, S = 1; // strong side = +lat

function place(off, def, dOf) {
  const [h, top, cs, ww, big] = off;
  return [
    [h, 5.0, 5.9 * S], [top, 8.0, 0.3], [cs, 0.0, 7.0 * S], [ww, 4.9, -5.9 * S], [big, 4.3, -2.5 * S],
    [dOf(h), 4.1, 5.0 * S], [dOf(top), 6.6, 0.3], [dOf(cs), 0.6, 5.6 * S], [dOf(ww), 3.4, -2.6 * S], [dOf(big), 3.2, -1.6 * S],
  ];
}
// the handler holds the ball for SETTLE ticks (the floor finds its spots), then drives baseline: full
// stick toward the baseline short of the rim, then at it, sprinting
const SETTLE = 20;
function scriptFor(off) {
  const h = off[0];
  let t = 0;
  return new Map([[h, (g, p) => {
    if (t++ < SETTLE) return {};
    const rx = attackX(p.side), along = (rx - p.x) * Math.sign(rx);
    const tx = along > 1.6 ? rx - Math.sign(rx) * 0.6 : rx, tz = along > 1.6 ? 4.2 * S : 1.2 * S;
    const dx = tx - p.x, dz = tz - p.z, l = Math.hypot(dx, dz) || 1;
    return { mx: dx / l, mz: dz / l, b: 1 };
  }]]);
}
// role of an attacker from his settled spot (the same reading the Floor Shift makes)
function roleOf(sp) {
  if (!sp) return null;
  if (sp.ring === 'I' || sp.name === 'ELBOW' || sp.name === 'HIGH' || sp.name === 'SC') return 'big';
  if (sp.name === 'CORNER' || sp.name === 'CLIFT') return sp.sign === S ? 'cornerS' : 'cornerW';
  if (sp.name === 'TOP' || sp.name === 'SLOT') return 'top';
  return sp.sign === S ? 'wingS' : 'wingW';
}

for (let tier = 0; tier < 6; tier++) {
  test(`drive-response tier ${tier}: drift lock, weak-wing drift, dunker slide`, () => {
    let n = 0;
    const roles = [];
    const bad = [];
    const lat = { lock: [], wwT: [], bigT: [] };
    for (let s = 0; s < SEEDS; s++) {
      const sc = scene(4200 + s, tier, place, { frozen: () => [], script: scriptFor });
      if (!sc) continue;
      const { g, off, side } = sc;
      const h = off[0];
      const P = g.tai[side];
      for (let i = 0; i < SETTLE; i++) g.tick();
      if (!(g.ball.state === 'held' && g.ball.owner === h.id)) continue;
      // roles at the drive's start, from the spots the floor holds then (cutters have no role)
      const rolesAt = () => {
        const role = new Map();
        for (const p of off.slice(1)) if (!p.ai.cut) { const r = roleOf(SPOTS[P.spots.get(p.id)]); if (r) role.set(r, p); }
        const cs = role.get('cornerS'), ww = role.get('wingW'), big = role.get('big');
        const cs0 = cs ? { x: cs.x, z: cs.z } : null;
        const wName = role.has('cornerW') ? spotIndex('WING', -S) : spotIndex('CORNER', -S);
        const wOk = role.has('cornerW') ? [spotIndex('WING', -S), spotIndex('WINGHI', -S)] : [wName];
        const dunks = [spotIndex('DUNK', 1), spotIndex('DUNK', -1)];
        const wPt = spotPoint(side, wName);
        roles.push([...role.keys()].sort().join('/'));
        return { role, cs, cs0, ww, big, wName, wOk, dunks, wPt };
      };
      let R = null;
      let t0 = null, at35 = null, at160 = null;
      for (let i = 0; i < 150; i++) {
        g.tick();
        if (!(g.ball.state === 'held' && g.ball.owner === h.id)) break;
        const rx = attackX(side), d = Math.hypot(rx - h.x, h.z), v = (h.vx * (rx - h.x) - h.vz * h.z) / (d || 1);
        if (t0 == null && d < 7.6 && v > 2.0) { t0 = g.tickN; R = rolesAt(); }
        if (t0 == null) continue;
        const { cs, cs0, ww, big, wName, wOk, dunks } = R;
        if (g.tickN === t0 + 21) at35 = { lock: cs ? dist(cs, cs0) : 0, ww: ww ? P.spots.get(ww.id) : null, big: big ? P.spots.get(big.id) : null, shift: !!(P.shift && P.shift.done) };
        // arrival: closest approach to the shift's spot over the hold (0.35 s … 2.0 s after the drive)
        if (g.tickN > t0 + 21 && g.tickN <= t0 + 120) {
          at160 = at160 || { ww: ww ? 99 : 0, big: big ? 99 : 0 };
          const wi = ww ? P.spots.get(ww.id) : null, bi = big ? P.spots.get(big.id) : null;
          if (ww && wOk.includes(wi)) at160.ww = Math.min(at160.ww, dist(ww, spotPoint(side, wi)));
          if (big && dunks.includes(bi)) at160.big = Math.min(at160.big, dist(big, spotPoint(side, bi)));
        }
      }
      if (!at35) continue;
      const { role, ww, big, wOk, dunks } = R;
      n++;
      const why = [];
      if (!at35.shift) why.push('no shift by 0.35 s');
      if (at35.lock > 0.5) why.push(`corner moved ${at35.lock.toFixed(2)}`);
      if (ww && !wOk.includes(at35.ww)) why.push(`weak wing → ${SPOTS[at35.ww] ? SPOTS[at35.ww].name + SPOTS[at35.ww].sign : at35.ww}`);
      if (big && !dunks.includes(at35.big)) why.push(`big → ${SPOTS[at35.big] ? SPOTS[at35.big].name : at35.big}`);
      if (at160 && at160.ww > 1.0) why.push(`weak wing never within 1 m of his drift spot (${at160.ww.toFixed(2)})`);
      // the dunker spot sits under the drive: the driver and the help defenders body him, so 1.5 m
      if (at160 && at160.big > 1.5) why.push(`big never within 1.5 m of DUNK (${at160.big.toFixed(2)})`);
      lat.lock.push(at35.lock);
      if (at160) { lat.wwT.push(at160.ww); lat.bigT.push(at160.big); }
      if (why.length) bad.push({ seed: 4200 + s, why, roles: [...role].map(([r, p]) => r + ":" + p.slot) });
    }
    const m = (a) => (a.reduce((x, y) => x + y, 0) / (a.length || 1)).toFixed(2);
    const full = roles.filter((r) => r.includes('big') && r.includes('wingW') && r.includes('cornerS')).length;
    console.log(`  tier ${tier}: ${n} drives (${full} with corner/weak wing/big all present), corner moved ${m(lat.lock)} m, closest weak wing to drift spot ${m(lat.wwT)} m, big to DUNK ${m(lat.bigT)} m, failing ${bad.length}`);
    assert.ok(n >= SEEDS - 2, `only ${n} drives`);
    assert.ok(full >= SEEDS / 3, `only ${full} scenes with all three roles`);
    assert.equal(bad.length, 0, JSON.stringify(bad.slice(0, 4)));
  });
}
