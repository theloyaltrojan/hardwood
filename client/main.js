// Hardwood Heat v3 — client renderer entry point (package K: integration glue, V3_DESIGN §6 WP-K).
// Owns <div id="game">: rendering, netcode (prediction/interpolation), input, cameras.
// Every module below is driven through its contract API (§5.8); this file holds no gameplay rules.
// The DOM HUD lives in ./ui/hud.js.
import * as THREE from 'three';
import * as C from '/shared/constants.js';
import createHud from './ui/hud.js';
import Sfx from './audio.js';
import { K, clamp, lerp, lerpAngle, pstateOf, bstateOf, attackX, warnOnce, decodeRow, v2ActionOf, shotFrames } from './world/util.js';
import { loadAssets, loadExtPack } from './world/assets.js';
import { Gfx, normalizePreset, PRESETS } from './world/gfx.js';
import { detectDevice } from './world/device.js';
import { Arena } from './world/arena.js';
import { Crowd } from './world/crowd.js';
import { PlayerFactory } from './world/players.js';
import { CameraDirector } from './world/cameras.js';
import { Net } from './world/net.js';
import { Predictor, ShotMeter } from './world/predict.js';
import { Input } from './world/input.js';
import { ReplayDirector } from './world/replay.js';
import { CourtMarks } from './world/courtmarks.js';

const FLAG = C.FLAG || {};
const ANIM_KEYS = C.ANIM_KEYS || K.ANIM_KEYS || ['none'];
// ANIM key index → ideal release time (ms) of the shot it plays (SHOTS, R8), for the Deck's shot-hold mapping.
const SHOT_IDEAL = (() => {
  const m = new Map();
  const S = C.SHOTS || {};
  for (const k of Object.keys(S)) {
    const i = ANIM_KEYS.indexOf(S[k].animKey);
    if (i > 0 && !m.has(i)) m.set(i, S[k].ideal);
  }
  return m;
})();
const FT_IDEAL = (C.GP && C.GP.FT && C.GP.FT.IDEAL) || 600;
const LOD_PX = { A: 140, B: 50 };           // ANIM §11 projected player height thresholds
const LOD_RULES = {                          // extra A slots / B rule per preset (ANIM §11)
  lite: { extraA: 0, b: 0 },
  low: { extraA: 1, b: 3 },
  medium: { extraA: 2, b: Infinity },
  high: { extraA: 2, b: Infinity },
};
// D-pad / F1–F4 bench calls (CA-5): one defensive call per direction, sent as {t:'coach'}.
// Tag bits in pad order (icon1..icon4 → Tag glyph 0..3) for the CourtMarks press flash.
const PAD = C.PAD || {};
const TAG_BITS = [PAD.icon1, PAD.icon2, PAD.icon3, PAD.icon4].map((b) => b | 0);
const BENCH_CALLS = {
  up: { msg: { press: 'press' }, label: 'Pressure up' },
  down: { msg: { press: 'sag' }, label: 'Sag off' },
  left: { msg: { help: 'stay' }, label: 'Stay home' },
  right: { msg: { cover: 'show' }, label: 'Show on screens' },
};

// ------------------------------------------------------------------ core objects
const gfx = new Gfx(document.getElementById('game'));
const { scene, camera } = gfx;
const sfx = new Sfx();
const hud = createHud({ TEAMS: K.TEAMS, sfx });
const cams = new CameraDirector(camera, { dip: (ms) => hud.dip(ms) });
// CourtMarks (Footprint Marker, Burst pips, Gas arc, Pressure ring, Assignment Pointer, Tag glyphs;
// CAM §7, CA-9). The camera director drives them after the final pose each frame (ctx.marks) and
// forwards events to them. Replaces the v2 yellow "me" ring.
let marks = null;
try { marks = new CourtMarks(scene, gfx); cams.attachMarks(marks); } catch (err) { marks = null; warnOnce('courtmarks', 'CourtMarks unavailable', err); }
const predictor = new Predictor();
const pred = predictor.p;
const meter = new ShotMeter();
const players = new Map();      // id -> PlayerView
const rosterById = new Map();   // id -> roster entry
const statsByPid = new Map();   // pid -> points (stats are keyed by pid, §5.5)
const bodies = new Map();       // id -> {x,y,z,height} for the HUD
const shotIdealById = new Map(); // id -> ideal ms from the newest shotstart event
let teams = [0, 1];
let world = null;               // { arena, crowd, assets, factories, factory } once assets are loaded
let seq = 0;
let joined = false;
let tipAt = null;               // performance.now() of the first live-play snapshot (anims_ext timing)
let lastSkipSent = -1e9;
const ft = { shooter: null, shot: false, shotAt: 0 };
let lastBuzzerAt = -1e9;
let lastScoreAt = -1e9;
let replayShown = false;
const perf = makePerf(['frame', 'input', 'world', 'cams', 'hud', 'render']);

const net = new Net({
  onWelcome(m) {
    predictor.reset(m.you ?? null);
    predictor.setSettings(m.settings);
    if (m.prefs) predictor.setPrefs(m.prefs);
    const r = rosterById.get(m.you);
    if (r) predictor.setRatings(r.ratings, r.side, r);
    if (net.roster) predictor.setRoster(net.roster.players);
    meter.reset();
    auto.on = false;
    if (m.settings) teams = [m.settings.home ?? teams[0], m.settings.away ?? teams[1]];
    hud.setRoom(m.room, m.you ?? null);
    if (m.you == null) hud.toast('SPECTATING', 'All seats taken — watching live', '#94a3b8');
    try {
      // keep the other flags (&chromebook, a still-active &gfx override) so a reload tests the same thing
      const q = new URLSearchParams(location.search);
      q.set('room', m.room);
      if (sfx.muted) q.set('mute', ''); else q.delete('mute');
      if (!urlGfx) q.delete('gfx');
      history.replaceState(null, '', `?${q.toString().replace(/=(?=&|$)/g, '')}`);
    } catch { /* sandboxed */ }
  },
  onControl(m) {
    predictor.reset(m.you ?? null);
    if (net.settings) predictor.setSettings(net.settings);
    const r = rosterById.get(m.you);
    if (r) predictor.setRatings(r.ratings, r.side, r);
    if (net.roster) predictor.setRoster(net.roster.players);
    meter.reset();
    auto.on = false;
    hud.setRoom(net.room, m.you ?? null);
  },
  onRoster(m) {
    applyRoster(m);
    hud.setRoster(m);
    if (Array.isArray(m.bench)) hud.setBench(m.bench);
  },
  onStats(m) {
    if (m.players) for (const pid in m.players) statsByPid.set(+pid, (m.players[pid] || [])[0] || 0);
    hud.setStats(m);
  },
  onPing(ms) { hud.setPing(ms); },
  onSnapshot(s) { onSnapshot(s); },
  onRawEvent(e) { onRawEvent(e); },
  onClose() { hud.toast('DISCONNECTED', 'Refresh the page to rejoin', '#ef4444'); },
});
const replay = new ReplayDirector(net);

