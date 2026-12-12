// Shared between server (Node) and client (browser). Units: metres, seconds.
// Court axes: x = length (side 0 "home" attacks +x), z = width, y = up.

export const COURT = { HALF_L: 14, HALF_W: 7.5 };
export const RIM = { X: 12.425, Y: 3.05, R: 0.23, TUBE: 0.012 };
export const BOARD = { X: 12.8, Y0: 2.9, Y1: 3.97, HALF_W: 0.915 };
export const KEY = { HALF_W: 2.45, LEN: 5.8 };
export const BALL_R = 0.12;
export const GRAVITY = 9.8;
export const PLAYER_GRAVITY = 8.0;
export const THREE_R = 6.75;
export const THREE_CORNER_Z = 6.6;
export const FT_LINE_X = 8.2;          // |x| of the free-throw line (5.8 m from the baseline)

export const TICK_HZ = 60;
export const DT = 1 / TICK_HZ;
export const SNAPSHOT_HZ = 20;

// Shot meter: counted in input frames (1 frame = 1/60 s), so latency can't change your timing.
// The meter starts at frame 1 on the shoot press (jumpers, step-backs, post hooks and free throws;
// layups/dunks/euros have no meter) and fills to 1.0 at METER_FRAMES. Release at the sweet spot.
export const METER_FRAMES = 48;
export const METER_SWEET = 0.88;       // fraction of the meter where the green window sits
export const METER_PERFECT_W = 0.05;   // ± window for a "perfect" jumper
export const FT_PERFECT_W = 0.09;      // ± window for a "perfect" free throw (wider)
export const METER_MAX = Math.ceil(METER_FRAMES * 1.3); // auto-release frame if never let go
export const JUMP_FRAME = 21;          // jump-shot take-off frame (peak lands on the sweet spot)
export const STEPBACK_FRAMES = 21;     // step-back hop length inside the same meter

// Shot selection distances (from the rim centre, metres)
export const DRIVE_RANGE = 3.4;        // layup / dunk when moving at the rim inside this
export const EURO_RANGE = 4.6;         // eurostep when moving at the rim with lateral stick inside this
export const HOOK_RANGE = 4.5;         // post hook when holding post inside this

export const MOVE = { ACCEL: 32, SPEED: 4.6, SPRINT: 7.1, RADIUS: 0.36, DRIBBLE_MUL: 0.93, POST_MUL: 0.5 };

export const QUARTERS = 4;
export const QUARTER_SECONDS = 300;    // default room quarter length (v3 R24: 5:00)
export const OT_SECONDS = 60;
export const SHOT_CLOCK = 24;
export const SHOT_CLOCK_OREB = 14;
export const TEAM_SIZE = 5;
export const BONUS_FOULS = 5;          // team fouls per period before the bonus (6th+ foul = 2 FTs)

// Fictional franchises only. primary/secondary/accent are CSS hex colours, court = paint colour.
export const TEAMS = [
  { key: 'owls', city: 'Harbor City', name: 'Night Owls', short: 'HCO', primary: '#1f3a93', secondary: '#f5c242', accent: '#ffffff', court: '#1b2f6e' },
  { key: 'flares', city: 'Sunvale', name: 'Solar Flares', short: 'SVF', primary: '#e8590c', secondary: '#1c1c1c', accent: '#ffd43b', court: '#b5410a' },
  { key: 'tide', city: 'Coral Bay', name: 'Tidebreakers', short: 'CBT', primary: '#0b7a75', secondary: '#f1f3f5', accent: '#ff8787', court: '#0a5e5a' },
  { key: 'coyotes', city: 'Redrock', name: 'Copper Coyotes', short: 'RRC', primary: '#b04a24', secondary: '#2b2118', accent: '#e9c46a', court: '#8a3a1c' },
  { key: 'yetis', city: 'Frostline', name: 'Yetis', short: 'FRY', primary: '#e9f1f7', secondary: '#2f5d8a', accent: '#8ecae6', court: '#2f5d8a' },
  { key: 'ridgebacks', city: 'Granite Peaks', name: 'Ridgebacks', short: 'GPR', primary: '#4a4e69', secondary: '#c9ada7', accent: '#f2e9e4', court: '#3a3d55' },
  { key: 'salamanders', city: 'Ember Falls', name: 'Salamanders', short: 'EFS', primary: '#9d0208', secondary: '#ffba08', accent: '#370617', court: '#7a0206' },
  { key: 'windrunners', city: 'Prairie Hill', name: 'Windrunners', short: 'PHW', primary: '#2d6a4f', secondary: '#d8f3dc', accent: '#ffb703', court: '#225440' },
];

// Positions in slot order. height = nominal standing height (m) for that role.
export const ROLES = [
  { role: 'PG', height: 1.91 },
  { role: 'SG', height: 1.96 },
  { role: 'SF', height: 2.01 },
  { role: 'PF', height: 2.06 },
  { role: 'C', height: 2.12 },
];

// State codes in snapshots. Append-only: v2 indices 0..7 are kept (v3 §5.4).
export const PSTATE = ['free', 'shoot', 'drive', 'recover', 'move', 'stumble', 'ft', 'inbound',
  'plant', 'freeze', 'stagger', 'catch', 'fake', 'post', 'screen', 'charge', 'hipturn'];
// DEPRECATED (v2 action vocabulary): the wire carries ANIM_KEYS (row field animKey) since v3 Wave 0.
// Kept until the bots/HUD migrate (removed in Wave 3).
export const ACTIONS = ['none', 'jumpshot', 'layup', 'dunk', 'alleyoop', 'eurostep', 'crossover', 'spin', 'stepback',
  'pass', 'steal', 'block', 'rebound', 'freethrow', 'celebrate'];
export const BSTATE = ['held', 'shot', 'pass', 'loose', 'dead'];
// Clip lengths (s) of the timed actions; actionU in snapshots is progress through these.
export const ACTION_DUR = {
  none: 1, jumpshot: 1.1, layup: 0.9, dunk: 1.0, alleyoop: 1.0, eurostep: 0.7, crossover: 0.35, spin: 0.5,
  stepback: 0.35, pass: 0.4, steal: 0.4, block: 0.9, rebound: 0.9, freethrow: 1.6, celebrate: 2.0,
};

// DEPRECATED v2 button bits. The wire uses PAD (below) since v3 Wave 0; kept only as an alias table.
export const BTN = {
  sprint: 1, shoot: 2, pass: 4, steal: 8, switch: 16, cross: 32, spin: 64, lob: 128,
  icon1: 256, icon2: 512, icon3: 1024, icon4: 2048, post: 4096,
};

export const attackX = (side) => (side === 0 ? RIM.X : -RIM.X);

export function isThree(x, z, hoopX) {
  if (Math.abs(z) >= THREE_CORNER_Z && Math.sign(x) === Math.sign(hoopX)) return true;
  return Math.hypot(x - hoopX, z) > THREE_R;
}

// =================================================================================================
// v3 contract (docs/V3_DESIGN.md §5.4). Everything below is shared by the server and the client.
// Numbers are tagged `SOURCED <url>` or `ESTIMATED` (our tuning value).
// =================================================================================================

// ------------------------------------------------------------------ input: virtual pad (GP §3.1)
// West = shoot, South = pass, East = bounce, North = lob, LT/LB/RB shoulders, Tags 1–4, Hack, Twirl.
export const PAD = {
  sprint: 1, shoot: 2, pass: 4, bounce: 8, lob: 16, lt: 32, lb: 64, rb: 128,
  icon1: 256, icon2: 512, icon3: 1024, icon4: 2048, hack: 4096, spin: 8192,
};
export const PAD_MASK = 0x3fff;
export const PAD_ICONS = [PAD.icon1, PAD.icon2, PAD.icon3, PAD.icon4];

// ------------------------------------------------------------------ difficulty (R1)
export const TIERS = ['Walk-On', 'JV', 'Varsity', 'Starter', 'All-League', 'Legend'];
export const DEFAULT_TIER = 2;
// v2 lobbies sent 0..3 (rookie/pro/all-star/legend); they map onto these tiers (R1).
export const LEGACY_DIFFICULTY_TIER = [0, 1, 2, 4];

