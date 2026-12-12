// Court, arena bowl, hoops, ball and every animated arena element (screens, LEDs, nets, rims).
// v3 (VIS §3.2–§3.5, §3.7): Courtgloss floor + planar reflection v3, Bowl Falloff on the bowl
// materials (Lambert on Lite), Sightline Clear (nothing may cover the court from the gameplay
// camera), fixture lenses at HDR 30, Rig Glints (cheap floor streaks where the mirror is off),
// Rig Shadows (contact pools, foot spots and soft multi-source blobs) and a toned-down stanchion.
import * as THREE from 'three';
import { K, teamOf, warnOnce, clamp } from './util.js';
import {
  toPhysical, copyInto, colorFrom, replaceMaterial, meshesWithMaterial, patchBowl, makeCourtgloss,
  radialBlobTexture, PROBE_CAT, COURT_HALF, SHARED,
} from './materials.js';
import { LAYER_REFLECT } from './reflect.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { Jumbotron, RibbonBoard, ShotClockFace, AdRibbon } from './screens.js';

const BRAND = new THREE.Color('#ff6a1a');
const SECTOR_GROUPS = 1;   // merged azimuth groups for J's 16 S<k>_ sectors (1, 2, 4, 8 or 16)

// Bowl Falloff targets (VIS §3.2). 'full' = distance + height falloff; 'house' = House Show only.
const BOWL_MATS = {
  Concrete: 'full', Wall: 'full', Seat: 'full', StepEdge: 'full', Steel: 'full', RailGlass: 'full',
  CourtChair: 'full', ChairFrame: 'full', BenchChair: 'full', Truss: 'full', Ceiling: 'full',
  ArenaFloor: 'full', Banner: 'full', TunnelDark: 'full', JumboFrame: 'full', SuiteGlass: 'house',
};
// Courtside furniture look (Wave 2): black padded chairs on dark gunmetal frames. J's ChairFrame
// albedo (0.10) took the courtside ring lift to near white ("blank white chairs" under the rim).
const CHAIR_LOOK = {
  CourtChair: { color: '#121316', roughness: 0.42, metalness: 0, envMapIntensity: 0.35, ring: 1.0 },
  ChairFrame: { color: '#1d1f24', roughness: 0.38, metalness: 0.55, envMapIntensity: 0.45, ring: 0.8 },
};
// Self-lit boards: no falloff, but they still obey Sightline Clear.
const SELF_LIT = ['RibbonBoard', 'WallLED', 'TunnelLight'];
// Arena parts that appear in the floor reflection (layer 2); sector objects are S<k>_<Part>.
const REFLECT_PARTS = /^([SQ]\d+_)?(Fixtures|Jumbotron|CourtsideSeats|ScorersTable|Rig_(Halo|Rails|Grid|Crown))(_|$)/;
// Rig Signature groups (VIS §3.2): one is shown per home team (TEAMS index % 4).
export const RIG_LAYOUTS = ['Rig_Halo', 'Rig_Rails', 'Rig_Grid', 'Rig_Crown'];
// Courtgloss secondary floor materials: roughness under the lacquer (VIS §3.4) and reflection gloss.
const FLOOR_PARTS = { CourtLines: [0.38, 0.9], Paint: [0.40, 0.9], CenterLogo: [0.38, 0.85], Apron: [0.42, 0.75], CourtText: [0.38, 0.8] };

function emissiveScreen(name, tex, intensity) {
  const m = new THREE.MeshStandardMaterial({ color: 0x000000, emissive: 0xffffff, emissiveMap: tex, emissiveIntensity: intensity, roughness: 0.35, metalness: 0 });
  m.name = name;
  return m;
}

// ---------------------------------------------------------------------------------------------
// Instanced floor decals (Rig Shadows and Rig Glints). instanceColor carries the per-instance
// colour (glints, additive) or the opacity in .r (shadows, normal blending, black).
// ---------------------------------------------------------------------------------------------
function decalMaterial(kind) {
  const additive = kind === 'glint';
  const m = new THREE.ShaderMaterial({
    uniforms: { uMap: { value: radialBlobTexture() } },
    vertexShader: /* glsl */`
varying vec2 vUv;
varying vec3 vCol;
void main() {
  vUv = uv;
  vCol = vec3( 1.0 );
#ifdef USE_INSTANCING_COLOR
  vCol = instanceColor;
#endif
  vec4 p = vec4( position, 1.0 );
#ifdef USE_INSTANCING
  p = instanceMatrix * p;
#endif
  gl_Position = projectionMatrix * modelViewMatrix * p;
}`,
    fragmentShader: additive ? /* glsl */`
uniform sampler2D uMap;
varying vec2 vUv;
varying vec3 vCol;
void main() {
  float a = texture2D( uMap, vUv ).a;
  gl_FragColor = vec4( vCol * a, 1.0 );
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}` : /* glsl */`
uniform sampler2D uMap;
varying vec2 vUv;
varying vec3 vCol;
void main() {
  gl_FragColor = vec4( 0.0, 0.0, 0.0, texture2D( uMap, vUv ).a * vCol.r );
}`,
    transparent: true,
    depthWrite: false,
    depthTest: true,
    blending: additive ? THREE.AdditiveBlending : THREE.NormalBlending,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -4,
    fog: false,
    toneMapped: additive,
  });
  m.name = additive ? 'RigGlint' : 'RigShadow';
  return m;
}

function floorQuads(count, kind) {
  const geo = new THREE.PlaneGeometry(1, 1);
  geo.rotateX(-Math.PI / 2);
  const im = new THREE.InstancedMesh(geo, decalMaterial(kind), count);
  im.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  im.setColorAt(0, new THREE.Color(0, 0, 0));
  im.instanceColor.setUsage(THREE.DynamicDrawUsage);
  im.count = 0;
  im.frustumCulled = false;
  im.castShadow = false; im.receiveShadow = false;
  im.renderOrder = 1;
  im.userData.probeCat = PROBE_CAT.court; // the decals are part of the floor for the probes
  return im;
}

// Copy of a geometry with every attribute as plain Float32 (de-interleaved, de-quantized). The arena
// is KHR_mesh_quantization-packed: normalized int16 positions would clamp to ±1 once baked into
// world space, and mergeGeometries needs matching attribute types across parts.
function floatGeometry(src) {
  const g = new THREE.BufferGeometry();
  for (const [name, a] of Object.entries(src.attributes)) {
    const n = a.count, k = a.itemSize, out = new Float32Array(n * k);
    for (let i = 0; i < n; i++) for (let j = 0; j < k; j++) out[i * k + j] = a.getComponent(i, j);
    g.setAttribute(name, new THREE.BufferAttribute(out, k));
  }
  if (src.index) g.setIndex(new THREE.BufferAttribute(src.index.array.slice(), 1));
  return g;
}

const ss = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
const _m4 = new THREE.Matrix4(), _q = new THREE.Quaternion(), _p = new THREE.Vector3(), _s = new THREE.Vector3(), _c = new THREE.Color();
const _v = new THREE.Vector3(), _cam = new THREE.Vector3(), _e = new THREE.Euler();
const UP = new THREE.Vector3(0, 1, 0);
const _rc = new THREE.Color();

