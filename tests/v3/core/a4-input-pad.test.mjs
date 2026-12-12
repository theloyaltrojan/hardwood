// A-4 (V3_DESIGN §5.8 / CA-16) and the input.js contract: the 250 Hz gamepad poller runs only with a
// pad connected and the page visible; bindings (presets, exclusive rebinding, persistence in
// localStorage['hh.bind.v3'], capture); client actions (T / Back = timeout, Start tap/hold, D-pad
// and F1–F4 bench, Tab box score, Escape skip); RB + face = Tags; typing and browser shortcuts ignored.
import test from 'node:test';
import assert from 'node:assert/strict';
import '../alias.mjs';
import { installDom, makeTarget, fakeClock, makePad, key } from './_fakedom.mjs';

const doc = installDom();
const { Input, STORE_KEY, POLL_MS, DEFAULT_BINDINGS, PRESET_NAMES, codeLabel } = await import('/client/world/input.js');
const { PAD } = await import('/shared/constants.js');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const BASIS = { x: 0, z: 1 };

// Deterministic interval timers: the poller's setInterval is captured and run by hand.
function fakeIntervals() {
  const real = { set: globalThis.setInterval, clear: globalThis.clearInterval };
  const live = new Map();
  let id = 1000;
  globalThis.setInterval = (fn, ms) => { live.set(++id, { fn, ms }); return id; };
  globalThis.clearInterval = (h) => { live.delete(h); };
  return {
    live,
    // advance `ms` of time: every live interval fires floor(ms / period) times
    run(ms) { for (const [h, t] of [...live]) for (let k = 0; k < Math.floor(ms / t.ms) && live.has(h); k++) t.fn(); },
    restore() { globalThis.setInterval = real.set; globalThis.clearInterval = real.clear; },
  };
}

test('A-4: the gamepad poller (250 Hz) runs only while a pad is connected and stops when document.hidden', async () => {
  localStorage.clear();
  const timers = fakeIntervals();
  try {
    const pads = [];
    const T = makeTarget();
    const inp = new Input({}, { target: T, gamepads: () => pads });
    assert.equal(POLL_MS, 4);
    assert.equal(inp.polling, false, 'no pad → no poller');
    assert.equal(timers.live.size, 0);
    pads.push(makePad());
    T.fire('gamepadconnected');
    assert.equal(inp.polling, true, 'pad connected → poller on');
    assert.deepEqual([...timers.live.values()].map((t) => t.ms), [4], 'one 4 ms (250 Hz) interval');
    timers.run(100);
    assert.equal(inp.pollCount, 25, '25 polls per 100 ms');
    doc.setHidden(true);
    assert.equal(inp.polling, false, 'hidden → poller stopped');
    assert.equal(timers.live.size, 0, 'interval cleared');
    timers.run(100);
    assert.equal(inp.pollCount, 25, 'no polls while hidden');
    T.fire('gamepadconnected');
    assert.equal(inp.polling, false, 'a connect event on a hidden page does not start it');
    doc.setHidden(false);
    assert.equal(inp.polling, true, 'visible → poller back');
    timers.run(40);
    assert.equal(inp.pollCount, 35);
    pads.length = 0;
    T.fire('gamepaddisconnected');
    assert.equal(inp.polling, false, 'pad gone → poller off');
    assert.equal(timers.live.size, 0);
    inp.dispose();
    assert.equal(T.count('keydown'), 0, 'dispose removes listeners');
    assert.equal(doc.count('visibilitychange'), 0);
  } finally { timers.restore(); doc.hidden = false; }
  // and with real timers the poller actually fires
  const pads = [makePad()];
  const inp = new Input({}, { target: makeTarget(), gamepads: () => pads });
  await sleep(120);
  assert.ok(inp.pollCount >= 1, `real setInterval polls (${inp.pollCount} in 120 ms)`);
  doc.setHidden(true);
  const c = inp.pollCount;
  await sleep(40);
  assert.equal(inp.pollCount, c, 'none after hide');
  inp.dispose(); doc.hidden = false;
});

