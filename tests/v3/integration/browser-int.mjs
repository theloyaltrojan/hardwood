// Package K browser integration checks (not part of `npm test`: needs a running server and Playwright).
//   int1   INT-1: a muted game for N seconds (default 190) at ?gfx=high and at ?gfx=lite&chromebook:
//          0 page errors, 0 console errors, 0 HTTP >= 400, 0 "missing" warnings for core clips;
//          the game advances (clock runs, players animate on v3 clips), perf summary from __hh.perf.
//          Saves screenshots/v3/<SHOT_PREFIX>-{tipoff,halfcourt,courtside,lite}.png (SHOT_PREFIX env,
//          default wave1; halfcourt / lite wait for a set half-court possession, courtside is the
//          Sideline TV angle for one frame).
//   mp     two seats (two pages) in one room: both hold a direction; each page's own body moves on
//          its predicted state, and each page sees the other seat's body move (snapshot rows).
//   t17    GP T17 / ANIM T6 (local anticipation): a spin press (KeyX) with the ball starts the
//          predicted clip on the press frame: Deck act within one rendered frame of the keydown.
// Usage: PORT=9610 PLAYWRIGHT=<path to playwright/index.mjs> CHROME=<chromium binary> \
//        node tests/v3/integration/browser-int.mjs int1|mp|t17|all [seconds]
// Exits non-zero when a criterion fails.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const { chromium } = await import(process.env.PLAYWRIGHT || 'playwright');
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const SHOTS = path.join(ROOT, 'screenshots', 'v3');
const PORT = process.env.PORT || 9610;
const mode = process.argv[2] || 'all';
const secs = +(process.argv[3] || 190);
// core clips = every clip anims.json ships (Wave 1 pack); a "missing" warning for one of them is a failure
const META = JSON.parse(fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '../../../client/models/anims.json'), 'utf8'));
const CORE = new Set(Object.keys(META.clips || {}));
const coreMissingIn = (warns) => warns.filter((w) => { const m = /animation clip "([^"]+)" missing/.exec(w); return m && CORE.has(m[1]); });
const browser = await chromium.launch({
  headless: true,
  executablePath: process.env.CHROME || '/Applications/Chromium.app/Contents/MacOS/Chromium',
  args: (process.env.GLARGS || '--use-angle=metal,--enable-gpu,--ignore-gpu-blocklist').split(','),
});
const results = {};
let failed = false;
const fail = (name, why) => { failed = true; (results[name].fails ||= []).push(why); };

async function openGame(query, name = 'KBot') {
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  const log = { errors: [], warns: [], http: [] };
  page.on('pageerror', (e) => log.errors.push(String(e)));
  page.on('response', (r) => { if (r.status() >= 400) log.http.push(`${r.status()} ${r.url()}`); });
  page.on('console', (m) => { if (m.type() === 'error') log.errors.push(m.text()); else if (m.type() === 'warning') log.warns.push(m.text()); });
  await page.goto(`http://localhost:${PORT}/?${query}`);
  await page.waitForFunction(() => window.__hh && __hh.hud && __hh.hud.lobbyVisible, null, { timeout: 30000 });
  await page.evaluate((n) => { document.querySelector('[data-k=name]').value = n; document.querySelector('.lb-play').click(); }, name);
  await page.waitForFunction(() => __hh.net.latest && __hh.net.me != null && __hh.pred.ready, null, { timeout: 120000 });
  return { page, log };
}
const skipPregame = (page) => page.evaluate(async () => {
  const t0 = performance.now();
  while (__hh.net.latest.ph !== 'play' && performance.now() - t0 < 40000) { __hh.net.send({ t: 'skip' }); await new Promise((r) => setTimeout(r, 300)); }
  return __hh.net.latest.ph;
});
const shot = async (page, file) => { fs.mkdirSync(SHOTS, { recursive: true }); await page.screenshot({ path: path.join(SHOTS, file) }); return file; };
const PREFIX = process.env.SHOT_PREFIX || 'wave1';
// a set half-court possession: live play, ball held past the 3-point arc's depth, ≥ 8 bodies in that half
const waitHalfcourt = (page, ms = 60000) => page.waitForFunction(() => {
  const s = __hh.net.latest;
  if (!s || s.ph !== 'play' || !(s.b[3] === 0 || s.b[3] === 'held')) return false;
  const bx = s.b[0];
  if (Math.abs(bx) < 6 || Math.abs(bx) > 12.5) return false;
  let n = 0;
  for (const v of __hh.players.values()) if (Math.sign(v.x) === Math.sign(bx)) n++;
  return n >= 8 && __hh.cams.state.layer === 'RIG';
}, null, { timeout: ms, polling: 100 }).then(() => true, () => false);

