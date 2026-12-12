// Authoritative 5-on-5 simulation for one room. Fixed 60 Hz tick, snapshots at SNAPSHOT_HZ.
import {
  COURT, RIM, BOARD, KEY, BALL_R, GRAVITY, PLAYER_GRAVITY, DT, TICK_HZ, SNAPSHOT_HZ, FT_LINE_X,
  METER_FRAMES, METER_SWEET, METER_PERFECT_W, FT_PERFECT_W, METER_MAX, JUMP_FRAME, STEPBACK_FRAMES,
  QUARTERS, QUARTER_SECONDS, OT_SECONDS, SHOT_CLOCK, SHOT_CLOCK_OREB, TEAM_SIZE, BONUS_FOULS,
  TEAMS, ROLES, PSTATE, ACTIONS, ACTION_DUR, BSTATE, attackX, isThree,
  PAD, PAD_MASK, PAD_ICONS, FLAG, ANIM, DEFAULT_TIER, LEGACY_DIFFICULTY_TIER, TIERS, encodeRow, animKeyFor,
  GP, MOVES, SHOTS, ROSTER_SIZE, TIMEOUTS, HOLD, INBOUND_MIN_MS,
} from '../shared/constants.js';
import * as K from '../shared/constants.js';
// Namespace imports: the v3 shared sim (package A) and the Sideline Mind (package D) land while this
// file is live, so every v3 entry point is looked up at call time and falls back to the v2 path when
// it is missing (V3_DESIGN §6 rule 3). A named import of a missing export would fail to link.
import * as MV from '../shared/movement.js';
import * as AI from './bots.js';
// Outcome resolvers (package C, V3_DESIGN §5.9): every v2 resolver method below delegates here.
import * as SIM from './sim/index.js';
import { generateRoster } from './roster.js';

const { stepMovement: stepMovementV2, speedMulFor, isLockedState, shotType, gradeRelease, mulberry32, hash32 } = MV;
const fn = (f) => (typeof f === 'function' ? f : null);
// AI hooks (H1–H18, V3_DESIGN §5.9): looked up on the live namespace at call time, so a hook package
// D hasn't shipped (or renamed mid-edit) degrades to the fallback instead of breaking the room.
const hook = (name) => (typeof AI[name] === 'function' ? AI[name] : null);
const NO_INPUT = Object.freeze({ mx: 0, mz: 0, rx: 0, rz: 0, b: 0 });
const sgnSide = (side) => (side === 0 ? 1 : -1);
// W(side, along, lat): a point `along` metres from the attacked rim toward half court (bots.js W).
const W = (side, along, lat) => (hook('W') ? AI.W(side, along, lat) : { x: attackX(side) - sgnSide(side) * along, z: lat });
const DEFAULT_PROFILE = (tier) => ({ tier, name: TIERS[tier], teammate: false, shotMul: 1, ftMul: 1, blockMul: 1, stealSuccess: 1, intercept: 1 });
// Package A's Truestep sim is present when the v3 locomotion exports exist (V3_DESIGN §5.4).
const SIM_V3 = typeof MV.speedProfile === 'function' && typeof MV.yawRate === 'function' && typeof MV.gasStep === 'function';
const LOCO_EV = MV.LOCO_EV || { plant: 1, burst: 2, stanceOn: 4, stanceOff: 8, hipturn: 16, launch: 32 };
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const lerp = (a, b, t) => a + (b - a) * t;
const r2 = (v) => Math.round(v * 100) / 100;
const r1 = (v) => Math.round(v * 10) / 10;
const wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a));
// A frame with no buttons and both sticks at rest (idle seat detection).
const restInput = (inp) => !inp || ((((inp.b | 0) & PAD_MASK) === 0) && Math.abs(inp.mx || 0) < 0.05 && Math.abs(inp.mz || 0) < 0.05
  && Math.abs(inp.rx || 0) < 0.05 && Math.abs(inp.rz || 0) < 0.05);
const ACT = Object.fromEntries(ACTIONS.map((a, i) => [a, i]));
const FRAME_MS = 1000 / TICK_HZ;
const msBetweenB = (sa, ma, sb, mb) => (sb - sa) * FRAME_MS + ((mb | 0) - (ma | 0));
// stat array layout (matches the 'stats' message; tov appended at 13 in v3)
const S = { PTS: 0, REB: 1, AST: 2, STL: 3, BLK: 4, FGM: 5, FGA: 6, TPM: 7, TPA: 8, FTM: 9, FTA: 10, PF: 11, MIN: 12, TOV: 13 };
const STAT_N = 14;
const NO_PICK = new Set(['shoot', 'drive', 'stumble', 'inbound', 'ft', 'freeze', 'stagger', 'charge']);
// Input pacing. Each seat earns one input credit per server tick (banked up to INPUT_BANK while it
// is starved, so a lag spike can be caught up 1:1; only INPUT_JITTER in dead-ball phases) and
// spends one per applied input, so a client can never average more than 60 applied inputs/s
// however fast it sends. INPUT_BACKLOG bounds the queue
// a client can build ahead of the server clock; older surplus inputs are folded into the next kept
// one (button bits OR'd so presses are never lost). INPUT_HARD caps memory between two ticks.
const INPUT_BANK = 30, INPUT_JITTER = 4, INPUT_BACKLOG = 6, INPUT_HARD = 64;
// A ball resting on the rim (e.g. wedged between the back iron and the glass) is knocked loose
// after this long so play can't freeze.
const RIM_STUCK_T = 0.5;
// Timing-critical PAD bits whose edges carry sub-frame ms (GP §3.4).
const TIMING_BITS = PAD.shoot | PAD.lob | PAD.pass | PAD.bounce | PAD.lt;
const EDGE_MAX = 8;                     // most edges one frame can carry
// Context gestures (GP §3.2, R10). All ESTIMATED except where GP cites a source.
const GEST = {
  SKIP_HOLD_MS: 250,        // South held → skip pass (wave 4 Dish System); kept for the timer
  LB_HOLD_MS: 200,          // LB held → auto Screen Call
  LB_TAGS_S: 2.0,           // LB tap → Tags shown; 1–4 inside this picks the screener
  DOUBLE_TAP_MS: 250,       // North / East double-tap
  HANDS_HIGH_MS: 220,       // RS held → Hands High
  RS_HOLD: 0.5,             // |RS| counted as "held"
  RS_FLICK: 0.85, RS_REST: 0.3, // v2 flick detector (until the shared HandleStick lands)
  SCREEN_BRUSH_S: 0.6,      // East tap off the ball → brush screen this long
  PLANT_MAX_S: 3.0,         // Plant (take charge) can be held this long
};
// Hold kinds on the wire (snapshot hw): index into this list (V3_DESIGN §5.5).
export const HOLD_WHY = ['replay', 'timeout', 'pregame', 'half'];
const QUARTER_BREAK_S = 7;
// {t:'coach'} (CA-5): allowed call values per key, and messages per second per seat.
const COACH_RATE = 4;
const COACH_CALLS = Object.freeze({
  cover: ['sink', 'chase', 'duck', 'flip', 'show', 'jumpout', 'swarm', 'push'],
  press: ['sag', 'neutral', 'press', 'hound'],
  help: ['full', 'norotate', 'stay'],
  shape: ['man', '2-3', '3-2', 'press'],
});
const SUB_CHECKIN_S = 1.0;   // Check-In Cut delay added to the dead ball (AI H12)
// Idle seat autopilot (Wave 2 carry-over): a human seat that sends nothing but rest frames (or nothing
// at all) for this long is driven by the Sideline Mind until any real input arrives. ESTIMATED
const IDLE_BALL_S = 6.0, IDLE_OFF_S = 10.0;
// CA-13 drift check: a claimed press→release time this far from the server's arrival delta is graded
// Way Late and logged.
const DRIFT_MS = 250;
// v2 frame meter in ms (the fallback grade while package C's Clean Release hasn't landed): the sweet
// frame's end-of-frame time, the take-off frame and the hold cap.
const V2_IDEAL_MS = (METER_SWEET * METER_FRAMES - 1) * (1000 / TICK_HZ);
const V2_TAKEOFF_MS = (JUMP_FRAME - 1) * (1000 / TICK_HZ);

// Room settings (V3_DESIGN §5.5, AI H2). difficulty = Mindset tier 0..5 (TIERS, default Varsity). A
// legacy (v2) client sends the old 0..3 scale; opts.legacy maps it through LEGACY_DIFFICULTY_TIER
// (R1). seed = optional integer for the seeded room RNG (index.js only forwards it when AI_TEST=1).
export const RULE_KEYS = ['eight', 'backcourt', 'three', 'goaltend', 'def3'];
export function normalizeSettings(s = {}, opts = {}) {
  if (!s || typeof s !== 'object') s = {};
  const n = TEAMS.length;
  const idx = (v, d) => { const k = Math.floor(Number(v)); return Number.isFinite(k) ? ((k % n) + n) % n : d; };
  const home = idx(s.home, 0);
  let away = idx(s.away, 1);
  if (away === home) away = (home + 1) % n;
  const q = Math.round(Number(s.quarter));
  const quarter = Number.isFinite(q) && q > 0 ? clamp(q, 60, 720) : QUARTER_SECONDS;
  const dv = Math.round(Number(s.difficulty));
  let difficulty = DEFAULT_TIER;
  if (Number.isFinite(dv)) difficulty = opts.legacy ? LEGACY_DIFFICULTY_TIER[clamp(dv, 0, 3)] : clamp(dv, 0, TIERS.length - 1);
  const pv = Math.round(Number(s.pace));
  const pace = Number.isFinite(pv) ? clamp(pv, 0, 100) : GP.PACE.DEFAULT;
  const rules = {};
  const rs = s.rules && typeof s.rules === 'object' ? s.rules : {};
  for (const k of RULE_KEYS) rules[k] = typeof rs[k] === 'boolean' ? rs[k] : true;
  const subs = s.subs === 'off' ? 'off' : 'auto';
  const fatigue = typeof s.fatigue === 'boolean' ? s.fatigue : true;
  const out = { home, away, quarter, difficulty, pace, rules, subs, fatigue };
  const sd = Number(s.seed);
  if (s.seed != null && Number.isSafeInteger(sd)) out.seed = sd >>> 0;
  return out;
}

// Per-seat preferences (R25, CA-7). Unknown keys are dropped; missing keys keep `base` (or the
// default). meter is per family {jumper, finish, ft}; the legacy strings still parse.
const METER_ON = Object.freeze({ jumper: 'on', finish: 'on', ft: 'on' });
const PREF_DEFAULTS = Object.freeze({
  meter: METER_ON, feedback: 'simple', stickShot: false, stanceAssist: GP.STANCE.ASSIST_DEFAULT, holdAssist: 40,
  autoSwap: false, reel: 1, scenes: 'full', clutter: 'clean',
});
const CLUTTER = ['clean', 'standard', 'full', 'competitive', 'cinematic'];
function parseMeter(m, base) {
  if (m === 'on') return { ...METER_ON };
  if (m === 'off') return { jumper: 'off', finish: 'off', ft: 'off' };
  if (m === 'ft-only') return { jumper: 'off', finish: 'off', ft: 'on' };
  if (m && typeof m === 'object') {
    const o = { ...base };
    for (const k of ['jumper', 'finish', 'ft']) if (m[k] === 'on' || m[k] === 'off') o[k] = m[k];
    return o;
  }
  return { ...base };
}
export function sanitizePrefs(src = {}, base = PREF_DEFAULTS) {
  const o = { ...PREF_DEFAULTS, ...base };
  o.meter = parseMeter(undefined, base && base.meter ? base.meter : METER_ON);
  if (!src || typeof src !== 'object') return o;
  o.meter = parseMeter(src.meter, o.meter);
  if (['off', 'mine', 'simple', 'full'].includes(src.feedback)) o.feedback = src.feedback;
  if (typeof src.stickShot === 'boolean') o.stickShot = src.stickShot;
  if (typeof src.autoSwap === 'boolean') o.autoSwap = src.autoSwap;
  for (const k of ['stanceAssist', 'holdAssist']) { const v = Number(src[k]); if (Number.isFinite(v)) o[k] = clamp(Math.round(v), 0, 100); }
  if (src.reel === 0 || src.reel === 1 || src.reel === 2) o.reel = src.reel;
  if (src.scenes === 'full' || src.scenes === 'quick') o.scenes = src.scenes;
  if (CLUTTER.includes(src.clutter)) o.clutter = src.clutter;
  return o;
}
// Legacy (v2) clients send no prefs: their seats get the quick scenes so the room never waits on a
// show that client can't play.
export const LEGACY_PREFS = Object.freeze({ ...PREF_DEFAULTS, scenes: 'quick' });

// Sanitize one edge list ([[bit, ms], ...]) against the bit transitions it claims (GP §3.4, §15.1):
// a single timing bit, ms clamped to an int in [0, 16], and only bits whose state really changed.
// `changed(bit)` says whether that bit transitioned for this list. First edge per bit wins.
function sanitizeEdges(list, changed) {
  if (!Array.isArray(list) || !list.length) return null;
  let out = null, seen = 0;
  for (let i = 0; i < list.length && i < EDGE_MAX * 2; i++) {
    const e = list[i];
    if (!Array.isArray(e) || e.length < 2) continue;
    const bit = e[0] | 0;
    if (!bit || (bit & (bit - 1)) || !(bit & TIMING_BITS) || (seen & bit) || !changed(bit)) continue;
    const ms = clamp(Math.round(Number(e[1]) || 0), 0, 16);
    seen |= bit;
    (out || (out = [])).push([bit, ms]);
    if (out.length >= EDGE_MAX) break;
  }
  return out;
}

// Ratings used by gameplay (GP §4, R23). The shared deriveRatings (package A) is used when it is
// there; this mirrors its fallback table so a v2 roster still plays.
function deriveRatingsLocal(r, height, vert01) {
  const t = clamp((height - 1.85) / 0.35, 0, 1);
  const ovr = r.ovr ?? 75, speed = r.speed ?? 75, def = r.def ?? 75, dunk = r.dunk ?? 75, mid = r.mid ?? 75, three = r.three ?? 75;
  const o = { ...r };
  const put = (k, v) => { if (o[k] == null || !Number.isFinite(o[k])) o[k] = Math.round(v); };
  put('hnd', clamp(ovr + 18 - 40 * t + 0.2 * (speed - 70), 35, 99));
  put('str', clamp(45 + 45 * t + 0.15 * (dunk - 70), 30, 99));
  put('lat', clamp(0.6 * speed + 0.4 * def - 8 * t, 30, 99));
  put('stl', clamp(def + 6 - 18 * t, 30, 99));
  put('blk', clamp(def - 10 + 30 * t, 25, 99));
  put('pas', clamp(ovr + 10 - 30 * t, 35, 99));
  put('vert', clamp((vert01 ?? clamp((dunk * 0.6 + speed * 0.4) / 100, 0.3, 1)) * 99, 0, 99));
  put('sta', clamp(70 + 0.2 * (ovr - 70), 50, 95));
  put('ft', 0.65 * mid + 0.35 * three);
  if (o.kg == null) o.kg = Math.round(85 + 100 * (height - 1.85));
  return o;
}
const V2_RATINGS = ['ovr', 'three', 'mid', 'close', 'dunk', 'speed', 'def', 'reb'];
const V3_RATINGS = ['hnd', 'str', 'lat', 'stl', 'blk', 'pas', 'vert', 'sta', 'ft'];

export class Game {
  constructor(id, emit, settings, opts = {}) {
    this.id = id;
    this.emit = emit;
    this.settings = normalizeSettings(settings, opts);
    // Seeded room RNG (AI H1): every random draw in the sim and the bots goes through g.rng().
    this.seed = this.settings.seed ?? ((Date.now() ^ hash32(id)) >>> 0);
    this.rng = mulberry32(this.seed);
    this.tickN = 0;
    this.seats = [];
    this.seatSeq = 0;
    this.timers = [];
    this.players = [];
    for (let side = 0; side < 2; side++) for (let slot = 0; slot < TEAM_SIZE; slot++) this.players.push(this.makeBody(side, slot));
    this.bodies = this.players; // Resolver API name (V3_DESIGN §5.9)
    this.byIdMap = new Map(this.players.map((p) => [p.id, p]));
    this.persons = new Map(); // pid → person (identity, ratings, stats, energy); bodies 1..10 wear them
    this.bench = [[], []];    // pids off the court, per side
    this.applyRosters();
    this.ball = {
      x: 0, y: 1, z: 0, vx: 0, vy: 0, vz: 0, state: 'dead', owner: 0, flightT: 0, rimTouched: false, boardTouched: false,
      lastSide: -1, lastId: 0, pass: null, blockChecked: new Set(), noPickId: 0, noPickT: 0, bounceT: 0,
    };
    this.statsT = 0;
    this.rosterDirty = false;
    this.hold = null;
    this.newGame();
  }

  // ------------------------------------------------------------------ bodies & roster
  // Body fields follow GP §14.3. v2 fields the bots still read (stamina, shootHold, post, jumper,
  // drive, move) are kept: stamina mirrors gas.
  makeBody(side, slot) {
    return {
      id: side * TEAM_SIZE + slot + 1, side, slot, role: ROLES[slot].role, pid: side * 100 + slot, lefty: false,
      name: '', number: 0, height: ROLES[slot].height, skin: 0, hair: 0, beard: false, acc: 0,
      r: deriveRatingsLocal({ ovr: 75, three: 75, mid: 75, close: 75, dunk: 75, speed: 75, def: 75, reb: 75 }, ROLES[slot].height),
      // locomotion (Truestep sim, GP §5.1)
      x: 0, z: 0, y: 0, vx: 0, vz: 0, vy: 0, spd: 0, hdg: 0, facing: 0, mode: 'run', plantT: 0, launchT: 0, boostT: 0,
      stamina: 1, speedMul: 1, locked: false, hasBall: false, post: false,
      // actions
      state: 'free', act: 0, actT: 0, actDur: 1, actU0: 0, actU: 0, actManual: false, actLoop: false, akey: 0,
      shootHold: 0, jumper: null, drive: null, move: null, stumbleT: 0, script: null,
      stealCd: 0, moveCd: 0, jumpCd: 0, stealPressT: 0, foulCd: 0,
      // ball hand and dribble (GP §7.1)
      hand: 'R', dribble: 'live', dribT: 0,
      // defense (GP §11)
      stance: false, quick: false, hands: 0, setFeetT: 0, deny: false, help: false, holdGround: null, chargeT: 0,
      screenAngle: 0, rsHoldT: 0,
      // energy (R4) and burst (GP §6.2)
      gas: 1, tank: 1, burst: GP.BURST.MAX, breakawayTimes: [],
      // timed action press (GP §3.4): input seq + sub-frame ms of the West down edge (pressAt =
      // arrival tick for CA-13, pressTick = a bot press); rel = the release it was graded with;
      // shot = the shared jumper timeline (package A), jumper = the Clean Release grade (package C)
      press: null, shotMs: 0, pressAt: null, pressTick: false, rel: null, shot: null, shotFrom: 'live',
      // Feel Core (shared/handle.js): Handle Stick, running move + buffer, pump fake, Arm Bar, the
      // post-Freeze slow tail
      stick: null, mv: null, mvBuf: null, mvLast: null, fake: null, fakeEndS: null, ltDown: null,
      armbar: false, slowT: 0, slowMul: 1, sizeupTicks: null, bounceT: 0,
      ctrl: null, ai: hook('newAI') ? AI.newAI() : {}, st: new Array(STAT_N).fill(0),
      // row v3: animSeq bumps on each new action, actSeq = input seq that started it
      animSeq: 0, actSeq: 0, sprintHeld: false,
    };
  }

