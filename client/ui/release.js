// Clean Release HUD model (GP §8.8, CAM §7.5, CA-1, CA-7, CA-8, CA-9, R12). Pure functions only:
// hud.js draws what these return, and tests/v3/hud/ checks them in Node.
//
//  - meterModel: one timeline in ms for the Release Bar, whatever the data source is
//    (the Predictor's ReleaseTimer view, the v2 frame meter plus `shotstart`/`sw`, or the v2 meter alone);
//  - tickOffset: where the two ticks of the Heat Line sit (they meet at `ideal`, inside the Pocket iff
//    |ideal − t| ≤ w/2);
//  - reportFor: the Release Report for one `release` event (grade text, tone, the 400 ms pressure line);
//  - splashFor: whether a release fires the Splash Flash.
import * as C from '/shared/constants.js';

export const FRAME_MS = 1000 / 60;
const SHOT = (C.GP && C.GP.SHOT) || {};
const PRESSURE = (C.GP && C.GP.PRESSURE) || {};
const FT = (C.GP && C.GP.FT) || {};
export const GRADE_SLIGHT = Number.isFinite(SHOT.GRADE_SLIGHT) ? SHOT.GRADE_SLIGHT : 12;
export const GRADE_NEAR = Number.isFinite(SHOT.GRADE_NEAR) ? SHOT.GRADE_NEAR : 40;
export const DEFAULT_IDEAL = (C.SHOTS && C.SHOTS.set && C.SHOTS.set.ideal) || 560;
export const DEFAULT_W = Number.isFinite(SHOT.WIDTH) ? SHOT.WIDTH : 40;
export const FT_IDEAL = Number.isFinite(FT.IDEAL) ? FT.IDEAL : 600;
export const FT_W = Number.isFinite(FT.WIDTH) ? FT.WIDTH : 34;
export const TIER_CUTS = Array.isArray(PRESSURE.TIERS) ? PRESSURE.TIERS : [0.03, 0.10, 0.20, 0.40];
export const TIER_NAMES = Array.isArray(PRESSURE.TIER_NAMES) ? PRESSURE.TIER_NAMES : ['Clean', 'Brushed', 'Bothered', 'Crowded', 'Buried'];
// v2 frame meter in ms (until the server grades in ms): sweet spot 0.88 of 48 frames, ±0.05 (FT ±0.09)
const V2_FRAMES = C.METER_FRAMES ?? 48;
export const V2_IDEAL = (C.METER_SWEET ?? 0.88) * V2_FRAMES * FRAME_MS;
export const V2_W = 2 * (C.METER_PERFECT_W ?? 0.05) * V2_FRAMES * FRAME_MS;
export const V2_FT_W = 2 * (C.FT_PERFECT_W ?? 0.09) * V2_FRAMES * FRAME_MS;

export const GRADES = ['Way Early', 'Early', 'Slightly Early', 'Pure', 'Slightly Late', 'Late', 'Way Late'];
export const REPORT_MS = 1600;      // the report leaves at +1.6 s (CAM §7.5)
export const LINE2_MS = 400;        // pressure line 400 ms after the grade (GP §8.8)
export const SPLASH_MS = 600;       // Splash Flash length (CAM §7.5)
export const FEEDBACK_MODES = ['off', 'mine', 'simple', 'full'];

const fin = (v) => typeof v === 'number' && Number.isFinite(v);
const num = (v, d) => (fin(+v) && v !== null && v !== '' ? +v : d);
const pos = (v, d) => { const n = num(v, d); return n > 0 ? n : d; }; // a 0 ideal / window means "not known yet"

// 7-step grade from the signed offset d = release − ideal (ms) and the window w (ms). R12 bands:
// Pure |d| ≤ w/2; Slightly ≤ w/2 + 12; Early/Late ≤ w/2 + 40; else Way.
export function gradeFromDelta(d, w) {
  const a = Math.abs(d), h = Math.max(0, w) / 2;
  if (a <= h) return 'Pure';
  const late = d > 0;
  if (a <= h + GRADE_SLIGHT) return late ? 'Slightly Late' : 'Slightly Early';
  if (a <= h + GRADE_NEAR) return late ? 'Late' : 'Early';
  return late ? 'Way Late' : 'Way Early';
}

