// Pregame lobby: identity, room + invite link, side preference, lock toggle, matchup, game settings
// (v3: six Mindset tiers, 5:00 default quarters, auto subs, fatigue, pace, rules) and display
// settings (graphics preset incl. the Chromebook/Lite path, per-family meter visibility, CA-7).
// The pure helpers (lobbyState, lobbyOutput) are exported for Node tests (tests/v3/hud/).
import * as C from '/shared/constants.js';
import { el, esc, teamInfo, crestHTML, teamVars, CONTROLS, TIER_INFO, QUARTER_CHOICES, normalizeMeterPref } from './util.js';

// Auto = device detection picks (Chromebooks get Lite) and the frame-rate watchdog adjusts.
const GFX_OPTS = [['Auto', 'Detect'], ['Lite', 'Chromebook'], ['Low', 'Fast'], ['Med', 'Balanced'], ['High', 'Full detail']];
const GFX_STR = ['auto', 'lite', 'low', 'medium', 'high'];
const PRESET_LABEL = { lite: 'Lite', low: 'Low', medium: 'Med', high: 'High' };
const RULES = [['eight', '8-second'], ['backcourt', 'Backcourt'], ['three', '3 in the key'], ['goaltend', 'Goaltending']];
const METER_KEYS = [['jumper', 'Jumpers'], ['finish', 'Finishes'], ['ft', 'Free throws']];
// Release Report modes (CAM §7.5, CA-7): Off; Mine = grade only; Simple (default) = grade, then the
// pressure tier 400 ms later (GP §8.8); Full = Simple plus the ms offset and teammates' shots.
export const FEEDBACK_OPTS = [['off', 'Off', 'Hidden'], ['mine', 'Mine', 'Grade'], ['simple', 'Simple', '+ pressure'], ['full', 'Full', '+ team, ms']];
const STORE = 'hh-lobby-v3';
const PRES_STORE = 'hh-pres-v3'; // owned by hud.js (Presentation settings)
export const DEFAULT_TIER = Number.isInteger(C.DEFAULT_TIER) ? C.DEFAULT_TIER : 2;
export const DEFAULT_QUARTER = Number.isFinite(C.QUARTER_SECONDS) ? C.QUARTER_SECONDS : 300;

// R25 / CA-7 per-seat preferences. Keys the lobby does not edit keep their stored value. Assist
// defaults follow GP §3.4 (stance 25 = GP.STANCE.ASSIST_DEFAULT, hold 40, auto-swap off).
export const PREF_DEFAULTS = Object.freeze({
  meter: { jumper: 'on', finish: 'on', ft: 'on' }, feedback: 'simple', stickShot: false,
  stanceAssist: C.GP?.STANCE?.ASSIST_DEFAULT ?? 25, holdAssist: 40, autoSwap: false, reel: 1, scenes: 'full', clutter: 'full',
});

function sanitizeRoom(r) {
  return String(r || '').trim().replace(/\s+/g, '-').replace(/[^\w-]/g, '').slice(0, 16) || 'main';
}

function gfxIndex(g) {
  if (typeof g === 'number' && Number.isFinite(g)) return Math.max(0, Math.min(GFX_STR.length - 1, Math.round(g)));
  const s = String(g ?? '').toLowerCase();
  if (s.startsWith('a')) return 0;
  if (s === 'lite' || s === 'chromebook' || s === 'potato') return 1;
  if (s.startsWith('l')) return 2;
  if (s.startsWith('m')) return 3;
  if (s.startsWith('h') || s.startsWith('u')) return 4;
  return 0;
}

const clampInt = (v, a, b, d) => { const n = Math.round(Number(v)); return Number.isFinite(n) ? Math.max(a, Math.min(b, n)) : d; };

export function paceLabel(v) {
  return v < 35 ? 'Relaxed' : v > 65 ? 'Quick' : 'Standard';
}

