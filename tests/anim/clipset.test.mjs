// ANIM T1 — clip set (node --test tests/anim/clipset.test.mjs)
// Checks the baked v3 packs (anims_core.glb / anims_ext.glb), anims.json and the legacy player.glb
// against docs/v3/animation.md §4: required Wave-1 clips, lengths (±0.01 s), loop flags, packs,
// mirror pairs, masks, budgets, rig parity with player.glb, int16 rotations, R19 speeds and the
// feel-parity timings shared with shared/constants.js. Clips of later waves are listed as pending
// (todo), not failed. HH_ANIM_DIR=<dir> points the test at another output folder.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as C from '../../shared/constants.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const DIR = process.env.HH_ANIM_DIR ? path.resolve(process.env.HH_ANIM_DIR) : path.join(ROOT, 'client/models');
const PLAYER = process.env.HH_ANIM_PLAYER ? path.resolve(process.env.HH_ANIM_PLAYER) : path.join(ROOT, 'client/models/player.glb');
const DOC = path.join(ROOT, 'docs/v3/animation.md');
const TOL = 0.01;

const MB = 1024 * 1024;
const BUDGET = { core: 1.3 * MB, ext: 0.9 * MB, json: 250 * 1024, player: 3 * MB };

// v2 clips the old client plays from player.glb (CONTRACT §2)
const LEGACY = ['idle', 'idle_ball', 'run', 'sprint', 'run_ball', 'sprint_ball', 'defense', 'defense_move', 'jumpshot',
  'layup', 'dunk', 'alleyoop', 'eurostep', 'crossover', 'spin', 'stepback', 'pass', 'steal', 'block', 'rebound',
  'freethrow', 'stumble', 'celebrate'];

