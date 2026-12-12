// GP T16 (node half) and the GP §3 input pipeline: a 30 fps main loop (main.js fixed-step
// accumulator, rAF jitter) driving client/world/input.js. The hold time the server reconstructs from
// the wire (input seq + e/eu sub-frame ms, shared msBetween) must equal the real key hold within
// ±3 ms over 20 trials. The browser half (real keydown/keyup at a throttled 30 fps) runs in
// t16-browser.mjs against a live page.
import test from 'node:test';
import assert from 'node:assert/strict';
import '../alias.mjs';
import { installDom, makeTarget, fakeClock, key } from './_fakedom.mjs';
import { makeRng } from '../_rng.mjs';

installDom();
const { Input, FRAME_MS } = await import('/client/world/input.js');
const { msBetween, edgeMs, upEdgeMs } = await import('/shared/movement.js');
const { PAD } = await import('/shared/constants.js');

const BASIS = { x: 0, z: 1 };

// Run the main loop from t0 for `dur` ms at `fps` with ±jitter ms; `events` = [{t, code, down}]
// dispatched on the first rAF at or after their (hardware) time, with timeStamp = t.
function runLoop(clock, inp, events, { t0, dur, fps = 30, jitter = 2, rng }) {
  const frames = [];
  let last = t0, acc = 0, k = 0, seq = 0;
  const q = events.slice().sort((a, b) => a.t - b.t);
  const target = inp._target;
  for (let R = t0; R < t0 + dur; ) {
    clock.t = R;
    while (q.length && q[0].t <= R) { const ev = q.shift(); target.fire(ev.down ? 'keydown' : 'keyup', key(ev.code, ev.t)); }
    const dt = Math.min(0.05, Math.max(0, (R - last) / 1000));
    last = R; acc += dt;
    let steps = 0;
    while (acc >= FRAME_MS / 1000 && steps < 8) { const f = inp.read(BASIS); f.seq = ++seq; f.now = R; frames.push(f); acc -= FRAME_MS / 1000; steps++; }
    k++;
    R = t0 + k * (1000 / fps) + (rng ? rng.range(-jitter, jitter) : 0);
  }
  return frames;
}

// Server-side reconstruction of a West hold from the input stream (what Clean Release grades).
function holdFromWire(frames, bit) {
  let down = null;
  for (let i = 0; i < frames.length; i++) {
    const f = frames[i];
    const prev = i ? frames[i - 1].bits : 0;
    if (!down && (f.bits & bit) && !(prev & bit)) down = { seq: f.seq, ms: Math.max(0, edgeMs(f, bit)) };
    else if (down && !(f.bits & bit) && (prev & bit)) {
      const lu = upEdgeMs(f, bit);
      if (lu >= 0) return msBetween(down.seq, down.ms, f.seq - 1, lu); // latched tap: up edge was in the previous frame
      return msBetween(down.seq, down.ms, f.seq, Math.max(0, edgeMs(f, bit)));
    }
  }
  return null;
}

test('T16 (node): 30 fps main loop, Space held 560 ms → wire hold = real hold ± 3 ms over 20 trials (frame counting alone is off by up to 33 ms)', () => {
  const rng = makeRng(16);
  const errs = [], naive = [];
  for (let trial = 0; trial < 20; trial++) {
    const clock = fakeClock(5000 + trial * 977.31);
    const inp = new Input({}, { target: makeTarget(), gamepads: () => [] });
    const t0 = clock.t;
    const down = t0 + 300 + rng.range(0, 33.3);
    const hold = 560 + rng.range(-0.4, 0.4);
    const frames = runLoop(clock, inp, [{ t: down, code: 'Space', down: true }, { t: down + hold, code: 'Space', down: false }], { t0, dur: 1400, rng });
    const got = holdFromWire(frames, PAD.shoot);
    assert.ok(got !== null, `trial ${trial}: hold seen on the wire`);
    errs.push(got - hold);
    const d = frames.findIndex((f) => f.bits & PAD.shoot), u = frames.findIndex((f, i) => i > d && !(f.bits & PAD.shoot));
    naive.push((u - d) * FRAME_MS - hold);
    inp.dispose(); clock.restore();
  }
  const worst = Math.max(...errs.map(Math.abs));
  assert.ok(worst <= 3, `worst error ${worst.toFixed(2)} ms (errors ${errs.map((e) => e.toFixed(1)).join(', ')})`);
  // the frame-count-only hold is quantized to 16.7 ms steps
  assert.ok(Math.max(...naive.map(Math.abs)) > 3, 'frame counting alone would be coarse');
});

test('T16 (node) at other frame rates (24 / 45 / 60 / 144 fps, ±2 ms jitter): wire hold = real hold ± 3 ms; no frame ends > 2 ms in the future', () => {
  for (const fps of [24, 45, 60, 144]) {
    const rng = makeRng(fps);
    for (let trial = 0; trial < 10; trial++) {
      const clock = fakeClock(9000 + trial * 613.7);
      const inp = new Input({}, { target: makeTarget(), gamepads: () => [] });
      const t0 = clock.t, down = t0 + 250 + rng.range(0, 40), hold = rng.range(120, 900);
      const frames = runLoop(clock, inp, [{ t: down, code: 'Space', down: true }, { t: down + hold, code: 'Space', down: false }], { t0, dur: hold + 700, fps, rng });
      const got = holdFromWire(frames, PAD.shoot);
      assert.ok(got !== null && Math.abs(got - hold) <= 3, `${fps} fps trial ${trial}: wire ${got?.toFixed(2)} vs real ${hold.toFixed(2)} ms`);
      const ahead = Math.max(...frames.map((f) => f.vt - f.now));
      assert.ok(ahead <= 2, `${fps} fps: a frame ended ${ahead.toFixed(2)} ms in the future`);
      inp.dispose(); clock.restore();
    }
  }
});

