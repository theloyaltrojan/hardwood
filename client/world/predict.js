// Client-side prediction of the controlled body (package A, GP §15.3, ANIM X-CLI-5).
//
// The Predictor runs the shared deterministic sim (shared/movement.js locoTick = stepMovement →
// gasStep → stepFacing, plus tankStep and gravity) on its own body for every input frame, in the
// same order game.js runs it, so an unchallenged prediction equals the server bit for bit.
//
// - History ring: the full body state (including the Truestep fields that are not on the wire:
//   speed/heading/mode/plant and hip-turn timers, burst-launch latch, exact gas/tank) is saved per
//   input seq (180 frames). On a snapshot the body is rewound to the server row at lastSeq. When the
//   row agrees with what we predicted for that seq (within the wire's 2-dp quantization) the exact
//   saved state is restored, so an agreeing server never adds jitter; otherwise the row wins and
//   the hidden fields are re-derived from it (velocity, flags). Then pending inputs are replayed.
// - Action clock: press frames start the predicted action locally (animKey, pstate, lock) on the
//   frame of the press. A snapshot whose actSeq equals the predicted start seq confirms it and the
//   local clock is kept (never restart an animation on reconcile); a snapshot that processed the
//   press but started something else (or a later server action: animSeq changed) is adopted.
// - Outputs: pred.{x, z, y, vx, vz, facing, pstate, state, animKey, act, animU, actSeq, flags, gas,
//   burst, energy, shotMs, shot}. The Predictor class has the same getters (V3_DESIGN §5.8).
// - Feel Core (Wave 2; on by default with the shared modules, settings.feel overrides): the shared Handle Stick, move
//   FSM, ball hand, jumper / pump fake / shot cancel flow (shared/handle.js feelFrame) run here on
//   every input frame exactly as the server runs them, so a flick, a hold or a West press starts the
//   move / jumper on the next frame; their state is part of the history ring (feelSave/feelLoad).
//   Against an older server the v2 press mirror below is kept.
// - ReleaseTimer: the Release Bar's clock (press → release, sub-frame from e/eu), the local Clean
//   Release grade (shared maths + the shared release jitter, CA-1) and the Line Routine; view() feeds
//   the HUD's ctx.release.
// - Random outcomes (steals, freezes, contact, blocks) and other bodies are never predicted.
import * as MV from '/shared/movement.js';
import * as C from '/shared/constants.js';
import { K, pstateOf, bstateOf, attackX, warnOnce, decodeRow } from './util.js';

const DT = K.DT;
const FRAME_MS = 1000 * DT;
const PAD = K.PAD;
const GP = C.GP || null;
const ANIM_KEYS = C.ANIM_KEYS || K.ANIM_KEYS || ['none'];
const ANIM = C.ANIM || Object.fromEntries(ANIM_KEYS.map((k, i) => [k, i]));
const FLAG = C.FLAG || {};
const PSTATE = C.PSTATE || K.PSTATE;
const PLAYER_GRAVITY = C.PLAYER_GRAVITY || 8.0;
const v2ActionOf = typeof C.v2ActionOf === 'function' ? C.v2ActionOf : () => 'none';
const SIM_V3 = typeof MV.locoTick === 'function' && typeof MV.stepMovement === 'function' && typeof MV.gasStep === 'function';
// shared Feel Core present (shared/handle.js + release.js through movement.js)
const FEEL = typeof MV.feelFrame === 'function' && typeof MV.feelSave === 'function' && typeof MV.feelLoad === 'function';
const FEEL_FLAGS = MV.FEEL_FLAGS || 0;
const feelFlags = fn2(MV.feelFlags) || (() => 0);
function fn2(f) { return typeof f === 'function' ? f : null; }
const SHOTS = C.SHOTS || {};
// sw of a server jumper on the v2 meter (game.js shotWindow fallback): [ideal ms, window ms]
const V2_SW = [Math.round(((K.METER_SWEET ?? 0.88) * (K.METER_FRAMES ?? 48) - 1) * FRAME_MS), Math.round(2 * (K.METER_PERFECT_W ?? 0.05) * (K.METER_FRAMES ?? 48) * FRAME_MS * 10) / 10];
const MOVES_V3 = !!(C.MOVES && C.MOVES.cross && GP && GP.STICK);
const TIERS = C.TIERS || ['Walk-On', 'JV', 'Varsity', 'Starter', 'All-League', 'Legend'];
const DEFAULT_TIER = Number.isInteger(C.DEFAULT_TIER) ? C.DEFAULT_TIER : 2;

const fn = (f) => (typeof f === 'function' ? f : null);
const isLockedState = fn(MV.isLockedState) || ((st, ph) => ['shoot', 'drive', 'move', 'stumble', 'ft', 'inbound'].includes(st) || ph === 'pregame' || ph === 'break' || ph === 'ft');
const shotType = fn(MV.shotType);
const hasMeter = fn(MV.hasMeter) || ((t) => t !== 'drive' && t !== 'eurostep');
const gradeRelease = fn(MV.gradeRelease);
const locoFlags = fn(MV.locoFlags) || (() => 0);
const LOCO_FLAGS = MV.LOCO_FLAGS || 0;

// States in which the server moves the body itself (scripted paths), so the renderer follows it.
// Moves and gathers stay here until the shared move FSM / finish gather land (Wave 2).
const SERVER_DRIVEN = new Set(['drive', 'move', 'stumble', 'stagger', 'freeze', 'inbound']);
// With the Feel Core the move FSM is predicted; a 'move' we have no FSM state for (the server started
// it, or a correction) is followed from the server.
const SERVER_DRIVEN_V3 = new Set(['drive', 'stumble', 'stagger', 'freeze', 'inbound']);
const PASS_KEY = (bit) => (bit === PAD.lob ? 'pass_lob' : bit === PAD.bounce ? 'pass_bounce' : 'pass_chest');
const EMPTY_FEEL = Object.freeze({ hand: 'R', dribble: 'live', boostT: 0, fakeEndS: undefined, ltDown: null, mv: null, mvLast: null, fake: null, shot: null, mvBuf: null, bt: null, stick: null });
const SCRIPT_KEYS = new Set([ANIM.wall, ANIM.lunge].filter((k) => k != null));
const FROZEN_PHASES = new Set(['pregame', 'break', 'ft', 'timeout', 'final']);
// v2 stick flick detector the server uses until the shared HandleStick drives moves (game.js GEST).
const RS_FLICK = 0.85, RS_REST = 0.3;
// v2 cooldowns started by the presses we predict (game.js startMove / trySteal / jump).
const MOVE_CD = 0.7, STEAL_CD = 0.75, JUMP_CD = 0.55;
// The scripted step-back hop at the start of a 'shoot' (game.js updateJumper): HOP_T s at
// HOP_V·(1 − u) away from the rim, no stick. The predictor mirrors it.
const HOP_T = 0.35, HOP_V = 6.0;
const HIST = 180;
// Gas costs of the presses (server/sim rise / finish / moves → g.spendGas charges |amount|).
const GAS_JUMP = GP ? Math.abs(GP.GAS.JUMP || 0) : 0, GAS_PROBE = GP ? Math.abs(GP.GAS.PROBE || 0) : 0;
function spendGas(p, cost) {
  if (!cost) return;
  if (typeof MV.gasSpend === 'function') MV.gasSpend(p, cost);
  else p.gas = Math.max(0, Math.min(p.tank ?? 1, (p.gas ?? 1) - cost));
  p.stamina = p.gas;
}
const MODES = ['run', 'stance', 'plant', 'hipturn', 'air', 'scripted'];
// history slot layout (Float64Array, NF numbers per seq)
const H = { seq: 0, x: 1, z: 2, y: 3, vx: 4, vz: 5, vy: 6, facing: 7, spd: 8, hdg: 9, mode: 10, plantT: 11, launchT: 12,
  exitHdg: 13, plantSpd: 14, hipT: 15, slideT: 16, latSign: 17, burstLaunch: 18, gas: 19, tank: 20, burst: 21, state: 22,
  hasBall: 23, rsArmed: 24, moveCd: 25, stealCd: 26, jumpCd: 27, hopT: 28, hopDx: 29, hopDz: 30, hop: 31, post: 32, bits: 33 };
const NF = 34;
const Q = 0.0051; // agreement tolerance for 2-dp wire values