// Rig Glints helpers (pure; node-tested). glintGrazing: brightness share by n·v of the mirror path
// (1 at grazing, 0.15 looking straight down). glintOcclusion: share left by a body standing dx, dz
// metres from the glint (0 within 0.6 m, full past 1.3 m).
export function glintGrazing(ndv) { return 0.15 + 0.85 * ss(0.2, 0.55, 1 - ndv); }
export function glintOcclusion(dx, dz) { return ss(0.6, 1.3, Math.hypot(dx, dz)); }

export class Arena {
  constructor(gfx, assets) {
    this.gfx = gfx;
    this.scene = gfx.scene;
    this.teams = [0, 1];
    this.floorMats = {};
    this.floorSrc = {};
    this.bowlSlots = [];      // [{ mesh, index, std, lam }] for the Lite Lambert swap
    this.jumbo = new Jumbotron();
    this.ribbon = new RibbonBoard(2048, 96);
    this.table = new RibbonBoard(1536, 128);
    this.shotClock = new ShotClockFace();
    this.ads = new AdRibbon(4096, 128);
    this.adsLive = false;     // the WallLED band shows the ad ribbon (arena.glb has the material)
    this.ledFlash = 0;
    this.ledColor = BRAND.clone();
    this.sightExplicit = false;
    this.contactsAt = -1;     // performance.now() of the last updateContacts() call
    this.contactBodies = [];
    this.lenses = [];         // fixture lens world positions (Rig Glints)
    this.lensColor = new THREE.Color(0xfff1dc);
    this.lastReplay = false;
    this.cfg = gfx.cfg;
    this.floorTier = null;
    this.bowlTier = null;
    this.buildCourt(assets.court);
    this.buildArena(assets.arena);
    this.buildHoops(assets.hoop);
    this.buildGlare();
    this.buildBall(assets.ball);
    this.buildDecals();
    this.applyTeams();
    this.onPreset(gfx.cfg);
    gfx.visuals.arena = this;
    gfx.preRender.push((cam) => { this.updateGlints(cam); this.updateGlare(cam); });
    gfx.sightline = true; // auto until setSightline() is driven by the camera layer
  }

  // ------------------------------------------------------------------ court (Courtgloss)
  buildCourt(gltf) {
    const refl = this.gfx.reflection;
    if (!gltf) {
      const floor = new THREE.Mesh(new THREE.PlaneGeometry(32, 19), new THREE.MeshPhysicalMaterial({ name: 'Wood', color: 0xc8935a, roughness: 0.5 }));
      floor.rotation.x = -Math.PI / 2; floor.receiveShadow = true;
      floor.userData.probeCat = PROBE_CAT.court;
      this.floorSrc.Wood = floor.material;
      this.floorMeshes = { Wood: [[floor, -1]] };
      this.scene.add(floor);
      refl.hidden.push(floor);
      this.court = floor;
      return;
    }
    const root = gltf.scene;
    this.floorMeshes = {};
    root.traverse((o) => {
      if (!o.isMesh) return;
      o.receiveShadow = true; o.castShadow = false;
      const mats = [].concat(o.material);
      mats.forEach((m, i) => {
        if (!m) return;
        if (!this.floorSrc[m.name]) this.floorSrc[m.name] = m;
        (this.floorMeshes[m.name] = this.floorMeshes[m.name] || []).push([o, Array.isArray(o.material) ? i : -1]);
      });
      o.userData.probeCat = o.name === 'Apron' ? PROBE_CAT.apron : PROBE_CAT.court;
    });
    for (const name of ['Wood', 'CourtLines', 'Paint', 'CenterLogo', 'Apron', 'CourtText']) {
      if (!this.floorSrc[name]) warnOnce('mat:' + name, `court.glb: material "${name}" not found`);
    }
    if (!root.getObjectByName('Floor')) warnOnce('obj:Floor', 'court.glb: object "Floor" not found');
    this.scene.add(root);
    refl.hidden.push(root);
    this.court = root;
  }

  // (Re)build the floor materials for a material tier: 'phys' = clearcoat lacquer, 'std' = Lite.
  setFloorTier(tier) {
    if (tier === this.floorTier) return;
    this.floorTier = tier;
    const refl = this.gfx.reflection;
    const old = Object.values(this.floorMats);
    this.floorMats = {};
    for (const [name, src] of Object.entries(this.floorSrc)) {
      let m;
      if (name === 'Wood') m = makeCourtgloss(src, tier);
      else {
        const [rough] = FLOOR_PARTS[name] || [0.4];
        if (tier === 'std') m = copyInto(new THREE.MeshStandardMaterial(), src, { roughness: 0.32, metalness: 0, envMapIntensity: 1.0 });
        else m = toPhysical(src, { roughness: rough, metalness: 0, clearcoat: 1.0, clearcoatRoughness: 0.07, envMapIntensity: 0.8, specularIntensity: 0.5 });
        m.roughnessMap = null; m.metalnessMap = null;
      }
      refl.patchMaterial(m, name === 'Wood' ? 1 : (FLOOR_PARTS[name] || [0, 0.8])[1]);
      this.floorMats[name] = m;
      for (const [o, i] of this.floorMeshes[name] || []) {
        if (i < 0) o.material = m; else o.material[i] = m;
      }
    }
    for (const m of old) m.dispose();
    this.applyTeams();
  }

  // ------------------------------------------------------------------ arena bowl + screens
  buildArena(gltf) {
    if (!gltf) { this.buildFallbackArena(); return; }
    const root = gltf.scene;
    this.mergeSectors(root);
    const need = (name) => { if (!meshesWithMaterial(root, name).length) warnOnce('mat:' + name, `arena.glb: material "${name}" not found`); };
    ['TableLED', 'RibbonBoard', 'JumboScreen', 'Fixture'].forEach(need);
    this.ribbon.tex.repeat.x = 6;
    replaceMaterial(root, 'TableLED', () => emissiveScreen('TableLED', this.table.tex, 1.7));
    replaceMaterial(root, 'RibbonBoard', () => patchBowl(emissiveScreen('RibbonBoard', this.ribbon.tex, 1.9), { falloff: false, sight: true }));
    replaceMaterial(root, 'JumboScreen', () => emissiveScreen('JumboScreen', this.jumbo.tex, 1.5));
    const fixture = replaceMaterial(root, 'Fixture', (src) => {
      const m = src.clone();
      if (m.emissive && m.emissive.getHex() === 0) m.emissive.set(0xfff1dc);
      m.emissiveIntensity = 30; // HDR rig lenses (VIS §3.2): rig-shaped highlights, bloom, reflections
      return m;
    });
    if (fixture) this.lensColor.copy(fixture.emissive);
    // Stanchion-level LED band (lower-bowl front wall): live ad ribbon instead of J's static page
    const ads = replaceMaterial(root, 'WallLED', (src) => patchBowl(emissiveScreen('WallLED', this.ads.tex, Math.min(1.6, src.emissiveIntensity || 1.6)), { falloff: false, sight: true }));
    this.adsLive = !!ads;
    if (!ads) warnOnce('mat:WallLED', 'arena.glb: material "WallLED" not found — no courtside ad ribbon');
    for (const name of SELF_LIT) if (name !== 'WallLED' || !ads) replaceMaterial(root, name, (src) => patchBowl(src.clone(), { falloff: false, sight: true }));
    if (!root.getObjectByName('Jumbotron')) warnOnce('obj:Jumbotron', 'arena.glb: object "Jumbotron" not found');
    this.jumbotron = root.getObjectByName('Jumbotron') || null;
    this.bowlFromRoot(root);
    root.traverse((o) => {
      if (!o.isMesh) return;
      o.castShadow = false;
      o.receiveShadow = true;
      if (o.userData.probeCat === undefined) {
        const mats = [].concat(o.material);
        o.userData.probeCat = mats.some((m) => m && m.emissiveIntensity > 1 && !BOWL_MATS[m.name]) ? PROBE_CAT.emissive : PROBE_CAT.bowl;
      }
    });
    for (const o of root.children) {
      if (REFLECT_PARTS.test(o.name)) o.traverse((c) => c.layers.enable(LAYER_REFLECT));
      // GTAO (high) re-renders the scene for its G-buffer: the dark bowl gains nothing visible from
      // AO, so only the courtside furniture stays in that pass (saves a full bowl of draw calls).
      if (!/(CourtsideSeats|ScorersTable)/.test(o.name)) o.userData.noAO = true;
    }
    root.updateMatrixWorld(true);
    this.rigs = {};
    for (const name of RIG_LAYOUTS) {
      const g = root.getObjectByName(name);
      if (g) this.rigs[name] = { obj: g, lenses: this.collectLenses(g) };
    }
    if (!Object.keys(this.rigs).length) this.rigs.all = { obj: null, lenses: this.collectLenses(root) };
    this.ribbonPts = this.collectPoints(root, 'RibbonBoard', 3.0, 48);
    this.scene.add(root);
    this.arena = root;
  }

