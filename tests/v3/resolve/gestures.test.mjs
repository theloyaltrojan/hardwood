// C Wave 1 step 1 — parity of the defensive gesture entries (defense.wallStep / plant / hack) and
// the setAction fallback with the game.js code they were extracted from (fixtures/v3-gestures.mjs).
// Same seeded scene three ways: RefGame runs the frozen game.js methods; SimGame (has setAction)
// and BareGame (no setAction/handler/players helpers) run server/sim/defense.js.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as sim from '../../../server/sim/index.js';
import { MiniGame, BareGame, populate, hold, dump } from './_world.mjs';
import { V3_GESTURES } from './fixtures/v3-gestures.mjs';

const N = Number(process.env.PARITY_N) || 400;

class RefGame extends MiniGame {}
Object.assign(RefGame.prototype, V3_GESTURES);
class SimGame extends MiniGame {}
SimGame.prototype.setAction = V3_GESTURES.setAction;

const refApi = (g) => ({
  wall: (p, dir, lunge) => g.wallStep(p, dir, lunge),
  plant: (p) => g.startPlant(p),
  hack: (p) => g.intentionalFoul(p),
});
const simApi = (g) => ({
  wall: (p, dir, lunge) => sim.defense.wallStep(g, p, dir, lunge),
  plant: (p) => sim.defense.plant(g, p),
  hack: (p) => sim.defense.hack(g, p),
});

// A crowded possession with random states, airtime, scripts, gas, ball states and phases; then a
// burst of gestures from random bodies (including offence and repeat presses).
function scene(g, A, R) {
  const pick = (arr) => arr[Math.floor(R() * arr.length)];
  for (const p of g.players) {
    p.gas = R();
    p.script = R() < 0.2 ? { kind: 'wall', t: 0.1 } : null;
    p.state = R() < 0.75 ? 'free' : pick(['move', 'shoot', 'drive', 'stumble', 'charge']);
    if (R() < 0.3) p.y = R() * 0.2;
  }
  const off = g.players.filter((p) => p.side === g.poss);
  const h = pick(off);
  hold(g, h);
  const r = R();
  if (r < 0.15) g.ball.state = 'pass';
  else if (r < 0.25) g.ball.state = pick(['loose', 'shot', 'dead']);
  g.phase = R() < 0.85 ? 'play' : pick(['ft', 'inbound', 'dead']);
  if (R() < 0.05) g.poss = -1;
  const out = [];
  for (let k = 0; k < 8; k++) {
    const p = pick(g.players), which = R();
    if (which < 0.4) A.wall(p, R() < 0.5 ? 1 : -1, R() < 0.4);
    else if (which < 0.7) A.plant(p);
    else out.push(A.hack(R() < 0.05 ? null : p));
  }
  g.log.push(['hack', out]);
}

function run(Cls, seed, api) {
  const g = new Cls(seed * 104729 + 7, seed % 6);
  const R = populate(g, seed, seed % 2);
  scene(g, api(g), R);
  return g;
}

test(`gesture parity: wallStep / plant / hack × ${N} seeds`, () => {
  let fouls = 0, walls = 0, plants = 0;
  for (let seed = 1; seed <= N; seed++) {
    const a = run(RefGame, seed, refApi);
    const da = dump(a);
    assert.deepStrictEqual(dump(run(SimGame, seed, simApi)), da, `seed ${seed}: SimGame differs from game.js`);
    assert.deepStrictEqual(dump(run(BareGame, seed, simApi)), da, `seed ${seed}: BareGame (setAction fallback) differs from game.js`);
    fouls += a.log.filter((l) => l[0] === 'foul' && l[3] === 'intentional').length;
    walls += a.players.filter((p) => p.script && (p.script.kind === 'wall' || p.script.kind === 'lunge') && p.script.dur).length;
    plants += a.players.filter((p) => p.state === 'charge' && p.chargeT === 0).length;
  }
  console.log(`  intentional fouls=${fouls} wall steps=${walls} plants=${plants}`);
  assert.ok(fouls > 0 && walls > 0 && plants > 0, 'scenes reach every gesture outcome');
});
