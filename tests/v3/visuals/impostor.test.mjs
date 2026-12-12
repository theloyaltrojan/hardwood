// VIS §3.6.2 Living Bowl impostor runtime (package I): fan state machine (GLSL ≡ JS mirror),
// manifest → cell table for J's crowd_atlas.json and for the runtime bake.
import test from 'node:test';
import assert from 'node:assert/strict';
import { CROWD } from './_vis.mjs';

const { resolveFanFrame, fanStand, FAN_FRAMES, CROWD_TUNING, HH_FAN_FRAME_GLSL, buildCellTable, nearManifest, atlasCell, REST_PAIRS } = CROWD;
const STANDING = new Set(['stand_idle', 'stand_clap_open', 'stand_clap_shut', 'stand_arms_up', 'stand_jump']);

// Translate the generated GLSL into JS so both implementations run on the same inputs.
function glslToJs(src) {
  const body = src
    .replace(/float hhFanFrame\(([^)]*)\)/, (_, args) => `function hhFanFrame(${args.replace(/float /g, '')})`)
    .replace(/\bfloat (\w+) =/g, 'let $1 =')
    .replace(/\bfloor\(/g, 'Math.floor(')
    .replace(/(\d+\.\d+)/g, '$1');
  // eslint-disable-next-line no-new-func
  return new Function('fract', `${body}; return hhFanFrame;`)((x) => x - Math.floor(x));
}

function rng(seed) { let s = seed >>> 0; return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296); }

test('hhFanFrame GLSL and resolveFanFrame agree on 20k random fans', () => {
  const glsl = glslToJs(HH_FAN_FRAME_GLSL);
  const r = rng(7);
  let mismatch = 0;
  for (let i = 0; i < 20000; i++) {
    const ex = r() * 1.3, thr = 0.12 + r() * 0.75, time = r() * 120, phase = r(), rate = 0.9 + r() * 0.2, h = r();
    const st = fanStand(thr, ex);
    if (glsl(st, ex, time, phase, rate, h) !== resolveFanFrame(st, ex, time, phase, rate, h)) mismatch++;
  }
  assert.equal(mismatch, 0);
});

test('state machine: calm crowd sits, big play stands most matching fans, frames step at 12 fps', () => {
  const r = rng(3);
  let standCalm = 0, standBig = 0;
  const N = 4000;
  for (let i = 0; i < N; i++) {
    const thr = 0.12 + r() * 0.75, phase = r(), rate = 0.9 + r() * 0.2, h = r();
    if (STANDING.has(FAN_FRAMES[resolveFanFrame(fanStand(thr, 0.05), 0.05, 10, phase, rate, h)])) standCalm++;
    if (STANDING.has(FAN_FRAMES[resolveFanFrame(fanStand(thr, 1.0), 1.0, 10, phase, rate, h)])) standBig++;
  }
  assert.equal(standCalm, 0, 'nobody stands at base excitement');
  assert.ok(standBig / N > 0.75 && standBig / N <= 1, `big play standing ${standBig / N}`);
  // quantised: two times inside the same 1/12 s step give the same frame
  const f = (t) => resolveFanFrame(1, 0.9, t, 0, 1, 0.2);
  assert.equal(f(5.001), f(5.08));
  // calm idle: a posture shift between the fan's two rest poses on a 6–16 s cycle (h = 0 → 6 s,
  // rest pair 0 = sit_idle_a / sit_lean)
  const idle = new Set();
  for (let t = 0; t < 6; t += 0.25) idle.add(FAN_FRAMES[resolveFanFrame(0, 0.05, t, 0, 1, 0)]);
  assert.deepEqual([...idle].sort(), ['sit_idle_a', 'sit_lean']);
  // no posture change inside 2.9 s for any fan (the shortest half cycle is 3 s)
  for (let i = 0; i < 200; i++) {
    const h = i / 200, f0 = resolveFanFrame(0, 0.05, 0.001, 0, 1, h);
    let changes = 0, last = f0;
    for (let t = 0.001; t < 2.9; t += 1 / 12) { const f = resolveFanFrame(0, 0.05, t, 0, 1, h); if (f !== last) { changes++; last = f; } }
    assert.ok(changes <= 1, `fan h=${h}: ${changes} posture changes in 2.9 s`);
  }
  assert.equal(CROWD_TUNING.fps, 12);
});

test('calm house: varied seated rest poses, no single pose dominates a quiet crowd', () => {
  const r = rng(11);
  const count = new Map();
  const N = 6000;
  for (let i = 0; i < N; i++) {
    const f = FAN_FRAMES[resolveFanFrame(0, 0.05, 37.3, r(), 0.9 + r() * 0.2, r())];
    assert.ok(!STANDING.has(f) && f !== 'rise', `calm fan in ${f}`);
    count.set(f, (count.get(f) || 0) + 1);
  }
  assert.ok(count.size >= 4, `rest poses in use: ${[...count.keys()]}`);
  for (const [f, n] of count) assert.ok(n / N < 0.45, `${f} holds ${(100 * n / N).toFixed(1)}% of the calm house`);
  // every rest pair is made of seated frames that exist in FAN_FRAMES
  for (const pair of REST_PAIRS) for (const k of pair) assert.ok(/^sit_/.test(FAN_FRAMES[k]), FAN_FRAMES[k]);
});

