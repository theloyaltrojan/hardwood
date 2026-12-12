// Renderer, Gamelight rig, image-based lighting, Arena Finish post chain, presets and the Frame
// Keeper (dynamic resolution + last-resort preset watchdog). VIS §3.1, §3.2, §3.9.
import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { GTAOPass } from 'three/addons/postprocessing/GTAOPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { SMAAPass } from 'three/addons/postprocessing/SMAAPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import { PlanarReflection, LAYER_REFLECT } from './reflect.js';
import { SHARED, maskMaterial, PROBE_CAT } from './materials.js';

export { LAYER_REFLECT };
export const PRESETS = ['lite', 'low', 'medium', 'high'];
const ALIASES = {
  lo: 'low', l: 'low', med: 'medium', mid: 'medium', m: 'medium', hi: 'high', h: 'high', ultra: 'high',
  chromebook: 'lite', cb: 'lite', potato: 'lite', min: 'lite',
};
// Accepts 0..3, 'lite'|'low'|'medium'|'high' and short forms ('med' etc.) as sent by the lobby.
export function normalizePreset(v) {
  if (typeof v === 'number' && Number.isFinite(v)) return PRESETS[Math.max(0, Math.min(PRESETS.length - 1, Math.round(v)))];
  const s = String(v ?? '').toLowerCase().trim();
  if (PRESETS.includes(s)) return s;
  if (ALIASES[s]) return ALIASES[s];
  if (/^\d$/.test(s)) return PRESETS[Math.max(0, Math.min(PRESETS.length - 1, +s))];
  return 'high';
}

// VIS §3.1 preset table (all values ESTIMATED; light intensities re-tuned with probe B1 so the
// court sits at 0.55–0.70 display luma: key 1.8 + 8 cans at 300 cd instead of 3.0 / 520). prBand = pixel-ratio cap range the Frame Keeper
// moves inside; pr = start cap (kept for v2 callers). crowd = impostor fill (priority thinning).
// composer: 'none' | 'finish' (Render → Output → Finish) | 'full'.
export const PRESET_CFG = Object.freeze({
  lite: Object.freeze({
    prBand: [0.55, 0.80], pr: 0.70, composer: 'none', toneExp: 1.05, ao: false, bloom: null, smaa: false,
    sharpen: 0, vignette: 0.22, cssVignette: true, shadow: 0, spots: 0, spotCd: 0, keyIntensity: 3.0, hemi: 0.25,
    refl: 0, reflEvery: 1, reflMix: 0, glints: true, crowdAtlas: 'lo', crowd: 0.60, seatSheet: true,
    lightband: true, flashbulbs: 8, boardFeed: null, matTier: 'std', bowlMat: 'lambert', dof: false, lod: true, gpuMs: 14,
  }),
  low: Object.freeze({
    prBand: [0.70, 1.00], pr: 1.00, composer: 'finish', toneExp: 1.0, ao: false, bloom: null, smaa: false,
    sharpen: 0.15, vignette: 0.20, cssVignette: false, shadow: 1024, spots: 4, spotCd: 375, keyIntensity: 2.2, hemi: 0.15,
    refl: 0.25, reflEvery: 2, reflMix: 0.85, glints: true, crowdAtlas: 'lo+B', crowd: 0.80, seatSheet: false,
    lightband: true, flashbulbs: 12, boardFeed: null, matTier: 'std', bowlMat: 'standard', dof: false, lod: true, gpuMs: 13,
  }),
  medium: Object.freeze({
    prBand: [0.90, 1.40], pr: 1.40, composer: 'full', toneExp: 1.0, ao: false, bloom: { strength: 0.28, radius: 0.5, threshold: 1.0 }, smaa: true,
    sharpen: 0.20, vignette: 0.20, cssVignette: false, shadow: 1024, spots: 8, spotCd: 300, keyIntensity: 1.8, hemi: 0.15,
    refl: 0.35, reflEvery: 1, reflMix: 1.0, glints: false, crowdAtlas: 'hi', crowd: 1.0, seatSheet: false,
    lightband: true, flashbulbs: 16, boardFeed: { w: 256, h: 144, every: 5 }, matTier: 'phys', bowlMat: 'standard', dof: true, lod: false, gpuMs: 13,
  }),
  high: Object.freeze({
    prBand: [1.20, 2.00], pr: 2.00, composer: 'full', toneExp: 1.0, ao: true, bloom: { strength: 0.32, radius: 0.5, threshold: 1.0 }, smaa: true,
    sharpen: 0.25, vignette: 0.20, cssVignette: false, shadow: 2048, spots: 8, spotCd: 300, keyIntensity: 1.8, hemi: 0.15,
    refl: 0.5, reflEvery: 1, reflMix: 1.0, glints: false, crowdAtlas: 'hi+near', crowd: 1.0, seatSheet: false,
    lightband: true, flashbulbs: 24, boardFeed: { w: 384, h: 216, every: 3 }, matTier: 'phys+cloth', bowlMat: 'standard', dof: true, lod: false, gpuMs: 13,
  }),
});
export const presetConfig = (name) => PRESET_CFG[normalizePreset(name)];