async function int1(preset) {
  const name = `int1-${preset}`;
  results[name] = {};
  const q = preset === 'lite' ? `room=kint1l${Date.now() % 1e5}&mute&gfx=lite&chromebook` : `room=kint1h${Date.now() % 1e5}&mute&gfx=high`;
  const { page, log } = await openGame(q);
  await skipPregame(page);
  await page.waitForTimeout(1500);
  if (preset === 'high' && PREFIX === 'wave1') results[name].tipoff = await shot(page, 'wave1-tipoff.png');
  const r = await page.evaluate(async (secs) => {
    __hh.perf.reset();
    const s0 = __hh.net.latest;
    const out = { clock0: [s0.q, s0.c], frames: 0, samples: 0, layers: {}, cull: {}, clips: new Set(), v3: null, tiers: {} };
    let fr = 0; (function loop() { fr++; requestAnimationFrame(loop); })();
    const t0 = performance.now();
    while (performance.now() - t0 < secs * 1000) {
      await new Promise((r) => setTimeout(r, 1000));
      out.samples++;
      const st = __hh.cams.state;
      out.layers[st.layer] = (out.layers[st.layer] || 0) + 1;
      out.cull[String(st.nearCullZ)] = (out.cull[String(st.nearCullZ)] || 0) + 1;
      for (const v of __hh.players.values()) {
        const d = v.animDebug();
        if (d.clip) out.clips.add(d.clip);
        for (const e of d.base || []) if (e.w > 0.3 && e.clip) out.clips.add(e.clip);
        out.v3 = d.bank.v3;
      }
      for (const t of __hh.tiers.values()) out.tiers[t] = (out.tiers[t] || 0) + 1;
    }
    const s1 = __hh.net.latest;
    out.frames = fr; out.fps = fr / secs; out.clock1 = [s1.q, s1.c, s1.ph]; out.score = s1.s;
    out.clips = [...out.clips]; out.perf = __hh.perf.summary(); out.gfx = __hh.gfx.preset;
    out.ext = !!(__hh.world && __hh.world.ext);
    return out;
  }, secs);
  results[name].halfcourtMoment = await waitHalfcourt(page);
  if (preset === 'high') {
    results[name].halfcourt = await shot(page, `${PREFIX}-halfcourt.png`);
    // courtside: the Sideline TV angle across the court for one screenshot, then back
    await page.evaluate(() => __hh.cams.setSettings({ angle: 'tv' }));
    await page.waitForTimeout(1600);
    results[name].courtside = await shot(page, `${PREFIX}-courtside.png`);
    await page.evaluate(() => __hh.cams.setSettings({ angle: 'courtsight' }));
  } else results[name].lite = await shot(page, `${PREFIX}-lite.png`);
  const coreMissing = coreMissingIn(log.warns);
  Object.assign(results[name], { ...r, errors: log.errors, http: log.http, coreMissing, warns: log.warns.slice(0, 12) });
  if (log.errors.length) fail(name, `${log.errors.length} console/page errors`);
  if (log.http.length) fail(name, `${log.http.length} HTTP errors`);
  if (coreMissing.length) fail(name, `core clips missing: ${coreMissing.join(' | ')}`);
  if (!r.v3) fail(name, 'v3 clip bank not loaded');
  const advanced = r.clock1[0] > r.clock0[0] || r.clock1[1] < r.clock0[1] - 30;
  if (!advanced) fail(name, `game clock did not advance (${r.clock0} → ${r.clock1})`);
  await page.close();
}

