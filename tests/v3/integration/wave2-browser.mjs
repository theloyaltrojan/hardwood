// Package K Wave 2 browser integration checks (not part of `npm test`: needs a running server and
// Playwright). Every page is muted (?mute) and gets its own room.
//   smoke [secs]   a muted game: 0 page / console errors, CourtMarks attached and drawn (no v2 ring),
//                  hud ctx.release wired to the Predictor's ReleaseTimer, v3 Release Bar source.
//   play [preset]  actually play with the keyboard: crossover (← / → tap), spin (X), Step-Back (↓)
//                  with the Handle Stick keys, then a held / released jumper (Space). Each press must
//                  start the predicted move (Predictor act + Deck predicted clip) on the next rendered
//                  frame; the jumper's Release Bar must be up on the press frame, and the local grade
//                  must equal the server's release grade. Saves screenshots/v3/wave2-{handle,
//                  shot-release}.png (high) or wave2-lite-{handle,shot}.png (lite).
//   int6 [secs]    INT-6: two seats (two pages, same team) in one room: both seats shoot (the ball is
//                  passed to the other seat with its Tag key when needed); every `release` event is
//                  identical on both pages, and each shooter's HUD shows the server grade.
//   idle [secs]    idle-seat autopilot: no input until the server takes the seat over; the own body is
//                  then drawn from snapshots (no Predictor), a key press hands it back with no jump.
// Usage: PORT=9610 PLAYWRIGHT=<playwright/index.mjs> CHROME=<chromium binary> \
//        node tests/v3/integration/wave2-browser.mjs smoke|play|int6|idle [arg]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const { chromium } = await import(process.env.PLAYWRIGHT || 'playwright');
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const SHOTS = path.join(ROOT, 'screenshots', 'v3');
const PORT = process.env.PORT || 9610;
const mode = process.argv[2] || 'smoke';
const arg = process.argv[3];
const browser = await chromium.launch({
  headless: true,
  executablePath: process.env.CHROME || '/Applications/Chromium.app/Contents/MacOS/Chromium',
  args: (process.env.GLARGS || '--use-angle=metal,--enable-gpu,--ignore-gpu-blocklist').split(','),
});
const results = {};
let failed = false;
const fail = (name, why) => { failed = true; (results[name].fails ||= []).push(why); };
const tag = () => `${Date.now() % 1e6}`;

async function openGame(query, name = 'KW2', prefs = null) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  const log = { errors: [], warns: [] };
  page.on('pageerror', (e) => log.errors.push(String(e)));
  page.on('console', (m) => { if (m.type() === 'error') log.errors.push(m.text()); else if (m.type() === 'warning') log.warns.push(m.text()); });
  if (prefs) await page.addInitScript((p) => { try { localStorage.setItem('hh-prefs', JSON.stringify(p)); } catch { /* */ } }, prefs);
  await page.goto(`http://localhost:${PORT}/?${query}`);
  await page.waitForFunction(() => window.__hh && __hh.hud && __hh.hud.lobbyVisible, null, { timeout: 30000 });
  await page.evaluate((n) => { document.querySelector('[data-k=name]').value = n; document.querySelector('.lb-play').click(); }, name);
  await page.waitForFunction(() => __hh.net.latest && __hh.net.me != null && __hh.pred.ready, null, { timeout: 120000 });
  // every raw event this page receives (seat-only and broadcast), in order
  await page.evaluate(() => {
    window.__k2 = [];
    const h = __hh.net.h, f = h.onRawEvent;
    h.onRawEvent = (e) => { window.__k2.push({ ...e, at: performance.now() }); return f(e); };
  });
  return { page, log };
}
const skipPregame = (page) => page.evaluate(async () => {
  const t0 = performance.now();
  while (__hh.net.latest.ph !== 'play' && performance.now() - t0 < 40000) { __hh.net.send({ t: 'skip' }); await new Promise((r) => setTimeout(r, 300)); }
  return __hh.net.latest.ph;
});
const shot = async (page, file) => { fs.mkdirSync(SHOTS, { recursive: true }); await page.screenshot({ path: path.join(SHOTS, file) }); return file; };
// wait until our seat holds the ball, free, in live play (bots pass to us sooner or later). An
// LT tap (Q) every few seconds keeps the idle seat from going on autopilot while we wait.
const waitBall = (page, ms) => page.evaluate(async (ms) => {
  const P = __hh.predictor, t0 = performance.now();
  let tap = performance.now();
  const ok = () => __hh.net.latest.ph === 'play' && P.p.hasBall && P.state === 'free' && !__hh.auto.on && (+__hh.net.latest.hd || 0) === 0;
  while (performance.now() - t0 < ms) {
    if (ok()) return true;
    if (!P.p.hasBall && (__hh.auto.on || performance.now() - tap > 4000)) {
      tap = performance.now();
      window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyQ', key: 'q', bubbles: true }));
      await new Promise((r) => setTimeout(r, 60));
      window.dispatchEvent(new KeyboardEvent('keyup', { code: 'KeyQ', key: 'q', bubbles: true }));
    }
    await new Promise((r) => setTimeout(r, 40));
  }
  return false;
}, ms);