// Predicted action durations (s): the server's v2 clip lengths until MOVES/SHOTS drive actions.
function durOf(key) {
  const a = v2ActionOf(key);
  const d = K.ACTION_DUR && K.ACTION_DUR[a];
  if (key === ANIM.hipturn && GP) return GP.STANCE.HIPTURN_T;
  if (key === ANIM.charge) return 1.0;
  return d && a !== 'none' ? d : 0.6;
}
const keyName = (k) => ANIM_KEYS[k | 0] || 'none';
const sideOfId = (id) => ((id | 0) <= (K.TEAM_SIZE || 5) ? 0 : 1); // game.js: id = side·5 + slot + 1

export class Predictor {
  constructor() {
    this.p = {
      x: 0, z: 0, y: 0, vx: 0, vz: 0, vy: 0, facing: 0, stamina: 1, gas: 1, tank: 1, burst: 3, energy: 100,
      locked: false, hasBall: false, speedMul: 1, ready: false, state: 'free', pstate: 0, serverDriven: false, post: false,
      hop: null, height: 2.0, r: { speed: 75 }, vert: 0.6,
      animKey: 0, act: 'none', animU: 0, actSeq: 0, flags: 0, shotMs: 0, shot: null,
    };
    this.pending = [];
    this.sent = [];
    this.err = { x: 0, z: 0 };
    this.myId = null;
    this.side = null;
    this.ratedSpeed = false;
    this.pace = GP ? GP.PACE.DEFAULT : 50;
    this.assist = GP ? GP.STANCE.ASSIST_DEFAULT : 25;
    this.seed32 = 0;
    this.man = null;          // assigned man (assign events), for the Lockstance target
    this.roster = new Map();  // id → side
    this.hist = new Float64Array(HIST * NF).fill(-1);
    this.world = { ph: 'pregame', frozen: true, bstate: 'dead', owner: 0, po: -1, ball: { x: 0, z: 0 }, rows: [], at: 0, clockRun: false, lastC: null, quarter: 300, fatigue: true };
    this.seq = 0;             // newest input seq stepped
    this.bits = 0;            // bits of the newest input (edge detection)
    this.ackSeq = 0;
    this.actState = null;     // { key, seq, local, conf, sseq, u0, at, dur }
    this.serverFlags = 0;
    this.noBallFrom = 0;      // a predicted pass: no ball for frames after this seq until acked
    this.rsArmed = true; this.moveCd = 0; this.stealCd = 0; this.jumpCd = 0;
    this._mi = { mx: 0, mz: 0, sprint: false, lt: false };
    this._mctx = { phase: 'play', pace: 50, target: null, guardX: null, assist: 25 };
    this._fctx = { hasBall: false, hx: 0, defending: false, ball: null };
    this._tctx = { onCourt: true, clock: true, quarter: 300, fatigue: true, contact: false };
    this._tgt = { x: 0, z: 0, side: 0 };
    // Feel Core (Wave 2)
    // Feel Core version: 2 = shared Handle Stick / move FSM / Clean Release. The server runs the same
    // /shared modules it serves us (game.js calls MV.feelFrame whenever it exists), so the default
    // follows our copy of them; welcome.settings.feel overrides it when the server sends one.
    this.feel = FEEL ? 2 : 0;
    this.tier = DEFAULT_TIER; // Mindset tier (settings.difficulty): human window ×
    this.meterOff = { jumper: false, ft: false };
    this.stickShot = false;   // prefs.stickShot (Swing Shot)
    this.seedKnown = false;
    this.feelHist = new Array(HIST).fill(null);
    this.release = new ReleaseTimer();
    this.ftR = null;          // Line Routine input flow (MV.ftStart) while we shoot free throws
    this._hout = {};
    this._af = { fx: 1, fz: 0 };
    this._hctx = { fx: 1, fz: 0, hx: 0, digital: false, stickShot: false, hasBall: false, seq: 0, nowS: 0, pace: 50, real: true, shotFor: null, post: false };
    this._hctx.shotFor = (q, a) => this.shotSetup(q, a);
    this._initLoco();
    if (FEEL) MV.feelLoad(this.p, EMPTY_FEEL);
  }

  // Is the shared Feel Core driving our handler (default with /shared/handle.js; settings.feel overrides)?
  get v3() { return FEEL && this.feel >= 2; }

  // ---------------------------------------------------------------- contract getters (§5.8)
  get x() { return this.p.x; } get z() { return this.p.z; } get y() { return this.p.y; }
  get vx() { return this.p.vx; } get vz() { return this.p.vz; } get facing() { return this.p.facing; }
  get pstate() { return this.p.pstate; } get animKey() { return this.p.animKey; } get animU() { return this.p.animU; }
  get actSeq() { return this.p.actSeq; } get flags() { return this.p.flags; } get gas() { return this.p.gas; }
  get burst() { return this.p.burst; } get shot() { return this.p.shot; }
  get act() { return this.p.act; } get state() { return this.p.state; } get energy() { return this.p.energy; }
  get shotMs() { return this.p.shotMs; } get stamina() { return this.p.stamina; } get ready() { return this.p.ready; }

  _initLoco() {
    const p = this.p;
    p.spd = 0; p.hdg = p.facing; p.mode = 'run'; p.plantT = 0; p.launchT = 0; p.exitHdg = p.facing; p.plantSpd = 0;
    p.hipT = 0; p.slideT = 0; p.latSign = 0; p.burstLaunch = false; p._lvx = p.vx; p._lvz = p.vz; p._loco = true;
    p.sprintHeld = false; p.sprinting = false; p.quick = false; p.stance = false;
  }

  // Ratings of the controlled body (roster). info (optional) = the roster entry (height, side).
  setRatings(ratings, side, info) {
    if (side === 0 || side === 1) this.side = side;
    const p = this.p;
    const r = ratings && typeof ratings === 'object' ? { ...ratings } : {};
    const h = info && Number.isFinite(+info.height) ? +info.height : Number.isFinite(+r.height) ? +r.height : p.height;
    p.height = h;
    p.r = typeof MV.deriveRatings === 'function' ? MV.deriveRatings(r, h) : r;
    this.ratedSpeed = Number.isFinite(+r.speed);
    if (!this.ratedSpeed) p.r.speed = p.r.speed ?? 75;
    // game.js makePerson: vert = clamp(derived vert / 99, 0.3, 1)
    const v = Number.isFinite(+p.r.vert) ? +p.r.vert / 99 : ((p.r.dunk ?? 75) * 0.6 + (p.r.speed ?? 75) * 0.4) / 100;
    p.vert = Math.min(1, Math.max(0.3, v));
    if (typeof MV.speedMulFor === 'function') p.speedMul = MV.speedMulFor(p.r.speed);
  }

  // Room settings (welcome.settings): pace 0..100, seed32 (release jitter), quarter, fatigue.
  setSettings(s) {
    if (!s || typeof s !== 'object') return;
    if (Number.isFinite(+s.pace)) this.pace = +s.pace;
    if (Number.isFinite(+s.seed32)) this.seed32 = +s.seed32 >>> 0;
    if (Number.isFinite(+s.quarter)) this.world.quarter = +s.quarter;
    if (s.fatigue === false || s.fatigue === true) this.world.fatigue = s.fatigue;
    if (Number.isFinite(+s.seed32)) this.seedKnown = true;
    if (Number.isFinite(+s.feel)) this.feel = +s.feel | 0;
    if (Number.isInteger(s.difficulty)) this.tier = Math.max(0, Math.min(TIERS.length - 1, s.difficulty));
  }
  // Seat prefs (R25): stanceAssist 0..100.
  // meter (per family, or the legacy strings) → meter-off window bonus; stickShot → Swing Shot.
  setPrefs(prefs) {
    if (!prefs || typeof prefs !== 'object') return;
    if (Number.isFinite(+prefs.stanceAssist)) this.assist = Math.max(0, Math.min(100, +prefs.stanceAssist));
    const m = prefs.meter;
    if (m === 'on') this.meterOff = { jumper: false, ft: false };
    else if (m === 'off') this.meterOff = { jumper: true, ft: true };
    else if (m === 'ft-only') this.meterOff = { jumper: true, ft: false };
    else if (m && typeof m === 'object') this.meterOff = { jumper: m.jumper === 'off', ft: m.ft === 'off' };
    if (typeof prefs.stickShot === 'boolean') this.stickShot = prefs.stickShot;
  }
  // Roster sides (roster message players[]), for the Lockstance target.
  setRoster(players) {
    if (!Array.isArray(players)) return;
    this.roster.clear();
    for (const q of players) if (q && q.id != null) this.roster.set(q.id, q.side ?? q.team);
  }
  sideOf(id) { const s = this.roster.get(id); return s === 0 || s === 1 ? s : sideOfId(id); }
  // Events for our seat (assign → Lockstance fallback target).
  onEvent(e) {
    if (!e || e.id !== this.myId) return;
    if (e.k === 'assign') this.man = e.man ?? null;
    else if (e.k === 'shotstart') this.release.onShotStart(e);
    else if (e.k === 'release') { this.release.onRelease(e); if (e.ft) this.ftR = null; }
    else if (e.k === 'ftstart' && typeof MV.ftStart === 'function') {
      const ideal = Number.isFinite(+e.ideal) ? +e.ideal : GP ? GP.FT.IDEAL : 600;
      this.ftR = MV.ftStart(ideal);
      this.ftR.w = Number.isFinite(+e.w) ? +e.w : null;
    }
  }

