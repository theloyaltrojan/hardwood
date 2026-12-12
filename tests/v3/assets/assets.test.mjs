// VIS N3: arena / crowd asset contract (package J). Reads the built files in client/models.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const M = path.join(ROOT, 'client', 'models');
const MB = 1e6;
const size = (f) => fs.statSync(path.join(M, f)).size;
const json = (f) => JSON.parse(fs.readFileSync(path.join(M, f), 'utf8'));

function glbJson(f) {
  const b = fs.readFileSync(path.join(M, f));
  assert.equal(b.readUInt32LE(0), 0x46546c67, `${f}: glTF magic`);
  const len = b.readUInt32LE(12);
  assert.equal(b.readUInt32LE(16), 0x4e4f534a, `${f}: first chunk is JSON`);
  return JSON.parse(b.subarray(20, 20 + len).toString('utf8'));
}

// WebP canvas size from the RIFF header (VP8X, VP8 or VP8L).
function webpSize(f) {
  const b = fs.readFileSync(path.join(M, f));
  assert.equal(b.toString('ascii', 0, 4), 'RIFF', `${f}: RIFF`);
  assert.equal(b.toString('ascii', 8, 12), 'WEBP', `${f}: WEBP`);
  const tag = b.toString('ascii', 12, 16);
  if (tag === 'VP8X') return { w: 1 + b.readUIntLE(24, 3), h: 1 + b.readUIntLE(27, 3), alpha: !!(b[20] & 0x10) };
  if (tag === 'VP8L') {
    const v = b.readUInt32LE(21);
    return { w: 1 + (v & 0x3fff), h: 1 + ((v >> 14) & 0x3fff), alpha: !!((v >> 28) & 1) };
  }
  if (tag === 'VP8 ') return { w: b.readUInt16LE(26) & 0x3fff, h: b.readUInt16LE(28) & 0x3fff, alpha: false };
  throw new Error(`${f}: unknown WebP chunk ${tag}`);
}

const FRAMES = ['sit_idle_a', 'sit_idle_b', 'sit_clap_open', 'sit_clap_shut', 'sit_lean', 'sit_slump', 'rise',
  'stand_idle', 'stand_clap_open', 'stand_clap_shut', 'stand_arms_up', 'stand_jump', 'stand_point', 'wave_a', 'wave_b',
  'sit_cross'];
const SEATED = new Set(FRAMES.filter((f) => f.startsWith('sit_')));

test('N3 crowd_atlas.json: 832 cells inside the atlas, anchors in 0..1, all frames, near page consistent', () => {
  const a = json('crowd_atlas.json');
  assert.equal(a.version, 3);
  assert.deepEqual(a.frames, FRAMES);
  const nf = a.frames.length;
  assert.equal(a.ids.length, 20);
  const fans = a.ids.filter((d) => !d.crew), crew = a.ids.filter((d) => d.crew);
  assert.equal(fans.length, 16);
  assert.equal(crew.length, 4);
  assert.ok(fans.every((d) => d.views === a.views.length) && crew.every((d) => d.views === 1));
  assert.equal(a.cells.length, (16 * 3 + 4) * nf);
  assert.equal(a.anchors.length, a.cells.length);
  // flattening: cell0 runs consecutively over ids
  let k = 0;
  for (const d of a.ids) { assert.equal(d.cell0, k, `${d.key} cell0`); k += nf * d.views; }
  const hi = webpSize('crowd_atlas_hi.webp');
  const [cw, ch] = a.cell;
  const seen = new Set();
  for (const [c, r] of a.cells) {
    assert.ok(Number.isInteger(c) && Number.isInteger(r) && c >= 0 && r >= 0 && c < a.cols);
    assert.ok((c + 1) * cw <= hi.w && (r + 1) * ch <= hi.h, `cell ${c},${r} inside ${hi.w}x${hi.h}`);
    const key = `${c},${r}`; assert.ok(!seen.has(key), `duplicate cell ${key}`); seen.add(key);
  }
  for (const an of a.anchors) {
    assert.equal(an.length, 6);
    for (const v of an) assert.ok(v >= 0 && v <= 1, `anchor ${v}`);
  }
  assert.ok(Array.isArray(a.metres) && a.metres.length === 2 && Array.isArray(a.pivot) && a.pivot.length === 2);
  assert.deepEqual(a.views, [0, 35, 70]);
  // near page
  const n = a.near;
  const near = webpSize('crowd_near.webp');
  assert.equal(n.cells.length, n.ids.length * n.frames.length * n.views.length);
  assert.equal(n.anchors.length, n.cells.length);
  assert.ok(n.ids.every((i) => i >= 0 && i < a.ids.length));
  assert.ok(n.frames.every((f) => f >= 0 && f < nf));
  assert.ok(n.views.every((v) => a.views.includes(v)));
  for (const [c, r] of n.cells) assert.ok(c < n.cols && (c + 1) * n.cell[0] <= near.w && (r + 1) * n.cell[1] <= near.h);
  for (const an of n.anchors) for (const v of an) assert.ok(v >= 0 && v <= 1);
  // wave 2: the courtside page carries every seated variant (incl. the crossed courtside sit)
  const nearSeated = n.frames.filter((f) => SEATED.has(a.frames[f]));
  assert.deepEqual(new Set(nearSeated.map((f) => a.frames[f])), SEATED, 'near page has all seated frames');
  assert.ok(nearSeated.length >= 7, `near seated frames ${nearSeated.length}`);
  // FAN_FRAMES names used by crowd.js resolve without fallback
  for (const f of ['sit_idle_a', 'sit_idle_b', 'sit_clap_open', 'sit_clap_shut', 'rise', 'stand_idle', 'stand_clap_open',
    'stand_clap_shut', 'stand_arms_up', 'stand_jump']) assert.ok(a.frames.includes(f), f);
});

