// Dev-only visual test harness (loaded by gfx.js only with ?vtest). VIS §3.14 browser checks.
//   await __hhVisualTest.run('B1' | 'B2' | 'B3' | 'B8' | 'B11')  → { pass, metrics }
//   __hhVisualTest.capture(pose | null, w, h)              → PNG data URL (null = live camera)
// Probes render with their own cameras at fixed poses, so they never depend on (or disturb) the
// gameplay camera; gfx.probe() returns linear HDR beauty plus a category / world-position mask.
import * as THREE from 'three';
import { neutralTone, srgbEncode } from './gfx.js';
import { PROBE_CAT, COURT_HALF } from './materials.js';
import { LAYER_REFLECT } from './reflect.js';

const DEG = Math.PI / 180;
const LW = [0.2126, 0.7152, 0.0722];
const lum = (a, i) => a[i] * LW[0] + a[i + 1] * LW[1] + a[i + 2] * LW[2];
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

// CourtSight rig (CAM §2.2: D 21, θ 27°, yaw 30°, FOV 36) around a focus point; side +1 = camera on +z.
function rig(F, yawDeg, side, D = 21, thetaDeg = 27, fov = 36) {
  const yaw = yawDeg * DEG, th = thetaDeg * DEG;
  const back = D * Math.cos(th), up = D * Math.sin(th);
  const hx = Math.sin(yaw), hz = -Math.cos(yaw) * side;
  return { pos: [F[0] - back * hx, F[1] + up, F[2] - back * hz], look: F, fov };
}
function orbit(target, yawDeg, pitchDeg, dist, fov = 36) {
  const y = yawDeg * DEG, p = pitchDeg * DEG;
  return { pos: [target[0] - Math.sin(y) * dist * Math.cos(p), target[1] + dist * Math.sin(p), target[2] + Math.cos(y) * dist * Math.cos(p)], look: target, fov };
}
export const POSES = {
  courtsight: rig([4.9, 1.2, 0], 30, 1),
  flip: rig([-4.9, 1.2, 0], -35, -1),
  vis: orbit([4, 1.2, 0], 35, 30, 19),
  broadcast: { pos: [0, 8.4, 20.8], look: [0, 1, 0], fov: 32 },
  tipoff: rig([0, 1.2, 0], 0, 1, 23, 27, 36),
  wide: { pos: [0, 9.5, 21], look: [0, 7, -10], fov: 50 },   // sees the far upper bowl (B1 upper rung)
  // the shipping default: CourtSight END view (cameras.js PRESETS.courtsight, 16:9) — 4 m up behind a
  // handler near half court, pitched 14.4° down the floor at the attacked rim; endFlip attacks +x
  end: { pos: [1.2, 4.0, 0], look: [-12.4, 0.5, 0], fov: 42 },
  endFlip: { pos: [-1.2, 4.0, 0], look: [12.4, 0.5, 0], fov: 42 },
};

function makeCamera(pose, aspect) {
  const c = new THREE.PerspectiveCamera(pose.fov || 36, aspect, 0.1, 260);
  c.position.fromArray(pose.pos);
  c.lookAt(new THREE.Vector3().fromArray(pose.look));
  c.updateMatrixWorld();
  return c;
}

const gfx = () => window.__hh && window.__hh.gfx;
async function ready() {
  for (let i = 0; i < 600; i++) { const g = gfx(); if (g && g.visuals.arena) return g; await wait(100); }
  throw new Error('vtest: world not ready');
}

