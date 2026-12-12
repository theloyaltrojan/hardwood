// Sideline Mind tuning (AI §5): Mindset tiers, Tuning Dials, profiles and every AI number used by the
// decision code. Decision modules read numbers from here only (AI §3 principle 3).
// Tags: [S] = SOURCED (see docs/v3/ai.md for the URL), [E] = ESTIMATED (our tuning value).
import { TIERS, DEFAULT_TIER, GP, TICK_HZ, THREE_R } from '../../shared/constants.js';

const FRAME_MS = 1000 / TICK_HZ;

// ------------------------------------------------------------------ Mindset tiers (AI §5.1)
// One value per tier: Walk-On, JV, Varsity, Starter, All-League, Legend. All [E]; shape per AI §2, DEF §13.
export const TIER_TABLE = Object.freeze({
  onBallMs: [320, 260, 200, 150, 115, 85],       // on-ball mirror delay
  helpMs: [650, 520, 400, 300, 230, 170],        // help-commit delay
  closeoutMs: [600, 480, 380, 300, 240, 190],    // pass → closeout start
  laneMs: [500, 400, 300, 220, 160, 120],        // pass → lane-jump decision
  contestMs: [260, 210, 170, 130, 100, 80],      // shot start → contest reaction
  offReadMs: [380, 320, 260, 200, 160, 130],     // offense perceives the defense
  decideMs: [200, 170, 140, 120, 100, 100],      // handler decision interval
  floorShiftMs: [300, 270, 240, 200, 170, 150],  // drive → Floor Shift response (AI §6.4: 300 → 150)
  rotateAware: [0.45, 0.60, 0.75, 0.85, 0.92, 0.97],
  contestRate: [0.50, 0.62, 0.75, 0.90, 1.00, 1.00],
  contestSigmaMs: [150, 120, 100, 70, 50, 35],
  vertical: [0.40, 0.55, 0.65, 0.80, 0.90, 0.95],
  boxOut: [0.45, 0.55, 0.65, 0.80, 0.90, 0.95],
  stealTry: [0.05, 0.08, 0.10, 0.15, 0.18, 0.22],
  laneGamble: [0.10, 0.18, 0.25, 0.32, 0.38, 0.45],
  doubleMult: [0.3, 0.5, 0.8, 1.0, 1.15, 1.3],
  adjustEvery: [Infinity, 360, 240, 180, 120, 90],
  discipline: [0.30, 0.45, 0.60, 0.75, 0.85, 0.92],
  kickMargin: [0.15, 0.12, 0.09, 0.06, 0.04, 0.02],
  passSafety: [0.25, 0.30, 0.40, 0.50, 0.55, 0.60],
  setRate: [0.15, 0.25, 0.35, 0.40, 0.45, 0.50],
  cutIQ: [0.35, 0.5, 0.65, 0.75, 0.85, 0.9],
  clockIQ: [0.2, 0.4, 0.7, 0.9, 1.0, 1.0],
  foulUp3: [0, 0, 0.3, 0.45, 0.6, 0.75],
  zoneUse: [0, 0.3, 0.6, 0.8, 0.9, 1.0],
  runTO: [12, 10, 9, 8, 8, 7],
  bodyUpBias: [0.25, 0.18, 0.10, 0.04, 0, -0.03],
});

// Tuning Dials (AI §5.2): 0..100, 50 = ×1.0 on the odds. CPU column per tier; user column in DIALS_USER.
// Rim Hunger defaults to 55 (fixes the 2K26 "won't attack" complaint [S] AI §3.2).
export const DIALS_CPU = Object.freeze({
  help: [50, 50, 55, 60, 65, 65], contest: [25, 30, 35, 45, 50, 50], lanes: [50, 50, 50, 50, 50, 50], reach: [50, 50, 50, 50, 50, 50],
  crash: [30, 35, 40, 50, 50, 50], rim: [55, 55, 55, 55, 55, 55], arc: [50, 50, 50, 50, 50, 50], post: [50, 50, 50, 50, 50, 50],
  lobs: [50, 50, 50, 50, 50, 50], pace: [40, 42, 45, 50, 50, 50], release: [50, 50, 50, 50, 50, 50], drain: [50, 50, 50, 50, 50, 50],
});
export const DIALS_USER = Object.freeze({ contest: [60, 58, 55, 50, 45, 40] });

// mult = 2^((v−50)/50) [E] AI §3; oddsMul applies it to the odds of a probability, not the probability.
export const dialMul = (v) => Math.pow(2, ((v ?? 50) - 50) / 50);
export function oddsMul(p, v) {
  if (p <= 0) return 0;
  if (p >= 1) return 1;
  const o = (p / (1 - p)) * dialMul(v);
  return o / (1 + o);
}

