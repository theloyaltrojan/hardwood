// Live canvas displays inside the arena: jumbotron, ribbon board, scorer's table LED, shot clocks.
// All text and layouts are original.
import * as THREE from 'three';
import { fmtClock, teamOf } from './util.js';

const FONT = '"Barlow Condensed", "Arial Narrow", "Roboto Condensed", "Helvetica Neue", Arial, sans-serif';

function makeCanvas(w, h) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.flipY = false; // glTF UV convention (v = 0 at the top of the image)
  tex.anisotropy = 4;
  return { c, g: c.getContext('2d'), tex };
}

const quarterLabel = (q) => (q > 4 ? (q === 5 ? 'OT' : `${q - 4}OT`) : ['1ST', '2ND', '3RD', '4TH'][q - 1] || `Q${q}`);

// LED-panel look: draw a faint pixel grid on top of content.
function ledGrid(g, w, h, step) {
  g.fillStyle = 'rgba(0,0,0,0.28)';
  for (let x = 0; x < w; x += step) g.fillRect(x, 0, 1, h);
  for (let y = 0; y < h; y += step) g.fillRect(0, y, w, 1);
}

export class Jumbotron {
  constructor() {
    Object.assign(this, makeCanvas(1024, 576));
    this.key = '';
    this.lastScorer = null; // { name, number, pts, team }
    this.replay = false;
    this.flash = 0;
  }
  draw(s, teams, now) {
    if (!s) return;
    const blink = Math.floor(now / 450) % 2;
    const key = `${s.s[0]}|${s.s[1]}|${s.q}|${Math.floor((s.c || 0) * (s.c < 60 ? 10 : 1))}|${Math.ceil(s.sc || 0)}|${s.ph}|${this.replay}|${blink}|${this.lastScorer ? this.lastScorer.name + this.lastScorer.pts : ''}|${this.flash > 0 ? Math.floor(now / 160) % 2 : 'n'}`;
    if (key === this.key) return;
    this.key = key;
    const g = this.g, W = 1024, H = 576;
    const home = teamOf(teams[0]), away = teamOf(teams[1]);
    const bg = g.createLinearGradient(0, 0, 0, H);
    bg.addColorStop(0, '#0a0f1c'); bg.addColorStop(1, '#03050a');
    g.fillStyle = bg; g.fillRect(0, 0, W, H);
    g.textAlign = 'center'; g.textBaseline = 'middle';
    if (this.replay) {
      g.fillStyle = home.primary; g.fillRect(0, 0, W, 18);
      g.fillStyle = away.primary; g.fillRect(0, H - 18, W, 18);
      g.fillStyle = '#ffffff'; g.font = `800 132px ${FONT}`;
      g.fillText('INSTANT', W / 2, 210); g.fillText('REPLAY', W / 2, 350);
      if (blink) { g.fillStyle = '#ef4444'; g.beginPath(); g.arc(120, 90, 22, 0, Math.PI * 2); g.fill(); }
      g.font = `700 40px ${FONT}`; g.fillStyle = '#cbd5e1';
      g.fillText(`${home.short} ${s.s[0]}  ·  ${away.short} ${s.s[1]}`, W / 2, 470);
    } else {
      // team panels
      const panel = (x, t, score) => {
        g.fillStyle = t.primary; g.fillRect(x, 40, 380, 300);
        g.fillStyle = 'rgba(0,0,0,0.35)'; g.fillRect(x, 260, 380, 80);
        g.fillStyle = t.secondary; g.fillRect(x, 40, 380, 10);
        g.fillStyle = '#fff'; g.font = `800 64px ${FONT}`; g.fillText(t.short, x + 190, 100);
        g.font = `800 170px ${FONT}`; g.fillText(String(score), x + 190, 200);
        g.font = `600 34px ${FONT}`; g.fillText(String(t.name || "").toUpperCase(), x + 190, 300);
      };
      const flashOn = this.flash > 0 && Math.floor(now / 160) % 2;
      panel(30, home, s.s[0]);
      panel(614, away, s.s[1]);
      if (flashOn) { g.fillStyle = 'rgba(255,255,255,0.25)'; g.fillRect(0, 0, W, H); }
      g.fillStyle = '#111827'; g.fillRect(420, 60, 184, 260);
      g.fillStyle = '#fbbf24'; g.font = `700 44px ${FONT}`; g.fillText(quarterLabel(s.q), 512, 110);
      g.fillStyle = '#fff'; g.font = `800 64px ${FONT}`; g.fillText(fmtClock(s.c), 512, 185);
      g.fillStyle = s.sc < 5 ? '#ef4444' : '#f97316'; g.font = `800 58px ${FONT}`;
      g.fillText(s.ph === 'play' ? String(Math.ceil(s.sc || 0)) : '--', 512, 270);
      // bottom band: last basket / phase
      g.fillStyle = '#0f172a'; g.fillRect(30, 370, 964, 170);
      g.textAlign = 'left'; g.fillStyle = '#94a3b8'; g.font = `600 30px ${FONT}`;
      let line1 = 'HARDWOOD HEAT LIVE', line2 = '';
      if (s.ph === 'pregame') { line1 = 'TIP-OFF'; line2 = 'STARTING LINEUPS'; }
      else if (s.ph === 'break') { line1 = 'END OF PERIOD'; line2 = `${home.short} ${s.s[0]} — ${away.short} ${s.s[1]}`; }
      else if (s.ph === 'final') { line1 = 'FINAL'; line2 = s.s[0] === s.s[1] ? 'ALL SQUARE' : `${String((s.s[0] > s.s[1] ? home : away).name || "").toUpperCase()} WIN`; }
      else if (s.ph === 'ft') { line1 = 'FREE THROWS'; line2 = this.lastScorer ? `LAST BASKET  #${this.lastScorer.number} ${this.lastScorer.name.toUpperCase()}` : ''; }
      else if (this.lastScorer) { line1 = 'LAST BASKET'; line2 = `#${this.lastScorer.number}  ${this.lastScorer.name.toUpperCase()}  ·  ${this.lastScorer.pts} PTS`; }
      g.fillText(line1, 60, 410);
      g.fillStyle = '#ffffff'; g.font = `800 60px ${FONT}`; g.fillText(line2, 60, 475);
      if (this.lastScorer) { g.fillStyle = teamOf(teams[this.lastScorer.team]).primary; g.fillRect(30, 370, 12, 170); }
      g.textAlign = 'center';
    }
    ledGrid(g, W, H, 4);
    this.tex.needsUpdate = true;
  }
}