  // J's arena.glb splits the big parts into 16 azimuth sectors (S<k>_<Part>). Sightline Clear runs
  // per fragment here, so the sectors are only useful for frustum culling, and 16 sectors × several
  // materials cost ~290 draw calls per pass. Merge them back (Q<q>_<Part>, one mesh per part ×
  // material × group). The gameplay cameras see 3 of 4 quadrants at once, so quadrant culling saved
  // little: SECTOR_GROUPS = 1 (≈ 19 draws for the whole bowl; Lite budget ≤ 140 calls).
  mergeSectors(root) {
    root.updateMatrixWorld(true);
    const inv = new THREE.Matrix4().copy(root.matrixWorld).invert();
    const groups = new Map();
    const victims = [];
    for (const top of root.children) {
      const mm = /^S(\d+)_(.+)$/.exec(top.name || '');
      if (!mm) continue;
      const q = Math.floor((+mm[1] % 16) / (16 / SECTOR_GROUPS));
      victims.push(top);
      top.traverse((o) => {
        if (!o.isMesh || Array.isArray(o.material) || o.isSkinnedMesh || o.isInstancedMesh) return;
        const g = o.geometry;
        if (Object.keys(g.morphAttributes).length) return;
        const sig = Object.keys(g.attributes).sort().map((k) => k + g.attributes[k].itemSize).join(',') + (g.index ? '|i' : '|n');
        const key = `${q}|${mm[2]}|${o.material.uuid}|${sig}`;
        let e = groups.get(key);
        if (!e) groups.set(key, (e = { name: `Q${q}_${mm[2]}`, material: o.material, geos: [], src: [] }));
        e.geos.push(floatGeometry(g).applyMatrix4(new THREE.Matrix4().multiplyMatrices(inv, o.matrixWorld)));
        e.src.push(o);
      });
    }
    if (!victims.length) return;
    const made = new Map();
    for (const e of groups.values()) {
      const geo = e.geos.length === 1 ? e.geos[0] : mergeGeometries(e.geos, false);
      if (!geo) { warnOnce('arena:merge' + e.name, `arena: could not merge ${e.name}; keeping its sectors`); for (const o of e.src) o.userData.hhKeep = true; continue; }
      if (e.geos.length > 1) for (const gg of e.geos) gg.dispose();
      const m = new THREE.Mesh(geo, e.material);
      m.name = e.name;
      let grp = made.get(e.name);
      if (!grp) { grp = new THREE.Group(); grp.name = e.name; made.set(e.name, grp); }
      grp.add(m);
    }
    for (const top of victims) {
      let keep = false;
      top.traverse((o) => { if (o.userData.hhKeep) keep = true; });
      if (keep) { top.traverse((o) => { if (o.isMesh && !o.userData.hhKeep) o.visible = false; }); continue; }
      root.remove(top);
      top.traverse((o) => { if (o.isMesh) o.geometry.dispose(); });
    }
    for (const grp of made.values()) root.add(grp);
    this.sectorMerge = { sectors: victims.length, merged: groups.size };
  }

  // Bowl Falloff + Sightline Clear on every bowl material; each slot keeps a Standard and a Lambert
  // variant so Lite can swap to the cheaper model without a reload.
  bowlFromRoot(root) {
    const made = new Map();
    root.traverse((o) => {
      if (!o.isMesh) return;
      const arr = Array.isArray(o.material);
      [].concat(o.material).forEach((m, i) => {
        if (!m || !BOWL_MATS[m.name]) return;
        let v = made.get(m);
        if (!v) {
          const falloff = BOWL_MATS[m.name];
          const look = CHAIR_LOOK[m.name];
          const ring = look ? look.ring : 1;
          const std = patchBowl(copyInto(new THREE.MeshStandardMaterial(), m, { envMapIntensity: falloff === 'house' ? 0.6 : 0.12, roughness: m.roughness ?? 0.7 }), { falloff, sight: true, ring });
          const lam = patchBowl(copyInto(new THREE.MeshLambertMaterial(), m), { falloff, sight: true, ring });
          if (look) {
            std.color.set(look.color); lam.color.set(look.color);
            std.roughness = look.roughness; std.metalness = look.metalness; std.envMapIntensity = look.envMapIntensity;
          }
          v = { std, lam };
          made.set(m, v);
        }
        this.bowlSlots.push({ mesh: o, index: arr ? i : -1, std: v.std, lam: v.lam });
      });
    });
  }

  setBowlTier(tier) {
    if (tier === this.bowlTier) return;
    this.bowlTier = tier;
    // Lambert has no env/specular, so the unlit upper concrete needs a bigger lift to land in the
    // same −3…−4.5 EV band (probe B1, ESTIMATED)
    SHARED.uGeoUpLift.value = tier === 'lambert' ? 10 : 6.5;
    // and the courtside ring reads ~0.3 EV darker under Lambert at the END view (B1 ring 0.3–0.8 EV
    // below the court; Lite measured end 0.67–0.79 / side 0.43–0.46 at 16, 17 centres both)
    SHARED.uRingFill.value = tier === 'lambert' ? 17 : 16;
    for (const s of this.bowlSlots) {
      const m = tier === 'lambert' ? s.lam : s.std;
      if (s.index < 0) s.mesh.material = m; else s.mesh.material[s.index] = m;
    }
  }