test('N3 crowd WebP sizes within budget', () => {
  const budget = { 'crowd_atlas_hi.webp': 3.8, 'crowd_atlas_lo.webp': 1.1, 'crowd_atlasB_hi.webp': 0.7,
    'crowd_atlasB_lo.webp': 0.25, 'crowd_near.webp': 3.2 };
  const dims = { 'crowd_atlas_hi.webp': [4096, 4096], 'crowd_atlas_lo.webp': [2048, 2048], 'crowd_atlasB_hi.webp': [2048, 2048],
    'crowd_atlasB_lo.webp': [1024, 1024], 'crowd_near.webp': [4000, 3520] };
  for (const [f, mb] of Object.entries(budget)) {
    assert.ok(size(f) <= mb * MB, `${f} ${(size(f) / MB).toFixed(2)} MB > ${mb}`);
    const s = webpSize(f);
    assert.deepEqual([s.w, s.h], dims[f], `${f} dimensions`);
    assert.ok(s.alpha, `${f} has alpha`);
  }
});

test('N3 crowd_spots.json v3: count, tiers, priorities, floor crew', () => {
  const s = json('crowd_spots.json');
  assert.ok(s.length >= 8000 && s.length <= 10000, `count ${s.length}`);
  const cnt = {};
  for (const p of s) {
    cnt[p.sec] = (cnt[p.sec] || 0) + 1;
    assert.ok(p.tier === 'A' || p.tier === 'B');
    assert.ok(p.pri >= 0 && p.pri <= 1);
    assert.ok(Number.isInteger(p.sector) && p.sector >= 0 && p.sector < 16);
    for (const k of ['x', 'y', 'z', 'ry']) assert.ok(Number.isFinite(p[k]));
    if (p.sec === 'court' || (p.sec === 'lower' && p.row === 0)) assert.ok(p.pri >= 0.9, `${p.sec} row ${p.row} pri ${p.pri}`);
    if (['court', 'bench', 'photo', 'coach', 'table'].includes(p.sec)) assert.equal(p.tier, 'A');
  }
  assert.ok(cnt.bench >= 26, `bench ${cnt.bench}`);
  assert.ok(cnt.photo >= 12, `photo ${cnt.photo}`);
  assert.equal(cnt.coach, 2);
  assert.ok(cnt.table >= 6, `table ${cnt.table}`);
  assert.ok(s.filter((p) => p.sec === 'bench').every((p) => p.side === 0 || p.side === 1));
});

test('N3 arena.glb: >= 64 sector nodes and 4 Rig_* groups', () => {
  const j = glbJson('arena.glb');
  const names = j.nodes.map((n) => n.name || '');
  const sect = names.filter((n) => /^S\d{1,2}_/.test(n));
  assert.ok(sect.length >= 64, `S<k>_ nodes ${sect.length}`);
  const ks = new Set(sect.map((n) => +n.slice(1, n.indexOf('_'))));
  assert.ok([...ks].every((k) => k >= 0 && k < 16));
  const rigs = names.filter((n) => /^Rig_/.test(n));
  assert.equal(rigs.length, 4, rigs.join(','));
});

test('N3 court.glb Wood: lacquer ORM, roughness factor, clearcoat 1', () => {
  const j = glbJson('court.glb');
  const wood = j.materials.find((m) => m.name === 'Wood');
  assert.ok(wood, 'Wood material');
  const pbr = wood.pbrMetallicRoughness || {};
  assert.ok((pbr.roughnessFactor ?? 1) >= 0.95, `roughnessFactor ${pbr.roughnessFactor}`);
  assert.ok(pbr.metallicRoughnessTexture, 'metallicRoughness texture');
  const cc = wood.extensions && wood.extensions.KHR_materials_clearcoat;
  assert.ok(cc, 'KHR_materials_clearcoat');
  assert.equal(cc.clearcoatFactor, 1);
  assert.ok(j.extensionsUsed.includes('KHR_materials_clearcoat'));
});