  reset(id) {
    this.myId = id;
    const p = this.p;
    Object.assign(p, { vx: 0, vz: 0, vy: 0, ready: false, state: 'free', pstate: 0, serverDriven: false, locked: false, hasBall: false,
      post: false, hop: null, animKey: 0, act: 'none', animU: 0, actSeq: 0, flags: 0, shotMs: 0, shot: null });
    this._initLoco();
    if (id != null) this.side = sideOfId(id);
    this.ratedSpeed = false;
    this.pending = [];
    this.sent = [];
    this.err.x = this.err.z = 0;
    this.hist.fill(-1);
    this.actState = null;
    this.man = null;
    this._prevY = null;
    this.noBallFrom = 0;
    this.rsArmed = true; this.moveCd = 0; this.stealCd = 0; this.jumpCd = 0;
    if (FEEL) MV.feelLoad(p, EMPTY_FEEL);
    this.feelHist.fill(null);
    this.release.reset();
    this.ftR = null;
  }

  // ---------------------------------------------------------------- per input frame
  step(inp) {
    if (inp.b == null && inp.bits != null) inp.b = inp.bits;
    if (inp.bits == null) inp.bits = inp.b | 0;
    this.pending.push(inp);
    if (this.pending.length > HIST) this.pending.shift();
    this.sent.push(inp);
    if (this.sent.length > HIST) this.sent.shift();
    const p = this.p;
    const prev = this.bits;
    this.bits = inp.bits | 0;
    this.seq = inp.seq | 0;
    if (!p.ready) return;
    this.ftFrame(inp, prev);
    this.advance(p, inp, prev, true);
    this.save(inp.seq | 0, inp.bits | 0);
    if (!this.v3) this.v2ReleaseFrame(inp, prev);
    this.outputs();
  }

  // Line Routine (GP §8.7): our free throw's press / release on the Release Bar.
  ftFrame(inp, prev) {
    const R = this.ftR;
    if (!R) return;
    if (this.world.ph !== 'ft') { if (R.phase === 'done' || this.world.ph === 'play') this.ftR = null; return; }
    const r = MV.ftStep(R, inp, prev, inp.seq | 0);
    if (!r) return;
    if (r.press) {
      const jit = this.v3 ? this.jitterFor(r.pressSeq) : 0;
      const w = R.w ?? (typeof MV.ftWidthMs === 'function' ? MV.ftWidthMs({ ft: this.p.r.ft, human: true, tier: this.tier, meterOff: this.meterOff.ft }) : 34);
      this.release.start({ kind: 'ft', ft: true, pressSeq: r.pressSeq, pressMs: r.pressMs, ideal: R.ideal, idealJ: R.ideal + jit, w, P: 0,
        wall: wallOf(inp, r.pressMs), sync: this.v3 && this.seedKnown });
    } else if (r.release) this.release.localRelease(r.holdMs, r.auto);
  }

  // v2 server: the Release Bar still runs from the press; the release is the West up edge.
  v2ReleaseFrame(inp, prev) {
    const R = this.release;
    if (!R.active || R.ft) return;
    const bits = inp.bits | 0;
    if ((bits & PAD.shoot) === 0 && (prev & PAD.shoot) !== 0) {
      const lu = MV.upEdgeMs ? MV.upEdgeMs(inp, PAD.shoot) : -1;
      const relSeq = lu >= 0 ? (inp.seq | 0) - 1 : inp.seq | 0, relMs = lu >= 0 ? lu : 0;
      R.localRelease((relSeq - R.pressSeq) * FRAME_MS + (relMs - R.pressMs), false);
    }
  }

  // Jumper timing for a West press (handlerStep's shotFor): shared jumperSetup with the release
  // jitter of the press, our tier / meter preference and a Pressure estimate from the snapshot.
  shotSetup(q, a) {
    const hx = this._hctx.hx;
    const P = this.pressureNow(q, hx);
    const o = MV.jumperSetup(q, a.inp, {
      hx, pace: this.pace, jit: this.jitterFor(a.pressSeq), fromStep: a.fromStep, post: this._hctx.post,
      P, human: true, tier: this.tier, meterOff: this.meterOff.jumper,
    });
    this._lastW = o.w; this._lastP = P;
    return o;
  }

  // Nearest opponent from the latest snapshot (an unsigned Twirl / the Arm Bar's far hand).
  nearestOpp(q) {
    const side = this.side ?? 0;
    let best = null, bd = Infinity;
    for (const r of this.world.rows) {
      if (r.id === this.myId || this.sideOf(r.id) === side) continue;
      const d = (r.x - q.x) ** 2 + (r.z - q.z) ** 2;
      if (d < bd) { bd = d; best = r; }
    }
    if (!best) return null;
    const t = this._opp || (this._opp = { x: 0, z: 0 });
    t.x = best.x; t.z = best.z;
    return t;
  }

  // Pressure at the press from the latest snapshot (the server's sw / shotstart replace it).
  pressureNow(q, hx) {
    if (typeof MV.pressureAt !== 'function') return 0;
    const side = this.side ?? 0, defs = [];
    for (const r of this.world.rows) {
      if (r.id === this.myId || this.sideOf(r.id) === side) continue;
      if (Math.hypot(r.x - q.x, r.z - q.z) > 3.2) continue;
      const fl = r.flags | 0, y = r.y || 0;
      const dx = q.x - r.x, dz = q.z - r.z, dl = Math.hypot(dx, dz) || 1;
      defs.push({ x: r.x, z: r.z, y, height: 2.0, r: { def: 75 }, hand: y > 0.05 ? 'rise' : FLAG.handsUp && (fl & FLAG.handsUp) ? 'high' : 'down',
        closing: ((r.vx || 0) * dx + (r.vz || 0) * dz) / dl });
    }
    return defs.length ? MV.pressureAt(defs, q, hx) : 0;
  }

  // Feel Core input frame of our body (shared feelFrame; server game.js applyInput runs the same).
  feelStep(p, inp, prevBits, live, hasBall, hx, seq, playing) {
    const bits = inp.bits | 0;
    const f = MV.attackFrame(p.x, p.z, hx, this._af);
    const c = this._hctx;
    c.fx = f.fx; c.fz = f.fz; c.hx = hx; c.digital = !!(inp.kd || inp.dg); // the wire flag (game.js onInput: kd), so we read the stick as the server does c.stickShot = this.stickShot && hasBall;
    c.hasBall = hasBall; c.seq = seq; c.nowS = seq * DT; c.pace = this.pace; c.real = true; c.post = (bits & PAD.lt) !== 0;
    c.defender = hasBall || p.state === 'move' ? this.nearestOpp(p) : null;
    // a West press in finish range starts a drive (finish gather, server-driven), not a jumper
    if (playing && hasBall && p.state === 'free' && (bits & PAD.shoot) && !(prevBits & PAD.shoot) && shotType) {
      const t = shotType(p.x, p.z, p.vx, p.vz, inp.mx, inp.mz, hx, false);
      if (t === 'drive' || t === 'eurostep') {
        MV.stickStep(p, inp, c);
        this.pressShot(p, inp, (bits & PAD.sprint) !== 0, hx, seq, live);
        return null;
      }
    }
    const out = MV.feelFrame(p, inp, prevBits, c, this._hout);
    if (out.move) {
      this.startActKey(out.move.animKey, seq, live, p.mv ? p.mv.dur : 0.5);
    } else if (out.shot) {
      const s = p.shot;
      const key = ANIM[(SHOTS[s.kind] && SHOTS[s.kind].animKey) || 'jumper'] ?? ANIM.jumper ?? 0;
      this.startActKey(key, seq, live, (s.ideal + 300) / 1000);
      if (live) {
        this.release.start({ kind: s.kind, ft: false, pressSeq: s.pressSeq, pressMs: s.pressMs, ideal: s.idealBar, idealJ: s.ideal,
          w: this._lastW ?? 40, P: this._lastP ?? 0, wall: wallOf(inp, s.pressMs) - (seq - s.pressSeq) * FRAME_MS, sync: this.seedKnown });
      }
    } else if (out.fake) {
      this.startActKey(ANIM.pump ?? 0, seq, live, GP ? GP.SHOT.FAKE_T : 0.45);
      if (live) this.release.cancel();
    }
    if (out.cancel && live) this.release.cancel();
    if (out.release && live) this.release.localRelease(out.release.holdMs, out.release.auto, out.release.tempoMul);
    if (out.pass) this.pressPass(PASS_KEY(out.pass), seq, live);
    if (hasBall) p.dead = p.dribble === 'dead'; // the row's dead flag follows the shared dribble state
    return out;
  }