// ------------------------------------------------------------------ game flow (§5.4)
export const ROSTER_SIZE = 9;
export const TIMEOUTS = 7;
export const HOLD = { replayMin: 1.2, timeoutSolo: 8, timeoutMulti: 6, timeoutMin: 3, pregameFull: 26, pregameQuick: 8, halfFull: 20, halfQuick: 12 };
export const INBOUND_MIN_MS = 450;

// ------------------------------------------------------------------ animation vocabulary (ANIM §8.3 + passfake)
// Index 0 = none. Order is the wire format: append only.
export const ANIM_KEYS = [
  'none',
  // handle (Probes / Breakaways / Feel-Outs / protect)
  'hesi', 'inout', 'cross', 'btl', 'btb', 'spin', 'halfspin', 'stepback', 'snatchback', 'rock', 'rock_x', 'jab', 'rip',
  'bk_cross', 'bk_btl', 'bk_btb', 'bk_hesi', 'bk_spin', 'protect', 'pickup', 'triple', 'handswitch',
  // shots
  'jumper', 'quick', 'pullup', 'fade', 'hop', 'pump', 'hook', 'postfade', 'ft', 'ft_routine',
  // finishes
  'gather', 'layup', 'reverse', 'floater', 'scoop', 'euro', 'hopstep', 'spinlay', 'cradle', 'airswitch',
  'dunk2', 'dunk1', 'tomahawk', 'standdunk', 'hang', 'oop2', 'oop1', 'putback', 'tip',
  // passing
  'pass_chest', 'pass_bounce', 'pass_overhead', 'pass_push', 'pass_lob', 'pass_wrap', 'pass_btb', 'pass_jump', 'handoff',
  'inbound_hold', 'inbound_pass', 'catch', 'catch_high', 'catch_low', 'catch_dip',
  // defense
  'wall', 'lunge', 'hipturn', 'closeout', 'contest', 'vert', 'block', 'chase', 'swipe', 'overreach', 'lanejump', 'charge', 'charge_fall', 'pullchair',
  // boards / post / screens
  'rebound', 'rebound1', 'swim', 'chin', 'backdown', 'dropstep', 'postspin', 'posthop', 'shimmy', 'faceup', 'screen_set', 'roll', 'pop', 'slip', 'screen_turn',
  // contact
  'flinch', 'bump', 'stagger', 'freeze', 'drop', 'fall', 'getup', 'fumble',
  // flow
  'jumpball', 'jumpring', 'celebrate', 'hi5', 'chestbump', 'dejected', 'foul_ack', 'palms', 'call',
  // appended (R6)
  'passfake',
];
export const ANIM = Object.freeze(Object.fromEntries(ANIM_KEYS.map((k, i) => [k, i])));

// ------------------------------------------------------------------ snapshot row v3 (§5.6)
export const ROW = { id: 0, x: 1, z: 2, y: 3, vx: 4, vz: 5, facing: 6, pstate: 7, gas: 8, shotMs: 9, lastSeq: 10, animU: 11, animKey: 12, flags: 13, animSeq: 14, burst: 15, energy: 16, actSeq: 17 };
export const ROW_LEN = 18;
const ROW_KEYS = Object.keys(ROW);

// Row field 13 bitmask (§5.6). Values are masks.
export const FLAG = {
  ballL: 1 << 0,      // ball in the left hand
  side: 1 << 1,       // side selector for sided keys; 1 = left
  stance: 1 << 2,     // Lockstance (user LT or AI on-ball)
  quick: 1 << 3,      // Quickslide
  handsUp: 1 << 4,    // Hands High
  hold: 1 << 5,       // Hold Ground (box-out)
  post: 1 << 6,       // Seal / post
  screen: 1 << 7,     // setting or holding a screen
  deny: 1 << 8,       // deny stance
  gas: 1 << 9,        // sprint held and gas >= 0.05
  armbar: 1 << 10,    // Arm Bar
  hipride: 1 << 11,   // Hip Lock (defender pinned)
  plant: 1 << 12,     // locomotion plant-cut
  help: 1 << 13,      // off-ball help stance
  tired: 1 << 14,     // gas < 0.25
  protect: 1 << 15,   // Hip Tuck window
  dead: 1 << 16,      // dribble picked up
  triple: 1 << 17,    // triple threat
  charge: 1 << 18,    // Plant (take charge)
  freeze: 1 << 19,    // Freeze stun
  boost: 1 << 20,     // Breakaway exit boost
  airContest: 1 << 21, // contesting in the air
};
export const FLAG_MASK = (1 << 22) - 1;

const q2 = (v) => Math.round((+v || 0) * 100) / 100;
const q3 = (v) => Math.round((+v || 0) * 1000) / 1000;
const qi = (v) => Math.round(+v || 0);
const clampN = (v, a, b) => (v < a ? a : v > b ? b : v);

// body → row array (the single row codec used by the server; §5.4). `pstate` and `animKey` may be
// indices or names. Values are quantized exactly as they go on the wire.
export function encodeRow(b) {
  const ps = typeof b.pstate === 'string' ? Math.max(0, PSTATE.indexOf(b.pstate)) : qi(b.pstate);
  const ak = typeof b.animKey === 'string' ? (ANIM[b.animKey] ?? 0) : qi(b.animKey);
  return [
    qi(b.id), q2(b.x), q2(b.z), q2(b.y), q2(b.vx), q2(b.vz), q2(b.facing), ps,
    q2(clampN(+b.gas || 0, 0, 1)), Math.max(0, qi(b.shotMs)), Math.max(0, qi(b.lastSeq)), q3(clampN(+b.animU || 0, 0, 1)),
    ak, (b.flags | 0) & FLAG_MASK, (b.animSeq | 0) & 255, clampN(qi(b.burst), 0, 3), clampN(qi(b.energy), 0, 100), Math.max(0, qi(b.actSeq)),
  ];
}

// v2 action index → ANIM key name (row field 12 of a 13-field v2 row).
const V2_ANIM = {
  none: 'none', jumpshot: 'jumper', layup: 'layup', dunk: 'dunk2', alleyoop: 'oop2', eurostep: 'euro', crossover: 'cross',
  spin: 'spin', stepback: 'stepback', pass: 'pass_chest', steal: 'swipe', block: 'block', rebound: 'rebound',
  freethrow: 'ft', celebrate: 'celebrate',
};

// row array → object keyed like ROW (the single row codec used by the client). Accepts a v2 13-field
// row too (gas = stamina, shotMs from the frame count, animKey from the v2 action), so a client
// talking to an older server still works. Pass `out` to reuse an object.
export function decodeRow(a, out = {}) {
  if (a.length >= ROW_LEN) {
    for (let i = 0; i < ROW_LEN; i++) out[ROW_KEYS[i]] = a[i];
    return out;
  }
  out.id = a[0]; out.x = a[1]; out.z = a[2]; out.y = a[3]; out.vx = a[4]; out.vz = a[5]; out.facing = a[6]; out.pstate = a[7];
  out.gas = a[8] ?? 1; out.shotMs = Math.round(((a[9] | 0) * 1000) / TICK_HZ); out.lastSeq = a[10] | 0; out.animU = a[11] || 0;
  out.animKey = ANIM[V2_ANIM[ACTIONS[a[12] | 0]] || 'none'];
  out.flags = 0; out.animSeq = 0; out.burst = 3; out.energy = 100; out.actSeq = 0;
  return out;
}