// Server grade strings (v3 'Pure'/'Way Early'; v2 'Perfect'/'Very Early') → our label + tone class.
export function gradeLabel(label, pure) {
  let g = String(label ?? '').trim();
  if (pure && !g) g = 'Pure';
  if (/^perfect$/i.test(g)) g = 'Pure';
  g = g.replace(/^very\b/i, 'Way');
  const tone = /^pure$/i.test(g) ? 'pure' : /^slightly/i.test(g) ? 'slight' : /^way/i.test(g) ? 'way' : g ? 'off' : '';
  return { text: g, tone };
}

// Pressure tier name from the event's `tier` (a name or an index) or, failing that, from `p` (0..1).
export function pressureTier(tier, p) {
  if (typeof tier === 'string' && TIER_NAMES.some((n) => n.toLowerCase() === tier.toLowerCase())) {
    const i = TIER_NAMES.findIndex((n) => n.toLowerCase() === tier.toLowerCase());
    return { idx: i, name: TIER_NAMES[i] };
  }
  // a numeric `tier` is ambiguous (Mindset tier vs Pressure tier), so only the name or `p` count
  if (!fin(p)) return null;
  let i = 0;
  while (i < TIER_CUTS.length && p >= TIER_CUTS[i]) i++;
  return { idx: i, name: TIER_NAMES[i] };
}

// Which meter preference covers a shot: 'jumper' | 'finish' | 'ft' (CA-7).
const FINISH_KINDS = new Set(C.FINISHES ? Object.keys(C.FINISHES) : []);
export function familyOf(kind, ft) {
  if (ft || kind === 'ft') return 'ft';
  const k = String(kind || '');
  if (FINISH_KINDS.has(k) || /finish|layup|dunk|gather|floater|euro|reverse|putback|tip/i.test(k)) return 'finish';
  return 'jumper';
}

// Release Bar timeline. Sources, best first:
//   r  = ctx.release (Predictor ReleaseTimer.view(): {active, tMs, ideal, w, grade, pure, ft, kind});
//   m  = ctx.meter (v2 ShotMeter view: {active, frames, ft}) — the press-local clock in frames;
//   shot = the last own `shotstart` {ideal, w, kind} seen (v3 server), sw = snapshot [id, ideal, w, P].
// `v3` says the server grades in ms (a shotstart / v3 release / sw has been seen this session).
// Returns {active, t, ideal, w, p, ft, kind, src} in ms, or null when nothing is being timed.
export function meterModel({ r, m, shot, sw, meId, v3 }) {
  const live = Array.isArray(sw) && sw[0] === meId && num(sw[2], 0) > 0 ? sw : null;
  const p = live && fin(+live[3]) ? +live[3] : shot && fin(shot.p) ? shot.p : null;
  if (r && r.active) {
    const ft = !!r.ft;
    return {
      active: true, t: num(r.tMs, 0), ideal: pos(live ? live[1] : r.ideal, ft ? FT_IDEAL : DEFAULT_IDEAL),
      w: Math.max(1, pos(live ? live[2] : r.w, ft ? FT_W : DEFAULT_W)), p: p ?? (fin(r.p) ? r.p : null), ft, kind: r.kind || (shot && shot.kind) || (ft ? 'ft' : 'set'), src: 'timer',
    };
  }
  if (m && m.active) {
    const ft = !!m.ft;
    const t = num(m.frames, 0) * FRAME_MS;
    if (v3 || live || shot) {
      const ideal = pos(live ? live[1] : shot && shot.ideal, ft ? FT_IDEAL : DEFAULT_IDEAL);
      const w = Math.max(1, pos(live ? live[2] : shot && shot.w, ft ? FT_W : DEFAULT_W));
      return { active: true, t, ideal, w, p, ft, kind: (shot && shot.kind) || (ft ? 'ft' : 'set'), src: 'frames+v3' };
    }
    return { active: true, t, ideal: V2_IDEAL, w: ft ? V2_FT_W : V2_W, p: null, ft, kind: ft ? 'ft' : 'set', src: 'frames' };
  }
  return null;
}