test('N3 model budgets: total <= 24 MB, Lite set <= 14 MB', () => {
  const all = fs.readdirSync(M).filter((f) => fs.statSync(path.join(M, f)).isFile());
  const total = all.reduce((s, f) => s + size(f), 0);
  assert.ok(total <= 24 * MB, `total ${(total / MB).toFixed(2)} MB`);
  const lite = ['arena.glb', 'court.glb', 'hoop.glb', 'ball.glb', 'crowd_atlas_lo.webp', ...all.filter((f) => f.endsWith('.json'))];
  const lt = lite.reduce((s, f) => s + size(f), 0);
  assert.ok(lt <= 14 * MB, `lite ${(lt / MB).toFixed(2)} MB`);
});

// ---------------------------------------------------------------------------------------------
// Wave 2 (package J): courtside chairs, LED ribbon cabinet + UV contract, backboard frame, stanchion
// padding. Reads accessors from the GLB (positions may be KHR_mesh_quantization int16).

function glbFile(f) {
  const b = fs.readFileSync(path.join(M, f));
  const len = b.readUInt32LE(12);
  const j = JSON.parse(b.subarray(20, 20 + len).toString('utf8'));
  const bin = b.subarray(20 + len + 8);
  return { j, bin };
}

const COMP = { 5120: [Int8Array, 1, 127], 5121: [Uint8Array, 1, 255], 5122: [Int16Array, 2, 32767],
  5123: [Uint16Array, 2, 65535], 5125: [Uint32Array, 4, 0], 5126: [Float32Array, 4, 0] };
const NCOMP = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 };

function readAcc({ j, bin }, ai) {
  const a = j.accessors[ai], bv = j.bufferViews[a.bufferView];
  const [T, size, norm] = COMP[a.componentType];
  const n = NCOMP[a.type];
  const stride = bv.byteStride || size * n;
  const base = (bv.byteOffset || 0) + (a.byteOffset || 0);
  const out = new Float64Array(a.count * n);
  for (let i = 0; i < a.count; i++) {
    for (let c = 0; c < n; c++) {
      const off = bin.byteOffset + base + i * stride + c * size;
      let v = new T(bin.buffer.slice(off, off + size))[0];
      if (a.normalized && norm) v = Math.max(-1, v / norm);
      out[i * n + c] = v;
    }
  }
  return out;
}

// world-space positions of a node's primitive (translation + scale only, as exported here)
function primPositions(g, node, prim) {
  const p = readAcc(g, prim.attributes.POSITION);
  const t = node.translation || [0, 0, 0], s = node.scale || [1, 1, 1];
  for (let i = 0; i < p.length; i += 3) for (let c = 0; c < 3; c++) p[i + c] = p[i + c] * s[c] + t[c];
  return p;
}

const matIndex = (j, name) => j.materials.findIndex((m) => m.name === name);

test('J-W2 courtside chairs: palette leather + metal, open fronts, chair count and triangle budget', () => {
  const g = glbFile('arena.glb');
  const { j } = g;
  const leather = j.materials[matIndex(j, 'CourtChair')], frame = j.materials[matIndex(j, 'ChairFrame')];
  assert.ok(leather && leather.pbrMetallicRoughness.baseColorTexture, 'CourtChair palette texture');
  assert.ok(frame && frame.pbrMetallicRoughness.baseColorTexture, 'ChairFrame palette texture');
  const iL = matIndex(j, 'CourtChair');
  const us = new Set();
  let tris = 0, lowFront = 0, nFront = 0;
  for (const node of j.nodes) {
    if (!/^S\d+_CourtsideSeats$/.test(node.name || '') || node.mesh == null) continue;
    for (const prim of j.meshes[node.mesh].primitives) {
      tris += j.accessors[prim.indices].count / 3;
      if (prim.material !== iL) continue;
      const uv = readAcc(g, prim.attributes.TEXCOORD_0);
      for (let i = 0; i < uv.length; i += 2) us.add(Math.round(uv[i] * 64));
      const P = primPositions(g, node, prim);
      // floor-level chairs (row 0, benches, table) carry no leather below 0.33 m: the seat is a
      // cushion on open legs, not the v2 closed box that hid a seated impostor's legs
      for (let i = 1; i < P.length; i += 3) { nFront++; if (P[i] < 0.33) lowFront++; }
    }
  }
  assert.ok(us.size >= 5, `leather colour swatches used ${us.size}`);
  assert.equal(lowFront, 0, `leather vertices near the floor: ${lowFront} of ${nFront}`);
  assert.ok(tris <= 50000, `CourtsideSeats tris ${tris}`);
  const spots = json('crowd_spots.json').filter((p) => p.sec === 'court');
  assert.equal(spots.length, 244, `court spots ${spots.length}`);
});