// DEPRECATED compatibility helper: ANIM key → closest v2 ACTIONS name (for renderers that still
// select v2 clips by action name). Unknown/new keys → 'none'.
const ANIM_V2 = (() => {
  const m = new Map();
  const put = (action, keys) => { for (const k of keys) m.set(ANIM[k], action); };
  put('jumpshot', ['jumper', 'quick', 'pullup', 'fade', 'hop', 'hook', 'postfade']);
  put('layup', ['gather', 'layup', 'reverse', 'floater', 'scoop', 'hopstep', 'spinlay', 'cradle', 'airswitch', 'tip']);
  put('dunk', ['dunk2', 'dunk1', 'tomahawk', 'standdunk', 'hang', 'putback']);
  put('alleyoop', ['oop2', 'oop1']);
  put('eurostep', ['euro']);
  put('crossover', ['cross', 'bk_cross', 'btl', 'bk_btl', 'btb', 'bk_btb', 'inout', 'hesi', 'bk_hesi']);
  put('spin', ['spin', 'bk_spin', 'halfspin']);
  put('stepback', ['stepback', 'snatchback']);
  put('pass', ['pass_chest', 'pass_bounce', 'pass_overhead', 'pass_push', 'pass_lob', 'pass_wrap', 'pass_btb', 'pass_jump', 'handoff', 'inbound_pass', 'passfake']);
  put('steal', ['swipe', 'lanejump', 'overreach']);
  put('block', ['block', 'contest', 'vert', 'chase']);
  put('rebound', ['rebound', 'rebound1', 'jumpball']);
  put('freethrow', ['ft', 'ft_routine']);
  put('celebrate', ['celebrate', 'hi5', 'chestbump']);
  return m;
})();
export const v2ActionOf = (animKey) => ANIM_V2.get(animKey | 0) || 'none';

// ------------------------------------------------------------------ gameplay tables (GP §7.3, §8.1, §9.2, §10.1)
// Durations/windows here are the single source of truth for gameplay timing; clips are authored to
// match them within ±0.01 s (R7, CA-15).
// fwd: {k:'v0', v} = forward speed as a fraction of the entry speed; {k:'m', v} = net forward
// displacement in metres (negative = backwards); {k:'decel', v} = decelerate to v·v0 and hold;
// {k:'stop'} = stop. exposure = [u0, u1, value] (steal exposure inside that span of u).
const mv = (o) => Object.freeze(o);
const BASE_MOVES = {
  hesi: mv({ name: 'Hesi', gesture: 'FLICK B', dur: 0.40, latDisp: 0, fwd: { k: 'decel', v: 0.35 }, handAfter: 'same', exposure: [0.15, 0.60, 0.35], branchOpen: 0.55, shotOpen: 0.40, animKey: 'hesi', freezeCheck: true }),
  hesihold: mv({ name: 'Hesi Hold', gesture: 'HOLD B', dur: 0.80, held: true, latDisp: 0, fwd: { k: 'stop' }, handAfter: 'same', exposure: [0, 1, 0.35], branchOpen: null, shotOpen: null, onRelease: true, animKey: 'hesi', freezeCheck: true }),
  inout: mv({ name: 'In-and-Out', gesture: 'FLICK F|FB', dur: 0.40, latDisp: 0.25, latReturn: true, fwd: { k: 'v0', v: 0.8 }, handAfter: 'same', exposure: [0.20, 0.50, 0.20], branchOpen: 0.55, shotOpen: 0.40, animKey: 'inout' }),
  cross: mv({ name: 'Crossover', gesture: 'FLICK FO', dur: 0.45, latDisp: 0.90, fwd: { k: 'v0', v: 0.85 }, handAfter: 'swap', exposure: [0.30, 0.60, 0.28], branchOpen: 0.55, shotOpen: 0.40, animKey: 'cross', freezeCheck: true }),
  btl: mv({ name: 'Between-the-Legs', gesture: 'FLICK O', dur: 0.50, latDisp: 0.60, fwd: { k: 'm', v: -0.20 }, handAfter: 'swap', exposure: [0.30, 0.60, 0.20], branchOpen: 0.55, shotOpen: 0.40, animKey: 'btl', freezeCheck: true }),
  btb: mv({ name: 'Behind-the-Back', gesture: 'FLICK KO', dur: 0.55, latDisp: 1.00, fwd: { k: 'v0', v: 0.6 }, handAfter: 'swap', exposure: [0.30, 0.70, 0.45], branchOpen: 0.60, shotOpen: 0.45, animKey: 'btb', freezeCheck: true }),
  stepback: mv({ name: 'Rewind Step', gesture: 'FLICK K', dur: 0.60, hop: 0.35, latDisp: 0, fwd: { k: 'm', v: -1.10 }, handAfter: 'same', exposure: [0.10, 0.40, 0.20], branchOpen: 0.60, shotOpen: 0.58, animKey: 'stepback', freezeCheck: true }),
  snatch: mv({ name: 'Snatchback', gesture: 'RT+FLICK K (v0 > 3 m/s)', dur: 0.45, latDisp: 0, fwd: { k: 'm', v: -0.90 }, handAfter: 'same', exposure: [0.20, 0.45, 0.20], branchOpen: 0.55, shotOpen: 0.45, animKey: 'snatchback', freezeCheck: true, minV0: 3 }),
  halfspin: mv({ name: 'Half Twirl', gesture: 'ROTATE half', dur: 0.50, latDisp: 0.50, arc: true, fwd: { k: 'v0', v: 0.3 }, handAfter: 'same', exposure: [0.20, 0.60, 0.35], branchOpen: 0.60, shotOpen: 0.45, animKey: 'halfspin', freezeCheck: true }),
  spin: mv({ name: 'Twirl', gesture: 'ROTATE full | X', dur: 0.75, latDisp: 1.10, arc: true, fwd: { k: 'v0', v: 0.6 }, handAfter: 'swap', exposure: [0.25, 0.65, 0.45], branchOpen: 0.65, shotOpen: 0.50, animKey: 'spin', freezeCheck: true }),
  sizeup: mv({ name: 'Feel-Out beat', gesture: 'ROCK (spd < 1.5)', dur: 0.35, durHnd: [65, 0.40, 92, 0.30], latDisp: 0.15, fwd: { k: 'stop' }, handAfter: 'swap', exposure: [0, 1, 0.35], branchOpen: 0.50, shotOpen: 0.40, animKey: 'rock', animKeySwap: 'rock_x', maxSpd: 1.5 }),
  tuck: mv({ name: 'Hip Tuck', gesture: 'tap LT (< 200 ms)', dur: 0.25, latDisp: 0, fwd: { k: 'v0', v: 0.75, t: 0.4 }, handAfter: 'same', exposure: [0, 1, 0.04], branchOpen: 0.6, shotOpen: 0.6, animKey: 'protect', burstFree: true }),
  armbar: mv({ name: 'Arm Bar', gesture: 'hold LT, defender behind (> 120°) within 1.2 m', dur: null, held: true, latDisp: 0, fwd: { k: 'v0', v: 0.9 }, handAfter: 'far', exposure: [0, 1, 0.06], branchOpen: null, shotOpen: null, onRelease: true, animKey: null, flagOnly: 'armbar' }),
};
// Breakaway (RT) versions: dur ×0.9, lateral ×1.3, forward ×1.1, exposure ×1.1 (GP §7.3).
const ESC = { hesi: 'bk_hesi', inout: 'inout', cross: 'bk_cross', btl: 'bk_btl', btb: 'bk_btb', spin: 'bk_spin' };
export const MOVES = Object.freeze({
  ...BASE_MOVES,
  ...Object.fromEntries(Object.entries(ESC).map(([id, key]) => {
    const b = BASE_MOVES[id];
    const fwd = b.fwd.k === 'v0' || b.fwd.k === 'm' ? { ...b.fwd, v: Math.round(b.fwd.v * 1.1 * 1000) / 1000 } : b.fwd;
    return [`${id}_esc`, mv({
      ...b, name: `${b.name} Breakaway`, gesture: `RT+${b.gesture}`, esc: true, base: id,
      dur: Math.round(b.dur * 0.9 * 1000) / 1000, latDisp: Math.round(b.latDisp * 1.3 * 1000) / 1000, fwd,
      exposure: [b.exposure[0], b.exposure[1], Math.round(b.exposure[2] * 1.1 * 1000) / 1000], animKey: key, gasFlag: id === 'inout',
    })];
  })),
});

