// Wave 2 carry-over acceptance (package G): in a real headless bot game the CourtSight END view
// keeps the ball in frame on ≥ 99.5% of live samples, and on ≥ 99.5% of inbound samples (after makes,
// sideline and baseline inbounds). The server game (B/C/D) runs at 60 Hz; every tick the director gets
// the same ctx main.js builds (ball, bodies, po, ph, bstate, ball velocity) and the game's events, and
// the ball is projected through a 16:9 camera. Breaks (FT Line Cam, holds, scenes) are not live.
import test from 'node:test';
import assert from 'node:assert/strict';
import { THREE, makeCams, DT } from './_cam.mjs';
import { makeRoom } from '../_harness.mjs';

const BSTATE = ['held', 'shot', 'pass', 'loose', 'dead'];

function runTrace(seed, minutes, aspect = 16 / 9) {
  const room = makeRoom({ seed, quarter: 180 });
  const g = room.game;
  const { camera, cams } = makeCams(aspect);
  const ball = new THREE.Vector3(0, 1, 0), vel = { x: 0, z: 0 };
  const bodies = [];
  const sideOf = (id) => { const p = g.players.find((q) => q.id === id); return p ? p.side : null; };
  const out = { samples: 0, off: 0, inbound: 0, inboundOff: 0, offList: [], maxY: 0, maxPitch: 0, settledYawErr: 0 };
  let seen = 0;
  const v = new THREE.Vector3();
  const ticks = Math.round(minutes * 60 * 60);
  for (let i = 0; i < ticks; i++) {
    g.tick();
    for (; seen < room.events.length; seen++) cams.onEvent(room.events[seen], sideOf);
    const b = g.ball;
    ball.set(b.x, Math.max(0.12, b.y), b.z);
    vel.x = b.vx || 0; vel.z = b.vz || 0;
    bodies.length = 0;
    for (const p of g.players) bodies.push({ id: p.id, x: p.x, y: p.y || 0, z: p.z, side: p.side });
    const bstate = typeof b.state === 'number' ? BSTATE[b.state] : b.state;
    cams.update(DT, { ball, bodies, me: null, mySide: 0, ph: g.phase, po: g.poss === 0 || g.poss === 1 ? g.poss : null, bstate, ballVel: vel, joined: true, humans: 1 });
    if (g.phase !== 'play' || cams.state.layer !== 'RIG') continue;
    camera.updateMatrixWorld(true);
    v.copy(ball).project(camera);
    const sx = v.x * 0.5 + 0.5, sy = -v.y * 0.5 + 0.5;
    const inFrame = sx >= 0 && sx <= 1 && sy >= 0 && sy <= 1 && v.z < 1;
    const inb = g.players.some((p) => p.state === 'inbound');
    out.samples++; if (inb) out.inbound++;
    if (!inFrame) {
      out.off++; if (inb) out.inboundOff++;
      const oob = Math.abs(b.x) > 14 || Math.abs(b.z) > 7.5;
      const cat = `${bstate}${oob ? '-oob' : ''}${cams.state.swinging ? '-whip' : ''}${inb ? '-inbound' : ''}`;
      (out.cats || (out.cats = {}))[cat] = (out.cats[cat] || 0) + 1;
      if (process.env.T08_DEBUG && (out.catEx || (out.catEx = {}))[cat] === undefined) out.catEx[cat] = `t ${(i / 60).toFixed(1)} ball (${b.x.toFixed(1)}, ${b.y.toFixed(1)}, ${b.z.toFixed(1)}) v (${(b.vx||0).toFixed(1)}, ${(b.vy||0).toFixed(1)}, ${(b.vz||0).toFixed(1)}) → (${sx.toFixed(2)}, ${sy.toFixed(2)}) cam (${camera.position.x.toFixed(1)}, ${camera.position.y.toFixed(1)}, ${camera.position.z.toFixed(1)}) F (${cams.state.F.x.toFixed(1)}, ${cams.state.F.z.toFixed(1)}) dir ${cams.state.dir}`;
      if (out.offList.length < 10) out.offList.push(`t ${(i / 60).toFixed(1)} s ball (${b.x.toFixed(1)}, ${b.y.toFixed(1)}, ${b.z.toFixed(1)}) ${bstate} → (${sx.toFixed(2)}, ${sy.toFixed(2)}) cam (${camera.position.x.toFixed(1)}, ${camera.position.y.toFixed(1)}, ${camera.position.z.toFixed(1)}) ${cams.state.swinging ? 'whip' : 'settled'}${inb ? ' inbound' : ''}`);
    }
    if (!cams.state.swinging && cams.state.dir !== 0 && !cams.state.blending) {
      if (camera.position.y - Math.max(0, cams.state.F.y - 1) > Math.max(out.maxY, 4.05)) out.highAt = `t ${(i / 60).toFixed(1)} y ${camera.position.y.toFixed(2)} dir ${cams.state.dir} yaw ${cams.state.yawDeg.toFixed(1)} phase ${cams.state.swapPhase} F.y ${cams.state.F.y.toFixed(2)} camH ${cams.state.camH.toFixed(2)} ball (${b.x.toFixed(1)}, ${b.y.toFixed(1)}, ${b.z.toFixed(1)})`;
      out.maxY = Math.max(out.maxY, camera.position.y - Math.max(0, cams.state.F.y - 1));
      if (inb) out.maxInbY = Math.max(out.maxInbY || 0, camera.position.y);
      const f = camera.getWorldDirection(new THREE.Vector3());
      out.maxPitch = Math.max(out.maxPitch, -Math.asin(f.y) * 180 / Math.PI);
      if (cams.state.dir !== 0) out.settledYawErr = Math.max(out.settledYawErr, Math.abs(Math.abs(Math.atan2(f.x, -f.z) * 180 / Math.PI) - 90));
    }
  }
  out.pct = 100 * (out.samples - out.off) / Math.max(1, out.samples);
  out.inboundPct = out.inbound ? 100 * (out.inbound - out.inboundOff) / out.inbound : 100;
  return out;
}

