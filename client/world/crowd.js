// Crowd (VIS §3.6). Living Bowl impostors plus the v3 runtime pieces around them:
// - Impostors: one camera-facing quad per fan sampling a pose atlas (J's crowd_atlas when present,
//   otherwise baked at load time from the crowd.glb fan meshes). 2 draw calls for the whole bowl.
//   Medium/high keep 3D fans for tier A (courtside + first rows); lite/low draw everyone as quads.
// - Per-fan state machine (hhFanFrame, JS mirror resolveFanFrame) picks seated idle / clap / rise /
//   stand / jump frames from the allegiance excitement, quantised to 12 fps with per-fan phase.
// - Sightline Clear (R13): fans whose head would cover the court from the gameplay camera, or that
//   sit beyond the camera layer's near-bowl plane (setCull), are collapsed in the vertex shader.
// - Bowl Falloff (VIS §3.2): the same darkening as the bowl seats, so fans sit in the dark bowl.
// - Arena Pulse (R14, VIS §3.6.2): the pure pulseStep() hype model; crowd.pulse feeds HUD/audio.
// No per-frame CPU work per fan.
import * as THREE from 'three';
import { hash01, teamOf, warnOnce, clamp } from './util.js';
import { colorFrom, SHARED, HH_BOWL_GLSL, PROBE_CAT, COURT_HALF } from './materials.js';
import { LAYER_REFLECT } from './reflect.js';

const SKIN = ['#f3d2b3', '#e5b98f', '#c68642', '#8d5524', '#5a3720', '#d9a066', '#7a4a2a'];
// Atlas A carries one "other" channel for trousers + hair + shoes (J's crowd_atlas.json): dark neutrals
// that read as both trousers and hair (a blue-jeans colour would give fans blue hair).
const PANTS = ['#0f0f12', '#1a1f2e', '#221c17', '#33302e', '#191619', '#2a2219', '#141518'];
const NEUTRAL_SHIRTS = ['#e5e7eb', '#111827', '#6b7280', '#b91c1c', '#065f46', '#1e40af', '#7c2d12', '#f5f5f4', '#334155'];

// ---------------------------------------------------------------------------------------------
// Arena Pulse (pure). Numbers from 2k-camera §10 / VIS §3.6.2 (ESTIMATED).
// state = pulseInit(); pulseStep(state, dt, snap, events) where events = [{k, side, ...}] already
// carry the acting side (crowd.onEvent resolves it with sideOf). Returns state (mutated).
// ---------------------------------------------------------------------------------------------
export const PULSE = Object.freeze({
  base: 0.35, halfLife: 6, clutchBase: 0.6, clutchWindow: 60, clutchWindowLong: 120, clutchDiff: 5,
  made2: 0.05, made3: 0.10, dunk: 0.15, poster: 0.25, posterWin: 0.5, block: 0.12, steal: 0.10,
  stealFinish: 0.15, stealWin: 6, leadChangeQ4: 0.20, runPts: 7, runBonus: 0.10, fastBreak: 0.08, fastWin: 3,
});

export function pulseInit() {
  return {
    t: 0, home: PULSE.base, away: PULSE.base, base: [PULSE.base, PULSE.base], clutch: false,
    run: { side: null, pts: 0 }, runBonus: [0, 0], lastLead: 0, lastPlay: { t: -9, side: null, kind: '' },
    lastDunk: { t: -9, side: null, poster: false }, steal: { t: -99, side: null, bx: 0 }, fast: { t: -99, side: null, done: true },
    level: PULSE.base, quarterSec: 300,
  };
}

const RIM_X = 12.425;
export function pulseStep(s, dt, snap, events = []) {
  s.t += dt;
  const P = PULSE;
  const hype = [s.home, s.away];
  const add = (side, v) => { if (side === 0 || side === 1) hype[side] = Math.min(1, hype[side] + v); };
  for (const e of events) {
    switch (e.k) {
      case 'score': {
        const side = e.team ?? e.side;
        const big = e.kind === 'dunk' || e.kind === 'alleyoop';
        add(side, big ? P.dunk : e.pts === 3 ? P.made3 : e.pts >= 2 ? P.made2 : 0);
        if (big) {
          s.lastDunk = { t: s.t, side, poster: false };
          if (s.lastPlay.t > s.t - P.posterWin && (s.lastPlay.kind === 'block' || s.lastPlay.kind === 'foul')) { add(side, P.poster - P.dunk); s.lastDunk.poster = true; }
        }
        if (s.steal.side === side && s.t - s.steal.t <= P.stealWin) { add(side, P.stealFinish); s.steal.side = null; }
        // run tracker: an unanswered run of ≥ 7 lifts that side's baseline until answered
        if (s.run.side === side) s.run.pts += e.pts || 0;
        else { s.run = { side, pts: e.pts || 0 }; s.runBonus = [0, 0]; }
        if (s.run.pts >= P.runPts) s.runBonus[side] = P.runBonus;
        break;
      }
      case 'block': case 'foul': {
        if (e.k === 'block') add(e.side, P.block);
        s.lastPlay = { t: s.t, side: e.side, kind: e.k };
        // a block/foul right after a dunk on the same play makes it a poster
        if (e.k === 'foul' && !s.lastDunk.poster && s.t - s.lastDunk.t <= P.posterWin) { add(s.lastDunk.side, P.poster - P.dunk); s.lastDunk.poster = true; }
        break;
      }
      case 'steal':
        add(e.side, P.steal);
        s.steal = { t: s.t, side: e.side, bx: snap && snap.b ? snap.b[0] : 0 };
        s.fast = { t: s.t, side: e.side, done: false, bx: snap && snap.b ? snap.b[0] : 0 };
        break;
      case 'rebound':
        if (!e.offensive) s.fast = { t: s.t, side: e.side, done: false, bx: snap && snap.b ? snap.b[0] : 0 };
        break;
      default: break;
    }
  }
  if (snap) {
    // fast break: the ball crosses half court toward the new offense within 3 s
    const f = s.fast;
    if (!f.done && snap.b && (f.side === 0 || f.side === 1)) {
      if (s.t - f.t > P.fastWin) f.done = true;
      else {
        const dir = Math.sign(e0(snap.atk, f.side));
        if (dir * f.bx <= 0 && dir * snap.b[0] > 0.5) { add(f.side, P.fastBreak); f.done = true; }
      }
    }
    const sc = snap.s || [0, 0];
    const diff = (sc[0] || 0) - (sc[1] || 0);
    const lead = Math.sign(diff);
    if (snap.q >= 4 && lead !== 0 && s.lastLead !== 0 && lead !== s.lastLead && events.some((e) => e.k === 'score')) add(lead > 0 ? 0 : 1, P.leadChangeQ4);
    if (lead !== 0) s.lastLead = lead;
    const win = (s.quarterSec >= 480 ? P.clutchWindowLong : P.clutchWindow);
    s.clutch = snap.ph !== 'final' && snap.q >= 4 && (snap.c ?? 999) <= win && Math.abs(diff) <= P.clutchDiff;
  }
  const base = s.clutch ? P.clutchBase : P.base;
  s.base = [base + s.runBonus[0], base + s.runBonus[1]];
  const k = Math.pow(0.5, dt / P.halfLife);
  s.home = s.base[0] + (hype[0] - s.base[0]) * k;
  s.away = s.base[1] + (hype[1] - s.base[1]) * k;
  s.level = Math.max(s.home, s.away);
  return s;
}
// attack direction of a side; snapshots may carry atk = [x0, x1], otherwise side 0 attacks +x.
function e0(atk, side) { return Array.isArray(atk) ? atk[side] : side === 0 ? RIM_X : -RIM_X; }

// Sightline Clear for one fan (JS mirror of the vertex test): head = seat + 1.25 m (+ standing lift).
export function fanClear(seat, cam, cull = null, lift = 0) {
  const hy = seat.y + 1.25 + lift;
  let clear = 1;
  // cull: legacy signed sideline z, or the plane {x, z, d} (cams.nearCull): hidden when x·sx + z·sz > d
  if (typeof cull === 'number') { if (cull !== 0 && seat.z * Math.sign(cull) > Math.abs(cull)) return 0; }
  else if (cull && typeof cull === 'object') {
    const n = Math.hypot(cull.x, cull.z) || 1;
    if ((seat.x * cull.x + seat.z * cull.z) / n > cull.d) return 0;
  }
  if (hy < cam.y) {
    const k = cam.y / (cam.y - hy);
    const hx = cam.x + (seat.x - cam.x) * k, hz = cam.z + (seat.z - cam.z) * k;
    const m = Math.max(Math.abs(hx) - 16.0, Math.abs(hz) - 9.5);
    clear = Math.min(1, Math.max(0, m / 1.5)); clear = clear * clear * (3 - 2 * clear);
  }
  const d = Math.hypot(cam.x - seat.x, cam.z - seat.z);
  const t = Math.min(1, Math.max(0, (d - 3) / 2));
  return clear * t * t * (3 - 2 * t);
}

