// Shared helpers for the camera tests (package G). Registers the '/shared/' resolve hook, then loads
// cameras.js dynamically so the hook is active for its import graph.
import { register } from 'node:module';
register('./_hooks.mjs', import.meta.url);

export const THREE = await import('three');
export const CAM = await import('../../../client/world/cameras.js');
export const DT = 1 / 60;
export const RIM_X = 12.425;

// A director on a PerspectiveCamera(36, aspect, 0.1, 260).
export function makeCams(aspect = 16 / 9, opts = {}) {
  const camera = new THREE.PerspectiveCamera(36, aspect, 0.1, 260);
  const cams = new CAM.CameraDirector(camera, { settings: null, ...opts });
  return { camera, cams };
}

// Game-ish context. Home = side 0 attacks +x.
export function baseCtx(over = {}) {
  return {
    ball: new THREE.Vector3(4.9, 1.2, 0), bodies: [], me: null, mySide: 0, ph: 'play', po: 0,
    ftShooter: null, intro: null, replay: null, joined: true, ...over,
  };
}

// Step the director for `seconds`; ctxFn(t, i) returns the ctx for that frame. onFrame(t, i) after.
export function sim(cams, seconds, ctxFn, onFrame) {
  const n = Math.round(seconds / DT);
  for (let i = 0; i < n; i++) {
    const t = (i + 1) * DT;
    cams.update(DT, ctxFn(t, i));
    if (onFrame) onFrame(t, i);
  }
}

const _v = new THREE.Vector3();
// Project a world point to 0..1 screen coordinates (x right, y down).
export function proj(camera, x, y, z) {
  camera.updateMatrixWorld(true);
  _v.set(x, y, z).project(camera);
  return { x: _v.x * 0.5 + 0.5, y: -_v.y * 0.5 + 0.5, z: _v.z };
}

export const yawOf = (cams) => cams.state.yawDeg;