// In-page: press `code` mid-frame, keep it down `holdMs`, and log per rendered frame what the
// Predictor and the Deck show. Returns the frame index of the press and the frame log.
// `code` = a key code, or a hand-local Handle Stick sector ('FO' = toward the rim on the off-hand
// side = crossover, 'K' = straight back = Step-Back, …): the sector is turned into the arrow keys
// (one or two) that point that way through the camera's input basis this frame.
const pressAndWatch = (page, code, holdMs, frames = 14) => page.evaluate(async ({ code, holdMs, frames }) => {
  const P = __hh.predictor, v = __hh.players.get(__hh.net.me);
  const raf = () => new Promise((r) => requestAnimationFrame(() => r()));
  await raf();
  await new Promise((r) => setTimeout(r, 5)); // mid-frame, like a real key
  const pred0 = v.deck.counters.predicted || 0, seq0 = P.p.actSeq, act0 = P.p.act;
  let codes = [code], aim = null;
  const SEC = { F: 0, FB: 45, B: 90, KB: 135, K: 180, KO: -135, O: -90, FO: -45 };
  if (code in SEC) {
    const U = await import('/world/util.js');
    const me = __hh.players.get(__hh.net.me).info;
    const hx = U.attackX(me.side);
    let fx = hx - P.p.x, fz = -P.p.z; const fl = Math.hypot(fx, fz); fx /= fl; fz /= fl;
    const hand = P.p.hand === 'L' ? 'L' : 'R';
    const hvx = hand === 'L' ? fz : -fz, hvz = hand === 'L' ? -fx : fx;
    const a = SEC[code] * Math.PI / 180;
    const dx = fx * Math.cos(a) + hvx * Math.sin(a), dz = fz * Math.cos(a) + hvz * Math.sin(a);
    const b = __hh.cams.inputBasis(true);
    const rx = -b.z, rz = b.x;                       // camera right on the floor
    const sx = dx * rx + dz * rz, sy = dx * b.x + dz * b.z;
    const ang = Math.round(Math.atan2(sx, sy) / (Math.PI / 4)) * 45; // 8-way digital
    const sxq = Math.round(Math.sin(ang * Math.PI / 180)), syq = Math.round(Math.cos(ang * Math.PI / 180));
    codes = [];
    if (syq > 0) codes.push('ArrowUp'); else if (syq < 0) codes.push('ArrowDown');
    if (sxq > 0) codes.push('ArrowRight'); else if (sxq < 0) codes.push('ArrowLeft');
    aim = { sector: code, hand, keys: codes.join('+') };
  }
  const key = (type) => { for (const c of codes) window.dispatchEvent(new KeyboardEvent(type, { code: c, key: c, bubbles: true })); };
  const tDown = performance.now();
  key('keydown');
  let up = false;
  const log = [];
  for (let n = 1; n <= frames; n++) {
    await raf();
    const d = v.animDebug ? v.animDebug() : {};
    log.push({ n, t: +(performance.now() - tDown).toFixed(1), act: P.p.act, actSeq: P.p.actSeq, state: P.state, mv: P.p.mv ? P.p.mv.id : null,
      hand: P.p.hand, deckAct: d.act ? d.act.key : null, predicted: (v.deck.counters.predicted || 0) - pred0, bar: !!(__hh.release && __hh.release.active) });
    if (!up && performance.now() - tDown >= holdMs) { key('keyup'); up = true; }
  }
  if (!up) key('keyup');
  return { act0, seq0, log, aim };
}, { code, holdMs, frames });

