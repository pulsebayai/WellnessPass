// 03 A16 (AC-30, D-43; spec NFR -> Security): scripts/seed-volume.ts must run both guards before any network call or
// psql connection: `assert-dev-db-url.sh "$DEV_DB_URL"`, `assert-dev-ref.sh "$SUPABASE_URL"`, and then the ref parsed
// from SUPABASE_URL must equal the ref from DEV_DB_URL (local: both local). Any failure -> exit 3, nothing sent.
// Proof of "nothing sent": the script runs under __fixtures__/no-network.mjs (node --import), which records every
// fetch / socket connect in a marker file and throws; __fixtures__/psql-stub is first on PATH and logs every psql call.
// Each case asserts exit 3, an empty network marker and an empty psql log; a 15 s timeout catches a hang.
// The volume-timing.test.sh cases of this file are added in A17.
// Test data: dev ref only; other refs, hosts and passwords are fake. Nothing here prints a URL or password: failure
// messages show counts and redacted output only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const here = path.dirname(fileURLToPath(import.meta.url));
const script = path.join(here, '..', 'seed-volume.ts');
const noNetwork = path.join(here, '__fixtures__', 'no-network.mjs');
const psqlStubDir = path.join(here, '__fixtures__', 'psql-stub');

const DEV = 'ywubiirafqprhipoihak';
const OTHER = 'otherrefxxxxxxxxxxxx'; // fake 20-char ref, approved nowhere
const PW = 'fakeTestPw0002'; // fake password; must never be printed
const POOLER = 'aws-0-ap-south-1.pooler.supabase.com';

const DB_DEV_POOLER = `postgresql://postgres.${DEV}:${PW}@${POOLER}:5432/postgres`;
const DB_DEV_DIRECT = `postgresql://postgres:${PW}@db.${DEV}.supabase.co:5432/postgres`;
const DB_LOCAL = 'postgresql://postgres:postgres@127.0.0.1:54322/postgres';
const DB_OTHER = `postgresql://postgres.${OTHER}:${PW}@${POOLER}:5432/postgres`;
const DB_LOOKALIKE = `postgresql://postgres:${PW}@db.${DEV}.supabase.co.evil.test:5432/postgres`;

const API_DEV = `https://${DEV}.supabase.co`;
const API_LOCAL = 'http://127.0.0.1:54321';
const API_OTHER = `https://${OTHER}.supabase.co`;
const API_LOOKALIKE = `https://${DEV}.supabase.co.evil.test`;

type Run = { status: number | null; stdout: string; stderr: string; networkCalls: number; psqlCalls: number };

const countLines = (file: string) =>
  fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\n').filter((l) => l.trim() !== '').length : 0;