// Does the view ray through pixel (x, y) (probe rows bottom-up) reach the floor inside the court
// rectangle? Exact for every camera, including the END view that stands over the court itself (its
// court corners behind the camera do not project to a usable polygon).
const _rayO = new THREE.Vector3(), _rayP = new THREE.Vector3();
function courtRay(cam, w, h) {
  const [hx, hz] = COURT_HALF;
  _rayO.setFromMatrixPosition(cam.matrixWorld);
  const o = _rayO.clone();
  return (x, y) => {
    _rayP.set((x / w) * 2 - 1, (y / h) * 2 - 1, 0.5).unproject(cam);
    const dy = _rayP.y - o.y;
    if (dy >= -1e-6) return false;
    const t = -o.y / dy;
    const fx = o.x + (_rayP.x - o.x) * t, fz = o.z + (_rayP.z - o.z) * t;
    return Math.abs(fx) <= hx && Math.abs(fz) <= hz;
  };
}
// ------------------------------------------------------------------ B1 luminance ladder
// The ladder measures a still, seated house seen from the pose. The live crowd state would leak in
// otherwise: the near-bowl cull plane follows the GAMEPLAY camera (an end view at the far rim hid
// the ring fans of a side pose), and the Arena Pulse stands fans up (more fan pixels, other
// brightness), so in live play B1 failed 42 of 43 runs while it passed in the pregame lull.
// For the probe: the cull plane the camera layer would set for this pose (−horizontal forward,
// END.cullD = 14.5 m, CAM §14.8) and the idle excitement; both are restored afterwards.
const CULL_D = 14.5, IDLE_EXCITE = [0.05, 0.04, 0.03];
function neutralCrowd(g, cam) {
  const crowd = g.visuals && g.visuals.crowd;
  if (!crowd || !crowd.uniforms) return () => {};
  const U = crowd.uniforms, cull = U.uCull.value.clone(), ex = U.uExcite.value.clone();
  const f = new THREE.Vector3(); cam.getWorldDirection(f);
  const l = Math.hypot(f.x, f.z) || 1;
  U.uCull.value.set(-f.x / l, -f.z / l, CULL_D, 1);
  U.uExcite.value.set(...IDLE_EXCITE);
  return () => { U.uCull.value.copy(cull); U.uExcite.value.copy(ex); };
}
function ladder(g, pose) {
  const W = 320, H = 180;
  const cam = makeCamera(pose, W / H);
  const restore = neutralCrowd(g, cam);
  let p;
  try { p = g.probe({ w: W, h: H, camera: cam, sightline: true }); } finally { restore(); }
  // seats + fans together (VIS B1 wording) and fans alone: dark seats under bright fans must not
  // average out to a pass while the fans themselves glow
  const acc = { court: [0, 0, 0, 0], ring: [0, 0], lower: [0, 0], upper: [0, 0], fanRing: [0, 0], fanLower: [0, 0], fanUpper: [0, 0] };
  const [hx, hz] = COURT_HALF;
  for (let i = 0; i < W * H; i++) {
    const o = i * 4, cat = Math.round(p.cat[o]);
    if (!cat) continue;
    const x = p.cat[o + 1], y = p.cat[o + 2], z = p.cat[o + 3];
    const L = lum(p.beauty, o);
    if (cat === PROBE_CAT.court && Math.abs(x) <= hx && Math.abs(z) <= hz) {
      acc.court[0] += p.beauty[o]; acc.court[1] += p.beauty[o + 1]; acc.court[2] += p.beauty[o + 2]; acc.court[3]++;
      continue;
    }
    if (cat !== PROBE_CAT.bowl && cat !== PROBE_CAT.crowd) continue;
    const d = Math.hypot(Math.max(Math.abs(x) - hx, 0), Math.max(Math.abs(z) - hz, 0));
    const fan = cat === PROBE_CAT.crowd;
    const band = d >= 1 && d <= 3.5 && y > 0.1 && y < 2.5 ? 'ring' : d > 4 && y > 0.3 && y < 9.5 ? 'lower' : y > 13 ? 'upper' : null;
    if (!band) continue;
    acc[band][0] += L; acc[band][1]++;
    if (fan) { const k = 'fan' + band[0].toUpperCase() + band.slice(1); acc[k][0] += L; acc[k][1]++; }
  }
  const n = acc.court[3] || 1;
  const court = [acc.court[0] / n, acc.court[1] / n, acc.court[2] / n];
  const Lc = court[0] * LW[0] + court[1] * LW[1] + court[2] * LW[2];
  const ev = (a) => (a[1] ? +(Math.log2(Lc / Math.max(1e-6, a[0] / a[1]))).toFixed(2) : null);
  const tm = neutralTone(court, p.exposure).map((v) => srgbEncode(Math.min(1, v)));
  const display = +(tm[0] * LW[0] + tm[1] * LW[1] + tm[2] * LW[2]).toFixed(3);
  return {
    courtPx: acc.court[3], ringPx: acc.ring[1], lowerPx: acc.lower[1], upperPx: acc.upper[1], courtL: +Lc.toFixed(4),
    evRing: ev(acc.ring), evLower: ev(acc.lower), evUpper: ev(acc.upper),
    fanPx: [acc.fanRing[1], acc.fanLower[1], acc.fanUpper[1]], evFanRing: ev(acc.fanRing), evFanLower: ev(acc.fanLower), evFanUpper: ev(acc.fanUpper), display,
  };
}
async function B1() {
  const g = await ready();
  const out = {};
  for (const k of ['end', 'courtsight', 'vis', 'wide']) out[k] = ladder(g, POSES[k]);
  const inR = (v, a, b) => v !== null && v >= a && v <= b;
  const checks = {};
  // Rungs (VIS §3.14 B1, amended by the Wave 1 fix "screenshots-dark-bowl"): with the Bowl Fan
  // Grade the fans sit 2.6–4.5 EV under the court (linear mean; their display luma is ≤ 0.10, B11),
  // seats + fans 2.5–4.5 EV, the upper bowl 4.0–6.0 EV. The courtside ring keeps 0.3–0.8 EV.
  // Measured: high fans 3.4–3.8 / seats + fans 2.9–3.8 / upper 5.0; Lite fans 2.8–3.6 / 2.6–3.7 / 4.6.
  // Ring (amended in Wave 2, "dark courtside chairs"): the rung is a lighting rung (VIS §3.2: the
  // courtside rows keep ~85% of the court light), so it is read on the courtside PEOPLE, 0.3–0.8 EV.
  // With seats + fans together it measured furniture albedo instead: Wave 1 passed it only because
  // J's grey chair frames took the ring lift to near white. Black chairs and the black riser wall now
  // sit in the band, so seats + fans only get a guard (0.3–1.3 EV: a lit ring, never a black one).
  for (const k of ['end', 'courtsight', 'vis']) {
    const m = out[k];
    checks[k + '.lower'] = inR(m.evLower, 2.5, 4.5);
    checks[k + '.fanLower'] = m.fanPx[1] < 200 || inR(m.evFanLower, 2.6, 4.5);
    checks[k + '.ring'] = m.ringPx < 100 || (m.fanPx[0] >= 200 ? inR(m.evFanRing, 0.3, 0.8) && inR(m.evRing, 0.3, 1.3) : inR(m.evRing, 0.3, 0.8));
    checks[k + '.display'] = inR(m.display, 0.55, 0.70);
  }
  checks['wide.upper'] = out.wide.upperPx >= 200 && inR(out.wide.evUpper, 4.0, 6.0);
  checks['wide.fanUpper'] = out.wide.fanPx[2] >= 200 && inR(out.wide.evFanUpper, 4.0, 6.0);
  return { pass: Object.values(checks).every(Boolean), metrics: { preset: g.preset, ...out, checks } };
}

