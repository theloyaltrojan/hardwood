// ANIM T3 — Motion Deck logic (node --test tests/anim/deck.test.mjs)
// Synthetic kinematic streams at 60 Hz plus 20 Hz "snapshot" variants (sample + lerp, as main.js does).
// Runs against the v2 clip catalog (aliases) and, when present, client/models/anims.json.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as C from '../../shared/constants.js';
import { MotionDeck, ClipBank, GAIT, KEY_TABLE } from '../../client/world/players.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const ANIMS_JSON = path.join(ROOT, 'client/models/anims.json');
const BALL_R = C.BALL_R;
const FL = C.FLAG;
const D2R = Math.PI / 180;
const FWD = new Set(['walk_f', 'jog_f', 'run_f', 'sprint_f', 'df_press']);
const wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a));
const frac = (x) => x - Math.floor(x);

const CATALOGS = [['v2 aliases', () => new ClipBank(null)]];
if (fs.existsSync(ANIMS_JSON)) CATALOGS.push(['anims.json', () => new ClipBank(JSON.parse(fs.readFileSync(ANIMS_JSON, 'utf8')))]);

// deterministic RNG (mulberry32)
function rng(seed) {
  let a = seed >>> 0;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

// Kinematic stream: velocity(t) → {vx, vz} (+ extra fields), integrated at 1 kHz into positions.
function stream(T, fn) {
  const H = 1000, n = Math.ceil(T * H) + 2;
  const X = new Float64Array(n), Z = new Float64Array(n);
  for (let i = 1; i < n; i++) { const v = fn((i - 0.5) / H); X[i] = X[i - 1] + v.vx / H; Z[i] = Z[i - 1] + v.vz / H; }
  return (t) => {
    const u = Math.min(n - 1.000001, Math.max(0, t * H)), i = Math.floor(u), f = u - i;
    const v = fn(t);
    return { ...v, x: X[i] + (X[i + 1] - X[i]) * f, z: Z[i] + (Z[i + 1] - Z[i]) * f, speed: Math.hypot(v.vx, v.vz) };
  };
}
// 20 Hz snapshot variant: sample the stream at ticks, lerp continuous fields, hold discrete ones
function snap20(src) {
  const DT = 0.05;
  return (t) => {
    const k = Math.floor(t / DT + 1e-9), a = src(k * DT), b = src((k + 1) * DT), f = t / DT - k;
    const o = { ...a };
    for (const key of ['x', 'z', 'speed', 'y', 'animU', 'shotMs']) if (typeof a[key] === 'number' && typeof b[key] === 'number') o[key] = a[key] + (b[key] - a[key]) * f;
    if (typeof a.facing === 'number') o.facing = a.facing + wrap(b.facing - a.facing) * f;
    return o;
  };
}
// drive a deck through a stream; returns per-frame records
function run(deck, inp, T, hz = 60, onFrame) {
  const out = [];
  const N = Math.round(T * hz);
  for (let i = 0; i <= N; i++) {
    const t = i / hz;
    const I = inp(t);
    if (onFrame) onFrame(deck, t, i, I);
    const plan = deck.step(i === 0 ? 0 : 1 / hz, { facing: 0, flags: 0, ...I, vx: undefined, vz: undefined });
    out.push({ t, st: deck.state, ev: { ...plan.ev, footfall: [...plan.ev.footfall] }, switches: plan.switches.map((s) => ({ ...s })), ball: plan.ball ? { ...plan.ball } : null, in: I });
  }
  return out;
}
const dominant = (st, kind = 'move') => {
  let best = null;
  for (const e of st.loco) if (e.kind === kind && (!best || e.w > best.w)) best = e;
  return best;
};

for (const [catName, mkBank] of CATALOGS) {
  describe(`ANIM T3 — Motion Deck (${catName})`, () => {
    // ------------------------------------------------------------------ 1. Start
    for (const variant of ['60Hz', '20Hz snapshots']) {
      test(`T3-1 start: start_f, then jog_f → run_f with continuous stride phase (${variant})`, () => {
        MotionDeck.resetServerCaps();
        const base = stream(2.5, (t) => ({ vx: 0, vz: t < 0.5 ? 0 : Math.min(4.6, 12 * (t - 0.5)), facing: 0 }));
        const inp = variant === '60Hz' ? base : snap20(base);
        const deck = new MotionDeck(mkBank(), { id: 3 });
        const rec = run(deck, inp, 2.5);
        const i0 = rec.findIndex((r) => r.st.sp > 0.6);
        assert.ok(i0 > 0, 'speed never crossed 0.6');
        assert.equal(rec[i0].st.trans && rec[i0].st.trans.want, 'start_f', `frame ${i0} (t=${rec[i0].t.toFixed(3)}): ${JSON.stringify(rec[i0].st.trans)}`);
        const doms = [];
        for (const r of rec.slice(i0)) { const d = dominant(r.st); if (d && doms[doms.length - 1] !== d.want) doms.push(d.want); }
        const ij = doms.indexOf('jog_f'), ir = doms.indexOf('run_f');
        assert.ok(ij >= 0 && ir > ij, `dominant sequence ${doms.join(' → ')}`);
        assert.equal(doms[doms.length - 1], 'run_f');
        const feet = rec.flatMap((r) => r.ev.footfall);
        assert.ok(feet.length >= 4, `only ${feet.length} foot-downs`);
        for (let i = 1; i < feet.length; i++) assert.notEqual(feet[i], feet[i - 1], `foot-down marker doubled/skipped at #${i}: ${feet.join('')}`);
      });
    }

    // ------------------------------------------------------------------ 2. Plant
    for (const mode of ['server flag', 'derived (old server)', '20Hz snapshots + flag']) {
      for (const dir of [1, -1]) {
        test(`T3-2 plant: 7 m/s, 180° flip in 0.15 s → plant_180_${dir > 0 ? 'l' : 'r'} within 50 ms of 100° (${mode})`, () => {
          MotionDeck.resetServerCaps();
          const t0 = 1.0, Tt = 0.15;
          const hd = (t) => (t < t0 ? 0 : dir * Math.PI * Math.min(1, (t - t0) / Tt));
          const flagged = mode !== 'derived (old server)';
          const base = stream(1.6, (t) => {
            const h = hd(t), turned = Math.abs(h) / D2R;
            return { vx: 7 * Math.sin(h), vz: 7 * Math.cos(h), facing: flagged && t >= t0 ? dir * Math.PI * 0.999 : h,
              flags: flagged && turned > 110 && t < t0 + 0.4 ? FL.plant : 0 };
          });
          const inp = mode.startsWith('20Hz') ? snap20(base) : base;
          const deck = new MotionDeck(mkBank(), { id: 5 });
          const rec = run(deck, inp, 1.6);
          const t100 = t0 + Tt * (100 / 180);
          const hit = rec.find((r) => r.st.trans && /^plant_180_/.test(r.st.trans.want));
          assert.ok(hit, `no plant_180 (plants seen: ${[...new Set(rec.filter((r) => r.st.trans && r.st.trans.kind === 'plant').map((r) => r.st.trans.want))].join(',')})`);
          assert.ok(hit.t - t100 <= 0.05 + 1e-9, `plant_180 at ${(hit.t - t100) * 1000 | 0} ms after the 100° crossing`);
          assert.equal(hit.st.trans.want.slice(-1), dir > 0 ? 'l' : 'r');
        });
      }
    }

    // ------------------------------------------------------------------ 3. Stop
    for (const variant of ['60Hz', '20Hz snapshots']) {
      test(`T3-3 stop: 4.6 → 0 at 12 m/s² → stop_jog_{lf|rf} by the swing foot (${variant})`, () => {
        MotionDeck.resetServerCaps();
        const ts = 1.5;
        const base = stream(2.6, (t) => ({ vx: 0, vz: Math.max(0, 4.6 - (t < ts ? 0 : 12 * (t - ts))), facing: 0 }));
        const inp = variant === '60Hz' ? base : snap20(base);
        const deck = new MotionDeck(mkBank(), { id: 7 });
        const rec = run(deck, inp, 2.6);
        const hit = rec.find((r) => r.st.trans && r.st.trans.kind === 'stop');
        assert.ok(hit, 'no stop transition');
        const phase = hit.st.trans.phase; // stride phase at the trigger sub-step
        assert.equal(typeof phase, 'number');
        const foot = phase >= 0.25 && phase < 0.75 ? 'rf' : 'lf';
        assert.equal(hit.st.trans.want, `stop_jog_${foot}`, `phase ${phase.toFixed(3)}`);
      });
    }

    // ------------------------------------------------------------------ 4. Anti-moonwalk
    test('T3-4a stance slide: facing +z, velocity −x at 3.5 m/s with stance → df_slide_* ≥ 0.9', () => {
      MotionDeck.resetServerCaps();
      const deck = new MotionDeck(mkBank(), { id: 9 });
      const rec = run(deck, stream(2, () => ({ vx: -3.5, vz: 0, facing: 0, flags: FL.stance, defending: true })), 2);
      const st = rec[rec.length - 1].st;
      const w = st.loco.filter((e) => /^df_slide_/.test(e.want)).reduce((a, e) => a + e.w, 0);
      assert.ok(st.stance, 'not in stance');
      assert.ok(w >= 0.9, `df_slide weight ${w.toFixed(3)}: ${JSON.stringify(st.loco.map((e) => [e.want, +e.w.toFixed(3)]))}`);
    });
    test('T3-4b backpedal: no stance, 2.6 m/s backwards → jog_b ≥ 0.8', () => {
      MotionDeck.resetServerCaps();
      const deck = new MotionDeck(mkBank(), { id: 10 });
      const rec = run(deck, stream(2, () => ({ vx: 0, vz: -2.6, facing: 0 })), 2);
      const st = rec[rec.length - 1].st;
      const w = st.loco.filter((e) => e.want === 'jog_b').reduce((a, e) => a + e.w, 0);
      assert.ok(w >= 0.8, `jog_b weight ${w.toFixed(3)}: ${JSON.stringify(st.loco.map((e) => [e.want, +e.w.toFixed(3)]))}`);
    });
    test('T3-4c 30 s random walk: forward-clip weight 0 whenever |φ| > 67.5°', () => {
      MotionDeck.resetServerCaps();
      const r = rng(1234);
      const keys = [];
      let vx = 0, vz = 0, fac = 0, stance = 0;
      for (let i = 0; i <= 30 * 20; i++) {
        vx += (r() - 0.5) * 2.4; vz += (r() - 0.5) * 2.4;
        const m = Math.hypot(vx, vz), cap = 1 + 6 * r();
        if (m > cap) { vx *= cap / m; vz *= cap / m; }
        if (r() < 0.08) fac = (r() * 2 - 1) * Math.PI;
        if (r() < 0.04) stance ^= 1;
        keys.push({ vx, vz, fac, stance });
      }
      const at = (t) => { const k = Math.min(keys.length - 2, Math.floor(t * 20)), f = t * 20 - k, a = keys[k], b = keys[k + 1]; return { vx: a.vx + (b.vx - a.vx) * f, vz: a.vz + (b.vz - a.vz) * f, facing: a.fac, flags: a.stance ? FL.stance : 0, defending: !!a.stance }; };
      const deck = new MotionDeck(mkBank(), { id: 11 });
      let bad = 0, checked = 0, first = null;
      run(deck, stream(30, at), 30, 60, null).forEach((rcd) => {
        const st = rcd.st;
        if (Math.abs(st.phi) <= 67.5) return;
        checked++;
        const f = st.loco.filter((e) => FWD.has(e.want) && e.w > 0);
        if (f.length) { bad++; first = first || { t: rcd.t, phi: st.phi, f }; }
      });
      assert.ok(checked > 200, `only ${checked} frames with |φ| > 67.5`);
      assert.equal(bad, 0, `forward clips active at |φ| > 67.5 on ${bad} frames, first ${JSON.stringify(first)}`);
    });

    // ------------------------------------------------------------------ 5. Stride sync
    for (const k of [0.955, 1.06]) {
      test(`T3-5 stride sync at heightScale ${k}: implied foot speed within 3%, rates 0.8–1.25`, () => {
        MotionDeck.resetServerCaps();
        const rows = [];
        for (const s of [0.5, 1.0, 2.0, 3.0, 4.6, 6.0]) {
          const deck = new MotionDeck(mkBank(), { id: 12, heightScale: k });
          const rec = run(deck, stream(3, () => ({ vx: 0, vz: s, facing: 0 })), 3);
          const st = rec[rec.length - 1].st;
          let implied = 0;
          for (const e of st.loco) if (e.kind === 'move') {
            implied += e.w * e.speed * e.rate * k;
            assert.ok(e.rate >= GAIT.RATE[0] - 1e-9 && e.rate <= GAIT.RATE[1] + 1e-9, `s=${s} ${e.want} rate ${e.rate.toFixed(3)}`);
          }
          rows.push([s, implied]);
          assert.ok(Math.abs(implied - s) / s <= 0.03, `s=${s}: implied ${implied.toFixed(3)} (${JSON.stringify(st.loco.map((e) => [e.want, +e.w.toFixed(3), +e.rate.toFixed(3)]))})`);
        }
      });
    }

    // ------------------------------------------------------------------ 6. Handle Stream
    const contactCheck = (deck, rec, from) => {
      const floors = [], lDowns = [];
      for (const r of rec) { if (r.t < from) continue; if (r.ev.bounced) floors.push(r.t); for (const f of r.ev.footfall) if (f === 'l') lDowns.push(r.t); }
      return { floors, lDowns };
    };
    test('T3-6a Handle Stream at jog 3.0: floor contacts on the opposite foot-down (±40 ms) after ≤ 2 bounces', () => {
      MotionDeck.resetServerCaps();
      const deck = new MotionDeck(mkBank(), { id: 14 });
      const rec = run(deck, stream(5, () => ({ vx: 0, vz: 3.0, facing: 0, hasBall: true })), 5, 240);
      const { floors, lDowns } = contactCheck(deck, rec, 0.5);
      assert.ok(floors.length >= 8, `${floors.length} bounces`);
      const after = floors.slice(2);
      const opp = lDowns.filter((t) => t > after[0] + 0.04 && t < after[after.length - 1] - 0.04);
      const miss = opp.map((t) => Math.min(...after.map((f) => Math.abs(f - t)))).filter((d) => d > 0.04 + 1e-9);
      assert.equal(miss.length, 0, `left-foot downs without a floor contact within 40 ms: ${miss.map((d) => (d * 1000) | 0).join(',')} ms`);
    });
    test('T3-6b Handle Stream idle → jog 3.0: locks within 2 bounces of reaching jog speed', () => {
      MotionDeck.resetServerCaps();
      const deck = new MotionDeck(mkBank(), { id: 15 });
      const rec = run(deck, stream(5, (t) => ({ vx: 0, vz: Math.min(3, Math.max(0, 12 * (t - 1))), facing: 0, hasBall: true })), 5, 240);
      const { floors, lDowns } = contactCheck(deck, rec, 1.25);
      const after = floors.slice(2);
      const opp = lDowns.filter((t) => t > after[0] + 0.04 && t < after[after.length - 1] - 0.04);
      const err = opp.map((t) => Math.min(...after.map((f) => Math.abs(f - t))));
      assert.ok(err.every((d) => d <= 0.04 + 1e-9), `errors (ms) after 2 bounces: ${err.map((d) => (d * 1000) | 0).join(',')}`);
    });
    for (const k of [1.0, 1.06]) {
      test(`T3-6c Handle Stream hs_stand → hs_jog ball height (k=${k}): BALL_R ± 2 mm at floor markers, never below`, () => {
        MotionDeck.resetServerCaps();
        const deck = new MotionDeck(mkBank(), { id: 16, heightScale: k });
        const rec = run(deck, stream(3, (t) => ({ vx: 0, vz: Math.min(3, Math.max(0, 2 * (t - 0.5))), facing: 0, hasBall: true })), 3, 1000);
        // y(s) = A − B·s² (s = 1 at the floor marker): solve A, B from the two frames straddling each marker
        let minY = 1e9, floorErr = 0, floors = 0;
        for (let i = 1; i < rec.length; i++) {
          const p = rec[i - 1].ball, q = rec[i].ball;
          if (!p || !q) continue;
          minY = Math.min(minY, q.y * k);
          if (!(p.phase < 0.5 && q.phase >= 0.5) || Math.abs(p.s - q.s) < 1e-6) continue;
          const B = (p.y - q.y) / (q.s * q.s - p.s * p.s), A = p.y + B * p.s * p.s;
          floors++; floorErr = Math.max(floorErr, Math.abs((A - B) * k - BALL_R));
        }
        assert.ok(floors >= 6, `${floors} floor contacts`);
        assert.ok(minY >= BALL_R - 1e-9, `ball dipped to ${minY.toFixed(4)} < BALL_R ${BALL_R}`);
        assert.ok(floorErr <= 0.002, `floor marker error ${(floorErr * 1000).toFixed(2)} mm`);
      });
    }

    // ------------------------------------------------------------------ 7. Chains
    for (const flagged of [false, true]) {
      test(`T3-7 chains: cross r → cross at 0.27 s → mv_cross_l (h 0.05), visual hand r at the end; new seq restarts (${flagged ? 'server ballL flag' : 'logical hand chain'})`, () => {
        MotionDeck.resetServerCaps();
        const bank = mkBank();
        const L = KEY_TABLE.cross.dur;
        const t1 = 0.3, t2 = t1 + 0.27, tEnd = t2 + L + 1.2;
        // server: cross #1 swaps r → l at mid-move, cross #2 swaps l → r at mid-move
        const inp = (t, restartAt = null) => {
          const o = { x: 0, z: 0, speed: 0, facing: 0, hasBall: true, flags: 0, animKey: 0, animSeq: 0, animU: 0 };
          if (restartAt != null && t >= restartAt - 1e-9) { o.animKey = C.ANIM.cross; o.animSeq = 3; o.animU = Math.min(1, 0.12 + (t - restartAt) / L); }
          else if (t >= t2 && t < t2 + L) { o.animKey = C.ANIM.cross; o.animSeq = 2; o.animU = (t - t2) / L; }
          else if (t >= t1 && t < t1 + L) { o.animKey = C.ANIM.cross; o.animSeq = 1; o.animU = (t - t1) / L; }
          if (flagged && t >= t1 + L * 0.4 && t < t2 + L * 0.4) o.flags = FL.ballL;
          return o;
        };
        const deck = new MotionDeck(bank, { id: 17 });
        const rec = run(deck, (t) => inp(t), tEnd);
        assert.equal(rec.find((r) => r.st.act).st.act.want, 'mv_cross_r');
        const i2 = rec.findIndex((r) => r.t >= t2 - 1e-9);
        assert.equal(rec[i2].st.act && rec[i2].st.act.want, 'mv_cross_l', `at the seq-2 frame: ${JSON.stringify(rec[i2].st.act)}`);
        assert.ok(rec[i2].switches.some((s) => Math.abs(s.h - 0.05) < 1e-9), `switch half-lives ${JSON.stringify(rec[i2].switches)}`);
        assert.equal(deck.state.visHand, 'r', 'visual ball hand at the end of the chain');
        // the same key with a new seq restarts although animU never decreased (u 0.4 → 0.12+ on a new seq)
        const d2 = new MotionDeck(bank, { id: 18 });
        const tr = t2 + L * 0.4;
        let before = null, after = null, sw = null;
        for (let i = 0; i * (1 / 60) <= tr + 0.1; i++) {
          const t = i / 60;
          const pl = d2.step(i ? 1 / 60 : 0, inp(t, tr));
          if (t < tr - 1e-9) before = { act: d2.act, t: d2.act && d2.act.t };
          else if (!after) { after = { act: d2.act, seq: d2.act.seq, t: d2.act.t }; sw = pl.switches.map((s) => s.h); }
        }
        assert.equal(after.seq, 3);
        assert.notEqual(after.act, before.act, 'same act object: no restart');
        assert.ok(sw.length > 0, 'no inertial switch on restart');
      });
    }

    // ------------------------------------------------------------------ 8. Time warp
    test('T3-8 time warp: 20 Hz animU with ±50 ms jitter → monotonic, rate 0.85–1.15, ≤ 1 jump, final error ≤ 30 ms', () => {
      MotionDeck.resetServerCaps();
      const L = KEY_TABLE.spin.dur;
      const fails = [];
      for (let seed = 1; seed <= 25; seed++) {
        const r = rng(seed * 77);
        const ts = 0.4 + r() * 0.05;               // server start time
        const jit = Array.from({ length: 80 }, () => (r() * 2 - 1) * 0.05);
        const uAt = (k, noisy) => Math.min(1, Math.max(0, (k * 0.05 - ts + (noisy ? jit[k] : 0)) / L));
        const view = (t, noisy) => { // client renders 100 ms behind, lerping 20 Hz snapshots
          const ti = t - 0.1, k = Math.floor(ti / 0.05), f = ti / 0.05 - k;
          const live = k * 0.05 >= ts && uAt(k, false) < 1;
          return { live, u: uAt(k, noisy) + (uAt(k + 1, noisy) - uAt(k, noisy)) * f };
        };
        const deck = new MotionDeck(mkBank(), { id: 20 + seed });
        let prevT = -1, jumps = 0, lastErr = 0, badRate = 0, back = 0, seen = false;
        for (let i = 0; i <= 120; i++) {
          const t = i / 60, v = view(t, true);
          deck.step(i ? 1 / 60 : 0, { x: 0, z: 0, speed: 0, facing: 0, animKey: v.live ? C.ANIM.spin : 0, animSeq: v.live ? 1 : 0, animU: v.live ? v.u : 0 });
          const a = deck.state.act;
          if (!a || !v.live) continue;
          seen = true;
          if (a.t < prevT - 1e-9) back++;
          prevT = a.t; jumps = a.warpJumps;
          if (a.rate < 0.85 - 1e-9 || a.rate > 1.15 + 1e-9) badRate++;
          lastErr = Math.abs(a.t - view(t, false).u * a.L);
        }
        if (!seen || back || badRate || jumps > 1 || lastErr > 0.03) fails.push({ seed, seen, back, badRate, jumps, lastErrMs: +(lastErr * 1000).toFixed(1) });
      }
      assert.equal(fails.length, 0, JSON.stringify(fails));
    });

    // ------------------------------------------------------------------ 9. Bailout
    test('T3-9 bailout: pullup then jab at 0.2 s → switch within 1 frame, no shot weight after', () => {
      MotionDeck.resetServerCaps();
      const deck = new MotionDeck(mkBank(), { id: 30 });
      const tj = 0.2 + 0.2;
      const inp = (t) => {
        if (t < 0.2) return { x: 0, z: 0, speed: 0, hasBall: true };
        if (t < tj) return { x: 0, z: 0, speed: 0, hasBall: true, pstate: 'shoot', animKey: C.ANIM.pullup, animSeq: 1, shotMs: (t - 0.2) * 1000 };
        return { x: 0, z: 0, speed: 0, hasBall: true, animKey: C.ANIM.jab, animSeq: 2, animU: Math.min(1, (t - tj) / KEY_TABLE.jab.dur) };
      };
      const rec = run(deck, inp, tj + 0.5);
      const ij = rec.findIndex((r) => r.t >= tj - 1e-9);
      assert.ok(rec[ij - 1].st.act && /^sh_pullup/.test(rec[ij - 1].st.act.want), `before jab: ${JSON.stringify(rec[ij - 1].st.act)}`);
      assert.equal(rec[ij].st.act && rec[ij].st.act.key, 'jab');
      for (const r of rec.slice(ij)) assert.ok(!r.st.full.some((e) => /^sh_/.test(e.want) && e.w > 0), `shot weight at t=${r.t.toFixed(3)}`);
    });

    // ------------------------------------------------------------------ 10. Prediction
    test('T3-10 prediction: predict(cross) active at frame 0; echo at 120 ms adopted without restart; mismatch switches in 1 frame', () => {
      MotionDeck.resetServerCaps();
      const base = { x: 0, z: 0, speed: 0, hasBall: true, local: true };
      // adopt
      let deck = new MotionDeck(mkBank(), { id: 40 });
      for (let i = 0; i < 10; i++) deck.step(i ? 1 / 60 : 0, base);
      assert.ok(deck.predict('cross'));
      let plan = deck.step(1 / 60, base);
      assert.ok(plan.full.some((e) => e.want === 'mv_cross_r' && e.w > 0), 'predicted clip not in the frame-0 plan');
      const a0 = deck.act;
      let t = 1 / 60, echoT = null;
      for (let i = 1; i < 20; i++) {
        t += 1 / 60;
        const echo = t >= 0.12 - 1e-9;
        if (echo && echoT == null) echoT = t;
        deck.step(1 / 60, { ...base, animKey: echo ? C.ANIM.cross : 0, animSeq: echo ? 1 : 0, animU: 0 });
        if (echo && i === Math.round(0.12 * 60)) break;
      }
      assert.equal(deck.act, a0, 'echo restarted the clip');
      assert.ok(!deck.act.pending, 'echo not adopted');
      assert.ok(Math.abs(deck.act.t - t) < 0.02, `t ${deck.act.t.toFixed(3)} vs expected ${t.toFixed(3)}`);
      // mismatch
      deck = new MotionDeck(mkBank(), { id: 41 });
      for (let i = 0; i < 10; i++) deck.step(i ? 1 / 60 : 0, base);
      deck.predict('cross');
      deck.step(1 / 60, base);
      for (let i = 1; i < 8; i++) deck.step(1 / 60, base);
      plan = deck.step(1 / 60, { ...base, animKey: C.ANIM.spin, animSeq: 1, animU: 0 });
      assert.equal(deck.state.act.key, 'spin');
      assert.ok(plan.switches.some((s) => Math.abs(s.h - 0.06) < 1e-9), `mismatch half-life ${JSON.stringify(plan.switches)}`);
    });

    // ------------------------------------------------------------------ 11. Determinism
    test('T3-11 determinism: replay at 0.32× and 1× → identical at snapshot ticks (1e-6)', () => {
      MotionDeck.resetServerCaps();
      const r = rng(99);
      const snaps = [];
      let x = 0, z = 0, vx = 0, vz = 0, fac = 0;
      for (let k = 0; k <= 80; k++) {
        const t = k * 0.05;
        const tgt = t < 0.5 ? 0 : t < 2.2 ? 4.2 : t < 3.0 ? 1.5 : 0;
        const h = t < 1.4 ? 0 : t < 1.6 ? 2.6 : 2.6 + (r() - 0.5) * 0.3;
        vx += (tgt * Math.sin(h) - vx) * 0.5; vz += (tgt * Math.cos(h) - vz) * 0.5;
        x += vx * 0.05; z += vz * 0.05;
        if (r() < 0.1) fac = (r() * 2 - 1) * Math.PI;
        const s = { x, z, speed: Math.hypot(vx, vz), facing: t > 1.0 ? Math.atan2(vx, vz) : fac, hasBall: t > 0.3, flags: t > 2.5 && t < 3.2 ? FL.gas : 0,
          animKey: t >= 3.1 && t < 3.6 ? C.ANIM.cross : 0, animSeq: t >= 3.1 && t < 3.6 ? 1 : 0, animU: t >= 3.1 && t < 3.6 ? (t - 3.1) / 0.45 : 0 };
        snaps.push(s);
      }
      const at = (g) => { // continuous fields lerped, discrete held (floor tick)
        const k = Math.min(snaps.length - 2, Math.floor(g / 0.05 + 1e-9)), f = g / 0.05 - k, a = snaps[k], b = snaps[k + 1];
        return { ...a, x: a.x + (b.x - a.x) * f, z: a.z + (b.z - a.z) * f, speed: a.speed + (b.speed - a.speed) * f, facing: a.facing + wrap(b.facing - a.facing) * f, animU: a.animKey ? a.animU + ((b.animKey === a.animKey ? b.animU : a.animU) - a.animU) * f : 0 };
      };
      const replay = (speed) => {
        const deck = new MotionDeck(mkBank(), { id: 50 });
        const grid = new Set();
        const step = speed / 60;
        for (let g = 0; g <= 3.95; g += step) grid.add(+g.toFixed(12));
        for (let k = 0; k <= 79; k++) grid.add(+(k * 0.05).toFixed(12));
        const times = [...grid].sort((a, b) => a - b);
        const out = new Map();
        let prev = 0;
        for (const g of times) {
          deck.step(g - prev, at(g));
          prev = g;
          const k = Math.round(g / 0.05);
          if (Math.abs(k * 0.05 - g) < 1e-9) {
            const st = deck.state;
            out.set(k, { act: st.act && st.act.want, trans: st.trans && st.trans.want, phase: st.phase, dphase: st.dribblePhase, yaw: st.bodyYaw,
              layers: [...st.base, ...st.upper, ...st.full].map((e) => [e.want, e.w, e.t]) });
          }
        }
        return out;
      };
      const A = replay(1), B = replay(0.32);
      let cmp = 0;
      for (const [k, a] of A) {
        const b = B.get(k);
        assert.ok(b, `tick ${k} missing`);
        assert.equal(a.act, b.act, `tick ${k} act`); assert.equal(a.trans, b.trans, `tick ${k} trans`);
        for (const f of ['phase', 'dphase', 'yaw']) assert.ok(Math.abs(a[f] - b[f]) < 1e-6, `tick ${k} ${f}: ${a[f]} vs ${b[f]}`);
        assert.equal(a.layers.length, b.layers.length, `tick ${k} layer count`);
        a.layers.forEach((e, i) => {
          assert.equal(e[0], b.layers[i][0], `tick ${k} layer ${i} clip`);
          assert.ok(Math.abs(e[1] - b.layers[i][1]) < 1e-6 && Math.abs(e[2] - b.layers[i][2]) < 1e-6, `tick ${k} layer ${e[0]} w/t ${e[1]},${e[2]} vs ${b.layers[i][1]},${b.layers[i][2]}`);
        });
        cmp++;
      }
      assert.ok(cmp >= 70, `${cmp} ticks compared`);
    });

    // ------------------------------------------------------------------ catalog sanity (fallbacks never break the Deck)
    test('catalog: every ANIM key resolves to a clip or a logical-only state; mirror resolution is symmetric', () => {
      const bank = mkBank();
      const unresolved = [];
      for (const key of C.ANIM_KEYS) {
        if (key === 'none') continue;
        assert.ok(KEY_TABLE[key], `KEY_TABLE has no entry for ANIM key "${key}"`);
        const e = KEY_TABLE[key];
        for (const side of ['r', 'l']) {
          let n = e.clip;
          if (e.alts) n = e.alts[0];
          if (e.variants) n += '_' + e.variants[0];
          if (e.handed || e.sided) n += '_' + side; else if (e.hand1) n += side; else if (e.dir4) n += '_f';
          const d = bank.resolve(n);
          if (!d) unresolved.push(n);
          else if (side === 'l' && (e.handed || e.sided)) {
            const dr = bank.resolve(n.replace(/_l$/, '_r'));
            if (dr && dr.name === d.name) assert.equal(d.mirror, !dr.mirror, `${n} mirror flag`);
          }
        }
      }
      // only the logical-only families may stay unresolved (no full-layer clip in the v2 set)
      for (const n of unresolved) assert.match(n, /^(hs_switch|ct_|ob_|cx_flinch|cx_getup|rb_land_chin|df_hipturn)/, `unresolved clip ${n}`);
    });
  });
}


// ====================================================================== ANIM T1/T2 — handle + shot groups (Wave 2)
// T1 (catalog/resolution): every Handle Stream and shot key resolves for both hands with symmetric
// mirroring, logical durations follow the constants, v3 clips (when F ships them) carry consistent events.
// T2 (runtime): live dribble, hold poses, hand switch, hand-aware moves, R8 shot mapping and release.
const HS_FAMS = ['hs_stand', 'hs_walk', 'hs_jog', 'hs_run', 'hs_sprint', 'hs_live', 'hs_armbar', 'hs_protect', 'hs_pickup'];
const SHOT_KEYS = ['jumper', 'quick', 'fade', 'hop', 'postfade', 'ft', 'pullup', 'hook'];
const SET_BEFORE = C.GP.SHOT.SET_BEFORE, LAG = C.GP.SHOT.FLIGHT_LAG / 1000, DIP_MS = C.GP.SHOT.DIP_MS;
const handOf = (flags) => (flags & FL.ballL ? 'l' : 'r');
const dribble = (o = {}) => ({ x: 0, z: 0, speed: 0, facing: 0, hasBall: true, flags: 0, animKey: 0, animSeq: 0, animU: 0, ph: 'play', pstate: 'dribble', ...o });
const upperW = (st, re) => st.upper.filter((e) => re.test(e.want)).reduce((s, e) => s + e.w, 0);

for (const [catName, mkBank] of CATALOGS) {
  describe(`ANIM T1/T2 — handle + shot groups (${catName})`, () => {
    test('T1-h resolution: Handle Stream families resolve for both hands; _l is the mirror of _r when they share a clip', () => {
      const bank = mkBank();
      for (const fam of HS_FAMS) {
        const r = bank.resolve(`${fam}_r`), l = bank.resolve(`${fam}_l`);
        assert.ok(r && l, `${fam} unresolved (${!!r}/${!!l})`);
        if (r.name === l.name) assert.equal(l.mirror, !r.mirror, `${fam}_l mirror flag`);
        // dribble loops carry a bounce period; the hold poses (hs_protect, hs_pickup: no floor contact) do not
        const dribbles = !!(r.meta.ball && Array.isArray(r.meta.ball.floor) && r.meta.ball.floor.length);
        if (!r.legacy && dribbles) assert.ok(r.meta.ball.period > 0.2 && r.meta.ball.period < 0.9, `${fam}_r v3 ball.period ${r.meta.ball.period}`);
        if (!r.legacy && !dribbles) assert.ok(r.meta.ball && r.meta.ball.held && r.meta.ball.held.r && r.meta.ball.held.r.length, `${fam}_r v3 hold keeps the ball in hand`);
      }
      assert.ok(bank.resolve('hs_triple'), 'hs_triple');
    });

    test('T1-s resolution: shot keys resolve (both hands where handed/sided), events ordered dip ≤ set < rel ≤ len', () => {
      const bank = mkBank();
      const deck = new MotionDeck(bank, { id: 5 });
      for (const key of SHOT_KEYS) {
        const e = KEY_TABLE[key];
        assert.equal(e.top, 'SHOT', key);
        for (const h of ['r', 'l']) {
          const want = deck._clipName(e, h, h, 0);
          const d = bank.resolve(want);
          assert.ok(d, `${key} → ${want} unresolved`);
          const ev = d.meta.ev;
          if (!ev) continue;
          if (ev.set != null) {
            assert.ok(ev.set > 0 && ev.set < d.meta.len, `${want} set ${ev.set} in (0, ${d.meta.len})`);
            if (ev.dipEnd != null) assert.ok(ev.dipEnd <= ev.set, `${want} dipEnd ${ev.dipEnd} ≤ set ${ev.set}`);
            if (ev.rel != null) assert.ok(ev.rel > ev.set && ev.rel <= d.meta.len, `${want} rel ${ev.rel} after set ${ev.set}`);
          }
        }
      }
    });

    test('T1-m durations: every move key (incl. animKeySwap) runs the constants duration ±0.01 s; end hands follow handAfter', () => {
      for (const m of Object.values(C.MOVES)) {
        if (!m.animKey || !m.dur || m.held) continue;
        for (const k of [m.animKey, m.animKeySwap].filter(Boolean)) {
          if (!KEY_TABLE[k]) continue;
          // a key shared by several moves (inout / inout_esc) takes the first definition
          const first = Object.values(C.MOVES).find((x) => x.animKey === k || x.animKeySwap === k);
          assert.ok(Math.abs(KEY_TABLE[k].dur - first.dur) <= 0.01, `${k}: ${KEY_TABLE[k].dur} vs ${first.dur}`);
        }
      }
      const bank = mkBank();
      const endOf = (key, flags) => {
        MotionDeck.resetServerCaps();
        const d = new MotionDeck(bank, { id: 9 });
        let end = null;
        for (let i = 0; i < 40; i++) {
          d.step(i ? 1 / 60 : 0, dribble({ flags, animKey: i >= 20 ? C.ANIM[key] : 0, animSeq: i >= 20 ? 1 : 0, animU: 0 }));
          if (d.act && !d.act.done) end = { hand: d.act.hand, end: d.act.endHand, want: d.act.want };
        }
        return end;
      };
      const expect = { cross: 'swap', btl: 'swap', btb: 'swap', spin: 'swap', rock: 'same', rock_x: 'swap', hesi: 'same', inout: 'same', stepback: 'same', protect: 'same' };
      for (const [key, rule] of Object.entries(expect)) for (const flags of [0, FL.ballL]) {
        const e = endOf(key, flags), h0 = handOf(flags);
        assert.ok(e, `${key} did not start`);
        assert.equal(e.hand, h0, `${key} start hand (${JSON.stringify(e)})`);
        assert.ok(e.want.endsWith('_' + h0), `${key} clip ${e.want} for hand ${h0}`);
        assert.equal(e.end, rule === 'swap' ? (h0 === 'l' ? 'r' : 'l') : h0, `${key} end hand from ${h0}`);
      }
    });

    test('T2-h live dribble: a defender within 2 m blends hs_live in over ≤ 0.3 s and out again', () => {
      const deck = new MotionDeck(mkBank(), { id: 21 });
      let tOn = null, tOff = null;
      for (let i = 0; i <= 150; i++) {
        const t = i / 60, guard = t >= 0.5 && t < 1.5 ? 1.4 : 4;
        deck.step(i ? 1 / 60 : 0, dribble({ guard }));
        const st = deck.state, w = upperW(st, /^hs_live_r$/);
        if (tOn == null && t >= 0.5 && w > 0.99) tOn = t - 0.5;
        if (tOff == null && t >= 1.5 && w < 0.01) tOff = t - 1.5;
        if (t > 0.4 && t < 0.5) assert.ok(w < 1e-6, `hs_live before the defender (${w})`);
        assert.ok(st.ball && st.ball.stream && st.ballY >= BALL_R / st.k - 1e-6, `ball ${st.ballY} below BALL_R at t=${t.toFixed(3)}`);
      }
      assert.ok(tOn != null && tOn <= 0.3 + 1e-6, `blend in ${tOn}`);
      assert.ok(tOff != null && tOff <= 0.3 + 1e-6, `blend out ${tOff}`);
    });

    test('T2-h hold poses: triple / dead / protect stop the bounce clock; armbar plays hs_armbar', () => {
      const bank = mkBank();
      for (const [flag, re, kind] of [[FL.triple, /^hs_triple$/, 'triple'], [FL.dead, /^hs_pickup_r$/, 'dead'], [FL.protect, /^hs_protect_r$/, 'protect']]) {
        const deck = new MotionDeck(bank, { id: 31 });
        let phi = null, bounces = 0;
        for (let i = 0; i <= 90; i++) {
          const pl = deck.step(i ? 1 / 60 : 0, dribble({ flags: i >= 30 ? flag : 0 }));
          if (i > 32) bounces += pl.ev.bounced;
          const st = deck.state;
          if (i === 40) phi = st.dribblePhase;
          if (i > 40) {
            assert.equal(st.hold, kind);
            assert.equal(st.dribblePhase, phi, `${kind}: bounce clock moved`);
            assert.ok(st.ball && st.ball.hold, `${kind}: ball not held`);
            const w = st.upper.concat(st.full).filter((e) => re.test(e.want)).reduce((s, e) => s + e.w, 0);
            assert.ok(w > 0.99, `${kind}: ${JSON.stringify(st.upper.map((e) => e.want))} / ${JSON.stringify(st.full.map((e) => e.want))}`);
            const d = bank.resolve(st.upper.concat(st.full)[0].want);
            assert.equal(!!st.ball.palm, !!d.legacy, `${kind}: palm pin only on v2 stand-ins`);
          }
        }
        assert.equal(bounces, 0, `${kind}: ${bounces} bounces while holding`);
      }
      const deck = new MotionDeck(bank, { id: 32 });
      for (let i = 0; i <= 30; i++) deck.step(i ? 1 / 60 : 0, dribble({ flags: FL.armbar | FL.ballL }));
      assert.ok(upperW(deck.state, /^hs_armbar_l$/) > 0.99, JSON.stringify(deck.state.upper));
    });

    test('T2-h hand switch: server hand flips with no move → one dribble cross-fading r → l, monotonic, ball never below BALL_R', () => {
      MotionDeck.resetServerCaps();
      const deck = new MotionDeck(mkBank(), { id: 41 });
      let start = null, end = null, lastW = 0, lastU = -1, per = 0;
      for (let i = 0; i <= 180; i++) {
        const t = i / 60;
        deck.step(i ? 1 / 60 : 0, dribble({ flags: t >= 1 ? FL.ballL : 0 }));
        const st = deck.state;
        assert.ok(st.ballY >= BALL_R / st.k - 1e-6, `ball ${st.ballY} at t=${t.toFixed(3)}`);
        if (st.hsw) {
          if (start == null) { start = t; per = st.hsw.L; }
          const wl = upperW(st, /_l$/), wr = upperW(st, /_r$/);
          assert.ok(Math.abs(wl + wr - 1) < 1e-6, `hand weights ${wl} + ${wr}`);
          assert.ok(wl >= lastW - 1e-9, `l weight fell ${lastW} → ${wl}`);
          // synthesised switch (no authored hs_switch clip): the ball path runs forward; with the
          // authored clip the ball follows the clip's own ball events instead (ball.sw = null)
          if (!(deck.hsw && deck.hsw.d)) {
            assert.ok(st.ball.sw && st.ball.sw.u >= lastU, 'switch path went backwards');
            lastU = st.ball.sw.u;
          } else assert.ok(!st.ball.sw, 'authored hs_switch plays without a synthesised path');
          lastW = wl;
        } else if (start != null && end == null) end = t;
      }
      assert.ok(start != null, 'no hand switch');
      assert.ok(start - 1 >= 0.15 - 1e-6 && start - 1 <= 0.15 + per + 1 / 60, `switch started ${(start - 1).toFixed(3)} s after the flag (period ${per.toFixed(3)})`);
      assert.ok(Math.abs(end - start - per) <= 1 / 60 + 1e-6, `switch took ${(end - start).toFixed(3)} s, one bounce = ${per.toFixed(3)}`);
      assert.equal(deck.state.visHand, 'l');
      assert.ok(upperW(deck.state, /_l$/) > 0.99);
    });

    test('T2-m hand-aware move: cross from the left hand plays the l clip, synthesises out → floor → in and hands back to r', () => {
      MotionDeck.resetServerCaps();
      const bank = mkBank();
      const deck = new MotionDeck(bank, { id: 51 });
      const L = KEY_TABLE.cross.dur;
      let floorEv = 0, lastU = -1, seen = null;
      for (let i = 0; i <= 90; i++) {
        const t = i / 60, on = t >= 0.5 && t < 0.5 + L;
        const pl = deck.step(i ? 1 / 60 : 0, dribble({ flags: FL.ballL | (t >= 0.5 + L * 0.4 ? 0 : 0), animKey: on ? C.ANIM.cross : 0, animSeq: on ? 1 : 0, animU: on ? (t - 0.5) / L : 0 }));
        const st = deck.state;
        if (st.act && st.act.key === 'cross') {
          seen = st.act;
          floorEv += pl.ev.bounced;
          const synth = !(bank.resolve(st.act.want).meta.ball && !bank.resolve(st.act.want).legacy);
          if (synth) {
            assert.ok(st.ball && st.ball.move, 'no synthesised ball path');
            assert.equal(st.ball.from, 'l'); assert.equal(st.ball.to, 'r');
            assert.ok(st.ball.u >= lastU - 1e-9, `path u ${lastU} → ${st.ball.u}`);
            assert.ok(st.ball.out < st.ball.floor && st.ball.floor < st.ball.in, 'out < floor < in');
            lastU = st.ball.u;
          }
        }
      }
      assert.ok(seen, 'cross never played');
      assert.equal(seen.want, 'mv_cross_l');
      if (seen.bp) assert.equal(floorEv, 1, `${floorEv} floor contacts during the move`);
      assert.equal(deck.state.visHand, 'r');
    });

    test('T2-m start hand: a move pressed on the server tick that flips the flag still starts from the visual dribble hand', () => {
      MotionDeck.resetServerCaps();
      const deck = new MotionDeck(mkBank(), { id: 52 });
      const L = KEY_TABLE.cross.dur;
      let first = null;
      for (let i = 0; i <= 60; i++) {
        const t = i / 60, on = t >= 0.5;
        // the server swaps the hand flag on the press tick (logical end hand), the ball is still in r
        deck.step(i ? 1 / 60 : 0, dribble({ flags: on ? FL.ballL : 0, animKey: on ? C.ANIM.cross : 0, animSeq: on ? 1 : 0, animU: on ? Math.min(1, (t - 0.5) / L) : 0 }));
        if (!first && deck.act) first = { want: deck.act.want, hand: deck.act.hand, end: deck.act.endHand };
      }
      assert.deepEqual(first, { want: 'mv_cross_r', hand: 'r', end: 'l' });
    });

    // ---------------------------------------------------------------- shots (R8)
    const shotRun = ({ key = 'jumper', holdMs, mode = 'server', lefty = false, hz = 120, ideal }) => {
      MotionDeck.resetServerCaps();
      const deck = new MotionDeck(mkBank(), { id: 61, lefty });
      const t0 = 0.3, tR = t0 + holdMs / 1000, idealMs = ideal ?? C.SHOTS[Object.keys(C.SHOTS).find((k) => C.SHOTS[k].animKey === key)].ideal;
      const rec = [];
      for (let i = 0; i <= Math.round((tR + 0.8) * hz); i++) {
        const t = i / hz, on = t >= t0 - 1e-9, held = on && t < tR - 1e-9;
        const I = dribble({
          hasBall: !on || t < tR + LAG, pstate: held || (mode !== 'server' && on && t < tR + LAG) ? 'shoot' : on ? 'air' : 'dribble',
          animKey: on ? C.ANIM[key] : 0, animSeq: on ? 1 : 0, animU: 0, shotIdeal: idealMs,
          shotMs: on ? Math.min(t, tR) * 1000 - t0 * 1000 : 0,
          local: mode === 'local', shotHeld: mode === 'local' ? held : undefined,
        });
        if (mode === 'release' && i > 0 && Math.abs(t - tR) < 0.5 / hz) deck.release();
        const pl = deck.step(i ? 1 / hz : 0, I);
        const a = deck.act && !deck.act.done ? deck.act : null;
        rec.push({ t, ms: I.shotMs, a: a && a.top === 'SHOT' ? { t: a.t, want: a.want, mirror: !!(a.d && a.d.mirror), ev: deck._shotEv(a), rel: a.released } : null, shotRel: pl.ev.shotRel || 0, sw: pl.switches.length });
      }
      return { rec, t0, tR, idealMs };
    };

    for (const key of ['jumper', 'pullup', 'quick', 'hook']) {
      test(`T2-s ${key}: held past ideal → clip set point at ideal − ${SET_BEFORE} ms (±1 frame), loaded hover ≤ 60 ms below set`, () => {
        const { rec, t0, idealMs } = shotRun({ key, holdMs: 900 });
        const SET = idealMs - SET_BEFORE;
        // the clip reaches its set point at SET: within one 60 Hz frame of clip progress, never past it while held
        const held = rec.filter((r) => r.a && !r.a.rel);
        const ev0 = held[0].a.ev, dipMs = ev0.dip > 0 ? DIP_MS : 0;
        const slope = (ev0.set - ev0.dip) / (SET - dipMs); // clip s per shot ms
        const pre = held.filter((r) => r.ms <= SET).pop();
        assert.ok(pre.a.t >= ev0.set - slope * (SET - pre.ms) - 1e-6 && SET - pre.ms <= 1000 / 120 + 1e-6, `at ${pre.ms.toFixed(1)} ms clip ${pre.a.t.toFixed(4)}, set ${ev0.set}`);
        const atSet = held.find((r) => r.ms >= SET);
        assert.ok(Math.abs(atSet.a.t - ev0.set) <= slope * (1000 / 60), `clip ${atSet.a.t.toFixed(4)} at ${atSet.ms.toFixed(1)} ms vs set ${ev0.set} (±1 frame)`);
        for (const r of held) assert.ok(r.a.t <= ev0.set + 1e-6, `held past set: ${r.a.t} at ${r.ms} ms`);
        for (const r of rec) if (r.a && !r.a.rel && (r.t - t0) * 1000 > SET + 20) assert.ok(r.a.t <= r.a.ev.set + 1e-6 && r.a.t >= r.a.ev.set - 0.06 - 1e-6, `hover ${r.a.t} vs set ${r.a.ev.set}`);
        // dip segment: [0, DIP] → [0, dipEnd]; quick has none
        const at = rec.find((r) => r.a && (r.t - t0) * 1000 >= DIP_MS / 2);
        if (key === 'quick') { assert.equal(at.a.ev.dip, 0); assert.ok(Math.abs(at.a.t - at.a.ev.set * (DIP_MS / 2) / SET) < 0.02, `quick has no dip: t ${at.a.t}`); }
        else assert.ok(Math.abs(at.a.t - at.a.ev.dip / 2) < 0.02, `dip mapping ${at.a.t} vs ${at.a.ev.dip / 2}`);
      });
    }

    for (const mode of ['server', 'local', 'release']) for (const holdMs of [300, 520, 800]) {
      test(`T2-s release (${mode} input, held ${holdMs} ms): set → rel in FLIGHT_LAG ${LAG * 1000} ms (±1 frame), then 1.0×`, () => {
        const { rec, tR } = shotRun({ holdMs, mode });
        const relIdx = rec.findIndex((r) => r.shotRel);
        assert.ok(relIdx >= 0, 'rel event never fired');
        const dt = rec[relIdx].t - tR;
        assert.ok(Math.abs(dt - LAG) <= 1 / 60 + 1e-6, `rel ${(dt * 1000).toFixed(1)} ms after release, want ${LAG * 1000}`);
        assert.equal(rec.filter((r) => r.shotRel).length, 1, 'rel fired more than once');
        // the release frame jumps an early release onto the set point with an inertial switch
        const rf = rec.find((r) => r.a && r.a.rel);
        assert.ok(rf.a.t >= rf.a.ev.set - 1e-6, `released below set ${rf.a.t} < ${rf.a.ev.set}`);
        if (holdMs < 400) assert.ok(rf.sw > 0, 'early release without an inertial switch');
        // follow-through at 1.0× after rel
        const after = rec.slice(relIdx + 2, relIdx + 20).filter((r) => r.a);
        for (let i = 1; i < after.length; i++) assert.ok(Math.abs(after[i].a.t - after[i - 1].a.t - (after[i].t - after[i - 1].t)) < 1e-6, 'follow-through not 1.0×');
      });
    }

    test('T2-s lefty: shots play the mirrored clip; right-handed shooters the authored side', () => {
      const r = shotRun({ holdMs: 500 }).rec.find((x) => x.a);
      const l = shotRun({ holdMs: 500, lefty: true }).rec.find((x) => x.a);
      assert.equal(l.a.mirror, !r.a.mirror, `lefty ${l.a.want}/${l.a.mirror} vs ${r.a.want}/${r.a.mirror}`);
    });
  });
}