  // Ribbon-board sample points (3 m clusters) for Rig Glints: from the gameplay cameras the rig
  // lenses mirror onto the floor beyond the near sideline, while the far ribbon LEDs mirror onto
  // mid-court, which is the bright streak a lacquered floor shows at broadcast angles.
  collectPoints(root, material, grid, max) {
    const buckets = new Map();
    for (const o of meshesWithMaterial(root, material)) {
      const pos = o.geometry.attributes.position;
      if (!pos) continue;
      const step = Math.max(1, Math.floor(pos.count / 20000));
      for (let i = 0; i < pos.count; i += step) {
        _v.fromBufferAttribute(pos, i).applyMatrix4(o.matrixWorld);
        const key = `${Math.round(_v.x / grid)},${Math.round(_v.y / grid)},${Math.round(_v.z / grid)}`;
        let b = buckets.get(key);
        if (!b) buckets.set(key, (b = { x: 0, y: 0, z: 0, n: 0 }));
        b.x += _v.x; b.y += _v.y; b.z += _v.z; b.n++;
      }
    }
    const list = [...buckets.values()].map((b) => new THREE.Vector3(b.x / b.n, b.y / b.n, b.z / b.n)).filter((v) => v.y > 2);
    if (list.length <= max) return list;
    const out = [];
    for (let i = 0; i < max; i++) out.push(list[Math.floor((i * list.length) / max)]);
    return out;
  }

  // Mean colour of the ribbon canvas (8×1 downsample, refreshed twice a second).
  ribbonMean(now) {
    if (this._ribbonAt && now - this._ribbonAt < 500) return this.ribbonColor;
    this._ribbonAt = now;
    this.ribbonColor = this.ribbonColor || new THREE.Color(0.6, 0.3, 0.1);
    try {
      if (!this._rc) { this._rc = document.createElement('canvas'); this._rc.width = 8; this._rc.height = 1; this._rg = this._rc.getContext('2d', { willReadFrequently: true }); }
      this._rg.drawImage(this.ribbon.c, 0, 0, 8, 1);
      const d = this._rg.getImageData(0, 0, 8, 1).data;
      let r = 0, g = 0, b = 0;
      for (let i = 0; i < 32; i += 4) { r += d[i]; g += d[i + 1]; b += d[i + 2]; }
      this.ribbonColor.setRGB(r / 2040, g / 2040, b / 2040, THREE.SRGBColorSpace);
    } catch { /* canvas unavailable: keep the last colour */ }
    return this.ribbonColor;
  }

  // Fixture lens centres for Rig Glints: cluster the Fixture vertices on a 1.2 m grid.
  collectLenses(root) {
    const lenses = [];
    const buckets = new Map();
    for (const o of meshesWithMaterial(root, 'Fixture')) {
      const pos = o.geometry.attributes.position;
      if (!pos) continue;
      const step = Math.max(1, Math.floor(pos.count / 20000));
      for (let i = 0; i < pos.count; i += step) {
        _v.fromBufferAttribute(pos, i).applyMatrix4(o.matrixWorld);
        const key = `${Math.round(_v.x / 1.2)},${Math.round(_v.y / 1.2)},${Math.round(_v.z / 1.2)}`;
        let b = buckets.get(key);
        if (!b) buckets.set(key, (b = { x: 0, y: 0, z: 0, n: 0 }));
        b.x += _v.x; b.y += _v.y; b.z += _v.z; b.n++;
      }
    }
    const list = [...buckets.values()].filter((b) => b.n > 0).map((b) => new THREE.Vector3(b.x / b.n, b.y / b.n, b.z / b.n));
    // only lenses whose mirror image can land on the court matter; keep the 32 nearest the centre
    list.sort((a, b) => (a.x * a.x + a.z * a.z) - (b.x * b.x + b.z * b.z));
    lenses.push(...list.slice(0, 32));
    if (!lenses.length) {
      for (const z of [-7, 7]) for (let i = 0; i < 6; i++) lenses.push(new THREE.Vector3(-12.5 + i * 5, 19, z));
    }
    return lenses;
  }

  // Rig Signature: show the home team's layout only; IBL follows (gfx keeps layout 1 on Lite).
  applyRig() {
    const names = Object.keys(this.rigs || {});
    if (!names.length) return;
    if (this.rigs.all) { this.lenses = this.rigs.all.lenses; return; }
    let want = RIG_LAYOUTS[((this.teams[0] | 0) % 4 + 4) % 4];
    if (!this.rigs[want]) want = this.rigs.Rig_Rails ? 'Rig_Rails' : names[0];
    for (const [n, r] of Object.entries(this.rigs)) r.obj.visible = n === want;
    this.rigLayout = want;
    this.lenses = this.rigs[want].lenses;
    if (this.gfx.setEnvLayout) this.gfx.setEnvLayout(RIG_LAYOUTS.indexOf(want));
  }

  buildFallbackArena() {
    const g = new THREE.Group();
    const seatSrc = new THREE.MeshStandardMaterial({ name: 'Seat', color: 0x1c1f27, roughness: 0.85 });
    const lower = new THREE.Mesh(new THREE.CylinderGeometry(34, 20, 9, 64, 1, true), seatSrc);
    lower.scale.z = 0.72; lower.position.y = 4.4; seatSrc.side = THREE.BackSide; g.add(lower);
    const upper = new THREE.Mesh(new THREE.CylinderGeometry(46, 36, 14, 64, 1, true), seatSrc);
    upper.scale.z = 0.72; upper.position.y = 15; g.add(upper);
    this.ribbon.tex.repeat.x = 6;
    const ribbon = new THREE.Mesh(new THREE.CylinderGeometry(35.5, 35.5, 1.0, 96, 1, true), emissiveScreen('RibbonBoard', this.ribbon.tex, 1.9));
    ribbon.material.side = THREE.BackSide; ribbon.scale.z = 0.72; ribbon.position.y = 9.3; g.add(ribbon);
    const jumbo = new THREE.Group(); jumbo.name = 'Jumbotron';
    jumbo.add(new THREE.Mesh(new THREE.BoxGeometry(6.4, 3.8, 6.4), new THREE.MeshStandardMaterial({ name: 'JumboFrame', color: 0x0c0e13, roughness: 0.5, metalness: 0.4 })));
    const scr = emissiveScreen('JumboScreen', this.jumbo.tex, 1.5);
    for (let i = 0; i < 4; i++) {
      const p = new THREE.Mesh(new THREE.PlaneGeometry(6.0, 3.4), scr);
      const a = (i * Math.PI) / 2;
      p.rotation.y = a; p.position.set(Math.sin(a) * 3.21, 0, Math.cos(a) * 3.21);
      // plane UVs are v-up; our canvas textures use flipY=false (glTF convention) → flip v
      const uv = p.geometry.attributes.uv; for (let k = 0; k < uv.count; k++) uv.setY(k, 1 - uv.getY(k));
      jumbo.add(p);
    }
    jumbo.position.set(0, 15, 0); g.add(jumbo);
    jumbo.traverse((c) => c.layers.enable(LAYER_REFLECT));
    this.jumbotron = jumbo;
    const table = new THREE.Mesh(new THREE.BoxGeometry(9, 0.8, 0.7), new THREE.MeshStandardMaterial({ color: 0x0b0c10 }));
    table.position.set(0, 0.4, 9.2); g.add(table);
    const front = new THREE.Mesh(new THREE.PlaneGeometry(8.8, 0.6), emissiveScreen('TableLED', this.table.tex, 1.7));
    const fuv = front.geometry.attributes.uv; for (let k = 0; k < fuv.count; k++) fuv.setY(k, 1 - fuv.getY(k));
    front.position.set(0, 0.42, 8.84); front.rotation.y = Math.PI; g.add(front);
    this.bowlFromRoot(g);
    g.traverse((o) => { if (o.isMesh && o.userData.probeCat === undefined) o.userData.probeCat = PROBE_CAT.bowl; });
    const lenses = [];
    for (const z of [-7, 7]) for (let i = 0; i < 6; i++) lenses.push(new THREE.Vector3(-12.5 + i * 5, 19, z));
    this.rigs = { all: { obj: null, lenses } };
    this.scene.add(g);
    this.arena = g;
  }

