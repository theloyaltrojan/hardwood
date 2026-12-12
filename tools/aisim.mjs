#!/usr/bin/env node
// Sideline Mind box-score + floor harness (AI §15.1). Headless CPU-vs-CPU games on seeded rooms.
//
//   node tools/aisim.mjs --tier 2 --games 30 --quarter 300            quick CI run, prints the band table
//   node tools/aisim.mjs --tier 2 --games 30 --json                   machine-readable result
//   node tools/aisim.mjs --tier 2 --games 30 --save tests/ai/baseline-v2.json
//   node tools/aisim.mjs --tier 2 --games 30 --compare tests/ai/baseline-v2.json
//   node tools/aisim.mjs --tier 1 --games 6 --quarter 180             AI §1 baseline shape
//
// Everything is measured from the public Game surface (stats arrays, events, bodies, ball) so the
// harness works on any bots.js; AI-internal counters (help tags, rotations, CPU time) are read only
// when bots.js exposes them (aiPerf, tb[side].stats).
import { readFileSync as _rf } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { resolve as _res } from 'node:path';
// --root <dir> runs the harness against another source tree (e.g. a frozen v2 checkout) for baselines.
const _ri = process.argv.indexOf('--root');
const ROOT_URL = _ri > 0 ? pathToFileURL(_res(process.argv[_ri + 1]) + '/').href : new URL('../', import.meta.url).href;
const { Game } = await import(ROOT_URL + 'server/game.js');
const bots = await import(ROOT_URL + 'server/bots.js');
const { attackX, RIM, KEY, TICK_HZ } = await import(ROOT_URL + 'shared/constants.js');
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// ------------------------------------------------------------------ bands (AI §15.1, CA-3, CA-18)
// [lo, hi] pass band; `fail` = hard fail range when given. Units per team per game unless noted.
export const BANDS = {
  pts: { band: [45, 55], fail: [38, 62], label: 'Points' },
  poss: { band: [38, 44], label: 'Possessions' },
  ppp: { band: [1.02, 1.18], label: 'PPP' },
  fgPct: { band: [0.44, 0.50], label: 'FG%' },
  tpPct: { band: [0.33, 0.39], label: '3P%' },
  tpaShare: { band: [0.36, 0.44], label: '3PA share' },
  rimShare: { band: [0.28, 1], label: 'Rim attempts share' },
  lateShare: { band: [0.04, 0.12], label: 'FGA with sc < 4 s' },
  transShare: { band: [0.10, 0.20], label: 'Transition FGA (sc >= 18)' },
  passesPerPoss: { band: [2.6, 3.6], label: 'Passes / poss' },
  stl: { band: [2.5, 4.5], label: 'Steals' },
  blk: { band: [1.5, 3.0], label: 'Blocks' },
  tovPer100: { band: [11, 16], label: 'TOV / 100 poss' },
  fta: { band: [7, 12], label: 'FTA' },
  orebPct: { band: [0.22, 0.28], label: 'OREB%' },
  fouls: { band: [7, 12], label: 'Fouls (CA-3)' },
  freezes: { band: [2, Infinity], label: 'Freezes / game (CA-3)', perGame: true },
  laneViol: { band: [0, 0], label: 'Def-lane violations (>= 3.0 s)', perGame: true },
  laneDef: { band: [1.0, 1.6], label: 'Defenders in lane (half court)' },
  laneDefDeep: { band: [2.5, 3.5], label: 'Defenders in lane, ball <= 4.5 m' },
  onBallGap: { band: [1.1, 2.4], label: 'On-ball gap (m)' },
  pairMin: { band: [4.5, Infinity], label: 'Off-ball min pair dist (m)' },
  pairClose: { band: [0, 0.05], label: 'Off-ball pairs < 3 m / sample' },
  fiqLeft: { band: [0, 3], label: 'FIQ left man >2.5 s, open (Starter+)' },
  fiqBack: { band: [0, 4], label: 'FIQ not back in transition (Starter+)' },
  fiqRot: { band: [0.8, 1], label: 'FIQ correct rotations / TAG (Starter+)' },
  aiMeanMs: { band: [0, 0.12], label: 'AI CPU mean ms / tick', perGame: true },
  aiP99Ms: { band: [0, 1.0], label: 'AI CPU p99 ms / tick', perGame: true },
};