// Jumper launchers (GP §8.1). ideal = ms from press; takeoffMs = ms before ideal; wMul = kind width ×.
// SOURCED band 560–610 ms https://www.nba2klab.com/videos/2k25-pure-green-window , 563 ms centre
// https://www.nba2klab.com/shooting-comparison ; quick catch ~180 ms faster https://www.nba2klab.com/videos/nba-2k26-how-to-shoot
export const SHOTS = Object.freeze({
  set: mv({ name: 'Pocket Jumper', ideal: 560, wMul: 1.00, takeoffMs: 250, animKey: 'jumper' }),
  pullup: mv({ name: 'Pull-Up', ideal: 600, wMul: 0.92, takeoffMs: 250, animKey: 'pullup' }),
  fade: mv({ name: 'Lean-Away', ideal: 640, wMul: 0.85, takeoffMs: 280, animKey: 'fade' }),
  quick: mv({ name: 'Quick Pocket Catch', ideal: 380, wMul: 1.00, takeoffMs: 200, animKey: 'quick' }),
  stepjump: mv({ name: 'Rewind jumper', ideal: 560, wMul: 0.92, takeoffMs: 250, fromLanding: true, animKey: 'jumper' }),
  hook: mv({ name: 'Post Hook', ideal: 520, wMul: 1.10, takeoffMs: 200, rating: 'close', animKey: 'hook' }),
  heave: mv({ name: 'Heave', ideal: 600, wMul: 0.20, takeoffMs: 250, animKey: 'jumper' }),
});

// Finishes (GP §9.2). takeoff = metres from the rim; gather = s; ideal = ms (timed finishes only).
export const FINISHES = Object.freeze({
  glide: mv({ name: 'Glide', takeoff: 1.7, gather: 0.45, ideal: 630, timed: true, animKey: 'layup' }),
  standlay: mv({ name: 'Standing layup', takeoff: 0, gather: 0.30, ideal: 630, timed: true, standing: true, animKey: 'layup' }),
  backside: mv({ name: 'Backside', takeoff: 1.4, gather: 0.45, ideal: 670, timed: true, animKey: 'reverse' }),
  teardrop: mv({ name: 'Teardrop', takeoff: 3.2, gather: 0.35, ideal: 550, timed: true, range: [2.5, 4.6], relApex: 0.85, animKey: 'floater' }),
  zag: mv({ name: 'Zag Step', takeoff: 1.6, gather: 0.60, ideal: 780, timed: true, lateral: [0.8, 1.0], animKey: 'euro' }),
  dragzag: mv({ name: 'Drag Zag', takeoff: 1.6, gather: 0.84, ideal: 880, timed: true, lateral: [0.8, 1.0], animKey: 'euro' }),
  bunny: mv({ name: 'Bunny Hop', takeoff: 1.5, gather: 0.45, ideal: 630, timed: true, hop: [0.9, 1.2], animKey: 'hopstep' }),
  tuck: mv({ name: 'Tuck', takeoff: 1.6, gather: 0.45, ideal: 650, timed: true, pressureCut: 0.10, animKey: 'cradle' }),
  twirl: mv({ name: 'Twirl Finish', takeoff: 1.6, gather: 0.55, ideal: 720, timed: true, animKey: 'spinlay' }),
  hammer: mv({ name: 'Hammer', takeoff: 1.2, gather: 0.45, ideal: null, timed: false, dunk: true, animKey: 'dunk2' }),
  strong: mv({ name: 'Strong-Side', takeoff: 1.2, gather: 0.45, ideal: null, timed: false, dunk: true, animKey: 'dunk1' }),
  weak: mv({ name: 'Weak-Side', takeoff: 1.2, gather: 0.45, ideal: null, timed: false, dunk: true, animKey: 'tomahawk' }),
  gauge: mv({ name: 'Rim Gauge Slam', takeoff: 1.3, gather: 0.50, ideal: 700, timed: true, dunk: true, window: [120, 30], animKey: 'dunk2', thenKey: 'hang' }),
  plantslam: mv({ name: 'Plant Slam', takeoff: 0, gather: 0.30, ideal: null, timed: false, dunk: true, standing: true, animKey: 'standdunk' }),
  skyfeed: mv({ name: 'Sky Feed finish', takeoff: null, gather: 0, ideal: null, timed: false, dunk: true, animKey: 'oop2', animKeyOne: 'oop1' }),
  putback: mv({ name: 'Second Chance slam', takeoff: null, gather: 0, ideal: null, timed: true, windowMs: 100, dunk: true, animKey: 'putback' }),
  tip: mv({ name: 'Second Chance tip', takeoff: null, gather: 0, ideal: null, timed: false, animKey: 'tip' }),
});

// Passes (GP §10.1, R9). relMs = press → ball leaves the hand.
export const PASSES = Object.freeze({
  chest: mv({ name: 'Chest', relMs: 120, speed: 12, laneRisk: 1.0, animKey: 'pass_chest' }),
  skip: mv({ name: 'Skip', relMs: 120, speed: 13.2, laneRisk: 1.3, holdMs: 250, animKey: 'pass_overhead' }),
  bounce: mv({ name: 'Bounce', relMs: 120, speed: 10, laneRisk: 0.8, animKey: 'pass_bounce' }),
  wrap: mv({ name: 'Wraparound', relMs: 140, speed: 10.2, laneRisk: 0.6, animKey: 'pass_wrap' }),
  lob: mv({ name: 'Lob', relMs: 160, speed: 8, laneRisk: 1.0, animKey: 'pass_lob' }),
  skyfeed: mv({ name: 'Sky Feed', relMs: 160, speed: 8, laneRisk: 1.0, animKey: 'pass_lob' }),
  glasstoss: mv({ name: 'Glass Toss', relMs: 160, speed: 8, laneRisk: 1.0, animKey: 'pass_lob' }),
  relay: mv({ name: 'Relay', relMs: 80, speed: 12, laneRisk: 1.1, animKey: 'pass_push' }),
  returnroute: mv({ name: 'Return Route', relMs: 120, speed: 12, laneRisk: 1.0, animKey: 'pass_chest' }),
  fake: mv({ name: 'Pass fake', relMs: null, dur: 0.35, animKey: 'passfake' }),
  inbound: mv({ name: 'Inbound', relMs: 120, speed: 12, laneRisk: 1.0, animKey: 'inbound_pass', holdKey: 'inbound_hold' }),
});

