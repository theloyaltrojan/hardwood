// INT-6 (release part) against a running server: two WebSocket clients join one room on opposite
// sides; the shooter's seat presses and releases West; both clients must receive the identical
// `release` event (same d and grade). Usage: PORT=<port> node server/index.js, then
//   node tests/v3/server/int6-live.mjs <port>
import WebSocket from 'ws';
import { PAD } from '../../../shared/constants.js';

const port = Number(process.argv[2] || process.env.PORT || 9520);
const room = 'int6' + Math.floor(Math.random() * 1e6);
const open = (name, team) => new Promise((res, rej) => {
  const ws = new WebSocket(`ws://localhost:${port}`);
  const c = { ws, name, msgs: [], welcome: null, snap: null };
  ws.on('message', (d) => {
    const m = JSON.parse(d);
    if (m.t === 'welcome') c.welcome = m;
    else if (m.t === 's') c.snap = m;
    else c.msgs.push(m);
  });
  ws.on('open', () => { ws.send(JSON.stringify({ t: 'join', name, room, team, lock: false, prefs: {}, settings: { quarter: 120 } })); res(c); });
  ws.on('error', rej);
});
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const a = await open('A', 0), b = await open('B', 1);
// wait for live play with team 0 holding the ball, the seat on the handler
const send = (c, bits, e) => c.ws.send(JSON.stringify({ t: 'in', s: ++c.seq, mx: 0, mz: 0, rx: 0, rz: 0, b: bits, ...(e ? { e } : {}) }));
a.seq = 0; b.seq = 0;
const t0 = Date.now();
let ok = false;
while (Date.now() - t0 < 60000) {
  await sleep(16);
  send(b, 0);
  const s = a.snap;
  if (!s || s.ph !== 'play' || !a.welcome) { send(a, 0); continue; }
  const ball = s.b, owner = ball[4];
  const me = a.msgs.filter((m) => m.t === 'control').pop();
  const myId = me ? me.you : a.welcome.you;
  if (owner === myId) { ok = true; break; }
  send(a, 0);
}
if (!ok) { console.log('INT-6 live: SKIP (team A never had the ball on the seat body in 60 s)'); process.exit(2); }
send(a, PAD.shoot, [[PAD.shoot, 3]]);
for (let i = 0; i < 33; i++) { await sleep(16); send(a, PAD.shoot); send(b, 0); }
send(a, 0, [[PAD.shoot, 9]]);
await sleep(600);
const ra = a.msgs.filter((m) => m.t === 'ev' && m.k === 'release');
const rb = b.msgs.filter((m) => m.t === 'ev' && m.k === 'release');
a.ws.close(); b.ws.close();
const same = ra.length > 0 && JSON.stringify(ra) === JSON.stringify(rb);
console.log(`INT-6 live: shooter got ${ra.length} release, other seat ${rb.length}; identical: ${same}`, ra[ra.length - 1] || '');
process.exit(same ? 0 : 1);