function parseArgs(argv) {
  const o = { tier: 2, games: 30, quarter: 300, seed: 1000, json: false, save: null, compare: null, quiet: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i], v = argv[i + 1];
    if (a === '--tier') { o.tier = +v; i++; } else if (a === '--games') { o.games = +v; i++; }
    else if (a === '--quarter') { o.quarter = +v; i++; } else if (a === '--seed') { o.seed = +v; i++; }
    else if (a === '--json') o.json = true; else if (a === '--quiet') o.quiet = true;
    else if (a === '--root') { o.root = v; i++; }
    else if (a === '--save') { o.save = v; i++; } else if (a === '--compare') { o.compare = v; i++; }
  }
  return o;
}

const along = (side, x) => (attackX(side) - x) * Math.sign(attackX(side));
// The key on the end `side` attacks: along ∈ [baseline, FT line], |z| < KEY.HALF_W.
const BASE_ALONG = -(14 - RIM.X), FT_ALONG = KEY.LEN - (14 - RIM.X);
const inLane = (side, p) => { const a = along(side, p.x); return a > BASE_ALONG && a < FT_ALONG && Math.abs(p.z) < KEY.HALF_W; };

// ------------------------------------------------------------------ Floor IQ logger (CA-18)
// Basketball-quality events per team on defense (research 2k-ai §13):
//  - left: a defender more than 3.5 m from his man for > 2.5 s while not in a help role (tag, rotate,
//    closeout) and the man open (no defender within 2.5 m), live half court;
//  - back: 3.0 s after a live-ball change of possession, a defender still farther from his rim than the ball;
//  - rotations: a TAG counts as correctly rotated when, within 1.0 s of the commit, a defender other than
//    the tagger is within 2.0 m of the man the tagger left (or that man was never a threat: outside 7 m).
const dd = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);
function newFloorIQ() { return { leftT: new Map(), poss: -1, backAt: -1, backSide: -1, seen: new WeakSet(), pend: [] }; }
function floorIQTick(g, F, T) {
  const b = g.ball, live = g.phase === 'play' && (b.state === 'held' || b.state === 'pass') && g.poss >= 0;
  // transition: a live change of possession arms a 3.0 s check
  if (g.poss !== F.poss) {
    if (F.poss >= 0 && g.poss >= 0 && g.phase === 'play' && b.state !== 'dead') { F.backAt = g.tickN + 3 * TICK_HZ; F.backSide = 1 - g.poss; }
    F.poss = g.poss;
  }
  if (F.backAt >= 0 && g.tickN >= F.backAt) {
    if (live && g.poss === 1 - F.backSide) {
      const off = g.poss;
      for (const d of g.players) if (d.side === F.backSide && along(off, d.x) > along(off, b.x) + 1.0) T[F.backSide].fiqBack++;
    }
    F.backAt = -1;
  }
  const tb = g.tb, tai = g.tai;
  if (!tb || !tai) return;
  // rotations
  for (let side = 0; side < 2; side++) {
    const D = tai[side] && tai[side].def;
    if (!D || !D.beat || !D.tagger || D.beat.commitT !== g.tickN || F.seen.has(D.beat)) continue;
    F.seen.add(D.beat);
    const m = D.beat.left != null ? D.beat.left : tb[side].scramble.has(D.tagger) ? tb[side].scramble.get(D.tagger) : tb[side].match.get(D.tagger);
    const man = m ? g.byId(m) : null;
    if (!man) continue;
    T[side].fiqTags++;
    F.pend.push({ side, man, tagger: D.tagger, until: g.tickN + TICK_HZ });
  }
  for (let i = F.pend.length - 1; i >= 0; i--) {
    const e = F.pend[i];
    let ok = Math.hypot(attackX(e.man.side) - e.man.x, e.man.z) > 7.0;
    if (!ok) for (const d of g.players) if (d.side === e.side && d.id !== e.tagger && dd(d, e.man) <= 2.0) { ok = true; break; }
    if (ok) { T[e.side].fiqRotOk++; F.pend.splice(i, 1); } else if (g.tickN >= e.until) F.pend.splice(i, 1);
  }
  // left assignment
  if (!live) { F.leftT.clear(); return; }
  const defSide = 1 - g.poss, D = tai[defSide] && tai[defSide].def;
  const h = b.state === 'held' ? g.byId(b.owner) : null;
  const half = h && along(g.poss, h.x) < 9.0;
  for (const d of g.players) {
    if (d.side !== defSide) continue;
    const roles = D && (D.tagger === d.id || D.tagger2 === d.id || D.rotator === d.id || (D.closeout && D.closeout.by === d.id));
    const mId = tb[defSide].scramble.has(d.id) ? tb[defSide].scramble.get(d.id) : tb[defSide].match.get(d.id);
    const man = mId ? g.byId(mId) : null;
    let bad = false;
    if (half && man && !roles && dd(d, man) > 3.5) {
      bad = true;
      for (const o of g.players) if (o.side === defSide && dd(o, man) < 2.5) { bad = false; break; }
    }
    if (!bad) { F.leftT.set(d.id, 0); continue; }
    const t = (F.leftT.get(d.id) || 0) + 1 / TICK_HZ;
    if (t > 2.5 && (F.leftT.get(d.id) || 0) <= 2.5) T[defSide].fiqLeft++;
    F.leftT.set(d.id, t);
  }
}

