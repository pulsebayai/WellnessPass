// 04 step A12 (AC-20, R-5; spec Scripts l.291, Test strategy §1 row 20; plan Deviation D-3, I-4, H-6): argument and
// target guards of `node scripts/seed-center-menu.ts --slug <slug> [--confirm-env=<ref>]` (env SUPABASE_URL,
// SUPABASE_SERVICE_ROLE_KEY). No database: every refusal must happen before any network call. Proof of "no network":
// the script runs under __fixtures__/no-network.mjs (node --import), which records every fetch / socket connect in a
// marker file and throws; each refusal asserts the marker stays empty, and a 15 s timeout catches a hang.
// The stack half (idempotent menu = MENU_DEFAULT, unknown slug → exit 2 with nothing written, no ledger/visit/audit
// rows) is in supabase/tests/functions/seed-center-menu.test.ts (CI functions job).
// H-6: every refusal also asserts the script exists (`doesNotMatch /ERR_MODULE_NOT_FOUND|Cannot find module/`), so a
// missing script never satisfies a refusal case.
// Red at the test commit: `Cannot find module …/scripts/seed-center-menu.ts` (every case).
// Test data: fixture center slug e2e-center (public); no real refs except the dev ref; a fake service key that must
// never be printed. No phone, name or PIN anywhere.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, '..', '..');
const script = path.join(root, 'scripts', 'seed-center-menu.ts');
const noNetwork = path.join(here, '__fixtures__', 'no-network.mjs');

const SLUG = 'e2e-center';
const LOCAL_URL = 'http://127.0.0.1:54321';
const DEV_REF = 'ywubiirafqprhipoihak';
const DEV_URL = `https://${DEV_REF}.supabase.co`;
const PROD_LIKE_REF = 'rryzbijeosprdxpscxsx'; // not an approved non-production ref → treated as production
const PROD_LIKE_URL = `https://${PROD_LIKE_REF}.supabase.co`;
/** Fake service key: distinctive, so any echo of it in stdout/stderr is found. */
const SERVICE_KEY = 'e2e-fake-service-key-A12-never-print-7f3c9d';
const MISSING = /ERR_MODULE_NOT_FOUND|Cannot find module/;

type Run = { status: number | null; stdout: string; stderr: string; network: string };

