// 14 web-app S7 (spec AC-1, AC-7, AC-14, §4.2, §4.2a, §4.3, §4.4, T5; plan S7; architect rulings R2, R3, R4; ux §3).
// Tester-owned contract of `scripts/web-app-build.ts` and `scripts/web-app/static/wp-watchdog.js`:
// (1) exports `checkEnv(env): string[]`, `checkExport(dir): string[]`, `cspFor(url): string`,
//     `routesFor(url): { version: 3; routes }`; importing the module runs nothing (main only when run directly);
// (2) checkEnv refusals of AC-1 (URL not a Supabase/local origin, `sb_secret_` key, service_role JWT key); reasons
//     name the variable, never its value;
// (3) checkExport refusals: `e2e-scan` chunk, `sb_secret_`, service_role JWT payload, `PIN_LOGIN_FORWARD_SECRET`
//     anywhere; `getUserMedia` in any emitted .js (R2); `<noscript>` count ≠ 1 or text ≠ ux (R4); a `<script>`
//     without `src`;
// (4) cspFor byte-equal to spec §4.4 (read from spec.md), no `'self'` in connect-src (R3), local = minus
//     `upgrade-insecure-requests`; routesFor = §4.3 in order (incl. `/wp-watchdog.js` no-cache), HSTS https only;
// (5) the CLI, run in a throwaway copy of the repo layout with a `pnpm` stub first on PATH (so no real export ever
//     runs): a refusal exits ≠ 0 before `expo export` (stub never called), stderr names the reason, never the value;
//     a clean run calls exactly `pnpm --filter @wp/mobile exec expo export -p web --output-dir dist-web --clear` with
//     WP_WEB=1 and EXPO_PUBLIC_WP_SCAN_HOOK=0 for the child (even if the caller set 1), then writes
//     `.vercel/output/{config.json,static}`: watchdog copied, `<script src="/wp-watchdog.js"></script>` first in
//     `<head>`, Expo's `<noscript>` removed and ours first in `<body>` (exactly one), `metadata.json` gone, nothing
//     else changed; a `getUserMedia` chunk makes it exit ≠ 0 with no config.json;
// (6) wp-watchdog.js: ES5 classic script < 2 KB, no eval/HTML sinks; feature check (crypto.randomUUID,
//     AbortController, BroadcastChannel, navigator.locks, localStorage existence) shows the fallback at
//     DOMContentLoaded; else a 20 s timer from window `load`, fallback only if `window.__wpBooted !== true`; fallback =
//     `#wp-fallback[data-testid=unsupported-browser][role=alert]` with the ux h1 + body, built with
//     createElement/textContent only, appended to <body>, `#root` hidden; a throwing localStorage is not "unsupported";
// (7) root package.json scripts, eslint ignores, .gitignore (plan Files that change, S7).
// Red at the test commit: ERR_MODULE_NOT_FOUND / ENOENT (scripts not written yet) and the repo-config cases.
// Test data: no real phone, name, key or PIN. Secret-shaped strings are built at run time, never committed.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import {
  DEV_URL, LOCAL_URL, NOSCRIPT_TAG, NOSCRIPT_TEXT, UNSUPPORTED_BODY, UNSUPPORTED_H1, WATCHDOG_TAG,
  expectedConfig, expectedCsp, expectedSecurityHeaders,
} from './__fixtures__/web-app-output/contract.ts';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, '..', '..');
const SCRIPT = path.join(root, 'scripts', 'web-app-build.ts');
const WATCHDOG = path.join(root, 'scripts', 'web-app', 'static', 'wp-watchdog.js');
const FIX = path.join(here, '__fixtures__', 'web-app-output');
const FIX_BUILD = path.join(FIX, 'build');
const FIX_STATIC = path.join(FIX_BUILD, 'static');
const FIX_EXPORT = path.join(FIX, 'expo-export');
const MISSING = /ERR_MODULE_NOT_FOUND|Cannot find module/;
const read = (p: string) => fs.readFileSync(p, 'utf8');

type Env = Record<string, string | undefined>;
type BuildModule = {
  checkEnv: (env: Env) => string[];
  checkExport: (dir: string) => string[];
  cspFor: (supabaseUrl: string) => string;
  routesFor: (supabaseUrl: string) => { version: 3; routes: object[] };
};

async function load(): Promise<BuildModule> {
  const m = (await import(pathToFileURL(SCRIPT).href)) as Partial<BuildModule>;
  for (const name of ['checkEnv', 'checkExport', 'cspFor', 'routesFor'] as const) {
    assert.equal(typeof m[name], 'function', `scripts/web-app-build.ts must export function ${name}`);
  }
  return m as BuildModule;
}

// Secret-shaped values, built at run time (never committed): distinctive, so any echo is found.
const b64u = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url');
const jwt = (role: string) =>
  `${b64u({ alg: 'HS256', typ: 'JWT' })}.${b64u({ iss: 'supabase-demo', role, exp: 1983812996 })}.c2lnLXMtNy1maXh0dXJl`;
const ANON_JWT = jwt('anon');
const SERVICE_JWT = jwt('service_role');
const SECRET_KEY = ['sb', 'secret', 'S7fixtureNeverPrintQ9x7Lm2'].join('_');
const PUBLISHABLE_KEY = ['sb', 'publishable', 'S7fixtureQ9x7Lm2'].join('_');

// ------------------------------------------------------------------------------------------------------------------
// (1)+(2) exports, checkEnv
// ------------------------------------------------------------------------------------------------------------------
describe('checkEnv (AC-1 refusals; reasons name the variable, never the value)', () => {
  const OK: Array<{ label: string; env: Env }> = [
    { label: 'local 127.0.0.1 + anon JWT', env: { EXPO_PUBLIC_SUPABASE_URL: LOCAL_URL, EXPO_PUBLIC_SUPABASE_ANON_KEY: ANON_JWT } },
    { label: 'local localhost + anon JWT', env: { EXPO_PUBLIC_SUPABASE_URL: 'http://localhost:54321', EXPO_PUBLIC_SUPABASE_ANON_KEY: ANON_JWT } },
    { label: 'dev 20-char ref + anon JWT', env: { EXPO_PUBLIC_SUPABASE_URL: DEV_URL, EXPO_PUBLIC_SUPABASE_ANON_KEY: ANON_JWT } },
    { label: 'staging ref + publishable key (D-67)', env: { EXPO_PUBLIC_SUPABASE_URL: 'https://kecrjqoafhwtnucyjzdq.supabase.co', EXPO_PUBLIC_SUPABASE_ANON_KEY: PUBLISHABLE_KEY } },
    { label: 'prod ref + publishable key (D-67)', env: { EXPO_PUBLIC_SUPABASE_URL: 'https://dlixurwqnqzbzonsxxhj.supabase.co', EXPO_PUBLIC_SUPABASE_ANON_KEY: PUBLISHABLE_KEY } },
  ];
  const BAD_URL: Array<{ label: string; url: string | undefined }> = [
    { label: 'unset', url: undefined },
    { label: 'empty', url: '' },
    { label: 'look-alike host', url: 'https://evil.supabase.co.example' },
    { label: '19-char ref', url: 'https://ywubiirafqprhipoiha.supabase.co' },
    { label: '21-char ref', url: 'https://ywubiirafqprhipoihakx.supabase.co' },
    { label: 'http on a hosted ref', url: 'http://ywubiirafqprhipoihak.supabase.co' },
    { label: 'ref host with a suffix', url: 'https://ywubiirafqprhipoihak.supabase.co.evil.test' },
    { label: 'ref URL with a path', url: 'https://ywubiirafqprhipoihak.supabase.co/rest/v1' },
    { label: 'LAN address', url: 'http://192.168.1.20:54321' },
    { label: 'local without a port', url: 'http://127.0.0.1' },
    { label: 'https on a local host', url: 'https://localhost:54321' },
  ];
  const BAD_KEY: Array<{ label: string; url: string; key: string }> = [
    { label: 'sb_secret_ key (hosted)', url: DEV_URL, key: SECRET_KEY },
    { label: 'sb_secret_ key (local)', url: LOCAL_URL, key: SECRET_KEY },
    { label: 'service_role JWT (hosted)', url: DEV_URL, key: SERVICE_JWT },
    { label: 'service_role JWT (local)', url: LOCAL_URL, key: SERVICE_JWT },
  ];

  test('accepted targets return [] and do not mutate the env', async () => {
    const { checkEnv } = await load();
    for (const c of OK) {
      assert.deepEqual(checkEnv(Object.freeze({ ...c.env })), [], c.label);
    }
  });

  test('a URL that is not https://<20-char ref>.supabase.co or http://127.0.0.1|localhost:<port> is refused', async () => {
    const { checkEnv } = await load();
    for (const c of BAD_URL) {
      const reasons = checkEnv(Object.freeze({ EXPO_PUBLIC_SUPABASE_URL: c.url, EXPO_PUBLIC_SUPABASE_ANON_KEY: ANON_JWT }));
      assert.ok(Array.isArray(reasons) && reasons.length > 0, `${c.label}: expected a refusal, got ${JSON.stringify(reasons)}`);
      for (const r of reasons) {
        assert.equal(typeof r, 'string');
        assert.ok(r.trim().length > 0, `${c.label}: empty reason`);
        if (c.url) assert.ok(!r.includes(c.url), `${c.label}: reason echoes the URL value`);
        assert.ok(!r.includes(ANON_JWT), `${c.label}: reason echoes the key`);
      }
      assert.ok(reasons.some((r) => r.includes('EXPO_PUBLIC_SUPABASE_URL')), `${c.label}: no reason names EXPO_PUBLIC_SUPABASE_URL`);
    }
  });

  test('an sb_secret_ key or a service_role JWT is refused on every target, value never echoed', async () => {
    const { checkEnv } = await load();
    for (const c of BAD_KEY) {
      const reasons = checkEnv(Object.freeze({ EXPO_PUBLIC_SUPABASE_URL: c.url, EXPO_PUBLIC_SUPABASE_ANON_KEY: c.key }));
      assert.ok(Array.isArray(reasons) && reasons.length > 0, `${c.label}: expected a refusal`);
      for (const r of reasons) {
        assert.ok(!r.includes(c.key), `${c.label}: reason echoes the key value`);
        assert.ok(!r.includes(c.key.split('.')[1] ?? c.key), `${c.label}: reason echoes the JWT payload`);
      }
      assert.ok(reasons.some((r) => r.includes('EXPO_PUBLIC_SUPABASE_ANON_KEY')), `${c.label}: no reason names EXPO_PUBLIC_SUPABASE_ANON_KEY`);
    }
  });
});