// Plays one seeded CPU-vs-CPU game and returns raw per-team tallies.
export function playGame({ tier, quarter, seed, home, away }) {
  const evs = [];
  const g = new Game('aisim' + seed, (m) => { if (m.t === 'ev') evs.push(m); }, { quarter, difficulty: tier, home, away, seed });
  const T = [0, 1].map(() => ({
    pts: 0, poss: 0, fga: 0, fgm: 0, tpa: 0, tpm: 0, rim: 0, late: 0, trans: 0, passes: 0, stl: 0, blk: 0, tov: 0,
    fta: 0, oreb: 0, dreb: 0, fouls: 0,
    // floor samples: offense = this side
    hcN: 0, laneDef: 0, deepN: 0, laneDefDeep: 0, gap: 0, pairMin: 0, pairN: 0, pairClose: 0,
    // Floor IQ (CA-18), this side on DEFENSE
    fiqLeft: 0, fiqBack: 0, fiqTags: 0, fiqRotOk: 0,
  }));
  const fiq = newFloorIQ();
  let freezes = 0, laneViol = 0;
  const laneT = new Map();
  const fgaPrev = new Map(), tpaPrev = new Map();
  for (const p of g.players) { fgaPrev.set(p.id, 0); tpaPrev.set(p.id, 0); }
  let lastPoss = -1;
  const perf = bots.aiPerf;
  if (perf) perf.reset(true);
  let guard = 0;
  const maxTicks = TICK_HZ * (quarter * 4 + 600) * 3;
  let finished = false;
  while (!finished && guard++ < maxTicks) {
    const nEv = evs.length;
    g.tick();
    floorIQTick(g, fiq, T);
    for (let i = nEv; i < evs.length; i++) if (evs[i].k === 'final') finished = true;
    if (g.poss !== lastPoss && g.poss >= 0) { T[g.poss].poss++; lastPoss = g.poss; }
    // shot attempts from the stats arrays (FGA = 6, TPA = 8)
    for (const p of g.players) {
      const fga = p.st[6];
      if (fga > fgaPrev.get(p.id)) {
        const t = T[p.side];
        const d = Math.hypot(attackX(p.side) - p.x, p.z);
        if (d < 3.0) t.rim++;
        if (g.shotClock < 4) t.late++;
        if (g.shotClock >= 18) t.trans++;
        fgaPrev.set(p.id, fga);
      }
    }
    // floor sampling every 0.25 s with a set half court
    if (g.phase === 'play' && g.tickN % 15 === 0 && g.ball.state === 'held') {
      const h = g.byId(g.ball.owner);
      const side = h.side, t = T[side];
      if (h.state !== 'inbound' && along(side, h.x) < 9.0 && g.players.every((q) => along(side, q.x) < 13.5)) {
        let nl = 0;
        for (const q of g.players) if (q.side !== side && inLane(side, q)) nl++;
        t.hcN++; t.laneDef += nl;
        const dRim = Math.hypot(attackX(side) - h.x, h.z);
        if (dRim <= 4.5) { t.deepN++; t.laneDefDeep += nl; }
        let gd = 1e9;
        for (const q of g.players) if (q.side !== side) gd = Math.min(gd, Math.hypot(q.x - h.x, q.z - h.z));
        t.gap += gd;
        const off = g.players.filter((q) => q.side === side && q !== h);
        for (const a of off) {
          let m = 1e9;
          for (const c of off) if (c !== a) m = Math.min(m, Math.hypot(a.x - c.x, a.z - c.z));
          t.pairMin += m; t.pairN++;
        }
        for (let i = 0; i < off.length; i++) for (let j = i + 1; j < off.length; j++) if (Math.hypot(off[i].x - off[j].x, off[i].z - off[j].z) < 3) t.pairClose++;
      }
    }
    // defensive three seconds (CA-4 definition): defender centre in his own key > 3.0 s, not within
    // 1.8 m of an opponent, ball live and not in a shot
    const live = g.phase === 'play' && (g.ball.state === 'held' || g.ball.state === 'pass') && g.poss >= 0;
    for (const q of g.players) {
      const offSide = 1 - q.side;
      if (!live || g.poss !== offSide || !inLane(offSide, q) || g.players.some((o) => o.side === offSide && Math.hypot(o.x - q.x, o.z - q.z) < 1.8)) { laneT.set(q.id, 0); continue; }
      const v = (laneT.get(q.id) || 0) + 1 / TICK_HZ;
      if (v >= 3.0 && (laneT.get(q.id) || 0) < 3.0) laneViol++;
      laneT.set(q.id, v);
    }
  }
  for (const p of g.players) {
    const s = p.st, t = T[p.side];
    t.pts += s[0]; t.fgm += s[5]; t.fga += s[6]; t.tpm += s[7]; t.tpa += s[8]; t.fta += s[10]; t.stl += s[3]; t.blk += s[4];
  }
  for (const e of evs) {
    if (e.k === 'turnover' && (e.team === 0 || e.team === 1)) T[1 - e.team].tov++;
    else if (e.k === 'pass') { const p = g.byId(e.from); if (p) T[p.side].passes++; }
    else if (e.k === 'rebound') { const p = g.byId(e.id); if (p) { if (e.offensive) T[p.side].oreb++; else T[p.side].dreb++; } }
    else if (e.k === 'foul') { const p = g.byId(e.id); if (p) T[p.side].fouls++; }
    else if (e.k === 'freeze' || e.k === 'ankle') freezes++;
  }
  // a steal is a turnover too (game.js emits 'turnover' only for dead-ball turnovers)
  T[0].tov += T[1].stl; T[1].tov += T[0].stl;
  const ai = [0, 1].map((s) => (g.tb && g.tb[s] && g.tb[s].stats ? { ...g.tb[s].stats } : null));
  return { T, freezes, laneViol, finished, score: [...g.score], ai, perf: perf ? perf.summary() : null };
}