// ---------------------------------------------------------------------------------------------
// Frame Keeper (VIS §3.1): pure step function so node tests can drive it.
//   state from frameKeeperInit(pr); dtMs = frame time; now = ms clock; band = [min, max].
//   opts.gpuTimer: frameMs comes from the GPU timer (strict "under" threshold 13.5 ms);
//   otherwise "under" is rAF dt < 17.2 ms for 4 s, followed by a trial raise that is reverted (and
//   raises locked for 30 s) if the average climbs above 16.9 ms within 2 s.
// Returns { pr, changed, drop }: drop = the keeper is at the band floor and still over budget for
// 5 s, so the caller may step the preset down (it never raises a preset).
// ---------------------------------------------------------------------------------------------
export function frameKeeperInit(pr, emaMs = 16.7) {
  return { pr, emaMs, overT: 0, underT: 0, lastChange: -1e9, trialUntil: 0, trialFrom: pr, lockUntil: 0 };
}
const r2 = (v) => Math.round(v * 100) / 100;
export function frameKeeperStep(s, dtMs, now, band, opts = {}) {
  const gpu = !!opts.gpuTimer;
  const frameMs = opts.frameMs ?? dtMs;
  const dt = Math.max(0, dtMs) / 1000;
  s.emaMs += (frameMs - s.emaMs) * (1 - Math.exp(-dt / 0.5));
  s.overT = s.emaMs > 17.5 ? s.overT + dt : 0;
  const under = gpu ? s.emaMs < 13.5 : frameMs < 17.2;
  s.underT = under ? s.underT + dt : 0;
  const [lo, hi] = band;
  if (s.pr > hi) s.pr = hi;
  if (s.pr < lo) s.pr = lo;
  let changed = false;
  if (s.trialUntil) {
    if (now <= s.trialUntil && s.emaMs > 16.9) {
      s.pr = s.trialFrom; s.trialUntil = 0; s.lockUntil = now + 30000; s.lastChange = now; s.underT = 0; changed = true;
    } else if (now > s.trialUntil) s.trialUntil = 0;
  }
  if (!changed && s.overT > 1.0 && now - s.lastChange > 2000 && s.pr > lo + 1e-6) {
    s.pr = r2(Math.max(lo, s.pr - 0.10)); s.lastChange = now; changed = true;
  } else if (!changed && s.underT > 4.0 && now - s.lastChange > 4000 && s.pr < hi - 1e-6 && now >= s.lockUntil) {
    const from = s.pr;
    s.pr = r2(Math.min(hi, s.pr + 0.05)); s.lastChange = now; s.underT = 0; changed = true;
    if (!gpu) { s.trialFrom = from; s.trialUntil = now + 2000; }
  }
  const drop = s.pr <= lo + 1e-6 && s.overT > 5;
  return { pr: s.pr, changed, drop };
}

// ---------------------------------------------------------------------------------------------
// Arena environment for IBL: dark bowl, a bright overhead rig (shape per Rig Signature layout),
// warm wood bounce. Lamp ×28 so rig-shaped highlights read on skin, lacquer and bloom.
// ---------------------------------------------------------------------------------------------
const RIG_LAYOUTS = ['Rig_Halo', 'Rig_Rails', 'Rig_Grid', 'Rig_Crown'];
export function buildArenaEnv(renderer, layout = 1) {
  const env = new THREE.Scene();
  const basic = (c, k = 1) => { const m = new THREE.MeshBasicMaterial({ color: c, side: THREE.BackSide }); m.color.multiplyScalar(k); return m; };
  env.add(new THREE.Mesh(new THREE.SphereGeometry(60, 32, 16), basic(0x0b0d12)));
  const band = new THREE.Mesh(new THREE.CylinderGeometry(55, 45, 30, 48, 1, true), basic(0x2a2622, 0.35));
  band.position.y = 4; env.add(band);
  const floor = new THREE.Mesh(new THREE.CircleGeometry(40, 48), new THREE.MeshBasicMaterial({ color: 0x8a5a2e }));
  floor.material.color.multiplyScalar(0.6);
  floor.rotation.x = -Math.PI / 2; floor.position.y = -8; env.add(floor);
  const lamp = new THREE.MeshBasicMaterial({ color: 0xfff1dc }); lamp.color.multiplyScalar(28);
  const add = (w, d, x, y, z, ry = 0) => { const m = new THREE.Mesh(new THREE.BoxGeometry(w, 0.5, d), lamp); m.position.set(x, y, z); m.rotation.y = ry; env.add(m); };
  switch (RIG_LAYOUTS[((layout % 4) + 4) % 4]) {
    case 'Rig_Halo': for (let i = 0; i < 20; i++) { const a = (i / 20) * Math.PI * 2; add(1.6, 1.6, Math.cos(a) * 13, 30, Math.sin(a) * 8.5); } break;
    case 'Rig_Grid': for (let i = 0; i < 4; i++) for (let j = 0; j < 5; j++) add(2.2, 2.2, -9 + j * 4.5, 30, -6 + i * 4); break;
    case 'Rig_Crown': for (let i = 0; i < 8; i++) { const a = (i / 8) * Math.PI * 2; add(4, 0.8, Math.cos(a) * 9, 30, Math.sin(a) * 9, -a + Math.PI / 2); } break;
    default: for (const z of [-7, 7]) for (let i = 0; i < 6; i++) add(3.4, 1.2, -12.5 + i * 5, 30, z); break;
  }
  const ribbon = new THREE.Mesh(new THREE.CylinderGeometry(42, 42, 1.5, 48, 1, true), basic(0xff6a1a, 1.2));
  ribbon.position.y = 10; env.add(ribbon);
  const pmrem = new THREE.PMREMGenerator(renderer);
  const rt = pmrem.fromScene(env, 0.035, 0.1, 200);
  pmrem.dispose();
  env.traverse((o) => { if (o.isMesh) o.geometry.dispose(); });
  return rt.texture;
}

