// Small shared helpers for the renderer modules.
import * as C from '/shared/constants.js';

export const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
export const lerp = (a, b, t) => a + (b - a) * t;
export const wrapAngle = (a) => Math.atan2(Math.sin(a), Math.cos(a));
export const lerpAngle = (a, b, t) => a + wrapAngle(b - a) * t;
export const damp = (rate, dt) => 1 - Math.exp(-rate * dt);
export const smoothstep = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };

// Deterministic 0..1 hash for per-player / per-seat variation.
export function hash01(n) {
  let x = (n | 0) ^ 0x9e3779b9;
  x = Math.imul(x ^ (x >>> 16), 0x85ebca6b);
  x = Math.imul(x ^ (x >>> 13), 0xc2b2ae35);
  x ^= x >>> 16;
  return (x >>> 0) / 4294967296;
}

const warned = new Set();
export function warnOnce(key, ...msg) {
  if (warned.has(key)) return;
  warned.add(key);
  console.warn('[hardwood-heat]', ...msg);
}

// Constants are read through a namespace import so a missing export degrades instead of
// breaking module linking. Every name below is part of CONTRACT §4.
function need(name, fallback) {
  if (C[name] !== undefined) return C[name];
  warnOnce('const:' + name, `shared/constants.js is missing "${name}", using fallback`);
  return fallback;
}
export const K = {
  COURT: need('COURT', { HALF_L: 14, HALF_W: 7.5 }),
  RIM: need('RIM', { X: 12.425, Y: 3.05, R: 0.23 }),
  BALL_R: need('BALL_R', 0.12),
  DT: need('DT', 1 / 60),
  TICK_HZ: need('TICK_HZ', 60),
  SNAPSHOT_HZ: need('SNAPSHOT_HZ', 20),
  METER_FRAMES: need('METER_FRAMES', 48),
  METER_SWEET: need('METER_SWEET', 0.88),
  METER_PERFECT_W: need('METER_PERFECT_W', 0.05),
  FT_PERFECT_W: need('FT_PERFECT_W', 0.08),
  MOVE: need('MOVE', { ACCEL: 32, SPEED: 4.6, SPRINT: 7.1, RADIUS: 0.38, DRIBBLE_MUL: 0.93 }),
  SHOT_CLOCK: need('SHOT_CLOCK', 24),
  TEAM_SIZE: need('TEAM_SIZE', 5),
  TEAMS: need('TEAMS', [
    { key: 'owls', city: 'Harbor City', name: 'Night Owls', short: 'OWL', primary: '#1d4ed8', secondary: '#f8fafc', accent: '#fbbf24', court: '#1e3a8a' },
    { key: 'flares', city: 'Mesa Verde', name: 'Solar Flares', short: 'SOL', primary: '#ea580c', secondary: '#111827', accent: '#fde68a', court: '#9a3412' },
  ]),
  ROLES: need('ROLES', [{ role: 'PG', height: 1.88 }, { role: 'SG', height: 1.96 }, { role: 'SF', height: 2.01 }, { role: 'PF', height: 2.06 }, { role: 'C', height: 2.13 }]),
  PSTATE: need('PSTATE', ['free', 'shoot', 'drive', 'recover', 'move', 'stumble', 'ft', 'inbound']),
  ACTIONS: need('ACTIONS', ['none', 'jumpshot', 'layup', 'dunk', 'alleyoop', 'eurostep', 'crossover', 'spin', 'stepback',
    'pass', 'steal', 'block', 'rebound', 'freethrow', 'celebrate']),
  BSTATE: need('BSTATE', ['held', 'shot', 'pass', 'loose', 'dead']),
  BTN: need('BTN', { sprint: 1, shoot: 2, pass: 4, steal: 8, switch: 16, cross: 32, spin: 64, lob: 128, icon1: 256, icon2: 512,
    icon3: 1024, icon4: 2048, post: 4096 }),
  FT_LINE_X: need('FT_LINE_X', 8.2),
  ACTION_DUR: need('ACTION_DUR', { none: 1, jumpshot: 1.1, layup: 0.9, dunk: 1.0, alleyoop: 1.0, eurostep: 0.7, crossover: 0.35,
    spin: 0.5, stepback: 0.35, pass: 0.4, steal: 0.4, block: 0.9, rebound: 0.9, freethrow: 1.6, celebrate: 2.0 }),
  // v3 wire (CONTRACT "v3 wire")
  PAD: need('PAD', { sprint: 1, shoot: 2, pass: 4, bounce: 8, lob: 16, lt: 32, lb: 64, rb: 128, icon1: 256, icon2: 512,
    icon3: 1024, icon4: 2048, hack: 4096, spin: 8192 }),
  ANIM_KEYS: need('ANIM_KEYS', ['none']),
  ROW_LEN: need('ROW_LEN', 18),
};

// Row codec. The shared decodeRow handles v3 (18-field) and v2 (13-field) rows; the fallback only
// runs if shared/constants.js is older than the client and reads the fixed v3 layout.
const ROW_FIELDS = ['id', 'x', 'z', 'y', 'vx', 'vz', 'facing', 'pstate', 'gas', 'shotMs', 'lastSeq', 'animU', 'animKey', 'flags',
  'animSeq', 'burst', 'energy', 'actSeq'];
export const decodeRow = typeof C.decodeRow === 'function' ? C.decodeRow : (a, out = {}) => {
  warnOnce('decodeRow', 'shared/constants.js has no decodeRow — using the local v3 layout');
  for (let i = 0; i < ROW_FIELDS.length; i++) out[ROW_FIELDS[i]] = a[i] ?? 0;
  return out;
};
// ANIM key index → closest v2 action name, for renderers that still pick v2 clips.
export const v2ActionOf = typeof C.v2ActionOf === 'function' ? C.v2ActionOf : () => 'none';
// Server row shotMs → v2 meter frames (60 Hz).
export const shotFrames = (ms) => Math.round((ms || 0) * K.TICK_HZ / 1000);
export const attackX = typeof C.attackX === 'function' ? C.attackX : (side) => (side === 0 ? K.RIM.X : -K.RIM.X);
export const TICK_MS = 1000 * K.DT;
export const INTERP_TICKS = Math.round(0.1 * K.TICK_HZ); // render remote state 100 ms in the past

// Snapshot fields may be indices (compact) or strings; accept both.
export const pstateOf = (v) => (typeof v === 'number' ? K.PSTATE[v] || 'free' : v || 'free');
export const bstateOf = (v) => (typeof v === 'number' ? K.BSTATE[v] || 'dead' : v || 'dead');
export const actionOf = (v) => (typeof v === 'number' ? K.ACTIONS[v] || 'none' : v || 'none');

export function teamOf(idx) {
  const T = K.TEAMS;
  return T[((idx | 0) % T.length + T.length) % T.length] || T[0];
}

export const fmtClock = (c) => {
  c = Math.max(0, c || 0);
  return c >= 60 ? `${Math.floor(c / 60)}:${String(Math.floor(c % 60)).padStart(2, '0')}` : c.toFixed(1);
};