export function aggregate(results) {
  const n = results.length * 2, sum = {};
  const keys = Object.keys(results[0].T[0]);
  for (const k of keys) sum[k] = 0;
  for (const r of results) for (const t of r.T) for (const k of keys) sum[k] += t[k];
  const div = (a, b) => (b > 0 ? a / b : NaN);
  const m = {
    pts: sum.pts / n, poss: sum.poss / n, ppp: div(sum.pts, sum.poss), fgPct: div(sum.fgm, sum.fga), tpPct: div(sum.tpm, sum.tpa),
    tpaShare: div(sum.tpa, sum.fga), rimShare: div(sum.rim, sum.fga), lateShare: div(sum.late, sum.fga), transShare: div(sum.trans, sum.fga),
    passesPerPoss: div(sum.passes, sum.poss), stl: sum.stl / n, blk: sum.blk / n, tovPer100: 100 * div(sum.tov, sum.poss), fta: sum.fta / n,
    orebPct: div(sum.oreb, sum.oreb + sum.dreb), fouls: sum.fouls / n,
    freezes: results.reduce((a, r) => a + r.freezes, 0) / results.length,
    laneViol: results.reduce((a, r) => a + r.laneViol, 0) / results.length,
    laneDef: div(sum.laneDef, sum.hcN), laneDefDeep: div(sum.laneDefDeep, sum.deepN), onBallGap: div(sum.gap, sum.hcN),
    pairMin: div(sum.pairMin, sum.pairN), pairClose: div(sum.pairClose, sum.hcN),
    fiqLeft: sum.fiqLeft / n, fiqBack: sum.fiqBack / n, fiqRot: div(sum.fiqRotOk, sum.fiqTags),
  };
  const perfs = results.map((r) => r.perf).filter(Boolean);
  if (perfs.length) {
    m.aiMeanMs = perfs.reduce((a, p) => a + p.meanMs, 0) / perfs.length;
    m.aiP99Ms = Math.max(...perfs.map((p) => p.p99Ms));
  } else { m.aiMeanMs = NaN; m.aiP99Ms = NaN; }
  const ai = {};
  for (const r of results) for (const s of r.ai) if (s) for (const k in s) ai[k] = (ai[k] || 0) + s[k] / n;
  m.ai = ai;
  m.finished = results.filter((r) => r.finished).length;
  m.games = results.length;
  return m;
}