  // Person record from a roster entry (R23): identity, ratings (+ deriveRatings), energy, stats.
  makePerson(side, index, r) {
    const pid = Number.isInteger(r.pid) ? r.pid : side * 100 + index;
    const role = r.role || ROLES[Math.min(index, ROLES.length - 1)].role;
    const height = r.height || ROLES[Math.min(index, ROLES.length - 1)].height;
    const base = { ...(r.ratings || {}) };
    const vert01 = Number.isFinite(base.vert) ? base.vert / 99 : clamp(((base.dunk ?? 75) * 0.6 + (base.speed ?? 75) * 0.4) / 100, 0.3, 1);
    const derive = fn(MV.deriveRatings);
    let ratings = derive ? derive(base, height) : null;
    if (!ratings || typeof ratings !== 'object') ratings = deriveRatingsLocal(base, height, vert01);
    else ratings = deriveRatingsLocal({ ...base, ...ratings }, height, vert01);
    const lefty = typeof r.lefty === 'boolean' ? r.lefty : (hash32(`${side}:${r.name}`) % 100) < 15;
    return {
      pid, side, index, role, name: r.name || 'Player', number: r.number ?? 0, height, skin: r.skin ?? 0, hair: r.hair ?? 0,
      beard: !!r.beard, acc: r.acc ?? 0, lefty, r: ratings, vert: clamp(ratings.vert / 99, 0.3, 1),
      st: new Array(STAT_N).fill(0), tank: 1, gas: 1, out: false,
    };
  }

  // Copy a person's identity onto a body (start of game, and substitutions, AI H12).
  wear(p, person) {
    Object.assign(p, {
      pid: person.pid, name: person.name, number: person.number, height: person.height, skin: person.skin, hair: person.hair,
      beard: person.beard, acc: person.acc, lefty: person.lefty, r: person.r, vert: person.vert, st: person.st,
      tank: person.tank, gas: Math.min(person.gas, person.tank),
    });
    p.stamina = p.gas;
    p.hand = person.lefty ? 'L' : 'R';
  }

  // Save a body's live energy back into its person before it leaves the court.
  unwear(p) {
    const person = this.persons.get(p.pid);
    if (person) { person.tank = p.tank; person.gas = p.gas; }
    return person;
  }

  applyRosters() {
    this.persons.clear();
    for (let side = 0; side < 2; side++) {
      const roster = generateRoster(side === 0 ? this.settings.home : this.settings.away) || [];
      const list = roster.slice(0, ROSTER_SIZE).map((r, i) => this.makePerson(side, i, r));
      for (const person of list) this.persons.set(person.pid, person);
      // starters: the first TEAM_SIZE entries in slot order; the rest are the bench
      for (const p of this.players) if (p.side === side && list[p.slot]) this.wear(p, list[p.slot]);
      this.bench[side] = list.slice(TEAM_SIZE).map((x) => x.pid);
    }
  }

  byId(id) { return this.byIdMap.get(id); }
  handler() { return this.ball.state === 'held' ? this.byId(this.ball.owner) : null; }
  handTop(p) { return p.y + p.height * 1.33 + 0.12; }
  manOf(p) { return hook('matchOf') ? AI.matchOf(this, p) : null; }
  rand(a, b) { return a + this.rng() * (b - a); }
  // A seat on autopilot is driven by the Sideline Mind: it counts as a bot for tiers, rolls and the AI.
  isHuman(p) { return !!p.ctrl && !p.ctrl.auto; }
  nearestDefender(p) {
    let best = null, bd = 1e9;
    for (const o of this.players) {
      if (o.side === p.side) continue;
      const d = Math.hypot(o.x - p.x, o.z - p.z);
      if (d < bd) { bd = d; best = o; }
    }
    return best;
  }
  // Mindset profile driving side's bots (AI §5.1, H6): the room tier, or Teammate on a human's team.
  profileFor(side) { return (hook('profileFor') && AI.profileFor(this, side)) || DEFAULT_PROFILE(this.settings.difficulty); }
  tierOf(side) { return this.profileFor(side).tier; }
  prefsOf(p) { return p && p.ctrl && p.ctrl.prefs ? p.ctrl.prefs : PREF_DEFAULTS; }
  paceMul() { return GP.PACE.BASE + GP.PACE.K * this.settings.pace; }

  personMsg(person, onCourt) {
    return {
      pid: person.pid, side: person.side, name: person.name, number: person.number, role: person.role, height: person.height,
      skin: person.skin, hair: person.hair, beard: person.beard, acc: person.acc, lefty: person.lefty,
      ratings: { ...person.r }, energy: Math.round(100 * (onCourt ? onCourt.tank : person.tank)), out: !!person.out,
    };
  }
  rosterMsg() {
    const bench = [];
    for (let side = 0; side < 2; side++) for (const pid of this.bench[side]) { const q = this.persons.get(pid); if (q) bench.push(this.personMsg(q, null)); }
    return {
      t: 'roster', teams: [this.settings.home, this.settings.away],
      players: this.players.map((p) => ({
        id: p.id, pid: p.pid, side: p.side, slot: p.slot, name: p.name, human: !!p.ctrl, ctrl: !!p.ctrl,
        pname: p.ctrl ? p.ctrl.name : null, lock: p.ctrl ? p.ctrl.lock : false,
        role: p.role, number: p.number, height: p.height, skin: p.skin, hair: p.hair, beard: p.beard, acc: p.acc, lefty: p.lefty,
        ratings: { ...p.r }, energy: Math.round(100 * p.tank),
      })),
      bench,
    };
  }
  sendRoster() { this.rosterDirty = false; this.emit(this.rosterMsg()); }
  // Stats keyed by pid, bench included (§5.5): [pts,reb,ast,stl,blk,fgm,fga,tpm,tpa,ftm,fta,pf,min,tov].
  statsMsg() {
    const players = {};
    for (const person of this.persons.values()) { const a = person.st.slice(); a[S.MIN] = r1(a[S.MIN] / 60); players[person.pid] = a; }
    return { t: 'stats', players };
  }
  sendStats() { this.statsDirty = false; this.statsT = 0; this.emit(this.statsMsg()); }
  welcomeMsg(seat) {
    const { home, away, quarter, difficulty, pace, rules, subs, fatigue } = this.settings;
    const settings = { home, away, quarter, difficulty, pace, rules: { ...rules }, subs, fatigue, seed32: this.seed32 };
    if (this.settings.seed != null) settings.seed = this.settings.seed;
    return { t: 'welcome', you: seat ? seat.body.id : null, room: this.id, settings, prefs: seat ? seat.prefs : null };
  }

  // Broadcast an event, or send it only to the seat controlling body `seatOnly` (seat-only events,
  // §5.5). Every event also feeds the AI tap (H7).
  event(e, seatOnly) {
    const msg = { t: 'ev', ...e };
    if (seatOnly) {
      const body = typeof seatOnly === 'object' ? seatOnly : this.byId(seatOnly);
      if (body && body.ctrl) this.sendTo(body.ctrl, msg);
    } else this.emit(msg);
    if (hook('onEvent')) AI.onEvent(this, e);
  }
  later(sec, f, tag) { this.timers.push({ t: sec, fn: f, tag }); }
  hasTimer(tag) { return this.timers.some((t) => t.tag === tag); }
  sendTo(seat, msg) {
    const c = seat.conn;
    if (!c) return;
    if (c.readyState !== undefined && c.readyState !== 1) return;
    try { c.send(JSON.stringify(msg)); } catch { /* socket closing */ }
  }
  stat(p, k, n = 1) { if (p) { p.st[k] += n; this.statsDirty = true; } }
  // One-off gas cost (GP §6.1 table): the shared gasSpend scales it by stamina; gas mirrors into stamina.
  // The GP.GAS table writes drains as negative rates (JUMP −0.03) while GP.WALL / STONEWALL_FX list
  // positive costs, so the cost is taken by magnitude: a one-off spend never adds gas.
  spendGas(p, amount) {
    const cost = Math.abs(Number(amount) || 0);
    if (!cost) return;
    if (fn(MV.gasSpend)) MV.gasSpend(p, cost);
    else { p.gas = clamp((p.gas ?? 1) - cost, 0, p.tank ?? 1); }
    p.stamina = p.gas;
  }
  // Resolver API (§5.9): add to a person's stat column by pid.
  statAdd(pid, col, n = 1) { const q = this.persons.get(pid); if (q) { q.st[col] += n; this.statsDirty = true; } }

  // ------------------------------------------------------------------ seats
  addHuman(conn, name, teamPref, lock, prefs) {
    const count = (s) => this.seats.filter((x) => x.side === s).length;
    let side = teamPref === 0 || teamPref === 1 ? teamPref : (count(0) <= count(1) ? 0 : 1);
    if (count(side) >= TEAM_SIZE) side = 1 - side;
    if (count(side) >= TEAM_SIZE) return null;
    const h = this.handler();
    let body = !lock && h && h.side === side && !h.ctrl ? h : null;
    if (!body) body = this.players.filter((p) => p.side === side && !p.ctrl).sort((a, b) => a.slot - b.slot)[0];
    if (!body) return null;
    const seat = {
      id: ++this.seatSeq, conn, name, lock: !!lock, side, body: null, queue: [], last: { seq: 0, mx: 0, mz: 0, rx: 0, rz: 0, b: 0, e: null, eu: null },
      lastSeq: 0, curSeq: 0, recvSeq: 0, recvB: 0, budget: 0, prev: 0, rsArmed: true, starve: 0, tickDone: -1,
      prefs: sanitizePrefs(prefs && typeof prefs === 'object' ? prefs : {}, prefs && typeof prefs === 'object' ? PREF_DEFAULTS : LEGACY_PREFS),
      g: { down: {}, lastTap: {}, tagsUntil: -1 }, skip: false, coachT: [],
    };
    this.seats.push(seat);
    this.attach(seat, body);
    this.event({ k: 'join', name, team: side });
    this.sendRoster();
    return seat;
  }

  removeHuman(seat) {
    const i = this.seats.indexOf(seat);
    if (i < 0) return;
    this.seats.splice(i, 1);
    if (seat.body) { seat.body.ctrl = null; seat.body.ai.prev = 0; seat.body.ai.plan = null; }
    seat.body = null;
    this.event({ k: 'leave', name: seat.name });
    this.sendRoster();
  }

  attach(seat, body) {
    if (seat.body) seat.body.ctrl = null;
    body.ctrl = seat;
    seat.body = body;
  }

  setControl(seat, body) {
    if (!seat || !body || body.ctrl || seat.body === body || body.side !== seat.side) return false;
    const old = seat.body;
    this.attach(seat, body);
    if (old) { old.ai.prev = 0; old.ai.plan = null; }
    body.ai.plan = null;
    this.sendTo(seat, { t: 'control', you: body.id });
    this.event({ k: 'control', id: body.id, name: seat.name });
    this.rosterDirty = true;
    return true;
  }

  switchDefense(seat) {
    if (seat.lock) return;
    const b = this.ball;
    const h = this.handler();
    if (h && h.side === seat.side) return;           // only off the ball / on defence
    if (b.state === 'pass' && this.byId(b.pass.to).side === seat.side) return;
    let best = null, bd = 1e9;
    for (const p of this.players) {
      if (p.side !== seat.side || p.ctrl || p === seat.body) continue;
      const d = Math.hypot(p.x - b.x, p.z - b.z);
      if (d < bd) { bd = d; best = p; }
    }
    if (best) this.setControl(seat, best);
  }

  // On a possession change, an unlocked human on the new offence takes over the ball handler.
  seatToHandler(side) {
    const h = this.handler();
    if (!h || h.side !== side || h.ctrl) return;
    let best = null, bd = 1e9;
    for (const s of this.seats) {
      if (s.side !== side || s.lock) continue;
      const d = Math.hypot(s.body.x - h.x, s.body.z - h.z);
      if (d < bd) { bd = d; best = s; }
    }
    if (best) this.setControl(best, h);
  }

  // Seat preferences changed mid-game ({t:'prefs'}, R25).
  setPrefs(seat, src) { if (seat) seat.prefs = sanitizePrefs(src, seat.prefs); }

  // v3 input frame (§5.5): {t:'in', s, mx, mz, rx, rz, b, e?, eu?}. Sticks are clamped to [-1, 1] and
  // quantized to 0.05 (the wire step), bits masked with PAD_MASK. `e` = timing-bit edges inside this
  // frame and `eu` = latched up-edges of the previous frame, each [[bit, ms 0..16], ...]; edges for
  // bits whose state didn't change are dropped (GP §3.4, §15.1).
  onInput(seat, msg) {
    if (!seat.body || !msg) return;
    const seq = Number(msg.s);
    if (!Number.isSafeInteger(seq) || seq <= seat.recvSeq) return; // duplicate / replayed / out of order
    seat.recvSeq = seq;
    const q20 = (v) => Math.round(clamp(Number(v) || 0, -1, 1) * 20) / 20;
    const mx = clamp(Number(msg.mx) || 0, -1, 1), mz = clamp(Number(msg.mz) || 0, -1, 1);
    const b = (msg.b | 0) & PAD_MASK;
    const prevB = seat.recvB;
    seat.recvB = b;
    const e = sanitizeEdges(msg.e, (bit) => ((b ^ prevB) & bit) !== 0);
    const eu = sanitizeEdges(msg.eu, (bit) => (prevB & bit) !== 0 && (b & bit) === 0);
    // at = arrival tick (CA-13 drift check only); kd = the Handle Stick is a keyboard (digital, GP §3.3)
    const inp = { seq, mx, mz, rx: q20(msg.rx), rz: q20(msg.rz), b, e, eu, at: this.tickN, kd: msg.kd === true || msg.kd === 1 };
    const q = seat.queue;
    if (q.length >= INPUT_HARD) {
      // flood between two ticks: fold into the newest queued input instead of growing the queue
      this.foldInput(q[q.length - 1], inp, true);
      return;
    }
    q.push(inp);
  }

  // Merge input `d` into `k`: bits OR'd (presses are never lost), the bigger Handle Stick deflection
  // kept, the first edge per bit kept. `newer` = d is the later frame (its sticks and seq win).
  foldInput(k, d, newer) {
    if (newer) { k.seq = d.seq; k.mx = d.mx; k.mz = d.mz; }
    k.b |= d.b;
    if (Math.hypot(d.rx, d.rz) >= Math.hypot(k.rx, k.rz)) { k.rx = d.rx; k.rz = d.rz; }
    for (const key of ['e', 'eu']) {
      if (!d[key]) continue;
      const have = (k[key] || []).reduce((m, x) => m | x[0], 0);
      for (const x of d[key]) if (!(have & x[0])) (k[key] || (k[key] = [])).push(x);
    }
  }

  // Drop the oldest queued inputs down to `keep`, folding them into the first kept one.
  compactQueue(q, keep) {
    if (q.length <= keep) return;
    const drop = q.splice(0, q.length - keep);
    const k = q[0];
    for (const d of drop) this.foldInput(k, d, false);
  }

  // ------------------------------------------------------------------ game flow
  newGame() {
    this.score = [0, 0];
    this.quarter = 1;
    this.clock = this.settings.quarter;
    this.shotClock = SHOT_CLOCK;
    this.poss = -1;
    this.nextPoss = -1;
    this.firstPoss = -1;
    this.tf = [0, 0];
    this.timers = [];
    this.shot = null;
    this.ft = null;
    this.ftPending = null;
    this.ftSpots = null;
    this.inb = null;
    this.assist = null;
    this.deflect = null;
    this.reboundable = false;
    this.tipLive = false;
    this.clockRun = false;
    this.scOff = false;
    this.hold = null;
    this.subQueue = [];
    // per-game release-jitter seed (CA-1), separate from the test-only room seed
    this.seed32 = Math.floor(this.rng() * 4294967296) >>> 0;
    // timeouts left per side (R11), and how many each side used in the last 3:00 of Q4
    this.to = [TIMEOUTS, TIMEOUTS];
    this.toLate = [0, 0];
    // persistent team brains (AI H3); tai[side] aliases tb[side].poss for one release
    const brain = (side) => (hook('createTeamBrain') && AI.createTeamBrain(this, side)) || { poss: {}, timeouts: TIMEOUTS };
    this.tb = [brain(0), brain(1)];
    this.tai = [this.tb[0].poss, this.tb[1].poss];
    this.syncTimeouts();
    // everyone back to full energy and zero stats; the starters take the floor again
    for (const person of this.persons.values()) { person.st.fill(0); person.tank = 1; person.gas = 1; person.out = false; }
    for (let side = 0; side < 2; side++) {
      const list = [...this.persons.values()].filter((q) => q.side === side).sort((a, c) => a.index - c.index);
      for (const p of this.players) if (p.side === side && list[p.slot]) this.wear(p, list[p.slot]);
      this.bench[side] = list.slice(TEAM_SIZE).map((q) => q.pid);
    }
    for (const p of this.players) p.burst = GP.BURST.MAX;
    this.rosterDirty = true;
    this.statsDirty = true;
    this.setupTip();
    this.phase = 'pregame';
    this.phaseT = this.pregameLen();
    this.preT = 0;
  }