// ------------------------------------------------------------------------------------------------------------------
// (4) cspFor, routesFor
// ------------------------------------------------------------------------------------------------------------------
/** The CSP line of spec §4.4, as approved (`<SUPABASE>` placeholder). */
function specCspTemplate(): string {
  const spec = read(path.join(root, 'sdlc', 'features', '14-web-app', 'spec.md'));
  const lines = spec.split('\n').filter((l) => l.startsWith('Content-Security-Policy: '));
  assert.equal(lines.length, 1, 'spec.md §4.4 must hold exactly one Content-Security-Policy line');
  return lines[0].slice('Content-Security-Policy: '.length).trim();
}

function directives(csp: string): Map<string, string[]> {
  const m = new Map<string, string[]>();
  for (const d of csp.split(';').map((s) => s.trim()).filter(Boolean)) {
    const [name, ...values] = d.split(/\s+/);
    assert.ok(!m.has(name), `directive ${name} repeated`);
    m.set(name, values);
  }
  return m;
}

describe('cspFor and routesFor (spec §4.3, §4.4; ruling R3)', () => {
  test('cspFor(hosted URL) is byte-equal to spec §4.4 with <SUPABASE> = the URL origin', async () => {
    const { cspFor } = await load();
    const fromSpec = specCspTemplate().replace('<SUPABASE>', DEV_URL);
    assert.equal(cspFor(DEV_URL), fromSpec);
    assert.equal(cspFor(DEV_URL), expectedCsp(DEV_URL), 'contract.ts drifted from spec §4.4');
    assert.equal(cspFor(`${DEV_URL}/`), fromSpec, '<SUPABASE> is the origin (a trailing slash is not part of it)');
  });

  test('cspFor(local URL) = the same minus upgrade-insecure-requests', async () => {
    const { cspFor } = await load();
    const fromSpec = specCspTemplate().replace('<SUPABASE>', LOCAL_URL).replace(/; upgrade-insecure-requests$/, '');
    assert.equal(cspFor(LOCAL_URL), fromSpec);
    assert.ok(!cspFor(LOCAL_URL).includes('upgrade-insecure-requests'));
    assert.equal(cspFor('http://localhost:54321'), fromSpec.replace(LOCAL_URL, 'http://localhost:54321'));
  });

  test("R3: connect-src has no 'self', no bare *, nothing unsafe; script-src exactly 'self'; no unsafe-eval", async () => {
    const { cspFor } = await load();
    for (const url of [DEV_URL, LOCAL_URL]) {
      const d = directives(cspFor(url));
      const connect = d.get('connect-src');
      assert.ok(connect, 'connect-src present');
      assert.equal(connect[0], new URL(url).origin, 'connect-src starts with the Supabase origin');
      for (const v of connect) {
        assert.notEqual(v, "'self'", "connect-src must not hold 'self' (R3)");
        assert.notEqual(v, '*', 'connect-src must not hold *');
        assert.ok(!/unsafe/.test(v), `connect-src ${v}`);
      }
      assert.deepEqual(d.get('script-src'), ["'self'"]);
      assert.deepEqual(d.get('default-src'), ["'none'"]);
      assert.deepEqual(d.get('frame-ancestors'), ["'none'"]);
      assert.ok(!cspFor(url).includes('unsafe-eval'));
    }
  });

  test('routesFor = spec §4.3 in order (immutable, security headers, index + watchdog no-cache, favicon 1 h, filesystem, /_expo 404, SPA fallback)', async () => {
    const { routesFor } = await load();
    assert.deepEqual(routesFor(DEV_URL), expectedConfig(DEV_URL));
    assert.deepEqual(routesFor(LOCAL_URL), expectedConfig(LOCAL_URL));
    const hosted = routesFor(DEV_URL).routes as Array<{ headers?: Record<string, string> }>;
    assert.equal(hosted[1].headers?.['Content-Security-Policy'], specCspTemplate().replace('<SUPABASE>', DEV_URL));
    assert.equal(hosted[1].headers?.['Strict-Transport-Security'], 'max-age=63072000; includeSubDomains');
    const local = routesFor(LOCAL_URL).routes as Array<{ headers?: Record<string, string> }>;
    assert.equal(local[1].headers?.['Strict-Transport-Security'], undefined, 'no HSTS for a local (http) Supabase URL');
    assert.deepEqual(local[1].headers, expectedSecurityHeaders(LOCAL_URL));
  });

  test('the fixture build/config.json (used by web-app-serve.test.ts) equals routesFor(local)', async () => {
    const { routesFor } = await load();
    assert.deepEqual(JSON.parse(read(path.join(FIX_BUILD, 'config.json'))), routesFor(LOCAL_URL));
  });
});

// ------------------------------------------------------------------------------------------------------------------
// (3) checkExport
// ------------------------------------------------------------------------------------------------------------------
function tmpCopy(src: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wp-web-app-export-'));
  fs.cpSync(src, dir, { recursive: true });
  return dir;
}
const JS_DIR = ['_expo', 'static', 'js', 'web'];
const jsPath = (dir: string, name: string) => path.join(dir, ...JS_DIR, name);
const SCAN_CHUNK = 'scan-1f2e3d4c5b6a.js';
const ENTRY_CHUNK = 'entry-6a7b8c9d0e1f.js';
const COMMON_CHUNK = '__common-0a1b2c3d4e5f.js';

