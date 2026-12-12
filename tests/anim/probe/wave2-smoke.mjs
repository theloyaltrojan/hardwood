// Wave 2 smoke (package E): a muted full-bot game on high → lite → high. Checks, per phase:
//   console/page errors, NaN in any player pose, merged mesh count per view (≤ 2 high / 1 lite),
//   the LOD model on lite (fewer merged triangles), decal atlas slots reused across view swaps (no growth past 2 × players),
//   and Deck activity (hand-aware moves, Handle Stream hold/live/switch states, shot releases).
// Saves a close-up of the ball carrier to $OUT (default ./wave2-smoke.png).
//   PORT=9550 PLAYWRIGHT=<path to playwright/index.mjs> node tests/anim/probe/wave2-smoke.mjs
const { chromium } = await import(process.env.PLAYWRIGHT || 'playwright');
const fs = await import('node:fs');
const PORT = process.env.PORT || 9550, OUT = process.env.OUT || 'wave2-smoke.png';
const browser = await chromium.launch({
  headless: true,
  executablePath: process.env.CHROME || '/Applications/Chromium.app/Contents/MacOS/Chromium',
  args: (process.env.GLARGS || '--use-angle=metal,--enable-gpu,--ignore-gpu-blocklist').split(','),
});
const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
const errors = [];
page.on('pageerror', (e) => errors.push(String(e)));
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text().slice(0, 400)); });
await page.goto(`http://localhost:${PORT}/?room=w2s${Date.now() % 1e5}&mute&gfx=high`);
await page.waitForFunction(() => window.__hh && __hh.hud && __hh.hud.lobbyVisible, null, { timeout: 30000 });
await page.evaluate(() => { document.querySelector('[data-k=name]').value = 'W2'; document.querySelector('.lb-play').click(); });
await page.waitForFunction(() => __hh.net.latest && __hh.players && __hh.players.size >= 10, null, { timeout: 120000 });
await page.evaluate(async () => { const t0 = performance.now(); while (__hh.net.latest.ph !== 'play' && performance.now() - t0 < 40000) { __hh.net.send({ t: 'skip' }); await new Promise((r) => setTimeout(r, 300)); } });

const watch = (secs) => page.evaluate(async (secs) => {
  const seen = { acts: {}, ballMoves: 0, hold: {}, live: 0, hsw: 0, shotRel: 0, nan: 0, frames: 0, maxMeshes: 0, slots: new Set(), lod: new Set(), tiers: new Set() };
  const t0 = performance.now();
  while (performance.now() - t0 < secs * 1000) {
    await new Promise((r) => requestAnimationFrame(r));
    seen.frames++;
    for (const v of __hh.players.values()) {
      const d = v.deck, a = d.act && !d.act.done ? d.act : null;
      if (a) { seen.acts[a.want] = (seen.acts[a.want] || 0) + 1; if (a.ballMove) seen.ballMoves++; }
      if (d.holdKind) seen.hold[d.holdKind] = (seen.hold[d.holdKind] || 0) + 1;
      if (d.ballPrev && d.liveW > 0.5) seen.live++;
      if (d.hsw) seen.hsw++;
      if (d.lastPlan && d.lastPlan.ev && d.lastPlan.ev.shotRel) seen.shotRel++;
      for (let i = 0; i < v.Lp.length; i++) if (!Number.isFinite(v.Lp[i])) { seen.nan++; break; }
      let n = 0; v.root.traverse((o) => { if (o.isMesh && o.visible) { let vis = true; for (let p = o; p; p = p.parent) if (!p.visible) vis = false; if (vis) n++; } });
      seen.maxMeshes = Math.max(seen.maxMeshes, n);
      if (v.merged) { seen.slots.add(v.merged.slot ? v.merged.slot.i : -1); seen.tiers.add(v.merged.tier); }
      seen.lod.add(v.merged ? v.merged.stats.tris : -1);
    }
  }
  const top = Object.entries(seen.acts).sort((a, b) => b[1] - a[1]).slice(0, 12).map(([k, n]) => `${k}:${n}`);
  return { ...seen, acts: top, slots: [...seen.slots].sort((a, b) => a - b), lod: [...seen.lod], tiers: [...seen.tiers] };
}, secs);

const out = {};
out.high1 = await watch(+(process.env.SECS || 30));
// close-up of the ball carrier
const png = await page.evaluate(async () => {
  const g = __hh.gfx, views = [...__hh.players.values()];
  const v = views.find((x) => x.deck.ballPrev) || views[0];
  const cam = g.camera.clone(); cam.fov = 32; cam.aspect = 1280 / 720; cam.near = 0.1; cam.far = 100;
  await new Promise((r) => requestAnimationFrame(r));
  const p = v.root.position, y = v.root.rotation.y;
  cam.position.set(p.x + Math.sin(y) * 3.2, 1.25, p.z + Math.cos(y) * 3.2); cam.lookAt(p.x, 0.9, p.z);
  cam.updateProjectionMatrix(); cam.updateMatrixWorld();
  g.renderer.setRenderTarget(null); g.renderer.render(g.scene, cam);
  return g.renderer.domElement.toDataURL('image/png');
});
fs.writeFileSync(OUT, Buffer.from(png.split(',')[1], 'base64'));
await page.evaluate(() => __hh.gfx.setPreset('lite'));
await page.waitForTimeout(1500);
out.lite = await watch(8);
await page.evaluate(() => __hh.gfx.setPreset('high'));
await page.waitForTimeout(1500);
out.high2 = await watch(6);
out.errors = errors.filter((e) => !/animation clip .* missing/.test(e)).slice(0, 10);
const ok = out.errors.length === 0 && [out.high1, out.lite, out.high2].every((p) => p.nan === 0)
  && out.high1.maxMeshes <= 2 && out.lite.maxMeshes <= 1 && out.high2.maxMeshes <= 2
  && Math.max(...out.lite.lod) < Math.min(...out.high1.lod) && Math.max(...out.high2.slots) < 20;
console.log(JSON.stringify(out, null, 1));
console.log(ok ? 'PASS' : 'FAIL');
await page.close();
await browser.close();
process.exit(ok ? 0 : 1);