// ------------------------------------------------------------------ B3 Sightline Clear
async function B3() {
  const g = await ready();
  const W = 320, H = 180;
  const out = {};
  let pass = true;
  for (const k of ['end', 'endFlip', 'courtsight', 'flip', 'vis', 'broadcast']) {
    const cam = makeCamera(POSES[k], W / H);
    const p = g.probe({ w: W, h: H, camera: cam, sightline: true });
    const onCourt = courtRay(cam, W, H);
    let inside = 0, crowd = 0, bowl = 0;
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      if (!onCourt(x + 0.5, y + 0.5)) continue;
      inside++;
      const c = Math.round(p.cat[(y * W + x) * 4]);
      if (c === PROBE_CAT.crowd) crowd++; else if (c === PROBE_CAT.bowl) bowl++;
    }
    const m = out[k] = { courtRectPx: inside, crowdPct: +(100 * crowd / Math.max(1, inside)).toFixed(3), bowlPct: +(100 * bowl / Math.max(1, inside)).toFixed(3) };
    m.pass = m.crowdPct <= 0.3 && m.bowlPct <= 0.5;
    pass = pass && m.pass;
  }
  return { pass, metrics: out };
}

// ------------------------------------------------------------------ B2 floor reflection
function checkerTexture() {
  const n = 64, d = new Uint8Array(n * n * 4);
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
    const on = ((x >> 3) + (y >> 3)) & 1;
    const i = (y * n + x) * 4; d[i] = d[i + 1] = d[i + 2] = on ? 255 : 30; d[i + 3] = 255;
  }
  const t = new THREE.DataTexture(d, n, n); t.needsUpdate = true; t.magFilter = THREE.NearestFilter; return t;
}
function mirrorRect(cam, card, W, H) {
  const pts = [];
  card.updateMatrixWorld(true);
  for (const [u, v] of [[-0.25, -0.25], [0.25, -0.25], [0.25, 0.25], [-0.25, 0.25]]) {
    const wp = new THREE.Vector3(u, v, 0).applyMatrix4(card.matrixWorld);
    wp.y = -wp.y;
    const s = wp.project(cam);
    pts.push([(s.x * 0.5 + 0.5) * W, (s.y * 0.5 + 0.5) * H]);
  }
  const xs = pts.map((q) => q[0]), ys = pts.map((q) => q[1]);
  return { x0: Math.min(...xs), x1: Math.max(...xs), y0: Math.min(...ys), y1: Math.max(...ys) };
}
function regionStats(withP, base, rect, W, H, grow = 0) {
  const gx = (rect.x1 - rect.x0) * grow, gy = (rect.y1 - rect.y0) * grow;
  const x0 = Math.max(0, Math.floor(rect.x0 - gx)), x1 = Math.min(W - 1, Math.ceil(rect.x1 + gx));
  const y0 = Math.max(0, Math.floor(rect.y0 - gy)), y1 = Math.min(H - 1, Math.ceil(rect.y1 + gy));
  let sD = 0, sB = 0, n = 0, sw = 0, mx = 0, my = 0, vx = 0, vy = 0;
  const diff = [];
  for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
    const o = (y * W + x) * 4;
    const c = Math.round(withP.cat[o]);
    if (c !== PROBE_CAT.court) { diff.push(null); continue; }
    const dL = Math.max(0, lum(withP.beauty, o) - lum(base.beauty, o));
    diff.push(dL);
    sD += dL; sB += lum(base.beauty, o); n++;
    sw += dL; mx += dL * x; my += dL * y;
  }
  if (sw > 0) { mx /= sw; my /= sw; }
  let k = 0;
  for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++, k++) {
    const dL = diff[k]; if (dL === null) continue;
    vx += dL * (x - mx) ** 2; vy += dL * (y - my) ** 2;
  }
  // Laplacian variance (normalised by mean²) as a sharpness measure
  const cw = x1 - x0 + 1;
  let lap = 0, ln = 0;
  for (let y = 1; y < y1 - y0; y++) for (let x = 1; x < cw - 1; x++) {
    const at = (xx, yy) => diff[yy * cw + xx];
    const c = at(x, y), a = at(x - 1, y), b = at(x + 1, y), u = at(x, y - 1), d = at(x, y + 1);
    if ([c, a, b, u, d].some((v) => v === null)) continue;
    const l = a + b + u + d - 4 * c; lap += l * l; ln++;
  }
  const mean = n ? sD / n : 0;
  return {
    px: n, energy: n && sB > 0 ? sD / sB : 0, mean,
    sharp: ln && mean > 0 ? lap / ln / (mean * mean) : 0,
    sx: sw > 0 ? Math.sqrt(vx / sw) : 0, sy: sw > 0 ? Math.sqrt(vy / sw) : 0,
  };
}
const REF_W = 1920, REF_H = 1080;
async function B2() {
  const g = await ready();
  const W = 480, H = 270;
  if (!g.reflection.enabled) return { pass: false, metrics: { preset: g.preset, reason: 'planar reflection is off on this preset (Rig Glints only)' } };
  const tex = checkerTexture();
  const hidden = [];
  for (const o of g.scene.children) if (o.visible && o.name && (o.name.startsWith('player-') || o.name === 'RigShadows' || o.name === 'RigGlints')) { o.visible = false; hidden.push(o); }
  const ball = g.visuals.arena.ball; const ballVis = ball.visible; ball.visible = false;
  const cards = [0.1, 2.0].map((h, i) => {
    const m = new THREE.Mesh(new THREE.PlaneGeometry(0.5, 0.5), new THREE.MeshBasicMaterial({ map: tex, side: THREE.DoubleSide }));
    m.position.set(i ? 1.6 : -1.6, h + 0.25, 0);
    m.layers.enable(LAYER_REFLECT);
    m.userData.probeCat = PROBE_CAT.card;
    // the cards stand over the court, where the mask pass's Sightline Clear discard would drop them
    // and label their pixels "court" (the beauty pass keeps them): opt out so they mask as cards
    m.userData.probeNoSight = true;
    return m;
  });
  const out = {};
  // The mirror's blur and sharpness are in reflection-texel units, so the metrics follow the live
  // reflection target size (canvas × pixel ratio × scale), which the Frame Keeper moves at run time
  // (pr 1.5 → 1.2 took hardening from 4.2 to 1.6). Measure at the reference display instead: the
  // target is pinned to 1920×1080 × the preset's reflection scale for the probes, then restored.
  const refl = g.reflection, prevSize = [...refl.size];
  const setSize = refl.setSize;
  setSize.call(refl, REF_W, REF_H);
  refl.setSize = () => {};       // a resize during the probes must not move the pinned target
  try {
    for (const [name, pitch] of [['grazing', 12], ['topdown', 80]]) {
      const cam = makeCamera(orbit([0, 0, 0], 0, pitch, 14, 36), W / H);
      // floor reference without the cards, then the cards (radiance 6× the local floor mean)
      const base = g.probe({ w: W, h: H, camera: cam, sightline: true });
      let fl = 0, fn = 0;
      for (let i = 0; i < W * H; i++) if (Math.round(base.cat[i * 4]) === PROBE_CAT.court) { fl += lum(base.beauty, i * 4); fn++; }
      const floorMean = fl / Math.max(1, fn);
      for (const c of cards) { c.material.color.setScalar(6 * floorMean / 0.6); c.lookAt(cam.position); g.scene.add(c); }
      const withP = g.probe({ w: W, h: H, camera: cam, sightline: true });
      // energy over the mirror image itself; sharpness and spread over a grown window (blur tails)
      const A0 = regionStats(withP, base, mirrorRect(cam, cards[0], W, H), W, H, 0);
      const A = regionStats(withP, base, mirrorRect(cam, cards[0], W, H), W, H, 1.0);
      const B = regionStats(withP, base, mirrorRect(cam, cards[1], W, H), W, H, 1.0);
      A.energy = A0.energy;
      // blur extent over a window wide enough (±3 card sizes) that neither axis' tails are cut off
      const rB = mirrorRect(cam, cards[1], W, H);
      const BW = regionStats(withP, base, rB, W, H, 3.0);
      const gx = (rB.x1 - rB.x0) / Math.sqrt(12), gy = (rB.y1 - rB.y0) / Math.sqrt(12);
      const bx = Math.sqrt(Math.max(1e-4, BW.sx * BW.sx - gx * gx)), by = Math.sqrt(Math.max(1e-4, BW.sy * BW.sy - gy * gy));
      out[name] = {
        floorMean: +floorMean.toFixed(4), energyA: +A.energy.toFixed(3), energyB: +B.energy.toFixed(3),
        sharpA: +A.sharp.toFixed(3), sharpB: +B.sharp.toFixed(3), hardening: +(A.sharp / Math.max(1e-6, B.sharp)).toFixed(2),
        streak: +(by / bx).toFixed(2), pxA: A.px, pxB: B.px,
      };
      for (const c of cards) g.scene.remove(c);
    }
  } finally {
    delete refl.setSize;
    if (refl.setSize !== setSize) refl.setSize = setSize;
    refl.setSize(prevSize[0] / refl.scale, prevSize[1] / refl.scale);
    refl.rendered = false;
    for (const o of hidden) o.visible = true;
    ball.visible = ballVis;
    for (const c of cards) { g.scene.remove(c); c.geometry.dispose(); c.material.dispose(); }
    tex.dispose();
  }
  const gz = out.grazing, td = out.topdown;
  const checks = {
    grazingEnergy: gz.energyA >= 3, topdownEnergy: td.energyA <= 0.2, contactHardening: gz.hardening >= 2, streak: gz.streak >= 1.8,
  };
  return { pass: Object.values(checks).every(Boolean), metrics: { preset: g.preset, ...out, checks, reflection: { ...g.reflection.probeReflection(), measuredAt: [Math.floor(REF_W * refl.scale), Math.floor(REF_H * refl.scale)] } } };
}

