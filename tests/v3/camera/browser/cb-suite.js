// Camera browser suite CB1 / CB2 / CB5 (package G; CAM §15 B1/B2/B5, renamed per CA-14).
// Not a node test: evaluate this file's text in a muted page (?mute&room=<unique>) after joining.
// It defines window.__cb = { cb1(), cb2(), cb5(), cbBall(), cbMarks(), until(), sleep() }; each returns a Promise of
// { id, pass, evidence, ... }. Reads only window.__hh (net, cams, hud, gfx).
(() => {
  const H = () => window.__hh;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const snap = () => (H().net && H().net.latest) || null;
  const vis = (el) => !!el && el.offsetParent !== null && getComputedStyle(el).visibility !== 'hidden' && +getComputedStyle(el).opacity > 0.01;
  async function until(pred, ms, step = 100) {
    const t0 = performance.now();
    while (performance.now() - t0 < ms) { if (pred()) return true; await sleep(step); }
    return !!pred();
  }
  const GAMEPLAY_WORDS = /SLAM|REJECT|SWISH|ANKLE|PERFECT|DUNK|BLOCK|STEAL|AND[- ]ONE|SPLASH/i;

  // CB1: live-play declutter + the gameplay camera state (camera part is G's; HUD part is read by H)
  async function cb1() {
    const live = await until(() => { const s = snap(); return s && s.ph === 'play'; }, 40000);
    if (!live) return { id: 'CB1', pass: false, evidence: 'never reached ph=play within 40 s' };
    // CAM §15 B1: sample only once the ball has been live for 10 s (the tip-off scene is over)
    let liveFor = 0;
    while (liveFor < 10000) { const s = snap(); liveFor = s && s.ph === 'play' ? liveFor + 250 : 0; await sleep(250); }
    const out = { id: 'CB1', samples: 0, maxTags: 0, feedVisible: 0, toastGameplay: 0, bannerWhileLive: 0, camLayerBad: [], camAngleBad: [], quietKnown: H().hud && 'quiet' in H().hud };
    for (let i = 0; i < 40; i++) {
      const s = snap();
      if (s && s.ph === 'play') {
        out.samples++;
        out.maxTags = Math.max(out.maxTags, document.querySelectorAll('.tg:not(.off)').length);
        if ([...document.querySelectorAll('.fd, .hh-feed')].some(vis)) out.feedVisible++;
        const toast = document.querySelector('.hh-toast');
        if (vis(toast) && GAMEPLAY_WORDS.test(toast.textContent || '')) out.toastGameplay++;
        if (out.quietKnown && !H().hud.quiet && [...document.querySelectorAll('.hh-lower, .hh-banner')].some(vis)) out.bannerWhileLive++;
        const st = H().cams.state;
        if (st.layer !== 'RIG' && st.layer !== 'LINE') out.camLayerBad.push(st.layer);
        if (st.angle !== 'courtsight') out.camAngleBad.push(st.angle);
      }
      await sleep(250);
    }
    out.camPass = out.samples > 0 && out.camLayerBad.length === 0 && out.camAngleBad.length === 0;
    out.hudPass = out.maxTags <= 1 && out.feedVisible === 0 && out.toastGameplay === 0 && out.bannerWhileLive === 0;
    out.pass = out.camPass && out.hudPass;
    out.evidence = `samples ${out.samples}; cam layer bad ${out.camLayerBad.length}, angle bad ${out.camAngleBad.length}; tags max ${out.maxTags}, feed visible ${out.feedVisible}, gameplay toasts ${out.toastGameplay}, banners while live ${out.bannerWhileLive}${out.quietKnown ? '' : ' (hud.quiet not exposed yet)'}`;
    return out;
  }

  // CB2: Sightline Clear value, plus the camera pose numbers behind the screenshot
  async function cb2() {
    // wait for a settled END view on a side: dir 0 is the centred pre-tip view (sightYaw 0), which
    // is still showing for a few frames after ph turns 'play' at the tip (Wave 1 flake)
    await until(() => { const s = snap(); const st = H().cams.state; return s && s.ph === 'play' && st.layer === 'RIG' && !st.swinging && st.dir !== 0 && Math.abs(Math.abs(st.yawDeg) - 90) < 0.5; }, 40000);
    const c = H().cams, cam = H().gfx && H().gfx.camera;
    const st = c.state;
    // CourtSight is the measured 2K26 end view: camera ≈ 4 m up behind the play, looking straight
    // down the court (sightYaw ±90°), near-end seats culled by the nearCull plane (d 14.5)
    const out = { id: 'CB2', nearCull: c.nearCull ? { ...c.nearCull } : null, sightYawDeg: +(c.sightYaw * 180 / Math.PI).toFixed(2), camY: cam ? +cam.position.y.toFixed(2) : null, fov: cam ? +cam.fov.toFixed(2) : null, D: +st.D.toFixed(2), theta: +st.theta.toFixed(2), gfxSightline: H().gfx ? H().gfx.sightline : undefined };
    out.pass = !!c.nearCull && c.nearCull.d === 14.5 && out.camY >= 3.4 && out.camY <= 7.0 && Math.abs(Math.abs(out.sightYawDeg) - 90) < 1;
    out.evidence = `nearCull ${JSON.stringify(out.nearCull)}, camera y ${out.camY}, fov ${out.fov}, rim stop D ${out.D}, θ ${out.theta}°, sightYaw ${out.sightYawDeg}°, gfx.sightline ${out.gfxSightline}`;
    return out;
  }

  // CB5: after a defensive rebound (or any possession change), cams.state.dir equals the new
  // attack direction within 1.0 s. Detected from the snapshot `po` (events are not exposed).
  async function cb5(maxWaitMs = 90000) {
    const dirOf = (side) => (side === 0 ? 1 : side === 1 ? -1 : 0);
    const t0 = performance.now();
    const results = [];
    let prevPo = null;
    while (performance.now() - t0 < maxWaitMs && results.length < 3) {
      const s = snap();
      if (s && s.ph === 'play' && (s.po === 0 || s.po === 1)) {
        if (prevPo !== null && s.po !== prevPo) {
          // Timed twice: wall clock, and the director's own clock (cams.time = sum of frame dt). A
          // hidden/background pane throttles rAF to a few fps and main.js clamps dt to 50 ms, so
          // only the director clock reflects what a 60 fps player sees; both are reported.
          const want = dirOf(s.po), tc = performance.now(), ct = H().cams.time;
          const before = H().cams.state.dir;
          let got = null, gotCam = null;
          while (performance.now() - tc < 120000 && H().cams.time - ct < 1.5) {
            if (H().cams.state.dir === want) { got = performance.now() - tc; gotCam = H().cams.time - ct; break; }
            await sleep(16);
          }
          // a 0.10 s flicker (loose ball) must not count: confirm the po held
          const held = snap() && snap().po === s.po;
          if (held && before !== want) results.push({ from: before, to: want, ms: got === null ? null : Math.round(got), camMs: gotCam === null ? null : Math.round(gotCam * 1000), yawAfter: +H().cams.state.yawDeg.toFixed(1) });
          prevPo = snap() ? snap().po : s.po;
          await sleep(1200);
          continue;
        }
        prevPo = s.po;
      }
      await sleep(16);
    }
    // the frame rate the page actually got (a hidden pane throttles rAF)
    let n = 0; const f0 = performance.now();
    await new Promise((r) => { (function f() { n++; if (performance.now() - f0 < 1000) requestAnimationFrame(f); else r(); })(); });
    const ok = results.length > 0 && results.every((r) => r.camMs !== null && r.camMs <= 1000);
    const list = results.map((r) => `${r.from}→${r.to}: ${r.camMs} ms director clock / ${r.ms} ms wall`).join('; ');
    return { id: 'CB5', pass: ok, fps: n, results, evidence: (results.length ? list : 'no possession change seen') + ` · page rAF ${n} fps` };
  }

  // CB-BALL (Wave 2 carry-over): the ball stays in the gameplay frame on ≥ 99.5% of live samples,
  // inbounds included. Samples every `stepMs` while ph === 'play' and the gameplay rig (or the FT
  // Line Cam) shapes the frame; an inbound sample = any body in pstate 'inbound'.
  async function cbBall(durMs = 180000, stepMs = 100) {
    const live = await until(() => { const s = snap(); return s && s.ph === 'play'; }, 40000);
    if (!live) return { id: 'CB-BALL', pass: false, evidence: 'never reached ph=play within 40 s' };
    const v = { x: 0, y: 0, z: 0 };
    const out = { id: 'CB-BALL', samples: 0, off: 0, inbound: 0, inboundOff: 0, offList: [], minY: 1e9, maxY: 0, maxPitch: 0 };
    const t0 = performance.now();
    while (performance.now() - t0 < durMs) {
      const s = snap(), st = H().cams.state, w = H().world;
      const b0 = w && w.arena.ball.position;
      // skip the frames before the first snapshot placed the ball (still at the origin, tip pose)
      if (s && s.ph === 'play' && w && (st.layer === 'RIG' || st.layer === 'LINE') && !document.hidden && st.dir !== 0 && b0.lengthSq() > 1e-6) {
        const cam = H().gfx.camera, b = b0;
        const p = b.clone().project(cam);
        const sx = p.x * 0.5 + 0.5, sy = -p.y * 0.5 + 0.5;
        const inFrame = sx >= 0 && sx <= 1 && sy >= 0 && sy <= 1 && p.z < 1;
        let inb = false;
        for (const pv of H().players.values()) if (pv.pstate === 'inbound') { inb = true; break; }
        out.samples++;
        if (inb) out.inbound++;
        const f = cam.getWorldDirection(cam.position.clone());
        // END view character on the settled gameplay rig: height over the focus tie (h + F.y; a shot
        // lifts F.y) and pitch; the FT Line Cam is its own pose
        if (st.layer === 'RIG' && !st.swinging && !st.blending) {
          const pitch = -Math.asin(f.y) * 180 / Math.PI, hy = cam.position.y - Math.max(0, st.F.y - 1);
          if (pitch > out.maxPitch) { out.maxPitch = pitch; out.pitchAt = { ball: [+b.x.toFixed(2), +b.y.toFixed(2), +b.z.toFixed(2)], cam: [+cam.position.x.toFixed(2), +cam.position.y.toFixed(2), +cam.position.z.toFixed(2)] }; }
          out.minY = Math.min(out.minY, hy); out.maxY = Math.max(out.maxY, hy);
        }
        if (!inFrame) {
          out.off++; if (inb) out.inboundOff++;
          if (out.offList.length < 12) out.offList.push({ t: +((performance.now() - t0) / 1000).toFixed(1), screen: [+sx.toFixed(3), +sy.toFixed(3)], ball: [+b.x.toFixed(2), +b.y.toFixed(2), +b.z.toFixed(2)], cam: [+cam.position.x.toFixed(2), +cam.position.y.toFixed(2), +cam.position.z.toFixed(2)], layer: st.layer, swinging: st.swinging, dir: st.dir, inbound: inb, bstate: s.b && s.b[3] });
        }
      }
      await sleep(stepMs);
    }
    out.pct = out.samples ? +(100 * (out.samples - out.off) / out.samples).toFixed(2) : 0;
    out.inboundPct = out.inbound ? +(100 * (out.inbound - out.inboundOff) / out.inbound).toFixed(2) : null;
    out.pass = out.samples >= 300 && out.pct >= 99.5 && (out.inbound === 0 || out.inboundPct >= 99.5);
    out.evidence = `ball in frame ${out.samples - out.off}/${out.samples} (${out.pct}%); inbound samples ${out.inbound - out.inboundOff}/${out.inbound} (${out.inboundPct}%); settled camera height over the focus tie ${out.minY.toFixed(2)}–${out.maxY.toFixed(2)} m; settled peak pitch ${out.maxPitch.toFixed(1)}°`;
    return out;
  }

  // CB-MARKS (CAM §7, CA-8, CA-9): render the Footprint decal alone, top-down, into an offscreen
  // target and read back its shape: two ~70° brackets at ±50° with a chevron in the 30° front gap
  // (no full ring), three diamonds behind, the Gas arc on the left only, and no green/mint pixel.
  // With live = true it also attaches a CourtMarks instance to the running game (test glue standing
  // in for main.js until K wires it) and reports its debug state after `liveMs`.
  async function cbMarks(live = true, liveMs = 4000) {
    if (live) await until(() => { const s = snap(); return s && s.ph === 'play' && H().cams.state.layer === 'RIG'; }, 40000);
    const THREE = await import('three');
    const CM = await import('/world/courtmarks.js');
    const r = H().gfx.renderer;
    const N = 320, R = 0.8;
    const scene = new THREE.Scene();
    const m = new CM.CourtMarks(scene, null);
    for (let i = 0; i < 40; i++) m.update(1 / 60, { me: { x: 0, z: 0, facing: 0, hasBall: true }, burst: 3, gas: 0.5 });
    const cam = new THREE.OrthographicCamera(-R, R, R, -R, 0.1, 10);
    cam.position.set(0, 5, 0); cam.up.set(0, 0, 1); cam.lookAt(0, 0, 0); cam.updateMatrixWorld(); cam.updateProjectionMatrix();
    const rt = new THREE.WebGLRenderTarget(N, N, { samples: 0 });
    const prev = r.getRenderTarget(), prevClear = r.getClearAlpha();
    r.setRenderTarget(rt); r.setClearColor(0x000000, 0); r.clear(); r.render(scene, cam);
    const px = new Uint8Array(N * N * 4); r.readRenderTargetPixels(rt, 0, 0, N, N, px);
    r.setRenderTarget(prev); r.setClearColor(0x000000, prevClear);
    rt.dispose(); m.dispose();
    const inner = new Array(360).fill(0), gasBins = new Array(360).fill(0);
    let chevron = 0, pips = [0, 0, 0], green = 0, behindInner = 0;
    const w = new THREE.Vector3();
    for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
      const k = (j * N + i) * 4, a = px[k + 3];
      if (a < 80) continue;
      w.set((i + 0.5) / N * 2 - 1, (j + 0.5) / N * 2 - 1, 0).unproject(cam);
      const rr = Math.hypot(w.x, w.z), ang = Math.atan2(-w.x, w.z) * 180 / Math.PI; // + = the player's right
      const bin = (Math.round(ang) + 360) % 360;
      if (rr >= 0.395 && rr <= 0.445 && Math.abs(ang) > 10) { inner[bin] = 1; if (Math.abs(ang) > 95) behindInner++; } // |a| ≤ 10°: the chevron
      if (rr >= 0.36 && rr <= 0.49 && Math.abs(ang) < 9) chevron++;
      if (rr >= 0.49 && rr <= 0.57) for (let q = 0; q < 3; q++) if (Math.abs(((ang - [150, 180, -150][q] + 540) % 360) - 180) < 8) pips[q]++;
      if (rr >= 0.555 && rr <= 0.59) gasBins[bin] = 1;
      const c = new THREE.Color(px[k] / 255, px[k + 1] / 255, px[k + 2] / 255), hsl = {}; c.getHSL(hsl);
      if (hsl.s > 0.2 && hsl.h * 360 >= 75 && hsl.h * 360 <= 175) green++;
    }
    const innerDeg = inner.reduce((s, v) => s + v, 0);
    const binOn = (arr, a) => arr[(Math.round(a) + 360) % 360];
    let gapClear = true; for (let a = -13; a <= 13; a++) if (binOn(inner, a)) gapClear = false;
    let bracketsSolid = true; for (const sgn of [-1, 1]) for (let a = 20; a <= 80; a++) if (!binOn(inner, sgn * a)) bracketsSolid = false;
    let gasLeftOnly = true, gasLeft = 0; for (let a = -180; a < 180; a++) if (binOn(gasBins, a)) { if (a < -30 && a > -150) gasLeft++; else if (a > 10 && a < 135) gasLeftOnly = false; } // ±150°+: the diamonds' tips
    const shape = { innerDeg, gapClear, bracketsSolid, behindInner, chevron, pips, gasLeft, gasLeftOnly, green };
    const shapePass = innerDeg >= 130 && innerDeg <= 150 && gapClear && bracketsSolid && behindInner === 0 && chevron > 20 && pips.every((n) => n > 15) && gasLeft >= 40 && gasLeftOnly && green === 0;
    const out = { id: 'CB-MARKS', shape, shapePass };
    if (live) {
      const marks = new CM.CourtMarks(H().gfx.scene, H().gfx);
      const cams = H().cams;
      cams.attachMarks(marks);
      // test glue: what main.js will feed (ctx.marks) — the predicted local body, Gas, Burst, mates
      if (cams.__cbUpdate) cams.update = cams.__cbUpdate; // a previous run's glue
      cams.__cbUpdate = cams.update;
      const upd = cams.update.bind(cams);
      const body = { x: 0, z: 0, facing: 0, hasBall: false };
      const mctx = { meId: null, me: body, glyphs: { device: 'kb', mod: false, handler: false, mates: [] } };
      cams.update = (dt, ctx) => {
        const hh = H(), pred = hh.pred, net = hh.net, s = net.latest;
        const meV = hh.players.get(net.me);
        if (meV) {
          mctx.meId = net.me; mctx.me = body;
          mctx.me.x = meV.x; mctx.me.z = meV.z; mctx.me.facing = meV.facing;
          mctx.me.hasBall = !!(s && s.b && s.b[3] === 0 && s.b[4] === net.me);
          mctx.gas = pred && pred.ready ? pred.gas : undefined; mctx.burst = pred && pred.ready ? pred.burst : undefined;
          mctx.sprinting = !!(pred && pred.flags & (1 << 9));
          mctx.glyphs.handler = mctx.me.hasBall; mctx.glyphs.device = hh.input.device || 'kb'; mctx.glyphs.mod = !!hh.input.modHeld;
          mctx.glyphs.mates = [...hh.players.values()].filter((v) => v.info && v.info.side === meV.info.side).map((v) => ({ id: v.info.id, slot: v.info.slot, x: v.x, y: v.y, z: v.z, height: v.height || 2, color: '#ffc23d' }));
        } else mctx.me = null;
        ctx.marks = mctx;
        return upd(dt, ctx);
      };
      await sleep(liveMs);
      out.live = { debug: marks.debug(), marksMs: +cams.marksMs.toFixed(4), inScene: marks.group.parent === H().gfx.scene };
      out.livePass = out.live.inScene && out.live.debug.foot;
      window.__cbMarks = marks;
    }
    out.pass = out.shapePass && (!live || out.livePass);
    out.evidence = `inner coverage ${innerDeg}° (brackets 2×70°), front gap clear ${gapClear}, brackets solid ${bracketsSolid}, behind ${behindInner} px, chevron ${chevron} px, pips ${pips.join('/')} px, gas left ${gasLeft}° (left only ${gasLeftOnly}), green px ${green}` + (out.live ? `; live: foot ${out.live.debug.foot}, glyphs ${out.live.debug.glyphs}, pips ${out.live.debug.pips.join('/')}, gasA ${out.live.debug.gasA}, marks ${out.live.marksMs} ms` : '');
    return out;
  }

  window.__cb = { cb1, cb2, cb5, cbBall, cbMarks, until, sleep };
})();