const RIBBON_MSGS = ['HARDWOOD HEAT', 'MAKE SOME NOISE', 'EVERY POSSESSION COUNTS', 'HOME OF THE HARDWOOD', 'ON YOUR FEET'];

export class RibbonBoard {
  constructor(w = 2048, h = 96) {
    Object.assign(this, makeCanvas(w, h));
    this.tex.wrapS = THREE.RepeatWrapping;
    this.W = w; this.H = h;
    this.key = '';
    this.flash = 0; this.flashTeam = 0; this.flashText = '';
    this.scroll = 0;
  }
  draw(s, teams, now, offense) {
    if (!s) return;
    const home = teamOf(teams[0]), away = teamOf(teams[1]);
    const flashing = this.flash > 0;
    const phase = flashing ? Math.floor(now / 140) % 2 : 0;
    const key = `${s.s[0]}|${s.s[1]}|${flashing}|${phase}|${offense}|${s.ph}|${teams[0]}|${teams[1]}`;
    if (key === this.key) return;
    this.key = key;
    const g = this.g, W = this.W, H = this.H;
    g.textBaseline = 'middle'; g.textAlign = 'center';
    if (flashing) {
      const t = teamOf(teams[this.flashTeam]);
      g.fillStyle = phase ? t.primary : t.secondary; g.fillRect(0, 0, W, H);
      g.fillStyle = phase ? t.secondary : t.primary;
      g.font = `800 ${Math.round(H * 0.72)}px ${FONT}`;
      for (let i = 0; i < 4; i++) g.fillText(this.flashText, W * (i + 0.5) / 4, H / 2 + 2);
    } else {
      g.fillStyle = '#05070c'; g.fillRect(0, 0, W, H);
      const blocks = [
        { text: 'HARDWOOD HEAT', bg: '#111827', fg: '#ff7a1a' },
        { text: `${String(home.city || "").toUpperCase()} ${String(home.name || "").toUpperCase()}`, bg: home.primary, fg: home.secondary },
        { text: `${home.short} ${s.s[0]}  ${away.short} ${s.s[1]}`, bg: '#0b1220', fg: '#fde68a' },
        { text: offense === 1 && s.ph === 'play' ? 'DE-FENSE!' : RIBBON_MSGS[(s.s[0] + s.s[1]) % RIBBON_MSGS.length], bg: '#1f2937', fg: '#ffffff' },
        { text: `${String(away.city || "").toUpperCase()} ${String(away.name || "").toUpperCase()}`, bg: away.primary, fg: away.secondary },
        { text: RIBBON_MSGS[(s.s[0] * 3 + s.s[1] + 1) % RIBBON_MSGS.length], bg: '#111827', fg: '#38bdf8' },
      ];
      const bw = W / blocks.length;
      blocks.forEach((b, i) => {
        g.fillStyle = b.bg; g.fillRect(i * bw, 0, bw, H);
        g.fillStyle = 'rgba(255,255,255,0.08)'; g.fillRect(i * bw, 0, bw, H * 0.12);
        g.fillStyle = b.fg;
        let size = Math.round(H * 0.6);
        g.font = `800 ${size}px ${FONT}`;
        while (g.measureText(b.text).width > bw * 0.9 && size > 10) { size -= 2; g.font = `800 ${size}px ${FONT}`; }
        g.fillText(b.text, i * bw + bw / 2, H / 2 + 2);
      });
    }
    ledGrid(this.g, W, H, 3);
    this.tex.needsUpdate = true;
  }
  update(dt, speed = 0.018) {
    if (this.flash > 0) this.flash -= dt;
    this.scroll = (this.scroll + dt * speed) % 1;
    this.tex.offset.x = this.flash > 0 ? 0 : this.scroll;
  }
  trigger(team, text) { this.flash = 2.6; this.flashTeam = team; this.flashText = text; }
}