  // ------------------------------------------------------------------ hoops
  buildHoops(gltf) {
    this.hoops = [];
    if (!gltf) return;
    const base = gltf.scene;
    for (const name of ['Backboard', 'Rim', 'Net', 'ShotClockFace', 'BaseLED']) {
      if (!base.getObjectByName(name) && !meshesWithMaterial(base, name).length) warnOnce('hoop:' + name, `hoop.glb: "${name}" not found`);
    }
    // Stanchion tone-down (VIS §3.7): dark matte padding, modest LED.
    this.padMat = replaceMaterial(base, 'Pad', (src) => toPhysical(src, { roughness: 0.85, sheen: 0.15, sheenRoughness: 0.8 }));
    this.ledMat = replaceMaterial(base, 'BaseLED', (src) => {
      const m = new THREE.MeshStandardMaterial({ color: 0x000000, emissive: BRAND, emissiveIntensity: 0.9, emissiveMap: src.emissiveMap || src.map || null, roughness: 0.4 });
      m.name = 'BaseLED'; return m;
    });
    replaceMaterial(base, 'ShotClockFace', () => emissiveScreen('ShotClockFace', this.shotClock.tex, 1.8));
    replaceMaterial(base, 'Glass', (src) => {
      const m = toPhysical(src, { roughness: 0.04, metalness: 0, transparent: true, depthWrite: false, envMapIntensity: 1.6, clearcoat: 1, clearcoatRoughness: 0.02 });
      m.opacity = Math.min(src.opacity ?? 0.3, 0.35);
      return m;
    });
    for (const side of [1, -1]) {
      const h = side === 1 ? base : base.clone(true);
      h.position.set(side * K.RIM.X, 0, 0);
      h.rotation.y = side === 1 ? 0 : Math.PI;
      h.traverse((o) => {
        o.layers.enable(LAYER_REFLECT);
        if (!o.isMesh) return;
        const mats = [].concat(o.material);
        const glass = mats.some((m) => m && m.name === 'Glass');
        o.castShadow = !glass;
        o.receiveShadow = true;
        o.userData.probeCat = PROBE_CAT.prop;
        if (glass) o.renderOrder = 2;
      });
      this.scene.add(h);
      const rim = h.getObjectByName('Rim');
      let net = null;
      const netRoot = h.getObjectByName('Net');
      if (netRoot) netRoot.traverse((o) => { if (!net && o.isMesh && o.morphTargetDictionary) net = o; });
      if (netRoot && !net) warnOnce('net:morph', 'hoop.glb: Net has no morph targets (swish/sway) — net animation disabled');
      const dict = net ? net.morphTargetDictionary : {};
      if (net && dict.swish === undefined) warnOnce('net:swish', 'hoop.glb: Net morph "swish" missing');
      if (net && dict.sway === undefined) warnOnce('net:sway', 'hoop.glb: Net morph "sway" missing');
      this.hoops.push({
        side, root: h, rim, rimBase: rim ? rim.rotation.z : 0, net, swishIdx: dict.swish, swayIdx: dict.sway,
        swishT: -1, swayT: -1, swayAmp: 0, bend: 0, bendVel: 0, bendHold: 0,
      });
    }
  }

  hoopAt(hx) {
    const s = Math.sign(hx || 0) || 1;
    return this.hoops.find((h) => h.side === s) || null;
  }

