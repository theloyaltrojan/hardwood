// Planar reflection v3 for the hardwood (VIS §3.4).
// - The scene is rendered from a camera mirrored about y = 0 into a reduced-resolution half-float
//   target with a depth texture and mipmaps. Only layer LAYER_REFLECT (2) is drawn: players, ball,
//   hoops, rig lenses, jumbotron, courtside crowd/chairs/table and a dark stand-in bowl.
// - Floor shader: contact hardening (blur grows with the reflected object's height above the floor,
//   read back from the depth texture), vertical anisotropic streaks, and the result replaces the
//   clearcoat IBL radiance, so three's own clearcoat Fresnel decides how strong it is (near mirror at
//   grazing angles, mostly wood looking down). Nothing is added on top any more.
import * as THREE from 'three';
import { chainCompile } from './materials.js';

export const LAYER_REFLECT = 2;

const _camPos = new THREE.Vector3();
const _lookAt = new THREE.Vector3();
const _target = new THREE.Vector3();
const _rot = new THREE.Matrix4();
const _view = new THREE.Vector3();
const _plane = new THREE.Plane();
const _clip = new THREE.Vector4();
const _q = new THREE.Vector4();
const _dir = new THREE.Vector3();
const NORMAL = new THREE.Vector3(0, 1, 0);
const ORIGIN = new THREE.Vector3(0, 0, 0);
const CLEAR = new THREE.Color(0.010, 0.010, 0.013);

function makeTarget(halfFloat) {
  const t = new THREE.WebGLRenderTarget(4, 4, {
    type: halfFloat ? THREE.HalfFloatType : THREE.UnsignedByteType,
    samples: 0,
    depthTexture: new THREE.DepthTexture(4, 4),
  });
  t.texture.generateMipmaps = true;
  t.texture.minFilter = THREE.LinearMipmapLinearFilter;
  t.texture.magFilter = THREE.LinearFilter;
  t.depthTexture.minFilter = THREE.NearestFilter;
  t.depthTexture.magFilter = THREE.NearestFilter;
  return t;
}

// Reflect-only stand-in for the dark bowl (r 30 m, h 25 m, vertical gradient).
function makeReflectBowl() {
  const geo = new THREE.CylinderGeometry(30, 30, 25, 48, 4, true);
  const pos = geo.attributes.position, col = new Float32Array(pos.count * 3);
  const bot = new THREE.Color('#0b0a0c'), top = new THREE.Color('#030305'), c = new THREE.Color();
  for (let i = 0; i < pos.count; i++) {
    const t = (pos.getY(i) + 12.5) / 25;
    c.copy(bot).lerp(top, t);
    col[i * 3] = c.r; col[i * 3 + 1] = c.g; col[i * 3 + 2] = c.b;
  }
  geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
  const m = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.BackSide, fog: false, depthWrite: false }));
  m.name = 'ReflectBowl';
  m.position.y = 12.5;
  m.renderOrder = -10;
  m.layers.set(LAYER_REFLECT);
  m.frustumCulled = false;
  return m;
}

export class PlanarReflection {
  constructor() {
    this.camera = new THREE.PerspectiveCamera();
    this.camera.matrixAutoUpdate = true;
    this.camera.layers.set(LAYER_REFLECT);
    this.halfFloat = true;
    this.target = makeTarget(true);
    this.textureMatrix = new THREE.Matrix4();
    this.invViewProj = new THREE.Matrix4();
    this.enabled = false;
    this.scale = 0.5;
    this.every = 1;          // render every Nth frame (low preset: 2)
    this.mix = 1.0;
    this.frame = 0;
    this.rendered = false;
    this.lastPos = new THREE.Vector3(1e9, 0, 0);
    this.lastDir = new THREE.Vector3(0, 0, -1);
    this.hidden = [];        // objects to hide while rendering the mirror (decals that might be tagged)
    this.tagged = new WeakSet();
    this.bowl = makeReflectBowl();
    this.uniforms = {
      uReflTex: { value: this.target.texture },
      uReflDepth: { value: this.target.depthTexture },
      uReflMatrix: { value: this.textureMatrix },
      uReflInvViewProj: { value: this.invViewProj },
      uReflTexel: { value: new THREE.Vector2(1 / 4, 1 / 4) },
      uReflMix: { value: 0 },
      uReflBoost: { value: 2.5 },
      uReflBlurK: { value: 2.2 },
      uReflCam: { value: new THREE.Vector3() },
    };
    this.size = [4, 4];
  }

  // Must be called once with a renderer: falls back to 8-bit targets without half-float colour buffers.
  checkSupport(renderer) {
    if (this._checked) return;
    this._checked = true;
    const gl = renderer.getContext();
    const ok = !!(gl.getExtension('EXT_color_buffer_half_float') || gl.getExtension('EXT_color_buffer_float'));
    if (!ok && this.halfFloat) {
      this.halfFloat = false;
      this.target.dispose();
      this.target = makeTarget(false);
      this.uniforms.uReflTex.value = this.target.texture;
      this.uniforms.uReflDepth.value = this.target.depthTexture;
      this.setSize(this.size[0] / this.scale, this.size[1] / this.scale);
    }
  }

