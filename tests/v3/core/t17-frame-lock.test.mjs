// GP T17 / ANIM T6 (node half): the main loop's input scheduling (input.framesDue + key catch,
// client/main.js frame()). A key delivered before a rAF must be read by an input frame of that rAF
// (an own move shows on the next rendered frame), at 24–144 fps with late, jittery rAF callbacks,
// while the wire hold (seq + e/eu ms) stays within ±3 ms of the real hold, no input frame ends
// > 2 ms in the future and the server still gets 60 input frames a second. The free-running path
// (fixed accumulator, keyCatch off) is covered by t16.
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

// main.js frame(): rAF k at vsync V_k = t0 + k·(1000/fps); the callback runs `late` ms after it
// (0..lateMax; a browser that pipelines behind vsync runs 20–35 ms late). Events are delivered
// before the callback with timeStamp = their time.
function runMain(clock, inp, events, { t0, dur, fps, lateMax = 3, rng }) {
  inp.keyCatch = true;
  const frames = [];
  const raf = [];
  let seq = 0, k = 0;
  const q = events.slice().sort((a, b) => a.t - b.t);
  const target = inp._target;
  for (let V = t0; V < t0 + dur; V = t0 + ++k * (1000 / fps)) {
    const n = V + (rng ? rng.range(0, lateMax) : 0);
    clock.t = n;
    while (q.length && q[0].t <= n) { const ev = q.shift(); target.fire(ev.down ? 'keydown' : 'keyup', key(ev.code, ev.t)); }
    const due = inp.framesDue(n);
    const first = frames.length;
    for (let i = 0; i < due; i++) { const f = inp.read(BASIS); f.seq = ++seq; f.now = n; f.raf = k; frames.push(f); }
    raf.push({ k, V, n, first, count: due });
  }
  return { frames, raf };
}

function holdFromWire(frames, bit) {
  let down = null;
  for (let i = 0; i < frames.length; i++) {
    const f = frames[i];
    const prev = i ? frames[i - 1].bits : 0;
    if (!down && (f.bits & bit) && !(prev & bit)) down = { seq: f.seq, ms: Math.max(0, edgeMs(f, bit)) };
    else if (down && !(f.bits & bit) && (prev & bit)) {
      const lu = upEdgeMs(f, bit);
      if (lu >= 0) return msBetween(down.seq, down.ms, f.seq - 1, lu);
      return msBetween(down.seq, down.ms, f.seq, Math.max(0, edgeMs(f, bit)));
    }
  }
  return null;
}

// rAF index of the first input frame that reports `bit` down (or a stick value for 'rs')
const firstRaf = (frames, pred) => { const f = frames.find(pred); return f ? f.raf : null; };
const rafOfTime = (raf, t) => raf.find((r) => r.n >= t).k; // first rAF whose callback runs at/after t (the key is delivered by then)

test('T17 (node): a press delivered before a rAF is read on that rAF (shoot, spin, Handle Stick) at 24–144 fps, on time and with late callbacks', () => {
  for (const [fps, lateMax] of [[24, 3], [30, 3], [45, 3], [60, 3], [60, 35], [120, 3], [144, 3]]) {
    const rng = makeRng(170 + fps + lateMax);
    let worst = 0;
    for (let trial = 0; trial < 30; trial++) {
      const clock = fakeClock(20000 + trial * 733.1);
      const inp = new Input({}, { target: makeTarget(), gamepads: () => [] });
      const t0 = clock.t;
      const tShoot = t0 + 400 + rng.range(0, 60), tSpin = tShoot + 700 + rng.range(0, 60), tArrow = tSpin + 500 + rng.range(0, 60);
      const ev = [
        { t: tShoot, code: 'Space', down: true }, { t: tShoot + 300, code: 'Space', down: false },
        { t: tSpin, code: 'KeyX', down: true }, { t: tSpin + 40, code: 'KeyX', down: false },
        { t: tArrow, code: 'ArrowLeft', down: true }, { t: tArrow + 30, code: 'ArrowLeft', down: false },
      ];
      const { frames, raf } = runMain(clock, inp, ev, { t0, dur: 2200, fps, lateMax, rng });
      for (const [t, pred] of [[tShoot, (f) => f.bits & PAD.shoot], [tSpin, (f) => f.bits & PAD.spin], [tArrow, (f) => f.rx || f.rz]]) {
        const want = rafOfTime(raf, t), got = firstRaf(frames, pred);
        assert.ok(got !== null, `${fps} fps trial ${trial}: input seen`);
        worst = Math.max(worst, got - want);
      }
      inp.dispose(); clock.restore();
    }
    assert.equal(worst, 0, `${fps} fps (late ≤ ${lateMax} ms): a press waited ${worst} extra rAF(s)`);
  }
});

