// C-1: no Math.random anywhere under server/sim — every draw goes through the room's seeded g.rng.
// Scans every .js file (comments stripped, so a mention in prose doesn't count) for Math.random,
// including indirect forms (Math['random'], destructuring `{ random } = Math`).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SIM = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../server/sim');

function files(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? files(path.join(dir, e.name)) : e.name.endsWith('.js') || e.name.endsWith('.mjs') ? [path.join(dir, e.name)] : []);
}

// Drop // and /* */ comments outside string literals.
function stripComments(src) {
  let out = '', i = 0, q = null;
  while (i < src.length) {
    const c = src[i], n = src[i + 1];
    if (q) { out += c; if (c === '\\') { out += n ?? ''; i += 2; continue; } if (c === q) q = null; i++; continue; }
    if (c === '"' || c === "'" || c === '`') { q = c; out += c; i++; continue; }
    if (c === '/' && n === '/') { while (i < src.length && src[i] !== '\n') i++; continue; }
    if (c === '/' && n === '*') { i = src.indexOf('*/', i + 2); i = i < 0 ? src.length : i + 2; continue; }
    out += c; i++;
  }
  return out;
}

const BAD = [/Math\s*\.\s*random/, /Math\s*\[\s*['"`]random['"`]\s*\]/, /\{[^}]*\brandom\b[^}]*\}\s*=\s*Math\b/, /crypto\s*\.\s*(getRandomValues|randomInt|randomBytes)/];

test('C-1: no Math.random (or other unseeded randomness) under server/sim', () => {
  const list = files(SIM);
  assert.ok(list.length >= 9, `expected the 9 resolver modules, found ${list.length}`);
  const hits = [];
  for (const f of list) {
    const code = stripComments(fs.readFileSync(f, 'utf8'));
    code.split('\n').forEach((line, i) => { for (const re of BAD) if (re.test(line)) hits.push(`${path.relative(SIM, f)}:${i + 1}: ${line.trim()}`); });
  }
  assert.deepStrictEqual(hits, [], 'unseeded randomness in server/sim:\n' + hits.join('\n'));
});

test('C-1 self-check: the scanner catches the forms it claims to', () => {
  const probe = ['const a = Math.random();', "const b = Math['random']();", 'const { random } = Math;', 'crypto.randomInt(4)'];
  for (const line of probe) assert.ok(BAD.some((re) => re.test(stripComments(line))), line);
  assert.ok(!BAD.some((re) => re.test(stripComments('// Math.random is banned here'))), 'comments are ignored');
});