  // Seconds of the pregame / halftime holds (§5.4 HOLD, R15, R25): 'quick' if any human asked for the
  // quick scenes (the server uses the quickest across humans). A room with no humans is quick.
  quickScenes() { return !this.seats.length || this.seats.some((s) => !s.prefs || s.prefs.scenes === 'quick'); }
  pregameLen() { return this.quickScenes() ? HOLD.pregameQuick : HOLD.pregameFull; }
  halfLen() { return this.quickScenes() ? HOLD.halfQuick : HOLD.halfFull; }
  syncTimeouts() { if (this.tb) for (let s = 0; s < 2; s++) this.tb[s].timeouts = this.to[s]; }

  resetBody(p, x, z, facing) {
    Object.assign(p, {
      x, z, y: 0, vx: 0, vz: 0, vy: 0, spd: 0, facing: facing ?? p.facing, state: 'free', post: false,
      shootHold: 0, jumper: null, drive: null, move: null, stumbleT: 0, act: 0, actU: 0, actManual: false, actLoop: false, akey: 0,
      mode: 'run', plantT: 0, launchT: 0, boostT: 0, script: null, stance: false, quick: false, hands: 0, setFeetT: 0,
      holdGround: null, chargeT: 0, press: null, shotMs: 0, dribble: 'live', dribT: 0,
      rel: null, shot: null, pressAt: null, pressTick: false, mv: null, mvBuf: null, fake: null, fakeEndS: null, ltDown: null,
      armbar: false, slowT: 0, slowMul: 1, slowSet: null, lock: null, bounceT: 0,
    });
    if (p.stick && typeof p.stick.reset === 'function') p.stick.reset();
    p.hdg = p.facing;
    p.ai.plan = null; p.ai.cut = null; p.ai.screen = false;
  }

  setupTip() {
    const spots = [[-4.2, -3.4], [-4.2, 3.4], [-1.6, -2.2], [-1.6, 2.2], [-0.6, 0]];
    for (const p of this.players) {
      const [x, z] = spots[p.slot];
      const m = p.side === 0 ? 1 : -1;
      this.resetBody(p, x * m, z * m, p.side === 0 ? Math.PI / 2 : -Math.PI / 2);
      p.stamina = p.gas = Math.min(1, p.tank);
    }
    Object.assign(this.ball, { x: 0, y: 1.5, z: 0, vx: 0, vy: 0, vz: 0, state: 'dead', owner: 0, pass: null });
  }

  tipOff() {
    this.phase = 'play';
    this.phaseT = 0;
    this.tipLive = true;
    this.clockRun = false;
    this.poss = -1;
    for (const s of this.seats) s.skip = false;
    Object.assign(this.ball, { x: this.rand(-0.15, 0.15), y: 2.1, z: this.rand(-0.15, 0.15), vx: 0, vy: 6.3, vz: 0, state: 'loose', owner: 0, flightT: 0, lastSide: -1, lastId: 0, rimTouched: false });
    // the two centres jump; tapT = seconds until the ball comes down to tapping height (ANIM X-SRV-10)
    const cs = this.players.filter((p) => p.slot === 4);
    const tapT = r2((6.3 + Math.sqrt(Math.max(0, 6.3 * 6.3 - 2 * GRAVITY * 0.6))) / GRAVITY);
    this.event({ k: 'tip' });
    if (cs.length === 2) this.event({ k: 'jumpball', a: cs[0].id, b: cs[1].id, tapT });
  }

  doTip(p) {
    const b = this.ball;
    const back = -Math.sign(attackX(p.side));
    let best = null, bd = 1e9;
    for (const m of this.players) {
      if (m.side !== p.side || m === p) continue;
      const d = Math.hypot(m.x - (back * 3.5), m.z);
      if (d < bd) { bd = d; best = m; }
    }
    const dx = best.x - b.x, dz = best.z - b.z, dl = Math.hypot(dx, dz) || 1;
    Object.assign(b, { vx: (dx / dl) * 4.8, vz: (dz / dl) * 4.8, vy: 1.2, lastSide: p.side, lastId: p.id });
    this.tipLive = false;
    this.clockRun = true;
    this.startAction(p, 'rebound', 0.4);
  }

  endPeriod() {
    this.event({ k: 'buzzer', q: this.quarter });
    this.timers = [];
    this.clockRun = false;
    this.clock = 0;
    this.shot = null; this.ft = null; this.ftPending = null; this.ftSpots = null; this.inb = null;
    this.tipLive = false; this.reboundable = false;
    const b = this.ball;
    b.state = 'dead'; b.owner = 0; b.pass = null;
    for (const p of this.players) {
      if (p.state !== 'free' && p.state !== 'recover') { p.state = 'free'; p.drive = null; p.move = null; p.jumper = null; p.shootHold = 0; p.actManual = false; }
      p.script = null; p.stance = false; p.quick = false; p.holdGround = null; p.mode = 'run';
      if (p.y > 0 && p.vy === 0) p.vy = -0.1;
    }
    if (this.quarter >= QUARTERS && this.score[0] !== this.score[1]) {
      const winner = this.score[0] > this.score[1] ? 0 : 1;
      this.phase = 'final';
      this.phaseT = 15;
      this.event({ k: 'final', score: [...this.score], winner });
      // staggered celebrations (ANIM X-SRV-10): each winner starts at his own beat
      for (const p of this.players) if (p.side === winner) this.startAction(p, 'celebrate', this.rng() * 0.5);
      this.sendStats();
      return;
    }
    // quarter break / halftime: energy recovery (R4) and the coach's dead ball (subs, H9)
    const half = this.quarter === 2;
    this.restoreTank(half ? GP.TANK.HALF : GP.TANK.QUARTER);
    this.phase = 'break';
    this.phaseT = half ? this.halfLen() : QUARTER_BREAK_S;
    this.deadBallCoach('period', null);
    this.sendStats();
  }

  // Add `amt` (0..1) of long-term energy to every person (optionally one side), capped at 1 (R4).
  restoreTank(amt, side = -1) {
    if (!this.settings.fatigue) return;
    for (const person of this.persons.values()) if (side < 0 || person.side === side) person.tank = Math.min(1, person.tank + amt);
    for (const p of this.players) if (side < 0 || p.side === side) { p.tank = Math.min(1, p.tank + amt); const q = this.persons.get(p.pid); if (q) q.tank = p.tank; }
  }

  startPeriod() {
    this.quarter++;
    this.clock = this.quarter > QUARTERS ? OT_SECONDS : this.settings.quarter;
    this.tf = [0, 0];
    for (const s of this.seats) s.skip = false;
    if (this.quarter > QUARTERS) { this.to[0]++; this.to[1]++; this.syncTimeouts(); } // +1 timeout per OT (R11)
    if (hook('onPeriod')) AI.onPeriod(this);
    if (this.quarter > QUARTERS) {
      this.setupTip();
      this.phase = 'play';
      this.phaseT = 0;
      this.later(1.2, () => this.tipOff(), 'tip');
      return;
    }
    const side = this.quarter === 4 ? this.firstPoss : 1 - this.firstPoss;
    this.placeForPeriod(side < 0 ? 0 : side);
    this.phase = 'play';
    this.phaseT = 0;
    this.setupInbound(side < 0 ? 0 : side, 'base');
  }

  placeForPeriod(side) {
    for (const p of this.players) {
      const off = p.side === side;
      const lat = (p.slot - 2) * 2.6;
      const w = off ? W(side, 17 + (p.slot % 2) * 2, lat) : W(side, 6 + (p.slot % 3), lat * 0.8);
      const f = Math.atan2(attackX(side) - w.x, -w.z * 0.2);
      this.resetBody(p, w.x, w.z, off ? f : wrap(f + Math.PI));
    }
  }

  // kind 'base' (behind the baseline the offence defends), 'side' (sideline spot / nearest baseline)
  // or 'advance' (frontcourt sideline, along 8.6 m from the attacked rim; AI H11, after a late timeout)
  setupInbound(side, kind, spot, scKeep, keepClock) {
    this.inb = null;
    this.ftSpots = null;
    this.nextPoss = -1;
    const s = Math.sign(attackX(side));
    let ix, iz, fx, fz;
    if (kind === 'advance') {
      const zs = spot && spot.z < 0 ? -1 : 1;
      ix = s * (RIM.X - 8.6); iz = zs * (COURT.HALF_W + 0.45); fx = 0; fz = -zs;
    } else if (kind === 'base' || !spot) {
      ix = -s * (COURT.HALF_L + 0.45); iz = (this.rng() < 0.5 ? -1 : 1) * 1.5; fx = s; fz = 0;
    } else if (Math.abs(spot.x) > COURT.HALF_L - 0.3) {
      ix = Math.sign(spot.x) * (COURT.HALF_L + 0.45);
      iz = clamp(spot.z, -(COURT.HALF_W - 1.2), COURT.HALF_W - 1.2);
      if (Math.abs(iz) < 1.4) iz = (iz >= 0 ? 1 : -1) * 1.6;
      fx = -Math.sign(spot.x); fz = 0;
    } else {
      ix = clamp(spot.x, -(COURT.HALF_L - 1), COURT.HALF_L - 1);
      iz = (spot.z >= 0 ? 1 : -1) * (COURT.HALF_W + 0.45);
      fx = 0; fz = -Math.sign(iz);
    }
    const team = this.players.filter((p) => p.side === side);
    let inb = null, bd = 1e9;
    for (const p of team) {
      const d = Math.hypot(p.x - ix, p.z - iz) + (p.slot === 0 ? 6 : 0) + (p.ctrl && !p.ctrl.lock ? 3 : 0);
      if (d < bd) { bd = d; inb = p; }
    }
    this.resetBody(inb, ix, iz, Math.atan2(fx, fz));
    inb.state = 'inbound';
    inb.ai.inbWait = this.rand(0.7, 1.4);
    const recv = team.find((p) => p.slot === 0 && p !== inb) || team.find((p) => p.slot === 1);
    // bring the receiver in from wherever he is (no teleport unless he's far away)
    if (Math.hypot(recv.x - ix, recv.z - iz) > 12) {
      const r = { x: ix + fx * 4, z: iz + fz * 4 + (fx ? 1.5 : 0) };
      this.resetBody(recv, clamp(r.x, -13, 13), clamp(r.z, -7, 7), recv.facing);
    }
    for (const p of this.players) if (p.state === 'stumble' || p.state === 'freeze' || p.state === 'stagger') { p.state = 'free'; p.stumbleT = 0; p.script = null; }
    this.inb = { by: inb.id, recv: recv.id, t: 0, kind };
    const b = this.ball;
    this.shot = null;
    this.reboundable = false;
    this.give(inb, 'inbound');
    this.tai[side].walkUp = kind === 'base';
    this.shotClock = scKeep != null ? clamp(scKeep, 0, SHOT_CLOCK) : SHOT_CLOCK;
    if (!keepClock) this.clockRun = false;
    this.scOff = false;
    b.x = ix + fx * 0.3; b.z = iz + fz * 0.3; b.y = 1.2;
    // human seats: an unlocked seat on the inbounder moves to the receiver (2K-style: you bring it up)
    if (!recv.ctrl) {
      const cand = this.seats.filter((st) => st.side === side && !st.lock)
        .sort((a, c) => (a.body === inb ? -1 : 0) - (c.body === inb ? -1 : 0) || Math.hypot(a.body.x - recv.x, a.body.z - recv.z) - Math.hypot(c.body.x - recv.x, c.body.z - recv.z));
      if (cand.length) this.setControl(cand[0], recv);
    }
  }

  give(p, how) {
    const b = this.ball;
    const newPoss = p.side !== this.poss;
    b.state = 'held'; b.owner = p.id; b.pass = null; b.lastSide = p.side; b.lastId = p.id;
    b.vx = b.vy = b.vz = 0;
    this.lastScoreSide = -1;
    p.ai.holdT = 0; p.ai.plan = null; p.ai.decT = 0;
    // a catch starts in triple threat (GP §7.1) with the ball away from the nearest defender
    p.dribble = how === 'pass' || how === 'inbound' ? 'triple' : 'live';
    p.dribT = 0;
    p.stance = false; p.quick = false; p.holdGround = null; p.deny = false; p.help = false; p.hands = 0;
    if (p.state === 'charge') { p.state = 'free'; p.chargeT = 0; }
    const o = this.nearestDefender(p);
    if (o && how !== 'inbound') {
      const lx = Math.cos(p.facing), lz = -Math.sin(p.facing); // facing-left vector
      p.hand = ((o.x - p.x) * lx + (o.z - p.z) * lz) > 0 ? 'R' : 'L';
    }
    this.scOff = false;
    this.deflect = null;
    if (newPoss) {
      this.poss = p.side;
      this.shotClock = SHOT_CLOCK;
      if (hook('onPossession')) AI.onPossession(this, p.side, how);
      this.assist = null;
      for (const q of this.players) { q.ai.cut = null; q.ai.screen = false; q.burst = GP.BURST.MAX; }
      if (this.firstPoss < 0) this.firstPoss = p.side;
      if (how !== 'inbound') this.seatToHandler(p.side);
    }
    if (how !== 'inbound' && this.phase === 'play' && this.clock > 0) this.clockRun = true;
  }

  // Shot-clock reset without a change of possession (offensive rebound off the rim) refills burst (GP §6.2).
  resetShotClock(v) {
    this.shotClock = v;
    for (const q of this.players) if (q.side === this.poss) q.burst = GP.BURST.MAX;
  }

  deadBall() {
    const b = this.ball;
    b.state = 'dead'; b.owner = 0; b.pass = null;
    this.clockRun = false;
    this.reboundable = false;
    this.inb = null;
    for (const p of this.players) {
      if (p.state === 'inbound') p.state = 'free';
      if (p.state === 'shoot') { p.state = 'free'; p.jumper = null; p.shootHold = 0; p.actManual = false; p.act = 0; }
      if (p.state === 'move') { p.state = 'free'; p.move = null; }
      if (p.state === 'charge') { p.state = 'free'; p.chargeT = 0; }
      p.post = false; p.press = null; p.shotMs = 0;
    }
  }

  // Ball lost to the other side. `by` = the body charged with the turnover (TOV stat), when known.
  turnover(toSide, reason, spot, scKeep, by) {
    const b = this.ball;
    const culprit = by || (b.lastSide === 1 - toSide ? this.byId(b.lastId) : null) || (this.handler() && this.handler().side !== toSide ? this.handler() : null);
    if (culprit && culprit.side !== toSide) this.stat(culprit, S.TOV);
    this.event({ k: 'turnover', reason, team: toSide, id: culprit ? culprit.id : 0 });
    this.deadBall();
    this.shot = null;
    this.nextPoss = toSide;
    this.deadBallCoach('turnover', () => { if (this.phase === 'play') this.setupInbound(toSide, 'side', spot, scKeep); }, 1.2);
  }

  // ------------------------------------------------------------------ dead balls, subs, timeouts (AI H9–H12, H15, R11)
  // At every dead ball the coach (package D) may call a timeout and/or subs (H9). `resume` runs the
  // restart after `delay` s (+ the Check-In Cut when anyone subs). A CPU timeout runs as a hold and
  // the restart waits for it. kind: 'turnover' | 'score' | 'foul' | 'period' | 'timeout'.
  deadBallCoach(kind, resume, delay = 0, protect = null, tag = 'inbound') {
    let plan = null;
    const cdb = fn(AI.coachDeadBall);
    if (cdb) { try { plan = cdb(this, kind); } catch (err) { plan = null; console.error('[ai] coachDeadBall', err); } }
    // queued manual subs ({t:'coach'}, CA-5) first; the coach's own subs only with room subs:'auto'
    const subs = [...this.subQueue];
    this.subQueue = [];
    if (plan && Array.isArray(plan.subs) && this.settings.subs !== 'off') subs.push(...plan.subs);
    subs.push(...this.foulOutSubs(protect));
    let n = 0;
    for (const sub of subs) if (sub && this.substitute(sub.body ?? sub.bodyId ?? sub.id, sub.in ?? sub.pid, protect)) n++;
    const tmo = plan && plan.timeout && kind !== 'period' && kind !== 'timeout' ? plan.timeout : null;
    if (!resume) return;
    const wait = delay + (n ? SUB_CHECKIN_S : 0);
    this.later(wait, resume, tag);
    if (tmo && this.startTimeout(tmo.side, tmo.by || 'cpu', tmo.reason || 'coach')) { /* the pending restart waits out the hold */ }
  }

  // Foul-out (CA-4): any body on the floor with 6+ PF is replaced at this dead ball by the best
  // eligible bench player (same role first). Nobody eligible → he stays (NBA rule).
  foulOutSubs(protect) {
    const out = [];
    for (const p of this.players) {
      if (p.st[S.PF] < GP.RULES.FOUL_OUT || (protect && protect.has && protect.has(p.id))) continue;
      const person = this.persons.get(p.pid);
      if (person && !person.out) { person.out = true; this.event({ k: 'foulout', pid: p.pid, id: p.id }); }
      const cand = this.bench[p.side].map((pid) => this.persons.get(pid)).filter((q) => q && !q.out && !out.some((s) => s.in === q.pid));
      cand.sort((a, c) => ((c.role === p.role) - (a.role === p.role)) || (c.tank - a.tank) || (a.pid - c.pid));
      if (cand.length) out.push({ body: p.id, in: cand[0].pid });
    }
    return out;
  }

  // Substitution (AI H12): the bench person `pid` takes body `bodyId`'s place; the body keeps its id
  // (1..10), slot and position. The outgoing person keeps his stats and energy on the bench. Never
  // subs a human-controlled body or a body in `protect` (e.g. the FT shooter).
  substitute(bodyId, pid, protect) {
    const p = this.byId(bodyId);
    if (!p || p.ctrl || (protect && protect.has && protect.has(p.id))) return false;
    const bench = this.bench[p.side];
    const i = bench.indexOf(pid);
    const incoming = this.persons.get(pid);
    if (i < 0 || !incoming || incoming.out) return false;
    const b = this.ball;
    if (b.state === 'held' && b.owner === p.id && p.state !== 'inbound') return false;
    const outgoing = this.unwear(p);
    bench[i] = p.pid;
    this.wear(p, incoming);
    p.burst = GP.BURST.MAX;
    p.ai.plan = null; p.ai.cut = null;
    this.rosterDirty = true;
    this.event({ k: 'sub', side: p.side, body: p.id, out: outgoing ? outgoing.pid : -1, in: incoming.pid });
    return true;
  }

