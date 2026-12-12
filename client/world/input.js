// Input pipeline (package A, GP §3, CAM §14.3, R10, CA-5, CA-16).
//
// Raw events → one virtual pad → one 60 Hz input frame per read():
//   { mx, mz, rx, rz, bits, e, eu, sprint, shoot, device, rsDigital, kd, vt }
//   kd = 1 while the Handle Stick is digital (keyboard): the wire flag the server's recognizer reads
//
// 1. Event capture. keydown/keyup push {code, down, t: e.timeStamp} into a 64-entry ring buffer
//    (repeats ignored). A 250 Hz gamepad poller (setInterval 4 ms) pushes button transitions with
//    t = performance.now(). The poller runs only while a pad is connected and the page is visible.
// 2. Virtual clock. read() advances vt by 16.667 ms per call (initialised to performance.now(),
//    re-synced when |vt − now| > 100 ms, pulled back if it runs > 2 ms ahead of now). Frame k covers [vt_k − 16.667, vt_k); events with t < vt_k
//    are applied in order, so bursty catch-up frames still get correctly timed transitions.
//    The main loop schedules reads with framesDue() and sets keyCatch: a key delivered after the
//    grid's frame end is read on the next rAF anyway (the last read ends at now), shifting the grid
//    only while no timing button is down or in flight (GP T17 / ANIM T6, see framesDue).
// 3. Edge timestamps. Timing bits (shoot, lob, pass, bounce, lt) report e: [[bit, ms]] — the
//    integer offset 0..16 of the transition inside the frame (down or up; `bits` tells which).
// 4. Latching. A press and release inside one frame reports the bit down in that frame (down-edge
//    ms in e) and up in the next, with the up-edge ms (measured from the previous frame's start) in
//    eu. Every other button and every Handle Stick (arrow) tap is latched for ≥ 1 frame too.
// 5. Sticks. LS: WASD (8-way) + pad axes 0/1, radial deadzone 0.18, rescaled. RS (Handle Stick):
//    arrows (8-way digital) + pad axes 2/3, radial deadzone 0.25. Both go to world space through
//    the camera basis; LS rounded to 0.01, RS quantized to 0.05 (the wire step). The D-pad no
//    longer moves: it is Bench Calls (actions.bench).
// 6. Bindings. One map {inputId: [codes]} for keyboard codes ('KeyF') and pad buttons ('Pad:2'),
//    persisted in localStorage['hh.bind.v3']; presets 'default' and 'numpad'.
// 7. Client actions (no wire bits): T / pad Back = timeout; pad Start tap (< 250 ms) = panel,
//    Start hold = box score; Tab hold = box score; C = camera; G = graphics; Escape = skip;
//    D-pad / F1–F4 = bench(dir); any gameplay press = skip(false) (hold Skip Vote / replays).
//
// Pad: RB held turns the face buttons into Tags (RB + A/B/X/Y = Tag 1..4); keyboard E is RB only.
import * as C from '/shared/constants.js';

const PAD = C.PAD || { sprint: 1, shoot: 2, pass: 4, bounce: 8, lob: 16, lt: 32, lb: 64, rb: 128, icon1: 256, icon2: 512,
  icon3: 1024, icon4: 2048, hack: 4096, spin: 8192 };
const PAD_MASK = C.PAD_MASK || 0x3fff;
const TICK_HZ = C.TICK_HZ || 60;
export const FRAME_MS = 1000 / TICK_HZ;
export const TIMING_BITS = PAD.shoot | PAD.lob | PAD.pass | PAD.bounce | PAD.lt;
const RING = 64;
export const POLL_MS = 4;              // 250 Hz gamepad poller
const RESYNC_MS = 100;                 // virtual clock re-sync threshold
const AHEAD_MS = 2;                    // virtual clock may run this far ahead of now (rAF jitter)
const LS_DEAD = 0.18, RS_DEAD = 0.25;  // radial deadzones (GP §3.1)
const LS_SPAN = 0.8;                   // v2 rescale span of the left stick (kept)
const TRIGGER = 0.35;                  // analog LT / RT press threshold
const START_HOLD_MS = 250;             // Start: tap = panel, hold = box score
const STICK_HELD = 0.3;                // stickHeld: |LS| above this on the previous frame
const PAD_SCAN_FRAMES = 30;            // look for a pad this often while no poller runs
export const STORE_KEY = 'hh.bind.v3';
// UI-owned keys (V3_DESIGN §5.8): never bound here.
const UI_KEYS = new Set(['KeyH', 'KeyM', 'KeyP', 'KeyN']);

