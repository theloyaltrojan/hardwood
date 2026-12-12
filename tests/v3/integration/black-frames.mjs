// Black-frame check (not part of `npm test`: needs a running server and Playwright).
// Plays a muted game for N seconds and reads back 12 points of the default framebuffer after every
// rendered frame; a frame where every point is black (sum of RGB < 6/255) is an extra black frame.
// Root cause of the wave-1 flicker: NaN pixels from normal-mapped materials spread by bloom (fixed in
// client/world/materials.js, NaN-safe normal chunks; tests/v3/visuals/nan-normals.test.mjs).
// Usage: PORT=9630 PLAYWRIGHT=<path to playwright/index.mjs> CHROME=<chromium binary> \
//        node tests/v3/integration/black-frames.mjs high|lite [seconds]
// Exits non-zero when any black frame (or page error) is seen.
const { chromium } = await import(process.env.PLAYWRIGHT || 'playwright');
const PORT = process.env.PORT || 9610, preset = process.argv[2] || 'high', secs = +(process.argv[3] || 60);
const browser = await chromium.launch({
  headless: true,
  executablePath: process.env.CHROME || '/Applications/Chromium.app/Contents/MacOS/Chromium',
  args: (process.env.GLARGS || '--use-angle=metal,--enable-gpu,--ignore-gpu-blocklist').split(','),
});
const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
const errs = [];
page.on('pageerror', (e) => errs.push('PAGE ' + e));
page.on('console', (m) => { if (m.type() === 'error') errs.push(m.text()); });
const q = preset === 'lite' ? `room=kbf_l${Date.now() % 1e5}&mute&gfx=lite&chromebook` : `room=kbf_h${Date.now() % 1e5}&mute&gfx=${preset}`;
await page.goto(`http://localhost:${PORT}/?${q}`);
await page.waitForFunction(() => window.__hh && __hh.hud && __hh.hud.lobbyVisible, null, { timeout: 30000 });
await page.evaluate(() => { document.querySelector('[data-k=name]').value = 'KBot'; document.querySelector('.lb-play').click(); });
await page.waitForFunction(() => __hh.net.latest && __hh.net.me != null && __hh.pred.ready, null, { timeout: 120000 });
await page.evaluate(async () => { const t0 = performance.now(); while (__hh.net.latest.ph !== 'play' && performance.now() - t0 < 40000) { __hh.net.send({ t: 'skip' }); await new Promise((r) => setTimeout(r, 300)); } });
const res = await page.evaluate(async (secs) => {
  const g = __hh.gfx, r = g.renderer, gl = r.getContext();
  const out = { frames: 0, black: [] };
  const orig = g.render.bind(g), px = new Uint8Array(4);
  g.render = function (dt) {
    orig(dt);
    out.frames++;
    r.setRenderTarget(null);
    const W = gl.drawingBufferWidth, H = gl.drawingBufferHeight;
    let dark = 0;
    for (let i = 1; i < 5; i++) for (let j = 1; j < 4; j++) { gl.readPixels((W * i / 5) | 0, (H * j / 4) | 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px); if (px[0] + px[1] + px[2] < 6) dark++; }
    if (dark === 12) out.black.push({ frame: out.frames, dt: +dt.toFixed(3), cam: g.camera.position.toArray().map((v) => +v.toFixed(2)) });
  };
  const t0 = performance.now();
  while (performance.now() - t0 < secs * 1000) await new Promise((r2) => setTimeout(r2, 500));
  g.render = orig;
  return out;
}, secs);
const pass = res.black.length === 0 && errs.length === 0;
console.log(JSON.stringify({ preset, secs, frames: res.frames, blackFrames: res.black.length, first: res.black.slice(0, 5), errors: errs.slice(0, 5), pass }));
await browser.close();
process.exit(pass ? 0 : 1);