// ---------------------------------------------------------------------------------------------
// Living Bowl impostors (VIS §3.6.2). Every fan is one camera-facing quad (cylindrical billboard)
// sampling a pose atlas: A = (R sqrt luma, G shirt weight, B skin weight, alpha). The atlas comes
// from J's crowd_atlas.json + crowd_atlas_{lo,hi}.webp when present; otherwise it is baked at load
// time from the crowd.glb fan variants (same encoding, 5 poses × 3 views per variant).
// ---------------------------------------------------------------------------------------------

// Logical frames the state machine picks from. Atlases without a frame fall back along FRAME_FALLBACK.
// Indices 10/11 are the extra seated rest poses (lean on the knees, sit back): calm fans hold one of
// two rest poses per fan, so a quiet house never shows one pose repeated down a row.
export const FAN_FRAMES = Object.freeze(['sit_idle_a', 'sit_idle_b', 'sit_clap_open', 'sit_clap_shut', 'rise',
  'stand_idle', 'stand_clap_open', 'stand_clap_shut', 'stand_arms_up', 'stand_jump', 'sit_lean', 'sit_slump']);
const FRAME_FALLBACK = {
  sit_idle_b: 'sit_idle_a', sit_clap_open: 'sit_idle_a', sit_clap_shut: 'sit_idle_b', rise: 'stand_idle',
  stand_idle: 'sit_idle_a', stand_clap_open: 'stand_idle', stand_clap_shut: 'stand_jump', stand_arms_up: 'stand_idle',
  stand_jump: 'stand_idle', sit_lean: 'sit_idle_b', sit_slump: 'sit_idle_a',
};
// Rest-pose pairs [first half, second half of the posture cycle] (FAN_FRAMES indices), picked per fan.
// sit_slump (hands laced behind the head) is a strong silhouette: one pair in four, half the cycle.
export const REST_PAIRS = Object.freeze([[0, 10], [10, 1], [1, 0], [0, 11]]);

// State-machine tuning (ESTIMATED). The GLSL hhFanFrame and the JS resolveFanFrame are both
// generated from these numbers.
export const CROWD_TUNING = Object.freeze({
  standBand: 0.18, standOn: 0.85, riseOn: 0.15, bigEx: 0.75, bigShare: 0.4, bigHz: 2.2, clapHz: 2.8,
  pointShare: 0.10, sitClapEx: 0.45, sitClapHz: 2.4, idleBase: 6, idleSpan: 10, restMul: 7.31, fps: 12,
});

const fract = (x) => x - Math.floor(x);
const smooth = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

// 0..1 standing amount for a fan with stand threshold thr at allegiance excitement ex.
export function fanStand(thr, ex) { return smooth(thr, thr + CROWD_TUNING.standBand, ex); }

// JS mirror of hhFanFrame (GLSL below): returns an index into FAN_FRAMES.
// phase 0..1 s offset, rate 0.9..1.1, h 0..1 per-fan hash.
export function resolveFanFrame(stand, ex, time, phase, rate, h) {
  const T = CROWD_TUNING;
  const t = Math.floor((time + phase) * T.fps) / T.fps;
  if (stand >= T.standOn) {
    if (ex > T.bigEx && h < T.bigShare) return fract(t * T.bigHz * rate) < 0.5 ? 8 : 9;
    if (h > 1 - T.pointShare) return 5;
    return fract(t * T.clapHz * rate) < 0.5 ? 6 : 7;
  }
  if (stand > T.riseOn) return 4;
  if (ex > T.sitClapEx && h < ex) return fract(t * T.sitClapHz * rate) < 0.5 ? 2 : 3;
  // calm: a posture shift between the fan's two rest poses every 6–16 s (half cycle 3–8 s)
  const pair = REST_PAIRS[Math.min(REST_PAIRS.length - 1, Math.floor(fract(h * T.restMul) * REST_PAIRS.length))];
  return fract(t / (T.idleBase + T.idleSpan * h)) < 0.5 ? pair[0] : pair[1];
}

const f1 = (x) => (Number.isInteger(x) ? x.toFixed(1) : String(x));
export const HH_FAN_FRAME_GLSL = (() => {
  const T = CROWD_TUNING;
  return /* glsl */`
float hhFanFrame( float stand, float ex, float time, float phase, float rate, float h ) {
  float t = floor( ( time + phase ) * ${f1(T.fps)} ) / ${f1(T.fps)};
  if ( stand >= ${f1(T.standOn)} ) {
    if ( ex > ${f1(T.bigEx)} && h < ${f1(T.bigShare)} ) return fract( t * ${f1(T.bigHz)} * rate ) < 0.5 ? 8.0 : 9.0;
    if ( h > ${f1(1 - T.pointShare)} ) return 5.0;
    return fract( t * ${f1(T.clapHz)} * rate ) < 0.5 ? 6.0 : 7.0;
  }
  if ( stand > ${f1(T.riseOn)} ) return 4.0;
  if ( ex > ${f1(T.sitClapEx)} && h < ex ) return fract( t * ${f1(T.sitClapHz)} * rate ) < 0.5 ? 2.0 : 3.0;
  float rp = floor( fract( h * ${f1(T.restMul)} ) * ${f1(REST_PAIRS.length)} );
  float firstHalf = fract( t / ( ${f1(T.idleBase)} + ${f1(T.idleSpan)} * h ) ) < 0.5 ? 1.0 : 0.0;
${REST_PAIRS.slice(0, -1).map((p, i) => `  if ( rp < ${f1(i + 0.5)} ) return firstHalf > 0.5 ? ${f1(p[0])} : ${f1(p[1])};`).join('\n')}
  return firstHalf > 0.5 ? ${f1(REST_PAIRS[REST_PAIRS.length - 1][0])} : ${f1(REST_PAIRS[REST_PAIRS.length - 1][1])};
}`;
})();

// Manifest → flat cell table. Works for J's crowd_atlas.json (VIS §3.6.1) and for the runtime bake
// (which builds a manifest of the same shape). cells[(idOffset + frame * views + view)] = [col, row].
// Returns { cols, cell, size, metres, pivot, fanIds, crewIds, idBase, idViews, frameMap, cellXY }.
export function buildCellTable(man, size) {
  const frames = man.frames || [];
  const F = frames.length;
  const ids = man.ids || [];
  const idBase = [], idViews = [], idScale = [], idCrew = [], fanIds = [], crewIds = [];
  let off = 0;
  ids.forEach((d, i) => {
    const v = Math.max(1, d.views | 0 || (man.views ? man.views.length : 1));
    idBase.push(off); idViews.push(v);
    idScale.push(Number.isFinite(+d.scale) && +d.scale > 0 ? +d.scale : 1);
    idCrew.push(d.crew || null);
    (d.crew ? crewIds : fanIds).push(i);
    off += F * v;
  });
  const cols = man.cols | 0 || 1;
  const cellXY = new Float32Array(off * 2);
  for (let k = 0; k < off; k++) {
    const c = man.cells && man.cells[k];
    cellXY[k * 2] = c ? c[0] : k % cols;
    cellXY[k * 2 + 1] = c ? c[1] : Math.floor(k / cols);
  }
  const index = (name) => {
    let n = name, guard = 0;
    while (n && guard++ < 8) { const i = frames.indexOf(n); if (i >= 0) return i; n = FRAME_FALLBACK[n]; }
    return 0;
  };
  const frameMap = FAN_FRAMES.map(index);
  return {
    cols, cell: man.cell || [96, 192], size: size || [cols * (man.cell ? man.cell[0] : 96), 0],
    metres: man.metres || [1, 2], pivot: man.pivot || [0.5, 0.06], views: man.views || [0, 35, 70],
    fanIds, crewIds, idBase, idViews, idScale, idCrew, frameMap, cellXY, cells: off,
  };
}