// Virtual inputs. kind: 'ls' / 'rs' (stick direction, dir = [x right, y up]), 'bit' (PAD bit), 'act'
// (client action). icon = the Tag bit this face button becomes while the pad's RB is held.
export const INPUTS = [
  { id: 'lsUp', kind: 'ls', dir: [0, 1], label: 'Move up' },
  { id: 'lsDown', kind: 'ls', dir: [0, -1], label: 'Move down' },
  { id: 'lsLeft', kind: 'ls', dir: [-1, 0], label: 'Move left' },
  { id: 'lsRight', kind: 'ls', dir: [1, 0], label: 'Move right' },
  { id: 'rsUp', kind: 'rs', dir: [0, 1], label: 'Handle Stick up' },
  { id: 'rsDown', kind: 'rs', dir: [0, -1], label: 'Handle Stick down' },
  { id: 'rsLeft', kind: 'rs', dir: [-1, 0], label: 'Handle Stick left' },
  { id: 'rsRight', kind: 'rs', dir: [1, 0], label: 'Handle Stick right' },
  { id: 'sprint', kind: 'bit', bit: PAD.sprint, label: 'Gas (RT)' },
  { id: 'shoot', kind: 'bit', bit: PAD.shoot, icon: PAD.icon3, label: 'Shoot / Swipe (West)' },
  { id: 'pass', kind: 'bit', bit: PAD.pass, icon: PAD.icon1, label: 'Pass / Swap (South)' },
  { id: 'bounce', kind: 'bit', bit: PAD.bounce, icon: PAD.icon2, label: 'Bounce / Plant / Screen (East)' },
  { id: 'lob', kind: 'bit', bit: PAD.lob, icon: PAD.icon4, label: 'Lob / Rise (North)' },
  { id: 'lt', kind: 'bit', bit: PAD.lt, label: 'Protect / Lockstance (LT)' },
  { id: 'lb', kind: 'bit', bit: PAD.lb, label: 'Screen Call / Pinch (LB)' },
  { id: 'rb', kind: 'bit', bit: PAD.rb, label: 'Tag modifier (RB)' },
  { id: 'icon1', kind: 'bit', bit: PAD.icon1, label: 'Tag 1' },
  { id: 'icon2', kind: 'bit', bit: PAD.icon2, label: 'Tag 2' },
  { id: 'icon3', kind: 'bit', bit: PAD.icon3, label: 'Tag 3' },
  { id: 'icon4', kind: 'bit', bit: PAD.icon4, label: 'Tag 4' },
  { id: 'hack', kind: 'bit', bit: PAD.hack, label: 'Hack (intentional foul)' },
  { id: 'spin', kind: 'bit', bit: PAD.spin, label: 'Twirl' },
  { id: 'timeout', kind: 'act', label: 'Timeout' },
  { id: 'menu', kind: 'act', label: 'Panel (tap) / Box score (hold)' },
  { id: 'boxScore', kind: 'act', hold: true, label: 'Box score (hold)' },
  { id: 'camera', kind: 'act', label: 'Camera angle' },
  { id: 'gfx', kind: 'act', label: 'Graphics preset' },
  { id: 'skip', kind: 'act', label: 'Skip' },
  { id: 'benchUp', kind: 'act', dir: 'up', label: 'Bench call 1' },
  { id: 'benchRight', kind: 'act', dir: 'right', label: 'Bench call 2' },
  { id: 'benchDown', kind: 'act', dir: 'down', label: 'Bench call 3' },
  { id: 'benchLeft', kind: 'act', dir: 'left', label: 'Bench call 4' },
];
const BY_ID = Object.fromEntries(INPUTS.map((d) => [d.id, d]));

// Standard-mapping gamepad buttons (W3C): 0 A, 1 B, 2 X, 3 Y, 4 LB, 5 RB, 6 LT, 7 RT, 8 Back/View,
// 9 Start/Menu, 10 L3, 11 R3, 12–15 D-pad up/down/left/right.
const pad = (i) => `Pad:${i}`;
const DEFAULT_MAP = Object.freeze({
  lsUp: ['KeyW'], lsDown: ['KeyS'], lsLeft: ['KeyA'], lsRight: ['KeyD'],
  rsUp: ['ArrowUp'], rsDown: ['ArrowDown'], rsLeft: ['ArrowLeft'], rsRight: ['ArrowRight'],
  sprint: ['ShiftLeft', 'ShiftRight', pad(7)],
  shoot: ['Space', pad(2)], pass: ['KeyF', pad(0)], bounce: ['KeyV', pad(1)], lob: ['KeyR', pad(3)],
  lt: ['KeyQ', pad(6)], lb: ['KeyZ', pad(4)], rb: ['KeyE', pad(5)],
  icon1: ['Digit1'], icon2: ['Digit2'], icon3: ['Digit3'], icon4: ['Digit4'],
  hack: ['KeyB', pad(10)], spin: ['KeyX'],
  timeout: ['KeyT', pad(8)], menu: [pad(9)], boxScore: ['Tab'], camera: ['KeyC'], gfx: ['KeyG'], skip: ['Escape'],
  benchUp: ['F1', pad(12)], benchRight: ['F2', pad(15)], benchDown: ['F3', pad(13)], benchLeft: ['F4', pad(14)],
});
// 'numpad': the numpad layout used on PC (GP §3.4 item 6): Numpad5 shoot, Space pass, Numpad1 bounce,
// Numpad3 lob, Numpad8/4/6/2 Handle Stick, NumpadEnter sprint, Left Shift LT.
const PRESETS = Object.freeze({
  default: DEFAULT_MAP,
  numpad: Object.freeze({
    ...DEFAULT_MAP,
    rsUp: ['Numpad8', 'ArrowUp'], rsDown: ['Numpad2', 'ArrowDown'], rsLeft: ['Numpad4', 'ArrowLeft'], rsRight: ['Numpad6', 'ArrowRight'],
    sprint: ['NumpadEnter', 'ShiftRight', pad(7)], shoot: ['Numpad5', pad(2)], pass: ['Space', 'KeyF', pad(0)],
    bounce: ['Numpad1', 'KeyV', pad(1)], lob: ['Numpad3', 'KeyR', pad(3)], lt: ['ShiftLeft', 'KeyQ', pad(6)],
  }),
});
export const PRESET_NAMES = Object.keys(PRESETS);
const MAX_CODES = 4;