// DEPRECATED v2 difficulty tables, index = legacy level 0..3 (rookie, pro, all-star, legend). Profiles
// interpolate them per tier (AI §13 H6) for the resolvers that still read them (shotMul, ftMul,
// blockMul, stealSuccess, intercept) until packages C and A replace those uses.
export const DIFF = Object.freeze({
  react: [15, 11, 7, 4],
  decide: [20, 15, 11, 8],
  steal: [0.0012, 0.0024, 0.0036, 0.005],
  stealSuccess: [0.75, 0.9, 1.0, 1.1],
  intercept: [0.6, 0.8, 1.0, 1.15],
  shotMul: [0.86, 0.94, 1.0, 1.05],
  ftMul: [0.92, 0.97, 1.0, 1.03],
  blockMul: [0.7, 0.85, 1.0, 1.1],
  closeout: [27, 22, 18, 14],
  help: [0.35, 0.6, 0.8, 0.95],
});
const DIFF_INT = new Set(['react', 'decide', 'closeout']);
// Legacy level per tier (H6): W-On = 0, JV = 0.5, Var = 1, Start = 2, AllL = 2.5, Leg = 3.
const TIER_LEGACY = [0, 0.5, 1, 2, 2.5, 3];

function legacyAt(lvl) {
  const lo = Math.floor(lvl), hi = Math.min(3, lo + 1), f = lvl - lo;
  const o = {};
  for (const k in DIFF) {
    const v = DIFF[k][lo] + (DIFF[k][hi] - DIFF[k][lo]) * f;
    o[k] = DIFF_INT.has(k) ? Math.round(v) : v;
  }
  return o;
}

// R2: bot release timing is N(0, σ_tier) around the ideal; σ comes from GP.TIER (package A) and the
// Release Sharpness dial divides it by 2^((v−50)/50). While the server still grades the v2 frame meter
// (±0.05 of 48 frames ≈ ±40 ms pocket, twice the v3 Varsity Pocket), σ is scaled by V2_POCKET_SCALE so
// bots keep the same make odds relative to the window. [E]
export const V2_POCKET_SCALE = 2;
const SIG = GP.TIER || {};
const sigAt = (row, tier, dflt) => (Array.isArray(row) || (row && row.length) ? row[tier] : dflt);

function makeProfile(tier, teammate) {
  const pick = (row) => row[tier];
  const p = { tier, name: TIERS[tier], teammate, lvl: TIER_LEGACY[tier] };
  for (const k in TIER_TABLE) p[k] = pick(TIER_TABLE[k]);
  p.dials = {};
  for (const k in DIALS_CPU) p.dials[k] = pick(DIALS_CPU[k]);
  p.dialsUser = {};
  for (const k in DIALS_USER) p.dialsUser[k] = pick(DIALS_USER[k]);
  if (teammate) { p.name = 'Teammate'; p.discipline = 0.8; p.setRate = 0; p.clockIQ = 1; }
  Object.assign(p, legacyAt(p.lvl));
  const sharp = dialMul(p.dials.release);
  p.sigJumper = sigAt(SIG.sigJumper, tier, 34) / sharp;   // ms
  p.sigFt = sigAt(SIG.sigFt, tier, 17) / sharp;
  p.sigFinish = sigAt(SIG.sigFinish, tier, 42) / sharp;
  // legacy frame-meter σ (frames), kept as `noise` for the v2 meter path and the resolvers that read it
  p.noise = (V2_POCKET_SCALE * p.sigJumper) / FRAME_MS;
  p.noiseFt = (V2_POCKET_SCALE * p.sigFt) / FRAME_MS;
  p.helpEager = dialMul(p.dials.help);
  return Object.freeze(p);
}
// One frozen profile per tier, plus the Teammate profile (Starter perception, AI §5.1).
export const PROFILES = Object.freeze(TIERS.map((_, t) => makeProfile(t, false)));
export const TEAMMATE_PROFILE = makeProfile(3, true);
export const tierProfile = (t) => PROFILES[Number.isInteger(t) && t >= 0 && t < PROFILES.length ? t : DEFAULT_TIER];

// Perception delay scale by the defender's rating: lerp(1.3, 0.8, def/99) [E] DEF §13.
export const ratingScale = (def) => 1.3 - 0.5 * Math.min(1, Math.max(0, (def ?? 75) / 99));

