// Node module resolve hook: browser-absolute imports ('/shared/…', '/client/…') map to the repo, so
// client modules (input.js, predict.js, …) load unchanged in Node tests.
const ROOT = new URL('../../', import.meta.url);
export async function resolve(spec, ctx, next) {
  if (spec.startsWith('/shared/') || spec.startsWith('/client/')) return next(new URL(spec.slice(1), ROOT).href, ctx);
  return next(spec, ctx);
}