const KEY_LABEL = { Space: 'Space', ShiftLeft: 'L-Shift', ShiftRight: 'R-Shift', Tab: 'Tab', Escape: 'Esc', Enter: 'Enter',
  ArrowUp: '↑', ArrowDown: '↓', ArrowLeft: '←', ArrowRight: '→', NumpadEnter: 'Num Enter', ControlLeft: 'L-Ctrl', ControlRight: 'R-Ctrl' };
const PAD_LABEL = ['A', 'B', 'X', 'Y', 'LB', 'RB', 'LT', 'RT', 'View', 'Menu', 'L3', 'R3', 'D-Up', 'D-Down', 'D-Left', 'D-Right', 'Home'];
export function codeLabel(code) {
  if (typeof code !== 'string') return '';
  if (code.startsWith('Pad:')) return `Pad ${PAD_LABEL[+code.slice(4)] || code.slice(4)}`;
  if (KEY_LABEL[code]) return KEY_LABEL[code];
  if (code.startsWith('Key')) return code.slice(3);
  if (code.startsWith('Digit')) return code.slice(5);
  if (code.startsWith('Numpad')) return `Num ${code.slice(6)}`;
  return code;
}

const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());
const doc = () => (typeof document !== 'undefined' ? document : null);
const typing = () => {
  const d = doc();
  const a = d && d.activeElement;
  if (!a) return false;
  const t = a.tagName;
  return t === 'INPUT' || t === 'TEXTAREA' || t === 'SELECT' || !!a.isContentEditable;
};
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const q100 = (v) => Math.round(v * 100) / 100;
const q20 = (v) => Math.round(clamp(v, -1, 1) * 20) / 20;
const PREVENT = new Set(['Space', 'Tab', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'F1', 'F2', 'F3', 'F4']);

// Store helpers (private mode / tests without localStorage degrade to memory only).
function storeGet() {
  try { const s = globalThis.localStorage && globalThis.localStorage.getItem(STORE_KEY); return s ? JSON.parse(s) : null; } catch { return null; }
}
function storeSet(v) {
  try { if (globalThis.localStorage) { if (v == null) globalThis.localStorage.removeItem(STORE_KEY); else globalThis.localStorage.setItem(STORE_KEY, JSON.stringify(v)); } } catch { /* private mode */ }
}
function cloneMap(m) { const o = {}; for (const id in m) o[id] = m[id].slice(); return o; }
function validCode(c) { return typeof c === 'string' && c.length > 0 && c.length < 32 && !UI_KEYS.has(c); }

// ------------------------------------------------------------------------------------------------
// Bindings: {get(), set(map), reset(), preset(name), ...} persisted in localStorage['hh.bind.v3'].
// ------------------------------------------------------------------------------------------------
class Bindings {
  constructor(onChange) {
    this._onChange = onChange;
    this._listeners = [];
    this.presetName = 'default';
    this.map = cloneMap(DEFAULT_MAP);
    const saved = storeGet();
    if (saved && typeof saved === 'object') {
      if (PRESETS[saved.preset]) { this.presetName = saved.preset; this.map = cloneMap(PRESETS[saved.preset]); }
      if (saved.map && typeof saved.map === 'object') this._apply(saved.map, false);
    }
    this._rebuild();
  }
  get inputs() { return INPUTS; }
  get presets() { return PRESET_NAMES; }
  get preset() { return this.presetName; }
  label(code) { return codeLabel(code); }
  // Full effective map (a copy): {inputId: [codes]}.
  get() { return cloneMap(this.map); }
  // Codes bound to one input (copy).
  codesOf(id) { return (this.map[id] || []).slice(); }
  // Assign codes to the inputs listed in `partial` ({inputId: [codes] | code}). A code moves: it is
  // removed from every other input. Unknown ids and invalid codes are ignored. Persists.
  set(partial) {
    if (!partial || typeof partial !== 'object') return this.get();
    this._apply(partial, true);
    this._rebuild();
    this._save();
    return this.get();
  }
  // Back to the current preset's defaults (or 'default'). Persists.
  reset() { return this.preset('default'); }
  preset(name) {
    if (!PRESETS[name]) return this.get();
    this.presetName = name;
    this.map = cloneMap(PRESETS[name]);
    this._rebuild();
    this._save();
    return this.get();
  }
  onChange(fn) { if (typeof fn === 'function') this._listeners.push(fn); return () => { this._listeners = this._listeners.filter((f) => f !== fn); }; }
  _apply(partial, exclusive) {
    for (const id in partial) {
      if (!BY_ID[id]) continue;
      let codes = partial[id];
      if (typeof codes === 'string') codes = [codes];
      if (!Array.isArray(codes)) continue;
      const list = [];
      for (const c of codes) if (validCode(c) && !list.includes(c) && list.length < MAX_CODES) list.push(c);
      if (exclusive) for (const other in this.map) if (other !== id) this.map[other] = this.map[other].filter((c) => !list.includes(c));
      this.map[id] = list;
    }
  }
  _save() {
    // store only the difference from the preset, so preset updates still reach unchanged inputs
    const base = PRESETS[this.presetName] || DEFAULT_MAP;
    const diff = {};
    for (const id in this.map) {
      const a = this.map[id], b = base[id] || [];
      if (a.length !== b.length || a.some((c, i) => c !== b[i])) diff[id] = a.slice();
    }
    storeSet({ v: 3, preset: this.presetName, map: diff });
    for (const f of this._listeners) { try { f(this.get()); } catch (err) { console.warn('[hardwood-heat] bindings listener threw', err); } }
  }
  _rebuild() {
    const byCode = new Map();
    for (const id in this.map) for (const c of this.map[id]) {
      let l = byCode.get(c);
      if (!l) byCode.set(c, (l = []));
      l.push(BY_ID[id]);
    }
    this.byCode = byCode;
    if (this._onChange) this._onChange();
  }
}