const input = new Input({
  camera() { hud.setCamLabel(cams.cycle()); },
  gfx() {
    // G = explicit choice: leave auto mode (and any ?gfx= override) and remember it
    setGfxMode(PRESETS[(PRESETS.indexOf(gfx.preset) + 1) % PRESETS.length], true);
    gfx.setPreset(gfxMode);
  },
  // Escape, or any gameplay press: skip the replay on screen, and vote to skip a server hold
  // (timeout, pregame, halftime) — the server ends it once every human has voted (B Skip Vote).
  skip(escape) {
    if (replay.stop()) return;
    const s = net.latest;
    if (!s || net.me == null) return;
    const holding = (+s.hd || 0) > 0 || s.ph === 'pregame' || s.ph === 'timeout';
    const now = performance.now();
    if (holding && (escape || now - lastSkipSent > 600)) { lastSkipSent = now; net.send({ t: 'skip' }); }
  },
  timeout() { if (net.me != null) net.send({ t: 'timeout' }); },
  panel() { hud.toggleHelp(); },
  bench(dir) {
    const call = BENCH_CALLS[dir];
    if (!call || net.me == null) return;
    net.send({ t: 'coach', ...call.msg });
    hud.playCall(call.label);
  },
  boxScore(on) { hud.showBoxScore(!!on); },
});
input.keyCatch = true; // framesDue scheduling in frame() (GP T17 key catch)

// Graphics mode:
// - 'auto': device detection picks the start preset (Chromebooks → lite) and the frame-rate
//   watchdog in gfx.js adjusts it in the background. Where the watchdog settles is remembered per
//   GPU (prefs.gfxAuto) and used as the next start if lower than detection; it can still step up.
// - an explicit pick (lobby or G) is persisted as prefs.gfxMode and never adjusted.
// - ?gfx=<preset> is a session-only test override: never persisted unless the user changes it.
gfx.onPresetChange = (name, watchdog) => {
  const why = watchdog ? 'auto · frame rate'
    : gfxMode === 'auto' ? `auto · ${device.reason}${name === autoStart && autoStart !== device.preset ? ' · last session' : ''}` : '';
  hud.setGfxLabel(`Graphics: ${name}${why ? ` (${why})` : ''}`);
  try { hud.setPreset(name); } catch (err) { warnOnce('hud.setPreset', 'hud.setPreset threw', err); }
  syncPlayerModels();
  maybeLoadExt();
};
gfx.onWatchdogSettle = (name) => {
  if (gfxMode === 'auto') savePrefs({ gfxAuto: { gpu: device.gpu, preset: name } });
};
function setGfxMode(mode, persist) {
  gfxMode = mode;
  gfx.autoMode = mode === 'auto';
  if (persist) { urlGfx = null; savePrefs({ gfxMode: mode }); }
}
function savePrefs(patch) {
  try { localStorage.setItem('hh-prefs', JSON.stringify({ ...JSON.parse(localStorage.getItem('hh-prefs') || '{}'), ...patch })); } catch { /* private mode */ }
}

// Presentation settings (hh-pres-v3): camera settings go to the director, seat prefs to the server.
// The release-meter toggles per shot family (CA-7) reach the server too: a hidden meter widens the
// Pocket by 10 % there. Footprint options (if the panel carries them) go to CourtMarks.
function prefsMsg(p) {
  const h = (p && p.hud) || {};
  return { t: 'prefs', clutter: h.clutter, feedback: h.feedback, meter: h.meter, reel: p && p.pres && p.pres.reel, scenes: p && p.pres && p.pres.scenes };
}
function applyMarkOptions(p) {
  const o = p && (p.marks || (p.pres && p.pres.marks));
  if (marks && o && typeof o === 'object') { try { marks.setOptions(o); } catch (err) { warnOnce('marks.setOptions', 'footprint options rejected', err); } }
}
hud.onPresentation((p) => {
  if (p && p.cam && Object.keys(p.cam).length) { try { cams.setSettings(p.cam); hud.setCamLabel(cams.label); } catch (err) { warnOnce('cams.setSettings', 'camera settings rejected', err); } }
  applyMarkOptions(p);
  if (net.me != null && p) net.send(prefsMsg(p));
});
{
  const p = hud.presentation;
  if (p && p.cam && Object.keys(p.cam).length) { try { cams.setSettings(p.cam); } catch (err) { warnOnce('cams.setSettings', 'camera settings rejected', err); } }
  applyMarkOptions(p);
}


// ------------------------------------------------------------------ lobby + assets
// Lite/Low presets render the low-poly player (player_lod.glb) driven by player.glb's skeleton:
// both files share bone names, and the Motion Deck samples the v3 packs (anims_core/anims_ext +
// anims.json) by bone name. One factory per source is cached, and existing players are rebuilt
// whenever a preset change flips the LOD choice. Both factories share one ClipBank.
PlayerFactory.noAutoLoad = true; // assets.js loads the packs (X-CLI-1)
function factoryFor(w) {
  const a = w.assets;
  const lod = !!(gfx.cfg.lod && a.playerLod && a.player);
  const key = lod ? 'lod' : 'full';
  if (!w.factories[key]) {
    const src = lod ? { scene: a.playerLod.scene, animations: a.player.animations } : a.player;
    const f = new PlayerFactory(src, a.animsCore ? [a.animsCore] : null, a.anims);
    if (w.ext) f.addPack(w.ext);
    w.factories[key] = f;
  }
  return w.factories[key];
}
function syncPlayerModels() {
  if (!world) return;
  const f = factoryFor(world);
  if (f === world.factory) return;
  world.factory = f;
  for (const [id, v] of players) {
    const nv = f.create(scene, rosterById.get(id) || v.info, teams);
    nv.adopt(v);
    v.dispose();
    players.set(id, nv);
    hookView(nv);
  }
}
// anims_ext.glb (ANIM §11): medium/high before tip-off, low at tip-off, Lite 15 s after tip-off.
function maybeLoadExt() {
  if (!world || world.extReq || !world.assets.anims) return;
  const p = normalizePreset(gfx.preset);
  const now = performance.now();
  const ready = p === 'medium' || p === 'high' ? true
    : p === 'low' ? tipAt !== null
      : tipAt !== null && now - tipAt >= 15000;
  if (!ready) return;
  world.extReq = true;
  loadExtPack(world.assets.anims, p === 'lite').then((g) => {
    if (!g) return;
    world.ext = g;
    for (const f of Object.values(world.factories)) f.addPack(g);
  });
}
const prefs = (() => { try { return JSON.parse(localStorage.getItem('hh-prefs') || '{}'); } catch { return {}; } })();
const params = new URLSearchParams(location.search);
const device = detectDevice(gfx.renderer, params);
let urlGfx = params.get('gfx') ? normalizePreset(params.get('gfx')) : null;
let gfxMode = urlGfx || (prefs.gfxMode && prefs.gfxMode !== 'auto' ? normalizePreset(prefs.gfxMode) : 'auto');
// auto start: device detection, or lower if the watchdog settled lower last time on this GPU
const autoStart = (() => {
  const s = prefs.gfxAuto;
  if (!s || s.gpu !== device.gpu || !PRESETS.includes(s.preset)) return device.preset;
  return PRESETS[Math.min(PRESETS.indexOf(s.preset), PRESETS.indexOf(device.preset))];
})();
const wantedPreset = () => (gfxMode === 'auto' ? autoStart : gfxMode);
gfx.autoMode = gfxMode === 'auto';
gfx.autoCeil = device.preset;
console.info('[hardwood-heat] device:', device.chromeOS ? 'Chromebook' : 'computer', `· GPU "${device.gpu}" · ${device.mem ?? '?'} GB · ${device.cores ?? '?'} threads → ${device.preset}${autoStart !== device.preset ? ` (auto starts at ${autoStart} from last session)` : ''}${urlGfx ? ` · ?gfx=${urlGfx} override` : ''}`);
gfx.setPreset(wantedPreset());
hud.setCamLabel(cams.label);

