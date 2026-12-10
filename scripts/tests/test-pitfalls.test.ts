// maint android-e2e-speed §6 (owner 10 Dec 2026; sdlc/maint/android-e2e-speed.md): cheap static checks for test-writing
// pitfalls that cost CI rounds in 04/05. Tester-owned; no builder work. Each check is a pure function
// scan(text, path) → findings, used twice: on fixtures under __fixtures__/pitfalls/ (`.txt` suffixes so jest, ESLint,
// tsc and Maestro never pick them up; every bad line carries a trailing `// EXPECT` / `# EXPECT` marker and the
// findings must be exactly the marked lines) and on the real tree (0 findings for (a) and (b); (c) is a ratchet).
// (a) un-awaited RNTL `unmount()` in apps/mobile tests and test-utils.
// (b) Maestro YAML line with `${…}` and a regex quantifier `{n}` / `{n,}` / `{n,m}` (Maestro evaluates `${…}` as JS
//     and the quantifier braces break it). JS under .maestro/scripts/ is out of scope.
// (c) `JSON.stringify(<x>.toJSON())` without a replacer (cycles in RNTL trees). Owner decision 10 Dec: option R,
//     ratchet — a file may not exceed its count in tojson-baseline.json, and a file not in the baseline may have none.
// Escape for (a)/(b): trailing `pitfall-ok: <reason of at least 10 chars>` comment. No (c) escape: use a replacer.
// These checks are green on arrival on today's tree; their non-vacuity is proven by the fixture cases.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';
import path from 'node:path';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, '..', '..');
const fx = path.join(here, '__fixtures__', 'pitfalls');

type Finding = { path: string; line: number; text: string };

const OK_REASON_SLASH = /\/\/\s*pitfall-ok:\s*(.*)$/;
const OK_REASON_HASH = /#\s*pitfall-ok:\s*(.*)$/;
const okEscape = (line: string, re: RegExp) => {
  const m = re.exec(line);
  return m !== null && m[1].trim().length >= 10;
};

// (a) Un-awaited RNTL unmount().
// Design regex, plus `(?!\s*:)`: a TS signature with a return type (`unmount(): Promise<void>`) is a declaration,
// not a call (tester's reading, recorded in the T1 handoff).
const UNMOUNT_CALL = /(?<![\w$])((?:[A-Za-z_$][\w$]*\s*\.\s*)*)unmount\s*\(\s*\)(?!\s*\{)(?!\s*:)/g;
function scanUnmount(text: string, file: string): Finding[] {
  const out: Finding[] = [];
  const lines = text.split('\n');
  let prevNonBlank = '';
  lines.forEach((raw, i) => {
    const trimmed = raw.trim();
    const prev = prevNonBlank;
    if (trimmed !== '') prevNonBlank = trimmed;
    if (trimmed.startsWith('//') || trimmed.startsWith('*') || trimmed.startsWith('/*')) return;
    if (okEscape(raw, OK_REASON_SLASH)) return;
    const code = raw.replace(/\s\/\/.*$/, '');
    for (const m of code.matchAll(UNMOUNT_CALL)) {
      const before = code.slice(0, m.index);
      if (/\bawait\s+$/.test(before)) continue;
      if (/\bawait$/.test(prev)) continue;
      if (/\bfunction\s+$/.test(before)) continue;
      out.push({ path: file, line: i + 1, text: trimmed });
    }
  });
  return out;
}

// (b) Maestro `${…}` and a regex quantifier on one line.
function scanMaestro(text: string, file: string): Finding[] {
  const out: Finding[] = [];
  text.split('\n').forEach((raw, i) => {
    const trimmed = raw.trim();
    if (trimmed.startsWith('#')) return;
    if (!/\$\{[^}]*\}/.test(raw)) return;
    if (okEscape(raw, OK_REASON_HASH)) return;
    const rest = raw.replace(/\$\{[^}]*\}/g, '');
    if (/\{\d+(?:,\d*)?\}/.test(rest)) out.push({ path: file, line: i + 1, text: trimmed });
  });
  return out;
}