// ---------------------------------------------------------------------------------------------
// Arena Finish (display space): white balance, S-curve, saturation, vignette, CAS-style sharpen.
// ---------------------------------------------------------------------------------------------
const FinishShader = {
  name: 'HHFinish',
  uniforms: {
    tDiffuse: { value: null },
    uTexel: { value: new THREE.Vector2(1 / 1024, 1 / 1024) },
    uAspect: { value: 16 / 9 },
    uSharpen: { value: 0.2 },
    uVignette: { value: 0.2 },
    uContrast: { value: 0.06 },
    uSat: { value: 0.05 },
  },
  vertexShader: /* glsl */`
varying vec2 vUv;
void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4( position, 1.0 ); }`,
  fragmentShader: /* glsl */`
uniform sampler2D tDiffuse;
uniform vec2 uTexel;
uniform float uAspect, uSharpen, uVignette, uContrast, uSat;
varying vec2 vUv;
const vec3 LW = vec3( 0.2126, 0.7152, 0.0722 );
void main() {
  vec4 src = texture2D( tDiffuse, vUv );
  vec3 c = src.rgb;
  if ( uSharpen > 0.0 ) {
    vec3 n = texture2D( tDiffuse, vUv + vec2( 0.0, uTexel.y ) ).rgb;
    vec3 s = texture2D( tDiffuse, vUv - vec2( 0.0, uTexel.y ) ).rgb;
    vec3 e = texture2D( tDiffuse, vUv + vec2( uTexel.x, 0.0 ) ).rgb;
    vec3 w = texture2D( tDiffuse, vUv - vec2( uTexel.x, 0.0 ) ).rgb;
    vec3 mn = min( c, min( min( n, s ), min( e, w ) ) );
    vec3 mx = max( c, max( max( n, s ), max( e, w ) ) );
    vec3 amp = sqrt( clamp( min( mn, 1.0 - mx ) / max( mx, vec3( 1e-4 ) ), 0.0, 1.0 ) );
    vec3 d = ( c - 0.25 * ( n + s + e + w ) ) * uSharpen * 4.0 * amp;
    c += clamp( d, -0.08, 0.08 );
  }
  float l = dot( c, LW );
  c *= mix( vec3( 0.985, 1.0, 1.02 ), vec3( 1.0 ), smoothstep( 0.0, 0.25, l ) );
  c = c + uContrast * ( c - 0.45 ) * ( 1.0 - abs( c - 0.45 ) * 2.0 );
  l = dot( c, LW );
  c = max( mix( vec3( l ), c, 1.0 + uSat ), 0.0 );
  vec2 q = ( vUv - 0.5 ) * vec2( uAspect, 1.0 );
  float r = length( q ) / ( 0.5 * length( vec2( uAspect, 1.0 ) ) );
  c *= 1.0 - uVignette * smoothstep( 0.55, 1.15, r );
  gl_FragColor = vec4( c, src.a );
}`,
};

// Khronos PBR Neutral tone map (JS mirror for probes) + sRGB encode.
export function neutralTone([r, g, b], exposure = 1) {
  r *= exposure; g *= exposure; b *= exposure;
  const start = 0.8 - 0.04, desat = 0.15;
  const x = Math.min(r, g, b);
  const off = x < 0.08 ? x - 6.25 * x * x : 0.04;
  r -= off; g -= off; b -= off;
  const peak = Math.max(r, g, b);
  if (peak < start) return [r, g, b];
  const d = 1 - start, np = 1 - (d * d) / (peak + d - start);
  r *= np / peak; g *= np / peak; b *= np / peak;
  const k = 1 - 1 / (desat * (peak - np) + 1);
  return [r + (np - r) * k, g + (np - g) * k, b + (np - b) * k];
}
export const srgbEncode = (v) => (v <= 0.0031308 ? 12.92 * v : 1.055 * Math.pow(Math.max(v, 0), 1 / 2.4) - 0.055);

// Gamelight spot table (8 rig cans; aim points are kept for every Rig Signature layout).
const SPOT_POS = [[-10.5, 5], [-10.5, -5], [10.5, 5], [10.5, -5], [-3.5, 5], [-3.5, -5], [3.5, 5], [3.5, -5]];