  // ------------------------------------------------------------------ Backboard glare (Wave 2)
  // The glass alone reads as a flat grey card from the END view. One additive quad per board, just
  // in front of the court-facing face (1 draw call for both): a glossy reflection of the actual rig
  // lenses (Schlick-weighted, so it flares when the camera is low or off-axis), a broad sheen of the
  // lit roof that follows the reflection vector, two soft diagonal streaks that slide with the view
  // (parallax sells the glass) and a thin catch-light on the polished edges. Hidden with its hoop.
  buildGlare() {
    this.glare = null;
    const quads = [];
    for (const h of this.hoops) {
      let glass = null;
      h.root.traverse((o) => { if (!glass && o.isMesh && [].concat(o.material).some((m) => m && m.name === 'Glass')) glass = o; });
      if (!glass) continue;
      h.root.updateMatrixWorld(true);
      const box = new THREE.Box3().setFromObject(glass);
      if (box.isEmpty()) continue;
      // court-facing face: the side of the thin glass slab nearer x = 0
      const fx = h.side > 0 ? box.min.x - 0.006 : box.max.x + 0.006;
      quads.push({ side: h.side, fx, y0: box.min.y, y1: box.max.y, z0: box.min.z, z1: box.max.z });
    }
    if (!quads.length) { warnOnce('hoop:glare', 'hoop.glb: no Glass mesh — backboard glare disabled'); return; }
    const pos = [], uv = [], sideA = [], idx = [];
    quads.forEach((q, k) => {
      // u runs left→right as seen from the court, v bottom→top
      const zs = q.side > 0 ? [q.z0, q.z1] : [q.z1, q.z0];
      pos.push(q.fx, q.y0, zs[0], q.fx, q.y0, zs[1], q.fx, q.y1, zs[1], q.fx, q.y1, zs[0]);
      uv.push(0, 0, 1, 0, 1, 1, 0, 1);
      for (let i = 0; i < 4; i++) sideA.push(q.side);
      const b = k * 4;
      idx.push(b, b + 1, b + 2, b, b + 2, b + 3);
    });
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    geo.setAttribute('aSide', new THREE.Float32BufferAttribute(sideA, 1));
    geo.setIndex(idx);
    const q0 = quads[0];
    const MAXL = 32;
    const mat = new THREE.ShaderMaterial({
      uniforms: {
        uLens: { value: Array.from({ length: MAXL }, () => new THREE.Vector3()) }, uLensN: { value: 0 },
        uLensCol: { value: new THREE.Color(0xfff1dc) }, uVis: { value: new THREE.Vector2(1, 1) }, uOff: { value: 0 },
        uSize: { value: new THREE.Vector2(Math.abs(q0.z1 - q0.z0), q0.y1 - q0.y0) }, uGain: { value: 1 },
      },
      vertexShader: /* glsl */`
attribute float aSide;
varying vec2 vUv;
varying vec3 vW;
varying float vSide;
void main() {
  vUv = uv; vSide = aSide;
  vec4 w = modelMatrix * vec4( position, 1.0 );
  vW = w.xyz;
  gl_Position = projectionMatrix * viewMatrix * w;
}`,
      fragmentShader: /* glsl */`
#define MAXL ${MAXL}
uniform vec3 uLens[ MAXL ];
uniform int uLensN;
uniform vec3 uLensCol;
uniform vec2 uVis;
uniform float uOff;
uniform vec2 uSize;
uniform float uGain;
varying vec2 vUv;
varying vec3 vW;
varying float vSide;
void main() {
  if ( uOff > 0.5 || ( vSide > 0.0 ? uVis.x : uVis.y ) < 0.5 ) discard;
  vec3 n = vec3( -vSide, 0.0, 0.0 );                 // the court-facing normal
  vec3 v = normalize( vW - cameraPosition );
  float ndv = clamp( -dot( v, n ), 0.0, 1.0 );
  vec3 r = reflect( v, n );
  float F = 0.04 + 0.96 * pow( max( 1.0 - ndv, 0.0 ), 5.0 );
  // glossy rig reflection (polished glass: ~3° lobe) + a wide halo (~12°)
  float spec = 0.0;
  for ( int i = 0; i < MAXL; i++ ) {
    if ( i >= uLensN ) break;
    float c = dot( r, normalize( uLens[ i ] - vW ) );
    spec += exp( ( c - 1.0 ) * 700.0 ) + 0.04 * exp( ( c - 1.0 ) * 45.0 );
  }
  // lit roof seen in the glass: grows as the reflection turns up toward the rig
  float roof = smoothstep( -0.45, 0.6, r.y );
  // two soft diagonal streaks, shifted by the reflection vector so they slide with the camera
  float d = vUv.x * 0.85 + vUv.y * 0.6 + r.z * vSide * 0.45 + r.y * 0.3;
  // (squares written out: pow() of a negative base is undefined in GLSL and NaNs bloom to black)
  float a1 = ( fract( d * 1.15 + 0.15 ) - 0.5 ) * 6.5, a2 = ( fract( d * 2.3 + 0.62 ) - 0.5 ) * 15.0;
  float s1 = exp( -a1 * a1 );
  float s2 = exp( -a2 * a2 );
  float streak = s1 * 0.55 + s2 * 0.3;
  // catch-light on the polished edges (≈ 2 cm), brightest along the top
  vec2 m = min( vUv, 1.0 - vUv ) * uSize;
  float e = min( m.x, m.y );
  float edge = ( 1.0 - smoothstep( 0.0, 0.022, e ) ) * ( 0.55 + 0.45 * vUv.y );
  float sheen = mix( 0.25, 1.0, F / 0.25 );
  // top corners pick up the rig spill a little more than the middle of the pane
  float corner = smoothstep( 0.55, 1.0, vUv.y ) * ( 1.0 - smoothstep( 0.0, 0.35, min( vUv.x, 1.0 - vUv.x ) ) );
  vec3 c = uLensCol * ( spec * 30.0 * F * 0.6 + ( roof * 0.05 + streak * 0.16 + corner * 0.06 ) * sheen + edge * 0.3 ) * uGain;
  gl_FragColor = vec4( c, 1.0 );
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`,
      transparent: true, depthWrite: false, depthTest: true, blending: THREE.AdditiveBlending, fog: false, side: THREE.DoubleSide,
    });
    mat.name = 'BackboardGlare';
    const mesh = new THREE.Mesh(geo, mat);
    mesh.name = 'BackboardGlare';
    mesh.renderOrder = 3;
    mesh.frustumCulled = false;
    mesh.castShadow = false; mesh.receiveShadow = false;
    mesh.userData = { noAO: true, probeMaskSelf: (on) => { mat.uniforms.uOff.value = on ? 1 : 0; } };
    this.scene.add(mesh);
    this.gfx.reflection.hidden.push(mesh);
    this.glare = mesh;
  }

  updateGlare(camera) {
    const g = this.glare;
    if (!g) return;
    const u = g.material.uniforms;
    const L = this.lenses || [];
    const n = Math.min(L.length, u.uLens.value.length);
    for (let i = 0; i < n; i++) u.uLens.value[i].copy(L[i]);
    u.uLensN.value = n;
    u.uLensCol.value.copy(this.lensColor);
    const vis = (s) => { const h = this.hoopAt(s); return h && h.root.visible ? 1 : 0; };
    u.uVis.value.set(vis(1), vis(-1));
  }

