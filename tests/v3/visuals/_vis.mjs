// Shared loader for the visuals node tests (package I): registers the '/shared/' hook, then loads
// the client modules dynamically so the hook is active for their import graphs.
import './hooks.mjs';

export const THREE = await import('three');
export const GFX = await import('../../../client/world/gfx.js');
export const MAT = await import('../../../client/world/materials.js');
export const CROWD = await import('../../../client/world/crowd.js');