test('A-4: read() never restarts the poller on a hidden page; a held key is released when the page hides', () => {
  localStorage.clear();
  const clock = fakeClock(1000);
  const pads = [makePad()];
  const T = makeTarget();
  doc.hidden = true;
  const inp = new Input({}, { target: T, gamepads: () => pads });
  assert.equal(inp.polling, false, 'constructed hidden → no poller');
  for (let i = 0; i < 40; i++) { clock.t += 16.67; inp.read(BASIS); }
  assert.equal(inp.polling, false, 'the 30-frame pad scan respects hidden');
  doc.setHidden(false);
  assert.equal(inp.polling, true);
  clock.t += 5;
  T.fire('keydown', key('ShiftLeft', clock.t - 1));
  clock.t += 16.67;
  assert.ok(inp.read(BASIS).bits & PAD.sprint);
  doc.setHidden(true);
  clock.t += 16.67;
  assert.equal(inp.read(BASIS).bits & PAD.sprint, 0, 'released on hide');
  inp.dispose(); clock.restore(); doc.hidden = false;
});

test('pad: face buttons, triggers (analog > 0.35), RB + A/B/X/Y = Tags 1–4, sticks with radial deadzones', () => {
  localStorage.clear();
  const clock = fakeClock(2000);
  const g = makePad();
  const T = makeTarget();
  const inp = new Input({}, { target: T, gamepads: () => [g] });
  inp.stopPoll(); // poll by hand
  inp.read(BASIS);
  g.press(2); g.buttons[7].value = 0.5; g.buttons[6].value = 0.2;
  g.axes = [0, -1, 0.1, 0.1];
  clock.t += 5; inp.poll();
  clock.t += 16.67;
  let f = inp.read(BASIS);
  assert.equal(inp.device, 'pad');
  assert.ok(f.bits & PAD.shoot, 'X = West = shoot');
  assert.ok(f.bits & PAD.sprint, 'RT 0.5 = sprint');
  assert.equal(f.bits & PAD.lt, 0, 'LT 0.2 below the threshold');
  assert.deepEqual([f.mx, f.mz], [0, 1], 'LS up → forward');
  assert.deepEqual([f.rx, f.rz], [0, 0], 'RS inside its 0.25 deadzone');
  assert.equal(f.rsDigital, false);
  g.press(2, false); g.press(5); g.press(0);
  clock.t += 5; inp.poll();
  clock.t += 16.67;
  f = inp.read(BASIS);
  assert.ok(f.bits & PAD.rb);
  assert.ok(f.bits & PAD.icon1, 'RB + A = Tag 1');
  assert.equal(f.bits & PAD.pass, 0, 'not a pass while RB is held');
  assert.ok(inp.modHeld);
  g.press(5, false);
  clock.t += 5; inp.poll(); clock.t += 16.67;
  f = inp.read(BASIS);
  assert.ok(f.bits & PAD.pass, 'A alone = South = pass');
  inp.dispose(); clock.restore();
});

test('actions: T and pad Back = timeout; Start tap = panel, hold ≥ 250 ms = box score; D-pad / F1–F4 = bench; Tab; Escape; gameplay press = skip(false)', () => {
  localStorage.clear();
  const clock = fakeClock(3000);
  const log = [];
  const A = {
    timeout: () => log.push('timeout'), panel: () => log.push('panel'), boxScore: (on) => log.push(`box:${on}`),
    bench: (d) => log.push(`bench:${d}`), skip: (esc) => log.push(`skip:${esc}`), camera: () => log.push('camera'), gfx: () => log.push('gfx'),
  };
  const g = makePad();
  const T = makeTarget();
  const inp = new Input(A, { target: T, gamepads: () => [g] });
  inp.stopPoll();
  const tap = (code) => { T.fire('keydown', key(code, clock.t)); T.fire('keyup', key(code, clock.t)); };
  tap('KeyT'); tap('KeyC'); tap('KeyG'); tap('F2'); tap('Escape');
  T.fire('keydown', key('Tab', clock.t)); T.fire('keyup', key('Tab', clock.t));
  tap('Space');
  assert.deepEqual(log.splice(0), ['timeout', 'camera', 'gfx', 'bench:right', 'skip:true', 'box:true', 'box:false', 'skip:false']);
  inp.read(BASIS);
  clock.t += 16.67;
  assert.equal(inp.read(BASIS).bits, PAD.shoot, 'only the gameplay key reaches the wire');
  const btn = (i, on) => { if (on) g.press(i); else g.press(i, false); inp.poll(); };
  btn(8, true); btn(8, false);                       // Back
  btn(9, true); clock.t += 100; btn(9, false);      // Start tap
  btn(9, true); clock.t += 300; inp.poll(); btn(9, false); // Start hold
  btn(12, true); btn(12, false); btn(14, true); btn(14, false);
  assert.deepEqual(log, ['timeout', 'panel', 'box:true', 'box:false', 'bench:up', 'bench:left']);
  // client actions never reach the wire
  clock.t += 16.67; inp.read(BASIS);
  clock.t += 16.67;
  assert.equal(inp.read(BASIS).bits, 0);
  inp.dispose(); clock.restore();
});