const assetsReady = loadAssets().then((assets) => {
  const arena = new Arena(gfx, assets);
  const crowd = new Crowd(gfx, { crowd: assets.crowd, spots: assets.spots });
  crowd.setFraction(gfx.cfg.crowd);
  world = { arena, crowd, assets, factories: {}, factory: null, ext: null, extReq: false };
  world.factory = factoryFor(world);
  arena.setTeams(teams); crowd.setTeams(teams);
  gfx.setPreset(gfx.preset); // recompile materials with the final light setup
  maybeLoadExt();
  return world;
});

hud.showLobby({
  name: prefs.name || '',
  room: params.get('room') || prefs.room || 'main',
  team: prefs.team ?? 'auto',
  lock: !!prefs.lock,
  home: prefs.home ?? 0,
  away: prefs.away ?? 1,
  quarter: prefs.quarter ?? (C.QUARTER_SECONDS || 300),
  difficulty: prefs.difficulty ?? (C.DEFAULT_TIER ?? 2),
  gfx: gfxMode,
  gfxAuto: autoStart,
  gfxReason: device.reason,
}, async (o) => {
  try { sfx.init(); } catch (err) { warnOnce('sfx', 'audio init failed', err); }
  const name = String(o.name || '').trim() || `Hooper${Math.floor(Math.random() * 900 + 100)}`;
  const room = String(o.room || '').trim() || 'main';
  const team = o.team === 0 || o.team === 1 || o.team === '0' || o.team === '1' ? +o.team : 'auto';
  // full v3 room settings from the lobby (pace, subs, fatigue, rules ride along); difficulty is the
  // Mindset tier 0..5 (R1); quarter defaults to 5:00 (R24)
  const src = o.settings && typeof o.settings === 'object' ? o.settings : o;
  const settings = {
    ...src,
    home: +src.home || 0,
    away: src.away === undefined ? 1 : +src.away,
    quarter: +src.quarter || (C.QUARTER_SECONDS || 300),
    difficulty: clamp(Math.round(+(src.difficulty ?? C.DEFAULT_TIER ?? 2) || 0), 0, 5),
  };
  const wasAuto = gfxMode === 'auto';
  if (o.gfx !== undefined) {
    const chosen = o.gfx === 'auto' ? 'auto' : normalizePreset(o.gfx);
    // the lobby pre-selects the ?gfx= override; only a different pick is the user's own choice
    setGfxMode(chosen, !(urlGfx && chosen === urlGfx));
  }
  savePrefs({ name, room, team, lock: !!o.lock, home: settings.home, away: settings.away, quarter: settings.quarter, difficulty: settings.difficulty });
  // auto → auto keeps whatever the watchdog already settled on while the lobby was open
  if (!(wasAuto && gfxMode === 'auto')) gfx.setPreset(wantedPreset());
  document.activeElement?.blur?.();
  await assetsReady;
  syncPlayerModels(); // model detail follows the final preset
  joined = true;
  const join = { t: 'join', name, room, team, lock: !!o.lock, settings };
  // seat prefs: the lobby's, plus the Presentation meter / feedback choice unless the lobby set them
  const pm = prefsMsg(hud.presentation);
  const jp = { ...(o.prefs && typeof o.prefs === 'object' ? o.prefs : {}) };
  for (const k of ['meter', 'feedback', 'clutter']) if (jp[k] === undefined && pm[k] !== undefined) jp[k] = pm[k];
  if (Object.keys(jp).length) { join.prefs = jp; predictor.setPrefs(jp); }
  net.connect(join);
});

// ------------------------------------------------------------------ roster
function applyRoster(m) {
  if (Array.isArray(m.teams) && m.teams.length >= 2) teams = [+m.teams[0], +m.teams[1]];
  if (world) { world.arena.setTeams(teams); world.crowd.setTeams(teams); }
  const seen = new Set();
  for (const info of m.players || []) {
    if (info.side === undefined && info.team !== undefined) info.side = info.team; // tolerate v1-style rosters
    seen.add(info.id);
    rosterById.set(info.id, info);
    if (info.id === net.me) predictor.setRatings(info.ratings, info.side, info);
    let v = players.get(info.id);
    if (!v && world) { v = world.factory.create(scene, info, teams); players.set(info.id, v); hookView(v); }
    else if (v) v.applyInfo(info, teams);
  }
  predictor.setRoster(m.players);
  for (const [id, v] of players) if (!seen.has(id)) { v.dispose(); players.delete(id); rosterById.delete(id); bodies.delete(id); }
}
function ptsOf(id) {
  const r = rosterById.get(id);
  return statsByPid.get(r && r.pid != null ? r.pid : id) || 0;
}

// Footstrike squeaks (X-CLI-4): a shoe squeaks on the foot-down of a hard cut (server plant flag,
// a stop from speed, or a sharp heading change), within earshot of the camera.
function hookView(v) {
  v.onFootstrike = () => {
    if (!v.cutT || v.cutT <= 0 || (v.sqT || 0) > 0 || replayShown) return;
    const d = camera.position.distanceTo(v.root.position);
    if (d > 24) return;
    v.sqT = 0.55; v.cutT = 0;
    sfx.squeak();
  };
}

