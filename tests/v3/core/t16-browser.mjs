// GP T16 in a real, muted browser (not part of `npm test`: needs a running server and Playwright).
// Real key events through the game's input path (input.js sub-frame edges → wire e/eu → server):
// for each West hold the server's `release` event d must equal hold − ideal within ±3 ms, where
// hold = keyup.timeStamp − keydown.timeStamp (the wall time the player held West) and ideal = the
// jittered ideal of that shot (the Release Bar's ReleaseTimer: shared shotSetup with the room seed,
// = the server's). Also checks the Release Bar's local grade on the release frame against the
// server's grade, and that the Release Bar is up on the press frame.
// Usage: PORT=9510 PLAYWRIGHT=<path to playwright/index.mjs> [CHROME=<chromium binary>] \
//        node tests/v3/core/t16-browser.mjs [lite|high] [trials]
// Exits non-zero when a trial fails, or when no trial ran (the seat never got the ball).
const { chromium } = await import(process.env.PLAYWRIGHT || 'playwright');
const PORT = process.env.PORT || 9510, preset = process.argv[2] || 'lite', trials = +(process.argv[3] || 20);
// GPU flags as the ANIM probes use them: software GL in headless Chromium renders far below 60 fps,
// and a starved rAF makes input frames late (the server's drift check then grades Way Late)
const launch = { headless: true, args: (process.env.GLARGS || '--use-angle=metal,--enable-gpu,--ignore-gpu-blocklist').split(',') };
if (process.env.CHROME) launch.executablePath = process.env.CHROME;
const browser = await chromium.launch(launch);
const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
const errors = [];
page.on('pageerror', (e) => errors.push(String(e)));
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
const q = preset === 'lite' ? `room=a16l${Date.now() % 1e5}&mute&chromebook&gfx=lite` : `room=a16h${Date.now() % 1e5}&mute&gfx=${preset}`;
await page.goto(`http://localhost:${PORT}/?${q}`);
await page.waitForFunction(() => window.__hh && __hh.hud && __hh.hud.lobbyVisible, null, { timeout: 30000 });
await page.evaluate(() => {
  const n = document.querySelector('[data-k=name]') || document.querySelector('input[placeholder="Your name"]');
  if (n) { n.value = 'A16'; n.dispatchEvent(new Event('input', { bubbles: true })); }
  (document.querySelector('.lb-play') || [...document.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Play')).click();
});
await page.waitForFunction(() => __hh.net.latest && __hh.net.me != null && __hh.predictor.p.ready, null, { timeout: 120000 });
await page.evaluate(async () => { const t0 = performance.now(); while (__hh.net.latest.ph !== 'play' && performance.now() - t0 < 40000) { __hh.net.send({ t: 'skip' }); await new Promise((r) => setTimeout(r, 300)); } });

// Our seat's events as the Predictor receives them (main.js handleEvent → predictor.onEvent).
await page.evaluate(() => {
  const P = __hh.predictor, f = P.onEvent.bind(P);
  window.__a16 = [];
  P.onEvent = (e) => { if (e && e.id === __hh.net.me) window.__a16.push({ ...e }); return f(e); };
});

// One trial: wait for the ball (free, live play), hold West `holdMs`, collect local + server data.
const trial = (holdMs) => page.evaluate(async (holdMs) => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const P = __hh.predictor, net = __hh.net;
  const t00 = performance.now();
  // our ball, standing still-ish in the frontcourt-ish: any free live-play possession will do
  while (performance.now() - t00 < 90000 && !(P.p.hasBall && P.state === 'free' && net.latest.ph === 'play')) {
    // ask for the ball when a teammate has it (Pass button = call for the ball off the ball)
    await sleep(50);
  }
  if (!P.p.hasBall) return { skip: 'no ball within 90 s' };
  let nf = 0; const tf = performance.now(); await new Promise((r) => { const f = () => { nf++; if (performance.now() - tf < 250) requestAnimationFrame(f); else r(); }; requestAnimationFrame(f); });
  const fps = nf / ((performance.now() - tf) / 1000);
  const n0 = window.__a16.length;
  let down = null, up = null, atPress = null, atRelease = null;
  const key = (type, code) => { const e = new KeyboardEvent(type, { code, key: ' ', bubbles: true }); window.dispatchEvent(e); return e.timeStamp; };
  // the press: mid-frame like a real key
  await new Promise((r) => requestAnimationFrame(() => setTimeout(r, 5)));
  const ver0 = P.release.ver;
  down = key('keydown', 'Space');
  await new Promise((r) => requestAnimationFrame(() => r()));
  await new Promise((r) => requestAnimationFrame(() => r()));
  atPress = { ...P.release.view(), state: P.state, started: P.release.ver !== ver0 };
  const rest = holdMs - (performance.now() - down);
  if (rest > 0) await sleep(rest);
  up = key('keyup', 'Space');
  for (let k = 0; k < 4; k++) await new Promise((r) => requestAnimationFrame(() => r()));
  atRelease = { ...P.release.view(), idealJ: P.release.idealJ };
  const t1 = performance.now();
  let rel = null, start = null;
  while (performance.now() - t1 < 3000 && !rel) {
    for (const e of window.__a16.slice(n0)) {
      if (e.k === 'release' && !e.ft) rel = e;
      if (e.k === 'shotstart') start = e;
      if (e.k === 'shotcancel') return { skip: 'shot cancelled', hold: up - down };
    }
    await sleep(30);
  }
  await sleep(800);
  const tail = window.__a16.slice(n0).map((e) => e.k);
  return { hold: up - down, atPress, atRelease, rel, start, tail, st: P.state, fps };
}, holdMs);

const rows = [];
let fails = 0;
for (let i = 0; i < trials; i++) {
  const holdMs = 380 + ((i * 37) % 300);
  const r = await trial(holdMs);
  if (r.skip) { console.log(`#${i} skipped: ${r.skip}`); if (/no ball/.test(r.skip)) break; continue; }
  if (!r.rel || !Number.isFinite(+r.rel.d)) { console.log(`#${i} no v3 server release d (event: ${JSON.stringify(r.rel)}; our events ${JSON.stringify(r.tail)}; bar at press ${JSON.stringify(r.atPress)}; at release ${JSON.stringify(r.atRelease)})`); fails++; continue; }
  const expect = r.hold - r.atRelease.idealJ;
  const err = r.rel.d - expect;
  const ok = Math.abs(err) <= 3 && r.atPress.started && r.atRelease.grade === (r.rel.grade ?? r.rel.label);
  if (!ok) fails++;
  rows.push({ i, hold: +r.hold.toFixed(1), ideal: +r.atRelease.idealJ.toFixed(1), srvD: r.rel.d, expect: +expect.toFixed(1), err: +err.toFixed(1), local: r.atRelease.grade, srv: r.rel.grade ?? r.rel.label, barOnPress: r.atPress.started, sync: r.atRelease.sync });
  console.log(`#${i} hold ${r.hold.toFixed(1)} ms  ideal ${r.atRelease.idealJ.toFixed(1)}  server d ${r.rel.d}  expected ${expect.toFixed(1)}  err ${err.toFixed(1)}  grade local ${r.atRelease.grade} / server ${r.rel.grade ?? r.rel.label}  fps ${r.fps.toFixed(0)}  ${ok ? 'ok' : 'FAIL'}`);
}
await browser.close();
const errs = errors.filter((e) => !/favicon/.test(e));
if (errs.length) console.log('page errors:', errs.slice(0, 5));
console.log(JSON.stringify({ trials: rows.length, fails, maxErr: rows.reduce((m, r) => Math.max(m, Math.abs(r.err)), 0) }));
if (!rows.length || fails) process.exit(1);