// Cell size in image pixels for a loaded page. The lo page is a downsample of the hi grid; the cell
// scales with the image against the manifest's own page size. (cols × cell = 42 × 96 = 4032 is
// narrower than the 4096 page, so dividing by that drifts every cell, ~62 px by column 41.)
export function atlasCell(man, res, size) {
  if (res === 'lo' && man.lo && Array.isArray(man.lo.cell)) return man.lo.cell.slice(0, 2);
  const ref = Array.isArray(man.size) && man.size[0] > 0 ? man.size[0] : (man.cols | 0) * man.cell[0];
  const k = size && size[0] > 0 && ref > 0 ? size[0] / ref : 1;
  return [man.cell[0] * k, man.cell[1] * k];
}

// J's near page (crowd_atlas.json "near", VIS §3.6.1): a higher-resolution subset of the main atlas
// (selected ids × frames × 2 views) for the courtside tier. Returns a manifest in the main shape
// (frame names and id records resolved through the main manifest) or null when absent/inconsistent.
export function nearManifest(man) {
  const n = man && man.near;
  if (!n || !Array.isArray(n.ids) || !Array.isArray(n.frames) || !Array.isArray(n.cells) || !Array.isArray(man.frames) || !Array.isArray(man.ids)) return null;
  const views = Array.isArray(n.views) && n.views.length ? n.views : [0];
  const frames = n.frames.map((i) => man.frames[i]);
  const ids = n.ids.map((i) => man.ids[i]);
  if (frames.some((f) => typeof f !== 'string') || ids.some((d) => !d)) return null;
  if (n.cells.length < ids.length * frames.length * views.length) return null;
  return {
    version: man.version, cols: n.cols | 0 || 1, cell: n.cell || [160, 320], size: n.size || null,
    metres: man.metres, pivot: man.pivot, views, frames,
    ids: ids.map((d) => ({ ...d, views: views.length })), cells: n.cells,
  };
}

// Runtime bake poses for the v2 seated fan meshes (vertex deformation in model space).
const BAKE_FRAMES = [
  { name: 'sit_idle_a', sway: 1, stand: 0, hop: 0 },
  { name: 'sit_idle_b', sway: -1, stand: 0, hop: 0 },
  { name: 'rise', sway: 0, stand: 0.45, hop: 0 },
  { name: 'stand_idle', sway: 0, stand: 1, hop: 0 },
  { name: 'stand_jump', sway: 0.6, stand: 1, hop: 1 },
];
const BAKE = { cell: [96, 192], metres: [1.2, 2.4], bottom: -0.6, views: [0, 35, 70], pitchDeg: 10 };

function bakeMaterial(role) {
  return new THREE.ShaderMaterial({
    uniforms: { uSway: { value: 0 }, uStand: { value: 0 }, uHop: { value: 0 } },
    vertexShader: /* glsl */`
uniform float uSway;
uniform float uStand;
uniform float uHop;
varying vec3 vN;
void main() {
  vec3 p = position;
  float upper = smoothstep( -0.15, 0.35, p.y );
  float h = max( p.y + 0.1, 0.0 );
  p.x += uSway * 0.03 * h * ( 1.0 - uStand * 0.5 );
  p.y += ( uStand * 0.36 + uHop * 0.11 ) * upper;
  vN = normalize( normal );
  gl_Position = projectionMatrix * modelViewMatrix * vec4( p, 1.0 );
}`,
    fragmentShader: /* glsl */`
varying vec3 vN;
void main() {
  vec3 L = normalize( vec3( 0.25, 1.0, 0.55 ) );
  float shade = 0.32 + 0.68 * max( dot( normalize( vN ), L ), 0.0 );
  gl_FragColor = vec4( sqrt( 0.6 * shade ), ${role === 'Shirt' ? '1.0' : '0.0'}, ${role === 'Skin' ? '1.0' : '0.0'}, 1.0 );
}`,
    side: THREE.DoubleSide,
  });
}

// Renders every (variant, frame, view) into one RGBA8 target. Returns { texture, manifest, dispose }.
function bakeAtlas(renderer, variants) {
  const V = BAKE.views.length, F = BAKE_FRAMES.length;
  const cols = F * V, rows = variants.length;
  const [cw, ch] = BAKE.cell;
  const rt = new THREE.WebGLRenderTarget(cols * cw, rows * ch, {
    samples: 4, depthBuffer: true, generateMipmaps: true,
    minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter, type: THREE.UnsignedByteType,
  });
  rt.texture.name = 'CrowdAtlasBaked';
  const scene = new THREE.Scene();
  const mats = { Shirt: bakeMaterial('Shirt'), Skin: bakeMaterial('Skin'), Other: bakeMaterial('Other') };
  const groups = variants.map((v) => {
    const g = new THREE.Group();
    for (const part of v.parts) {
      const role = part.mat && (part.mat.name === 'Shirt' || part.mat.name === 'Skin') ? part.mat.name : 'Other';
      g.add(new THREE.Mesh(part.geo, mats[role]));
    }
    g.visible = false;
    scene.add(g);
    return g;
  });
  const [W, H] = BAKE.metres;
  const cam = new THREE.OrthographicCamera(-W / 2, W / 2, H / 2, -H / 2, 0.1, 20);
  const target = new THREE.Vector3(0, BAKE.bottom + H / 2, 0);
  const pitch = THREE.MathUtils.degToRad(BAKE.pitchDeg);

  const prev = { rt: renderer.getRenderTarget(), auto: renderer.autoClear, color: new THREE.Color(), alpha: renderer.getClearAlpha() };
  renderer.getClearColor(prev.color);
  renderer.autoClear = false;
  renderer.setClearColor(0x000000, 0);
  rt.scissorTest = false;
  rt.viewport.set(0, 0, rt.width, rt.height);
  renderer.setRenderTarget(rt);
  renderer.clear(true, true, true);
  const cells = [];
  variants.forEach((v, vi) => {
    groups.forEach((g, gi) => { g.visible = gi === vi; });
    BAKE_FRAMES.forEach((fr, fi) => {
      for (const m of Object.values(mats)) { m.uniforms.uSway.value = fr.sway; m.uniforms.uStand.value = fr.stand; m.uniforms.uHop.value = fr.hop; }
      BAKE.views.forEach((deg, wi) => {
        const col = fi * V + wi, row = vi;
        const a = THREE.MathUtils.degToRad(deg);
        cam.position.set(Math.sin(a) * Math.cos(pitch), Math.sin(pitch), Math.cos(a) * Math.cos(pitch)).multiplyScalar(8).add(target);
        cam.lookAt(target);
        cam.updateMatrixWorld();
        rt.viewport.set(col * cw, row * ch, cw, ch);
        rt.scissor.set(col * cw, row * ch, cw, ch);
        rt.scissorTest = true;
        renderer.setRenderTarget(rt);
        renderer.render(scene, cam);
        cells.push([col, row]);
      });
    });
  });
  rt.scissorTest = false;
  rt.viewport.set(0, 0, rt.width, rt.height);
  renderer.setRenderTarget(prev.rt);
  renderer.autoClear = prev.auto;
  renderer.setClearColor(prev.color, prev.alpha);
  for (const m of Object.values(mats)) m.dispose();
  const manifest = {
    version: 3, cols, cell: BAKE.cell, metres: BAKE.metres, pivot: [0.5, -BAKE.bottom / H], views: BAKE.views,
    pitchDeg: BAKE.pitchDeg, frames: BAKE_FRAMES.map((f) => f.name),
    ids: variants.map((v) => ({ key: `fan_${v.i}`, crew: null, views: V, scale: 1 })), cells,
  };
  return { texture: rt.texture, manifest, size: [rt.width, rt.height], flipY: false, dispose: () => rt.dispose() };
}