  setSize(w, h) {
    const rw = Math.max(4, Math.floor(w * this.scale)), rh = Math.max(4, Math.floor(h * this.scale));
    this.size = [rw, rh];
    this.target.setSize(rw, rh);
    this.uniforms.uReflTexel.value.set(1 / rw, 1 / rh);
  }

  // on, render scale, blend (uReflMix), update interval in frames.
  setEnabled(on, scale, mix, every = 1) {
    this.enabled = !!on;
    if (scale) this.scale = scale;
    if (mix !== undefined) this.mix = mix;
    this.every = Math.max(1, every | 0);
    this.rendered = false;
    this.uniforms.uReflMix.value = this.enabled ? this.mix : 0;
  }

  // Tag player roots (scene children named player-*) and their meshes into the reflect layer.
  autoTag(scene) {
    for (const o of scene.children) {
      if (this.tagged.has(o) || !o.name || !o.name.startsWith('player-')) continue;
      o.traverse((c) => c.layers.enable(LAYER_REFLECT));
      // late-loaded children (re-skins) get tagged on the next pass through a fresh WeakSet entry
      if (o.children.length) this.tagged.add(o);
    }
  }

  render(renderer, scene, camera) {
    if (!this.enabled) return;
    this.checkSupport(renderer);
    if (!this.bowl.parent) scene.add(this.bowl);
    this.autoTag(scene);
    camera.updateMatrixWorld();
    _camPos.setFromMatrixPosition(camera.matrixWorld);
    if (_camPos.y <= 0.02) return; // below the floor: nothing sensible to reflect
    // every-other-frame mode, re-rendered at once when the camera moved > 0.5 m or turned > 4°
    this.frame++;
    camera.getWorldDirection(_dir);
    const moved = _camPos.distanceToSquared(this.lastPos) > 0.25 || _dir.dot(this.lastDir) < Math.cos(THREE.MathUtils.degToRad(4));
    if (this.every > 1 && this.rendered && !moved && this.frame % this.every !== 0) return;
    this.lastPos.copy(_camPos); this.lastDir.copy(_dir);
    const rc = this.camera;

    _view.subVectors(ORIGIN, _camPos).reflect(NORMAL).negate().add(ORIGIN);
    _rot.extractRotation(camera.matrixWorld);
    _lookAt.set(0, 0, -1).applyMatrix4(_rot).add(_camPos);
    _target.subVectors(ORIGIN, _lookAt).reflect(NORMAL).negate().add(ORIGIN);

    rc.position.copy(_view);
    rc.up.set(0, 1, 0).applyMatrix4(_rot).reflect(NORMAL);
    rc.lookAt(_target);
    rc.far = camera.far;
    rc.near = camera.near;
    rc.updateMatrixWorld();
    rc.projectionMatrix.copy(camera.projectionMatrix);
    this.uniforms.uReflCam.value.copy(_camPos);

    // Oblique near plane = the floor, so nothing under the floor leaks into the reflection.
    _plane.setFromNormalAndCoplanarPoint(NORMAL, ORIGIN).applyMatrix4(rc.matrixWorldInverse);
    _clip.set(_plane.normal.x, _plane.normal.y, _plane.normal.z, _plane.constant);
    const pm = rc.projectionMatrix.elements;
    _q.x = (Math.sign(_clip.x) + pm[8]) / pm[0];
    _q.y = (Math.sign(_clip.y) + pm[9]) / pm[5];
    _q.z = -1;
    _q.w = (1 + pm[10]) / pm[14];
    _clip.multiplyScalar(2 / _clip.dot(_q));
    pm[2] = _clip.x; pm[6] = _clip.y; pm[10] = _clip.z + 1 - 0.003; pm[14] = _clip.w;
    rc.projectionMatrixInverse.copy(rc.projectionMatrix).invert();

    this.textureMatrix.set(0.5, 0, 0, 0.5, 0, 0.5, 0, 0.5, 0, 0, 0.5, 0.5, 0, 0, 0, 1);
    this.textureMatrix.multiply(rc.projectionMatrix).multiply(rc.matrixWorldInverse);
    this.invViewProj.multiplyMatrices(rc.projectionMatrix, rc.matrixWorldInverse).invert();

    const vis = this.hidden.map((o) => o.visible);
    for (const o of this.hidden) o.visible = false;
    const prevTarget = renderer.getRenderTarget();
    const prevShadow = renderer.shadowMap.autoUpdate;
    const prevBg = scene.background, prevFog = scene.fog;
    const prevClear = renderer.getClearColor(new THREE.Color()), prevAlpha = renderer.getClearAlpha();
    scene.background = null;
    scene.fog = null;
    renderer.shadowMap.autoUpdate = false;
    renderer.setRenderTarget(this.target);
    renderer.setClearColor(CLEAR, 0);
    renderer.state.buffers.depth.setMask(true);
    renderer.clear();
    try {
      renderer.render(scene, rc);
    } finally {
      renderer.setRenderTarget(prevTarget);
      renderer.setClearColor(prevClear, prevAlpha);
      renderer.shadowMap.autoUpdate = prevShadow;
      scene.background = prevBg;
      scene.fog = prevFog;
      this.hidden.forEach((o, i) => { o.visible = vis[i]; });
    }
    this.rendered = true;
  }

