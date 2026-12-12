// Node resolve hook for the visuals tests: client modules import '/shared/...' (browser absolute
// path). Map it to the repo. Usable as `node --import ./tests/v3/visuals/hooks.mjs` (registers
// itself) or through _vis.mjs, which every test imports.
import { register } from 'node:module';

export async function resolve(spec, ctx, next) {
  if (spec.startsWith('/shared/')) return next(new URL('../../../shared/' + spec.slice(8), import.meta.url).href, ctx);
  return next(spec, ctx);
}

if (!globalThis.__hhVisHooks) {
  globalThis.__hhVisHooks = true;
  register(import.meta.url, import.meta.url);
}