// ------------------------------------------------------------------ GP: every gameplay number (§5.4)
const T6 = (...v) => Object.freeze(v); // one value per Mindset tier (Walk-On … Legend)
export const GP = Object.freeze({
  // Locomotion "Truestep sim" (GP §5.2, CA-2)
  LOCO: Object.freeze({
    JOG: [3.9, 5.0],          // m/s lerp by speed/99; SOURCED 3.89–5.10 https://www.nba2klab.com/speed-and-agility-2k26 ; mapping ESTIMATED
    SPRINT: [4.75, 5.6],      // m/s; SOURCED 4.73–5.59 https://www.nba2klab.com/speed-and-agility-2k26 (CA-2) ; mapping ESTIMATED
    BALL_MUL: [0.96, 0.99],   // lerp by hnd/99; SOURCED ~2% https://www.nba2klab.com/videos/lightning-launch ; mapping ESTIMATED
    LAUNCH: 7.5,              // m/s² below 1 m/s and for LAUNCH_T after a plant; ESTIMATED (calibrated to SOURCED 0.58 s / 0.76 m)
    SUSTAIN: 5.5,             // m/s²; ESTIMATED
    BRAKE: 9,                 // m/s² stick released; ESTIMATED
    HARD_STOP: 16,            // m/s² during a plant; ESTIMATED
    PLANT_ANGLE: 110,         // deg; ESTIMATED (R20)
    PLANT_MIN_JOG: 0.55,      // plant only above this fraction of jog top; ESTIMATED
    PLANT_T: 0.22,            // s; ESTIMATED
    PLANT_EXIT: 0.25,         // exit speed fraction of the speed at plant start; ESTIMATED
    LAUNCH_T: 0.30,           // s; ESTIMATED
    CARVE_DEG: 60,            // carve bleed starts above this heading error; ESTIMATED
    CARVE_MIN_SPD: 3,         // m/s; ESTIMATED
    TURN_BLEED: 4,            // m/s²; ESTIMATED
    COSMETIC_PLANT: [45, 110, 3], // deg range and min speed of client-only plant clips (R20); ESTIMATED
    // (m/s, deg/s) piecewise linear, clamped at both ends; ESTIMATED [feel §1.3]. Re-tuned for the
    // CA-2 sprint tops so a full-sprint carve has radius v/ω ≈ 2.1 m at 5.27 m/s (speed 60) and
    // ≈ 2.35 m at 5.6 m/s (speed 99), inside GP T4's bands. (GP §5.2's 145°/s at 5.5 m/s assumed
    // the dropped 6.1 m/s top and gave a 1.6 m radius at speed 60.)
    YAW: Object.freeze([[0.5, 660], [3.0, 360], [4.5, 210], [5.2, 145], [5.6, 135]]),
    PIVOT_SPD: 0.35,          // m/s: at or below this the heading snaps to the stick (pivot foot); ESTIMATED
    REV_BRAKE_DEG: 90,        // heading error above which a sub-plant-speed turn brakes instead of accelerating; ESTIMATED
    LOCKED_STOP: 16,          // m/s² ground stop while the stick is locked (shot gather, FT, inbound); ESTIMATED
    HIP_DECAY: 8,             // m/s² velocity decay during a hip turn (no control); ESTIMATED
    BOUNDS: 1.6,              // m a body may run past the court line (v2 rule)
    DEADZONE: 0.12,           // stick magnitude below which want = 0; ESTIMATED
    BIG_H: 2.06, BIG_TOP: 0.96, BIG_ACCEL: 0.88, BIG_YAW: 0.85, // ESTIMATED
    BALL_TURN: 360,           // deg/s facing toward the rim when slow with the ball; ESTIMATED
    DEF_TURN: 540,            // deg/s defender facing outside stance; ESTIMATED
    NO_BURST_LAUNCH: 0.85,    // launch × at 0 burst; ESTIMATED
  }),
  // Gas Tank short-term layer (GP §6.1). Per second of live play unless noted. All ESTIMATED.
  GAS: Object.freeze({
    STAND: 0.06, JOG: -0.005, SPRINT: -0.06, SPRINT_BALL: -0.07, STANCE: -0.01, QUICK: -0.03,
    PROBE: -0.02, BREAKAWAY: -0.04, JUMP: -0.03, BUMP: -0.03, STAGGER: -0.05, GRIND: -0.02, DEAD: 0.12,
    WALK_SPD: 1.5,
    STA_MUL: [1.35, 0.5],     // drains × (a − b·sta/99)
    SPRINT_MIN: 0.05,         // sprint input ignored below this
    TIRED: 0.25,              // flag `tired`
    // effects by gas band: [minGas, topSpeed×, accel×, releaseShiftMs, window×, ballSecurity×]
    // +40 ms at empty is SOURCED https://www.nba2klab.com/videos/2k24-timing-stability ; rest ESTIMATED
    EFFECTS: Object.freeze([[0.60, 1.00, 1.00, 0, 1.00, 1.00], [0.40, 0.97, 0.95, 10, 0.92, 0.95], [0.20, 0.93, 0.88, 25, 0.80, 0.88], [0, 0.88, 0.80, 40, 0.65, 0.80]]),
  }),
  // Long-term layer = AI energy (R4). Per game-clock second. All ESTIMATED.
  TANK: Object.freeze({
    STAND: 0.0005, JOG: 0.0010, SPRINT: 0.0070, SPRINT_BALL: 0.0085, CONTACT: 0.0030,
    STA_MUL: [1.35, 0.5],
    FATIGUE_REF: 720, FATIGUE_MIN: 1, FATIGUE_MAX: 3, FATIGUE_EXP: 0.6, // fatigueScale = clamp(720/quarterSec,1,3)^0.6
    BENCH: 0.0020, DEAD: 0.0010, TIMEOUT: 0.25, QUARTER: 0.10, HALF: 0.35,
    FLOOR: 0.30,
  }),
  // Burst Charges (GP §6.2). 3 per possession SOURCED https://hoopsgamers.com/nba-2k-player-indicators-explained-icons-meanings-meters-playvision-more ; costs ESTIMATED
  BURST: Object.freeze({
    MAX: 3, LAUNCH_SPD: 1.0, LAUNCH_STICK: 0.8, CHAIN_N: 3, CHAIN_S: 1.6,
    LAUNCH_BALL_ONLY: true,   // sprint-launch cost applies to the ball handler only (2K spends burst on explosive ball acts); ESTIMATED
    EMPTY_LAUNCH: 0.85, EMPTY_WINDOW: 0.85, EMPTY_SHIFT: 15, EMPTY_ESCAPE_R: 1.3,
  }),
  // Handle Stick recognizer and move FSM (GP §7.2–7.5). All ESTIMATED unless noted.
  STICK: Object.freeze({
    DEAD: 0.25, OUT: 0.75, BACK: 0.30, HYST_DEG: 7,
    FLICK_TICKS: 11, HOLD_TICKS: 13, SWING_TICKS: 9, ROT_HALF: 80, ROT_FULL: 200, ROT_TICKS: 18, ROCK_TICKS: 27, DIGITAL_GAP: 5,
    SWEEP_MAG: 0.6,
    RATE_FAST: [2, 1.15], RATE_MID: [7, 1.0], RATE_SLOW: 0.85, // stick-speed rate; exists per SOURCED hoopsgamers 2K26 breakdown
    RATE_HND: [0.9, 1.1],
    BUFFER_MS: 150, BLEND_MS: 70, MISDIRECT_S: 0.22, LS_CANCEL: 0.30,
    BOOST_T: 0.4, BOOST: 0.10, BOOST_ELITE: 0.12, ELITE_HND: 85,
    EXIT_TURN_DEG: 25, EXIT_MIN: 2.2, EXIT_MIN_ESC: 3.0,
    LOSS_BASE: 0.6, LOSS_SEC: [0.4, 0.5], ESCAPE_COLLISION_SCALE: 1.0, // tunable: SOURCED https://nba.2k.com/2k26/patch-updates/
    FREEZE_RANGE: 1.9, FREEZE_U: 0.4,
    FREEZE: Object.freeze({ base: 0.10, hnd: 0.0035, def: 0.0012, chain: 0.04, sizeup: 0.02, sizeupMax: 0.06, min: 0.02, max: 0.45, noRead: 0.25, drop: 0.12, readV: 0.8 }),
    FREEZE_T: [0.35, 0.55], FREEZE_SLOW: [0.3, 0.7], DROP_T: [1.2, 1.6], DROP_COOLDOWN: 20,
    FREEZE_CLAMP: [0.39, 0.52], DROP_CLAMP: [1.22, 1.60], // R21 time-warp limits
    // Keyboard (digital) Handle Stick (GP §3.3). A keyboard flick fires on the key press (one-frame
    // response, ANIM T6); a rotation or hold of the same press "upgrades" the move it started within
    // UPGRADE_S. 8-way keys sweep in 45° steps, so a full Twirl is → ↑ ← (180°). ESTIMATED
    ROT_FULL_DIG: 170, ROT_TICKS_DIG: 30, UPGRADE_S: 0.30,
    LT_TAP_MS: 200,           // Hip Tuck = LT tap; LT still down after this = Arm Bar / Seal; ESTIMATED
    LS_CANCEL_U: 0.70, LS_CANCEL_DOT: 0.70, // LS cancel: u at which "30 % early" ends, and the LS·lateral needed; ESTIMATED
    THROUGH: Object.freeze({ d: 0.9, dur: 0.35 }), // Through Step out of a pump fake; ESTIMATED
    STAND_SPD: 0.5,           // below this a move's forward axis is the rim direction (not the heading); ESTIMATED
  }),
  // Dribble ball model (GP §7.1, R22). Shared by the server ball and the Deck's Handle Stream. ESTIMATED
  DRIBBLE: Object.freeze({
    SIDE: 0.30, FWD: 0.22, Y0: 0.12, AMP: 0.75,
    PERIOD: [0.27, 0.21],     // s: hnd 60 → 90
    BIG: [0.03, 75],          // + up to 0.03 s for strength ≥ 75 / bigs (period 0.21–0.30)
    RANGE: [0.21, 0.30],
    TRIPLE_LS: 0.3,           // LS magnitude that turns triple threat into a live dribble
  }),
  // Clean Release (GP §8.2–8.3, R8, CA-1)
  SHOT: Object.freeze({
    WIDTH: 40,                // ms; SOURCED 39.2 ms FWHM 2K26 https://www.nba2klab.com/shooting-comparison
    JITTER: 2,                // ± ms server + predictor (CA-1); ESTIMATED
    DIST_SHIFT: [4.6, 4, -10, 20], // (d − a)·b clamped [c, d] ms; ESTIMATED from SOURCED 30–40 ms combined shift
    CATCH_SHIFT: [25, 50],    // ms on an off-target catch; ESTIMATED
    DIP_MS: 150, SET_BEFORE: 60, AUTO_RELEASE: 300, // auto release at ideal+300 (2K26 hold cap SOURCED https://www.nba2klab.com/nba-2k26-mike-wang-faqs)
    FLIGHT_LAG: 60,           // ms release input → ball launch (R8); ESTIMATED
    RATING_MUL: Object.freeze([[60, 0.75], [80, 1.0], [99, 1.2]]), RATING_CLAMP: [0.6, 1.2], // ESTIMATED
    DIST_MUL: Object.freeze({ close: [3, 1.35], short: [5, 1.15], mid: 1.0, three: 0.95, deepFrom: 8.2, deepK: 0.25, deepFloor: 0.3 }),
    MIN_W: 6, METER_OFF: 1.10, // meter-off bonus ESTIMATED between SOURCED values https://escapistmagazine.com/?p=283503
    GRADE_SLIGHT: 12, GRADE_NEAR: 40, // grade bands beyond w/2 (R12); ESTIMATED
    MISS: Object.freeze({ near: [0.20, 0.30], way: [0.40, 0.65], pure: 0.05, swishFrac: 0.35, swishP: 0.2 }),
    WHITE: Object.freeze({ pressure: 0.8, falloffMs: 60 }), // non-pure make chance shape on whites tiers; ESTIMATED
    PUMP_MS: 140, FAKE_T: 0.45, FAKE_CANCEL: 0.20, FAKE_REPRESS: -60, CANCEL_FRAC: 0.7, THROUGH_STEP: 0.9,
    FAKE_REPRESS_S: 1.0,      // a press within this long after a pump fake ends is still the "second press" (no dip); ESTIMATED
    HEAT_MUL: 1, ZONE_MUL: 1, TRAIT_MUL: 1, // reserved (P2)
    // Launcher selection (GP §8.1); ESTIMATED
    KIND: Object.freeze({ setSpd: 1.0, fadeAway: 1.5, fadeLs: -0.6, quickMs: 400, quickSpd: 1.0, heaveD: 14.5 }),
    // Swing Shot (GP §8.5). Tempo coupling SOURCED https://www.nba2klab.com/nba-2k26-mike-wang-faqs ; values ESTIMATED
    SWING: Object.freeze({ sig: [60, 160], tol: 0.25, grace: 0.35, good: 1.08, worst: 0.80, span: 0.35, push: -0.6, top: 0.6, maxStrokeMs: 400, rate: [0.7, 1.4] }),
  }),
  // Pressure Score (GP §8.4). Structure SOURCED https://nba.2k.com/2k25/courtside-report/gameplay/ ;
  // calibration to https://www.nba2klab.com/badges-2k26/challenger ; coefficients ESTIMATED
  PRESSURE: Object.freeze({
    RANGE: 3.0, DIST: [2.6, 2.1, 1.6], ANGLE: [0.2, 1.0, 0.2],
    HAND: Object.freeze({ down: 0.30, autoUp: 0.80, high: 1.00, rise: 1.15, riseLanded: 0.30, riseMs: 120, landedMs: 80 }),
    HEIGHT: [0.025, 8, 40], RATING: [0.88, 0.24], BASE: 0.85, USER: 1.05,
    WEIGHT: [0.5, 0.9, 3], GHOST: [0.30, 0.5, 0.08], MUL: [2.1, 0.82],
    TIERS: [0.03, 0.10, 0.20, 0.40], TIER_NAMES: ['Clean', 'Brushed', 'Bothered', 'Crowded', 'Buried'],
    AUTO_UP: Object.freeze({ range: 2.2, cos: 0.3, facingDeg: 60, reactMs: [300, 120] }),
  }),
  // Line Routine (GP §8.7). SOURCED green-or-miss FTs https://www.nba2klab.com/nba-2k26-mike-wang-faqs ; values ESTIMATED
  FT: Object.freeze({
    IDEAL: 600, WIDTH: 34, FT_MUL: Object.freeze([[50, 0.55], [65, 0.80], [75, 1.0], [95, 1.35]]),
    CLUTCH: Object.freeze({ q: 4, clock: 120, margin: 5, mul: 0.9 }), IDLE_S: 10, IDLE_LATE: 200,
  }),
  // Finishing (GP §9). Live window shrink SOURCED https://www.nba2klab.com/nba-2k26-mike-wang-faqs ; values ESTIMATED
  FINISH: Object.freeze({
    DRIVE_SPD: 2.0, DRIVE_DEG: 50, GATHER_LOOK: 0.45, BUTTON_EXTRA: 0.3, RS_EXTRA: 1.0, BUFFER_MS: 600,
    STAND_SPD: 2.0, STAND_D: 1.6, WIDTH: 90,
    NOT_PURE: Object.freeze({ base: 0.55, close: 0.35, pressure: 0.8, falloffMs: 150, floor: 0.2 }),
    P_RIM: Object.freeze({ near: 1.8, span: 1.2, exp: 1.4, riseHand: 1.25, rating: [0.85, 0.30] }),
    AIR_BUMP: [1.2, 0.65], // SOURCED 2K26 interior revamp https://nba.2k.com/2k26/courtside-report/gameplay/
    SLAM_MAKE: [0.98, 0.5], CONTACT_MAKE: 0.90,
    DUNK: Object.freeze({ dunk: 60, vert: 0.45, standD: 1.2, standH: 2.03, standDunk: 80, laneR: 1.0, strong: [85, 0.75], elite: 95 }),
    GATHER_WARP: 0.2, EXTRA_DRIBBLE: 0.25, STEP: [1.0, 1.4],
    SKY_FEED: Object.freeze({ dMin: 1, dMax: 6, spd: 3, near: 3.5, dunk: 50, tapMs: 250 }),
    PROMPT: Object.freeze({ leadMs: 400, winMs: 90 }), // SOURCED https://nba.2k.com/2k26/courtside-report/gameplay/
    GLASS: Object.freeze({ pairMs: 60, range: 6 }), // SOURCED https://www.nba2klab.com/nba-2k26-mike-wang-faqs
    PUTBACK: Object.freeze({ dunk: 75, winMs: 100, reach: 0.6, tip: 0.45 }),
  }),
  // Dish System (GP §10, R9). Pass set SOURCED https://hoopsgamers.com/nba-2k26-ultimate-passing-guide ; values ESTIMATED
  PASS: Object.freeze({
    REL_MS: Object.freeze({ chest: 120, bounce: 120, skip: 120, lob: 160, relay: 80, push: 80, wrap: 140 }),
    CHEST: [12, 0.92, 1.08], SKIP_MUL: 1.1, SKIP_HOLD: 250, BOUNCE: [10, 0.62, 0.75], WRAP_MUL: 0.85,
    LOB: [8, 1.8, 2.6], DOUBLE_TAP: 250, LEAD: 0.85, LEAD_TAG: 1.0, AIM_SIGMA: [4, 0.8], AIM_PRESS: 1.5,
    CATCH: Object.freeze({ chest: 0.6, reach: 0.9, y: [1.0, 1.7], dwell: 0.30, autoStep: 0.5, autoStepT: 0.3 }),
    TARGET: Object.freeze({ dir: 0.65, dist: 0.05, open: 0.30, coneDeg: 70, distRef: 25, laneW: 1.2 }), // weights SOURCED https://www.operationsports.com/nba-2k25-sliders-from-eccentric/
    DEFLECT: Object.freeze({ r: 0.45, y: [0.9, 2.3], base: 0.08, stl: 0.12 }),
    LANE_JUMP: Object.freeze({ corridor: 1.2, lunge: 1.2, t: 0.25, base: 0.25, stl: 0.5, bounce: 0.15, lob: 0.1, catch: 0.6 }), // calibrated to SOURCED https://www.nba2klab.com/badges-2k26/interceptor
    FAKE_T: 0.35,
  }),
  // Lockstance / Quickslide (GP §11.1). Behaviour SOURCED https://hoopsgamers.com/nba-2k26-controls-guide-playstation-xbox ; values ESTIMATED
  STANCE: Object.freeze({
    RANGE: 4.5, TURN: 720, LAT: [0.80, 0.85, 1.10], BACK: 0.68, FWD: 0.85, QUICK: 1.20, QUICK_DRAIN: 2.5, ACCEL: 16,
    REV_V: 1.0, REV_T: [0.24, 0.10], REV_DECAY: 20, HIPTURN_T: 0.15, ASSIST_SPD: 3, CUSHION: 1.1, ASSIST_DEFAULT: 25,
    DENY: Object.freeze({ man: 3, ball: 4, frac: 0.15, reach: 0.15, deflect: 1.3 }), // CA-6 user deny
  }),
  // Wall Step / Lunge Wall (GP §11.2). SOURCED https://nba.2k.com/2k25/courtside-report/gameplay/ ; windows ESTIMATED
  WALL: Object.freeze({
    STEP: Object.freeze({ d: 0.9, t: 0.22, rec: 0.35, gas: 0 }), LUNGE: Object.freeze({ d: 1.5, t: 0.34, rec: 0.65, gas: 0.02 }),
    LOOK: 0.3, COMMIT_DEG: 30, JAM_MS: 200, BODY_MS: 350, JAM_SPD: 0.30, FUMBLE: [0.08, 0.004, 0.02, 0.30], SET_FEET: 15,
  }),
  // Swipe / Hand Swipe / Rip (GP §11.4). SOURCED https://www.nba2klab.com/nba-2k26-mike-wang-faqs ; coefficients ESTIMATED
  SWIPE: Object.freeze({
    HAND: Object.freeze({ fwd: 0.55, side: 0.35, y: 0.9, r: 0.22 }), ACTIVE: [80, 200], RECOVER: 380, MISS_EXTRA: 150,
    EXPOSURE: Object.freeze({ tucked: 0.04, live: 0.10, twoHand: 0.06 }), HAND_SIDE: [1.3, 0.6], RATING: [0.6, 0.8, 0.4],
    PROTECT_MS: 250, PROTECT_REC: 0.3,
    FOUL: Object.freeze({ base: 0.03, timing: 0.25, across: 0.12, mash: 0.10, mashN: 3, mashS: 1.5, offTiming: 0.3 }),
    MISS_FOUL: [0.15, 0.05], POKE: [0.4, 250], POKE_SHARE: [0.55, 0.35, 75], GUARD_S: 1.0, RIP: [0.30, 2],
  }),
  // Rise / Hammer Rise / Wall Up (GP §11.5). SOURCED vertical contests avoid fouls; values ESTIMATED
  RISE: Object.freeze({
    VY: [2.9, 0.8], CD: 0.55, CONTEXT_R: 2.6, FLIGHT_T: 0.5,
    WALL_UP: Object.freeze({ dot: -0.5, range: 1.5, foul: 0.15, pressure: 1.15 }),
    HAMMER: Object.freeze({ lunge: 1.2, block: 1.2, foul: 1.6, swat: 2 }),
  }),
  // Blocks (GP §11.6). All ESTIMATED
  BLOCK: Object.freeze({
    R: 0.5, REACH_K: 1.33, TIMING: [90, 1.0, 180, 0.45], BASE: 0.10, BLK: 0.55, REACH_IN: 0.04, MAX: 0.75,
    TYPE: Object.freeze({ layup: 1.0, dunk: 0.55, floater: 0.8, jumper: 0.35, hook: 0.6 }),
    CHASE: [1.5, 1, 1.2], SWAT: [3, 6], FOUL: [0.04, 0.30, 0.10],
  }),
  // Board Read / Hold Ground / Slip (GP §11.8). SOURCED https://nba.2k.com/2k26/courtside-report/gameplay/ ; values ESTIMATED
  BOARD: Object.freeze({
    SIM_S: 1.5, DROP_Y: 2.9, LEAD_MS: 120, PERFECT: [70, 180], GOOD_MUL: 2.2, CLAIM_R: 0.9,
    SCORE: Object.freeze({ q: 40, qv: [1, 0.6, 0.15, 0], reb: 0.35, vert: 0.20, reach: 6, inside: 15, hold: 10, overBack: -12, sigma: 6 }),
    TIE: 5, TIP_SPD: [1.5, 3],
    HOLD: Object.freeze({ range: 1.2, push: 0.6, gas: 0.01 }), SLIP: Object.freeze({ base: 0.30, k: 0.005, d: 0.5, t: 0.35, fail: 0.3 }),
    OVER_BACK: 0.25,
  }),
  // Contact Resolver (GP §12.1). Strength rule SOURCED https://www.nba2klab.com/nba-2k26-mike-wang-faqs ; values ESTIMATED
  CONTACT: Object.freeze({
    CAPSULE: [0.30, 0.08], KG: [85, 100], MASS_STR: [0.8, 0.4], MOVER_MASS: 1.5, SCREEN_MASS: 2, VC: 0.6, CD: 0.5,
    SCORE: Object.freeze({ str: 0.9, defHnd: 0.6, setFeet: 25, hip: -30, kg: 0.25, vHandler: -1.5, sigma: 8 }),
    STONEWALL: 25, BLOWBY: -10,
    STONEWALL_FX: Object.freeze({ t: 0.35, spd: 0.15, push: 0.3, gas: 0.05, burst: 1, lossMul: 1.5 }),
    BUMP_FX: Object.freeze({ t: 0.35, spd: 0.45, redirect: [0.2, 0.6], push: 0.2 }),
    BLOWBY_FX: Object.freeze({ t: 0.4 }),
    SET_FEET: Object.freeze({ wallAgo: 0.12, spd: 0.5, t: 0.25 }), ROUTE_BUMP: [0.4, 0.7],
    HIP_LOCK: Object.freeze({ lead: 0.3, t: 0.4, pressure: 0.10 }),
  }),
  // Whistle Model (GP §12.2): probabilities at dial 50; multiplier = dial/50. Dials per tier in TIER.whistle.
  // Default shape SOURCED https://hoopsgamers.com/nba-2k23-gameplay-sliders-explained-cpu-user-full-list-default-settings-difficulty-level-more ; values ESTIMATED
  WHISTLE: Object.freeze({
    DIAL_REF: 50,
    SHOOTING: Object.freeze({ r: 1.2, base: 0.02, toward: 0.20, overlap: 0.12, landing: 0.30, landR: 0.5 }),
    BLOCKING: Object.freeze({ v: 1.0, base: 0.10, k: 0.25 }),
    CHARGING: Object.freeze({ setFeet: 0.25, arc: 1.22, facingDeg: 35, base: 0.55, def: 0.25, air: -0.20 }),
    LOOSE: Object.freeze({ vc: 1.5, p: 0.08 }),
    SCREEN: Object.freeze({ dial: 50, spd: 0.4, p: 0.12 }),
  }),
  // Rules (GP §13, CA-4). Heave rule SOURCED https://nba.2k.com/2k26/patch-updates
  RULES: Object.freeze({ EIGHT: 8.0, THREE_KEY: 3.0, HEAVE_S: 3.0, DEF3: 3.0, DEF3_R: 1.8, FOUL_OUT: 6, BONUS: 5 }),
  // Room pace (GP §5.2): mul = BASE + K·pace scales tops, accels and durations (not ms windows). ESTIMATED
  PACE: Object.freeze({ DEFAULT: 50, BASE: 0.85, K: 0.003 }),
  // Mindset tiers (R1). One column per tier: Walk-On, JV, Varsity, Starter, All-League, Legend.
  // Bots on a human's team use the Starter column. GP column map: R, P, AS, AS–L, L, L+.
  TIER: Object.freeze({
    white: T6(1.0, 0.6, 0, 0, 0, 0),                 // non-pure jumper/FT can still fall (×); SOURCED whites only Pro and below https://www.nba2klab.com/nba-2k26-mike-wang-faqs
    winHuman: T6(1.50, 1.25, 1.00, 0.92, 0.85, 0.80), // human window ×; SOURCED windows scale by difficulty https://nba.2k.com/2k26/courtside-report/gameplay/
    sigJumper: T6(50, 41, 34, 32, 30, 28),           // bot release σ ms; ESTIMATED
    sigFt: T6(26, 21, 17, 16, 15, 14),               // ESTIMATED
    sigFinish: T6(60, 50, 42, 39, 36, 33),           // ESTIMATED
    finishNotPure: T6(1.0, 1.0, 0.95, 0.90, 0.80, 0.75), // ESTIMATED
    contactBias: T6(-20, -12, -5, 0, 6, 10),          // bot defender vs human handler score points; ESTIMATED
    freezeBias: T6(0.08, 0.05, 0.02, 0, -0.02, -0.04), // human handler vs bot defender; ESTIMATED
    swipeBot: T6(0.8, 0.9, 1.0, 1.05, 1.1, 1.1),       // bot swipe P_clean × (GP §11.4 re-indexed); ESTIMATED
    catchBtn: T6('auto', 'West', 'West', 'West', 'West', 'random'), // SOURCED https://nba.2k.com/2k26/patch-updates/
    botCatch: T6(1.0, 0.95, 0.92, 0.90, 0.88, 0.85),  // ESTIMATED
    whistle: Object.freeze({                          // dials 0..100 (reach/shooting/blocking/charging/overback/loose); ESTIMATED
      reach: T6(30, 40, 50, 60, 65, 70),
      shooting: T6(30, 50, 70, 90, 90, 90),
      blocking: T6(20, 30, 35, 40, 45, 50),
      charging: T6(20, 30, 35, 40, 45, 50),
      overback: T6(30, 40, 45, 50, 50, 50),
      loose: T6(30, 40, 45, 50, 55, 60),
    }),
    assignPointer: T6(true, true, false, false, false, false),
  }),
});