  // Timeout request from a human seat ({t:'timeout'}, R11): allowed when the seat's team has the ball
  // (held, or the next inbound is theirs, e.g. right after the opponent scored), not during FTs.
  requestTimeout(seat) {
    if (!seat || !seat.body || this.phase !== 'play' || this.hold) return false;
    const side = seat.side, b = this.ball;
    const h = this.handler();
    const own = (h && h.side === side && h.state !== 'shoot' && h.state !== 'drive') || (b.state === 'dead' && this.nextPoss === side);
    if (!own || this.ftBusy()) return false;
    return this.startTimeout(side, 'human', 'request');
  }

  // Timeout as a Dead-Ball Hold (R11, AI H10): 8 s solo / 6 s with 2+ humans, skippable after 3 s.
  // 7 per team, at most 2 in the last 3:00 of Q4, +1 per OT. +25 energy for the whole team. A live
  // ball is killed and inbounded on the sideline at the ball (frontcourt 'advance' late in Q4/OT).
  startTimeout(side, by = 'human', reason = '') {
    if (this.phase !== 'play' || this.hold || this.to[side] <= 0) return false;
    const late = this.quarter >= QUARTERS && this.clock <= 180;
    if (late && this.quarter === QUARTERS && this.toLate[side] >= 2) return false;
    const b = this.ball;
    const h = this.handler();
    const live = !!(h && h.side === side && h.state !== 'inbound');
    const spot = { x: b.x, z: b.z };
    const scKeep = this.shotClock;
    // advance rule (AI §12.4): last 2:00 of Q4/OT after a make, or with the ball in the backcourt
    const backcourt = Math.sign(b.x) !== Math.sign(attackX(side));
    const lastTwo = this.quarter >= QUARTERS && this.clock <= 120;
    const madeBasket = !live && this.lastScoreSide === 1 - side && this.nextPoss === side;
    const advance = lastTwo && (madeBasket || (live && backcourt));
    this.to[side]--;
    if (late && this.quarter === QUARTERS) this.toLate[side]++;
    this.syncTimeouts();
    if (live) {
      this.deadBall();
      this.nextPoss = side;
      this.timers = this.timers.filter((t) => t.tag !== 'inbound');
    }
    this.restoreTank(GP.TANK.TIMEOUT, side);
    const humans = this.seats.length;
    const dur = humans >= 2 ? HOLD.timeoutMulti : HOLD.timeoutSolo;
    const resume = () => {
      if (live || advance) {
        this.timers = this.timers.filter((t) => t.tag !== 'inbound');
        this.setupInbound(side, advance ? 'advance' : 'side', spot, live ? scKeep : null, false);
      }
    };
    this.startHold('timeout', dur, HOLD.timeoutMin, resume, { team: side });
    this.event({ k: 'timeout', side, left: this.to[side], by, reason });
    // the coach's timeout check (adjustments + subs, AI §12.4), no extra delay inside the hold
    this.deadBallCoach('timeout', null);
    return true;
  }

  // Dead-Ball Hold (CAM §3): sim, ball and clocks freeze for `dur` s; every human voting Skip ends it
  // after `min` s. `resume` runs at the end. The snapshot carries hd (seconds left) and hw (why).
  startHold(why, dur, min, resume, info = {}) {
    const prevPhase = this.phase;
    this.hold = { why, dur, t: 0, min, resume, prevPhase };
    for (const s of this.seats) s.skip = false;
    if (why === 'timeout') this.phase = 'timeout';
    this.event({ k: 'hold', why, dur, ...info });
  }

  endHold() {
    const h = this.hold;
    if (!h) return;
    this.hold = null;
    for (const s of this.seats) s.skip = false;
    if (this.phase === 'timeout') this.phase = h.prevPhase === 'timeout' ? 'play' : h.prevPhase;
    this.event({ k: 'resume', why: h.why });
    if (h.resume) h.resume();
  }

  // Skip Vote ({t:'skip'}): ends the current hold, pregame or halftime once every human has voted
  // and the minimum time has passed.
  skipVote(seat) {
    if (!seat) return;
    seat.skip = true;
    this.checkSkip();
  }
  checkSkip() {
    if (!this.seats.length || !this.seats.every((s) => s.skip)) return;
    if (this.hold) { if (this.hold.t >= this.hold.min) this.endHold(); return; }
    if (this.phase === 'pregame' && this.preT >= HOLD.replayMin) { this.phaseT = 0; this.tipOff(); return; }
    if (this.phase === 'break' && this.quarter === 2 && this.halfLen() - this.phaseT >= HOLD.replayMin) { this.phaseT = 0; this.startPeriod(); }
  }

  // Human coaching ({t:'coach'}, CA-5): a manual sub queued to the next dead ball, and/or defensive /
  // offensive calls handed to the Sideline Mind (AI.applyCoach). Only for the sender's own team,
  // rate-limited to COACH_RATE messages per second. Returns true when anything was accepted.
  coach(seat, msg) {
    if (!seat || !seat.body || !msg || typeof msg !== 'object') return false;
    const now = this.tickN;
    seat.coachT = (seat.coachT || []).filter((t) => now - t < TICK_HZ);
    if (seat.coachT.length >= COACH_RATE) return false;
    seat.coachT.push(now);
    const side = seat.side;
    let ok = false;
    const sub = msg.sub;
    if (sub && typeof sub === 'object') {
      const outPid = Number(sub.out), inPid = Number(sub.in);
      const body = this.players.find((p) => p.side === side && p.pid === outPid);
      const q = this.persons.get(inPid);
      if (body && !body.ctrl && q && q.side === side && !q.out && this.bench[side].includes(inPid)) {
        this.subQueue = this.subQueue.filter((x) => x.body !== body.id && x.in !== inPid);
        this.subQueue.push({ body: body.id, in: inPid });
        ok = true;
      }
    }
    const call = {};
    for (const [k, allowed] of Object.entries(COACH_CALLS)) if (allowed.includes(msg[k])) call[k] = msg[k];
    if (typeof msg.script === 'string' && /^[\w-]{1,24}$/.test(msg.script)) call.script = msg.script;
    if (Object.keys(call).length) {
      const f = hook('applyCoach');
      if (f) f(this, side, call);
      ok = true;
    }
    return ok;
  }

  // Hack (GP §11.7, AI H15): intentional foul on the ball handler within 2 m, else the nearest
  // opponent within 1.5 m. Counts as a team foul (bonus → 2 FTs).
  intentionalFoul(...a) { return SIM.defense.hack(this, ...a); } // (def)

  // ------------------------------------------------------------------ main tick
  tick() {
    this.tickN++;
    // Dead-Ball Hold (timeouts; replays later): sim, ball, timers and clocks are frozen; only the hold
    // clock runs. Bodies, the ball and the game clock are bit-for-bit unchanged across it (B-1).
    if (this.hold) {
      this.hold.t += DT;
      for (const s of this.seats) { s.queue.length = 0; s.budget = 0; }
      if (this.hold.t >= this.hold.dur) this.endHold();
      else this.checkSkip();
      this.flush();
      return;
    }
    for (let i = 0; i < this.timers.length; i++) {
      const t = this.timers[i];
      t.t -= DT;
      if (t.t <= 0) { this.timers.splice(i, 1); i--; t.fn(); if (this.hold) break; }
    }
    if (this.hold) { this.flush(); return; }
    this.phaseUpdate();
    const ph = this.phase;
    const frozen = ph === 'pregame' || ph === 'break' || ph === 'ft' || ph === 'timeout';
    if (hook('recordPerception')) AI.recordPerception(this);
    if (hook('teamThink')) AI.teamThink(this);
    for (const p of this.players) {
      p.stealCd = Math.max(0, p.stealCd - DT);
      p.moveCd = Math.max(0, p.moveCd - DT);
      p.jumpCd = Math.max(0, p.jumpCd - DT);
      p.stealPressT = Math.max(0, p.stealPressT - DT);
      p.foulCd = Math.max(0, p.foulCd - DT);
      this.processBody(p, frozen);
      this.updateBody(p, frozen);
    }
    this.collidePlayers();
    this.updateBall();
    this.rules();
    this.energyTick();
    if (hook('coachTick')) AI.coachTick(this);
    if (this.phase === 'play' && this.clockRun) { for (const p of this.players) p.st[S.MIN] += DT; this.statsDirty = true; }
    this.flush();
  }

  // Per-tick output: stats at ≤ 1 Hz, roster when dirty, snapshots at SNAPSHOT_HZ.
  flush() {
    this.statsT += DT;
    if (this.statsDirty && this.statsT >= 1) this.sendStats();
    if (this.rosterDirty) this.sendRoster();
    if (this.tickN % (TICK_HZ / SNAPSHOT_HZ) === 0) this.emit(this.snapshot());
  }

  // Long-term energy (R4): `tank` drains per game-clock second by activity and recovers on the bench
  // and in dead balls; gas never exceeds tank. Uses the shared tankStep (package A) when present,
  // else the same GP.TANK table here. Room setting fatigue:false freezes tank at 1.
  // Order per body: stepMovement → gasStep (in locomote) → tankStep (here), the same order the
  // Predictor uses for gas; tank is server-only (it reaches the client as row energy).
  energyTick() {
    const ph = this.phase;
    if (ph !== 'play' && ph !== 'ft') return; // breaks recover through restoreTank; holds freeze everything
    const T = GP.TANK;
    const fatigue = !!this.settings.fatigue;
    const live = ph === 'play' && this.clockRun;
    const shared = fn(MV.tankStep);
    const b = this.ball;
    const ctx = this._tctx || (this._tctx = { onCourt: true, clock: true, quarter: QUARTER_SECONDS, fatigue: true, contact: false });
    ctx.quarter = this.settings.quarter; ctx.fatigue = fatigue; ctx.clock = live; ctx.onCourt = true;
    const scale = Math.pow(clamp(T.FATIGUE_REF / this.settings.quarter, T.FATIGUE_MIN, T.FATIGUE_MAX), T.FATIGUE_EXP);
    for (const p of this.players) {
      p.hasBall = b.state === 'held' && b.owner === p.id;
      ctx.contact = p.post || p.state === 'stagger' || !!p.holdGround || p.state === 'charge' || p.state === 'screen';
      if (shared) shared(p, DT, ctx);
      else this.tankFallback(p, ctx, scale);
      if (!Number.isFinite(p.tank)) p.tank = 1;
      if (p.gas > p.tank) p.gas = p.tank;
      p.stamina = p.gas;
    }
    // bench (R4): +BENCH × fatigueScale per second; a rested player's short-term gas is full
    ctx.onCourt = false; ctx.contact = false;
    for (let side = 0; side < 2; side++) for (const pid of this.bench[side]) {
      const q = this.persons.get(pid);
      if (!q) continue;
      if (shared) shared(q, DT, ctx); else this.tankFallback(q, ctx, scale);
      if (!Number.isFinite(q.tank)) q.tank = 1;
      q.gas = q.tank;
    }
  }

  // GP.TANK table without package A's tankStep (same maths as shared/movement.js).
  tankFallback(p, ctx, scale) {
    const T = GP.TANK;
    if (!ctx.fatigue) { p.tank = 1; return; }
    if (ctx.onCourt === false) p.tank += T.BENCH * scale * DT;
    else if (!ctx.clock) p.tank += T.DEAD * DT;
    else {
      const sp = Math.hypot(p.vx || 0, p.vz || 0);
      const sprinting = p.sprinting ?? (p.sprintHeld && sp > GP.GAS.WALK_SPD);
      const rate = ctx.contact || p.mode === 'stance' ? T.CONTACT : sprinting ? (p.hasBall ? T.SPRINT_BALL : T.SPRINT) : sp >= GP.GAS.WALK_SPD ? T.JOG : T.STAND;
      const sta = (p.r && p.r.sta) ?? 75;
      p.tank -= rate * (T.STA_MUL[0] - T.STA_MUL[1] * sta / 99) * scale * DT;
    }
    p.tank = clamp(p.tank, T.FLOOR, 1);
  }

  phaseUpdate() {
    const ph = this.phase;
    if (ph === 'pregame') {
      // the length follows the humans' scenes pref, which can change while it runs (R25)
      this.preT += DT;
      this.phaseT = Math.max(0, this.pregameLen() - this.preT);
      if (this.phaseT <= 0) this.tipOff(); else this.checkSkip();
    } else if (ph === 'break') { this.phaseT -= DT; if (this.phaseT <= 0) this.startPeriod(); else this.checkSkip(); }
    else if (ph === 'final') {
      this.phaseT -= DT;
      if (this.phaseT <= 0) { this.newGame(); this.sendRoster(); this.sendStats(); }
    } else if (ph === 'ft' && this.ft) {
      const ft = this.ft;
      ft.t += DT;
      const p = this.byId(ft.shooter);
      if (ft.state === 'wait') {
        if (p.shootHold === 0) p.actU = Math.min(0.375, ft.t / 1.6);
        else p.actU = 0.375 + Math.min(1, p.shootHold / (METER_SWEET * METER_FRAMES)) * (0.5625 - 0.375);
        // Line Routine ideal for the Sideline Mind's release (D reads g.ft.ideal) and the idle rule
        // (GP §8.7): IDLE_S without a press → released Late (ideal + IDLE_LATE). No auto-perfect.
        if (!Number.isFinite(ft.ideal)) ft.ideal = GP.FT.IDEAL;
        if (fn(SIM.shot.ftIdle)) SIM.shot.ftIdle(this);
        else if (ft.t >= GP.FT.IDLE_S && p.shootHold === 0) {
          p.shootHold = clamp(Math.round((GP.FT.IDEAL + GP.FT.IDLE_LATE) / FRAME_MS) + 1, 1, METER_MAX);
          this.releaseFT(p, { at: GP.FT.IDEAL + GP.FT.IDLE_LATE, idle: true });
        }
      }
    }
    if (this.inb && this.phase === 'play') {
      this.inb.t += DT;
      if (this.inb.t > 4.0) {
        const p = this.byId(this.inb.by);
        if (p.state === 'inbound') this.passTo(p, this.byId(this.inb.recv), false, 'inbound');
      }
    }
  }

  processBody(p, frozen) {
    const seat = p.ctrl;
    if (!seat) { this.botStep(p, frozen); return; }
    // Control moved here mid-tick after this seat already consumed its input: no extra movement.
    if (seat.tickDone === this.tickN) {
      seat.curSeq = seat.lastSeq;
      if (!seat.auto) this.applyInput(p, seat.last, frozen, false, false);
      return;
    }
    seat.tickDone = this.tickN;
    // While the body can't move anyway (dead-ball phases) don't bank catch-up credit: a client could
    // otherwise go quiet through a free throw and spend the bank as a burst of speed at the inbound.
    seat.budget = Math.min(frozen ? INPUT_JITTER : INPUT_BANK, seat.budget + 1);
    const q = seat.queue;
    // Idle seat autopilot: the Sideline Mind drives the body until a real input arrives. Rest frames
    // are consumed (lastSeq keeps up with the client, so its Predictor has nothing stale to replay).
    if (seat.auto) {
      const k = q.findIndex((inp) => !restInput(inp));
      if (k < 0 || !this.canHandBack(p)) {
        if (q.length) { seat.lastSeq = seat.curSeq = q[q.length - 1].seq; seat.last = q[q.length - 1]; q.length = 0; }
        seat.budget = 0;
        this.botStep(p, frozen);
        return;
      }
      if (k > 0) { seat.lastSeq = seat.curSeq = q[k - 1].seq; q.splice(0, k); }
      this.setAuto(seat, false);
    }
    const n = Math.min(seat.budget, q.length > 8 ? 3 : q.length > 3 ? 2 : q.length);
    if (n === 0) {
      // Starved (late packet / lag spike / hidden tab): hold the body where the input stream left
      // it. Moving it here would be motion the client never sent; the late inputs are applied 1:1
      // with the banked credit when they arrive. A held West keeps its timed action running (the
      // hold cap releases it at ideal + AUTO_RELEASE).
      seat.starve++;
      if (seat.starve > 20) seat.last = { seq: seat.lastSeq, mx: 0, mz: 0, rx: 0, rz: 0, b: seat.last.b & (PAD.shoot | PAD.lt), e: null, eu: null, at: this.tickN };
      seat.curSeq = seat.lastSeq;
      this.applyInput(p, seat.last, frozen, false, false);
      this.idleCount(p, seat, frozen, true);
      return;
    }
    seat.starve = 0;
    let rest = true;
    for (let i = 0; i < n; i++) {
      const inp = q.shift();
      seat.budget--;
      seat.curSeq = inp.seq;
      if (!restInput(inp)) rest = false;
      this.applyInput(p, inp, frozen, true);
      seat.last = inp;
      seat.lastSeq = inp.seq;
      if (p.ctrl !== seat) break;
    }
    // A client running ahead of the server clock (or flooding) can't drain its backlog with the
    // credit it has: keep only the newest few so latency stays bounded.
    if (seat.budget === 0) this.compactQueue(q, INPUT_BACKLOG);
    if (seat.body) this.idleCount(seat.body, seat, frozen, rest);
  }

  // One tick of the Sideline Mind for body p: a bot, or a human seat on autopilot.
  botStep(p, frozen) {
    const seat = p.ctrl;
    let out;
    if (seat && seat.aiDriven && fn(AI.seatFrame)) {
      // package D's driven-seat frame: the bot's buttons and sticks, human-shaped (no R3 cmd), so an
      // autopilot seat can do exactly what its person could. Its own seq series is not the client's
      // ack (curSeq / lastSeq stay on the client); press timing runs on the tick clock (asBot).
      const f = AI.seatFrame(this, seat);
      out = this._autoF || (this._autoF = {});
      out.mx = f.mx; out.mz = f.mz; out.rx = f.rx; out.rz = f.rz; out.b = f.b; out.e = f.e; out.eu = f.eu; out.cmd = null;
    } else out = (hook('botThink') && AI.botThink(this, p)) || { ...NO_INPUT };
    out.seq = this.tickN;
    this.applyInput(p, out, frozen, true, true, true);
  }

  // Idle seat autopilot (Wave 2 carry-over): in live play, rest frames (or none at all) for
  // IDLE_BALL_S while holding the ball / IDLE_OFF_S otherwise hand the body to the bot brain so an
  // absent player never stalls the game. Test dummy seats never go on autopilot.
  idleCount(p, seat, frozen, rest) {
    if (seat.dummy || frozen || this.phase !== 'play' || this.hold) return;
    if (!rest) { seat.idleT = 0; return; }
    seat.idleT = (seat.idleT || 0) + DT;
    const b = this.ball;
    const hasBall = b.state === 'held' && b.owner === p.id;
    if (seat.idleT >= (hasBall ? IDLE_BALL_S : IDLE_OFF_S) - 1e-9) this.setAuto(seat, true);
  }

