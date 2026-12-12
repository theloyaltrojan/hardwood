// Seeded randomness for v3 tests. Same generator as the server room RNG (shared/movement.js).
import { mulberry32, hash32 } from '../../shared/movement.js';

export { mulberry32, hash32 };

// rng helpers: uniform in [a, b), integer in [a, b], pick from an array.
export function makeRng(seed = 1) {
  const r = mulberry32(seed);
  r.range = (a, b) => a + r() * (b - a);
  r.int = (a, b) => a + Math.floor(r() * (b - a + 1));
  r.pick = (arr) => arr[Math.floor(r() * arr.length)];
  return r;
}
