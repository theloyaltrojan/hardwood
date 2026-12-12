// Material helpers shared by the arena, crowd and player builders, plus the v3 shading chunks:
// Bowl Falloff (bright court, dark bowl), Sightline Clear (nothing may cover the court from the
// gameplay camera), Courtgloss floor and the probe/mask materials used by the visual tests.
import * as THREE from 'three';

// NaN-safe tangent frames. The player and arena glTFs ship tangents, so three builds the normal-map
// frame as mat3( normalize( vTangent ), normalize( vBitangent ), normal ). The interpolated tangent
// can pass through zero inside a triangle (UV islands mirrored across a seam, degenerate UVs at the
// wristbands, fingers and ears), and normalize(0) is NaN on the GPU. A handful of NaN skin pixels in
// the HDR buffer is enough: the bloom mip chain spreads them over the whole frame and the Finish
// pass writes an all-black frame (the intermittent one-frame black flicker, seen whenever such a
// pixel rasterised: 10–22 black frames a minute on high). The derivative path (no tangents) has the
// same hole: getTangentFrame only guards det == 0, and a flushed denormal det gives inversesqrt(0) =
// inf. Fix both at the chunk level so every lit material is covered: a degenerate tangent or
// bitangent drops out of the frame (the normal map's z term keeps the result on the surface normal),
// and the final normalize falls back to the interpolated normal when the mapped vector is ~0.
const NAN_SAFE_NORMALS = [
  ['normalmap_pars_fragment', 'float scale = ( det == 0.0 ) ? 0.0 : inversesqrt( det );', 'float scale = ( det > 1e-20 ) ? inversesqrt( det ) : 0.0;'],
  ['normalmap_pars_fragment', '#ifdef USE_NORMALMAP\n', `vec3 hhSafeNormalize( vec3 v, vec3 fallback ) {
	float l = dot( v, v );
	return l > 1e-16 ? v * inversesqrt( l ) : fallback;
}

#ifdef USE_NORMALMAP
`],
  ['normal_fragment_begin', 'mat3 tbn = mat3( normalize( vTangent ), normalize( vBitangent ), normal );', 'mat3 tbn = mat3( hhSafeNormalize( vTangent, vec3( 0.0 ) ), hhSafeNormalize( vBitangent, vec3( 0.0 ) ), normal );'],
  ['normal_fragment_begin', 'mat3 tbn2 = mat3( normalize( vTangent ), normalize( vBitangent ), normal );', 'mat3 tbn2 = mat3( hhSafeNormalize( vTangent, vec3( 0.0 ) ), hhSafeNormalize( vBitangent, vec3( 0.0 ) ), normal );'],
  ['normal_fragment_maps', 'normal = normalize( tbn * mapN );', 'normal = hhSafeNormalize( tbn * mapN, normal );'],
  ['clearcoat_normal_fragment_maps', 'clearcoatNormal = normalize( tbn2 * clearcoatMapN );', 'clearcoatNormal = hhSafeNormalize( tbn2 * clearcoatMapN, clearcoatNormal );'],
];
export const NAN_SAFE_NORMALS_MISSED = [];
for (const [chunk, from, to] of NAN_SAFE_NORMALS) {
  const src = THREE.ShaderChunk[chunk];
  if (typeof src === 'string' && src.includes(from)) THREE.ShaderChunk[chunk] = src.replace(from, to);
  else if (!(typeof src === 'string' && src.includes(to))) NAN_SAFE_NORMALS_MISSED.push(`${chunk}: ${from}`);
}
if (NAN_SAFE_NORMALS_MISSED.length) console.warn('[materials] three shader chunks changed upstream; NaN-safe normal patch not applied to:', NAN_SAFE_NORMALS_MISSED);

const COPY_KEYS = ['map', 'normalMap', 'roughnessMap', 'metalnessMap', 'aoMap', 'emissiveMap', 'alphaMap', 'bumpMap'];

// Re-create a glTF material as MeshPhysicalMaterial, keeping its maps and base parameters.
export function toPhysical(src, extra = {}) {
  return copyInto(new THREE.MeshPhysicalMaterial(), src, extra);
}