export class ShotClockFace {
  constructor() {
    Object.assign(this, makeCanvas(256, 256));
    this.key = '';
  }
  draw(s) {
    if (!s) return;
    const live = s.ph === 'play';
    const sc = Math.max(0, s.sc || 0);
    const main = live ? (sc < 5 ? sc.toFixed(1) : String(Math.ceil(sc))) : '';
    const key = `${main}|${fmtClock(s.c)}|${s.ph}`;
    if (key === this.key) return;
    this.key = key;
    const g = this.g;
    g.fillStyle = '#020203'; g.fillRect(0, 0, 256, 256);
    g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillStyle = sc < 5 && live ? '#ff2a1a' : '#ff4d1f';
    g.font = `800 ${main.length > 2 ? 120 : 150}px ${FONT}`;
    g.fillText(main, 128, 100);
    g.fillStyle = '#ffb020'; g.font = `700 56px ${FONT}`;
    g.fillText(fmtClock(s.c), 128, 210);
    ledGrid(g, 256, 256, 4);
    this.tex.needsUpdate = true;
  }
}

// ---------------------------------------------------------------------------------------------
// Courtside LED ad ribbon (Wave 2): the stanchion-level LED band on the lower-bowl front wall
// (arena.glb material WallLED, 4096×128 page, u repeats around the bowl). Every brand, wordmark
// and line below is fictional and original to Hardwood Heat; the marks are simple procedural
// shapes. Sets rotate every ADS_HOLD seconds with a short vertical wipe; a score takes the whole
// ribbon over in the scoring team's colours, like the upper ribbon.
// ---------------------------------------------------------------------------------------------
export const AD_BRANDS = Object.freeze([
  { name: 'TIDEVANE', line: 'SPARKLING WATER · STAY SHARP', bg: '#0b1d3a', fg: '#5ec8f2', mark: 'wave' },
  { name: 'QUILLSTONE', line: 'SAVINGS & TRUST', bg: '#0c0c0e', fg: '#e8b44a', mark: 'diamond' },
  { name: 'HALVORA AIR', line: 'FLY THE LANE', bg: '#123f8c', fg: '#ffffff', mark: 'wing' },
  { name: 'EMBERLYN', line: 'COURT SHOES · BUILT FOR THE CLOCK', bg: '#17181c', fg: '#ff6a1a', mark: 'chevron' },
  { name: 'ZENTROA', line: 'MOBILE · ALWAYS ON', bg: '#b0186a', fg: '#ffffff', mark: 'arcs' },
  { name: 'BRIGHTMOOR', line: 'HOME & AUTO COVER', bg: '#4b2a86', fg: '#f4f1ff', mark: 'sun' },
  { name: 'KORVELLE', line: 'ELECTRIC TOURING', bg: '#101317', fg: '#d9dde3', mark: 'bars' },
  { name: 'HARDWOOD HEAT', line: 'EVERY POSSESSION COUNTS', bg: '#111827', fg: '#ff7a1a', mark: 'ring' },
]);
export const ADS_HOLD = 8;      // seconds per set (ESTIMATED)
export const ADS_WIPE = 0.45;   // wipe duration, s
const ADS_PANELS = 6;           // panels per 4096 px page (≈ 5.9 m each on the bowl wall)

