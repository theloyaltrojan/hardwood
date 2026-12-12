// Minimal browser stand-ins for client/world/input.js under node: an event target, a document with
// visibility, localStorage, a controllable performance.now() and a scriptable gamepad.
export function makeTarget() {
  const ls = {};
  return {
    addEventListener(type, f) { (ls[type] || (ls[type] = [])).push(f); },
    removeEventListener(type, f) { if (ls[type]) ls[type] = ls[type].filter((g) => g !== f); },
    fire(type, ev = {}) { for (const f of ls[type] || []) f(ev); },
    count(type) { return (ls[type] || []).length; },
  };
}

export function installDom() {
  const doc = makeTarget();
  doc.hidden = false;
  doc.activeElement = null;
  doc.setHidden = (h) => { doc.hidden = h; doc.fire('visibilitychange'); };
  globalThis.document = doc;
  const store = new Map();
  globalThis.localStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
    clear: () => store.clear(),
  };
  return doc;
}

// performance.now() under test control: clock.t (ms).
export function fakeClock(t0 = 1000) {
  const realNow = performance.now.bind(performance);
  const clock = { t: t0, restore() { performance.now = realNow; } };
  performance.now = () => clock.t;
  return clock;
}

// A standard-mapping pad: 17 buttons, 4 axes.
export function makePad() {
  return {
    connected: true, mapping: 'standard', index: 0,
    buttons: Array.from({ length: 17 }, () => ({ pressed: false, value: 0 })),
    axes: [0, 0, 0, 0],
    press(i, on = true) { this.buttons[i].pressed = on; this.buttons[i].value = on ? 1 : 0; },
  };
}

export const key = (code, t, extra = {}) => ({ code, timeStamp: t, repeat: false, preventDefault() { this.prevented = true; }, ...extra });
