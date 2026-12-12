// CourtMarks (package G; docs/v3/camera.md §7.1–7.3, V3_DESIGN R26, CA-8, CA-9).
//
// Under-foot and over-head indicators for the local user, drawn as analytic shapes in four draw calls:
//   1. Footprint Marker (one floor decal under the user): two 70° bracket arcs at ±50° from facing
//      with a forward chevron in the front gap (CA-9: never a full ring with a pointer), three Burst
//      diamonds behind the feet, the Gas arc on the left, plus the shared GP §17.7 rings on the same
//      decal: Pressure dashes on the local shooter (tier colour), the subtle stance arc in front of a
//      defender in Lockstance, and the Board Read cue (two amber chevrons sliding inward, CA-8).
//   2. Other humans in the room: the two brackets only, team glow colour at 45% (instanced). Bots
//      get nothing.
//   3. Assignment Pointer: a dashed floor strip from the user to his man, ending in an open bracket.
//   4. Tag glyphs (pass targets): one chip per teammate in the server's icon order, constant pixel
//      size, 0.35 m above the head (instanced billboards).
// Nothing here uses a hue between 75° and 175° (CA-8: no green/mint timing feedback).
//
// API (V3_DESIGN §5.8): new CourtMarks(scene, gfx, opts) · update(dt, ctx, camera?) · pulse(kind, data)
//   · onEvent(e, sideOf) · setOptions(o) · dispose() · debug().
// ctx (all optional; a missing field hides what it drives):
//   meId, me:{x, z, facing, hasBall}, facing, others:[{x, z, facing, color}], gas 0..1,
//   energy 0..1 | 0..100, sprinting, burst 0..3, stance, defending, assignTarget:{x, z},
//   assignOn, bodies:[{id, x, z}] | bodyPos(id), pressureTier 0..4 | pressure 0..1, shooting,
//   layer 'RIG'|'LINE'|'MOMENT'|'SCENE'|'REPLAY', live (false during dead-ball scenes),
//   glyphs:{mates:[{id, slot, x, y, z, height, color}], device:'kb'|'pad', mod, handler}.
import * as THREE from 'three';

const DEG = Math.PI / 180;
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const approach = (cur, tgt, rate, dt) => (cur < tgt ? Math.min(tgt, cur + rate * dt) : Math.max(tgt, cur - rate * dt));

// Colours (sRGB hex). Footprint options per CAM §7.1 with CA-8's Violet replacing the old mint option.
export const MARK_COLORS = Object.freeze({ amber: '#ffc23d', violet: '#b48cff', ice: '#7cc8ff', rose: '#ff7aa8' });
export const MARK_PALETTE = Object.freeze({
  gasRed: '#ff4f4f', track: '#e9eef7', stance: '#ffffff', board: '#ffc23d', pointer: '#ffffff', chip: '#23262d', label: '#ffffff', otherDefault: '#e9eef7',
  // Pressure tiers Clean · Brushed · Bothered · Crowded · Buried (our palette: cool white → amber → red)
  tiers: Object.freeze(['#e9eef7', '#ffe08a', '#ffb23d', '#ff7a3d', '#ff4f4f']),
});
export const PRESSURE_TIERS = Object.freeze([0.03, 0.10, 0.20, 0.40]); // GP §8.4 (shared PRESSURE.TIERS)

// Geometry and timing (metres / seconds; CAM §7 E unless noted).
export const MARK = Object.freeze({
  bracketR: [0.40, 0.44], bracketAt: 50, bracketHalf: 35,     // CA-9: two 70° arcs centred ±50° from facing
  chevron: 0.10,
  pipR: 0.53, pipSize: 0.09, pipAngles: [150, 180, 210], pipSpent: 0.15, pipFade: 0.12,
  gasR: [0.56, 0.585], gasSpan: 100, gasCentre: -90, gasShow: 0.60, gasLow: 0.30, gasFade: 0.20,
  pressR: [0.66, 0.69], pressDashes: 16, pressHold: 0.7,
  stanceR: [0.62, 0.635], stanceHalf: 30, stanceAlpha: 0.35,
  board: { from: 0.8, to: 0.3, slide: 0.15, hold: 0.15, fade: 0.2 },
  pulseHz: 0.8, pulseLo: 0.75, pulseHi: 0.90, withBall: 0.95,
  quad: 1.1,                                                  // decal half size (m) at size 1.0
  otherAlpha: 0.45, maxOthers: 9,
  pointer: { w: 0.06, dash: 0.25, gap: 0.15, alpha: 0.55, bracket: 0.35, arm: 0.2, start: 0.6, showT: 1.5, farD: 4, farT: 1.5, fade: 0.15 },
  glyph: { px: 22, above: 0.35, kbAlpha: 0.55, flashT: 0.4, popT: 0.12, popFrom: 0.7, padDelay: 0.0 },
});
export const GLYPH_LABELS = Object.freeze({ kb: ['1', '2', '3', '4'], pad: ['A', 'B', 'X', 'Y'] });
const ATLAS = ['1', '2', '3', '4', 'A', 'B', 'X', 'Y'];
const HIDDEN_LAYERS = new Set(['MOMENT', 'SCENE', 'REPLAY']);