export class Gfx {
  constructor(container) {
    const r = new THREE.WebGLRenderer({ antialias: false, powerPreference: 'high-performance', stencil: false });
    r.setPixelRatio(Math.min(devicePixelRatio, 1.5));
    r.setSize(innerWidth, innerHeight);
    r.outputColorSpace = THREE.SRGBColorSpace;
    const tm = (typeof location !== 'undefined' && new URLSearchParams(location.search).get('tonemap')) || '';
    this.toneMapping = tm === 'agx' ? THREE.AgXToneMapping : tm === 'aces' ? THREE.ACESFilmicToneMapping : THREE.NeutralToneMapping;
    r.toneMapping = this.toneMapping;
    r.toneMappingExposure = 1.0;
    r.shadowMap.enabled = true;
    r.shadowMap.type = THREE.PCFShadowMap;
    container.appendChild(r.domElement);
    this.container = container;
    this.renderer = r;

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0x05070c);
    scene.fog = new THREE.Fog(0x05070c, 70, 170);
    this.envLayout = 1;
    scene.environment = buildArenaEnv(r, this.envLayout);
    scene.environmentIntensity = 0.45;
    scene.userData.hhGfx = this;
    this.scene = scene;

    this.camera = new THREE.PerspectiveCamera(32, innerWidth / innerHeight, 0.1, 260);
    this.camera.position.set(0, 9, 21);
    this.camera.lookAt(0, 1, 0);

    // ---- Gamelight: high near-vertical key (soft multi-source read), hemi fill, 8 rig cans
    const lit = (o) => { o.layers.enable(LAYER_REFLECT); return o; };
    this.hemi = lit(new THREE.HemisphereLight(0xdfe6f5, 0x5a3d22, 0.15));
    scene.add(this.hemi);
    const key = lit(new THREE.DirectionalLight(0xfff1e0, 3.0));
    key.position.set(5.3, 30, 0);
    key.target.position.set(0, 0, 0);
    key.castShadow = true;
    Object.assign(key.shadow.camera, { left: -16, right: 16, top: 9.5, bottom: -9.5, near: 10, far: 45 });
    key.shadow.camera.updateProjectionMatrix();
    key.shadow.bias = -0.0002;
    key.shadow.normalBias = 0.02;
    key.shadow.radius = 3;
    key.shadow.intensity = 0.55;
    scene.add(key, key.target);
    this.key = key;
    this.spots = SPOT_POS.map(([x, z]) => {
      const s = lit(new THREE.SpotLight(0xfff3e4, 520, 40, 0.45, 0.45, 2));
      s.position.set(x, 19, z);
      s.target.position.set(x, 0, Math.sign(z) * 3.75);
      s.castShadow = false;
      s.userData.outer = Math.abs(x) > 5;
      s.userData.base = { color: s.color.clone() };
      scene.add(s, s.target);
      return s;
    });
    this.house = 1;          // House Show override multiplier for key/spots (arena.setShow)

    this.reflection = new PlanarReflection();
    this.sightline = false;  // Sightline Clear for the main view (arena.setSightline / auto)
    this.visuals = { arena: null, crowd: null };
    this.preRender = [];     // fn(camera) hooks run right before the main view renders

    // ---- post chain: Render → GTAO → Bloom → [Bokeh] → Output (Neutral + sRGB) → SMAA → Finish
    const w = innerWidth, h = innerHeight;
    this.composer = new EffectComposer(r);
    this.renderPass = new RenderPass(scene, this.camera);
    this.gtao = new GTAOPass(scene, this.camera, w, h);
    this.gtao.updateGtaoMaterial({ radius: 0.55, distanceExponent: 1.4, thickness: 1.2, scale: 1.0, samples: 12, distanceFallOff: 1 });
    this.gtao.updatePdMaterial({ lumaPhi: 10, depthPhi: 2, normalPhi: 3, radius: 6, rings: 2, samples: 12 });
    this.gtao.blendIntensity = 0.85;
    // GTAO's G-buffer pass swaps in its own normal material, which skips the vertex-shader
    // Sightline Clear collapse: fans hidden in the beauty pass would still cast AO ghosts over the
    // court. Objects flagged userData.noAO (the crowd) sit out of that pass like points/lines do.
    {
      const g = this.gtao, hide = g._overrideVisibility.bind(g);
      g._overrideVisibility = () => {
        hide();
        g.scene.traverse((o) => { if (o.visible && o.userData && o.userData.noAO) { o.visible = false; g._visibilityCache.push(o); } });
      };
    }
    this.bloom = new UnrealBloomPass(new THREE.Vector2(w, h), 0.32, 0.5, 1.0);
    this.output = new OutputPass();
    this.smaa = new SMAAPass();
    this.finish = new ShaderPass(FinishShader);
    for (const p of [this.renderPass, this.gtao, this.bloom, this.output, this.smaa, this.finish]) this.composer.addPass(p);
    this.bokeh = null;

    // Replay Lens (R16): 0 = game look, 1 = replay look, eased over 0.25 s.
    this.look = { name: 'game', t: 0, target: 0, focus: 6.4, external: false };