const IMP_VERT = /* glsl */`
attribute vec4 aSeat;    // x, y, z, yaw
attribute vec4 aSeed;    // phase (s), rate, stand threshold, allegiance
attribute vec4 aKind;    // cell base, views, scale, hash
attribute vec3 aShirt;
attribute vec3 aSkin;
attribute vec3 aOther;
uniform float uTime;
uniform vec3 uExcite;
uniform vec4 uCull;
uniform vec4 uSight;
uniform sampler2D uCells;
uniform vec4 uAtlasInfo;   // cell w / atlas w, cell h / atlas h, flipY (1 = row 0 at the top), inset (cell uv)
uniform vec4 uQuad;        // width m, height m, pivot x, pivot y (fractions)
uniform float uMotion;     // idle body motion amount (1 = courtside detail, tier A)
uniform float uFwd;        // quad offset toward the fan's front (m): knees and shins clear the chair box
uniform float uFrameMap[ ${FAN_FRAMES.length} ];
varying vec2 vUv;
varying vec3 vSeat;
varying vec3 vWorld;
varying vec3 vShirt;
varying vec3 vSkin;
varying vec3 vOther;
varying float vDim;
${HH_FAN_FRAME_GLSL}
void main() {
  vec3 seat = aSeat.xyz;
  vSeat = seat;
  float ex = aSeed.w < 0.5 ? uExcite.x : ( aSeed.w < 1.5 ? uExcite.y : uExcite.z );
  float stand = smoothstep( aSeed.z, aSeed.z + ${f1(CROWD_TUNING.standBand)}, ex );
  float lf = hhFanFrame( stand, ex, uTime, aSeed.x, aSeed.y, aKind.w );
  float frame = 0.0;
  for ( int i = 0; i < ${FAN_FRAMES.length}; i++ ) if ( float( i ) == lf ) frame = uFrameMap[ i ];

  // view from the camera direction in the fan's frame (forward = local +Z rotated by yaw)
  vec2 d = cameraPosition.xz - seat.xz;
  float cy = cos( aSeat.w ), sy = sin( aSeat.w );
  vec2 l = vec2( d.x * cy - d.y * sy, d.x * sy + d.y * cy );
  float rel = atan( l.x, l.y );
  float ar = abs( rel );
  float view = ar < 0.3054 ? 0.0 : ( ar < 0.9163 ? 1.0 : 2.0 );
  view = min( view, aKind.y - 1.0 );
  float mirror = rel < 0.0 ? 1.0 : 0.0;
  vDim = ar > 1.9199 ? 0.7 : 1.0;

  vec4 cell = texelFetch( uCells, ivec2( int( aKind.x + frame * aKind.y + view + 0.5 ), 0 ), 0 );
  float u = mirror > 0.5 ? 1.0 - uv.x : uv.x;
  u = mix( uAtlasInfo.w, 1.0 - uAtlasInfo.w, u );
  float v = mix( uAtlasInfo.w, 1.0 - uAtlasInfo.w, uv.y );
  vUv = vec2( ( cell.x + u ) * uAtlasInfo.x, uAtlasInfo.z > 0.5 ? ( cell.y + 1.0 - v ) * uAtlasInfo.y : ( cell.y + v ) * uAtlasInfo.y );

  // cylindrical billboard about Y
  vec2 toCam = length( d ) > 1e-4 ? normalize( d ) : vec2( 0.0, 1.0 );
  vec3 right = vec3( toCam.y, 0.0, -toCam.x );
  float s = aKind.z;
  vec3 base = seat + vec3( sy, 0.0, cy ) * uFwd;
  vec3 w = base + right * ( uv.x - uQuad.z ) * uQuad.x * s + vec3( 0.0, ( uv.y - uQuad.w ) * uQuad.y * s, 0.0 );
  // Idle body motion: the seat stays planted while the upper body drifts a few centimetres (slow
  // weight shift) and breathes; it fades out as the fan stands (the pose frames take over).
  float upM = max( uv.y - uQuad.w, 0.0 ) * uQuad.y * s;            // metres above the seat
  float k = clamp( upM / 0.85, 0.0, 1.4 );
  float calm = ( 1.0 - stand ) * uMotion;
  float drift = sin( uTime * ( 0.37 + 0.29 * aKind.w ) * aSeed.y + aSeed.x * 6.2832 )
              + 0.45 * sin( uTime * ( 0.91 + 0.4 * aKind.w ) + aSeed.x * 23.0 );
  w += right * drift * 0.022 * k * k * calm;
  w.y += sin( uTime * ( 1.3 + 0.5 * aKind.w ) + aSeed.x * 41.0 ) * 0.006 * k * calm;
  vWorld = w;
  vShirt = aShirt; vSkin = aSkin; vOther = aOther;
  gl_Position = projectionMatrix * viewMatrix * vec4( w, 1.0 );

  // Sightline Clear (R13): main view only (uSight.w = 1); the mirror and replays keep everyone.
  if ( uSight.w > 0.5 ) {
    bool cut = uCull.w > 0.5 && dot( seat.xz, uCull.xy ) > uCull.z;
    vec3 head = seat + vec3( 0.0, 1.25 + 0.36 * stand, 0.0 );
    float clear = 1.0;
    if ( head.y < uSight.y ) {
      vec3 hit = uSight.xyz + ( head - uSight.xyz ) * ( uSight.y / ( uSight.y - head.y ) );
      float m = max( abs( hit.x ) - 16.0, abs( hit.z ) - 9.5 );
      clear = smoothstep( 0.0, 1.5, m );
    }
    clear *= smoothstep( 3.0, 5.0, distance( uSight.xz, head.xz ) );
    if ( cut || clear < 0.02 ) gl_Position = vec4( 2.0, 2.0, 2.0, 1.0 );
  }
}`;

