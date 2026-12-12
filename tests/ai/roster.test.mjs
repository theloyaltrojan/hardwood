// Roster v3 (X1, R23): 9 deterministic players per team (5 starters in slot order + PG / G-F / F / C
// bench, bench overall 6–10 below the starter at its spot), lefty flag, the v3 ratings, unique names
// and numbers; game.js builds persons with pid = side·100 + index and a 4-man bench.
import test from 'node:test';
import assert from 'node:assert/strict';
import { generateRoster } from '../../server/roster.js';
import { TEAMS, ROSTER_SIZE, TEAM_SIZE } from '../../shared/constants.js';
import { Game } from '../../server/game.js';

const V2 = ['ovr', 'three', 'mid', 'close', 'dunk', 'speed', 'def', 'reb'];
const V3 = ['hnd', 'str', 'lat', 'stl', 'blk', 'pas', 'vert', 'sta', 'ft'];
const ROLES = ['PG', 'SG', 'SF', 'PF', 'C', 'PG', 'SF', 'PF', 'C'];
const STARTER_OF = [0, 1, 2, 3, 4, 0, 2, 3, 4];

test('roster: 9 players per team with identity, look and v2 + v3 ratings', () => {
  for (let t = 0; t < TEAMS.length; t++) {
    const r = generateRoster(t);
    assert.equal(r.length, 9);
    assert.equal(ROSTER_SIZE, 9);
    r.forEach((p, i) => {
      assert.equal(p.role, ROLES[i]);
      assert.equal(typeof p.name, 'string');
      assert.equal(typeof p.lefty, 'boolean');
      assert.ok(Number.isInteger(p.number) && p.number >= 0 && p.number <= 99);
      assert.ok(p.height >= 1.8 && p.height <= 2.25, `height ${p.height}`);
      assert.ok(p.skin >= 0 && p.skin < 5 && p.hair >= 0 && p.hair <= 3 && typeof p.beard === 'boolean' && Number.isInteger(p.acc));
      for (const k of [...V2, ...V3]) assert.ok(Number.isInteger(p.ratings[k]) && p.ratings[k] >= 0 && p.ratings[k] <= 99, `${p.name} ${k}=${p.ratings[k]}`);
    });
    assert.equal(new Set(r.map((p) => p.name)).size, 9, 'unique names');
    assert.equal(new Set(r.map((p) => p.number)).size, 9, 'unique numbers');
  }
});

test('roster: bench overall sits 6–10 below the starter at its spot', () => {
  for (let t = 0; t < TEAMS.length; t++) {
    const r = generateRoster(t);
    for (let i = TEAM_SIZE; i < 9; i++) {
      const gap = r[STARTER_OF[i]].ratings.ovr - r[i].ratings.ovr;
      assert.ok(gap >= 6 && gap <= 10, `team ${t} bench ${i} (${r[i].role}) gap ${gap}`);
    }
  }
});

test('roster: role shapes hold (guards handle and pass, bigs block and are strong)', () => {
  let gHnd = 0, bHnd = 0, gBlk = 0, bBlk = 0, gStr = 0, bStr = 0;
  for (let t = 0; t < TEAMS.length; t++) {
    const r = generateRoster(t);
    gHnd += r[0].ratings.hnd; bHnd += r[4].ratings.hnd; gBlk += r[0].ratings.blk; bBlk += r[4].ratings.blk; gStr += r[0].ratings.str; bStr += r[4].ratings.str;
  }
  assert.ok(gHnd / TEAMS.length > bHnd / TEAMS.length + 20, `hnd PG ${gHnd} vs C ${bHnd}`);
  assert.ok(bBlk > gBlk && bStr > gStr);
});

test('roster: deterministic per team index, distinct across teams, returned copies are independent', () => {
  for (let t = 0; t < TEAMS.length; t++) assert.deepEqual(generateRoster(t), generateRoster(t));
  const a = generateRoster(0);
  a[0].ratings.three = 1; a[0].name = 'x';
  assert.notEqual(generateRoster(0)[0].ratings.three, 1);
  const all = new Set();
  for (let t = 0; t < TEAMS.length; t++) for (const p of generateRoster(t)) all.add(p.name);
  assert.equal(all.size, TEAMS.length * 9, 'names unique league-wide');
});

test('roster: about 15% lefties league-wide', () => {
  let n = 0, l = 0;
  for (let t = 0; t < TEAMS.length; t++) for (const p of generateRoster(t)) { n++; if (p.lefty) l++; }
  console.log(`  ${l}/${n} lefties`);
  assert.ok(l >= 3 && l <= 25, `${l} of ${n}`);
});

test('roster: the game builds 18 persons with pid = side·100 + index and a 4-man bench', () => {
  const g = new Game('roster', () => {}, { seed: 3, home: 1, away: 6 });
  assert.equal(g.persons.size, 18);
  for (let side = 0; side < 2; side++) {
    assert.deepEqual(g.bench[side], [5, 6, 7, 8].map((i) => side * 100 + i));
    const r = generateRoster(side === 0 ? 1 : 6);
    for (let i = 0; i < 9; i++) {
      const p = g.persons.get(side * 100 + i);
      assert.equal(p.name, r[i].name);
      assert.equal(p.lefty, r[i].lefty);
      for (const k of V3) assert.equal(p.r[k], r[i].ratings[k], `${k}`);
    }
  }
  for (const b of g.players) assert.equal(b.pid, b.side * 100 + b.slot);
  const msg = g.rosterMsg();
  assert.equal(msg.bench.length, 8);
  assert.ok(msg.players.every((p) => Number.isInteger(p.pid) && typeof p.lefty === 'boolean' && V3.every((k) => k in p.ratings)));
});
