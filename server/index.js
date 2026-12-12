// HTTP static server + WebSocket game server on one port.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import { Game } from './game.js';
import { DT } from '../shared/constants.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = +(process.env.PORT || 8080);
const MOUNTS = [
  ['/shared/', path.join(ROOT, 'shared')],
  ['/vendor/three/', path.join(ROOT, 'node_modules', 'three')],
  ['/', path.join(ROOT, 'client')],
];
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.glb': 'model/gltf-binary', '.gltf': 'model/gltf+json', '.png': 'image/png',
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.json': 'application/json', '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon', '.wav': 'audio/wav', '.mp3': 'audio/mpeg', '.ogg': 'audio/ogg', '.woff2': 'font/woff2', '.txt': 'text/plain; charset=utf-8',
};

const server = http.createServer((req, res) => {
  if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405); res.end(); return; }
  let url;
  try { url = decodeURIComponent(new URL(req.url, 'http://x').pathname); } catch { res.writeHead(400); res.end('bad request'); return; }
  if (url.includes('\0')) { res.writeHead(400); res.end('bad request'); return; }
  if (url === '/') url = '/index.html';
  for (const [prefix, dir] of MOUNTS) {
    if (!url.startsWith(prefix)) continue;
    const file = path.resolve(dir, '.' + url.slice(prefix.length - 1));
    if (!file.startsWith(dir + path.sep)) break; // path traversal guard
    fs.stat(file, (serr, st) => {
      if (serr || !st.isFile()) { res.writeHead(404); res.end('not found'); return; }
      res.writeHead(200, { 'Content-Type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream', 'Content-Length': st.size, 'Cache-Control': 'no-cache' });
      if (req.method === 'HEAD') { res.end(); return; }
      fs.createReadStream(file).on('error', () => res.destroy()).pipe(res);
    });
    return;
  }
  res.writeHead(404); res.end('not found');
});

const rooms = new Map(); // id -> { game, clients:Set<ws> }

// opts.legacy: the creating client is v2 (no join.prefs) → difficulty is on the old 0..3 scale.
function getRoom(id, settings, opts) {
  let room = rooms.get(id);
  if (!room) {
    room = { clients: new Set() };
    // settings only come from the first human creating the room
    room.game = new Game(id, (msg) => {
      const data = JSON.stringify(msg);
      for (const ws of room.clients) if (ws.readyState === 1) ws.send(data);
    }, settings, opts);
    rooms.set(id, room);
    console.log(`[room ${id}] created`, room.game.settings);
  }
  return room;
}

const wss = new WebSocketServer({ server, maxPayload: 4096 });
wss.on('connection', (ws) => {
  let room = null, seat = null;
  ws.on('message', (raw) => {
    let msg;
    try { msg = JSON.parse(raw); } catch { return; }
    if (!msg || typeof msg !== 'object') return;
    if (msg.t === 'in') { if (seat) room.game.onInput(seat, msg); return; }
    if (msg.t === 'ping') { ws.send(JSON.stringify({ t: 'pong', c: msg.c })); return; }
    // one-shot seat commands (§5.5, R11, R25, CA-5); each is validated inside the Game
    if (msg.t === 'prefs') { if (seat) room.game.setPrefs(seat, msg); return; }
    if (msg.t === 'skip') { if (seat) room.game.skipVote(seat); return; }
    if (msg.t === 'timeout') { if (seat) room.game.requestTimeout(seat); return; }
    if (msg.t === 'coach') { if (seat) room.game.coach(seat, msg); return; }
    if (msg.t === 'join' && !room) {
      const id = String(msg.room || 'main').toLowerCase().replace(/[^a-z0-9-]/g, '').slice(0, 16) || 'main';
      const name = String(msg.name || 'Player').replace(/[^\w \-.]/g, '').trim().slice(0, 14) || 'Player';
      const team = msg.team === 0 || msg.team === 1 ? msg.team : 'auto';
      const settings = msg.settings && typeof msg.settings === 'object' ? { ...msg.settings } : {};
      // the RNG seed is a test hook: browsers can't pin a room's dice unless the server runs with AI_TEST=1
      if (process.env.AI_TEST !== '1') delete settings.seed;
      const v3 = !!msg.prefs && typeof msg.prefs === 'object';
      room = getRoom(id, settings, { legacy: !v3 });
      room.clients.add(ws);
      // v3 clients send join.prefs (R25); a legacy client gets the legacy defaults (quick scenes)
      seat = room.game.addHuman(ws, name, team, !!msg.lock, v3 ? msg.prefs : null);
      ws.send(JSON.stringify(room.game.welcomeMsg(seat)));
      ws.send(JSON.stringify(room.game.rosterMsg()));
      ws.send(JSON.stringify(room.game.statsMsg()));
      console.log(`[room ${id}] ${name} joined ${seat ? 'side ' + seat.side + (seat.lock ? ' (locked)' : '') : 'as spectator'}`);
    }
  });
  ws.on('close', () => {
    if (!room) return;
    room.clients.delete(ws);
    if (seat) room.game.removeHuman(seat);
    if (room.clients.size === 0) { rooms.delete(room.game.id); console.log(`[room ${room.game.id}] closed`); }
  });
  ws.on('error', () => {});
});

// Fixed-timestep loop shared by all rooms.
let last = process.hrtime.bigint(), acc = 0;
setInterval(() => {
  const now = process.hrtime.bigint();
  acc += Number(now - last) / 1e9; last = now;
  if (acc > 0.25) acc = 0.25;
  while (acc >= DT) {
    for (const r of rooms.values()) {
      try { r.game.tick(); } catch (e) { console.error(`[room ${r.game.id}] tick error`, e); }
    }
    acc -= DT;
  }
}, 4);

server.listen(PORT, '0.0.0.0', () => {
  const ips = Object.values(os.networkInterfaces()).flat().filter((i) => i && i.family === 'IPv4' && !i.internal).map((i) => i.address);
  console.log(`Hardwood Heat running:\n  local:  http://localhost:${PORT}`);
  for (const ip of ips) console.log(`  LAN:    http://${ip}:${PORT}`);
});