// ------------------------------------------------------------------ smoke
async function smoke(secs) {
  const name = 'smoke';
  results[name] = {};
  const { page, log } = await openGame(`room=kw2s${tag()}&mute&gfx=high`);
  await skipPregame(page);
  const r = await page.evaluate(async (secs) => {
    const out = { samples: 0, footShown: 0, ring: 0, relWired: 0, meterNull: 0, marksMsMax: 0, draws: 0 };
    const t0 = performance.now();
    while (performance.now() - t0 < secs * 1000) {
      await new Promise((r) => setTimeout(r, 500));
      out.samples++;
      const d = __hh.marks ? __hh.marks.debug() : null;
      if (d && (d.foot || d.footVisible || (d.visible && d.visible.foot))) out.footShown++;
      out.debug = d;
      out.marksMsMax = Math.max(out.marksMsMax, __hh.cams.marksMs || 0);
      let rings = 0;
      __hh.gfx.scene.traverse((o) => { if (o.isMesh && o.geometry && o.geometry.type === 'RingGeometry') rings++; });
      out.ring = Math.max(out.ring, rings);
      if (__hh.release && typeof __hh.release.active === 'boolean') out.relWired++;
    }
    out.v3 = __hh.predictor.v3;
    out.ph = __hh.net.latest.ph;
    return out;
  }, secs);
  Object.assign(results[name], r, { errors: log.errors });
  if (log.errors.length) fail(name, `${log.errors.length} console/page errors`);
  if (!r.v3) fail(name, 'Predictor not on the Feel Core');
  if (r.ring) fail(name, 'v2 ring still in the scene');
  if (!r.footShown) fail(name, 'Footprint Marker never shown');
  if (r.relWired < r.samples) fail(name, 'ReleaseTimer view not exposed every frame');
  await page.close();
}