// ------------------------------------------------------------------ perception (AI §4.3)
export const PERC = Object.freeze({ N: 48, W: 7, TELEPORT: 1.5, JITTER: 0.2 });

// ------------------------------------------------------------------ scheduling (AI §4.4)
export const SCHED = Object.freeze({
  BRAIN_EVERY: 6,       // team brains at 10 Hz
  BRAIN_OFFSET: [0, 3], // side 0 on tick%6==0, side 1 on tick%6==3
  GRID_S: 0.5,          // Floor Grid re-assignment
});

// ------------------------------------------------------------------ Floor Grid (AI §6) — all [E]
// [id, along, |lat|, ring, sided]. along = metres from the attacked rim toward half court; lat = |z|,
// mirrored to the strong (.s, ball side) or weak (.w) side. ring P = perimeter, M = mid, I = inside.
export const GRID_SPOTS = Object.freeze([
  ['TOP', 8.0, 0, 'P', false],
  ['SLOT', 7.4, 3.0, 'P', true],
  ['WINGHI', 6.4, 4.6, 'P', true],
  ['WING', 4.9, 5.9, 'P', true],
  ['CLIFT', 2.0, 6.95, 'P', true],
  ['CORNER', 0.0, 7.0, 'P', true],
  ['ELBOW', 4.2, 2.45, 'M', true],
  ['HIGH', 4.6, 0, 'M', false],
  ['MIDWING', 3.3, 4.4, 'M', true],
  ['SC', 0.3, 4.6, 'M', true],
  ['BLOCK', 1.0, 2.1, 'I', true],
  ['DUNK', -0.4, 2.7, 'I', true],
]);
export const GRID = Object.freeze({
  TRAVEL: 0.9,
  SHOOTER_P: -2, SHOOTER_THREE: 74, NONSHOOTER_P: 3, NONSHOOTER_THREE: 60,
  BIG_I: -2, BIG_SLOT: 3, BIG_CLOSE: 80, GUARD_I: 4, GUARD_SLOT: 1,
  BALL_R: 3.6, BALL: 25, CORRIDOR_LAT: 1.5, CORRIDOR: 8,
  KEEP_BALL_R: 2.6,              // hysteresis: a player keeps his own spot until the ball comes this close
  CROWD_R: 4.5, CROWD: 15,
  SHAPE: 10,
  STICK: -10, COMMIT_S: 3.0,
  SWAP_GAIN: 0.3, SWAP_CROSS: 1.0, // 2-opt: trade spots when it saves this much, or when the runs cross and it costs < SWAP_CROSS
  OCCUPY_R: 3.0,                 // a human attacker occupies every spot within this
  MOVER_R: 2.0,                  // a screener or cutter forbids only the spots this close to where he is now
  PATH_LAT: 2.4, PATH: 12,       // a spot within PATH_LAT of a cutter's or screener's run costs PATH
  DEST_R: 3.2,                   // ... and every spot this close to where he is going (screen point, roll or cut end)
  HARD_R: 3.6,                   // no two assigned spots closer than this
  SEP_R: 4.4, SEP_K: 4.5, SEP_LOOK: 0.5, // off-ball separation: radius, stick push gain, look-ahead (s)
  SCREEN_CLEAR: 2.5,                       // a ball screen starts only with no spacer this close to the screen point
  HANDLER_R: 3.0,                          // off-ball runners keep this far off the ball handler
  ROUTE_R: 3.6,                            // a run to a spot detours this far around a teammate in its path
  MOVER_SEP_R: 3.4, MOVER_SEP_K: 2.0,      // a cutter or screener on the move bends around spacers
  SPRINT_D: 4.0, ARRIVE: 0.35,
  DRIFT: 0.3, DRIFT_LANE: 1.2,   // drift up to 0.3 m when a defender sits within 1.2 m of the ball→spot lane
  SHAPE_THREE: 70,               // Motion Mix: off-ball shooters with three ≥ 70 decide the shape
  OOB: 0.45,                     // keep spot targets this far inside the lines
});
// Drive response "Floor Shift" (AI §6.4) [E]
// The shift fires only if the drive is still on when the response delay ends (STILL_R: or the handler
// is already this close to the rim); a probe that stops short does not reshuffle the floor.
export const SHIFT = Object.freeze({ DRIVE_SPD: 2.0, DRIVE_R: 7.6, HOLD_S: 1.6, CORNER_EMPTY_R: 2.0, STILL_R: 4.5 });
// Timed Cuts (AI §6.6) [E]
export const CUT = Object.freeze({
  DENY_DEG: 60, DENY_R: 1.6, DENY_LANE: 0.7,
  WATCH_DEG: 35, WATCH_S: 0.8, WATCH_R: 2.5,
  CORRIDOR: 1.2, HANDLER_RIM: 3.0, NO_DRIVE_S: 1.2,
  FILL_S: 1.0, RIM_AREA: 2.2, MAX_S: 2.6, MIN_ALONG: 1.2,
  REARM_S: 1.5,                 // a gate that stays open is re-rolled at most this often
  END_CLEAR: 2.5,               // ... and no teammate within this of the cut's end point
});

