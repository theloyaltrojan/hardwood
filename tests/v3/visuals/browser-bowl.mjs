// VIS dark-bowl browser checks (not part of `npm test`: needs a running server and Playwright).
//   For each preset (gfx=high, gfx=lite&chromebook): a muted bot game; after tip-off, waits for
//   half-court CourtSight frames and runs vtest B11 (display-space dark bowl on the live frame) 3
//   times, then B1 (linear luminance ladder). Saves screenshots/v3/darkbowl-{high,lite}.png.
// Usage: PORT=9631 PLAYWRIGHT=<path to playwright/index.mjs> CHROME=<chromium binary> \
//        node tests/v3/visuals/browser-bowl.mjs [high,lite]
// Exits non-zero when a check fails or the page logs an error.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const { chromium } = await import(process.env.PLAYWRIGHT || 'playwright');
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const SHOTS = path.join(ROOT, 'screenshots', 'v3');
const PORT = process.env.PORT || 9631;
const presets = (process.argv[2] || 'high,lite').split(',');
const browser = await chromium.launch({
  headless: true,
  executablePath: process.env.CHROME || '/Applications/Chromium.app/Contents/MacOS/Chromium',
  args: (process.env.GLARGS || '--use-angle=metal,--enable-gpu,--ignore-gpu-blocklist').split(','),
});
let failed = false;
for (const preset of presets) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  const q = preset === 'lite' ? 'gfx=lite&chromebook' : `gfx=${preset}`;
  await page.goto(`http://localhost:${PORT}/?room=vbowl${preset}${Date.now() % 1e5}&mute&vtest&${q}`);
  await page.waitForFunction(() => window.__hh && __hh.hud && __hh.hud.lobbyVisible, null, { timeout: 30000 });
  await page.evaluate(() => { document.querySelector('[data-k=name]').value = 'VBowl'; document.querySelector('.lb-play').click(); });
  await page.waitForFunction(() => __hh.net.latest && __hh.net.me != null && __hh.pred.ready && window.__hhVisualTest, null, { timeout: 120000 });
  await page.evaluate(async () => {
    const t0 = performance.now();
    while (__hh.net.latest.ph !== 'play' && performance.now() - t0 < 40000) { __hh.net.send({ t: 'skip' }); await new Promise((r) => setTimeout(r, 300)); }
  });
  await page.waitForTimeout(12000); // the crowd atlas and the ext pack settle
  const runs = [];
  for (let k = 0; k < 3; k++) {
    // the idle human seat can sit on the ball in its backcourt: walk it up the floor (W = up-court in
    // the END view's input basis) until a half-court frame shows up
    for (let tries = 0; tries < 30; tries++) {
      const ok = await page.evaluate(() => { const c = __hh.cams, b = c._ball, d = c.state.dir; return !!(b && d && b.x * d > 3 && Math.abs(b.x) < 11 && c.state.layer === 'RIG'); });
      if (ok) break;
      await page.keyboard.down('KeyW'); await page.waitForTimeout(700); await page.keyboard.up('KeyW'); await page.waitForTimeout(300);
    }
    const r = await page.evaluate(() => __hhVisualTest.run('B11', { waitMs: 8000 }));
    runs.push(r);
    console.log(`${preset} B11 #${k}`, r.pass ? 'PASS' : 'FAIL', JSON.stringify(r.metrics));
    if (k === 0) {
      fs.mkdirSync(SHOTS, { recursive: true });
      const url = await page.evaluate(() => __hhVisualTest.capture(null, 1280, 720));
      fs.writeFileSync(path.join(SHOTS, `darkbowl-${preset}.png`), Buffer.from(url.split(',')[1], 'base64'));
    }
    await page.waitForTimeout(4000);
  }
  if (!runs.every((r) => r.pass)) failed = true;
  const b1 = await page.evaluate(() => __hhVisualTest.run('B1'));
  const brief = {};
  for (const k of ['end', 'courtsight', 'vis', 'wide']) {
    const m = b1.metrics[k] || {};
    brief[k] = { ring: m.evRing, lower: m.evLower, fanLower: m.evFanLower, upper: m.evUpper, fanUpper: m.evFanUpper, display: m.display };
  }
  const bad = Object.entries(b1.metrics.checks || {}).filter(([, v]) => !v).map(([k]) => k);
  console.log(`${preset} B1`, b1.pass ? 'PASS' : 'FAIL', JSON.stringify(brief), bad.length ? `failed: ${bad.join(', ')}` : '', b1.metrics.error || '');
  if (!b1.pass) failed = true;
  console.log(`${preset} page errors: ${errors.length}`, errors.slice(0, 5));
  if (errors.length) failed = true;
  await page.close();
}
await browser.close();
process.exit(failed ? 1 : 0);