// ------------------------------------------------------------------------------------------------
// Input
// ------------------------------------------------------------------------------------------------
export class Input {
  // actions: { timeout(), panel(), boxScore(on), camera(), gfx(), skip(escape), bench(dir) } — all optional.
  // opts: { target (EventTarget for key events, default window), gamepads () => Gamepad[] }
  constructor(actions = {}, opts = {}) {
    this.actions = actions || {};
    this._target = opts.target || (typeof window !== 'undefined' ? window : null);
    this._getPads = opts.gamepads || (() => (typeof navigator !== 'undefined' && navigator.getGamepads ? navigator.getGamepads() : []));
    // ring buffer of raw events
    this._rCode = new Array(RING); this._rDown = new Uint8Array(RING); this._rT = new Float64Array(RING);
    this._rHead = 0; this._rCount = 0;
    // raw state: codes currently down (keyboard and pad buttons)
    this._down = new Set();
    this._pressedThisFrame = new Set(); // stick codes pressed during the frame being built (latch)
    this._rawBits = 0;
    // reported state per bit (what the server has been told)
    this._rep = 0;
    this._latchUp = 0; this._latchUpMs = {}; // bits reported down whose release happened in that frame
    this._pendDown = 0;                     // bits released and re-pressed inside one frame
    this.vt = null;
    this.keyCatch = false;  // main loop (framesDue scheduling) turns it on; free-running callers keep the plain grid
    this.frame = 0;
    // gamepad
    this._pollId = 0;
    this.pollCount = 0;
    this._padBtn = [];
    this._padAxes = new Float64Array(4);
    this._padIndex = -1;
    this._startDownT = -1; this._startHeld = false;
    this._scan = 0;
    // getters
    this.device = 'kb';
    this.modHeld = false;
    this.stickHeld = false;
    this.rsDigital = true;
    this._ctxFn = null;
    this._capture = null;
    this.bindings = new Bindings(() => this._rebindRaw());

    this._onKeyDown = (e) => this.onKey(e, true);
    this._onKeyUp = (e) => this.onKey(e, false);
    this._onBlur = () => this.releaseAll();
    this._onVis = () => {
      const d = doc();
      if (d && d.hidden) { this.stopPoll(); this.releaseAll(); } else this.startPoll();
    };
    this._onPadOn = () => this.startPoll();
    this._onPadOff = () => { if (!this.findPad()) { this.stopPoll(); this.releasePad(now()); } };
    const t = this._target;
    if (t && t.addEventListener) {
      t.addEventListener('keydown', this._onKeyDown);
      t.addEventListener('keyup', this._onKeyUp);
      t.addEventListener('blur', this._onBlur);
      t.addEventListener('gamepadconnected', this._onPadOn);
      t.addEventListener('gamepaddisconnected', this._onPadOff);
    }
    const d = doc();
    if (d && d.addEventListener) d.addEventListener('visibilitychange', this._onVis);
    this.startPoll();
  }

  // v2 compatibility: the context callback is no longer needed (the server dispatches by context,
  // GP §3.2). Kept so older callers still link.
  setContext(fn) { this._ctxFn = typeof fn === 'function' ? fn : null; }

  get polling() { return this._pollId !== 0; }

  dispose() {
    this.stopPoll();
    const t = this._target;
    if (t && t.removeEventListener) {
      t.removeEventListener('keydown', this._onKeyDown);
      t.removeEventListener('keyup', this._onKeyUp);
      t.removeEventListener('blur', this._onBlur);
      t.removeEventListener('gamepadconnected', this._onPadOn);
      t.removeEventListener('gamepaddisconnected', this._onPadOff);
    }
    const d = doc();
    if (d && d.removeEventListener) d.removeEventListener('visibilitychange', this._onVis);
  }