export function runSim({ tier = 2, games = 30, quarter = 300, seed = 1000 } = {}) {
  const results = [];
  for (let i = 0; i < games; i++) results.push(playGame({ tier, quarter, seed: seed + i, home: i % 8, away: (i + 3) % 8 }));
  return aggregate(results);
}

const fmt = (v) => (v === undefined || v === null || Number.isNaN(v) ? '  n/a' : Math.abs(v) < 1 && v !== 0 ? v.toFixed(3) : v.toFixed(2));
export function status(k, v) {
  const b = BANDS[k];
  if (!b || Number.isNaN(v)) return 'n/a';
  if (v >= b.band[0] && v <= b.band[1]) return 'PASS';
  if (b.fail && v >= b.fail[0] && v <= b.fail[1]) return 'near';
  return 'out';
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  const o = parseArgs(process.argv.slice(2));
  const t0 = Date.now();
  const m = runSim(o);
  const wall = (Date.now() - t0) / 1000;
  let base = null;
  if (o.compare) { try { base = JSON.parse(readFileSync(o.compare, 'utf8')).metrics; } catch (e) { console.error('compare: ' + e.message); } }
  if (o.save) {
    mkdirSync(dirname(o.save), { recursive: true });
    writeFileSync(o.save, JSON.stringify({ tier: o.tier, games: o.games, quarter: o.quarter, seed: o.seed, date: new Date().toISOString().slice(0, 10), metrics: m }, null, 1) + '\n');
  }
  if (o.json) console.log(JSON.stringify({ args: o, wall, metrics: m }, null, 1));
  else {
    console.log(`aisim tier ${o.tier} (${['Walk-On', 'JV', 'Varsity', 'Starter', 'All-League', 'Legend'][o.tier] || '?'}), ${o.games} games × 4 × ${o.quarter}s, seed ${o.seed}, ${m.finished}/${m.games} finished, ${wall.toFixed(1)} s wall`);
    console.log('metric'.padEnd(34) + 'value'.padStart(8) + (base ? 'v2 base'.padStart(9) : '') + '   band          status');
    for (const k in BANDS) {
      const b = BANDS[k], v = m[k];
      const band = `${b.band[0]}–${b.band[1] === Infinity ? '∞' : b.band[1]}`;
      console.log(b.label.padEnd(34) + fmt(v).padStart(8) + (base ? fmt(base[k]).padStart(9) : '') + '   ' + band.padEnd(13) + ' ' + status(k, v));
    }
    if (Object.keys(m.ai).length) console.log('AI counters per team per game: ' + Object.entries(m.ai).map(([k, v]) => `${k}=${v.toFixed(1)}`).join(' '));
  }
}