// Wave 1 (ANIM step 3): locomotion + transitions (§4.2) and Lockstance locomotion (§4.7).
// [name, len, loop, pack, mirrored (_r authored, _l generated)]
const WAVE1 = [
  ['idle', 2.00, true, 'core'], ['idle_b', 3.00, true, 'core'], ['idle_tired', 2.40, true, 'ext'],
  ['walk_f', 1.10, true, 'core'], ['walk_r', 1.10, true, 'core', true], ['walk_b', 1.20, true, 'core'],
  ['jog_f', 0.84, true, 'core'], ['jog_fr', 0.84, true, 'core', true], ['jog_r', 0.80, true, 'core', true],
  ['jog_br', 0.80, true, 'core', true], ['jog_b', 0.80, true, 'core'],
  ['run_f', 0.72, true, 'core'], ['sprint_f', 0.60, true, 'core'],
  ['start_f', 0.40, false, 'core'], ['start_r90', 0.45, false, 'core', true], ['start_r180', 0.55, false, 'core', true],
  ['stop_jog_rf', 0.45, false, 'core', true], ['stop_sprint_rf', 0.60, false, 'core', true],
  ['plant_45_r', 0.22, false, 'core', true], ['plant_90_r', 0.26, false, 'core', true],
  ['plant_135_r', 0.30, false, 'core', true], ['plant_180_r', 0.34, false, 'core', true],
  ['turn_90_r', 0.45, false, 'core', true], ['turn_180_r', 0.60, false, 'core', true],
  ['air', 0.60, false, 'core'], ['land_soft', 0.30, false, 'core'], ['land_hard', 0.40, false, 'core'],
  ['land_1f_r', 0.30, false, 'core', true],
  ['df_stance', 1.20, true, 'core'], ['df_press', 1.00, true, 'core'], ['df_slide_r', 0.50, true, 'core', true],
  ['df_drop_r', 0.55, true, 'core', true], ['df_back', 0.60, true, 'core'], ['df_hipturn_r', 0.25, false, 'core', true],
];
// Wave 2 (ANIM step 4): Handle Stream (§4.3), Probes / Breakaways / Feel-Outs (§4.4), jumpers and
// free throws (§4.5). Lengths follow shared/constants.js where the doc table differs (R7: MOVES.tuck
// 0.25, snatch 0.45, *_esc = dur × 0.9).
const WAVE2 = [
  ['hs_stand_r', 0.96, true, 'core', true, 'upper'], ['hs_live_r', 0.56, true, 'core', true, 'upper'],
  ['hs_walk_r', 0.84, true, 'core', true, 'upper'], ['hs_jog_r', 0.72, true, 'core', true, 'upper'],
  ['hs_run_r', 0.72, true, 'core', true, 'upper'], ['hs_sprint_r', 0.60, true, 'core', true, 'upper'],
  ['hs_armbar_r', 1.00, true, 'core', true, 'upper'], ['hs_pickup_r', 0.30, false, 'core', true, 'upper'],
  ['hs_switch_r', 0.28, false, 'core', true, 'upper'], ['hs_protect_r', 0.25, false, 'core', true, 'full'],
  ['hs_triple', 1.20, true, 'core', false, 'full'],
  ['mv_hesi_r', 0.40, false, 'core', true, 'full'], ['mv_inout_r', 0.40, false, 'core', true, 'full'],
  ['mv_cross_r', 0.45, false, 'core', true, 'full'], ['mv_btl_r', 0.50, false, 'core', true, 'full'],
  ['mv_btb_r', 0.55, false, 'core', true, 'full'], ['mv_spin_r', 0.75, false, 'core', true, 'full'],
  ['mv_halfspin_r', 0.50, false, 'ext', true, 'full'], ['mv_stepback_r', 0.60, false, 'core', true, 'full'],
  ['mv_snatchback_r', 0.45, false, 'ext', true, 'full'], ['mv_rock_r', 0.35, false, 'core', true, 'full'],
  ['mv_rock_x_r', 0.35, false, 'core', true, 'full'], ['mv_jab_r', 0.40, false, 'ext', true, 'full'],
  ['mv_rip_r', 0.45, false, 'ext', true, 'full'],
  ['bk_cross_r', 0.41, false, 'ext', true, 'full'], ['bk_btl_r', 0.45, false, 'ext', true, 'full'],
  ['bk_btb_r', 0.50, false, 'ext', true, 'full'], ['bk_hesi_r', 0.36, false, 'ext', true, 'full'],
  ['bk_spin_r', 0.68, false, 'ext', true, 'full'],
  ['sh_set_a', 1.10, false, 'core', false, 'full'], ['sh_set_b', 1.10, false, 'ext', false, 'full'],
  ['sh_set_c', 1.10, false, 'ext', false, 'full'], ['sh_quick', 0.90, false, 'core', false, 'full'],
  ['sh_pullup_fr', 1.05, false, 'core', false, 'full'], ['sh_pullup_fl', 1.05, false, 'core', false, 'full'],
  ['sh_fade', 1.15, false, 'core', false, 'full'], ['sh_hop', 0.45, false, 'core', false, 'full'],
  ['sh_pump', 0.45, false, 'core', false, 'full'], ['sh_hook_r', 1.00, false, 'ext', true, 'full'],
  ['sh_postfade', 1.15, false, 'ext', false, 'full'], ['sh_ft', 1.60, false, 'core', false, 'full'],
  ['ft_routine', 1.40, false, 'ext', false, 'full'],
];
const TOK = { r: 'l', l: 'r', r90: 'l90', r180: 'l180', rf: 'lf', fr: 'fl', br: 'bl' };
const mirrorName = (n) => n.split('_').map((p, i) => (i > 0 && TOK[p]) || p).join('_');

