// 09 pilot-copy-display S6 (spec AC-12, AC-15; ux.md §1 C1–C14, UX-AC-2). Tester-owned copy grep.
// (1) No user-visible copy calls tea "free" or says "shake credit" (owner O-1 (b): "Tea + Shake Combo - 1 Credit"):
//     non-test sources under apps/mobile/src, apps/web/components/console and apps/web/app/console (.ts/.tsx/.js/.jsx),
//     plus the Maestro flows apps/mobile/.maestro/**/*.yaml (they pin what the app shows). Code comments are stripped
//     first (`//`, `/* */` outside string literals; full-line `#` comments in YAML), so "free text" in a comment, an
//     identifier such as `Object.freeze`, or "no free pool number" in .maestro/scripts/*.js (not scanned) never count.
//     Patterns: /\bfree\b/i, /shake credit/i, "— free" (U+2014).
// (2) "Token board" (the old TV heading/title, C13/C14; case-sensitive, so the lower-case "TV token board" in 06 file
//     comments is not copy) is absent from apps/web/app/tv/** and apps/web/lib/tv-*.ts (non-test), comments stripped.
// Non-vacuity: the scanner is proven on inline samples and on a temp tree holding "Tea is free"; each real root must
// yield files, and the files the 09 copy lives in must be among them.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, '..', '..');

type Finding = { path: string; line: number; text: string };

const COPY_PATTERNS: RegExp[] = [/\bfree\b/i, /shake credit/i, /\u2014 free/];
const CODE_EXT = new Set(['.ts', '.tsx', '.js', '.jsx']);
const isTestPath = (rel: string) =>
  /\.test\.[jt]sx?$/.test(rel) || /(^|\/)(__fixtures__|test-utils|__tests__)(\/|$)/.test(rel);

/** Replace comments with spaces (newlines kept, so line numbers stay), leaving string and template literals intact. */
export function stripJsComments(src: string): string {
  let out = '';
  let i = 0;
  const n = src.length;
  while (i < n) {
    const c = src[i];
    const d = src[i + 1];
    if (c === '/' && d === '/') {
      while (i < n && src[i] !== '\n') { out += ' '; i++; }
      continue;
    }
    if (c === '/' && d === '*') {
      out += '  ';
      i += 2;
      while (i < n && !(src[i] === '*' && src[i + 1] === '/')) { out += src[i] === '\n' ? '\n' : ' '; i++; }
      if (i < n) { out += '  '; i += 2; }
      continue;
    }
    if (c === '"' || c === "'") {
      // Ends at the matching quote or at the end of the line (JSX text such as `You're` is not a string).
      out += c;
      i++;
      while (i < n && src[i] !== c && src[i] !== '\n') {
        if (src[i] === '\\' && i + 1 < n) { out += src[i] + src[i + 1]; i += 2; continue; }
        out += src[i];
        i++;
      }
      if (i < n && src[i] === c) { out += c; i++; }
      continue;
    }
    if (c === '`') {
      out += c;
      i++;
      while (i < n && src[i] !== '`') {
        if (src[i] === '\\' && i + 1 < n) { out += src[i] + src[i + 1]; i += 2; continue; }
        out += src[i];
        i++;
      }
      if (i < n) { out += '`'; i++; }
      continue;
    }
    out += c;
    i++;
  }
  return out;
}

/** YAML: drop full-line `#` comments (a `#` inside a value may be data, so only whole comment lines go). */
export function stripYamlComments(src: string): string {
  return src
    .split('\n')
    .map((l) => (/^\s*#/.test(l) ? '' : l))
    .join('\n');
}

export function scanCopy(text: string, rel: string): Finding[] {
  const stripped = rel.endsWith('.yaml') || rel.endsWith('.yml') ? stripYamlComments(text) : stripJsComments(text);
  const out: Finding[] = [];
  stripped.split('\n').forEach((line, i) => {
    if (COPY_PATTERNS.some((re) => re.test(line))) out.push({ path: rel, line: i + 1, text: line.trim() });
  });
  return out;
}

export function scanTokenBoard(text: string, rel: string): Finding[] {
  const out: Finding[] = [];
  const code = /\.(css)$/.test(rel) ? text : stripJsComments(text);
  code.split('\n').forEach((line, i) => {
    if (/Token board/.test(line)) out.push({ path: rel, line: i + 1, text: line.trim() });
  });
  return out;
}

function walk(dir: string, accept: (rel: string) => boolean, base = root): string[] {
  const out: string[] = [];
  if (!fs.existsSync(dir)) return out;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const abs = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (e.name === 'node_modules' || e.name === '.next') continue;
      out.push(...walk(abs, accept, base));
    } else if (e.isFile()) {
      const rel = path.relative(base, abs).split(path.sep).join('/');
      if (accept(rel)) out.push(rel);
    }
  }
  return out.sort();
}

const codeFile = (rel: string) => CODE_EXT.has(path.extname(rel)) && !isTestPath(rel) && !rel.endsWith('.d.ts');
const yamlFile = (rel: string) => /\.ya?ml$/.test(rel);

const fmt = (fs_: Finding[]) => fs_.map((f) => `${f.path}:${f.line}: ${f.text}`).join('\n');