// ------------------------------------------------------------------ snapshots / raw events
// Decoded player rows of a snapshot (net.js decodes on arrival; replays/other sources decode here).
function rowsOf(s) { if (!s.rows) s.rows = (s.p || []).map((r) => decodeRow(r)); return s.rows; }
function myEntry(s) { return net.me ? rowsOf(s).find((r) => r.id === net.me) : null; }

function onSnapshot(s) {
  predictor.reconcile(s);
  if (tipAt === null && s.ph === 'play') tipAt = performance.now();
  const e = myEntry(s);
  if (e) {
    const lastSeq = e.lastSeq | 0;
    let pendingHeld = 0;
    for (const i of predictor.pending) if (i.shoot) pendingHeld++;
    const holding = predictor.pending.length ? predictor.pending[predictor.pending.length - 1].shoot : false;
    const st = pstateOf(e.pstate);
    meter.onServer(st, shotFrames(e.shotMs), lastSeq, pendingHeld, holding, ft.shooter === net.me || st === 'ft');
  }
  if (s.ph !== 'ft') { ft.shooter = null; ft.shot = false; }
  else if (ft.shooter == null && bstateOf(s.b[3]) === 'held') ft.shooter = s.b[4];
  else if (ft.shot && bstateOf(s.b[3]) === 'held' && s.b[4] === ft.shooter && performance.now() - ft.shotAt > 1200) ft.shot = false; // next attempt
}

// Raw (undelayed) events: our own timing feedback must be instant; everything else waits for the
// interpolation delay (handleEvent).
function onRawEvent(e) {
  predictor.onEvent(e);
  const mine = net.me != null && e.id === net.me;
  if (e.k === 'release' && mine) {
    meter.onRelease(e);
    if (e.ft) { ft.shot = true; ft.shotAt = performance.now(); }
  }
  // Release Bar / Release Report / Splash (H): the seat's own shotstart, release and burst land
  // without the interpolation delay (hud.rawEvent dedupes against the delayed copies)
  if (mine && (e.k === 'shotstart' || e.k === 'release' || e.k === 'burst')) {
    try { hud.rawEvent(e); } catch (err) { warnOnce('hud.rawEvent', 'hud.rawEvent threw', err); }
  }
  if (e.k === 'autopilot' && mine) setAutopilot(!!e.on, 'server');
  if (e.k === 'shotstart' && e.id != null && Number.isFinite(+e.ideal)) shotIdealById.set(e.id, +e.ideal);
  if (e.k === 'ftstart') { ft.shooter = e.id; ft.shot = false; }
  // scorer's points before this basket: stats lag the event, the jumbotron adds e.pts on top
  if (e.k === 'score' && e.by != null) e.ptsBefore = ptsOf(e.by);
}

// ------------------------------------------------------------------ idle-seat autopilot
// The server hands an idle seat to the Sideline Mind (seat-only {k:'autopilot', id, on}). While it
// drives, our own body is drawn from the snapshots like everyone else's (our rest frames would only
// mispredict it), and the first real input hands it back on that frame with no position change —
// we switch back to the Predictor optimistically on that frame; the server's on:false confirms.
const auto = { on: false, since: 0, handBackSeq: 0 };
function setAutopilot(on, why) {
  if (on === auto.on) return;
  auto.on = on;
  auto.since = performance.now();
  if (on) {
    auto.handBackSeq = 0;
    try { hud.toast('AUTOPILOT', 'Move or press any button to take over', '#94a3b8'); } catch { /* HUD optional */ }
  } else if (why === 'input') auto.handBackSeq = seq;
}
const PAD_MASK = C.PAD_MASK || 0x3fff;
const restFrame = (inp) => ((inp.bits | 0) & PAD_MASK) === 0 && Math.abs(inp.mx || 0) < 0.05 && Math.abs(inp.mz || 0) < 0.05
  && Math.abs(inp.rx || 0) < 0.05 && Math.abs(inp.rz || 0) < 0.05;

// ------------------------------------------------------------------ input (fixed 60 Hz)
let prevBits = 0;
function inputStep() {
  if (!net.open || net.me == null) return;
  const inp = input.read(cams.inputBasis(input.stickHeld));
  inp.seq = ++seq;
  const msg = { t: 'in', s: inp.seq, mx: inp.mx, mz: inp.mz, rx: inp.rx || 0, rz: inp.rz || 0, b: inp.bits };
  if (inp.e && inp.e.length) msg.e = inp.e;
  if (inp.eu && inp.eu.length) msg.eu = inp.eu;
  // digital Handle Stick (keyboard): the server's recognizer reads the stick the way the Predictor
  // does (move on the key's own frame), so a keyboard flick never mispredicts
  if (inp.kd) msg.kd = 1;
  net.send(msg);
  // a real input while on autopilot takes the seat back (unless the bot is mid timed shot: the
  // server finishes it first and then confirms with autopilot on:false)
  if (auto.on && !restFrame(inp) && !(pred.state === 'shoot' || pred.state === 'ft')) setAutopilot(false, 'input');
  // Tag glyph flash on a Tag press (digits / RB + face button)
  const bits = inp.bits | 0;
  if (marks) for (let i = 0; i < 4; i++) if (TAG_BITS[i] && (bits & TAG_BITS[i]) && !(prevBits & TAG_BITS[i])) marks.pulse('tag', i);
  prevBits = bits;
  if (predictor.v3) {
    // Feel Core: the Predictor starts jumpers, fakes and FT Line Routines on the input frame and its
    // ReleaseTimer drives the Release Bar (hudCtx.release); no v2 meter gating
    predictor.step(inp);
    return;
  }
  // v2 server fallback: the frame-counted meter, gated on the body before this frame's press
  const ph = net.latest ? net.latest.ph : 'pregame';
  const canShoot = ph === 'play' && pred.ready && pred.hasBall && pred.state === 'free' && predictor.pressStartsTimed(inp);
  const canFt = ph === 'ft' && ft.shooter === net.me && !ft.shot;
  predictor.step(inp);
  meter.onInputFrame(inp, { canShoot, canFt });
}

// ------------------------------------------------------------------ delayed events
const lookup = { info: (id) => rosterById.get(id), pts: (id) => ptsOf(id) };
const tmpFocus = new THREE.Vector3();

function sideOf(id) { const r = rosterById.get(id); return r ? r.side : null; }

