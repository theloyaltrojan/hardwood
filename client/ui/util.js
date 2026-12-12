// Small DOM / colour / formatting helpers shared by the UI modules.

export const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);

const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ESC[c]);

export function el(tag, cls, html) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (html != null) e.innerHTML = html;
  return e;
}

// Write textContent only when it changed (keeps per-frame updates cheap).
export function setText(node, v) {
  const s = String(v);
  if (node._t !== s) { node._t = s; node.textContent = s; }
}

export function toggle(node, cls, on) {
  const k = '_c_' + cls;
  if (node[k] !== on) { node[k] = on; node.classList.toggle(cls, on); }
}

// ------------------------------------------------------------------ colour
let normCtx = null;
export function hex(c, fb = '#64748b') {
  if (typeof c === 'number' && Number.isFinite(c)) return '#' + (c & 0xffffff).toString(16).padStart(6, '0');
  if (typeof c !== 'string' || !c) return fb;
  if (/^#[0-9a-f]{6}$/i.test(c)) return c.toLowerCase();
  if (/^#[0-9a-f]{3}$/i.test(c)) return '#' + [...c.slice(1)].map((ch) => ch + ch).join('').toLowerCase();
  if (/^0x[0-9a-f]{6}$/i.test(c)) return '#' + c.slice(2).toLowerCase();
  try {
    normCtx ||= document.createElement('canvas').getContext('2d');
    normCtx.fillStyle = '#010203';
    normCtx.fillStyle = c;
    const v = normCtx.fillStyle;
    if (v === '#010203') return fb;
    if (/^#[0-9a-f]{6}$/i.test(v)) return v;
    const m = v.match(/[\d.]+/g);
    if (m) return '#' + m.slice(0, 3).map((n) => (Math.round(+n) & 255).toString(16).padStart(2, '0')).join('');
  } catch { /* fall through */ }
  return fb;
}

export function rgbOf(c) {
  const h = hex(c);
  return [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];
}

export function lum(c) {
  const [r, g, b] = rgbOf(c).map((v) => {
    v /= 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export const ink = (c) => (lum(c) > 0.36 ? '#0a0e16' : '#ffffff');

export function rgba(c, a) {
  const [r, g, b] = rgbOf(c);
  return `rgba(${r},${g},${b},${a})`;
}

export function mix(c1, c2, t) {
  const a = rgbOf(c1), b = rgbOf(c2);
  return '#' + a.map((v, i) => Math.round(v + (b[i] - v) * t).toString(16).padStart(2, '0')).join('');
}

// Lift dark team colours so they read on a dark broadcast background.
export function vivid(c, min = 0.16) {
  let out = hex(c);
  for (let i = 0; i < 10 && lum(out) < min; i++) out = mix(out, '#ffffff', 0.16);
  return out;
}

// Normalised team record (tolerates missing fields / v1-style objects).
export function teamInfo(TEAMS, idx) {
  const t = (TEAMS && TEAMS[idx]) || {};
  const primary = hex(t.primary ?? t.color, '#475569');
  const secondary = hex(t.secondary ?? t.shorts, '#1e293b');
  const accent = hex(t.accent, '#f8fafc');
  const name = t.name ?? `Team ${idx + 1}`;
  return {
    idx,
    key: t.key ?? `team${idx}`,
    city: t.city ?? '',
    name,
    full: t.city ? `${t.city} ${name}` : name,
    short: String(t.short ?? name.slice(0, 3)).toUpperCase(),
    primary, secondary, accent,
    court: hex(t.court, primary),
    ink: ink(primary),
    glow: vivid(primary, 0.2),
    ovr: Number.isFinite(t.ovr) ? t.ovr : null,
  };
}

export const teamVars = (t) =>
  `--p:${t.primary};--s:${t.secondary};--a:${t.accent};--ink:${t.ink};--glow:${t.glow}`;

export function crestHTML(t, cls = '') {
  return `<div class="hh-crest ${cls}" style="${teamVars(t)}"><i></i><span>${esc(t.short)}</span></div>`;
}

// ------------------------------------------------------------------ formatting
export function fmtClock(sec) {
  const s = Math.max(0, +sec || 0);
  if (s < 60) return s.toFixed(1);
  const whole = Math.floor(s);
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, '0')}`;
}

export function fmtMin(min) {
  const sec = Math.max(0, Math.round((+min || 0) * 60));
  return `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`;
}

export function heightStr(m) {
  if (!Number.isFinite(m) || m <= 0) return '';
  let inches = Math.round(m / 0.0254);
  const ft = Math.floor(inches / 12);
  inches -= ft * 12;
  return `${ft}'${inches}"`;
}

export const periodName = (q, quarters = 4) => (q > quarters ? (q - quarters > 1 ? `OT${q - quarters}` : 'OT') : `Q${q}`);
export const periodLong = (q, quarters = 4) => {
  if (q > quarters) return q - quarters > 1 ? `overtime ${q - quarters}` : 'overtime';
  return ['first quarter', 'second quarter', 'third quarter', 'fourth quarter'][q - 1] || `quarter ${q}`;
};

export const pct = (m, a) => (a > 0 ? `${Math.round((m / a) * 1000) / 10}%` : '–');

export const CONTROLS = [
  ['WASD / Arrows', 'Move'],
  ['Shift', 'Sprint (burns gas)'],
  ['Space', 'Shoot: hold, let go as the two ticks meet in the Pocket · at the rim = finish'],
  ['Space (D)', 'Rise: contest / block / rebound'],
  ['E', 'Pass toward your stick'],
  ['1 – 4', 'Tag Pass to a teammate'],
  ['R', 'Lob / Sky Feed to a cutter'],
  ['X / V', 'Crossover / spin dribble'],
  ['Away + Space', 'Step-back jumper'],
  ['Side + Space', 'Zag Step near the rim'],
  ['F', 'Swipe (steal)'],
  ['Q', 'Swap to the defender nearest the ball'],
  ['Z', 'Protect the ball / post up (LT)'],
  ['C / G', 'Camera / graphics preset'],
  ['Tab (hold)', 'Box score and play-by-play'],
  ['Esc', 'Skip replay or scene'],
  ['P', 'Release meter, report and screen settings'],
  ['H / M', 'This help / commentary'],
];

// ------------------------------------------------------------------ v3 lobby data (R1, R24)
// Mindset tiers (names from shared TIERS). note = what the tier means for jumpers (R1 `white`).
export const TIER_INFO = [
  { name: 'Walk-On', sub: 'Forgiving', note: 'Near-miss jumpers can still fall' },
  { name: 'JV', sub: 'Learning', note: 'Some near-miss jumpers still fall' },
  { name: 'Varsity', sub: 'Standard', note: 'Pocket or miss on jumpers' },
  { name: 'Starter', sub: 'Sharp', note: 'Pocket or miss · tighter window' },
  { name: 'All-League', sub: 'Tough', note: 'Pocket or miss · smart help defense' },
  { name: 'Legend', sub: 'Ruthless', note: 'Pocket or miss · smallest window' },
];
export const QUARTER_CHOICES = [120, 180, 300, 480, 720]; // 2–12 min, default 5:00 (R24)

// Meter visibility per shot family (CA-7). Legacy strings still parse.
export function normalizeMeterPref(m) {
  if (m === 'off') return { jumper: 'off', finish: 'off', ft: 'off' };
  if (m === 'ft-only') return { jumper: 'off', finish: 'off', ft: 'on' };
  const o = { jumper: 'on', finish: 'on', ft: 'on' };
  if (m && typeof m === 'object') for (const k of ['jumper', 'finish', 'ft']) if (m[k] === 'off' || m[k] === false) o[k] = 'off';
  return o;
}

// ------------------------------------------------------------------ quiet windows (CAM §8.1)
// True when information overlays may start: any dead phase, a hold, a dead ball, an inbound, or a
// walked-up ball in the handler's own backcourt with nobody within 3 m and > 8 s on the shot clock.
// K = { PSTATE, BSTATE, ROW, attackX }; sideOf(id) → 0|1|null.
export function computeQuiet(snap, K, sideOf) {
  if (!snap) return true;
  if (snap.ph !== 'play') return true;
  if ((+snap.hd || 0) > 0) return true;
  const b = snap.b || [];
  const bst = K.BSTATE[b[3]];
  if (bst === 'dead') return true;
  const rows = snap.p || [];
  const iInb = K.PSTATE.indexOf('inbound');
  const RX = K.ROW.x, RZ = K.ROW.z, RP = K.ROW.pstate;
  let owner = null;
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    if (r[RP] === iInb) return true;
    if (bst === 'held' && r[0] === b[4]) owner = r;
  }
  if (!owner || !(+snap.sc > 8)) return false;
  const side = sideOf(owner[0]);
  if (side !== 0 && side !== 1) return false;
  if (owner[RX] * Math.sign(K.attackX(side)) >= 0) return false;
  let near = Infinity;
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    if (r === owner || sideOf(r[0]) === side) continue;
    near = Math.min(near, Math.hypot(r[RX] - owner[RX], r[RZ] - owner[RZ]));
  }
  return near > 3;
}

// ------------------------------------------------------------------ Context Banner queue (CAM §8.2)
// Pure scheduler (time is injected). Items start only while quiet, show for showMs, and leave early
// with a short exit once quiet ends (never before minMs). Queue holds at most `max` items; a full
// queue drops its lowest-priority entry. Stale items (older than ttlMs) are discarded.
export const BANNER_PRIO = { foul: 5, run: 4, streak: 3, scorer: 2, misc: 1 };
export class BannerQueue {
  constructor({ max = 2, showMs = 3500, minMs = 1200, ttlMs = 6000 } = {}) {
    this.max = max; this.showMs = showMs; this.minMs = minMs; this.ttlMs = ttlMs;
    this.queue = []; this.cur = null; this.t0 = 0;
  }
  push(item, now) {
    const it = { ...item, prio: BANNER_PRIO[item.type] ?? BANNER_PRIO.misc, at: now };
    if (it.key) {
      if (this.cur && this.cur.key === it.key) return false;
      this.queue = this.queue.filter((q) => q.key !== it.key);
    }
    this.queue.push(it);
    while (this.queue.length > this.max) {
      let lo = 0;
      for (let i = 1; i < this.queue.length; i++) if (this.queue[i].prio < this.queue[lo].prio) lo = i;
      this.queue.splice(lo, 1);
    }
    return this.queue.includes(it);
  }
  // → { start: item } | { end: item } | null. At most one action per call. `canStart` lets the
  // caller require a settled quiet window before a new item starts (defaults to `quiet`).
  step(now, quiet, canStart = quiet) {
    if (this.cur) {
      const age = now - this.t0;
      if (age >= this.showMs || (!quiet && age >= this.minMs)) {
        const end = this.cur; this.cur = null;
        return { end };
      }
      return null;
    }
    this.queue = this.queue.filter((q) => now - q.at <= this.ttlMs);
    if (!quiet || !canStart || !this.queue.length) return null;
    let hi = 0;
    for (let i = 1; i < this.queue.length; i++) if (this.queue[i].prio > this.queue[hi].prio) hi = i;
    this.cur = this.queue.splice(hi, 1)[0];
    this.t0 = now;
    return { start: this.cur };
  }
  clear() { this.queue = []; const c = this.cur; this.cur = null; return c; }
}

// ------------------------------------------------------------------ timing grade display (R12)
// Server grade strings (v2 'Perfect'/'Very Early', v3 'Pure'/'Way Early') → our label + tone class.
export function gradeView(label, perfect) {
  let g = String(label || '').trim();
  if (perfect || /^perfect$/i.test(g)) g = 'Pure';
  g = g.replace(/^very\b/i, 'Way');
  const tone = g === 'Pure' ? 'pure' : /^slightly/i.test(g) ? 'slight' : /^way/i.test(g) ? 'way' : g ? 'off' : '';
  return { text: g, tone };
}