  // One server tick of our body, exactly as game.js runs it: cooldowns → applyInput (context
  // dispatch of the presses we predict, then locomote) → updateBody (scripted hop, gravity) →
  // energyTick (tank).
  advance(p, inp, prevBits, live) {
    const W = this.world;
    const bits = inp.bits | 0;
    const seq = inp.seq | 0;
    const edge = (m) => (bits & m) !== 0 && (prevBits & m) === 0;
    const held = (m) => (bits & m) !== 0;
    this.moveCd = Math.max(0, this.moveCd - DT);
    this.stealCd = Math.max(0, this.stealCd - DT);
    this.jumpCd = Math.max(0, this.jumpCd - DT);
    const frozen = W.frozen;
    const ph = W.ph;
    const hasBall = W.bstate === 'held' && W.owner === this.myId && !(this.noBallFrom && seq > this.noBallFrom);
    // v2 Handle Stick flick detector (fires once when |rs| ≥ 0.85 after resting < 0.3)
    let flick = false;
    const rs = Math.hypot(inp.rx || 0, inp.rz || 0);
    if (rs < RS_REST) this.rsArmed = true;
    else if (rs >= RS_FLICK && this.rsArmed) { flick = true; this.rsArmed = false; }
    const side = this.side ?? 0;
    const hx = attackX(side);
    const defending = !hasBall && W.po >= 0 && W.po !== side && W.bstate !== 'dead';
    let tgt = null;
    const v3 = this.v3;
    const playing = ph === 'play' && !frozen;
    let feelOut = null;
    if (v3) feelOut = this.feelStep(p, inp, prevBits, live, playing && hasBall, hx, seq, playing);

    if (playing) {
      if (hasBall && p.state === 'free' && !v3) {
        if (edge(PAD.shoot)) this.pressShot(p, inp, held(PAD.sprint), hx, seq, live);
        else if (PAD.icon1 && (edge(PAD.icon1) || edge(PAD.icon2) || edge(PAD.icon3) || edge(PAD.icon4))) this.pressPass('pass_chest', seq, live);
        else if (edge(PAD.lob)) this.pressPass('pass_lob', seq, live);
        else if (edge(PAD.pass)) this.pressPass('pass_chest', seq, live);
        else if (edge(PAD.bounce)) this.pressPass('pass_bounce', seq, live);
        else if (edge(PAD.spin)) this.pressMove(p, 'spin', seq, live, held(PAD.sprint), inp, hx);
        else if (flick && !p.dead) this.pressMove(p, 'crossover', seq, live, held(PAD.sprint), inp, hx);
      } else if (!hasBall && defending && p.state !== 'move' && p.state !== 'shoot' && p.state !== 'fake') {
        if (p.state === 'charge') {
          if (!held(PAD.bounce)) p.state = 'free';
        } else if (p.state === 'free') {
          if (held(PAD.lt)) tgt = this.stanceTarget(p);
          const h = this.handlerRow();
          if (edge(PAD.bounce) && !p.stance && h && this.sideOf(h.id) !== side && p.y <= 0.05) {
            p.state = 'charge'; p.vx = p.vz = 0; p.spd = 0;
            this.startAct('charge', seq, live);
          } else {
            if (edge(PAD.shoot) && this.stealCd <= 0) { this.stealCd = STEAL_CD; this.startAct('swipe', seq, live); }
            if (edge(PAD.lob) && p.y <= 0 && this.jumpCd <= 0) {
              // Rise (server/sim/defense.js rise): v3 bodies use GP.RISE, v2 bodies the frozen v2 jump
              const R = v3 && GP && GP.RISE;
              p.vy = R ? R.VY[0] + R.VY[1] * p.vert : 3.2 + 0.75 * p.vert; this.jumpCd = R ? R.CD : JUMP_CD;
              spendGas(p, GAS_JUMP);
              this.startAct(this.blockContext(p) ? 'block' : 'rebound', seq, live);
            }
          }
        }
      }
    }
    p.post = hasBall && held(PAD.lt) && p.state === 'free';
    p.sprintHeld = held(PAD.sprint);

    // locomote (game.js): skipped in scripted states and during the step-back hop
    const hop = p.hop;
    if (hop) {
      hop.t += DT;
      const u = Math.min(1, hop.t / HOP_T);
      const v = HOP_V * (1 - u);
      p.vx = hop.dx * v; p.vz = hop.dz * v;
      p.x += p.vx * DT; p.z += p.vz * DT;
      if (u >= 1) { p.vx = p.vz = 0; p.hop = null; }
    } else if (v3 ? !(feelOut && !feelOut.loco) && !SERVER_DRIVEN_V3.has(p.state) && !(p.state === 'move' && !p.mv) : !SERVER_DRIVEN.has(p.state)) {
      p.locked = frozen || isLockedState(p.state, ph) || p.state === 'charge';
      p.hasBall = hasBall;
      if (SIM_V3) {
        const mi = this._mi, mc = this._mctx;
        mi.mx = inp.mx || 0; mi.mz = inp.mz || 0; mi.sprint = held(PAD.sprint); mi.lt = !!tgt;
        mc.phase = ph; mc.pace = this.pace; mc.target = tgt; mc.guardX = tgt ? attackX(tgt.side) : null; mc.assist = this.assist;
        const live2 = ph === 'play' && W.bstate !== 'dead';
        let fc = null;
        if (!frozen && !p.post && p.state !== 'charge' && p.state !== 'inbound') {
          fc = this._fctx; fc.hasBall = hasBall; fc.hx = hx; fc.defending = defending; fc.ball = W.ball;
        }
        MV.locoTick(p, mi, mc, live2, fc, DT);
        if (!p.stance) p.quick = false;
      } else {
        warnOnce('predict-v2', 'shared/movement.js has no locoTick — predicting with the v2 stepMovement');
        MV.stepMovement(p, { mx: inp.mx, mz: inp.mz, sprint: held(PAD.sprint) }, DT);
      }
    }

    // updateBody: gravity and landing
    if (p.state !== 'drive') {
      if (p.y > 0 || p.vy > 0) {
        p.vy -= PLAYER_GRAVITY * DT; p.y += p.vy * DT;
        if (p.y <= 0) { p.y = 0; p.vy = 0; if (p.state === 'recover') p.state = 'free'; }
      } else if (p.state === 'recover') p.state = 'free';
    }

    // energyTick: long-term tank (server order: after every body moved)
    if (typeof MV.tankStep === 'function' && (ph === 'play' || ph === 'ft')) {
      const tc = this._tctx;
      tc.quarter = W.quarter; tc.fatigue = W.fatigue; tc.clock = ph === 'play' && W.clockRun; tc.onCourt = true;
      tc.contact = p.post || p.state === 'stagger' || p.state === 'charge' || p.state === 'screen';
      p.hasBall = hasBall;
      MV.tankStep(p, DT, tc);
      if (p.gas > p.tank) p.gas = p.tank;
      p.stamina = p.gas;
    }
  }

  // West with the ball (game.js startShot, v2 shot selection until Clean Release lands).
  pressShot(p, inp, sprint, hx, seq, live) {
    const type = shotType ? shotType(p.x, p.z, p.vx, p.vz, inp.mx, inp.mz, hx, p.post) : 'jumper';
    p.post = false;
    if (type === 'drive' || type === 'eurostep') {
      const dunk = sprint && (p.r.dunk ?? 75) >= 50 && p.gas > 0.05;
      p.state = 'drive';
      spendGas(p, GAS_JUMP);
      this.startAct(type === 'eurostep' ? 'euro' : dunk ? 'dunk2' : 'layup', seq, live);
      return;
    }
    p.state = 'shoot';
    p.facing = Math.atan2(hx - p.x, -p.z);
    const ms = edgeMsOf(inp, PAD.shoot);
    p.shot = { seq, ms, kind: type };
    if (live) {
      const ideal = (K.METER_SWEET ?? 0.88) * (K.METER_FRAMES ?? 48) * FRAME_MS, w = 2 * (K.METER_PERFECT_W ?? 0.05) * (K.METER_FRAMES ?? 48) * FRAME_MS;
      this.release.start({ kind: type === 'hook' ? 'hook' : 'set', ft: false, pressSeq: seq, pressMs: ms, ideal, idealJ: ideal, w, P: 0, wall: wallOf(inp, ms), sync: false, v3: false });
    }
    if (type === 'stepback') {
      const dx = p.x - hx, dz = p.z, dl = Math.hypot(dx, dz) || 1;
      p.hop = { t: 0, dx: dx / dl, dz: dz / dl };
      this.startAct('stepback', seq, live);
    } else this.startAct(type === 'hook' ? 'hook' : 'jumper', seq, live);
  }

