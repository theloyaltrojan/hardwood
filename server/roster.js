// Deterministic fictional 9-man rosters (V3 X1, R23, CA-10).
// generateRoster(teamIdx) → 5 starters in slot order (PG, SG, SF, PF, C) + a PG / G-F / F / C bench
// whose overall sits 6–10 below the starter at the same spot. Same team index → same players, always.
// Names come from syllable synthesis (CA-10), never from lists of real people, and every name is
// screened against a denylist of league city and club words. pid is assigned by game.js (side·100+i).
import { TEAMS } from '../shared/constants.js';

// ------------------------------------------------------------------ deterministic RNG
export function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ------------------------------------------------------------------ name synthesis (CA-10)
// Syllable = onset + nucleus + coda. Given names are 2–3 short syllables with a soft ending; family
// names are 2 syllables plus (often) a place-like suffix. Phonotactic filters drop unpronounceable
// joins (three consonants in a row at a seam, doubled vowels across a seam, awkward letters).
const G_ONSET = ['b', 'd', 'k', 'm', 'n', 'r', 's', 't', 'v', 'z', 'j', 'l', 'th', 'dr', 'br', 'sh', 'ch', 'f', 'g', 'h', 'tr', 'gr', 'c', 'p', 'w'];
const G_NUC = ['a', 'e', 'i', 'o', 'u', 'a', 'e', 'o', 'a', 'i', 'ai', 'ei', 'ia'];
const G_CODA = ['', '', '', '', 'n', 'r', 'l', 's', 'm'];
const G_END = ['', '', 'o', 'a', 'i', 'en', 'el', 'us', 'an', 'is', 'on', 'ey', 'ix', 'ar', 'em', 'ius', 'ard', 'iel'];
const F_ONSET = ['b', 'c', 'd', 'f', 'g', 'h', 'k', 'l', 'm', 'n', 'p', 'r', 's', 't', 'v', 'w', 'br', 'cr', 'dr', 'gr', 'pr', 'st', 'thr', 'kl', 'fl', 'sk', 'qu', 'ok', 'ad', 'em', 'il', 'ash', 'ul', 'ab', 'or'];
const F_NUC = ['a', 'e', 'i', 'o', 'u', 'a', 'e', 'o', 'ar', 'el', 'or', 'an', 'in', 'ou', 'ie'];
const F_CODA = ['', '', '', 'n', 'r', 'l', 'm', 's', 'v', 'k', 'th', 'nd', 'lk', 'sk', 'g'];
const F_SUFFIX = ['', '', '', 'ton', 'well', 'by', 'ard', 'ley', 'more', 'ridge', 'wick', 'ford', 'stead', 'holt', 'ane', 'ola', 'enko', 'ssen', 'ani', 'ez', 'ovic', 'aro', 'emi', 'ue', 'ett', 'ander', 'ings'];