function readGlb(file) {
  const buf = fs.readFileSync(file);
  assert.equal(buf.readUInt32LE(0), 0x46546c67, `${file}: not a GLB`);
  let off = 12, json = null, bin = null;
  while (off < buf.length) {
    const len = buf.readUInt32LE(off), type = buf.readUInt32LE(off + 4);
    const chunk = buf.subarray(off + 8, off + 8 + len);
    if (type === 0x4e4f534a) json = JSON.parse(chunk.toString('utf8'));
    else if (type === 0x004e4942) bin = chunk;
    off += 8 + len;
  }
  return { json, bin, size: buf.length };
}
const accMax = (g, i) => { const a = g.json.accessors[i]; return a.max ? a.max[0] : NaN; };
function clipsOf(g) {
  const out = new Map();
  for (const a of g.json.animations || []) {
    let dur = 0;
    for (const s of a.samplers) dur = Math.max(dur, accMax(g, s.input));
    const ch = a.channels.map((c) => ({ node: g.json.nodes[c.target.node].name, path: c.target.path, sampler: a.samplers[c.sampler] }));
    out.set(a.name, { dur, ch });
  }
  return out;
}

// Clip names of §4.2–§4.7 (for the pending list of later waves)
function docClipNames() {
  const txt = fs.readFileSync(DOC, 'utf8');
  const a = txt.indexOf('### 4.2'), b = txt.indexOf('### 4.8');
  const sect = txt.slice(a, b);
  const names = new Set();
  const PFX = /^(idle|walk|jog|run|sprint|start|stop|plant|turn|air|land|hs|mv|sh|fn|dk|ps|ib|ct|df|rb|po|sc|ob|cx|gf)(_|$)/;
  for (const line of sect.split('\n')) {
    if (!line.startsWith('|')) continue;
    let prev = null;
    for (const m of line.matchAll(/`([a-z][a-z0-9_/]*)\*?`/g)) {
      let n = m[1];
      if (n.startsWith('_') && prev) n = prev.replace(/_[a-z0-9]+$/, '') + n;    // `stop_jog_lf` / `_rf`
      if (!PFX.test(n) || n.includes('/') || n.endsWith('_') || LEGACY.includes(n)) continue;   // prose fragments / v2 names
      names.add(n);
      prev = n;
    }
  }
  return names;
}

const files = {
  json: path.join(DIR, 'anims.json'), core: path.join(DIR, 'anims_core.glb'), ext: path.join(DIR, 'anims_ext.glb'),
};
const J = JSON.parse(fs.readFileSync(files.json, 'utf8'));
const G = { core: readGlb(files.core), ext: readGlb(files.ext) };
const P = readGlb(PLAYER);
const PACK = { core: clipsOf(G.core), ext: clipsOf(G.ext) };