// ------------------------------------------------------------------ defense (AI §9) — all [E]
export const ONBALL = Object.freeze({
  GAP: Object.freeze({ sag: 2.4, neutral: 1.6, press: 1.1, hound: 0.8 }),
  INSIDE_ARC: 0.15, MIN_GAP: 0.7, FAR_R: 9.5, FAR_PLUS: 1.0, PICKUP_R: THREE_R + 2.0,
  LEAD_S: 0.10, SHADE: 0.25,
  SLIDE_MAX: 1.5,               // slide (Lockstance) while |Δ| < this
  QUICK_D: 0.8,                 // Quickslide when the slide error exceeds this
  BEATEN: 1.0,                  // sprint when beaten by > this along the drive axis
  PRESS_THREE: 82, SAG_THREE: 60, HOUND_OVR: 85, HOUND_TIER: 4,
  STANCE_R: 4.5,
});
export const GRAVITY_HELP = Object.freeze({
  BALL_R: 7.5, MAN_R: 12, F_OFF: Object.freeze({ deny: 0.15, neutral: 0.35, sink: 0.55 }),
  HELP_PT: 3.0, HELP_PERP: 0.6, CAP_ONE: 0.35, CAP_TWO: 0.85, ONE_PASS: 6.5, LANE_CLEAN: 1.0,
  DENY_THREE: 80, HELPER_DEEPER: 0.3, INSIDE_R: 4.0,
  MAX_OFF: 3.0, IN_MAX_OFF: 1.6,   // cap on the gap toward the ball (perimeter man / man inside INSIDE_R)
});
// Lane timer (AI §9.4, CA-4): the rule calls a violation at 3.0 s; the AI leaves at TRIGGER. [E]
// HARD: past this the lane escape outranks every other job (help, X-out, contests) until he is out
export const LANE = Object.freeze({ TRIGGER: 1.6, ESCAPE_S: 0.9, NEAR: 1.8, MARGIN: 0.5, DEEP_BALL: 4.5, HARD: 2.2 });
// Collapse & Recover (AI §9.5) [E]
export const HELP = Object.freeze({
  BEAT_R: 4.5, PROJ_S: 0.4, BEAT_LAT: 0.8, BEAT_BEHIND: 0.0,
  ROLL_R: 4.0, ROLL_FREE: 1.5, POST_R: 3.5, CUT_R: 3.5, CUT_STEP: 1.0, CUT_VR: 1.8,
  SPOT_AHEAD: 1.2, THREAT_SHOOTER: 0.7, THREAT_PENALTY: 1.5, SECOND_R: 2.5,
  INSIDE_R: 4.0,                // tagger's man counts as a dunker/roller/cutter inside this
  CLEAR_S: 0.25, ROT_HOLD_S: 1.0, DUNKER_PENALTY: 2.0, DUNKER_PENALTY_CUT: 3.0, SWITCH_EDGE: 1.0,
  COVER_R: 3.5, UNCOVERED_PEN: 4.0, AWARE0: 0.5, AWARE1: 0.85, // leaving a dunker nobody can reach
  ROT_LEAD: 0.3,                // s of the dunker's motion the rotator leads
  DUNKER_NAIVE: 0.3,            // share of the dunker penalty a zero-awareness (Walk-On) helper still applies                // trigger must stay false this long before the help stands down
  RESET_SPD: 1.0, RESET_HOLD: 0.5, RESET_S: 1.0, PAINT_R: 4.8,
  ROT_BRAKE_R: 3.0, ROT_BRAKE_V: 3.0, ROT_BRAKE_COS: 0.5, ROT_BRAKE_MAG: 0.55, // X-out turn-in (rotateTo)
  AIR_PEN: 2.5,                 // rotator choice: metres added for a defender who is off the floor
});
// Dunker shadow ("help the helper", AI §9.4–9.5) [E]: while the ball attacks, the off-ball defender
// nearest a parked dunker (not the dunker's own defender) sinks toward him, so the X-out after a TAG is
// one or two steps, not a sprint across the floor. Weight grows from BALL_R to FULL_R (ball-to-rim
// distance) and with the tier's rotation awareness (AWARE0 → none, AWARE1 → full).
export const SHADOW = Object.freeze({ BALL_R: 11.0, FULL_R: 6.5, OFF: 1.4, AWARE0: 0.4, AWARE1: 0.85, SPEED: 1.5, SHOOTER_PEN: 2.0 });
// Closeouts (AI §9.6) [E]
export const CLOSEOUT = Object.freeze({
  SPRINT_FRAC: 0.85, CHOP_AT: 0.7, CHOP_SPD: 2.2, CHOP_EARLY: 1.6, CHOP_EARLY_TIER: 4, HANDS_R: 1.2,
  HARD: 0.9, SHORT: 2.0, HARD_THREE: 75, SHORT_THREE: 62, FLYBY: 4.0, DONE_S: 1.6,
  DECEL: 5.0, BRAKE_MARGIN: 0.35,   // braking model of the Truestep body (≈ 5 m/s² measured), tier ≥ CHOP_EARLY_TIER
});
// Contests (AI §9.6, GP §17.1.4) [E]. A jumper is contested when its start is perceived (contestMs)
// within JUMPER_R (RIM_R for finishes); the Rise is timed so the apex meets the shooter's release
// (GP §8.4: airborne at release ±120 ms is the full Rise hand), off by N(0, contestSigmaMs). A
// vertical contest stops its feet VERT_STOP_S before the jump. Hands High after the reaction delay
// within HANDS_R. A defender who sees a pump fake before he leaves bites with
// BITE0 − BITE_DEF·def/99. Rim protection jumps at P = RIM_P0 + RIM_P_TIER·tier, scaled by blk.
export const CONTEST = Object.freeze({
  JUMPER_R: 2.2, RIM_R: 2.6, CHASE_R: 3.2, HANDS_R: 2.2, ARRIVE: 0.75, VERT_STOP_S: 0.15,
  JUMP_R: 1.8,                 // the Rise only leaves the floor this close to the shooter
  V2_IDEAL_MS: 700,            // v2 frame meter: sweet frame 0.88·48 at 60 Hz ≈ 704 ms after the press
  BITE0: 0.55, BITE_DEF: 0.40,
  RIM_P0: 0.35, RIM_P_TIER: 0.08, RIM_BLK: [0.6, 0.8], RIM_JUMP_R: 1.5, RIM_MEET: 0.9, RIM_P_MAX: 0.92,
});
// Bot Handle Stick (GP §7, AI §8 iso branch) [E]. Gesture shapes stay inside the recognizer's limits:
// FLICK_OUT ticks at OUT (< FLICK max 11), a half ROTATE of HALF_DEG over HALF_TICKS (≥ 80°, ≤ 11 ticks
// to the release), a full ROTATE of FULL_DEG over FULL_TICKS (≥ 200° inside ROT_TICKS 18).
export const HANDLE = Object.freeze({
  FLICK_OUT: 3, HALF_DEG: 120, HALF_TICKS: 5, FULL_DEG: 240, FULL_TICKS: 9, V2_LAT: 0.6,
  READ_R: 2.4, FRONT: 0.2, SHADE: 0.25,
  RATE0: 0.06, RATE_TIER: 0.025, RATE_HND: 0.003, RATE_MIN: 0.03, RATE_MAX: 0.30,
  GAP_S: 0.9,                  // ≥ this between two move decisions (chains excepted)
  STEPBACK_THREE: 76, STEPBACK_R: [6.6, 8.2], STEPBACK_D: 1.5, STEPBACK_P: 0.35,
  SIZEUP_HND: 65, SIZEUP_GAP: 2.5, SIZEUP_P: 0.35,
  BTB_HND: 80, HESI_SPD: 3.0,
  ESC_SPD: 3.0, ESC_MIN_BURST: 2, ESC_RUN: 2, ESC_P: 0.5,
  CHAIN_HND: 78, CHAIN_P: 0.3, BUFFER_SAFETY_MS: 30,
  PUMP_R: 2.6, PUMP_CLOSE_V: 3.2, PUMP_P: 0.45, PUMP_HOLD_T: 0.8,
});
// Steal exposure windows (AI §9.9) [E]
export const STEAL = Object.freeze({ R: 1.3, FRONT: 0.2 });
// Shot Diet usage by ovr rank inside the five (AI §8.1) [E]
export const USAGE = Object.freeze([1.45, 1.25, 1.05, 0.85, 0.70]);
// Matchup cost (AI §9.1) [E]
export const MATCH = Object.freeze({ H: 3, SPEED: 0.04, STOPPER: 0.03 });