// Same as toPhysical for any target class (MeshStandard / MeshLambert / MeshPhysical).
export function copyInto(m, src, extra = {}) {
  m.name = src.name;
  for (const k of COPY_KEYS) if (src[k] && k in m) m[k] = src[k];
  if (src.color && m.color) m.color.copy(src.color);
  if (src.emissive && m.emissive) m.emissive.copy(src.emissive);
  if (src.emissiveIntensity !== undefined && 'emissiveIntensity' in m) m.emissiveIntensity = src.emissiveIntensity;
  if (src.normalScale && m.normalScale) m.normalScale.copy(src.normalScale);
  if ('roughness' in m) m.roughness = src.roughness ?? 0.6;
  if ('metalness' in m) m.metalness = src.metalness ?? 0;
  m.transparent = !!src.transparent;
  m.opacity = src.opacity ?? 1;
  m.alphaTest = src.alphaTest || 0;
  m.side = src.side ?? THREE.FrontSide;
  m.depthWrite = src.depthWrite ?? true;
  m.vertexColors = !!src.vertexColors;
  m.polygonOffset = !!src.polygonOffset;
  m.polygonOffsetFactor = src.polygonOffsetFactor || 0;
  m.polygonOffsetUnits = src.polygonOffsetUnits || 0;
  Object.assign(m, extra);
  return m;
}

export function colorFrom(hex, fallback = '#888888') {
  const c = new THREE.Color();
  try { c.set(hex || fallback); } catch { c.set(fallback); }
  return c;
}

// Collect meshes in a subtree whose material (or one of whose materials) has the given name.
export function meshesWithMaterial(root, name) {
  const out = [];
  root.traverse((o) => {
    if (!o.isMesh) return;
    const mats = Array.isArray(o.material) ? o.material : [o.material];
    if (mats.some((m) => m && m.name === name)) out.push(o);
  });
  return out;
}

// Replace every material with the given name in a subtree (handles multi-material meshes).
export function replaceMaterial(root, name, make) {
  let made = null, found = false;
  root.traverse((o) => {
    if (!o.isMesh) return;
    if (Array.isArray(o.material)) {
      o.material = o.material.map((m) => {
        if (!m || m.name !== name) return m;
        found = true; made = made || make(m); return made;
      });
    } else if (o.material && o.material.name === name) {
      found = true; made = made || make(o.material); o.material = made;
    }
  });
  return found ? made : null;
}

// Chain an onBeforeCompile hook after any existing one.
export function chainCompile(mat, fn, key) {
  const prev = mat.onBeforeCompile;
  const prevKey = mat.customProgramCacheKey && mat.customProgramCacheKey !== THREE.Material.prototype.customProgramCacheKey
    ? mat.customProgramCacheKey.bind(mat) : null;
  mat.onBeforeCompile = (shader, renderer) => {
    if (prev && prev !== THREE.Material.prototype.onBeforeCompile) prev(shader, renderer);
    fn(shader, renderer);
  };
  mat.customProgramCacheKey = () => (prevKey ? prevKey() + '|' : '') + key;
  mat.needsUpdate = true;
  return mat;
}