function handleEvent({ e, k }, now) {
  try { hud.event(e); } catch (err) { warnOnce('hud.event', 'hud.event threw', err); }
  // set → release on the Deck from the real release (GP.SHOT.FLIGHT_LAG to the ball), in step with
  // the interpolated body. Our own predicted shot reads the ReleaseTimer instead.
  if (e.k === 'release' && e.id != null && !(e.id === net.me && !auto.on && pred.ready)) {
    const v = players.get(e.id);
    if (v && typeof v.release === 'function') { try { v.release(); } catch (err) { warnOnce('view.release', 'view.release threw', err); } }
  }
  try { cams.onEvent(e, sideOf); } catch (err) { warnOnce('cams.onEvent', 'cams.onEvent threw', err); }
  if (!world) return;
  const { arena, crowd } = world;
  arena.onEvent(e, lookup);
  crowd.onEvent(e, sideOf);
  switch (e.k) {
    case 'score': lastScoreAt = now; break;
    case 'buzzer': {
      lastBuzzerAt = now;
      // End-of-period replay of a buzzer-beater: the period is over, so it never covers live play
      // (live-play replays are gone, CAM §14.4; the Rewind Reel replaces them in a later wave).
      if (now - lastScoreAt < 3200) {
        const s = net.latest;
        const side = s && s.s ? (s.s[0] >= s.s[1] ? 0 : 1) : 0;
        tmpFocus.set(Math.sign(attackX(side)) * (K.RIM.X - 0.6), 2.0, 0);
        replay.request(now, k, tmpFocus, 'buzzer');
      }
      break;
    }
  }
}

// ------------------------------------------------------------------ world update
const ballPos = new THREE.Vector3(0, 1, 0);
const ballPrev = new THREE.Vector3(0, 1, 0);
const ballErr = new THREE.Vector3();
const ballTarget = new THREE.Vector3();
const lookTmp = new THREE.Vector3();
const rimTmp = new THREE.Vector3();
const axis = new THREE.Vector3();
const mvec = new THREE.Vector3();
const footTmp = new THREE.Vector3();
let ballSrc = '';
let ballSpin = 0;
const lastSpinAxis = new THREE.Vector3(1, 0, 0);
const SHOT_ACTIONS = new Set(['jumpshot', 'layup', 'dunk', 'alleyoop', 'freethrow', 'eurostep']);
const RIMS = [0, 1].map((side) => Object.freeze({ x: attackX(side), y: K.RIM.Y, z: 0 })); // attacked rim per side
const contacts = [];             // arena.updateContacts bodies (reused objects)
const tierOf = new Map();        // id -> 'A'|'B'|'C'
const lodTmp = [];

// ea/eb = decoded rows (ROW keys). Same clip on both sides (animKey and animSeq) → animU lerps.
function entryLerp(ea, eb, t) {
  const near = t < 0.5 ? ea : eb;
  const same = ea.animKey === eb.animKey && ea.animSeq === eb.animSeq && (eb.animU || 0) >= (ea.animU || 0);
  return {
    x: lerp(ea.x, eb.x, t), z: lerp(ea.z, eb.z, t), y: lerp(ea.y, eb.y, t),
    vx: lerp(ea.vx, eb.vx, t), vz: lerp(ea.vz, eb.vz, t),
    facing: lerpAngle(ea.facing, eb.facing, t),
    pstate: pstateOf(near.pstate),
    stamina: near.gas,
    shotMs: near.shotMs || 0,
    shootHold: shotFrames(near.shotMs),
    actionU: same ? lerp(ea.animU || 0, eb.animU || 0, t) : near.animU || 0,
    action: v2ActionOf(near.animKey),
    animKey: near.animKey, animSeq: near.animSeq, flags: near.flags,
  };
}

// Animation LOD tier per player from the projected height (ANIM §11, X-CLI-3). The local player and
// the ball handler are always A; the preset grants extra A slots (A-eligible > 140 px, nearest
// first) and B slots (on-screen ≥ 50 px, nearest first); everyone else is C.
const projTmp = new THREE.Vector3();
function assignTiers(near, isReplay) {
  const rule = LOD_RULES[normalizePreset(gfx.preset)] || LOD_RULES.high;
  const owner = bstateOf(near.b[3]) === 'held' ? near.b[4] : null;
  const fpx = innerHeight / (2 * Math.tan((camera.fov * Math.PI) / 360));
  lodTmp.length = 0;
  for (const [id, v] of players) {
    const h = v.height || 2;
    projTmp.set(v.x, Math.max(0, v.y) + h * 0.5, v.z).project(camera);
    const on = projTmp.z > -1 && projTmp.z < 1 && Math.abs(projTmp.x) < 1.1 && Math.abs(projTmp.y) < 1.1;
    const d = Math.max(0.5, camera.position.distanceTo(v.root.position));
    lodTmp.push({ id, d, px: on ? (h / d) * fpx : 0 });
  }
  lodTmp.sort((a, b) => a.d - b.d);
  let extraA = rule.extraA, bLeft = rule.b;
  for (const o of lodTmp) {
    let t = 'C';
    if ((!isReplay && o.id === net.me) || o.id === owner) t = 'A';
    else if (extraA > 0 && o.px > LOD_PX.A) { t = 'A'; extraA--; }
    else if (bLeft > 0 && o.px >= LOD_PX.B) { t = 'B'; bLeft--; }
    tierOf.set(o.id, t);
  }
}