  pressPass(key, seq, live) {
    this.noBallFrom = seq;
    this.startAct(key, seq, live);
  }

  // A move press against a server without settings.feel: the server's move FSM (server/sim/moves.js)
  // picks the move from the stick sector in the hand frame ('crossover' = game.js's v2 flick detector)
  // and RT (Breakaway); the body is followed from the server while it runs.
  pressMove(p, kind, seq, live, sprint, inp, hx) {
    if (typeof MV.moveFor === 'function' && MOVES_V3) {
      let id;
      const v0 = Math.hypot(p.vx, p.vz);
      if (kind === 'spin') id = MV.moveFor('spin', { sprint, v0 });
      else {
        const f = MV.attackFrame(p.x, p.z, hx, this._af);
        const s = p.hand === 'L' ? 1 : -1, hvx = f.fz * s, hvz = -f.fx * s;
        const rx = inp.rx || 0, rz = inp.rz || 0;
        const a = Math.atan2(rx * hvx + rz * hvz, rx * f.fx + rz * f.fz) * 180 / Math.PI;
        const dir = MV.SECTORS[((Math.round(a / 45) % 8) + 8) % 8];
        id = MV.moveFor({ type: 'FLICK', dir }, { sprint, v0 });
      }
      if (!id) return;
      const M = C.MOVES[id];
      spendGas(p, Math.abs(M && M.esc ? GP.GAS.BREAKAWAY : GP.GAS.PROBE));
      p.state = 'move';
      const swap = M && M.handAfter === 'swap';
      this.startAct((swap && M.animKeySwap) || (M && M.animKey) || 'cross', seq, live);
      return;
    }
    if (this.moveCd > 0) return;
    this.moveCd = MOVE_CD;
    spendGas(p, GAS_PROBE);
    p.state = 'move';
    this.startAct(kind === 'spin' ? 'spin' : 'cross', seq, live);
  }

  // Start a predicted action on the press frame. Idempotent per seq (replays re-run presses).
  startAct(name, seq, live) { this.startActKey(ANIM[name] ?? 0, seq, live, 0); }
  startActKey(key, seq, live, dur) {
    const a = this.actState;
    if (a && a.local && a.seq === seq && a.key === key) return;
    if (!live && a && !a.local && a.seq === seq) return;
    this.actState = { key, seq, local: true, conf: false, sseq: -1, u0: 0, at: seq, dur: dur > 0 ? dur : durOf(key) };
  }

  handlerRow() {
    const W = this.world;
    if (W.bstate !== 'held' || !W.owner) return null;
    return W.rows.find((r) => r.id === W.owner) || null;
  }

  // Lockstance target (game.js stanceTarget): the opposing handler within range, else the assigned
  // man (assign events) within range, else none. Positions from the latest snapshot, extrapolated
  // by their velocity to the current input frame (≤ 0.3 s).
  stanceTarget(p) {
    const R = GP ? GP.STANCE.RANGE : 4.5;
    const W = this.world;
    const side = this.side ?? 0;
    const k = Math.min(18, Math.max(0, this.seqNow() - W.at)) * DT;
    const pos = (r) => { const t = this._tgt; t.x = r.x + (r.vx || 0) * k; t.z = r.z + (r.vz || 0) * k; t.side = this.sideOf(r.id); t.id = r.id; return t; };
    const inRange = (t) => (t.x - p.x) ** 2 + (t.z - p.z) ** 2 <= R * R;
    const h = this.handlerRow();
    if (h && this.sideOf(h.id) !== side && inRange(pos(h))) return this._tgt;
    if (this.man != null) {
      const m = W.rows.find((r) => r.id === this.man);
      if (m && inRange(pos(m))) return this._tgt;
    }
    return null;
  }

  // game.js jump: block key when a shot is in the air or an opponent is shooting within 2.6 m.
  blockContext(p) {
    const W = this.world;
    if (W.bstate === 'shot') return true;
    const side = this.side ?? 0;
    for (const r of W.rows) {
      if (this.sideOf(r.id) === side) continue;
      const st = pstateOf(r.pstate);
      if ((st === 'shoot' || st === 'drive') && Math.hypot(r.x - p.x, r.z - p.z) < 2.6) return true;
    }
    return false;
  }

  seqNow() { return this.seq; }

  // ---------------------------------------------------------------- history ring (by seq)
  save(seq, bits) {
    const p = this.p, o = (seq % HIST) * NF, h = this.hist;
    h[o + H.seq] = seq; h[o + H.x] = p.x; h[o + H.z] = p.z; h[o + H.y] = p.y; h[o + H.vx] = p.vx; h[o + H.vz] = p.vz;
    h[o + H.vy] = p.vy; h[o + H.facing] = p.facing; h[o + H.spd] = p.spd; h[o + H.hdg] = p.hdg;
    h[o + H.mode] = Math.max(0, MODES.indexOf(p.mode)); h[o + H.plantT] = p.plantT; h[o + H.launchT] = p.launchT;
    h[o + H.exitHdg] = p.exitHdg; h[o + H.plantSpd] = p.plantSpd; h[o + H.hipT] = p.hipT; h[o + H.slideT] = p.slideT;
    h[o + H.latSign] = p.latSign || 0; h[o + H.burstLaunch] = p.burstLaunch ? 1 : 0; h[o + H.gas] = p.gas; h[o + H.tank] = p.tank;
    h[o + H.burst] = p.burst; h[o + H.state] = Math.max(0, PSTATE.indexOf(p.state)); h[o + H.hasBall] = p.hasBall ? 1 : 0;
    h[o + H.rsArmed] = this.rsArmed ? 1 : 0; h[o + H.moveCd] = this.moveCd; h[o + H.stealCd] = this.stealCd; h[o + H.jumpCd] = this.jumpCd;
    h[o + H.hop] = p.hop ? 1 : 0; h[o + H.hopT] = p.hop ? p.hop.t : 0; h[o + H.hopDx] = p.hop ? p.hop.dx : 0; h[o + H.hopDz] = p.hop ? p.hop.dz : 0;
    h[o + H.post] = p.post ? 1 : 0; h[o + H.bits] = bits;
    if (FEEL) { const i = seq % HIST; this.feelHist[i] = MV.feelSave(p, this.feelHist[i] || {}); }
  }
  slot(seq) { const o = (seq % HIST) * NF; return this.hist[o + H.seq] === seq ? o : -1; }

  restoreHist(o) {
    const p = this.p, h = this.hist;
    p.x = h[o + H.x]; p.z = h[o + H.z]; p.y = h[o + H.y]; p.vx = h[o + H.vx]; p.vz = h[o + H.vz]; p.vy = h[o + H.vy];
    p.facing = h[o + H.facing]; p.spd = h[o + H.spd]; p.hdg = h[o + H.hdg]; p.mode = MODES[h[o + H.mode] | 0] || 'run';
    p.plantT = h[o + H.plantT]; p.launchT = h[o + H.launchT]; p.exitHdg = h[o + H.exitHdg]; p.plantSpd = h[o + H.plantSpd];
    p.hipT = h[o + H.hipT]; p.slideT = h[o + H.slideT]; p.latSign = h[o + H.latSign]; p.burstLaunch = h[o + H.burstLaunch] === 1;
    p.gas = h[o + H.gas]; p.tank = h[o + H.tank]; p.burst = h[o + H.burst];
    p.hop = h[o + H.hop] === 1 ? { t: h[o + H.hopT], dx: h[o + H.hopDx], dz: h[o + H.hopDz] } : null;
    this.rsArmed = h[o + H.rsArmed] === 1; this.moveCd = h[o + H.moveCd]; this.stealCd = h[o + H.stealCd]; this.jumpCd = h[o + H.jumpCd];
    p.post = h[o + H.post] === 1;
    p.state = PSTATE[h[o + H.state] | 0] || p.state;
    if (FEEL) MV.feelLoad(p, this.feelHist[(h[o + H.seq] | 0) % HIST] || EMPTY_FEEL);
    p._lvx = p.vx; p._lvz = p.vz; p._loco = true;
  }