// ---------------------------------------------------------------------------------------------
// Shared uniforms (one registry for every patched material).
//   uBowlLow / uBowlUp: Bowl Falloff floors (VIS §3.2); uHouse: House Show house-lights multiplier.
//   uSight: xyz = main camera position, w = 1 when Sightline Clear is on for this render.
//   uSightMargin: metres around the court rectangle that must stay uncovered (geometry).
// ---------------------------------------------------------------------------------------------
export const SHARED = {
  uBowlLow: { value: 0.42 },   // tuned with probe B1 (VIS §3.2 start value 0.30)
  uBowlUp: { value: 0.40 },
  uHouse: { value: 1.0 },
  uBowlFill: { value: 0.75 },   // house-light fill on bowl/crowd albedo before the falloff (ESTIMATED)
  uCrowdTrim: { value: 0.6 },   // crowd exposure trim (VIS §3.6.2, ESTIMATED; B1 fans: lower ≈ −2.5 EV, upper ≈ −3.7 EV)
  uCrowdUpTrim: { value: 0.85 }, // upper-bowl fans (above 9.5 → 13 m) a further −0.23 EV: B1 wide fanUpper ≥ 3.0 EV with margin
  uGeoGain: { value: 1.0 },     // bowl geometry (seats, aisles, rails, concrete) gain before the falloff (ESTIMATED, B1)
  uGeoUpLift: { value: 6.5 },   // upper-bowl geometry lift: concrete/suites stay readable above the fans (ESTIMATED, B1 upper ≤ 4.5 EV)
  // Bowl Fan Grade (Wave 1 fix "screenshots-dark-bowl"): the END view puts the far stands across the
  // whole top of the frame, so the fans themselves (not only seats and geometry) sit dark and muted.
  // Past the courtside ring they are desaturated to uFanSat and dimmed to uFanDim; the ring keeps the
  // court-light lift. Display target on the live CourtSight frame (vtest B11): bowl fans luma ≤ 0.10,
  // luma-weighted HSV saturation ≈ 0.4, top band ≤ 0.45 × court luma. ESTIMATED, tuned with B11
  // (high: fans 0.08–0.09, saturation 0.42–0.50, top band 0.19 × court; was 0.22 / 0.52 / 0.35).
  uFanDim: { value: 0.24 },
  uFanSat: { value: 0.30 },
  uRingFill: { value: 16.0 },   // extra fill on the courtside ring (court spill), fades out by 6 m (B1 ring 0.3–0.8 EV below the court: high 0.39–0.75 over the END view and the side rigs; the Lambert bowl tier sets 17, see Arena.setBowlTier)
  uSight: { value: new THREE.Vector4(0, 10, 19, 0) },
  uSightMargin: { value: 2.0 },  // same court + 2 m rectangle as the crowd's head test
};

// Court rectangle half extents used by every shader (COURT.HALF_L / HALF_W).
export const COURT_HALF = [14.0, 7.5];

export const HH_BOWL_GLSL = /* glsl */`
uniform float uBowlLow;
uniform float uBowlUp;
uniform float uHouse;
uniform float uBowlFill;
uniform float uCrowdTrim;
uniform float uCrowdUpTrim;
uniform float uRingFill;
uniform float uGeoGain;
uniform float uGeoUpLift;
uniform float uFanDim;
uniform float uFanSat;
// Bowl Fan Grade: fans past the courtside ring (d > 3.5 m outside the court rectangle, or raised on
// the risers) go dark and muted; the ring rows under the court spill keep their colour and lift.
vec3 hhFanGrade( vec3 seat, vec3 c ) {
  float d = length( max( abs( seat.xz ) - vec2( ${COURT_HALF[0].toFixed(1)}, ${COURT_HALF[1].toFixed(1)} ), 0.0 ) );
  float bowl = max( smoothstep( 3.5, 5.5, d ), smoothstep( 1.2, 2.4, seat.y ) );
  // lift toward the court lights only near the floor: the first riser rows (y < 1.5 m) keep 2× the
  // floor exposure, fading to uFanDim by 5 m up
  float lift = 1.0 - smoothstep( 1.5, 5.0, seat.y );
  float L = dot( c, vec3( 0.2126, 0.7152, 0.0722 ) );
  return mix( vec3( L ), c, mix( 1.0, uFanSat, bowl ) ) * mix( 1.0, mix( uFanDim, min( 1.0, 2.0 * uFanDim ), lift ), bowl );
}
// house-light / court-spill fill (added to the lit colour as albedo × fill before the falloff)
float hhFill( vec3 w, float ring ) {
  float d = length( max( abs( w.xz ) - vec2( ${COURT_HALF[0].toFixed(1)}, ${COURT_HALF[1].toFixed(1)} ), 0.0 ) );
  return uBowlFill * ( 1.0 + ring * uRingFill * ( 1.0 - smoothstep( 1.0, 6.0, d ) ) * ( 1.0 - smoothstep( 2.5, 4.0, w.y ) ) );
}
float hhBowl( vec3 w ) {
  float d = length( max( abs( w.xz ) - vec2( ${COURT_HALF[0].toFixed(1)}, ${COURT_HALF[1].toFixed(1)} ), 0.0 ) );
  float low = mix( 1.0, uBowlLow, smoothstep( 1.0, 8.0, d ) );
  float up = mix( 1.0, uBowlUp, smoothstep( 9.5, 13.0, w.y ) );
  return low * up * uHouse;
}
// crowd-only exposure trim: dark-bowl lift (uCrowdTrim) and the upper-bowl cut (uCrowdUpTrim)
float hhCrowdTrim( vec3 w ) {
  float d = length( max( abs( w.xz ) - vec2( ${COURT_HALF[0].toFixed(1)}, ${COURT_HALF[1].toFixed(1)} ), 0.0 ) );
  return mix( 1.0, uCrowdTrim, smoothstep( 1.0, 8.0, d ) ) * mix( 1.0, uCrowdUpTrim, smoothstep( 9.5, 13.0, w.y ) );
}`;

