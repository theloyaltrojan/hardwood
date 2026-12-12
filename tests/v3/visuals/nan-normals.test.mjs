// Black-frame regression (fixer, wave 1): the one-frame all-black flicker came from NaN pixels in
// normal-mapped materials (normalize of a zero interpolated tangent, inversesqrt of a flushed
// denormal in the derivative frame), spread over the whole frame by the bloom mip chain.
// materials.js patches three's normal-map chunks; this checks the patch is live for every path
// and that the guarded math stays finite where the stock math went NaN/inf.
import test from 'node:test';
import assert from 'node:assert/strict';
import { THREE, MAT } from './_vis.mjs';

const C = THREE.ShaderChunk;

test('every normal-map chunk path is patched (no upstream drift)', () => {
  assert.deepEqual(MAT.NAN_SAFE_NORMALS_MISSED, []);
  assert.match(C.normalmap_pars_fragment, /vec3 hhSafeNormalize\( vec3 v, vec3 fallback \)/);
  assert.match(C.normalmap_pars_fragment, /det > 1e-20/);
  assert.doesNotMatch(C.normal_fragment_begin, /normalize\( vTangent \)|normalize\( vBitangent \)/);
  assert.doesNotMatch(C.normal_fragment_maps, /normal = normalize\( tbn \* mapN \)/);
  assert.doesNotMatch(C.clearcoat_normal_fragment_maps, /normalize\( tbn2 \* clearcoatMapN \)/);
});

test('the helper is declared before any use in each lit shader that includes the chunks', () => {
  // every ShaderLib program that includes normal_fragment_begin also includes normalmap_pars_fragment
  // earlier (the helper's home), so the patched chunks always compile
  for (const [name, lib] of Object.entries(THREE.ShaderLib)) {
    const fs = lib.fragmentShader;
    if (!fs.includes('#include <normal_fragment_begin>')) continue;
    const pars = fs.indexOf('#include <normalmap_pars_fragment>'), begin = fs.indexOf('#include <normal_fragment_begin>');
    assert.ok(pars >= 0 && pars < begin, `${name}: normalmap_pars_fragment before normal_fragment_begin`);
  }
});

// JS model of the GLSL: stock vs guarded, on the inputs that produced the black frames
const norm = (v) => { const l = Math.hypot(...v); return v.map((x) => x / l); };
const safe = (v, fb) => { const l = v[0] * v[0] + v[1] * v[1] + v[2] * v[2]; return l > 1e-16 ? v.map((x) => x / Math.sqrt(l)) : fb; };
const finite = (v) => v.every(Number.isFinite);

test('a zero interpolated tangent: stock frame is NaN, guarded frame keeps the surface normal', () => {
  const N = [0, 0, 1], T0 = [0, 0, 0], B = [0, 1, 0], mapN = [0.2, -0.1, 0.97];
  assert.ok(!finite(norm(T0)), 'stock normalize(0) is NaN');
  const T = safe(T0, [0, 0, 0]), Bn = safe(B, [0, 0, 0]);
  const v = [0, 1, 2].map((i) => T[i] * mapN[0] + Bn[i] * mapN[1] + N[i] * mapN[2]);
  const n = safe(v, N);
  assert.ok(finite(n));
  assert.ok(Math.abs(Math.hypot(...n) - 1) < 1e-9);
  assert.ok(n[2] > 0.99, 'stays on the surface side');
});

test('a degenerate derivative frame: flushed det gives no inf scale', () => {
  const flushed = 0; // a denormal det after flush-to-zero is compared as > 0 on some drivers, then rsqrt(0) = inf
  const stockScale = 1 / Math.sqrt(flushed);
  assert.equal(stockScale, Infinity);
  assert.ok(Number.isNaN(0 * stockScale), 'T·inf with a zero component is NaN');
  const guarded = 1e-38 > 1e-20 ? 1 / Math.sqrt(1e-38) : 0;
  assert.equal(guarded, 0);
});