    // Lite CSS vignette (no canvas filter: too costly on Chromebook iGPUs).
    this.vignetteEl = null;
    if (typeof document !== 'undefined') {
      const v = document.createElement('div');
      v.className = 'hh-vignette';
      Object.assign(v.style, { position: 'absolute', inset: '0', pointerEvents: 'none', display: 'none', zIndex: '0',
        background: 'radial-gradient(ellipse at center, transparent 55%, rgba(0,0,0,.22) 100%)' });
      if (getComputedStyle(container).position === 'static') container.style.position = 'relative';
      container.appendChild(v);
      this.vignetteEl = v;
    }

    this.preset = 'high';
    this.cfg = PRESET_CFG.high;
    this._presetFns = [];
    this._legacyPresetFn = null;
    // Frame-rate watchdog. Only active in auto mode (main.js sets autoMode from the user's choice);
    // an explicit preset is never touched. autoCeil = highest preset it may step up to (device
    // detection); onWatchdogSettle(preset) fires when it has reached a stable decision.
    this.autoMode = false;
    this.autoCeil = 'high';
    this.onWatchdogSettle = null;
    this.fps = { frames: 0, t: 0, warm: 0, lastChange: 0, value: 60, good: 0 };
    this.wd = { trial: null, failAt: PRESETS.length, capFps: 0 };
    // Frame Keeper (dynamic resolution inside the preset's pixel-ratio band)
    this.keeper = frameKeeperInit(0.7);
    this.keeperDrop = false;
    this.gpuTimer = this.initGpuTimer();
    this.perf = { gpuMs: [], frameMs: [] };
    this.frameInfo = { calls: 0, triangles: 0, points: 0 };
    addEventListener('resize', () => this.resize());
  }

  // ------------------------------------------------------------------ preset-change listeners
  // Contract v3: gfx.onPresetChange(fn) registers a listener. v2 callers assign a single callback
  // (gfx.onPresetChange = fn); both are supported.
  get onPresetChange() {
    const reg = (fn) => { if (typeof fn === 'function') this._presetFns.push(fn); return () => { this._presetFns = this._presetFns.filter((f) => f !== fn); }; };
    return this._legacyPresetFn ? Object.assign(reg, { legacy: this._legacyPresetFn }) : reg;
  }
  set onPresetChange(fn) { this._legacyPresetFn = typeof fn === 'function' ? fn : null; }
  firePresetChange(name, auto, c) {
    for (const v of Object.values(this.visuals)) if (v && v.onPreset) { try { v.onPreset(c, name); } catch (e) { console.warn('[hardwood-heat] visuals onPreset', e); } }
    if (this._legacyPresetFn) this._legacyPresetFn(name, auto, c);
    for (const fn of this._presetFns) fn(name, auto, c);
  }

  // Effective pixel-ratio band on this display (a cap above devicePixelRatio changes nothing).
  prBand(c = this.cfg) {
    const dpr = typeof devicePixelRatio === 'number' ? devicePixelRatio : 1;
    const hi = c.composer === 'none' ? c.prBand[1] : Math.min(c.prBand[1], dpr);
    return [Math.min(c.prBand[0], hi), hi];
  }

  // auto = true when the frame-rate watchdog made the change.
  setPreset(name, auto = false) {
    name = normalizePreset(name);
    if (!auto && name !== this.preset) this.wd.trial = null; // explicit change ends any watchdog experiment
    this.preset = name;
    const c = this.cfg = PRESET_CFG[name];
    const r = this.renderer;
    const band = this.prBand(c);
    this.keeper = frameKeeperInit(Math.min(band[1], Math.max(band[0], c.pr)), this.keeper.emaMs);
    r.setPixelRatio(this.keeper.pr);
    r.toneMapping = this.toneMapping;
    r.toneMappingExposure = c.toneExp;
    r.shadowMap.enabled = c.shadow > 0;
    this.key.castShadow = c.shadow > 0;
    this.key.intensity = c.keyIntensity;
    this.hemi.intensity = c.hemi;
    if (c.shadow > 0) this.key.shadow.mapSize.set(c.shadow, c.shadow);
    if (this.key.shadow.map) { this.key.shadow.map.dispose(); this.key.shadow.map = null; }
    this.spots.forEach((s) => {
      const on = c.spots >= 8 || (c.spots >= 4 && s.userData.outer);
      s.visible = on;
      s.intensity = c.spotCd;
      s.castShadow = false;
    });
    this.gtao.enabled = c.ao;
    this.bloom.enabled = !!c.bloom;
    if (c.bloom) { this.bloom.strength = c.bloom.strength; this.bloom.radius = c.bloom.radius; this.bloom.threshold = c.bloom.threshold; }
    this.smaa.enabled = c.smaa;
    this.finish.enabled = c.composer !== 'none';
    if (this.bokeh) this.bokeh.enabled = c.dof && this.look.target > 0;
    this.reflection.setEnabled(c.refl > 0, c.refl || 0.5, c.reflMix, c.reflEvery);
    if (this.vignetteEl) this.vignetteEl.style.display = c.cssVignette ? 'block' : 'none';
    this.fps.lastChange = performance.now();
    this.fps.frames = 0; this.fps.t = 0; this.fps.good = 0;
    this.fps.warm = 1.0; // skip the shader-recompile stall right after a change
    this.resize();
    // material programs depend on light counts and shadow state
    this.scene.traverse((o) => { if (o.material) for (const m of [].concat(o.material)) m.needsUpdate = true; });
    this.firePresetChange(name, auto, c);
  }

  cyclePreset() {
    const i = PRESETS.indexOf(this.preset);
    this.setPreset(PRESETS[(i + 1) % PRESETS.length]);
  }

  resize() {
    const w = innerWidth, h = innerHeight;
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h);
    const pr = this.renderer.getPixelRatio();
    this.composer.setPixelRatio(pr);
    this.composer.setSize(w, h);
    this.reflection.setSize(w * pr, h * pr);
    const fu = this.finish.uniforms;
    fu.uTexel.value.set(1 / Math.max(1, w * pr), 1 / Math.max(1, h * pr));
    fu.uAspect.value = w / Math.max(1, h);
  }

  // Rebuild the IBL for another Rig Signature layout (≈20 ms, once per match; Lite keeps layout 1).
  setEnvLayout(layout) {
    if (this.preset === 'lite' || layout === this.envLayout) return;
    this.envLayout = layout;
    const old = this.scene.environment;
    this.scene.environment = buildArenaEnv(this.renderer, layout);
    if (old) old.dispose();
  }

  // ------------------------------------------------------------------ Replay Lens (R16)
  setLook(name, opts = {}) {
    const replay = name === 'replay';
    if (!opts.auto) this.look.external = true; // main.js drives it from now on (R16)
    this.look.name = replay ? 'replay' : 'game';
    this.look.target = replay ? 1 : 0;
    if (Number.isFinite(opts.focusDist)) this.look.focus = opts.focusDist;
    else if (replay) this.look.focus = 6.4;
    if (replay && this.cfg.dof && !this.bokeh) this.initBokeh();
    if (this.bokeh) this.bokeh.enabled = replay && this.cfg.dof;
  }

  async initBokeh() {
    if (this._bokehLoading) return;
    this._bokehLoading = true;
    try {
      const { BokehPass } = await import('three/addons/postprocessing/BokehPass.js');
      const b = new BokehPass(this.scene, this.camera, { focus: this.look.focus, aperture: 0.0025, maxblur: 0.008 });
      b.enabled = this.look.target > 0 && this.cfg.dof;
      const idx = this.composer.passes.indexOf(this.output);
      this.composer.insertPass(b, idx);
      this.bokeh = b;
      this.resize();
    } catch (e) { console.warn('[hardwood-heat] Replay Lens DOF unavailable', e); }
  }

  updateLook(dt) {
    const L = this.look;
    if (L.t !== L.target) L.t = L.target > L.t ? Math.min(L.target, L.t + dt / 0.25) : Math.max(L.target, L.t - dt / 0.25);
    const c = this.cfg, k = L.t, fu = this.finish.uniforms;
    fu.uSharpen.value = c.sharpen;
    fu.uVignette.value = c.vignette + (0.30 - c.vignette) * k;
    fu.uContrast.value = 0.06 + 0.04 * k;
    fu.uSat.value = 0.05 - 0.13 * k;
    if (this.bokeh && this.bokeh.enabled) this.bokeh.uniforms.focus.value = L.focus;
  }

  // ------------------------------------------------------------------ GPU timer (optional)
  initGpuTimer() {
    try {
      const gl = this.renderer.getContext();
      const ext = gl.getExtension('EXT_disjoint_timer_query_webgl2');
      if (!ext || typeof gl.createQuery !== 'function') return { available: false };
      return { available: true, gl, ext, pending: [], active: null, lastMs: null };
    } catch { return { available: false }; }
  }
  gpuBegin() {
    const T = this.gpuTimer;
    if (!T.available || T.active || T.pending.length > 2) return;
    const q = T.gl.createQuery();
    T.gl.beginQuery(T.ext.TIME_ELAPSED_EXT, q);
    T.active = q;
  }
  gpuEnd() {
    const T = this.gpuTimer;
    if (!T.available) return;
    const gl = T.gl;
    if (T.active) { gl.endQuery(T.ext.TIME_ELAPSED_EXT); T.pending.push(T.active); T.active = null; }
    while (T.pending.length) {
      const q = T.pending[0];
      if (!gl.getQueryParameter(q, gl.QUERY_RESULT_AVAILABLE)) break;
      T.pending.shift();
      const disjoint = gl.getParameter(T.ext.GPU_DISJOINT_EXT);
      if (!disjoint) {
        T.lastMs = gl.getQueryParameter(q, gl.QUERY_RESULT) / 1e6;
        this.perf.gpuMs.push(T.lastMs);
        if (this.perf.gpuMs.length > 600) this.perf.gpuMs.shift();
      }
      gl.deleteQuery(q);
    }
  }

  // ------------------------------------------------------------------ Frame Keeper + watchdog
  // Called once per frame. The Frame Keeper trades pixel ratio inside the preset band first; the
  // preset watchdog (auto mode only) is the last resort and only steps down once the keeper sits at
  // the band floor. Hidden tabs and explicit picks are never adjusted.
  trackFps(dt) {
    const visible = typeof document === 'undefined' || document.visibilityState === 'visible';
    const now = performance.now();
    this.perf.frameMs.push(dt * 1000);
    if (this.perf.frameMs.length > 600) this.perf.frameMs.shift();
    const f = this.fps;
    if (f.warm > 0) { f.warm -= dt; return; }
    if (visible) {
      const T = this.gpuTimer;
      const useGpu = T.available && T.lastMs != null;
      const res = frameKeeperStep(this.keeper, dt * 1000, now, this.prBand(), { gpuTimer: useGpu, frameMs: useGpu ? T.lastMs : undefined });
      if (res.changed) { this.renderer.setPixelRatio(res.pr); this.resize(); }
      if (res.drop) this.keeperDrop = true;
    }
    f.frames++; f.t += dt;
    if (f.t < 3) return;
    const fps = f.value = f.frames / f.t;
    f.frames = 0; f.t = 0;
    const wd = this.wd;
    const keeperDrop = this.keeperDrop; this.keeperDrop = false;
    if (!this.autoMode || !visible) { wd.trial = null; f.good = 0; return; }
    const i = PRESETS.indexOf(this.preset);
    const since = now - f.lastChange;
    const tr = wd.trial;
    const atFloor = this.keeper.pr <= this.prBand()[0] + 1e-6;
    const settle = () => { wd.trial = null; f.good = 0; if (this.onWatchdogSettle) this.onWatchdogSettle(this.preset); };

    if (tr && tr.dir > 0) { // judging a step up
      if (fps < 45) { wd.failAt = Math.min(wd.failAt, i); this.setPreset(PRESETS[tr.from], true); }
      settle();
      return;
    }
    if (tr && tr.dir < 0) { // descent in progress
      if (fps >= 45) { wd.failAt = Math.min(wd.failAt, i + 1); settle(); return; }
      if (fps >= tr.best.fps * 1.12) { tr.best = { fps, i }; tr.flat = 0; } else tr.flat++;
      if (i > 0 && tr.flat < 2) { this.setPreset(PRESETS[i - 1], true); return; }
      wd.capFps = tr.best.fps;
      wd.failAt = Math.min(wd.failAt, tr.best.i + 1);
      if (tr.best.i !== i) this.setPreset(PRESETS[tr.best.i], true);
      settle();
      return;
    }
    if ((fps < 45 && atFloor || keeperDrop) && i > 0 && since > 5000 && (!wd.capFps || fps < wd.capFps * 0.8)) {
      wd.trial = { dir: -1, best: { fps, i }, flat: 0 };
      this.setPreset(PRESETS[i - 1], true);
      return;
    }
    f.good = fps >= 57 ? f.good + 1 : 0;
    const ceil = Math.min(PRESETS.indexOf(normalizePreset(this.autoCeil)), wd.failAt - 1);
    if (f.good >= 2 && i < ceil && since > 10000) {
      wd.trial = { dir: 1, from: i };
      this.setPreset(PRESETS[i + 1], true);
    }
  }

  // ------------------------------------------------------------------ frame
  render(dt = 1 / 60) {
    const r = this.renderer;
    this.updateLook(dt);
    r.info.autoReset = false;
    r.info.reset();
    this.gpuBegin();
    const sight = SHARED.uSight.value;
    sight.w = 0;                        // the mirror view never culls the bowl
    this.reflection.render(r, this.scene, this.camera);
    this.camera.updateMatrixWorld();
    this.camera.getWorldPosition(_cp);
    sight.set(_cp.x, _cp.y, _cp.z, this.sightline ? 1 : 0);
    for (const fn of this.preRender) fn(this.camera);
    if (this.cfg.composer !== 'none') {
      // RenderPass draws the shadow maps; GTAO's G-buffer pass calls renderer.render() again and
      // would redraw them. Allow exactly one shadow update for the whole composer chain.
      const sm = r.shadowMap, prev = sm.autoUpdate;
      if (prev) { sm.autoUpdate = false; sm.needsUpdate = true; }
      try { this.composer.render(dt); } finally { sm.autoUpdate = prev; }
    } else r.render(this.scene, this.camera);
    this.gpuEnd();
    const inf = r.info.render;
    this.frameInfo.calls = inf.calls; this.frameInfo.triangles = inf.triangles; this.frameInfo.points = inf.points;
    r.info.autoReset = true;
  }

  // ------------------------------------------------------------------ probe (visual tests)
  // Renders the scene from `camera` into a w×h float target twice: linear HDR beauty (no tone map)
  // and a category mask (PROBE_CAT, world xyz). Returns typed arrays (rows bottom-up, as GL reads).
  probe({ w = 320, h = 180, camera = this.camera, mask = true, sightline = this.sightline } = {}) {
    const r = this.renderer, scene = this.scene;
    const gl = r.getContext();
    const float = !!gl.getExtension('EXT_color_buffer_float');
    const rt = new THREE.WebGLRenderTarget(w, h, { type: float ? THREE.FloatType : THREE.HalfFloatType, samples: 0 });
    rt.texture.generateMipmaps = false;
    const prevTarget = r.getRenderTarget();
    const prevAspect = camera.aspect;
    camera.aspect = w / h; camera.updateProjectionMatrix(); camera.updateMatrixWorld();
    const read = () => {
      if (float) { const a = new Float32Array(w * h * 4); r.readRenderTargetPixels(rt, 0, 0, w, h, a); return a; }
      const a = new Uint16Array(w * h * 4); r.readRenderTargetPixels(rt, 0, 0, w, h, a);
      const out = new Float32Array(a.length); for (let i = 0; i < a.length; i++) out[i] = THREE.DataUtils.fromHalfFloat(a[i]); return out;
    };
    const sight = SHARED.uSight.value;
    const prevSight = sight.clone();
    let beauty, cat = null;
    try {
      sight.w = 0;
      this.reflection.rendered = false;
      this.reflection.render(r, scene, camera);
      camera.getWorldPosition(_cp);
      sight.set(_cp.x, _cp.y, _cp.z, sightline ? 1 : 0);
      for (const fn of this.preRender) fn(camera);
      r.setRenderTarget(rt);
      r.setClearColor(0x000000, 0);
      r.clear();
      r.render(scene, camera);
      beauty = read();
      if (mask) {
        const swaps = [];
        const hiddenOther = [];
        const prevBg = scene.background, prevFog = scene.fog;
        scene.background = null; scene.fog = null;
        scene.traverse((o) => {
          if (!o.visible) return;
          if (o.userData.probeMaskSelf) { o.userData.probeMaskSelf(true); swaps.push([o, null]); return; }
          if (o.isPoints || o.isLine || o.isSprite) { hiddenOther.push(o); o.visible = false; return; }
          if (!o.isMesh) return;
          const base = probeCatOf(o);
          const mats = [].concat(o.material);
          const masks = mats.map((m) => maskMaterial(m && m.userData.probeCat !== undefined ? m.userData.probeCat : base, o.userData.probeNoSight ? false : true));
          swaps.push([o, o.material]);
          o.material = Array.isArray(o.material) ? masks : masks[0];
        });
        r.setClearColor(0x000000, 0);
        r.clear();
        r.render(scene, camera);
        cat = read();
        for (const [o, m] of swaps) { if (m === null) o.userData.probeMaskSelf(false); else o.material = m; }
        for (const o of hiddenOther) o.visible = true;
        scene.background = prevBg; scene.fog = prevFog;
      }
    } finally {
      r.setRenderTarget(prevTarget);
      r.setClearColor(0x000000, 1);
      camera.aspect = prevAspect; camera.updateProjectionMatrix();
      sight.copy(prevSight);
      rt.dispose();
    }
    return { w, h, beauty, cat, exposure: r.toneMappingExposure };
  }
}