function runSeed(dbUrl: string, apiUrl: string): Run {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wp-seed-volume-guard-'));
  const marker = path.join(dir, 'network.log');
  const psqlLog = path.join(dir, 'psql.log');
  try {
    const r = spawnSync('node', ['--import', noNetwork, script], {
      encoding: 'utf8',
      timeout: 15_000,
      env: {
        ...process.env,
        PATH: `${psqlStubDir}${path.delimiter}${process.env.PATH ?? ''}`,
        DEV_DB_URL: dbUrl,
        SUPABASE_URL: apiUrl,
        SUPABASE_SERVICE_ROLE_KEY: 'x',
        FIXTURE_PIN: '482915',
        NO_NETWORK_MARKER: marker,
        PSQL_STUB_LOG: psqlLog,
      },
    });
    assert.equal(r.error, undefined, `spawn failed or timed out: ${r.error?.name ?? ''}`);
    return { status: r.status, stdout: r.stdout, stderr: r.stderr, networkCalls: countLines(marker), psqlCalls: countLines(psqlLog) };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/** One line of output (the first error line, else the first line) with every URL and the password masked. */
function redacted(text: string, secrets: string[]): string {
  const lines = text.split('\n').filter((l) => l.trim() !== '');
  let t = lines.find((l) => /error/i.test(l)) ?? lines[0] ?? '';
  for (const s of [...secrets].sort((a, b) => b.length - a.length)) if (s) t = t.split(s).join('<redacted>');
  return t.split(PW).join('<pw>');
}

function assertRefusedNothingSent(label: string, dbUrl: string, apiUrl: string) {
  const r = runSeed(dbUrl, apiUrl);
  const out = `${r.stdout}\n${r.stderr}`;
  assert.equal(r.status, 3, `${label}: want exit 3, got ${r.status} -- ${redacted(r.stderr || r.stdout, [dbUrl, apiUrl])}`);
  assert.equal(r.networkCalls, 0, `${label}: ${r.networkCalls} network attempt(s) before refusing`);
  assert.equal(r.psqlCalls, 0, `${label}: ${r.psqlCalls} psql call(s) before refusing`);
  if (dbUrl) assert.ok(!out.includes(dbUrl), `${label}: output holds DEV_DB_URL`);
  assert.ok(!out.includes(PW), `${label}: output holds the DB password`);
}

test('seed-volume.ts with refused DEV_DB_URL -> exit 3, 0 network, psql log empty', () => {
  assertRefusedNothingSent('other ref pooler', DB_OTHER, API_LOCAL);
  assertRefusedNothingSent('look-alike direct host', DB_LOOKALIKE, API_LOCAL);
  assertRefusedNothingSent('empty DEV_DB_URL', '', API_LOCAL);
});

test('seed-volume.ts with refused SUPABASE_URL -> exit 3, 0 network, psql log empty', () => {
  assertRefusedNothingSent('other ref API URL, local DB', DB_LOCAL, API_OTHER);
  assertRefusedNothingSent('look-alike API host, local DB', DB_LOCAL, API_LOOKALIKE);
  assertRefusedNothingSent('other ref API URL, dev DB', DB_DEV_POOLER, API_OTHER);
});

test('seed-volume.ts with SUPABASE_URL ref != DEV_DB_URL ref (each accepted alone) -> exit 3, 0 network, psql log empty', () => {
  assertRefusedNothingSent('dev pooler DB + local API', DB_DEV_POOLER, API_LOCAL);
  assertRefusedNothingSent('dev direct DB + local API', DB_DEV_DIRECT, API_LOCAL);
  assertRefusedNothingSent('local DB + dev API', DB_LOCAL, API_DEV);
});

// ---------------------------------------------------------------------------------------------------------------
// 03 A17 (AC-30, D-43, P-9 as ruled): scripts/tests/volume-timing.test.sh modes. The script is tester-owned, so these
// cases are expected green at the test: commit; the verifier inverts the thresholds and the NOT RUN exit code in a
// scratch copy and confirms they go red. psql-stub and curl-stub are first on PATH and log every call (never the
// arguments); canned replies come from a temp dir (PSQL_STUB_RESPONSES / CURL_STUB_RESPONSES), so the "local" target
// below is never contacted. Results go to a temp TIMING_RESULTS_DIR, never the repo's test-results/.

const timingScript = path.join(here, 'volume-timing.test.sh');
const curlStubDir = path.join(here, '__fixtures__', 'curl-stub');

const PW_T = 'fakeTestPw0003'; // fake password of the accepted local URL; must never be printed
const DB_LOCAL_PW = `postgresql://postgres:${PW_T}@127.0.0.1:54322/postgres`;
const DB_DEV_POOLER_T = `postgresql://postgres.${DEV}:${PW_T}@${POOLER}:5432/postgres`;
const DB_OTHER_T = `postgresql://postgres.${OTHER}:${PW_T}@${POOLER}:5432/postgres`;
const DB_LOOKALIKE_T = `postgresql://postgres:${PW_T}@db.${DEV}.supabase.co.evil.test:5432/postgres`;
const ANON_T = 'fake-anon-key-a17-0000';
const PIN_T = '482915';
const NOT_RUN = 'NOT RUN: DEV_DB_URL secret missing (owner action)';

const VOL_A = '00000000-0000-4000-8000-00000000a17a';
const HEAVY = '00000000-0000-4000-8000-00000000a17b';
const T6_MID = '00000000-0000-4000-8000-00000000a17c';
const b64url = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
const FAKE_TOKEN = `${b64url({ alg: 'HS256', typ: 'JWT' })}.${b64url({
  sub: '00000000-0000-4000-8000-00000000a171', session_id: '00000000-0000-4000-8000-00000000a172', role: 'authenticated',
})}.fakesigA17`;

// 03 F1 (D-43 amended, owner 5 Dec): T6 pins console-admin with `x-region: ap-south-1` and fails unless every reply's
// `x-sb-edge-region` is ap-south-1. The curl stub writes reply headers for `-D` from console-admin.headers (default
// below: pinned, so the A17 cases keep their meaning) or console-admin.headers.<n> for the n-th call only, and logs
// the request's x-region value (nothing else) to CURL_STUB_REGION_LOG.
const PINNED_HDR = 'x-sb-edge-region: ap-south-1';
type Stubs = {
  counts?: string; explainMs?: Partial<Record<'T1' | 'T2' | 'T3' | 'T4' | 'T5', number[]>>;
  /** console-admin reply headers for every call (null: none); default PINNED_HDR. */
  consoleHeaders?: string | null;
  /** console-admin reply headers for the n-th call only (1-based), overriding consoleHeaders. */
  consoleHeadersNth?: Record<number, string>;
};
type TimingRun = {
  status: number | null; stdout: string; stderr: string; timing: string | null;
  psqlCalls: number; curlCalls: string[]; secrets: string[];
  /** one "<kind> x-region=<value|none>" line per curl call */
  regionCalls: string[];
};

/** 3 warm-ups + 30 measured "Execution Time" lines, as psql -At prints EXPLAIN (FORMAT JSON). */
const explainOut = (measured: number[]) =>
  [900, 900, 900, ...measured].map((ms) => `  "Execution Time": ${ms.toFixed(3)}`).join('\n') + '\n';
const fast = () => Array.from({ length: 30 }, (_, i) => 1 + i / 100);

function runTiming(args: string[], env: Record<string, string | undefined>, stubs: Stubs = {}): TimingRun {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wp-volume-timing-'));
  const psqlLog = path.join(dir, 'psql.log');
  const curlLog = path.join(dir, 'curl.log');
  const regionLog = path.join(dir, 'region.log');
  const results = path.join(dir, 'results');
  const psqlRes = path.join(dir, 'psql-res');
  const curlRes = path.join(dir, 'curl-res');
  fs.mkdirSync(psqlRes);
  fs.mkdirSync(curlRes);
  fs.writeFileSync(path.join(psqlRes, 'counts.out'), `${stubs.counts ?? `50003|2000|2|${VOL_A}|${HEAVY}|${T6_MID}`}\n`);
  for (const t of ['T1', 'T2', 'T3', 'T4', 'T5'] as const) {
    fs.writeFileSync(path.join(psqlRes, `${t}.out`), explainOut(stubs.explainMs?.[t] ?? fast()));
  }
  fs.writeFileSync(path.join(curlRes, 'pin-login.json'), JSON.stringify({ access_token: FAKE_TOKEN, refresh_token: 'fake-refresh-a17' }));
  fs.writeFileSync(path.join(curlRes, 'console-admin.json'), JSON.stringify({ ok: true, entryId: HEAVY, subscriptionId: VOL_A, balance: 1 }));
  fs.writeFileSync(path.join(curlRes, 'rest.json'), '[]');
  const hdr = stubs.consoleHeaders === undefined ? PINNED_HDR : stubs.consoleHeaders;
  if (hdr !== null) fs.writeFileSync(path.join(curlRes, 'console-admin.headers'), `${hdr}\n`);
  for (const [n, h] of Object.entries(stubs.consoleHeadersNth ?? {})) {
    fs.writeFileSync(path.join(curlRes, `console-admin.headers.${n}`), `${h}\n`);
  }
  // Only the variables this case sets: nothing from the caller's environment can point the script elsewhere.
  const base: Record<string, string | undefined> = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (/^(PG|DEV_DB_URL$|SUPABASE_|FIXTURE_PIN$|TIMING_RESULTS_DIR$)/.test(k)) continue;
    base[k] = v;
  }
  try {
    const r = spawnSync('bash', [timingScript, ...args], {
      encoding: 'utf8',
      timeout: 60_000,
      env: {
        ...base,
        PATH: [psqlStubDir, curlStubDir, process.env.PATH ?? ''].join(path.delimiter),
        PSQL_STUB_LOG: psqlLog,
        CURL_STUB_LOG: curlLog,
        CURL_STUB_REGION_LOG: regionLog,
        PSQL_STUB_RESPONSES: psqlRes,
        CURL_STUB_RESPONSES: curlRes,
        TIMING_RESULTS_DIR: results,
        SUPABASE_ANON_KEY: ANON_T,
        FIXTURE_PIN: PIN_T,
        ...env,
      } as NodeJS.ProcessEnv,
    });
    assert.equal(r.error, undefined, `spawn failed or timed out: ${r.error?.name ?? ''}`);
    const timingFile = path.join(results, 'timing.txt');
    const curlCalls = fs.existsSync(curlLog) ? fs.readFileSync(curlLog, 'utf8').split('\n').filter((l) => l.trim() !== '') : [];
    const secrets = [env.DEV_DB_URL ?? '', env.SUPABASE_URL ?? ''].filter((s) => s !== '');
    return {
      status: r.status, stdout: r.stdout, stderr: r.stderr,
      timing: fs.existsSync(timingFile) ? fs.readFileSync(timingFile, 'utf8') : null,
      psqlCalls: countLines(psqlLog), curlCalls, secrets,
      regionCalls: fs.existsSync(regionLog) ? fs.readFileSync(regionLog, 'utf8').split('\n').filter((l) => l.trim() !== '') : [],
    };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

const shown = (r: TimingRun) => redacted(`${r.stdout}\n${r.stderr}`, r.secrets).split(PW_T).join('<pw>');

/** Nothing printed or written holds a DB URL, password, PIN, anon key or token. */
function assertNoLeak(label: string, r: TimingRun) {
  const all = `${r.stdout}\n${r.stderr}\n${r.timing ?? ''}`;
  assert.ok(!/postgres(ql)?:\/\//.test(all), `${label}: output holds a postgres URL`);
  for (const [name, s] of [['DEV_DB_URL', r.secrets[0] ?? ''], ['password', PW_T], ['FIXTURE_PIN', PIN_T],
    ['anon key', ANON_T], ['access token', FAKE_TOKEN], ['pooler host', POOLER]] as const) {
    if (s) assert.ok(!all.includes(s), `${label}: output holds the ${name}`);
  }
}

function assertRefusedNoCalls(label: string, dbUrl: string, apiUrl: string) {
  const r = runTiming(['--full'], { DEV_DB_URL: dbUrl, SUPABASE_URL: apiUrl });
  assert.equal(r.status, 3, `${label}: want exit 3, got ${r.status} -- ${shown(r)}`);
  assert.equal(r.psqlCalls, 0, `${label}: ${r.psqlCalls} psql call(s) before refusing`);
  assert.equal(r.curlCalls.length, 0, `${label}: ${r.curlCalls.length} curl call(s) before refusing`);
  assertNoLeak(label, r);
}

test('volume-timing.test.sh: no args -> --self-test: p95 maths on fixed samples, no connection (0 psql, 0 curl calls)', () => {
  for (const args of [[], ['--self-test']]) {
    const r = runTiming(args, {});
    const label = args.length ? '--self-test' : 'no args';
    assert.equal(r.status, 0, `${label}: want exit 0, got ${r.status} -- ${shown(r)}`);
    assert.match(r.stdout, /volume-timing self-test: all cases pass/, `${label}: self-test summary missing`);
    assert.equal(r.psqlCalls, 0, `${label}: ${r.psqlCalls} psql call(s)`);
    assert.equal(r.curlCalls.length, 0, `${label}: ${r.curlCalls.length} curl call(s)`);
    assert.equal(r.timing, null, `${label}: self-test wrote timing.txt`);
  }
});

test('volume-timing.test.sh --full with DEV_DB_URL empty or unset -> NOT RUN in stdout and timing.txt, ::warning::, exit 0, 0 psql/curl calls', () => {
  for (const [label, env] of [['empty', { DEV_DB_URL: '', SUPABASE_URL: `https://${DEV}.supabase.co` }],
    ['unset', { DEV_DB_URL: undefined, SUPABASE_URL: `https://${DEV}.supabase.co` }]] as const) {
    const r = runTiming(['--full'], env);
    assert.equal(r.status, 0, `${label}: want exit 0, got ${r.status} -- ${shown(r)}`);
    assert.ok(r.stdout.includes(NOT_RUN), `${label}: stdout lacks "${NOT_RUN}"`);
    assert.ok(r.timing?.includes(NOT_RUN), `${label}: timing.txt lacks "${NOT_RUN}"`);
    assert.ok(r.stdout.split('\n').some((l) => l.startsWith('::warning::')), `${label}: no ::warning:: line`);
    assert.equal(r.psqlCalls, 0, `${label}: ${r.psqlCalls} psql call(s)`);
    assert.equal(r.curlCalls.length, 0, `${label}: ${r.curlCalls.length} curl call(s)`);
  }
});

test('volume-timing.test.sh --full with a refused DEV_DB_URL -> exit 3, 0 psql calls', () => {
  assertRefusedNoCalls('other ref pooler, local API', DB_OTHER_T, API_LOCAL);
  assertRefusedNoCalls('look-alike direct host, local API', DB_LOOKALIKE_T, API_LOCAL);
  assertRefusedNoCalls('other ref pooler, dev API', DB_OTHER_T, API_DEV);
});

test('volume-timing.test.sh --full, DEV_DB_URL and SUPABASE_URL each accepted alone but refs differ -> exit 3, 0 psql and 0 curl calls', () => {
  assertRefusedNoCalls('dev pooler DB + local API', DB_DEV_POOLER_T, API_LOCAL);
  assertRefusedNoCalls('local DB + dev API', DB_LOCAL_PW, API_DEV);
});

test('volume-timing.test.sh --full with a refused SUPABASE_URL -> exit 3, 0 psql and 0 curl calls', () => {
  assertRefusedNoCalls('other ref API, local DB', DB_LOCAL_PW, API_OTHER);
  assertRefusedNoCalls('look-alike API host, local DB', DB_LOCAL_PW, API_LOOKALIKE);
  assertRefusedNoCalls('other ref API, dev DB', DB_DEV_POOLER_T, API_OTHER);
  assertRefusedNoCalls('empty API URL, local DB', DB_LOCAL_PW, '');
});

test('volume-timing.test.sh --full, local URL, stub counts below 50,000 ledger / 2,000 members -> non-zero exit (not 3), before any curl call', () => {
  for (const [label, counts] of [['49,999 ledger rows', `49999|2000|2|${VOL_A}|${HEAVY}|${T6_MID}`],
    ['1,999 members', `50003|1999|2|${VOL_A}|${HEAVY}|${T6_MID}`]] as const) {
    const r = runTiming(['--full'], { DEV_DB_URL: DB_LOCAL_PW, SUPABASE_URL: API_LOCAL }, { counts });
    assert.ok(r.status !== 0 && r.status !== 3, `${label}: want a non-zero exit other than 3, got ${r.status} -- ${shown(r)}`);
    assert.ok(r.psqlCalls >= 1, `${label}: the counts query never ran (exit came from somewhere else) -- ${shown(r)}`);
    assert.equal(r.curlCalls.length, 0, `${label}: ${r.curlCalls.length} curl call(s) before the counts check failed`);
    assert.match(r.timing ?? '', /short seed/, `${label}: timing.txt does not record the short seed`);
    assertNoLeak(label, r);
  }
});

test('volume-timing.test.sh --full, local URL, stub EXPLAIN times with p95 > 50 ms -> non-zero exit; timing.txt names the query', () => {
  const env = { DEV_DB_URL: DB_LOCAL_PW, SUPABASE_URL: API_LOCAL };
  // Control: every query fast → the same stubs pass, so the breach below is the only difference.
  const ok = runTiming(['--full'], env);
  assert.equal(ok.status, 0, `control (all p95 ≤ 50 ms): want exit 0, got ${ok.status} -- ${shown(ok)}`);
  assert.match(ok.timing ?? '', /RESULT: PASS/, 'control: timing.txt lacks RESULT: PASS');
  assert.equal(ok.curlCalls.filter((c) => c.endsWith('pin-login')).length, 2, 'control: want exactly 2 pin-login sign-ins');
  assert.equal(ok.curlCalls.filter((c) => c.endsWith('console-admin')).length, 20, 'control: want 20 T6 ledger.grant calls');
  for (const t of ['T1', 'T2', 'T3', 'T4', 'T5', 'T6']) {
    assert.match(ok.timing ?? '', new RegExp(`^${t} .*PASS$`, 'm'), `control: timing.txt has no PASS line for ${t}`);
  }
  // Breach: 28 fast samples + 2 × 50.1 ms in T3 → nearest-rank p95 (29th of 30) = 50.1 > 50.
  const r = runTiming(['--full'], env, { explainMs: { T3: [...fast().slice(0, 28), 50.1, 50.1] } });
  assert.ok(r.status !== 0 && r.status !== 3, `T3 p95 50.1 ms: want a non-zero exit other than 3, got ${r.status} -- ${shown(r)}`);
  assert.match(r.timing ?? '', /^T3 .*50\.1.*FAIL$/m, 'timing.txt does not name T3 with its p95 and FAIL');
  assert.doesNotMatch(r.timing ?? '', /^T[1245] .*FAIL$/m, 'timing.txt fails a query that was fast');
  assert.match(r.timing ?? '', /RESULT: FAIL/, 'timing.txt lacks RESULT: FAIL');
  assertNoLeak('T3 breach', r);
});

test('volume-timing.test.sh: nothing printed holds the URL or password', () => {
  const runs: Array<[string, TimingRun]> = [
    ['NOT RUN', runTiming(['--full'], { DEV_DB_URL: '', SUPABASE_URL: API_LOCAL })],
    ['refused DB', runTiming(['--full'], { DEV_DB_URL: DB_OTHER_T, SUPABASE_URL: API_LOCAL })],
    ['refs differ', runTiming(['--full'], { DEV_DB_URL: DB_DEV_POOLER_T, SUPABASE_URL: API_LOCAL })],
    ['short seed', runTiming(['--full'], { DEV_DB_URL: DB_LOCAL_PW, SUPABASE_URL: API_LOCAL }, { counts: `10|10|2|${VOL_A}|${HEAVY}|${T6_MID}` })],
    ['full pass', runTiming(['--full'], { DEV_DB_URL: DB_LOCAL_PW, SUPABASE_URL: API_LOCAL })],
    ['breach', runTiming(['--full'], { DEV_DB_URL: DB_LOCAL_PW, SUPABASE_URL: API_LOCAL }, { explainMs: { T1: Array(30).fill(80) } })],
  ];
  for (const [label, r] of runs) {
    assertNoLeak(label, r);
    const all = `${r.stdout}\n${r.stderr}\n${r.timing ?? ''}`;
    for (const s of r.secrets) assert.ok(!all.includes(s), `${label}: output holds a target URL`);
  }
});

// ---------------------------------------------------------------------------------------------------------------
// 03 F1 (AC-30 T6, D-43 amended 5 Dec): console-admin pinned to ap-south-1; every reply must come from ap-south-1.

test('volume-timing.test.sh --full: every T6 console-admin call sends x-region: ap-south-1; sign-ins and T1–T5 HTTP calls send none', () => {
  const r = runTiming(['--full'], { DEV_DB_URL: DB_LOCAL_PW, SUPABASE_URL: API_LOCAL });
  assert.equal(r.status, 0, `pinned replies: want exit 0, got ${r.status} -- ${shown(r)}`);
  const ca = r.regionCalls.filter((l) => l.startsWith('console-admin '));
  assert.equal(ca.length, 20, `want 20 console-admin calls in the region log, got ${ca.length}`);
  for (const [i, l] of ca.entries()) assert.equal(l, 'console-admin x-region=ap-south-1', `console-admin call ${i + 1} did not send x-region: ap-south-1 (${l})`);
  const other = r.regionCalls.filter((l) => !l.startsWith('console-admin '));
  assert.equal(other.length, 2 + 5 * 10, `want 2 pin-login + 50 rest calls, got ${other.length}`);
  for (const l of other) assert.match(l, / x-region=none$/, `T6 pin leaked into a non-T6 call: ${l}`);
  assertNoLeak('pinned pass', r);
});

test('volume-timing.test.sh --full: every reply x-sb-edge-region ap-south-1 -> T6 PASS, exit 0', () => {
  for (const [label, consoleHeaders] of [['lower-case header', PINNED_HDR],
    ['mixed-case header, other headers too', 'Content-Type: application/json\nX-SB-Edge-Region: ap-south-1\nx-served-by: test']] as const) {
    const r = runTiming(['--full'], { DEV_DB_URL: DB_LOCAL_PW, SUPABASE_URL: API_LOCAL }, { consoleHeaders });
    assert.equal(r.status, 0, `${label}: want exit 0, got ${r.status} -- ${shown(r)}`);
    assert.match(r.timing ?? '', /^T6 .*ap-south-1.*PASS$/m, `${label}: timing.txt has no T6 PASS line naming ap-south-1`);
    assert.doesNotMatch(r.timing ?? '', /FAIL/, `${label}: timing.txt has a FAIL`);
    assert.match(r.timing ?? '', /RESULT: PASS/, `${label}: timing.txt lacks RESULT: PASS`);
    assertNoLeak(label, r);
  }
});

test('volume-timing.test.sh --full: a reply from another region (or none) -> T6 FAIL with a region line, exit 1; T1–T5 unaffected', () => {
  const cases: Array<[string, Stubs, string, number]> = [
    ['every reply us-east-2', { consoleHeaders: 'x-sb-edge-region: us-east-2' }, 'us-east-2', 1],
    ['every reply ap-south-2 (look-alike)', { consoleHeaders: 'x-sb-edge-region: ap-south-2' }, 'ap-south-2', 1],
    ['no x-sb-edge-region header', { consoleHeaders: 'content-type: application/json' }, 'none', 1],
    ['no reply headers at all', { consoleHeaders: null }, 'none', 1],
    ['only call 7 of 20 from us-west-1', { consoleHeadersNth: { 7: 'x-sb-edge-region: us-west-1' } }, 'us-west-1', 7],
    ['only the last call from eu-central-1', { consoleHeadersNth: { 20: 'x-sb-edge-region: eu-central-1' } }, 'eu-central-1', 20],
  ];
  for (const [label, stubs, region, call] of cases) {
    const r = runTiming(['--full'], { DEV_DB_URL: DB_LOCAL_PW, SUPABASE_URL: API_LOCAL }, stubs);
    assert.equal(r.status, 1, `${label}: want exit 1, got ${r.status} -- ${shown(r)}`);
    const t6 = (r.timing ?? '').split('\n').filter((l) => l.startsWith('T6 '));
    assert.equal(t6.length, 1, `${label}: want one T6 line in timing.txt, got ${t6.length}`);
    assert.match(t6[0], /FAIL/, `${label}: T6 line is not a FAIL: ${t6[0]}`);
    assert.match(t6[0], /region/, `${label}: T6 line does not name the region: ${t6[0]}`);
    assert.ok(t6[0].includes(`call ${call}:`), `${label}: T6 line does not name call ${call}: ${t6[0]}`);
    assert.ok(t6[0].includes(`region ${region},`), `${label}: T6 line does not report region ${region}: ${t6[0]}`);
    assert.ok(t6[0].includes('ap-south-1'), `${label}: T6 line does not name the wanted region: ${t6[0]}`);
    for (const t of ['T1', 'T2', 'T3', 'T4', 'T5']) {
      assert.match(r.timing ?? '', new RegExp(`^${t} .*PASS$`, 'm'), `${label}: ${t} no longer passes`);
    }
    assert.match(r.timing ?? '', /RESULT: FAIL \(1 gate/, `${label}: timing.txt lacks RESULT: FAIL (1 gate…)`);
    assertNoLeak(label, r);
    const all = `${r.stdout}\n${r.stderr}\n${r.timing ?? ''}`;
    for (const s of r.secrets) assert.ok(!all.includes(s), `${label}: output holds a target URL`);
  }
});
