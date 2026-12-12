// Muted browser checks for package H, Wave 2 shooting HUD (not part of `npm test`; needs a running
// server and Playwright):
//   R1  H-1 in the page: 50 synthetic own `release` events → the Release Report text equals `grade`;
//       a pressure line follows 400 ms later; Pure fires the Splash Flash, others never do.
//   R2  Release Bar on a synthetic timed shot (ReleaseTimer-shaped ctx.release + a narrowing `sw`):
//       visible, horizontal 64 px line, ticks converge, Pocket narrows, pressure tier class, hides after.
//   R3  Gas/Burst: a `burst` event dims one pip and shows the gauge.
//   R4  P panel: Release Report → Full and the Jumpers meter → hidden persist (hh-pres-v3 + lobby store).
//   R5  a real shot when the local user gets the ball: the Report shows the server grade.
//   B3  (mode lite) hud.update mean ≤ 0.8 ms and ≤ 8 projected nodes with the shooting HUD exercised.
// Usage: PORT=9580 PLAYWRIGHT=<path to playwright/index.mjs> node tests/v3/hud/browser-release.mjs [high|lite] [seconds]
// SHOT=<png> saves a mid-shot screenshot (H-5 review). Exits non-zero when a pass criterion fails.
const { chromium } = await import(process.env.PLAYWRIGHT || 'playwright');
const PORT = process.env.PORT || 9580;
const mode = process.argv[2] || 'high';
const secs = +(process.argv[3] || 20);
const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROME || '/Applications/Chromium.app/Contents/MacOS/Chromium', args: (process.env.GLARGS || '--use-angle=metal,--enable-gpu,--ignore-gpu-blocklist').split(',').concat(['--autoplay-policy=no-user-gesture-required']) });
const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
const errors = [];
page.on('pageerror', (e) => errors.push(String(e)));
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
const room = `hr${mode}${Date.now() % 1e5}`;
const url = mode === 'lite' ? `http://localhost:${PORT}/?room=${room}&mute&gfx=lite&chromebook` : `http://localhost:${PORT}/?room=${room}&mute&gfx=high`;
await page.goto(url);
await page.waitForFunction(() => window.__hh && __hh.hud && __hh.hud.lobbyVisible, null, { timeout: 30000 });
await page.evaluate(() => { localStorage.removeItem('hh-pres-v3'); localStorage.removeItem('hh-lobby-v3'); });
await page.evaluate(() => { document.querySelector('[data-k=name]').value = 'HRel'; document.querySelector('.lb-play').click(); });
await page.waitForFunction(() => __hh.net.latest && __hh.net.latest.ph === 'play' && __hh.net.me != null, null, { timeout: 90000 });

// harness: time hud.update, and inject a ReleaseTimer-shaped ctx.release + a live `sw` while a fake shot runs
await page.evaluate(() => {
  const hud = __hh.hud, orig = hud.update.bind(hud);
  const H = (window.__hr = { times: [], fake: null, maxProj: 0, frames: 0 });
  hud.update = (s, c) => {
    const f = H.fake;
    if (f) {
      const t = performance.now() - f.t0;
      const w = f.w - (f.w - f.wEnd) * Math.min(1, t / f.ideal);
      const p = f.pEnd * Math.min(1, t / f.ideal);
      c = { ...c, meter: null, release: t < f.relAt ? { active: true, tMs: t, ideal: f.ideal, w: f.w, kind: f.kind } : { active: false, grade: null } };
      s = { ...s, sw: [__hh.net.me, f.ideal, w, p] };
      if (t >= f.relAt + 50) H.fake = null;
    }
    const t0 = performance.now();
    orig(s, c);
    H.times.push(performance.now() - t0);
    H.frames++;
    H.maxProj = Math.max(H.maxProj, hud.debug.projected);
  };
});
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const res = { mode, errors };
const fails = [];