describe('ANIM T1 — Wave 1 clip set', () => {
  test('anims.json header (version, fps, packs, bones, formats)', () => {
    assert.equal(J.version, 3);
    assert.equal(J.fps, 100);
    assert.deepEqual(J.packs, { core: 'anims_core.glb', ext: 'anims_ext.glb' });
    assert.ok(Array.isArray(J.bones) && J.bones.length >= 20);
    for (const k of ['rmFormat', 'contactsFormat', 'syncFormat']) assert.equal(typeof J[k], 'string', k);
  });

  for (const [name, len, loop, pack, mir] of WAVE1) {
    const names = mir ? [name, mirrorName(name)] : [name];
    for (const n of names) {
      test(`${n}: ${len.toFixed(2)} s ${loop ? 'loop' : 'one-shot'} in ${pack}`, () => {
        const e = J.clips[n];
        assert.ok(e, `${n} missing from anims.json`);
        assert.equal(e.pack, pack, 'pack');
        assert.equal(e.loop, loop, 'loop flag');
        assert.ok(Math.abs(e.len - len) <= TOL, `len ${e.len} vs ${len}`);
        const g = PACK[pack].get(n);
        assert.ok(g, `${n} missing from anims_${pack}.glb`);
        assert.ok(Math.abs(g.dur - len) <= TOL, `glb duration ${g.dur} vs ${len}`);
        // every length is a whole number of 1/100 s frames (loop seams and events land on samples)
        assert.ok(Math.abs(e.len * 100 - Math.round(e.len * 100)) < 1e-6);
        if (n !== name) assert.equal(e.mirrorOf, name, 'mirrorOf');
      });
    }
  }

  test('mirror pairs share length, loop, pack and mask; rm is reflected', () => {
    for (const [n, e] of Object.entries(J.clips)) {
      if (!e.mirrorOf) continue;
      const b = J.clips[e.mirrorOf];
      assert.ok(b, `${n}: base ${e.mirrorOf} missing`);
      assert.equal(mirrorName(e.mirrorOf), n);
      for (const k of ['len', 'loop', 'pack', 'mask']) assert.equal(e[k], b[k], `${n}.${k}`);
      if (b.rm) {
        assert.equal(e.rm.length, b.rm.length);
        e.rm.forEach((r, i) => {
          assert.ok(Math.abs(r[1] + b.rm[i][1]) < 2e-4 && Math.abs(r[2] - b.rm[i][2]) < 2e-4 && Math.abs(r[3] + b.rm[i][3]) < 2e-4,
            `${n} rm row ${i} is not the mirror of ${e.mirrorOf}`);
        });
      }
    }
  });

  test('every clip in anims.json is in its pack and nowhere else', () => {
    for (const [n, e] of Object.entries(J.clips)) {
      assert.ok(PACK[e.pack].has(n), `${n} not in ${e.pack}`);
      for (const p of Object.keys(PACK)) if (p !== e.pack) assert.ok(!PACK[p].has(n), `${n} duplicated in ${p}`);
    }
    for (const p of Object.keys(PACK)) for (const n of PACK[p].keys()) assert.ok(J.clips[n], `${p}: ${n} has no anims.json entry`);
  });

  test('upper-mask clips carry no lower-body channels', () => {
    const upper = new Set(Object.keys(J.upper));
    let n = 0;
    for (const [name, e] of Object.entries(J.clips)) {
      if (e.mask !== 'upper') continue;
      n++;
      for (const c of PACK[e.pack].get(name).ch) assert.ok(upper.has(c.node), `${name}: lower channel ${c.node}.${c.path}`);
    }
    for (const [name, e] of Object.entries(J.clips)) {
      if (e.mask === 'full') assert.ok(PACK[e.pack].get(name).ch.some((c) => c.node.startsWith('thigh')), `${name}: full clip without legs`);
    }
    assert.ok(n >= 0);
  });

  test('byte budgets (core ≤ 1.3 MB, ext ≤ 0.9 MB, anims.json ≤ 250 KB, player.glb ≤ 3 MB)', () => {
    assert.ok(G.core.size <= BUDGET.core, `core ${G.core.size}`);
    assert.ok(G.ext.size <= BUDGET.ext, `ext ${G.ext.size}`);
    assert.ok(fs.statSync(files.json).size <= BUDGET.json, 'anims.json');
    assert.ok(P.size <= BUDGET.player, `player.glb ${P.size}`);
  });

  test('player.glb still carries the 23 v2 clips (legacy client)', () => {
    const have = clipsOf(P);
    for (const n of LEGACY) assert.ok(have.has(n), `player.glb: ${n} missing`);
    assert.ok(P.json.meshes && P.json.meshes.length > 0 && P.json.skins && P.json.skins.length > 0);
    assert.deepEqual(J.legacy.clips, LEGACY);
  });

  test('packs are animation-only and share player.glb bone nodes and rest TRS', () => {
    const pn = new Map(P.json.nodes.map((n) => [n.name, n]));
    for (const [p, g] of Object.entries(G)) {
      assert.ok(!g.json.meshes && !g.json.skins && !g.json.materials && !g.json.images, `${p}: mesh data left in pack`);
      for (const n of g.json.nodes) {
        const r = pn.get(n.name);
        assert.ok(r, `${p}: node ${n.name} not in player.glb`);
        for (const k of ['translation', 'rotation', 'scale']) {
          const a = n[k], b = r[k];
          if (!a && !b) continue;
          const def = k === 'scale' ? [1, 1, 1] : k === 'rotation' ? [0, 0, 0, 1] : [0, 0, 0];
          (a || def).forEach((v, i) => assert.ok(Math.abs(v - (b || def)[i]) < 1e-5, `${p}: ${n.name}.${k}`));
        }
      }
      for (const b of J.bones) assert.ok(g.json.nodes.some((n) => n.name === b), `${p}: bone ${b} missing`);
    }
  });

  test('rotation channels are int16 normalised (KHR_mesh_quantization style)', () => {
    for (const [p, g] of Object.entries(G)) {
      for (const a of g.json.animations) {
        for (const c of a.channels) {
          if (c.target.path !== 'rotation') continue;
          const acc = g.json.accessors[a.samplers[c.sampler].output];
          assert.equal(acc.componentType, 5122, `${p}/${a.name}: rotation not int16`);
          assert.equal(acc.normalized, true, `${p}/${a.name}: rotation not normalised`);
        }
      }
    }
  });

  test('R19 speeds: run_f 4.4 m/s, sprint_f 5.6 m/s (rm agrees)', () => {
    for (const [n, v] of [['run_f', 4.4], ['sprint_f', 5.6], ['jog_f', 3.0], ['walk_f', 1.5]]) {
      const e = J.clips[n];
      assert.ok(Math.abs(e.speed - v) < 1e-6, `${n} speed ${e.speed}`);
      const last = e.rm[e.rm.length - 1];
      assert.ok(Math.abs(last[2] - v * e.len) < 0.005, `${n} rm dz ${last[2]} vs ${v * e.len}`);
      assert.ok(Math.abs(last[1]) < 1e-3 && Math.abs(last[3]) < 1e-3, `${n} rm drifts sideways / turns`);
    }
    // directional gaits travel along their direction
    for (const [n, deg] of [['jog_fr', -45], ['jog_r', -90], ['jog_br', -135], ['jog_b', 180], ['walk_r', -90], ['walk_b', 180]]) {
      const e = J.clips[n], last = e.rm[e.rm.length - 1];
      const a = Math.atan2(last[1], last[2]) * 180 / Math.PI;
      assert.ok(Math.abs(((a - deg + 540) % 360) - 180) < 0.5, `${n} travels at ${a.toFixed(1)}°`);
      assert.ok(Math.abs(Math.hypot(last[1], last[2]) - e.speed * e.len) < 0.005, `${n} rm length`);
    }
  });

  test('feel parity with shared/constants.js (plants, hip turn)', () => {
    const L = C.GP.LOCO, S = C.GP.STANCE;
    for (const d of [45, 90, 135, 180]) {
      const e = J.clips[`plant_${d}_r`];
      assert.ok(e.len >= L.PLANT_T - TOL && e.len <= L.PLANT_T + 0.12 + TOL, `plant_${d} len ${e.len}`);
    }
    for (const d of [135, 180]) assert.equal(J.clips[`plant_${d}_r`].rmSrc.scenario, `plant_${d}_r`);
    const h = J.clips.df_hipturn_r;
    assert.ok(h.len >= S.HIPTURN_T, 'hip turn shorter than the server window');
    assert.ok(Math.abs(h.len - 0.25) <= TOL);
    // stops: the plant comes in the doc window (stop_jog 0.10 s, stop_sprint 0.12 s)
    for (const [n, tp] of [['stop_jog_rf', 0.10], ['stop_sprint_rf', 0.12]]) {
      const e = J.clips[n];
      const c = [...e.contacts.l, ...e.contacts.r].map((x) => x[0]).filter((t) => t > 0.02);
      assert.ok(c.some((t) => Math.abs(t - tp) <= 0.04), `${n}: no foot plant near ${tp}s (${c})`);
    }
  });

});