  // Hand back only between timed actions the bot started: a bot jumper or bot FT press finishes
  // first, so the human never inherits a half-held West press.
  canHandBack(p) {
    const pr = p.press;
    if (!pr || !p.pressTick) return true;
    if (p.state === 'shoot' && p.jumper && !p.jumper.released) return false;
    if (this.ft && this.ft.shooter === p.id && p.shootHold > 0) return false;
    return true;
  }

  // Autopilot on/off for a seat. The body never moves on the switch: the bot (or the human) simply
  // starts steering it from where it is. Seat-only {k:'autopilot', id, on}.
  setAuto(seat, on) {
    if (!!seat.auto === on) return;
    seat.auto = on;
    seat.idleT = 0;
    // package D's takeover bookkeeping (team AI treats a driven seat as a bot; clean bot slate)
    if (on && fn(AI.driveSeat)) AI.driveSeat(this, seat);
    if (!on && fn(AI.releaseSeat)) AI.releaseSeat(this, seat);
    seat.prev = 0;                         // a button held through the hand-back is a fresh press
    seat.g = { down: {}, lastTap: {}, tagsUntil: -1 };
    const p = seat.body;
    if (!p) return;
    p.ai.prev = 0; p.ai.plan = null; p.ai.relFor = null; p.ai.gest = null;
    if (p.stick && typeof p.stick.reset === 'function') p.stick.reset();
    this.event({ k: 'autopilot', id: p.id, on }, p);
  }

  // ------------------------------------------------------------------ input dispatch (GP §3.2, R3, R10)
  // One frame of input for body p — a human input frame or a bot's output, which may also carry a
  // semantic `cmd` (R3). Builds the frame context (edges, holds, double-taps, sub-frame times and the
  // Handle Stick gesture), runs the bot command, then the context handler: offenseBall / offenseOff /
  // defense / ftRoutine / inboundInput. `real` = a fresh frame (a starved repeat only keeps holds
  // alive); `move` = apply locomotion; `asBot` = the Sideline Mind drives this body (a bot, or a
  // human seat on autopilot). Bots and humans reach every action through the same gated entry points.
  applyInput(p, inp, frozen, real, move = true, asBot = false) {
    const seatBefore = p.ctrl;
    const human = !!p.ctrl && !asBot;
    const ctl = human ? p.ctrl : p.ai;
    const bits = real ? (inp.b | 0) & PAD_MASK : ((inp.b | 0) & (PAD.sprint | PAD.shoot | PAD.lt));
    const prev = ctl.prev | 0;
    const g = ctl.g || (ctl.g = { down: {}, lastTap: {}, tagsUntil: -1 });
    const frame = human ? (inp.seq ?? ctl.curSeq ?? 0) : this.tickN;
    const F = this._frame || (this._frame = {});
    F.p = p; F.inp = inp; F.bits = bits; F.prev = prev; F.human = human; F.ctl = ctl; F.g = g; F.frame = frame; F.real = real;
    F.at = human ? (inp.at ?? this.tickN) : this.tickN;
    F.edge = (m) => (bits & m) !== 0 && (prev & m) === 0;
    F.up = (m) => (bits & m) === 0 && (prev & m) !== 0;
    F.held = (m) => (bits & m) !== 0;
    // press bookkeeping: down-edge frame + sub-frame ms (GP §3.4) for hold timers and taps
    if (real) {
      for (let m = 1; m <= PAD.spin; m <<= 1) {
        if ((bits & m) && !(prev & m)) g.down[m] = { frame, ms: this.edgeMs(inp.e, m, 0) };
      }
    }
    F.heldMs = (m) => { const d = g.down[m]; return d && (bits & m) ? (frame - d.frame) * FRAME_MS + (FRAME_MS - d.ms) : 0; };
    const rs = Math.hypot(inp.rx || 0, inp.rz || 0);
    if (real) p.rsHoldT = rs >= GEST.RS_HOLD ? p.rsHoldT + DT : 0;
    F.rs = rs;
    const b = this.ball;
    const ph = this.phase;
    const hasBall = b.state === 'held' && b.owner === p.id;
    F.hasBall = hasBall;
    F.gest = null; F.noLoco = false;
    p.stanceWant = false; // re-requested every frame by defense()
    if (ph === 'ft') {
      if (this.ft && this.ft.shooter === p.id && this.ft.state === 'wait') this.ftRoutine(p, F);
    } else if (ph === 'play' && !frozen) {
      if (inp.cmd && !human) this.botCommand(p, inp.cmd, F);
      if (p.ctrl === seatBefore) {
        const own = b.state === 'held' && b.owner === p.id;
        if (!own) {
          this.dropHandlerState(p);
          // Handle Stick sample for a body without the ball (the ball handler's is inside feelFrame):
          // every body's recognizer sees every frame, as the Predictor's does
          if (fn(MV.stickStep)) {
            const af = this.attackOf(p);
            const sc = this._sctx || (this._sctx = { fx: 1, fz: 0, digital: false, stickShot: false, hasBall: false });
            sc.fx = af.fx; sc.fz = af.fz; sc.digital = !!inp.kd; sc.stickShot = false; sc.hasBall = false;
            F.gest = MV.stickStep(p, inp, sc);
          }
        }
        if (p.state === 'inbound') { if (own) this.inboundInput(p, F); }
        else if (own) this.offenseBall(p, F);
        else if (this.poss === p.side || this.poss < 0 || b.state === 'dead') this.offenseOff(p, F);
        else this.defense(p, F);
      }
    }
    if (real) ctl.prev = bits;
    if (p.ctrl !== seatBefore) return; // control moved to another body mid-input
    const nowBall = b.state === 'held' && b.owner === p.id;
    p.post = nowBall && F.held(PAD.lt) && p.state === 'free' && !p.armbar; // gameplay post-up (facing, hook, ball spot)
    p.sprintHeld = F.held(PAD.sprint);
    if (nowBall && p.dribble === 'triple' && p.state === 'free' && Math.hypot(inp.mx || 0, inp.mz || 0) > GP.DRIBBLE.TRIPLE_LS) p.dribble = 'live';
    if (!move || F.noLoco) return;
    this.locomote(p, inp, F, frozen);
  }

  // Unit attack frame of body p (toward the rim it attacks), cached per call.
  attackOf(p) {
    const hx = attackX(p.side);
    const o = this._af || (this._af = { fx: 1, fz: 0 });
    const dx = hx - p.x, dz = -p.z, d = Math.hypot(dx, dz);
    if (d > 1e-6) { o.fx = dx / d; o.fz = dz / d; } else { o.fx = Math.sign(hx) || 1; o.fz = 0; }
    return o;
  }

  // The ball left this body mid move / fake: the move ends where it is (no exit rules), the fake is over.
  dropHandlerState(p) {
    if (p.state === 'move') {
      if (p.mv && fn(MV.endMove)) MV.endMove(p, false);
      p.state = 'free';
    } else if (p.state === 'fake') { p.state = 'free'; p.fake = null; }
    if (p.state !== 'move') { p.mv = null; p.move = null; }
    p.mvBuf = null;
    if (p.state !== 'shoot') p.shot = null;
    p.armbar = false;
  }

  // Sub-frame ms of bit m's edge in this frame's edge list, else `dflt`.
  edgeMs(list, m, dflt) {
    if (list) for (const e of list) if (e[0] === m) return e[1];
    return dflt;
  }

  // Release edge of bit m in this frame (GP §3.4): a latched tap carries its up edge in `eu`, timed
  // from the previous frame's start; otherwise the up edge in `e`; otherwise ms 0 of this frame.
  // Never the packet's arrival time (that only feeds the CA-13 drift check).
  releaseRec(F, m) {
    const u = this.edgeMs(F.inp.eu, m, -1);
    if (u >= 0) return { seq: F.frame - 1, ms: u };
    return { seq: F.frame, ms: this.edgeMs(F.inp.e, m, 0) };
  }

  // CA-13 drift check for a human release: the claimed press → release time `t` (ms) against the
  // server's arrival delta of the two input frames. More than DRIFT_MS apart → true (graded Way
  // Late by the caller); logged once per seat.
  drifted(p, F, t) {
    if (!F.human || p.pressTick || p.pressAt == null || F.at == null) return false;
    const arr = (F.at - p.pressAt) * FRAME_MS;
    if (Math.abs(t - arr) <= DRIFT_MS) return false;
    const seat = p.ctrl;
    if (seat && !seat.driftLogged) {
      seat.driftLogged = true;
      console.warn(`[game ${this.id}] seat ${seat.id}: release drift (claimed ${Math.round(t)} ms, arrival ${Math.round(arr)} ms) graded Way Late`);
    }
    return true;
  }

  // Double-tap: true when this down edge of `m` comes within `ms` of the previous one.
  doubleTap(F, m, ms) {
    const d = F.g.down[m];
    const last = F.g.lastTap[m];
    F.g.lastTap[m] = d ? { frame: d.frame, ms: d.ms } : null;
    if (!d || !last) return false;
    return (d.frame - last.frame) * FRAME_MS + (d.ms - last.ms) <= ms;
  }

  // ---- offense, with the ball (GP §3.2 column 1)
  // The ball-handler frame is package A's shared handlerStep (HandleStick gestures → moves, the move
  // FSM and its buffer / chain / shot windows, West press → jumper, pump fake, shot cancel, Through
  // Step, Hip Tuck, passes out of moves): the Predictor runs the same code on the same inputs (R7).
  // The server adds what is authoritative: the Clean Release grade and launch (package C's
  // shot.start / shot.release), Freeze & Drop and collision ball loss (C's moves.freezeCheck /
  // collisionCheck), the pass itself, events and the CA-13 drift check.
  offenseBall(p, F) {
    const human = F.human, g = F.g;
    // LB: hold ≥ 200 ms = auto Screen Call; tap = Tags for 2 s, then 1–4 picks the screener (R10)
    if (human && F.held(PAD.lb) && !g.lbFired && F.heldMs(PAD.lb) >= GEST.LB_HOLD_MS) { g.lbFired = true; this.snapCall(p, null); }
    if (F.up(PAD.lb)) { if (!g.lbFired) g.tagsUntil = this.tickN + Math.round(GEST.LB_TAGS_S * TICK_HZ); g.lbFired = false; }
    this.armBar(p, F);
    let inp = F.inp;
    if (p.state === 'free' && human) {
      const icon = PAD_ICONS.findIndex((m) => F.edge(m));
      if (icon >= 0 && this.tickN <= g.tagsUntil) {
        g.tagsUntil = -1; this.snapCall(p, icon);
        inp = { ...F.inp, b: (F.inp.b | 0) & ~PAD_ICONS[icon] }; // the Tag pick is not also a pass
      }
    }
    if (fn(MV.handlerStep)) this.handlerFrame(p, F, inp);
    else if (inp === F.inp) this.offenseBallV2(p, F);
  }

  // One Feel Core frame for the ball handler (package A's feelFrame = Handle Stick sample +
  // handlerStep, the order the Predictor runs) and the server-side consequences of its output.
  // `inp` may be a masked copy of the frame (an icon edge the LB Tags consumed).
  handlerFrame(p, F, inp = F.inp) {
    // a released jumper flies on package C's clock (FLIGHT_LAG launch); nothing left to steer
    if (p.state === 'shoot' && (!p.shot || (p.jumper && p.jumper.released))) return;
    if (p.mv && p.state !== 'move') { p.mv = null; p.move = null; }
    const af = this.attackOf(p);
    const H = this._hctx || (this._hctx = { shotFor: (b, c) => this.shotFor(b, c), defender: { x: 0, z: 0 } });
    const o = this.nearestDefender(p);
    H.seq = F.frame; H.nowS = F.frame * DT; H.hasBall = F.hasBall; H.fx = af.fx; H.fz = af.fz; H.hx = attackX(p.side);
    H.pace = this.settings.pace; H.real = F.real; H.digital = !!inp.kd; H.stickShot = F.human && !!this.prefsOf(p).stickShot;
    if (o) { H.defender.x = o.x; H.defender.z = o.z; }
    const hd = H.defender; H.defender = o ? hd : null;
    const mv0 = p.mv;
    const hout = this._hout || (this._hout = {});
    let out;
    if (fn(MV.feelFrame)) out = MV.feelFrame(p, inp, F.prev, H, hout);
    else { F.gest = MV.stickStep(p, inp, H); out = MV.handlerStep(p, inp, F.prev, F.gest, H, hout); }
    H.defender = hd;
    if (out.gesture !== undefined) F.gest = out.gesture;
    if (out.moved) F.noLoco = true; // the move FSM moved the body this frame
    if (out.cancel) {
      // shot cancel (GP §8.6): no attempt, no FGA; the jumper C started is dropped
      p.jumper = null; p.press = null; p.shotMs = 0; p.shootHold = 0; p.rel = null;
      this.event({ k: 'shotcancel', id: p.id });
    }
    if (out.fake) this.onPumpFake(p, F);
    if (out.release) this.onRelease(p, F, out.release);
    if (out.move) this.onMoveStart(p, F, out.move, out.through, mv0);
    if (out.mirror) this.event({ k: 'mirror', id: p.id }, p);
    // keep C's jumper / fake clocks in step with the shared ones (each is advanced exactly once)
    if (p.state === 'fake' && p.fake) p.fake.tick = this.tickN;
    if (p.state === 'shoot' && p.shot && p.jumper && p.shot.jumped && !p.jumper.tookOff) { p.jumper.tookOff = true; p.jumper.jumped = true; }
    const EV = MV.MOVE_EV || { freeze: 1, collide: 16 };
    const ev = (out.ev | 0) | (out.moveEnd | 0);
    if (ev & EV.freeze) this.moveFreeze(p, mv0 && mv0 !== p.mv && (mv0.checked || mv0.holdEnd) ? mv0 : p.mv || mv0);
    if ((ev & EV.collide) && p.state === 'move' && p.mv) this.moveCollision(p);
    if (out.pass && this.ball.state === 'held' && this.ball.owner === p.id) this.handlerPass(p, F, out.pass);
    if (p.state !== 'move') p.move = null;
  }

  // Shot setup callback for handlerStep (hctx.shotFor): the West press starts package C's Clean
  // Release jumper (kind, ideal with jitter, window, Pressure, events) and the shared timeline uses
  // its numbers. A press C turns into a finish (drive / Zag at the rim) returns null.
  shotFor(p, c) {
    const F = this._frame;
    const mine = !!F && F.p === p;
    const prevState = p.state, prevFake = p.fake;
    p.press = { seq: c.pressSeq | 0, ms: c.pressMs | 0 };
    p.pressAt = mine ? F.at : this.tickN;
    p.pressTick = !(mine && F.human);
    p.rel = null;
    // C starts jumpers from 'free', or from a pump fake as the re-press (ideal − 60, no dip)
    if (c.noDip) { p.state = 'fake'; p.fake = { t: GP.SHOT.FAKE_T, tick: this.tickN, fromTriple: 0 }; }
    else p.state = 'free';
    const sprint = mine && F.held(PAD.sprint);
    const opt = c.kind ? { kind: c.kind } : c.fromStep ? { kind: 'stepjump' } : undefined;
    this.startShot(p, c.inp || NO_INPUT, sprint, opt);
    const j = p.jumper;
    if (p.state !== 'shoot' || !j) {
      if (p.state === 'free' || p.state === 'fake') { p.state = prevState; p.fake = prevFake; p.press = null; p.shotMs = 0; }
      else { p.mv = null; p.mvBuf = null; } // it became a finish: any running move is over
      return null;
    }
    p.fake = null;                        // stays 'shoot'; the shared startShot ends a running move
    p.shotFrom = p.dribble;
    if (!Number.isFinite(j.ideal)) return { kind: 'set', idealMs: V2_IDEAL_MS, idealBar: V2_IDEAL_MS, jit: 0 };
    const dip = c.noDip ? GP.SHOT.FAKE_REPRESS : 0; // the shared startShot adds it back
    return { kind: SHOTS[j.kind] ? j.kind : 'set', idealMs: j.ideal - dip, idealBar: (j.idealVis ?? j.ideal) - dip, jit: j.jitter | 0 };
  }

  // Pump fake (GP §8.6): handlerStep already put the body in 'fake' (0.45 s; dead dribble unless it
  // came out of triple threat; no attempt). Package C's release path books it: the pumpfake event,
  // the pump action and the defenders' bite rolls.
  onPumpFake(p, F) {
    const j = p.jumper;
    const fake = p.fake;
    if (j && j.v3 && !j.released) {
      const r = this.releaseRec(F, PAD.shoot);
      p.state = 'shoot';
      this.releaseJumper(p, { seq: r.seq, ms: r.ms });
      if (p.state === 'fake' && p.fake) { p.fake.tick = this.tickN; return; }
      if (p.state === 'shoot') { p.fake = null; return; } // C saw a take-off: graded as a shot
      p.state = 'fake'; p.fake = fake;
    }
    p.jumper = null; p.press = null; p.shotMs = 0; p.shootHold = 0; p.rel = null;
    this.setAction(p, 'pump', GP.SHOT.FAKE_T);
    this.event({ k: 'pumpfake', id: p.id });
  }

  // West released (or the hold cap hit): grade and launch through package C. The release time is
  // the input's own sub-frame edge (handlerStep: eu → previous frame, else e, else ms 0).
  onRelease(p, F, r) {
    const j = p.jumper;
    p.state = 'shoot';
    let rel = r.auto ? { at: r.holdMs, auto: true } : { seq: r.relSeq, ms: r.relMs };
    if (!r.auto && this.drifted(p, F, r.holdMs)) rel = { at: this.wayLateMs(j), drift: true };
    p.rel = rel;
    p.shot = null;
    if (!j) { p.state = 'recover'; return; }
    if (!j.v3) p.shootHold = clamp(Math.round((rel.at ?? r.holdMs) / FRAME_MS) + 1, 1, METER_MAX); // v2 meter counts frames
    this.releaseJumper(p, rel);
  }

  // A release time past the Late band of this jumper (CA-13 Way Late).
  wayLateMs(j) {
    if (!j || !Number.isFinite(j.ideal)) return (METER_MAX - 1) * FRAME_MS;
    const w = Number.isFinite(j.wLive) ? j.wLive : Number.isFinite(j.w0) ? j.w0 : GP.SHOT.WIDTH;
    return Math.max(j.ideal, j.idealVis ?? j.ideal) + w / 2 + GP.SHOT.GRADE_NEAR + GP.SHOT.JITTER + 5;
  }