// sRGB hex → linear working-space THREE.Color (ColorManagement converts on set()).
const col = (hex) => new THREE.Color(hex);
const setCol = (c, v, fallback) => {
  try {
    if (v && v.isColor) c.copy(v);
    else if (typeof v === 'number' || (typeof v === 'string' && v)) c.set(v);
    else c.set(fallback);
  } catch { c.set(fallback); }
  return c;
};

// ------------------------------------------------------------------ GLSL
const SHAPES = /* glsl */`
float aaw( float v ) { return max( fwidth( v ), 1e-4 ); }
// coverage of an annular sector: r in [r0, r1], angle within hw of centre (all in radians / metres)
float arcBand( vec2 p, float r0, float r1, float centre, float hw ) {
  float r = length( p );
  float a = atan( -p.x, p.y );                       // 0 = facing, + = the player's right
  float d = abs( mod( a - centre + 3.14159265, 6.2831853 ) - 3.14159265 );
  float dist = max( max( r0 - r, r - r1 ), ( d - hw ) * r );
  return 1.0 - smoothstep( -aaw( r ), aaw( r ), dist );
}
float segDist( vec2 p, vec2 a, vec2 b ) {
  vec2 pa = p - a, ba = b - a;
  float h = clamp( dot( pa, ba ) / dot( ba, ba ), 0.0, 1.0 );
  return length( pa - ba * h );
}
float chevron( vec2 p, vec2 apex, vec2 dir, float len, float spread, float th ) {
  vec2 side = vec2( dir.y, -dir.x );
  vec2 b0 = apex - dir * len + side * spread, b1 = apex - dir * len - side * spread;
  float d = min( segDist( p, apex, b0 ), segDist( p, apex, b1 ) ) - th;
  return 1.0 - smoothstep( -aaw( p.x ), aaw( p.x ), d );
}
float diamond( vec2 p, vec2 c, float h ) {
  vec2 q = abs( p - c );
  float d = ( q.x + q.y - h ) * 0.7071;
  return 1.0 - smoothstep( -aaw( p.x ), aaw( p.x ), d );
}
vec2 polar( float r, float a ) { return vec2( -sin( a ), cos( a ) ) * r; } // local x = player's left
`;

const FOOT_VERT = /* glsl */`
varying vec2 vL;
void main() {
  vL = position.xz;
  gl_Position = projectionMatrix * modelViewMatrix * vec4( position, 1.0 );
}`;

const FOOT_FRAG = /* glsl */`
uniform float uSize;
uniform vec3 uCol;
uniform float uAlpha;      // marker opacity (pulse / steady with the ball)
uniform vec3 uPips;        // per-pip alpha (0 = hidden)
uniform float uGas;        // fill 0..1
uniform float uGasA;       // gas arc alpha
uniform vec3 uGasCol;
uniform vec3 uTrack;
uniform float uPressA;
uniform vec3 uPressCol;
uniform float uStanceA;
uniform vec3 uStanceCol;
uniform float uBoardR;
uniform float uBoardA;
uniform vec3 uBoardCol;
varying vec2 vL;
${SHAPES}
void lay( inout vec4 o, vec3 c, float a ) { o.rgb = mix( o.rgb, c, a ); o.a = max( o.a, a ); }
void main() {
  vec2 p = vL / uSize;
  vec4 o = vec4( 0.0 );
  const float D = 0.017453293;
  // Footprint brackets (CA-9) + forward chevron in the front gap
  float br = arcBand( p, ${MARK.bracketR[0].toFixed(3)}, ${MARK.bracketR[1].toFixed(3)}, ${MARK.bracketAt.toFixed(1)} * D, ${MARK.bracketHalf.toFixed(1)} * D )
           + arcBand( p, ${MARK.bracketR[0].toFixed(3)}, ${MARK.bracketR[1].toFixed(3)}, -${MARK.bracketAt.toFixed(1)} * D, ${MARK.bracketHalf.toFixed(1)} * D );
  float ch = chevron( p, vec2( 0.0, 0.47 ), vec2( 0.0, 1.0 ), 0.07, 0.05, 0.011 );
  lay( o, uCol, clamp( br + ch, 0.0, 1.0 ) * uAlpha );
  // Burst diamonds behind the feet
  lay( o, uCol, diamond( p, polar( ${MARK.pipR.toFixed(3)}, ${MARK.pipAngles[0].toFixed(1)} * D ), ${(MARK.pipSize / 2).toFixed(3)} ) * uPips.x * uAlpha );
  lay( o, uCol, diamond( p, polar( ${MARK.pipR.toFixed(3)}, ${MARK.pipAngles[1].toFixed(1)} * D ), ${(MARK.pipSize / 2).toFixed(3)} ) * uPips.y * uAlpha );
  lay( o, uCol, diamond( p, polar( ${MARK.pipR.toFixed(3)}, ${MARK.pipAngles[2].toFixed(1)} * D ), ${(MARK.pipSize / 2).toFixed(3)} ) * uPips.z * uAlpha );
  // Gas arc on the left: dim track, solid fill from the back end toward the front
  if ( uGasA > 0.001 ) {
    float g0 = ${(MARK.gasCentre - MARK.gasSpan / 2).toFixed(1)} * D, span = ${MARK.gasSpan.toFixed(1)} * D;
    float trackA = arcBand( p, ${MARK.gasR[0].toFixed(3)}, ${MARK.gasR[1].toFixed(3)}, g0 + span * 0.5, span * 0.5 );
    float fill = clamp( uGas, 0.0, 1.0 ) * span;
    float fillA = arcBand( p, ${MARK.gasR[0].toFixed(3)}, ${MARK.gasR[1].toFixed(3)}, g0 + fill * 0.5, fill * 0.5 ) * step( 0.004, uGas );
    lay( o, uTrack, trackA * 0.22 * uGasA );
    lay( o, uGasCol, fillA * uGasA );
  }
  // Pressure dashes (local shooter)
  if ( uPressA > 0.001 ) {
    float per = 6.2831853 / ${MARK.pressDashes.toFixed(1)};
    float a = atan( -p.x, p.y ) + per * 0.5;
    float k = floor( a / per );
    float dash = arcBand( p, ${MARK.pressR[0].toFixed(3)}, ${MARK.pressR[1].toFixed(3)}, ( k + 0.5 ) * per - per * 0.5, per * 0.31 );
    lay( o, uPressCol, dash * uPressA );
  }
  // Stance arc in front of a defender in Lockstance
  if ( uStanceA > 0.001 ) lay( o, uStanceCol, arcBand( p, ${MARK.stanceR[0].toFixed(3)}, ${MARK.stanceR[1].toFixed(3)}, 0.0, ${MARK.stanceHalf.toFixed(1)} * D ) * uStanceA );
  // Board Read: two chevrons sliding inward under the feet (CA-8: amber, never a ring)
  if ( uBoardA > 0.001 ) {
    float c2 = chevron( p, vec2( -uBoardR, 0.0 ), vec2( 1.0, 0.0 ), 0.08, 0.08, 0.013 )
             + chevron( p, vec2( uBoardR, 0.0 ), vec2( -1.0, 0.0 ), 0.08, 0.08, 0.013 );
    lay( o, uBoardCol, clamp( c2, 0.0, 1.0 ) * uBoardA );
  }
  if ( o.a < 0.003 ) discard;
  gl_FragColor = o;
  #include <colorspace_fragment>
}`;