  // Inject the reflection into a floor material (MeshPhysical with clearcoat preferred; Standard
  // materials mix it into the base specular radiance instead). gloss scales the blend per material.
  patchMaterial(mat, gloss = 1) {
    const U = this.uniforms;
    const glossU = { value: gloss };
    mat.userData.reflGloss = glossU;
    return chainCompile(mat, (shader) => {
      Object.assign(shader.uniforms, U);
      shader.uniforms.uReflGloss = glossU;
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', '#include <common>\nuniform mat4 uReflMatrix;\nvarying vec4 vReflCoord;\nvarying vec3 vReflWorld;')
        .replace('#include <project_vertex>', '#include <project_vertex>\nvec4 hhRw = modelMatrix * vec4( transformed, 1.0 );\nvReflWorld = hhRw.xyz;\nvReflCoord = uReflMatrix * hhRw;');
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', `#include <common>
uniform sampler2D uReflTex;
uniform sampler2D uReflDepth;
uniform mat4 uReflInvViewProj;
uniform vec2 uReflTexel;
uniform float uReflMix;
uniform float uReflBoost;
uniform float uReflBlurK;
uniform float uReflGloss;
uniform vec3 uReflCam;
varying vec4 vReflCoord;
varying vec3 vReflWorld;
// returns rgb = blurred reflection (linear HDR), a = coverage (0 where only cleared)
vec4 hhReflect( float coatRough ) {
  vec2 ruv = vReflCoord.xy / vReflCoord.w;
  float z = texture2D( uReflDepth, ruv ).r;
  float h = 30.0;
  if ( z < 0.99999 ) {
    vec4 pw = uReflInvViewProj * vec4( vec3( ruv, z ) * 2.0 - 1.0, 1.0 );
    h = max( 0.0, pw.y / pw.w );
  }
  float viewDist = max( 1.0, distance( uReflCam, vReflWorld ) );
  float lod = clamp( log2( 1.0 + uReflBlurK * h * ( coatRough / 0.08 ) * ( 18.0 / viewDist ) ), 0.0, 6.0 );
  // anisotropic streak: a narrower isotropic mip (lod − 1, sets the horizontal width) sampled by
  // 9 broad-Gaussian taps along the view direction (screen vertical; σ ≈ 2.3 taps, vertical:horizontal
  // ≈ 2:1, B2 streak ≥ 1.8). Tap spacing stays at the mip's own footprint so the taps merge into one
  // continuous vertical smear instead of ghosts.
  float lodI = max( 0.0, lod - 1.0 );
  vec2 off = vec2( 0.0, 0.5 * exp2( lod ) * uReflTexel.y );
  vec4 r = 0.147 * textureLod( uReflTex, ruv, lodI )
         + 0.137 * ( textureLod( uReflTex, ruv + off, lodI ) + textureLod( uReflTex, ruv - off, lodI ) )
         + 0.123 * ( textureLod( uReflTex, ruv + 2.0 * off, lodI ) + textureLod( uReflTex, ruv - 2.0 * off, lodI ) )
         + 0.098 * ( textureLod( uReflTex, ruv + 3.0 * off, lodI ) + textureLod( uReflTex, ruv - 3.0 * off, lodI ) )
         + 0.069 * ( textureLod( uReflTex, ruv + 4.0 * off, lodI ) + textureLod( uReflTex, ruv - 4.0 * off, lodI ) );
  float edge = smoothstep( 0.0, 0.03, ruv.x ) * smoothstep( 1.0, 0.97, ruv.x ) * smoothstep( 0.0, 0.03, ruv.y ) * smoothstep( 1.0, 0.97, ruv.y );
  r.a = clamp( r.a, 0.0, 1.0 ) * edge;
  return r;
}`)
        .replace('#include <lights_fragment_maps>', `#include <lights_fragment_maps>
if ( uReflMix > 0.0 ) {
#ifdef USE_CLEARCOAT
  vec4 hhR = hhReflect( material.clearcoatRoughness );
  clearcoatRadiance = mix( clearcoatRadiance, hhR.rgb * uReflBoost, uReflMix * uReflGloss * hhR.a );
#else
  vec4 hhR = hhReflect( max( material.roughness * 0.5, 0.08 ) );
  radiance = mix( radiance, hhR.rgb * uReflBoost, uReflMix * uReflGloss * hhR.a * 0.6 );
#endif
}`);
    }, 'hh-floor-refl-v3');
  }

  // B2 helper: reflection target stats (size, layer, whether it rendered this frame).
  probeReflection() {
    return { enabled: this.enabled, size: [...this.size], every: this.every, mix: this.uniforms.uReflMix.value, halfFloat: this.halfFloat, rendered: this.rendered };
  }
}
