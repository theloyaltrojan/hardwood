// ANIM T6 — response latency probe. Paste into the page console (or a Browser-pane javascript call) on
//   http://localhost:<port>/?room=<unique>&mute&animprobe        (always muted)
// It defines window.__t6 with:
//   await __t6.deck(key)          predicted start through view.predict(key) on the local view (Deck level)
//   await __t6.keypress(code)     real key event (e.g. 'Space', 'KeyX') through the game's input path (end-to-end)
//   await __t6.control()          the same measurement with no input (baseline drift)
// Each returns {frames, maxDeg, bone}: frames between the input and the first rendered frame where an upper-body
// bone differs from the pre-input pose by > 2°. Pass (ANIM §13 T6): ≤ 1 frame for moves and shots.
(() => {
  const UPPER = ['spine_02', 'spine_03', 'neck', 'head', 'clavicle_l', 'upperarm_l', 'lowerarm_l', 'hand_l',
    'clavicle_r', 'upperarm_r', 'lowerarm_r', 'hand_r'];
  const view = () => {
    const H = window.__hh;
    return H && H.net && H.players.get(H.net.me);
  };
  const snap = (v) => UPPER.map((n) => { const b = v.model.getObjectByName(n); return b ? b.getWorldQuaternion(new b.quaternion.constructor()).clone() : null; });
  const deg = (a, b) => (a && b ? (2 * Math.acos(Math.min(1, Math.abs(a.dot(b)))) * 180) / Math.PI : 0);
  const nextFrame = () => new Promise((r) => requestAnimationFrame(() => r()));
  async function measure(inject, maxFrames = 12) {
    const v = view();
    if (!v) return { error: 'no local view (spectating?)' };
    await nextFrame(); await nextFrame();
    const base = snap(v);
    inject(v);
    for (let f = 0; f <= maxFrames; f++) {
      await nextFrame(); // the game's frame callback ran before ours (registered earlier in the frame)
      const cur = snap(v);
      let best = 0, bone = null;
      cur.forEach((q, i) => { const d = deg(q, base[i]); if (d > best) { best = d; bone = UPPER[i]; } });
      if (best > 2) return { frames: f + 1, maxDeg: +best.toFixed(2), bone, act: v.animDebug().act };
    }
    return { frames: null, maxDeg: 0, note: `no upper-body change > 2° within ${maxFrames} frames` };
  }
  const key = (type, code) => window.dispatchEvent(new KeyboardEvent(type, { code, key: code === 'Space' ? ' ' : code, bubbles: true }));
  window.__t6 = {
    deck: (k) => measure((v) => v.predict(k, 0)),
    keypress: (code, holdMs = 250) => measure(() => { key('keydown', code); setTimeout(() => key('keyup', code), holdMs); }),
    control: () => measure(() => {}),
  };
  return Object.keys(window.__t6);
})();