const IMP_FRAG = /* glsl */`
uniform sampler2D uAtlas;
uniform float uMask;
uniform float uCrowdRing;
uniform float uImpGain;
uniform float uKnee;
uniform float uCrowdRingFar;   // ring share past the courtside rows (the bowl tier's value)
varying vec2 vUv;
varying vec3 vSeat;
varying vec3 vWorld;
varying vec3 vShirt;
varying vec3 vSkin;
varying vec3 vOther;
varying float vDim;
${HH_BOWL_GLSL}
void main() {
  vec4 a = texture2D( uAtlas, vUv );
  if ( a.a < 0.5 ) discard;
  if ( uMask > 0.5 ) { gl_FragColor = vec4( ${PROBE_CAT.crowd.toFixed(1)}, vWorld ); return; }
  vec3 g = clamp( a.rgb / a.a, 0.0, 1.0 );
  float L = g.r * g.r;
  float ws = g.g, wk = g.b;
  vec3 alb = ws * vShirt + wk * vSkin + max( 0.0, 1.0 - ws - wk ) * vOther;
  float hhTrim = hhCrowdTrim( vSeat );
  // the courtside share applies to the ring rows only (first lower-bowl rows of the tier stay dark)
  float dRing = length( max( abs( vSeat.xz ) - vec2( ${COURT_HALF[0].toFixed(1)}, ${COURT_HALF[1].toFixed(1)} ), 0.0 ) );
  float ring = mix( uCrowdRing, uCrowdRingFar, smoothstep( 2.5, 4.0, dRing ) );
  vec3 c = hhFanGrade( vSeat, alb * ( L * uImpGain + hhFill( vSeat, ring ) ) * hhBowl( vSeat ) * hhTrim * vDim );
  // soft shoulder: lit faces and white shirts on the courtside rows roll off instead of clipping flat
  float mx = max( max( c.r, c.g ), c.b );
  c *= 1.0 / ( 1.0 + uKnee * max( 0.0, mx - 0.3 ) );
  gl_FragColor = vec4( min( c, vec3( 0.95 ) ), 1.0 );
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

function quadGeometry() {
  const g = new THREE.InstancedBufferGeometry();
  // The corner lives in uv only: position stays zero so passes that swap in an override material
  // (GTAO normal/depth, shadow, mirror) see zero-area triangles instead of a 1 m quad at the origin.
  g.setAttribute('position', new THREE.Float32BufferAttribute(new Array(12).fill(0), 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute([0, 0, 1, 0, 1, 1, 0, 1], 2));
  g.setIndex([0, 1, 2, 0, 2, 3]);
  return g;
}

// Per-spot traits shared by the 3D fans and the impostors (so switching tiers never re-rolls a fan).
function fanTraits(si) {
  const h2 = hash01(si * 17 + 11);
  return {
    phase: hash01(si * 31 + 5),                       // 0..1
    alleg: h2 < 0.62 ? 0 : h2 < 0.80 ? 1 : 2,       // home / away / neutral (62/18/20)
    thr: 0.12 + hash01(si * 5 + 23) * 0.75,         // stand threshold
    tempo: hash01(si * 3 + 7),
    variant: hash01(si * 13 + 1),
    scale: 0.93 + hash01(si * 19 + 2) * 0.14,
    pick: hash01(si * 41 + 9),
    bright: 0.85 + hash01(si * 3) * 0.25,
    h: hash01(si * 53 + 29),
  };
}

export class Crowd {
  // new Crowd(gfx, assets) (v3) or new Crowd(scene, gltf, spots) (v2 call shape, still used by main.js).
  constructor(a, b, c) {
    let scene, gltf, spots;
    if (a && a.isScene) { scene = a; gltf = b; spots = c; this.gfx = scene.userData.hhGfx || null; }
    else { this.gfx = a; scene = a.scene; gltf = b && b.crowd; spots = b && b.spots; }
    this.scene = scene;
    this.meshes = [];          // 3D fans (tier A on medium/high, every spot when impostors are unavailable)
    this.imp = null;           // { meshA, meshB, listA, listB, source, ... }
    this.excite = new THREE.Vector3(0.05, 0.05, 0.05); // home, away, neutral allegiance
    this.burst = [0, 0, 0];
    this.uniforms = {
      uTime: { value: 0 }, uExcite: { value: this.excite },
      uCull: { value: new THREE.Vector4(0, 0, 0, 0) }, // xy = floor normal, z = offset, w = 1 when on: seats with dot(seat.xz, n) > d are hidden
      uMask: { value: 0 },
      uCrowdRing: { value: 0.05 },  // share of the courtside ring fill the impostor fans get (ESTIMATED; B1 courtside ring 0.3–0.8 EV)
      uCrowdRingA: { value: 0.45 }, // the same for the courtside tier (its own material: near page on high)
      uImpGain: { value: 1.35 },    // impostor key light vs the baked 0.6 albedo (ESTIMATED; B1 lower 1.5–2.8 EV, upper ≤ 4.5 EV)
    };
    this.fraction = 1;
    this.teams = [0, 1];
    this.pulseState = pulseInit();
    this.pending = [];
    this.cullZ = null;
    this.cull = null;
    this.count = 0;
    this.near3D = false;       // 3D fan models for tier A: only without impostors (no renderer / bake failed)
    this.atlasWant = null;
    this.nearWant = false;     // the preset asks for the near page on the courtside tier (high)
    this.atlasCache = new Map();
    if (this.gfx && this.gfx.visuals) this.gfx.visuals.crowd = this;
    if (!gltf || !spots || !spots.length) {
      if (!gltf) warnOnce('crowd:none', 'crowd.glb missing — no crowd');
      else warnOnce('crowd:spots', 'crowd_spots.json missing/empty — no crowd');
      return;
    }
    const variants = [];
    for (let i = 0; i < 3; i++) {
      const obj = gltf.scene.getObjectByName(`Fan_${i}`);
      if (!obj) { warnOnce('crowd:fan' + i, `crowd.glb: Fan_${i} not found`); continue; }
      const parts = [];
      obj.updateMatrixWorld(true);
      const inv = new THREE.Matrix4().copy(obj.matrixWorld).invert();
      const keepScale = new THREE.Matrix4().makeScale(obj.scale.x, obj.scale.y, obj.scale.z);
      obj.traverse((o) => {
        if (!o.isMesh) return;
        const geo = o.geometry.clone();
        if (o !== obj) geo.applyMatrix4(new THREE.Matrix4().multiplyMatrices(inv, o.matrixWorld));
        geo.applyMatrix4(keepScale);
        const mats = Array.isArray(o.material) ? o.material : [o.material];
        if (mats.length > 1 && geo.groups.length) {
          // split multi-material geometry by group so each part gets its own instanced colour
          for (const gr of geo.groups) {
            const part = geo.clone();
            const idx = part.index ? part.index.array.slice(gr.start, gr.start + gr.count) : null;
            if (idx) part.setIndex(Array.from(idx)); else part.setDrawRange(gr.start, gr.count);
            part.clearGroups();
            parts.push({ geo: part, mat: mats[gr.materialIndex] });
          }
        } else parts.push({ geo, mat: mats[0] });
      });
      variants.push({ i, parts });
    }
    if (!variants.length) return;
    this.variants = variants;
    // The seated fan models and the baked atlas have no standing/kneeling crew poses: coaches and
    // photographers need J's atlas (crew ids), so they are only placed when it is loaded.
    this.allSpots = spots;
    spots = spots.filter((s) => s && s.sec !== 'coach' && s.sec !== 'photo');

    // Priority order: lower fill thins from the back of the list. Courtside and the first rows are
    // kept longest; the upper bowl empties first (VIS §3.6.2 priority thinning), with a hash
    // tie-break so the thinning is spread out within a band.
    const pri = (s) => {
      if (Number.isFinite(+s.pri)) return +s.pri;
      const r = Math.hypot(Math.max(Math.abs(+s.x || 0) - 14, 0), Math.max(Math.abs(+s.z || 0) - 7.5, 0));
      if (s.sec === 'court' || r < 3) return 1.0;
      if (s.sec === 'upper' || (+s.y || 0) > 10) return 0.5 - Math.min(0.4, ((+s.y || 0) - 10) / 40);
      return 0.95 - Math.min(0.35, r / 40);
    };
    const tierA = (s) => (s.tier ? s.tier === 'A' : pri(s) >= 0.9);
    const order = spots.map((s, i) => [i, pri(s) + hash01(i * 7 + 3) * 0.08]);
    order.sort((x, y) => y[1] - x[1]);
    this.spots = spots;
    this.listA = order.filter(([si]) => tierA(spots[si])).map(([si]) => si);
    this.listB = order.filter(([si]) => !tierA(spots[si])).map(([si]) => si);
    this.forward = this.detectForward(spots);

    // Impostors need the renderer (bake) — without it every spot gets a 3D fan.
    const renderer = this.gfx && this.gfx.renderer;
    let baked = null;
    if (renderer) {
      try { baked = bakeAtlas(renderer, variants); }
      catch (err) { warnOnce('crowd:bake', 'crowd impostor bake failed — 3D fans only', err?.message || err); }
    }
    // Every fan is an impostor when the renderer can bake; the courtside tier gets its own instance
    // set (and the near page on high). The faceless 3D fan models remain only as the no-renderer path.
    if (baked) {
      this.buildImpostors();
      this.setAtlas({ ...baked, source: 'baked', table: buildCellTable(baked.manifest, baked.size) });
      this.bakedAtlas = this.imp.atlas;
    } else this.build3D([...this.listA, ...this.listB]);
    this.recolor();
    this.onPreset(this.gfx && this.gfx.cfg);
  }

  // Local forward axis of the fan models: +Z (glTF) when spot.ry turns fans toward the court.
  detectForward(spots) {
    let dot = 0;
    for (let i = 0; i < spots.length; i += 37) {
      const s = spots[i], ry = +s.ry || 0;
      dot += Math.sin(ry) * -(+s.x || 0) + Math.cos(ry) * -(+s.z || 0);
    }
    return dot >= 0 ? 1 : -1;
  }

  build3D(list) {
    const variants = this.variants, spots = this.spots;
    const byVariant = variants.map(() => []);
    for (const si of list) byVariant[Math.floor(fanTraits(si).variant * variants.length)].push(si);
    const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), p = new THREE.Vector3(), sc = new THREE.Vector3(), up = new THREE.Vector3(0, 1, 0);
    variants.forEach((v, vi) => {
      const sub = byVariant[vi];
      if (!sub.length) return;
      const fanAttr = new Float32Array(sub.length * 4);
      sub.forEach((si, k) => {
        const t = fanTraits(si);
        fanAttr[k * 4] = t.phase * Math.PI * 2;
        fanAttr[k * 4 + 1] = t.alleg;
        fanAttr[k * 4 + 2] = t.thr;
        fanAttr[k * 4 + 3] = t.tempo;
      });
      for (const part of v.parts) {
        const mat = (part.mat ? part.mat.clone() : new THREE.MeshStandardMaterial());
        const role = mat.name === 'Shirt' || mat.name === 'Skin' || mat.name === 'Pants' ? mat.name : 'vc';
        if (role !== 'vc') mat.color.set(0xffffff);
        mat.roughness = Math.max(mat.roughness ?? 0.8, 0.75);
        mat.metalness = 0;
        mat.envMapIntensity = 0.12;
        this.patch(mat);
        const geo = part.geo.clone();
        geo.setAttribute('aFan', new THREE.InstancedBufferAttribute(fanAttr, 4));
        const im = new THREE.InstancedMesh(geo, mat, sub.length);
        im.castShadow = false; im.receiveShadow = false;
        im.frustumCulled = false;
        sub.forEach((si, k) => {
          const s = spots[si];
          p.set(+s.x || 0, +s.y || 0, +s.z || 0);
          q.setFromAxisAngle(up, +s.ry || 0);
          const scl = fanTraits(si).scale;
          sc.set(scl, scl * (0.96 + hash01(si * 23) * 0.08), scl);
          im.setMatrixAt(k, m4.compose(p, q, sc));
        });
        im.instanceMatrix.needsUpdate = true;
        im.userData = { role, list: sub, fanAttr, noAO: true, probeCat: PROBE_CAT.crowd, probeMaskSelf: (on) => { this.uniforms.uMask.value = on ? 1 : 0; } };
        im.name = 'CrowdFans';
        this.scene.add(im);
        this.meshes.push(im);
      }
    });
  }

  buildImpostors() {
    const U = this.uniforms;
    const mkMat = (name, ring, motion, fwd, knee) => {
      const uniforms = {
        uTime: U.uTime, uExcite: U.uExcite, uCull: U.uCull, uMask: U.uMask, uCrowdRing: ring, uCrowdRingFar: U.uCrowdRing, uImpGain: U.uImpGain,
        uAtlas: { value: null }, uCells: { value: null },
        uAtlasInfo: { value: new THREE.Vector4(1, 1, 0, 0) }, uQuad: { value: new THREE.Vector4(1, 2, 0.5, 0.06) },
        uFrameMap: { value: new Array(FAN_FRAMES.length).fill(0) }, uMotion: { value: motion },
        uFwd: { value: fwd }, uKnee: { value: knee },
      };
      for (const k of ['uSight', 'uBowlLow', 'uBowlUp', 'uHouse', 'uBowlFill', 'uCrowdTrim', 'uCrowdUpTrim', 'uRingFill', 'uGeoGain', 'uGeoUpLift', 'uFanDim', 'uFanSat']) uniforms[k] = SHARED[k];
      const mat = new THREE.ShaderMaterial({ uniforms, vertexShader: IMP_VERT, fragmentShader: IMP_FRAG, side: THREE.DoubleSide });
      mat.name = name;
      return mat;
    };
    const mk = (list, name, mat) => {
      const g = quadGeometry();
      const n = list.length;
      const seat = new Float32Array(n * 4), seed = new Float32Array(n * 4), kind = new Float32Array(n * 4);
      const zero3 = () => new THREE.InstancedBufferAttribute(new Float32Array(n * 3), 3);
      list.forEach((si, k) => {
        const s = this.spots[si], t = fanTraits(si);
        // yaw such that local +Z (the impostor's forward) faces where the model faces
        seat.set([+s.x || 0, +s.y || 0, +s.z || 0, (+s.ry || 0) + (this.forward > 0 ? 0 : Math.PI)], k * 4);
        seed.set([t.phase, 0.9 + t.tempo * 0.2, t.thr, t.alleg], k * 4);
        kind.set([0, 1, t.scale, t.h], k * 4);
      });
      g.setAttribute('aSeat', new THREE.InstancedBufferAttribute(seat, 4));
      g.setAttribute('aSeed', new THREE.InstancedBufferAttribute(seed, 4));
      g.setAttribute('aKind', new THREE.InstancedBufferAttribute(kind, 4));
      g.setAttribute('aShirt', zero3()); g.setAttribute('aSkin', zero3()); g.setAttribute('aOther', zero3());
      g.instanceCount = n;
      const mesh = new THREE.Mesh(g, mat);
      mesh.frustumCulled = false;
      mesh.castShadow = false; mesh.receiveShadow = false;
      mesh.name = name;
      mesh.userData = { list, impostor: true, noAO: true, probeCat: PROBE_CAT.crowd, probeMaskSelf: (on) => { this.uniforms.uMask.value = on ? 1 : 0; } };
      this.scene.add(mesh);
      return mesh;
    };
    // courtside tier: quads 0.28 m forward of the seat point (the courtside chairs are solid boxes:
    // centred on the seat, the knees and shins disappeared into them) and a stronger highlight knee
    const matA = mkMat('CrowdImpostorNear', U.uCrowdRingA, 1.0, 0.28, 0.9);
    const matB = mkMat('CrowdImpostor', U.uCrowdRing, 0.7, 0.0, 0.5);
    this.imp = { mat: matB, matA, matB, meshA: mk(this.listA, 'CrowdImpostorsA', matA), meshB: mk(this.listB, 'CrowdImpostorsB', matB), atlas: null, atlasA: null };
    // the courtside tier shows in the floor mirror (VIS §3.4 layer 2: tier-A crowd)
    this.imp.meshA.layers.enable(LAYER_REFLECT);
  }

  // Bind an atlas { texture, table, size, flipY, source } to one impostor tier ('A' courtside, 'B' bowl).
  applyAtlas(tier, atlas) {
    const mesh = tier === 'A' ? this.imp.meshA : this.imp.meshB;
    const mat = mesh.material;
    const { table } = atlas;
    const u = mat.uniforms;
    const W = atlas.size[0], H = atlas.size[1];
    u.uAtlas.value = atlas.texture;
    if (!atlas.cellTex) {
      const n = table.cells;
      const data = new Float32Array(n * 4);
      for (let k = 0; k < n; k++) { data[k * 4] = table.cellXY[k * 2]; data[k * 4 + 1] = table.cellXY[k * 2 + 1]; }
      atlas.cellTex = new THREE.DataTexture(data, n, 1, THREE.RGBAFormat, THREE.FloatType);
      atlas.cellTex.minFilter = atlas.cellTex.magFilter = THREE.NearestFilter;
      atlas.cellTex.needsUpdate = true;
    }
    u.uCells.value = atlas.cellTex;
    u.uAtlasInfo.value.set(table.cell[0] / W, table.cell[1] / H, atlas.flipY ? 1 : 0, 0.75 / table.cell[0]);
    u.uQuad.value.set(table.metres[0], table.metres[1], table.pivot[0], table.pivot[1]);
    u.uFrameMap.value = table.frameMap.slice();
    // id slot per fan: baked atlas = the same variant as the 3D fan; J's atlas = one of its fan ids,
    // with the id's body scale (children, tall fans); bench/table spots take the matching crew id
    const ids = table.fanIds.length ? table.fanIds : [0];
    const kind = mesh.geometry.getAttribute('aKind');
    mesh.userData.list.forEach((si, k) => {
      const t = fanTraits(si);
      const s = this.spots[si];
      let id = ids[Math.floor(t.variant * ids.length)];
      if (atlas.source !== 'baked' && (s.sec === 'bench' || s.sec === 'table')) {
        const match = table.crewIds.find((c) => table.idCrew[c] === s.sec);
        if (match !== undefined) id = match;
      }
      kind.array[k * 4] = table.idBase[id];
      kind.array[k * 4 + 1] = table.idViews[id];
      kind.array[k * 4 + 2] = t.scale * (table.idScale ? table.idScale[id] : 1);
    });
    kind.needsUpdate = true;
    if (tier === 'A') this.imp.atlasA = atlas; else this.imp.atlas = atlas;
  }

  // Main atlas → the bowl tier, and the courtside tier too unless the near page is bound there.
  setAtlas(atlas) {
    if (!this.imp) return;
    this.applyAtlas('B', atlas);
    const near = this.atlasCache.get('near');
    if (this.nearWant && near && near.texture) this.applyAtlas('A', near);
    else this.applyAtlas('A', atlas);
  }

  manifest() {
    if (!this.manifestP) this.manifestP = fetch('/models/crowd_atlas.json').then((r) => (r.ok ? r.json() : null)).catch(() => null);
    return this.manifestP;
  }

  async loadTexture(file) {
    const tex = await new THREE.TextureLoader().loadAsync(`/models/${file}`);
    tex.flipY = false;
    tex.colorSpace = THREE.NoColorSpace;
    tex.generateMipmaps = true;
    tex.minFilter = THREE.LinearMipmapLinearFilter;
    tex.anisotropy = 4;
    tex.userData.w = tex.image.width; tex.userData.h = tex.image.height;
    tex.needsUpdate = true;
    return tex;
  }

  // J's atlas (VIS §3.6.1): crowd_atlas.json + crowd_atlas_{lo,hi}.webp. Missing → keep the bake.
  async loadAtlas(res) {
    if (!this.imp || this.atlasCache.has(res)) {
      const hit = this.atlasCache.get(res);
      if (hit && hit !== 'missing' && hit !== 'pending' && hit.texture && this.atlasWant === res) this.setAtlas(hit);
      return;
    }
    this.atlasCache.set(res, 'pending');
    try {
      const man = await this.manifest();
      if (!man || !Array.isArray(man.frames) || !Array.isArray(man.ids)) { this.atlasCache.set(res, 'missing'); return; }
      const tex = await this.loadTexture(`crowd_atlas_${res}.webp`);
      const size = [tex.userData.w, tex.userData.h];
      // the lo atlas is a downsample of the hi grid: the cell scales with the image against the
      // manifest's own size (cols × cell is narrower than the 4096 page, so never divide by that)
      const atlas = { texture: tex, size, flipY: true, source: res, table: buildCellTable({ ...man, cell: atlasCell(man, res, size) }, size) };
      this.atlasCache.set(res, atlas);
      if (this.atlasWant === res) this.setAtlas(atlas);
    } catch (err) {
      this.atlasCache.set(res, 'missing');
      warnOnce('crowd:atlas' + res, `crowd_atlas_${res}.webp unavailable — using the baked atlas`, err?.message || err);
    }
  }

  // Near page (high): crowd_near.webp on the courtside tier. Missing → tier A keeps the main atlas.
  async loadNear() {
    if (!this.imp) return;
    const hit = this.atlasCache.get('near');
    if (hit) { if (hit.texture && this.nearWant) this.applyAtlas('A', hit); return; }
    this.atlasCache.set('near', 'pending');
    try {
      const man = await this.manifest();
      const nm = nearManifest(man);
      if (!nm) { this.atlasCache.set('near', 'missing'); warnOnce('crowd:near', 'crowd_atlas.json has no usable near page — courtside fans use the main atlas'); return; }
      const tex = await this.loadTexture(man.near.file || 'crowd_near.webp');
      tex.anisotropy = 8;
      const size = [tex.userData.w, tex.userData.h];
      const k = nm.size && nm.size[0] > 0 ? size[0] / nm.size[0] : 1;
      const atlas = { texture: tex, size, flipY: true, source: 'near', table: buildCellTable({ ...nm, cell: [nm.cell[0] * k, nm.cell[1] * k] }, size) };
      this.atlasCache.set('near', atlas);
      if (this.nearWant) this.applyAtlas('A', atlas);
    } catch (err) {
      this.atlasCache.set('near', 'missing');
      warnOnce('crowd:nearTex', 'crowd_near.webp unavailable — courtside fans use the main atlas', err?.message || err);
    }
  }

  patch(mat) {
    const U = this.uniforms;
    mat.onBeforeCompile = (shader) => {
      Object.assign(shader.uniforms, U);
      for (const k of ['uSight', 'uBowlLow', 'uBowlUp', 'uHouse', 'uBowlFill', 'uCrowdTrim', 'uCrowdUpTrim', 'uRingFill', 'uGeoGain', 'uGeoUpLift', 'uFanDim', 'uFanSat']) shader.uniforms[k] = SHARED[k];
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', `#include <common>
attribute vec4 aFan;
uniform float uTime;
uniform vec3 uExcite;
uniform vec4 uSight;
uniform vec4 uCull;
varying vec3 vSeat;
varying vec3 vFanW;`)
        .replace('#include <begin_vertex>', `#include <begin_vertex>