  // Rebinding helper for the lobby/panel: the next key or pad button pressed is bound to `id`
  // (replacing its codes unless opts.add). Escape cancels. Resolves with the code, or null.
  capture(id, opts = {}) {
    if (!BY_ID[id]) return Promise.resolve(null);
    if (this._capture) this._capture.resolve(null);
    return new Promise((resolve) => {
      const timer = opts.timeoutMs ? setTimeout(() => { if (this._capture && this._capture.timer === timer) { this._capture = null; resolve(null); } }, opts.timeoutMs) : 0;
      this._capture = {
        id, add: !!opts.add, timer,
        resolve: (code) => {
          if (timer) clearTimeout(timer);
          this._capture = null;
          if (code) this.bindings.set({ [id]: opts.add ? [...this.bindings.codesOf(id), code] : [code] });
          resolve(code || null);
        },
      };
    });
  }

  // ---------------------------------------------------------------- raw events
  onKey(e, down) {
    const c = e.code;
    if (!c) return;
    if (down) {
      if (this._capture) {
        if (e.repeat) return;
        if (e.preventDefault) e.preventDefault();
        this._capture.resolve(c === 'Escape' ? null : validCode(c) ? c : null);
        return;
      }
      if (typing()) return;
      const binds = this.bindings.byCode.get(c);
      if (e.repeat) { if (binds && PREVENT.has(c) && e.preventDefault) e.preventDefault(); return; }
      if (!this._down.has(c) && (e.ctrlKey || e.metaKey || e.altKey)) return; // browser shortcuts (Cmd+R …)
      if (!binds) return;
      if (PREVENT.has(c) && e.preventDefault) e.preventDefault();
      this.device = 'kb';
      this.push(c, true, this.stamp(e));
    } else {
      if (!this._down.has(c) && !this._ringHas(c)) return;
      if (c === 'Tab' && e.preventDefault) e.preventDefault();
      this.push(c, false, this.stamp(e));
    }
  }

  stamp(e) {
    const n = now();
    const t = e && typeof e.timeStamp === 'number' ? e.timeStamp : NaN;
    // timeStamp shares performance.now()'s origin in every current browser; guard odd values
    return t > 0 && t <= n + 1 && t > n - 5000 ? t : n;
  }

  _ringHas(code) {
    for (let i = 0; i < this._rCount; i++) if (this._rCode[(this._rHead + i) % RING] === code) return true;
    return false;
  }

  // Queue a raw transition. Client actions fire immediately (they carry no timing).
  push(code, down, t) {
    if (this._rCount === RING) {
      // full: apply the oldest straight to the raw state (it belongs to a frame already gone)
      const i = this._rHead;
      this.applyRaw(this._rCode[i], this._rDown[i] === 1, -1, null);
      this._rHead = (this._rHead + 1) % RING; this._rCount--;
    }
    const j = (this._rHead + this._rCount) % RING;
    this._rCode[j] = code; this._rDown[j] = down ? 1 : 0; this._rT[j] = t;
    this._rCount++;
    this.fireActions(code, down, t);
  }

  fireActions(code, down, t) {
    const binds = this.bindings.byCode.get(code);
    if (!binds) return;
    const A = this.actions;
    const call = (name, ...args) => { const f = A && A[name]; if (typeof f === 'function') { try { f.apply(A, args); } catch (err) { console.warn('[hardwood-heat] input action threw', name, err); } } };
    let gameplay = false;
    for (const d of binds) {
      if (d.kind !== 'act') { if (down && d.kind === 'bit') gameplay = true; continue; }
      switch (d.id) {
        case 'menu':
          if (down) { this._startDownT = t; this._startHeld = false; }
          else if (this._startDownT >= 0) {
            if (this._startHeld) call('boxScore', false); else call('panel');
            this._startDownT = -1; this._startHeld = false;
          }
          break;
        case 'boxScore': call('boxScore', !!down); break;
        case 'skip': if (down) call('skip', true); break;
        case 'benchUp': case 'benchRight': case 'benchDown': case 'benchLeft': if (down) call('bench', d.dir); break;
        default: if (down) call(d.id); break;
      }
    }
    if (gameplay) call('skip', false);
  }

  // Start held long enough → box score (checked by the poller and by read()).
  checkStartHold(t) {
    if (this._startDownT >= 0 && !this._startHeld && t - this._startDownT >= START_HOLD_MS) {
      this._startHeld = true;
      const f = this.actions && this.actions.boxScore;
      if (typeof f === 'function') f.call(this.actions, true);
    }
  }

  // Release everything that is held (blur, hidden tab): up events at now, so the server sees them.
  releaseAll() {
    const t = now();
    for (const c of this.effectiveDown()) this.push(c, false, t);
    this._padAxes.fill(0);
    for (let i = 0; i < this._padBtn.length; i++) this._padBtn[i] = false;
  }
  // Codes down once every queued event is applied.
  effectiveDown() {
    const set = new Set(this._down);
    for (let i = 0; i < this._rCount; i++) {
      const j = (this._rHead + i) % RING;
      if (this._rDown[j]) set.add(this._rCode[j]); else set.delete(this._rCode[j]);
    }
    return [...set];
  }
  releasePad(t) {
    for (const c of this.effectiveDown()) if (c.startsWith('Pad:')) this.push(c, false, t);
    for (let i = 0; i < this._padBtn.length; i++) this._padBtn[i] = false;
    this._padAxes.fill(0);
  }