function updateWorld(smp, dt, animDt, isReplay) {
  const { a, b, t } = smp;
  const near = t < 0.5 ? a : b;
  const bst = bstateOf(near.b[3]);
  const owner = near.b[4];
  const ownerSide = sideOf(owner);
  const ph = near.ph;
  const camPos = camera.position;
  let meView = null;
  assignTiers(near, isReplay);

  const ra = rowsOf(a), rb = rowsOf(b);
  let nc = 0;
  for (let j = 0; j < ra.length; j++) {
    const ea = ra[j];
    const eb = rb[j] && rb[j].id === ea.id ? rb[j] : rb.find((r) => r.id === ea.id) || ea;
    const id = ea.id;
    const v = players.get(id);
    if (!v) continue;
    const info = v.info;
    const st = entryLerp(ea, eb, t);
    let { x, z, y, vx, vz } = st;
    let speed = Math.hypot(vx, vz);
    let facing = st.facing;
    let shotMs = st.shotMs;
    let predKey = null, predSeq = null;
    let flags = st.flags;
    let ballHand = null, release = null;
    // own body: the Predictor's, unless the seat is on autopilot (then the snapshots, like any bot)
    const isMe = !isReplay && id === net.me && pred.ready && !auto.on;
    if (isMe) {
      meView = v;
      // own body from the Predictor (GP §17.4): position, velocity, height and facing are the
      // shared sim's, on the input frame; the Predictor owns facing (stance, hip turn, shots)
      const usePred = !pred.serverDriven;
      const src = usePred ? 'pred' : 'server';
      if (usePred) {
        x = pred.x + predictor.err.x; z = pred.z + predictor.err.z;
        vx = pred.vx; vz = pred.vz;
        speed = Math.hypot(vx, vz);
        facing = pred.facing;
        if (pred.y > 1e-3 || y > 1e-3) y = pred.y;
        // loco flags (plant, burst, stance, hip turn) from the same sim, on the input frame: the
        // Deck's plant-cut starts on the predicted plant, not on the server echo ~8 frames later
        // (ANIM T6 plant ≤ 2 frames); the other bits are the server's (Predictor.serverFlags)
        flags = pred.flags;
      }
      if (pred.shot) shotMs = pred.shotMs;
      // Release input for the Deck's shot mapping (R8): the ReleaseTimer view (.active = West held)
      release = relView;
      // ball hand on the input frame (the Handle Stick's hand swap is predicted with the move)
      if (pred.hasBall && usePred) ballHand = pred.hand === 'L' ? 'l' : pred.hand === 'R' ? 'r' : null;
      // Deck anticipation (X-CLI-2): a predicted press starts its clip this frame; the server echo
      // is adopted within 300 ms, or the Deck switches to what the server actually did
      const act = predictor.actState;
      if (act && act.local && act.key) { predKey = act.key; predSeq = act.seq; }
      if (v.src && v.src !== src) v.srcOff = { x: v.x - x, z: v.z - z }; // pred <-> server hand-off: glide, don't pop
      v.src = src;
      if (v.srcOff) {
        const kk = Math.exp(-10 * dt);
        v.srcOff.x *= kk; v.srcOff.z *= kk;
        x += v.srcOff.x; z += v.srcOff.z;
      }
    } else if (v.src) { v.src = null; v.srcOff = null; }
    const hasBall = bst === 'held' && owner === id;
    const defending = (ph === 'play') && bst === 'held' && ownerSide !== null && ownerSide !== info.side;
    // head target: the rim while shooting, the ball otherwise
    let look = ballPos;
    if (st.pstate === 'shoot' || st.pstate === 'ft' || SHOT_ACTIONS.has(st.action) || (hasBall && st.pstate !== 'free')) {
      rimTmp.set(attackX(info.side), K.RIM.Y, 0);
      look = rimTmp;
    } else if (hasBall) {
      lookTmp.set(attackX(info.side), 1.6, 0);
      look = lookTmp;
    }
    const shotIdeal = st.pstate === 'ft' ? FT_IDEAL : shotIdealById.get(id) || SHOT_IDEAL.get(st.animKey | 0) || 0;
    // cut detection for footstrike squeaks
    v.sqT = (v.sqT || 0) - dt;
    v.cutT = Math.max(0, (v.cutT || 0) - dt);
    if ((flags & FLAG.plant) && speed > 1.5) v.cutT = 0.35;
    else if (v.pvx !== undefined && speed > 3) {
      const pv = Math.hypot(v.pvx, v.pvz);
      if (pv > 3 && (vx * v.pvx + vz * v.pvz) / (speed * pv) < 0.86) v.cutT = 0.35;
    }
    v.pvx = vx; v.pvz = vz;
    v.update(animDt, {
      x, y, z, facing, pstate: st.pstate, action: st.action, actionU: st.actionU, speed,
      vx, vz, hasBall, defending, shootHold: shotFrames(shotMs), shotMs, shotIdeal, look,
      animKey: st.animKey, animSeq: st.animSeq, animU: st.actionU, flags,
      ph, stamina: st.stamina, tier: tierOf.get(id) || 'B',
      local: isMe, predKey, predSeq, live: !isReplay && ph === 'play',
      rim: RIMS[info.side === 1 ? 1 : 0],
      ...(isMe ? { release, ballHand } : null),
    });
    // court sounds
    if (!isReplay && v.bounced && hasBall) sfx.bounce(clamp(7 / Math.max(1, camPos.distanceTo(v.root.position)), 0.05, 0.6));
    let body = bodies.get(id);
    if (!body) { body = { x: 0, y: 0, z: 0, height: 2 }; bodies.set(id, body); }
    body.x = v.x; body.y = Math.max(0, y); body.z = v.z; body.height = v.height || +info.height || 2;
    // contact shadows (arena.updateContacts): body + feet from the posed skeleton
    let c = contacts[nc];
    if (!c) { c = { x: 0, y: 0, z: 0, facing: 0, feet: [{ x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 0 }] }; contacts[nc] = c; }
    nc++;
    c.x = v.x; c.y = Math.max(0, v.y); c.z = v.z; c.facing = v.facing;
    for (let f = 0; f < 2; f++) {
      v.footWorld(f === 0 ? 'l' : 'r', footTmp);
      c.feet[f].x = footTmp.x; c.feet[f].y = footTmp.y; c.feet[f].z = footTmp.z;
    }
  }
  contacts.length = nc;
  world.arena.updateContacts(contacts);

  // ---------------- ball: the holder's view is the source in every held state (post-IK, Handle
  // Stream synthesised); the server position otherwise
  const holder = bst === 'held' ? players.get(owner) : null;
  let src;
  if (holder && holder.ballWorld(ballTarget)) src = 'bone';
  else if (holder) {
    // capsule fallback (no player.glb): carry it at the hip with a simple procedural dribble
    src = 'proc';
    holder.dribbleT = (holder.dribbleT || 0) + animDt * (5 + holder.speed * 0.9);
    const f = holder.facing + 0.55, sc = (holder.height || 2) / 2;
    ballTarget.set(holder.x + Math.sin(f) * 0.42 * sc, Math.max(K.BALL_R, holder.y + 0.13 + Math.abs(Math.sin(holder.dribbleT)) * 0.85 * sc), holder.z + Math.cos(f) * 0.42 * sc);
  } else {
    src = 'server';
    ballTarget.set(lerp(a.b[0], b.b[0], t), Math.max(K.BALL_R, lerp(a.b[1], b.b[1], t)), lerp(a.b[2], b.b[2], t));
  }
  if (ballSrc && src !== ballSrc && !isReplay) ballErr.subVectors(ballPos, ballTarget);
  if (ballErr.lengthSq() > 9) ballErr.set(0, 0, 0);
  ballSrc = src;
  ballErr.multiplyScalar(Math.exp(-16 * dt));
  ballPos.copy(ballTarget).add(ballErr);
  ballPos.y = Math.max(K.BALL_R, ballPos.y);
  // spin: backspin in flight, rolling on the floor / when carried
  const ball = world.arena.ball;
  const mv = mvec.subVectors(ballPos, ballPrev);
  const moved = mv.length();
  if (bst === 'shot' || bst === 'pass') {
    const bvx = near.b[5] || mv.x, bvz = near.b[7] || mv.z;
    axis.set(-bvz, 0, bvx);
    if (axis.lengthSq() > 1e-6) { axis.normalize(); lastSpinAxis.copy(axis); }
    ballSpin = bst === 'shot' ? 14 : 8;
    ball.rotateOnWorldAxis(lastSpinAxis, ballSpin * animDt);
  } else if (moved > 1e-4 && moved < 2 && (src !== 'server' || ballPos.y < 0.2)) {
    axis.set(mv.z, 0, -mv.x);
    if (axis.lengthSq() > 1e-10) { axis.normalize(); ball.rotateOnWorldAxis(axis, moved / K.BALL_R); lastSpinAxis.copy(axis).negate(); ballSpin = 0; }
  } else if (ballSpin > 0.05) {
    ballSpin *= Math.exp(-1.2 * animDt);
    ball.rotateOnWorldAxis(lastSpinAxis, ballSpin * animDt);
  }
  ballPrev.copy(ballPos);
  ball.position.copy(ballPos);
  return meView;
}