test('J-W2 LED ribbon: tilted face, bezel, UV contract (9 canvas tiles over repeat 6, v 0..1)', () => {
  const g = glbFile('arena.glb');
  const { j } = g;
  const iR = matIndex(j, 'RibbonBoard');
  let umin = Infinity, umax = -Infinity, vmin = Infinity, vmax = -Infinity, ymin = Infinity, ymax = -Infinity, bezel = 0;
  for (const node of j.nodes) {
    if (!/^S\d+_RibbonBoard$/.test(node.name || '') || node.mesh == null) continue;
    for (const prim of j.meshes[node.mesh].primitives) {
      if (prim.material !== iR) { if (j.materials[prim.material].name === 'JumboFrame') bezel++; continue; }
      const uv = readAcc(g, prim.attributes.TEXCOORD_0);
      for (let i = 0; i < uv.length; i += 2) {
        umin = Math.min(umin, uv[i]); umax = Math.max(umax, uv[i]);
        vmin = Math.min(vmin, uv[i + 1]); vmax = Math.max(vmax, uv[i + 1]);
      }
      const P = primPositions(g, node, prim);
      for (let i = 1; i < P.length; i += 3) { ymin = Math.min(ymin, P[i]); ymax = Math.max(ymax, P[i]); }
    }
  }
  assert.ok(bezel >= 16, `bezel primitives ${bezel}`);
  assert.ok(Math.abs(umin) < 1e-3 && Math.abs(umax - 1.5) < 2e-3, `u range ${umin}..${umax}`);
  assert.ok(Math.abs(vmin) < 1e-3 && Math.abs(vmax - 1) < 1e-3, `v range ${vmin}..${vmax}`);
  // glTF v is flipped from Blender: the face spans 10.62..~11.67 m, outside the camera's forbidden band edges
  assert.ok(ymin > 10.2 && ymax < 12.2, `ribbon height ${ymin}..${ymax}`);
  // canvas aspect 2048:96 per tile -> height = tile / 21.33
  const h = ymax - ymin, tileLen = 201.78 / 9;
  assert.ok(Math.abs(h - tileLen * 96 / 2048) < 0.03, `face height ${h.toFixed(3)} vs ${(tileLen * 96 / 2048).toFixed(3)}`);
});

test('J-W2 hoop: framed backboard with edge light, padded stanchion detail', () => {
  const { j } = glbFile('hoop.glb');
  const names = j.materials.map((m) => m.name);
  for (const n of ['Glass', 'BoardFrame', 'Steel', 'Pad', 'BoardLight', 'Rim', 'Net', 'BaseLED', 'ShotClockFace'])
    assert.ok(names.includes(n), `hoop material ${n}`);
  const meshTris = (name) => {
    const m = j.meshes.find((x) => x.name === name);
    assert.ok(m, `mesh ${name}`);
    return m.primitives.reduce((s, p) => s + j.accessors[p.indices].count / 3, 0);
  };
  assert.ok(meshTris('BoardFrame') >= 700, 'board frame detail');
  assert.ok(meshTris('Stanchion') >= 900, 'stanchion padding detail');
  const sn = j.meshes.find((x) => x.name === 'Stanchion');
  const used = new Set(sn.primitives.map((p) => j.materials[p.material].name));
  assert.ok(used.has('Pad') && used.has('ShotClockHousing'), `stanchion materials ${[...used]}`);
  const bl = j.materials.find((m) => m.name === 'BoardLight');
  assert.ok(!bl.emissiveFactor || bl.emissiveFactor.every((v) => v === 0) || (bl.extensions || {}).KHR_materials_emissive_strength?.emissiveStrength === 0,
    'BoardLight is dark until the runtime lights it');
  for (const n of ['Backboard', 'Rim', 'Net', 'ShotClockFace', 'BaseLED']) assert.ok(j.nodes.some((x) => x.name === n), `node ${n}`);
});

test('J-W2 no green/mint colours in J materials (CA-8)', () => {
  for (const f of ['arena.glb', 'hoop.glb', 'court.glb']) {
    const { j } = glbFile(f);
    for (const m of j.materials) {
      const c = (m.pbrMetallicRoughness && m.pbrMetallicRoughness.baseColorFactor) || [1, 1, 1];
      const e = m.emissiveFactor || [0, 0, 0];
      for (const [r, g_, b] of [c, e]) {
        const greenish = g_ > 0.25 && g_ > r * 1.4 && g_ > b * 1.15;
        assert.ok(!greenish, `${f} ${m.name} colour reads green/mint`);
      }
    }
  }
});
