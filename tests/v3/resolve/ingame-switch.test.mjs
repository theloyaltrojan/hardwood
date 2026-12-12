// C Wave 1 step 1 — the switch B is about to make, rehearsed on the live Game: one seeded bot game
// runs game.js as is; a second identical room has every resolver method replaced (per instance)
// by the server/sim call from the call-site map in server/sim/index.js. Same seed ⇒ the event
// stream, score and tick count must be bit-identical.
//
// While game.js still carries its v2 resolver copies, this proves the extracted modules are a
// drop-in replacement inside the real tick loop. Once B has switched the call sites and deleted
// the copies, methods that no longer exist are skipped (the test then just checks determinism).
import test from 'node:test';
import assert from 'node:assert/strict';
import { makeRoom, runToFinal } from '../_harness.mjs';
import * as sim from '../../../server/sim/index.js';

// game.js method → the sim function taking (g, ...args).
const MAP = {
  startShot: sim.shot.start, updateJumper: sim.shot.tick, releaseJumper: sim.shot.release,
  launchShot: sim.shot.launch, launchBall: sim.shot.launchBall, contestAt: sim.shot.contestAt,
  jumperBase: (g, ...a) => sim.shot.jumperBase(...a), botShotProb: sim.shot.botShotProb,
  jumperProb: sim.shot.jumperProb, assistFor: sim.shot.assistFor,
  startDrive: sim.finish.start, updateDrive: sim.finish.tick, finishDrive: sim.finish.release,
  rollDriveFoul: sim.finish.rollFoul, contestRim: sim.finish.contestRim,
  driveY: (g, ...a) => sim.finish.driveY(...a), drivePos: (g, ...a) => sim.finish.drivePos(...a),
  startMove: sim.moves.start, updateMove: sim.moves.tick, ankleCheck: sim.moves.freezeCheck, stumble: sim.moves.stumble,
  jump: sim.defense.rise, trySteal: sim.defense.swipe, checkBlock: sim.defense.blockCheck,
  checkDriveBlock: sim.defense.driveBlockCheck, wallStep: sim.defense.wallStep, startPlant: sim.defense.plant,
  intentionalFoul: sim.defense.hack,
  beginFT: sim.ft.start, ftInput: sim.ft.input, releaseFT: sim.ft.release,
  alleyEligible: sim.pass.alleyEligible, passTo: (g, p, t, lob) => sim.pass.throw(g, p, t, lob),
  throwAlleyOop: sim.pass.alleyOop, catchPass: sim.pass.catch, interceptCheck: sim.pass.intercept,
  updatePass: sim.pass.tick,
  collidePlayers: sim.contact.resolvePairs, contactFoul: sim.contact.foul,
  rimOut: sim.boards.rimOut, rollIn: sim.boards.rollIn, unstickRim: sim.boards.unstickRim,
  collideRim: sim.boards.collideRim, collideBoard: sim.boards.collideBoard, shotMissed: sim.boards.miss,
  tryPickup: sim.boards.claim,
};

function switchToSim(game) {
  const used = [];
  for (const [name, f] of Object.entries(MAP)) {
    if (typeof game[name] !== 'function') continue;
    game[name] = (...a) => f(game, ...a);
    used.push(name);
  }
  // updateBall: game.js keeps the held-ball carry (and the stuck reset for held/pass); the pass
  // branch goes through the patched updatePass; the free ball goes to boards.flight.
  const orig = game.updateBall;
  if (typeof orig === 'function') {
    game.updateBall = () => {
      const s = game.ball.state;
      if (s === 'held' || s === 'pass') return orig.call(game);
      return sim.boards.flight(game);
    };
    used.push('updateBall');
  }
  return used;
}

function pair(settings) {
  const a = runToFinal(makeRoom(settings));
  const room = makeRoom(settings);
  const used = switchToSim(room.game);
  const b = runToFinal(room);
  return { a, b, used };
}

test('game.js with every resolver call routed to server/sim plays the identical seeded game', () => {
  const runs = [
    { seed: 12345, difficulty: 2, quarter: 300 },
    { seed: 777, difficulty: 0, quarter: 120 },
    { seed: 4242, difficulty: 5, quarter: 120 },
    { seed: 31, difficulty: 3, quarter: 120 },
  ];
  for (const s of runs) {
    const { a, b, used } = pair(s);
    assert.ok(a.final && b.final, `seed ${s.seed}: both games reach the final`);
    assert.equal(b.ticks, a.ticks, `seed ${s.seed}: ticks`);
    assert.deepEqual(b.score, a.score, `seed ${s.seed}: score`);
    assert.equal(b.hash, a.hash, `seed ${s.seed}: event hash ${b.hash.toString(16)} vs ${a.hash.toString(16)}`);
    console.log(`  seed ${s.seed} tier ${s.difficulty}: ${a.score.join('-')} in ${a.ticks} ticks, ${a.events} events, hash ${a.hash.toString(16)}; ${used.length} methods routed to sim`);
  }
});