// ---------------------------------------------------------------------------------------------------------------
// Scanner proofs (non-vacuity).
// ---------------------------------------------------------------------------------------------------------------
test('scanner: catches the old copy in strings and JSX text; ignores comments and identifiers', () => {
  const sample = [
    "const a = 'Tea is free. Each shake uses 1 credit.';", // 1 hit
    '<Text>Tea is free.</Text>', // 2 hit (JSX text)
    "const b = `${shake} — 1 shake credit`;", // 3 hit
    "const c = `${tea} · ${temp} — free`;", // 4 hit
    '// free text in a comment', // 5 no
    'Object.freeze(x); const freedom = 1;', // 6 no
    '/** a free adjustment',
    ' *  spans lines with free in it */', // 7-8 no
    "const u = 'https://example.test/x'; const d = 'FREE tea';", // 9 hit (string after a URL)
    "<Text>You're offline</Text>", // 10 no (apostrophe in JSX text)
    "const e = 'Tea + Shake Combo - 1 Credit'; // free", // 11 no
  ].join('\n');
  assert.deepEqual(
    scanCopy(sample, 'x.tsx').map((f) => f.line),
    [1, 2, 3, 4, 9],
  );
  const yaml = ['# Tea is free (comment)', '- assertVisible: "Tea is free."', '- tapOn: "Refund 1 shake credit to .+"'].join('\n');
  assert.deepEqual(
    scanCopy(yaml, 'flow.yaml').map((f) => f.line),
    [2, 3],
  );
  assert.deepEqual(
    scanTokenBoard("title: 'Token board · Wellness Pass',\nheading: 'Queue', // was Token board\n<h1>Token board</h1>", 'tv-labels.ts').map((f) => f.line),
    [1, 3],
  );
});

test('scanner: a temp tree holding "Tea is free" is caught; tests and fixtures are skipped', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'combo-copy-'));
  try {
    fs.mkdirSync(path.join(tmp, 'src', '__fixtures__'), { recursive: true });
    fs.writeFileSync(path.join(tmp, 'src', 'Screen.tsx'), "export const x = 'Tea is free';\n");
    fs.writeFileSync(path.join(tmp, 'src', 'Screen.test.tsx'), "const old = 'Tea is free';\n");
    fs.writeFileSync(path.join(tmp, 'src', '__fixtures__', 'f.ts'), "const old = 'Tea is free';\n");
    const files = walk(tmp, codeFile, tmp);
    assert.deepEqual(files, ['src/Screen.tsx']);
    const hits = files.flatMap((rel) => scanCopy(fs.readFileSync(path.join(tmp, rel), 'utf8'), rel));
    assert.deepEqual(hits, [{ path: 'src/Screen.tsx', line: 1, text: "export const x = 'Tea is free';" }]);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------------------------------------------
// Real tree.
// ---------------------------------------------------------------------------------------------------------------
test('UX-AC-2 / AC-15: no "free", "shake credit" or "— free" in app and console sources', () => {
  const roots = ['apps/mobile/src', 'apps/web/components/console', 'apps/web/app/console'];
  const files: string[] = [];
  for (const r of roots) {
    const got = walk(path.join(root, r), codeFile);
    assert.ok(got.length > 0, `no source files found under ${r}`);
    files.push(...got);
  }
  for (const must of [
    'apps/mobile/src/components/MemberWallet.tsx',
    'apps/mobile/src/components/checkin/ConfirmCenterScreen.tsx',
    'apps/mobile/src/components/checkin/OrderScreen.tsx',
    'apps/mobile/src/components/VisitStatusScreen.tsx',
    'apps/mobile/src/components/queue/CancelSheet.tsx',
    'apps/web/components/console/RecordSubscriptionDialog.tsx',
  ]) {
    assert.ok(files.includes(must), `${must} is not scanned`);
  }
  const hits = files.flatMap((rel) => scanCopy(fs.readFileSync(path.join(root, rel), 'utf8'), rel));
  assert.deepEqual(hits, [], `old combo copy found:\n${fmt(hits)}`);
});

test('UX-AC-2: no "free" or "shake credit" in the Maestro flows (apps/mobile/.maestro/**/*.yaml)', () => {
  const files = walk(path.join(root, 'apps/mobile/.maestro'), yamlFile);
  assert.ok(files.length > 0, 'no Maestro flows found');
  assert.ok(files.includes('apps/mobile/.maestro/checkin.yaml'), 'checkin.yaml is not scanned');
  const hits = files.flatMap((rel) => scanCopy(fs.readFileSync(path.join(root, rel), 'utf8'), rel));
  assert.deepEqual(hits, [], `old combo copy found:\n${fmt(hits)}`);
});

test('AC-12: no "Token board" in the TV route or the tv-* libraries', () => {
  const tvRoute = walk(path.join(root, 'apps/web/app/tv'), (rel) => !isTestPath(rel));
  assert.ok(tvRoute.length > 0, 'no files under apps/web/app/tv');
  const libs = walk(path.join(root, 'apps/web/lib'), (rel) => /\/lib\/tv-[^/]*\.ts$/.test(rel) && !isTestPath(rel));
  assert.ok(libs.includes('apps/web/lib/tv-labels.ts'), 'apps/web/lib/tv-labels.ts is not scanned');
  const hits = [...tvRoute, ...libs].flatMap((rel) => scanTokenBoard(fs.readFileSync(path.join(root, rel), 'utf8'), rel));
  assert.deepEqual(hits, [], `"Token board" found:\n${fmt(hits)}`);
});
