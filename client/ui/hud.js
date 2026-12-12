// Hardwood Heat HUD. Owns everything inside <div id="ui">.
// createHud({ TEAMS, sfx, bindings }) → API in docs/V3_DESIGN.md §5.8 (CONTRACT §7).
//
// v3 declutter (CAM §8): during live play the screen shows only the Game Strip, the local user's
// name text and (while shooting) the Heat Line meter. No floating tags on the other nine players,
// no running feed (plays go to the Tab play-by-play) and no gameplay toasts. Information overlays
// (Context Banner, captions) start only inside quiet windows (dead balls, holds, inbounds, an
// unpressured walk-up in the backcourt).
import * as C from '/shared/constants.js';
import {
  el, esc, clamp, setText, toggle, teamInfo, teamVars, fmtClock, periodName, periodLong, CONTROLS, vivid,
  computeQuiet, BannerQueue, normalizeMeterPref,
} from './util.js';
import {
  meterModel, tickOffset, pocketPx, pocketTier, familyOf, reportFor, splashFor, localReleaseEvent,
  REPORT_MS, SPLASH_MS, FEEDBACK_MODES,
} from './release.js';
import { createLobby, saveLobbyPrefs, FEEDBACK_OPTS } from './lobby.js';
import { Commentary } from './commentary.js';
import { ST, statsFor, statLine, boxScoreHTML, summaryHTML, introHTML, presentationPanelHTML } from './panels.js';

const QUARTERS = C.QUARTERS ?? 4;
const BONUS_FOULS = C.BONUS_FOULS ?? 5;
const TIMEOUTS = C.TIMEOUTS ?? 7;
const BSTATE = C.BSTATE || ['held', 'shot', 'pass', 'loose', 'dead'];
const HELD = Math.max(0, BSTATE.indexOf('held'));
const QK = { PSTATE: C.PSTATE || [], BSTATE, ROW: C.ROW || { x: 1, z: 2, pstate: 7 }, attackX: C.attackX || ((s) => (s === 0 ? 12.425 : -12.425)) };
const HOLD_WHY = ['replay', 'timeout', 'pregame', 'half'];
const GASFLAG = (C.FLAG && C.FLAG.gas) || (1 << 9);
const PBP_MAX = 12;
const PRES_KEY = 'hh-pres-v3';

const EASE_OUT = 'cubic-bezier(.16,1,.3,1)';
const EASE_IN = 'cubic-bezier(.4,0,1,1)';
const now = () => performance.now();

// Screen Clutter presets (CAM §8.3) — the HUD-side elements. Picking a preset in the P panel writes
// its Release Report mode and Gas/Burst gauge into the individual toggles, which can then be changed.
const CLUTTER = {
  full: { banner: true, nameText: 'name', meter: true, feedback: 'simple', gasUI: true },
  competitive: { banner: false, nameText: 'numpos', meter: true, feedback: 'simple', gasUI: true },
  cinematic: { banner: false, nameText: 'none', meter: true, feedback: 'off', gasUI: false },
};
const METER_ON = { jumper: 'on', finish: 'on', ft: 'on' };
const PRES_DEFAULTS = {
  v: 3, cam: {}, pres: { reel: 1, scenes: 'full', captions: false },
  hud: { clutter: 'full', nameText: null, banner: null, feedback: 'simple', meter: { ...METER_ON }, gasUI: null }, audio: {},
};

function loadPres() {
  let p = null;
  try { p = JSON.parse(localStorage.getItem(PRES_KEY) || 'null'); } catch { p = null; }
  const o = JSON.parse(JSON.stringify(PRES_DEFAULTS));
  if (p && p.v === 3) for (const k of ['cam', 'pres', 'hud', 'audio']) if (p[k] && typeof p[k] === 'object') Object.assign(o[k], p[k]);
  if (!CLUTTER[o.hud.clutter]) o.hud.clutter = 'full';
  o.hud.meter = normalizeMeterPref(o.hud.meter);
  if (!FEEDBACK_MODES.includes(o.hud.feedback)) o.hud.feedback = 'simple';
  return o;
}

const VIOLATION_TEXT = {
  goaltend: 'Goaltending', interference: 'Basket interference', eight: '8-second violation', backcourt: 'Backcourt violation',
  three: '3 seconds in the key', def3: 'Defensive 3 seconds',
};
const FOUL_TEXT = {
  shooting: 'Shooting foul', reach: 'Reach-in foul', blocking: 'Blocking foul', charge: 'Offensive foul', loose: 'Loose-ball foul',
  overback: 'Over-the-back foul', screen: 'Moving screen', intentional: 'Intentional foul', tech: 'Technical foul',
};