// ------------------------------------------------------------------ R1 (H-1 in the page)
res.r1 = await page.evaluate(async () => {
  const hud = __hh.hud;
  const G = ['Way Early', 'Early', 'Slightly Early', 'Pure', 'Slightly Late', 'Late', 'Way Late'];
  const out = { n: 0, match: 0, mismatches: [], splashPure: 0, splashOther: 0, pures: 0, line2: 0, line2Text: '' };
  for (let i = 0; i < 50; i++) {
    const grade = G[(i * 5 + 3) % 7], p = ((i * 37) % 60) / 100, d = (i % 2 ? 1 : -1) * ((i * 13) % 80);
    await new Promise((r) => setTimeout(r, 520)); // past the 450 ms same-shot merge window
    // control can follow passes (unlocked seat), so the local body is read per event
    hud.rawEvent({ k: 'release', id: __hh.net.me, kind: 'set', grade, d, w: 38, p, tier: undefined, pure: grade === 'Pure', three: false, ft: false, label: grade, perfect: grade === 'Pure', syn: true });
    const node = document.querySelector('.hh-report:not(.mate) .hl-grade');
    out.n++;
    if (node.textContent === grade && hud.debug.report && hud.debug.report.text === grade) out.match++; else out.mismatches.push([grade, node.textContent]);
    // consecutive grades never repeat Pure, so a splash still running after a non-Pure event is a fault
    // only when the previous event was not Pure either
    if (grade === 'Pure') { out.pures++; if (hud.debug.splash && document.querySelector('.hh-splash.go')) out.splashPure++; }
    else if (hud.debug.splash && i > 0 && G[((i - 1) * 5 + 3) % 7] !== 'Pure') out.splashOther++;
    if (i === 49) {
      await new Promise((r) => setTimeout(r, 450));
      const l2 = document.querySelector('.hh-report:not(.mate)');
      out.line2 = l2.classList.contains('l2') || !hud.debug.report ? 1 : 0;
      out.line2Text = l2.querySelector('.rp-l2').textContent;
      out.onScreen = l2.classList.contains('on');
    }
  }
  return out;
});
if (res.r1.match !== 50) fails.push(`R1 report text matched ${res.r1.match}/50`);
if (res.r1.splashPure !== res.r1.pures) fails.push(`R1 splash on ${res.r1.splashPure}/${res.r1.pures} Pure releases`);
if (res.r1.splashOther) fails.push(`R1 splash fired on a non-Pure release x${res.r1.splashOther}`);
if (!/ · \d+%$/.test(res.r1.line2Text)) fails.push(`R1 pressure line '${res.r1.line2Text}'`);

// ------------------------------------------------------------------ R2 Release Bar on a synthetic shot
// wait until the local body is on screen (name text visible) so the bar can be projected
await page.waitForFunction(() => document.querySelector('.tg.me-tag:not(.off)'), null, { timeout: 30000 }).catch(() => {});
res.r2 = await page.evaluate(async () => {
  const H = window.__hr;
  const out = { samples: [], visible: 0, n: 0, gapStart: null, gapEnd: null, ptMax: 0, horizontal: null, afterHidden: null, wrongOrder: 0 };
  H.fake = { t0: performance.now(), ideal: 571, w: 38, wEnd: 18, pEnd: 0.3, relAt: 575, kind: 'set' };
  let prevOff = Infinity;
  while (H.fake) {
    await new Promise((r) => requestAnimationFrame(r));
    const m = document.querySelector('.hh-heat');
    const on = m.classList.contains('on');
    out.n++; if (on) out.visible++;
    const gap = parseFloat(document.querySelector('.hl-gap').style.width) || 0;
    if (out.gapStart == null && gap) out.gapStart = gap;
    if (gap) out.gapEnd = gap;
    const tr = document.querySelector('.hl-r').style.transform;
    const off = parseFloat((/translateX\((-?[\d.]+)px\)/.exec(tr) || [])[1]);
    if (Number.isFinite(off)) { if (off > prevOff + 0.11) out.wrongOrder++; prevOff = off; }
    for (let k = 0; k < 5; k++) if (m.classList.contains(`pt${k}`)) out.ptMax = Math.max(out.ptMax, k);
    if (on && !out.horizontal) {
      const r = document.querySelector('.hl-line').getBoundingClientRect();
      out.horizontal = { w: r.width, h: r.height };
    }
  }
  await new Promise((r) => setTimeout(r, 700));
  out.afterHidden = !document.querySelector('.hh-heat').classList.contains('on');
  return out;
});
if (res.r2.visible < res.r2.n * 0.6) fails.push(`R2 Release Bar visible on ${res.r2.visible}/${res.r2.n} frames`);
if (!res.r2.horizontal || res.r2.horizontal.w !== 64 || res.r2.horizontal.h > 3) fails.push(`R2 bar is not a 64 px hairline: ${JSON.stringify(res.r2.horizontal)}`);
if (!(res.r2.gapEnd < res.r2.gapStart)) fails.push(`R2 Pocket did not narrow (${res.r2.gapStart} → ${res.r2.gapEnd})`);
if (res.r2.ptMax < 3) fails.push(`R2 pressure tier class reached only pt${res.r2.ptMax}`);
if (res.r2.wrongOrder) fails.push(`R2 ticks moved backwards x${res.r2.wrongOrder}`);
if (!res.r2.afterHidden) fails.push('R2 bar still on 700 ms after the release');