// ------------------------------------------------------------------ B8 budgets
const LIMITS = { lite: { calls: 140, tris: 300e3 }, low: { calls: 220, tris: 1.6e6 }, medium: { calls: 320, tris: 1.6e6 }, high: { calls: 420, tris: 1.6e6 } };
async function B8(seconds = 10) {
  const g = await ready();
  const calls = [], tris = [];
  const t0 = performance.now();
  let last = -1;
  while (performance.now() - t0 < seconds * 1000) {
    await wait(50);
    const f = g.frameInfo;
    if (f.calls !== last || calls.length === 0) { calls.push(f.calls); tris.push(f.triangles); last = f.calls; }
  }
  const sorted = (a) => [...a].sort((x, y) => x - y);
  const med = (a) => { const s = sorted(a); return s.length ? s[Math.floor(s.length / 2)] : 0; };
  const p95 = (a) => { const s = sorted(a); return s.length ? s[Math.floor(s.length * 0.95)] : 0; };
  let shadowMaps = 0, fwdLights = 0;
  g.scene.traverse((o) => {
    if (!o.isLight || !o.visible || o.intensity <= 0) return;
    if (!o.isAmbientLight) fwdLights++;
    if (o.castShadow && g.renderer.shadowMap.enabled) shadowMaps++;
  });
  const lim = LIMITS[g.preset];
  const frame = g.perf.frameMs.slice(-300), gpu = g.perf.gpuMs.slice(-300);
  const crowd = g.visuals.crowd && g.visuals.crowd.stats ? g.visuals.crowd.stats() : null;
  const m = {
    preset: g.preset, samples: calls.length, callsMax: Math.max(...calls), callsMed: med(calls), trisMax: Math.max(...tris), trisMed: med(tris),
    shadowMaps, fwdLights, textures: g.renderer.info.memory.textures, geometries: g.renderer.info.memory.geometries,
    pixelRatio: g.renderer.getPixelRatio(), band: g.prBand(),
    gpuMsMed: gpu.length ? +med(gpu).toFixed(2) : null, frameMsMed: +med(frame).toFixed(2), frameMsP95: +p95(frame).toFixed(2),
    visible: document.visibilityState, crowd,
  };
  const checks = {
    calls: m.callsMax <= lim.calls, tris: m.trisMax <= lim.tris,
    shadow: g.preset !== 'lite' || m.shadowMaps === 0,
    lights: g.preset !== 'lite' || m.fwdLights <= 2,
    textures: g.preset !== 'lite' || m.textures <= 40,
    pr: m.pixelRatio >= g.prBand()[0] - 1e-6 && m.pixelRatio <= g.prBand()[1] + 1e-6,
    gpu: m.gpuMsMed === null || m.gpuMsMed <= g.cfg.gpuMs,
  };
  return { pass: Object.values(checks).every(Boolean), metrics: { ...m, limits: lim, checks } };
}