// Words the generator must never produce (CA-10): league cities, states and club nicknames, stored
// lower-case. A name word that equals any entry, or contains one of 4+ letters, is redrawn.
export const NAME_DENY = Object.freeze([
  'atlanta', 'hawk', 'boston', 'celtic', 'brooklyn', 'net', 'charlotte', 'hornet', 'chicago', 'bull',
  'cleveland', 'cavalier', 'cav', 'dallas', 'maverick', 'mav', 'denver', 'nugget', 'detroit', 'piston',
  'golden', 'warrior', 'houston', 'rocket', 'indiana', 'pacer', 'clipper', 'laker', 'memphis',
  'grizzl', 'angele', 'miami', 'heat', 'milwaukee', 'buck', 'minnesota', 'timberwol', 'wolve', 'orlean', 'pelican',
  'york', 'knick', 'oklahoma', 'thunder', 'orlando', 'magic', 'philadelphia', 'sixer', 'phoenix', 'sun',
  'portland', 'blazer', 'sacramento', 'king', 'antonio', 'spur', 'toronto', 'raptor', 'utah', 'jazz',
  'washington', 'wizard', 'nba',
]);
const vowel = (c) => 'aeiouy'.includes(c);
// Clusters allowed at the end of a word (everything else ends in one consonant or a vowel).
const END_OK = /(nd|rn|lt|rd|rk|st|ck|th|sh|ld|nt|rt|ng|ns|rs|ls|ms|ks|ss|ll|tt|ix|ex)$/;
function wordOk(w) {
  const lw = w.toLowerCase();
  if (lw.length < 3 || lw.length > 11) return false;
  if (/(.)\1\1/.test(lw)) return false;                  // no triple letters
  // digraphs count as one sound for the cluster checks
  const flat = lw.replace(/th|sh|ch|qu|ck/g, 'T');
  if (/[^aeiouy]{3}/.test(flat)) return false;            // no 3-consonant clusters
  if (/[aeiou]{3}/.test(lw)) return false;                // no 3-vowel runs
  if (/[^aeiouy][^aeiouyT]$/.test(flat) && !END_OK.test(lw)) return false;
  if (/^(ng|nk|rr|ss|x|y[^aeiou])/.test(lw)) return false;
  if (/[^aeiou](rr|ll|ss)|x[^aeiou]|[aeiou]{2}[^aeiouy]{2}/.test(lw)) return false;
  for (const d of NAME_DENY) if (lw === d || (d.length >= 4 && lw.includes(d))) return false;
  return true;
}
const cap = (w) => w.charAt(0).toUpperCase() + w.slice(1);
const pickR = (rng, a) => a[Math.floor(rng() * a.length)];
function join(parts) {
  let s = '';
  for (const p of parts) {
    if (!p) continue;
    // smooth a seam: drop a doubled vowel or a duplicated letter where two parts meet
    if (s && p && s[s.length - 1] === p[0]) { s += p.slice(1); continue; }
    if (s && vowel(s[s.length - 1]) && vowel(p[0]) && vowel(s[s.length - 2] || '')) { s += p.slice(1); continue; }
    s += p;
  }
  return s;
}
export function synthGiven(rng) {
  for (let k = 0; k < 64; k++) {
    const n = rng() < 0.7 ? 2 : 3;
    const parts = [];
    for (let i = 0; i < n; i++) parts.push(pickR(rng, G_ONSET), pickR(rng, G_NUC), i === n - 1 ? '' : pickR(rng, G_CODA));
    parts.push(pickR(rng, G_END));
    const w = join(parts);
    if (wordOk(w) && w.length <= 8) return cap(w);
  }
  return 'Taro';
}
export function synthFamily(rng) {
  for (let k = 0; k < 64; k++) {
    const parts = [pickR(rng, F_ONSET), pickR(rng, F_NUC), pickR(rng, F_CODA)];
    const suf = pickR(rng, F_SUFFIX);
    if (!suf || rng() < 0.35) parts.push(pickR(rng, F_ONSET).replace(/^[aeiou]+/, ''), pickR(rng, F_NUC), pickR(rng, F_CODA));
    parts.push(suf);
    const w = join(parts);
    if (wordOk(w)) return cap(w);
  }
  return 'Brennolt';
}
// One full fictional name ("Given Family").
export function synthName(rng) { return `${synthGiven(rng)} ${synthFamily(rng)}`; }

// ------------------------------------------------------------------ ratings
const NUMBERS = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 30, 31, 32, 33, 34, 35, 40, 41, 42, 43, 44, 45, 50, 52, 54, 55, 77];