export const HH_SIGHT_GLSL = /* glsl */`
uniform vec4 uSight;
uniform float uSightMargin;
// true when the fragment at world position w sits between the camera and the court floor
bool hhSightHidden( vec3 w ) {
  if ( uSight.w < 0.5 || w.y < 0.03 || w.y >= uSight.y - 0.05 ) return false;
  vec3 c = uSight.xyz;
  vec3 hit = c + ( w - c ) * ( c.y / ( c.y - w.y ) );
  return max( abs( hit.x ) - ( ${COURT_HALF[0].toFixed(1)} + uSightMargin ), abs( hit.z ) - ( ${COURT_HALF[1].toFixed(1)} + uSightMargin ) ) < 0.0;
}`;

// JS mirror of hhSightHidden (tests, sector culling).
export function sightHidden(w, cam, margin = SHARED.uSightMargin.value) {
  if (w.y < 0.03 || w.y >= cam.y - 0.05) return false;
  const k = cam.y / (cam.y - w.y);
  const hx = cam.x + (w.x - cam.x) * k, hz = cam.z + (w.z - cam.z) * k;
  return Math.max(Math.abs(hx) - (COURT_HALF[0] + margin), Math.abs(hz) - (COURT_HALF[1] + margin)) < 0;
}

// JS mirror of hhBowl (tests, CPU-side tinting).
export function bowlFactor(w, low = SHARED.uBowlLow.value, up = SHARED.uBowlUp.value, house = SHARED.uHouse.value) {
  const ss = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
  const dx = Math.max(Math.abs(w.x) - COURT_HALF[0], 0), dz = Math.max(Math.abs(w.z) - COURT_HALF[1], 0);
  const d = Math.hypot(dx, dz);
  return (1 + (low - 1) * ss(1, 8, d)) * (1 + (up - 1) * ss(9.5, 13, w.y)) * house;
}

// JS mirror of hhFanGrade (tests). seat = world seat position, c = linear rgb [r, g, b].
export function fanGrade(seat, c, dim = SHARED.uFanDim.value, sat = SHARED.uFanSat.value) {
  const ss = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
  const d = Math.hypot(Math.max(Math.abs(seat.x) - COURT_HALF[0], 0), Math.max(Math.abs(seat.z) - COURT_HALF[1], 0));
  const bowl = Math.max(ss(3.5, 5.5, d), ss(1.2, 2.4, seat.y));
  const lift = 1 - ss(1.5, 5.0, seat.y);
  const floor = dim + (Math.min(1, 2 * dim) - dim) * lift;
  const L = c[0] * 0.2126 + c[1] * 0.7152 + c[2] * 0.0722;
  const s = 1 + (sat - 1) * bowl, k = 1 + (floor - 1) * bowl;
  return c.map((v) => (L + (v - L) * s) * k);
}

const WORLD_VERT = /* glsl */`
vec4 hhW = vec4( transformed, 1.0 );
#ifdef USE_BATCHING
  hhW = batchingMatrix * hhW;
#endif
#ifdef USE_INSTANCING
  hhW = instanceMatrix * hhW;
#endif
vHHWorld = ( modelMatrix * hhW ).xyz;`;

function addWorldVarying(shader) {
  if (shader.vertexShader.includes('vHHWorld')) return;
  shader.vertexShader = shader.vertexShader
    .replace('#include <common>', '#include <common>\nvarying vec3 vHHWorld;')
    .replace('#include <project_vertex>', `#include <project_vertex>\n${WORLD_VERT}`);
  shader.fragmentShader = shader.fragmentShader.replace('#include <common>', '#include <common>\nvarying vec3 vHHWorld;');
}

function bindShared(shader) {
  for (const k of Object.keys(SHARED)) shader.uniforms[k] = SHARED[k];
}