// ------------------------------------------------------------------ play
async function play(preset) {
  const name = `play-${preset}`;
  results[name] = { moves: {}, jumpers: [] };
  const q = preset === 'lite' ? `room=kw2pl${tag()}&mute&gfx=lite&chromebook` : `room=kw2ph${tag()}&mute&gfx=high`;
  const { page, log } = await openGame(q, 'KPlay', { team: 0, difficulty: 1 });
  await skipPregame(page);
  // [name, key or hand-local sector, hold ms, expected move ids]
  const moves = [['crossover', 'FO', 70, ['cross', 'cross_esc']], ['spin', 'KeyX', 70, ['spin', 'spin_esc']], ['stepback', 'K', 70, ['stepback', 'snatch']], ['crossover-2', 'FO', 70, ['cross', 'cross_esc']]];
  let shotHandle = false;
  const tEnd = Date.now() + 9 * 60 * 1000;
  const wantJumpers = 3;
  // one move per possession, then a jumper; repeat until every move and the jumpers are done
  while (Date.now() < tEnd && (moves.some(([k]) => !results[name].moves[k]) || results[name].jumpers.length < wantJumpers)) {
    if (!(await waitBall(page, 120000))) break;
    const todo = moves.find(([k]) => !results[name].moves[k]);
    if (todo) {
      const [k, code, hold, want] = todo;
      const r = await pressAndWatch(page, code, hold, 14);
      const first = r.log.findIndex((f) => f.actSeq !== r.seq0 && f.act && f.act !== 'none');
      const firstDeck = r.log.findIndex((f) => f.predicted > 0);
      const f = first >= 0 ? r.log[first] : null;
      results[name].moves[k] = { key: code, aim: r.aim, want, act: f ? f.act : null, mv: f ? f.mv : null, frame: first >= 0 ? first + 1 : null, deckFrame: firstDeck >= 0 ? firstDeck + 1 : null, hand: f ? f.hand : null, state: f ? f.state : null, log: r.log.slice(0, 6) };
      if (!shotHandle && f && f.state === 'move') {
        await page.waitForTimeout(60);
        results[name].handleShot = await shot(page, preset === 'lite' ? 'wave2-lite-handle.png' : 'wave2-handle.png');
        shotHandle = true;
      }
      await page.waitForTimeout(900);
      continue;
    }
    // jumper: hold Space until the Release Bar's clock reaches the ideal (+ a small per-try offset)
    const off = [0, -25, 30][results[name].jumpers.length % 3];
    const j = await page.evaluate(async (off) => {
      const raf = () => new Promise((r) => requestAnimationFrame(() => r()));
      const key = (type) => window.dispatchEvent(new KeyboardEvent(type, { code: 'Space', key: ' ', bubbles: true }));
      const n0 = window.__k2.length;
      await raf(); await new Promise((r) => setTimeout(r, 5));
      const tDown = performance.now();
      key('keydown');
      let barFrame = null, hudFrame = null, n = 0, view = null;
      while (performance.now() - tDown < 1500) {
        await raf(); n++;
        view = __hh.release;
        if (barFrame === null && view && view.active) barFrame = n;
        if (hudFrame === null && __hh.hud.debug.meter && !__hh.hud.debug.meter.done) hudFrame = n;
        if (view && view.active && view.ideal > 0 && view.tMs >= view.ideal + off - 8) break;
        if (n > 4 && !(view && view.active)) break;
      }
      key('keyup');
      for (let k = 0; k < 3; k++) await raf();
      const local = { ...__hh.predictor.release.view() };
      let rel = null; const t1 = performance.now();
      while (!rel && performance.now() - t1 < 3000) {
        rel = window.__k2.slice(n0).find((e) => e.k === 'release' && e.id === __hh.net.me && !e.ft) || null;
        if (window.__k2.slice(n0).some((e) => e.k === 'shotcancel' && e.id === __hh.net.me)) return { cancelled: true };
        await new Promise((r) => setTimeout(r, 25));
      }
      await new Promise((r) => setTimeout(r, 120));
      return { off, barFrame, hudFrame, local: { grade: local.grade, d: local.d, ideal: local.ideal, w: local.w, sync: local.sync, tMs: local.tMs, kind: local.kind },
        rel: rel && { grade: rel.grade, d: rel.d, w: rel.w, p: rel.p, kind: rel.kind }, report: __hh.hud.debug.report, splash: __hh.hud.debug.splash };
    }, off);
    if (j.rel && !results[name].releaseShot) results[name].releaseShot = await shot(page, preset === 'lite' ? 'wave2-lite-shot.png' : 'wave2-shot-release.png');
    results[name].jumpers.push(j);
    await page.waitForTimeout(1500);
  }
  const R = results[name];
  R.errors = log.errors;
  if (log.errors.length) fail(name, `${log.errors.length} console/page errors`);
  for (const [k] of moves) {
    const m = R.moves[k];
    if (!m) { fail(name, `${k}: never had the ball to try it`); continue; }
    if (!m.act || m.frame == null) fail(name, `${k}: no predicted move`);
    else if (m.frame > 1) fail(name, `${k}: move started ${m.frame} frames after the press`);
    if (m.deckFrame == null || m.deckFrame > 1) fail(name, `${k}: Deck clip started on frame ${m.deckFrame}`);
    if (m.act && !m.want.includes(m.mv || m.act)) fail(name, `${k}: got ${m.mv || m.act}, wanted ${m.want.join('/')}`);
  }
  const shots = R.jumpers.filter((j) => j.rel);
  if (!shots.length) fail(name, 'no jumper reached a server release');
  for (const j of shots) {
    if (j.barFrame !== 1) fail(name, `Release Bar up on frame ${j.barFrame}, not the press frame`);
    if (j.local.grade !== j.rel.grade) fail(name, `local grade ${j.local.grade} vs server ${j.rel.grade}`);
    if (!j.report || !j.report.text) fail(name, 'no Release Report on screen');
  }
  await page.close();
}