// faint LED pitch (VIS §3.7 LED cleanup: alpha 0.07, step ≥ 4 px; no moiré at distance)
function ledPitch(g, w, h, step = 4, alpha = 0.07) {
  g.fillStyle = `rgba(0,0,0,${alpha})`;
  for (let x = 0; x < w; x += step) g.fillRect(x, 0, 1, h);
  for (let y = 0; y < h; y += step) g.fillRect(0, y, w, 1);
}

function drawMark(g, kind, cx, cy, r, fg) {
  g.save();
  g.fillStyle = fg; g.strokeStyle = fg; g.lineWidth = Math.max(2, r * 0.18); g.lineCap = 'round';
  g.beginPath();
  switch (kind) {
    case 'wave':
      for (let k = -1; k <= 1; k++) {
        g.moveTo(cx - r, cy + k * r * 0.45);
        g.bezierCurveTo(cx - r * 0.4, cy + k * r * 0.45 - r * 0.35, cx + r * 0.1, cy + k * r * 0.45 + r * 0.35, cx + r, cy + k * r * 0.45);
      }
      g.stroke(); break;
    case 'diamond':
      g.moveTo(cx, cy - r); g.lineTo(cx + r * 0.75, cy); g.lineTo(cx, cy + r); g.lineTo(cx - r * 0.75, cy); g.closePath(); g.fill(); break;
    case 'wing':
      g.moveTo(cx - r, cy + r * 0.55); g.lineTo(cx + r, cy - r * 0.65); g.lineTo(cx + r * 0.15, cy + r * 0.55); g.closePath(); g.fill(); break;
    case 'chevron':
      g.moveTo(cx - r, cy - r * 0.7); g.lineTo(cx, cy + r * 0.2); g.lineTo(cx + r, cy - r * 0.7);
      g.moveTo(cx - r, cy); g.lineTo(cx, cy + r * 0.9); g.lineTo(cx + r, cy); g.stroke(); break;
    case 'arcs':
      for (let k = 1; k <= 3; k++) { g.moveTo(cx + (r * k) / 3, cy); g.arc(cx - r * 0.5, cy, (r * k) / 2.2, -0.9, 0.9); }
      g.stroke(); break;
    case 'sun':
      g.arc(cx, cy + r * 0.45, r * 0.62, Math.PI, 0); g.fill();
      g.beginPath();
      for (let k = 0; k < 5; k++) { const a = Math.PI + (k + 0.5) * (Math.PI / 5); g.moveTo(cx + Math.cos(a) * r * 0.8, cy + r * 0.45 + Math.sin(a) * r * 0.8); g.lineTo(cx + Math.cos(a) * r * 1.05, cy + r * 0.45 + Math.sin(a) * r * 1.05); }
      g.stroke(); break;
    case 'bars':
      for (let k = 0; k < 3; k++) g.fillRect(cx - r + k * r * 0.72, cy - r * 0.8 + k * r * 0.3, r * 0.42, r * 1.6 - k * r * 0.3);
      break;
    default:
      g.arc(cx, cy, r * 0.8, 0, Math.PI * 2); g.stroke(); break;
  }
  g.restore();
}