  // A Handle Stick move started (handlerStep or a bot command): action, events, Burst, and the fields
  // package C's Freeze & Drop / collision checks read (the shared FSM sets them; older shapes get
  // them here).
  onMoveStart(p, F, info, through, prev) {
    const mv = p.mv;
    if (!mv) return;
    p.jumper = null; p.press = null; p.shotMs = 0; p.shootHold = 0;
    const from = mv.handFrom || info.hand || p.hand;
    const to = mv.handTo || info.handTo || (fn(MV.moveSwapsHand) && MV.moveSwapsHand(mv) ? (from === 'L' ? 'R' : 'L') : from);
    if (!mv.v3) mv.v3 = true;
    if (!Array.isArray(mv.hit)) mv.hit = [];
    mv.handFrom = from; mv.handTo = to;
    if (mv.prevRead == null) mv.prevRead = !!(prev && prev.read);
    if (mv.id === 'sizeup') { const t = p.sizeupTicks || (p.sizeupTicks = []); t.push(this.tickN); if (t.length > 8) t.shift(); }
    if (info.animKey) this.setAction(p, info.animKey, mv.dur);
    if (!F.human) p.moveCd = 0.7; // the Sideline Mind paces its own moves with this
    const sd = typeof info.side === 'string' ? info.side.toLowerCase() : info.side ? 'l' : 'r';
    this.event({ k: 'move', id: p.id, kind: through ? 'through' : info.id, hand: from, to, side: sd, esc: !!info.esc, chain: info.chainN | 0 });
    if (info.burst) this.event({ k: 'burst', id: p.id, n: p.burst }, p);
  }

  // Freeze & Drop roll (GP §7.6) at u = FREEZE_U (or a Hesi Hold release): package C's
  // moves.freezeCheck against the nearest grounded defender in front (read condition, chain and
  // Feel-Out bonuses, tier bias, R21 clamps). A Freeze ends with a slow tail (p.slowT, see locomote).
  moveFreeze(p, mv) {
    if (!mv || !MOVES[mv.id] || !fn(SIM.moves.freezeCheck)) return;
    if (!mv.v3) mv.v3 = true;
    SIM.moves.freezeCheck(this, p, mv);
    if (p.mvLast && !p.mv) p.mvLast.read = !!mv.read;
  }

  // Collision ball loss (GP §7.5): every move tick, once per set defender the ball touches.
  moveCollision(p) {
    const mv = p.mv;
    if (!mv || mv.def || !MOVES[mv.id] || !fn(SIM.moves.collisionCheck)) return;
    if (!Array.isArray(mv.hit)) mv.hit = [];
    if (!mv.handFrom) { mv.handFrom = p.hand; mv.handTo = p.hand; }
    mv.v3 = true;
    if (SIM.moves.collisionCheck(this, p, mv)) { p.mv = null; p.move = null; if (p.state === 'move') p.state = 'free'; }
  }

  // A pass handlerStep allows now (free, out of a fake from FAKE_CANCEL, or a move's shot window).
  handlerPass(p, F, bit) {
    if (p.state === 'move' && p.mv && fn(MV.endMove)) MV.endMove(p, false);
    if (p.state === 'move') p.state = 'free';
    const lob = F.held(PAD.lob);
    const icon = PAD_ICONS.indexOf(bit);
    if (icon >= 0) this.passTo(p, this.iconTarget(p, icon), lob, lob ? 'lob' : 'chest');
    else if (bit === PAD.lob) this.passTo(p, this.directionalTarget(p, F.inp), true, 'lob');
    else if (bit === PAD.bounce) this.passTo(p, this.directionalTarget(p, F.inp), false, 'bounce');
    else this.passTo(p, this.directionalTarget(p, F.inp), false, 'chest');
  }

  // Arm Bar (GP §7.3, FLAG.armbar): LT held past the tap length with the nearest defender behind
  // (> 120° from facing) within 1.2 m; the ball goes to the hand away from him. LT up → off.
  armBar(p, F) {
    let on = false;
    if (F.held(PAD.lt) && F.heldMs(PAD.lt) >= (GP.STICK.LT_TAP_MS ?? 200) && (p.state === 'free' || p.state === 'move')) {
      const o = this.nearestDefender(p);
      const ok = o && (fn(MV.armBarEligible) ? MV.armBarEligible(p, o) : false);
      if (ok) {
        on = true;
        const lx = Math.cos(p.facing), lz = -Math.sin(p.facing); // body left
        p.hand = ((o.x - p.x) * lx + (o.z - p.z) * lz) > 0 ? 'R' : 'L';
      }
    }
    p.armbar = on;
  }

  // v2 path (no shared handlerStep): West press / hold / release through package C, passes, X Twirl.
  offenseBallV2(p, F) {
    const inp = F.inp;
    if (p.state === 'shoot') {
      if (!F.real || (p.jumper && (p.jumper.queued || p.jumper.released))) return;
      if (F.held(PAD.shoot)) { p.shootHold++; if (p.shootHold >= METER_MAX) this.releaseJumper(p); return; }
      const r = this.releaseRec(F, PAD.shoot);
      const t = p.press ? msBetweenB(p.press.seq, p.press.ms, r.seq, r.ms) : 0;
      let rel = { seq: r.seq, ms: r.ms };
      if (this.drifted(p, F, t)) rel = { at: this.wayLateMs(p.jumper), drift: true };
      p.rel = rel;
      if (p.jumper && !p.jumper.v3) p.shootHold = clamp(Math.round((rel.at ?? t) / FRAME_MS) + 1, 1, METER_MAX);
      this.releaseJumper(p, rel);
      return;
    }
    if (p.state !== 'free') return;
    const icon = PAD_ICONS.findIndex((m) => F.edge(m));
    if (F.edge(PAD.shoot)) this.shotFor(p, { pressSeq: F.frame, pressMs: this.edgeMs(inp.e, PAD.shoot, 0), inp });
    else if (icon >= 0) this.passTo(p, this.iconTarget(p, icon), F.held(PAD.lob), F.held(PAD.lob) ? 'lob' : 'chest');
    else if (F.edge(PAD.lob)) this.passTo(p, this.directionalTarget(p, inp), true, 'lob');
    else if (F.edge(PAD.pass)) this.passTo(p, this.directionalTarget(p, inp), false, 'chest');
    else if (F.edge(PAD.bounce)) this.passTo(p, this.directionalTarget(p, inp), false, 'bounce');
    else if (F.edge(PAD.spin)) this.startMove(p, 'spin', inp);
  }

  snapCall(p, k) {
    const f = fn(AI.humanSnapCall);
    if (f) f(this, p, k);
  }

  // ---- offense, off the ball (GP §3.2 column 2, R10)
  offenseOff(p, F) {
    const human = F.human, b = this.ball;
    const airBall = b.state === 'shot' || b.state === 'loose';
    if (p.state === 'shoot' && F.real) { // a jumper whose ball was knocked away mid-hold
      if (!F.held(PAD.shoot)) { p.state = 'free'; p.jumper = null; p.shot = null; p.shootHold = 0; p.actManual = false; p.act = 0; p.press = null; p.shotMs = 0; }
      return;
    }
    if (p.state !== 'free') return;
    // North / West: Rise for a rebound or tip while the ball is in the air; North double-tap = call for lob
    if (F.edge(PAD.lob)) {
      if (human && this.doubleTap(F, PAD.lob, GEST.DOUBLE_TAP_MS) && !airBall) this.ask(p, 'lob');
      else if (airBall) this.jump(p);
    }
    if (F.edge(PAD.shoot) && airBall) this.jump(p);
    if (human) {
      if (F.edge(PAD.pass)) this.ask(p, 'ball');          // South = call for ball
      if (F.edge(PAD.lb)) this.ask(p, 'screen');          // LB = call a screen for yourself
    }
    // East: hold = set a screen, tap = brush screen
    if (F.held(PAD.bounce)) { p.ai.screen = true; p.screenT = GEST.SCREEN_BRUSH_S; }
    else if (human && p.screenT > 0) { p.screenT -= DT; if (p.screenT <= 0) p.ai.screen = false; }
    else if (human && F.up(PAD.bounce)) p.ai.screen = false;
  }

  ask(p, kind) {
    const f = fn(AI.humanAsk);
    if (f) f(this, p, kind);
  }

  // ---- defense (GP §3.2 column 3, §11.1, §11.7, R10, R27)
  defense(p, F) {
    const human = F.human, seat = p.ctrl;
    const h = this.handler();
    if (p.state === 'charge') {
      // Plant: feet locked while East is held (or the bot keeps the command), up to PLANT_MAX_S
      p.chargeT += DT; p.setFeetT += DT;
      if ((human && !F.held(PAD.bounce)) || (!human && !p.ai.plantCmd) || p.chargeT > GEST.PLANT_MAX_S || !h) { p.state = 'free'; p.chargeT = 0; p.ai.plantCmd = false; }
      return;
    }
    if (p.state !== 'free') return;
    // LT = Lockstance on the handler within 4.5 m, else the assigned man; LT+RT = Quickslide.
    // RT alone out of stance breaks it into a hip turn. The request is made here; the shared
    // Truestep sim (locomote → stepMovement) enters/leaves `stance` mode and plays the hip turn.
    const wantStance = human ? F.held(PAD.lt) : !!p.ai.stanceCmd;
    const tgt = wantStance ? this.stanceTarget(p) : null;
    p.stanceWant = !!tgt;
    p.stanceTarget = tgt;
    if (!SIM_V3) {
      const was = p.stance;
      p.stance = !!tgt && p.y <= 0.05;
      p.quick = p.stance && F.held(PAD.sprint);
      if (was && !p.stance && F.held(PAD.sprint) && !F.held(PAD.lt) && p.mode !== 'hipturn') { p.mode = 'hipturn'; p.plantT = GP.STANCE.HIPTURN_T; }
    }
    if (p.stance) p.setFeetT += DT; else if (!p.holdGround) p.setFeetT = 0;
    // RS held ≥ 220 ms (no flick consumed) = Hands High
    if (human) p.hands = p.rsHoldT * 1000 >= GEST.HANDS_HIGH_MS ? 2 : 0;
    if (human) {
      if (F.edge(PAD.pass)) this.switchDefense(seat);                    // South = Swap
      const icon = PAD_ICONS.findIndex((m) => F.edge(m));
      if (icon >= 0) { const f = fn(AI.tagSwap); if (f) f(this, seat, icon); if (p.ctrl !== seat) return; } // Tag Swap (H18)
      if (F.edge(PAD.lb) || F.up(PAD.lb) || F.held(PAD.lb)) { const f = fn(AI.humanPinch); if (f && (F.edge(PAD.lb) || F.up(PAD.lb) || this.tickN % 6 === 0)) f(this, p, F.held(PAD.lb)); }
      if (F.edge(PAD.hack)) { this.intentionalFoul(p); return; }
      if (F.edge(PAD.bounce) && !p.stance && h && h.side !== p.side) { this.startPlant(p); return; }
    }
    if (F.edge(PAD.shoot)) this.trySteal(p);                              // West = Swipe
    if (F.edge(PAD.lob)) this.jump(p);                                    // North = Rise
  }

  // Lockstance target (GP §11.1): the ball handler within 4.5 m, else the assigned man within 4.5 m.
  stanceTarget(p) {
    const h = this.handler();
    if (h && h.side !== p.side && Math.hypot(h.x - p.x, h.z - p.z) <= GP.STANCE.RANGE) return h;
    const m = this.manOf(p);
    if (m && Math.hypot(m.x - p.x, m.z - p.z) <= GP.STANCE.RANGE) return m;
    return null;
  }

  // Plant (take charge, GP §11.7): feet set, stick ignored; the charge call itself is the Whistle
  // Model's (package C). Ends on release, after PLANT_MAX_S or when the ball changes hands.
  startPlant(...a) { return SIM.defense.plant(this, ...a); } // (p)

  // ---- free throw: Line Routine (GP §8.7)
  // West press → package C begins the routine with the sub-frame press; let go → C grades the
  // release from the input's own edge (or Way Late on a CA-13 drift); held to ideal + AUTO_RELEASE →
  // C releases it there. A shooter who never presses goes up Late after IDLE_S (phaseUpdate →
  // shot.ftIdle); the v2 auto-perfect is gone.
  ftRoutine(p, F) {
    const held = F.held(PAD.shoot);
    if (p.shootHold === 0) {
      const edge = F.real && F.edge(PAD.shoot);
      if (edge) { p.press = { seq: F.frame, ms: this.edgeMs(F.inp.e, PAD.shoot, 0) }; p.pressAt = F.at; p.pressTick = !F.human; p.rel = null; }
      this.ftInput(p, held, edge);
      return;
    }
    if (!held && F.real && p.press) {
      const r = this.releaseRec(F, PAD.shoot);
      const t = msBetweenB(p.press.seq, p.press.ms, r.seq, r.ms);
      let rel = { seq: r.seq, ms: r.ms };
      if (this.drifted(p, F, t)) {
        const fs = p.ftShot;
        rel = { at: (fs ? Math.max(fs.ideal, fs.idealVis ?? fs.ideal) + fs.w / 2 : GP.FT.IDEAL + GP.FT.WIDTH / 2) + GP.SHOT.GRADE_NEAR + GP.SHOT.JITTER + 5, drift: true };
      }
      p.rel = rel;
      if (!p.ftShot) p.shootHold = clamp(Math.round((rel.at ?? t) / FRAME_MS) + 1, 1, METER_MAX); // v2 meter counts frames
      this.releaseFT(p, rel);
      return;
    }
    if (!held && !F.real) return;      // starved repeat: wait for the real frame
    this.ftInput(p, held, false);
  }
  ftInput(...a) { return SIM.ft.input(this, ...a); } // (p, held, edge)

  // ---- inbound (GP §3.2 column 4): South / East / North / Tags pass it in, never before the setup
  // has been on screen INBOUND_MIN_MS (CAM §4).
  inboundInput(p, F) {
    if (!this.inb || this.inb.t * 1000 < INBOUND_MIN_MS) return;
    const icon = PAD_ICONS.findIndex((m) => F.edge(m));
    if (icon >= 0) this.passTo(p, this.iconTarget(p, icon), F.held(PAD.lob), 'inbound');
    else if (F.edge(PAD.lob)) this.passTo(p, this.directionalTarget(p, F.inp), true, 'inbound');
    else if (F.edge(PAD.pass) || F.edge(PAD.bounce)) this.passTo(p, this.directionalTarget(p, F.inp), false, 'inbound');
  }

  // ---- bot semantic commands (R3). Each goes through the same gate a human gesture reaches; a
  // command never sets positions or outcomes directly. Returns true when it was accepted.
  botCommand(p, cmd, F) {
    if (!cmd || typeof cmd !== 'object') return false;
    const b = this.ball;
    const hasBall = b.state === 'held' && b.owner === p.id;
    const free = p.state === 'free';
    // persistent flag commands (AI sets them through cmd; ANIM X-SRV-9)
    if ('stance' in cmd) p.ai.stanceCmd = !!cmd.stance;
    if ('handsUp' in cmd) p.hands = cmd.handsUp ? 2 : 0;
    if ('deny' in cmd) p.deny = !!cmd.deny;
    if ('help' in cmd) p.help = !!cmd.help;
    if ('hold' in cmd) {
      const o = cmd.hold != null && cmd.hold !== false ? this.byId(cmd.hold) : null;
      p.holdGround = o && o.side !== p.side ? { opp: o.id } : null;
    }
    if (cmd.screen) { p.ai.screen = true; p.screenAngle = Number(cmd.screen.angle) || 0; }
    if (cmd.slip) p.ai.screen = false;
    if (cmd.callBall) p.ai.callBallT = this.tickN;
    if ('plant' in cmd) {
      p.ai.plantCmd = !!cmd.plant;
      if (cmd.plant && free && !hasBall && this.poss !== p.side && this.poss >= 0) this.startPlant(p);
    }
    if (cmd.move && hasBall && p.dribble !== 'dead' && (free || p.state === 'move')) return this.botMove(p, cmd.move, F, cmd.sign);
    if (cmd.shot && hasBall && free) return this.botShot(p, F, typeof cmd.shot === 'string' ? cmd.shot : null);
    if (cmd.finish && hasBall && free) {
      const f = cmd.finish;
      const kind = ['hammer', 'strong', 'weak', 'gauge', 'plantslam'].includes(f) ? (p.r.dunk >= GP.FINISH.DUNK.dunk ? 'dunk' : 'layup')
        : f === 'zag' || f === 'dragzag' ? 'eurostep' : 'layup';
      const d = Math.hypot(attackX(p.side) - p.x, p.z);
      if (d < (kind === 'eurostep' ? 4.6 : 3.4)) { this.startDrive(p, kind, F.inp); return true; }
    }
    if (cmd.pass && (hasBall && (free || p.state === 'inbound'))) {
      const t = this.byId(cmd.pass.to);
      const type = cmd.pass.type || 'chest';
      if (t && t.side === p.side && t !== p) {
        if (p.state === 'inbound' && this.inb && this.inb.t * 1000 < INBOUND_MIN_MS) return false;
        this.passTo(p, t, type === 'lob' || type === 'skyfeed', p.state === 'inbound' ? 'inbound' : type);
        return true;
      }
    }
    if (cmd.rise && free) { this.jump(p); return true; }
    if (cmd.swipe && free && !hasBall) { this.trySteal(p); return true; }
    if (cmd.lane && free && !hasBall) { p.stealPressT = Math.max(p.stealPressT, 0.3); return true; }
    if (cmd.wall && free && !hasBall && p.stance) { this.wallStep(p, cmd.wall > 0 ? 1 : -1, !!cmd.lunge); return true; }
    return false;
  }

  // Bot {move: id} (R3): the same move a Handle Stick gesture starts — from 'free', or chained out of
  // the running move through the shared branch window / 150 ms buffer. Package A's shared FSM when
  // present, else C's resolver.
  botMove(p, id, F, sign) {
    if (id === 'crossover') id = 'cross';
    if (!MOVES[id]) return false;
    if (!fn(MV.startMove) || !fn(MV.handlerStep)) {
      if (p.state !== 'free') return false;
      const base = MOVES[id].base || id;
      const kind = base === 'spin' || base === 'halfspin' ? 'spin' : ['cross', 'btl', 'btb', 'inout', 'hesi'].includes(base) ? 'crossover' : null;
      if (!kind) return false;
      this.startMove(p, kind, F.inp);
      return true;
    }
    const nowS = F.frame * DT;
    const o = this.nearestDefender(p);
    const ctx = { nowS, hx: attackX(p.side), pace: this.settings.pace, seq: F.frame, rate: 1, sign: sign === -1 ? -1 : sign === 1 ? 1 : 0, defender: o ? { x: o.x, z: o.z } : null, ep: -1 };
    let prev = null;
    if (p.state === 'move' && p.mv) {
      const r = fn(MV.chainMove) ? MV.chainMove(p, id, null, F.inp, F.held(PAD.sprint), nowS) : null;
      if (r === 'buffer' || r === 'mirror') return true;
      if (r !== 'start') return false;
      prev = p.mv;
      if (prev.held && fn(MV.endHeld)) MV.endHeld(p);
    } else if (p.state !== 'free') return false;
    const info = MV.startMove(p, id, ctx, prev);
    if (!info) return false;
    this.onMoveStart(p, F, info, false, prev);
    return true;
  }