test('T17 (node): key catch keeps the wire hold within ±3 ms and never ends a frame > 2 ms ahead; 60 input frames per second', () => {
  for (const [fps, lateMax] of [[24, 3], [30, 3], [45, 3], [60, 3], [60, 35], [120, 3], [144, 3]]) {
    const rng = makeRng(1700 + fps + lateMax);
    for (let trial = 0; trial < 12; trial++) {
      const clock = fakeClock(40000 + trial * 517.9);
      const inp = new Input({}, { target: makeTarget(), gamepads: () => [] });
      const t0 = clock.t, down = t0 + 300 + rng.range(0, 40), hold = rng.range(120, 900);
      // a stick move and a spin tap around the hold (non-timing input may re-anchor only outside it)
      const ev = [{ t: t0 + 120, code: 'KeyW', down: true }, { t: down + hold * 0.5, code: 'KeyX', down: true }, { t: down + hold * 0.5 + 30, code: 'KeyX', down: false },
        { t: down, code: 'Space', down: true }, { t: down + hold, code: 'Space', down: false }, { t: down + hold + 200, code: 'KeyW', down: false }];
      const dur = hold + 900;
      const { frames } = runMain(clock, inp, ev, { t0, dur, fps, lateMax, rng });
      const got = holdFromWire(frames, PAD.shoot);
      assert.ok(got !== null && Math.abs(got - hold) <= 3, `${fps} fps trial ${trial}: wire ${got?.toFixed(2)} vs real ${hold.toFixed(2)} ms`);
      const ahead = Math.max(...frames.map((f) => f.vt - f.now));
      assert.ok(ahead <= 2, `${fps} fps: a frame ended ${ahead.toFixed(2)} ms in the future`);
      // frame rate: the server's input queue sees 60 frames a second (a key catch moves at most one
      // frame of time per key event: ±(2 + events) over the run)
      assert.ok(Math.abs(frames.length - dur * 60 / 1000) <= 2 + ev.length, `${fps} fps: ${frames.length} input frames in ${dur.toFixed(0)} ms`);
      inp.dispose(); clock.restore();
    }
  }
});

test('key catch leaves timing frames alone: while shoot is held the clock advances exactly 16.667 ms per frame', () => {
  const clock = fakeClock(60000);
  const inp = new Input({}, { target: makeTarget(), gamepads: () => [] });
  const rng = makeRng(17);
  const t0 = clock.t;
  const { frames } = runMain(clock, inp, [{ t: t0 + 200, code: 'Space', down: true }, { t: t0 + 800, code: 'Space', down: false }], { t0, dur: 1100, fps: 60, lateMax: 5, rng });
  const held = frames.filter((f) => f.bits & PAD.shoot);
  assert.ok(held.length > 30);
  const i0 = frames.indexOf(held[0]), i1 = frames.indexOf(held[held.length - 1]);
  for (let i = i0 + 1; i <= i1 + 1; i++) assert.ok(Math.abs(frames[i].vt - frames[i - 1].vt - FRAME_MS) < 1e-6, `frame ${i}: step ${(frames[i].vt - frames[i - 1].vt).toFixed(3)} ms`);
  inp.dispose(); clock.restore();
});

test('stall: framesDue sends 6 frames after a > 100 ms gap and the clock re-syncs on the first', () => {
  const clock = fakeClock(80000);
  const inp = new Input({}, { target: makeTarget(), gamepads: () => [] });
  inp.keyCatch = true;
  assert.equal(inp.framesDue(80000), 1); inp.read(BASIS);
  clock.t = 80400;
  assert.equal(inp.framesDue(80400), 6);
  const vts = [];
  for (let i = 0; i < 6; i++) vts.push(inp.read(BASIS).vt);
  assert.equal(vts[0], 80400, 're-synced on the first frame');
  assert.ok(Math.max(...vts) <= 80402, 'no frame ends > 2 ms ahead');
  assert.equal(inp.framesDue(80400), 0);
  inp.dispose(); clock.restore();
});