const OTHER_VERT = /* glsl */`
attribute vec4 iCol;
varying vec2 vL;
varying vec4 vC;
void main() {
  vL = position.xz;
  vC = iCol;
  gl_Position = projectionMatrix * modelViewMatrix * instanceMatrix * vec4( position, 1.0 );
}`;
const OTHER_FRAG = /* glsl */`
varying vec2 vL;
varying vec4 vC;
${SHAPES}
void main() {
  const float D = 0.017453293;
  float br = arcBand( vL, ${MARK.bracketR[0].toFixed(3)}, ${MARK.bracketR[1].toFixed(3)}, ${MARK.bracketAt.toFixed(1)} * D, ${MARK.bracketHalf.toFixed(1)} * D )
           + arcBand( vL, ${MARK.bracketR[0].toFixed(3)}, ${MARK.bracketR[1].toFixed(3)}, -${MARK.bracketAt.toFixed(1)} * D, ${MARK.bracketHalf.toFixed(1)} * D );
  float a = clamp( br, 0.0, 1.0 ) * vC.a;
  if ( a < 0.003 ) discard;
  gl_FragColor = vec4( vC.rgb, a );
  #include <colorspace_fragment>
}`;

const PTR_VERT = /* glsl */`
varying vec2 vW;
void main() {
  vec4 w = modelMatrix * vec4( position, 1.0 );
  vW = w.xz;
  gl_Position = projectionMatrix * viewMatrix * w;
}`;
const P = MARK.pointer;
const PTR_FRAG = /* glsl */`
uniform vec2 uA;
uniform vec2 uB;
uniform float uAlpha;
uniform vec3 uCol;
varying vec2 vW;
float aaw( float v ) { return max( fwidth( v ), 1e-4 ); }
float boxD( vec2 q, vec2 c, vec2 h ) { vec2 d = abs( q - c ) - h; return length( max( d, 0.0 ) ) + min( max( d.x, d.y ), 0.0 ); }
void main() {
  vec2 ab = uB - uA;
  float L = length( ab );
  vec2 dir = L > 1e-4 ? ab / L : vec2( 1.0, 0.0 );
  vec2 perp = vec2( -dir.y, dir.x );
  vec2 rel = vW - uA;
  float t = dot( rel, dir ), s = dot( rel, perp );
  float aa = aaw( t );
  // dashed strip from just outside the user's marker to just short of the target bracket
  float t0 = ${P.start.toFixed(2)}, t1 = L - ${(P.bracket + 0.15).toFixed(2)};
  float inStrip = step( t0, t ) * step( t, t1 );
  float ph = mod( t - t0, ${(P.dash + P.gap).toFixed(2)} );
  float dashD = max( abs( s ) - ${(P.w / 2).toFixed(3)}, max( ph - ${P.dash.toFixed(2)}, 0.0 ) );
  float strip = ( 1.0 - smoothstep( -aa, aa, dashD ) ) * inStrip;
  // open bracket round the target's feet: two L shapes on opposite corners
  vec2 q = vec2( t - L, s );
  float b = ${P.bracket.toFixed(2)}, m = ${(P.arm / 2).toFixed(3)}, th = 0.0225;
  float d1 = min( boxD( q, vec2( -b + m, -b ), vec2( m, th ) ), boxD( q, vec2( -b, -b + m ), vec2( th, m ) ) );
  float d2 = min( boxD( q, vec2( b - m, b ), vec2( m, th ) ), boxD( q, vec2( b, b - m ), vec2( th, m ) ) );
  float br = 1.0 - smoothstep( -aa, aa, min( d1, d2 ) );
  float a = clamp( strip + br, 0.0, 1.0 ) * uAlpha;
  if ( a < 0.003 ) discard;
  gl_FragColor = vec4( uCol, a );
  #include <colorspace_fragment>
}`;