  // ---------------------------------------------------------------- snapshots
  // Rewind to the authoritative state at lastSeq, then replay inputs the server hasn't processed.
  reconcile(s) {
    const id = this.myId;
    if (id == null || !s || !s.p) return;
    const rows = s.rows || (s.rows = s.p.map((r) => decodeRow(r)));
    const e = rows.find((r) => r.id === id);
    if (!e) return;
    const p = this.p, W = this.world;
    // world context for the replay and the next frames
    W.ph = s.ph || 'play';
    W.frozen = FROZEN_PHASES.has(W.ph) || (s.hd || 0) > 0;
    W.bstate = bstateOf(s.b && s.b[3]);
    W.owner = s.b ? s.b[4] : 0;
    W.po = s.po ?? -1;
    W.ball = { x: s.b ? s.b[0] : 0, z: s.b ? s.b[2] : 0 };
    W.rows = rows;
    // game clock running (tank drain): the clock fell since the last snapshot; on the first one,
    // live play with a live ball is the best guess (inbounds stop it until the touch)
    if (Number.isFinite(s.c)) {
      W.clockRun = W.lastC != null ? s.c < W.lastC : W.ph === 'play' && W.bstate !== 'dead' && s.c > 0;
      W.lastC = s.c;
    }
    const ox = p.x, oz = p.z, wasReady = p.ready;
    const lastSeq = e.lastSeq | 0;
    this.ackSeq = lastSeq;
    W.at = Math.max(lastSeq, 0);
    if (this.noBallFrom && lastSeq >= this.noBallFrom) this.noBallFrom = 0;
    const state = pstateOf(e.pstate);
    this.serverFlags = e.flags | 0;
    if (!this.ratedSpeed) this.estimateSpeed(e, lastSeq);

    // 1) rewind
    const o = lastSeq > 0 ? this.slot(lastSeq) : -1;
    const fl = e.flags | 0;
    const tank = Number.isFinite(e.energy) ? e.energy / 100 : p.tank;
    if (o >= 0 && this.agrees(o, e, state, fl)) {
      this.restoreHist(o);
      if (Math.abs(p.tank - tank) > 0.0051) p.tank = tank;
    } else {
      // the server corrected us: take the row and re-derive the hidden Truestep fields
      const hs = o >= 0 ? o : -1, h = this.hist;
      p.x = e.x; p.z = e.z; p.vx = e.vx; p.vz = e.vz; p.facing = e.facing;
      const y = e.y || 0;
      p.vy = y > 1e-3 ? (hs >= 0 && h[hs + H.y] > 1e-3 ? h[hs + H.vy] : this.vyEstimate(y, s.k)) : 0;
      p.y = y;
      p.spd = Math.hypot(p.vx, p.vz);
      p.hdg = p.spd > 1e-6 ? Math.atan2(p.vx, p.vz) : p.facing;
      p.mode = fl & FLAG.plant ? 'plant' : fl & FLAG.stance ? 'stance' : y > 1e-3 ? 'air' : 'run';
      p.plantT = p.mode === 'plant' ? (hs >= 0 && h[hs + H.plantT] > 0 ? h[hs + H.plantT] : (GP ? GP.LOCO.PLANT_T / 2 : 0.11)) : 0;
      p.exitHdg = p.mode === 'plant' && hs >= 0 ? h[hs + H.exitHdg] : p.hdg;
      p.plantSpd = p.mode === 'plant' && hs >= 0 ? h[hs + H.plantSpd] : p.spd;
      p.launchT = hs >= 0 ? h[hs + H.launchT] : 0;
      p.hipT = 0; p.slideT = hs >= 0 && p.mode === 'stance' ? h[hs + H.slideT] : 0; p.latSign = hs >= 0 ? h[hs + H.latSign] : 0;
      p.burstLaunch = hs >= 0 ? h[hs + H.burstLaunch] === 1 : p.spd >= 1;
      p.gas = Number.isFinite(e.gas) ? e.gas : p.gas;
      p.tank = tank;
      if (hs >= 0) { this.rsArmed = h[hs + H.rsArmed] === 1; this.moveCd = h[hs + H.moveCd]; this.stealCd = h[hs + H.stealCd]; this.jumpCd = h[hs + H.jumpCd]; p.post = h[hs + H.post] === 1; }
      p.hop = null;
      if (state === 'shoot' && e.animKey === ANIM.stepback && (e.animU || 0) < 1) {
        let dx = p.vx, dz = p.vz, dl = Math.hypot(dx, dz);
        if (dl < 0.05 && this.side != null) { dx = p.x - attackX(this.side); dz = p.z; dl = Math.hypot(dx, dz); }
        if (dl > 1e-6) p.hop = { t: Math.round(((e.animU || 0) * HOP_T) / DT) * DT, dx: dx / dl, dz: dz / dl };
      }
      p._lvx = p.vx; p._lvz = p.vz; p._loco = true;
      if (FEEL) {
        const fs = hs >= 0 ? this.feelHist[lastSeq % HIST] : null;
        const same = fs && hs >= 0 && (PSTATE[h[hs + H.state] | 0] || 'free') === state;
        MV.feelLoad(p, same ? fs : EMPTY_FEEL);
        if (!same && fs && fs.stick) p.stick.load(fs.stick); // the stick history is input-only: keep it
        if (state !== 'move') p.mv = null;
        if (state !== 'shoot') p.shot = null;
        if (state !== 'fake') p.fake = null;
      }
    }
    this._prevY = Number.isFinite(s.k) ? { y: e.y || 0, k: s.k } : null;
    p.burst = e.burst ?? p.burst;
    p.energy = e.energy ?? p.energy;
    if (p.gas > p.tank) p.gas = p.tank;
    p.stamina = p.gas;
    p.state = state;
    p.dead = !!(fl & FLAG.dead);
    p.hasBall = W.bstate === 'held' && W.owner === id;
    if (p.hasBall) {
      // ball hand and dribble are the server's (catch side, pickups); the FSM state rides on them
      p.hand = FLAG.ballL && (fl & FLAG.ballL) ? 'L' : 'R';
      p.dribble = fl & FLAG.dead ? 'dead' : FLAG.triple && (fl & FLAG.triple) ? 'triple' : 'live';
    }
    // a predicted jumper the server never started (or already finished) stops the Release Bar
    if (this.release.active && !this.release.ft && lastSeq >= this.release.pressSeq + 3 && !['shoot', 'recover', 'fake'].includes(state)) this.release.cancel();
    if (Array.isArray(s.sw) && s.sw[0] === id) this.release.onSw(s.sw);
    p.locked = isLockedState(state, W.ph) || state === 'charge' || W.frozen;
    if (p.state !== 'shoot') p.shot = null;

    // 2) action clock: confirm, keep or adopt (never restart an animation on reconcile)
    this.reconcileAction(e, lastSeq);

    // 3) replay inputs the server hasn't processed
    this.pending = this.pending.filter((i) => (i.seq | 0) > lastSeq);
    const ob = this.slot(lastSeq);
    let prev = ob >= 0 ? this.hist[ob + H.bits] | 0 : this.bitsAt(lastSeq);
    if (lastSeq > 0) this.save(lastSeq, prev); // the server-confirmed state at lastSeq
    for (const i of this.pending) { this.advance(p, i, prev, false); this.save(i.seq | 0, i.bits | 0); prev = i.bits | 0; }
    p.serverDriven = (this.v3 ? SERVER_DRIVEN_V3.has(p.state) || (p.state === 'move' && !p.mv) : SERVER_DRIVEN.has(p.state)) || (!!p.hop && state !== 'shoot') ||
      (SCRIPT_KEYS.has(e.animKey) && (e.animU || 0) < 1) || (p.y > 0.05 && !['shoot', 'free', 'recover'].includes(p.state));
    if (wasReady && !p.serverDriven) {
      this.err.x += ox - p.x; this.err.z += oz - p.z;
      if (Math.hypot(this.err.x, this.err.z) > 2.5) this.err.x = this.err.z = 0;
    } else this.err.x = this.err.z = 0;
    if (!wasReady) { p.facing = e.facing; this.seq = Math.max(this.seq, lastSeq); }
    p.ready = true;
    this.outputs();
  }