// ------------------------------------------------------------------ animKeyFor (R6, §5.6)
// Maps a gameplay action to an ANIM_KEYS index, so the server and the predictor produce the same
// key. `body` is one of:
//   { fam: 'move'|'shot'|'finish'|'pass'|'def'|'board'|'contact'|'flow', id }  (v3 gameplay id), or
//   { act, state, variant }  (v2 fallback: act = ACTIONS index or name, state = PSTATE name or index).
// ctx: { handSwap, oneHand, slam, routine, tier }. Returns 0 (none) when nothing applies.
const DEF_KEYS = {
  wall: 'wall', lunge: 'lunge', hipturn: 'hipturn', closeout: 'closeout', rise: 'contest', contest: 'contest', wallup: 'vert',
  block: 'block', hammer: 'chase', swipe: 'swipe', handswipe: 'swipe', rip: 'swipe', hack: 'swipe', lanejump: 'lanejump',
  plant: 'charge', sell: 'charge_fall', chargedrawn: 'charge_fall', overreach: 'overreach',
};
const BOARD_KEYS = { rise: 'rebound', rebound: 'rebound', slip: 'swim', secure: 'chin', hold: 'none' };
const CONTACT_KEYS = { 1: 'flinch', 2: 'bump', 3: 'stagger', flinch: 'flinch', bump: 'bump', stagger: 'stagger', freeze: 'freeze', drop: 'drop', fumble: 'fumble', fall: 'fall', getup: 'getup' };
const MISC_HANDLE = { through: 'hopstep', pickup: 'pickup', triple: 'triple', handswitch: 'handswitch', jab: 'jab' };
const MISC_SHOT = { pump: 'pump', ft: 'ft', postfade: 'postfade', hop: 'hop' };
const MISC_PASS = { catch: 'catch', catch_chest: 'catch', catch_high: 'catch_high', catch_low: 'catch_low', catch_dip: 'catch_dip', handoff: 'handoff' };