// ------------------------------------------------------------------ HUD helpers
const projV = new THREE.Vector3();
function project(x, y, z) {
  projV.set(x, y, z).project(camera);
  return { x: (projV.x * 0.5 + 0.5) * innerWidth, y: (-projV.y * 0.5 + 0.5) * innerHeight, vis: projV.z > -1 && projV.z < 1 };
}
const hudMe = { gas: 1, energy: 100, burst: 3, flags: 0 };
const hudInput = { device: 'kb', mod: false };
const hudCtx = { meId: null, project, bodies, stamina: 1, meter: meter.view(), release: null, gasArc: false, me: null, layer: 'RIG', pulse: null, input: hudInput, settings: null };
let relView = null;               // predictor.release.view() of this frame (Release Bar, Deck, marks)

// ------------------------------------------------------------------ CourtMarks context (CAM §7)
// Team glow colour for other humans' footprints and the Tag chips. CA-8: nothing in a hue band of
// 75°–180° (green / mint / teal) is ever drawn under a player — such teams fall back to neutral.
const glowCache = new Map();
function glowOf(side) {
  const team = K.TEAMS[teams[side === 1 ? 1 : 0]] || {};
  const key = `${side}:${team.key}`;
  if (glowCache.has(key)) return glowCache.get(key);
  let pick = null;
  for (const hex of [team.primary, team.accent, team.secondary]) {
    if (typeof hex !== 'string') continue;
    const c = new THREE.Color(hex), hsl = { h: 0, s: 0, l: 0 };
    c.getHSL(hsl);
    const hue = hsl.h * 360;
    if (hsl.s > 0.25 && hsl.l > 0.18 && hsl.l < 0.9 && !(hue >= 75 && hue <= 180)) { pick = hex; break; }
  }
  glowCache.set(key, pick || '#e9eef7');
  return glowCache.get(key);
}
const marksCtx = {
  meId: null, me: null, gas: 1, energy: 100, burst: 3, sprinting: false, stance: false, defending: false,
  assignOn: false, others: [], bodies: null, shooting: false, pressure: null, pressureTier: null, live: false,
  glyphs: { mates: [], device: 'kb', mod: false, handler: false },
};
const marksMe = { id: null, x: 0, z: 0, facing: 0, hasBall: false };
const marksOthers = [];
const marksMates = [];
function marksContext(near, isReplay) {
  const m = marksCtx;
  const v = net.me != null ? players.get(net.me) : null;
  m.meId = net.me;
  m.bodies = camBodies;
  if (!near || !v || isReplay) { m.me = null; m.live = false; return m; }
  const ph = near.ph;
  const bst = bstateOf(near.b[3]);
  const owner = bst === 'held' ? near.b[4] : null;
  const mySide = v.info.side;
  const ownerSide = owner != null ? sideOf(owner) : null;
  const ready = pred.ready && !auto.on;
  marksMe.id = net.me; marksMe.x = v.x; marksMe.z = v.z; marksMe.facing = v.facing; marksMe.hasBall = owner === net.me;
  m.me = marksMe;
  const fl = ready ? pred.flags | 0 : 0;
  m.gas = ready ? pred.gas : 1;
  m.energy = ready ? pred.energy : 100;
  m.burst = ready ? pred.burst : 3;
  m.sprinting = !!(fl & FLAG.gas);
  m.stance = !!(fl & FLAG.stance);
  m.defending = ph === 'play' && ownerSide !== null && ownerSide !== mySide;
  const diff = net.settings && Number.isFinite(+net.settings.difficulty) ? +net.settings.difficulty : 2;
  m.assignOn = diff <= 1;                 // Assignment Pointer: on at difficulty 0–1 (CAM §7.3)
  m.shooting = !!(relView && relView.active && !relView.ft);
  m.pressure = relView && Number.isFinite(relView.p) ? relView.p : null;
  m.pressureTier = null;                  // CourtMarks derives the tier from the live Pressure
  m.live = ph === 'play' || ph === 'ft';
  // other humans (bots get nothing) and teammates for the Tag glyphs, in the server's icon order (slot)
  let no = 0, nm = 0;
  for (const [id, pv] of players) {
    if (id === net.me) continue;
    const info = pv.info || {};
    if (info.human || info.ctrl) {
      let o = marksOthers[no];
      if (!o) { o = { x: 0, z: 0, facing: 0, color: '#e9eef7' }; marksOthers[no] = o; }
      o.x = pv.x; o.z = pv.z; o.facing = pv.facing; o.color = glowOf(info.side);
      no++;
    }
    if (info.side === mySide) {
      let o = marksMates[nm];
      if (!o) { o = { id: 0, slot: 0, x: 0, y: 0, z: 0, height: 2, color: '#e9eef7' }; marksMates[nm] = o; }
      o.id = id; o.slot = Number.isFinite(+info.slot) ? +info.slot : 99; o.x = pv.x; o.y = pv.y; o.z = pv.z;
      o.height = pv.height || +info.height || 2; o.color = glowOf(info.side);
      nm++;
    }
  }
  marksOthers.length = no; marksMates.length = nm;
  m.others = marksOthers;
  m.glyphs.mates = marksMates;
  m.glyphs.device = input.device === 'pad' ? 'pad' : 'kb';
  m.glyphs.mod = !!input.modHeld;
  m.glyphs.handler = owner === net.me && ph === 'play';
  return m;
}