  // Does the row at lastSeq agree with what we predicted for that seq (wire quantization)?
  agrees(o, e, state, fl) {
    const h = this.hist;
    if (Math.abs(h[o + H.x] - e.x) > Q || Math.abs(h[o + H.z] - e.z) > Q) return false;
    if (Math.abs(h[o + H.vx] - e.vx) > Q || Math.abs(h[o + H.vz] - e.vz) > Q) return false;
    if (Math.abs(h[o + H.y] - (e.y || 0)) > Q) return false;
    if (Math.abs(h[o + H.gas] - e.gas) > Q) return false;
    if ((PSTATE[h[o + H.state] | 0] || 'free') !== state) return false;
    const mode = MODES[h[o + H.mode] | 0];
    if (FLAG.plant && ((fl & FLAG.plant) !== 0) !== (mode === 'plant')) return false;
    if (FLAG.stance && ((fl & FLAG.stance) !== 0) !== (mode === 'stance')) return false;
    if (Number.isFinite(e.burst) && (h[o + H.burst] | 0) !== (e.burst | 0)) return false;
    if (this.v3 && h[o + H.hasBall] === 1) {
      const fs = this.feelHist[(h[o + H.seq] | 0) % HIST];
      if (fs && FLAG.ballL && ((fl & FLAG.ballL) !== 0) !== (fs.hand === 'L')) return false;
      if (fs && FLAG.dead && ((fl & FLAG.dead) !== 0) !== (fs.dribble === 'dead')) return false;
    }
    return true;
  }

  bitsAt(seq) {
    for (let i = this.sent.length - 1; i >= 0; i--) if ((this.sent[i].seq | 0) === seq) return this.sent[i].bits | 0;
    return 0;
  }

  // vy of our body at height y (vy is not on the wire). From the previous snapshot's height when it
  // is recent: the server integrates vy −= g·dt; y += vy·dt, so after n ticks
  // vy_n = (y_n − y_0)/(n·dt) − g·dt·(n − 1)/2. Otherwise assume rising from a jump.
  vyEstimate(y, k) {
    const prev = this._prevY;
    if (prev && Number.isFinite(k) && k > prev.k && k - prev.k <= 12) {
      const n = k - prev.k;
      return (y - prev.y) / (n * DT) - PLAYER_GRAVITY * DT * (n - 1) / 2;
    }
    const v0 = 3.2 + 0.75 * this.p.vert;
    const d = v0 * v0 - 2 * PLAYER_GRAVITY * y;
    return d > 0 ? Math.sqrt(d) : 0;
  }

  reconcileAction(e, lastSeq) {
    const k = e.animKey | 0, A = e.actSeq | 0, S = e.animSeq | 0;
    const a = this.actState;
    if (a && a.local) {
      if (!a.conf && A === a.seq && lastSeq >= a.seq) {
        a.conf = true; a.sseq = S;
        if (k && k !== a.key) a.key = k;           // same action, server's key: switch, keep the clock
        return;
      }
      if (a.conf && S === a.sseq && A === a.seq) { if (k && k !== a.key) a.key = k; return; }
      if (lastSeq < a.seq) return;                 // the server hasn't processed the press yet
    } else if (a && !a.local && a.seq === A && a.sseq === S && a.key === k) {
      a.u0 = e.animU || 0; a.at = lastSeq;         // same server action: resync its progress
      return;
    }
    // adopt the server's action
    this.actState = k ? { key: k, seq: A, local: false, conf: true, sseq: S, u0: e.animU || 0, at: lastSeq, dur: durOf(k) } : null;
  }

  // Publish the predicted outputs on this.p (window.__hh.pred) for the renderer and the HUD.
  outputs() {
    const p = this.p;
    const a = this.actState;
    const cur = Math.max(this.seq, this.ackSeq);
    if (a) {
      const u = a.u0 + Math.max(0, cur - a.at) * DT / a.dur;
      if (u >= 1 && a.local && a.conf) { p.animU = 1; } else p.animU = Math.min(1, Math.max(0, u));
      p.animKey = a.key; p.actSeq = a.seq;
    } else { p.animKey = 0; p.animU = 0; }
    if (!a && p.mode === 'hipturn' && ANIM.hipturn != null) p.animKey = ANIM.hipturn;
    p.act = keyName(p.animKey);
    p.pstate = Math.max(0, PSTATE.indexOf(p.state));
    if (this.v3) p.flags = (this.serverFlags & ~(LOCO_FLAGS | FEEL_FLAGS)) | locoFlags(p) | feelFlags(p, p.hasBall);
    else p.flags = (this.serverFlags & ~LOCO_FLAGS) | locoFlags(p);
    const sq = p.shot ? p.shot.pressSeq ?? p.shot.seq : 0, sm = p.shot ? p.shot.pressMs ?? p.shot.ms : 0;
    p.shotMs = p.shot ? Math.max(0, Math.round((cur - sq) * FRAME_MS + (FRAME_MS - sm))) : 0;
    p.release = this.release.view();
  }

  // Without roster ratings, learn the speed rating from steady full-stick running (sprint or jog).
  estimateSpeed(e, lastSeq) {
    if (typeof MV.speedProfile !== 'function') return;
    const acked = this.sent.filter((i) => i.seq <= lastSeq).slice(-12);
    if (acked.length < 12 || acked[acked.length - 1].seq !== lastSeq) return;
    const a0 = acked[0];
    if (Math.hypot(a0.mx, a0.mz) < 0.98) return;
    if (!acked.every((i) => i.sprint === a0.sprint && Math.abs(i.mx - a0.mx) < 0.02 && Math.abs(i.mz - a0.mz) < 0.02)) return;
    const sp = Math.hypot(e.vx, e.vz);
    if (sp < 1.5 || (e.flags & FLAG.plant)) return;
    const p = this.p, keep = p.r.speed;
    const sprinting = a0.sprint && e.gas > 0.05;
    p.r.speed = 0; const lo = sprinting ? MV.speedProfile(p, { pace: this.pace }).sprint : MV.speedProfile(p, { pace: this.pace }).jog;
    p.r.speed = 99; const hi = sprinting ? MV.speedProfile(p, { pace: this.pace }).sprint : MV.speedProfile(p, { pace: this.pace }).jog;
    p.r.speed = keep;
    if (hi - lo < 1e-6 || sp > hi * 1.02 || sp < lo * 0.98) return;
    const est = Math.max(0, Math.min(99, ((sp - lo) / (hi - lo)) * 99));
    p.r.speed = Math.round(keep + (est - keep) * 0.5);
  }

  decay(dt) {
    const k = Math.exp(-12 * dt);
    this.err.x *= k; this.err.z *= k;
  }

  // Would a West press now start a timed shot (vs a finish)? Shared shot selection (GP §15.3).
  pressStartsTimed(inp) { return this.side != null && likelyJumper(this.p, this.side, inp); }

  // Release jitter for our own shot (CA-1), the same hash the server uses.
  jitterFor(pressSeq) { return typeof MV.releaseJitter === 'function' ? MV.releaseJitter(this.seed32, this.myId | 0, pressSeq) : 0; }
}

function edgeMsOf(inp, bit) {
  const e = inp && inp.e;
  if (e) for (const x of e) if (x[0] === bit) return Math.max(0, Math.min(16, x[1] | 0));
  return 0;
}

// Wall-clock time (performance.now() base) of a sub-frame edge `ms` inside input frame `inp`: the
// input clock's frame k covers [vt − 16.667, vt) (client/world/input.js).
const nowMs = () => (typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now());
function wallOf(inp, ms) {
  return Number.isFinite(inp && inp.vt) ? inp.vt - FRAME_MS + (ms | 0) : nowMs();
}
const gradeLabelOf = (d, w) => (typeof MV.gradeDelta === 'function' ? MV.gradeDelta(d, w).label : Math.abs(d) <= w / 2 ? 'Pure' : d < 0 ? 'Early' : 'Late');
const tierNameOf = (P) => (Number.isFinite(P) && typeof MV.pressureTierName === 'function' ? MV.pressureTierName(P) : null);