  // Bot {shot: kind?} (R3): a West press at this tick (Clean Release through package C), with the
  // shared jumper timeline so the bot's held West / sub-frame release edge runs it like a human's.
  botShot(p, F, kind) {
    const set = this.shotFor(p, { pressSeq: F.frame, pressMs: 0, inp: F.inp, kind: kind && SHOTS[kind] ? kind : null });
    if (!set) return p.state === 'drive';
    if (fn(MV.startShot)) MV.startShot(p, { seq: F.frame, ms: 0, kind: set.kind, idealMs: set.idealMs, idealBar: set.idealBar, jit: set.jit, hx: attackX(p.side) });
    return true;
  }

  // Wall Step / Lunge Wall body motion (GP §11.2): a scripted lateral step relative to facing, then
  // the recovery (no control). The Jam / Body-up / Miss resolution is package C's.
  wallStep(...a) { return SIM.defense.wallStep(this, ...a); } // (p, dir, lunge)

  // Locomotion for one input frame. With package A's Truestep sim (shared/movement.js v3) the body
  // runs stepMovement(p, inp, ctx, dt) exactly as the client Predictor does; until it lands the v2
  // model runs (prediction recipe in shared/movement.js).
  locomote(p, inp, F, frozen) {
    if (p.state === 'drive' || p.state === 'move' || p.state === 'stumble' || p.state === 'stagger' || p.state === 'freeze' || p.script) return;
    if (p.state === 'shoot' && p.jumper && p.jumper.hopT < 0.35 && p.jumper.type === 'stepback') return;
    const ph = this.phase;
    p.locked = frozen || isLockedState(p.state, ph) || p.state === 'charge';
    p.hasBall = F.hasBall;
    const sprint = F.held(PAD.sprint);
    if (SIM_V3) {
      // Truestep sim (GP §5, §11.1), the exact call sequence the Predictor replays for its own body:
      //   stepMovement(p, {mx, mz, sprint, lt}, {phase, pace, target, guardX, assist}, DT)
      //   gasStep(p, DT, live)          live = phase 'play' and the ball not dead
      //   stepFacing(p, {hasBall, hx, defending, ball}, DT)   (skipped while frozen / post / Hold Ground)
      // pace and assist are the raw 0–100 room setting / seat pref. lt = "Lockstance requested and a
      // target is in range" (human LT, or the bot's {stance} command).
      const ctx = this._mctx || (this._mctx = { phase: '', pace: GP.PACE.DEFAULT, target: null, guardX: null, assist: 0 });
      const tgt = p.stanceWant && !F.hasBall ? p.stanceTarget : null;
      ctx.phase = ph; ctx.pace = this.settings.pace; ctx.target = tgt;
      ctx.guardX = tgt ? attackX(tgt.side) : null;
      ctx.assist = F.human ? this.prefsOf(p).stanceAssist : 0;
      const mi = this._minp || (this._minp = { mx: 0, mz: 0, sprint: false, lt: false });
      mi.mx = inp.mx || 0; mi.mz = inp.mz || 0; mi.sprint = sprint; mi.lt = !!tgt;
      const ev = MV.stepMovement(p, mi, ctx, DT);
      // post-Freeze slow tail (GP §7.6): speed capped at slowMul × this body's sprint top speed
      if (p.slowT > 0 && p.state === 'free' && fn(MV.speedProfile)) {
        const cap = (p.slowMul || GP.STICK.FREEZE_SLOW[1]) * MV.speedProfile(p, ctx).sprint, v = Math.hypot(p.vx, p.vz);
        if (v > cap && v > 1e-6) { p.vx *= cap / v; p.vz *= cap / v; p.spd = Math.min(p.spd ?? v, cap); }
      }
      p.stance = p.mode === 'stance';
      if (!p.stance) { p.quick = false; if (!tgt) p.stanceTarget = null; }
      // Burst Charges: a sprint launch with the ball spends one (GP §6.2); seat-only `burst{id,n}`
      if (ev & LOCO_EV.burst) this.event({ k: 'burst', id: p.id, n: p.burst }, p);
      const live = ph === 'play' && this.ball.state !== 'dead';
      MV.gasStep(p, DT, live);
      if (p.gas > p.tank) p.gas = p.tank;
      p.stamina = p.gas;
      if (!frozen && !p.post && !p.holdGround && p.state !== 'charge' && p.state !== 'inbound' && fn(MV.stepFacing)) {
        const fc = this._fctx || (this._fctx = { hasBall: false, hx: 0, defending: false, ball: null });
        fc.hasBall = F.hasBall; fc.hx = attackX(p.side); fc.ball = this.ball;
        fc.defending = !F.hasBall && this.poss >= 0 && this.poss !== p.side && this.ball.state !== 'dead';
        MV.stepFacing(p, fc, DT);
      }
      return;
    }
    p.speedMul = speedMulFor(p.r.speed) * this.paceMul();
    const gamePost = p.post;
    p.post = F.held(PAD.lt);
    stepMovementV2(p, { mx: inp.mx, mz: inp.mz, sprint }, DT);
    p.post = gamePost;
    p.gas = Math.min(p.stamina, p.tank); p.stamina = p.gas;
    p.spd = Math.hypot(p.vx, p.vz);
    if (p.spd > 0.3) p.hdg = Math.atan2(p.vx, p.vz);
  }

  iconTarget(p, k) {
    const mates = this.players.filter((m) => m.side === p.side && m !== p).sort((a, b) => a.slot - b.slot);
    return mates[k] || null;
  }

  directionalTarget(p, inp) {
    let dx = inp.mx || 0, dz = inp.mz || 0;
    if (!dx && !dz) { dx = Math.sin(p.facing); dz = Math.cos(p.facing); }
    const dl = Math.hypot(dx, dz) || 1; dx /= dl; dz /= dl;
    let best = null, bs = -1e9;
    for (const m of this.players) {
      if (m.side !== p.side || m === p) continue;
      const vx = m.x - p.x, vz = m.z - p.z, d = Math.hypot(vx, vz) || 1;
      const s = ((vx * dx + vz * dz) / d) * 3 - d * 0.08;
      if (s > bs) { bs = s; best = m; }
    }
    return best;
  }

  // ------------------------------------------------------------------ per-body update
  updateBody(p, frozen) {
    switch (p.state) {
      case 'shoot': this.updateJumper(p); break;
      case 'drive': this.updateDrive(p); break;
      // Handle Stick moves and pump fakes advance inside the shared handlerStep (one input frame each,
      // like the Predictor); package C's resolvers only run them when that isn't present
      case 'move': if (!fn(MV.handlerStep)) this.updateMove(p); break;
      case 'fake': if (!fn(MV.handlerStep)) this.updateJumper(p); break;
      case 'stumble': {
        p.stumbleT -= DT;
        p.x += p.vx * DT; p.z += p.vz * DT; p.vx *= 0.9; p.vz *= 0.9;
        p.act = 0; p.actU = clamp(1 - p.stumbleT / 0.8, 0, 1);
        if (p.stumbleT <= 0) { p.state = 'free'; p.actU = 0; }
        break;
      }
      case 'stagger': case 'freeze': {
        // scripted lock (GP §5.3): velocity eases to the outcome's speed factor; the stick is ignored
        const L = p.lock || { t: 0, dur: 0.3, mul: 0.3 };
        L.t += DT;
        const k = Math.min(1, DT / 0.1);
        p.vx += (p.vx * L.mul - p.vx) * k; p.vz += (p.vz * L.mul - p.vz) * k;
        p.x += p.vx * DT; p.z += p.vz * DT;
        if (L.t >= L.dur) {
          // post-Freeze slow tail (GP §7.6): FREEZE_SLOW[0] s at FREEZE_SLOW[1] speed after the lock
          if (p.state === 'freeze' && !p.slowSet) { p.slowT = GP.STICK.FREEZE_SLOW[0]; p.slowMul = GP.STICK.FREEZE_SLOW[1]; }
          p.state = 'free'; p.lock = null;
        }
        break;
      }
      default: break;
    }
    // slow tail clock when package C isn't timing it (C's sweep runs slowSet tails itself)
    if (p.slowT > 0 && !p.slowSet && p.state !== 'freeze') p.slowT = Math.max(0, p.slowT - DT);
    // dribble clock (GP §7.1): the bounce phase of a live dribble
    if (p.dribble === 'live' && this.ball.state === 'held' && this.ball.owner === p.id) p.dribT += DT;
    if (p.script) this.updateScript(p);
    if (p.state === 'free' && p.mode === 'hipturn' && !SIM_V3) { p.plantT -= DT; if (p.plantT <= 0) p.mode = 'run'; }
    if (p.state !== 'drive') {
      if (p.y > 0 || p.vy > 0) {
        p.vy -= PLAYER_GRAVITY * DT; p.y += p.vy * DT;
        if (p.y <= 0) { p.y = 0; p.vy = 0; if (p.state === 'recover') p.state = 'free'; }
      } else if (p.state === 'recover') p.state = 'free';
    }
    if (!p.actManual && (p.act || p.akey)) {
      p.actT += DT;
      p.actU = p.actU0 + p.actT / p.actDur;
      if (p.actU >= 1) {
        if (p.actLoop) { p.actU0 = 0; p.actT = 0; p.actU = 0; } else { p.act = 0; p.akey = 0; p.actU = 0; }
      }
    }
    if (p.press) p.shotMs = this.msSincePress(p);
    this.updateFacing(p, frozen);
    if (Math.abs(p.facing) > Math.PI) p.facing = wrap(p.facing);
  }

  // Scripted body motion (Wall Step / Lunge): lateral step, then a recovery with no control.
  updateScript(p) {
    const s = p.script;
    s.t += DT;
    if (s.t <= s.dur) {
      const v = s.v * (s.t < s.dur * 0.5 ? 1.25 : 0.75);
      p.vx = s.lx * v; p.vz = s.lz * v;
      p.x += p.vx * DT; p.z += p.vz * DT;
    } else {
      p.vx *= 0.8; p.vz *= 0.8;
      if (s.t >= s.dur + s.rec) { p.script = null; p.vx = p.vz = 0; p.spd = 0; }
    }
  }

  // ms since the West press of the current timed action, at the end of this frame (row field shotMs).
  msSincePress(p) {
    const pr = p.press;
    // a human seat's presses are on its input seq; bots and autopilot seats press on the tick clock
    const now = p.ctrl && !p.ctrl.auto ? p.ctrl.curSeq : this.tickN;
    // frames from the start of the press frame to the end of frame `now`, minus the edge offset
    return Math.max(0, Math.round((now - pr.seq + 1) * FRAME_MS - pr.ms));
  }

  updateFacing(p, frozen) {
    if (frozen || (p.state !== 'free' && p.state !== 'recover' && p.state !== 'charge')) return;
    const b = this.ball;
    const hasBall = b.state === 'held' && b.owner === p.id;
    if (p.state === 'charge') { const h = this.handler(); if (h) p.facing += wrap(Math.atan2(h.x - p.x, h.z - p.z) - p.facing) * Math.min(1, 12 * DT); return; }
    // the shared Truestep sim owns facing (stepFacing in locomote; stance inside stepMovement);
    // only post-ups and Hold Ground turn here
    if (SIM_V3 && !p.holdGround && !p.post) return;
    if (p.holdGround) {
      const o = this.byId(p.holdGround.opp);
      if (o) { p.facing += wrap(Math.atan2(attackX(o.side) - p.x, -p.z) - p.facing) * Math.min(1, 12 * DT); return; }
    }
    const sp = Math.hypot(p.vx, p.vz);
    const hx = attackX(p.side);
    let target;
    if (p.stance && p.stanceTarget) target = Math.atan2(p.stanceTarget.x - p.x, p.stanceTarget.z - p.z);
    else if (p.post) target = Math.atan2(p.x - hx, p.z);
    else if (!hasBall && this.poss >= 0 && this.poss !== p.side && b.state !== 'dead' && sp < 5.2) target = Math.atan2(b.x - p.x, b.z - p.z);
    else if (sp > 0.4) target = Math.atan2(p.vx, p.vz);
    else if (hasBall) target = Math.atan2(hx - p.x, -p.z);
    else target = Math.atan2(b.x - p.x, b.z - p.z);
    const maxTurn = (p.stance ? GP.STANCE.TURN : GP.LOCO.DEF_TURN) * Math.PI / 180 * DT;
    p.facing += clamp(wrap(target - p.facing) * Math.min(1, 12 * DT), -maxTurn, maxTurn);
  }

  startAction(p, name, u0 = 0, manual = false) {
    // row v3: a new action (not the same one continued mid-way) bumps animSeq; actSeq = the input
    // seq that started it so the owning client can adopt its predicted action.
    if (!(p.act === ACT[name] && u0 > 0)) p.animSeq = (p.animSeq + 1) & 255;
    p.actSeq = p.ctrl ? p.ctrl.curSeq : 0;
    p.act = ACT[name]; p.akey = 0; p.actT = 0; p.actDur = ACTION_DUR[name]; p.actU0 = u0; p.actU = u0;
    p.actManual = manual; p.actLoop = name === 'celebrate';
  }

  // Resolver API (§5.9): start a v3 action by ANIM key (name or index) lasting `dur` s. Bumps
  // animSeq and stamps actSeq with the current input seq.
  setAction(p, key, dur, loop = false) {
    const k = typeof key === 'number' ? key : (ANIM[key] ?? 0);
    p.animSeq = (p.animSeq + 1) & 255;
    p.actSeq = p.ctrl ? p.ctrl.curSeq : 0;
    p.act = 0; p.akey = k; p.actT = 0; p.actDur = Math.max(1e-3, dur || 1); p.actU0 = 0; p.actU = 0;
    p.actManual = false; p.actLoop = !!loop;
  }

  // Resolver API: contact lock (GP §5.3, §12). kind 'stagger' | 'freeze'; velocity eases to
  // `speedMul` × its current value for `dur` s.
  stagger(p, dur, speedMul, kind = 'stagger') {
    p.state = kind; p.lock = { t: 0, dur, mul: clamp(speedMul, 0, 1) };
    p.jumper = null; p.move = null; p.script = null; p.stance = false; p.mode = 'run';
    this.setAction(p, kind, dur);
  }

  // Resolver API: knock the ball loose from `pos` with `vel`; `lastTouch` = body (or id) that touched it last.
  looseBall(pos, vel, lastTouch) {
    const b = this.ball;
    const lt = typeof lastTouch === 'object' ? lastTouch : this.byId(lastTouch);
    Object.assign(b, {
      state: 'loose', owner: 0, pass: null, x: pos.x, y: pos.y ?? 0.9, z: pos.z, vx: vel.x || 0, vy: vel.y || 0, vz: vel.z || 0,
      flightT: 0, rimTouched: false, lastSide: lt ? lt.side : -1, lastId: lt ? lt.id : 0, noPickId: 0, noPickT: 0,
    });
  }

  collidePlayers(...a) { return SIM.contact.resolvePairs(this, ...a); } // ()

  // Ball handler barrelling into a defender who's still sliding → blocking foul (rare).
  contactFoul(...a) { return SIM.contact.foul(this, ...a); } // (a, c)

  // ------------------------------------------------------------------ shooting
  startShot(...a) { return SIM.shot.start(this, ...a); } // (p, inp, sprint)

  updateJumper(...a) { return SIM.shot.tick(this, ...a); } // (p)

  contestAt(...a) { return SIM.shot.contestAt(this, ...a); } // (side, height, x, z, hx)

  jumperBase(...a) { return SIM.shot.jumperBase(...a); } // (p, d, three, type)

  // Bot shot model (ratings + difficulty); also used by bots to value shots.
  botShotProb(...a) { return SIM.shot.botShotProb(this, ...a); } // (p, d, three, c, type = 'jumper', grade = null)

  jumperProb(...a) { return SIM.shot.jumperProb(this, ...a); } // (p, d, three, type, grade, c)

  releaseJumper(...a) { return SIM.shot.release(this, ...a); } // (p)

  launchBall(...a) { return SIM.shot.launchBall(this, ...a); } // (sx, sy, sz, tx, ty, tz, T)

  launchShot(...a) { return SIM.shot.launch(this, ...a); } // (p, make, d, kind, three, foul, ftInfo)

  assistFor(...a) { return SIM.shot.assistFor(this, ...a); } // (p)

  // ------------------------------------------------------------------ drives (layup / dunk / euro / alley-oop)
  startDrive(...a) { return SIM.finish.start(this, ...a); } // (p, kind, inp)

  rollDriveFoul(...a) { return SIM.finish.rollFoul(this, ...a); } // (p)

  driveY(...a) { return SIM.finish.driveY(...a); } // (kind, u, vert)

  drivePos(...a) { return SIM.finish.drivePos(...a); } // (dr, u)

  updateDrive(...a) { return SIM.finish.tick(this, ...a); } // (p)

  contestRim(...a) { return SIM.finish.contestRim(this, ...a); } // (p)

  finishDrive(...a) { return SIM.finish.release(this, ...a); } // (p)

  checkDriveBlock(...a) { return SIM.defense.driveBlockCheck(this, ...a); } // (p)

  // ------------------------------------------------------------------ dribble moves
  startMove(...a) { return fn(SIM.moves.start) ? SIM.moves.start(this, ...a) : false; } // (p, kind, inp) — v2 / no shared FSM

  updateMove(...a) { // (p) — v2 / no shared FSM
    if (fn(SIM.moves.tick)) return SIM.moves.tick(this, ...a);
    const p = a[0]; p.state = 'free'; p.move = null; return undefined;
  }

  ankleCheck(...a) { return SIM.moves.freezeCheck(this, ...a); } // (p, mv)

  stumble(...a) { return SIM.moves.stumble(this, ...a); } // (o, by)

  // ------------------------------------------------------------------ defence actions
  jump(...a) { return SIM.defense.rise(this, ...a); } // (p)

