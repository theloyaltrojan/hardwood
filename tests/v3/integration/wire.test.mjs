// INT wire: the real server (server/index.js) with two v3 clients speaking main.js's protocol over
// WebSocket in one room (INT-6 precondition, multiplayer). Checks: the join carries the lobby's full
// settings and prefs and they are echoed in the welcome; both seats get distinct bodies; each seat's
// 'in' frames (with sub-frame edges e/eu) move its own body and the other client sees it move;
// timeout / skip / coach / prefs messages are accepted on the same socket. Seats are locked
// (lobby 'Lock to my player') so the measured bodies stay the same.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';
import { decodeRow, PAD } from '../../../shared/constants.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const PORT = 9611 + Math.floor(Math.random() * 8);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function startServer() {
  return new Promise((resolve, reject) => {
    const proc = spawn(process.execPath, ['server/index.js'], { cwd: ROOT, env: { ...process.env, PORT: String(PORT) }, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    const onData = (d) => { out += d; if (out.includes('running')) resolve(proc); };
    proc.stdout.on('data', onData);
    proc.stderr.on('data', (d) => { out += d; });
    proc.on('exit', (c) => reject(new Error(`server exited ${c}: ${out}`)));
    setTimeout(() => reject(new Error(`server did not start: ${out}`)), 8000);
  });
}

class Client {
  constructor(name, settings) {
    this.name = name; this.msgs = []; this.snap = null; this.welcome = null; this.roster = null; this.events = []; this.seq = 0;
    this.ws = new WebSocket(`ws://127.0.0.1:${PORT}`);
    this.ready = new Promise((res, rej) => {
      this.ws.on('open', () => {
        this.ws.send(JSON.stringify({ t: 'join', name, room: ROOM, team: 'auto', lock: true, settings,
          prefs: { meter: { jumper: 'on', finish: 'off', ft: 'on' }, feedback: 'simple', stanceAssist: 25, holdAssist: 40, autoSwap: false } }));
      });
      this.ws.on('message', (d) => {
        const m = JSON.parse(d);
        if (m.t === 's') { m.rows = m.p.map((r) => decodeRow(r)); this.snap = m; }
        else if (m.t === 'ev') this.events.push(m);
        else if (m.t === 'welcome') { this.welcome = m; res(); }
        else if (m.t === 'roster') this.roster = m;
        else if (m.t === 'control') { this.welcome = { ...this.welcome, you: m.you }; this.controls = (this.controls || 0) + 1; }
      });
      this.ws.on('error', rej);
    });
  }
  get me() { return this.welcome ? this.welcome.you : null; }
  row(id) { return this.snap ? this.snap.rows.find((r) => r.id === id) : null; }
  send(o) { this.ws.send(JSON.stringify(o)); }
  input(mx, mz, b = 0, e) { const m = { t: 'in', s: ++this.seq, mx, mz, rx: 0, rz: 0, b }; if (e) m.e = e; this.send(m); }
  close() { this.ws.close(); }
}

const ROOM = `kint${Math.floor(Math.random() * 1e6)}`;
const SETTINGS = { home: 2, away: 5, quarter: 300, difficulty: 3, pace: 60, rules: { eight: true, backcourt: true, three: true, goaltend: true, def3: true }, subs: 'auto', fatigue: true };

test('INT wire: two v3 seats in one room move and see each other', async (t) => {
  const srv = await startServer();
  t.after(() => srv.kill());
  const A = new Client('SeatA', SETTINGS);
  await A.ready;
  const B = new Client('SeatB', { ...SETTINGS, quarter: 120 }); // second joiner's settings are ignored
  await B.ready;
  t.after(() => { A.close(); B.close(); });

  // settings echo (lobby → join.settings → welcome.settings) and seat assignment
  const ws = A.welcome.settings;
  assert.equal(ws.quarter, 300); assert.equal(ws.difficulty, 3); assert.equal(ws.pace, 60);
  assert.equal(ws.subs, 'auto'); assert.equal(ws.fatigue, true); assert.equal(ws.home, 2); assert.equal(ws.away, 5);
  assert.ok(Number.isFinite(ws.seed32), 'seed32 for the Predictor release jitter');
  assert.equal(B.welcome.settings.quarter, 300, 'room keeps the creator settings');
  assert.ok(A.me != null && B.me != null && A.me !== B.me, `distinct seats (${A.me}, ${B.me})`);
  assert.equal(A.welcome.prefs.stanceAssist, 25);

  // both vote to skip the pregame show, then wait for live play
  for (let i = 0; i < 40 && !(A.snap && A.snap.ph === 'play'); i++) { A.send({ t: 'skip' }); B.send({ t: 'skip' }); await sleep(250); }
  assert.equal(A.snap.ph, 'play', 'skip vote by every human ends the pregame');

  // each seat runs toward its own sideline-free direction for 2.5 s at 60 Hz with sprint held
  const a0 = A.row(A.me), b0 = B.row(B.me);
  const seenByB0 = B.row(A.me), seenByA0 = A.row(B.me);
  const dirA = a0.z > 0 ? -1 : 1, dirB = b0.z > 0 ? -1 : 1;
  for (let i = 0; i < 150; i++) {
    A.input(0, dirA, PAD.sprint);
    B.input(0, dirB, PAD.sprint);
    await sleep(1000 / 60);
  }
  await sleep(200);
  const a1 = A.row(A.me), b1 = B.row(B.me);
  const movedA = Math.hypot(a1.x - a0.x, a1.z - a0.z), movedB = Math.hypot(b1.x - b0.x, b1.z - b0.z);
  console.log(`  seat ${A.me} moved ${movedA.toFixed(2)} m, seat ${B.me} moved ${movedB.toFixed(2)} m, lastSeq ${a1.lastSeq}/${b1.lastSeq}`);
  assert.ok(movedA > 1.5, `seat A body moved (${movedA.toFixed(2)} m)`);
  assert.ok(movedB > 1.5, `seat B body moved (${movedB.toFixed(2)} m)`);
  assert.ok(a1.lastSeq > 100 && b1.lastSeq > 100, 'server acks the input seqs');
  // each client sees the other seat's body where that seat's own client sees it
  const bSeesA = B.row(A.me), aSeesB = A.row(B.me);
  assert.ok(Math.hypot(bSeesA.x - seenByB0.x, bSeesA.z - seenByB0.z) > 1.5, 'B sees A move');
  assert.ok(Math.hypot(aSeesB.x - seenByA0.x, aSeesB.z - seenByA0.z) > 1.5, 'A sees B move');
  assert.ok(Math.abs(bSeesA.x - a1.x) < 0.5 && Math.abs(bSeesA.z - a1.z) < 0.5, 'same authoritative position on both clients');

  // a tap with a sub-frame edge (e) and its latched release (eu) is accepted (no disconnect, seq acked)
  const s0 = A.seq;
  A.input(0, 0, PAD.pass, [[PAD.pass, 7]]);
  A.send({ t: 'in', s: ++A.seq, mx: 0, mz: 0, rx: 0, rz: 0, b: 0, eu: [[PAD.pass, 12]] });
  for (let i = 0; i < 10; i++) { A.input(0, 0, 0); await sleep(1000 / 60); }
  await sleep(200);
  assert.ok(A.row(A.me).lastSeq > s0 + 1, 'edge-carrying frames acked');

  // one-shot seat messages: prefs, coach, timeout (only accepted with the ball: may be refused)
  A.send({ t: 'prefs', stanceAssist: 60, clutter: 'competitive' });
  A.send({ t: 'coach', press: 'press' });
  A.send({ t: 'timeout' });
  B.send({ t: 'timeout' });
  await sleep(600);
  const to = A.events.filter((e) => e.k === 'timeout' || (e.k === 'hold' && e.why === 'timeout'));
  console.log(`  timeout events: ${to.length}, snapshot to=${JSON.stringify(A.snap.to)} hd=${A.snap.hd}`);
  if (to.length) {
    assert.ok(A.snap.hd > 0 || A.snap.ph === 'timeout', 'timeout hold on the wire');
    for (let i = 0; i < 30 && A.snap.hd > 0; i++) { A.send({ t: 'skip' }); B.send({ t: 'skip' }); await sleep(250); }
    assert.ok(!(A.snap.hd > 0), 'skip vote ends the timeout hold');
  }
  assert.equal(A.ws.readyState, 1); assert.equal(B.ws.readyState, 1);
});