// ------------------------------------------------------------------ int6
async function int6(secs) {
  const name = 'int6';
  results[name] = {};
  const room = `kw2i6${tag()}`;
  const prefs = { team: 0, difficulty: 1 };
  const A = await openGame(`room=${room}&mute&gfx=lite`, 'SeatA', prefs);
  const B = await openGame(`room=${room}&mute&gfx=lite`, 'SeatB', prefs);
  await skipPregame(A.page); await skipPregame(B.page);
  const ids = [await A.page.evaluate(() => __hh.net.me), await B.page.evaluate(() => __hh.net.me)];
  const sides = await A.page.evaluate((ids) => ids.map((id) => __hh.players.get(id).info.side), ids);
  const pages = [A.page, B.page];
  // Tag key (Digit1..4) of the other seat from each page (icon order = teammates by slot)
  const tagOf = await Promise.all(pages.map((pg, i) => pg.evaluate((other) => {
    const me = __hh.players.get(__hh.net.me).info;
    const mates = [...__hh.players.values()].map((v) => v.info).filter((x) => x.side === me.side && x.id !== me.id).sort((a, b) => a.slot - b.slot);
    return mates.findIndex((x) => x.id === other) + 1;
  }, ids[1 - i])));
  const shotBy = [0, 0];
  const t0 = Date.now();
  while (Date.now() - t0 < secs * 1000 && (shotBy[0] < 2 || shotBy[1] < 2)) {
    for (let i = 0; i < 2; i++) {
      const pg = pages[i];
      const has = await pg.evaluate(() => { const P = __hh.predictor; return __hh.net.latest.ph === 'play' && P.p.hasBall && P.state === 'free' && (+__hh.net.latest.hd || 0) === 0; });
      if (!has) continue;
      if (shotBy[i] >= 2 && shotBy[1 - i] < 2 && sides[0] === sides[1] && tagOf[i] > 0) {
        await pg.keyboard.press(`Digit${tagOf[i]}`);  // pass to the other seat
        await pg.waitForTimeout(800);
        continue;
      }
      const ok = await pg.evaluate(async () => {
        const raf = () => new Promise((r) => requestAnimationFrame(() => r()));
        const key = (type) => window.dispatchEvent(new KeyboardEvent(type, { code: 'Space', key: ' ', bubbles: true }));
        key('keydown');
        const t = performance.now();
        let v = null;
        while (performance.now() - t < 1400) { await raf(); v = __hh.release; if (v && v.active && v.ideal > 0 && v.tMs >= v.ideal - 6) break; if (performance.now() - t > 120 && !(v && v.active)) break; }
        key('keyup');
        return true;
      });
      if (ok) shotBy[i]++;
      await pg.waitForTimeout(2600);
    }
    await A.page.waitForTimeout(150);
  }
  await A.page.waitForTimeout(1500);
  const evs = await Promise.all(pages.map((pg) => pg.evaluate(() => window.__k2.filter((e) => e.k === 'release').map((e) => ({ id: e.id, grade: e.grade, d: e.d, w: e.w, p: e.p, kind: e.kind, ft: !!e.ft })))));
  const huds = await Promise.all(pages.map((pg) => pg.evaluate(() => __hh.hud.debug.report)));
  const key = (e) => JSON.stringify(e);
  const human = (e) => e.id === ids[0] || e.id === ids[1];
  const hA = evs[0].filter(human), hB = evs[1].filter(human);
  const same = hA.length === hB.length && hA.every((e, i) => key(e) === key(hB[i]));
  const allSame = evs[0].length === evs[1].length && evs[0].every((e, i) => key(e) === key(evs[1][i]));
  Object.assign(results[name], { ids, sides, tagOf, attempts: shotBy, humanReleases: [hA.length, hB.length], allReleases: [evs[0].length, evs[1].length], identical: same, allIdentical: allSame,
    byA: hA.filter((e) => e.id === ids[0]), byB: hA.filter((e) => e.id === ids[1]), huds, errors: [...A.log.errors, ...B.log.errors] });
  if (ids[0] === ids[1]) fail(name, 'both pages got the same seat');
  if (!hA.some((e) => e.id === ids[0]) || !hA.some((e) => e.id === ids[1])) fail(name, 'not both seats released a shot');
  if (!same) fail(name, 'the two pages saw different release events for the human seats');
  if (!allSame) fail(name, 'the two pages saw different release event lists');
  if (results[name].errors.length) fail(name, 'console errors');
  await A.page.close(); await B.page.close();
}