// Per-role [min, max] windows: v2 eight (+ height) and the v3 set (R23). G-F and F bench spots blend.
const RANGES = {
  PG: {
    h: [1.83, 1.96], three: [70, 90], mid: [70, 86], close: [62, 80], dunk: [30, 66], speed: [84, 96], def: [58, 82], reb: [28, 50],
    hnd: [82, 97], str: [38, 60], lat: [72, 92], stl: [64, 88], blk: [25, 45], pas: [78, 96], vert: [55, 85], sta: [74, 92], ft: [76, 92],
  },
  SG: {
    h: [1.93, 2.01], three: [74, 92], mid: [72, 88], close: [62, 80], dunk: [45, 80], speed: [78, 91], def: [60, 82], reb: [34, 56],
    hnd: [72, 90], str: [45, 66], lat: [70, 88], stl: [60, 86], blk: [30, 52], pas: [62, 84], vert: [58, 88], sta: [72, 90], ft: [76, 92],
  },
  SF: {
    h: [1.98, 2.06], three: [62, 85], mid: [68, 85], close: [68, 85], dunk: [60, 88], speed: [72, 87], def: [64, 86], reb: [50, 72],
    hnd: [62, 82], str: [56, 78], lat: [66, 86], stl: [56, 82], blk: [40, 66], pas: [56, 80], vert: [58, 88], sta: [70, 88], ft: [68, 86],
  },
  PF: {
    h: [2.03, 2.11], three: [45, 76], mid: [60, 80], close: [72, 88], dunk: [66, 90], speed: [62, 78], def: [68, 87], reb: [70, 88],
    hnd: [45, 70], str: [70, 90], lat: [56, 76], stl: [45, 70], blk: [56, 82], pas: [48, 74], vert: [52, 82], sta: [68, 86], ft: [58, 80],
  },
  C: {
    h: [2.08, 2.20], three: [25, 62], mid: [50, 72], close: [76, 92], dunk: [72, 95], speed: [52, 70], def: [72, 93], reb: [80, 97],
    hnd: [35, 58], str: [78, 97], lat: [44, 66], stl: [36, 60], blk: [70, 95], pas: [42, 70], vert: [45, 78], sta: [66, 84], ft: [50, 76],
  },
};
const OVR_W = {
  PG: { three: 0.2, mid: 0.15, close: 0.12, dunk: 0.03, speed: 0.25, def: 0.17, reb: 0.08 },
  SG: { three: 0.26, mid: 0.2, close: 0.12, dunk: 0.05, speed: 0.15, def: 0.15, reb: 0.07 },
  SF: { three: 0.15, mid: 0.15, close: 0.15, dunk: 0.1, speed: 0.15, def: 0.2, reb: 0.1 },
  PF: { three: 0.06, mid: 0.1, close: 0.2, dunk: 0.14, speed: 0.1, def: 0.2, reb: 0.2 },
  C: { three: 0.02, mid: 0.06, close: 0.25, dunk: 0.14, speed: 0.05, def: 0.24, reb: 0.24 },
};
const V2_KEYS = ['three', 'mid', 'close', 'dunk', 'speed', 'def', 'reb'];
const V3_KEYS = ['hnd', 'str', 'lat', 'stl', 'blk', 'pas', 'vert', 'sta', 'ft'];
// How height inside the role window moves each rating (taller → stronger/longer, slower/looser handle).
const H_TILT = { close: 4, dunk: 4, speed: -4, def: 3, reb: 6, hnd: -5, str: 6, lat: -4, stl: -3, blk: 7, pas: -2, vert: 0, sta: 0, ft: -2 };