/** Runs the script; `url` undefined → SUPABASE_URL and the key are not set at all. */
function run(args: string[], url: string | undefined): Run {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wp-seed-center-menu-guard-'));
  const marker = path.join(dir, 'network.log');
  try {
    const env: Record<string, string> = { PATH: process.env.PATH ?? '', HOME: os.tmpdir(), NO_NETWORK_MARKER: marker };
    if (url !== undefined) Object.assign(env, { SUPABASE_URL: url, SUPABASE_SERVICE_ROLE_KEY: SERVICE_KEY });
    const r = spawnSync('node', ['--import', noNetwork, script, ...args], { encoding: 'utf8', timeout: 15_000, cwd: root, env });
    assert.equal(r.error, undefined, `spawn failed or timed out: ${r.error?.message}`);
    const network = fs.existsSync(marker) ? fs.readFileSync(marker, 'utf8') : '';
    return { status: r.status, stdout: r.stdout, stderr: r.stderr, network };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function assertKeyNotPrinted(r: Run, label: string) {
  assert.ok(!r.stdout.includes(SERVICE_KEY), `${label}: stdout holds the service key`);
  assert.ok(!r.stderr.includes(SERVICE_KEY), `${label}: stderr holds the service key`);
}

// Invalid by the center slug rule (isValidCenterSlug = DB centers.slug check): too short, uppercase, underscore,
// leading/trailing/double hyphen, path characters, reserved, too long; plus a missing value and no --slug at all.
const BAD_SLUG_ARGS: Array<{ label: string; args: string[]; url: string | undefined }> = [
  { label: 'no arguments', args: [], url: LOCAL_URL },
  { label: 'no arguments, no env', args: [], url: undefined },
  { label: '--confirm-env only', args: [`--confirm-env=${DEV_REF}`], url: LOCAL_URL },
  { label: '--slug without a value', args: ['--slug'], url: LOCAL_URL },
  { label: 'empty slug', args: ['--slug', ''], url: LOCAL_URL },
  { label: 'too short', args: ['--slug', 'ab'], url: LOCAL_URL },
  { label: 'uppercase', args: ['--slug', 'E2E-Center'], url: LOCAL_URL },
  { label: 'underscore', args: ['--slug', 'e2e_center'], url: LOCAL_URL },
  { label: 'leading hyphen', args: ['--slug', '-e2e-center'], url: LOCAL_URL },
  { label: 'trailing hyphen', args: ['--slug', 'e2e-center-'], url: LOCAL_URL },
  { label: 'double hyphen', args: ['--slug', 'e2e--center'], url: LOCAL_URL },
  { label: 'path characters', args: ['--slug', 'e2e-center/../x'], url: LOCAL_URL },
  { label: 'reserved', args: ['--slug', 'admin'], url: LOCAL_URL },
  { label: '41 characters', args: ['--slug', 'a'.repeat(41)], url: LOCAL_URL },
];

test('invalid-format slug or no --slug → exit 2, usage, 0 network', () => {
  for (const c of BAD_SLUG_ARGS) {
    const r = run(c.args, c.url);
    assert.doesNotMatch(r.stderr, MISSING, `${c.label}: script missing`);
    assert.equal(r.status, 2, `${c.label}: exit code (stderr: ${r.stderr})`);
    assert.match(r.stderr, /usage/i, `${c.label}: stderr has no usage text`);
    assert.match(r.stderr, /--slug/, `${c.label}: usage does not name --slug`);
    assert.equal(r.network, '', `${c.label}: made a network call:\n${r.network}`);
    assertKeyNotPrinted(r, c.label);
  }
});

const CONFIRM_REFUSALS: Array<{ label: string; args: string[] }> = [
  { label: 'prod-like URL, no --confirm-env', args: ['--slug', SLUG] },
  { label: 'prod-like URL, --confirm-env=<dev ref>', args: ['--slug', SLUG, `--confirm-env=${DEV_REF}`] },
  { label: 'prod-like URL, --confirm-env=<other ref>', args: ['--slug', SLUG, '--confirm-env=aaaaaaaaaaaaaaaaaaaa'] },
  { label: 'prod-like URL, empty --confirm-env', args: ['--slug', SLUG, '--confirm-env='] },
];

test('non-local URL without / with mismatched --confirm-env → non-zero, stderr names --confirm-env and the ref, 0 network (no-network.mjs)', () => {
  for (const c of CONFIRM_REFUSALS) {
    const r = run(c.args, PROD_LIKE_URL);
    assert.doesNotMatch(r.stderr, MISSING, `${c.label}: script missing`);
    assert.notEqual(r.status, 0, `${c.label}: exited 0`);
    assert.notEqual(r.status, null, `${c.label}: killed by a signal`);
    assert.match(r.stderr, /--confirm-env/, `${c.label}: stderr does not name --confirm-env (stderr: ${r.stderr})`);
    assert.match(r.stderr, new RegExp(PROD_LIKE_REF), `${c.label}: stderr does not name the target ref`);
    assert.equal(r.network, '', `${c.label}: made a network call before refusing:\n${r.network}`);
    assertKeyNotPrinted(r, c.label);
  }
});

// Same list as scripts/tests/bootstrap-guard.test.ts LOOK_ALIKES (02 step 33, verifier F3): neither local nor dev, and
// not https://<ref>.supabase.co, so no --confirm-env can match.
const LOOK_ALIKES = [
  `https://${DEV_REF}.supabase.co.evil.com`,
  `https://${DEV_REF}.supabase.com`,
  `https://${DEV_REF}.supabase.co@${PROD_LIKE_REF}.supabase.co`,
  `https://${DEV_REF}.supabase.co:443@evil.com`,
  'http://127.0.0.1:1@x.supabase.co',
  'http://localhost:1@x.supabase.co',
  'http://127.0.0.1.evil.com:54321',
  `http://${DEV_REF}.supabase.co`,
  `HTTPS://${DEV_REF.toUpperCase()}.SUPABASE.CO.EVIL.COM`,
  'HTTP://127.0.0.1:1@X.SUPABASE.CO',
];

test('bootstrap-guard LOOK_ALIKES refused before any network call', () => {
  for (const url of LOOK_ALIKES) {
    for (const args of [['--slug', SLUG], ['--slug', SLUG, `--confirm-env=${DEV_REF}`]]) {
      const label = `${url} ${args.slice(2).join(' ')}`.trim();
      const r = run(args, url);
      assert.doesNotMatch(r.stderr, MISSING, `${label}: script missing`);
      assert.notEqual(r.status, 0, `${label}: exited 0`);
      assert.notEqual(r.status, null, `${label}: killed by a signal`);
      assert.match(r.stderr, /refusing/i, `${label}: stderr has no refusal (stderr: ${r.stderr})`);
      assert.equal(r.network, '', `${label}: made a network call before refusing:\n${r.network}`);
      assertKeyNotPrinted(r, label);
    }
  }
});

test('never prints the service key', () => {
  // Every refusal above, plus local and dev targets that pass the guard and reach the (blocked) network: the failure
  // path after the client exists must not echo the key either.
  for (const c of BAD_SLUG_ARGS) assertKeyNotPrinted(run(c.args, c.url), c.label);
  for (const c of CONFIRM_REFUSALS) assertKeyNotPrinted(run(c.args, PROD_LIKE_URL), c.label);
  for (const url of [LOCAL_URL, DEV_URL]) {
    const label = `${url} --slug ${SLUG} (network blocked)`;
    const r = run(['--slug', SLUG], url);
    assert.doesNotMatch(r.stderr, MISSING, `${label}: script missing`);
    assert.notEqual(r.status, 0, `${label}: exited 0 although every network call failed`);
    assert.notEqual(r.network, '', `${label}: the guard refused an approved target (no network attempt)`);
    assertKeyNotPrinted(r, label);
  }
});

// ---- maint pre-staging S1 (plan §2.3, D-31): a STAGING_REFS ref is honoured only with --fixtures (seed-fixtures.ts);
// seed-center-menu.ts calls the guard without the flag, so a staging target still needs --confirm-env=<ref>.
// Mechanism: __fixtures__/staging-mirror.ts (temp mirror of scripts/ whose assert-dev-ref.sh lists FAKE_STAGING_REF).
import { FAKE_STAGING_REF, makeStagingMirror } from './__fixtures__/staging-mirror.ts';

test('S1: a STAGING_REFS ref without --confirm-env is refused (exit 3) before any network call', () => {
  const m = makeStagingMirror();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wp-seed-center-menu-guard-'));
  const marker = path.join(dir, 'network.log');
  try {
    const env = { PATH: process.env.PATH ?? '', HOME: os.tmpdir(), NO_NETWORK_MARKER: marker, SUPABASE_URL: `https://${FAKE_STAGING_REF}.supabase.co`, SUPABASE_SERVICE_ROLE_KEY: SERVICE_KEY };
    const r = spawnSync('node', ['--import', noNetwork, path.join(m.scripts, 'seed-center-menu.ts'), '--slug', SLUG], { encoding: 'utf8', timeout: 15_000, cwd: root, env });
    assert.equal(r.error, undefined, `spawn failed or timed out: ${r.error?.message}`);
    assert.doesNotMatch(r.stderr, MISSING, `mirror broken (stderr: ${r.stderr})`);
    assert.equal(r.status, 3, `want 3, got ${r.status} (stderr: ${r.stderr})`);
    assert.match(r.stderr, /--confirm-env/);
    assert.match(r.stderr, new RegExp(FAKE_STAGING_REF));
    assert.equal(fs.existsSync(marker) ? fs.readFileSync(marker, 'utf8') : '', '', 'made a network call');
    assertKeyNotPrinted({ status: r.status, stdout: r.stdout, stderr: r.stderr, network: '' }, 'staging ref');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    m.cleanup();
  }
});