float hhStand = 0.0;
{
  float ex = aFan.y < 0.5 ? uExcite.x : ( aFan.y < 1.5 ? uExcite.y : uExcite.z );
  float stand = smoothstep( aFan.z, aFan.z + 0.18, ex );
  hhStand = stand;
  float upper = smoothstep( -0.15, 0.35, transformed.y );
  float h = max( transformed.y + 0.1, 0.0 );
  float sw = sin( uTime * ( 0.8 + aFan.w * 0.6 ) + aFan.x );
  transformed.x += sw * 0.03 * h * ( 1.0 - stand * 0.5 );
  transformed.z += sin( uTime * 0.6 + aFan.x * 1.7 ) * 0.018 * h;
  float hop = abs( sin( uTime * ( 6.5 + aFan.w * 3.0 ) + aFan.x ) ) * 0.11 * stand * ex;
  transformed.y += ( stand * 0.36 + hop ) * upper;
  transformed.x += sin( uTime * ( 5.0 + aFan.w * 2.0 ) + aFan.x * 3.0 ) * 0.04 * stand * upper * h;
}`)
        .replace('#include <project_vertex>', `#include <project_vertex>
{
  vec3 seat = ( modelMatrix * vec4( instanceMatrix[3].xyz, 1.0 ) ).xyz;
  vSeat = seat;
  vFanW = ( modelMatrix * instanceMatrix * vec4( transformed, 1.0 ) ).xyz;
  // Sightline Clear (R13): main view only (uSight.w = 1); the mirror and replays keep everyone.
  if ( uSight.w > 0.5 ) {
    bool cut = uCull.w > 0.5 && dot( seat.xz, uCull.xy ) > uCull.z;
    vec3 head = seat + vec3( 0.0, 1.25 + 0.36 * hhStand, 0.0 );
    float clear = 1.0;
    if ( head.y < uSight.y ) {
      vec3 hit = uSight.xyz + ( head - uSight.xyz ) * ( uSight.y / ( uSight.y - head.y ) );
      float m = max( abs( hit.x ) - 16.0, abs( hit.z ) - 9.5 );
      clear = smoothstep( 0.0, 1.5, m );
    }
    clear *= smoothstep( 3.0, 5.0, distance( uSight.xz, head.xz ) );
    if ( cut || clear < 0.02 ) gl_Position = vec4( 2.0, 2.0, 2.0, 1.0 );
  }
}`);
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', `#include <common>
uniform float uMask;
uniform float uCrowdRing;
varying vec3 vSeat;
varying vec3 vFanW;
${HH_BOWL_GLSL}`)
        .replace('#include <opaque_fragment>', `{
  // the exposure trim lifts fans that sit in the dark bowl; courtside fans are already under the
  // court spill and would bloom if trimmed as well
  float hhTrim = hhCrowdTrim( vSeat );
  outgoingLight = min( hhFanGrade( vSeat, ( outgoingLight + diffuseColor.rgb * hhFill( vSeat, uCrowdRing ) ) * hhBowl( vSeat ) * hhTrim ), vec3( 0.95 ) );
}
#include <opaque_fragment>`)
        .replace('#include <dithering_fragment>', `#include <dithering_fragment>
if ( uMask > 0.5 ) gl_FragColor = vec4( ${PROBE_CAT.crowd.toFixed(1)}, vFanW );`);
    };
    mat.customProgramCacheKey = () => 'hh-crowd-v3-grade';
  }

  // Near-bowl plane from the camera layer (R13; null = keep the full bowl). Accepts cams.nearCull
  // ({x, z, d}: hide seats with x·sx + z·sz > d; the end view hides everything behind our near
  // baseline, rotating with a possession whip) or the legacy signed sideline plane cams.nearCullZ.
  setCull(c) {
    this.cullExplicit = true;
    this.applyCull(c);
  }
  applyCull(c) {
    const U = this.uniforms.uCull.value;
    if (Number.isFinite(c) && c !== 0) {
      this.cull = { x: 0, z: Math.sign(c), d: Math.abs(c) };
    } else if (c && typeof c === 'object' && Number.isFinite(c.x) && Number.isFinite(c.z) && Number.isFinite(c.d) && Math.hypot(c.x, c.z) > 1e-6) {
      const n = Math.hypot(c.x, c.z);
      this.cull = { x: c.x / n, z: c.z / n, d: c.d };
    } else this.cull = null;
    // legacy readout: the signed sideline plane when the plane is a pure ±z one
    this.cullZ = this.cull && Math.abs(this.cull.x) < 1e-6 ? this.cull.z * this.cull.d : null;
    if (this.cull) U.set(this.cull.x, this.cull.z, this.cull.d, 1); else U.set(0, 0, 0, 0);
  }

  setTeams(teams) {
    if (!teams || (teams[0] === this.teams[0] && teams[1] === this.teams[1])) return;
    this.teams = [teams[0], teams[1]];
    this.recolor();
  }

  // Colour of one fan part. VIS §3.6.2: home 45% primary, 20% secondary, 15% white, 10% black,
  // 10% heather; away 55/25/20; neutral palette; brightness jitter; 7 skins; 7 pants.
  palettes() {
    const home = teamOf(this.teams[0]), away = teamOf(this.teams[1]);
    return {
      home: [...Array(9).fill(home.primary), ...Array(4).fill(home.secondary), '#f5f5f4', '#f5f5f4', '#f5f5f4', '#141414', '#141414', '#9ca3af', '#9ca3af'].map((c) => colorFrom(c)),
      away: [...Array(11).fill(away.primary), ...Array(5).fill(away.secondary), '#e5e7eb', '#1f2937', '#6b7280', '#334155'].map((c) => colorFrom(c)),
      neutral: NEUTRAL_SHIRTS.map((c) => colorFrom(c)),
      skin: SKIN.map((c) => colorFrom(c)),
      pants: PANTS.map((c) => colorFrom(c)),
    };
  }

  fanColor(si, role, P, out) {
    const t = fanTraits(si);
    if (role === 'Shirt') {
      const pal = t.alleg === 0 ? P.home : t.alleg === 1 ? P.away : P.neutral;
      return out.copy(pal[Math.floor(t.pick * pal.length)]).multiplyScalar(t.bright);
    }
    if (role === 'Skin') return out.copy(P.skin[Math.floor(t.pick * P.skin.length)]);
    if (role === 'Pants') return out.copy(P.pants[Math.floor(t.pick * P.pants.length)]);
    return out.setScalar(0.78 + t.pick * 0.24);
  }

  recolor() {
    const P = this.palettes();
    const col = new THREE.Color();
    for (const im of this.meshes) {
      const { role, list } = im.userData;
      list.forEach((si, k) => im.setColorAt(k, this.fanColor(si, role, P, col)));
      if (im.instanceColor) im.instanceColor.needsUpdate = true;
    }
    if (!this.imp) return;
    for (const mesh of [this.imp.meshA, this.imp.meshB]) {
      const g = mesh.geometry;
      const sh = g.getAttribute('aShirt'), sk = g.getAttribute('aSkin'), ot = g.getAttribute('aOther');
      mesh.userData.list.forEach((si, k) => {
        this.fanColor(si, 'Shirt', P, col); sh.setXYZ(k, col.r, col.g, col.b);
        this.fanColor(si, 'Skin', P, col); sk.setXYZ(k, col.r, col.g, col.b);
        this.fanColor(si, 'Pants', P, col); ot.setXYZ(k, col.r, col.g, col.b);
      });
      sh.needsUpdate = sk.needsUpdate = ot.needsUpdate = true;
    }
  }

  // Fill fraction (priority thinning). Tier A (courtside + first rows) is never thinned.
  setFraction(f) {
    this.fraction = clamp(f, 0.1, 1);
    const nA = this.listA ? this.listA.length : 0, nB = this.listB ? this.listB.length : 0;
    const keepB = Math.max(0, Math.min(nB, Math.round((nA + nB) * this.fraction) - nA));
    if (this.imp) {
      this.imp.meshB.geometry.instanceCount = keepB;
      this.imp.meshB.visible = keepB > 0;
      this.imp.meshA.visible = true;
      this.count = nA + keepB;
      return;
    }
    // 3D fans only (no renderer / bake failed): thin each variant mesh by the same fraction
    this.count = 0;
    for (const im of this.meshes) { im.count = Math.max(1, Math.floor(im.userData.list.length * this.fraction)); }
    const seen = new Set();
    for (const im of this.meshes) if (!seen.has(im.userData.list)) { seen.add(im.userData.list); this.count += im.count; }
  }

  // Preset hook: every preset draws impostors; J's atlas is fetched at the preset's resolution
  // ('lo' / 'hi'), and 'near' binds crowd_near.webp to the courtside tier (high).
  onPreset(c) {
    if (!c) return;
    const mode = String(c.crowdAtlas || 'lo');
    this.near3D = !this.imp;
    this.nearWant = /near/.test(mode);
    // courtside fans: the 3D models (no-renderer path) take a share of the ring fill; impostors
    // carry their own baked key light and need much less (probe B1 ring 0.3–0.8 EV, ESTIMATED)
    // The courtside tier sits under the court spill: those fans read 0.3–0.8 EV under the court
    // (B1 ring, people only; measured high 0.41–0.61 / lite at 0.45)
    this.uniforms.uCrowdRing.value = this.imp ? 0.05 : 0.23;
    this.uniforms.uCrowdRingA.value = this.imp ? 0.45 : 0.23;
    if (this.imp) {
      this.atlasWant = /hi/.test(mode) ? 'hi' : 'lo';
      this.loadAtlas(this.atlasWant);
      if (this.nearWant) this.loadNear();
      else if (this.imp.atlas && this.imp.atlasA !== this.imp.atlas) this.applyAtlas('A', this.imp.atlas);
    }
    if (Number.isFinite(c.crowd)) this.setFraction(c.crowd); else this.setFraction(this.fraction);
  }

  // Big play: allegiance 0 = home fans, 1 = away fans; neutral fans react at half strength.
  cheer(side, amount = 1) {
    const s = side === 1 ? 1 : 0;
    this.burst[s] = Math.max(this.burst[s], amount);
    this.burst[1 - s] = Math.max(this.burst[1 - s], amount * 0.12);
    this.burst[2] = Math.max(this.burst[2], amount * 0.55);
  }

  // Contract v3: every delayed event goes through here (main.js keeps its cheer() calls until it
  // switches; cheer() takes the max, so calling both never double-counts).
  onEvent(e, sideOf) {
    const so = (id) => (typeof sideOf === 'function' ? sideOf(id) : null);
    let side = null, amt = 0;
    switch (e.k) {
      case 'score': side = e.team; amt = e.kind === 'dunk' || e.kind === 'alleyoop' || e.pts === 3 || e.andOne ? 1 : 0.7; break;
      case 'block': side = so(e.id); amt = 0.9; break;
      case 'steal': side = so(e.id); amt = 0.5; break;
      case 'ankle': side = so(e.by); amt = 1; break;
      case 'alleyoop': side = so(e.to); amt = 0.6; break;
      case 'final': side = e.winner ?? 0; amt = 1.2; break;
      case 'rebound': side = so(e.id); break;
      case 'foul': side = so(e.id); break;
      default: return;
    }
    if (amt > 0 && (side === 0 || side === 1)) this.cheer(side, amt);
    this.pending.push({ ...e, side });
  }

  get pulse() {
    const s = this.pulseState;
    return { level: s.level, home: s.home, away: s.away, clutch: s.clutch, run: { side: s.run.side, pts: s.run.pts } };
  }

  // update(dt, base) (v2: base excitement) or update(dt, snap, now) (v3: Arena Pulse drives it).
  update(dt, snapOrBase = 0.05, now) {
    this.uniforms.uTime.value += dt;
    // Fallback until main.js drives setCull (R13): read the camera layer's value directly.
    if (!this.cullExplicit) {
      const cams = typeof globalThis !== 'undefined' && globalThis.__hh && globalThis.__hh.cams;
      if (cams && 'nearCull' in cams) this.applyCull(cams.nearCull);
      else if (cams && 'nearCullZ' in cams) this.applyCull(cams.nearCullZ);
    }
    let base = 0.05;
    if (typeof snapOrBase === 'number') base = snapOrBase;
    const snap = typeof snapOrBase === 'object' ? snapOrBase : null;
    pulseStep(this.pulseState, dt, snap, this.pending);
    this.pending.length = 0;
    if (snap) {
      const p = this.pulseState;
      base = Math.max(snap.ph === 'pregame' ? 0.2 : 0.05, 0.05 + Math.max(0, Math.max(p.home, p.away) - PULSE.base) * 0.6);
    }
    for (let i = 0; i < 3; i++) this.burst[i] = Math.max(0, this.burst[i] - dt * 0.28);
    this.excite.set(Math.max(base, this.burst[0]), Math.max(base * 0.8, this.burst[1]), Math.max(base * 0.6, this.burst[2]));
  }

  stats() {
    let tris = 0, calls = 0, fans3D = 0, imps = 0;
    for (const im of this.meshes) {
      if (!im.visible) continue;
      calls++;
      const g = im.geometry;
      tris += (g.index ? g.index.count : g.attributes.position.count) / 3 * im.count;
    }
    const seen = new Set();
    for (const im of this.meshes) if (im.visible && !seen.has(im.userData.list)) { seen.add(im.userData.list); fans3D += im.count; }
    if (this.imp) {
      for (const m of [this.imp.meshA, this.imp.meshB]) {
        if (!m.visible) continue;
        calls++;
        imps += m.geometry.instanceCount;
        tris += 2 * m.geometry.instanceCount;
      }
    }
    return {
      mode: this.imp ? 'impostor' : 'v2', atlas: this.imp && this.imp.atlas ? this.imp.atlas.source : false,
      atlasA: this.imp && this.imp.atlasA ? this.imp.atlasA.source : false, tierA: this.listA ? this.listA.length : 0,
      spots: this.spots ? this.spots.length : 0, instances: this.count, fans3D, impostors: imps, fill: this.fraction,
      drawCalls: calls, triangles: Math.round(tris), cull: this.cullZ, cullPlane: this.cull ? { ...this.cull } : null, excite: this.excite.toArray(), pulse: this.pulse,
    };
  }
}