const G = MARK.glyph;
const GLYPH_VERT = /* glsl */`
attribute vec4 iCol;      // rgb = team glow border, a = alpha
attribute vec2 iMeta;     // x = atlas cell, y = scale
uniform vec2 uViewport;   // CSS px
uniform float uPx;
varying vec2 vUv;
varying vec4 vC;
varying float vCell;
void main() {
  vec4 c = projectionMatrix * modelViewMatrix * instanceMatrix * vec4( 0.0, 0.0, 0.0, 1.0 );
  c.xy += position.xy * ( uPx * iMeta.y ) / uViewport * 2.0 * c.w;
  gl_Position = c;
  vUv = position.xy + 0.5;
  vC = iCol;
  vCell = iMeta.x;
}`;
const GLYPH_FRAG = /* glsl */`
uniform sampler2D uAtlas;
uniform vec3 uChip;
uniform vec3 uLabel;
uniform float uCells;
varying vec2 vUv;
varying vec4 vC;
varying float vCell;
void main() {
  vec2 q = abs( vUv - 0.5 ) - ( 0.5 - 0.23 );
  float d = length( max( q, 0.0 ) ) - 0.23;            // rounded square, corner radius 0.23 · size
  float aa = max( fwidth( d ), 1e-4 );
  float shape = 1.0 - smoothstep( -aa, aa, d );
  float border = smoothstep( -0.09 - aa, -0.09 + aa, d ); // ≈ 2 px at 22 px
  float lab = texture2D( uAtlas, vec2( ( vCell + vUv.x ) / uCells, vUv.y ) ).a;
  vec3 c = mix( uChip, vC.rgb, border );
  c = mix( c, uLabel, lab * ( 1.0 - border ) );
  float a = shape * vC.a;
  if ( a < 0.003 ) discard;
  gl_FragColor = vec4( c, a );
  #include <colorspace_fragment>
}`;

function makeAtlas() {
  const cell = 64;
  if (typeof document === 'undefined' || !document.createElement) {
    // Node tests: a blank atlas keeps the material valid without a canvas
    const t = new THREE.DataTexture(new Uint8Array(4 * ATLAS.length * 4), ATLAS.length * 2, 2);
    t.needsUpdate = true;
    return t;
  }
  const cv = document.createElement('canvas');
  cv.width = cell * ATLAS.length; cv.height = cell;
  const g = cv.getContext('2d');
  g.clearRect(0, 0, cv.width, cv.height);
  g.fillStyle = MARK_PALETTE.label;
  g.textAlign = 'center'; g.textBaseline = 'middle';
  g.font = `800 ${Math.round(cell * 0.58)}px "Barlow Condensed", "Roboto Condensed", "Arial Narrow", system-ui, sans-serif`;
  ATLAS.forEach((ch, i) => g.fillText(ch, cell * i + cell / 2, cell * 0.54));
  const t = new THREE.CanvasTexture(cv);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 1;
  t.generateMipmaps = true;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  return t;
}

function decalMaterial(vertexShader, fragmentShader, uniforms = {}) {
  return new THREE.ShaderMaterial({
    uniforms, vertexShader, fragmentShader,
    transparent: true, depthWrite: false, depthTest: true, toneMapped: false, fog: false,
    polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
  });
}

// ------------------------------------------------------------------ CourtMarks
export class CourtMarks {
  constructor(scene, gfx, opts = {}) {
    this.scene = scene;
    this.gfx = gfx || null;
    this.opts = { visible: true, color: 'amber', size: 1.0, assign: null, glyphs: true };
    this.setOptions(opts);
    this.t = 0;
    this.group = new THREE.Group();
    this.group.name = 'CourtMarks';
    this.group.renderOrder = 3;
    // probe (VIS tests): category masks never see the marks
    this.group.userData.probeMaskSelf = (on) => { this.group.visible = !on && this._groupVis; };
    this._groupVis = true;

    // 1. Footprint decal
    const R = MARK.quad * 1.3; // room for size 130%
    const quad = new THREE.PlaneGeometry(2 * R, 2 * R).rotateX(-Math.PI / 2);
    this.footU = {
      uSize: { value: 1 }, uCol: { value: col(MARK_COLORS.amber) }, uAlpha: { value: 0.9 },
      uPips: { value: new THREE.Vector3(1, 1, 1) }, uGas: { value: 1 }, uGasA: { value: 0 }, uGasCol: { value: col(MARK_COLORS.amber) },
      uTrack: { value: col(MARK_PALETTE.track) }, uPressA: { value: 0 }, uPressCol: { value: col(MARK_PALETTE.tiers[0]) },
      uStanceA: { value: 0 }, uStanceCol: { value: col(MARK_PALETTE.stance) },
      uBoardR: { value: MARK.board.from }, uBoardA: { value: 0 }, uBoardCol: { value: col(MARK_PALETTE.board) },
    };
    this.foot = new THREE.Mesh(quad, decalMaterial(FOOT_VERT, FOOT_FRAG, this.footU));
    this.foot.name = 'FootprintMarker';
    this.foot.position.y = 0.012;
    this.foot.renderOrder = 3;
    this.foot.frustumCulled = false;
    this.foot.visible = false;

    // 2. Other humans: brackets only, instanced
    const oq = new THREE.PlaneGeometry(1.0, 1.0).rotateX(-Math.PI / 2);
    this.otherCol = new THREE.InstancedBufferAttribute(new Float32Array(MARK.maxOthers * 4), 4);
    this.otherCol.setUsage(THREE.DynamicDrawUsage);
    oq.setAttribute('iCol', this.otherCol);
    this.others = new THREE.InstancedMesh(oq, decalMaterial(OTHER_VERT, OTHER_FRAG), MARK.maxOthers);
    this.others.name = 'CourtMarksOthers';
    this.others.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.others.count = 0;
    this.others.renderOrder = 3;
    this.others.frustumCulled = false;
    this.others.visible = false;

    // 3. Assignment Pointer
    this.ptrU = { uA: { value: new THREE.Vector2() }, uB: { value: new THREE.Vector2() }, uAlpha: { value: 0 }, uCol: { value: col(MARK_PALETTE.pointer) } };
    this.ptr = new THREE.Mesh(new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2), decalMaterial(PTR_VERT, PTR_FRAG, this.ptrU));
    this.ptr.name = 'AssignmentPointer';
    this.ptr.position.y = 0.011;
    this.ptr.renderOrder = 3;
    this.ptr.frustumCulled = false;
    this.ptr.visible = false;