// Heat Line geometry. e = ideal − t. Returns the tick offset from the centre in px: `half` at the
// ends, `gap` at the Pocket edge (|e| = w/2), 0 at the ideal, negative once the ticks cross.
// Inside the window the ticks sit inside the Pocket exactly.
export function tickOffset(t, ideal, w, gap, half = 32) {
  const e = ideal - t, h = Math.max(1e-6, w / 2);
  if (Math.abs(e) <= h) return gap * (e / h);
  if (e > 0) return gap + (half - gap) * Math.min(1, Math.max(0, (e - h) / Math.max(1e-6, ideal - h)));
  return -(gap + (half - gap) * Math.min(1, Math.max(0, (-e - h) / Math.max(1e-6, ideal * 0.4))));
}

// Pocket half-width in px: proportional to w/ideal (a 40 ms window on a 560 ms jumper ≈ 6.4 px),
// clamped so a Buried shot still shows a sliver and a free throw never swallows the line.
export function pocketPx(w, ideal) {
  return Math.min(9, Math.max(2, (w / Math.max(1, ideal)) * 90));
}

// Release Report for one `release` event (R12 field names; v2 events still work through `label`).
// opts = {meId, mySide, sideOf(id), feedback: 'off'|'mine'|'simple'|'full'}.
// → null (nothing to show) or {id, mine, text, tone, pure, line2, line2At, until}.
export function reportFor(e, opts = {}) {
  if (!e || (e.k !== undefined && e.k !== 'release')) return null;
  const mode = FEEDBACK_MODES.includes(opts.feedback) ? opts.feedback : 'simple';
  if (mode === 'off' || e.id == null) return null;
  const mine = opts.meId != null && e.id === opts.meId;
  if (!mine) {
    if (mode !== 'full') return null;
    const ms = opts.mySide, sideOf = opts.sideOf || (() => null);
    if (ms !== 0 && ms !== 1) return null;
    if (sideOf(e.id) !== ms) return null;
  }
  let text, tone;
  if (e.grade) ({ text, tone } = gradeLabel(e.grade, false));
  else if (fin(e.d) && fin(e.w)) ({ text, tone } = gradeLabel(gradeFromDelta(e.d, e.w), false));
  else ({ text, tone } = gradeLabel(e.label, !!(e.perfect || e.pure)));
  if (!text) return null;
  const pure = tone === 'pure';
  let line2 = '';
  if (mode !== 'mine') {
    const t = pressureTier(e.tier, fin(e.p) ? e.p : undefined);
    const parts = [];
    if (t) parts.push(fin(e.p) ? `${t.name} · ${Math.round(e.p * 100)}%` : t.name);
    if (mode === 'full' && fin(e.d)) parts.push(`${e.d > 0 ? '+' : e.d < 0 ? '−' : '±'}${Math.abs(Math.round(e.d))} ms`);
    line2 = parts.join(' · ');
  }
  return { id: e.id, mine, text, tone, pure, line2, line2At: LINE2_MS, until: REPORT_MS };
}

// Splash Flash: only for the local user's Pure releases, never with feedback off (CA-8 look lives in
// style.css: an upward spark fan, white-gold with an amber edge).
export function splashFor(e, opts = {}) {
  if (!e || opts.meId == null || e.id !== opts.meId) return false;
  if (opts.feedback === 'off') return false;
  if (e.grade) return gradeLabel(e.grade).tone === 'pure';
  if (fin(e.d) && fin(e.w)) return Math.abs(e.d) <= e.w / 2;
  return !!(e.pure || e.perfect || /^(perfect|pure)$/i.test(String(e.label || '')));
}

// Local release from the ReleaseTimer view at the frame it stops (CA-1). It stands in for the server
// event only when the view says its grade includes the shared release jitter (`sync`, A-5 green);
// otherwise the HUD waits for the server's `release`.
export function localReleaseEvent(r, meId) {
  if (!r || r.active || !r.grade || !r.sync || meId == null) return null;
  const d = fin(r.d) ? r.d : fin(r.tMs) && fin(r.ideal) ? r.tMs - r.ideal : undefined;
  return { k: 'release', id: meId, grade: r.grade, d, w: r.w, p: fin(r.p) ? r.p : undefined, tier: r.ptier, pure: !!r.pure, ft: !!r.ft, kind: r.kind, local: true };
}

// The Pressure tier class for the live Pocket (bar edge colour): 0 Clean … 4 Buried.
export function pocketTier(p) {
  const t = pressureTier(undefined, p);
  return t ? t.idx : 0;
}