test('latching: a tap inside one frame is reported down (e = down ms) then up next frame (eu = up ms); release + re-press in a frame is up then down', () => {
  const clock = fakeClock(10000);
  const T = makeTarget();
  const inp = new Input({}, { target: T, gamepads: () => [] });
  inp.read(BASIS); // vt = 10000: next frame covers [10000, 10016.67)
  clock.t = 10016.7;
  T.fire('keydown', key('Space', 10003.4)); T.fire('keyup', key('Space', 10011.9));
  const a = inp.read(BASIS);
  assert.ok(a.bits & PAD.shoot, 'down in the tap frame');
  assert.deepEqual(a.e, [[PAD.shoot, 3]]);
  clock.t = 10033.4;
  const b = inp.read(BASIS);
  assert.equal(b.bits & PAD.shoot, 0, 'up the next frame');
  assert.deepEqual(b.eu, [[PAD.shoot, 11]]);
  assert.equal(b.e, undefined);
  // hold (down → release, re-press inside one frame)
  clock.t = 10050.1; // events are delivered after they happen (timeStamp ≤ now)
  T.fire('keydown', key('KeyR', 10040));
  const c = inp.read(BASIS);
  assert.ok(c.bits & PAD.lob);
  clock.t = 10066.8;
  T.fire('keyup', key('KeyR', 10052)); T.fire('keydown', key('KeyR', 10060));
  const d = inp.read(BASIS);
  assert.equal(d.bits & PAD.lob, 0, 'reported up (the release)');
  assert.deepEqual(d.e, [[PAD.lob, 2]]);
  clock.t = 10083.4; const e = inp.read(BASIS);
  assert.ok(e.bits & PAD.lob, 're-press reported down the next frame');
  assert.deepEqual(e.e, [[PAD.lob, 0]]);
  // a non-timing button tap is latched for one frame with no e
  clock.t = 10100;
  T.fire('keydown', key('KeyX', 10085)); T.fire('keyup', key('KeyX', 10090));
  const f = inp.read(BASIS);
  assert.ok(f.bits & PAD.spin); assert.equal(f.e, undefined);
  clock.t = 10116.7; const g = inp.read(BASIS);
  assert.equal(g.bits & PAD.spin, 0);
  inp.dispose(); clock.restore();
});

test('virtual clock: bursty catch-up frames keep exact 16.667 ms frames; a stall > 100 ms re-syncs', () => {
  const clock = fakeClock(2000);
  const T = makeTarget();
  const inp = new Input({}, { target: T, gamepads: () => [] });
  const v0 = inp.read(BASIS).vt;
  clock.t = 2050; // three frames due at once
  const vts = [inp.read(BASIS).vt, inp.read(BASIS).vt, inp.read(BASIS).vt];
  assert.deepEqual(vts.map((v) => +(v - v0).toFixed(3)), [16.667, 33.333, 50]);
  clock.t = 2600;
  assert.equal(inp.read(BASIS).vt, 2600, 're-synced after a stall');
  inp.dispose(); clock.restore();
});

test('event ring: 64 events between two reads are all applied in order (overflow folds the oldest into the raw state)', () => {
  const clock = fakeClock(3000);
  const T = makeTarget();
  const inp = new Input({}, { target: T, gamepads: () => [] });
  inp.read(BASIS);
  clock.t = 3017;
  for (let i = 0; i < 40; i++) { T.fire('keydown', key('KeyF', 3001 + i * 0.2)); T.fire('keyup', key('KeyF', 3001.1 + i * 0.2)); }
  T.fire('keydown', key('ShiftLeft', 3012));
  const a = inp.read(BASIS);
  assert.ok(a.bits & PAD.sprint, 'the last event (after overflow) applied');
  assert.ok(a.bits & PAD.pass, 'the burst of taps is latched down');
  inp.dispose(); clock.restore();
});

test('sticks: WASD 8-way → camera basis → world (LS 0.01 steps); arrows → Handle Stick (0.05 steps); stick taps latched one frame', () => {
  const clock = fakeClock(4000);
  const T = makeTarget();
  const inp = new Input({}, { target: T, gamepads: () => [] });
  inp.read(BASIS);
  clock.t = 4016.7;
  T.fire('keydown', key('KeyW', 4001)); T.fire('keydown', key('KeyD', 4002));
  let f = inp.read({ x: 0, z: 1 });
  // basis forward +z: up → +z, right → (−fz, fx) = −x (three.js camera right)
  assert.deepEqual([f.mx, f.mz], [-0.7, 0.7]); // 0.71² · 2 > 1: kept inside the unit circle
  assert.ok(inp.stickHeld);
  clock.t = 4033.4;
  f = inp.read({ x: 1, z: 0 }); // camera looking +x: up → +x, right → +z
  assert.deepEqual([f.mx, f.mz], [0.7, 0.7]);
  clock.t = 4050.1;
  T.fire('keyup', key('KeyW', 4040)); T.fire('keyup', key('KeyD', 4040));
  T.fire('keydown', key('ArrowLeft', 4045)); T.fire('keyup', key('ArrowLeft', 4047));
  f = inp.read({ x: 0, z: 1 });
  assert.deepEqual([f.mx, f.mz], [0, 0]);
  assert.deepEqual([f.rx, f.rz], [1, 0], 'Handle Stick tap latched for the frame (left → +x for forward +z)');
  clock.t = 4066.8;
  f = inp.read({ x: 0, z: 1 });
  assert.deepEqual([f.rx, f.rz], [0, 0]);
  inp.dispose(); clock.restore();
});
