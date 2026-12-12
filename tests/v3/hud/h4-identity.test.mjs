// H-4: no NBA 2K terms, branding or look in the UI (V3_DESIGN §1), plus
//  - CA-8 colour lint: no timing-feedback colour with a hue in 75°-175° (greens and mints);
//  - CA-10: team presets, Booth lines and preset labels never name a real NBA team or city.
import { load, ROOT } from './_setup.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync, readdirSync } from 'node:fs';

const C = await load('shared/constants.js');
const read = (rel) => readFileSync(new URL(rel, ROOT), 'utf8');
const UI_FILES = [
  ...readdirSync(new URL('client/ui/', ROOT)).filter((f) => /\.(js|html)$/.test(f)).map((f) => `client/ui/${f}`),
  'client/style.css', 'client/index.html', 'client/audio.js',
];

// §1 forbidden list: trademarked feature names, brand names, named meter styles, 2K slang for a
// perfect release. Word-bounded and case-insensitive.
const FORBIDDEN = [
  /\b2k\d*\b/i, /\bnba\b/i, /\btake-?two\b/i, /\bvisual concepts\b/i,
  /\bpro[\s-]?stick\b/i, /\btakeover\b/i, /\bbadges?\b/i, /\bmy(career|team|player|gm|league|park|nba)\b/i, /\bmy (career|gm)\b/i,
  /\bpro ?play\b/i, /\brhythm shoot/i, /\bshot meter\b/i, /\bgreen (window|release|light|zone)\b/i,
  /\bgreened\b/i, /\bgreen!/i, /\bpill (center|meter)\b/i, /\bdial meter\b/i, /\bthe neighborhood\b/i,
  /\bvirtual currency\b/i, /\bvc\b/, /\bplayvision\b/i, /\bshot feedback: (excellent|good|bad)\b/i,
];

const NBA_CITIES = ['Atlanta', 'Boston', 'Brooklyn', 'Charlotte', 'Chicago', 'Cleveland', 'Dallas', 'Denver', 'Detroit', 'Golden State',
  'Houston', 'Indiana', 'Los Angeles', 'Memphis', 'Miami', 'Milwaukee', 'Minnesota', 'New Orleans', 'New York', 'Oklahoma City',
  'Orlando', 'Philadelphia', 'Phoenix', 'Portland', 'Sacramento', 'San Antonio', 'Toronto', 'Utah', 'Washington'];
const NBA_NICKS = ['Hawks', 'Celtics', 'Nets', 'Hornets', 'Bulls', 'Cavaliers', 'Cavs', 'Mavericks', 'Mavs', 'Nuggets', 'Pistons', 'Warriors',
  'Rockets', 'Pacers', 'Clippers', 'Lakers', 'Grizzlies', 'Heat', 'Bucks', 'Timberwolves', 'Wolves', 'Pelicans', 'Knicks', 'Thunder',
  'Magic', '76ers', 'Sixers', 'Suns', 'Trail Blazers', 'Blazers', 'Kings', 'Spurs', 'Raptors', 'Jazz', 'Wizards'];
const NBA_SHORT = ['ATL', 'BOS', 'BKN', 'CHA', 'CHI', 'CLE', 'DAL', 'DEN', 'DET', 'GSW', 'HOU', 'IND', 'LAC', 'LAL', 'MEM', 'MIA', 'MIL',
  'MIN', 'NOP', 'NYK', 'OKC', 'ORL', 'PHI', 'PHX', 'POR', 'SAC', 'SAS', 'TOR', 'UTA', 'WAS'];
const word = (w) => new RegExp(`\\b${w.replace(/\s+/g, '\\s+')}\\b`, 'i');

test('H-4 no 2K terms or branding in any UI file', () => {
  const hits = [];
  for (const f of UI_FILES) {
    const lines = read(f).split('\n');
    lines.forEach((ln, i) => { for (const re of FORBIDDEN) if (re.test(ln)) hits.push(`${f}:${i + 1} ${re} → ${ln.trim().slice(0, 100)}`); });
  }
  assert.deepEqual(hits, []);
});

test('H-4 / CA-10 team presets are fictional (no NBA city, nickname or tricode)', () => {
  const hits = [];
  for (const t of C.TEAMS) {
    for (const w of [...NBA_CITIES, ...NBA_NICKS]) for (const s of [t.city, t.name]) if (word(w).test(s)) hits.push(`${t.key}: ${s} ~ ${w}`);
    if (NBA_SHORT.includes(String(t.short).toUpperCase())) hits.push(`${t.key}: short ${t.short}`);
  }
  assert.deepEqual(hits, []);
});