export function animKeyFor(body, ctx = {}) {
  if (!body) return 0;
  if (typeof body.animKey === 'number') return body.animKey;
  const id = body.id;
  let key = null;
  switch (body.fam) {
    case 'move': {
      const m = MOVES[id];
      if (m) key = ctx.handSwap && m.animKeySwap ? m.animKeySwap : m.animKey;
      else key = MISC_HANDLE[id] || null;
      break;
    }
    case 'shot':
      if (id === 'ft') key = ctx.routine ? 'ft_routine' : 'ft';
      else key = SHOTS[id] ? SHOTS[id].animKey : MISC_SHOT[id] || null;
      break;
    case 'finish': {
      const f = FINISHES[id];
      if (id === 'gather') key = 'gather';
      else if (f) key = ctx.oneHand && f.animKeyOne ? f.animKeyOne : id === 'putback' && ctx.slam === false ? 'tip' : f.animKey;
      break;
    }
    case 'pass': {
      const p = PASSES[id];
      if (p) key = id === 'inbound' && ctx.hold ? p.holdKey : p.animKey;
      else key = MISC_PASS[id] || null;
      break;
    }
    case 'def': key = DEF_KEYS[id] || null; break;
    case 'board': key = id === 'rise' && ctx.oneHand ? 'rebound1' : BOARD_KEYS[id] || null; break;
    case 'contact': key = CONTACT_KEYS[ctx.tier ?? id] || CONTACT_KEYS[id] || null; break;
    case 'flow': key = ANIM[id] !== undefined ? id : null; break;
    default: {
      // v2 fallback: action + state
      const act = typeof body.act === 'number' ? ACTIONS[body.act] : body.act || 'none';
      const st = typeof body.state === 'number' ? PSTATE[body.state] : body.state || 'free';
      if (act && act !== 'none') key = act === 'jumpshot' && body.variant === 'hook' ? 'hook' : V2_ANIM[act] || null;
      else if (st === 'stumble') key = 'drop';
      else if (st === 'inbound') key = 'inbound_hold';
      else if (st === 'freeze') key = 'freeze';
      else if (st === 'stagger') key = 'stagger';
    }
  }
  return key ? ANIM[key] ?? 0 : 0;
}