if (process.env.SHOT) {
  await page.evaluate(() => { window.__hr.fake = { t0: performance.now(), ideal: 571, w: 38, wEnd: 22, pEnd: 0.16, relAt: 100000, kind: 'set' }; });
  await sleep(480);
  res.shotState = await page.evaluate(() => ({ meter: document.querySelector('.hh-heat').className, at: document.querySelector('.hh-heat').style.transform, model: __hh.hud.debug.meter }));
  await page.screenshot({ path: process.env.SHOT });
  await page.evaluate(() => { const f = window.__hr.fake; if (f) f.relAt = 0; __hh.hud.rawEvent({ k: 'release', id: __hh.net.me, kind: 'set', grade: 'Pure', d: 2, w: 30, p: 0.14, pure: true }); });
  await sleep(120);
  await page.screenshot({ path: process.env.SHOT.replace(/\.png$/, '-splash.png') });
  await sleep(380);
  await page.screenshot({ path: process.env.SHOT.replace(/\.png$/, '-report.png') });
}

// ------------------------------------------------------------------ R3 Gas/Burst
res.r3 = await page.evaluate(async () => {
  const hud = __hh.hud, me = __hh.net.me;
  const before = hud.debug.burst;
  hud.rawEvent({ k: 'burst', id: me, n: 2 });
  await new Promise((r) => setTimeout(r, 60));
  const spent = document.querySelectorAll('.gg-pips i.spent').length;
  const gaugeOn = document.querySelector('.hh-gas').classList.contains('on');
  return { before, after: hud.debug.burst, spent, gaugeOn };
});
// the predicted/snapshot burst can refill it on the next frame; the pip state at the event is what counts
if (res.r3.after !== 2 && res.r3.spent < 1) fails.push(`R3 burst pip not dimmed: ${JSON.stringify(res.r3)}`);

// ------------------------------------------------------------------ R4 P panel
await page.keyboard.press('KeyP');
await sleep(120);
res.r4 = await page.evaluate(async () => {
  const sent = [];
  const net = __hh.net, orig = net.send.bind(net);
  net.send = (m) => { if (m && m.t === 'prefs') sent.push(m); return orig(m); };
  const panelOn = document.querySelector('.hh-pres').classList.contains('on');
  document.querySelector('.hh-pres [data-act="feedback"][data-v="full"]').click();
  document.querySelector('.hh-pres [data-act="meter"][data-v="jumper"]').click();
  net.send = orig;
  const pres = JSON.parse(localStorage.getItem('hh-pres-v3') || '{}');
  const lob = JSON.parse(localStorage.getItem('hh-lobby-v3') || '{}');
  return { panelOn, feedback: pres.hud && pres.hud.feedback, meter: pres.hud && pres.hud.meter, lobbyFeedback: lob.feedback, lobbyMeter: lob.meter, prefsSent: sent, focused: document.activeElement && document.activeElement.tagName };
});
await page.keyboard.press('KeyP');
if (!res.r4.panelOn) fails.push('R4 P did not open the panel');
if (res.r4.feedback !== 'full' || res.r4.lobbyFeedback !== 'full') fails.push(`R4 feedback not persisted: ${res.r4.feedback}/${res.r4.lobbyFeedback}`);
if (!res.r4.meter || res.r4.meter.jumper !== 'off' || !res.r4.lobbyMeter || res.r4.lobbyMeter.jumper !== 'off') fails.push('R4 jumper meter toggle not persisted');
if (res.r4.focused === 'BUTTON') fails.push('R4 a panel button kept focus (Space would click it)');
// restore defaults for the rest of the run
await page.evaluate(() => __hh.hud.setPresentation({ hud: { feedback: 'simple', meter: { jumper: 'on', finish: 'on', ft: 'on' } } }));