const camBodies = [];
const ballVel = { x: 0, z: 0 };
function camContext(live, isReplay, rp) {
  const near = live ? (live.t < 0.5 ? live.a : live.b) : null;
  const me = net.me != null ? players.get(net.me) : null;
  const myInfo = net.me != null ? rosterById.get(net.me) : null;
  let ftShooter = null;
  if (near && near.ph === 'ft' && ft.shooter != null) {
    const v = players.get(ft.shooter);
    if (v) ftShooter = { x: v.x, z: v.z, side: v.info.side };
  }
  let n = 0, humans = 0;
  for (const [id, v] of players) {
    let o = camBodies[n];
    if (!o) { o = { id: 0, x: 0, y: 0, z: 0, side: 0 }; camBodies[n] = o; }
    o.id = id; o.x = v.x; o.y = v.y; o.z = v.z; o.side = v.info.side;
    if (v.info.human || v.info.ctrl) humans++;
    n++;
  }
  camBodies.length = n;
  if (near) { ballVel.x = near.b[5] || 0; ballVel.z = near.b[7] || 0; }
  return {
    ball: ballPos, bodies: camBodies, me: me && !isReplay ? { x: me.x, y: me.y, z: me.z } : null,
    mySide: myInfo ? myInfo.side : null, ph: near ? near.ph : 'pregame', po: near ? near.po : null, ftShooter,
    bstate: near ? bstateOf(near.b[3]) : undefined, ballVel: near ? ballVel : undefined, humans: Math.max(1, humans),
    intro: null,
    replay: isReplay ? { t: rp.t, focus: rp.focus, startAngle: rp.startAngle } : null,
    joined: joined && !!near,
    marks: marks ? marksContext(near, isReplay) : undefined,
  };
}

// ------------------------------------------------------------------ perf (window.__hh.perf)
function makePerf(names) {
  const o = {};
  for (const n of names) o[n] = { last: 0, mean: 0, max: 0, n: 0, buf: new Float32Array(600), i: 0 };
  o.add = (n, ms) => {
    const p = o[n];
    p.last = ms; p.n++; p.mean += (ms - p.mean) / Math.min(p.n, 600);
    p.buf[p.i] = ms; p.i = (p.i + 1) % 600;
    if (ms > p.max) p.max = ms;
  };
  o.p95 = (n) => {
    const p = o[n];
    const a = Array.from(p.buf.subarray(0, Math.min(p.n, 600))).sort((x, y) => x - y);
    return a.length ? a[Math.min(a.length - 1, Math.floor(a.length * 0.95))] : 0;
  };
  o.summary = () => Object.fromEntries(names.map((n) => [n, { mean: +o[n].mean.toFixed(3), p95: +o.p95(n).toFixed(3), max: +o[n].max.toFixed(3) }]));
  o.reset = () => { for (const n of names) { const p = o[n]; p.n = 0; p.mean = 0; p.max = 0; p.i = 0; } };
  return o;
}

// ------------------------------------------------------------------ main loop
let last = performance.now();

function frame(now) {
  requestAnimationFrame(frame);
  const tf = performance.now();
  // 0.1 s clamp (input.js re-syncs its virtual clock at 100 ms): a hitch keeps its input time
  const dt = Math.min(0.1, Math.max(0, (now - last) / 1000));
  last = now;
  // Input frames are scheduled by the input clock itself (input.js framesDue): 60 per second, no
  // frame ends in the future, and a key delivered since the last read is read on this rAF (key
  // catch), so an own move shows on the next rendered frame (GP T17 / ANIM T6).
  let t0 = performance.now();
  const due = input.framesDue(t0);
  for (let i = 0; i < due; i++) inputStep();
  perf.add('input', performance.now() - t0);
  predictor.decay(dt);
  meter.tick(dt);

  for (const ev of net.dueEvents(now)) handleEvent(ev, now);

  const live = net.sample(now);
  const liveSnap = live ? (live.t < 0.5 ? live.a : live.b) : null;
  if (tipAt !== null) maybeLoadExt();

  const rp = world ? replay.update(dt, now) : null;
  if (rp && !replayShown) { replayShown = true; ballSrc = ''; hud.setReplay(true); if (world) world.arena.jumbo.replay = true; }
  if (!rp && replayShown) { replayShown = false; ballSrc = ''; hud.setReplay(false); if (world) world.arena.jumbo.replay = false; }
  let animDt = dt;
  let smp = live;
  if (rp) {
    smp = rp.sample;
    animDt = dt * rp.speed;
    if (world) for (const e of rp.fired) world.arena.replayEffect(e);
  }

  relView = net.me != null ? predictor.release.view() : null;
  t0 = performance.now();
  if (world && smp) updateWorld(smp, dt, animDt, !!rp);
  perf.add('world', performance.now() - t0);
  t0 = performance.now();
  const layer = cams.update(dt, camContext(live, !!rp, rp));
  perf.add('cams', performance.now() - t0);

  if (world) {
    // Sightline Clear from the camera layer (R13): near-bowl cull plane and the bowl sightline
    world.crowd.setCull(cams.nearCull);
    world.arena.setSightline(cams.nearCull, cams.sightYaw);
    const offense = liveSnap ? liveSnap.po : null;
    world.arena.update(dt, animDt, now, liveSnap, offense);
    world.crowd.update(dt, liveSnap || 0.05, now); // Arena Pulse drives excitement (v3)
  }

  if (liveSnap) {
    hudCtx.meId = net.me;
    hudCtx.stamina = net.me != null && pred.ready ? pred.stamina : 1;
    // Release Bar source: the Predictor's ReleaseTimer (Feel Core); the v2 frame meter only on a v2 server
    hudCtx.release = relView;
    hudCtx.meter = predictor.v3 ? null : meter.view();
    hudCtx.gasArc = !!marks && marks.opts.visible !== false; // CourtMarks draws the Gas arc and Burst pips
    if (net.me != null && pred.ready) {
      hudMe.gas = pred.gas; hudMe.energy = pred.energy; hudMe.burst = pred.burst; hudMe.flags = pred.flags;
      hudCtx.me = hudMe;
    } else hudCtx.me = null;
    hudCtx.layer = layer || 'RIG';
    hudCtx.pulse = world ? world.crowd.pulse : null;
    hudInput.device = input.device; hudInput.mod = !!input.modHeld;
    hudCtx.settings = net.settings;
    t0 = performance.now();
    try { hud.update(liveSnap, hudCtx); } catch (err) { warnOnce('hud.update', 'hud.update threw', err); }
    perf.add('hud', performance.now() - t0);
  }

  t0 = performance.now();
  gfx.render(dt);
  perf.add('render', performance.now() - t0);
  gfx.trackFps(dt);
  perf.add('frame', performance.now() - tf);
}
requestAnimationFrame(frame);

// expose for automated testing
window.__hh = {
  net, players, pred, predictor, input, hud, gfx, cams, meter, replay, perf, tiers: tierOf, marks, auto,
  get release() { return relView; },
  get world() { return world; },
};