// The Release Bar's clock and the local Clean Release grade (GP §8.3, §8.8, CA-1, A-5).
// - start() on the predicted press frame: t = 0 is the press edge (sub-frame ms), in wall time so the
//   bar moves smoothly between input frames; ideal = the shared ideal without jitter (what the bar
//   draws), idealJ = with the shared release jitter (what the grade uses — the server's ideal).
// - localRelease(holdMs) on the predicted release frame (hold measured from the e/eu edges, exactly
//   the server's releaseMs): grade = shared gradeDelta(holdMs − idealJ, w). With `sync` (Feel Core
//   server, room seed known) this equals the server grade, and the HUD may show it at once.
// - The server's shotstart / sw (live window and Pressure) / release replace local values.
// view() → { active, tMs, ideal, w, grade, pure, ft, kind, d, p, ptier, tier, sync, auto }.
export class ReleaseTimer {
  constructor(clock) { this.clock = typeof clock === 'function' ? clock : nowMs; this.reset(); }
  reset() {
    this.active = false; this.kind = null; this.ft = false; this.pressSeq = -1; this.pressMs = 0; this.t0 = 0;
    this.ideal = 0; this.idealJ = 0; this.jit = 0; this.w = 0; this.P = null; this.grade = null; this.pure = false; this.d = null;
    this.tMs = 0; this.sync = false; this.srv = false; this.auto = false; this.tempo = 1; this.ver = 0;
  }
  start(o) {
    this.reset();
    this.active = true; this.kind = o.kind || 'set'; this.ft = !!o.ft; this.pressSeq = o.pressSeq | 0; this.pressMs = o.pressMs | 0;
    this.t0 = Number.isFinite(o.wall) ? o.wall : this.clock();
    this.ideal = +o.ideal || 0; this.idealJ = Number.isFinite(+o.idealJ) ? +o.idealJ : this.ideal; this.jit = this.idealJ - this.ideal;
    this.w = +o.w || 0; this.P = Number.isFinite(o.P) ? o.P : null; this.sync = !!o.sync; this.v3 = o.v3 !== false; this.ver++;
  }
  cancel() { if (this.active) { this.active = false; this.grade = null; this.d = null; this.ver++; } }
  // holdMs = releaseMs of the press (shared msBetween of the e/eu edges); tempoMul = Swing Shot window ×.
  localRelease(holdMs, auto = false, tempoMul = 1) {
    if (!this.active) return null;
    this.active = false; this.auto = !!auto; this.tempo = tempoMul || 1;
    this.tMs = holdMs;
    const w = this.w * this.tempo;
    this.d = holdMs - this.idealJ;
    this.grade = gradeLabelOf(this.d, w);
    this.pure = this.grade === 'Pure';
    this.ver++;
    return this.view();
  }
  // Server `shotstart` {id, kind, ideal (no jitter), w, seq, p?} for our press.
  onShotStart(e) {
    if (!this.active || this.ft) return;
    if (Number.isFinite(+e.seq) && Math.abs((e.seq | 0) - this.pressSeq) > 2) return;
    if (e.kind) this.kind = e.kind;
    // the event's ideal is rounded to 1 ms: with the room seed known the local one is exact (keep it
    // unless the server picked a different shot)
    if (Number.isFinite(+e.ideal) && !(this.sync && Math.abs(+e.ideal - this.ideal) <= 0.5 + 1e-9)) { this.ideal = +e.ideal; this.idealJ = this.ideal + this.jit; }
    if (Number.isFinite(+e.w) && +e.w > 0) this.w = +e.w;
    if (Number.isFinite(+e.p)) this.P = +e.p;
    this.ver++;
  }
  // Snapshot `sw` [id, ideal, w, P] while the window is live.
  onSw(sw) {
    if (!this.active) return;
    // a server shot without a v3 window reports the v2 meter's numbers in sw: keep ours (C's numbers
    // arrived with shotstart)
    if (this.v3 && +sw[1] === V2_SW[0] && +sw[2] === V2_SW[1]) return;
    // sw[1] = the server shot's ideal (jitter included, rounded). With the room seed known the local
    // ideal is already exact; otherwise adopt it as the jittered ideal.
    if (!this.sync && Number.isFinite(+sw[1]) && +sw[1] > 0) { this.idealJ = +sw[1]; this.ideal = this.idealJ - this.jit; }
    if (Number.isFinite(+sw[2]) && +sw[2] > 0) this.w = +sw[2];
    if (Number.isFinite(+sw[3])) this.P = +sw[3];
  }
  // Server `release` for us: authoritative grade, offset, window and Pressure.
  onRelease(e) {
    this.active = false; this.srv = true;
    if (Number.isFinite(+e.d)) this.d = +e.d;
    if (Number.isFinite(+e.w)) this.w = +e.w;
    if (Number.isFinite(+e.p)) this.P = +e.p;
    this.grade = e.grade || (e.label ? String(e.label).replace(/^Perfect$/i, 'Pure').replace(/^Very\b/i, 'Way') : this.grade);
    this.pure = !!(e.pure || e.perfect || this.grade === 'Pure');
    if (e.kind) this.kind = e.kind;
    this.ft = !!e.ft || this.ft;
    this.ver++;
  }
  view() {
    const t = this.active ? Math.max(0, this.clock() - this.t0) : this.tMs;
    return {
      active: this.active, tMs: t, ideal: this.ideal, w: this.w, grade: this.grade, pure: this.pure, ft: this.ft, kind: this.kind,
      d: this.d, p: this.P, ptier: tierNameOf(this.P), tier: tierNameOf(this.P), sync: this.sync, srv: this.srv, auto: this.auto, ver: this.ver,
    };
  }
}

// v2 frame-counted shot meter (kept until the Release Bar / ReleaseTimer land with Clean Release).
export class ShotMeter {
  constructor() {
    this.active = false; this.frames = 0; this.flashT = 0; this.label = ''; this.good = false; this.ft = false;
    this.prevShoot = false; this.startSeq = 0;
  }

  reset() { this.active = false; this.frames = 0; this.flashT = 0; this.label = ''; this.prevShoot = false; }

  // Called once per 60 Hz input frame, exactly like the server counts shootHold.
  onInputFrame(inp, ctx) {
    const edge = inp.shoot && !this.prevShoot;
    this.prevShoot = inp.shoot;
    if (!this.active) {
      if (edge && (ctx.canShoot || ctx.canFt)) {
        this.active = true; this.frames = 1; this.flashT = 0; this.label = ''; this.good = false;
        this.ft = !!ctx.canFt; this.startSeq = inp.seq;
      }
      return;
    }
    if (inp.shoot) {
      this.frames++;
      if (this.frames >= K.METER_FRAMES * 1.3) this.localRelease();
    } else this.localRelease();
  }

  localRelease() {
    this.active = false;
    const w = this.ft ? K.FT_PERFECT_W : K.METER_PERFECT_W;
    if (gradeRelease && gradeRelease.length >= 2) {
      const g = gradeRelease(this.frames, w);
      this.good = !!g.perfect; this.label = g.label || '';
    } else {
      this.good = Math.abs(this.frames / K.METER_FRAMES - K.METER_SWEET) <= w;
      this.label = '';
    }
    this.flashT = 1.4;
  }

  onRelease(e) {
    this.active = false;
    this.flashT = 1.4;
    this.label = e.label || '';
    this.good = !!(e.perfect || e.pure);
    if (typeof e.m === 'number') this.frames = Math.round(e.m * K.METER_FRAMES);
    this.ft = !!e.ft;
  }

  // Keep the local meter consistent with what the server actually did.
  onServer(state, shootHold, lastSeq, pendingHeld, holding, ftShooter) {
    if (this.active) {
      if (lastSeq >= this.startSeq + 3 && !(state === 'shoot' || state === 'ft' || state === 'recover')) this.active = false;
      return;
    }
    if (this.flashT > 0 || !holding || !(shootHold > 0)) return;
    if (state === 'shoot' || (state === 'ft' && ftShooter)) {
      this.active = true; this.ft = state === 'ft'; this.frames = shootHold + pendingHeld; this.flashT = 0; this.label = '';
      this.startSeq = lastSeq;
    }
  }

  tick(dt) { if (this.flashT > 0) this.flashT = Math.max(0, this.flashT - dt); }

  view() { return { active: this.active, frames: this.frames, flashT: this.flashT, label: this.label, good: this.good, ft: this.ft }; }
}

// Would pressing shoot right now start a metered shot (jumper/step-back/hook) rather than a finish?
export function likelyJumper(p, side, inp) {
  const hx = attackX(side);
  if (shotType) return hasMeter(shotType(p.x, p.z, p.vx, p.vz, inp ? inp.mx : 0, inp ? inp.mz : 0, hx, !!(inp && (inp.bits ?? inp.b) & PAD.lt)));
  const d = Math.hypot(p.x - hx, p.z);
  const sp = Math.hypot(p.vx, p.vz);
  const toward = sp > 0.1 ? ((hx - p.x) * p.vx - p.z * p.vz) / (d * sp) : 0;
  return !(d < 3.0 && sp > 1.5 && toward > 0.3);
}

// Contract name (§5.8): the same test, shared shot selection.
export const pressStartsTimed = (pred, side, inp) => likelyJumper(pred, side, inp);
