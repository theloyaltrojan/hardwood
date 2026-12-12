// Hardwood Heat sound kit: everything synthesized with WebAudio, commentary via speechSynthesis.
// Every method is safe to call before init(); sounds are silently skipped until the AudioContext
// is unlocked by a user gesture.

export class Sfx {
  constructor() {
    this.ctx = null;
    this._announcer = false;
    this._crowdLevel = 0;
    this._voice = null;
    this._speaking = false;
    this._timers = [];
    // ?mute in the URL silences everything (used for automated tests)
    this.muted = typeof location !== 'undefined' && new URLSearchParams(location.search).has('mute');
    this._loadVoices();
  }

  init() {
    if (this.ctx) {
      if (this.ctx.state === 'suspended') this.ctx.resume().catch(() => {});
      return;
    }
    const AC = globalThis.AudioContext || globalThis.webkitAudioContext;
    if (!AC) return;
    let ctx;
    try { ctx = new AC(); } catch { return; }
    this.ctx = ctx;

    this.comp = ctx.createDynamicsCompressor();
    this.comp.threshold.value = -16;
    this.comp.knee.value = 14;
    this.comp.ratio.value = 4;
    this.comp.attack.value = 0.004;
    this.comp.release.value = 0.2;
    this.comp.connect(ctx.destination);
    this.master = ctx.createGain();
    this.master.gain.value = this.muted ? 0 : 0.55;
    this.master.connect(this.comp);

    // White noise (effects) and brown-ish noise (crowd body), 2 s each, looped.
    const len = ctx.sampleRate * 2;
    this.noise = ctx.createBuffer(1, len, ctx.sampleRate);
    this.brown = ctx.createBuffer(1, len, ctx.sampleRate);
    const w = this.noise.getChannelData(0), br = this.brown.getChannelData(0);
    let last = 0;
    for (let i = 0; i < len; i++) {
      const r = Math.random() * 2 - 1;
      w[i] = r;
      last = (last + 0.02 * r) / 1.02;
      br[i] = last * 3.5;
    }
    this._buildCrowd();
    if (ctx.state === 'suspended') ctx.resume().catch(() => {});
  }

  // ?mute skips synthesis entirely (no nodes are built), not just the output gain
  get ok() { return !this.muted && !!this.ctx && this.ctx.state === 'running'; }
  get announcer() { return this._announcer; }

  // ---------------------------------------------------------------- primitives
  env(node, t, a, peak, dur, dest = this.master) {
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(Math.max(0.0002, peak), t + a);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    node.connect(g); g.connect(dest);
    return g;
  }
  tone(type, f0, f1, dur, vol, a = 0.005, delay = 0) {
    if (!this.ok) return null;
    const t = this.ctx.currentTime + delay, o = this.ctx.createOscillator();
    o.type = type; o.frequency.setValueAtTime(f0, t);
    if (f1) o.frequency.exponentialRampToValueAtTime(f1, t + dur);
    this.env(o, t, a, vol, dur); o.start(t); o.stop(t + dur + 0.05);
    return o;
  }
  noiseBurst(type, freq, q, dur, vol, a = 0.005, delay = 0, buf = null) {
    if (!this.ok) return null;
    const t = this.ctx.currentTime + delay, s = this.ctx.createBufferSource(), f = this.ctx.createBiquadFilter();
    s.buffer = buf || this.noise; s.loop = true;
    s.playbackRate.value = 0.9 + Math.random() * 0.2;
    f.type = type; f.frequency.value = freq; f.Q.value = q;
    s.connect(f); this.env(f, t, a, vol, dur); s.start(t, Math.random()); s.stop(t + dur + 0.05);
    return f;
  }