// Build the lobby state from the caller's defaults and the lobby's own v3 store. The game settings
// (quarter, tier, pace, subs, fatigue, rules, meter) come only from the v3 store: v2 callers pass
// v2-scale values (difficulty 0..3, 180 s quarters) that do not mean the same thing any more.
export function lobbyState(defaults = {}, stored = null, N = 2) {
  const sv = stored && stored.v === 3 ? stored : {};
  const team = defaults.team === 0 || defaults.team === '0' ? 0 : defaults.team === 1 || defaults.team === '1' ? 1 : 'auto';
  const pick = (v, d) => (v !== null && v !== '' && v !== undefined && Number.isInteger(+v) ? ((+v % N) + N) % N : d);
  const home = pick(defaults.home, 0);
  let away = pick(defaults.away, 1);
  if (away === home) away = (home + 1) % N;
  const rules = { eight: true, backcourt: true, three: true, goaltend: true };
  if (sv.rules && typeof sv.rules === 'object') for (const [k] of RULES) if (typeof sv.rules[k] === 'boolean') rules[k] = sv.rules[k];
  const q = Math.round(Number(sv.quarter));
  return {
    team, home, away,
    lock: !!defaults.lock,
    quarter: Number.isFinite(q) && q >= 60 && q <= 720 ? q : DEFAULT_QUARTER,
    difficulty: clampInt(sv.difficulty, 0, TIER_INFO.length - 1, DEFAULT_TIER),
    pace: clampInt(sv.pace, 0, 100, 50),
    subs: sv.subs !== false,
    fatigue: sv.fatigue !== false,
    rules,
    meter: normalizeMeterPref(sv.meter),
    feedback: FEEDBACK_OPTS.some(([k]) => k === sv.feedback) ? sv.feedback : PREF_DEFAULTS.feedback,
    gfx: gfxIndex(defaults.gfx),
  };
}

// The object handed to onJoin. v2 fields stay at the top level (main.js reads them); `settings` is
// the full v3 join.settings, `prefs` the R25/CA-7 per-seat prefs.
export function lobbyOutput(st, { name, room, gfxNumeric = false, storedPrefs = null } = {}) {
  const gi = gfxIndex(st.gfx);
  const subs = st.subs ? 'auto' : 'off';
  const rules = { ...st.rules };
  const settings = { home: st.home, away: st.away, quarter: st.quarter, difficulty: st.difficulty, pace: st.pace, rules, subs, fatigue: !!st.fatigue };
  const base = storedPrefs && typeof storedPrefs === 'object' ? storedPrefs : {};
  const prefs = { ...PREF_DEFAULTS, meter: { ...PREF_DEFAULTS.meter } };
  for (const k of Object.keys(PREF_DEFAULTS)) if (k !== 'meter' && base[k] !== undefined && typeof base[k] === typeof PREF_DEFAULTS[k]) prefs[k] = base[k];
  prefs.meter = normalizeMeterPref(st.meter);
  if (FEEDBACK_OPTS.some(([k]) => k === st.feedback)) prefs.feedback = st.feedback;
  return {
    name, room, team: st.team, lock: !!st.lock,
    home: st.home, away: st.away, quarter: st.quarter, difficulty: st.difficulty,
    subs, fatigue: !!st.fatigue, pace: st.pace, rules,
    gfx: gfxNumeric ? gi : GFX_STR[gi],
    settings, prefs,
  };
}

function load(key) { try { return JSON.parse(localStorage.getItem(key) || 'null'); } catch { return null; } }
function save(key, v) { try { localStorage.setItem(key, JSON.stringify(v)); } catch { /* private mode */ } }

// In-game changes (P panel) to the meter / Release Report prefs, so the next lobby shows them too.
export function saveLobbyPrefs({ meter, feedback } = {}) {
  const sv = load(STORE);
  const o = sv && sv.v === 3 ? sv : { v: 3 };
  if (meter) o.meter = normalizeMeterPref(meter);
  if (FEEDBACK_OPTS.some(([k]) => k === feedback)) o.feedback = feedback;
  save(STORE, o);
}

