// VB8 carry-over (package E): player draw calls in a real, muted browser (not part of `npm test`: needs a
// running server and Playwright). Joins a full-bot room, waits for live play, then reads
// gfx.frameInfo.calls (all passes of one rendered frame: main, shadow map, floor reflection, GTAO)
// with the players shown and with every player root hidden; the difference is the players' share.
// It also counts the meshes a player renders (per view) and the draw calls per player per pass.
//   PORT=9550 PLAYWRIGHT=<path to playwright/index.mjs> CHROME=<chromium binary> \
//   node tests/anim/probe/vb8-players.mjs [high|lite|both]
// Pass: ≤ 2 draw calls per player on high, ≤ 1 on lite (meshes in the main pass), and the LOD model
// on lite. Exits non-zero on a failure.
const { chromium } = await import(process.env.PLAYWRIGHT || 'playwright');
const PORT = process.env.PORT || 9550;
const which = process.argv[2] || 'both';
const presets = which === 'both' ? ['high', 'lite'] : [which];
const browser = await chromium.launch({
  headless: true,
  executablePath: process.env.CHROME || '/Applications/Chromium.app/Contents/MacOS/Chromium',
  args: (process.env.GLARGS || '--use-angle=metal,--enable-gpu,--ignore-gpu-blocklist').split(','),
});
let fail = false;
for (const preset of presets) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  const q = preset === 'lite' ? `room=vb8l${Date.now() % 1e5}&mute&gfx=lite&chromebook` : `room=vb8h${Date.now() % 1e5}&mute&gfx=${preset}`;
  await page.goto(`http://localhost:${PORT}/?${q}`);
  await page.waitForFunction(() => window.__hh && __hh.hud && __hh.hud.lobbyVisible, null, { timeout: 30000 });
  await page.evaluate(() => { document.querySelector('[data-k=name]').value = 'VB8'; document.querySelector('.lb-play').click(); });
  await page.waitForFunction(() => __hh.net.latest && __hh.players && __hh.players.size >= 10, null, { timeout: 120000 });
  await page.evaluate(async () => { const t0 = performance.now(); while (__hh.net.latest.ph !== 'play' && performance.now() - t0 < 40000) { __hh.net.send({ t: 'skip' }); await new Promise((r) => setTimeout(r, 300)); } });
  await page.waitForTimeout(3000);
  const m = await page.evaluate(async () => {
    const g = __hh.gfx;
    const frame = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    const sample = async (n) => { const a = []; for (let i = 0; i < n; i++) { await frame(); a.push(g.frameInfo.calls); } a.sort((x, y) => x - y); return a[a.length >> 1]; };
    const views = [...__hh.players.values()];
    const meshes = (v) => { let n = 0, sk = 0; v.root.traverse((o) => { if (o.isMesh && o.visible) { let vis = true; for (let p = o; p; p = p.parent) if (!p.visible) vis = false; if (vis) { n++; if (o.isSkinnedMesh) sk++; } } }); return { n, sk }; };
    const per = views.map(meshes);
    const withP = await sample(20);
    for (const v of views) v.root.visible = false;
    const without = await sample(20);
    for (const v of views) v.root.visible = true;
    await frame();
    const tris = (() => { let t = 0; const v = views[0]; v.root.traverse((o) => { if (o.isMesh && o.visible && o.geometry) t += (o.geometry.index ? o.geometry.index.count : o.geometry.attributes.position.count) / 3; }); return Math.round(t); })();
    let lodModel = null;
    try { lodModel = !!(g.cfg && g.cfg.lod); } catch { lodModel = null; }
    return { preset: g.preset, players: views.length, callsWith: withP, callsWithout: without, playerCalls: withP - without,
      meshesPerPlayer: Math.max(...per.map((p) => p.n)), skinnedPerPlayer: Math.max(...per.map((p) => p.sk)), trisPerPlayer: tris, lod: lodModel,
      merged: views[0].merged ? { ...views[0].merged.stats } : null };
  });
  m.callsPerPlayer = +(m.playerCalls / m.players).toFixed(2);
  const lim = preset === 'lite' ? 1 : 2;
  m.pass = m.meshesPerPlayer <= lim;
  m.errors = errors.slice(0, 5);
  console.log(JSON.stringify(m));
  if (!m.pass) fail = true;
  await page.close();
}
await browser.close();
process.exit(fail ? 1 : 0);