// Lineup: starters in slot order, then the bench. `blend` mixes two role windows (G-F, F).
const LINEUP = [
  { role: 'PG', R: 'PG' }, { role: 'SG', R: 'SG' }, { role: 'SF', R: 'SF' }, { role: 'PF', R: 'PF' }, { role: 'C', R: 'C' },
  { role: 'PG', R: 'PG', starter: 0 },
  { role: 'SF', R: 'SG', R2: 'SF', starter: 2 },   // G-F
  { role: 'PF', R: 'SF', R2: 'PF', starter: 3 },   // F
  { role: 'C', R: 'C', starter: 4 },
];
const clampR = (v) => Math.max(25, Math.min(99, Math.round(v)));
function ovrOf(role, r) {
  const W = OVR_W[role];
  let w = 0;
  for (const k in W) w += W[k] * r[k];
  return Math.max(55, Math.min(97, Math.round(w * 1.05 + 4)));
}
function windowOf(spec, k) {
  const a = RANGES[spec.R][k];
  if (!spec.R2) return a;
  const b = RANGES[spec.R2][k];
  return [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
}

const cache = new Map();
const clone = (p) => ({ ...p, ratings: { ...p.ratings } });

// Returns 9 players: 5 starters in slot order (PG, SG, SF, PF, C), then bench PG, G-F, F, C.
export function generateRoster(teamIdx) {
  const idx = ((teamIdx | 0) % TEAMS.length + TEAMS.length) % TEAMS.length;
  if (cache.has(idx)) return cache.get(idx).map(clone);
  const rng = mulberry32(0x5eed1 + idx * 7919);
  const between = (a, b) => a + rng() * (b - a);
  const teamMod = Math.round(between(-3, 3));
  const star = Math.floor(rng() * 5);                 // each team has one bumped starter
  const usedName = new Set(), usedGiven = new Set(), usedFamily = new Set(), usedNum = new Set();
  const out = [];
  for (let i = 0; i < LINEUP.length; i++) {
    const spec = LINEUP[i];
    // identity
    let given, family;
    do given = synthGiven(rng); while (usedGiven.has(given));
    do family = synthFamily(rng); while (usedFamily.has(family) || usedName.has(`${given} ${family}`));
    usedGiven.add(given); usedFamily.add(family); usedName.add(`${given} ${family}`);
    let number;
    do number = NUMBERS[Math.floor(rng() * NUMBERS.length)]; while (usedNum.has(number));
    usedNum.add(number);
    const hw = windowOf(spec, 'h');
    const height = Math.round(between(hw[0], hw[1]) * 100) / 100;
    const hT = (height - hw[0]) / (hw[1] - hw[0] || 1) - 0.5;
    // ratings: the role window + team level + star bump + height tilt
    const bump = i === star ? 5 : 0;
    const raw = {};
    for (const k of [...V2_KEYS, ...V3_KEYS]) {
      const w = windowOf(spec, k);
      raw[k] = between(w[0], w[1]) + teamMod + bump + hT * (H_TILT[k] || 0);
    }
    // shooting touch carries into the line: ft leans on mid/three
    raw.ft = 0.55 * raw.ft + 0.25 * raw.mid + 0.2 * raw.three;
    // the bench sits 6–10 overall below the starter at its spot: shift every rating together
    let shift = 0;
    if (spec.starter !== undefined) {
      const target = out[spec.starter].ratings.ovr - (6 + Math.floor(rng() * 5));
      for (let it = 0; it < 24; it++) {
        const r2 = {};
        for (const k of V2_KEYS) r2[k] = clampR(raw[k] + shift);
        const o = ovrOf(spec.role, r2);
        if (o === target) break;
        shift += (target - o) * 0.9;
      }
    }
    const ratings = {};
    for (const k of V2_KEYS) ratings[k] = clampR(raw[k] + shift);
    for (const k of V3_KEYS) ratings[k] = clampR(raw[k] + shift * 0.8);
    ratings.vert = Math.max(0, Math.min(99, ratings.vert));
    ratings.ovr = ovrOf(spec.role, ratings);
    // look
    const skin = Math.floor(rng() * 5);
    const hair = rng() < 0.14 ? 3 : Math.floor(rng() * 3);
    const beard = rng() < 0.38;
    let acc = 0;
    if (rng() < 0.22) acc |= 1;
    if (rng() < 0.28) acc |= 2;
    if (rng() < 0.2) acc |= 4;
    if (rng() < 0.3) acc |= 8;
    const lefty = rng() < 0.15;
    out.push({
      name: `${given} ${family}`, role: spec.role, number, height, skin, hair, beard, acc, lefty, starter: i < 5,
      ratings: {
        ovr: ratings.ovr, three: ratings.three, mid: ratings.mid, close: ratings.close, dunk: ratings.dunk, speed: ratings.speed, def: ratings.def, reb: ratings.reb,
        hnd: ratings.hnd, str: ratings.str, lat: ratings.lat, stl: ratings.stl, blk: ratings.blk, pas: ratings.pas, vert: ratings.vert, sta: ratings.sta, ft: ratings.ft,
      },
    });
  }
  cache.set(idx, out);
  return out.map(clone);
}