describe('ANIM T1 — Wave 2 clip set (Handle Stream, moves, shots)', () => {
  for (const [name, len, loop, pack, mir, mask] of WAVE2) {
    for (const n of mir ? [name, mirrorName(name)] : [name]) {
      test(`${n}: ${len.toFixed(2)} s ${loop ? 'loop' : 'one-shot'} ${mask} in ${pack}`, () => {
        const e = J.clips[n];
        assert.ok(e, `${n} missing from anims.json`);
        assert.equal(e.pack, pack, 'pack');
        assert.equal(e.loop, loop, 'loop flag');
        assert.equal(e.mask, mask, 'mask');
        assert.ok(Math.abs(e.len - len) <= TOL, `len ${e.len} vs ${len}`);
        const g = PACK[pack].get(n);
        assert.ok(g, `${n} missing from anims_${pack}.glb`);
        assert.ok(Math.abs(g.dur - len) <= TOL, `glb duration ${g.dur} vs ${len}`);
        assert.ok(Math.abs(e.len * 100 - Math.round(e.len * 100)) < 1e-6);
        if (n !== name) assert.equal(e.mirrorOf, name, 'mirrorOf');
        assert.ok(e.ball, `${n}: no ball events`);
      });
    }
  }

  test('Handle Stream loops: upper body only, ball in hand at t = 0, bounce period = len / 2, no rm', () => {
    for (const [n, e] of Object.entries(J.clips)) {
      if (!/^hs_/.test(n) || !e.loop || n === 'hs_triple') continue;
      assert.equal(e.mask, 'upper', `${n} mask`);
      assert.ok(!e.rm, `${n}: upper clip carries rm`);
      assert.deepEqual(e.ball.top.map((t) => +t.toFixed(2)), [0, +(e.len / 2).toFixed(2)], `${n} tops`);
      assert.ok(Math.abs(e.ball.period - e.len / 2) < 0.011, `${n} period ${e.ball.period}`);
      assert.equal(e.ball.hand.start, n.endsWith('_l') ? 'l' : 'r', `${n} hand`);
    }
  });

  test('move clips: length, branch / shot windows, end hand and root motion follow MOVES (R7)', () => {
    let k = 0;
    for (const [n, e] of Object.entries(J.clips)) {
      if (!e.move) continue;
      k++;
      const d = C.MOVES[e.move];
      assert.ok(d, `${n}: unknown move ${e.move}`);
      assert.ok(Math.abs(e.len - d.dur) <= TOL, `${n}: len ${e.len} vs MOVES.${e.move}.dur ${d.dur}`);
      assert.ok(Math.abs(e.win.branchOpen - d.branchOpen * e.len) <= TOL, `${n}: branchOpen ${e.win.branchOpen}`);
      assert.ok(Math.abs(e.win.shotOpen - d.shotOpen * e.len) <= TOL, `${n}: shotOpen ${e.win.shotOpen}`);
      assert.ok(e.win.branchClose > e.win.branchOpen && e.win.branchClose <= e.len + 1e-9, `${n}: branchClose`);
      const side = n.endsWith('_l') ? 'l' : 'r', other = side === 'r' ? 'l' : 'r';
      const swap = e.move === 'sizeup' ? /_rock_x_/.test(n) : d.handAfter === 'swap';
      assert.equal(e.ball.hand.start, side, `${n}: starts in the ${side} hand`);
      assert.equal(e.ball.hand.end, swap ? other : side, `${n}: handAfter ${d.handAfter}`);
      assert.ok(e.rm && e.rmSrc && J.rmScenarios[e.rmSrc.scenario].move === e.move, `${n}: rm not from the ${e.move} profile`);
      if (d.freezeCheck && e.move !== 'sizeup') assert.ok(Math.abs(e.ankleT - 0.4 * e.len) <= TOL, `${n}: ankleT`);
      if (/^bk_/.test(n)) assert.ok(d.esc, `${n}: breakaway clip on a non-escape move`);
      // lateral moves travel toward the off hand (+x = body left for a right-hand move)
      if (d.latDisp > 0 && !d.latReturn) {
        const last = e.rm[e.rm.length - 1];
        assert.ok(Math.sign(last[1]) === (side === 'r' ? 1 : -1), `${n}: rm dx ${last[1]} not toward the off hand`);
      }
    }
    assert.ok(k >= 30, `only ${k} move clips`);
  });

  test('shot clips: ev.set from SHOTS.ideal − SET_BEFORE, ev.rel − ev.set = FLIGHT_LAG (R8)', () => {
    const G = C.GP.SHOT, lag = G.FLIGHT_LAG / 1000;
    const want = {
      sh_set_a: C.SHOTS.set.ideal, sh_quick: C.SHOTS.quick.ideal, sh_pullup_fr: C.SHOTS.pullup.ideal,
      sh_pullup_fl: C.SHOTS.pullup.ideal, sh_fade: C.SHOTS.fade.ideal, sh_hook_r: C.SHOTS.hook.ideal,
      sh_hook_l: C.SHOTS.hook.ideal, sh_ft: C.GP.FT.IDEAL,
    };
    for (const [n, ideal] of Object.entries(want)) {
      const ev = J.clips[n].ev;
      assert.ok(Math.abs(ev.set - (ideal - G.SET_BEFORE) / 1000) <= TOL, `${n}: set ${ev.set} vs ${(ideal - G.SET_BEFORE) / 1000}`);
      assert.ok(Math.abs(ev.rel - ev.set - lag) <= TOL, `${n}: rel − set ${(ev.rel - ev.set).toFixed(3)}`);
      assert.ok(ev.rel < J.clips[n].len, `${n}: release after the clip end`);
    }
    // style variants (ANIM §4.5): b = high set 0.46, c = low flick 0.52; same flight lag
    for (const [n, st] of [['sh_set_b', 0.46], ['sh_set_c', 0.52], ['sh_postfade', 0.54]]) {
      const ev = J.clips[n].ev;
      assert.ok(Math.abs(ev.set - st) <= TOL && Math.abs(ev.rel - ev.set - lag) <= TOL, `${n}: set ${ev.set} rel ${ev.rel}`);
    }
    for (const n of ['sh_set_a', 'sh_set_b', 'sh_set_c', 'sh_pullup_fr', 'sh_pullup_fl', 'sh_ft']) {
      const ev = J.clips[n].ev;
      assert.ok(ev.dipEnd > 0 && ev.dipEnd < ev.set, `${n}: dipEnd ${ev.dipEnd}`);
    }
    // the ball leaves both hands at the release marker
    for (const n of Object.keys(want)) {
      const b = J.clips[n].ball;
      assert.ok(b.out && b.out.some((t) => Math.abs(t - J.clips[n].ev.rel) <= 0.011), `${n}: ball out ${b.out} vs rel ${J.clips[n].ev.rel}`);
    }
    assert.ok(Math.abs(J.clips.sh_hop.ev.land - 0.30) <= TOL, 'sh_hop lands at 0.30');
    assert.ok(Math.abs(J.clips.sh_pump.ev.top - 0.22) <= TOL, 'sh_pump top at 0.22');
    assert.deepEqual(J.clips.ft_routine.ev.bounces, [0.35, 0.8]);
    assert.deepEqual(J.clips.ft_routine.ball.floor, [0.35, 0.8]);
    assert.equal(J.clips.sh_pullup_fr.gather.hand, 'r');
    assert.equal(J.clips.sh_pullup_fl.gather.hand, 'l');
  });

  test('every foot-planted Wave 2 clip exports foot contacts (foot-down markers)', () => {
    for (const [name, , , , mir, mask] of WAVE2) {
      if (mask !== 'full') continue;
      for (const n of mir ? [name, mirrorName(name)] : [name]) {
        const c = J.clips[n].contacts;
        assert.ok(c && (c.l.length || c.r.length), `${n}: no contacts`);
      }
    }
  });
});

describe('ANIM T1 — later waves (pending)', () => {
  const doc = docClipNames();
  const have = new Set(Object.keys(J.clips));
  const pend = [...doc].filter((n) => !have.has(n) && !have.has(mirrorName(n)));
  test(`doc clip names found (${doc.size})`, () => assert.ok(doc.size > 60));
  test(`${pend.length} clips of §4.3–§4.7 pending for later waves`, { todo: pend.length > 0 ? pend.join(' ') : false }, () => {});
});