test('keyboard guards: typing in a field, Ctrl/Meta/Alt shortcuts and key repeat are ignored; UI keys H/M/P/N are never bound', () => {
  localStorage.clear();
  const clock = fakeClock(4000);
  const T = makeTarget();
  const inp = new Input({}, { target: T, gamepads: () => [] });
  inp.read(BASIS);
  doc.activeElement = { tagName: 'INPUT' };
  clock.t += 16.67;
  T.fire('keydown', key('Space', clock.t - 1));
  assert.equal(inp.read(BASIS).bits, 0, 'typing');
  doc.activeElement = null;
  T.fire('keydown', key('KeyR', clock.t, { metaKey: true }));
  clock.t += 16.67;
  assert.equal(inp.read(BASIS).bits, 0, 'Cmd+R');
  const ev = key('Space', clock.t);
  T.fire('keydown', ev);
  assert.ok(ev.prevented, 'Space default prevented (no page scroll)');
  clock.t += 16.67;
  assert.ok(inp.read(BASIS).bits & PAD.shoot);
  for (const c of ['KeyH', 'KeyM', 'KeyP', 'KeyN']) assert.ok(!Object.values(DEFAULT_BINDINGS).flat().includes(c), `${c} unbound`);
  inp.bindings.set({ shoot: ['KeyH'] });
  assert.deepEqual(inp.bindings.codesOf('shoot'), [], 'UI key rejected');
  inp.dispose(); clock.restore();
});

test('bindings: presets, exclusive set, diff persisted in localStorage["hh.bind.v3"], reload, reset; capture() binds the next key', async () => {
  localStorage.clear();
  const clock = fakeClock(5000);
  const T = makeTarget();
  let inp = new Input({}, { target: T, gamepads: () => [] });
  const B = inp.bindings;
  assert.deepEqual(PRESET_NAMES, ['default', 'numpad']);
  assert.deepEqual(B.codesOf('timeout'), ['KeyT', 'Pad:8'], 'CA-16: T and Back');
  assert.equal(codeLabel('Pad:8'), 'Pad View');
  let changed = 0;
  B.onChange(() => changed++);
  B.set({ shoot: ['KeyJ'], pass: ['Space'] });
  assert.deepEqual(B.codesOf('shoot'), ['KeyJ']);
  assert.deepEqual(B.codesOf('pass'), ['Space']);
  assert.ok(!B.codesOf('shoot').includes('Space'), 'a code moves');
  assert.equal(changed, 1);
  const saved = JSON.parse(localStorage.getItem(STORE_KEY));
  assert.equal(saved.v, 3);
  assert.deepEqual(saved.map, { shoot: ['KeyJ'], pass: ['Space'] });
  inp.dispose();
  inp = new Input({}, { target: T, gamepads: () => [] });
  assert.deepEqual(inp.bindings.codesOf('shoot'), ['KeyJ'], 'reloaded');
  inp.read(BASIS);
  clock.t += 16.67;
  T.fire('keydown', key('KeyJ', clock.t - 2));
  assert.ok(inp.read(BASIS).bits & PAD.shoot, 'rebound key drives the bit');
  T.fire('keyup', key('KeyJ', clock.t));
  inp.bindings.preset('numpad');
  assert.deepEqual(inp.bindings.codesOf('shoot'), ['Numpad5', 'Pad:2']);
  assert.equal(JSON.parse(localStorage.getItem(STORE_KEY)).preset, 'numpad');
  inp.bindings.reset();
  assert.deepEqual(inp.bindings.get(), JSON.parse(JSON.stringify(DEFAULT_BINDINGS)));
  const p = inp.capture('lob');
  T.fire('keydown', key('KeyK', clock.t));
  assert.equal(await p, 'KeyK');
  assert.deepEqual(inp.bindings.codesOf('lob'), ['KeyK']);
  const q = inp.capture('lob', { add: true });
  T.fire('keydown', key('Escape', clock.t));
  assert.equal(await q, null, 'Escape cancels');
  assert.deepEqual(inp.bindings.codesOf('lob'), ['KeyK']);
  inp.dispose(); clock.restore();
});