test('H-4 / CA-10 Booth lines and lobby/preset labels never name a real franchise', () => {
  const files = ['client/ui/commentary.js', 'client/ui/lobby.js', 'client/ui/util.js', 'client/ui/panels.js', 'client/ui/hud.js'];
  const hits = [];
  // nicknames that are also ordinary words (Heat, Thunder, Magic, Jazz, Kings, Suns, Nets, Bulls, Bucks, Spurs, Rockets, Warriors,
  // Wolves) only count as a team when they follow a city or "the ... franchise" — so check city+nick pairs and the unambiguous ones
  const unambiguous = ['Celtics', 'Hornets', 'Cavaliers', 'Cavs', 'Mavericks', 'Mavs', 'Nuggets', 'Pistons', 'Pacers', 'Clippers', 'Lakers',
    'Grizzlies', 'Timberwolves', 'Pelicans', 'Knicks', '76ers', 'Sixers', 'Trail Blazers', 'Blazers', 'Raptors', 'Wizards', 'Hawks'];
  for (const f of files) {
    const txt = read(f);
    for (const w of unambiguous) if (word(w).test(txt)) hits.push(`${f}: ${w}`);
    for (const c of NBA_CITIES) if (word(c).test(txt)) hits.push(`${f}: ${c}`);
    if (/2k layout/i.test(txt)) hits.push(`${f}: "2K layout" preset label`);
  }
  assert.deepEqual(hits, []);
});

// ------------------------------------------------------------------ CA-8 colour lint
function rgbToHsl(r, g, b) {
  r /= 255; g /= 255; b /= 255;
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b), l = (mx + mn) / 2, d = mx - mn;
  if (d === 0) return { h: 0, s: 0, l };
  const s = l > 0.5 ? d / (2 - mx - mn) : d / (mx + mn);
  let h;
  if (mx === r) h = ((g - b) / d) % 6; else if (mx === g) h = (b - r) / d + 2; else h = (r - g) / d + 4;
  return { h: (h * 60 + 360) % 360, s, l };
}
function colours(text) {
  const out = [];
  const lines = text.split('\n');
  lines.forEach((ln, i) => {
    for (const m of ln.matchAll(/#([0-9a-f]{3}|[0-9a-f]{6})\b/gi)) {
      let h = m[1];
      if (h.length === 3) h = [...h].map((c) => c + c).join('');
      out.push({ line: i + 1, src: m[0], rgb: [0, 2, 4].map((k) => parseInt(h.slice(k, k + 2), 16)) });
    }
    for (const m of ln.matchAll(/rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/gi)) out.push({ line: i + 1, src: m[0], rgb: [+m[1], +m[2], +m[3]] });
    for (const m of ln.matchAll(/hsla?\(\s*(\d+)/gi)) out.push({ line: i + 1, src: m[0], hue: +m[1] });
  });
  return out;
}
const isGreen = (c) => {
  if (c.hue != null) return c.hue >= 75 && c.hue <= 175;
  const { h, s, l } = rgbToHsl(...c.rgb);
  return s >= 0.2 && l > 0.08 && l < 0.97 && h >= 75 && h <= 175; // greys and near-whites have no hue
};

test('H-4 / CA-8 no green or mint in the HUD, its stylesheet or CourtMarks timing colours', () => {
  const files = ['client/ui/hud.js', 'client/ui/util.js', 'client/ui/release.js', 'client/ui/panels.js', 'client/style.css'];
  if (existsSync(new URL('client/world/courtmarks.js', ROOT))) files.push('client/world/courtmarks.js'); // G's file, read only
  const hits = [];
  for (const f of files) for (const c of colours(read(f))) if (isGreen(c)) hits.push(`${f}:${c.line} ${c.src}`);
  assert.deepEqual(hits, []);
});

test('H-4 / CA-8 the Pure grade uses white-gold with an amber edge', () => {
  const css = read('client/style.css');
  const rule = /\.hl-grade\.pure\s*\{([^}]*)\}/.exec(css);
  assert.ok(rule, '.hl-grade.pure rule exists');
  assert.match(rule[1], /#fff1c2/i);
  assert.match(rule[1], /255\s*,\s*194\s*,\s*61|#ffc23d/i);
});