    // 4. Tag glyphs: billboards at a constant pixel size, always on top of the floor and the bodies
    const gq = new THREE.PlaneGeometry(1, 1);
    this.glyphCol = new THREE.InstancedBufferAttribute(new Float32Array(4 * 4), 4);
    this.glyphMeta = new THREE.InstancedBufferAttribute(new Float32Array(4 * 2), 2);
    this.glyphCol.setUsage(THREE.DynamicDrawUsage); this.glyphMeta.setUsage(THREE.DynamicDrawUsage);
    gq.setAttribute('iCol', this.glyphCol);
    gq.setAttribute('iMeta', this.glyphMeta);
    this.atlas = makeAtlas();
    this.glyphU = {
      uViewport: { value: new THREE.Vector2(1280, 720) }, uPx: { value: G.px }, uAtlas: { value: this.atlas },
      uChip: { value: col(MARK_PALETTE.chip) }, uLabel: { value: col(MARK_PALETTE.label) }, uCells: { value: ATLAS.length },
    };
    const gm = new THREE.ShaderMaterial({ uniforms: this.glyphU, vertexShader: GLYPH_VERT, fragmentShader: GLYPH_FRAG, transparent: true, depthWrite: false, depthTest: false, toneMapped: false, fog: false });
    this.glyphs = new THREE.InstancedMesh(gq, gm, 4);
    this.glyphs.name = 'TagGlyphs';
    this.glyphs.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.glyphs.count = 0;
    this.glyphs.renderOrder = 10;
    this.glyphs.frustumCulled = false;
    this.glyphs.visible = false;

    this.group.add(this.foot, this.others, this.ptr, this.glyphs);
    if (scene && scene.add) scene.add(this.group);
    // excluded from the planar reflection (CAM §7.1)
    const refl = gfx && gfx.reflection;
    if (refl && Array.isArray(refl.hidden)) refl.hidden.push(this.group);

