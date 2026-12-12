// ANIM T6 / GP T17 — response latency in a real, muted browser (not part of `npm test`: needs a
// running server and Playwright). Real key events go through the game's input path; the latency is
// measured on rendered bone poses.
//   cross   Handle Stick tap (ArrowLeft) with the ball        pass: ≤ 1 frame
//   spin    KeyX with the ball                                pass: ≤ 1 frame
//   shoot   Space with the ball (jumper)                      pass: ≤ 1 frame
//   plant   sprint (Shift+D) for 1.5 s, then reverse (A)      pass: ≤ 2 frames
//   control no input (false-positive check of the measure)    pass: no response within 2 frames
// Frame counting: a probe rAF callback registered after the game's own runs after the game frame in
// the same rAF, records the pose, then dispatches the key (timeStamp = now, mid-frame like a real
// key). Frame +1 is the next game frame. The response frame is the first frame whose upper-body
// pose leaves the no-input motion by > 2°: each bone's world rotation is extrapolated from its last
// two frames at constant angular velocity over the frame's own rAF delta (the no-input continuation
// of a dribble or a stride; headless frames are not evenly spaced), and
// the deviation from it must exceed that bone's noise floor (median deviation over the 8 frames
// before the input) by 2° (a dribbling or running body moves every frame; an own move or plant departs from it
// at once). The Deck's own record (predicted act / plant counter) is reported alongside.
// Usage: PORT=9630 PLAYWRIGHT=<path to playwright/index.mjs> CHROME=<chromium binary> \
//        node tests/anim/probe/t6-browser.mjs [high|lite] [trials]
// Exits non-zero when a case fails (or never ran: the seat never got the ball within 90 s).
const { chromium } = await import(process.env.PLAYWRIGHT || 'playwright');
const PORT = process.env.PORT || 9610, preset = process.argv[2] || 'high', trials = +(process.argv[3] || 3);
const browser = await chromium.launch({
  headless: true,
  executablePath: process.env.CHROME || '/Applications/Chromium.app/Contents/MacOS/Chromium',
  args: (process.env.GLARGS || '--use-angle=metal,--enable-gpu,--ignore-gpu-blocklist').split(','),
});
const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
const errors = [];
page.on('pageerror', (e) => errors.push(String(e)));
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
const q = preset === 'lite' ? `room=kt6l${Date.now() % 1e5}&mute&animprobe&gfx=lite&chromebook` : `room=kt6h${Date.now() % 1e5}&mute&animprobe&gfx=${preset}`;
await page.goto(`http://localhost:${PORT}/?${q}`);
await page.waitForFunction(() => window.__hh && __hh.hud && __hh.hud.lobbyVisible, null, { timeout: 30000 });
await page.evaluate(() => { document.querySelector('[data-k=name]').value = 'KT6'; document.querySelector('.lb-play').click(); });
await page.waitForFunction(() => __hh.net.latest && __hh.net.me != null && __hh.pred.ready, null, { timeout: 120000 });
await page.evaluate(async () => { const t0 = performance.now(); while (__hh.net.latest.ph !== 'play' && performance.now() - t0 < 40000) { __hh.net.send({ t: 'skip' }); await new Promise((r) => setTimeout(r, 300)); } });
await page.addScriptTag({ content: `
window.__t6run = async function (plan, nFrames, press) {
  const UPPER = ['spine_02', 'spine_03', 'neck', 'head', 'clavicle_l', 'upperarm_l', 'lowerarm_l', 'hand_l',
    'clavicle_r', 'upperarm_r', 'lowerarm_r', 'hand_r'];
  const v = __hh.players.get(__hh.net.me);
  const bones = UPPER.map((n) => v.model.getObjectByName(n)).filter(Boolean);
  const snap = () => bones.map((b) => b.getWorldQuaternion(b.quaternion.clone()).clone());
  const deg = (a, b) => 2 * Math.acos(Math.min(1, Math.abs(a.dot(b)))) * 180 / Math.PI;
  const key = (type, code) => window.dispatchEvent(new KeyboardEvent(type, { code, key: code === 'Space' ? ' ' : code, bubbles: true }));
  const rows = []; let prev = null, prev2 = null, n = 0, tPrev = null, dtPrev = 0;
  await new Promise((res) => {
    const t = (ts) => {
      const q = snap();
      const d = v.animDebug(), c = v.deck.counters;
      // deviation from the constant-angular-velocity continuation of the last two frames
      // the game advanced by the rAF delta (main.js dt): scale the last frame's rotation step to it
      const dtCur = tPrev != null ? ts - tPrev : 0, ratio = dtPrev > 0 ? Math.min(3, dtCur / dtPrev) : 1;
      const per = prev && prev2 ? q.map((x, i) => {
        const w = prev2[i].clone().invert().premultiply(prev[i]); // world step prev2 → prev
        if (w.w < 0) { w.x = -w.x; w.y = -w.y; w.z = -w.z; w.w = -w.w; }
        const ang = 2 * Math.acos(Math.min(1, w.w)), sn = Math.sqrt(Math.max(0, 1 - w.w * w.w));
        const a2 = ang * ratio, k = sn > 1e-6 ? Math.sin(a2 / 2) / sn : 0;
        const ws = w.clone().set(w.x * k, w.y * k, w.z * k, Math.cos(a2 / 2));
        return deg(x, ws.multiply(prev[i]));
      }) : q.map(() => 0);
      prev2 = prev; prev = q; dtPrev = dtCur; tPrev = ts;
      const base = (d.base || []).filter((e) => e.w > 0.2).map((e) => e.clip).join(',');
      rows.push({ n, per, act: d.act ? d.act.key : null, predicted: c.predicted || 0, plants: c.plants, base, pact: __hh.pred.act, speed: Math.hypot(__hh.pred.vx || 0, __hh.pred.vz || 0), simPlant: (__hh.pred.flags & 4096) !== 0, busyTrans: !!(v.deck.trans && v.deck.trans.kind !== 'plant') });
      for (const [f, type, code] of plan) if (f === n) key(type, code);
      n++;
      if (n < nFrames) requestAnimationFrame(t); else res();
    };
    requestAnimationFrame(t);
  });
  // response: first frame f > press where some bone's deviation exceeds its own pre-input max + 2°
  // noise floor per bone: the median deviation over the 8 frames before the input (hitch frames —
  // a 33 ms rAF — and the tail of an earlier event such as a catch are not the no-input motion)
  const pre = bones.map((_, i) => { const a = rows.slice(Math.max(2, press - 7), press + 1).map((r) => r.per[i]).sort((x, y) => x - y); return a.length ? a[a.length >> 1] : 0; });
  let frames = null, bone = null, over = 0;
  for (let f = press + 1; f < rows.length && frames === null; f++) {
    rows[f].per.forEach((x, i) => { if (frames === null && x > pre[i] + 2) { frames = f - press; bone = UPPER[i]; over = +(x - pre[i]).toFixed(2); } });
  }
  const r0 = rows[press];
  const deckAt = rows.findIndex((r, i) => i > press && (r.predicted > r0.predicted || r.plants > r0.plants));
  const simAt = rows.findIndex((r, i) => i > press && r.simPlant);
  // an own act or transition already running at the reversal (a catch, a rebound, a hip turn) has
  // priority over a plant by design (ANIM §3): not a plant-latency sample
  const busy = rows.slice(press - 3, press + 2).some((r) => r.act || r.busyTrans);
  return { frames, bone, over, busy, deck: deckAt < 0 ? null : deckAt - press, speedAtPress: +r0.speed.toFixed(2), sim: simAt < 0 ? null : simAt - press,
    // per frame after the input: the largest margin (deviation − noise floor) over the bones
    margin: rows.slice(press + 1, press + 6).map((r) => +Math.max(...r.per.map((x, i) => x - pre[i])).toFixed(2)),
    floor: +Math.max(...pre).toFixed(2),
    around: rows.slice(press - 1, press + 4).map((r) => ({ n: r.n, act: r.act, pact: r.pact, base: r.base, plants: r.plants, maxPer: +Math.max(...r.per).toFixed(2) })) };
};` });
const waitBall = () => page.waitForFunction(() => __hh.pred.hasBall && __hh.pred.state === 'free' && __hh.net.latest.ph === 'play', null, { timeout: 90000 }).then(() => true, () => false);
const CASES = {
  cross: { need: 'ball', plan: [[10, 'keydown', 'ArrowLeft'], [12, 'keyup', 'ArrowLeft']], n: 24, press: 10, max: 1 },
  spin: { need: 'ball', plan: [[10, 'keydown', 'KeyX'], [11, 'keyup', 'KeyX']], n: 24, press: 10, max: 1 },
  shoot: { need: 'ball', plan: [[10, 'keydown', 'Space'], [40, 'keyup', 'Space']], n: 44, press: 10, max: 1 },
  // control: the same measurement with no input; it must not report a response within 2 frames
  control: { need: 'free', plan: [], n: 24, press: 10, max: 2, control: true },
  plant: { need: 'free', plan: [[0, 'keydown', 'ShiftLeft'], [0, 'keydown', 'KeyD'], [90, 'keyup', 'KeyD'], [90, 'keydown', 'KeyA'], [110, 'keyup', 'KeyA'], [110, 'keyup', 'ShiftLeft']], n: 112, press: 90, max: 2 },
};
const results = {};
let failed = false;
for (let k = 0; k < trials; k++) {
  for (const [name, c] of Object.entries(CASES)) {
    let r = null;
    // the plant needs a full sprint at the reversal, the shared sim must plant on the reversal frame
    // (a seat pinned on a sideline, tired, or switched mid-run does not) and no own act/transition
    // may be running (it outranks a plant): up to 5 tries
    for (let attempt = 0; attempt < (name === 'plant' ? 5 : 1); attempt++) {
      const ok = c.need === 'ball' ? await waitBall()
        : await page.waitForFunction(() => __hh.pred.state === 'free' && __hh.net.latest.ph === 'play', null, { timeout: 60000 }).then(() => true, () => false);
      r = ok ? await page.evaluate(([p, n, press]) => __t6run(p, n, press), [c.plan, c.n, c.press]) : { frames: null, note: 'seat never ready' };
      if (name !== 'plant' || (r.speedAtPress > 4 && r.sim === 1 && !r.busy)) break;
      await page.waitForTimeout(1500);
    }
    (results[name] ||= []).push(r);
    if (c.control ? r.frames !== null && r.frames <= c.max : r.frames === null || r.frames > c.max) failed = true;
    if (name === 'plant' && !(r.speedAtPress > 4 && r.sim === 1 && !r.busy)) { r.note = `no valid sprint reversal (speed ${r.speedAtPress} m/s, sim plant at ${r.sim}, busy ${r.busy})`; failed = true; }
    await page.waitForTimeout(name === 'shoot' ? 2500 : 900);
  }
}
const summary = Object.fromEntries(Object.entries(results).map(([k, rs]) => [k, { frames: rs.map((r) => r.frames), deck: rs.map((r) => r.deck), max: CASES[k].max, pass: rs.every((r) => (CASES[k].control ? r.frames === null || r.frames > CASES[k].max : r.frames !== null && r.frames <= CASES[k].max) && !r.note) }]));
console.log(JSON.stringify({ preset, summary, detail: results, errors: errors.slice(0, 5) }, null, 1));
console.log(failed || errors.length ? 'FAIL' : 'PASS');
await browser.close();
process.exit(failed || errors.length ? 1 : 0);
