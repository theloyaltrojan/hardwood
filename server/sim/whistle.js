// Whistle Model dials (GP §12, R1). Wave 1 step 1: the v2 foul odds, pulled out of the resolvers
// that used to hard-code them. v2 called fouls the same way at every difficulty, so `tier` and
// `room` do not change the result yet; the v3 Whistle Model makes them per-tier (GP.TIER) and
// per-room (settings foul dials) behind this same entry point.

const V2_DIALS = Object.freeze({
  // Handler running into a defender who is still sliding (contact.resolvePairs → blocking foul).
  blocking: Object.freeze({ cooldown: 1.2, handlerSpeed: 4.2, defenderSpeed: 2.4, p: 0.015 }),
  // Closeout foul on a jumper (shot.release).
  jumper: Object.freeze({ range: 1.0, lungeY: 0.1, lungeSpeed: 2.5, p2: 0.075, p3: 0.045, lunge: 0.06, makeMul: 0.7 }),
  // Foul rolled at the start of a drive (finish.start), and its effect on the make odds.
  drive: Object.freeze({ near: 1.6, pathBack: -0.3, pathAhead: 0.5, pathLat: 1.1, moving: 2, inPath: 0.12, offPath: 0.07, movingAdd: 0.05, airAdd: 0.03, airY: 0.1, makeMul: 0.6 }),
  // Reach-in on a swipe (defense.swipe).
  reach: Object.freeze({ base: 0.045, behind: 0.1, far: 0.03, farD: 1.2, shootingMul: 2 }),
});

// Foul dials for a side playing at Mindset `tier` (0..5) in a room with `room` settings.
export function dials(tier, room) { return V2_DIALS; }