    // animated state
    this.s = {
      vis: 0, pips: [1, 1, 1], gasA: 0, gas: 1, pressA: 0, pressTier: 0, pressT: 0, stanceA: 0,
      board: -1, boardQ: '', burstFlash: 0,
      ptrA: 0, ptrShowT: 0, ptrFarT: 0, wasDefending: false, assignMan: null,
      glyphA: [0, 0, 0, 0], glyphPop: [0, 0, 0, 0], glyphFlash: [0, 0, 0, 0], padHeldT: 0, lastBurst: null, burstEvent: null,
      meId: null, facing: 0,
    };
    this._m = new THREE.Matrix4(); this._q = new THREE.Quaternion(); this._v = new THREE.Vector3(); this._sc = new THREE.Vector3(1, 1, 1);
    this._c = new THREE.Color(); this._c2 = new THREE.Color();
    this._up = new THREE.Vector3(0, 1, 0);
    this._vp = new THREE.Vector2();
  }

  // Presentation options: {visible, color:'amber'|'violet'|'ice'|'rose'|hex, size 0.7..1.3, assign:true|false|null, glyphs}
  setOptions(o = {}) {
    if (!o || typeof o !== 'object') return this.opts;
    if (typeof o.visible === 'boolean') this.opts.visible = o.visible;
    if (typeof o.color === 'string') this.opts.color = o.color;
    if (Number.isFinite(+o.size)) this.opts.size = clamp(+o.size > 3 ? +o.size / 100 : +o.size, 0.7, 1.3);
    if (o.assign === true || o.assign === false || o.assign === null) this.opts.assign = o.assign;
    if (typeof o.glyphs === 'boolean') this.opts.glyphs = o.glyphs;
    if (this.footU) setCol(this.footU.uCol.value, MARK_COLORS[this.opts.color] || this.opts.color, MARK_COLORS.amber);
    return this.opts;
  }

  // kind: 'boardread' (q), 'burst' (n), 'tag' (icon index 0..3), 'release' ({tier}).
  pulse(kind, data) {
    const s = this.s;
    switch (kind) {
      case 'boardread': if (data !== 'miss') { s.board = 0; s.boardQ = data || 'good'; } break;
      case 'burst': s.burstFlash = 0.18; if (Number.isFinite(data)) s.burstEvent = data; break;
      case 'tag': { const i = data | 0; if (i >= 0 && i < 4) s.glyphFlash[i] = G.flashT; break; }
      case 'release': {
        const tier = data && Number.isFinite(data.tier) ? data.tier : null;
        if (tier !== null) { s.pressTier = clamp(tier | 0, 0, 4); s.pressT = MARK.pressHold; }
        break;
      }
      default: break;
    }
  }

  // Events (seat-filtered on the server where noted): boardread{id,q}, burst{id,n}, assign{id,man},
  // release{id,tier,ft}, rebound{id,timing}.
  onEvent(e) {
    if (!e || !e.k) return;
    const me = this.s.meId;
    const mine = me != null && e.id === me;
    switch (e.k) {
      case 'boardread': if (mine || e.id == null) this.pulse('boardread', e.q); break;
      case 'rebound': if (mine && e.timing === 'good') this.pulse('boardread', 'good'); break;
      case 'burst': if (mine || e.id == null) this.pulse('burst', e.n); break;
      case 'assign': if (mine) this.s.assignMan = e.man != null ? e.man : null; break;
      case 'release': if (mine && !e.ft) this.pulse('release', { tier: Number.isFinite(e.tier) ? e.tier : tierOfPressure(e.p) }); break;
      default: break;
    }
  }

  _bodyPos(ctx, id) {
    if (id == null) return null;
    if (typeof ctx.bodyPos === 'function') { const p = ctx.bodyPos(id); if (p) return p; }
    const list = ctx.bodies;
    if (list) {
      if (typeof list.get === 'function') { const b = list.get(id); if (b) return b; }
      else for (let i = 0; i < list.length; i++) if (list[i] && list[i].id === id) return list[i];
    }
    return null;
  }

  update(dt, ctx = {}, camera = null) {
    dt = clamp(Number.isFinite(dt) ? dt : 0, 0, 0.1);
    this.t += dt;
    const s = this.s, o = this.opts;
    if (ctx.meId != null) s.meId = ctx.meId; else if (ctx.me && ctx.me.id != null) s.meId = ctx.me.id;
    const shown = o.visible && !HIDDEN_LAYERS.has(ctx.layer) && ctx.live !== false;
    this._groupVis = shown;
    this.group.visible = shown;
    if (!shown) { this.foot.visible = this.others.visible = this.ptr.visible = this.glyphs.visible = false; return; }
    this._footprint(dt, ctx);
    this._others(ctx);
    this._pointer(dt, ctx);
    this._glyphs(dt, ctx, camera);
  }

  _footprint(dt, ctx) {
    const s = this.s, U = this.footU, me = ctx.me;
    const on = !!(me && Number.isFinite(me.x) && Number.isFinite(me.z));
    s.vis = approach(s.vis, on ? 1 : 0, 1 / 0.12, dt);
    this.foot.visible = s.vis > 0.003 && on;
    if (!on) return;
    let facing = Number.isFinite(me.facing) ? me.facing : Number.isFinite(ctx.facing) ? ctx.facing : s.facing;
    s.facing = facing;
    this.foot.position.set(me.x, 0.012, me.z);
    this.foot.rotation.set(0, facing, 0);
    U.uSize.value = this.opts.size;
    // opacity: 0.75 ↔ 0.90 at 0.8 Hz, a steady 0.95 with the ball; a Burst spend flashes it
    const hasBall = !!(me.hasBall || ctx.hasBall);
    const pulse = MARK.pulseLo + (MARK.pulseHi - MARK.pulseLo) * (0.5 + 0.5 * Math.sin(this.t * 2 * Math.PI * MARK.pulseHz));
    s.burstFlash = Math.max(0, s.burstFlash - dt);
    U.uAlpha.value = (hasBall ? MARK.withBall : pulse) * s.vis + (s.burstFlash > 0 ? 0.05 : 0);
    // Burst diamonds (3 per possession): lit = available, spent fades to 15% over 120 ms; hidden without data
    let burst = Number.isFinite(ctx.burst) ? ctx.burst : s.burstEvent;
    for (let i = 0; i < 3; i++) {
      const tgt = burst == null ? 0 : i < Math.round(burst) ? 1 : MARK.pipSpent;
      s.pips[i] = burst == null ? 0 : approach(s.pips[i], tgt, (1 - MARK.pipSpent) / MARK.pipFade, dt);
    }
    U.uPips.value.set(s.pips[0], s.pips[1], s.pips[2]);
    // Gas arc: gas fraction; visible below 0.60 or while sprinting; amber → red below 0.30
    const gas = Number.isFinite(ctx.gas) ? clamp(ctx.gas, 0, 1) : energyFrac(ctx.energy);
    const gasOn = gas !== null && (gas < MARK.gasShow || !!ctx.sprinting);
    s.gasA = approach(s.gasA, gasOn ? 1 : 0, 1 / MARK.gasFade, dt);
    if (gas !== null) s.gas = gas;
    U.uGas.value = s.gas;
    U.uGasA.value = s.gasA * s.vis * 0.95;
    const low = clamp((s.gas - (MARK.gasLow - 0.05)) / 0.10, 0, 1);
    this._c.set(MARK_PALETTE.gasRed); this._c2.set(MARK_COLORS.amber);
    U.uGasCol.value.copy(this._c).lerp(this._c2, low);
    // Pressure dashes: live tier while the local shot is being held, then the release tier for 0.7 s
    let tier = null;
    if (ctx.shooting) tier = Number.isFinite(ctx.pressureTier) ? ctx.pressureTier : tierOfPressure(ctx.pressure);
    if (tier !== null) { s.pressTier = clamp(tier | 0, 0, 4); s.pressT = MARK.pressHold; }
    else s.pressT = Math.max(0, s.pressT - dt);
    s.pressA = approach(s.pressA, (tier !== null || s.pressT > 0) ? 0.9 : 0, 1 / 0.12, dt);
    U.uPressA.value = s.pressA * s.vis;
    U.uPressCol.value.set(MARK_PALETTE.tiers[s.pressTier]);
    // stance arc: subtle, only for a defender in Lockstance
    s.stanceA = approach(s.stanceA, ctx.stance && !hasBall ? MARK.stanceAlpha : 0, 1 / 0.15, dt);
    U.uStanceA.value = s.stanceA * s.vis;
    // Board Read chevrons: slide inward 0.8 → 0.3 m over 150 ms, hold, fade
    if (s.board >= 0) {
      s.board += dt;
      const B = MARK.board, u = clamp(s.board / B.slide, 0, 1), e = 1 - (1 - u) * (1 - u);
      U.uBoardR.value = B.from + (B.to - B.from) * e;
      const fade = s.board > B.slide + B.hold ? 1 - clamp((s.board - B.slide - B.hold) / B.fade, 0, 1) : 1;
      U.uBoardA.value = fade * (s.boardQ === 'perfect' ? 1 : 0.85) * s.vis;
      if (s.board > B.slide + B.hold + B.fade) { s.board = -1; U.uBoardA.value = 0; }
    } else U.uBoardA.value = 0;
  }

  _others(ctx) {
    const list = Array.isArray(ctx.others) ? ctx.others : [];
    let n = 0;
    for (let i = 0; i < list.length && n < MARK.maxOthers; i++) {
      const b = list[i];
      if (!b || !Number.isFinite(b.x) || !Number.isFinite(b.z)) continue;
      this._q.setFromAxisAngle(this._up, Number.isFinite(b.facing) ? b.facing : 0);
      this._sc.setScalar(this.opts.size);
      this._m.compose(this._v.set(b.x, 0.011, b.z), this._q, this._sc);
      this.others.setMatrixAt(n, this._m);
      setCol(this._c, b.color, MARK_PALETTE.otherDefault);
      this.otherCol.setXYZW(n, this._c.r, this._c.g, this._c.b, MARK.otherAlpha);
      n++;
    }
    this.others.count = n;
    this.others.visible = n > 0;
    if (n) { this.others.instanceMatrix.needsUpdate = true; this.otherCol.needsUpdate = true; }
  }

  _pointer(dt, ctx) {
    const s = this.s, me = ctx.me;
    const enabled = this.opts.assign !== null ? this.opts.assign : ctx.assignOn === true;
    const defending = !!ctx.defending;
    let tgt = ctx.assignTarget && Number.isFinite(ctx.assignTarget.x) ? ctx.assignTarget : this._bodyPos(ctx, s.assignMan);
    if (defending && !s.wasDefending) s.ptrShowT = P.showT;   // team switched to defense: 1.5 s
    s.wasDefending = defending;
    s.ptrShowT = Math.max(0, s.ptrShowT - dt);
    let dist = 0;
    if (me && tgt) dist = Math.hypot(tgt.x - me.x, tgt.z - me.z);
    s.ptrFarT = defending && dist > P.farD ? s.ptrFarT + dt : 0;
    const want = enabled && defending && !!me && !!tgt && dist > 0.9 && (s.ptrShowT > 0 || s.ptrFarT > P.farT);
    s.ptrA = approach(s.ptrA, want ? 1 : 0, 1 / P.fade, dt);
    this.ptr.visible = s.ptrA > 0.003 && !!me && !!tgt;
    if (!this.ptr.visible) return;
    this.ptrU.uA.value.set(me.x, me.z);
    this.ptrU.uB.value.set(tgt.x, tgt.z);
    this.ptrU.uAlpha.value = s.ptrA * P.alpha;
    const pad = P.bracket + 0.3;
    const x0 = Math.min(me.x, tgt.x) - pad, x1 = Math.max(me.x, tgt.x) + pad, z0 = Math.min(me.z, tgt.z) - pad, z1 = Math.max(me.z, tgt.z) + pad;
    this.ptr.position.set((x0 + x1) / 2, 0.011, (z0 + z1) / 2);
    this.ptr.scale.set(x1 - x0, 1, z1 - z0);
  }

  _glyphs(dt, ctx, camera) {
    const s = this.s, g = ctx.glyphs;
    const mates = g && Array.isArray(g.mates) ? orderMates(g.mates, s.meId) : null;
    const pad = g && g.device === 'pad';
    const handler = !!(g && (g.handler || (ctx.me && ctx.me.hasBall)));
    if (pad && g.mod) s.padHeldT += dt; else s.padHeldT = 0;
    const hideMeter = !!ctx.shooting;
    let base = 0;
    if (this.opts.glyphs && mates && !hideMeter) {
      if (pad) base = g.mod && s.padHeldT >= G.padDelay ? 1 : 0;
      else base = handler ? G.kbAlpha : 0;
    }
    const labels = pad ? GLYPH_LABELS.pad : GLYPH_LABELS.kb;
    let n = 0;
    for (let i = 0; i < 4; i++) {
      s.glyphFlash[i] = Math.max(0, s.glyphFlash[i] - dt);
      const m = mates && mates[i];
      const want = m ? (s.glyphFlash[i] > 0 && base > 0 ? 1 : base) : 0;
      // pop-in 120 ms (scale 0.7 → 1), fade out 120 ms
      if (want > 0) s.glyphPop[i] = Math.min(1, s.glyphPop[i] + dt / G.popT); else s.glyphPop[i] = Math.max(0, s.glyphPop[i] - dt / G.popT);
      s.glyphA[i] = want > 0 ? approach(s.glyphA[i], want, 1 / G.popT, dt) : approach(s.glyphA[i], 0, 1 / G.popT, dt);
      if (!m || s.glyphA[i] < 0.003) continue;
      const h = Number.isFinite(m.height) ? m.height : 2.0;
      this._m.makeTranslation(m.x, (Number.isFinite(m.y) ? Math.max(0, m.y) : 0) + h + G.above, m.z);
      this.glyphs.setMatrixAt(n, this._m);
      setCol(this._c, m.color, MARK_PALETTE.otherDefault);
      this.glyphCol.setXYZW(n, this._c.r, this._c.g, this._c.b, s.glyphA[i]);
      const u = s.glyphPop[i], e = 1 - (1 - u) * (1 - u);
      this.glyphMeta.setXY(n, ATLAS.indexOf(labels[i]), G.popFrom + (1 - G.popFrom) * e);
      n++;
    }
    this.glyphs.count = n;
    this.glyphs.visible = n > 0;
    if (!n) return;
    this.glyphs.instanceMatrix.needsUpdate = true; this.glyphCol.needsUpdate = true; this.glyphMeta.needsUpdate = true;
    const r = this.gfx && this.gfx.renderer;
    if (r && r.getSize) r.getSize(this._vp); else if (typeof innerWidth !== 'undefined') this._vp.set(innerWidth, innerHeight);
    else this._vp.set(1280, 720);
    if (this._vp.x > 0 && this._vp.y > 0) this.glyphU.uViewport.value.copy(this._vp);
  }

  debug() {
    const s = this.s, U = this.footU;
    return {
      shown: this.group.visible, foot: this.foot.visible, others: this.others.visible ? this.others.count : 0,
      pointer: this.ptr.visible ? +this.ptrU.uAlpha.value.toFixed(3) : 0, glyphs: this.glyphs.visible ? this.glyphs.count : 0,
      alpha: +U.uAlpha.value.toFixed(3), pips: s.pips.map((v) => +v.toFixed(3)), gas: +U.uGas.value.toFixed(3), gasA: +U.uGasA.value.toFixed(3),
      gasCol: '#' + U.uGasCol.value.getHexString(), color: '#' + U.uCol.value.getHexString(),
      pressA: +U.uPressA.value.toFixed(3), pressTier: s.pressTier, stanceA: +U.uStanceA.value.toFixed(3),
      boardA: +U.uBoardA.value.toFixed(3), boardR: +U.uBoardR.value.toFixed(3), size: U.uSize.value,
      glyphA: s.glyphA.map((v) => +v.toFixed(3)), glyphScale: Array.from({ length: this.glyphs.count }, (_, i) => +this.glyphMeta.getY(i).toFixed(3)),
      glyphLabels: Array.from({ length: this.glyphs.count }, (_, i) => ATLAS[this.glyphMeta.getX(i)]),
      drawCalls: [this.foot, this.others, this.ptr, this.glyphs].filter((m) => m.visible).length,
    };
  }

  dispose() {
    if (this.group.parent) this.group.parent.remove(this.group);
    const refl = this.gfx && this.gfx.reflection;
    if (refl && Array.isArray(refl.hidden)) { const i = refl.hidden.indexOf(this.group); if (i >= 0) refl.hidden.splice(i, 1); }
    for (const m of [this.foot, this.others, this.ptr, this.glyphs]) { m.geometry.dispose(); m.material.dispose(); }
    if (this.atlas) this.atlas.dispose();
  }
}

// Teammates in the server's icon order: by slot, skipping the local user (server iconTarget).
export function orderMates(mates, meId) {
  const out = mates.filter((m) => m && m.id !== meId && Number.isFinite(m.x) && Number.isFinite(m.z));
  if (out.some((m) => Number.isFinite(m.slot))) out.sort((a, b) => (a.slot ?? 99) - (b.slot ?? 99));
  return out.slice(0, 4);
}
// Pressure Score 0..1 → tier 0..4 (Clean, Brushed, Bothered, Crowded, Buried).
export function tierOfPressure(p) {
  if (!Number.isFinite(p)) return null;
  let t = 0;
  for (const edge of PRESSURE_TIERS) if (p >= edge) t++;
  return t;
}
// Energy 0..1 or 0..100 → 0..1 (null when absent).
function energyFrac(e) {
  if (!Number.isFinite(e)) return null;
  return clamp(e > 1.0001 ? e / 100 : e, 0, 1);
}