test('cell table: J manifest layout (16 fans × 3 views + 4 crew × 1 view), frame fallbacks', () => {
  const frames = ['sit_idle_a', 'sit_idle_b', 'sit_clap_open', 'sit_clap_shut', 'sit_lean', 'sit_slump', 'rise',
    'stand_idle', 'stand_clap_open', 'stand_clap_shut', 'stand_arms_up', 'stand_jump', 'stand_point', 'wave_a', 'wave_b'];
  const ids = [...Array(16)].map((_, i) => ({ key: `f${i}`, crew: null, views: 3 })).concat([...Array(4)].map((_, i) => ({ key: `c${i}`, crew: 'bench', views: 1 })));
  const n = 16 * 15 * 3 + 4 * 15;
  const cells = [...Array(n)].map((_, k) => [k % 42, Math.floor(k / 42)]);
  const t = buildCellTable({ cols: 42, cell: [96, 192], metres: [1, 2], pivot: [0.5, 0.06], views: [0, 35, 70], frames, ids, cells }, [4096, 4096]);
  assert.equal(t.cells, 780);
  assert.equal(t.fanIds.length, 16);
  assert.equal(t.crewIds.length, 4);
  assert.equal(t.idBase[1], 45);
  assert.equal(t.idBase[16], 720);
  assert.equal(t.idViews[16], 1);
  // every logical frame maps to the same-named manifest frame
  FAN_FRAMES.forEach((name, i) => assert.equal(frames[t.frameMap[i]], name));
  // (id 3, frame stand_jump, view 2) → its cell
  const k = t.idBase[3] + frames.indexOf('stand_jump') * 3 + 2;
  assert.deepEqual([t.cellXY[k * 2], t.cellXY[k * 2 + 1]], cells[k]);
  // every cell is inside the atlas
  for (let i = 0; i < t.cells; i++) assert.ok((t.cellXY[i * 2] + 1) * 96 <= 4096 && (t.cellXY[i * 2 + 1] + 1) * 192 <= 4096);
});

test('cell table: baked 5-frame atlas maps every logical frame through the fallbacks', () => {
  const frames = ['sit_idle_a', 'sit_idle_b', 'rise', 'stand_idle', 'stand_jump'];
  const t = buildCellTable({ cols: 15, cell: [96, 192], frames, ids: [0, 1, 2].map((i) => ({ key: `fan_${i}`, crew: null, views: 3 })) }, [1440, 576]);
  assert.equal(t.cells, 45);
  const want = { sit_idle_a: 'sit_idle_a', sit_idle_b: 'sit_idle_b', sit_clap_open: 'sit_idle_a', sit_clap_shut: 'sit_idle_b', rise: 'rise',
    stand_idle: 'stand_idle', stand_clap_open: 'stand_idle', stand_clap_shut: 'stand_jump', stand_arms_up: 'stand_idle', stand_jump: 'stand_jump',
    sit_lean: 'sit_idle_b', sit_slump: 'sit_idle_a' };
  FAN_FRAMES.forEach((name, i) => assert.equal(frames[t.frameMap[i]], want[name], name));
  // no cells array → row-major grid
  assert.deepEqual([t.cellXY[16 * 2], t.cellXY[16 * 2 + 1]], [1, 1]);
});

test("J's manifest: page cell size from the manifest size (no drift), near page resolves through the main ids", async () => {
  const fs = await import('node:fs');
  const url = new URL('../../../client/models/crowd_atlas.json', import.meta.url);
  if (!fs.existsSync(url)) return; // J's atlas not built: the runtime keeps the bake
  const man = JSON.parse(fs.readFileSync(url, 'utf8'));
  // hi page: 96 × 192 exactly; lo page: the manifest's own lo cell
  assert.deepEqual(atlasCell(man, 'hi', [4096, 4096]), [96, 192]);
  assert.deepEqual(atlasCell(man, 'lo', [2048, 2048]), man.lo && man.lo.cell ? man.lo.cell : [48, 96]);
  const t = buildCellTable({ ...man, cell: atlasCell(man, 'hi', man.size) }, man.size);
  for (let i = 0; i < t.cells; i++) assert.ok((t.cellXY[i * 2] + 1) * 96 <= man.size[0] && (t.cellXY[i * 2 + 1] + 1) * 192 <= man.size[1], `main cell ${i}`);
  // crew records carry their kind, ids their body scale
  assert.ok(t.crewIds.some((c) => t.idCrew[c] === 'bench'));
  assert.ok(t.idScale.some((v) => v < 0.8), 'child ids keep their smaller body scale');
  const nm = nearManifest(man);
  assert.ok(nm, 'near page present');
  const n = buildCellTable(nm, nm.size);
  assert.equal(n.cells, man.near.ids.length * man.near.frames.length * man.near.views.length);
  for (let i = 0; i < n.cells; i++) {
    assert.ok((n.cellXY[i * 2] + 1) * nm.cell[0] <= nm.size[0] && (n.cellXY[i * 2 + 1] + 1) * nm.cell[1] <= nm.size[1], `near cell ${i}`);
  }
  // the courtside rest poses and the cheer frames resolve to real near frames (not all to frame 0)
  const named = (k) => nm.frames[n.frameMap[FAN_FRAMES.indexOf(k)]];
  assert.equal(named('sit_idle_a'), 'sit_idle_a');
  assert.equal(named('sit_lean'), 'sit_lean');
  assert.equal(named('sit_slump'), 'sit_slump');
  assert.equal(named('sit_clap_open'), 'sit_clap_open');
  assert.equal(named('stand_idle'), 'stand_idle');
  assert.ok(n.fanIds.length >= 8, 'near fan ids');
  assert.ok(new Set(n.fanIds.map((i) => nm.ids[i].key)).size === n.fanIds.length);
  assert.equal(nearManifest({ frames: [], ids: [] }), null);
});