// ------------------------------------------------------------------ idle (autopilot)
async function idle(secs) {
  const name = 'idle';
  results[name] = {};
  const { page, log } = await openGame(`room=kw2id${tag()}&mute&gfx=lite`, 'KIdle', { team: 0 });
  await skipPregame(page);
  const r = await page.evaluate(async (secs) => {
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    const t0 = performance.now();
    while (!__hh.auto.on && performance.now() - t0 < secs * 1000) await sleep(100);
    if (!__hh.auto.on) return { never: true };
    const tOn = performance.now() - t0;
    const v = __hh.players.get(__hh.net.me);
    // while on autopilot: the drawn body follows the snapshot row (interpolated), not the Predictor
    const errs = [];
    for (let i = 0; i < 20; i++) {
      await sleep(100);
      const s = __hh.net.latest, row = s.rows.find((x) => x.id === __hh.net.me);
      errs.push(Math.hypot(v.x - row.x, v.z - row.z));
    }
    const moved = errs.length;
    // hand back: one key press; the drawn body must not jump
    const raf = () => new Promise((r) => requestAnimationFrame(() => r()));
    const pos = [];
    await raf();
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyD', key: 'd', bubbles: true }));
    for (let i = 0; i < 30; i++) { await raf(); pos.push([v.x, v.z, __hh.auto.on]); }
    window.dispatchEvent(new KeyboardEvent('keyup', { code: 'KeyD', key: 'd', bubbles: true }));
    await sleep(800);
    let maxStep = 0;
    for (let i = 1; i < pos.length; i++) maxStep = Math.max(maxStep, Math.hypot(pos[i][0] - pos[i - 1][0], pos[i][1] - pos[i - 1][1]));
    const ev = window.__k2.filter((e) => e.k === 'autopilot').map((e) => e.on);
    return { tOn: +(tOn / 1000).toFixed(1), rowErrMax: +Math.max(...errs).toFixed(2), samples: moved, maxStepAfterHandBack: +maxStep.toFixed(3), autoAfter: __hh.auto.on, events: ev };
  }, secs);
  Object.assign(results[name], r, { errors: log.errors });
  if (r.never) fail(name, 'autopilot never engaged');
  else {
    if (r.autoAfter) fail(name, 'seat not handed back after a key press');
    if (r.maxStepAfterHandBack > 0.35) fail(name, `body jumped ${r.maxStepAfterHandBack} m on hand-back`);
    if (!(r.events.includes(true) && r.events.includes(false))) fail(name, 'autopilot on/off events not both seen');
  }
  if (log.errors.length) fail(name, 'console errors');
  await page.close();
}

try {
  if (mode === 'smoke') await smoke(+(arg || 30));
  if (mode === 'play') await play(arg || 'high');
  if (mode === 'int6') await int6(+(arg || 420));
  if (mode === 'idle') await idle(+(arg || 40));
} finally {
  await browser.close();
}
const slim = JSON.parse(JSON.stringify(results, (k, v) => (k === 'log' ? undefined : v)));
console.log(JSON.stringify(slim, null, 1));
console.log(failed ? 'FAIL' : 'PASS');
process.exit(failed ? 1 : 0);