for (const [seed, aspect, label] of [[20261211, 16 / 9, '16:9'], [777, 16 / 9, '16:9'], [4242, 4 / 3, '4:3 Chromebook']]) {
  test(`Ball in frame through a live bot game (seed ${seed}, ${label}): ≥ 99.5% of live and of inbound samples, end view kept`, () => {
    const r = runTrace(seed, 7, aspect);
    console.log(`seed ${seed} ${label}: ball in frame ${(r.samples - r.off)}/${r.samples} (${r.pct.toFixed(2)}%), inbound ${(r.inbound - r.inboundOff)}/${r.inbound} (${r.inboundPct.toFixed(2)}%), settled height over the focus tie ≤ ${r.maxY.toFixed(2)} m, inbound y ≤ ${(r.maxInbY || 0).toFixed(2)} m, pitch ≤ ${r.maxPitch.toFixed(1)}°, yaw err ≤ ${r.settledYawErr.toFixed(2)}°`);
    for (const l of r.offList) console.log('  off: ' + l);
    if (r.catEx) for (const [k, l] of Object.entries(r.catEx)) console.log(`  ex ${k}: ${l}`);
    console.log('  off by kind: ' + JSON.stringify(r.cats || {}) + (r.highAt ? ' · highest settled frame: ' + r.highAt : ''));
    assert.ok(r.samples > 60 * 60 * 3, `enough live samples (${r.samples})`);
    assert.ok(r.inbound > 60 * 10, `inbounds were sampled (${r.inbound})`);
    assert.ok(r.pct >= 99.5, `ball in frame ${r.pct.toFixed(2)}% < 99.5%`);
    assert.ok(r.inboundPct >= 99.5, `inbound ball in frame ${r.inboundPct.toFixed(2)}% < 99.5%`);
    assert.ok(r.maxY <= 4.05, `settled camera rose ${r.maxY.toFixed(2)} m over the focus tie (no crane)`);
    assert.ok((r.maxInbY || 0) <= 4.05, `inbound camera rose to ${r.maxInbY.toFixed(2)} m (no crane)`);
    assert.ok(r.maxPitch <= 20.95, `pitch ${r.maxPitch.toFixed(1)}° (end view, never top-down)`);
    assert.ok(r.settledYawErr <= 0.5, `yawed ${r.settledYawErr.toFixed(2)}° toward the ball`);
  });
}