// (c) JSON.stringify(<x>.toJSON()) without a replacer.
const BARE_TOJSON = /JSON\.stringify\(\s*[\w$.]*\.toJSON\(\)\s*\)/g;
function scanToJson(text: string, file: string): Finding[] {
  const out: Finding[] = [];
  text.split('\n').forEach((raw, i) => {
    const n = raw.match(BARE_TOJSON)?.length ?? 0;
    for (let k = 0; k < n; k++) out.push({ path: file, line: i + 1, text: raw.trim() });
  });
  return out;
}

function ratchet(counts: Record<string, number>, baseline: Record<string, number>): string[] {
  const bad: string[] = [];
  for (const [file, n] of Object.entries(counts)) {
    const allowed = baseline[file] ?? 0;
    if (n > allowed) bad.push(`${file}: ${n} bare JSON.stringify(x.toJSON()) (baseline ${allowed})`);
  }
  return bad;
}

const fixture = (name: string) => fs.readFileSync(path.join(fx, name), 'utf8');
const expectedLines = (text: string) =>
  text
    .split('\n')
    .map((l, i) => (/(\/\/|#) EXPECT\s*$/.test(l) ? i + 1 : 0))
    .filter((n) => n > 0);
const linesOf = (f: Finding[]) => f.map((x) => x.line);

const gitFiles = (...specs: string[]) =>
  execFileSync('git', ['ls-files', '-z', '--', ...specs], { cwd: root, encoding: 'utf8' })
    .split('\0')
    .filter(Boolean);
const mobileTestFiles = () =>
  gitFiles(':(glob)apps/mobile/**/*.test.ts', ':(glob)apps/mobile/**/*.test.tsx', ':(glob)apps/mobile/**/test-utils/**');
const flowFiles = () => gitFiles(':(glob)apps/mobile/.maestro/**/*.yaml');
const read = (rel: string) => fs.readFileSync(path.join(root, rel), 'utf8');
const show = (f: Finding[]) => f.map((x) => `${x.path}:${x.line}: ${x.text}`).join('\n');

// ---- (a) unmount ----
test('(a) unmount: bad fixture → exactly the EXPECT lines', () => {
  const t = fixture('bad-unmount.test.tsx.txt');
  const want = expectedLines(t);
  assert.ok(want.length >= 6, 'fixture must plant at least 6 bad lines');
  assert.deepEqual(linesOf(scanUnmount(t, 'bad-unmount')), want);
});

test('(a) unmount: ok fixture (documented false positives) → no finding', () => {
  const t = fixture('ok-unmount.test.tsx.txt');
  assert.deepEqual(expectedLines(t), []);
  assert.deepEqual(scanUnmount(t, 'ok-unmount'), []);
});

test('(a) unmount: pitfall-ok needs a reason of at least 10 chars', () => {
  assert.equal(scanUnmount('    view.unmount(); // pitfall-ok: short', 'x').length, 1);
  assert.equal(scanUnmount('    view.unmount(); // pitfall-ok:', 'x').length, 1);
  assert.equal(scanUnmount('    view.unmount(); // pitfall-ok: sync test renderer here', 'x').length, 0);
});

test('(a) unmount: real tree (apps/mobile tests + test-utils) has 0 findings', () => {
  const files = mobileTestFiles();
  assert.ok(files.length >= 20, `expected the mobile test files, got ${files.length}`);
  const found = files.flatMap((f) => scanUnmount(read(f), f));
  assert.equal(found.length, 0, `un-awaited unmount():\n${show(found)}`);
  // Non-vacuity on the real tree: today's call sites exist and are all awaited.
  const calls = files.reduce((n, f) => n + (read(f).match(/await\s+[\w$.]*unmount\(\)/g)?.length ?? 0), 0);
  assert.ok(calls >= 10, `expected ≥ 10 awaited unmount() call sites, got ${calls}`);
});

// ---- (b) Maestro ----
test('(b) maestro: bad fixture → exactly the EXPECT lines', () => {
  const t = fixture('bad-flow.yaml.txt');
  const want = expectedLines(t);
  assert.ok(want.length >= 4, 'fixture must plant at least 4 bad lines');
  assert.deepEqual(linesOf(scanMaestro(t, 'bad-flow')), want);
});

test('(b) maestro: ok fixture (documented false positives) → no finding', () => {
  const t = fixture('ok-flow.yaml.txt');
  assert.deepEqual(expectedLines(t), []);
  assert.deepEqual(scanMaestro(t, 'ok-flow'), []);
});

test('(b) maestro: pitfall-ok needs a reason of at least 10 chars', () => {
  assert.equal(scanMaestro('- assertVisible: "${T}[0-9]{3}" # pitfall-ok: short', 'x').length, 1);
  assert.equal(scanMaestro('- assertVisible: "${T}[0-9]{3}" # pitfall-ok: literal checked by hand', 'x').length, 0);
});

test('(b) maestro: real tree (apps/mobile/.maestro/**/*.yaml) has 0 findings', () => {
  const files = flowFiles();
  assert.ok(files.length >= 16, `expected the Maestro flows, got ${files.length}`);
  assert.ok(files.every((f) => f.endsWith('.yaml')), 'only YAML is in scope (.maestro/scripts/*.js is not)');
  const found = files.flatMap((f) => scanMaestro(read(f), f));
  assert.equal(found.length, 0, `\${…} next to a regex quantifier:\n${show(found)}`);
});

// ---- (c) toJSON ratchet ----
const TODAY: Record<string, number> = {
  'apps/mobile/src/components/CenterSwitcher.test.tsx': 1,
  'apps/mobile/src/components/LedgerList.test.tsx': 3,
  'apps/mobile/src/components/checkin/ScannerScreen.test.tsx': 4,
};

test('(c) toJSON: bad fixture → exactly the EXPECT lines', () => {
  const t = fixture('bad-tojson.test.tsx.txt');
  const want = expectedLines(t);
  assert.ok(want.length >= 3, 'fixture must plant at least 3 bad lines');
  assert.deepEqual(linesOf(scanToJson(t, 'bad-tojson')), want);
});

test('(c) toJSON: ok fixture (replacer given, no stringify, no receiver) → no finding', () => {
  const t = fixture('ok-tojson.test.tsx.txt');
  assert.deepEqual(expectedLines(t), []);
  assert.deepEqual(scanToJson(t, 'ok-tojson'), []);
});

test('(c) toJSON: two bare uses on one line count twice', () => {
  assert.equal(scanToJson('const two = [JSON.stringify(a.toJSON()), JSON.stringify(b.toJSON())];', 'x').length, 2);
});

test('(c) toJSON: ratchet logic — over baseline or new file fails, equal or lower passes', () => {
  const base = { 'a.test.tsx': 2 };
  assert.deepEqual(ratchet({ 'a.test.tsx': 2 }, base), []);
  assert.deepEqual(ratchet({ 'a.test.tsx': 1 }, base), []);
  assert.equal(ratchet({ 'a.test.tsx': 3 }, base).length, 1);
  assert.equal(ratchet({ 'b.test.tsx': 1 }, base).length, 1);
  assert.deepEqual(ratchet({ 'b.test.tsx': 0 }, base), []);
});

test('(c) toJSON: baseline file is today\'s 8 uses and never looser', () => {
  const baseline = JSON.parse(fixture('tojson-baseline.json')) as Record<string, number>;
  for (const [file, n] of Object.entries(baseline)) {
    assert.ok(file in TODAY, `baseline may only list today's files, found ${file}`);
    assert.ok(Number.isInteger(n) && n >= 0 && n <= TODAY[file], `${file}: baseline ${n} exceeds today's ${TODAY[file]}`);
  }
});

test('(c) toJSON: real tree stays within the baseline (ratchet)', () => {
  const baseline = JSON.parse(fixture('tojson-baseline.json')) as Record<string, number>;
  const counts: Record<string, number> = {};
  for (const f of mobileTestFiles()) {
    const n = scanToJson(read(f), f).length;
    if (n > 0) counts[f] = n;
  }
  assert.deepEqual(ratchet(counts, baseline), []);
});