// ------------------------------------------------------------------ captures
// Renders one frame at w×h from a pose (or the live camera) and returns a PNG data URL.
function capture(pose = null, w = 1600, h = 900) {
  const g = gfx();
  const r = g.renderer, pr = r.getPixelRatio();
  const cam = g.camera;
  const saved = { pos: cam.position.clone(), q: cam.quaternion.clone(), fov: cam.fov, aspect: cam.aspect };
  try {
    r.setPixelRatio(1); r.setSize(w, h, false);
    g.composer.setPixelRatio(1); g.composer.setSize(w, h);
    g.reflection.setSize(w, h); g.reflection.rendered = false;
    if (pose) { cam.position.fromArray(pose.pos); cam.fov = pose.fov || cam.fov; cam.lookAt(new THREE.Vector3().fromArray(pose.look)); }
    cam.aspect = w / h; cam.updateProjectionMatrix(); cam.updateMatrixWorld();
    g.render(1 / 60);
    return r.domElement.toDataURL('image/png');
  } finally {
    cam.position.copy(saved.pos); cam.quaternion.copy(saved.q); cam.fov = saved.fov; cam.aspect = saved.aspect; cam.updateProjectionMatrix();
    r.setPixelRatio(pr); g.resize();
  }
}

// ------------------------------------------------------------------ B11 dark bowl, display space
// The B1 ladder is linear and pose-based; this reads the live CourtSight frame the player sees, after
// tone map, bloom and Arena Finish (Wave 1 fix "screenshots-dark-bowl"). The END view puts the far
// stands across the top of the frame, so the top 20% band must read dark next to the court:
//   top band mean luma ≤ 0.45 × court mean luma (court = probe-mask court pixels);
//   bowl fans in the band: mean luma ≤ 0.10 (+0.01 tolerance), luma-weighted HSV saturation ≤ 0.50
//   (≈ 0.4 target; luma-weighted because hue is undefined on near-black pixels, where quantisation
//   and bloom decide the HSV saturation).
// Waits (≤ opts.waitMs, default 20 s) for a half-court frame: RIG layer, ball in the attacked half.
function halfCourtNow() {
  const c = window.__hh && window.__hh.cams;
  if (!c || !c.state) return false;
  const b = c._ball, d = c.state.dir;
  return !!(b && d && b.x * d > 3 && Math.abs(b.x) < 11 && c.state.layer === 'RIG' && (!c.angleDef || c.angleDef.mode === 'end'));
}
async function B11(opts = {}) {
  const g = await ready();
  const t0 = performance.now();
  while (!halfCourtNow() && performance.now() - t0 < (opts.waitMs ?? 20000)) await wait(100);
  if (!halfCourtNow()) return { pass: false, metrics: { error: 'no half-court CourtSight frame within the wait' } };
  const W = 1280, H = 720, PW = 320, PH = 180;
  const url = capture(null, W, H);
  const img = new Image(); img.src = url; await img.decode();
  const cv = document.createElement('canvas'); cv.width = W; cv.height = H;
  const cx = cv.getContext('2d', { willReadFrequently: true }); cx.drawImage(img, 0, 0);
  const px = cx.getImageData(0, 0, W, H).data;
  const p = g.probe({ w: PW, h: PH, camera: g.camera, sightline: true });
  const [hx, hz] = COURT_HALF;
  let top = 0, topN = 0, fanL = 0, fanN = 0, fanSW = 0, court = 0, courtN = 0;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const i = (y * W + x) * 4, r = px[i], gg = px[i + 1], b = px[i + 2];
    const L = (LW[0] * r + LW[1] * gg + LW[2] * b) / 255;
    const o = ((PH - 1 - Math.floor(y * PH / H)) * PW + Math.floor(x * PW / W)) * 4;
    const cat = Math.round(p.cat[o]);
    if (cat === PROBE_CAT.court && Math.abs(p.cat[o + 1]) <= hx && Math.abs(p.cat[o + 3]) <= hz) { court += L; courtN++; }
    if (y >= H * 0.2) continue;
    top += L; topN++;
    if (cat === PROBE_CAT.crowd) {
      const mx = Math.max(r, gg, b), mn = Math.min(r, gg, b);
      fanL += L; fanN++; fanSW += (mx > 0 ? (mx - mn) / mx : 0) * L;
    }
  }
  const m = {
    preset: g.preset, topL: +(top / topN).toFixed(3), courtL: +(court / Math.max(1, courtN)).toFixed(3),
    fanL: fanN ? +(fanL / fanN).toFixed(3) : null, fanSat: fanL > 0 ? +(fanSW / fanL).toFixed(3) : null,
    fanPct: +(100 * fanN / topN).toFixed(1), courtPx: courtN,
  };
  m.ratio = +(m.topL / Math.max(1e-6, m.courtL)).toFixed(3);
  const checks = {
    ratio: courtN > 1000 && m.ratio <= 0.45,
    fanL: fanN < 2000 || m.fanL <= 0.11,
    fanSat: fanN < 2000 || m.fanSat <= 0.50,
  };
  return { pass: Object.values(checks).every(Boolean), metrics: { ...m, checks } };
}

const TESTS = { B1, B2, B3, B8, B11 };
window.__hhVisualTest = {
  POSES, capture, ladder: (k = 'courtsight') => ladder(gfx(), POSES[k]),
  async run(name, ...args) {
    const fn = TESTS[name];
    if (!fn) return { pass: false, metrics: { error: `unknown test ${name}` } };
    try { return await fn(...args); } catch (e) { return { pass: false, metrics: { error: String(e && e.stack || e) } }; }
  },
};