  // ------------------------------------------------------------------ ball
  buildBall(gltf) {
    let ball = null;
    if (gltf) {
      ball = gltf.scene.getObjectByName('Ball') || gltf.scene;
      if (!gltf.scene.getObjectByName('Ball')) warnOnce('obj:Ball', 'ball.glb: object "Ball" not found, using scene root');
      if (ball.parent) ball.parent.remove(ball);
      ball.position.set(0, 0, 0);
    } else {
      ball = new THREE.Mesh(new THREE.SphereGeometry(K.BALL_R, 32, 20), new THREE.MeshStandardMaterial({ color: 0xc8541c, roughness: 0.75 }));
    }
    const holder = new THREE.Group();
    holder.add(ball);
    holder.traverse((o) => { o.layers.enable(LAYER_REFLECT); if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; o.userData.probeCat = PROBE_CAT.prop; } });
    this.scene.add(holder);
    this.ball = holder;
  }

  // ------------------------------------------------------------------ Rig Shadows + Rig Glints
  buildDecals() {
    this.shadows = floorQuads(10 * 7 + 4, 'shadow');
    this.shadows.name = 'RigShadows';
    this.shadows.position.y = 0.004;
    this.glints = floorQuads(32 + 48, 'glint');
    this.glints.name = 'RigGlints';
    this.glints.position.y = 0.006;
    this.glints.renderOrder = 2;
    this.scene.add(this.shadows, this.glints);
    this.gfx.reflection.hidden.push(this.shadows, this.glints);
  }

  // Contract v3: bodies = [{ x, y, z, facing, side, feet: [{x,y,z},{x,y,z}] }] in rendered space.
  updateContacts(bodies) {
    this.contactsAt = performance.now();
    this.contactBodies = Array.isArray(bodies) ? bodies : [];
  }

  // Fallback while main.js doesn't call updateContacts: read the rendered player roots and their
  // foot bones straight from the scene graph.
  scanBodies() {
    const out = this.contactBodies = [];
    for (const o of this.scene.children) {
      if (!o.visible || !o.name || !o.name.startsWith('player-')) continue;
      let ref = o.userData.hhFeet;
      if (!ref || !ref[0] || !ref[0].parent) ref = o.userData.hhFeet = [o.getObjectByName('foot_l'), o.getObjectByName('foot_r')];
      const feet = [];
      for (const f of ref) if (f) { f.getWorldPosition(_v); feet.push({ x: _v.x, y: _v.y, z: _v.z }); }
      _e.setFromQuaternion(o.quaternion, 'YXZ');
      out.push({ x: o.position.x, y: o.position.y, z: o.position.z, facing: _e.y, feet });
    }
    return out;
  }

  updateShadows() {
    const bodies = performance.now() - this.contactsAt < 250 ? this.contactBodies : this.scanBodies();
    const im = this.shadows;
    const lite = this.cfg.shadow === 0;
    const rigA = lite ? 0.12 : 0.10;
    let n = 0;
    const put = (x, z, yaw, sx, sz, a) => {
      if (a <= 0.004 || n >= im.instanceMatrix.count) return;
      _q.setFromAxisAngle(UP, yaw);
      im.setMatrixAt(n, _m4.compose(_p.set(x, 0, z), _q, _s.set(sx, 1, sz)));
      im.setColorAt(n, _c.setRGB(a, 0, 0));
      n++;
    };
    for (const b of bodies) {
      const ry = Math.max(0, +b.y || 0);
      const f = +b.facing || 0;
      const grow = 1 + 0.4 * ry;
      // contact pool, long axis = facing (three: facing yaw about +y; local +z forward)
      put(b.x, b.z, f, 0.60 * grow, 0.80 * grow, 0.40 * (1 - ss(0, 1.2, ry)));
      for (const ft of b.feet || []) put(ft.x, ft.z, 0, 0.32, 0.32, 0.35 * (1 - ss(0, 0.30, Math.max(0, ft.y - 0.08))));
      // soft blobs cast away from the 4 rig quadrants
      const ra = rigA * (1 - ss(0, 2.0, ry));
      for (const [dx, dz] of [[1, 1], [1, -1], [-1, 1], [-1, -1]]) {
        put(b.x + dx * 0.318, b.z + dz * 0.318, Math.atan2(dx, dz), 0.7, 1.5, ra);
      }
    }
    const ball = this.ball;
    if (ball && ball.visible) {
      const y = Math.max(0, ball.position.y - K.BALL_R);
      const r = 2 * (0.18 + 0.05 * y);
      put(ball.position.x, ball.position.z, 0, r, r, 0.45 * (1 - ss(0, 3, y)));
    }
    im.count = n;
    im.instanceMatrix.needsUpdate = true;
    if (im.instanceColor) im.instanceColor.needsUpdate = true;
  }

  // Rig Glints (VIS §3.4): where each lens' mirror image lands on the floor, an additive streak
  // stretched along the view direction, Schlick-weighted so it brightens toward grazing.
  // Wave 2 fix (Lite "orange halos"): from the END view the overhead lenses mirror onto the floor a
  // few metres in front of the camera, i.e. right around the ball handler, and the wide warm blobs
  // read as halos around players. A real lacquer reflection there is a small, faint near-normal
  // highlight that a body standing on it hides. So: lens glints are small and fade out toward
  // normal incidence, every glint is hidden within ~0.6–1.3 m of a body (the player covers its
  // mirror path), and the ribbon glints take a desaturated, dimmer share of the board colour.
  updateGlints(camera) {
    const im = this.glints;
    if (!this.cfg.glints || (!this.lenses.length && !(this.ribbonPts || []).length)) { im.count = 0; im.visible = false; return; }
    im.visible = true;
    camera.getWorldPosition(_cam);
    if (_cam.y < 0.3) { im.count = 0; return; }
    const reflOn = this.gfx.reflection.enabled;
    const half = reflOn ? 0.5 : 1;
    const [hx, hz] = COURT_HALF;
    const max = im.instanceMatrix.count;
    const bodies = this.contactBodies || [];
    let n = 0;
    const put = (L, col, emis, widthM, baseLen) => {
      if (n >= max) return;
      const t = _cam.y / (_cam.y + L.y);
      const px = _cam.x + (L.x - _cam.x) * t, pz = _cam.z + (L.z - _cam.z) * t;
      const out = Math.max(Math.abs(px) - hx, Math.abs(pz) - hz, 0);
      let fade = 1 - ss(0, 1, out);
      for (const b of bodies) {
        if (fade <= 0) break;
        fade *= glintOcclusion(px - (+b.x || 0), pz - (+b.z || 0));
      }
      if (fade <= 0.01) return;
      const dx = px - _cam.x, dz = pz - _cam.z;
      const dist = Math.hypot(dx, _cam.y, dz);
      const ndv = _cam.y / dist;
      const schlick = (0.04 + 0.96 * Math.pow(1 - ndv, 5)) / 0.04;
      const len = baseLen * (1 + 2.5 * (1 - ndv));
      _q.setFromAxisAngle(UP, Math.atan2(dx, dz));
      im.setMatrixAt(n, _m4.compose(_p.set(px, 0, pz), _q, _s.set(widthM * 2, 1, len * 2)));
      // VIS §3.4: emitter × 0.10 × schlick/F0 × 0.35, Schlick gain capped at 3 (no bloom on Lite);
      // near-normal glints (the ones that land beside the camera's own players) keep 15%
      const k = half * emis * 0.10 * 0.35 * Math.min(schlick, 3) * fade * 0.6 * glintGrazing(ndv);
      im.setColorAt(n, _c.copy(col).multiplyScalar(k));
      n++;
    };
    for (const L of this.lenses) put(L, this.lensColor, 30, 0.13, 0.42);
    if (this.ribbonPts && this.ribbonPts.length) {
      const rc = this.ribbonMean(performance.now());
      // lacquer reflects the board, but the board mean is a saturated team/brand colour: keep the
      // hue, halve the chroma and the level so it reads as a sheen, not a coloured pool
      _rc.copy(rc); const l = _rc.r * 0.2126 + _rc.g * 0.7152 + _rc.b * 0.0722;
      _rc.lerp(_c.setScalar(l), 0.5).multiplyScalar(0.6);
      for (const L of this.ribbonPts) put(L, _rc, 1.9 * 6, 0.55, 1.1);
    }
    im.count = n;
    im.instanceMatrix.needsUpdate = true;
    if (im.instanceColor) im.instanceColor.needsUpdate = true;
  }

  // ------------------------------------------------------------------ Sightline Clear (R13)
  // cull = cams.nearCull ({x, z, d}) or the legacy cams.nearCullZ (null = the camera layer wants the
  // full bowl, e.g. replays and scenes). yaw = cams.sightYaw (0 = looking −z, +90° = looking +x).
  // Besides the bowl/fan sightline, the end view hides the hoop the camera has trailed past (its
  // stanchion, board and rim would sit between the camera and the play on a deep inbound).
  setSightline(cull, yaw) {
    this.sightExplicit = true;
    this.gfx.sightline = cull !== null && cull !== undefined;
    this.sightYaw = yaw || 0;
  }

  // Hoop of side s is hidden while Sightline Clear is on, the camera is a low end-view camera on the
  // court's long axis band (|z| < 9.5, y < 9: never the lobby orbit or a scene crane), at least as
  // deep as that rim (|x| ≥ RIM.X − 0.6 on its end) and looking away from it.
  updateHoopSight() {
    const cam = this.gfx.camera;
    const on = this.sightExplicit && this.gfx.sightline && cam && Math.abs(cam.position.z) < 9.5 && cam.position.y < 9;
    const fx = Math.sin(this.sightYaw || 0);
    for (const h of this.hoops) {
      const behind = !!on && cam.position.x * h.side > K.RIM.X - 0.6 && fx * h.side < -0.3;
      if (h.root.visible === behind) h.root.visible = !behind;
      h.sightHidden = behind;
    }
  }

  // ------------------------------------------------------------------ presets
  onPreset(c) {
    this.cfg = c;
    this.setFloorTier(c.matTier === 'std' ? 'std' : 'phys');
    this.setBowlTier(c.bowlMat === 'lambert' ? 'lambert' : 'standard');
    // Rig Glints: Lite always; Low adds them on top of its quarter-res mirror (VIS §3.4)
    this.glints.visible = !!c.glints;
  }

  // ------------------------------------------------------------------ team dressing
  setTeams(teams) {
    if (!teams || (teams[0] === this.teams[0] && teams[1] === this.teams[1])) return;
    this.teams = [teams[0], teams[1]];
    this.applyTeams();
  }

  applyTeams() {
    const home = teamOf(this.teams[0]);
    if (this.floorMats.Paint) this.floorMats.Paint.color.copy(colorFrom(home.court || home.primary));
    if (this.floorMats.Apron) this.floorMats.Apron.color.copy(colorFrom(home.primary)).multiplyScalar(0.55);
    if (this.padMat) this.padMat.color.copy(colorFrom(home.primary)).multiplyScalar(0.6);
    this.applyRig();
    this.ribbon.key = ''; this.table.key = ''; this.jumbo.key = '';
  }

  // ------------------------------------------------------------------ events (already delayed to match interpolation)
  onEvent(e, lookup) {
    switch (e.k) {
      case 'score': {
        const h = this.hoopAt(e.hx);
        if (h) {
          h.swishT = 0;
          if (e.kind === 'dunk' || e.kind === 'alleyoop') { h.bendHold = 0.28; h.bendVel = 0; }
          else if (!e.swish) { h.swayT = 0; h.swayAmp = 0.5; }
        }
        const t = teamOf(this.teams[e.team]);
        this.ledColor.copy(colorFrom(t.primary)); this.ledFlash = 2.6;
        const label = e.kind === 'dunk' || e.kind === 'alleyoop' ? `${t.short} SLAM!` : e.pts === 3 ? `${t.short} THREE!` : `${t.short} +${e.pts}`;
        this.ribbon.trigger(e.team, label);
        this.table.trigger(e.team, label);
        this.ads.trigger(e.team, label);
        this.jumbo.flash = 2;
        if (e.by && lookup) {
          const info = lookup.info(e.by);
          if (info) {
            // Stats arrive up to ~1 s after the score event: show at least points-before + this
            // basket, and keep reading the live total so later stats messages show through.
            const id = e.by;
            const floor = Number.isFinite(e.ptsBefore) ? e.ptsBefore + (+e.pts || 0) : lookup.pts(id);
            this.jumbo.lastScorer = { name: info.name, number: info.number, team: info.side ?? e.team, get pts() { return Math.max(lookup.pts(id), floor); } };
          }
        }
        break;
      }
      case 'rim': {
        const h = this.hoopAt(e.hx ?? this.ball.position.x);
        if (h) { h.swayT = 0; h.swayAmp = clamp((e.v || 3) / 6, 0.25, 1); h.bendVel += clamp((e.v || 3) * 0.25, 0.3, 1.6); }
        break;
      }
      case 'board': {
        const h = this.hoopAt(e.hx ?? this.ball.position.x);
        if (h) { h.swayT = 0; h.swayAmp = 0.3; }
        break;
      }
      case 'final': this.ledColor.copy(colorFrom(teamOf(this.teams[e.winner ?? 0]).primary)); this.ledFlash = 6; break;
    }
  }

  // Visual-only effects for instant replays.
  replayEffect(e) {
    if (e.k === 'score' || e.k === 'rim' || e.k === 'board') {
      const h = this.hoopAt(e.hx ?? this.ball.position.x);
      if (!h) return;
      if (e.k === 'score') { h.swishT = 0; if (e.kind === 'dunk' || e.kind === 'alleyoop') { h.bendHold = 0.28; h.bendVel = 0; } }
      else { h.swayT = 0; h.swayAmp = 0.5; h.bendVel += 0.6; }
    }
  }

  // ------------------------------------------------------------------ per frame
  update(dt, animDt, now, snap, offense) {
    for (const h of this.hoops) this.updateHoop(h, animDt);
    // LEDs: modest idle glow, team-colour pulse after scores
    if (this.ledMat) {
      if (this.ledFlash > 0) {
        this.ledFlash -= dt;
        const k = clamp(this.ledFlash / 2.6, 0, 1);
        this.ledMat.emissive.copy(this.ledColor);
        this.ledMat.emissiveIntensity = 0.9 + (2.5 + 2 * Math.abs(Math.sin(now * 0.012))) * k;
      } else {
        this.ledMat.emissive.copy(BRAND);
        this.ledMat.emissiveIntensity = 0.9 + 0.1 * Math.sin(now * 0.002);
      }
    }
    if (this.jumbo.flash > 0) this.jumbo.flash -= dt;
    this.ribbon.update(dt, 0.012);
    this.table.update(dt, 0.03);
    if (this.adsLive) { this.ads.update(dt); this.ads.draw(this.teams, now); }
    if (snap) {
      this.jumbo.draw(snap, this.teams, now);
      this.ribbon.draw(snap, this.teams, now, offense);
      this.table.draw(snap, this.teams, now, offense);
      this.shotClock.draw(snap);
    }
    // Replay Lens fallback (R16): main.js drives gfx.setLook from the presentation layer; until it
    // does, follow the jumbotron REPLAY flag.
    if (this.jumbo.replay !== this.lastReplay) {
      this.lastReplay = this.jumbo.replay;
      if (!this.gfx.look.external) this.gfx.setLook(this.jumbo.replay ? 'replay' : 'game', { auto: true });
    }
    if (!this.sightExplicit) this.gfx.sightline = true;
    this.updateHoopSight();
    this.updateShadows();
  }

  updateHoop(h, dt) {
    // rim: hold bent while the dunker hangs, then a damped spring back (also driven by rim hits)
    if (h.bendHold > 0) {
      h.bendHold -= dt;
      h.bend += (0.2 - h.bend) * Math.min(1, dt * 30);
      h.bendVel = 0;
    } else {
      const acc = -320 * h.bend - 9 * h.bendVel;
      h.bendVel += acc * dt;
      h.bend += h.bendVel * dt;
    }
    h.bend = clamp(h.bend, -0.12, 0.3);
    if (h.rim) h.rim.rotation.z = h.rimBase + h.bend;
    if (!h.net) return;
    const inf = h.net.morphTargetInfluences;
    if (h.swishIdx !== undefined) {
      let v = 0;
      if (h.swishT >= 0) {
        h.swishT += dt;
        const t = h.swishT;
        v = t < 0.09 ? t / 0.09 : Math.exp(-(t - 0.09) * 4.2) * (1 + 0.18 * Math.sin((t - 0.09) * 26));
        if (t > 1.6) { h.swishT = -1; v = 0; }
      }
      inf[h.swishIdx] = clamp(v, 0, 1.1);
    }
    if (h.swayIdx !== undefined) {
      let v = 0;
      if (h.swayT >= 0) {
        h.swayT += dt;
        const t = h.swayT;
        v = h.swayAmp * Math.sin(t * 13) * Math.exp(-t * 2.8);
        if (t > 2) { h.swayT = -1; v = 0; }
      }
      inf[h.swayIdx] = v;
    }
  }
}