export default function createHud(opts = {}) {
  const TEAMS = opts.TEAMS || C.TEAMS || [];
  const sfx = opts.sfx || null;
  const host = document.getElementById('ui') || document.body;

  const play = (fn, ...a) => {
    try { if (sfx && typeof sfx[fn] === 'function') sfx[fn](...a); } catch { /* audio must never break the HUD */ }
  };

  // ------------------------------------------------------------------ state
  const S = {
    room: '', meId: null, roster: null, teamsIdx: [0, 1], players: new Map(), byPid: new Map(), bench: [], stats: {},
    snap: null, lastScore: null, started: false, replay: false, layer: 'RIG', boxOpen: false, boxDirty: true,
    helpOpen: false, finalShown: false, ft: null, introOn: false,
    crowdT: 0, crowdLevel: -1, run: { side: -1, pts: 0, said: 0 }, streak: { id: null, side: -1, n: 0 },
    leader: -1, ping: null, cam: '', gfx: '', lite: false, frame: 0,
    quiet: true, pbp: [], teamFouls: [0, 0], foulQ: 1, lastTimeout: null, prevClock: null, prevQ: 0,
    poss: null, possX: null, tos: [undefined, undefined], flash: null, ask: null, call: null, projected: 0,
  };
  let pres = loadPres();
  const presFns = [];
  const teamCache = new Map();
  const T = (side) => {
    const idx = S.teamsIdx[side] ?? side;
    if (!teamCache.has(idx)) teamCache.set(idx, teamInfo(TEAMS, idx));
    return teamCache.get(idx);
  };
  const P = (id) => S.players.get(id);
  const byPid = (pid) => S.byPid.get(pid);
  const nameOf = (id) => P(id)?.name ?? 'Player';
  const sideOf = (id) => { const p = P(id); return p ? p.side : null; };
  const mySide = () => (S.meId != null ? sideOf(S.meId) : null);
  const clutter = () => CLUTTER[pres.hud.clutter] || CLUTTER.full;
  const bannersOn = () => (pres.hud.banner ?? clutter().banner) !== false;
  const nameMode = () => pres.hud.nameText || clutter().nameText;

  // ------------------------------------------------------------------ DOM
  const root = el('div', 'hh');
  host.appendChild(root);

  const lobby = createLobby(root, { TEAMS, sfx, teamOvr: (idx) => teamOvr(idx) });

  const game = el('div', 'hh-game hidden');
  root.appendChild(game);

  // world-anchored nodes (≤ 8 on Lite): local name text, ask cue, Heat Line meter, gas bar
  const meTag = el('div', 'tg me-tag off', '<span class="tg-txt"></span>'); game.appendChild(meTag);
  const meTxt = meTag.firstChild;
  const askCue = el('div', 'hh-ask', '<i></i><span></span>'); game.appendChild(askCue);
  const askTxt = askCue.lastChild;

  // Release Bar, "Heat Line" style (CA-9): a 64 px hairline 0.55 m above the head. Two ticks slide in
  // from the ends and meet at the ideal release. The Pocket is the centre gap between two brackets; its
  // width follows the timing window and narrows live as a defender closes (`sw`). Nothing ever fills.
  const meter = el('div', 'hh-heat', '<div class="hl-line"><b class="hl-gap"><u></u><u></u></b><i class="hl-l"></i><i class="hl-r"></i></div>');
  game.appendChild(meter);
  const mL = meter.querySelector('.hl-l'), mR = meter.querySelector('.hl-r'), mGap = meter.querySelector('.hl-gap');

  // Release Report (CAM §7.5, moved to +0.80 m by CA-9): grade at release, pressure line 400 ms later.
  // Slot 0 = the local user's shots, slot 1 = a teammate's (Full mode only).
  const reports = [0, 1].map((i) => {
    const n = el('div', `hh-report${i ? ' mate' : ''}`, '<div class="hl-grade"></div><div class="rp-l2"></div>');
    game.appendChild(n);
    return { node: n, grade: n.firstChild, l2: n.lastChild, cur: null };
  });

  // Splash Flash (CA-8): a short upward spark fan over the shooter on a Pure release. Not rings.
  const SPARKS = [-54, -36, -18, 0, 18, 36, 54];
  const splash = el('div', 'hh-splash', `<b></b>${SPARKS.map((a, i) => `<i style="--a:${a}deg;--d:${(Math.abs(i - 3) * 22)}ms;--l:${(i === 3 ? 30 : 24 - Math.abs(i - 3) * 2)}px"></i>`).join('')}`);
  game.appendChild(splash);

  // Gas Gauge with Burst pips (GP §17.6): under the feet while CourtMarks is not drawing its Gas arc.
  // The darker cap on the right is the part of the bar the long-term tank no longer refills.
  const gasG = el('div', 'hh-gas', '<div class="gg-bar"><i class="gg-fill"></i><i class="gg-cap"></i></div><span class="gg-pips"><i></i><i></i><i></i></span>');
  game.appendChild(gasG);
  const ggFill = gasG.querySelector('.gg-fill'), ggCap = gasG.querySelector('.gg-cap');
  const ggPips = [...gasG.querySelectorAll('.gg-pips i')];

  // Game Strip: one parallelogram ticket — away | clock | shot clock | home
  const strip = el('div', 'hh-strip');
  const teamBlock = (side) => `<div class="gs-tm gs-s${side}"><b class="gs-tag"><span></span><u class="gs-tos">${'<i></i>'.repeat(TIMEOUTS)}</u></b><span class="gs-sc"><i>0</i></span><em class="gs-bonus">BONUS</em></div>`;
  strip.innerHTML = `<div class="gs">${teamBlock(1)}<div class="gs-mid"><span class="gs-q">Q1</span><span class="gs-clock">0:00</span></div>
    <div class="gs-shot"><span>24</span></div>${teamBlock(0)}<i class="gs-poss"></i></div><div class="gs-state"></div>`;
  game.appendChild(strip);
  const G = {
    t: [0, 1].map((s) => {
      const b = strip.querySelector(`.gs-s${s}`);
      return { root: b, tag: b.querySelector('.gs-tag'), short: b.querySelector('.gs-tag span'), sc: b.querySelector('.gs-sc'), cur: b.querySelector('.gs-sc i'), val: 0, tos: [...b.querySelectorAll('.gs-tos i')], tosBox: b.querySelector('.gs-tos'), bonus: b.querySelector('.gs-bonus') };
    }),
    q: strip.querySelector('.gs-q'), clock: strip.querySelector('.gs-clock'), shot: strip.querySelector('.gs-shot'), shotT: strip.querySelector('.gs-shot span'),
    poss: strip.querySelector('.gs-poss'), state: strip.querySelector('.gs-state'), gs: strip.querySelector('.gs'),
  };

  const ftBox = el('div', 'hh-ft'); game.appendChild(ftBox);
  const banner = el('div', 'hh-banner'); game.appendChild(banner);
  const playCard = el('div', 'hh-play'); game.appendChild(playCard);
  const caption = el('div', 'hh-caption'); game.appendChild(caption);

  // system-only toasts (DISCONNECTED, SPECTATING) and a small settings chip (camera, commentary)
  const toastBox = el('div', 'hh-toast', '<div class="tb"></div><div class="ts"></div>'); root.appendChild(toastBox);
  const chip = el('div', 'hh-chip'); root.appendChild(chip);
  const replayBug = el('div', 'hh-replay', '<div class="rp-in"><i class="rp-dot"></i><b>REWIND</b><span class="rp-k"></span></div><small><kbd>Esc</kbd> / any button to skip</small>'); root.appendChild(replayBug);
  const info = el('div', 'hh-info hidden'); root.appendChild(info);
  info.innerHTML = '<span class="i-room"></span><span class="i-ping"><i></i><b>– ms</b></span><span class="i-cam"></span><span class="i-gfx"></span><span class="i-keys"><kbd>H</kbd> help <kbd>M</kbd> <em class="i-ann">commentary off</em></span>';
  const I = { room: info.querySelector('.i-room'), ping: info.querySelector('.i-ping'), pingT: info.querySelector('.i-ping b'), cam: info.querySelector('.i-cam'), gfx: info.querySelector('.i-gfx'), ann: info.querySelector('.i-ann') };

  const help = el('div', 'hh-help');
  help.innerHTML = `<h3>Controls</h3><dl>${CONTROLS.map(([k, v]) => `<dt><kbd>${esc(k)}</kbd></dt><dd>${esc(v)}</dd>`).join('')}</dl>
    <p>Release Bar: two ticks slide toward the centre of the line over your head. Let go when they meet inside the Pocket, the gap between the two brackets. A hand in your face shrinks the Pocket and turns its brackets amber, then red. Free throws get a wider Pocket.</p>
    <p>Release Report: your timing grade appears over your head as you let go (Way Early … Pure … Way Late), with the pressure on the shot a moment later. A Pure release throws a gold spark fan before the ball lands.</p>
    <p>Gas and Burst: the bar under your feet is your gas (the dark end is what fatigue has taken from the tank); the three diamonds are Burst charges for explosive moves, refilled every possession. <kbd>P</kbd> sets the meter, the report and the screen clutter.</p>`;
  root.appendChild(help);

  const presPanel = el('div', 'hh-pres'); root.appendChild(presPanel);
  const box = el('div', 'hh-box'); root.appendChild(box);
  const intro = el('div', 'hh-intro'); root.appendChild(intro);
  const fin = el('div', 'hh-final'); root.appendChild(fin);
  const wipeEl = el('div', 'hh-wipe', '<i class="w1"></i><i class="w2"></i><b>HH</b>'); root.appendChild(wipeEl);
  const dipEl = el('div', 'hh-dip'); root.appendChild(dipEl);

  // ------------------------------------------------------------------ helpers
  function animate(node, frames, ms = 220, easing = EASE_OUT, extra = {}) {
    try { return node.animate(frames, { duration: ms, easing, fill: 'both', ...extra }); } catch { return null; }
  }

  function teamOvr(idx) {
    if (!S.roster) return teamInfo(TEAMS, idx).ovr;
    const side = S.teamsIdx.indexOf(idx);
    if (side < 0) return teamInfo(TEAMS, idx).ovr;
    const v = [...S.players.values()].filter((p) => p.side === side).map((p) => p.ratings?.ovr).filter(Number.isFinite);
    return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null;
  }

  // ------------------------------------------------------------------ system toast + chip
  let toastAnim = null, toastTimer = 0;
  function toast(big, sub = '', color = '#ffc23d') {
    const tb = toastBox.firstChild, ts = toastBox.lastChild;
    tb.textContent = big ?? '';
    ts.textContent = sub ?? '';
    toastBox.style.setProperty('--tc', vivid(color || '#ffc23d', 0.2));
    toastBox.classList.toggle('nosub', !sub);
    toastAnim?.cancel();
    clearTimeout(toastTimer);
    toastAnim = animate(toastBox, [{ opacity: 0, transform: 'translate(-50%,-46%)' }, { opacity: 1, transform: 'translate(-50%,-50%)' }], 220);
    toastTimer = setTimeout(() => {
      toastAnim = animate(toastBox, [{ opacity: 1, transform: 'translate(-50%,-50%)' }, { opacity: 0, transform: 'translate(-50%,-54%)' }], 200, EASE_IN);
    }, 2200);
  }
  let chipTimer = 0;
  function showChip(text) {
    setText(chip, text);
    toggle(chip, 'on', true);
    clearTimeout(chipTimer);
    chipTimer = setTimeout(() => toggle(chip, 'on', false), 1600);
  }

  // ------------------------------------------------------------------ play-by-play (Tab)
  function pbp(text, side = null, tag = '') {
    const s = S.snap;
    S.pbp.push({ q: s?.q || 1, c: s?.c ?? 0, side: side === 0 || side === 1 ? side : null, text: String(text), tag: tag || '' });
    if (S.pbp.length > PBP_MAX) S.pbp.splice(0, S.pbp.length - PBP_MAX);
    S.boxDirty = true;
  }

  // ------------------------------------------------------------------ Context Banner (quiet windows only)
  // B1: a banner is never on screen while play is live. It leaves (200 ms fade) the moment the quiet
  // window ends, so a new one only starts once the window has held for QUIET_SETTLE_MS — that keeps
  // the inbound-pass instant from flashing a banner on and straight off.
  const QUIET_SETTLE_MS = 350;
  const bq = new BannerQueue({ minMs: 0 });
  let bannerOn = false, quietSince = 0;
  function queueBanner(type, side, kicker, main, key) {
    if (!bannersOn()) return;
    bq.push({ type, side, kicker, main, key }, now());
  }
  function stepBanner() {
    const t = now();
    const q = S.quiet && !S.replay && !S.introOn;
    if (!q) quietSince = 0; else if (!quietSince) quietSince = t;
    const a = bq.step(t, q, q && t - quietSince >= QUIET_SETTLE_MS);
    if (!a) return;
    if (a.start) {
      const it = a.start;
      const tm = it.side === 0 || it.side === 1 ? T(it.side) : null;
      banner.style.cssText = tm ? teamVars(tm) : '';
      banner.innerHTML = `<div class="bn-k">${esc(it.kicker)}</div><div class="bn-m">${esc(it.main)}</div>`;
      bannerOn = true;
      toggle(banner, 'on', true);
      if (!S.lite) animate(banner, [{ clipPath: 'inset(0 100% 0 0)' }, { clipPath: 'inset(0 0 0 0)' }], 240, EASE_OUT, { fill: 'none' });
    } else if (a.end) hideBanner();
  }
  function hideBanner() {
    if (!bannerOn) return;
    bannerOn = false;
    toggle(banner, 'on', false); // CSS: 200 ms fade
  }

  // ------------------------------------------------------------------ captions (off by default; quiet only)
  let capTimer = 0;
  const commentary = new Commentary(sfx, (text) => {
    if (!pres.pres.captions || !S.quiet) return;
    caption.textContent = text;
    clearTimeout(capTimer);
    toggle(caption, 'on', true);
    capTimer = setTimeout(() => toggle(caption, 'on', false), 3200);
  });

  // ------------------------------------------------------------------ world-anchored nodes
  function bodyOf(ctx, id) {
    if (id == null) return null;
    if (ctx && ctx.bodies && typeof ctx.bodies.get === 'function') return ctx.bodies.get(id) || null;
    const rows = S.snap && S.snap.p;
    if (Array.isArray(rows)) for (const r of rows) if (r[0] === id) return { x: r[QK.ROW.x], z: r[QK.ROW.z], y: r[QK.ROW.y ?? 3] || 0, height: P(id)?.height ?? 2 };
    return null;
  }
  const W = () => innerWidth, H = () => innerHeight;
  function onScreen(pr) { return !!pr && pr.vis && pr.x > -60 && pr.x < W() + 60 && pr.y > -40 && pr.y < H() + 40; }
  function place(node, x, y) {
    const k = `${x.toFixed(1)}|${y.toFixed(1)}`;
    if (node._pk !== k) { node._pk = k; node.style.transform = `translate3d(${x.toFixed(1)}px,${y.toFixed(1)}px,0)`; }
  }

  function updateMeTag(snap, ctx) {
    const mode = nameMode();
    const me = P(S.meId);
    const live = snap.ph === 'play' || snap.ph === 'ft';
    const body = me && live && !S.replay && mode !== 'none' ? bodyOf(ctx, S.meId) : null;
    const pr = body && ctx.project ? ctx.project(body.x, 0, body.z) : null;
    const vis = onScreen(pr);
    toggle(meTag, 'off', !vis);
    if (!vis) return 0;
    const t = mode === 'numpos' ? `#${me.number ?? ''} ${me.role ?? ''}`.trim() : String(me.name ?? '').toUpperCase();
    setText(meTxt, t);
    place(meTag, pr.x, pr.y + 18);
    return 1;
  }

  function updateAsk(ctx) {
    const a = S.ask;
    if (!a || now() > a.until || S.replay) { toggle(askCue, 'on', false); if (a && now() > a.until) S.ask = null; return 0; }
    const b = bodyOf(ctx, a.id);
    const pr = b && ctx.project ? ctx.project(b.x, (b.y || 0) + (b.height ?? 2) + 0.35, b.z) : null;
    if (!onScreen(pr)) { toggle(askCue, 'on', false); return 0; }
    place(askCue, pr.x, pr.y);
    toggle(askCue, 'on', true);
    return 1;
  }

  // ------------------------------------------------------------------ Clean Release HUD (Wave 2)
  const feedbackMode = () => pres.hud.feedback || 'simple';
  const gasUIOn = () => (pres.hud.gasUI ?? clutter().gasUI) !== false;
  const shotHidden = () => S.replay || S.layer === 'SCENE' || S.layer === 'MOMENT' || S.layer === 'REPLAY';
  function meterVisibleFor(kind, ft) {
    const m = pres.hud.meter || METER_ON;
    return m[familyOf(kind, ft)] !== 'off';
  }
  // Head-anchored point for the shooting HUD, `up` metres above the head. In play the body is in an
  // athletic crouch (dribble, gather, set), so the head sits at about 94% of standing height. A shooter
  // whose head is at a screen edge (the end view puts the handler low in the frame) keeps his bar and
  // report inside the frame.
  const HEAD_K = 0.94;
  function headOf(ctx, id, up) {
    const b = bodyOf(ctx, id);
    if (!b || !ctx.project) return null;
    const pr = ctx.project(b.x, (b.y || 0) + (b.height ?? 2) * HEAD_K + up, b.z);
    if (!onScreen(pr)) return null;
    pr.x = clamp(pr.x, 40, W() - 40);
    pr.y = clamp(pr.y, 40, H() - 18);
    return pr;
  }

  // The Release Bar. Returns the number of projected nodes it used (0/1).
  function updateMeter(ctx, snap) {
    const t = now();
    const r = ctx && ctx.release;
    const md = meterModel({ r, m: ctx && ctx.meter, shot: S.shot, sw: snap && snap.sw, meId: S.meId, v3: S.v3 });
    if (md) {
      S.meterLast = md;
      S.meterEnd = 0;
    } else if (S.meterLast && !S.meterEnd) {
      // the timed action just ended on this frame (release, auto release, bail-out): freeze the ticks
      S.meterEnd = t;
      play('releaseTick', S.meterLast.t / Math.max(1, S.meterLast.ideal));
      const le = localReleaseEvent(r, S.meId);
      if (le) releaseNow(le);
    }
    if (!md && S.meterLast && S.meterEnd && t - S.meterEnd > 420) { S.meterLast = null; S.meterEnd = 0; S.shot = null; }
    const d = md || S.meterLast;
    const pr = d && !shotHidden() && clutter().meter && meterVisibleFor(d.kind, d.ft) ? headOf(ctx, S.meId, 0.55) : null;
    if (!pr) { toggle(meter, 'on', false); return 0; }
    place(meter, pr.x, pr.y);
    toggle(meter, 'on', true);
    const gap = pocketPx(d.w, d.ideal);
    const gk = gap.toFixed(1);
    if (mGap._k !== gk) { mGap._k = gk; mGap.style.width = `${(gap * 2).toFixed(1)}px`; }
    if (md) {
      const off = tickOffset(d.t, d.ideal, d.w, gap);
      const ok = off.toFixed(1);
      if (mL._k !== ok) { mL._k = ok; mL.style.transform = `translateX(${(-off).toFixed(1)}px)`; mR.style.transform = `translateX(${ok}px)`; }
      toggle(meter, 'inpocket', Math.abs(d.ideal - d.t) <= d.w / 2);
    }
    toggle(meter, 'done', !md);
    toggle(meter, 'ft', !!d.ft);
    const pt = Number.isFinite(d.p) ? pocketTier(d.p) : 0;
    if (meter._pt !== pt) { meter.classList.remove(`pt${meter._pt | 0}`); meter.classList.add(`pt${pt}`); meter._pt = pt; }
    return 1;
  }

  // Release Report: start one (slot 0 mine, 1 a teammate's). The server grade always wins (R12).
  function startReport(rep) {
    const slot = reports[rep.mine ? 0 : 1];
    const t = now();
    const same = slot.cur && slot.cur.id === rep.id && t - slot.cur.t0 < 450;
    slot.cur = { ...rep, t0: same ? slot.cur.t0 : t };
    setText(slot.grade, rep.text);
    slot.grade.className = `hl-grade ${rep.tone}`;
    setText(slot.l2, rep.line2 || '');
    toggle(slot.node, 'l2', false);
    toggle(slot.node, 'out', false);
    if (!same) {
      toggle(slot.node, 'on', false);
      slot.node.getBoundingClientRect(); // restart the enter transition
    }
  }
  function updateReports(ctx) {
    let n = 0;
    const t = now();
    for (const slot of reports) {
      const c = slot.cur;
      if (!c) continue;
      const age = t - c.t0;
      if (age > REPORT_MS + 200 || shotHidden()) { slot.cur = null; toggle(slot.node, 'on', false); toggle(slot.node, 'out', false); toggle(slot.node, 'l2', false); continue; }
      const pr = headOf(ctx, c.id, 0.8);
      if (!pr) { toggle(slot.node, 'on', false); continue; }
      place(slot.node, pr.x, pr.y);
      toggle(slot.node, 'on', true);
      toggle(slot.node, 'l2', !!c.line2 && age >= c.line2At);
      toggle(slot.node, 'out', age >= REPORT_MS);
      n++;
    }
    return n;
  }

  // Splash Flash follows the shooter's head for its 0.6 s.
  function fireSplash(id) {
    S.splash = { id, t0: now() };
    toggle(splash, 'go', false);
    splash.getBoundingClientRect(); // restart the CSS spark animation
    toggle(splash, 'go', true);
    play('splash');
  }
  function updateSplash(ctx) {
    const sp = S.splash;
    if (!sp) return 0;
    if (now() - sp.t0 > SPLASH_MS || shotHidden()) { S.splash = null; toggle(splash, 'go', false); toggle(splash, 'on', false); return 0; }
    const pr = headOf(ctx, sp.id, 0.3);
    if (!pr) { toggle(splash, 'on', false); return 0; }
    place(splash, pr.x, pr.y);
    toggle(splash, 'on', true);
    return 1;
  }

  // Gas Gauge + Burst pips. Values: the Predictor's own body (ctx.me) first, else the snapshot row.
  function myRow(snap) {
    const rows = snap && snap.p;
    if (Array.isArray(rows)) for (const r of rows) if (r[0] === S.meId) return r;
    return null;
  }
  // A seat-only `burst{id, n}` event shows the spend at once; the body's own value (Predictor or row)
  // takes over again once it has caught up (or after 400 ms), so the pips never flicker back.
  function onBurstEvent(n) {
    const b = clamp(Math.round(+n), 0, 3);
    if (!Number.isFinite(b)) return;
    S.burstEvt = { n: b, t: now() };
    onBurst(b);
  }
  function onBurst(n) {
    const b = clamp(Math.round(+n), 0, 3);
    if (!Number.isFinite(b) || b === S.burst) return;
    const spent = S.burst != null && b < S.burst;
    if (S.burst != null) S.burstT = now();
    S.burst = b;
    ggPips.forEach((p, i) => toggle(p, 'spent', i >= b));
    toggle(gasG, 'empty', b === 0);
    if (spent) play(b === 0 ? 'burstEmpty' : 'burst');
  }
  function updateGas(ctx, snap) {
    const me = ctx && ctx.me;
    const row = me ? null : myRow(snap);
    const R = QK.ROW;
    const gas = clamp(Number.isFinite(me?.gas) ? me.gas : row && Number.isFinite(row[R.gas]) ? row[R.gas] : Number.isFinite(ctx?.stamina) ? ctx.stamina : 1, 0, 1);
    const energy = Number.isFinite(me?.energy) ? me.energy : row && Number.isFinite(row[R.energy]) ? row[R.energy] : 100;
    const tank = clamp(energy / 100, 0, 1);
    const flags = Number.isFinite(me?.flags) ? me.flags : row ? row[R.flags] | 0 : 0;
    const burst = Number.isFinite(me?.burst) ? me.burst : row && Number.isFinite(row[R.burst]) ? row[R.burst] : null;
    const ev = S.burstEvt;
    if (ev && (now() - ev.t > 400 || (burst != null && burst <= ev.n))) S.burstEvt = null;
    if (S.burstEvt) onBurst(S.burstEvt.n);
    else if (burst != null && S.meId != null) onBurst(burst);
    const sprinting = !!(flags & GASFLAG);
    const live = snap.ph === 'play' || snap.ph === 'ft';
    const recent = S.burstT && now() - S.burstT < 1500;
    const want = S.meId != null && live && !shotHidden() && !ctx.gasArc && gasUIOn() && (gas < 0.6 || sprinting || recent);
    const body = want ? bodyOf(ctx, S.meId) : null;
    const pr = body && ctx.project ? ctx.project(body.x, 0, body.z) : null;
    if (!onScreen(pr)) { toggle(gasG, 'on', false); return 0; }
    place(gasG, pr.x, pr.y + 40); // below the name text (pr.y + 18 … + 33)
    toggle(gasG, 'on', true);
    const k = gas.toFixed(2);
    if (ggFill._k !== k) { ggFill._k = k; ggFill.style.transform = `scaleX(${k})`; }
    const tk = tank.toFixed(2);
    if (ggCap._k !== tk) { ggCap._k = tk; ggCap.style.transform = `scaleX(${(1 - tank).toFixed(2)})`; }
    toggle(gasG, 'low', gas < 0.3);
    toggle(gasG, 'sprint', sprinting);
    return 1;
  }

  // ------------------------------------------------------------------ Game Strip
  function paintStripTeams() {
    for (const s of [0, 1]) {
      const t = T(s);
      G.t[s].root.style.cssText = teamVars(t);
      setText(G.t[s].short, t.short);
    }
    S.possX = null;
  }

  function setScore(side, v) {
    const g = G.t[side];
    if (g.val === v) return;
    const up = v > g.val;
    g.val = v;
    if (S.lite || !g.cur.animate) { setText(g.cur, v); return; }
    const old = g.cur;
    const nu = document.createElement('i');
    nu.textContent = v;
    g.sc.appendChild(nu);
    g.cur = nu;
    animate(nu, [{ transform: `translateY(${up ? 100 : -100}%)`, opacity: 0 }, { transform: 'none', opacity: 1 }], 260, EASE_OUT, { fill: 'none' });
    const a = animate(old, [{ transform: 'none', opacity: 1 }, { transform: `translateY(${up ? -100 : 100}%)`, opacity: 0 }], 260, EASE_OUT);
    if (a) a.onfinish = () => old.remove(); else old.remove();
  }

  function holdOf(snap, ctx) {
    if (ctx && ctx.hold && ctx.hold.why) return { why: ctx.hold.why, left: +ctx.hold.left || 0 };
    const hd = +snap.hd || 0;
    if (hd > 0) return { why: HOLD_WHY[snap.hw | 0] || 'replay', left: hd };
    if (snap.ph === 'timeout') return { why: 'timeout', left: +snap.pt || 0 };
    return null;
  }

  function stateText(snap, hold) {
    const pt = Math.max(0, Math.ceil(snap.pt || 0));
    const q = snap.q || 1;
    if (hold && hold.why === 'timeout') {
      const side = S.lastTimeout && S.lastTimeout.side;
      return `Timeout${side === 0 || side === 1 ? ` · ${T(side).short}` : ''} · ${Math.max(0, Math.ceil(hold.left))}`;
    }
    if (hold && hold.why === 'half') return `Halftime · ${Math.max(0, Math.ceil(hold.left))}`;
    if (snap.ph === 'pregame') return pt > 0 ? `Tip-off in ${pt}` : 'Tip-off';
    if (snap.ph === 'break') return q === 2 ? `Halftime · ${pt}` : `${periodName(q + 1, QUARTERS)} in ${pt}`;
    if (snap.ph === 'final') return 'Final';
    return '';
  }

  function updateStrip(snap, ctx) {
    const s = snap.s || [0, 0];
    if (!S.lastScore) S.lastScore = s.slice();
    let changed = false;
    for (const side of [0, 1]) {
      setScore(side, s[side] ?? 0);
      if (S.lastScore[side] !== s[side]) { S.lastScore[side] = s[side]; changed = true; }
      const oppFouls = Math.max((snap.tf && snap.tf[1 - side]) || 0, S.teamFouls[1 - side] || 0);
      toggle(G.t[side].bonus, 'on', oppFouls >= BONUS_FOULS && snap.ph !== 'final');
      // timeouts left: snapshot `to`, else the last `timeout` event for that side, else hidden
      const to = Array.isArray(snap.to) && Number.isFinite(+snap.to[side]) ? +snap.to[side]
        : S.lastTimeout && S.lastTimeout.side === side && Number.isFinite(+S.lastTimeout.left) ? +S.lastTimeout.left : null;
      if (to !== S.tos[side]) {
        S.tos[side] = to;
        const has = Number.isFinite(to);
        toggle(G.t[side].tosBox, 'off', !has);
        if (has) G.t[side].tos.forEach((n, i) => toggle(n, 'on', i < to));
      }
    }
    if (changed || S.leader === -1) checkLead(s);

    // possession underline slides between the two tags (220 ms)
    const po = snap.ph === 'final' || (snap.po !== 0 && snap.po !== 1) ? null : snap.po;
    if (po !== S.poss || S.possX == null) {
      S.poss = po;
      if (po == null) toggle(G.poss, 'on', false);
      else {
        const tag = G.t[po].tag;
        const x = tag.offsetLeft + tag.parentNode.offsetLeft;
        S.possX = x;
        G.poss.style.width = `${tag.offsetWidth}px`;
        G.poss.style.transform = `translateX(${x}px)`;
        G.poss.style.background = vivid(T(po).secondary, 0.25);
        toggle(G.poss, 'on', true);
      }
    }

    const q = snap.q || 1;
    setText(G.q, snap.ph === 'final' ? 'FINAL' : snap.ph === 'break' ? `END ${periodName(q, QUARTERS)}` : periodName(q, QUARTERS));
    setText(G.clock, fmtClock(snap.c));
    toggle(G.clock, 'tenths', snap.c < 60);
    const sc = +snap.sc;
    const scOff = !Number.isFinite(sc) || (snap.ph !== 'play' && snap.ph !== 'ft') || (sc >= snap.c && snap.c > 0 && snap.c < 24);
    toggle(G.shot, 'off', scOff);
    if (!scOff) {
      setText(G.shotT, sc < 5 ? Math.max(0, sc).toFixed(1) : Math.ceil(sc));
      toggle(G.shot, 'low', sc <= 5);
    }
    const txt = stateText(snap, holdOf(snap, ctx));
    setText(G.state, txt);
    toggle(G.state, 'on', !!txt && !S.introOn);
  }

  // ------------------------------------------------------------------ free throws
  function renderFT() {
    const f = S.ft;
    if (!f) { toggle(ftBox, 'on', false); return; }
    const p = P(f.id);
    const t = T(p ? p.side : 0);
    ftBox.style.cssText = teamVars(t);
    const pips = Array.from({ length: f.of }, (_, i) => `<i class="${f.res[i] === true ? 'make' : f.res[i] === false ? 'miss' : i === f.n - 1 ? 'now' : ''}"></i>`).join('');
    ftBox.innerHTML = `<div class="ft-k">Free throw</div><div class="ft-main"><b>FT ${f.n} of ${f.of}</b><span>${esc(p ? `#${p.number ?? ''} ${p.name}` : '')}</span></div><div class="ft-pips">${pips}</div>`;
    if (!ftBox._c_on && !S.lite) animate(ftBox, [{ opacity: 0, transform: 'translate(-50%,12px)' }, { opacity: 1, transform: 'translate(-50%,0)' }], 220);
    toggle(ftBox, 'on', true);
  }

  // ------------------------------------------------------------------ overlays
  function renderBox() {
    if (!S.boxOpen) return;
    box.innerHTML = `<div class="bx">${boxScoreHTML({ players: S.players.values(), stats: S.stats, teamFor: T, snap: S.snap, meId: S.meId, quarters: QUARTERS, bench: S.bench, pbp: S.pbp })}</div>`;
    S.boxDirty = false;
  }

  function showFinal(score, winner) {
    fin.innerHTML = `<div class="fs">${summaryHTML({ players: S.players.values(), stats: S.stats, teamFor: T, score, winner })}</div>`;
    fin._cd = fin.querySelector('.fs-cd');
    if (!S.finalShown) {
      S.finalShown = true;
      fin.classList.add('on');
      animate(fin.firstChild, [{ opacity: 0, transform: 'translateY(24px) scale(.97)' }, { opacity: 1, transform: 'none' }], 300);
    }
    fin._score = score; fin._winner = winner;
  }
  function hideFinal() {
    if (!S.finalShown) return;
    S.finalShown = false;
    fin.classList.remove('on');
  }

  // ------------------------------------------------------------------ crowd bed level
  function updateCrowd(snap, ctx) {
    const t = now();
    if (t - S.crowdT < 250) return;
    S.crowdT = t;
    let lvl;
    const pulse = ctx && ctx.pulse;
    if (pulse && Number.isFinite(pulse.level)) lvl = clamp(0.26 + 0.62 * pulse.level, 0, 1);
    else if (snap.ph === 'pregame') lvl = 0.5;
    else if (snap.ph === 'break') lvl = 0.3;
    else if (snap.ph === 'final') lvl = 0.42;
    else if (snap.ph === 'ft') lvl = 0.26;
    else {
      const margin = Math.abs((snap.s?.[0] || 0) - (snap.s?.[1] || 0));
      const late = snap.q >= QUARTERS ? clamp(1 - (snap.c || 0) / 120, 0, 1) : 0;
      const close = clamp(1 - margin / 10, 0, 1);
      lvl = 0.4 + 0.3 * late * close + (snap.sc < 5 ? 0.06 : 0);
      if (snap.po === 0) lvl += 0.04; // home crowd lifts with home possession
    }
    if (S.replay) lvl *= 0.85;
    if (Math.abs(lvl - S.crowdLevel) > 0.015) { S.crowdLevel = lvl; play('crowdAmbience', lvl); }
  }

  // ------------------------------------------------------------------ info bar visibility (G27)
  function updateInfo(snap) {
    const live = snap.ph === 'play' || snap.ph === 'ft';
    const full = !live || S.boxOpen || S.helpOpen;
    const pingOnly = !full && Number.isFinite(S.ping) && S.ping > 150;
    toggle(info, 'hidden', !full && !pingOnly);
    toggle(info, 'pingonly', pingOnly);
  }

  // ------------------------------------------------------------------ keyboard (H help, M announcer)
  function typing() {
    const a = document.activeElement;
    return !!a && (a.tagName === 'INPUT' || a.tagName === 'TEXTAREA' || a.tagName === 'SELECT' || a.isContentEditable);
  }
  function setAnnouncer(on) {
    play('setAnnouncer', on);
    setText(I.ann, on ? 'commentary on' : 'commentary off');
    toggle(I.ann, 'on', on);
  }
  // Help / controls panel (H key; pad Start tap via main.js actions.panel)
  function toggleHelp(on) {
    S.helpOpen = on === undefined ? !S.helpOpen : !!on;
    toggle(help, 'on', S.helpOpen);
  }
  addEventListener('keydown', (e) => {
    if (e.repeat || typing() || lobby.visible || e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.code === 'KeyH') {
      toggleHelp();
    } else if (e.code === 'KeyP') {
      togglePresentation();
    } else if (e.code === 'Escape' && S.presOpen) {
      togglePresentation(false);
    } else if (e.code === 'KeyM') {
      const on = !(sfx && sfx.announcer);
      setAnnouncer(on);
      showChip(on ? 'Commentary on' : 'Commentary off');
      if (on) commentary.say('tip', {}, 3);
    }
  });

  // ------------------------------------------------------------------ events
  function scoreKind(e) {
    const k = String(e.kind ?? '').toLowerCase();
    if (k === 'ft' || k === 'freethrow' || e.pts === 1) return 'ft';
    if (k === 'dunk') return 'dunk';
    if (k === 'alleyoop') return 'alleyoop';
    if (k === 'layup' || k === 'eurostep' || k === 'tip' || k === 'putback') return 'layup';
    return e.pts === 3 ? 'three' : 'jumper';
  }

  function statsNow(id) { const p = P(id); return statsFor(S.stats, p || { id }); }

  function onScore(e) {
    const side = e.team === 1 ? 1 : 0;
    const t = T(side);
    const kind = scoreKind(e);
    const by = e.by ?? null;
    const name = by != null ? nameOf(by) : t.name;
    const hasAst = e.ast != null && e.ast !== -1 && S.players.has(e.ast) && kind !== 'ft';

    const what = { ft: 'free throw', dunk: 'dunk', alleyoop: 'alley-oop finish', layup: 'layup', three: '3PT jumper', jumper: 'jumper' }[kind];
    // made free throws are logged by the 'ftresult' event that follows in the same tick
    if (kind !== 'ft') pbp(`${name} ${what}${e.andOne ? ' (and-one)' : ''}${hasAst ? ` · ast ${nameOf(e.ast)}` : ''}`, side, `+${e.pts}`);

    // sound
    if (kind === 'dunk' || kind === 'alleyoop') play('dunk'); // Sfx.dunk() carries its own crowd cheer
    else {
      play('swish');
      play('cheer', kind === 'ft' ? 0.35 : kind === 'three' ? 1.05 : 0.7 + (e.andOne ? 0.3 : 0));
    }

    // narrative tracking: runs, streaks, lead changes
    if (S.run.side === side) S.run.pts += e.pts; else S.run = { side, pts: e.pts, said: 0 };
    if (kind !== 'ft' && by != null) {
      if (S.streak.id === by) S.streak.n++; else S.streak = { id: by, side, n: 1 };
    }
    if (kind !== 'ft' && S.streak.side !== side) S.streak = { id: by, side, n: 1 };

    // Context Banner candidates (shown in the dead ball that follows the basket)
    if (by != null && kind !== 'ft') {
      const p = P(by);
      const a = statsNow(by).slice();
      if (e.ptsBefore != null) a[ST.pts] = Math.max(a[ST.pts], e.ptsBefore + e.pts);
      else if (a[ST.pts] < e.pts) a[ST.pts] = e.pts;
      if (S.streak.n >= 3 && S.streak.id === by) queueBanner('streak', side, `${t.short} · ${S.streak.n} straight`, `${name} · ${S.streak.n} buckets in a row`, `streak${by}`);
      else if (p && (p.human || a[ST.pts] >= 8)) queueBanner('scorer', side, `${t.short} · ${kind === 'three' ? '3-pointer' : 'scores'}`, `${p.number != null ? `#${p.number} ` : ''}${name} · ${statLine(a)}`, `score${by}`);
    }
    if (S.run.pts >= 7 && S.run.pts - S.run.said >= 4 && kind !== 'ft') {
      S.run.said = S.run.pts;
      queueBanner('run', side, t.full, `${S.run.pts}–0 run`, 'run');
    }

    const vars = { name, team: t.name, city: t.city, from: hasAst ? nameOf(e.ast) : 'the passer', n: S.run.pts };
    let said = null;
    if (e.andOne) said = commentary.say('andOne', vars, 3);
    else if (kind === 'alleyoop') said = commentary.say('alleyoop', vars, 3);
    else if (kind === 'dunk') said = commentary.say('dunk', vars, 3);
    else if (kind === 'three') said = commentary.say(e.swish && Math.random() < 0.5 ? 'swish' : 'three', vars, 2);
    else if (kind === 'layup') said = commentary.say('layup', vars, 1);
    else if (kind === 'jumper') said = commentary.say(e.swish && Math.random() < 0.4 ? 'swish' : 'jumper', vars, 1);
    else said = commentary.say('ftMake', vars, 0);
    if (!said && S.run.pts >= 7 && kind !== 'ft') commentary.say('run', vars, 2);
    if (!said && S.streak.n >= 3 && kind !== 'ft') commentary.say('hot', { ...vars, n: S.streak.n }, 2);
  }

  // lead/tie lines, driven by the scoreboard so event/snapshot ordering does not matter
  function checkLead(s) {
    const lead = s[0] > s[1] ? 0 : s[1] > s[0] ? 1 : 2;
    const prev = S.leader;
    S.leader = lead;
    if (prev === -1 || lead === prev) return;
    setTimeout(() => {
      if (lead === 2 && s[0] > 0) commentary.say('tie', { a: s[0] }, 1);
      else if (lead !== 2) commentary.say('leadChange', { team: T(lead).name }, 1);
    }, 2700);
  }

  function personName(ref) {
    if (ref == null) return 'Player';
    const p = byPid(ref) || P(ref);
    return p ? p.name : 'Player';
  }

  function event(e) {
    if (!e || typeof e !== 'object') return;
    const k = e.k;
    switch (k) {
      case 'score': onScore(e); break;
      case 'release': {
        // own releases normally arrive first through releaseNow (raw, undelayed); this is the fallback
        if (e.id === S.meId) { if (!(S.relT && now() - S.relT < 1500)) releaseNow(e); }
        else {
          const rep = reportFor(e, { meId: S.meId, mySide: mySide(), sideOf, feedback: feedbackMode() });
          if (rep) startReport(rep);
        }
        break;
      }
      case 'shotstart': onShotStart(e); break;
      case 'burst': if (e.id === S.meId) onBurstEvent(e.n); break;
      case 'block': {
        const n = nameOf(e.id);
        pbp(`${n} blocks ${e.shooter != null ? nameOf(e.shooter) : 'the shot'}`, sideOf(e.id), 'BLK');
        play('board'); play('cheer', 1.15);
        commentary.say('block', { name: n }, 3);
        break;
      }
      case 'steal': {
        const n = nameOf(e.id);
        pbp(`${n} ${e.pick ? 'intercepts the pass' : 'steals'}${e.from != null && !e.pick ? ` from ${nameOf(e.from)}` : ''}`, sideOf(e.id), 'STL');
        if (e.pick) play('swipe'); // on-ball steals already got a 'swipe' event this tick
        play('cheer', 0.8);
        commentary.say(e.pick ? 'pick' : 'steal', { name: n }, 2);
        break;
      }
      case 'swipe': play('swipe'); break;
      case 'rim': play('rim', clamp((+e.v || 2) / 4, 0.3, 1)); break;
      case 'board': play('board'); break;
      case 'bounce': play('bounce', clamp((+e.v || 3) / 5, 0.12, 1)); break;
      case 'turnover': {
        const side = e.team === 1 ? 1 : 0;
        const reason = String(e.reason ?? 'turnover').replace(/_/g, ' ');
        const shot = /shot.?clock/i.test(reason);
        play(shot ? 'buzzer' : 'whistle');
        pbp(`${reason} · ${T(side).short} ball`, side, 'TO');
        if (shot) { queueBanner('misc', 1 - side, 'Violation', 'Shot clock', 'shotclock'); commentary.say('shotClock', {}, 2); }
        else commentary.say('turnover', { team: T(side).name }, 0);
        S.run = { side: -1, pts: 0, said: 0 };
        break;
      }
      case 'violation': {
        const side = e.team === 0 || e.team === 1 ? e.team : sideOf(e.id);
        const what = VIOLATION_TEXT[e.kind] || 'Violation';
        play('whistle');
        pbp(`${what}${e.id != null ? ` · ${nameOf(e.id)}` : ''}`, side, 'VIO');
        queueBanner('misc', side, 'Violation', what, `vio${e.kind}`);
        break;
      }
      case 'tip':
        play('whistle'); play('cheer', 0.7);
        pbp('Tip-off', null);
        commentary.say('tip', {}, 2);
        break;
      case 'buzzer': {
        play('buzzer');
        const q = +e.q || S.snap?.q || 1;
        const s = S.snap?.s || [0, 0];
        if (q < QUARTERS || s[0] === s[1]) {
          const lead = s[0] === s[1] ? `We're tied at ${s[0]}.` : `The ${T(s[0] > s[1] ? 0 : 1).name} lead ${Math.max(s[0], s[1])} to ${Math.min(s[0], s[1])}.`;
          commentary.say('buzzer', { period: periodLong(q, QUARTERS), lead }, 4);
        }
        pbp(`End of ${periodName(q, QUARTERS)} · ${T(1).short} ${s[1]} – ${s[0]} ${T(0).short}`, null);
        break;
      }
      case 'final': {
        const score = Array.isArray(e.score) ? e.score : S.snap?.s || [0, 0];
        const w = e.winner === 1 ? 1 : e.winner === 0 ? 0 : score[1] > score[0] ? 1 : 0;
        const wt = T(w);
        play('cheer', 1.6); // the horn itself comes from the 'buzzer' event emitted just before
        commentary.say('final', { team: wt.name, city: wt.city, a: Math.max(...score), b: Math.min(...score) }, 5);
        pbp(`Final · ${T(1).short} ${score[1]} – ${score[0]} ${T(0).short}`, w);
        setTimeout(() => showFinal(score, w), 1700);
        break;
      }
      case 'rebound': {
        const n = nameOf(e.id);
        pbp(`${n} ${e.offensive ? 'offensive' : 'defensive'} rebound`, sideOf(e.id), 'REB');
        if (e.offensive) commentary.say('offReb', { name: n }, 1);
        break;
      }
      case 'join': pbp(`${e.name} joined the ${T(e.team === 1 ? 1 : 0).name}`, e.team === 1 ? 1 : 0); break;
      case 'leave': pbp(`${e.name} left · a bot takes the seat`, null); break;
      case 'drive': play('squeak'); break;
      case 'move': play('squeak'); break;
      case 'pass': if (e.lob) play('swipe'); break;
      case 'foul': {
        const n = nameOf(e.id);
        const kind = String(e.kind ?? 'reach');
        const fts = +e.fts || 0;
        const side = sideOf(e.id);
        play('whistle');
        const label = FOUL_TEXT[kind] || 'Foul';
        pbp(`${label} on ${n}${fts ? ` · ${nameOf(e.on)} shoots ${fts}` : ''}`, side, 'PF');
        if (side === 0 || side === 1) {
          const q = S.snap?.q || 1;
          if (q !== S.foulQ) { S.foulQ = q; S.teamFouls = [0, 0]; }
          S.teamFouls[side] = Math.max(S.teamFouls[side] + 1, (S.snap?.tf?.[side] || 0) + 1);
          const pf = Math.max(1, statsNow(e.id)[ST.pf] + 1);
          const p = P(e.id);
          queueBanner('foul', side, `${T(side).short} · team fouls ${S.teamFouls[side]}${S.teamFouls[side] >= BONUS_FOULS ? ' · bonus' : ''}`,
            `${label} · ${p?.number != null ? `#${p.number} ` : ''}${n} (${pf} PF)`, `foul${e.id}`);
        }
        if (kind === 'shooting' && e.on != null) commentary.say('shootingFoul', { name: nameOf(e.on), fts }, 1);
        else commentary.say('foul', { name: n }, 0);
        break;
      }
      case 'foulout': {
        const n = personName(e.pid ?? e.id);
        const p = byPid(e.pid) || P(e.id);
        pbp(`${n} fouls out`, p ? p.side : null, 'PF');
        queueBanner('foul', p ? p.side : null, 'Fouled out', `${n} · 6 fouls`, `fo${e.pid ?? e.id}`);
        break;
      }
      case 'ftstart': {
        const of = Math.max(1, +e.of || 1), n = clamp(+e.n || 1, 1, of);
        if (!S.ft || S.ft.id !== e.id || n === 1) S.ft = { id: e.id, n, of, res: [] };
        S.ft.n = n; S.ft.of = of;
        renderFT();
        break;
      }
      case 'ftresult': {
        const of = Math.max(1, +e.of || 1), n = clamp(+e.n || 1, 1, of);
        if (!S.ft || S.ft.id !== e.id) S.ft = { id: e.id, n, of, res: [] };
        S.ft.res[n - 1] = !!e.make;
        renderFT();
        pbp(`${nameOf(e.id)} ${e.make ? 'makes' : 'misses'} FT ${n} of ${of}`, sideOf(e.id), e.make ? '+1' : '');
        if (!e.make) commentary.say('ftMiss', { name: nameOf(e.id) }, 0);
        if (n >= of) {
          const ref = S.ft;
          setTimeout(() => { if (S.ft === ref) { S.ft = null; renderFT(); } }, 1400);
        }
        break;
      }
      case 'ankle': case 'freeze': {
        const victim = nameOf(e.id), by = e.by != null ? nameOf(e.by) : 'the ball handler';
        pbp(k === 'ankle' ? `${by} drops ${victim}` : `${by} freezes ${victim}`, e.by != null ? sideOf(e.by) : null);
        if (k === 'ankle') { play('cheer', 1.2); commentary.say('ankle', { name: victim, by }, 3); }
        break;
      }
      case 'alleyoop': play('cheer', 0.9); break;
      case 'control': {
        const p = P(e.id);
        if (p && e.name && e.name !== p.name) pbp(`${e.name} takes over #${p.number ?? ''} ${p.name}`, p.side);
        break;
      }
      case 'timeout': {
        const side = e.side === 1 ? 1 : e.side === 0 ? 0 : null;
        S.lastTimeout = { side, left: e.left };
        play('whistle');
        const who = side == null ? 'Official timeout' : `Timeout · ${T(side).full}`;
        pbp(`${who}${Number.isFinite(e.left) ? ` (${e.left} left)` : ''}`, side, 'TO');
        queueBanner('misc', side, side == null ? 'Official' : T(side).full, `Timeout${Number.isFinite(e.left) ? ` · ${e.left} left` : ''}`, 'timeout');
        break;
      }
      case 'sub': {
        const side = e.side === 1 ? 1 : 0;
        const pin = personName(e.in), pout = personName(e.out);
        pbp(`${pin} in for ${pout}`, side, 'SUB');
        queueBanner('misc', side, `${T(side).short} · checking in`, `${pin} for ${pout}`, `sub${e.in}`);
        break;
      }
      case 'call': {
        if (e.side === mySide() || (e.side == null && S.meId == null)) playCall(e.name || e.play || '', e.step);
        break;
      }
      case 'ask': {
        const ms = mySide();
        if (e.id !== S.meId && ms != null && sideOf(e.id) === ms) {
          S.ask = { id: e.id, kind: e.kind, until: now() + 1500 };
          setText(askTxt, ({ lob: 'Lob', screen: 'Screen', post: 'Post' })[e.kind] || 'Open');
        }
        break;
      }
      default: break;
    }
  }

  // ------------------------------------------------------------------ public API
  // The local user's release (raw event from main.js, the delayed event as a fallback, or the local
  // ReleaseTimer grade once it matches the server's, CA-1). The report shows the server's grade (R12);
  // a server event that lands right after a local one only replaces the text.
  function releaseNow(e) {
    if (!e) return;
    if (e.id == null && S.meId != null) e = { ...e, id: S.meId };
    if (e.grade != null || Number.isFinite(e.d)) S.v3 = true;
    const t = now();
    const again = S.relT && t - S.relT < 450;
    S.relT = t;
    const opts = { meId: S.meId, mySide: mySide(), sideOf, feedback: feedbackMode() };
    const rep = reportFor({ ...e, k: 'release' }, opts);
    if (rep) startReport(rep);
    if (!again && splashFor(e, opts)) fireSplash(e.id);
  }

  // `shotstart` for the local shooter: the ideal and window of this shot (v3 server). Raw or delayed.
  function onShotStart(e) {
    if (!e || e.id !== S.meId || !Number.isFinite(+e.ideal)) return;
    S.v3 = true;
    if (S.shot && e.seq != null && S.shot.seq === e.seq) return;
    S.shot = { ideal: +e.ideal, w: Number.isFinite(+e.w) ? +e.w : undefined, kind: e.kind, seq: e.seq, p: Number.isFinite(+e.p) ? +e.p : undefined };
  }

  // Seat-urgent events main.js forwards without the interpolation delay (shotstart, release, burst).
  function rawEvent(e) {
    if (!e || typeof e !== 'object') return;
    if (e.k === 'shotstart') onShotStart(e);
    else if (e.k === 'release' && e.id === S.meId) releaseNow(e);
    else if (e.k === 'burst' && e.id === S.meId) onBurstEvent(e.n);
  }

  let callTimer = 0;
  function playCall(name, step) {
    if (!name) return;
    playCard.innerHTML = `<div class="pc-k">Play call${step != null ? ` · step ${esc(step)}` : ''}</div><div class="pc-m">${esc(name)}</div>`;
    const side = mySide();
    playCard.style.cssText = side === 0 || side === 1 ? teamVars(T(side)) : '';
    toggle(playCard, 'on', true);
    clearTimeout(callTimer);
    callTimer = setTimeout(() => toggle(playCard, 'on', false), 2000);
  }

  function showLobby(defaults, onJoin) {
    game.classList.add('hidden');
    info.classList.add('hidden');
    lobby.show(defaults || {}, (o) => {
      // the lobby's meter / Release Report choices become the in-game Presentation values (P panel)
      if (o && o.prefs) {
        const hudPatch = { meter: normalizeMeterPref(o.prefs.meter) };
        if (FEEDBACK_MODES.includes(o.prefs.feedback)) hudPatch.feedback = o.prefs.feedback;
        setPresentation({ hud: hudPatch });
      }
      game.classList.remove('hidden');
      info.classList.remove('hidden');
      S.started = true;
      if (typeof onJoin === 'function') onJoin(o);
    });
  }

  function setRoom(room, meId) {
    S.room = String(room ?? '');
    S.meId = meId ?? null;
    setText(I.room, `Room ${S.room}${S.meId == null ? ' · spectating' : ''}`);
    toggle(I.room, 'spec', S.meId == null);
    if (!lobby.visible) { game.classList.remove('hidden'); info.classList.remove('hidden'); }
  }

  function rebuildPidMap() {
    S.byPid = new Map();
    for (const p of S.players.values()) if (p.pid != null) S.byPid.set(p.pid, p);
    for (const b of S.bench) if (b && b.pid != null && !S.byPid.has(b.pid)) S.byPid.set(b.pid, b);
  }

  function setRoster(roster) {
    if (!roster || !Array.isArray(roster.players)) return;
    S.roster = roster;
    if (Array.isArray(roster.teams) && roster.teams.length >= 2) S.teamsIdx = [+roster.teams[0], +roster.teams[1]];
    S.players = new Map(roster.players.map((p) => [p.id, p]));
    if (Array.isArray(roster.bench)) S.bench = roster.bench;
    rebuildPidMap();
    paintStripTeams();
    S.boxDirty = true;
    renderBox();
    lobby.refreshOvr();
  }

  function setBench(bench) {
    S.bench = Array.isArray(bench) ? bench : [];
    rebuildPidMap();
    S.boxDirty = true;
  }

  function setStats(msg) {
    if (!msg || !msg.players) return;
    Object.assign(S.stats, msg.players);
    S.boxDirty = true;
    renderBox();
    if (S.finalShown && fin._score) showFinal(fin._score, fin._winner);
  }

  function setLayer(layer) {
    const l = String(layer || 'RIG').toUpperCase();
    if (l === S.layer) return;
    const was = S.layer;
    S.layer = l;
    if (was === 'REPLAY' && l !== 'REPLAY') setReplay(false);
    toggle(root, 'scene', l === 'SCENE');
    toggle(root, 'moment', l === 'MOMENT');
    if (l === 'REPLAY') setReplay(true);
  }

  // "2:00 left in Q4" marker (only meaningful when quarters are longer than 2:30)
  function clockMarkers(snap) {
    const c = +snap.c, q = snap.q | 0;
    if (S.prevClock != null && q === S.prevQ && snap.ph === 'play' && q >= QUARTERS && S.prevClock > 120 && c <= 120 && (S.quarterLen || 300) > 150) {
      queueBanner('misc', null, q > QUARTERS ? periodName(q, QUARTERS) : `Q${q}`, `2:00 left in ${q > QUARTERS ? 'overtime' : 'the fourth'}`, 'twomin');
    }
    S.prevClock = c; S.prevQ = q;
  }

  function update(snapshot, ctx = {}) {
    if (!snapshot) return;
    S.snap = snapshot;
    if (ctx && ctx.meId !== undefined) S.meId = ctx.meId;
    if (lobby.visible) return; // nothing in-game shows while the lobby is up
    if (!S.started) { S.started = true; game.classList.remove('hidden'); info.classList.remove('hidden'); }
    if (ctx && ctx.layer) setLayer(ctx.layer);
    if (ctx && ctx.settings && Number.isFinite(+ctx.settings.quarter)) S.quarterLen = +ctx.settings.quarter;
    S.frame++;
    S.quiet = computeQuiet(snapshot, QK, sideOf);
    updateStrip(snapshot, ctx);
    clockMarkers(snapshot);
    stepBanner();
    // world-anchored DOM: every frame on High/Medium, every 2nd frame on Low/Lite (CAM §8.4)
    if (!S.lite || (S.frame & 1) === 0) {
      S.projected = updateMeTag(snapshot, ctx) + updateAsk(ctx) + updateMeter(ctx, snapshot) + updateReports(ctx) + updateSplash(ctx) + updateGas(ctx, snapshot);
    }
    updateCrowd(snapshot, ctx);
    updateInfo(snapshot);

    if (S.ft && snapshot.ph !== 'ft' && !S.ft._grace) {
      const ref = S.ft; ref._grace = true;
      setTimeout(() => { if (S.ft === ref && S.snap?.ph !== 'ft') { S.ft = null; renderFT(); } }, 1600);
    }
    if (snapshot.ph === 'final') {
      if (!S.finalShown && !fin._pending) {
        fin._pending = true;
        setTimeout(() => {
          fin._pending = false;
          if (S.snap?.ph === 'final' && !S.finalShown) {
            const s = S.snap.s || [0, 0];
            showFinal(s, s[1] > s[0] ? 1 : 0);
          }
        }, 1800);
      }
      if (fin._cd) setText(fin._cd, Math.max(0, Math.ceil(snapshot.pt || 0)));
    } else if (S.finalShown) hideFinal();

    if (S.boxOpen && S.boxDirty) renderBox();
    if (S.boxOpen) {
      const t = now();
      if (t - (box._t || 0) > 500) { box._t = t; renderBox(); } // keep clock/score live while held
    }
  }

  function setPing(ms) {
    const v = Math.round(+ms);
    S.ping = Number.isFinite(v) ? v : null;
    setText(I.pingT, Number.isFinite(v) ? `${v} ms` : '– ms');
    toggle(I.ping, 'good', v < 70);
    toggle(I.ping, 'ok', v >= 70 && v < 140);
    toggle(I.ping, 'bad', v >= 140);
  }
  function setCamLabel(text) {
    const t = String(text ?? '');
    if (S.cam && t && t !== S.cam && S.started) showChip(/camera/i.test(t) ? t : `Camera: ${t}`);
    S.cam = t;
    setText(I.cam, t);
  }
  function setGfxLabel(text) {
    const t = String(text ?? '');
    setText(I.gfx, t);
    S.gfx = t;
    // fallback until main.js calls setPreset: the label reads "Graphics: <preset> (...)"
    const m = /graphics:\s*(\w+)/i.exec(t);
    if (m && !S.presetExplicit) applyPreset(m[1]);
  }
  function applyPreset(name) {
    const lite = /^(lite|low|potato|chromebook)$/i.test(String(name || ''));
    S.lite = lite;
    toggle(root, 'lite', lite);
  }
  function setPreset(name) { S.presetExplicit = true; applyPreset(name); }

  function showBoxScore(on) {
    on = !!on;
    if (on === S.boxOpen) return;
    S.boxOpen = on;
    if (on) renderBox();
    toggle(box, 'on', on);
  }

  function setReplay(active, kind) {
    active = !!active;
    if (active === S.replay) return;
    S.replay = active;
    toggle(root, 'replay', active);
    toggle(replayBug, 'on', active);
    setText(replayBug.querySelector('.rp-k'), active && kind ? String(kind).toUpperCase() : '');
    if (active) {
      hideBanner();
      toggle(meter, 'on', false);
      toggle(gasG, 'on', false);
      toggle(splash, 'on', false);
      for (const r of reports) toggle(r.node, 'on', false);
      toggle(meTag, 'off', true);
      toggle(askCue, 'on', false);
    } else if (S.layer === 'REPLAY') S.layer = 'RIG';
  }

  // Heat Wipe (CAM §5.4): skewed team band + graphite band sweep left→right in 320 ms; resolves at
  // the 160 ms cut point when the screen is fully covered.
  function wipe(color) {
    const c = vivid(color || T(S.snap?.po === 1 ? 1 : 0).primary, 0.18);
    wipeEl.style.setProperty('--wc', c);
    toggle(wipeEl, 'on', true);
    const a1 = animate(wipeEl.querySelector('.w1'), [{ transform: 'translateX(-140vw) skewX(-12deg)' }, { transform: 'translateX(140vw) skewX(-12deg)' }], 320, 'cubic-bezier(.7,0,.3,1)');
    animate(wipeEl.querySelector('.w2'), [{ transform: 'translateX(-170vw) skewX(-12deg)' }, { transform: 'translateX(110vw) skewX(-12deg)' }], 320, 'cubic-bezier(.7,0,.3,1)');
    animate(wipeEl.querySelector('b'), [{ opacity: 0 }, { opacity: 0, offset: 0.42 }, { opacity: 0.4, offset: 0.5 }, { opacity: 0, offset: 0.6 }, { opacity: 0 }], 320, 'linear');
    const done = () => toggle(wipeEl, 'on', false);
    if (a1) a1.onfinish = done; else setTimeout(done, 330);
    return new Promise((res) => setTimeout(res, 160));
  }
  // short black dip used by the camera's Snap swap
  function dip(ms = 260) {
    toggle(dipEl, 'on', true);
    const a = animate(dipEl, [{ opacity: 0 }, { opacity: 1, offset: 0.45 }, { opacity: 1, offset: 0.55 }, { opacity: 0 }], Math.max(60, +ms || 260), 'ease-in-out');
    const done = () => toggle(dipEl, 'on', false);
    if (a) a.onfinish = done; else setTimeout(done, ms);
    return new Promise((res) => setTimeout(res, (Math.max(60, +ms || 260)) / 2));
  }

  function showIntro(lineups) {
    if (!lineups) {
      if (!S.introOn) return;
      S.introOn = false;
      intro.classList.remove('on');
      return;
    }
    const pick = (side, list) => {
      if (Array.isArray(list) && list.length) return list;
      return [...S.players.values()].filter((p) => p.side === side).sort((a, b) => (a.slot ?? 0) - (b.slot ?? 0)).slice(0, 5);
    };
    intro.innerHTML = `<div class="in">${introHTML({ home: pick(0, lineups.home), away: pick(1, lineups.away), teamFor: T })}</div>`;
    S.introOn = true;
    intro.classList.remove('on');
    intro.getBoundingClientRect();
    intro.classList.add('on');
  }

  // Presentation settings (persisted as hh-pres-v3). The P panel edits the HUD part (shooting and
  // screen); camera, scenes and audio tabs join it with their waves.
  // P panel: Release meter per shot family (CA-7), Release Report mode, Screen Clutter, Gas gauge.
  function renderPres() {
    presPanel.innerHTML = presentationPanelHTML({ hud: pres.hud, clutter: Object.keys(CLUTTER), feedback: FEEDBACK_OPTS, gasUI: gasUIOn() });
  }
  function togglePresentation(on) {
    S.presOpen = on === undefined ? !S.presOpen : !!on;
    if (S.presOpen) renderPres();
    toggle(presPanel, 'on', S.presOpen);
  }
  presPanel.addEventListener('click', (ev) => {
    const b = ev.target.closest('button[data-act]');
    if (!b) return;
    b.blur(); // Space is the shoot button: never leave a settings button focused
    play('ui');
    const act = b.dataset.act, v = b.dataset.v;
    if (act === 'close') { togglePresentation(false); return; }
    if (act === 'meter') {
      const m = { ...normalizeMeterPref(pres.hud.meter) };
      m[v] = m[v] === 'off' ? 'on' : 'off';
      setPresentation({ hud: { meter: m } });
    } else if (act === 'feedback' && FEEDBACK_MODES.includes(v)) setPresentation({ hud: { feedback: v } });
    else if (act === 'clutter' && CLUTTER[v]) setPresentation({ hud: { clutter: v, nameText: null, banner: null, feedback: CLUTTER[v].feedback, gasUI: null } });
    else if (act === 'gasui') setPresentation({ hud: { gasUI: !gasUIOn() } });
    saveLobbyPrefs({ meter: pres.hud.meter, feedback: pres.hud.feedback });
  });

  function setPresentation(patch = {}) {
    for (const k of ['cam', 'pres', 'hud', 'audio']) if (patch[k] && typeof patch[k] === 'object') Object.assign(pres[k], patch[k]);
    if (!CLUTTER[pres.hud.clutter]) pres.hud.clutter = 'full';
    pres.hud.meter = normalizeMeterPref(pres.hud.meter);
    if (!FEEDBACK_MODES.includes(pres.hud.feedback)) pres.hud.feedback = 'simple';
    try { localStorage.setItem(PRES_KEY, JSON.stringify(pres)); } catch { /* private mode */ }
    if (!bannersOn()) { bq.clear(); hideBanner(); }
    if (feedbackMode() === 'off') for (const r of reports) { r.cur = null; toggle(r.node, 'on', false); }
    if (S.presOpen) renderPres();
    const snap = JSON.parse(JSON.stringify(pres));
    for (const fn of presFns) { try { fn(snap); } catch { /* listener errors stay local */ } }
  }

  return {
    showLobby, setRoom, setRoster, setStats, event, update,
    setPing, setCamLabel, setGfxLabel, showBoxScore, setReplay, showIntro, toast,
    wipe, dip, releaseNow, rawEvent, setPreset, playCall, setBench, setPresentation, toggleHelp, togglePresentation,
    onPresentation(fn) { if (typeof fn === 'function') presFns.push(fn); },
    get presentation() { return JSON.parse(JSON.stringify(pres)); },
    get quiet() { return S.quiet; },
    // extras (not part of the contract surface, handy for main.js / tests)
    setAnnouncer, get lobbyVisible() { return lobby.visible; }, el: root,
    debug: {
      get projected() { return S.projected; },
      get banner() { return bannerOn ? banner.textContent : null; },
      get pbp() { return S.pbp.slice(); },
      get lite() { return S.lite; },
      get report() { const c = reports[0].cur; return c ? { text: reports[0].grade.textContent, line2: reports[0].l2.textContent, tone: c.tone } : null; },
      get mateReport() { const c = reports[1].cur; return c ? { text: reports[1].grade.textContent, line2: reports[1].l2.textContent, id: c.id } : null; },
      get splash() { return !!S.splash; },
      get meter() { return S.meterLast ? { ...S.meterLast, done: !!S.meterEnd } : null; },
      get burst() { return S.burst; },
      queue: () => bq.queue.map((q) => q.type),
    },
  };
}