  // ---------------------------------------------------------------- gamepad poller (250 Hz)
  findPad() {
    let list;
    try { list = this._getPads(); } catch { list = null; }
    if (!list) return null;
    for (let i = 0; i < list.length; i++) { const g = list[i]; if (g && g.connected !== false) { this._padIndex = i; return g; } }
    return null;
  }
  startPoll() {
    if (this._pollId) return;
    const d = doc();
    if (d && d.hidden) return;
    if (!this.findPad()) return;
    this._pollId = setInterval(() => this.poll(), POLL_MS);
  }
  stopPoll() {
    if (this._pollId) clearInterval(this._pollId);
    this._pollId = 0;
  }
  poll() {
    const d = doc();
    if (d && d.hidden) { this.stopPoll(); return; }
    this.pollCount++;
    const g = this.findPad();
    const t = now();
    if (!g) { this.stopPoll(); this.releasePad(t); return; }
    const b = g.buttons || [];
    // modifier buttons (RB) first, so RB + A pressed in the same poll is Tag 1, never a pass
    const order = this._padOrder(b.length);
    for (let k = 0; k < order.length; k++) {
      const i = order[k];
      const btn = b[i];
      const v = btn ? (typeof btn === 'object' ? +btn.value || 0 : +btn) : 0;
      const pressed = i === 6 || i === 7 ? v > TRIGGER : !!(btn && (btn.pressed || v > 0.5));
      if (pressed !== !!this._padBtn[i]) {
        this._padBtn[i] = pressed;
        if (pressed) this.device = 'pad';
        const code = pad(i);
        if (this.bindings.byCode.has(code) || this._capture) {
          if (pressed && this._capture) this._capture.resolve(code);
          else this.push(code, pressed, t);
        }
      }
    }
    const a = g.axes || [];
    for (let i = 0; i < 4; i++) {
      const v = clamp(+a[i] || 0, -1, 1);
      this._padAxes[i] = v;
      if (Math.abs(v) > 0.5) this.device = 'pad';
    }
    this.checkStartHold(t);
  }

  _padOrder(n) {
    const byCode = this.bindings.byCode;
    if (this._order && this._order.n === n && this._order.map === byCode) return this._order.list;
    const mods = [], rest = [];
    for (let i = 0; i < n; i++) {
      const l = byCode.get(pad(i));
      (l && l.some((d) => d.id === 'rb') ? mods : rest).push(i);
    }
    this._order = { n, map: byCode, list: mods.concat(rest) };
    return this._order.list;
  }

  // ---------------------------------------------------------------- raw state
  _rebindRaw() {
    // bindings changed: recompute raw bits from the codes that are down
    this._rawBits = this.bitsOf(this._down);
  }

  // PAD bits of a set of down codes (pad RB turns pad face buttons into Tags).
  bitsOf(set) {
    const byCode = this.bindings ? this.bindings.byCode : null;
    if (!byCode) return 0;
    let rbPad = false;
    for (const c of set) if (c.startsWith('Pad:')) { const l = byCode.get(c); if (l && l.some((d) => d.id === 'rb')) { rbPad = true; break; } }
    let bits = 0;
    for (const c of set) {
      const l = byCode.get(c);
      if (!l) continue;
      const padCode = c.startsWith('Pad:');
      for (const d of l) {
        if (d.kind !== 'bit') continue;
        bits |= rbPad && padCode && d.icon ? d.icon : d.bit;
      }
    }
    return bits & PAD_MASK;
  }

  // Apply one raw transition; when `tr` is given, push the timing-bit transitions it caused.
  applyRaw(code, down, ms, tr) {
    if (down) {
      this._down.add(code);
      const l = this.bindings.byCode.get(code);
      if (l && l.some((d) => d.kind === 'ls' || d.kind === 'rs')) this._pressedThisFrame.add(code);
    } else this._down.delete(code);
    const nb = this.bitsOf(this._down);
    const diff = nb ^ this._rawBits;
    this._rawBits = nb;
    if (tr && diff) for (let m = 1; m <= PAD_MASK; m <<= 1) if (diff & m) tr.push(m, (nb & m) ? 1 : 0, ms);
  }

  // ---------------------------------------------------------------- frame scheduling (main loop)
  // Key catch (GP T17 / ANIM T6: an own move shows on the next rendered frame). The 60 Hz grid has
  // an arbitrary phase against the rAFs: frame k covers [vt − 16.667, vt), so a key delivered in
  // the last (now − vt) ms before a read used to wait a whole input frame — with the old half-frame
  // pull-back that window sat at ~8 ms, a browser whose rAF callbacks run late behind vsync (main
  // thread pipelining) widens it, and the main loop's own accumulator added 0-step rAFs whenever its
  // remainder hovered near 0. The main loop now runs framesDue(now) reads (scheduled by this clock,
  // so a frame never ends > AHEAD_MS in the future and there are no pull-back snaps), and the last
  // read of a rAF ends at `now` when a delivered key would otherwise wait (one extra read when no
  // frame is due). That shifts the grid only while no timing button is down or in flight, so every
  // press→release the server reconstructs (seq + e/eu ms) still spans exact 16.667 ms frames; the
  // shift costs at most one frame's worth of time per key press, so the rate stays 60 frames/s.