// Bowl Falloff + Sightline Clear on an arena material.
//   opts.falloff: 'full' (distance + height), 'house' (uHouse only, e.g. SuiteGlass), false
//   opts.sight: discard fragments that would cover the court from the gameplay camera
export function patchBowl(mat, opts = {}) {
  const falloff = opts.falloff ?? 'full';
  const sight = opts.sight ?? true;
  // share of the courtside ring fill (1 = the full court-spill lift; dark furniture takes less)
  const ring = Number.isFinite(opts.ring) ? opts.ring : 1;
  return chainCompile(mat, (shader) => {
    bindShared(shader);
    addWorldVarying(shader);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\n${HH_BOWL_GLSL}\n${HH_SIGHT_GLSL}`)
      .replace('#include <clipping_planes_fragment>', `#include <clipping_planes_fragment>\n${sight ? 'if ( hhSightHidden( vHHWorld ) ) discard;' : ''}`);
    if (falloff) {
      const f = falloff === 'house' ? 'outgoingLight *= uHouse;' : `outgoingLight = ( outgoingLight + diffuseColor.rgb * hhFill( vHHWorld, ${ring.toFixed(3)} ) ) * hhBowl( vHHWorld ) * uGeoGain * mix( 1.0, uGeoUpLift, smoothstep( 9.5, 13.0, vHHWorld.y ) );`;
      shader.fragmentShader = shader.fragmentShader.replace('#include <opaque_fragment>', `${f}\n#include <opaque_fragment>`);
    }
  }, `hh-bowl-${falloff}-${sight ? 1 : 0}-${ring.toFixed(3)}`);
}

// ---------------------------------------------------------------------------------------------
// Probe / mask materials. A mask pass writes (category, world x, world y, world z) into a float
// target so the visual tests can classify every pixel (court, bowl, crowd, players, emissive).
// ---------------------------------------------------------------------------------------------
export const PROBE_CAT = { none: 0, court: 1, bowl: 2, crowd: 3, player: 4, prop: 5, emissive: 6, card: 7, apron: 8 };
const maskCache = new Map();
export function maskMaterial(cat, sight = true) {
  const key = cat + ':' + (sight ? 1 : 0);
  if (maskCache.has(key)) return maskCache.get(key);
  const m = new THREE.MeshBasicMaterial({ color: 0xffffff, side: THREE.DoubleSide });
  const uCat = { value: cat };
  chainCompile(m, (shader) => {
    bindShared(shader);
    shader.uniforms.uCat = uCat;
    addWorldVarying(shader);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\nuniform float uCat;\n${HH_SIGHT_GLSL}`)
      .replace('#include <clipping_planes_fragment>', `#include <clipping_planes_fragment>\n${sight ? 'if ( hhSightHidden( vHHWorld ) ) discard;' : ''}`)
      .replace('#include <dithering_fragment>', '#include <dithering_fragment>\ngl_FragColor = vec4( uCat, vHHWorld );');
  }, 'hh-mask-' + key);
  maskCache.set(key, m);
  return m;
}

// ---------------------------------------------------------------------------------------------
// Procedural textures
// ---------------------------------------------------------------------------------------------
let blobTex = null;
// 128² radial Gaussian (white RGB, alpha falloff) for contact pools, foot spots and glints.
export function radialBlobTexture() {
  if (blobTex) return blobTex;
  const n = 128, data = new Uint8Array(n * n * 4);
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
    const dx = (x + 0.5) / n * 2 - 1, dy = (y + 0.5) / n * 2 - 1;
    const r2 = dx * dx + dy * dy;
    const a = r2 >= 1 ? 0 : Math.exp(-r2 * 4.2) * (1 - r2 * r2);
    const i = (y * n + x) * 4;
    data[i] = data[i + 1] = data[i + 2] = 255; data[i + 3] = Math.round(255 * a);
  }
  blobTex = new THREE.DataTexture(data, n, n, THREE.RGBAFormat);
  blobTex.magFilter = THREE.LinearFilter; blobTex.minFilter = THREE.LinearMipmapLinearFilter;
  blobTex.generateMipmaps = true; blobTex.needsUpdate = true;
  return blobTex;
}

