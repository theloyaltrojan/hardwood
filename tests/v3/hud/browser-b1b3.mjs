// Muted browser checks for package H (not part of `npm test`; needs a running server and Playwright):
//   B1  live HUD declutter: ≤ 1 visible name text, no feed, no gameplay toasts, no Context Banner while
//       play is live (synthetic foul/violation banners are injected during play to stress the rule);
//   B3  Lite budget: hud.update mean ≤ 0.8 ms, ≤ 8 projected nodes, `.hh.lite` applied.
// Usage: PORT=9580 PLAYWRIGHT=<path to playwright/index.mjs> CHROME=<chromium binary> node tests/v3/hud/browser-b1b3.mjs b1|b3 [seconds]
// Exits non-zero when a pass criterion fails.
const { chromium } = await import(process.env.PLAYWRIGHT || 'playwright');
const PORT = process.env.PORT || 9580;
const mode = process.argv[2] || 'b1';
const secs = +(process.argv[3] || 60);
const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROME || '/Applications/Chromium.app/Contents/MacOS/Chromium', args: (process.env.GLARGS || '--use-angle=metal,--enable-gpu,--ignore-gpu-blocklist').split(',').concat(['--autoplay-policy=no-user-gesture-required']) });
const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
const errors = [];
page.on('pageerror', (e) => errors.push(String(e)));
page.on('response', (r) => { if (r.status() >= 400) errors.push(`${r.status()} ${r.url()}`); });
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
const url = mode === 'b3' ? `http://localhost:${PORT}/?room=hb3${Date.now() % 1e5}&mute&gfx=lite&chromebook` : `http://localhost:${PORT}/?room=hb1${Date.now() % 1e5}&mute&gfx=high`;
await page.goto(url);
await page.waitForFunction(() => window.__hh && __hh.hud && __hh.hud.lobbyVisible, null, { timeout: 30000 });
await page.evaluate(() => { document.querySelector('[data-k=name]').value = 'HBot'; document.querySelector('.lb-play').click(); });
await page.waitForFunction(() => __hh.net.latest && __hh.net.latest.ph === 'play', null, { timeout: 90000 });
const res = await page.evaluate(async ({ mode, secs }) => {
  const out = { mode, n: 0, live: 0, maxTags: 0, feed: 0, toastBad: [], bannerLive: 0, bannerQuiet: 0, maxProj: 0, layers: {}, angles: {}, banners: [], frames: 0 };
  // time hud.update (B3) — main.js calls it as a method on the hud object
  const hud = __hh.hud, orig = hud.update.bind(hud), times = [];
  hud.update = (s, c) => { const t = performance.now(); orig(s, c); times.push(performance.now() - t); };
  let fr = 0; (function loop() { fr++; requestAnimationFrame(loop); })();
  const bad = /SLAM|REJECT|SWISH|ANKLE|ALLEY|PERFECT|STRIP|SHOT CLOCK|PURE/i;
  const t0 = performance.now();
  // synthetic Context Banner candidates injected during play (B1 must still never show one while live)
  out.injected = 0; out.injectedLive = 0;
  let lastInj = 0;
  const ids = [...(__hh.net.roster?.players || [])].map((p) => p.id);
  while (performance.now() - t0 < secs * 1000) {
    await new Promise((r) => setTimeout(r, 250));
    if (mode === 'b1' && performance.now() - lastInj > 6000 && ids.length) {
      lastInj = performance.now(); out.injected++; if (!hud.quiet) out.injectedLive++;
      const a = ids[out.injected % ids.length], b = ids[(out.injected + 5) % ids.length];
      hud.event(out.injected % 2 ? { k: 'foul', id: a, on: b, kind: 'reach', fts: 0 } : { k: 'violation', kind: 'backcourt', team: out.injected % 4 ? 0 : 1, id: a });
    }
    const s = __hh.net.latest; out.n++;
    if (s && s.ph === 'play' && s.b && s.b[3] !== 4) out.live++;
    const vis = (e) => { const cs = getComputedStyle(e); return cs.display !== 'none' && cs.visibility !== 'hidden' && +cs.opacity > 0.05; };
    out.maxTags = Math.max(out.maxTags, [...document.querySelectorAll('.tg:not(.off)')].filter(vis).length);
    out.feed += [...document.querySelectorAll('.fd,.hh-feed,.hh-lower')].filter(vis).length;
    const tb = document.querySelector('.hh-toast'); if (tb && vis(tb) && bad.test(tb.innerText)) out.toastBad.push(tb.innerText);
    const bn = document.querySelector('.hh-banner.on');
    if (bn) { if (!hud.quiet) out.bannerLive++; else out.bannerQuiet++; const t = bn.innerText.replace(/\n/g, ' / '); if (!out.banners.includes(t)) out.banners.push(t); }
    // world-anchored projected nodes actually on screen
    const proj = [...document.querySelectorAll('.hh-game .tg, .hh-game .hh-ask, .hh-game .hh-heat, .hh-game .hh-stamina')].filter(vis).length;
    out.maxProj = Math.max(out.maxProj, proj, hud.debug.projected);
    const L = __hh.cams.state?.layer; out.layers[L] = (out.layers[L] || 0) + 1;
    const A = __hh.cams.state?.angle; out.angles[A] = (out.angles[A] || 0) + 1;
  }
  hud.update = orig;
  out.frames = fr; out.fps = +(fr / secs).toFixed(1);
  times.sort((a, b) => a - b);
  out.hudCalls = times.length;
  out.hudMeanMs = +(times.reduce((a, b) => a + b, 0) / Math.max(1, times.length)).toFixed(4);
  out.hudP95Ms = +(times[Math.floor(times.length * 0.95)] || 0).toFixed(4);
  out.lite = hud.debug.lite; out.liteClass = document.querySelector('.hh').classList.contains('lite');
  out.score = __hh.net.latest.s; out.clock = __hh.net.latest.c; out.pbp = hud.debug.pbp.length;
  return out;
}, { mode, secs });
if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT });
res.errors = errors.slice(0, 10);
const fails = [];
if (res.live < res.n * 0.5) fails.push('not enough live play sampled');
if (res.maxTags > 1) fails.push(`name tags visible: ${res.maxTags}`);
if (res.feed) fails.push('event feed / lower-third visible');
if (res.toastBad.length) fails.push(`gameplay toast: ${res.toastBad[0]}`);
if (res.bannerLive) fails.push(`banner visible during live play x${res.bannerLive}`);
if (mode === 'b3') {
  if (res.hudMeanMs > 0.8) fails.push(`hud.update mean ${res.hudMeanMs} ms > 0.8`);
  if (res.maxProj > 8) fails.push(`projected nodes ${res.maxProj} > 8`);
  if (!res.liteClass) fails.push('.hh.lite not applied');
}
res.pass = !fails.length; res.fails = fails;
console.log(JSON.stringify(res, null, 1));
await browser.close();
process.exit(fails.length ? 1 : 0);