  // latest delivered (pending) event time, or -Infinity
  _lastPendingT() {
    return this._rCount > 0 ? this._rT[(this._rHead + this._rCount - 1) % RING] : -Infinity;
  }

  // Input frames due at time n (0..8). A stall past the re-sync threshold sends 6 frames (the old
  // 0.1 s accumulator clamp); the first of them re-syncs the clock. With none due, a delivered key
  // that may shift the grid gets one read now (key catch).
  framesDue(n = now()) {
    if (this.vt === null) return 1;
    const lag = n - this.vt;
    if (lag > RESYNC_MS) return 6;
    const due = clamp(Math.floor((lag + AHEAD_MS) / FRAME_MS), 0, 8);
    if (due === 0 && this.keyCatch && this._rCount > 0 && this._lastPendingT() <= n && this._canShift(n)) return 1;
    return due;
  }

  // Shifting the frame grid so that this frame ends at `end` cannot move a timing edge the server
  // measures: no timing bit (shoot/lob/pass/bounce/lt) is down or latched, and no timing event
  // waiting in the ring falls before the shifted frame's start (it would be clamped to ms 0).
  // Timing presses inside the shifted frame get their ms on the new grid, like every later edge.
  _canShift(end) {
    if ((this._rawBits | this._rep | this._latchUp | this._pendDown) & TIMING_BITS) return false;
    const one = this._oneSet || (this._oneSet = new Set());
    for (let i = 0; i < this._rCount; i++) {
      const j = (this._rHead + i) % RING;
      if (this._rT[j] >= end - FRAME_MS) break;
      one.clear(); one.add(this._rCode[j]);
      if (this.bitsOf(one) & TIMING_BITS) return false;
    }
    return true;
  }