// Mean of a texture's channels (sampled on a small canvas). Returns null when the image can't be read.
export function textureStats(tex) {
  const img = tex && tex.image;
  if (!img || typeof document === 'undefined') return null;
  try {
    const c = document.createElement('canvas'); c.width = 64; c.height = 32;
    const g = c.getContext('2d', { willReadFrequently: true });
    g.drawImage(img, 0, 0, 64, 32);
    const d = g.getImageData(0, 0, 64, 32).data;
    const s = [0, 0, 0];
    for (let i = 0; i < d.length; i += 4) { s[0] += d[i]; s[1] += d[i + 1]; s[2] += d[i + 2]; }
    const n = d.length / 4;
    return s.map((v) => v / n / 255);
  } catch { return null; }
}

// ---------------------------------------------------------------------------------------------
// Courtgloss floor (VIS §3.4). tier: 'phys' (clearcoat lacquer over matte grainy wood) or 'std'
// (Lite: MeshStandard, no clearcoat). The ORM map (glTF metallicRoughness) carries R = wear,
// G = wood roughness, B = grain. Legacy v2 maps (G ≈ 0.19, no wear/grain) are detected and the
// roughness is remapped to the 0.5 matte wood base with wear/grain disabled.
// ---------------------------------------------------------------------------------------------
export function makeCourtgloss(src, tier = 'phys', opts = {}) {
  const phys = tier !== 'std';
  const m = phys ? new THREE.MeshPhysicalMaterial() : new THREE.MeshStandardMaterial();
  copyInto(m, src);
  m.metalness = 0;
  m.metalnessMap = null;
  const orm = src.roughnessMap || src.metalnessMap || null;
  const ormStats = orm ? textureStats(orm) : null;
  const legacy = !ormStats || ormStats[1] < 0.35;
  const baseStats = src.map ? textureStats(src.map) : null;
  const mean = new THREE.Color(0.56, 0.38, 0.21);
  if (baseStats) mean.setRGB(baseStats[0], baseStats[1], baseStats[2], THREE.SRGBColorSpace);
  const U = {
    uWoodMean: { value: new THREE.Vector3(mean.r, mean.g, mean.b) },
    uRoughBias: { value: legacy && ormStats ? 0.50 - ormStats[1] : 0 },
    uWearOn: { value: legacy ? 0 : 1 },
    uGrainOn: { value: legacy ? 0 : 1 },
    uGrainMul: { value: opts.grain ?? 1 },
  };
  if (phys) {
    m.roughnessMap = orm;
    m.roughness = orm ? 1.0 : 0.5;
    m.clearcoat = 1.0;
    m.clearcoatRoughness = 0.07;
    m.envMapIntensity = 0.8;
    m.specularIntensity = 0.5;
  } else {
    m.roughnessMap = null;
    m.roughness = 0.32;
    m.envMapIntensity = 1.0;
  }
  const hasOrm = !!orm;
  chainCompile(m, (shader) => {
    Object.assign(shader.uniforms, U);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>
uniform vec3 uWoodMean;
uniform float uRoughBias;
uniform float uWearOn;
uniform float uGrainOn;
uniform float uGrainMul;`)
      .replace('#include <map_fragment>', `#include <map_fragment>
{
  float hhNdv = abs( dot( normalize( vViewPosition ), normalize( vNormal ) ) );
  float hhK = mix( 0.6, 1.25, 1.0 - hhNdv ) * uGrainMul + ( 1.0 - uGrainMul );
  diffuseColor.rgb = uWoodMean + ( diffuseColor.rgb - uWoodMean ) * hhK;
  ${phys && hasOrm ? 'float hhGrain = texture2D( roughnessMap, vRoughnessMapUv ).b;\n  diffuseColor.rgb *= 1.0 + uGrainOn * 0.04 * ( hhGrain - 0.5 ) * 2.0 * hhK;' : ''}
}`);
    if (phys && hasOrm) {
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>
roughnessFactor = clamp( roughnessFactor + uRoughBias, 0.04, 1.0 );`)
        .replace('#include <lights_physical_fragment>', `#include <lights_physical_fragment>
#ifdef USE_CLEARCOAT
  material.clearcoatRoughness = clamp( material.clearcoatRoughness + 0.06 * uWearOn * texture2D( roughnessMap, vRoughnessMapUv ).r, 0.0525, 1.0 );
#endif`);
    }
  }, `hh-courtgloss-${tier}-${hasOrm ? 1 : 0}`);
  m.userData.courtgloss = { legacy, U };
  return m;
}