  // ---------------------------------------------------------------- effects
  bounce(v = 1) {
    v = Math.max(0.05, Math.min(1, v));
    this.tone('sine', 160, 55, 0.13, 0.5 * v);
    this.noiseBurst('lowpass', 900, 1, 0.04, 0.25 * v);
    this.tone('sine', 420, 300, 0.05, 0.06 * v);
  }
  swish() {
    this.noiseBurst('bandpass', 3400, 0.8, 0.32, 0.32, 0.03);
    this.noiseBurst('highpass', 6000, 0.7, 0.18, 0.1, 0.02, 0.04);
  }
  rim(v = 1) {
    v = Math.max(0.1, Math.min(1, v));
    this.tone('triangle', 520, 480, 0.38, 0.25 * v);
    this.tone('sine', 1310, 1250, 0.28, 0.12 * v);
    this.tone('sine', 2230, 2190, 0.16, 0.05 * v);
    this.noiseBurst('highpass', 2500, 1, 0.06, 0.2 * v);
  }
  board() {
    this.tone('sine', 110, 70, 0.2, 0.5);
    this.noiseBurst('lowpass', 600, 1, 0.08, 0.3);
    this.tone('triangle', 240, 200, 0.12, 0.08);
  }
  buzzer() {
    this.tone('sawtooth', 196, 190, 1.2, 0.22, 0.02);
    this.tone('square', 98, 96, 1.2, 0.11, 0.02);
    this.tone('sawtooth', 294, 290, 1.2, 0.06, 0.02);
  }
  whistle() {
    const o = this.tone('sine', 2900, 2700, 0.45, 0.17, 0.01);
    if (o) {
      const l = this.ctx.createOscillator(), g = this.ctx.createGain();
      l.frequency.value = 28; g.gain.value = 140;
      l.connect(g); g.connect(o.frequency);
      l.start(); l.stop(this.ctx.currentTime + 0.5);
    }
    this.noiseBurst('bandpass', 2900, 4, 0.4, 0.04, 0.01);
  }
  cheer(intensity = 1) {
    const k = Math.max(0.1, Math.min(2, intensity));
    this.noiseBurst('bandpass', 1100, 0.6, 1.6 * k, 0.26 * k, 0.22);
    this.noiseBurst('bandpass', 2300, 0.8, 1.3 * k, 0.1 * k, 0.2);
    this.noiseBurst('bandpass', 520, 0.9, 1.8 * k, 0.16 * k, 0.3, 0, this.brown);
    // a few whistles / whoops from the stands on big moments
    if (k > 0.9 && this.ok) {
      const n = Math.round(k * 2);
      for (let i = 0; i < n; i++) {
        const f = 1400 + Math.random() * 1200;
        this.tone('sine', f, f * (1.25 + Math.random() * 0.3), 0.35, 0.025 * k, 0.04, 0.1 + Math.random() * 0.6);
      }
    }
    this._swell(0.6 * k, 1.4 + k);
  }
  swipe() { this.noiseBurst('bandpass', 1800, 2, 0.12, 0.12, 0.02); }
  // ---------------------------------------------------------------- Clean Release (Wave 2)
  // Ball leaves the fingertips: a short dry flick. `frac` = release time / ideal; the pitch drifts up a
  // little the later the release, so a rushed shot and a held one sound different without a "miss" cue.
  releaseTick(frac = 1) {
    if (!this.ok) return;
    const k = Math.max(0.6, Math.min(1.5, +frac || 1));
    this.noiseBurst('bandpass', 2600 + 900 * (k - 1), 3, 0.045, 0.09, 0.002);
    this.tone('triangle', 330 * k, 250 * k, 0.06, 0.05, 0.002);
  }
  // Splash Flash sound for a Pure release: a bright rising spark (fifth, then octave) over a soft
  // shimmer; our own sound, timed with the spark fan.
  splash() {
    if (!this.ok) return;
    this.tone('sine', 988, 1047, 0.14, 0.16, 0.004);
    this.tone('sine', 1480, 1568, 0.2, 0.13, 0.004, 0.055);
    this.tone('triangle', 1976, 2093, 0.26, 0.05, 0.004, 0.11);
    this.noiseBurst('highpass', 7000, 0.7, 0.3, 0.05, 0.02, 0.04);
  }
  perfect() { this.splash(); } // v2 name
  // A Burst charge spent: a short airy whoosh. The last one adds a low muted thump.
  burst() {
    if (!this.ok) return;
    this.noiseBurst('bandpass', 1200, 0.9, 0.18, 0.1, 0.03);
    this.noiseBurst('bandpass', 2400, 1.2, 0.12, 0.04, 0.02, 0.03);
  }
  burstEmpty() {
    if (!this.ok) return;
    this.burst();
    this.tone('sine', 120, 70, 0.16, 0.18, 0.004, 0.05);
  }
  squeak() { this.tone('sine', 1900 + Math.random() * 600, 2600 + Math.random() * 400, 0.07, 0.04); }
  ui() { this.tone('sine', 1250, 1100, 0.05, 0.05); }
  dunk() {
    if (!this.ok) return;
    this.tone('sine', 95, 38, 0.35, 0.7, 0.003);               // body / floor thud
    this.noiseBurst('lowpass', 420, 0.8, 0.14, 0.45);           // slam transient
    this.tone('triangle', 410, 380, 0.55, 0.28, 0.003, 0.01);   // rim ring
    this.tone('sine', 1030, 990, 0.45, 0.12, 0.003, 0.01);
    this.tone('sine', 1720, 1680, 0.3, 0.05, 0.003, 0.01);
    this.noiseBurst('bandpass', 2600, 1.2, 0.3, 0.18, 0.01, 0.03); // net rattle
    this.noiseBurst('bandpass', 180, 1.5, 0.5, 0.25, 0.01, 0.02);  // stanchion shake
    this.cheer(1.3);
  }

