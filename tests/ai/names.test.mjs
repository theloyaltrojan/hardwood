// CA-10: generated player names are fictional. 10,000 synthesized names (plus every roster name)
// are checked against a bundled denylist of the 30 league cities and club nicknames; if the user
// supplies tests/ai/realnames.txt (one real player name per line), no generated name may match one.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { synthName, mulberry32, generateRoster } from '../../server/roster.js';
import { TEAMS } from '../../shared/constants.js';

// The 30 franchises: city/region words and nicknames (lower-case).
const CITIES = [
  'atlanta', 'boston', 'brooklyn', 'charlotte', 'chicago', 'cleveland', 'dallas', 'denver', 'detroit', 'golden state',
  'houston', 'indiana', 'los angeles', 'la', 'memphis', 'miami', 'milwaukee', 'minnesota', 'new orleans', 'new york',
  'oklahoma city', 'orlando', 'philadelphia', 'phoenix', 'portland', 'sacramento', 'san antonio', 'toronto', 'utah', 'washington',
];
const NICKS = [
  'hawks', 'celtics', 'nets', 'hornets', 'bulls', 'cavaliers', 'mavericks', 'nuggets', 'pistons', 'warriors',
  'rockets', 'pacers', 'clippers', 'lakers', 'grizzlies', 'heat', 'bucks', 'timberwolves', 'pelicans', 'knicks',
  'thunder', 'magic', '76ers', 'suns', 'trail blazers', 'kings', 'spurs', 'raptors', 'jazz', 'wizards',
];
// Singular stems catch "Hawk", "Laker" etc. inside a word; short stems (< 4 letters) must match a whole word.
const stem = (w) => (w.endsWith('ies') ? w.slice(0, -3) : w.endsWith('s') ? w.slice(0, -1) : w);
// generic words inside multi-word city names ("Oklahoma City", "New York") are not distinctive alone
const GENERIC = new Set(['new', 'city', 'state', 'san', 'los', 'trail']);
const DENY_WORDS = new Set([...CITIES, ...NICKS].flatMap((x) => x.split(' ')).filter((w) => w.length >= 2 && !GENERIC.has(w)));
const DENY_STEMS = [...new Set([...CITIES, ...NICKS].flatMap((x) => x.split(' ')).filter((w) => !GENERIC.has(w)).map(stem))].filter((s) => s.length >= 4);
const DENY_PHRASES = [...CITIES, ...NICKS].filter((x) => x.includes(' '));

function violates(name) {
  const low = name.toLowerCase();
  for (const ph of DENY_PHRASES) if (low.includes(ph)) return ph;
  for (const w of low.split(/[\s-]+/)) {
    if (DENY_WORDS.has(w) || DENY_WORDS.has(stem(w))) return w;
    for (const s of DENY_STEMS) if (w.includes(s)) return s;
  }
  return null;
}

const names = [];
const rng = mulberry32(0xca10);
for (let i = 0; i < 10000; i++) names.push(synthName(rng));
for (let t = 0; t < TEAMS.length; t++) for (const p of generateRoster(t)) names.push(p.name);

test('CA-10: 10,000 synthesized names avoid every league city and nickname', () => {
  const bad = [];
  for (const n of names) { const v = violates(n); if (v) bad.push(`${n} (${v})`); }
  console.log(`  ${names.length} names checked, ${new Set(names).size} distinct, e.g. ${names.slice(0, 6).join(', ')}`);
  assert.deepEqual(bad.slice(0, 20), []);
});

test('CA-10: names are well formed (two capitalised words, letters only, sane length)', () => {
  for (const n of names) {
    assert.match(n, /^[A-Z][a-z]{2,10} [A-Z][a-z]{2,10}$/, n);
  }
  assert.ok(new Set(names).size > 9500, 'synthesis is varied');
});

test('CA-10: no generated name matches a user-supplied real-player list (tests/ai/realnames.txt)', (t) => {
  const file = fileURLToPath(new URL('./realnames.txt', import.meta.url));
  if (!existsSync(file)) { t.diagnostic('tests/ai/realnames.txt not supplied: real-name check skipped'); return; }
  const real = new Set(readFileSync(file, 'utf8').split(/\r?\n/).map((l) => l.trim().toLowerCase().replace(/\s+/g, ' ')).filter(Boolean));
  const hits = names.filter((n) => real.has(n.toLowerCase()));
  assert.deepEqual(hits, []);
});

test('CA-10: franchise names in shared/constants.js avoid the league list too', () => {
  for (const tm of TEAMS) for (const s of [tm.city, tm.name]) assert.equal(violates(s), null, `${tm.key}: ${s}`);
});