describe('checkExport (AC-1, R2, R4, §4.2a)', () => {
  function refuse(mutate: (dir: string) => void, label: string, mustMention?: RegExp, mustNotEcho?: string) {
    test(`refuses: ${label}`, async () => {
      const { checkExport } = await load();
      const dir = tmpCopy(FIX_STATIC);
      try {
        mutate(dir);
        const reasons = checkExport(dir);
        assert.ok(Array.isArray(reasons) && reasons.length > 0, `${label}: expected a refusal, got ${JSON.stringify(reasons)}`);
        for (const r of reasons) assert.ok(typeof r === 'string' && r.trim().length > 0, 'empty reason');
        if (mustMention) assert.ok(reasons.some((r) => mustMention.test(r)), `${label}: no reason matches ${mustMention}`);
        if (mustNotEcho) for (const r of reasons) assert.ok(!r.includes(mustNotEcho), `${label}: reason echoes the value`);
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });
  }
  function accept(mutate: (dir: string) => void, label: string) {
    test(`accepts: ${label}`, async () => {
      const { checkExport } = await load();
      const dir = tmpCopy(FIX_STATIC);
      try {
        mutate(dir);
        assert.deepEqual(checkExport(dir), [], label);
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });
  }
  const append = (p: string, s: string) => fs.appendFileSync(p, s);
  const editIndex = (dir: string, f: (html: string) => string) => {
    const p = path.join(dir, 'index.html');
    const before = read(p);
    const after = f(before);
    assert.notEqual(after, before, 'fixture edit did not apply');
    fs.writeFileSync(p, after);
  };

  test('the clean fixture output passes (non-vacuity: it holds index.html and ≥ 3 JS chunks)', async () => {
    const { checkExport } = await load();
    assert.ok(fs.existsSync(path.join(FIX_STATIC, 'index.html')));
    assert.ok(fs.readdirSync(path.join(FIX_STATIC, ...JS_DIR)).filter((f) => f.endsWith('.js')).length >= 3);
    assert.deepEqual(checkExport(FIX_STATIC), []);
  });

  accept((d) => append(jsPath(d, ENTRY_CHUNK), `\nglobalThis.__k = '${ANON_JWT}';\n`), 'an anon-role JWT in the entry (the public key is meant to be there)');
  accept((d) => append(jsPath(d, ENTRY_CHUNK), `\nglobalThis.__k = '${PUBLISHABLE_KEY}';\n`), 'a publishable key in the entry');
  accept((d) => editIndex(d, (h) => h.replace('<script src="/_expo/static/js/web/entry-6a7b8c9d0e1f.js" defer>', '<script defer src="/_expo/static/js/web/entry-6a7b8c9d0e1f.js">')), 'a <script> whose src is not its first attribute');

  refuse((d) => fs.writeFileSync(jsPath(d, 'e2e-scan-9f8e7d6c5b4a.js'), 'globalThis.__x = 1;\n'), 'an e2e-scan chunk', /e2e-scan/);
  refuse((d) => append(jsPath(d, SCAN_CHUNK), `\nglobalThis.__s = '${SECRET_KEY}';\n`), 'sb_secret_ in a lazy chunk', /sb_secret_/, SECRET_KEY);
  refuse((d) => editIndex(d, (h) => h.replace('<title>', `<meta name="k" content="${SECRET_KEY}" /><title>`)), 'sb_secret_ in index.html', /sb_secret_/, SECRET_KEY);
  refuse((d) => append(jsPath(d, ENTRY_CHUNK), `\nglobalThis.__k = '${SERVICE_JWT}';\n`), 'a service_role JWT payload', /service_role/, SERVICE_JWT);
  refuse((d) => append(jsPath(d, COMMON_CHUNK), "\nglobalThis.__f = 'PIN_LOGIN_FORWARD_SECRET';\n"), 'PIN_LOGIN_FORWARD_SECRET', /PIN_LOGIN_FORWARD_SECRET/);
  refuse((d) => append(jsPath(d, SCAN_CHUNK), '\nglobalThis.__c = navigator.mediaDevices && navigator.mediaDevices.getUserMedia;\n'), 'getUserMedia in a lazy chunk (R2)', /getUserMedia/);
  refuse((d) => {
    fs.mkdirSync(path.join(d, ...JS_DIR, 'nested'), { recursive: true });
    fs.writeFileSync(path.join(d, ...JS_DIR, 'nested', 'deep-0f0f0f.js'), 'globalThis.__c = "getUserMedia";\n');
  }, 'getUserMedia in a nested .js file (R2: every emitted .js)', /getUserMedia/);
  refuse((d) => editIndex(d, (h) => h.replace(NOSCRIPT_TAG, '')), 'no <noscript> (R4: exactly one)', /noscript/i);
  refuse((d) => editIndex(d, (h) => h.replace(NOSCRIPT_TAG, `${NOSCRIPT_TAG}\n    <noscript>\n      You need to enable JavaScript to run this app.\n    </noscript>`)), "two <noscript> (ours + Expo's, R4)", /noscript/i);
  refuse((d) => editIndex(d, (h) => h.replace(NOSCRIPT_TAG, '<noscript>You need to enable JavaScript to run this app.</noscript>')), "one <noscript> with Expo's text, not the ux text (R4)", /noscript/i);
  refuse((d) => editIndex(d, (h) => h.replace('<div id="root"></div>', '<div id="root"></div>\n    <script>window.__inline = 1;</script>')), 'an inline <script> (no src)', /script/i);
  refuse((d) => editIndex(d, (h) => h.replace('</body>', '<script type="module">import("/x.js");</script>\n</body>')), 'an inline module <script>', /script/i);
  refuse((d) => fs.rmSync(path.join(d, 'index.html')), 'no index.html');
});

// ------------------------------------------------------------------------------------------------------------------
// (5) the CLI, in a throwaway repo layout with a pnpm stub
// ------------------------------------------------------------------------------------------------------------------
const STUB_PNPM = `#!/usr/bin/env node
// 14 S7 test stub for pnpm (tester-owned, written by web-app-build.test.ts). Logs argv, cwd and three env values
// (no key) to $WP_STUB_LOG; for an \`expo export … --output-dir <d>\` it copies $WP_STUB_EXPORT to <d>, resolved
// like real pnpm: \`--filter @wp/mobile exec\` runs in <workspace root>/apps/mobile.
const fs = require('fs');
const path = require('path');
const a = process.argv.slice(2);
fs.appendFileSync(process.env.WP_STUB_LOG, JSON.stringify({
  argv: a, cwd: process.cwd(),
  env: {
    WP_WEB: process.env.WP_WEB === undefined ? null : process.env.WP_WEB,
    EXPO_PUBLIC_WP_SCAN_HOOK: process.env.EXPO_PUBLIC_WP_SCAN_HOOK === undefined ? null : process.env.EXPO_PUBLIC_WP_SCAN_HOOK,
    EXPO_PUBLIC_SUPABASE_URL: process.env.EXPO_PUBLIC_SUPABASE_URL === undefined ? null : process.env.EXPO_PUBLIC_SUPABASE_URL,
  },
}) + '\\n');
const i = a.indexOf('--output-dir');
if (a.indexOf('export') >= 0 && i >= 0) {
  let base = process.cwd();
  const f = a.indexOf('--filter');
  if (f >= 0 && a[f + 1] === '@wp/mobile') {
    let r = process.cwd();
    while (!fs.existsSync(path.join(r, 'pnpm-workspace.yaml')) && path.dirname(r) !== r) r = path.dirname(r);
    base = path.join(r, 'apps', 'mobile');
  }
  const out = path.resolve(base, a[i + 1]);
  if (a.indexOf('--clear') >= 0) fs.rmSync(out, { recursive: true, force: true });
  fs.cpSync(process.env.WP_STUB_EXPORT, out, { recursive: true });
}
`;

type Sandbox = { dir: string; log: string; exportDir: string; cleanup: () => void };

/** A throwaway copy of the repo layout the build script needs: root package.json + workspace file, scripts/ (top-level
 * files + scripts/web-app/**), apps/mobile/package.json; node_modules and packages symlinked; bin/pnpm = the stub. */
function sandbox(mutateExport?: (dir: string) => void): Sandbox {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wp-web-app-build-'));
  fs.copyFileSync(path.join(root, 'package.json'), path.join(dir, 'package.json'));
  fs.copyFileSync(path.join(root, 'pnpm-workspace.yaml'), path.join(dir, 'pnpm-workspace.yaml'));
  fs.mkdirSync(path.join(dir, 'scripts'));
  for (const name of fs.readdirSync(path.join(root, 'scripts'))) {
    const p = path.join(root, 'scripts', name);
    if (fs.statSync(p).isFile()) fs.copyFileSync(p, path.join(dir, 'scripts', name));
  }
  if (fs.existsSync(path.join(root, 'scripts', 'web-app'))) {
    fs.cpSync(path.join(root, 'scripts', 'web-app'), path.join(dir, 'scripts', 'web-app'), { recursive: true });
  }
  fs.mkdirSync(path.join(dir, 'apps', 'mobile'), { recursive: true });
  fs.copyFileSync(path.join(root, 'apps', 'mobile', 'package.json'), path.join(dir, 'apps', 'mobile', 'package.json'));
  fs.symlinkSync(path.join(root, 'node_modules'), path.join(dir, 'node_modules'), 'dir');
  fs.symlinkSync(path.join(root, 'packages'), path.join(dir, 'packages'), 'dir');
  fs.mkdirSync(path.join(dir, 'bin'));
  fs.writeFileSync(path.join(dir, 'bin', 'pnpm'), STUB_PNPM, { mode: 0o755 });
  const exportDir = path.join(dir, 'fixture-export');
  fs.cpSync(FIX_EXPORT, exportDir, { recursive: true });
  if (mutateExport) mutateExport(exportDir);
  return { dir, log: path.join(dir, 'stub.log'), exportDir, cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

type Run = { status: number | null; stdout: string; stderr: string; calls: Array<{ argv: string[]; cwd: string; env: Record<string, string | null> }> };

function runCli(sb: Sandbox, env: Env, args: string[] = []): Run {
  const childEnv: Record<string, string> = {
    PATH: `${path.join(sb.dir, 'bin')}${path.delimiter}${process.env.PATH ?? ''}`,
    HOME: os.tmpdir(),
    WP_STUB_LOG: sb.log,
    WP_STUB_EXPORT: sb.exportDir,
  };
  for (const [k, v] of Object.entries(env)) if (v !== undefined) childEnv[k] = v;
  const r = spawnSync(process.execPath, [path.join(sb.dir, 'scripts', 'web-app-build.ts'), ...args], {
    cwd: sb.dir, env: childEnv, encoding: 'utf8', timeout: 60_000,
  });
  assert.equal(r.error, undefined, `spawn failed or timed out: ${r.error?.message}`);
  const calls = fs.existsSync(sb.log) ? read(sb.log).split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [];
  return { status: r.status, stdout: r.stdout, stderr: r.stderr, calls };
}

const GOOD_ENV: Env = {
  EXPO_PUBLIC_SUPABASE_URL: LOCAL_URL,
  EXPO_PUBLIC_SUPABASE_ANON_KEY: ANON_JWT,
  EXPO_PUBLIC_WP_ENV: 'ci',
};
const EXPECTED_ARGV = ['--filter', '@wp/mobile', 'exec', 'expo', 'export', '-p', 'web', '--output-dir', 'dist-web', '--clear'];

function walkFiles(dir: string, base = dir): string[] {
  const out: string[] = [];
  for (const name of fs.readdirSync(dir)) {
    const p = path.join(dir, name);
    if (fs.statSync(p).isDirectory()) out.push(...walkFiles(p, base));
    else out.push(path.relative(base, p).split(path.sep).join('/'));
  }
  return out.sort();
}
const norm = (s: string) => s.replace(/\s+/g, ' ').replace(/>\s+</g, '><').trim();
const count = (s: string, sub: string) => s.split(sub).length - 1;

describe('CLI: main only when run directly; refusal before expo export; output (§4.2, §4.2a, R4)', () => {
  test('importing the module runs nothing (no pnpm call, no .vercel/output, prompt exit)', () => {
    assert.ok(fs.existsSync(SCRIPT), 'scripts/web-app-build.ts missing');
    const sb = sandbox();
    try {
      const target = pathToFileURL(path.join(sb.dir, 'scripts', 'web-app-build.ts')).href;
      const r = spawnSync(process.execPath, ['--input-type=module', '-e', 'await import(process.env.WP_IMPORT_TARGET);'], {
        cwd: sb.dir, encoding: 'utf8', timeout: 20_000,
        env: {
          PATH: `${path.join(sb.dir, 'bin')}${path.delimiter}${process.env.PATH ?? ''}`, HOME: os.tmpdir(),
          WP_STUB_LOG: sb.log, WP_STUB_EXPORT: sb.exportDir, WP_IMPORT_TARGET: target,
          EXPO_PUBLIC_SUPABASE_URL: LOCAL_URL, EXPO_PUBLIC_SUPABASE_ANON_KEY: ANON_JWT,
        },
      });
      assert.equal(r.error, undefined, `import timed out or failed: ${r.error?.message}`);
      assert.doesNotMatch(r.stderr, MISSING);
      assert.equal(r.status, 0, `import exited ${r.status}: ${r.stderr.slice(0, 400)}`);
      assert.equal(fs.existsSync(sb.log), false, 'importing the module called pnpm (main must run only when executed directly)');
      assert.equal(fs.existsSync(path.join(sb.dir, '.vercel')), false, 'importing the module wrote .vercel/');
    } finally {
      sb.cleanup();
    }
  });

  const REFUSALS: Array<{ label: string; env: Env; names: string; value: string }> = [
    { label: 'no EXPO_PUBLIC_SUPABASE_URL', env: { EXPO_PUBLIC_SUPABASE_ANON_KEY: ANON_JWT }, names: 'EXPO_PUBLIC_SUPABASE_URL', value: ANON_JWT },
    { label: 'look-alike URL', env: { ...GOOD_ENV, EXPO_PUBLIC_SUPABASE_URL: 'https://evil.supabase.co.example' }, names: 'EXPO_PUBLIC_SUPABASE_URL', value: 'evil.supabase.co.example' },
    { label: 'sb_secret_ key', env: { ...GOOD_ENV, EXPO_PUBLIC_SUPABASE_ANON_KEY: SECRET_KEY }, names: 'EXPO_PUBLIC_SUPABASE_ANON_KEY', value: SECRET_KEY },
    { label: 'service_role JWT', env: { ...GOOD_ENV, EXPO_PUBLIC_SUPABASE_URL: DEV_URL, EXPO_PUBLIC_SUPABASE_ANON_KEY: SERVICE_JWT }, names: 'EXPO_PUBLIC_SUPABASE_ANON_KEY', value: SERVICE_JWT },
  ];
  for (const c of REFUSALS) {
    test(`refusal before expo export: ${c.label} → exit ≠ 0, stub never called, stderr names ${c.names}, never the value`, () => {
      const sb = sandbox();
      try {
        const r = runCli(sb, c.env);
        assert.doesNotMatch(r.stderr, MISSING, 'the script must exist (a missing script is not a refusal)');
        assert.notEqual(r.status, 0, 'expected a non-zero exit');
        assert.notEqual(r.status, null, 'killed, not exited');
        assert.equal(r.calls.length, 0, `expo export ran before the refusal: ${JSON.stringify(r.calls.map((x) => x.argv))}`);
        assert.ok(r.stderr.includes(c.names), `stderr does not name ${c.names}: ${r.stderr.slice(0, 400)}`);
        assert.ok(!r.stderr.includes(c.value) && !r.stdout.includes(c.value), 'the value was printed');
        assert.equal(fs.existsSync(path.join(sb.dir, '.vercel', 'output', 'config.json')), false, 'config.json written after a refusal');
      } finally {
        sb.cleanup();
      }
    });
  }

  test('clean run: one exact expo export with WP_WEB=1 + EXPO_PUBLIC_WP_SCAN_HOOK=0, then .vercel/output = {config.json, static}', () => {
    const sb = sandbox();
    try {
      const r = runCli(sb, GOOD_ENV);
      assert.doesNotMatch(r.stderr, MISSING);
      assert.equal(r.status, 0, `build exited ${r.status}: ${r.stderr.slice(0, 800)}`);
      assert.equal(r.calls.length, 1, `expected exactly one pnpm call, got ${r.calls.length}`);
      const call = r.calls[0];
      assert.deepEqual(call.argv, EXPECTED_ARGV);
      assert.equal(call.env.WP_WEB, '1', 'child WP_WEB');
      assert.equal(call.env.EXPO_PUBLIC_WP_SCAN_HOOK, '0', 'child EXPO_PUBLIC_WP_SCAN_HOOK');
      assert.equal(call.env.EXPO_PUBLIC_SUPABASE_URL, LOCAL_URL, 'the public URL reaches the export');
      assert.ok(!r.stdout.includes(ANON_JWT) && !r.stderr.includes(ANON_JWT), 'the key was printed');

      const out = path.join(sb.dir, '.vercel', 'output');
      assert.deepEqual(fs.readdirSync(out).sort(), ['config.json', 'static']);
      assert.deepEqual(JSON.parse(read(path.join(out, 'config.json'))), expectedConfig(LOCAL_URL));

      const exportFiles = walkFiles(FIX_EXPORT);
      const expected = [...exportFiles.filter((f) => f !== 'metadata.json'), 'wp-watchdog.js'].sort();
      assert.deepEqual(walkFiles(path.join(out, 'static')), expected, 'static = the export minus metadata.json plus wp-watchdog.js');
      for (const f of exportFiles) {
        if (f === 'index.html' || f === 'metadata.json') continue;
        assert.ok(fs.readFileSync(path.join(out, 'static', f)).equals(fs.readFileSync(path.join(FIX_EXPORT, f))), `${f} changed`);
      }
      assert.ok(fs.readFileSync(path.join(out, 'static', 'wp-watchdog.js')).equals(fs.readFileSync(WATCHDOG)), 'wp-watchdog.js is not a copy of scripts/web-app/static/wp-watchdog.js');
    } finally {
      sb.cleanup();
    }
  });

  test('the caller cannot switch the scan hook on: EXPO_PUBLIC_WP_SCAN_HOOK=1 in the caller still exports with 0', () => {
    const sb = sandbox();
    try {
      const r = runCli(sb, { ...GOOD_ENV, EXPO_PUBLIC_WP_SCAN_HOOK: '1', WP_WEB: '0' });
      assert.doesNotMatch(r.stderr, MISSING);
      assert.equal(r.calls.length, 1, 'expected the export to run');
      assert.equal(r.calls[0].env.EXPO_PUBLIC_WP_SCAN_HOOK, '0');
      assert.equal(r.calls[0].env.WP_WEB, '1');
    } finally {
      sb.cleanup();
    }
  });

  test('index.html: watchdog tag first in <head>, Expo <noscript> replaced by exactly one ux <noscript> first in <body>, nothing else changed (R4)', async () => {
    const { checkExport } = await load();
    const sb = sandbox();
    try {
      const r = runCli(sb, GOOD_ENV);
      assert.equal(r.status, 0, `build exited ${r.status}: ${r.stderr.slice(0, 800)}`);
      const staticDir = path.join(sb.dir, '.vercel', 'output', 'static');
      const input = read(path.join(FIX_EXPORT, 'index.html'));
      const html = read(path.join(staticDir, 'index.html'));
      assert.ok(input.includes('You need to enable JavaScript'), 'fixture non-vacuity: Expo noscript present in the input');

      assert.equal(count(html, WATCHDOG_TAG), 1, 'exactly one watchdog tag');
      assert.match(html, /<head[^>]*>\s*<script src="\/wp-watchdog\.js"><\/script>/, 'watchdog tag is the first element of <head>');
      assert.equal(count(html, '/wp-watchdog.js'), 1);
      assert.equal((html.match(/<noscript[\s>]/gi) ?? []).length, 1, 'exactly one <noscript>');
      assert.match(html, /<body[^>]*>\s*<noscript>Turn on JavaScript to use Wellness Pass\.<\/noscript>/, 'our <noscript> is the first child of <body>');
      assert.ok(html.includes(NOSCRIPT_TAG));
      assert.ok(!html.includes('You need to enable JavaScript'), "Expo's <noscript> text is gone");
      assert.equal(count(html, NOSCRIPT_TEXT), 1);

      const strip = (s: string) => s.replace(WATCHDOG_TAG, '').replace(NOSCRIPT_TAG, '').replace(/<noscript[\s>][\s\S]*?<\/noscript>/gi, '');
      assert.equal(norm(strip(html)), norm(strip(input)), 'index.html changed beyond the two insertions and the <noscript> removal');
      assert.deepEqual(checkExport(staticDir), [], 'the written output passes checkExport');
    } finally {
      sb.cleanup();
    }
  });

  test('checkExport is enforced: a getUserMedia chunk → exit ≠ 0, stderr names getUserMedia, no config.json', () => {
    const sb = sandbox((exp) => {
      fs.appendFileSync(path.join(exp, ...JS_DIR, SCAN_CHUNK), '\nglobalThis.__c = navigator.mediaDevices.getUserMedia;\n');
    });
    try {
      const r = runCli(sb, GOOD_ENV);
      assert.doesNotMatch(r.stderr, MISSING);
      assert.notEqual(r.status, 0);
      assert.notEqual(r.status, null);
      assert.equal(r.calls.length, 1, 'the export ran once');
      assert.match(r.stderr, /getUserMedia/);
      assert.equal(fs.existsSync(path.join(sb.dir, '.vercel', 'output', 'config.json')), false, 'config.json written for a refused export');
    } finally {
      sb.cleanup();
    }
  });
});

// ------------------------------------------------------------------------------------------------------------------
// (6) wp-watchdog.js
// ------------------------------------------------------------------------------------------------------------------
class FakeEl {
  tagName: string;
  children: FakeEl[] = [];
  attrs: Record<string, string> = {};
  style: Record<string, string> = {};
  dataset: Record<string, string> = {};
  parentNode: FakeEl | null = null;
  private text = '';
  constructor(tag: string) {
    this.tagName = tag.toUpperCase();
  }
  get id(): string { return this.attrs.id ?? ''; }
  set id(v: string) { this.attrs.id = String(v); }
  setAttribute(n: string, v: string) { this.attrs[n.toLowerCase()] = String(v); }
  getAttribute(n: string): string | null {
    const k = n.toLowerCase();
    if (k in this.attrs) return this.attrs[k];
    if (k.startsWith('data-')) {
      const dk = k.slice(5).replace(/-([a-z])/g, (_m, c: string) => c.toUpperCase());
      if (dk in this.dataset) return this.dataset[dk];
    }
    return null;
  }
  appendChild(c: FakeEl): FakeEl { c.parentNode = this; this.children.push(c); return c; }
  insertBefore(c: FakeEl, ref: FakeEl | null): FakeEl {
    c.parentNode = this;
    const i = ref ? this.children.indexOf(ref) : -1;
    if (i < 0) this.children.push(c); else this.children.splice(i, 0, c);
    return c;
  }
  removeChild(c: FakeEl): FakeEl { this.children = this.children.filter((x) => x !== c); c.parentNode = null; return c; }
  get firstChild(): FakeEl | null { return this.children[0] ?? null; }
  get textContent(): string { return this.text + this.children.map((c) => c.textContent).join(''); }
  set textContent(v: string) { this.children = []; this.text = String(v); }
  get innerHTML(): string { throw new Error('watchdog used innerHTML'); }
  set innerHTML(_v: string) { throw new Error('watchdog used innerHTML'); }
  get outerHTML(): string { throw new Error('watchdog used outerHTML'); }
  insertAdjacentHTML(): void { throw new Error('watchdog used insertAdjacentHTML'); }
  all(): FakeEl[] { return [this, ...this.children.flatMap((c) => c.all())]; }
}

type Listener = () => void;
type Features = { randomUUID: boolean; AbortController: boolean; BroadcastChannel: boolean; locks: boolean; localStorage: 'ok' | 'missing' | 'throws' };
const ALL: Features = { randomUUID: true, AbortController: true, BroadcastChannel: true, locks: true, localStorage: 'ok' };

function watchdogPage(features: Features = ALL, opts: { root?: boolean } = {}) {
  const src = read(WATCHDOG);
  const html = new FakeEl('html');
  const head = html.appendChild(new FakeEl('head'));
  const body = new FakeEl('body');
  const rootEl = new FakeEl('div');
  rootEl.id = 'root';
  const listeners: Record<'window' | 'document', Record<string, Listener[]>> = { window: {}, document: {} };
  let now = 0;
  let seq = 0;
  const timers: Array<{ id: number; at: number; fn: Listener; every: number | null }> = [];
  const delays: number[] = [];
  const doc = {
    readyState: 'loading',
    documentElement: html,
    head,
    body: null as FakeEl | null,
    createElement: (t: string) => new FakeEl(t),
    getElementById: (id: string) => html.all().find((e) => e.id === id) ?? null,
    querySelector: (sel: string) => (sel.startsWith('#') ? html.all().find((e) => e.id === sel.slice(1)) ?? null : null),
    addEventListener: (t: string, fn: Listener) => { (listeners.document[t] ??= []).push(fn); },
    removeEventListener: (t: string, fn: Listener) => { listeners.document[t] = (listeners.document[t] ?? []).filter((f) => f !== fn); },
    write: () => { throw new Error('watchdog used document.write'); },
    writeln: () => { throw new Error('watchdog used document.writeln'); },
  };
  const ctx: Record<string, unknown> = {
    document: doc,
    navigator: features.locks ? { userAgent: 'fixture', locks: {} } : { userAgent: 'fixture' },
    crypto: features.randomUUID ? { randomUUID: () => '00000000-0000-4000-8000-000000000000', getRandomValues: (a: unknown) => a } : { getRandomValues: (a: unknown) => a },
    setTimeout: (fn: Listener, ms?: number) => { const id = ++seq; delays.push(ms ?? 0); timers.push({ id, at: now + (ms ?? 0), fn, every: null }); return id; },
    clearTimeout: (id: number) => { const i = timers.findIndex((t) => t.id === id); if (i >= 0) timers.splice(i, 1); },
    setInterval: (fn: Listener, ms?: number) => { const id = ++seq; delays.push(ms ?? 0); timers.push({ id, at: now + (ms ?? 0), fn, every: ms ?? 0 }); return id; },
    clearInterval: (id: number) => { const i = timers.findIndex((t) => t.id === id); if (i >= 0) timers.splice(i, 1); },
    addEventListener: (t: string, fn: Listener) => { (listeners.window[t] ??= []).push(fn); },
    removeEventListener: (t: string, fn: Listener) => { listeners.window[t] = (listeners.window[t] ?? []).filter((f) => f !== fn); },
  };
  if (features.AbortController) ctx.AbortController = function AbortController() {};
  if (features.BroadcastChannel) ctx.BroadcastChannel = function BroadcastChannel() {};
  if (features.localStorage === 'ok') ctx.localStorage = { getItem: () => null, setItem: () => undefined, removeItem: () => undefined };
  if (features.localStorage === 'throws') {
    Object.defineProperty(ctx, 'localStorage', { enumerable: true, configurable: true, get() { throw new Error('SecurityError: storage blocked'); } });
  }
  ctx.window = ctx;
  ctx.self = ctx;
  vm.createContext(ctx);
  vm.runInContext(src, ctx, { filename: 'wp-watchdog.js' });

  const fire = (target: 'window' | 'document', type: string) => {
    for (const fn of [...(listeners[target][type] ?? [])]) fn.call(target === 'window' ? ctx : doc);
    const prop = target === 'window' ? (ctx as Record<string, unknown>)[`on${type.toLowerCase()}`] : undefined;
    if (typeof prop === 'function') (prop as Listener).call(ctx);
  };
  return {
    ctx,
    delays,
    /** The parser reaches <body>: body + #root exist, then DOMContentLoaded. */
    domReady() {
      html.appendChild(body);
      if (opts.root !== false) body.appendChild(rootEl);
      doc.body = body;
      doc.readyState = 'interactive';
      fire('document', 'DOMContentLoaded');
      fire('window', 'DOMContentLoaded');
    },
    load() {
      doc.readyState = 'complete';
      fire('window', 'load');
    },
    advance(ms: number) {
      const end = now + ms;
      for (;;) {
        timers.sort((a, b) => a.at - b.at);
        const t = timers[0];
        if (!t || t.at > end) break;
        now = t.at;
        if (t.every !== null) t.at = now + Math.max(1, t.every); else timers.shift();
        t.fn();
      }
      now = end;
    },
    fallbacks: () => html.all().filter((e) => e.id === 'wp-fallback'),
    root: rootEl,
    body,
  };
}

function assertFallback(page: ReturnType<typeof watchdogPage>, label: string) {
  const f = page.fallbacks();
  assert.equal(f.length, 1, `${label}: expected exactly one #wp-fallback, got ${f.length}`);
  const el = f[0];
  assert.equal(el.parentNode, page.body, `${label}: fallback must be appended to <body>`);
  assert.equal(el.getAttribute('data-testid'), 'unsupported-browser', `${label}: data-testid`);
  assert.equal(el.getAttribute('role'), 'alert', `${label}: role`);
  const h1 = el.all().filter((e) => e.tagName === 'H1');
  assert.equal(h1.length, 1, `${label}: one h1`);
  assert.equal(h1[0].textContent, UNSUPPORTED_H1, `${label}: h1 copy (ux §3)`);
  assert.ok(el.all().some((e) => e !== el && e.tagName !== 'H1' && e.textContent === UNSUPPORTED_BODY), `${label}: body copy (ux §3) in its own element`);
  assert.equal(el.textContent, UNSUPPORTED_H1 + UNSUPPORTED_BODY, `${label}: no other text in the fallback`);
}

describe('wp-watchdog.js (spec §4.2a, AC-14, ux §3)', () => {
  test('static: exists, < 2 KB, parses as an ES5 classic script, no eval/Function/HTML sinks/document.write', () => {
    const buf = fs.readFileSync(WATCHDOG);
    assert.ok(buf.length < 2048, `wp-watchdog.js is ${buf.length} B (must be < 2 KB)`);
    const src = buf.toString('utf8');
    const espree = createRequire(createRequire(import.meta.url).resolve('eslint'))('espree') as {
      parse: (code: string, opts: object) => unknown;
    };
    assert.doesNotThrow(() => espree.parse(src, { ecmaVersion: 5, sourceType: 'script' }), 'not ES5 (or uses module syntax)');
    for (const bad of [/\beval\b/, /\bFunction\s*\(/, /innerHTML|outerHTML|insertAdjacentHTML/, /document\s*\.\s*write/, /createTextNode/, /setAttribute\s*\(\s*['"]on/i]) {
      assert.doesNotMatch(src, bad);
    }
  });

  test('supported browser that boots: no fallback, root untouched', () => {
    const page = watchdogPage();
    page.domReady();
    page.load();
    page.advance(5_000);
    page.ctx.__wpBooted = true;
    page.advance(60_000);
    assert.equal(page.fallbacks().length, 0);
    assert.notEqual(page.root.style.display, 'none');
  });

  test('supported browser that never boots: fallback exactly 20 s after window load, #root hidden', () => {
    const page = watchdogPage();
    page.domReady();
    page.load();
    assert.ok(page.delays.includes(20_000), `a 20 000 ms timer must start at load (delays: ${page.delays.join(',')})`);
    page.advance(19_999);
    assert.equal(page.fallbacks().length, 0, 'fallback before 20 s');
    page.advance(1);
    assertFallback(page, 'not booted');
    assert.equal(page.root.style.display, 'none', '#root hidden');
  });

  test('the 20 s count starts at load, not at script run (a slow bundle download never triggers it)', () => {
    const page = watchdogPage();
    assert.ok(!page.delays.some((d) => d >= 20_000), 'a ≥ 20 s timer started before load');
    page.advance(45_000);
    page.domReady();
    page.advance(45_000);
    assert.equal(page.fallbacks().length, 0, 'fallback before window load');
    page.load();
    page.advance(19_999);
    assert.equal(page.fallbacks().length, 0);
    page.advance(1);
    assertFallback(page, 'slow download');
  });

  test('only __wpBooted === true counts as booted', () => {
    const page = watchdogPage();
    page.domReady();
    page.load();
    page.ctx.__wpBooted = 'true';
    page.advance(20_000);
    assertFallback(page, "__wpBooted = 'true' (string)");
  });

  const MISSING_FEATURES: Array<{ label: string; f: Partial<Features> }> = [
    { label: 'crypto.randomUUID', f: { randomUUID: false } },
    { label: 'AbortController', f: { AbortController: false } },
    { label: 'BroadcastChannel', f: { BroadcastChannel: false } },
    { label: 'navigator.locks', f: { locks: false } },
    { label: 'window.localStorage (absent)', f: { localStorage: 'missing' } },
  ];
  for (const m of MISSING_FEATURES) {
    test(`missing ${m.label}: fallback at DOMContentLoaded (no wait for load), #root hidden, still one fallback later`, () => {
      const page = watchdogPage({ ...ALL, ...m.f });
      assert.equal(page.fallbacks().length, 0, 'nothing before <body> exists');
      page.domReady();
      page.advance(0);
      assertFallback(page, m.label);
      assert.equal(page.root.style.display, 'none');
      page.load();
      page.advance(30_000);
      assert.equal(page.fallbacks().length, 1, 'a second fallback was added');
    });
  }

  test('a localStorage whose access throws is not "unsupported" (the app shows storage blocked); no exception escapes', () => {
    const page = watchdogPage({ ...ALL, localStorage: 'throws' });
    page.domReady();
    page.advance(0);
    assert.equal(page.fallbacks().length, 0, 'throwing storage must not show the unsupported fallback');
    page.load();
    page.ctx.__wpBooted = true;
    page.advance(30_000);
    assert.equal(page.fallbacks().length, 0);
  });

  test('no #root in the page: the fallback still shows and nothing throws', () => {
    const page = watchdogPage(ALL, { root: false });
    page.domReady();
    page.load();
    page.advance(20_000);
    assertFallback(page, 'no #root');
  });
});

// R7 (S9 addendum; spec §4.2a behaviour 1, T6): a missing feature is final. The watchdog writes
// window.__wpUnsupported = true synchronously when the script runs (before DOMContentLoaded), so the app boot keeps the
// fallback; with every feature present (also storage that throws on access, or the 20 s timer fallback) it never
// writes the flag. Added cases only; the cases above are unchanged.
describe('wp-watchdog.js R7 flag window.__wpUnsupported (S9 addendum)', () => {
  const MISSING: Array<{ label: string; f: Partial<Features> }> = [
    { label: 'crypto.randomUUID', f: { randomUUID: false } },
    { label: 'AbortController', f: { AbortController: false } },
    { label: 'BroadcastChannel', f: { BroadcastChannel: false } },
    { label: 'navigator.locks', f: { locks: false } },
    { label: 'window.localStorage (absent)', f: { localStorage: 'missing' } },
  ];
  for (const m of MISSING) {
    test(`missing ${m.label}: __wpUnsupported === true at once, before DOMContentLoaded; stays true; fallback as before`, () => {
      const page = watchdogPage({ ...ALL, ...m.f });
      assert.strictEqual(page.ctx.__wpUnsupported, true, 'set synchronously when the script runs');
      assert.equal(page.fallbacks().length, 0, 'nothing shown before <body> exists');
      page.domReady();
      page.advance(0);
      assertFallback(page, m.label);
      page.load();
      page.advance(30_000);
      assert.strictEqual(page.ctx.__wpUnsupported, true);
    });
  }

  const never = (page: ReturnType<typeof watchdogPage>, label: string) => {
    assert.ok(!Object.prototype.hasOwnProperty.call(page.ctx, '__wpUnsupported'), `${label}: __wpUnsupported was written`);
  };

  test('all features present and the app boots: __wpUnsupported never written', () => {
    const page = watchdogPage();
    never(page, 'script run');
    page.domReady();
    page.load();
    page.ctx.__wpBooted = true;
    page.advance(60_000);
    never(page, 'after boot');
  });

  test('all features present, app never boots (20 s timer fallback): __wpUnsupported never written', () => {
    const page = watchdogPage();
    page.domReady();
    page.load();
    page.advance(20_000);
    assertFallback(page, 'timer fallback');
    never(page, 'timer fallback');
  });

  test('localStorage access throws (storage blocked, not unsupported): __wpUnsupported never written', () => {
    const page = watchdogPage({ ...ALL, localStorage: 'throws' });
    never(page, 'script run');
    page.domReady();
    page.load();
    page.ctx.__wpBooted = true;
    page.advance(30_000);
    never(page, 'after boot');
  });
});

// ------------------------------------------------------------------------------------------------------------------
// (7) repo wiring of S7 (plan Files that change)
// ------------------------------------------------------------------------------------------------------------------
describe('repo wiring (root scripts, eslint ignores, .gitignore)', () => {
  test('root package.json scripts = today\'s + exactly build:web-app and serve:web-app (no WP_WEB inline)', () => {
    const pkg = JSON.parse(read(path.join(root, 'package.json'))) as { scripts: Record<string, string> };
    assert.deepEqual(pkg.scripts, {
      lint: 'eslint . --max-warnings=0',
      typecheck: 'pnpm -r --if-present typecheck',
      test: 'pnpm -r --if-present test && bash scripts/tests/run.sh',
      'test:unit': 'pnpm -r --if-present test && bash scripts/tests/run.sh fast',
      'test:db': 'supabase test db',
      'test:functions': 'deno test --allow-all supabase/functions/_shared supabase/tests/functions',
      'test:e2e': 'pnpm --filter @wp/web --if-present test:e2e',
      'test:e2e:android': 'maestro test apps/mobile/.maestro',
      build: 'pnpm -r --if-present build',
      format: 'prettier --write .',
      'build:web-app': 'node scripts/web-app-build.ts',
      'serve:web-app': 'node scripts/web-app-serve.ts',
    });
  });

  test('eslint ignores build outputs and the ES5 watchdog, and still lints the two scripts', async () => {
    const { ESLint } = (await import('eslint')) as { ESLint: new (o: { cwd: string }) => { isPathIgnored: (p: string) => Promise<boolean> } };
    const eslint = new ESLint({ cwd: root });
    // .js paths only: eslint reports a file with no matching config (e.g. .html) as ignored anyway (vacuous).
    for (const p of ['apps/mobile/dist-web/_expo/static/js/web/entry-x.js', 'dist-web/a.js', '.vercel/output/static/a.js', 'scripts/web-app/static/wp-watchdog.js']) {
      assert.equal(await eslint.isPathIgnored(path.join(root, p)), true, `${p} must be ignored by eslint`);
    }
    for (const p of ['scripts/web-app-build.ts', 'scripts/web-app-serve.ts', 'scripts/tests/web-app-build.test.ts']) {
      assert.equal(await eslint.isPathIgnored(path.join(root, p)), false, `${p} must still be linted`);
    }
  });

  test('.gitignore ignores dist-web/ and .vercel/, not the watchdog source', () => {
    const ignored = (p: string) => spawnSync('git', ['check-ignore', '-q', '--no-index', p], { cwd: root }).status === 0;
    for (const p of ['apps/mobile/dist-web/index.html', 'dist-web/index.html', '.vercel/output/config.json', 'apps/mobile/.vercel/x']) {
      assert.equal(ignored(p), true, `${p} must be git-ignored`);
    }
    for (const p of ['scripts/web-app/static/wp-watchdog.js', 'scripts/web-app-build.ts', 'scripts/web-app-serve.ts']) {
      assert.equal(ignored(p), false, `${p} must not be git-ignored`);
    }
  });
});

// ------------------------------------------------------------------------------------------------------------------
// (8) 14 S15d, ruling R39 (spec §4.5 "Secret scope in the deploy job", T5 "R39 tests"): `BUILD_FORBIDDEN_ENV` and
// `checkExport(dir, env = {})` refuse any output text file holding the exact value (length ≥ 8) of a listed variable;
// reason `<file>: contains the value of <NAME>`, never the value; a shorter or empty value is ignored; with no `env`
// the reasons are exactly today's; `main()` passes `process.env`. Values are built at run time, never committed.
// ------------------------------------------------------------------------------------------------------------------
const R39_NAMES = ['SUPABASE_ACCESS_TOKEN', 'SUPABASE_DB_PASSWORD', 'PIN_LOGIN_FORWARD_SECRET', 'SUPABASE_SERVICE_ROLE_KEY', 'VERCEL_TOKEN'];
// Distinctive, not secret-shaped (no `sb_secret_`, no JWT, no variable name inside), so only the R39 scan can match.
const r39Value = (name: string) => ['r39', name.length.toString(36), 'Qz7vK2mWp4xT'].join('-');
type R39Module = { checkExport: (dir: string, env?: Env) => string[]; BUILD_FORBIDDEN_ENV?: readonly string[] };
async function loadR39(): Promise<R39Module> {
  return (await load()) as unknown as R39Module;
}
const COMMON_REL = [...JS_DIR, COMMON_CHUNK].join('/');

describe('S15d R39: checkExport value scan of BUILD_FORBIDDEN_ENV', () => {
  test('BUILD_FORBIDDEN_ENV is exported and equals the five names of spec §4.5, in order', async () => {
    const m = await loadR39();
    assert.ok(Array.isArray(m.BUILD_FORBIDDEN_ENV), 'scripts/web-app-build.ts must export the array BUILD_FORBIDDEN_ENV');
    assert.deepEqual([...(m.BUILD_FORBIDDEN_ENV ?? [])], R39_NAMES);
  });

  for (const name of R39_NAMES) {
    test(`refuses the value of ${name} in a JS chunk: exactly one reason naming ${name}, never the value`, async () => {
      const { checkExport } = await loadR39();
      const value = r39Value(name);
      assert.ok(value.length >= 8);
      const dir = tmpCopy(FIX_STATIC);
      try {
        fs.appendFileSync(jsPath(dir, COMMON_CHUNK), `\nglobalThis.__v = '${value}';\n`);
        const reasons = checkExport(dir, { [name]: value });
        assert.deepEqual(reasons, [`${COMMON_REL}: contains the value of ${name}`]);
        for (const r of reasons) assert.ok(!r.includes(value), 'a reason echoes the value');
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });
  }

  test('refuses a listed value in index.html too (every text file), reason names the file and the variable', async () => {
    const { checkExport } = await loadR39();
    const value = r39Value('VERCEL_TOKEN');
    const dir = tmpCopy(FIX_STATIC);
    try {
      const p = path.join(dir, 'index.html');
      fs.writeFileSync(p, read(p).replace('<title>', `<meta name="v" content="${value}" /><title>`));
      assert.deepEqual(checkExport(dir, { VERCEL_TOKEN: value }), ['index.html: contains the value of VERCEL_TOKEN']);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('a value of exactly 8 characters is refused; a 7-character and an empty value are ignored', async () => {
    const { checkExport } = await loadR39();
    const dir = tmpCopy(FIX_STATIC);
    try {
      fs.appendFileSync(jsPath(dir, COMMON_CHUNK), "\nglobalThis.__v = 'Zq7xK2mW';\n");
      assert.deepEqual(checkExport(dir, { SUPABASE_DB_PASSWORD: 'Zq7xK2mW' }), [`${COMMON_REL}: contains the value of SUPABASE_DB_PASSWORD`]);
      assert.deepEqual(checkExport(dir, { SUPABASE_DB_PASSWORD: 'Zq7xK2m' }), [], '7 characters must be ignored');
      assert.deepEqual(checkExport(dir, { SUPABASE_DB_PASSWORD: '' }), [], 'an empty value must be ignored');
      assert.deepEqual(checkExport(dir, { SUPABASE_DB_PASSWORD: undefined }), [], 'an unset value must be ignored');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('a variable not in the list is not scanned (the public anon key is meant to be in the bundle)', async () => {
    const { checkExport } = await loadR39();
    const dir = tmpCopy(FIX_STATIC);
    try {
      fs.appendFileSync(jsPath(dir, ENTRY_CHUNK), `\nglobalThis.__k = '${ANON_JWT}';\n`);
      assert.deepEqual(checkExport(dir, { EXPO_PUBLIC_SUPABASE_ANON_KEY: ANON_JWT }), []);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('checkExport(dir) with no env gives exactly today\'s reasons (clean fixture: none; planted: unchanged)', async () => {
    const { checkExport } = await loadR39();
    const value = r39Value('SUPABASE_ACCESS_TOKEN');
    const dir = tmpCopy(FIX_STATIC);
    try {
      fs.appendFileSync(jsPath(dir, COMMON_CHUNK), `\nglobalThis.__v = '${value}';\n`);
      assert.deepEqual(checkExport(dir), [], 'without env a listed value is not known, so nothing is refused');
      fs.writeFileSync(jsPath(dir, 'e2e-scan-9f8e7d6c5b4a.js'), 'globalThis.__x = 1;\n');
      const today = checkExport(dir);
      assert.ok(today.length > 0 && today.every((r) => !/contains the value of/.test(r)), `unexpected reasons: ${JSON.stringify(today)}`);
      const withEnv = checkExport(dir, { SUPABASE_ACCESS_TOKEN: value });
      assert.deepEqual(withEnv.filter((r) => !/contains the value of/.test(r)), today, 'existing reasons must not change');
      assert.deepEqual(withEnv.filter((r) => /contains the value of/.test(r)), [`${COMMON_REL}: contains the value of SUPABASE_ACCESS_TOKEN`]);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('CLI: main() passes process.env: a VERCEL_TOKEN value in the export → exit ≠ 0, no config.json, stderr names VERCEL_TOKEN, never the value', () => {
    const value = r39Value('VERCEL_TOKEN');
    const sb = sandbox((d) => fs.appendFileSync(path.join(d, ...JS_DIR, COMMON_CHUNK), `\nglobalThis.__v = '${value}';\n`));
    try {
      assert.ok(fs.existsSync(path.join(sb.exportDir, ...JS_DIR, COMMON_CHUNK)), 'fixture export lacks the common chunk');
      const r = runCli(sb, { ...GOOD_ENV, VERCEL_TOKEN: value });
      assert.doesNotMatch(r.stderr, MISSING);
      assert.notEqual(r.status, 0, 'expected a non-zero exit');
      assert.notEqual(r.status, null, 'killed, not exited');
      assert.ok(r.stderr.includes('contains the value of VERCEL_TOKEN'), `stderr does not name VERCEL_TOKEN: ${r.stderr.slice(0, 400)}`);
      assert.ok(!r.stderr.includes(value) && !r.stdout.includes(value), 'the value was printed');
      assert.equal(fs.existsSync(path.join(sb.dir, '.vercel', 'output', 'config.json')), false, 'config.json written after a refusal');
    } finally {
      sb.cleanup();
    }
  });

  test('CLI: the same export without VERCEL_TOKEN in the env builds (the refusal comes from the value, not the text)', () => {
    const value = r39Value('VERCEL_TOKEN');
    const sb = sandbox((d) => fs.appendFileSync(path.join(d, ...JS_DIR, COMMON_CHUNK), `\nglobalThis.__v = '${value}';\n`));
    try {
      const r = runCli(sb, GOOD_ENV);
      assert.equal(r.status, 0, `build exited ${r.status}: ${r.stderr.slice(0, 400)}`);
    } finally {
      sb.cleanup();
    }
  });
});