// ------------------------------------------------------------------ bounceProfile (R22)
// Dribble period in seconds (0.21–0.30) from the ratings and role: quick, low dribbles for elite
// handlers (hnd ≥ 90 → 0.21 s), slower, higher ones for strong bigs. The server's ball model and the
// Deck's Handle Stream both read it, so the two agree on tempo (exact phase sync is not required).
// ratings: {hnd, str, ovr, speed} (missing → GP §4 fallbacks); role: 'PG'..'C' (optional).
export function bounceProfile(ratings = {}, role) {
  const D = GP.DRIBBLE;
  const r = ratings || {};
  const ovr = Number.isFinite(r.ovr) ? r.ovr : 75;
  const big = role === 'C' || role === 'PF';
  const hnd = Number.isFinite(r.hnd) ? r.hnd : clampN(ovr + 18 - (big ? 30 : 8), 35, 99);
  const str = Number.isFinite(r.str) ? r.str : big ? 80 : 60;
  const th = clampN((hnd - 60) / 30, 0, 1);
  let per = D.PERIOD[0] + (D.PERIOD[1] - D.PERIOD[0]) * th;
  per += D.BIG[0] * clampN((str - D.BIG[1]) / (99 - D.BIG[1]), 0, 1) * (big ? 1 : 0.5);
  return Math.round(clampN(per, D.RANGE[0], D.RANGE[1]) * 1000) / 1000;
}