export function createLobby(root, { TEAMS, sfx, teamOvr }) {
  const N = Math.max(2, (TEAMS || []).length);
  const T = (i) => teamInfo(TEAMS, i);
  const wrap = el('div', 'hh-lobby hidden');
  wrap.innerHTML = `
    <div class="lb-bg"></div>
    <div class="lb">
      <header class="lb-head">
        <div class="lb-logo"><span class="l1">Hardwood</span><span class="l2">Heat</span></div>
        <div class="lb-tag">5-on-5 online hoops · bots fill every open seat</div>
      </header>
      <div class="lb-grid">
        <section class="lb-card lb-player">
          <h3>Player</h3>
          <label class="fld"><span>Name</span><input data-k="name" maxlength="14" placeholder="Your name" autocomplete="off" spellcheck="false"></label>
          <div class="fld"><span>Room code</span>
            <div class="lb-roomrow"><input data-k="room" maxlength="16" placeholder="main" autocomplete="off" spellcheck="false">
            <button type="button" class="lb-copy">Copy invite</button></div>
            <div class="lb-link" title="Invite link"></div>
          </div>
          <div class="fld"><span>Side</span><div class="seg" data-seg="team"></div></div>
          <div class="fld lb-sw" data-sw="lock"></div>
        </section>
        <section class="lb-card lb-match">
          <h3>Matchup <small>Game settings apply when you create the room</small></h3>
          <div class="lb-mu">
            <div class="pk" data-side="away"></div>
            <div class="lb-vs">at</div>
            <div class="pk" data-side="home"></div>
          </div>
          <div class="fld"><span>Mindset <em class="lb-note" data-note="difficulty"></em></span><div class="seg seg-tier" data-seg="difficulty"></div></div>
        </section>
      </div>
      <div class="lb-grid lb-grid2">
        <section class="lb-card lb-game">
          <h3>Game</h3>
          <div class="fld"><span>Quarter length</span><div class="seg" data-seg="quarter"></div></div>
          <div class="fld lb-pace"><span>Pace <em class="lb-note" data-note="pace"></em></span>
            <input type="range" min="0" max="100" step="5" data-k="pace" aria-label="Pace"></div>
          <div class="lb-two">
            <div class="fld lb-sw" data-sw="subs"></div>
            <div class="fld lb-sw" data-sw="fatigue"></div>
          </div>
          <div class="fld"><span>Rules</span><div class="lb-chips" data-chips="rules"></div></div>
        </section>
        <section class="lb-card lb-display">
          <h3>Display</h3>
          <div class="fld"><span>Graphics</span><div class="seg" data-seg="gfx"></div></div>
          <div class="fld"><span>Release meter <em class="lb-note">Hidden meter = 10% wider window</em></span><div class="lb-chips" data-chips="meter"></div></div>
          <div class="fld"><span>Shot feedback</span><div class="seg" data-seg="feedback"></div></div>
        </section>
      </div>
      <div class="lb-actions"><button type="button" class="lb-play"><span>Play</span></button></div>
      <div class="lb-keys">${CONTROLS.slice(0, 12).map(([k, v]) => `<div><kbd>${esc(k)}</kbd><span>${esc(v)}</span></div>`).join('')}</div>
    </div>`;
  root.appendChild(wrap);

  const $ = (s) => wrap.querySelector(s);
  const nameIn = $('[data-k="name"]'), roomIn = $('[data-k="room"]'), paceIn = $('[data-k="pace"]');
  const linkEl = $('.lb-link'), copyBtn = $('.lb-copy');
  const playBtn = $('.lb-play');
  const noteDiff = $('[data-note="difficulty"]'), notePace = $('[data-note="pace"]');

  let st = null, onJoin = null, gfxNumeric = false, visible = false;

  const click = () => { try { sfx?.init?.(); sfx?.ui?.(); } catch { /* ignore */ } };

  function seg(key, options, onChange) {
    const box = $(`[data-seg="${key}"]`);
    box.innerHTML = options.map((o, i) => `<button type="button" data-i="${i}"><b>${esc(o.label)}</b>${o.sub ? `<small>${esc(o.sub)}</small>` : ''}</button>`).join('');
    const sync = (v) => box.querySelectorAll('button').forEach((b) => {
      const on = options[+b.dataset.i].v === v;
      b.classList.toggle('on', on);
      b.setAttribute('aria-pressed', on);
    });
    box.onclick = (ev) => {
      const b = ev.target.closest('button');
      if (!b) return;
      click();
      const v = options[+b.dataset.i].v;
      onChange(v); sync(v);
    };
    return sync;
  }

  // labelled on/off switch; get/set read and write the state
  function sw(key, label, hint, get, set) {
    const box = $(`[data-sw="${key}"]`);
    box.innerHTML = `<div><span>${esc(label)}</span><small></small></div><button type="button" class="switch" role="switch" aria-checked="false" aria-label="${esc(label)}"><i></i></button>`;
    const btn = box.querySelector('.switch'), small = box.querySelector('small');
    const sync = () => { const on = !!get(); btn.classList.toggle('on', on); btn.setAttribute('aria-checked', on); small.textContent = hint(on); };
    btn.onclick = () => { click(); set(!get()); sync(); };
    return sync;
  }

  // row of toggle chips over an object of booleans (or 'on'/'off')
  function chips(key, items, obj, onOff = false) {
    const box = $(`[data-chips="${key}"]`);
    box.innerHTML = items.map(([k, l]) => `<button type="button" class="chip" data-c="${k}"><i></i>${esc(l)}</button>`).join('');
    const isOn = (k) => (onOff ? obj()[k] === 'on' : !!obj()[k]);
    const sync = () => box.querySelectorAll('.chip').forEach((b) => { const on = isOn(b.dataset.c); b.classList.toggle('on', on); b.setAttribute('aria-pressed', on); });
    box.onclick = (ev) => {
      const b = ev.target.closest('.chip');
      if (!b) return;
      click();
      const k = b.dataset.c, o = obj();
      o[k] = onOff ? (o[k] === 'on' ? 'off' : 'on') : !o[k];
      sync();
    };
    return sync;
  }

  const inviteURL = () => `${location.origin}${location.pathname.replace(/[^/]*$/, '')}?room=${encodeURIComponent(sanitizeRoom(roomIn.value))}`;
  const updateLink = () => { linkEl.textContent = inviteURL(); };

  function teamSideOptions() {
    return [
      { v: 'auto', label: 'Auto', sub: 'Balance' },
      { v: 0, label: 'Home', sub: T(st.home).short },
      { v: 1, label: 'Away', sub: T(st.away).short },
    ];
  }
  let syncTeam = null;
  function rebuildTeamSeg() {
    syncTeam = seg('team', teamSideOptions(), (v) => { st.team = v; });
    syncTeam(st.team);
  }

  function renderPicker(side) {
    const box = $(`.pk[data-side="${side}"]`);
    const idx = st[side];
    const t = T(idx);
    const ovr = teamOvr ? teamOvr(idx) : t.ovr;
    box.style.cssText = teamVars(t);
    box.innerHTML = `
      <div class="pk-label">${side === 'home' ? 'Home' : 'Away'}</div>
      <div class="pk-main">
        <button type="button" class="pk-arrow" data-d="-1" aria-label="Previous team">&#8249;</button>
        <div class="pk-card">${crestHTML(t, 'lg')}
          <div class="pk-txt"><small>${esc(t.city)}</small><b>${esc(t.name)}</b>
            <div class="pk-sw"><i style="background:${t.primary}"></i><i style="background:${t.secondary}"></i><i style="background:${t.accent}"></i><i style="background:${t.court}"></i>
            ${ovr != null ? `<em>OVR ${Math.round(ovr)}</em>` : ''}</div></div>
        </div>
        <button type="button" class="pk-arrow" data-d="1" aria-label="Next team">&#8250;</button>
      </div>
      <div class="pk-dots">${Array.from({ length: N }, (_, i) => {
        const ti = T(i);
        const taken = i === st[side === 'home' ? 'away' : 'home'];
        return `<button type="button" data-t="${i}" class="${i === idx ? 'on' : ''} ${taken ? 'taken' : ''}" title="${esc(ti.full)}" style="${teamVars(ti)}"><i></i></button>`;
      }).join('')}</div>`;
  }

  function setTeam(side, idx) {
    const other = side === 'home' ? 'away' : 'home';
    idx = ((idx % N) + N) % N;
    if (idx === st[other]) st[other] = st[side]; // swap instead of allowing a mirror match
    st[side] = idx;
    renderPicker('home'); renderPicker('away');
    rebuildTeamSeg();
  }

  for (const side of ['home', 'away']) {
    $(`.pk[data-side="${side}"]`).addEventListener('click', (ev) => {
      const a = ev.target.closest('.pk-arrow');
      const d = ev.target.closest('[data-t]');
      if (!a && !d) return;
      click();
      if (a) {
        let n = st[side] + +a.dataset.d;
        const other = st[side === 'home' ? 'away' : 'home'];
        if (((n % N) + N) % N === other) n += +a.dataset.d; // skip over the opponent
        setTeam(side, n);
      } else setTeam(side, +d.dataset.t);
    });
  }

  const syncPace = () => { paceIn.value = st.pace; notePace.textContent = `${paceLabel(st.pace)} · ${st.pace}`; };
  paceIn.addEventListener('input', () => { st.pace = clampInt(paceIn.value, 0, 100, 50); syncPace(); });

  roomIn.addEventListener('input', updateLink);
  copyBtn.addEventListener('click', async () => {
    click();
    const url = inviteURL();
    let ok = false;
    try { await navigator.clipboard.writeText(url); ok = true; } catch {
      try {
        const ta = el('textarea'); ta.value = url; ta.style.cssText = 'position:fixed;opacity:0';
        document.body.appendChild(ta); ta.select(); ok = document.execCommand('copy'); ta.remove();
      } catch { ok = false; }
    }
    copyBtn.textContent = ok ? 'Copied' : 'Copy failed';
    copyBtn.classList.toggle('done', ok);
    clearTimeout(copyBtn._t);
    copyBtn._t = setTimeout(() => { copyBtn.textContent = 'Copy invite'; copyBtn.classList.remove('done'); }, 1600);
  });

  function join() {
    if (!visible || !onJoin) return;
    try { sfx?.init?.(); } catch { /* ignore */ }
    const name = nameIn.value.trim().slice(0, 14) || `Hooper${Math.floor(Math.random() * 900 + 100)}`;
    try { localStorage.setItem('hh-name', name); } catch { /* ignore */ }
    save(STORE, { v: 3, quarter: st.quarter, difficulty: st.difficulty, pace: st.pace, subs: st.subs, fatigue: st.fatigue, rules: st.rules, meter: st.meter, feedback: st.feedback });
    // presentation choices (hh-pres-v3 = {v, cam, pres, hud, audio}) ride along in the join prefs
    const p = load(PRES_STORE);
    const storedPrefs = p && p.v === 3 ? { reel: p.pres?.reel, scenes: p.pres?.scenes, clutter: p.hud?.clutter } : null;
    const out = lobbyOutput(st, { name, room: sanitizeRoom(roomIn.value), gfxNumeric, storedPrefs });
    const cb = onJoin;
    onJoin = null;
    hide();
    document.activeElement?.blur?.();
    cb(out);
  }
  playBtn.addEventListener('click', join);
  for (const inp of [nameIn, roomIn]) inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') join(); });
  // first interaction unlocks audio (user gesture)
  wrap.addEventListener('pointerdown', () => { try { sfx?.init?.(); } catch { /* ignore */ } }, { once: true });

  function show(defaults = {}, cb) {
    onJoin = typeof cb === 'function' ? cb : null;
    let storedName = '';
    try { storedName = localStorage.getItem('hh-name') || ''; } catch { /* ignore */ }
    gfxNumeric = typeof defaults.gfx === 'number';
    st = lobbyState(defaults, load(STORE), N);
    nameIn.value = defaults.name || storedName;
    roomIn.value = sanitizeRoom(defaults.room);
    updateLink();

    const qOpts = QUARTER_CHOICES.includes(st.quarter) ? QUARTER_CHOICES : [...QUARTER_CHOICES, st.quarter].sort((a, b) => a - b);
    const syncQ = seg('quarter', qOpts.map((s) => ({ v: s, label: `${+(s / 60).toFixed(1)}`, sub: 'min' })), (v) => { st.quarter = v; });
    const syncD = seg('difficulty', TIER_INFO.map((t, i) => ({ v: i, label: t.name, sub: t.sub })), (v) => { st.difficulty = v; noteDiff.textContent = TIER_INFO[v].note; });
    const autoSub = defaults.gfxAuto ? `→ ${PRESET_LABEL[defaults.gfxAuto] || defaults.gfxAuto}` : 'Detect';
    const syncG = seg('gfx', GFX_OPTS.map(([l, sub], i) => ({ v: i, label: l, sub: i === 0 ? autoSub : sub })), (v) => { st.gfx = v; });
    const syncF = seg('feedback', FEEDBACK_OPTS.map(([v, label, sub]) => ({ v, label, sub })), (v) => { st.feedback = v; });
    syncQ(st.quarter); syncD(st.difficulty); syncG(st.gfx); syncF(st.feedback);
    noteDiff.textContent = TIER_INFO[st.difficulty].note;
    syncPace();
    sw('lock', 'Lock to my player', (on) => (on ? 'You stay on the same body all game' : 'Off: control follows your passes on offense'), () => st.lock, (v) => { st.lock = v; })();
    sw('subs', 'Auto subs', (on) => (on ? 'The bench rotates tired players in' : 'Off: starters play unless you sub'), () => st.subs, (v) => { st.subs = v; })();
    sw('fatigue', 'Fatigue', (on) => (on ? 'Energy drains over the game' : 'Off: energy never runs down'), () => st.fatigue, (v) => { st.fatigue = v; })();
    chips('rules', RULES, () => st.rules)();
    chips('meter', METER_KEYS, () => st.meter, true)();
    renderPicker('home'); renderPicker('away');
    rebuildTeamSeg();

    visible = true;
    wrap.classList.remove('hidden', 'out');
    wrap.getBoundingClientRect(); // commit initial state before animating
    wrap.classList.add('in');
    if (!nameIn.value) setTimeout(() => { if (visible) nameIn.focus(); }, 60);
  }

  function hide() {
    if (!visible) return;
    visible = false;
    wrap.classList.remove('in');
    wrap.classList.add('out');
    setTimeout(() => { if (!visible) wrap.classList.add('hidden'); }, 260);
  }

  function refreshOvr() { if (visible && st) { renderPicker('home'); renderPicker('away'); } }

  return { show, hide, refreshOvr, get visible() { return visible; }, get state() { return st; }, el: wrap };
}