  // ---------------------------------------------------------------- crowd bed
  _buildCrowd() {
    const ctx = this.ctx;
    this.crowdGain = ctx.createGain();
    this.crowdGain.gain.value = 0.0001;
    this.crowdGain.connect(this.master);
    this.crowdTone = ctx.createBiquadFilter();
    this.crowdTone.type = 'lowpass';
    this.crowdTone.frequency.value = 1600;
    this.crowdTone.connect(this.crowdGain);

    const layer = (buf, type, f, q, vol, rate) => {
      const s = ctx.createBufferSource(); s.buffer = buf; s.loop = true; s.playbackRate.value = rate;
      const flt = ctx.createBiquadFilter(); flt.type = type; flt.frequency.value = f; flt.Q.value = q;
      const g = ctx.createGain(); g.gain.value = vol;
      s.connect(flt); flt.connect(g); g.connect(this.crowdTone);
      s.start(0, Math.random() * 1.5);
      return { s, flt, g };
    };
    // murmur body, vowel-ish formants, chatter
    this.crowdLayers = [
      layer(this.brown, 'bandpass', 380, 0.7, 0.9, 1),
      layer(this.noise, 'bandpass', 720, 2.2, 0.12, 0.97),
      layer(this.noise, 'bandpass', 1250, 2.8, 0.07, 1.03),
      layer(this.noise, 'bandpass', 2400, 1.5, 0.03, 1),
    ];
    // slow "walla" movement: two LFOs on layer gains / formant frequency
    const lfo = (f, depth, target) => {
      const o = ctx.createOscillator(), g = ctx.createGain();
      o.frequency.value = f; g.gain.value = depth; o.connect(g); g.connect(target); o.start();
    };
    lfo(0.21, 0.25, this.crowdLayers[0].g.gain);
    lfo(0.37, 0.05, this.crowdLayers[1].g.gain);
    lfo(0.13, 160, this.crowdLayers[1].flt.frequency);
    lfo(0.29, 220, this.crowdLayers[2].flt.frequency);
    this._swellAmt = 0;
    this._applyCrowd(0.5);
    // random micro-swells keep the bed alive
    const tick = () => {
      if (!this.ctx) return;
      if (this._crowdLevel > 0.05 && Math.random() < 0.45) this._swell(0.12 + Math.random() * 0.22, 0.8 + Math.random() * 1.6);
      this._timers[0] = setTimeout(tick, 1600 + Math.random() * 2600);
    };
    tick();
  }
  _applyCrowd(tc = 0.6) {
    if (!this.ctx || !this.crowdGain) return;
    const t = this.ctx.currentTime;
    const lvl = this._crowdLevel;
    const gain = lvl <= 0.001 ? 0.0001 : 0.32 * lvl * (1 + this._swellAmt);
    this.crowdGain.gain.cancelScheduledValues(t);
    this.crowdGain.gain.setTargetAtTime(gain, t, tc);
    this.crowdTone.frequency.cancelScheduledValues(t);
    this.crowdTone.frequency.setTargetAtTime(900 + 1700 * lvl + 1800 * this._swellAmt, t, tc);
  }
  _swell(amount, dur) {
    if (!this.ctx || !this.crowdGain) return;
    this._swellAmt = Math.min(1.5, this._swellAmt + amount);
    this._applyCrowd(0.12);
    clearTimeout(this._timers[1]);
    this._timers[1] = setTimeout(() => { this._swellAmt = 0; this._applyCrowd(0.9); }, dur * 1000);
  }
  crowdAmbience(level = 0.4) {
    const l = Math.max(0, Math.min(1, +level || 0));
    if (Math.abs(l - this._crowdLevel) < 0.005) return;
    this._crowdLevel = l;
    this._applyCrowd(0.8);
  }

  // ---------------------------------------------------------------- commentary
  _loadVoices() {
    const ss = globalThis.speechSynthesis;
    if (!ss) return;
    const pick = () => {
      const vs = ss.getVoices() || [];
      const en = vs.filter((v) => /^en[-_]/i.test(v.lang));
      this._voice =
        en.find((v) => /en[-_]US/i.test(v.lang) && /(Alex|Daniel|Aaron|Fred|Male|Guy|David)/i.test(v.name)) ||
        en.find((v) => /en[-_]US/i.test(v.lang) && v.localService) ||
        en.find((v) => /en[-_](GB|AU|US)/i.test(v.lang)) || en[0] || null;
    };
    try {
      pick();
      ss.addEventListener?.('voiceschanged', pick);
    } catch { /* ignore */ }
  }
  setAnnouncer(on) {
    this._announcer = !!on;
    if (!this._announcer) {
      try { globalThis.speechSynthesis?.cancel(); } catch { /* ignore */ }
      this._speaking = false;
    }
  }
  // Returns true when the line was actually queued. Drops lines while speaking unless interrupt.
  announce(text, opts = {}) {
    const ss = globalThis.speechSynthesis;
    const Utt = globalThis.SpeechSynthesisUtterance;
    if (!this._announcer || this.muted || !ss || !Utt || !text) return false;
    try {
      if ((ss.speaking || ss.pending || this._speaking) && !opts.interrupt) return false;
      if (opts.interrupt) ss.cancel();
      const u = new Utt(String(text));
      if (this._voice) u.voice = this._voice;
      u.lang = this._voice?.lang || 'en-US';
      u.rate = opts.rate ?? 1.08;
      u.pitch = opts.pitch ?? 0.95;
      u.volume = 1;
      u.onstart = () => { this._speaking = true; };
      u.onend = u.onerror = () => { this._speaking = false; };
      ss.speak(u);
      return true;
    } catch {
      return false;
    }
  }
}

export default Sfx;