  trySteal(...a) { return SIM.defense.swipe(this, ...a); } // (p)

  callFoul(def, off, kind, fts) {
    this.stat(def, S.PF);
    this.tf[def.side]++;
    const bonus = this.tf[def.side] > BONUS_FOULS;
    const n = kind === 'shooting' ? fts : bonus ? 2 : 0;
    this.event({ k: 'foul', id: def.id, on: off.id, kind, fts: n });
    this.deadBall();
    this.shot = null;
    this.nextPoss = off.side;
    // H9: the coach's dead ball (subs, CPU timeout) before the FT sequence or the inbound; the FT
    // shooter is never subbed out of his own free throws
    if (n > 0) {
      this.ftPending = { shooter: off.id, n };
      this.ftSpots = this.ftLayout(off);
      this.deadBallCoach('foul', () => this.startFTs(off, n), 1.6, new Set([off.id]), 'ft');
    } else {
      const spot = { x: off.x, z: off.z };
      this.deadBallCoach('foul', () => { if (this.phase === 'play') this.setupInbound(off.side, 'side', spot, Math.max(this.shotClock, SHOT_CLOCK_OREB)); }, 1.3);
    }
  }

  // ------------------------------------------------------------------ free throws
  ftLayout(shooter) {
    const side = shooter.side, s = Math.sign(attackX(side));
    const map = new Map();
    const lz = KEY.HALF_W + 0.3;
    map.set(shooter.id, { x: s * (FT_LINE_X - 0.25), z: 0 });
    const off = this.players.filter((p) => p.side === side && p !== shooter).sort((a, b) => b.slot - a.slot);
    const def = this.players.filter((p) => p.side !== side).sort((a, b) => b.slot - a.slot);
    const offSpots = [{ x: s * (COURT.HALF_L - 3.0), z: lz }, { x: s * (COURT.HALF_L - 3.0), z: -lz }, { x: s * 5.2, z: 3.2 }, { x: s * 5.2, z: -3.2 }];
    const defSpots = [{ x: s * (COURT.HALF_L - 2.1), z: lz }, { x: s * (COURT.HALF_L - 2.1), z: -lz }, { x: s * (COURT.HALF_L - 3.9), z: lz }, { x: s * 6.2, z: -1.6 }, { x: s * 1.5, z: 0 }];
    off.forEach((p, i) => map.set(p.id, offSpots[i]));
    def.forEach((p, i) => map.set(p.id, defSpots[i]));
    return map;
  }

  startFTs(shooter, n) {
    if (this.phase !== 'play') return;
    this.ftPending = null;
    this.phase = 'ft';
    this.ft = { shooter: shooter.id, side: shooter.side, n: 1, of: n, t: 0, state: 'wait' };
    const spots = this.ftSpots || this.ftLayout(shooter);
    const hx = attackX(shooter.side);
    for (const p of this.players) {
      const sp = spots.get(p.id);
      this.resetBody(p, sp.x, sp.z, Math.atan2(hx - sp.x, -sp.z));
    }
    this.ftSpots = null;
    this.beginFT();
  }

  beginFT(...a) { return SIM.ft.start(this, ...a); } // ()

  releaseFT(...a) { return SIM.ft.release(this, ...a); } // (p)

  nextFT() {
    if (!this.ft) return;
    this.ft.n++;
    this.beginFT();
  }

  // ------------------------------------------------------------------ passing
  alleyEligible(...a) { return SIM.pass.alleyEligible(this, ...a); } // (p, t)

  passTo(...a) { return SIM.pass.throw(this, ...a); } // (p, t, lob)

  throwAlleyOop(...a) { return SIM.pass.alleyOop(this, ...a); } // (p, t)

  catchPass(...a) { return SIM.pass.catch(this, ...a); } // (t)

  interceptCheck(...a) { return SIM.pass.intercept(this, ...a); } // (o, P)

  updatePass(...a) { return SIM.pass.tick(this, ...a); } // ()

  // ------------------------------------------------------------------ ball physics
  updateBall() {
    const b = this.ball;
    if (b.state !== 'shot' && b.state !== 'loose') b.stuck = null;
    if (b.state === 'held') {
      const p = this.byId(b.owner);
      const f = p.facing;
      if (p.state === 'shoot' || p.state === 'ft' || p.state === 'drive') {
        const u = p.state === 'drive' ? clamp(p.actU, 0, 1) : 0.5;
        b.x = p.x + Math.sin(f) * 0.2; b.z = p.z + Math.cos(f) * 0.2; b.y = p.y + p.height * (0.95 + 0.25 * u);
      } else if (p.state === 'inbound') {
        b.x = p.x + Math.sin(f) * 0.3; b.z = p.z + Math.cos(f) * 0.3; b.y = p.height * 0.6;
      } else if (p.state === 'fake') {
        b.x = p.x + Math.sin(f) * 0.25; b.z = p.z + Math.cos(f) * 0.25; b.y = p.y + p.height * 0.9;
      } else if (p.dribble === 'live' && !p.post && fn(MV.dribbleBall)) {
        // dribble ball model (GP §7.1, R22): ball-hand side, bounce period from the Bounce Profile
        if (!(p.bounceT > 0)) p.bounceT = fn(K.bounceProfile) ? K.bounceProfile(p.r, p.role) : 0.25;
        MV.dribbleBall(p, p.bounceT, b);
        b.y += p.y;
      } else {
        // triple threat / dead dribble / post-up: ball held in front on the ball-hand side
        const hs = p.hand === 'L' ? 0.35 : -0.35;
        b.x = p.x + Math.sin(f + hs) * 0.38; b.z = p.z + Math.cos(f + hs) * 0.38; b.y = (p.post ? 0.7 : 0.85) * (p.height / 2) + p.y;
      }
      b.vx = p.vx; b.vz = p.vz; b.vy = p.vy;
      return;
    }
    if (b.state === 'pass') { this.updatePass(); return; }
    SIM.boards.flight(this); // shot / loose / dead: flight, rim, board, pickup (package C)
  }

  // A rolled miss that found the cylinder: pop it back over the iron and out (never into the glass).
  rimOut(...a) { return SIM.boards.rimOut(this, ...a); } // (b, hx)

  // A rolled make that caught iron above the rim plane: hop it so it drops through the middle.
  rollIn(...a) { return SIM.boards.rollIn(this, ...a); } // (b, hx)

  // Ball resting on a rim (e.g. wedged between the back iron and the glass, a gap narrower than
  // the ball): after RIM_STUCK_T knock it off sideways and resolve the shot as a miss.
  unstickRim(...a) { return SIM.boards.unstickRim(this, ...a); } // (b)

  collideRim(...a) { return SIM.boards.collideRim(this, ...a); } // (b, hx)

  collideBoard(...a) { return SIM.boards.collideBoard(this, ...a); } // (b, hx)

  checkBlock(...a) { return SIM.defense.blockCheck(this, ...a); } // (b)

  shotMissed(...a) { return SIM.boards.miss(this, ...a); } // ()

  tryPickup(...a) { return SIM.boards.claim(this, ...a); } // (b)

  scoreBasket(hx) {
    const b = this.ball;
    const team = hx > 0 ? 0 : 1;
    const sh = this.shot && !this.shot.resolved && this.shot.side === team ? this.shot : null;
    let pts = 2, by = 0, ast = 0, kind = 'putback';
    if (sh) {
      sh.resolved = true;
      by = sh.shooter; kind = sh.kind; pts = sh.ft ? 1 : sh.three ? 3 : 2; ast = sh.ft ? 0 : sh.ast;
    } else {
      const lt = this.byId(b.lastId);
      if (lt && lt.side === team) { by = lt.id; this.stat(lt, S.FGA); }
    }
    this.score[team] += pts;
    const shooter = this.byId(by);
    if (shooter) {
      this.stat(shooter, S.PTS, pts);
      if (sh && sh.ft) this.stat(shooter, S.FTM);
      else { this.stat(shooter, S.FGM); if (sh && sh.three) this.stat(shooter, S.TPM); }
    }
    if (ast) this.stat(this.byId(ast), S.AST);
    const andOne = !!(sh && sh.foul && !sh.ft);
    const swish = !b.rimTouched && !b.boardTouched && kind !== 'dunk' && kind !== 'alleyoop';
    this.event({ k: 'score', team, pts, by, ast, swish, kind, hx, andOne });
    b.state = 'dead'; b.owner = 0; b.vx *= 0.15; b.vz *= 0.15;
    this.reboundable = false;
    this.assist = null;
    this.shot = null;
    if (sh && sh.ft) {
      this.event({ k: 'ftresult', id: by, make: true, n: sh.ft.n, of: sh.ft.of });
      if (!sh.ft.last) { this.later(1.0, () => this.nextFT(), 'ft'); return; }
    }
    if (andOne) { this.callFoul(this.byId(sh.foul), shooter, 'shooting', 1); return; }
    this.nextPoss = 1 - team;
    const late = this.quarter >= QUARTERS && this.clock < Math.min(120, this.settings.quarter / 6);
    if (late || (sh && sh.ft)) this.clockRun = false;
    const keep = this.clockRun;
    this.deadBallCoach('score', () => { if (this.phase === 'play') this.setupInbound(1 - team, 'base', null, null, keep); }, 1.1);
  }

  // ------------------------------------------------------------------ rules / clocks
  ftBusy() { return this.phase === 'ft' || !!this.ftPending || this.hasTimer('ft'); }

  rules() {
    if (this.phase !== 'play') return;
    const b = this.ball;
    if (this.clockRun && this.clock > 0) {
      this.clock = Math.max(0, this.clock - DT);
      const owner = b.state === 'held' ? this.byId(b.owner) : null;
      const inbounding = owner && owner.state === 'inbound';
      const scRun = !this.scOff && this.poss >= 0 && !inbounding &&
        (b.state === 'held' || b.state === 'pass' || b.state === 'loose' || (b.state === 'shot' && !b.rimTouched));
      if (scRun) this.shotClock = Math.max(0, this.shotClock - DT);
    }
    if (this.clock <= 0 && !this.tipLive && !this.hasTimer('tip')) {
      this.clockRun = false;
      if (b.state !== 'shot' && !this.ftBusy()) { this.endPeriod(); return; }
    }
    if (this.shotClock <= 0 && !this.scOff && this.poss >= 0 && this.clock > 0 &&
      (b.state === 'held' || b.state === 'pass' || (b.state === 'loose' && !b.rimTouched))) {
      const owner = b.state === 'held' ? this.byId(b.owner) : null;
      if (!(owner && owner.state === 'inbound')) {
        const spot = { x: b.x, z: b.z };
        this.turnover(1 - this.poss, 'Shot clock violation', spot);
        return;
      }
    }
    const out = (x, z) => Math.abs(x) > COURT.HALF_L || Math.abs(z) > COURT.HALF_W;
    if (b.state === 'held') {
      const p = this.byId(b.owner);
      if (p.state !== 'inbound' && p.state !== 'drive' && p.y < 0.05 && out(p.x, p.z)) {
        this.turnover(1 - p.side, 'Out of bounds', { x: p.x, z: p.z });
      }
    } else if (b.state === 'loose' && b.y < BALL_R + 0.06 && out(b.x, b.z) && b.lastSide >= 0) {
      const to = 1 - b.lastSide;
      // offence keeps it: after a rim-touch miss that's an offensive-rebound reset, otherwise keep the clock (min 5)
      const sc = to !== this.poss ? null : b.rimTouched ? SHOT_CLOCK_OREB : Math.max(this.shotClock, 5);
      this.turnover(to, 'Out of bounds', { x: b.x, z: b.z }, sc);
    }
  }

  // ------------------------------------------------------------------ net
  // Snapshot v3 (§5.5): to = timeouts left, hd = hold seconds left (0 = none), hw = index into
  // HOLD_WHY (Dead-Ball Holds, the pregame and halftime count as holds for the Skip Vote), sw only
  // while a human-controlled shooter is in a timed shot / finish / FT.
  snapshot() {
    const b = this.ball;
    let hd = 0, hw = 0;
    if (this.hold) { hd = this.hold.dur - this.hold.t; hw = HOLD_WHY.indexOf(this.hold.why); }
    else if (this.phase === 'pregame') { hd = this.phaseT; hw = HOLD_WHY.indexOf('pregame'); }
    else if (this.phase === 'break' && this.quarter === 2) { hd = this.phaseT; hw = HOLD_WHY.indexOf('half'); }
    const snap = {
      t: 's', k: this.tickN, c: r2(this.clock), sc: r2(this.shotClock), q: this.quarter, ph: this.phase, pt: r1(Math.max(0, this.phaseT)),
      s: [this.score[0], this.score[1]], po: this.poss, tf: [this.tf[0], this.tf[1]], to: [this.to[0], this.to[1]],
      hd: r1(Math.max(0, hd)), hw: Math.max(0, hw),
      b: [r2(b.x), r2(b.y), r2(b.z), BSTATE.indexOf(b.state), b.state === 'held' ? b.owner : 0, r2(b.vx), r2(b.vy), r2(b.vz)],
      p: this.players.map((p) => this.rowOf(p)),
    };
    const sw = this.shotWindow();
    if (sw) snap.sw = sw;
    return snap;
  }

  // sw = [id, ideal ms, window ms, pressure 0..1] for the first human in a timed release. Package C's
  // Clean Release state (p.shot / p.fin with ideal, w, P) is used when present; until it lands the
  // v2 frame meter is expressed in the same units, so the HUD's Pocket matches the live grading.
  shotWindow() {
    for (const p of this.players) {
      if (!p.ctrl) continue;
      const v3 = p.state === 'shoot' ? p.shot : p.state === 'drive' ? p.fin : null;
      if (v3 && Number.isFinite(v3.ideal) && Number.isFinite(v3.w)) {
        return [p.id, Math.round(v3.ideal), r1(v3.w), r2(clamp(v3.P ?? v3.P0 ?? 0, 0, 1))];
      }
      const ftWait = p.state === 'ft' && this.ft && this.ft.shooter === p.id && this.ft.state === 'wait' && p.shootHold > 0;
      if ((p.state === 'shoot' && p.jumper) || ftWait) {
        const pw = ftWait ? FT_PERFECT_W : METER_PERFECT_W;
        const ideal = Math.round((METER_SWEET * METER_FRAMES - 1) * FRAME_MS);
        const w = r1(2 * pw * METER_FRAMES * FRAME_MS);
        let P = 0;
        if (!ftWait) {
          const hx = attackX(p.side);
          P = clamp((1 - this.contestAt(p.side, p.height, p.x, p.z, hx)) / 0.2, 0, 1);
        }
        return [p.id, ideal, w, r2(P)];
      }
    }
    return null;
  }

  // Player row v3 (§5.6): 18 fields via encodeRow. animKey = the v3 action key (setAction), else the
  // v2 action mapped by animKeyFor; shotMs = ms since the West press while a timed release runs.
  rowOf(p) {
    const R = this._row || (this._row = {});
    const A = this._ak || (this._ak = { act: 0, state: 'free', variant: null });
    A.act = p.act; A.state = p.state; A.variant = p.act === ACT.jumpshot && p.jumper ? p.jumper.type : null;
    R.id = p.id; R.x = p.x; R.z = p.z; R.y = p.y; R.vx = p.vx; R.vz = p.vz; R.facing = p.facing;
    R.pstate = PSTATE.indexOf(p.state);
    R.gas = p.gas;
    const timed = p.state === 'shoot' || (p.state === 'ft' && p.shootHold > 0);
    R.shotMs = !timed ? 0 : p.press ? p.shotMs : Math.round(((p.shootHold - 1) * 1000) / TICK_HZ);
    R.lastSeq = p.ctrl ? p.ctrl.lastSeq : 0;
    R.animU = clamp(p.actU, 0, 1);
    let ak = p.akey || animKeyFor(A);
    if (!ak && p.mode === 'hipturn') ak = ANIM.hipturn;
    R.animKey = ak;
    R.flags = this.flagsOf(p);
    R.animSeq = p.animSeq; R.burst = p.burst; R.energy = Math.round(100 * p.tank); R.actSeq = p.actSeq;
    return encodeRow(R);
  }

  // Row flags (§5.6). Locomotion bits (stance, quick, plant, gas, tired) come from the shared
  // locoFlags so the Predictor computes the same ones for its own body.
  flagsOf(p) {
    const b = this.ball;
    const hasBall = b.state === 'held' && b.owner === p.id;
    let f;
    if (fn(MV.locoFlags)) f = MV.locoFlags(p);
    else {
      f = 0;
      if (p.stance) { f |= FLAG.stance; if (p.quick) f |= FLAG.quick; }
      if (p.mode === 'plant') f |= FLAG.plant;
      if (p.sprintHeld && p.gas >= GP.GAS.SPRINT_MIN) f |= FLAG.gas;
      if (p.gas < GP.GAS.TIRED) f |= FLAG.tired;
    }
    // Feel Core bits (shared feelFlags, the Predictor computes the same): ballL, dead, triple, boost,
    // the move's side, protect (Hip Tuck)
    if (fn(MV.feelFlags)) f |= MV.feelFlags(p, hasBall);
    else {
      if (hasBall && p.hand === 'L') f |= FLAG.ballL;
      const mv = p.move;
      if (mv && (mv.lx * mv.fz - mv.lz * mv.fx) > 0) f |= FLAG.side;
    }
    if (p.script && p.script.side) f |= FLAG.side; // a Wall Step's side
    if (p.armbar && hasBall) f |= FLAG.armbar;
    if (p.hands > 0) f |= FLAG.handsUp;
    if (p.holdGround) f |= FLAG.hold;
    if (p.post) f |= FLAG.post;
    if (p.ai.screen) f |= FLAG.screen;
    if (p.deny) f |= FLAG.deny;
    if (p.help || (this.tai[p.side] && this.tai[p.side].helper === p.id)) f |= FLAG.help;
    if (hasBall && p.dribble === 'dead') f |= FLAG.dead;
    if (hasBall && p.dribble === 'triple') f |= FLAG.triple;
    if (p.state === 'charge') f |= FLAG.charge;
    if (p.state === 'freeze') f |= FLAG.freeze;
    if (p.boostT > 0) f |= FLAG.boost;
    if ((p.act === ACT.block || p.akey === ANIM.contest || p.akey === ANIM.block || p.akey === ANIM.vert) && p.y > 0) f |= FLAG.airContest;
    return f;
  }
}

function MOVE_R(p) { return 0.36 * (p.height / 2); }

export { TEAMS, S as STAT };
