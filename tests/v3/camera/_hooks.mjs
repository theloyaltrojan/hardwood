// Resolve hook: the client modules import '/shared/...' (browser absolute path). Map it to the repo.
export async function resolve(spec, ctx, next) {
  if (spec.startsWith('/shared/')) return next(new URL('../../../shared/' + spec.slice(8), import.meta.url).href, ctx);
  return next(spec, ctx);
}