const _cp = new THREE.Vector3();
function probeCatOf(o) {
  for (let p = o; p; p = p.parent) {
    if (p.userData && p.userData.probeCat !== undefined) return p.userData.probeCat;
    if (p.name && p.name.startsWith('player-')) return PROBE_CAT.player;
  }
  return PROBE_CAT.prop;
}

// Dev-only visual test harness (?vtest). Automated runs often drive a page that is not composited
// (a background tab, or a hidden pane that still reports visibilityState 'visible':
// requestAnimationFrame never fires), so the harness keeps frames coming from a worker clock. A
// callback the real rAF has not run within 50 ms is run from the worker tick instead; each callback
// runs once, from whichever source fires first.
if (typeof location !== 'undefined' && new URLSearchParams(location.search).has('vtest')) {
  installBackgroundFrames();
  import('./vtest.js').catch((e) => console.warn('[hardwood-heat] vtest failed to load', e));
}
function installBackgroundFrames() {
  if (typeof Worker === 'undefined' || typeof Blob === 'undefined' || window.__hhBgFrames) return;
  const real = window.requestAnimationFrame.bind(window);
  const realCancel = window.cancelAnimationFrame.bind(window);
  let queue = new Map(), nextId = 1;
  const flush = (t) => {
    if (!queue.size) return;
    const due = [];
    for (const [id, e] of queue) if (t - e.at >= 50) due.push([id, e]);
    for (const [id, e] of due) { queue.delete(id); realCancel(e.raf); try { e.cb(t); } catch (err) { console.error(err); } }
  };
  const url = URL.createObjectURL(new Blob(['setInterval(() => postMessage(0), 16);'], { type: 'text/javascript' }));
  const w = new Worker(url);
  w.onmessage = () => flush(performance.now());
  window.requestAnimationFrame = (cb) => {
    const id = nextId++;
    const e = { cb, raf: 0, at: performance.now() };
    e.raf = real((t) => { if (queue.delete(id)) cb(t); });
    queue.set(id, e);
    return id;
  };
  window.cancelAnimationFrame = (id) => { const e = queue.get(id); if (e) { realCancel(e.raf); queue.delete(id); } };
  window.__hhBgFrames = { worker: w };
}