  // ---------------------------------------------------------------- one 60 Hz frame
  // basis: unit vector on the floor that "stick up" maps to (cams.inputBasis(input.stickHeld)).
  read(basis) {
    const n = now();
    if (this.vt === null) this.vt = n;
    else {
      const prev = this.vt;
      this.vt += FRAME_MS;
      if (Math.abs(this.vt - n) > RESYNC_MS) this.vt = n;
      // key catch: the last read of this rAF (no further frame due) ends at `now` when a key was
      // delivered after the grid's frame end (see framesDue)
      else if (this.keyCatch && this.vt + FRAME_MS > n + AHEAD_MS) {
        const last = this._lastPendingT();
        const end = this.vt > n + AHEAD_MS ? n - FRAME_MS / 2 : this.vt; // where this frame would end
        if (last >= end && last <= n && n > prev && this._canShift(n)) this.vt = n;
      }
      // A frame must not end in the future: events inside it have not been delivered yet and would
      // land a frame late with ms 0. A fixed-step loop that runs 2+ steps per rAF (30 fps) puts the
      // virtual clock up to a frame ahead at start-up. Past the normal rAF jitter, pull vt back to
      // half a frame behind now (the overlap was already read, so it carries no events); the
      // margin absorbs the loop's accumulator wobble, so frames then stay exactly 16.667 ms apart.
      if (this.vt > n + AHEAD_MS) this.vt = n - FRAME_MS / 2;
    }
    const vt = this.vt, start = vt - FRAME_MS;
    this.frame++;
    if (!this._pollId && ++this._scan >= PAD_SCAN_FRAMES) { this._scan = 0; this.startPoll(); }
    this.checkStartHold(n);

    // 1) apply the events of this frame, recording raw transitions [bit, down, ms]
    const tr = this._tr || (this._tr = []);
    tr.length = 0;
    this._pressedThisFrame.clear();
    while (this._rCount > 0) {
      const i = this._rHead;
      const t = this._rT[i];
      if (t >= vt) break;
      const ms = clamp(Math.floor(t - start), 0, 16);
      this.applyRaw(this._rCode[i], this._rDown[i] === 1, ms, tr);
      this._rCode[i] = undefined;
      this._rHead = (this._rHead + 1) % RING; this._rCount--;
    }

    // 2) reported bits with latching (GP §3.4)
    let bits = 0;
    let e = null, eu = null;
    const rawEnd = this._rawBits;
    for (let m = 1; m <= PAD_MASK; m <<= 1) {
      const timing = (m & TIMING_BITS) !== 0;
      const rep = (this._rep & m) !== 0;
      if (this._latchUp & m) {
        // a tap reported down last frame: report it up now; the release time rides in eu
        this._latchUp &= ~m;
        if (timing) (eu || (eu = [])).push([m, this._latchUpMs[m] | 0]);
        if (firstEdge(tr, m, 1) >= 0 || (rawEnd & m)) this._pendDown |= m;
        continue; // up
      }
      if (this._pendDown & m) {
        this._pendDown &= ~m;
        bits |= m;
        if (timing) (e || (e = [])).push([m, 0]);
        if (!(rawEnd & m)) { this._latchUp |= m; this._latchUpMs[m] = 16; }
        continue;
      }
      if (!rep) {
        const d = firstEdge(tr, m, 1);
        if (d < 0) { if (rawEnd & m) bits |= m; continue; } // (no transition: raw is up)
        bits |= m;
        if (timing) (e || (e = [])).push([m, tr[d + 2]]);
        if (!(rawEnd & m)) {
          const u = edgeAfter(tr, m, 0, d);
          this._latchUp |= m; this._latchUpMs[m] = u >= 0 ? tr[u + 2] : 16;
        }
      } else {
        const u = firstEdge(tr, m, 0);
        if (u < 0) {
          if (rawEnd & m) bits |= m;
          else if (timing) (e || (e = [])).push([m, 0]); // released without a transition (rebound mid-hold)
          continue;
        }
        if (timing) (e || (e = [])).push([m, tr[u + 2]]);
        if (rawEnd & m) this._pendDown |= m; // released and re-pressed inside this frame
      }
    }
    this._rep = bits;

    // 3) sticks
    let lx = 0, ly = 0, sx = 0, sy = 0;
    const byCode = this.bindings.byCode;
    const stickCodes = (set) => {
      for (const c of set) {
        const l = byCode.get(c);
        if (!l) continue;
        for (const d of l) {
          if (d.kind === 'ls') { lx += d.dir[0]; ly += d.dir[1]; } else if (d.kind === 'rs') { sx += d.dir[0]; sy += d.dir[1]; }
        }
      }
    };
    stickCodes(this._down);
    for (const c of this._pressedThisFrame) if (!this._down.has(c)) stickCodes([c]); // latched taps
    lx = clamp(lx, -1, 1); ly = clamp(ly, -1, 1); sx = clamp(sx, -1, 1); sy = clamp(sy, -1, 1);
    let kl = Math.hypot(lx, ly); if (kl > 1) { lx /= kl; ly /= kl; }
    let ks = Math.hypot(sx, sy); if (ks > 1) { sx /= ks; sy /= ks; }
    const digitalRs = ks > 0;
    if (this._pollId || this._padAxes.some((v) => v !== 0)) {
      const ax = this._padAxes[0], ay = this._padAxes[1];
      const m = Math.hypot(ax, ay);
      if (m > LS_DEAD) { const s = Math.min(1, (m - LS_DEAD) / LS_SPAN) / m; lx += ax * s; ly -= ay * s; }
      const bx = this._padAxes[2], by = this._padAxes[3];
      const r = Math.hypot(bx, by);
      if (r > RS_DEAD) { const s = Math.min(1, (r - RS_DEAD) / (1 - RS_DEAD)) / r; sx += bx * s; sy -= by * s; }
    }
    kl = Math.hypot(lx, ly); if (kl > 1) { lx /= kl; ly /= kl; }
    ks = Math.hypot(sx, sy); if (ks > 1) { sx /= ks; sy /= ks; }
    this.rsDigital = digitalRs || this.device === 'kb';

    // camera-relative → world (x, z). basis = forward; right = (−f.z, f.x)
    let fx = basis && Number.isFinite(basis.x) ? basis.x : 0, fz = basis && Number.isFinite(basis.z) ? basis.z : 1;
    const fl = Math.hypot(fx, fz);
    if (fl > 1e-6) { fx /= fl; fz /= fl; } else { fx = 0; fz = 1; }
    let mx = fx * ly - fz * lx, mz = fz * ly + fx * lx;
    let ml = Math.hypot(mx, mz);
    if (ml > 1) { mx /= ml; mz /= ml; }
    mx = q100(mx); mz = q100(mz);
    ml = Math.hypot(mx, mz);
    if (ml > 1) { mx = Math.trunc((mx / ml) * 100) / 100; mz = Math.trunc((mz / ml) * 100) / 100; }
    let rx = fx * sy - fz * sx, rz = fz * sy + fx * sx;
    rx = q20(rx); rz = q20(rz);

    this.stickHeld = Math.hypot(mx, mz) > STICK_HELD;
    this.modHeld = (bits & PAD.rb) !== 0;
    this.lastBits = bits;
    const out = { mx, mz, rx, rz, bits, sprint: (bits & PAD.sprint) !== 0, shoot: (bits & PAD.shoot) !== 0, device: this.device, rsDigital: this.rsDigital, kd: this.rsDigital ? 1 : 0, vt };
    if (e) out.e = e;
    if (eu) out.eu = eu;
    return out;
  }
}

// Index (into the flat [bit, down, ms, …] list) of the first transition of `bit` to state `down`.
function firstEdge(tr, bit, down) {
  for (let i = 0; i < tr.length; i += 3) if (tr[i] === bit && tr[i + 1] === down) return i;
  return -1;
}
function edgeAfter(tr, bit, down, from) {
  for (let i = from + 3; i < tr.length; i += 3) if (tr[i] === bit && tr[i + 1] === down) return i;
  return -1;
}

export { PRESETS as BINDING_PRESETS, DEFAULT_MAP as DEFAULT_BINDINGS };