async function mp() {
  const name = 'mp';
  results[name] = {};
  const room = `kmp${Date.now() % 1e5}`;
  const A = await openGame(`room=${room}&mute&gfx=lite`, 'SeatA');
  const B = await openGame(`room=${room}&mute&gfx=lite`, 'SeatB');
  await skipPregame(A.page); await skipPregame(B.page);
  const ids = [await A.page.evaluate(() => __hh.net.me), await B.page.evaluate(() => __hh.net.me)];
  const pos = (page) => page.evaluate(() => Object.fromEntries([...__hh.players].map(([id, v]) => [id, [+v.x.toFixed(2), +v.z.toFixed(2)]])));
  const p0 = [await pos(A.page), await pos(B.page)];
  // both hold W (and Shift sprint) for 2.5 s at the same time
  await Promise.all([A.page, B.page].map(async (pg) => { await pg.bringToFront(); await pg.keyboard.down('ShiftLeft'); await pg.keyboard.down('KeyW'); }));
  await Promise.all([A.page.waitForTimeout(2500), B.page.waitForTimeout(2500)]);
  await Promise.all([A.page, B.page].map(async (pg) => { await pg.keyboard.up('KeyW'); await pg.keyboard.up('ShiftLeft'); }));
  await A.page.waitForTimeout(400);
  const p1 = [await pos(A.page), await pos(B.page)];
  const d = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
  const r = {
    ids,
    aOwn: d(p1[0][ids[0]], p0[0][ids[0]]), bOwn: d(p1[1][ids[1]], p0[1][ids[1]]),
    aSeesB: d(p1[0][ids[1]], p0[0][ids[1]]), bSeesA: d(p1[1][ids[0]], p0[1][ids[0]]),
    agreeA: d(p1[0][ids[0]], p1[1][ids[0]]), agreeB: d(p1[0][ids[1]], p1[1][ids[1]]),
  };
  Object.assign(results[name], r, { errors: [...A.log.errors, ...B.log.errors] });
  if (ids[0] === ids[1]) fail(name, 'both pages got the same seat');
  for (const k of ['aOwn', 'bOwn', 'aSeesB', 'bSeesA']) if (!(r[k] > 1.0)) fail(name, `${k} moved only ${r[k].toFixed(2)} m`);
  for (const k of ['agreeA', 'agreeB']) if (!(r[k] < 1.0)) fail(name, `${k}: pages disagree by ${r[k].toFixed(2)} m`);
  if (results[name].errors.length) fail(name, 'console errors');
  await A.page.close(); await B.page.close();
}

async function t17() {
  const name = 't17';
  results[name] = {};
  const { page, log } = await openGame(`room=kt17${Date.now() % 1e5}&mute&gfx=high`, 'KT17');
  await skipPregame(page);
  // wait until our seat has the ball and is free
  const ok = await page.waitForFunction(() => __hh.pred.hasBall && __hh.pred.state === 'free' && __hh.net.latest.ph === 'play', null, { timeout: 60000 }).then(() => true, () => false);
  if (!ok) { fail(name, 'never had the ball'); await page.close(); return; }
  const r = await page.evaluate(async () => {
    const v = __hh.players.get(__hh.net.me);
    const frames = [];
    let n = 0;
    await new Promise((res) => {
      const t = () => {
        const d = v.animDebug();
        frames.push({ n, act: d.act ? d.act.key : null, want: d.act ? d.act.want : null, pending: d.act ? !!d.act.pending : null, predicted: d.counters.predicted || 0, predKey: __hh.pred.animKey });
        n++;
        if (n === 2) window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyX', key: 'x' }));
        if (n === 3) window.dispatchEvent(new KeyboardEvent('keyup', { code: 'KeyX', key: 'x' }));
        if (n < 12) requestAnimationFrame(t); else res();
      };
      requestAnimationFrame(t);
    });
    return { frames, predicted: v.deck.counters.predicted || 0 };
  });
  results[name] = { ...r, errors: log.errors };
  // the predicted spin must reach the Deck by the frame after the keydown frame (press read on the next input step)
  const pressFrame = 2;
  const firstAct = r.frames.findIndex((f) => f.predicted > (r.frames[0].predicted || 0));
  results[name].firstActFrame = firstAct;
  if (!(r.predicted > 0)) fail(name, 'Deck never received a predicted key');
  else if (firstAct < 0 || firstAct - pressFrame > 1) fail(name, `predicted act appeared ${firstAct - pressFrame} frames after the press`);
  await page.close();
}

try {
  if (mode === 'int1' || mode === 'all') { await int1('high'); await int1('lite'); }
  if (mode === 'mp' || mode === 'all') await mp();
  if (mode === 't17' || mode === 'all') await t17();
} finally {
  await browser.close();
}
console.log(JSON.stringify(results, null, 1));
console.log(failed ? 'FAIL' : 'PASS');
process.exit(failed ? 1 : 0);