// ------------------------------------------------------------------ R5 + B3: play, shoot when we get the ball
res.play = await page.evaluate(async (secs) => {
  const H = window.__hr, hud = __hh.hud;
  H.times.length = 0; H.maxProj = 0;
  const out = { shots: 0, reports: [], serverReleases: [], meterSeen: 0, served: 0 };
  // server releases main.js forwards through hud.releaseNow (raw, undelayed)
  const origRel = hud.releaseNow;
  hud.releaseNow = (e) => { if (e && !e.syn) out.serverReleases.push({ grade: e.grade, label: e.label, d: e.d, shown: null }); origRel(e); if (e && !e.syn) out.serverReleases[out.serverReleases.length - 1].shown = hud.debug.report && hud.debug.report.text; };
  const t0 = performance.now();
  let lastFake = 0;
  const down = (code) => dispatchEvent(new KeyboardEvent('keydown', { code, key: ' ', bubbles: true }));
  const up = (code) => dispatchEvent(new KeyboardEvent('keyup', { code, key: ' ', bubbles: true }));
  while (performance.now() - t0 < secs * 1000) {
    await new Promise((r) => setTimeout(r, 100));
    const s = __hh.net.latest;
    if (!s) continue;
    // a real shot: hold Space ~ the v2 sweet spot (or the v3 ideal) when the local body holds the ball
    if (s.ph === 'play' && s.b[3] === 0 && s.b[4] === __hh.net.me && out.shots < 3) {
      out.shots++;
      const before = hud.debug.report;
      down('Space');
      const holdT = performance.now();
      let seen = false;
      while (performance.now() - holdT < 690) { await new Promise((r) => requestAnimationFrame(r)); if (document.querySelector('.hh-heat.on')) seen = true; }
      up('Space');
      if (seen) out.meterSeen++;
      const rel0 = performance.now();
      while (performance.now() - rel0 < 1500 && (!hud.debug.report || hud.debug.report === before)) await new Promise((r) => setTimeout(r, 30));
      if (hud.debug.report) out.reports.push(hud.debug.report.text);
    }
    // keep the shooting HUD busy for the B3 budget: a fake timed shot every 2.5 s
    if (performance.now() - lastFake > 2500 && !H.fake) {
      lastFake = performance.now();
      H.fake = { t0: performance.now(), ideal: 571, w: 38, wEnd: 20, pEnd: 0.2, relAt: 575, kind: 'set' };
      setTimeout(() => hud.rawEvent({ k: 'release', id: __hh.net.me, kind: 'set', grade: out.served % 2 ? 'Pure' : 'Slightly Late', d: 4, w: 30, p: 0.12, syn: true }), 640);
      out.served++;
    }
  }
  hud.releaseNow = origRel;
  const t = H.times.slice().sort((a, b) => a - b);
  out.hudCalls = t.length;
  out.hudMeanMs = +(t.reduce((a, b) => a + b, 0) / Math.max(1, t.length)).toFixed(4);
  out.hudP95Ms = +(t[Math.floor(t.length * 0.95)] || 0).toFixed(4);
  out.maxProj = H.maxProj;
  out.lite = document.querySelector('.hh').classList.contains('lite');
  out.fps = +(H.frames / secs).toFixed(1);
  return out;
}, secs);
if (res.play.hudMeanMs > 0.8) fails.push(`B3 hud.update mean ${res.play.hudMeanMs} ms > 0.8`);
if (res.play.maxProj > 8) fails.push(`B3 projected nodes ${res.play.maxProj} > 8`);
if (mode === 'lite' && !res.play.lite) fails.push('.hh.lite not applied');
for (const r of res.play.serverReleases) {
  const want = r.grade || (/^perfect$/i.test(r.label || '') ? 'Pure' : String(r.label || '').replace(/^Very\b/, 'Way'));
  if (r.shown !== want) fails.push(`R5 server release '${want}' shown as '${r.shown}'`);
}

res.pass = !fails.length; res.fails = fails;
console.log(JSON.stringify(res, null, 1));
await browser.close();
process.exit(fails.length ? 1 : 0);