export class AdRibbon {
  constructor(w = 4096, h = 128) {
    Object.assign(this, makeCanvas(w, h));
    this.tex.wrapS = THREE.RepeatWrapping;
    this.tex.anisotropy = 8;
    this.W = w; this.H = h;
    this.set = 0; this.t = 0;          // current set index, seconds into it
    this.flash = 0; this.flashTeam = 0; this.flashText = '';
    this.key = '';
    this.panel = document.createElement('canvas');
    this.panel.width = Math.ceil(w / ADS_PANELS); this.panel.height = h;
    this.pg = this.panel.getContext('2d');
  }
  // brand shown in panel i of set k: consecutive sets shift by 2 so neighbours change together
  brandAt(k, i) { return AD_BRANDS[(k * 2 + i * 3) % AD_BRANDS.length]; }
  drawPanel(b) {
    const g = this.pg, w = this.panel.width, h = this.H;
    g.fillStyle = b.bg; g.fillRect(0, 0, w, h);
    g.fillStyle = 'rgba(255,255,255,0.06)'; g.fillRect(0, 0, w, h * 0.1);
    g.fillStyle = 'rgba(0,0,0,0.35)'; g.fillRect(w - 3, 0, 3, h);
    const r = h * 0.28;
    drawMark(g, b.mark, h * 0.55, h * 0.5, r, b.fg);
    g.textAlign = 'left'; g.textBaseline = 'alphabetic'; g.fillStyle = b.fg;
    let size = Math.round(h * 0.5);
    g.font = `800 ${size}px ${FONT}`;
    const x0 = h * 1.05, maxW = w - x0 - h * 0.25;
    while (g.measureText(b.name).width > maxW && size > 12) { size -= 2; g.font = `800 ${size}px ${FONT}`; }
    g.fillText(b.name, x0, h * 0.62);
    g.globalAlpha = 0.78;
    let ls = Math.round(h * 0.17);
    g.font = `600 ${ls}px ${FONT}`;
    while (g.measureText(b.line).width > maxW && ls > 8) { ls -= 1; g.font = `600 ${ls}px ${FONT}`; }
    g.fillText(b.line, x0, h * 0.86);
    g.globalAlpha = 1;
    return this.panel;
  }
  drawSet(k, y0) {
    const pw = this.W / ADS_PANELS;
    for (let i = 0; i < ADS_PANELS; i++) this.g.drawImage(this.drawPanel(this.brandAt(k, i)), Math.round(i * pw), y0);
  }
  update(dt) {
    if (this.flash > 0) this.flash -= dt;
    this.t += dt;
    if (this.t >= ADS_HOLD) { this.t -= ADS_HOLD; this.set = (this.set + 1) % AD_BRANDS.length; }
  }
  draw(teams, now) {
    const g = this.g, W = this.W, H = this.H;
    const flashing = this.flash > 0;
    const phase = flashing ? Math.floor(now / 140) % 2 : 0;
    // wipe: the new set slides up over the old one during the first ADS_WIPE seconds of a set
    const p = !flashing && this.t < ADS_WIPE ? this.t / ADS_WIPE : 1;
    const step = p < 1 ? Math.floor(p * 16) : 16;
    const key = flashing ? `f|${phase}|${this.flashTeam}|${this.flashText}|${teams[0]}|${teams[1]}` : `s|${this.set}|${step}`;
    if (key === this.key) return false;
    this.key = key;
    if (flashing) {
      const t = teamOf(teams[this.flashTeam]);
      g.fillStyle = phase ? t.primary : t.secondary; g.fillRect(0, 0, W, H);
      g.fillStyle = phase ? t.secondary : t.primary;
      g.textAlign = 'center'; g.textBaseline = 'middle';
      g.font = `800 ${Math.round(H * 0.72)}px ${FONT}`;
      for (let i = 0; i < ADS_PANELS; i++) g.fillText(this.flashText, W * (i + 0.5) / ADS_PANELS, H / 2 + 2);
    } else if (step >= 16) {
      this.drawSet(this.set, 0);
    } else {
      const e = 1 - Math.pow(1 - step / 16, 3);
      const y = Math.round(H * (1 - e));
      g.save(); g.beginPath(); g.rect(0, 0, W, y); g.clip();
      this.drawSet((this.set + AD_BRANDS.length - 1) % AD_BRANDS.length, y - H);
      g.restore();
      g.save(); g.beginPath(); g.rect(0, y, W, H - y); g.clip();
      this.drawSet(this.set, y);
      g.restore();
      g.fillStyle = 'rgba(255,255,255,0.85)'; g.fillRect(0, y - 2, W, 3);
    }
    ledPitch(g, W, H);
    this.tex.needsUpdate = true;
    return true;
  }
  trigger(team, text) { this.flash = 2.6; this.flashTeam = team; this.flashText = text; this.key = ''; }
}
