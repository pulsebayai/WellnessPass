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
  // 04 A15 (#29): canned replies for T7, T8 and the reconciliation (see the 04 A15 block below for the contract).
  /** psql step T7 stdout: one `t7|<code>|<ms>` line per call; default 30 × `t7|ok|<fast>`. */
  t7?: string;
  /** psql step T8menu stdout: `<temperature id>|<shake id>` at vol-a; default two fake ids. */
  t8menu?: string;
  /** psql step reconcile stdout: `<mismatches>|<visits>|<debits>`; default `0|12|12`. */
  reconcile?: string;
  /** member-checkin reply headers for every call (null: none); default PINNED_HDR. */
  checkinHeaders?: string | null;
  /** member-checkin reply headers for the n-th call only (1-based), overriding checkinHeaders. */
  checkinHeadersNth?: Record<number, string>;
  /** member-checkin HTTP status / body / seconds for every call; default 409 active_visit_exists, 0.010 s. */
  checkinStatus?: number; checkinBody?: string; checkinTime?: string;
  // 05 A19 (#8): canned replies for T10, T11, T12, T14, the job catalog and reconciliation parts 2–5 (contract in the
  // 05 A19 block at the end of this file).
  /** psql step T10 stdout: `t10|<visits>|<preparing>|<ready>|<completed>` + 3 + 30 EXPLAIN lines; default the
   * 150/30/20/25 queue (11 A10, E-10: was `t10|<visits>|<preparing>|<completed>`, 150/50/25), fast. */
  t10?: string;
  /** psql step T11 stdout: one `t11|<code>|<ms>` line per call; default 30 × `t11|ok|<fast>`. */
  t11?: string;
  /** queue-action (T12) HTTP status / body / seconds / reply headers; default 404 not_found, 0.010 s, pinned. */
  queueStatus?: number; queueBody?: string; queueTime?: string; queueTimeNth?: Record<number, string>;
  queueHeaders?: string | null; queueHeadersNth?: Record<number, string>;
  /** staff_queue GET (T14) HTTP status / body / seconds; default 200 `[]`, 0.010 s. */
  sqStatus?: number; sqBody?: string; sqTime?: string; sqTimeNth?: Record<number, string>;
  /** psql step catalog stdout: `<jobname>|<t|f>` per wp-* job; default `wp-close-stale-visits|t`. */
  catalog?: string;
  /** psql step reconcile05 stdout: `r2|…`, `r3|…`, `r4|…`, `r5|…` lines; default all clean. */
  reconcile05?: string;
  // 06 step 6 (AC-15, owner R-8): canned replies for T15 and T16 (contract in the 06 step 6 block at the end of this file).
  /** psql step T16 stdout: `t16|<active visits>` + 3 + 30 EXPLAIN lines; default the 150-visit queue, fast. */
  t16?: string;
  /** psql step T16 stdout for its n-th call only (1-based; the confirm-on-breach re-measure is call 2), overriding t16. */
  t16Nth?: Record<number, string>;
  /** rpc/tv_board POST (T15) HTTP status / body / seconds; default 200 `[]`, 0.010 s; n-th call overrides (1-based). */
  tvStatus?: number; tvBody?: string; tvBodyNth?: Record<number, string>; tvTime?: string; tvTimeNth?: Record<number, string>;
  // maint t6-confirm (step 1, additive): T6 console-admin reply seconds and bodies (default 0.010 s, ok:true).
  /** console-admin seconds for every call; default the stub's 0.010. */
  consoleTime?: string;
  /** console-admin seconds for the n-th call only (1-based; the confirm-on-breach batch is calls 21–40). */
  consoleTimeNth?: Record<number, string>;
  /** console-admin reply body for the n-th call only (1-based), overriding the default ok:true body. */
  consoleBodyNth?: Record<number, string>;
  // 07 A12 (AC-15, additive): canned replies for T17 and reconciliation part 6 (contract in the 07 A12 block at the end).
  /** psql step T17count stdout: `t17n|<audit rows at vol-a>`; default `t17n|32000`. */
  t17count?: string;
  /** psql step T17cursor stdout: `t17cursor|<occurred_at>|<id>`; default T17_CURSOR_DEFAULT. */
  t17cursor?: string;
  /** psql step T17rows stdout: `t17|<q>|<rows>` for q1, q2, q3a, q3b; default 51 / 0 / 51 / 0. */
  t17rows?: string;
  /** psql step T17<q> stdout (3 + 30 EXPLAIN with plan lines); default fast, with the query's Index Cond. */
  t17?: Partial<Record<Q17, string>>;
  /** psql step T17<q> stdout for its n-th call only (1-based; the confirm-on-breach re-measure is call 2). */
  t17Nth?: Partial<Record<Q17, Record<number, string>>>;
  /** psql step reconcile07 stdout: `r6a|…`, `r6b|…`, `r6c|…`, `r6d|…`; default all clean. */
  reconcile07?: string;
  // 07-B B12 session A (AC-B11, additive): canned reply for reconciliation part 7 (contract in the 07-B B12 block at the end).
  /** psql step reconcile_guest stdout: `r7a|…`, `r7b|…`, `r7c|…`; default all clean. */
  reconcileGuest?: string;
  // 11 A10 tester A (AC-27, additive): canned reply for reconciliation part 8 (contract in the 11 A10 block at the end).
  /** psql step reconcile11 stdout: `r8a|…` … `r8e|…`; default all clean. */
  reconcile11?: string;
};
type TimingRun = {
  status: number | null; stdout: string; stderr: string; timing: string | null;
  psqlCalls: number; curlCalls: string[]; secrets: string[];
  /** one "<kind> x-region=<value|none>" line per curl call (member-checkin calls excluded, see checkinRegionCalls) */
  regionCalls: string[];
  /** 04 A15: one "member-checkin x-region=<value|none>" line per member-checkin call */
  checkinRegionCalls: string[];
  /** 04 A15: the SQL every psql call was given (psql stub PSQL_STUB_SQL_LOG; URLs masked) */
  sql: string;
  /** 05 A19: the curl stub's CURL_STUB_05_LOG lines (queue-action and staff-queue calls only) */
  log05: string[];
  /** 06 step 6: the curl stub's CURL_STUB_06_LOG lines (rpc/tv_board calls only) */
  log06: string[];
  /** 06 step 6: $TIMING_RESULTS_DIR/timing-samples.txt (maint nightly-green distribution + confirm lines), null if absent */
  samples: string | null;
  /** maint t6-confirm: the curl stub's CURL_STUB_T6_LOG lines (`console-admin body=<body>`, one per T6 call) */
  t6Log: string[];
};

/** 3 warm-ups + 30 measured "Execution Time" lines, as psql -At prints EXPLAIN (FORMAT JSON). */
const explainOut = (measured: number[]) =>
  [900, 900, 900, ...measured].map((ms) => `  "Execution Time": ${ms.toFixed(3)}`).join('\n') + '\n';
const fast = () => Array.from({ length: 30 }, (_, i) => 1 + i / 100);
// 04 A15: T7 psql stdout, one `t7|<code>|<ms>` line per member_check_in call (code `ok` = accepted).
const t7Out = (measured: number[], code: (i: number) => string = () => 'ok') =>
  measured.map((ms, i) => `t7|${code(i)}|${ms.toFixed(3)}`).join('\n') + '\n';
// 05 A19: member 0001's sign-in (the 2nd pin-login call) gets its own token, so a step can be told to use the probe
// admin's (FAKE_TOKEN, sub …a171) and not the member's (sub …a173).
const FAKE_TOKEN_MEMBER = `${b64url({ alg: 'HS256', typ: 'JWT' })}.${b64url({
  sub: '00000000-0000-4000-8000-00000000a173', session_id: '00000000-0000-4000-8000-00000000a174', role: 'authenticated',
})}.fakesigA19`;
// 05 A19: T10 psql stdout = the queue line, then 3 warm-ups + 30 EXPLAIN lines; T11 = one `t11|<code>|<ms>` per call.
// 11 A10 (E-10, spec NFR T10): the 11 fixture is 30 preparing + 20 ready teas (synthetic owners) + 25 completed.
const t10Out = (measured: number[], queue = 't10|150|30|20|25') => `${queue}\n${explainOut(measured)}`;
const t11Out = (measured: number[], code: (i: number) => string = () => 'ok') =>
  measured.map((ms, i) => `t11|${code(i)}|${ms.toFixed(3)}`).join('\n') + '\n';
const RECONCILE05_CLEAN = 'r2|0|0\nr3|0|2\nr4|0|12\nr5|0|0';
// 06 step 6: T16 psql stdout = the queue line `t16|<active visits>`, then 3 warm-ups + 30 EXPLAIN lines.
const t16Out = (measured: number[], queue = 't16|150') => `${queue}\n${explainOut(measured)}`;
// 07 A12: T17 stub replies. Each EXPLAIN carries a join node's Index Cond first (not on occurred_at), then the audit
// node's Index Cond, Rows Removed by Filter (q3a) and the Execution Time, as psql -At prints EXPLAIN (FORMAT JSON).
type Q17 = 'q1' | 'q2' | 'q3a' | 'q3b';
const Q17S: Q17[] = ['q1', 'q2', 'q3a', 'q3b'];
const T17_TS = '2026-12-01 10:00:00.123456+00';
// 07 T17 fix (13 Dec): audit_events.id is a bigint (identity), so the cursor id is a digit string, never a uuid. The A12
// stubs used a uuid here, which hid the bug that dev run 49094266310 found ("no usable cursor", q3a/q3b not measured).
const T17_CID = '16553';
const T17_CURSOR_DEFAULT = `t17cursor|${T17_TS}|${T17_CID}`;
const T17_ROWS_DEFAULT = 't17|q1|51\nt17|q2|0\nt17|q3a|51\nt17|q3b|0';
const T17_COND: Record<Q17, string> = {
  q1: `(center_id = '00000000-0000-4000-8000-00000000a17a'::uuid)`,
  q2: `((center_id = '00000000-0000-4000-8000-00000000a17a'::uuid) AND (private.audit_category(action) = 'role'::text) AND (occurred_at >= (now() - '30 days'::interval)))`,
  q3a: `((center_id = '00000000-0000-4000-8000-00000000a17a'::uuid) AND (occurred_at = '${T17_TS}'::timestamp with time zone) AND (id < '${T17_CID}'::bigint))`,
  q3b: `((center_id = '00000000-0000-4000-8000-00000000a17a'::uuid) AND (occurred_at < '${T17_TS}'::timestamp with time zone))`,
};
const t17Out = (q: Q17, measured: number[], opts: { cond?: string | null; removed?: number | null } = {}) => {
  const cond = opts.cond === undefined ? T17_COND[q] : opts.cond;
  const removed = opts.removed === undefined ? (q === 'q3a' ? 0 : null) : opts.removed;
  return [900, 900, 900, ...measured].map((ms) => [
    '  "Node Type": "Index Scan",', '  "Index Cond": "(id = a.center_id)",',
    '  "Node Type": "Index Scan",',
    ...(cond === null ? [] : [`  "Index Cond": "${cond}",`]),
    ...(removed === null ? [] : [`  "Rows Removed by Filter": ${removed},`]),
    `  "Execution Time": ${ms.toFixed(3)}`,
  ].join('\n')).join('\n') + '\n';
};
const RECONCILE07_CLEAN = 'r6a|0|3\nr6b|0|1\nr6c|0|4\nr6d|0|2';
// 07-B B12: reconciliation part 7 stub reply (r7a–r7c, `<mismatches>|<guest visits>`), clean over 2 guest visits.
const RECONCILE_GUEST_CLEAN = 'r7a|0|2\nr7b|0|2\nr7c|0|2';
// 11 A10: reconciliation part 8 stub reply (r8a–r8e, `<mismatches>|<rows checked>`), clean.
const RECONCILE11_CLEAN = 'r8a|0|3\nr8b|0|3\nr8c|0|5\nr8d|0|4\nr8e|0|1';
const T8_TEMP = '00000000-0000-4000-8000-0000000a15e1';
const T8_SHAKE = '00000000-0000-4000-8000-0000000a15e2';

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
  // 04 A15 defaults: every T7 call accepted and fast, menu ids found, reconciliation clean, every T8 reply pinned.
  fs.writeFileSync(path.join(psqlRes, 'T7.out'), stubs.t7 ?? t7Out(fast()));
  fs.writeFileSync(path.join(psqlRes, 'T8menu.out'), `${stubs.t8menu ?? `${T8_TEMP}|${T8_SHAKE}`}\n`);
  fs.writeFileSync(path.join(psqlRes, 'reconcile.out'), `${stubs.reconcile ?? '0|12|12'}\n`);
  fs.writeFileSync(path.join(curlRes, 'member-checkin.json'), stubs.checkinBody ?? JSON.stringify(
    { ok: false, code: 'active_visit_exists', visitId: HEAVY, tokenNo: 1, centerName: 'E2E Vol Center A' }));
  fs.writeFileSync(path.join(curlRes, 'member-checkin.status'), String(stubs.checkinStatus ?? 409));
  if (stubs.checkinTime !== undefined) fs.writeFileSync(path.join(curlRes, 'member-checkin.time'), stubs.checkinTime);
  const chdr = stubs.checkinHeaders === undefined ? PINNED_HDR : stubs.checkinHeaders;
  if (chdr !== null) fs.writeFileSync(path.join(curlRes, 'member-checkin.headers'), `${chdr}\n`);
  for (const [n, h] of Object.entries(stubs.checkinHeadersNth ?? {})) {
    fs.writeFileSync(path.join(curlRes, `member-checkin.headers.${n}`), `${h}\n`);
  }
  // 05 A19 defaults: the T10 queue built (150/50/25) and fast, every T11 call accepted and fast, every T12 reply a
  // pinned 404 not_found, every T14 read 200 `[]`, the catalog job active, reconciliation parts 2–5 clean.
  fs.writeFileSync(path.join(psqlRes, 'T10.out'), stubs.t10 ?? t10Out(fast()));
  fs.writeFileSync(path.join(psqlRes, 'T11.out'), stubs.t11 ?? t11Out(fast()));
  fs.writeFileSync(path.join(psqlRes, 'catalog.out'), `${stubs.catalog ?? 'wp-close-stale-visits|t'}\n`);
  fs.writeFileSync(path.join(psqlRes, 'reconcile05.out'), `${stubs.reconcile05 ?? RECONCILE05_CLEAN}\n`);
  fs.writeFileSync(path.join(curlRes, 'pin-login.json.2'), JSON.stringify({ access_token: FAKE_TOKEN_MEMBER, refresh_token: 'fake-refresh-a19' }));
  fs.writeFileSync(path.join(curlRes, 'queue-action.json'), stubs.queueBody ?? JSON.stringify({ ok: false, code: 'not_found' }));
  fs.writeFileSync(path.join(curlRes, 'queue-action.status'), String(stubs.queueStatus ?? 404));
  if (stubs.queueTime !== undefined) fs.writeFileSync(path.join(curlRes, 'queue-action.time'), stubs.queueTime);
  for (const [n, t] of Object.entries(stubs.queueTimeNth ?? {})) fs.writeFileSync(path.join(curlRes, `queue-action.time.${n}`), t);
  const qhdr = stubs.queueHeaders === undefined ? PINNED_HDR : stubs.queueHeaders;
  if (qhdr !== null) fs.writeFileSync(path.join(curlRes, 'queue-action.headers'), `${qhdr}\n`);
  for (const [n, h] of Object.entries(stubs.queueHeadersNth ?? {})) {
    fs.writeFileSync(path.join(curlRes, `queue-action.headers.${n}`), `${h}\n`);
  }
  fs.writeFileSync(path.join(curlRes, 'staff-queue.json'), stubs.sqBody ?? '[]');
  fs.writeFileSync(path.join(curlRes, 'staff-queue.status'), String(stubs.sqStatus ?? 200));
  if (stubs.sqTime !== undefined) fs.writeFileSync(path.join(curlRes, 'staff-queue.time'), stubs.sqTime);
  for (const [n, t] of Object.entries(stubs.sqTimeNth ?? {})) fs.writeFileSync(path.join(curlRes, `staff-queue.time.${n}`), t);
  // 06 step 6 defaults (R-8, additive): the T16 queue built (t16|150) and fast; every T15 read 200 `[]`, 0.010 s.
  fs.writeFileSync(path.join(psqlRes, 'T16.out'), stubs.t16 ?? t16Out(fast()));
  for (const [n, o] of Object.entries(stubs.t16Nth ?? {})) fs.writeFileSync(path.join(psqlRes, `T16.out.${n}`), o);
  fs.writeFileSync(path.join(curlRes, 'tv-board.json'), stubs.tvBody ?? '[]');
  for (const [n, b] of Object.entries(stubs.tvBodyNth ?? {})) fs.writeFileSync(path.join(curlRes, `tv-board.json.${n}`), b);
  fs.writeFileSync(path.join(curlRes, 'tv-board.status'), String(stubs.tvStatus ?? 200));
  if (stubs.tvTime !== undefined) fs.writeFileSync(path.join(curlRes, 'tv-board.time'), stubs.tvTime);
  for (const [n, t] of Object.entries(stubs.tvTimeNth ?? {})) fs.writeFileSync(path.join(curlRes, `tv-board.time.${n}`), t);
  // maint t6-confirm defaults (additive): no console-admin time/body files unless a case asks for them.
  if (stubs.consoleTime !== undefined) fs.writeFileSync(path.join(curlRes, 'console-admin.time'), stubs.consoleTime);
  for (const [n, t] of Object.entries(stubs.consoleTimeNth ?? {})) fs.writeFileSync(path.join(curlRes, `console-admin.time.${n}`), t);
  for (const [n, b] of Object.entries(stubs.consoleBodyNth ?? {})) fs.writeFileSync(path.join(curlRes, `console-admin.json.${n}`), b);
  // 07 A12 defaults (additive): 32,000 audit rows at vol-a, a cursor, rows 51/0/51/0, every T17 query fast with its
  // Index Cond, reconciliation part 6 clean. No earlier step reads these files.
  fs.writeFileSync(path.join(psqlRes, 'T17count.out'), `${stubs.t17count ?? 't17n|32000'}\n`);
  fs.writeFileSync(path.join(psqlRes, 'T17cursor.out'), `${stubs.t17cursor ?? T17_CURSOR_DEFAULT}\n`);
  fs.writeFileSync(path.join(psqlRes, 'T17rows.out'), `${stubs.t17rows ?? T17_ROWS_DEFAULT}\n`);
  for (const q of Q17S) {
    fs.writeFileSync(path.join(psqlRes, `T17${q}.out`), stubs.t17?.[q] ?? t17Out(q, fast()));
    for (const [n, o] of Object.entries(stubs.t17Nth?.[q] ?? {})) fs.writeFileSync(path.join(psqlRes, `T17${q}.out.${n}`), o);
  }
  fs.writeFileSync(path.join(psqlRes, 'reconcile07.out'), `${stubs.reconcile07 ?? RECONCILE07_CLEAN}\n`);
  // 07-B B12 default (additive): reconciliation part 7 clean over 2 guest visits. No earlier step reads this file.
  fs.writeFileSync(path.join(psqlRes, 'reconcile_guest.out'), `${stubs.reconcileGuest ?? RECONCILE_GUEST_CLEAN}\n`);
  // 11 A10 default (additive): reconciliation part 8 clean. No earlier step reads this file.
  fs.writeFileSync(path.join(psqlRes, 'reconcile11.out'), `${stubs.reconcile11 ?? RECONCILE11_CLEAN}\n`);
  const logT6 = path.join(dir, 'curl-t6.log');
  const log06 = path.join(dir, 'curl-06.log');
  const log05 = path.join(dir, 'curl-05.log');
  const sqlLog = path.join(dir, 'psql-sql.log');
  const checkinRegionLog = path.join(dir, 'checkin-region.log');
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
        CURL_STUB_CHECKIN_REGION_LOG: checkinRegionLog,
        CURL_STUB_05_LOG: log05,
        CURL_STUB_06_LOG: log06,
        CURL_STUB_T6_LOG: logT6,
        PSQL_STUB_SQL_LOG: sqlLog,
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
      checkinRegionCalls: fs.existsSync(checkinRegionLog)
        ? fs.readFileSync(checkinRegionLog, 'utf8').split('\n').filter((l) => l.trim() !== '') : [],
      sql: fs.existsSync(sqlLog) ? fs.readFileSync(sqlLog, 'utf8') : '',
      log05: fs.existsSync(log05) ? fs.readFileSync(log05, 'utf8').split('\n').filter((l) => l.trim() !== '') : [],
      log06: fs.existsSync(log06) ? fs.readFileSync(log06, 'utf8').split('\n').filter((l) => l.trim() !== '') : [],
      samples: fs.existsSync(path.join(results, 'timing-samples.txt')) ? fs.readFileSync(path.join(results, 'timing-samples.txt'), 'utf8') : null,
      t6Log: fs.existsSync(logT6) ? fs.readFileSync(logT6, 'utf8').split('\n').filter((l) => l.trim() !== '') : [],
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

// ---------------------------------------------------------------------------------------------------------------
// 04 A11 (AC-20, R-5): seed-volume.ts writes the placeholder menu MENU_DEFAULT (scripts/menu-default.ts) at vol-a and
// vol-b through public.ops_upsert_menu_item, in the SQL it sends with psql (owner connection, after the guards);
// never a direct `insert into public.menu_items`. The accepted local run talks to a fake PostgREST on 127.0.0.1 (an
// in-process http server: centers upsert → fixed ids, every volume phone already in profiles so GoTrue is never
// called, both probe roles present, auth_pins upsert → 201) and to the psql stub, which records the SQL it is given in
// PSQL_STUB_SQL_LOG (-f file contents, -c text, -v assignments; URLs masked). No real database or project is reached.
// Red before A11: `Cannot find module …/scripts/menu-default.ts`, and the SQL sent has no ops_upsert_menu_item.
// Test data: volume phones +91 90000 2xxxx (dev-only range), fake ids, fake key, the local DB URL is never contacted.
import http from 'node:http';
import { spawn } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const menuDefaultPath = path.join(here, '..', 'menu-default.ts');
type MenuDefaultRow = { kind: string; code: string; label: string; sortOrder: number };

async function loadMenuDefault(): Promise<MenuDefaultRow[]> {
  const mod = (await import(pathToFileURL(menuDefaultPath).href)) as { MENU_DEFAULT?: unknown };
  assert.ok(Array.isArray(mod.MENU_DEFAULT), 'scripts/menu-default.ts does not export a MENU_DEFAULT array');
  const rows = mod.MENU_DEFAULT as MenuDefaultRow[];
  for (const k of ['tea_flavor', 'tea_temperature', 'shake']) {
    assert.ok(rows.filter((r) => r.kind === k).length >= 2, `MENU_DEFAULT has fewer than 2 ${k} items`);
  }
  return rows;
}

const VOL_IDS: Record<string, string> = {
  'vol-a': '00000000-0000-4000-8000-0000000a11a0',
  'vol-b': '00000000-0000-4000-8000-0000000a11b0',
};
const fakeUserId = (phone: string) => `00000000-0000-4000-8000-${phone.replace(/\D/g, '').slice(-12).padStart(12, '0')}`;

type FakeApi = { url: string; requests: string[]; close: () => Promise<void> };

/** Minimal PostgREST stand-in for seed-volume.ts steps (2)–(4); records "METHOD /path" of every request. */
async function startFakeApi(): Promise<FakeApi> {
  const requests: string[] = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      const u = new URL(req.url ?? '/', 'http://127.0.0.1');
      requests.push(`${req.method} ${u.pathname}`);
      const wantObject = String(req.headers.accept ?? '').includes('vnd.pgrst.object');
      const send = (status: number, payload: unknown) => {
        res.writeHead(status, { 'content-type': 'application/json' });
        res.end(payload === undefined ? '' : JSON.stringify(payload));
      };
      const listParam = (name: string): string[] => {
        const v = u.searchParams.get(name) ?? '';
        const m = /^(?:in\.\((.*)\)|eq\.(.*))$/.exec(v);
        return m ? (m[1] ?? m[2]).split(',').map((s) => s.replace(/^"|"$/g, '')).filter((s) => s !== '') : [];
      };
      const centerRow = (slug: string) => ({ id: VOL_IDS[slug], slug, name: `E2E Vol Center ${slug.slice(-1).toUpperCase()}`, timezone: 'Asia/Kolkata', is_active: true });
      if (u.pathname === '/rest/v1/centers' && req.method === 'POST') {
        let parsed: unknown = {};
        try { parsed = JSON.parse(body); } catch { /* empty */ }
        const one = (Array.isArray(parsed) ? parsed[0] : parsed) as { slug?: string } | undefined;
        const slug = one?.slug ?? '';
        if (!VOL_IDS[slug]) return send(400, { code: 'FAKE', message: 'fake API: unknown center' });
        return send(201, wantObject ? { id: VOL_IDS[slug] } : [{ id: VOL_IDS[slug] }]);
      }
      if (u.pathname === '/rest/v1/centers' && req.method === 'GET') {
        const rows = listParam('slug').filter((s) => VOL_IDS[s]).map(centerRow);
        return send(200, wantObject ? rows[0] : rows);
      }
      if (u.pathname === '/rest/v1/profiles' && req.method === 'GET') {
        return send(200, listParam('phone_e164').map((p) => ({ id: fakeUserId(p), phone_e164: p })));
      }
      if (u.pathname === '/rest/v1/role_assignments' && req.method === 'GET') {
        return send(200, Object.values(VOL_IDS).map((id) => ({ center_id: id })));
      }
      if (u.pathname === '/rest/v1/auth_pins' && req.method === 'POST') return send(201, undefined);
      return send(404, { code: 'FAKE', message: 'fake API: unhandled request' });
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as { port: number };
  return {
    url: `http://127.0.0.1:${port}`,
    requests,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

type SqlRun = { status: number | null; stdout: string; stderr: string; psqlCalls: number; sql: string };

/** Runs seed-volume.ts without blocking the event loop (the fake API lives in this process). */
async function runSeedAccepted(dbUrl: string, apiUrl: string): Promise<SqlRun> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wp-seed-volume-menu-'));
  const psqlLog = path.join(dir, 'psql.log');
  const sqlLog = path.join(dir, 'psql-sql.log');
  const env: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (/^(https?_proxy|all_proxy|no_proxy|node_use_env_proxy|psql_stub_.*|dev_db_url|supabase_.*|fixture_pin)$/i.test(k)) continue;
    env[k] = v;
  }
  try {
    const child = spawn('node', [script], {
      stdio: ['ignore', 'pipe', 'pipe'],
      env: {
        ...env,
        NO_PROXY: '127.0.0.1,localhost',
        PATH: `${psqlStubDir}${path.delimiter}${process.env.PATH ?? ''}`,
        DEV_DB_URL: dbUrl,
        SUPABASE_URL: apiUrl,
        SUPABASE_SERVICE_ROLE_KEY: 'fake-service-key-a11',
        FIXTURE_PIN: '482915',
        PSQL_STUB_LOG: psqlLog,
        PSQL_STUB_SQL_LOG: sqlLog,
      },
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (c) => { stdout += c; });
    child.stderr.on('data', (c) => { stderr += c; });
    const timer = setTimeout(() => child.kill('SIGKILL'), 60_000);
    const status = await new Promise<number | null>((resolve) => child.on('close', (code) => resolve(code)));
    clearTimeout(timer);
    return {
      status, stdout, stderr, psqlCalls: countLines(psqlLog),
      sql: fs.existsSync(sqlLog) ? fs.readFileSync(sqlLog, 'utf8') : '',
    };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

const quoted = (s: string) => new RegExp(`['"]${s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}['"]`);

test('seed-volume.ts, accepted local URL (psql stub): the SQL sent holds public.ops_upsert_menu_item for vol-a and vol-b with every MENU_DEFAULT code and no direct insert into public.menu_items', async () => {
  const menu = await loadMenuDefault();
  const api = await startFakeApi();
  let r: SqlRun;
  try {
    r = await runSeedAccepted(DB_LOCAL, api.url);
  } finally {
    await api.close();
  }
  const where = `-- ${redacted(r.stderr || r.stdout, [DB_LOCAL, api.url])}; API requests: ${[...new Set(api.requests)].join(', ')}`;
  assert.equal(r.status, 0, `want exit 0, got ${r.status} ${where}`);
  assert.ok(r.psqlCalls >= 1, `no psql call ${where}`);
  assert.match(r.sql, /public\.ops_upsert_menu_item\s*\(/, 'the SQL sent with psql has no public.ops_upsert_menu_item( call');
  for (const slug of ['vol-a', 'vol-b']) {
    assert.ok(quoted(slug).test(r.sql) || r.sql.includes(VOL_IDS[slug]), `the SQL sent names neither '${slug}' nor its center id`);
  }
  const missing = menu.filter((m) => !quoted(m.code).test(r.sql)).map((m) => `${m.kind}/${m.code}`);
  assert.deepEqual(missing, [], 'MENU_DEFAULT codes absent from the SQL sent');
  assert.doesNotMatch(r.sql, /insert\s+into\s+(public\s*\.\s*)?"?menu_items"?/i, 'the SQL sent inserts into menu_items directly');
  assert.ok(!api.requests.some((q) => q.includes('/rpc/ops_upsert_menu_item')), 'menu written over the REST API, not in the psql SQL');
  assert.ok(!api.requests.some((q) => q.startsWith('POST /rest/v1/menu_items')), 'menu written into menu_items over the REST API');
  const out = `${r.stdout}\n${r.stderr}`;
  assert.ok(!out.includes('fake-service-key-a11'), 'output holds the service key');
  assert.ok(!/\+?9190000[0-9]{5}/.test(out), 'output holds a volume phone');
});

test('seed-volume.ts with refused URLs (after the menu step): still exit 3, 0 network, 0 psql calls', () => {
  assertRefusedNothingSent('other ref pooler, local API', DB_OTHER, API_LOCAL);
  assertRefusedNothingSent('local DB, look-alike API host', DB_LOCAL, API_LOOKALIKE);
  assertRefusedNothingSent('dev pooler DB + local API', DB_DEV_POOLER, API_LOCAL);
  assertRefusedNothingSent('local DB + other ref API', DB_LOCAL, API_OTHER);
});

// ---------------------------------------------------------------------------------------------------------------
// 04 A15 (AC-21 T7/T8, AC-2 reconciliation; #29 stricter, owner 6 Dec; I-3; T9 dropped, R-4): volume-timing.test.sh
// --full adds, after T1–T6 and in this order:
//   T7  30 × `begin; <start clock_timestamp()>; select public.member_check_in(…); set constraints all immediate;
//       <end clock_timestamp()>; rollback;` as owner (psql step `T7`, no `set local role`) on volume members 0002–0031
//       (+91 90000 20001 … 20030; never member 0001), so the deferred visits_complete check runs inside the timed
//       window (I-3). Stdout contract: one `t7|<code>|<ms>` line per call (`ok` = accepted). Gate: 30 accepted calls,
//       p95 ≤ 50 ms → a `T7 …` line in timing.txt.
//   T8  psql step `T8menu` (vol-a active temperature id | shake id), then 20 × POST functions/v1/member-checkin as member
//       0001 (the token of the existing sign-in: still exactly 2 pin-login calls), each with `x-region: ap-south-1`;
//       a reply counts only if HTTP 200 ok:true or 409 active_visit_exists and its x-sb-edge-region is ap-south-1;
//       p95 ≤ 1.5 s → a `T8 …` line (same wording as T6: `call <n>: region <r>, want ap-south-1`).
//   reconciliation  psql step `reconcile`, read-only, over all of dev (no center filter): stdout
//       `<mismatches>|<visits>|<debits>`; 0 mismatches → a `reconciliation …` line with PASS, else FAIL, exit 1.
// Each breach counts as one gate in `RESULT: FAIL (<n> gate(s) breached)`. The psql stub records the SQL it is given
// (PSQL_STUB_SQL_LOG); a step's SQL starts at its `-- var wp_step=<step>` line. The curl stub logs member-checkin
// regions to their own log, so the 03 F1 region cases above keep their counts.
// RED before the --full part exists: no psql step T7/T8menu/reconcile, no member-checkin call, no T7/T8/reconciliation
// line in timing.txt, and a reconciliation mismatch still exits 0.

/** The SQL of psql step <step>: from its `-- var wp_step=<step>` line to the next step's, '' when never sent. */
function sqlSegment(sql: string, step: string): string {
  const parts = sql.split(/^-- var wp_step=/m).slice(1);
  return parts.filter((p) => p.split('\n', 1)[0].trim() === step).join('\n');
}

const LOCAL_ENV = () => ({ DEV_DB_URL: DB_LOCAL_PW, SUPABASE_URL: API_LOCAL });
const linesOf = (r: TimingRun, prefix: string) => (r.timing ?? '').split('\n').filter((l) => l.startsWith(prefix));
const volPhone = (n: number) => `+91900002${String(n - 1).padStart(4, '0')}`; // member 0001 = +91 90000 20000

test('volume-timing.test.sh --full: T7 SQL holds `set constraints all immediate` before `rollback`, inside the timed window', () => {
  const r = runTiming(['--full'], LOCAL_ENV());
  const seg = sqlSegment(r.sql, 'T7');
  assert.notEqual(seg, '', `no psql step T7 was sent (member_check_in never timed) -- ${shown(r)}`);
  const blocks = seg.split(/\bbegin\b[^;]*;/i).slice(1).filter((b) => /public\.member_check_in\s*\(/i.test(b));
  assert.equal(blocks.length, 30, `want 30 begin … member_check_in blocks in the T7 SQL, got ${blocks.length}`);
  for (const [i, b] of blocks.entries()) {
    const end = b.search(/\brollback\b/i);
    assert.ok(end > 0, `T7 call ${i + 1}: no rollback after member_check_in`);
    const tx = b.slice(0, end);
    const call = tx.search(/public\.member_check_in\s*\(/i);
    const set = tx.search(/set\s+constraints\s+all\s+immediate/i);
    const t0 = tx.indexOf('clock_timestamp()');
    const t1 = tx.lastIndexOf('clock_timestamp()');
    assert.ok(set > call, `T7 call ${i + 1}: \`set constraints all immediate\` is not after member_check_in, before rollback`);
    assert.ok(t0 >= 0 && t0 < call, `T7 call ${i + 1}: no clock_timestamp() start reading before member_check_in`);
    assert.ok(t1 > set, `T7 call ${i + 1}: the end clock_timestamp() reading is not after \`set constraints all immediate\` (deferred check outside the timed window, I-3)`);
  }
  assert.doesNotMatch(seg, /\bcommit\b/i, 'T7 SQL commits (must roll every call back)');
  assert.doesNotMatch(seg, /set\s+local\s+role/i, 'T7 must run as owner, not as authenticated');
  for (let n = 2; n <= 31; n++) assert.ok(seg.includes(volPhone(n)), `T7 SQL does not use volume member ${String(n).padStart(4, '0')}`);
  assert.ok(!seg.includes(volPhone(1)), 'T7 SQL uses volume member 0001 (reserved for T8)');
  // Verdicts from the stub samples (same nearest-rank p95 as T1–T5).
  assert.equal(r.status, 0, `T7 fast and accepted: want exit 0, got ${r.status} -- ${shown(r)}`);
  assert.equal(linesOf(r, 'T7 ').length, 1, 'want one T7 line in timing.txt');
  assert.match(r.timing ?? '', /^T7 .*PASS$/m, 'timing.txt has no T7 PASS line');
  const breach = runTiming(['--full'], LOCAL_ENV(), { t7: t7Out([...fast().slice(0, 28), 50.1, 50.1]) });
  assert.equal(breach.status, 1, `T7 p95 50.1 ms: want exit 1, got ${breach.status} -- ${shown(breach)}`);
  assert.match(breach.timing ?? '', /^T7 .*50\.1.*FAIL$/m, 'timing.txt does not name T7 with its p95 and FAIL');
  assert.match(breach.timing ?? '', /RESULT: FAIL \(1 gate/, 'T7 breach: timing.txt lacks RESULT: FAIL (1 gate…)');
  const refused = runTiming(['--full'], LOCAL_ENV(), { t7: t7Out(fast(), (i) => (i === 4 ? 'no_credits' : 'ok')) });
  assert.equal(refused.status, 1, `T7 call 5 refused no_credits: want exit 1, got ${refused.status} -- ${shown(refused)}`);
  assert.match(refused.timing ?? '', /^T7 .*no_credits.*FAIL/m, 'a refused T7 call (fast refusal path) is not a T7 FAIL naming its code');
  const short = runTiming(['--full'], LOCAL_ENV(), { t7: t7Out(fast().slice(0, 29)) });
  assert.equal(short.status, 1, `T7 29 results for 30 calls: want exit 1, got ${short.status} -- ${shown(short)}`);
  assert.match(short.timing ?? '', /^T7 .*FAIL/m, 'T7 with a missing result is not a FAIL');
  const seed = runTiming(['--full'], LOCAL_ENV(), { counts: `49999|2000|2|${VOL_A}|${HEAVY}|${T6_MID}` });
  assert.equal(sqlSegment(seed.sql, 'T7'), '', 'T7 ran although the counts check failed (short seed)');
  for (const [label, x] of [['pass', r], ['breach', breach], ['refused', refused], ['short', short]] as const) assertNoLeak(`T7 ${label}`, x);
});

test('volume-timing.test.sh --full: every T8 call sends x-region: ap-south-1; another region → T8 FAIL line, exit 1', () => {
  const r = runTiming(['--full'], LOCAL_ENV());
  assert.equal(r.checkinRegionCalls.length, 20, `want 20 member-checkin calls, got ${r.checkinRegionCalls.length} -- ${shown(r)}`);
  for (const [i, l] of r.checkinRegionCalls.entries()) {
    assert.equal(l, 'member-checkin x-region=ap-south-1', `member-checkin call ${i + 1} did not send x-region: ap-south-1 (${l})`);
  }
  assert.equal(r.curlCalls.filter((c) => c.endsWith('pin-login')).length, 2, 'T8 must reuse the member 0001 sign-in (want exactly 2 pin-login calls)');
  assert.equal(r.status, 0, `pinned, active_visit_exists replies: want exit 0, got ${r.status} -- ${shown(r)}`);
  assert.equal(linesOf(r, 'T8 ').length, 1, 'want one T8 line in timing.txt');
  assert.match(r.timing ?? '', /^T8 .*ap-south-1.*PASS$/m, 'timing.txt has no T8 PASS line naming ap-south-1');
  const accepted = runTiming(['--full'], LOCAL_ENV(), { checkinStatus: 200, checkinBody: JSON.stringify({ ok: true, visitId: HEAVY, tokenNo: 1 }) });
  assert.equal(accepted.status, 0, `200 ok:true replies: want exit 0, got ${accepted.status} -- ${shown(accepted)}`);
  const atLimit = runTiming(['--full'], LOCAL_ENV(), { checkinTime: '1.500' });
  assert.match(atLimit.timing ?? '', /^T8 .*1500.*PASS$/m, 'T8 p95 1500 ms is not a PASS');
  const slow = runTiming(['--full'], LOCAL_ENV(), { checkinTime: '1.501' });
  assert.equal(slow.status, 1, `T8 p95 1501 ms: want exit 1, got ${slow.status} -- ${shown(slow)}`);
  assert.match(slow.timing ?? '', /^T8 .*1501.*FAIL$/m, 'T8 p95 1501 ms is not a FAIL naming its p95');
  const cases: Array<[string, Stubs, string, number]> = [
    ['every reply us-east-2', { checkinHeaders: 'x-sb-edge-region: us-east-2' }, 'us-east-2', 1],
    ['every reply ap-south-2 (look-alike)', { checkinHeaders: 'x-sb-edge-region: ap-south-2' }, 'ap-south-2', 1],
    ['no x-sb-edge-region header', { checkinHeaders: 'content-type: application/json' }, 'none', 1],
    ['no reply headers at all', { checkinHeaders: null }, 'none', 1],
    ['only call 13 of 20 from us-west-1', { checkinHeadersNth: { 13: 'x-sb-edge-region: us-west-1' } }, 'us-west-1', 13],
  ];
  for (const [label, stubs, region, call] of cases) {
    const x = runTiming(['--full'], LOCAL_ENV(), stubs);
    assert.equal(x.status, 1, `${label}: want exit 1, got ${x.status} -- ${shown(x)}`);
    const t8 = linesOf(x, 'T8 ');
    assert.equal(t8.length, 1, `${label}: want one T8 line in timing.txt, got ${t8.length}`);
    assert.match(t8[0], /FAIL/, `${label}: T8 line is not a FAIL: ${t8[0]}`);
    assert.ok(t8[0].includes(`call ${call}:`), `${label}: T8 line does not name call ${call}: ${t8[0]}`);
    assert.ok(t8[0].includes(`region ${region},`), `${label}: T8 line does not report region ${region}: ${t8[0]}`);
    assert.ok(t8[0].includes('ap-south-1'), `${label}: T8 line does not name the wanted region: ${t8[0]}`);
    for (const t of ['T1', 'T2', 'T3', 'T4', 'T5', 'T6', 'T7']) {
      assert.match(x.timing ?? '', new RegExp(`^${t} .*PASS$`, 'm'), `${label}: ${t} no longer passes`);
    }
    assert.match(x.timing ?? '', /RESULT: FAIL \(1 gate/, `${label}: timing.txt lacks RESULT: FAIL (1 gate…)`);
    assertNoLeak(label, x);
  }
  const refused = runTiming(['--full'], LOCAL_ENV(), { checkinStatus: 500, checkinBody: JSON.stringify({ ok: false, code: 'internal' }) });
  assert.equal(refused.status, 1, `member-checkin HTTP 500: want exit 1, got ${refused.status} -- ${shown(refused)}`);
  assert.match(linesOf(refused, 'T8 ')[0] ?? '', /FAIL.*call 1:.*500/, 'member-checkin HTTP 500 is not a T8 FAIL naming call 1 and the status');
  const noMenu = runTiming(['--full'], LOCAL_ENV(), { t8menu: '' });
  assert.equal(noMenu.status, 1, `no vol-a menu ids: want exit 1, got ${noMenu.status} -- ${shown(noMenu)}`);
  assert.match(noMenu.timing ?? '', /^T8 .*FAIL/m, 'missing vol-a menu ids is not a T8 FAIL');
  assert.equal(noMenu.checkinRegionCalls.length, 0, 'member-checkin was called without menu ids');
  for (const [label, x] of [['pass', r], ['accepted', accepted], ['slow', slow], ['500', refused]] as const) assertNoLeak(`T8 ${label}`, x);
});

test('volume-timing.test.sh --full: stub reconciliation mismatch → exit 1, a reconciliation line in timing.txt', () => {
  const ok = runTiming(['--full'], LOCAL_ENV());
  const seg = sqlSegment(ok.sql, 'reconcile');
  assert.notEqual(seg, '', `no psql step reconcile was sent -- ${shown(ok)}`);
  assert.match(seg, /read\s+only/i, 'reconciliation SQL is not run read-only');
  assert.doesNotMatch(seg, /\b(insert|update|delete|truncate|merge)\b|member_check_in/i, 'reconciliation SQL writes');
  assert.match(seg, /public\.visits\b/i, 'reconciliation SQL does not read public.visits');
  assert.match(seg, /public\.credit_ledger\b/i, 'reconciliation SQL does not read public.credit_ledger');
  assert.match(seg, /'debit'/, 'reconciliation SQL does not select debit entries');
  assert.doesNotMatch(seg, /vol-[ab]/, 'reconciliation is filtered to the volume centers (must cover all of dev)');
  assert.equal(ok.status, 0, `0 mismatches: want exit 0, got ${ok.status} -- ${shown(ok)}`);
  assert.equal(linesOf(ok, 'reconciliation ').length, 1, 'want one reconciliation line in timing.txt');
  assert.match(ok.timing ?? '', /^reconciliation .*PASS$/m, 'timing.txt has no reconciliation PASS line');
  const t = ok.timing ?? '';
  assert.ok(t.indexOf('\nT8 ') >= 0 && t.indexOf('\nreconciliation ') > t.indexOf('\nT8 '), 'reconciliation does not run after T8 (T8 may write a visit)');
  for (const [label, reconcile] of [['3 mismatches', '3|12|10'], ['1 mismatch, counts equal', '1|12|12'], ['no output', ''], ['garbled output', 'x|y|z']] as const) {
    const r = runTiming(['--full'], LOCAL_ENV(), { reconcile });
    assert.equal(r.status, 1, `${label}: want exit 1, got ${r.status} -- ${shown(r)}`);
    const line = linesOf(r, 'reconciliation ');
    assert.equal(line.length, 1, `${label}: want one reconciliation line in timing.txt, got ${line.length}`);
    assert.match(line[0], /FAIL/, `${label}: reconciliation line is not a FAIL: ${line[0]}`);
    if (label === '3 mismatches') assert.match(line[0], /\b3\b/, `reconciliation line does not report 3 mismatches: ${line[0]}`);
    for (const g of ['T1', 'T2', 'T3', 'T4', 'T5', 'T6', 'T7', 'T8']) {
      assert.match(r.timing ?? '', new RegExp(`^${g} .*PASS$`, 'm'), `${label}: ${g} no longer passes`);
    }
    assert.match(r.timing ?? '', /RESULT: FAIL \(1 gate/, `${label}: timing.txt lacks RESULT: FAIL (1 gate…)`);
    assertNoLeak(label, r);
  }
});

test('volume-timing.test.sh --full: T1–T6 cases unchanged (with T7, T8 and the reconciliation added)', () => {
  const r = runTiming(['--full'], LOCAL_ENV());
  assert.equal(r.status, 0, `all fast: want exit 0, got ${r.status} -- ${shown(r)}`);
  assert.match(r.timing ?? '', /RESULT: PASS/, 'timing.txt lacks RESULT: PASS');
  for (const t of ['T1', 'T2', 'T3', 'T4', 'T5', 'T6']) {
    assert.equal(linesOf(r, `${t} `).filter((l) => / PASS$/.test(l)).length, 1, `want one ${t} PASS line`);
  }
  for (const p of ['T7 ', 'T8 ', 'reconciliation ']) assert.equal(linesOf(r, p).length, 1, `want one "${p.trim()}" line in timing.txt`);
  assert.equal(r.curlCalls.filter((c) => c.endsWith('pin-login')).length, 2, 'want exactly 2 pin-login sign-ins');
  assert.equal(r.curlCalls.filter((c) => c.endsWith('console-admin')).length, 20, 'want 20 T6 ledger.grant calls');
  assert.equal(r.curlCalls.filter((c) => c.endsWith(' rest')).length, 50, 'want 50 T1–T5 rest calls');
  assert.equal(r.curlCalls.filter((c) => c.endsWith('member-checkin')).length, 20, 'want 20 T8 member-checkin calls');
  assert.equal(r.curlCalls.length, 2 + 50 + 20 + 20, `unexpected extra curl calls: ${r.curlCalls.length}`);
  for (const t of ['T1', 'T2', 'T3', 'T4', 'T5']) {
    const seg = sqlSegment(r.sql, t);
    assert.match(seg, /set local role authenticated;/, `${t} SQL no longer runs as authenticated`);
    assert.equal((seg.match(/explain \(analyze, format json\)/g) ?? []).length, 33, `${t} SQL no longer has 3 + 30 EXPLAIN ANALYZE`);
    assert.doesNotMatch(seg, /member_check_in|set\s+constraints/i, `${t} SQL holds T7 statements`);
  }
  assertNoLeak('T1–T6 with T7/T8', r);
});

// ---------------------------------------------------------------------------------------------------------------
// 05 A19 (AC-25, AC-15 catalog; owner-approved #8; spec NFR Performance, Test strategy §7; architecture.md release
// policy 2(b); architect N-5). volume-timing.test.sh --full adds, after T8 and before the reconciliation lines:
//   T10 psql step `T10`, ONE transaction as owner ending in its only `rollback` (no commit): member_check_in at vol-a for
//       volume members 0032–0181 (+91 90000 20031 … 20180; none of 0001–0031 or 0182–0211), 50 teas advanced to
//       `preparing` and 25 to `completed` via public.queue_advance_order (probe admin as actor), then a stdout line
//       `t10|<active visits>|<teas preparing>|<teas completed>` (must be `t10|150|50|25`, else the queue was not built
//       → T10 FAIL), then 3 warm-ups + 30 × (`set local role authenticated`, the probe admin's real claims in
//       request.jwt.claims, `explain (analyze, format json) select * from public.staff_queue where center_id = <vol-a>
//       and visit_status = 'active'`, `reset role`). Gate: p95 of the 30 "Execution Time" values ≤ 50 ms → `T10 …`.
//   T11 psql step `T11`, 30 × `begin; <member_check_in for member n>; <t0 clock_timestamp()>; select
//       public.queue_advance_order(<probe admin>, …, <its tea order>, 'queued'); set constraints all immediate; <t1
//       clock_timestamp()>` then `rollback;`, members 0182–0211 (+91 90000 20181 … 20210), as owner. Stdout one
//       `t11|<code>|<ms>` per call; every call `ok`; p95 ≤ 50 ms → `T11 …`.
//   T12 20 × POST functions/v1/queue-action with the probe admin's token (existing sign-in; still exactly 2 pin-login
//       calls), `x-region: ap-south-1`, body exactly {action:'advance', idempotencyKey:<new uuid>, orderId:<new random
//       uuid>, expectedState:'queued'}; every reply must be 404 code not_found from x-sb-edge-region ap-south-1 (T6/T8
//       wording `call <n>: region <r>, want ap-south-1`); p95 ≤ 1.5 s; `T12 … p95 <p> ms, median <m> ms … PASS|FAIL`.
//   T14 20 × GET rest/v1/staff_queue?select=<STAFF_QUEUE_COLUMNS joined by ','>&center_id=eq.<vol-a>&
//       visit_status=eq.active (the whole query in the URL) with the probe admin's token; the column list is read at run
//       time with `node -e` importing packages/domain/src/queue.ts (N-5), never a hand copy or a regex parse; every reply
//       200 and a JSON array; p95 ≤ 1 s; `T14 … p95 <p> ms, median <m> ms … PASS|FAIL`.
//   catalog  psql step `catalog`, read-only, `<jobname>|<t|f>` per cron.job row named wp-*: wp-close-stale-visits must
//       exist and every wp-* job must be active, else FAIL naming the job → one `catalog …` line.
//   reconciliation parts 2–5  psql step `reconcile05`, read-only, all of dev (no center filter), after T8; stdout
//       `r2|<mismatches>|<refunds>` (every refund +1 on a cancelled visit with a cancelled shake, same membership, its −1
//       debit, ≤ 1 per visit, notes row with reason + staff|center_admin, audit row credit.refunded or visit.cancelled
//       with refund_entry_id) · `r3|<mismatches>|<centers>` (count(refund) ≤ count(cancelled visits) per center) ·
//       `r4|<mismatches>|<visits>` (every visit's order states consistent, AC-13) · `r5|<stale past grace>|<stale within
//       grace>` (active visits with service_day < the center's current service day; a center counts as past grace only
//       once 20 min have passed since its local midnight). Timing lines `reconciliation-2 …` … `reconciliation-5 …`
//       (part 1 keeps its 04 `reconciliation …` line). Part 5 with 0 past grace but some within grace → a line saying
//       "within grace", not a failure.
// Each breach is one gate in `RESULT: FAIL (<n> gate(s) breached)`. The curl stub logs queue-action / staff-queue calls
// to CURL_STUB_05_LOG (region, JWT sub, staff_queue URL, queue-action body), so the 03/04 exact-count cases above keep
// counting only their own calls.
// RED before the --full part exists: no psql step T10/T11/catalog/reconcile05, no queue-action or staff_queue call, no
// T10/T11/T12/T14/catalog/reconciliation-2..5 line in timing.txt. The --self-test verdicts (#8) are green on arrival.
import { STAFF_QUEUE_COLUMNS } from '../../packages/domain/src/queue.ts';

const ADMIN_SUB = '00000000-0000-4000-8000-00000000a171';
const MEMBER_SUB = '00000000-0000-4000-8000-00000000a173';
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const calls05 = (r: TimingRun, kind: string) => r.log05.filter((l) => l === `curl call ${kind}`).length;
const field05 = (r: TimingRun, kind: string, key: string) =>
  r.log05.filter((l) => l.startsWith(`${kind} ${key}=`)).map((l) => l.slice(`${kind} ${key}=`.length));
const SAMPLE_GATES = ['T1', 'T2', 'T3', 'T4', 'T5', 'T6', 'T7', 'T8', 'T10', 'T11', 'T12', 'T14'];
/** Every gate line except the one(s) named still passes, and exactly one gate is breached. */
function assertOnlyGate(label: string, r: TimingRun, failing: string) {
  for (const g of [...SAMPLE_GATES, 'catalog', 'reconciliation', 'reconciliation-2', 'reconciliation-3', 'reconciliation-4', 'reconciliation-5']) {
    if (g === failing) continue;
    assert.match(r.timing ?? '', new RegExp(`^${esc(g)} .*PASS$`, 'm'), `${label}: ${g} no longer passes`);
  }
  assert.match(r.timing ?? '', /RESULT: FAIL \(1 gate/, `${label}: timing.txt lacks RESULT: FAIL (1 gate…)`);
  assertNoLeak(label, r);
}
// 9 × 100 ms, 2 × 250 ms, 9 × 900 ms: median 250 (both middle values), nearest-rank p95 900.
const SPREAD: Record<number, string> = Object.fromEntries(
  Array.from({ length: 20 }, (_, i) => [i + 1, i < 9 ? '0.100' : i < 11 ? '0.250' : '0.900']));

// 11 A10 (E-10, owner-approved; spec NFR T10, Test strategy §4): the 05 fixture (50 teas preparing by ONE actor via
// queue_advance_order) is impossible under the one-open rule, and queue_advance_order no longer starts an order. The
// queue is now built by owner-role updates inside the same rolled-back transaction: 30 teas preparing + 20 ready, each
// with its own synthetic owner (gen_random_uuid()), 25 teas completed (shakes queued); the line is t10|150|30|20|25.
test('volume-timing.test.sh --full: T10 SQL: 150 check-ins (0032–0181) + 30 preparing + 20 ready (synthetic owners) + 25 completed by owner-role updates, then 30 × EXPLAIN ANALYZE as authenticated with probe-admin claims, inside one transaction ending in rollback', () => {
  const r = runTiming(['--full'], LOCAL_ENV());
  const seg = sqlSegment(r.sql, 'T10');
  assert.notEqual(seg, '', `no psql step T10 was sent (staff_queue never timed) -- ${shown(r)}`);
  const explainRe = /explain\s*\(\s*analyze\s*,\s*format\s+json\s*\)\s*select\s+\*\s+from\s+public\.staff_queue\s+where\s[^;]*visit_status\s*=\s*'active'/gi;
  const explains = [...seg.matchAll(explainRe)];
  assert.equal(explains.length, 33, `want 3 warm-ups + 30 EXPLAIN ANALYZE of public.staff_queue (visit_status = 'active'), got ${explains.length}`);
  assert.ok(seg.includes(VOL_A), 'T10 does not filter staff_queue by the vol-a center id');
  assert.match(seg, /set\s+local\s+role\s+authenticated/i, 'T10 EXPLAIN does not run as authenticated');
  assert.match(seg, /reset\s+role/i, 'T10 never resets the role between reads');
  assert.match(seg, /request\.jwt\.claims/, 'T10 does not set request.jwt.claims');
  assert.ok(seg.includes(ADMIN_SUB), "T10 does not use the probe admin's session claims");
  assert.ok(!seg.includes(MEMBER_SUB), "T10 uses member 0001's claims instead of the probe admin's");
  const firstExplain = explains[0].index ?? 0;
  const lastExplain = explains[explains.length - 1].index ?? 0;
  const lastCheckin = seg.lastIndexOf('public.member_check_in');
  const lastUpdate = seg.search(/update\s+public\.orders\b[^;]*;(?![\s\S]*update\s+public\.orders\b)/i);
  assert.ok(lastCheckin >= 0, 'T10 SQL has no public.member_check_in');
  assert.ok(lastUpdate >= 0, 'T10 SQL has no owner-role `update public.orders` (11 fixture)');
  assert.ok(lastCheckin < firstExplain && lastUpdate < firstExplain, 'T10 builds the queue after the first EXPLAIN (it must exist before the timed reads)');
  assert.ok(lastUpdate < seg.search(/set\s+local\s+role/i), 'T10 updates orders after the first role switch (the build must run as owner)');
  assert.doesNotMatch(seg, /queue_advance_order|queue_start_order|queue_take_over_order/, 'T10 builds the queue through a queue function (11: owner-role updates only)');
  assert.match(seg, /'ready'/, "T10 SQL never sets a tea to 'ready' (11 fixture: 20 ready teas)");
  assert.match(seg, /owner_id\s*=\s*gen_random_uuid\(\)/i, 'T10 SQL does not give each started tea its own synthetic owner (owner_id = gen_random_uuid())');
  // The 150/30/20/25 queue itself is proven by the `t10|…` line (verdict cases below), not by SQL literals.
  const start = seg.search(/\b(begin|start\s+transaction)\b/i);
  assert.ok(start >= 0 && start < seg.indexOf('member_check_in'), 'T10 check-ins are not inside an explicit transaction');
  const rollbacks = [...seg.matchAll(/\brollback\b/gi)];
  assert.equal(rollbacks.length, 1, `T10 must be ONE transaction ending in rollback, got ${rollbacks.length} rollback(s)`);
  assert.ok((rollbacks[0].index ?? 0) > lastExplain, 'T10 rolls back before the last EXPLAIN (the reads must see the queue)');
  assert.doesNotMatch(seg, /\bcommit\b/i, 'T10 commits (the queue must never be kept)');
  assert.ok(seg.includes(volPhone(32)) && seg.includes(volPhone(181)), 'T10 does not use volume members 0032 … 0181');
  for (const n of [...Array.from({ length: 31 }, (_, i) => i + 1), ...Array.from({ length: 30 }, (_, i) => i + 182)]) {
    assert.ok(!seg.includes(volPhone(n)), `T10 uses volume member ${String(n).padStart(4, '0')} (reserved for T7/T8/T11)`);
  }
  // Verdicts.
  assert.equal(r.status, 0, `T10 fast, queue built: want exit 0, got ${r.status} -- ${shown(r)}`);
  assert.equal(linesOf(r, 'T10 ').length, 1, 'want one T10 line in timing.txt');
  assert.match(r.timing ?? '', /^T10 .*PASS$/m, 'timing.txt has no T10 PASS line');
  const breach = runTiming(['--full'], LOCAL_ENV(), { t10: t10Out([...fast().slice(0, 28), 50.1, 50.1]) });
  assert.equal(breach.status, 1, `T10 p95 50.1 ms: want exit 1, got ${breach.status} -- ${shown(breach)}`);
  assert.match(breach.timing ?? '', /^T10 .*50\.1.*FAIL$/m, 'timing.txt does not name T10 with its p95 and FAIL');
  assertOnlyGate('T10 breach', breach, 'T10');
  for (const [label, t10] of [['149 visits', t10Out(fast(), 't10|149|30|20|25')], ['29 preparing', t10Out(fast(), 't10|150|29|20|25')],
    ['0 ready', t10Out(fast(), 't10|150|30|0|25')], ['0 completed', t10Out(fast(), 't10|150|30|20|0')],
    ['the 05 line t10|150|50|25', t10Out(fast(), 't10|150|50|25')], ['no queue line', explainOut(fast())],
    ['32 EXPLAIN results', t10Out(fast()).split('\n').slice(0, -2).join('\n') + '\n']] as const) {
    const x = runTiming(['--full'], LOCAL_ENV(), { t10 });
    assert.equal(x.status, 1, `T10 ${label}: want exit 1, got ${x.status} -- ${shown(x)}`);
    assert.match(x.timing ?? '', /^T10 .*FAIL/m, `T10 ${label}: no T10 FAIL line`);
    assertOnlyGate(`T10 ${label}`, x, 'T10');
  }
  const seed = runTiming(['--full'], LOCAL_ENV(), { counts: `49999|2000|2|${VOL_A}|${HEAVY}|${T6_MID}` });
  assert.equal(sqlSegment(seed.sql, 'T10'), '', 'T10 ran although the counts check failed (short seed)');
});

// 11 A10 (E-10, owner-approved; spec NFR T11): T11 is retargeted from queue_advance_order(<tea>, 'queued') (now
// invalid_transition) to queue_start_order(<FIFO-first queued order at vol-a today>) by the probe admin; the target is
// chosen before the timed window (state 'queued', ordered by queued_at then token_no, as the function's FIFO read).
test('volume-timing.test.sh --full: T11 SQL: members 0182–0211, queue_start_order of the FIFO-first queued order at vol-a today, `set constraints all immediate` inside the timed window, rollback', () => {
  const r = runTiming(['--full'], LOCAL_ENV());
  const seg = sqlSegment(r.sql, 'T11');
  assert.notEqual(seg, '', `no psql step T11 was sent (queue_start_order never timed) -- ${shown(r)}`);
  assert.doesNotMatch(seg, /queue_advance_order/, 'T11 still times queue_advance_order (11: queue_start_order)');
  const blocks = seg.split(/\bbegin\b[^;]*;/i).slice(1).filter((b) => /public\.queue_start_order\s*\(/i.test(b));
  assert.equal(blocks.length, 30, `want 30 begin … queue_start_order blocks in the T11 SQL, got ${blocks.length}`);
  for (const [i, b] of blocks.entries()) {
    const end = b.search(/\brollback\b/i);
    assert.ok(end > 0, `T11 call ${i + 1}: no rollback after queue_advance_order`);
    const tx = b.slice(0, end);
    const checkin = tx.search(/public\.member_check_in\s*\(/i);
    const call = tx.search(/public\.queue_start_order\s*\(/i);
    const set = tx.search(/set\s+constraints\s+all\s+immediate/i);
    const t0 = tx.indexOf('clock_timestamp()');
    const t1 = tx.lastIndexOf('clock_timestamp()');
    assert.ok(checkin >= 0 && checkin < call, `T11 call ${i + 1}: no member_check_in before queue_start_order in the same transaction`);
    assert.ok(t0 > checkin, `T11 call ${i + 1}: the check-in is inside the timed window (only the start is timed)`);
    assert.ok(t0 < call, `T11 call ${i + 1}: no clock_timestamp() start reading before queue_start_order`);
    assert.ok(set > call, `T11 call ${i + 1}: \`set constraints all immediate\` is not after queue_start_order, before rollback`);
    assert.ok(t1 > set, `T11 call ${i + 1}: the end clock_timestamp() reading is not after \`set constraints all immediate\``);
    const pick = tx.slice(tx.indexOf(';', checkin) + 1, t0); // after the check-in statement, before the timed window
    assert.match(pick, /'vol-a'/, `T11 call ${i + 1}: the target is not chosen at vol-a between the check-in and the timed window`);
    assert.match(pick, /state\s*=\s*'queued'/, `T11 call ${i + 1}: the target is not a queued order (FIFO-first queued order)`);
    assert.match(pick, /order\s+by\s+[\w.]*queued_at\s*,\s*[\w.]*token_no\b/i, `T11 call ${i + 1}: the target is not FIFO-first (order by queued_at, token_no)`);
    assert.match(pick, /service_day/, `T11 call ${i + 1}: the target is not limited to today's service day`);
    assert.doesNotMatch(tx.slice(call, set), /'queued'|'preparing'/, `T11 call ${i + 1}: queue_start_order is given an expected state (start takes none)`);
  }
  assert.doesNotMatch(seg, /\bcommit\b/i, 'T11 SQL commits (must roll every call back)');
  assert.doesNotMatch(seg, /set\s+local\s+role/i, 'T11 must run as owner, not as authenticated');
  for (let n = 182; n <= 211; n++) assert.ok(seg.includes(volPhone(n)), `T11 SQL does not use volume member ${String(n).padStart(4, '0')}`);
  for (let n = 1; n <= 181; n++) assert.ok(!seg.includes(volPhone(n)), `T11 SQL uses volume member ${String(n).padStart(4, '0')} (reserved for T7/T8/T10)`);
  assert.equal(r.status, 0, `T11 fast and accepted: want exit 0, got ${r.status} -- ${shown(r)}`);
  assert.equal(linesOf(r, 'T11 ').length, 1, 'want one T11 line in timing.txt');
  assert.match(r.timing ?? '', /^T11 .*PASS$/m, 'timing.txt has no T11 PASS line');
  const breach = runTiming(['--full'], LOCAL_ENV(), { t11: t11Out([...fast().slice(0, 28), 50.1, 50.1]) });
  assert.equal(breach.status, 1, `T11 p95 50.1 ms: want exit 1, got ${breach.status} -- ${shown(breach)}`);
  assert.match(breach.timing ?? '', /^T11 .*50\.1.*FAIL$/m, 'timing.txt does not name T11 with its p95 and FAIL');
  assertOnlyGate('T11 breach', breach, 'T11');
  const refused = runTiming(['--full'], LOCAL_ENV(), { t11: t11Out(fast(), (i) => (i === 6 ? 'state_changed' : 'ok')) });
  assert.equal(refused.status, 1, `T11 call 7 state_changed: want exit 1, got ${refused.status} -- ${shown(refused)}`);
  assert.match(refused.timing ?? '', /^T11 .*state_changed.*FAIL/m, 'a refused T11 call is not a T11 FAIL naming its code');
  assertOnlyGate('T11 refused', refused, 'T11');
  for (const code of ['not_next', 'open_token_exists']) {
    const x = runTiming(['--full'], LOCAL_ENV(), { t11: t11Out(fast(), (i) => (i === 0 ? code : 'ok')) });
    assert.equal(x.status, 1, `T11 call 1 ${code}: want exit 1, got ${x.status} -- ${shown(x)}`);
    assert.match(x.timing ?? '', new RegExp(`^T11 .*${code}.*FAIL`, 'm'), `T11 call 1 ${code} is not a T11 FAIL naming its code`);
    assert.match(linesOf(x, 'T11 ')[0] ?? '', /queue_start_order/, `T11 ${code}: the T11 line does not name queue_start_order`);
  }
  assert.match(linesOf(r, 'T11 ')[0] ?? '', /^T11 queue_start_order /, 'the T11 line does not name queue_start_order');
  const short = runTiming(['--full'], LOCAL_ENV(), { t11: t11Out(fast().slice(0, 29)) });
  assert.equal(short.status, 1, `T11 29 results for 30 calls: want exit 1, got ${short.status} -- ${shown(short)}`);
  assert.match(short.timing ?? '', /^T11 .*FAIL/m, 'T11 with a missing result is not a FAIL');
});

// 11 A10 (E-10, owner-approved; spec NFR T12): the body becomes {action:'step', …, expectedState:'preparing'} (an
// `advance` body is now a 400 before SQL and would not time the SQL path); 'advance' appears in no T12 body.
test('volume-timing.test.sh --full: T12: every call sends x-region: ap-south-1, body action step / expectedState preparing (never advance); another `x-sb-edge-region` → T12 FAIL line, exit 1', () => {
  const r = runTiming(['--full'], LOCAL_ENV());
  assert.equal(calls05(r, 'queue-action'), 20, `want 20 queue-action calls, got ${calls05(r, 'queue-action')} -- ${shown(r)}`);
  for (const [i, v] of field05(r, 'queue-action', 'x-region').entries()) assert.equal(v, 'ap-south-1', `queue-action call ${i + 1} did not send x-region: ap-south-1 (${v})`);
  for (const [i, v] of field05(r, 'queue-action', 'sub').entries()) assert.equal(v, ADMIN_SUB, `queue-action call ${i + 1} is not made with the probe admin's token (sub ${v})`);
  const bodies = field05(r, 'queue-action', 'body').map((b) => JSON.parse(b) as Record<string, unknown>);
  assert.equal(bodies.length, 20, 'want 20 queue-action bodies');
  for (const [i, b] of bodies.entries()) {
    assert.deepEqual(Object.keys(b).sort(), ['action', 'expectedState', 'idempotencyKey', 'orderId'], `queue-action call ${i + 1}: body keys`);
    assert.equal(b.action, 'step', `queue-action call ${i + 1}: action (11: step, never advance)`);
    assert.equal(b.expectedState, 'preparing', `queue-action call ${i + 1}: expectedState`);
    assert.match(String(b.orderId), UUID_RE, `queue-action call ${i + 1}: orderId is not a uuid`);
    assert.match(String(b.idempotencyKey), UUID_RE, `queue-action call ${i + 1}: idempotencyKey is not a uuid`);
  }
  for (const [i, raw] of field05(r, 'queue-action', 'body').entries()) assert.ok(!raw.includes('advance'), `queue-action call ${i + 1}: the body holds 'advance'`);
  assert.equal(new Set(bodies.map((b) => b.orderId)).size, 20, 'T12 orderIds are not fresh random uuids per call');
  assert.equal(new Set(bodies.map((b) => b.idempotencyKey)).size, 20, 'T12 idempotency keys are reused');
  assert.equal(r.curlCalls.filter((c) => c.endsWith('pin-login')).length, 2, 'T12 must reuse the probe admin sign-in (want exactly 2 pin-login calls)');
  assert.equal(r.status, 0, `pinned 404 not_found replies: want exit 0, got ${r.status} -- ${shown(r)}`);
  assert.equal(linesOf(r, 'T12 ').length, 1, 'want one T12 line in timing.txt');
  assert.match(r.timing ?? '', /^T12 .*median [0-9.]+ ms.*ap-south-1.*PASS$/m, 'timing.txt has no T12 PASS line with a median, naming ap-south-1');
  const spread = runTiming(['--full'], LOCAL_ENV(), { queueTimeNth: SPREAD });
  assert.match(linesOf(spread, 'T12 ')[0] ?? '', /p95 900(\.0+)? ms/, `T12 p95 of the spread is not 900 ms: ${linesOf(spread, 'T12 ')[0]}`);
  assert.match(linesOf(spread, 'T12 ')[0] ?? '', /median 250(\.0+)? ms/, `T12 median of the spread is not 250 ms: ${linesOf(spread, 'T12 ')[0]}`);
  const atLimit = runTiming(['--full'], LOCAL_ENV(), { queueTime: '1.500' });
  assert.equal(atLimit.status, 0, `T12 p95 1500 ms: want exit 0, got ${atLimit.status} -- ${shown(atLimit)}`);
  assert.match(atLimit.timing ?? '', /^T12 .*1500.*PASS$/m, 'T12 p95 1500 ms is not a PASS');
  const slow = runTiming(['--full'], LOCAL_ENV(), { queueTime: '1.501' });
  assert.equal(slow.status, 1, `T12 p95 1501 ms: want exit 1, got ${slow.status} -- ${shown(slow)}`);
  assert.match(slow.timing ?? '', /^T12 .*1501.*FAIL$/m, 'T12 p95 1501 ms is not a FAIL naming its p95');
  assertOnlyGate('T12 slow', slow, 'T12');
  const cases: Array<[string, Stubs, string, number]> = [
    ['every reply us-east-2', { queueHeaders: 'x-sb-edge-region: us-east-2' }, 'us-east-2', 1],
    ['every reply ap-south-2 (look-alike)', { queueHeaders: 'x-sb-edge-region: ap-south-2' }, 'ap-south-2', 1],
    ['no x-sb-edge-region header', { queueHeaders: 'content-type: application/json' }, 'none', 1],
    ['no reply headers at all', { queueHeaders: null }, 'none', 1],
    ['only call 9 of 20 from us-west-1', { queueHeadersNth: { 9: 'x-sb-edge-region: us-west-1' } }, 'us-west-1', 9],
  ];
  for (const [label, stubs, region, call] of cases) {
    const x = runTiming(['--full'], LOCAL_ENV(), stubs);
    assert.equal(x.status, 1, `${label}: want exit 1, got ${x.status} -- ${shown(x)}`);
    const t12 = linesOf(x, 'T12 ');
    assert.equal(t12.length, 1, `${label}: want one T12 line in timing.txt, got ${t12.length}`);
    assert.match(t12[0], /FAIL/, `${label}: T12 line is not a FAIL: ${t12[0]}`);
    assert.ok(t12[0].includes(`call ${call}:`), `${label}: T12 line does not name call ${call}: ${t12[0]}`);
    assert.ok(t12[0].includes(`region ${region},`), `${label}: T12 line does not report region ${region}: ${t12[0]}`);
    assert.ok(t12[0].includes('ap-south-1'), `${label}: T12 line does not name the wanted region: ${t12[0]}`);
    assertOnlyGate(label, x, 'T12');
  }
  for (const [label, queueStatus, queueBody] of [
    ['200 ok:true (a write happened)', 200, JSON.stringify({ ok: true, orderId: HEAVY, state: 'preparing' })],
    ['403 forbidden', 403, JSON.stringify({ ok: false, code: 'forbidden' })],
    ['404 with another code', 404, JSON.stringify({ ok: false, code: 'invalid_request' })],
    ['500 internal', 500, JSON.stringify({ ok: false, code: 'internal' })],
  ] as const) {
    const x = runTiming(['--full'], LOCAL_ENV(), { queueStatus, queueBody });
    assert.equal(x.status, 1, `T12 ${label}: want exit 1, got ${x.status} -- ${shown(x)}`);
    assert.match(linesOf(x, 'T12 ')[0] ?? '', new RegExp(`FAIL.*call 1:.*${queueStatus}`), `T12 ${label}: not a T12 FAIL naming call 1 and the status`);
    assertOnlyGate(`T12 ${label}`, x, 'T12');
  }
});

test('volume-timing.test.sh --full: T14: the select equals STAFF_QUEUE_COLUMNS read with `node -e` importing packages/domain/src/queue.ts (not a regex); non-200 → FAIL', () => {
  const want = STAFF_QUEUE_COLUMNS.join(',');
  const r = runTiming(['--full'], LOCAL_ENV());
  assert.equal(calls05(r, 'staff-queue'), 20, `want 20 staff_queue reads, got ${calls05(r, 'staff-queue')} -- ${shown(r)}`);
  for (const [i, v] of field05(r, 'staff-queue', 'sub').entries()) assert.equal(v, ADMIN_SUB, `staff_queue read ${i + 1} is not made with the probe admin's token (sub ${v})`);
  for (const [i, raw] of field05(r, 'staff-queue', 'url').entries()) {
    const u = new URL(raw);
    assert.equal(`${u.protocol}//${u.host}`, API_LOCAL, `staff_queue read ${i + 1}: not sent to the target API`);
    assert.equal(u.pathname, '/rest/v1/staff_queue', `staff_queue read ${i + 1}: path`);
    assert.deepEqual([...new Set(u.searchParams.keys())].sort(), ['center_id', 'select', 'visit_status'], `staff_queue read ${i + 1}: query keys`);
    assert.equal(u.searchParams.get('select'), want, `staff_queue read ${i + 1}: select is not STAFF_QUEUE_COLUMNS (@wp/domain queue.ts)`);
    assert.equal(u.searchParams.get('center_id'), `eq.${VOL_A}`, `staff_queue read ${i + 1}: not filtered to vol-a`);
    assert.equal(u.searchParams.get('visit_status'), 'eq.active', `staff_queue read ${i + 1}: not filtered to active visits`);
  }
  const text = fs.readFileSync(timingScript, 'utf8');
  assert.match(text, /packages\/domain\/src\/queue\.ts/, 'volume-timing.test.sh does not read packages/domain/src/queue.ts');
  assert.match(text, /\bnode\b[^\n]*(\s-e\b|\s--eval\b|--input-type)/, 'volume-timing.test.sh does not run `node -e` to read the column list');
  assert.match(text, /STAFF_QUEUE_COLUMNS/, 'volume-timing.test.sh does not name STAFF_QUEUE_COLUMNS');
  assert.doesNotMatch(text, /\b(grep|sed|awk|perl)\b[^\n]*queue\.ts/, 'volume-timing.test.sh parses queue.ts with a text tool (architect N-5: import it)');
  for (const c of ['tea_state_changed_at', 'shake_queued_at', 'shake_state_changed_at']) {
    assert.ok(!text.includes(c), `volume-timing.test.sh holds a hand-copied staff_queue column (${c}); read STAFF_QUEUE_COLUMNS instead`);
  }
  assert.equal(r.status, 0, `200 [] replies: want exit 0, got ${r.status} -- ${shown(r)}`);
  assert.equal(linesOf(r, 'T14 ').length, 1, 'want one T14 line in timing.txt');
  assert.match(r.timing ?? '', /^T14 .*median [0-9.]+ ms.*PASS$/m, 'timing.txt has no T14 PASS line with a median');
  const rows = runTiming(['--full'], LOCAL_ENV(), { sqBody: JSON.stringify([Object.fromEntries(STAFF_QUEUE_COLUMNS.map((c) => [c, null]))]) });
  assert.equal(rows.status, 0, `200 with one row: want exit 0, got ${rows.status} -- ${shown(rows)}`);
  const spread = runTiming(['--full'], LOCAL_ENV(), { sqTimeNth: SPREAD });
  assert.match(linesOf(spread, 'T14 ')[0] ?? '', /p95 900(\.0+)? ms/, `T14 p95 of the spread is not 900 ms: ${linesOf(spread, 'T14 ')[0]}`);
  assert.match(linesOf(spread, 'T14 ')[0] ?? '', /median 250(\.0+)? ms/, `T14 median of the spread is not 250 ms: ${linesOf(spread, 'T14 ')[0]}`);
  assert.equal(spread.status, 0, `T14 p95 900 ms: want exit 0, got ${spread.status} -- ${shown(spread)}`);
  const atLimit = runTiming(['--full'], LOCAL_ENV(), { sqTime: '1.000' });
  assert.equal(atLimit.status, 0, `T14 p95 1000 ms: want exit 0, got ${atLimit.status} -- ${shown(atLimit)}`);
  assert.match(atLimit.timing ?? '', /^T14 .*1000.*PASS$/m, 'T14 p95 1000 ms is not a PASS');
  const slow = runTiming(['--full'], LOCAL_ENV(), { sqTime: '1.001' });
  assert.equal(slow.status, 1, `T14 p95 1001 ms: want exit 1, got ${slow.status} -- ${shown(slow)}`);
  assert.match(slow.timing ?? '', /^T14 .*1001.*FAIL$/m, 'T14 p95 1001 ms is not a FAIL naming its p95');
  assertOnlyGate('T14 slow', slow, 'T14');
  for (const [label, sqStatus, sqBody] of [['401', 401, JSON.stringify({ code: 'PGRST301', message: 'x' })],
    ['500', 500, '{}'], ['206', 206, '[]']] as const) {
    const x = runTiming(['--full'], LOCAL_ENV(), { sqStatus, sqBody });
    assert.equal(x.status, 1, `T14 HTTP ${label}: want exit 1, got ${x.status} -- ${shown(x)}`);
    assert.match(linesOf(x, 'T14 ')[0] ?? '', new RegExp(`FAIL.*call 1:.*${sqStatus}`), `T14 HTTP ${label}: not a T14 FAIL naming call 1 and the status`);
    assertOnlyGate(`T14 HTTP ${label}`, x, 'T14');
  }
  for (const [label, sqBody] of [['object body', '{}'], ['empty body', ''], ['not JSON', 'nope']] as const) {
    const x = runTiming(['--full'], LOCAL_ENV(), { sqBody });
    assert.equal(x.status, 1, `T14 200 with ${label}: want exit 1, got ${x.status} -- ${shown(x)}`);
    assert.match(linesOf(x, 'T14 ')[0] ?? '', /FAIL.*call 1:/, `T14 200 with ${label}: not a T14 FAIL naming call 1`);
    assertOnlyGate(`T14 ${label}`, x, 'T14');
  }
});

test('volume-timing.test.sh --full: catalog: `wp-close-stale-visits` missing or inactive → FAIL (read-only)', () => {
  const r = runTiming(['--full'], LOCAL_ENV());
  const seg = sqlSegment(r.sql, 'catalog');
  assert.notEqual(seg, '', `no psql step catalog was sent -- ${shown(r)}`);
  assert.match(seg, /read\s+only/i, 'catalog SQL is not run read-only');
  assert.match(seg, /\bcron\.job\b/, 'catalog SQL does not read cron.job');
  assert.match(seg, /'wp-/, "catalog SQL does not select the wp-* jobs");
  assert.doesNotMatch(seg, /\b(insert|update|delete|truncate|merge)\b|cron\.(schedule|unschedule|alter_job)/i, 'catalog SQL changes the job catalog');
  assert.equal(r.status, 0, `job active: want exit 0, got ${r.status} -- ${shown(r)}`);
  assert.equal(linesOf(r, 'catalog ').length, 1, 'want one catalog line in timing.txt');
  assert.match(r.timing ?? '', /^catalog .*wp-close-stale-visits.*PASS$/m, 'timing.txt has no catalog PASS line naming wp-close-stale-visits');
  const more = runTiming(['--full'], LOCAL_ENV(), { catalog: 'wp-close-stale-visits|t\nwp-other|t' });
  assert.equal(more.status, 0, `two active wp-* jobs: want exit 0, got ${more.status} -- ${shown(more)}`);
  for (const [label, catalog, names] of [['missing', '', 'wp-close-stale-visits'], ['inactive', 'wp-close-stale-visits|f', 'wp-close-stale-visits'],
    ['another wp-* job inactive', 'wp-close-stale-visits|t\nwp-other|f', 'wp-other'], ['garbled', 'nope', 'wp-close-stale-visits']] as const) {
    const x = runTiming(['--full'], LOCAL_ENV(), { catalog });
    assert.equal(x.status, 1, `catalog ${label}: want exit 1, got ${x.status} -- ${shown(x)}`);
    const line = linesOf(x, 'catalog ');
    assert.equal(line.length, 1, `catalog ${label}: want one catalog line, got ${line.length}`);
    assert.match(line[0], /FAIL/, `catalog ${label}: line is not a FAIL: ${line[0]}`);
    assert.ok(line[0].includes(names), `catalog ${label}: line does not name ${names}: ${line[0]}`);
    assertOnlyGate(`catalog ${label}`, x, 'catalog');
  }
});

test('volume-timing.test.sh --full: stub reconciliation mismatch in any of the 5 parts → exit 1', () => {
  const ok = runTiming(['--full'], LOCAL_ENV());
  const seg = sqlSegment(ok.sql, 'reconcile05');
  assert.notEqual(seg, '', `no psql step reconcile05 was sent -- ${shown(ok)}`);
  assert.match(seg, /read\s+only/i, 'reconciliation parts 2–5 SQL is not run read-only');
  assert.doesNotMatch(seg, /\b(insert|update|delete|truncate|merge)\b|member_check_in|queue_advance_order|close_stale_visits/i, 'reconciliation parts 2–5 SQL writes');
  for (const [what, re] of [['public.credit_ledger', /public\.credit_ledger\b/], ["'refund' entries", /'refund'/], ['public.credit_ledger_notes', /public\.credit_ledger_notes\b/],
    ['public.audit_events', /public\.audit_events\b/], ['public.orders', /public\.orders\b/], ['public.visits', /public\.visits\b/],
    ['the centers\' timezone', /\btimezone\b/]] as const) {
    assert.match(seg, re, `reconciliation parts 2–5 SQL does not read ${what}`);
  }
  assert.doesNotMatch(seg, /vol-[ab]/, 'reconciliation parts 2–5 are filtered to the volume centers (must cover all of dev)');
  assert.equal(ok.status, 0, `clean: want exit 0, got ${ok.status} -- ${shown(ok)}`);
  const t = ok.timing ?? '';
  for (const n of [2, 3, 4, 5]) {
    assert.equal(linesOf(ok, `reconciliation-${n} `).length, 1, `want one reconciliation-${n} line in timing.txt`);
    assert.match(t, new RegExp(`^reconciliation-${n} .*PASS$`, 'm'), `timing.txt has no reconciliation-${n} PASS line`);
    assert.ok(t.indexOf(`\nreconciliation-${n} `) > t.indexOf('\nT8 '), `reconciliation-${n} does not run after T8 (T8 may write a visit)`);
  }
  assert.equal(linesOf(ok, 'reconciliation ').length, 1, 'part 1 keeps exactly one 04 `reconciliation …` line');
  const cases: Array<[string, Stubs, string, string]> = [
    ['part 1: 2 mismatches', { reconcile: '2|12|10' }, 'reconciliation', '2'],
    ['part 2: 1 bad refund', { reconcile05: 'r2|1|3\nr3|0|2\nr4|0|12\nr5|0|0' }, 'reconciliation-2', '1'],
    ['part 3: refunds > cancelled visits at 1 center', { reconcile05: 'r2|0|3\nr3|1|2\nr4|0|12\nr5|0|0' }, 'reconciliation-3', '1'],
    ['part 4: 4 inconsistent visits', { reconcile05: 'r2|0|3\nr3|0|2\nr4|4|12\nr5|0|0' }, 'reconciliation-4', '4'],
    ['part 5: 2 stale visits past grace', { reconcile05: 'r2|0|3\nr3|0|2\nr4|0|12\nr5|2|0' }, 'reconciliation-5', '2'],
    ['part 5: stale past grace + others within grace', { reconcile05: 'r2|0|3\nr3|0|2\nr4|0|12\nr5|1|3' }, 'reconciliation-5', '1'],
    ['part 4 line missing', { reconcile05: 'r2|0|3\nr3|0|2\nr5|0|0' }, 'reconciliation-4', ''],
    ['part 3 garbled', { reconcile05: 'r2|0|3\nr3|x|y\nr4|0|12\nr5|0|0' }, 'reconciliation-3', ''],
    ['no output at all', { reconcile05: '' }, 'reconciliation-2', ''],
  ];
  for (const [label, stubs, part, count] of cases) {
    const x = runTiming(['--full'], LOCAL_ENV(), stubs);
    assert.equal(x.status, 1, `${label}: want exit 1, got ${x.status} -- ${shown(x)}`);
    const line = linesOf(x, `${part} `);
    assert.equal(line.length, 1, `${label}: want one ${part} line in timing.txt, got ${line.length}`);
    assert.match(line[0], /FAIL$/, `${label}: ${part} line is not a FAIL: ${line[0]}`);
    if (count) assert.match(line[0], new RegExp(`\\b${count}\\b`), `${label}: ${part} line does not report ${count}: ${line[0]}`);
    if (label === 'no output at all') {
      for (const n of [3, 4, 5]) assert.match(x.timing ?? '', new RegExp(`^reconciliation-${n} .*FAIL$`, 'm'), `no output: reconciliation-${n} is not a FAIL`);
      assert.match(x.timing ?? '', /RESULT: FAIL \(4 gate/, 'no output: want 4 gates breached (parts 2–5)');
      continue;
    }
    assertOnlyGate(label, x, part);
  }
});

test('volume-timing.test.sh --full: stale-visit part within 20 min of center midnight → "within grace", not a failure', () => {
  const r = runTiming(['--full'], LOCAL_ENV());
  const seg = sqlSegment(r.sql, 'reconcile05');
  assert.notEqual(seg, '', `no psql step reconcile05 was sent -- ${shown(r)}`);
  assert.match(seg, /'active'/, "part 5 does not count 'active' visits");
  assert.match(seg, /service_day/, 'part 5 does not compare service_day');
  assert.ok(/\b20\s*min/i.test(seg) || /min\w*=20\b/i.test(seg), 'part 5 SQL does not hold the 20-minute grace after center-local midnight');
  const x = runTiming(['--full'], LOCAL_ENV(), { reconcile05: 'r2|0|3\nr3|0|2\nr4|0|12\nr5|0|3' });
  assert.equal(x.status, 0, `0 past grace, 3 within grace: want exit 0, got ${x.status} -- ${shown(x)}`);
  const line = linesOf(x, 'reconciliation-5 ');
  assert.equal(line.length, 1, 'want one reconciliation-5 line');
  assert.match(line[0], /within grace/, `reconciliation-5 line does not say "within grace": ${line[0]}`);
  assert.doesNotMatch(line[0], /FAIL/, `reconciliation-5 within grace is a FAIL: ${line[0]}`);
  assert.match(x.timing ?? '', /RESULT: PASS/, 'within grace: timing.txt lacks RESULT: PASS');
  assertNoLeak('within grace', x);
});

test('volume-timing.test.sh --full: T1–T8 cases unchanged (with T10, T11, T12, T14, the catalog and reconciliation parts 2–5 added)', () => {
  const r = runTiming(['--full'], LOCAL_ENV());
  assert.equal(r.status, 0, `all fast and clean: want exit 0, got ${r.status} -- ${shown(r)}`);
  assert.match(r.timing ?? '', /RESULT: PASS/, 'timing.txt lacks RESULT: PASS');
  for (const p of [...SAMPLE_GATES, 'catalog', 'reconciliation', 'reconciliation-2', 'reconciliation-3', 'reconciliation-4', 'reconciliation-5']) {
    assert.equal(linesOf(r, `${p} `).filter((l) => / PASS$/.test(l)).length, 1, `want one ${p} PASS line`);
  }
  assert.equal(r.curlCalls.length, 2 + 50 + 20 + 20, `03/04 curl calls changed: ${r.curlCalls.length}`);
  assert.equal(r.log05.filter((l) => l.startsWith('curl call ')).length, 40, 'want exactly 20 queue-action + 20 staff_queue calls');
  for (const t of ['T1', 'T2', 'T3', 'T4', 'T5', 'T7']) {
    assert.doesNotMatch(sqlSegment(r.sql, t), /staff_queue|queue_advance_order/i, `${t} SQL holds 05 statements`);
  }
  for (const t of ['T1', 'T2', 'T3', 'T4', 'T5']) {
    assert.equal((sqlSegment(r.sql, t).match(/explain \(analyze, format json\)/g) ?? []).length, 33, `${t} SQL no longer has 3 + 30 EXPLAIN ANALYZE`);
  }
  assertNoLeak('all gates', r);
});

// ---------------------------------------------------------------------------------------------------------------
// 06 step 6 (AC-15; spec NFR Performance T15/T16, Test strategy §3 #7/#8; plan R-3 yes, R-8 yes; architecture.md
// release policy 2(b)). Session A (tester, tests first): these cases + the additive stub fields above + the curl stub
// kind `tv-board` (CURL_STUB_06_LOG) + the psql stub's opt-in per-call reply (`<step>.out.<n>`). The --full blocks are
// written by a separate tester session (session B), so the author is not the checker. volume-timing.test.sh --full adds:
//   T15 20 × POST <API>/rest/v1/rpc/tv_board?select=token_no,kind,state, the TV's exact request (lib/tv-board-logic.ts
//       boardRequest): headers exactly `apikey: <SUPABASE_ANON_KEY>`, `Content-Type: application/json`, `Accept:
//       application/json` (no Authorization, no sign-in, no x-region, no Prefer), body exactly {"p_center_slug":"vol-a"}.
//       Every reply 200 and a JSON array, else one `T15 …` line naming the call and ending ` FAIL`. Single-shot (HTTP
//       gate, as T6/T8/T12/T14; never re-measured). Gate p95 ≤ 1000 ms; median reported:
//       `T15 tv_board anon read: p95 <p> ms, median <m> ms over 20 calls (limit 1000 ms) PASS|FAIL`.
//   T16 psql step `T16`, as owner, ONE transaction per measurement ending in its only `rollback` (no commit): the T10
//       150-visit queue at vol-a (volume members 0032–0181; none of 0001–0031 / 0182–0211), then a stdout line
//       `t16|<active visits built>` (must be `t16|150`, else T16 FAIL: the run would be vacuous), then 3 warm-ups + 30 ×
//       (`set local role anon;` `explain (analyze, format json) select * from public.tv_board('vol-a');` `reset role;`);
//       no request.jwt.claims, no `authenticated`. Gate p95 of the 30 "Execution Time" values ≤ 50 ms through
//       nightly-green's db_gate/confirm_on_breach exactly as T10 (R-3): a breach re-runs the whole step (its own build,
//       its own `t16|150`, its own rollback) once; fails only if both p95s breach. timing.txt keeps one line:
//       `T16 tv_board (anon, 150-visit queue, rolled back): db p95 <p> ms[, re-measured <p2> ms] (limit 50 ms) PASS|FAIL`
//       (a failed measurement: one `T16 …` line ending ` FAIL`); distribution + confirm lines in timing-samples.txt.
// Each breach is one gate in `RESULT: FAIL (<n> gate(s) breached)`; every earlier gate, the 03/04 curl count (92) and
// the 05 log (40 calls) are unchanged. Names here avoid `T1[0-4]` and the c-word of VOLUME_SHARD_RE (shard 2).
// RED before session B: no `T15 …` / `T16 …` line in timing.txt, no `curl call tv-board` in log06, no psql step T16.

const TV_URL = `${API_LOCAL}/rest/v1/rpc/tv_board?select=token_no,kind,state`;
const T15_LINE = /^T15 tv_board anon read: p95 ([0-9.]+) ms, median ([0-9.]+) ms over 20 calls \(limit 1000 ms\) (PASS|FAIL)$/m;
const T16_LABEL = 'T16 tv_board (anon, 150-visit queue, rolled back): ';
const T16_LINE = /^T16 tv_board \(anon, 150-visit queue, rolled back\): db p95 ([0-9.]+) ms(?:, re-measured ([0-9.]+) ms)? \(limit 50 ms\) (PASS|FAIL)$/m;
const calls06 = (r: TimingRun) => r.log06.filter((l) => l === 'curl call tv-board').length;
const field06 = (r: TimingRun, key: string) =>
  r.log06.filter((l) => l.startsWith(`tv-board ${key}=`)).map((l) => l.slice(`tv-board ${key}=`.length));
/** Each psql call of <step> separately (sqlSegment joins them). */
const sqlSegments06 = (sql: string, step: string) =>
  sql.split(/^-- var wp_step=/m).slice(1).filter((p) => p.split('\n', 1)[0].trim() === step);
const slow06 = () => [...fast().slice(0, 28), 50.1, 50.1];
const T16_EXPLAIN_RE = /explain\s*\(\s*analyze\s*,\s*format\s+json\s*\)\s*select\s+\*\s+from\s+public\.tv_board\s*\(\s*'vol-a'\s*\)/gi;
/** Every gate line except <failing> still passes (T15 and T16 included), and exactly one gate is breached. */
function assertOnlyGate06(label: string, r: TimingRun, failing: string) {
  for (const g of [...SAMPLE_GATES, 'T15', 'T16', 'catalog', 'reconciliation', 'reconciliation-2', 'reconciliation-3', 'reconciliation-4', 'reconciliation-5']) {
    if (g === failing) continue;
    assert.match(r.timing ?? '', new RegExp(`^${esc(g)} .*PASS$`, 'm'), `${label}: ${g} no longer passes`);
  }
  assert.match(r.timing ?? '', /RESULT: FAIL \(1 gate/, `${label}: timing.txt lacks RESULT: FAIL (1 gate…)`);
  assertNoLeak(label, r);
}
/** One T16 psql call: one transaction as owner that builds the 150-visit queue, then 3 + 30 anon EXPLAIN, one rollback. */
function assertT16Call(label: string, seg: string) {
  const explains = [...seg.matchAll(T16_EXPLAIN_RE)];
  assert.equal(explains.length, 33, `${label}: want 3 warm-ups + 30 EXPLAIN ANALYZE of public.tv_board('vol-a'), got ${explains.length}`);
  const firstExplain = explains[0].index ?? 0;
  const lastExplain = explains[explains.length - 1].index ?? 0;
  const lastCheckin = seg.lastIndexOf('public.member_check_in');
  assert.ok(lastCheckin >= 0, `${label}: no public.member_check_in (the 150-visit queue is not built in this call)`);
  assert.ok(lastCheckin < firstExplain, `${label}: the queue is built after the first EXPLAIN (it must exist before the timed reads)`);
  const start = seg.search(/\b(begin|start\s+transaction)\b/i);
  assert.ok(start >= 0 && start < seg.indexOf('member_check_in'), `${label}: the check-ins are not inside an explicit transaction`);
  const rollbacks = [...seg.matchAll(/\brollback\b/gi)];
  assert.equal(rollbacks.length, 1, `${label}: must be ONE transaction ending in rollback, got ${rollbacks.length} rollback(s)`);
  assert.ok((rollbacks[0].index ?? 0) > lastExplain, `${label}: rolls back before the last EXPLAIN (the reads must see the queue)`);
  assert.doesNotMatch(seg, /\bcommit\b/i, `${label}: commits (the queue must never be kept)`);
  const roles = [...seg.matchAll(/set\s+local\s+role\s+(\w+)/gi)];
  assert.equal(roles.length, 33, `${label}: want one \`set local role anon\` per EXPLAIN (33), got ${roles.length}`);
  for (const m of roles) assert.equal(m[1].toLowerCase(), 'anon', `${label}: EXPLAIN runs as ${m[1]}, not anon`);
  assert.ok((roles[0].index ?? 0) > lastCheckin, `${label}: the queue build runs as anon (must run as owner, before the first role switch)`);
  assert.equal([...seg.matchAll(/\breset\s+role\b/gi)].length, 33, `${label}: want one \`reset role\` after each anon EXPLAIN (33)`);
  assert.doesNotMatch(seg, /request\.jwt\.claims/, `${label}: sets request.jwt.claims (anon has no session)`);
  assert.doesNotMatch(seg, /staff_queue/, `${label}: reads staff_queue (T16 times tv_board only)`);
  assert.ok(seg.includes(volPhone(32)) && seg.includes(volPhone(181)), `${label}: does not use volume members 0032 … 0181`);
  for (const n of [...Array.from({ length: 31 }, (_, i) => i + 1), ...Array.from({ length: 30 }, (_, i) => i + 182)]) {
    assert.ok(!seg.includes(volPhone(n)), `${label}: uses volume member ${String(n).padStart(4, '0')} (reserved for T7/T8/T11)`);
  }
}

test('volume-timing.test.sh --full: T15: 20 × POST rpc/tv_board?select=token_no,kind,state, apikey only, body {"p_center_slug":"vol-a"}; p95 and median in timing.txt', () => {
  const r = runTiming(['--full'], LOCAL_ENV());
  assert.equal(calls06(r), 20, `want 20 rpc/tv_board calls (T15), got ${calls06(r)} -- ${shown(r)}`);
  for (const [i, v] of field06(r, 'method').entries()) assert.equal(v, 'POST', `tv_board call ${i + 1}: method`);
  for (const [i, v] of field06(r, 'url').entries()) assert.equal(v, TV_URL, `tv_board call ${i + 1}: URL is not the TV's board request`);
  for (const [i, v] of field06(r, 'headers').entries()) {
    assert.equal(v, 'accept,apikey,content-type', `tv_board call ${i + 1}: request headers are not exactly apikey, Content-Type, Accept (${v})`);
  }
  for (const [i, v] of field06(r, 'apikey').entries()) assert.equal(v, 'anon', `tv_board call ${i + 1}: apikey is not SUPABASE_ANON_KEY`);
  for (const [i, v] of field06(r, 'authorization').entries()) assert.equal(v, 'none', `tv_board call ${i + 1}: sends Authorization (the TV has no session)`);
  const bodies = field06(r, 'body');
  assert.equal(bodies.length, 20, 'want 20 tv_board bodies');
  for (const [i, b] of bodies.entries()) {
    let parsed: unknown = null;
    try { parsed = JSON.parse(b); } catch { parsed = null; }
    assert.deepEqual(parsed, { p_center_slug: 'vol-a' }, `tv_board call ${i + 1}: body is not exactly {"p_center_slug":"vol-a"}`);
  }
  assert.equal(r.curlCalls.filter((c) => c.endsWith('pin-login')).length, 2, 'T15 signs in (want exactly the 2 existing pin-login calls)');
  assert.equal(r.status, 0, `200 [] replies: want exit 0, got ${r.status} -- ${shown(r)}`);
  assert.equal(linesOf(r, 'T15 ').length, 1, 'want one T15 line in timing.txt');
  assert.match(r.timing ?? '', T15_LINE, 'timing.txt has no `T15 tv_board anon read: p95 … ms, median … ms over 20 calls (limit 1000 ms) PASS` line');
  assert.equal(T15_LINE.exec(r.timing ?? '')?.[3], 'PASS', 'T15 line is not a PASS');
  const spread = runTiming(['--full'], LOCAL_ENV(), { tvTimeNth: SPREAD });
  const s = T15_LINE.exec(spread.timing ?? '');
  assert.ok(s, `spread: no T15 line -- ${shown(spread)}`);
  assert.match(s[1], /^900(\.0+)?$/, `T15 p95 of the spread is not 900 ms: ${s[0]}`);
  assert.match(s[2], /^250(\.0+)?$/, `T15 median of the spread is not 250 ms: ${s[0]}`);
  assert.equal(spread.status, 0, `T15 p95 900 ms: want exit 0, got ${spread.status} -- ${shown(spread)}`);
  const rows = runTiming(['--full'], LOCAL_ENV(), { tvBody: JSON.stringify([{ token_no: 12, kind: 'tea', state: 'queued' }]) });
  assert.equal(rows.status, 0, `200 with one row: want exit 0, got ${rows.status} -- ${shown(rows)}`);
  assertNoLeak('T15 default', r);
});

test('volume-timing.test.sh --full: T15: a non-200 or non-array reply → T15 FAIL, exit 1', () => {
  for (const [label, tvStatus, tvBody] of [['401', 401, JSON.stringify({ code: '42501', message: 'x' })],
    ['404 (function not exposed)', 404, JSON.stringify({ code: 'PGRST202', message: 'x' })], ['500', 500, '{}'], ['206', 206, '[]']] as const) {
    const x = runTiming(['--full'], LOCAL_ENV(), { tvStatus, tvBody });
    assert.equal(x.status, 1, `T15 HTTP ${label}: want exit 1, got ${x.status} -- ${shown(x)}`);
    const line = linesOf(x, 'T15 ');
    assert.equal(line.length, 1, `T15 HTTP ${label}: want one T15 line, got ${line.length}`);
    assert.match(line[0], new RegExp(`call 1:.*${tvStatus}.* FAIL$`), `T15 HTTP ${label}: not a T15 line naming call 1 and the status, ending FAIL: ${line[0]}`);
    assertOnlyGate06(`T15 HTTP ${label}`, x, 'T15');
  }
  for (const [label, stubs, call] of [['object body', { tvBody: '{}' }, 1], ['empty body', { tvBody: '' }, 1], ['not JSON', { tvBody: 'nope' }, 1],
    ['only call 7 of 20 an object', { tvBodyNth: { 7: '{}' } }, 7]] as const) {
    const x = runTiming(['--full'], LOCAL_ENV(), stubs as Stubs);
    assert.equal(x.status, 1, `T15 200 with ${label}: want exit 1, got ${x.status} -- ${shown(x)}`);
    const line = linesOf(x, 'T15 ');
    assert.equal(line.length, 1, `T15 200 with ${label}: want one T15 line, got ${line.length}`);
    assert.match(line[0], new RegExp(`call ${call}:.* FAIL$`), `T15 200 with ${label}: not a T15 line naming call ${call}, ending FAIL: ${line[0]}`);
    assertOnlyGate06(`T15 ${label}`, x, 'T15');
  }
});

test('volume-timing.test.sh --full: T15: p95 1000 ms PASS, 1001 ms FAIL (single-shot HTTP gate, never re-measured)', () => {
  const atLimit = runTiming(['--full'], LOCAL_ENV(), { tvTime: '1.000' });
  assert.equal(atLimit.status, 0, `T15 p95 1000 ms: want exit 0, got ${atLimit.status} -- ${shown(atLimit)}`);
  const a = T15_LINE.exec(atLimit.timing ?? '');
  assert.ok(a && /^1000(\.0+)?$/.test(a[1]) && a[3] === 'PASS', `T15 p95 1000 ms is not a PASS naming its p95: ${a?.[0]}`);
  const slow = runTiming(['--full'], LOCAL_ENV(), { tvTime: '1.001' });
  assert.equal(slow.status, 1, `T15 p95 1001 ms: want exit 1, got ${slow.status} -- ${shown(slow)}`);
  const b = T15_LINE.exec(slow.timing ?? '');
  assert.ok(b && /^1001(\.0+)?$/.test(b[1]) && b[3] === 'FAIL', `T15 p95 1001 ms is not a FAIL naming its p95: ${b?.[0]}`);
  assert.equal(calls06(slow), 20, `T15 breach: want exactly 20 calls (no re-measure), got ${calls06(slow)}`);
  for (const [what, text] of [['stdout', slow.stdout], ['timing-samples.txt', slow.samples ?? '']] as const) {
    assert.doesNotMatch(text, /T15 confirm-on-breach|::warning::T15 /, `T15 is re-measured (${what}); HTTP gates stay single-shot`);
  }
  assertOnlyGate06('T15 slow', slow, 'T15');
});

test('volume-timing.test.sh --full: T16: own psql step T16, one transaction ending in its only rollback, members 0032–0181, set local role anon, 3 + 30 EXPLAIN of tv_board(\'vol-a\')', () => {
  const r = runTiming(['--full'], LOCAL_ENV());
  const segs = sqlSegments06(r.sql, 'T16');
  assert.equal(segs.length, 1, `want exactly one psql step T16 when the first p95 passes, got ${segs.length} -- ${shown(r)}`);
  assertT16Call('T16', segs[0]);
  for (const s of sqlSegments06(r.sql, 'T10')) assert.doesNotMatch(s, /tv_board/, 'T10 SQL holds tv_board statements (T10 contract unchanged)');
  assert.equal(r.status, 0, `T16 fast, queue built: want exit 0, got ${r.status} -- ${shown(r)}`);
  assert.equal(linesOf(r, 'T16 ').length, 1, 'want one T16 line in timing.txt');
  const m = T16_LINE.exec(r.timing ?? '');
  assert.ok(m && m[3] === 'PASS' && m[2] === undefined, `timing.txt has no \`${T16_LABEL}db p95 … ms (limit 50 ms) PASS\` line`);
  assert.match(r.samples ?? '', /^T16 samples: min [0-9.]+ \/ median [0-9.]+ \/ p95 [0-9.]+ \/ max [0-9.]+ ms, 0 of 30 over limit$/m,
    'timing-samples.txt has no T16 distribution line (db_gate)');
  assert.match(r.samples ?? '', /^T16 confirm-on-breach: p95 [0-9.]+ ms \(limit 50 ms\) PASS$/m, 'timing-samples.txt has no T16 confirm-on-breach line');
  assert.doesNotMatch(r.timing ?? '', /samples:|confirm-on-breach/, 'timing.txt holds distribution/confirm lines (one line per gate only)');
  const seed = runTiming(['--full'], LOCAL_ENV(), { counts: `49999|2000|2|${VOL_A}|${HEAVY}|${T6_MID}` });
  assert.equal(sqlSegment(seed.sql, 'T16'), '', 'T16 ran although the counts check failed (short seed)');
  assert.equal(calls06(seed), 0, 'T15 ran although the counts check failed (short seed)');
});

test('volume-timing.test.sh --full: T16: t16|149 or no t16 line → FAIL (not vacuous)', () => {
  for (const [label, t16] of [['149 visits', t16Out(fast(), 't16|149')], ['0 visits', t16Out(fast(), 't16|0')], ['no queue line', explainOut(fast())],
    ['32 EXPLAIN results', t16Out(fast()).split('\n').slice(0, -2).join('\n') + '\n']] as const) {
    const x = runTiming(['--full'], LOCAL_ENV(), { t16 });
    assert.equal(x.status, 1, `T16 ${label}: want exit 1, got ${x.status} -- ${shown(x)}`);
    const line = linesOf(x, 'T16 ');
    assert.equal(line.length, 1, `T16 ${label}: want one T16 line, got ${line.length}`);
    assert.match(line[0], / FAIL$/, `T16 ${label}: T16 line does not end FAIL: ${line[0]}`);
    if (label !== '32 EXPLAIN results') assert.ok(line[0].includes('t16|150'), `T16 ${label}: the FAIL line does not name the wanted t16|150: ${line[0]}`);
    assert.equal(sqlSegments06(x.sql, 'T16').length, 1, `T16 ${label}: a failed measurement was re-measured`);
    assertOnlyGate06(`T16 ${label}`, x, 'T16');
  }
});

test('volume-timing.test.sh --full: T16: p95 50.0 ms PASS, 50.1 ms (both measurements) FAIL', () => {
  const atLimit = runTiming(['--full'], LOCAL_ENV(), { t16: t16Out([...fast().slice(0, 28), 50, 50]) });
  assert.equal(atLimit.status, 0, `T16 p95 50.0 ms: want exit 0, got ${atLimit.status} -- ${shown(atLimit)}`);
  const a = T16_LINE.exec(atLimit.timing ?? '');
  assert.ok(a && /^50(\.0+)?$/.test(a[1]) && a[2] === undefined && a[3] === 'PASS', `T16 p95 50.0 ms is not a PASS without re-measure: ${a?.[0]}`);
  assert.equal(sqlSegments06(atLimit.sql, 'T16').length, 1, 'T16 p95 = limit was re-measured');
  const breach = runTiming(['--full'], LOCAL_ENV(), { t16: t16Out(slow06()) });
  assert.equal(breach.status, 1, `T16 p95 50.1 ms twice: want exit 1, got ${breach.status} -- ${shown(breach)}`);
  const b = T16_LINE.exec(breach.timing ?? '');
  assert.ok(b && /^50\.10*$/.test(b[1]) && /^50\.10*$/.test(b[2] ?? '') && b[3] === 'FAIL', `T16 line does not name both p95s and FAIL: ${b?.[0]}`);
  const segs = sqlSegments06(breach.sql, 'T16');
  assert.equal(segs.length, 2, `T16 breach: want exactly 2 measurements (confirm-on-breach), got ${segs.length}`);
  segs.forEach((s, i) => assertT16Call(`T16 measurement ${i + 1}`, s));
  assert.match(breach.stdout, /^::warning::T16 p95 50\.10* ms over limit 50 ms; re-measured once: p95 50\.10* ms$/m, 'no ::warning:: for the T16 breach');
  assertOnlyGate06('T16 breach twice', breach, 'T16');
});

test('volume-timing.test.sh --full: T16 re-measure: breach then pass → PASS with its own rebuilt queue; a re-measure without its own t16|150 → FAIL', () => {
  const x = runTiming(['--full'], LOCAL_ENV(), { t16Nth: { 1: t16Out(slow06()), 2: t16Out(fast()) } });
  assert.equal(x.status, 0, `T16 breach then pass: want exit 0, got ${x.status} -- ${shown(x)}`);
  const m = T16_LINE.exec(x.timing ?? '');
  assert.ok(m && /^50\.10*$/.test(m[1]) && m[2] !== undefined && Number(m[2]) <= 50 && m[3] === 'PASS',
    `T16 line is not \`db p95 50.1 ms, re-measured <p2> ms (limit 50 ms) PASS\`: ${m?.[0]}`);
  const segs = sqlSegments06(x.sql, 'T16');
  assert.equal(segs.length, 2, `T16 breach then pass: want 2 psql steps T16 (the re-measure rebuilds the queue in a fresh transaction), got ${segs.length}`);
  segs.forEach((s, i) => assertT16Call(`T16 measurement ${i + 1}`, s));
  assert.match(x.stdout, /^::warning::T16 p95 50\.10* ms over limit 50 ms; re-measured once: p95 [0-9.]+ ms$/m, 'no ::warning:: for the excused T16 breach');
  assert.equal((x.samples ?? '').split('\n').filter((l) => l.startsWith('T16 samples: ')).length, 2, 'timing-samples.txt lacks one T16 distribution line per measurement');
  assert.match(x.timing ?? '', /RESULT: PASS/, 'T16 excused breach: timing.txt lacks RESULT: PASS');
  const noQueue = runTiming(['--full'], LOCAL_ENV(), { t16Nth: { 1: t16Out(slow06()), 2: explainOut(fast()) } });
  assert.equal(noQueue.status, 1, `T16 re-measure without t16|150: want exit 1, got ${noQueue.status} -- ${shown(noQueue)}`);
  const line = linesOf(noQueue, 'T16 ');
  assert.equal(line.length, 1, `T16 re-measure without t16|150: want one T16 line, got ${line.length}`);
  assert.match(line[0], / FAIL$/, `T16 re-measure without t16|150: line does not end FAIL: ${line[0]}`);
  assert.equal(sqlSegments06(noQueue.sql, 'T16').length, 2, 'T16 re-measure without t16|150: want 2 measurements');
  assertOnlyGate06('T16 re-measure without its queue', noQueue, 'T16');
  const firstNoQueue = runTiming(['--full'], LOCAL_ENV(), { t16Nth: { 1: t16Out(fast(), 't16|149'), 2: t16Out(fast()) } });
  assert.equal(firstNoQueue.status, 1, `T16 first measurement t16|149: want exit 1 (never excused by a re-measure), got ${firstNoQueue.status} -- ${shown(firstNoQueue)}`);
  assert.equal(sqlSegments06(firstNoQueue.sql, 'T16').length, 1, 'T16 first measurement without its queue was re-measured');
});

test('volume-timing.test.sh --full: earlier gates unchanged with T15/T16 added; refused targets send no tv_board call and no psql step T16', () => {
  const r = runTiming(['--full'], LOCAL_ENV());
  assert.equal(r.status, 0, `all fast and clean: want exit 0, got ${r.status} -- ${shown(r)}`);
  assert.match(r.timing ?? '', /RESULT: PASS/, 'timing.txt lacks RESULT: PASS');
  for (const p of [...SAMPLE_GATES, 'T15', 'T16', 'catalog', 'reconciliation', 'reconciliation-2', 'reconciliation-3', 'reconciliation-4', 'reconciliation-5']) {
    assert.equal(linesOf(r, `${p} `).filter((l) => / PASS$/.test(l)).length, 1, `want one ${p} PASS line`);
  }
  assert.equal(r.curlCalls.length, 2 + 50 + 20 + 20, `03/04 curl calls changed: ${r.curlCalls.length}`);
  assert.ok(!r.curlCalls.some((c) => c.endsWith('tv-board')), 'tv_board calls leaked into CURL_STUB_LOG');
  assert.equal(r.log05.filter((l) => l.startsWith('curl call ')).length, 40, 'want exactly 20 queue-action + 20 staff_queue calls');
  assert.equal(calls06(r), 20, `want exactly 20 tv_board calls, got ${calls06(r)}`);
  assert.equal(sqlSegments06(r.sql, 'T10').length, 1, 'T10 is no longer one psql step');
  assert.equal(sqlSegments06(r.sql, 'T16').length, 1, 'want one psql step T16');
  for (const t of ['T1', 'T2', 'T3', 'T4', 'T5', 'T7', 'T11']) assert.doesNotMatch(sqlSegment(r.sql, t), /tv_board/i, `${t} SQL holds T16 statements`);
  assertNoLeak('all gates with T15/T16', r);
  for (const [label, db, api] of [['refused DB', DB_OTHER_T, API_LOCAL], ['look-alike DB', DB_LOOKALIKE_T, API_LOCAL], ['refs differ', DB_DEV_POOLER_T, API_LOCAL]] as const) {
    const x = runTiming(['--full'], { DEV_DB_URL: db, SUPABASE_URL: api });
    assert.equal(x.status, 3, `${label}: want exit 3, got ${x.status} -- ${shown(x)}`);
    assert.equal(x.log06.length, 0, `${label}: a tv_board call before refusing`);
    assert.equal(x.psqlCalls, 0, `${label}: a psql call before refusing`);
  }
  const notRun = runTiming(['--full'], { DEV_DB_URL: '', SUPABASE_URL: API_LOCAL });
  assert.equal(notRun.status, 0, `NOT RUN: want exit 0, got ${notRun.status}`);
  assert.equal(notRun.log06.length, 0, 'NOT RUN: a tv_board call was made');
});

// ---------------------------------------------------------------------------------------------------------------
// maint t6-confirm (owner decision (a), 12 Dec; D-62 amended; sdlc/maint/t6-confirm.md §2). Tester A (red); the
// grant_time change is tester B's (author ≠ checker). T6 (20 × console-admin ledger.grant, pinned, p95 ≤ 1500 ms)
// joins confirm-on-breach: on a p95 breach ONE fresh batch of 20 pinned grants (calls 21–40: new idempotency keys,
// order IDs `VOL-T6-<runId>-r<n>`, same membership, credits 1); fails only if both p95s breach; a failed call (non-200,
// not ok, wrong region) fails at once and is never re-measured; never more than 40 calls. Each batch prints
// `T6 samples: …` (stdout + timing-samples.txt); a breach adds `::warning::T6 p95 <p1> ms over limit 1500 ms;
// re-measured once: p95 <p2> ms` and the `T6 confirm-on-breach: …` verdict. timing.txt keeps exactly one T6 line:
//   no breach (unchanged): `T6 console-admin ledger.grant: p95 <p> ms over 20 calls (limit 1500 ms; region ap-south-1 on all) PASS`
//   re-measured:           `T6 console-admin ledger.grant: p95 <p1> ms, re-measured <p2> ms over 20 calls each (limit 1500 ms; region ap-south-1 on all) PASS|FAIL`
//   failed call, batch 2:  `T6 console-admin ledger.grant: FAIL (re-measure call <n>: region <r>, want ap-south-1; x-sb-edge-region not pinned)`
//                          (n = 1…20 within the batch; HTTP variant `(re-measure call <n>: HTTP <status> <code …>)`)
// The curl stub's opt-in CURL_STUB_T6_LOG records each console-admin body (never a header or token).
// Names here avoid `T1[0-4]` and the c-word of VOLUME_SHARD_RE, so every case runs in shard 2 only.
// RED before tester B: no re-measure exists (20 calls, single-shot line), no `T6 samples:` line.

const T6_PREFIX = 'T6 console-admin ledger.grant: ';
const T6_TAIL = '(limit 1500 ms; region ap-south-1 on all)';
const t6Calls = (r: TimingRun) => r.curlCalls.filter((c) => c.endsWith('console-admin')).length;
/** Two of the 20 calls at 1.501 s, the rest at the case's consoleTime (0.300 s): nearest-rank p95 (19th of 20) = 1501.0. */
const T6_SLOW_B1: Record<number, string> = { 5: '1.501', 12: '1.501' };
const T6_SLOW_B2: Record<number, string> = { 25: '1.501', 32: '1.501' };
const t6SampleLines = (text: string | null) => (text ?? '').split('\n').filter((l) => l.startsWith('T6 samples: '));

test('volume-timing.test.sh --full: T6 confirm-on-breach: breach then pass → exit 0, 40 calls, one re-measured PASS line, warning, two distribution lines', () => {
  const x = runTiming(['--full'], LOCAL_ENV(), { consoleTime: '0.300', consoleTimeNth: T6_SLOW_B1 });
  assert.equal(t6Calls(x), 40, `T6 breach then pass: want 40 console-admin calls (20 + one re-measure batch of 20), got ${t6Calls(x)}`);
  assert.equal(x.status, 0, `T6 breach then pass: want exit 0, got ${x.status} -- ${shown(x)}`);
  const t6 = linesOf(x, 'T6 ');
  assert.equal(t6.length, 1, `want exactly one T6 line in timing.txt, got ${t6.length}`);
  assert.equal(t6[0], `${T6_PREFIX}p95 1501.0 ms, re-measured 300.0 ms over 20 calls each ${T6_TAIL} PASS`, 'T6 re-measured PASS line format');
  assert.match(x.stdout, /^::warning::T6 p95 1501\.0 ms over limit 1500 ms; re-measured once: p95 300\.0 ms$/m, 'no ::warning:: for the excused T6 breach');
  const s = t6SampleLines(x.samples);
  assert.equal(s.length, 2, `timing-samples.txt: want one T6 distribution line per batch (2), got ${s.length}`);
  assert.match(s[0], /^T6 samples: min 300\.0 \/ median [0-9.]+ \/ p95 1501\.0 \/ max 1501\.0 ms, 2 of 20 over limit$/, `batch 1 distribution: ${s[0]}`);
  assert.match(s[1], /^T6 samples: min 300\.0 \/ median [0-9.]+ \/ p95 300\.0 \/ max 300\.0 ms, 0 of 20 over limit$/, `batch 2 distribution: ${s[1]}`);
  assert.match(x.samples ?? '', /^T6 confirm-on-breach: p95 1501\.0 ms, re-measured 300\.0 ms \(limit 1500 ms\) PASS$/m, 'timing-samples.txt has no T6 confirm-on-breach verdict');
  assert.equal(t6SampleLines(x.stdout).length, 2, 'stdout lacks the two T6 distribution lines');
  assert.doesNotMatch(x.timing ?? '', /samples:|confirm-on-breach/, 'timing.txt holds distribution/confirm lines (one line per gate only)');
  assert.match(x.timing ?? '', /RESULT: PASS/, 'T6 excused breach: timing.txt lacks RESULT: PASS');
  const ca = x.regionCalls.filter((l) => l.startsWith('console-admin '));
  assert.equal(ca.length, 40, `region log: want 40 console-admin calls, got ${ca.length}`);
  for (const [i, l] of ca.entries()) assert.equal(l, 'console-admin x-region=ap-south-1', `console-admin call ${i + 1} did not send x-region: ap-south-1 (${l})`);
  assert.equal(x.curlCalls.filter((c) => c.endsWith('pin-login')).length, 2, 'the re-measure signs in again (want exactly 2 pin-login calls)');
  assertNoLeak('T6 breach then pass', x);
});

test('volume-timing.test.sh --full: T6 confirm-on-breach: breach in both batches → exit 1, 40 calls, both p95s on one FAIL line', () => {
  const x = runTiming(['--full'], LOCAL_ENV(), { consoleTime: '0.300', consoleTimeNth: { ...T6_SLOW_B1, ...T6_SLOW_B2 } });
  assert.equal(t6Calls(x), 40, `T6 breach twice: want 40 console-admin calls, got ${t6Calls(x)}`);
  assert.equal(x.status, 1, `T6 breach twice: want exit 1, got ${x.status} -- ${shown(x)}`);
  const t6 = linesOf(x, 'T6 ');
  assert.equal(t6.length, 1, `want exactly one T6 line in timing.txt, got ${t6.length}`);
  assert.equal(t6[0], `${T6_PREFIX}p95 1501.0 ms, re-measured 1501.0 ms over 20 calls each ${T6_TAIL} FAIL`, 'T6 re-measured FAIL line format');
  assert.match(x.stdout, /^::warning::T6 p95 1501\.0 ms over limit 1500 ms; re-measured once: p95 1501\.0 ms$/m, 'no ::warning:: for the T6 breach');
  assert.equal(t6SampleLines(x.samples).length, 2, 'timing-samples.txt lacks one T6 distribution line per batch');
  assert.match(x.samples ?? '', /^T6 confirm-on-breach: p95 1501\.0 ms, re-measured 1501\.0 ms \(limit 1500 ms\) FAIL$/m, 'timing-samples.txt has no T6 confirm-on-breach FAIL verdict');
  assert.match(x.timing ?? '', /RESULT: FAIL/, 'timing.txt lacks RESULT: FAIL');
  assertOnlyGate06('T6 breach twice', x, 'T6');
});

test('volume-timing.test.sh --full: T6 confirm-on-breach: no breach → 20 calls, no re-measure, PASS line byte-identical to before, one distribution line', () => {
  for (const [label, stubs, line] of [
    ['default 10 ms', {}, `${T6_PREFIX}p95 10.0 ms over 20 calls ${T6_TAIL} PASS`],
    ['every call 1.500 s (at the limit)', { consoleTime: '1.500' }, `${T6_PREFIX}p95 1500.0 ms over 20 calls ${T6_TAIL} PASS`],
  ] as Array<[string, Stubs, string]>) {
    const x = runTiming(['--full'], LOCAL_ENV(), stubs);
    assert.equal(x.status, 0, `${label}: want exit 0, got ${x.status} -- ${shown(x)}`);
    assert.equal(t6Calls(x), 20, `${label}: want exactly 20 console-admin calls (no re-measure), got ${t6Calls(x)}`);
    const t6 = linesOf(x, 'T6 ');
    assert.equal(t6.length, 1, `${label}: want exactly one T6 line in timing.txt, got ${t6.length}`);
    assert.equal(t6[0], line, `${label}: the T6 PASS line changed`);
    for (const [what, text] of [['stdout', x.stdout], ['timing.txt', x.timing ?? ''], ['timing-samples.txt', x.samples ?? '']] as const) {
      assert.doesNotMatch(text, /^::warning::T6 /m, `${label}: a T6 ::warning:: in ${what} without a breach`);
      assert.ok(!text.split('\n').some((l) => l.startsWith('T6 ') && l.includes('re-measured')), `${label}: a T6 re-measured line in ${what}`);
    }
    const s = t6SampleLines(x.samples);
    assert.equal(s.length, 1, `${label}: timing-samples.txt: want one T6 distribution line, got ${s.length}`);
    assert.match(s[0], /^T6 samples: min [0-9.]+ \/ median [0-9.]+ \/ p95 [0-9.]+ \/ max [0-9.]+ ms, 0 of 20 over limit$/, `${label}: distribution line: ${s[0]}`);
    assert.match(x.samples ?? '', /^T6 confirm-on-breach: p95 [0-9.]+ ms \(limit 1500 ms\) PASS$/m, `${label}: timing-samples.txt has no T6 confirm-on-breach PASS verdict`);
    assert.doesNotMatch(x.timing ?? '', /samples:|confirm-on-breach/, `${label}: timing.txt holds distribution/confirm lines`);
    assertNoLeak(`T6 no breach ${label}`, x);
  }
});

test('volume-timing.test.sh --full: T6 confirm-on-breach: a failed call in the re-measure batch → exit 1 at that call, `re-measure call <n>:` line', () => {
  const region = runTiming(['--full'], LOCAL_ENV(), { consoleTime: '0.300', consoleTimeNth: T6_SLOW_B1, consoleHeadersNth: { 23: 'x-sb-edge-region: us-east-2' } });
  assert.equal(t6Calls(region), 23, `re-measure call 3 from us-east-2: want 23 console-admin calls (stop at the failed call), got ${t6Calls(region)}`);
  assert.equal(region.status, 1, `re-measure call 3 from us-east-2: want exit 1, got ${region.status} -- ${shown(region)}`);
  const r6 = linesOf(region, 'T6 ');
  assert.equal(r6.length, 1, `re-measure region: want one T6 line, got ${r6.length}`);
  assert.ok(r6[0].includes('re-measure call 3:'), `T6 line does not name re-measure call 3: ${r6[0]}`);
  assert.ok(r6[0].includes('region us-east-2,'), `T6 line does not report region us-east-2: ${r6[0]}`);
  assert.equal(r6[0], `${T6_PREFIX}FAIL (re-measure call 3: region us-east-2, want ap-south-1; x-sb-edge-region not pinned)`, 'T6 re-measure region FAIL line format');
  assertOnlyGate06('T6 re-measure region', region, 'T6');
  const http = runTiming(['--full'], LOCAL_ENV(), {
    consoleTime: '0.300', consoleTimeNth: T6_SLOW_B1, consoleBodyNth: { 25: JSON.stringify({ ok: false, code: 'internal' }) },
  });
  assert.equal(t6Calls(http), 25, `re-measure call 5 not ok: want 25 console-admin calls, got ${t6Calls(http)}`);
  assert.equal(http.status, 1, `re-measure call 5 not ok: want exit 1, got ${http.status} -- ${shown(http)}`);
  const h6 = linesOf(http, 'T6 ');
  assert.equal(h6.length, 1, `re-measure HTTP: want one T6 line, got ${h6.length}`);
  assert.equal(h6[0], `${T6_PREFIX}FAIL (re-measure call 5: HTTP 200 code internal)`, 'T6 re-measure HTTP FAIL line format');
  assertOnlyGate06('T6 re-measure HTTP', http, 'T6');
});

test('volume-timing.test.sh --full: T6 confirm-on-breach: a failed call in batch 1 → FAIL at that call, never re-measured (guard)', () => {
  for (const [label, stubs, call, want] of [
    ['call 7 of 20 from us-west-1, batch slow', { consoleTime: '0.300', consoleTimeNth: T6_SLOW_B1, consoleHeadersNth: { 7: 'x-sb-edge-region: us-west-1' } }, 7,
      `${T6_PREFIX}FAIL (call 7: region us-west-1, want ap-south-1; x-sb-edge-region not pinned)`],
    ['call 20 of 20 not ok, batch slow', { consoleTime: '0.300', consoleTimeNth: T6_SLOW_B1, consoleBodyNth: { 20: JSON.stringify({ ok: false, code: 'internal' }) } }, 20,
      `${T6_PREFIX}FAIL (call 20: HTTP 200 code internal)`],
    ['call 9 of 20 not ok, batch fast', { consoleBodyNth: { 9: JSON.stringify({ ok: false, code: 'rate_limited' }) } }, 9,
      `${T6_PREFIX}FAIL (call 9: HTTP 200 code rate_limited)`],
  ] as Array<[string, Stubs, number, string]>) {
    const x = runTiming(['--full'], LOCAL_ENV(), stubs);
    assert.equal(x.status, 1, `${label}: want exit 1, got ${x.status} -- ${shown(x)}`);
    assert.equal(t6Calls(x), call, `${label}: want ${call} console-admin calls (no re-measure), got ${t6Calls(x)}`);
    const t6 = linesOf(x, 'T6 ');
    assert.equal(t6.length, 1, `${label}: want one T6 line, got ${t6.length}`);
    assert.equal(t6[0], want, `${label}: batch-1 failure line changed`);
    for (const [what, text] of [['stdout', x.stdout], ['timing-samples.txt', x.samples ?? '']] as const) {
      assert.doesNotMatch(text, /^::warning::T6 /m, `${label}: a failed batch 1 was treated as a breach (${what})`);
    }
    assertOnlyGate06(label, x, 'T6');
  }
});

test('volume-timing.test.sh --full: T6 confirm-on-breach: stub body log → 40 distinct idempotency keys and order IDs VOL-T6-<runId>-<n> / -r<n>, credits 1, one membership', () => {
  const runId = '4242-1';
  const env = { ...LOCAL_ENV(), GITHUB_RUN_ID: '4242', GITHUB_RUN_ATTEMPT: '1' };
  const x = runTiming(['--full'], env, { consoleTime: '0.300', consoleTimeNth: T6_SLOW_B1 });
  for (const l of x.t6Log) {
    for (const [name, s] of [['anon key', ANON_T], ['access token', FAKE_TOKEN], ['FIXTURE_PIN', PIN_T]] as const) {
      assert.ok(!l.includes(s), `T6 body log holds the ${name}`);
    }
    assert.doesNotMatch(l, /authorization|apikey|bearer/i, 'T6 body log holds a header');
  }
  const bodies = x.t6Log.filter((l) => l.startsWith('console-admin body=')).map((l) => {
    try { return JSON.parse(l.slice('console-admin body='.length)) as Record<string, unknown>; } catch { return null; }
  });
  assert.equal(bodies.length, 40, `want 40 console-admin bodies (20 + a re-measure batch of 20), got ${bodies.length} -- ${shown(x)}`);
  const want = [...Array.from({ length: 20 }, (_, i) => `VOL-T6-${runId}-${i + 1}`), ...Array.from({ length: 20 }, (_, i) => `VOL-T6-${runId}-r${i + 1}`)];
  const keys = new Set<string>();
  bodies.forEach((b, i) => {
    assert.ok(b, `console-admin call ${i + 1}: body is not JSON`);
    assert.deepEqual(Object.keys(b).sort(), ['action', 'credits', 'idempotencyKey', 'membershipId', 'orderId'], `call ${i + 1}: body keys`);
    assert.equal(b.action, 'ledger.grant', `call ${i + 1}: action`);
    assert.equal(b.credits, 1, `call ${i + 1}: credits is not 1`);
    assert.equal(b.membershipId, T6_MID, `call ${i + 1}: not volume member 1999's membership`);
    assert.equal(b.orderId, want[i], `call ${i + 1}: order ID`);
    assert.match(String(b.idempotencyKey), UUID_RE, `call ${i + 1}: idempotencyKey is not a UUID`);
    keys.add(String(b.idempotencyKey));
  });
  assert.equal(keys.size, 40, `want 40 distinct idempotency keys, got ${keys.size}`);
  assert.equal(new Set(bodies.map((b) => b?.orderId)).size, 40, 'want 40 distinct order IDs');
  for (const o of want) assert.ok(o.length <= 64, `order ID longer than 64: ${o}`);
  assert.equal(x.status, 0, `breach then pass: want exit 0, got ${x.status} -- ${shown(x)}`);
});

// ---------------------------------------------------------------------------------------------------------------
// 07 A12 (AC-15; spec NFR Performance T17 + Reconciliation part 6, Test strategy §7; plan A12, A-R6; D-62 DB-gate
// list + T17). Session A (tester, tests first): these cases + the additive stub fields above. The --full blocks are
// written by a separate tester session (session B), so the author is not the checker. volume-timing.test.sh --full
// adds, after the existing steps (after the counts check, so a short seed runs none of it):
//   T17count  psql step, read-only: `t17n|<n>` = audit rows at vol-a (as owner or as the probe admin; same rows).
//             n < 1000 (or no usable n) → ONE gate line and no further T17 step:
//             `T17 console_audit_events: <n> audit rows at vol-a, want ≥ 1000 (vacuous) FAIL`
//   T17cursor psql step, read-only, after T17count: the row k = min(25000, floor(n / 2)) of q1's order (vol-a,
//             `order by occurred_at desc, id desc`), passed as `-v t17_row=<k>` (or inlined as `offset <k - 1>`);
//             stdout `t17cursor|<occurred_at>|<id>`. Then the report line (no verdict):
//             `T17 cursor (reported): <n> audit rows at vol-a; q3 cursor = row <k> of q1's order`
//             No usable cursor → a `T17 … FAIL` line and no q3a/q3b measurement.
//   T17rows   psql step, read-only, as the probe admin (`set local role authenticated`, real claims): one line
//             `t17|<q>|<rows>` per query q1, q2, q3a, q3b (rows each query returns). Vacuous (A-R6): q1 0 rows (or no
//             usable line) → the q1 gate line is `T17 q1 console_audit_events first page (probe admin, vol-a, 0 rows):
//             vacuous (want ≥ 1 row) FAIL`; q3a + q3b together 0 rows → one q3a or q3b gate line containing
//             `vacuous`, ending FAIL. q2 with 0 rows is normal (rare category).
//   T17q1, T17q2, T17q3a, T17q3b  one psql step per query per measurement, each through db_gate with gate name
//             `T17 <q>` (confirm-on-breach exactly as T10: a breach re-runs that query's step once; fails only if
//             both p95s breach): 3 warm-ups + 30 × (`begin;` probe admin claims in request.jwt.claims; `set local
//             role authenticated;` `explain (analyze, format json) select … from public.console_audit_events where
//             center_id = <vol-a> … order by occurred_at desc, id desc limit 51;` `rollback;`), no commit, no write:
//               q1  no further predicate · q2 `category = 'role' and occurred_at >= now() - interval '30 days'`
//               q3a `occurred_at = <cursor ts> and id < <cursor id>` · q3b `occurred_at < <cursor ts>`
//             timing.txt: exactly one gate line per query (db_gate format, ending PASS|FAIL):
//               `T17 q1 console_audit_events first page (probe admin, vol-a, <r> rows): db p95 <p> ms[, re-measured <p2> ms] (limit 50 ms) PASS|FAIL`
//               `T17 q2 console_audit_events category role, 30 days (probe admin, vol-a, <r> rows): db p95 …`
//               `T17 q3a console_audit_events deep page ties at row <k> (probe admin, vol-a, <r> rows): db p95 …`
//               `T17 q3b console_audit_events deep page older than row <k> (probe admin, vol-a, <r> rows): db p95 …`
//             and, after the q3a / q3b gate lines, one report line each (no verdict; amended 12 Dec 19:23):
//               `T17 q3a plan (reported, not gated): Index Cond <cond>; Rows Removed by Filter <n>`
//               `T17 q3b plan (reported, not gated): Index Cond <cond>`
//             <cond> = the first "Index Cond" in that query's last measurement output whose text holds `occurred_at`,
//             printed as is (`none` if absent); <n> = the first "Rows Removed by Filter" after it (0 if absent).
//             Distribution / confirm-on-breach lines (`T17 <q> samples: …`, `T17 <q> confirm-on-breach: …`) go to
//             stdout + timing-samples.txt; a breach adds `::warning::T17 <q> p95 <p1> ms over limit 50 ms;
//             re-measured once: p95 <p2> ms`. An excused breach is a gate line holding `re-measured` and ending
//             ` PASS`, which scripts/ci/nightly-issue.ts lists as "Excused (confirm-on-breach)".
//   reconcile07 psql step, read-only, all of dev (no center filter), after reconcile05: the spec NFR 6a–6d SQL (= A7's
//             PART56_SQL part 6 without the center filter). stdout `r6a|<mismatches>|<adjustments>` ·
//             `r6b|<mismatches>|<visit-linked adjustments>` · `r6c|<visits with > 1 refund or adjustment>|<visits with
//             one>` · `r6d|<centers over>|<centers>`. One gate per part in timing.txt:
//               `reconciliation-6a (adjustments: range, notes, audit; all of dev, read-only): <m> mismatches over <t> adjustments PASS|FAIL`
//               `reconciliation-6b (visit-linked adjustments; all of dev, read-only): <m> mismatches over <t> visit-linked adjustments PASS|FAIL`
//               `reconciliation-6c (≤ 1 refund or adjustment per visit; all of dev, read-only): <m> visits over the limit of <t> PASS|FAIL`
//               `reconciliation-6d (refunds + visit-linked adjustments per center ≤ visits; all of dev, read-only): <m> centers over the limit of <t> PASS|FAIL`
//             a missing or garbled part line → `<part prefix…>: no usable result FAIL`.
//   --self-test gains a header `# self-test verdict (07 A12, AC-15): T17 q1, q2, q3a, q3b p95 50.0 ms pass / 50.1
//             fail, 3 + 30 EXPLAIN each, confirm-on-breach; reconcile07 6a–6d parsed, missing or garbled → FAIL`.
// Every earlier gate line, the 03/04 curl count (92), the 05 log (40), the 06 log (20) and T6's 20 calls are unchanged.
// Every name here holds `T17` or `reconcile07`, both in VOLUME_SHARD_RE since the 13 Dec rebalance (owner 10:58, #106),
// so every case runs in shard 1 only.
// RED before session B: no `T17 …` / `reconciliation-6…` line in timing.txt, no psql step T17*/reconcile07.

const T17_GATE_RE = (q: Q17) => new RegExp(
  `^T17 ${q} console_audit_events [^()]*\\(probe admin, vol-a, (\\d+) rows\\): db p95 ([0-9.]+) ms(?:, re-measured ([0-9.]+) ms)? \\(limit 50 ms\\) (PASS|FAIL)$`, 'm');
const gate17 = (r: TimingRun, q: Q17) => linesOf(r, `T17 ${q} console_audit_events `).filter((l) => / (PASS|FAIL)$/.test(l));
const plan17 = (r: TimingRun, q: Q17) => linesOf(r, `T17 ${q} plan (reported, not gated): `);
const steps17 = (r: TimingRun, q: Q17) => sqlSegments06(r.sql, `T17${q}`);
const slow17 = () => [...fast().slice(0, 28), 50.1, 50.1];
const GATES07 = [...SAMPLE_GATES, 'T15', 'T16', 'catalog', 'reconciliation', 'reconciliation-2', 'reconciliation-3', 'reconciliation-4',
  'reconciliation-5', 'T17 q1', 'T17 q2', 'T17 q3a', 'T17 q3b', 'reconciliation-6a', 'reconciliation-6b', 'reconciliation-6c', 'reconciliation-6d'];
const T17_EXPLAIN_RE = /explain\s*\(\s*analyze\s*,\s*format\s+json\s*\)\s*select\s[^;]*?\bfrom\s+public\.console_audit_events\b[^;]*/gi;
const VOL_A_FILTER = new RegExp(`center_id\\s*=\\s*(:'vol_a'|'${VOL_A}')`);
/** Every gate except <failing> still passes (T17 and part 6 included) and exactly one gate is breached. */
function assertOnlyGate07(label: string, r: TimingRun, failing: string[]) {
  for (const g of GATES07) {
    if (failing.includes(g)) continue;
    assert.match(r.timing ?? '', new RegExp(`^${esc(g)} .*PASS$`, 'm'), `${label}: ${g} no longer passes`);
  }
  assert.match(r.timing ?? '', /RESULT: FAIL \(1 gate/, `${label}: timing.txt lacks RESULT: FAIL (1 gate…)`);
  assertNoLeak(label, r);
}
/** One T17 measurement step: 33 × (claims, authenticated, EXPLAIN of console_audit_events at vol-a, 51 rows by keyset). */
function assertT17Call(label: string, q: Q17, seg: string) {
  const explains = [...seg.matchAll(T17_EXPLAIN_RE)].map((m) => m[0]);
  assert.equal(explains.length, 33, `${label}: want 3 warm-ups + 30 EXPLAIN ANALYZE of public.console_audit_events, got ${explains.length}`);
  for (const x of explains) {
    const e = x.slice(Math.max(0, x.search(/\bwhere\b/i))); // predicates only (the select list may name `category`)
    assert.match(x, /\bwhere\b/i, `${label}: EXPLAIN has no where clause`);
    assert.match(e, VOL_A_FILTER, `${label}: EXPLAIN not filtered to the vol-a center`);
    assert.match(e, /order\s+by\s+occurred_at\s+desc\s*,\s*id\s+desc\s+limit\s+51\b/i, `${label}: EXPLAIN not in keyset order with limit 51`);
    const ts = e.includes(T17_TS) || /occurred_at\s*[=<]\s*:'\w+'/i.test(e);
    const cid = e.includes(T17_CID) || /\bid\s*<\s*:'\w+'/i.test(e);
    if (q === 'q1') assert.doesNotMatch(e, /occurred_at\s*(=|<|>=)|\bcategory\b|\bid\s*</i, `${label}: q1 holds a cursor or category predicate`);
    if (q === 'q2') {
      assert.match(e, /\bcategory\s*=\s*'role'/i, `${label}: q2 does not filter category = 'role'`);
      assert.match(e, /occurred_at\s*>=\s*now\(\)\s*-\s*interval\s*'30 days'/i, `${label}: q2 does not bound occurred_at to 30 days`);
    }
    if (q === 'q3a') {
      assert.match(e, /occurred_at\s*=\s*/i, `${label}: q3a has no occurred_at = <cursor ts> (ties) predicate`);
      assert.match(e, /\bid\s*<\s*/i, `${label}: q3a has no id < <cursor id> predicate`);
      assert.ok(ts && cid, `${label}: q3a does not use the cursor read by T17cursor (ts and id)`);
      assert.doesNotMatch(e, /occurred_at\s*</i, `${label}: q3a holds q3b's older predicate`);
    }
    if (q === 'q3b') {
      assert.match(e, /occurred_at\s*<\s*/i, `${label}: q3b has no occurred_at < <cursor ts> predicate`);
      assert.ok(ts, `${label}: q3b does not use the cursor ts read by T17cursor`);
      assert.doesNotMatch(e, /occurred_at\s*=|\bid\s*</i, `${label}: q3b holds q3a's ties predicate`);
    }
  }
  if (q === 'q3a' || q === 'q3b') assert.ok(seg.includes(T17_TS), `${label}: the cursor ts ${T17_TS} is not sent with the query`);
  if (q === 'q3a') assert.ok(seg.includes(T17_CID), `${label}: the cursor id is not sent with the query`);
  assert.equal([...seg.matchAll(/set\s+local\s+role\s+authenticated/gi)].length, 33, `${label}: want one \`set local role authenticated\` per EXPLAIN (33)`);
  assert.doesNotMatch(seg, /set\s+local\s+role\s+(?!authenticated)\w+/i, `${label}: runs as another role`);
  assert.equal([...seg.matchAll(/request\.jwt\.claims/g)].length, 33, `${label}: want the probe admin's claims set before each EXPLAIN (33)`);
  assert.ok(seg.includes(ADMIN_SUB), `${label}: does not use the probe admin's session claims`);
  assert.ok(!seg.includes(MEMBER_SUB), `${label}: uses member 0001's claims instead of the probe admin's`);
  assert.doesNotMatch(seg, /\bcommit\b|\b(insert|update|delete|truncate|merge)\b/i, `${label}: commits or writes (T17 is read-only)`);
}

test('volume-timing.test.sh --full: T17: four psql measurements q1, q2, q3a, q3b as the probe admin (set local role authenticated, real claims), 3 warm-ups + 30 EXPLAIN each; p95 50.0 pass / 50.1 fail per query', () => {
  const r = runTiming(['--full'], LOCAL_ENV());
  for (const q of Q17S) {
    const segs = steps17(r, q);
    assert.equal(segs.length, 1, `want exactly one psql step T17${q} when its first p95 passes, got ${segs.length} -- ${shown(r)}`);
    assertT17Call(`T17 ${q}`, q, segs[0]);
  }
  assert.equal(r.status, 0, `T17 fast: want exit 0, got ${r.status} -- ${shown(r)}`);
  const want: Record<Q17, string> = { q1: '51', q2: '0', q3a: '51', q3b: '0' };
  for (const q of Q17S) {
    const g = gate17(r, q);
    assert.equal(g.length, 1, `want exactly one T17 ${q} gate line in timing.txt, got ${g.length}`);
    const m = T17_GATE_RE(q).exec(g[0]);
    assert.ok(m, `T17 ${q} gate line format: ${g[0]}`);
    assert.equal(m[1], want[q], `T17 ${q} gate line does not report the T17rows count: ${g[0]}`);
    assert.ok(m[3] === undefined && m[4] === 'PASS', `T17 ${q} fast is not a PASS without re-measure: ${g[0]}`);
    assert.match(r.samples ?? '', new RegExp(`^T17 ${q} samples: min [0-9.]+ / median [0-9.]+ / p95 [0-9.]+ / max [0-9.]+ ms, 0 of 30 over limit$`, 'm'),
      `timing-samples.txt has no T17 ${q} distribution line (db_gate)`);
    assert.match(r.samples ?? '', new RegExp(`^T17 ${q} confirm-on-breach: p95 [0-9.]+ ms \\(limit 50 ms\\) PASS$`, 'm'), `timing-samples.txt has no T17 ${q} confirm-on-breach line`);
  }
  assert.deepEqual(plan17(r, 'q3a'), [`T17 q3a plan (reported, not gated): Index Cond ${T17_COND.q3a}; Rows Removed by Filter 0`], 'T17 q3a plan report line');
  assert.deepEqual(plan17(r, 'q3b'), [`T17 q3b plan (reported, not gated): Index Cond ${T17_COND.q3b}`], 'T17 q3b plan report line');
  for (const q of ['q1', 'q2'] as const) assert.equal(plan17(r, q).length, 0, `T17 ${q} has a plan report line (q3a/q3b only)`);
  const t = r.timing ?? '';
  assert.ok(t.indexOf('\nT17 q3a plan ') > t.indexOf('\nT17 q3a console_audit_events '), 'the q3a plan line is not after its gate line');
  assert.doesNotMatch(t, /samples:|confirm-on-breach/, 'timing.txt holds distribution/confirm lines (one line per gate only)');
  // The plan line reports what the hosted plan did; a Filter fallback is visible, never a verdict.
  const removed = runTiming(['--full'], LOCAL_ENV(), { t17: { q3a: t17Out('q3a', fast(), { removed: 24999 }), q3b: t17Out('q3b', fast(), { cond: null }) } });
  assert.equal(removed.status, 0, `T17 plan report only: want exit 0, got ${removed.status} -- ${shown(removed)}`);
  assert.deepEqual(plan17(removed, 'q3a'), [`T17 q3a plan (reported, not gated): Index Cond ${T17_COND.q3a}; Rows Removed by Filter 24999`], 'q3a Rows Removed by Filter not reported');
  assert.deepEqual(plan17(removed, 'q3b'), ['T17 q3b plan (reported, not gated): Index Cond none'], 'q3b without an occurred_at Index Cond is not reported as none');
  // One run with every query at the limit, one with every query breaching twice (4 gates): fewer shard-2 runs.
  const all = (ms: number[]) => Object.fromEntries(Q17S.map((q) => [q, t17Out(q, ms)])) as Record<Q17, string>;
  const atLimit = runTiming(['--full'], LOCAL_ENV(), { t17: all([...fast().slice(0, 28), 50, 50]) });
  assert.equal(atLimit.status, 0, `T17 p95 50.0 ms: want exit 0, got ${atLimit.status} -- ${shown(atLimit)}`);
  const breach = runTiming(['--full'], LOCAL_ENV(), { t17: all(slow17()) });
  assert.equal(breach.status, 1, `T17 p95 50.1 ms twice: want exit 1, got ${breach.status} -- ${shown(breach)}`);
  for (const q of Q17S) {
    const a = T17_GATE_RE(q).exec(gate17(atLimit, q)[0] ?? '');
    assert.ok(a && /^50(\.0+)?$/.test(a[2]) && a[3] === undefined && a[4] === 'PASS', `T17 ${q} p95 50.0 ms is not a PASS without re-measure: ${a?.[0]}`);
    assert.equal(steps17(atLimit, q).length, 1, `T17 ${q} p95 = limit was re-measured`);
    const b = T17_GATE_RE(q).exec(gate17(breach, q)[0] ?? '');
    assert.ok(b && /^50\.10*$/.test(b[2]) && /^50\.10*$/.test(b[3] ?? '') && b[4] === 'FAIL', `T17 ${q} line does not name both p95s and FAIL: ${b?.[0]}`);
    const segs = steps17(breach, q);
    assert.equal(segs.length, 2, `T17 ${q} breach: want exactly 2 measurements (confirm-on-breach), got ${segs.length}`);
    segs.forEach((s, i) => assertT17Call(`T17 ${q} measurement ${i + 1}`, q, s));
    assert.match(breach.stdout, new RegExp(`^::warning::T17 ${q} p95 50\\.10* ms over limit 50 ms; re-measured once: p95 50\\.10* ms$`, 'm'), `no ::warning:: for the T17 ${q} breach`);
  }
  for (const g of GATES07.filter((x) => !x.startsWith('T17 '))) {
    assert.match(breach.timing ?? '', new RegExp(`^${esc(g)} .*PASS$`, 'm'), `T17 breach: ${g} no longer passes`);
  }
  assert.match(breach.timing ?? '', /RESULT: FAIL \(4 gate/, 'T17 every query breached twice: want RESULT: FAIL (4 gates)');
  assertNoLeak('T17 breach', breach);
  const short = runTiming(['--full'], LOCAL_ENV(), { t17: { q2: t17Out('q2', fast()).split('\n').slice(0, -2).join('\n') + '\n' } });
  assert.equal(short.status, 1, `T17 q2 with 32 EXPLAIN results: want exit 1, got ${short.status} -- ${shown(short)}`);
  assert.match(linesOf(short, 'T17 q2 ').join('\n'), / FAIL$/m, 'T17 q2 with a missing EXPLAIN result has no FAIL line');
  assert.equal(steps17(short, 'q2').length, 1, 'T17 q2 failed measurement was re-measured');
  assertOnlyGate07('T17 q2 32 results', short, ['T17 q2']);
});

test('volume-timing.test.sh --full: T17: q1 with 0 rows, or q3a + q3b together with 0 rows, or n_vol_a < 1000 → FAIL (not vacuous; A-R6)', () => {
  const rows = (q1: string, q2: string, q3a: string, q3b: string) => `t17|q1|${q1}\nt17|q2|${q2}\nt17|q3a|${q3a}\nt17|q3b|${q3b}`;
  const r = runTiming(['--full'], LOCAL_ENV());
  for (const step of ['T17count', 'T17cursor', 'T17rows']) {
    const seg = sqlSegment(r.sql, step);
    assert.notEqual(seg, '', `no psql step ${step} was sent -- ${shown(r)}`);
    assert.match(seg, /read\s+only/i, `${step} SQL is not run read-only`);
    assert.doesNotMatch(seg, /\bcommit\b|\b(insert|update|delete|truncate|merge)\b/i, `${step} SQL writes`);
  }
  const rowsSeg = sqlSegment(r.sql, 'T17rows');
  assert.match(rowsSeg, /set\s+local\s+role\s+authenticated/i, 'T17rows does not count as the probe admin (authenticated)');
  assert.ok(rowsSeg.includes(ADMIN_SUB) && !rowsSeg.includes(MEMBER_SUB), "T17rows does not use the probe admin's claims");
  assert.match(rowsSeg, /public\.console_audit_events\b/, 'T17rows does not read console_audit_events');
  // Not vacuous: q2 0 and q3b 0 (the default, all-ties dev data) pass; so does q3a 0 with q3b > 0 (the rule is q3a + q3b).
  assert.equal(r.status, 0, `rows 51/0/51/0: want exit 0, got ${r.status} -- ${shown(r)}`);
  const older = runTiming(['--full'], LOCAL_ENV(), { t17rows: rows('51', '0', '0', '5') });
  assert.equal(older.status, 0, `rows q3a 0, q3b 5: want exit 0, got ${older.status} -- ${shown(older)}`);
  assert.ok(T17_GATE_RE('q3a').exec(gate17(older, 'q3a')[0] ?? '')?.[4] === 'PASS', 'q3a 0 rows with q3b 5 is not a PASS (the rule is q3a + q3b together)');
  for (const [label, t17rows] of [['q1 0 rows', rows('0', '0', '51', '0')], ['q1 line missing', 't17|q2|0\nt17|q3a|51\nt17|q3b|0'],
    ['q1 garbled', rows('x', '0', '51', '0')]] as const) {
    const x = runTiming(['--full'], LOCAL_ENV(), { t17rows });
    assert.equal(x.status, 1, `T17 ${label}: want exit 1, got ${x.status} -- ${shown(x)}`);
    const g = gate17(x, 'q1');
    assert.equal(g.length, 1, `T17 ${label}: want one T17 q1 gate line, got ${g.length}`);
    assert.match(g[0], /vacuous.* FAIL$/, `T17 ${label}: the q1 line is not a vacuous FAIL: ${g[0]}`);
    if (label === 'q1 0 rows') assert.ok(g[0].includes('(probe admin, vol-a, 0 rows)'), `T17 q1 0 rows: line does not report 0 rows: ${g[0]}`);
    assertOnlyGate07(`T17 ${label}`, x, ['T17 q1']);
  }
  const q3 = runTiming(['--full'], LOCAL_ENV(), { t17rows: rows('51', '3', '0', '0') });
  assert.equal(q3.status, 1, `T17 q3a + q3b 0 rows: want exit 1, got ${q3.status} -- ${shown(q3)}`);
  const q3Fail = [...gate17(q3, 'q3a'), ...gate17(q3, 'q3b')].filter((l) => / FAIL$/.test(l));
  assert.equal(q3Fail.length, 1, `T17 q3a + q3b 0 rows: want exactly one failing q3a/q3b gate line, got ${q3Fail.length}`);
  assert.match(q3Fail[0], /vacuous/, `T17 q3a + q3b 0 rows: the failing line does not say vacuous: ${q3Fail[0]}`);
  assertOnlyGate07('T17 q3a + q3b 0 rows', q3, ['T17 q3a', 'T17 q3b']);
  for (const [label, t17count, n] of [['999 rows', 't17n|999', '999'], ['0 rows', 't17n|0', '0'], ['garbled', 'nope', ''], ['no output', '', '']] as const) {
    const x = runTiming(['--full'], LOCAL_ENV(), { t17count });
    assert.equal(x.status, 1, `T17 n_vol_a ${label}: want exit 1, got ${x.status} -- ${shown(x)}`);
    const line = linesOf(x, 'T17 ').filter((l) => / FAIL$/.test(l));
    assert.equal(line.length, 1, `T17 n_vol_a ${label}: want exactly one T17 FAIL line, got ${line.length}: ${line.join(' | ')}`);
    if (n) assert.equal(line[0], `T17 console_audit_events: ${n} audit rows at vol-a, want ≥ 1000 (vacuous) FAIL`, `T17 n_vol_a ${label}: line format`);
    for (const step of ['T17cursor', 'T17rows', 'T17q1', 'T17q2', 'T17q3a', 'T17q3b']) {
      assert.equal(sqlSegment(x.sql, step), '', `T17 n_vol_a ${label}: psql step ${step} ran on a vacuous count`);
    }
    for (const q of Q17S) assert.equal(gate17(x, q).length, 0, `T17 n_vol_a ${label}: a T17 ${q} gate line was written`);
    assertOnlyGate07(`T17 n_vol_a ${label}`, x, ['T17 q1', 'T17 q2', 'T17 q3a', 'T17 q3b']);
  }
  const seed = runTiming(['--full'], LOCAL_ENV(), { counts: `49999|2000|2|${VOL_A}|${HEAVY}|${T6_MID}` });
  for (const step of ['T17count', 'T17cursor', 'T17rows', 'T17q1', 'reconcile07']) {
    assert.equal(sqlSegment(seed.sql, step), '', `psql step ${step} ran although the counts check failed (short seed)`);
  }
});

test('volume-timing.test.sh --full: T17: q3 cursor = row min(25000, floor(n/2)) of q1\'s order', () => {
  for (const [n, k] of [[32000, 16000], [60000, 25000], [50001, 25000], [49999, 24999], [1000, 500]] as const) {
    const x = runTiming(['--full'], LOCAL_ENV(), { t17count: `t17n|${n}` });
    assert.equal(x.status, 0, `n ${n}: want exit 0, got ${x.status} -- ${shown(x)}`);
    const count = x.sql.indexOf('-- var wp_step=T17count');
    const cursor = x.sql.indexOf('-- var wp_step=T17cursor');
    assert.ok(count >= 0 && cursor > count, `n ${n}: T17cursor is not sent after T17count`);
    const seg = sqlSegment(x.sql, 'T17cursor');
    assert.ok(seg.includes(`t17_row=${k}`) || new RegExp(`\\boffset\\s+${k - 1}\\b`, 'i').test(seg),
      `n ${n}: the cursor step does not read row ${k} (want -v t17_row=${k} or offset ${k - 1})`);
    for (const wrong of [k - 1, k + 1, 25000].filter((w) => w !== k)) {
      assert.ok(!seg.includes(`t17_row=${wrong}\n`), `n ${n}: the cursor step reads row ${wrong}`);
    }
    assert.match(seg, VOL_A_FILTER, `n ${n}: the cursor is not read at the vol-a center`);
    assert.match(seg, /order\s+by\s+(\w+\.)?occurred_at\s+desc\s*,\s*(\w+\.)?id\s+desc/i, `n ${n}: the cursor is not read in q1's order`);
    const report = linesOf(x, 'T17 cursor ');
    assert.deepEqual(report, [`T17 cursor (reported): ${n} audit rows at vol-a; q3 cursor = row ${k} of q1's order`], `n ${n}: T17 cursor report line`);
    for (const q of ['q3a', 'q3b'] as const) {
      const g = gate17(x, q);
      assert.equal(g.length, 1, `n ${n}: want one T17 ${q} gate line`);
      assert.ok(g[0].includes(` row ${k} (probe admin, vol-a,`), `n ${n}: T17 ${q} gate line does not name cursor row ${k}: ${g[0]}`);
    }
  }
  assert.doesNotMatch(fs.readFileSync(timingScript, 'utf8'), /^[^#\n]*\boffset\s+24999\b/m, 'volume-timing.test.sh hard-codes the 25,000th row (A-R6: data-derived)');
  for (const [label, t17cursor] of [['no cursor line', ''], ['garbled cursor', 't17cursor|nope']] as const) {
    const x = runTiming(['--full'], LOCAL_ENV(), { t17cursor });
    assert.equal(x.status, 1, `${label}: want exit 1, got ${x.status} -- ${shown(x)}`);
    assert.ok(linesOf(x, 'T17 ').some((l) => / FAIL$/.test(l)), `${label}: no T17 FAIL line`);
    assert.equal(steps17(x, 'q3a').length + steps17(x, 'q3b').length, 0, `${label}: q3a/q3b were measured without a cursor`);
  }
});

test('volume-timing.test.sh --full: T17 confirm-on-breach: breach then pass → PASS, listed as excused; breach twice → FAIL', () => {
  const x = runTiming(['--full'], LOCAL_ENV(), { t17Nth: { q2: { 1: t17Out('q2', slow17()), 2: t17Out('q2', fast()) } } });
  assert.equal(x.status, 0, `T17 q2 breach then pass: want exit 0, got ${x.status} -- ${shown(x)}`);
  const g = gate17(x, 'q2');
  assert.equal(g.length, 1, `T17 q2 breach then pass: want one gate line, got ${g.length}`);
  const m = T17_GATE_RE('q2').exec(g[0]);
  assert.ok(m && /^50\.10*$/.test(m[2]) && m[3] !== undefined && Number(m[3]) <= 50 && m[4] === 'PASS',
    `T17 q2 line is not \`db p95 50.1 ms, re-measured <p2> ms (limit 50 ms) PASS\`: ${g[0]}`);
  // scripts/ci/nightly-issue.ts lists a timing line as excused when it holds `re-measured` and ends ` PASS`.
  assert.ok(g[0].includes('re-measured') && / PASS$/.test(g[0]), 'the excused T17 q2 line would not be listed as Excused (confirm-on-breach)');
  assert.equal(steps17(x, 'q2').length, 2, 'T17 q2 breach then pass: want 2 measurements');
  for (const q of ['q1', 'q3a', 'q3b'] as const) assert.equal(steps17(x, q).length, 1, `T17 q2 re-measure also re-measured ${q}`);
  assert.match(x.stdout, /^::warning::T17 q2 p95 50\.10* ms over limit 50 ms; re-measured once: p95 [0-9.]+ ms$/m, 'no ::warning:: for the excused T17 q2 breach');
  assert.equal((x.samples ?? '').split('\n').filter((l) => l.startsWith('T17 q2 samples: ')).length, 2, 'timing-samples.txt lacks one T17 q2 distribution line per measurement');
  assert.match(x.samples ?? '', /^T17 q2 confirm-on-breach: p95 50\.10* ms, re-measured [0-9.]+ ms \(limit 50 ms\) PASS$/m, 'no T17 q2 confirm-on-breach PASS verdict');
  assert.match(x.timing ?? '', /RESULT: PASS/, 'T17 excused breach: timing.txt lacks RESULT: PASS');
  const twice = runTiming(['--full'], LOCAL_ENV(), { t17Nth: { q3a: { 1: t17Out('q3a', slow17()), 2: t17Out('q3a', slow17()) } } });
  assert.equal(twice.status, 1, `T17 q3a breach twice: want exit 1, got ${twice.status} -- ${shown(twice)}`);
  const t = T17_GATE_RE('q3a').exec(gate17(twice, 'q3a')[0] ?? '');
  assert.ok(t && t[3] !== undefined && t[4] === 'FAIL', `T17 q3a breach twice is not a re-measured FAIL: ${t?.[0]}`);
  assert.match(twice.samples ?? '', /^T17 q3a confirm-on-breach: p95 50\.10* ms, re-measured 50\.10* ms \(limit 50 ms\) FAIL$/m, 'no T17 q3a confirm-on-breach FAIL verdict');
  assert.equal(plan17(twice, 'q3a').length, 1, 'T17 q3a breach twice: the plan report line is missing');
  assertOnlyGate07('T17 q3a breach twice', twice, ['T17 q3a']);
  const failedFirst = runTiming(['--full'], LOCAL_ENV(), { t17Nth: { q1: { 1: explainOut(fast()).split('\n').slice(0, -2).join('\n') + '\n', 2: t17Out('q1', fast()) } } });
  assert.equal(failedFirst.status, 1, `T17 q1 failed first measurement: want exit 1 (never excused), got ${failedFirst.status} -- ${shown(failedFirst)}`);
  assert.equal(steps17(failedFirst, 'q1').length, 1, 'T17 q1 failed measurement was re-measured');
});

test('volume-timing.test.sh --full: reconcile07: 6a–6d lines parsed; a nonzero count → FAIL; missing or garbled line → FAIL', () => {
  const ok = runTiming(['--full'], LOCAL_ENV());
  const seg = sqlSegment(ok.sql, 'reconcile07');
  assert.notEqual(seg, '', `no psql step reconcile07 was sent -- ${shown(ok)}`);
  assert.match(seg, /read\s+only/i, 'reconciliation part 6 SQL is not run read-only');
  assert.doesNotMatch(seg, /\bcommit\b|\b(insert|update|delete|truncate|merge)\b|admin_adjust_credits|member_check_in/i, 'reconciliation part 6 SQL writes');
  for (const [what, re] of [['public.credit_ledger', /public\.credit_ledger\b/], ["'adjustment' entries", /'adjustment'/], ["'refund' entries", /'refund'/],
    ["'debit' entries", /'debit'/], ['public.credit_ledger_notes', /public\.credit_ledger_notes\b/], ['the notes reason', /\breason\b/],
    ["actor roles center_admin and platform_admin", /'center_admin'[^;]*'platform_admin'|'platform_admin'[^;]*'center_admin'/], ['actor_id vs user_id', /actor_id\s*<>\s*\w+\.user_id|\w+\.user_id\s*<>\s*\w*\.?actor_id/],
    ['public.audit_events', /public\.audit_events\b/], ["'credit.adjusted' audit rows", /'credit\.adjusted'/], ['the audit object_id', /\bobject_id\b/],
    ['the ±100 range', /\b100\b/], ['public.visits', /public\.visits\b/], ["'completed' visits", /'completed'/], ["'cancelled' visits", /'cancelled'/],
    ['a per-visit count', /group\s+by\s+(\w+\.)?visit_id/i]] as const) {
    assert.match(seg, re, `reconciliation part 6 SQL does not read ${what}`);
  }
  assert.doesNotMatch(seg, /vol-[ab]|:'vol_a'|\$1/, 'reconciliation part 6 is filtered to one center (must cover all of dev)');
  assert.equal(ok.status, 0, `clean: want exit 0, got ${ok.status} -- ${shown(ok)}`);
  const t = ok.timing ?? '';
  const want: Record<string, RegExp> = {
    '6a': /^reconciliation-6a \(adjustments: range, notes, audit; all of dev, read-only\): 0 mismatches over 3 adjustments PASS$/m,
    '6b': /^reconciliation-6b \(visit-linked adjustments; all of dev, read-only\): 0 mismatches over 1 visit-linked adjustments PASS$/m,
    '6c': /^reconciliation-6c \(≤ 1 refund or adjustment per visit; all of dev, read-only\): 0 visits over the limit of 4 PASS$/m,
    '6d': /^reconciliation-6d \(refunds \+ visit-linked adjustments per center ≤ visits; all of dev, read-only\): 0 centers over the limit of 2 PASS$/m,
  };
  for (const [p, re] of Object.entries(want)) {
    assert.equal(linesOf(ok, `reconciliation-${p} `).length, 1, `want one reconciliation-${p} line in timing.txt`);
    assert.match(t, re, `reconciliation-${p} PASS line format`);
    assert.ok(t.indexOf(`\nreconciliation-${p} `) > t.indexOf('\nreconciliation-5 '), `reconciliation-${p} does not run after reconcile05`);
  }
  const clean = { r6a: 'r6a|0|3', r6b: 'r6b|0|1', r6c: 'r6c|0|4', r6d: 'r6d|0|2' };
  const with07 = (o: Partial<Record<keyof typeof clean, string | null>>) =>
    (Object.keys(clean) as Array<keyof typeof clean>).map((k) => (k in o ? o[k] : clean[k])).filter((l) => l !== null).join('\n');
  const cases: Array<[string, string, string, string]> = [
    ['6a: 2 adjustments without notes/audit', with07({ r6a: 'r6a|2|3' }), 'reconciliation-6a', '2'],
    ['6b: 1 visit-linked adjustment on an active visit', with07({ r6b: 'r6b|1|1' }), 'reconciliation-6b', '1'],
    ['6c: 1 visit with a refund and an adjustment', with07({ r6c: 'r6c|1|4' }), 'reconciliation-6c', '1'],
    ['6d: 1 center over its visits', with07({ r6d: 'r6d|1|2' }), 'reconciliation-6d', '1'],
    ['6b line missing', with07({ r6b: null }), 'reconciliation-6b', ''],
    ['6c garbled', with07({ r6c: 'r6c|x|y' }), 'reconciliation-6c', ''],
    ['6d negative', with07({ r6d: 'r6d|-1|2' }), 'reconciliation-6d', ''],
  ];
  for (const [label, reconcile07, part, count] of cases) {
    const x = runTiming(['--full'], LOCAL_ENV(), { reconcile07 });
    assert.equal(x.status, 1, `${label}: want exit 1, got ${x.status} -- ${shown(x)}`);
    const line = linesOf(x, `${part} `);
    assert.equal(line.length, 1, `${label}: want one ${part} line in timing.txt, got ${line.length}`);
    assert.match(line[0], / FAIL$/, `${label}: ${part} line is not a FAIL: ${line[0]}`);
    if (count) assert.match(line[0], new RegExp(`: ${count} `), `${label}: ${part} line does not report ${count}: ${line[0]}`);
    else assert.match(line[0], /no usable result FAIL$/, `${label}: ${part} line is not "no usable result FAIL": ${line[0]}`);
    assertOnlyGate07(label, x, [part]);
  }
  const none = runTiming(['--full'], LOCAL_ENV(), { reconcile07: '' });
  assert.equal(none.status, 1, `no part-6 output: want exit 1, got ${none.status}`);
  for (const p of ['6a', '6b', '6c', '6d']) assert.match(none.timing ?? '', new RegExp(`^reconciliation-${p} .*no usable result FAIL$`, 'm'), `no output: reconciliation-${p} is not a FAIL`);
  assert.match(none.timing ?? '', /RESULT: FAIL \(4 gate/, 'no part-6 output: want 4 gates breached (6a–6d)');
});

test('volume-timing.test.sh --full: earlier gates and reconcile/reconcile05 unchanged with T17 and part 6 added', () => {
  const r = runTiming(['--full'], LOCAL_ENV());
  assert.equal(r.status, 0, `all fast and clean: want exit 0, got ${r.status} -- ${shown(r)}`);
  assert.match(r.timing ?? '', /RESULT: PASS/, 'timing.txt lacks RESULT: PASS');
  for (const p of GATES07) {
    const pass = linesOf(r, `${p} `).filter((l) => / PASS$/.test(l));
    assert.equal(pass.length, 1, `want one ${p} PASS line, got ${pass.length}`);
  }
  assert.equal(r.curlCalls.length, 2 + 50 + 20 + 20, `03/04 curl calls changed: ${r.curlCalls.length}`);
  assert.equal(r.log05.filter((l) => l.startsWith('curl call ')).length, 40, 'want exactly 20 queue-action + 20 staff_queue calls');
  assert.equal(calls06(r), 20, `want exactly 20 tv_board calls, got ${calls06(r)}`);
  assert.equal(r.curlCalls.filter((c) => c.endsWith('pin-login')).length, 2, 'T17 signs in again (want exactly the 2 existing pin-login calls)');
  for (const t of ['T1', 'T2', 'T3', 'T4', 'T5', 'T7', 'T8menu', 'T10', 'T11', 'T16', 'catalog', 'reconcile', 'reconcile05']) {
    assert.doesNotMatch(sqlSegment(r.sql, t), /console_audit_events|'adjustment'|credit\.adjusted/, `${t} SQL holds 07 statements (parts 1–5 and earlier gates unchanged)`);
  }
  for (const t of ['T1', 'T2', 'T3', 'T4', 'T5']) {
    assert.equal((sqlSegment(r.sql, t).match(/explain \(analyze, format json\)/g) ?? []).length, 33, `${t} SQL no longer has 3 + 30 EXPLAIN ANALYZE`);
  }
  assert.equal(linesOf(r, 'reconciliation ').length, 1, 'part 1 keeps exactly one 04 `reconciliation …` line');
  assertNoLeak('all gates with T17 and part 6', r);
  for (const [label, db, api] of [['refused DB', DB_OTHER_T, API_LOCAL], ['look-alike DB', DB_LOOKALIKE_T, API_LOCAL], ['refs differ', DB_DEV_POOLER_T, API_LOCAL]] as const) {
    const x = runTiming(['--full'], { DEV_DB_URL: db, SUPABASE_URL: api });
    assert.equal(x.status, 3, `${label}: want exit 3, got ${x.status} -- ${shown(x)}`);
    assert.equal(x.psqlCalls, 0, `${label}: a psql call before refusing`);
  }
  const notRun = runTiming(['--full'], { DEV_DB_URL: '', SUPABASE_URL: API_LOCAL });
  assert.equal(notRun.status, 0, `NOT RUN: want exit 0, got ${notRun.status}`);
  assert.equal(notRun.psqlCalls, 0, 'NOT RUN: a psql call was made');
});

test('volume-timing.test.sh --self-test: T17 and reconcile07 verdicts present, still no connection', () => {
  const r = runTiming(['--self-test'], {});
  assert.equal(r.status, 0, `--self-test: want exit 0, got ${r.status} -- ${shown(r)}`);
  assert.match(r.stdout, /^# self-test verdict \(07 A12, AC-15\): T17 q1, q2, q3a, q3b p95 50\.0 ms pass \/ 50\.1 fail, 3 \+ 30 EXPLAIN each, confirm-on-breach; reconcile07 6a–6d parsed, missing or garbled → FAIL$/m,
    '--self-test has no 07 A12 verdict header');
  assert.match(r.stdout, /volume-timing self-test: all cases pass/, '--self-test summary missing');
  assert.equal(r.psqlCalls + r.curlCalls.length, 0, '--self-test made a psql or curl call');
});

// 07 T17 fix (13 Dec 2026, owner OK 17:20 IST; dev run 49094266310): `audit_events.id` is a bigint, so T17cursor's
// `t17cursor|<occurred_at>|<id>` carries a digit id. A usable cursor = a UTC timestamp and an id of digits only; with it
// q3a and q3b are measured (one gate line each, PASS when fast) and the id reaches them as a bigint (the psql variable
// or literal is the digits as read, never cast or compared as a uuid). Any other id (uuid, letters, sign, empty) →
// the one line `T17 q3 cursor: no usable cursor at row <k> of q1's order (q3a, q3b not measured) FAIL`, no q3a/q3b step.
// RED before the script fix: the cursor id is checked against a uuid pattern, so a bigint id is refused.
const T17_BIG_TS = '2026-12-13 09:00:00.123456+00';
const NO_CURSOR_LINE = (k: number) => `T17 q3 cursor: no usable cursor at row ${k} of q1's order (q3a, q3b not measured) FAIL`;
/** The id of step <step> as sent to psql: a `t17_id` variable or an inline `id < <digits>`; asserts it is the bigint. */
function assertBigintId(label: string, seg: string, id: string) {
  const vars = [...seg.matchAll(/^-- var t17_id=(.*)$/gm)].map((m) => m[1]);
  const inline = new RegExp(`\\bid\\s*<\\s*'?${id}'?(::bigint)?(?![0-9])`, 'i').test(seg);
  assert.ok(vars.includes(id) || inline, `${label}: the bigint cursor id ${id} does not reach the query (vars: ${vars.join(', ') || 'none'})`);
  for (const v of vars) assert.match(v, /^[0-9]+$/, `${label}: t17_id is not a bigint: ${v}`);
  assert.doesNotMatch(seg, /\bid\s*<\s*[^\s;)]*::uuid/i, `${label}: the cursor id is cast to uuid`);
  assert.doesNotMatch(seg, /\bid\s*<\s*'?[0-9a-f]{8}-[0-9a-f]{4}-/i, `${label}: the cursor id is compared as a uuid`);
}

test('volume-timing.test.sh --full: T17 bigint cursor id (07 T17 fix): q3a and q3b are measured with t17cursor|<ts>|16553 and get the id as a bigint', () => {
  for (const id of ['16553', '1', '9223372036854775807']) {
    const x = runTiming(['--full'], LOCAL_ENV(), { t17cursor: `t17cursor|${T17_BIG_TS}|${id}` });
    assert.deepEqual(linesOf(x, 'T17 q3 cursor'), [], `bigint cursor id ${id}: refused as no usable cursor`);
    assert.equal(x.status, 0, `bigint cursor id ${id}: want exit 0, got ${x.status} -- ${shown(x)}`);
    assert.deepEqual(linesOf(x, 'T17 cursor '), ["T17 cursor (reported): 32000 audit rows at vol-a; q3 cursor = row 16000 of q1's order"],
      `bigint cursor id ${id}: T17 cursor report line`);
    for (const q of ['q3a', 'q3b'] as const) {
      const g = gate17(x, q);
      assert.equal(g.length, 1, `bigint cursor id ${id}: want one T17 ${q} gate line, got ${g.length}`);
      const m = T17_GATE_RE(q).exec(g[0]);
      assert.ok(m && m[4] === 'PASS' && m[3] === undefined, `bigint cursor id ${id}: T17 ${q} is not measured to a PASS: ${g[0]}`);
      assert.ok(g[0].includes(' row 16000 (probe admin, vol-a,'), `bigint cursor id ${id}: T17 ${q} line does not name row 16000: ${g[0]}`);
      assert.equal(steps17(x, q).length, 1, `bigint cursor id ${id}: want exactly one psql step T17${q}`);
      assert.equal(plan17(x, q).length, 1, `bigint cursor id ${id}: T17 ${q} plan report line missing`);
    }
    const q3a = steps17(x, 'q3a')[0] ?? '';
    const q3b = steps17(x, 'q3b')[0] ?? '';
    assert.ok(q3a.includes(T17_BIG_TS) && q3b.includes(T17_BIG_TS), `bigint cursor id ${id}: the cursor ts is not sent to q3a and q3b`);
    assertBigintId(`T17q3a (id ${id})`, q3a, id);
    assertBigintId(`T17rows (id ${id})`, sqlSegment(x.sql, 'T17rows'), id);
    assert.doesNotMatch(q3b, /\bid\s*</i, `bigint cursor id ${id}: q3b holds q3a's id predicate`);
    assert.match(x.timing ?? '', /RESULT: PASS/, `bigint cursor id ${id}: timing.txt lacks RESULT: PASS`);
    assertNoLeak(`bigint cursor id ${id}`, x);
  }
});

test('volume-timing.test.sh --full: T17 cursor id not all digits (uuid, letters, sign, empty) → "no usable cursor" FAIL, q3a/q3b not measured (07 T17 fix)', () => {
  for (const [label, id] of [['uuid', '00000000-0000-4000-8000-0000000a12c1'], ['letters', 'abc'], ['digits then letter', '16553x'],
    ['negative', '-16553'], ['decimal', '16553.0'], ['empty', ''], ['spaced', ' 16553']] as const) {
    const x = runTiming(['--full'], LOCAL_ENV(), { t17cursor: `t17cursor|${T17_BIG_TS}|${id}` });
    assert.deepEqual(linesOf(x, 'T17 q3 cursor'), [NO_CURSOR_LINE(16000)], `cursor id ${label}: want the "no usable cursor" FAIL line`);
    assert.equal(x.status, 1, `cursor id ${label}: want exit 1, got ${x.status} -- ${shown(x)}`);
    assert.deepEqual(linesOf(x, 'T17 cursor '), [], `cursor id ${label}: reported as a usable cursor`);
    for (const q of ['q3a', 'q3b'] as const) {
      assert.equal(steps17(x, q).length, 0, `cursor id ${label}: psql step T17${q} ran without a usable cursor`);
      assert.equal(gate17(x, q).length, 0, `cursor id ${label}: a T17 ${q} gate line was written`);
    }
    for (const q of ['q1', 'q2'] as const) {
      assert.ok(T17_GATE_RE(q).exec(gate17(x, q)[0] ?? '')?.[4] === 'PASS', `cursor id ${label}: T17 ${q} no longer measured to a PASS`);
    }
    assert.doesNotMatch(sqlSegment(x.sql, 'T17rows'), /^-- var t17_id=/m, `cursor id ${label}: T17rows still gets the unusable id`);
    assertNoLeak(`cursor id ${label}`, x);
  }
});

// ---------------------------------------------------------------------------------------------------------------
// 07-B B12 (AC-B11; spec-07b FR-B7, NFR Reconciliation, Test strategy §7; O-10 = ruled #11; B-4 (a) = ruled #12;
// ruled #13 additive; no T18, cut C-1). Session A (tester, tests first): these cases + the additive stub field
// `reconcileGuest` above (psql step reconcile_guest; default clean). The --full changes are written by a separate
// tester session (session B, L-5), so the author is not the checker. volume-timing.test.sh --full changes:
//   reconcile (part 1, O-10)  the psql step keeps its name, its output contract `<m>|<visits>|<debits>` and its line
//             text; its SQL becomes B6's canonical PART1_MEMBER_SQL (supabase/tests/functions/admin-sql-concurrency
//             .test.ts) minus the lines marked `-- per-center`, verbatim (N-5): member visits only (`kind = 'member'`)
//             plus "no debit names a guest visit" (`'guest'`), still inside a read-only transaction.
//   reconcile05 part 3, reconcile07 6d (B-4 (a), stricter)  the statement that prints `r3|…` and the one that prints
//             `r6d|…` count against `kind = 'member'` visits; their output and line texts unchanged; parts 2, 4, 5 and
//             6a–6c unchanged (parts 4 and 5 keep covering guest visits: no `'member'` filter there).
//   reconcile_guest (part 7, new)  psql step `reconcile_guest` (never `reconcile07b`: that would match VOLUME_SHARD_RE),
//             read-only transaction, all of dev (no center filter), after reconcile07: B6's canonical PART7_SQL minus
//             the `-- per-center` lines, verbatim (wrapping it to print lines is allowed). stdout
//             `r7a|<mismatches>|<guest visits>` · `r7b|…` · `r7c|…`. One gate per sub-part in timing.txt:
//               `reconciliation-7a (guest visits: no ledger row; all of dev, read-only): <m> mismatches over <n> guest visits PASS|FAIL`
//               `reconciliation-7b (one tea + one shake, null user, the visit's center): <m> mismatches over <n> guest visits PASS|FAIL`
//               `reconciliation-7c (one visit.guest_created row per guest visit, token matches; none orphaned): <m> mismatches over <n> guest visits PASS|FAIL`
//             a missing or garbled sub-part line (non-digits, negative, wrong field count, wrong prefix) →
//             `<part prefix…>: no usable result FAIL`. Each failing sub-part is one gate in `RESULT: FAIL (<n> gate(s) …)`.
//   --self-test gains a header line starting `# self-test verdict (07-B, AC-B11): ` (text after it is session B's).
// Every earlier gate line, the 03/04 curl count (92), the 05 log (40), the 06 log (20), the 2 sign-ins and exactly one
// `reconciliation ` line are unchanged. Every name here holds `reconcile_guest` or `part 1 member` and avoids
// VOLUME_SHARD_RE, so every case runs in shard 2.
// RED before session B: no psql step reconcile_guest, no `reconciliation-7…` line, no `kind` / `'member'` in the part 1,
// part 3 and 6d SQL, no 07-B self-test header.

const CANON_FILE = path.join(here, '..', '..', 'supabase', 'tests', 'functions', 'admin-sql-concurrency.test.ts');
/** B6's canonical text <name> (a template literal const), with the `-- per-center` lines dropped, whitespace collapsed. */
function canonicalSql(name: 'PART1_MEMBER_SQL' | 'PART7_SQL'): string {
  const src = fs.readFileSync(CANON_FILE, 'utf8');
  const m = new RegExp(`^const ${name} = \`([^\`]*)\`;`, 'm').exec(src);
  assert.ok(m, `${name} not found in admin-sql-concurrency.test.ts (B6 canonical text)`);
  const kept = m[1].split('\n').filter((l) => !l.includes('-- per-center')).join('\n');
  assert.ok(!kept.includes('$1'), `${name}: a center parameter survives outside the -- per-center lines`);
  return squash(kept);
}
const squash = (s: string) => s.replace(/\s+/g, ' ').trim();
/** The one statement of <seg> that prints `<tag>|…`: from its `select '<tag>|'` to the next `;`. */
const statementOf = (seg: string, tag: string) => (new RegExp(`select\\s+'${esc(tag)}\\|'[^;]*;`, 'i').exec(seg) ?? [''])[0];
const RG_LINE: Record<'7a' | '7b' | '7c', string> = {
  '7a': 'reconciliation-7a (guest visits: no ledger row; all of dev, read-only): ',
  '7b': "reconciliation-7b (one tea + one shake, null user, the visit's center): ",
  '7c': 'reconciliation-7c (one visit.guest_created row per guest visit, token matches; none orphaned): ',
};
const GATES07B = [...GATES07, 'reconciliation-7a', 'reconciliation-7b', 'reconciliation-7c'];
/** Every gate except <failing> still passes (part 7 included) and exactly <n> gate(s) are breached. */
function assertOnlyGate07B(label: string, r: TimingRun, failing: string[]) {
  for (const g of GATES07B) {
    if (failing.includes(g)) continue;
    assert.match(r.timing ?? '', new RegExp(`^${esc(g)} .*PASS$`, 'm'), `${label}: ${g} no longer passes`);
  }
  assert.match(r.timing ?? '', new RegExp(`RESULT: FAIL \\(${failing.length} gate`), `${label}: timing.txt lacks RESULT: FAIL (${failing.length} gate…)`);
  assertNoLeak(label, r);
}
const RG_NO_WRITE = /\bcommit\b|\b(insert|update|delete|truncate|merge)\b|queue_create_guest_visit|close_stale_visits|member_check_in|admin_adjust_credits/i;

test('volume-timing.test.sh --full: part 1 member-only (O-10): reconcile SQL reads kind, names \'member\' and the "debit naming a guest visit" check; contract and line text unchanged', () => {
  const ok = runTiming(['--full'], LOCAL_ENV());
  const seg = sqlSegment(ok.sql, 'reconcile');
  assert.notEqual(seg, '', `no psql step reconcile was sent -- ${shown(ok)}`);
  assert.match(seg, /start\s+transaction\s+read\s+only/i, 'part 1 SQL is not run in a read-only transaction');
  assert.doesNotMatch(seg, RG_NO_WRITE, 'part 1 SQL writes or commits');
  assert.match(seg, /\bkind\s*=\s*'member'/, "part 1 SQL does not restrict visits to kind = 'member' (O-10)");
  assert.match(seg, /\bkind\s*=\s*'guest'/, 'part 1 SQL does not count debits naming a guest visit');
  assert.match(seg, /'debit'/, 'part 1 SQL does not select debit entries');
  assert.doesNotMatch(seg, /console_audit_events|'adjustment'|credit\.adjusted/, 'part 1 SQL holds 07 statements (kept pin)');
  assert.doesNotMatch(seg, /vol-[ab]|\$1|-- per-center/, 'part 1 SQL is filtered to one center (must cover all of dev)');
  assert.equal(ok.status, 0, `clean: want exit 0, got ${ok.status} -- ${shown(ok)}`);
  assert.deepEqual(linesOf(ok, 'reconciliation '), ['reconciliation (AC-2, all of dev, read-only): 0 mismatches over 12 visits / 12 debits PASS'],
    'part 1 line text or output contract changed');
  const bad = runTiming(['--full'], LOCAL_ENV(), { reconcile: '1|12|11' });
  assert.equal(bad.status, 1, `part 1 member: 1 mismatch: want exit 1, got ${bad.status}`);
  assert.deepEqual(linesOf(bad, 'reconciliation '), ['reconciliation (AC-2, all of dev, read-only): 1 mismatches over 12 visits / 11 debits FAIL'],
    'part 1 FAIL line text changed');
  assertOnlyGate07B('part 1 member: 1 mismatch', bad, ['reconciliation']);
});

test('volume-timing.test.sh --full: part 1 member + reconcile_guest SQL = B6 canonical PART1_MEMBER_SQL / PART7_SQL minus the -- per-center lines (N-5)', () => {
  const r = runTiming(['--full'], LOCAL_ENV());
  const p1 = squash(sqlSegment(r.sql, 'reconcile'));
  const p7 = squash(sqlSegment(r.sql, 'reconcile_guest'));
  assert.notEqual(p7, '', `no psql step reconcile_guest was sent -- ${shown(r)}`);
  assert.ok(p1.includes(canonicalSql('PART1_MEMBER_SQL')), 'psql step reconcile does not hold PART1_MEMBER_SQL verbatim (minus -- per-center lines)');
  assert.ok(p7.includes(canonicalSql('PART7_SQL')), 'psql step reconcile_guest does not hold PART7_SQL verbatim (minus -- per-center lines)');
});

test('volume-timing.test.sh --full: reconcile_guest: one read-only psql step over all of dev, after part 6; reads guest visits, ledger, orders, guest_created audit rows', () => {
  const ok = runTiming(['--full'], LOCAL_ENV());
  const calls = sqlSegments06(ok.sql, 'reconcile_guest');
  assert.equal(calls.length, 1, `want exactly one psql step reconcile_guest, got ${calls.length} -- ${shown(ok)}`);
  assert.equal(sqlSegment(ok.sql, 'reconcile07b'), '', 'part 7 runs as reconcile07b (matches VOLUME_SHARD_RE; spec §7 names it reconcile_guest)');
  const seg = calls[0];
  assert.match(seg, /start\s+transaction\s+read\s+only/i, 'part 7 SQL is not run in a read-only transaction');
  assert.match(seg, /\brollback\b/i, 'part 7 transaction does not end in rollback');
  assert.doesNotMatch(seg, RG_NO_WRITE, 'part 7 SQL writes or commits');
  for (const [what, re] of [['public.visits', /public\.visits\b/], ["kind = 'guest'", /\bkind\s*=\s*'guest'/], ['public.credit_ledger', /public\.credit_ledger\b/],
    ['public.orders', /public\.orders\b/], ["'tea' orders", /'tea'/], ["'shake' orders", /'shake'/], ['the order user_id', /\buser_id\s+is\s+not\s+null\b/],
    ['the order center_id', /\bcenter_id\s*<>/], ['public.audit_events', /public\.audit_events\b/], ["'visit.guest_created' rows", /'visit\.guest_created'/],
    ['the audit object_id', /\bobject_id\b/], ['the token_no', /\btoken_no\b/]] as const) {
    assert.match(seg, re, `part 7 SQL does not read ${what}`);
  }
  assert.doesNotMatch(seg, /vol-[ab]|:'vol_a'|\$1|-- per-center/, 'part 7 is filtered to one center (must cover all of dev)');
  assert.equal(ok.status, 0, `clean: want exit 0, got ${ok.status} -- ${shown(ok)}`);
  const t = ok.timing ?? '';
  for (const p of ['7a', '7b', '7c'] as const) {
    assert.deepEqual(linesOf(ok, `reconciliation-${p} `), [`${RG_LINE[p]}0 mismatches over 2 guest visits PASS`], `reconciliation-${p} PASS line`);
    assert.ok(t.indexOf(`\nreconciliation-${p} `) > t.indexOf('\nreconciliation-6d '), `reconciliation-${p} does not run after part 6`);
  }
  assert.ok(t.indexOf('\nreconciliation-7a ') < t.indexOf('\nreconciliation-7b ') && t.indexOf('\nreconciliation-7b ') < t.indexOf('\nreconciliation-7c '),
    'part 7 lines are not in the order 7a, 7b, 7c');
  assert.ok(t.indexOf('\nreconciliation-7c ') < t.indexOf('\nRESULT: '), 'part 7 lines come after the RESULT line');
  assertNoLeak('reconcile_guest clean', ok);
});

test('volume-timing.test.sh --full: reconcile_guest: r7a–r7c parsed; a nonzero count → FAIL; missing or garbled line → no usable result FAIL', () => {
  const clean = { r7a: 'r7a|0|2', r7b: 'r7b|0|2', r7c: 'r7c|0|2' };
  const with7 = (o: Partial<Record<keyof typeof clean, string | null>>) =>
    (Object.keys(clean) as Array<keyof typeof clean>).map((k) => (k in o ? o[k] : clean[k])).filter((l) => l !== null).join('\n');
  const cases: Array<[string, string, '7a' | '7b' | '7c', string, string]> = [
    ['7a: 1 guest visit with a ledger row', with7({ r7a: 'r7a|1|2' }), '7a', '1', '2'],
    ['7b: 2 guest visits without one tea + one shake', with7({ r7b: 'r7b|2|5' }), '7b', '2', '5'],
    ['7c: 1 orphaned visit.guest_created row', with7({ r7c: 'r7c|1|0' }), '7c', '1', '0'],
    ['7a line missing', with7({ r7a: null }), '7a', '', ''],
    ['7b garbled', with7({ r7b: 'r7b|x|y' }), '7b', '', ''],
    ['7c negative', with7({ r7c: 'r7c|-1|2' }), '7c', '', ''],
    ['7a short', with7({ r7a: 'r7a|0' }), '7a', '', ''],
    ['7b extra field', with7({ r7b: 'r7b|0|2|3' }), '7b', '', ''],
    ['7c line under the 7b prefix', with7({ r7c: null, r7b: 'r7b|0|2\nr7b|0|2' }), '7c', '', ''],
  ];
  for (const [label, reconcileGuest, p, m, n] of cases) {
    const x = runTiming(['--full'], LOCAL_ENV(), { reconcileGuest });
    assert.equal(x.status, 1, `reconcile_guest ${label}: want exit 1, got ${x.status} -- ${shown(x)}`);
    const line = linesOf(x, `reconciliation-${p} `);
    assert.equal(line.length, 1, `reconcile_guest ${label}: want one reconciliation-${p} line, got ${line.length}`);
    if (m) assert.equal(line[0], `${RG_LINE[p]}${m} mismatches over ${n} guest visits FAIL`, `reconcile_guest ${label}: FAIL line`);
    else assert.equal(line[0], `${RG_LINE[p]}no usable result FAIL`, `reconcile_guest ${label}: not "no usable result FAIL"`);
    assertOnlyGate07B(`reconcile_guest ${label}`, x, [`reconciliation-${p}`]);
  }
  const none = runTiming(['--full'], LOCAL_ENV(), { reconcileGuest: '' });
  assert.equal(none.status, 1, `reconcile_guest no output: want exit 1, got ${none.status}`);
  for (const p of ['7a', '7b', '7c'] as const) {
    assert.deepEqual(linesOf(none, `reconciliation-${p} `), [`${RG_LINE[p]}no usable result FAIL`], `reconcile_guest no output: reconciliation-${p}`);
  }
  assertOnlyGate07B('reconcile_guest no output', none, ['reconciliation-7a', 'reconciliation-7b', 'reconciliation-7c']);
  const all = runTiming(['--full'], LOCAL_ENV(), { reconcileGuest: 'r7a|1|3\nr7b|1|3\nr7c|2|3' });
  assertOnlyGate07B('reconcile_guest all three nonzero', all, ['reconciliation-7a', 'reconciliation-7b', 'reconciliation-7c']);
});

test('volume-timing.test.sh --full: part 1 member B-4 (a): part 3 and 6d statements count against kind = \'member\' visits; parts 4 and 5 still cover guests', () => {
  const r = runTiming(['--full'], LOCAL_ENV());
  const r05 = sqlSegment(r.sql, 'reconcile05');
  const r07 = sqlSegment(r.sql, 'reconcile07');
  assert.notEqual(r05, '', 'no psql step reconcile05 was sent');
  assert.notEqual(r07, '', 'no psql step reconcile07 was sent');
  const p3 = statementOf(r05, 'r3');
  const p4 = statementOf(r05, 'r4');
  const p5 = statementOf(r05, 'r5');
  const p6d = statementOf(r07, 'r6d');
  for (const [name, s] of [['part 3', p3], ['part 4', p4], ['part 5', p5], ['6d', p6d]] as const) {
    assert.notEqual(s, '', `the ${name} statement (select '${name === '6d' ? 'r6d' : `r${name.slice(-1)}`}|' … ;) was not found`);
  }
  assert.match(p3, /\bkind\s*=\s*'member'/, "part 3 does not count refunds against cancelled kind = 'member' visits (B-4)");
  assert.match(p3, /'cancelled'/, 'part 3 no longer counts cancelled visits');
  assert.match(p3, /'refund'/, 'part 3 no longer counts refunds');
  assert.match(p6d, /\bkind\s*=\s*'member'/, "6d does not count credit-backs against kind = 'member' visits (B-4)");
  assert.match(p6d, /'refund'/, '6d no longer counts refunds');
  assert.match(p6d, /'adjustment'[^;]*visit_id\s+is\s+not\s+null/, '6d no longer counts visit-linked adjustments');
  for (const [name, s] of [['part 4', p4], ['part 5', p5]] as const) {
    assert.doesNotMatch(s, /'member'/, `${name} is restricted to member visits (must keep covering guest visits)`);
  }
  assert.doesNotMatch(r05, /'adjustment'|console_audit_events|credit\.adjusted/, 'reconcile05 holds 07 statements (kept pin)');
  assert.equal(r.status, 0, `clean: want exit 0, got ${r.status} -- ${shown(r)}`);
  assert.deepEqual(linesOf(r, 'reconciliation-3 '), ['reconciliation-3 (refunds per center ≤ cancelled visits, all of dev, read-only): 0 centers over the limit of 2 PASS'],
    'part 3 line text changed');
  assert.deepEqual(linesOf(r, 'reconciliation-6d '),
    ['reconciliation-6d (refunds + visit-linked adjustments per center ≤ visits; all of dev, read-only): 0 centers over the limit of 2 PASS'], '6d line text changed');
});

test('volume-timing.test.sh --full: reconcile_guest: earlier gates unchanged with part 7 added (curl 92, 40, 20, 2 sign-ins, one reconciliation line)', () => {
  const r = runTiming(['--full'], LOCAL_ENV());
  assert.equal(r.status, 0, `all fast and clean: want exit 0, got ${r.status} -- ${shown(r)}`);
  assert.match(r.timing ?? '', /RESULT: PASS/, 'timing.txt lacks RESULT: PASS');
  for (const p of GATES07B) {
    const pass = linesOf(r, `${p} `).filter((l) => / PASS$/.test(l));
    assert.equal(pass.length, 1, `want one ${p} PASS line, got ${pass.length}`);
  }
  assert.equal(r.curlCalls.length, 2 + 50 + 20 + 20, `03/04 curl calls changed: ${r.curlCalls.length}`);
  assert.equal(r.log05.filter((l) => l.startsWith('curl call ')).length, 40, 'want exactly 20 queue-action + 20 staff_queue calls');
  assert.equal(calls06(r), 20, `want exactly 20 tv_board calls, got ${calls06(r)}`);
  assert.equal(r.curlCalls.filter((c) => c.endsWith('pin-login')).length, 2, 'part 7 signs in (want exactly the 2 existing pin-login calls)');
  assert.equal(linesOf(r, 'reconciliation ').length, 1, 'part 1 keeps exactly one 04 `reconciliation …` line');
  assert.equal(sqlSegments06(r.sql, 'reconcile_guest').length, 1, 'want exactly one psql step reconcile_guest');
  for (const s of ['T1', 'T2', 'T3', 'T4', 'T5', 'T7', 'T8menu', 'T10', 'T11', 'T16', 'reconcile', 'reconcile05', 'reconcile07']) {
    assert.doesNotMatch(sqlSegment(r.sql, s), /visit\.guest_created|queue_create_guest_visit/, `${s} SQL holds part 7 statements`);
  }
  for (const s of ['T1', 'T2', 'T3', 'T4', 'T5']) {
    assert.equal((sqlSegment(r.sql, s).match(/explain \(analyze, format json\)/g) ?? []).length, 33, `${s} SQL no longer has 3 + 30 EXPLAIN ANALYZE`);
  }
  assertNoLeak('all gates with part 7', r);
  for (const [label, db, api] of [['refused DB', DB_OTHER_T, API_LOCAL], ['look-alike DB', DB_LOOKALIKE_T, API_LOCAL], ['refs differ', DB_DEV_POOLER_T, API_LOCAL]] as const) {
    const x = runTiming(['--full'], { DEV_DB_URL: db, SUPABASE_URL: api });
    assert.equal(x.status, 3, `${label}: want exit 3, got ${x.status} -- ${shown(x)}`);
    assert.equal(x.psqlCalls, 0, `${label}: a psql call before refusing`);
  }
  const notRun = runTiming(['--full'], { DEV_DB_URL: '', SUPABASE_URL: API_LOCAL });
  assert.equal(notRun.status, 0, `NOT RUN: want exit 0, got ${notRun.status}`);
  assert.equal(notRun.psqlCalls, 0, 'NOT RUN: a psql call was made');
  const short = runTiming(['--full'], LOCAL_ENV(), { counts: `49999|2000|2|${VOL_A}|${HEAVY}|${T6_MID}` });
  assert.equal(sqlSegment(short.sql, 'reconcile_guest'), '', 'reconcile_guest ran although the counts check failed (short seed)');
});

test('volume-timing.test.sh --self-test: reconcile_guest / part 1 member verdict header (07-B, AC-B11), still no connection', () => {
  const r = runTiming(['--self-test'], {});
  assert.equal(r.status, 0, `--self-test: want exit 0, got ${r.status} -- ${shown(r)}`);
  assert.match(r.stdout, /^# self-test verdict \(07-B, AC-B11\): \S.*$/m, '--self-test has no 07-B verdict header');
  assert.match(r.stdout, /^# self-test verdict \(07 A12, AC-15\): /m, '--self-test lost the 07 A12 verdict header');
  assert.match(r.stdout, /volume-timing self-test: all cases pass/, '--self-test summary missing');
  assert.equal(r.psqlCalls + r.curlCalls.length, 0, '--self-test made a psql or curl call');
});

// ---------------------------------------------------------------------------------------------------------------
// 11 A10 (AC-27, AC-28; spec NFR T10/T11/T12/T14/T16, Data model → Reconciliation part 8, Test strategy §4; plan A10;
// E-10 owner-approved 21 Dec 18:59). Tester A (tests first): these cases, the E-10 edits of the T10/T11/T12 cases above
// (05 block) and the additive stub field `reconcile11` (psql step reconcile11; default clean). The --full changes are
// written by a separate tester session (tester B, L-5 / 07 A12 precedent), so the author is not the checker; the
// builder adds only queue-workflow.test.ts to regression.yml. volume-timing.test.sh --full changes:
//   T10 / T16 build (spec NFR T10, ruled T-3)  inside the existing rolled-back transaction, after the check-ins, by owner-role
//             `update public.orders` statements (no queue function): 30 teas `preparing` and 20 `ready` (via preparing),
//             each with its own synthetic owner `owner_id = gen_random_uuid()`, and 25 teas `completed` (their shakes
//             `queued`); T10 prints `t10|<active visits>|<preparing>|<ready>|<completed>` = `t10|150|30|20|25`, else the
//             T10 FAIL names `t10|150|30|20|25`; T16 keeps `t16|150` and builds the same queue (≥ 1 ready row).
//   T11       30 × `begin; <check-in member n>; <FIFO-first queued order at vol-a today: state 'queued', service_day,
//             order by queued_at, token_no>; t0; public.queue_start_order(<probe admin>, …, <that order>); set constraints
//             all immediate; t1` then `rollback;` (members 0182–0211); every call `ok`; the T11 line is
//             `T11 queue_start_order (owner, 30 calls, rolled back): …`; confirm-on-breach unchanged.
//   T12       body exactly {action:'step', idempotencyKey, orderId:<random>, expectedState:'preparing'}; 404 not_found;
//             the script's queue_action_http_time function holds no `advance`.
//   T14       unchanged (STAFF_QUEUE_COLUMNS read from the domain file; 36 names after 11, plan R-5 / spec F-2).
//   reconcile05 part 4 (state consistency; the spec's "part 3 accepts ready", AC-5 shapes)  the active branch of the
//             statement that prints `r4|…` = visit_state_check after 11: tea in ('queued', 'preparing', 'ready',
//             'served', 'completed'), shake (tea completed) in ('queued', 'preparing', 'ready'); line text unchanged.
//   reconcile11 (part 8, new)  psql step `reconcile11`, read-only transaction (`start transaction read only` …
//             `rollback`), all of dev (no centre filter), after reconcile_guest: the canonical PART8_SQL of
//             supabase/tests/functions/queue-workflow-concurrency.test.ts minus its `-- per-center` lines, verbatim
//             (wrapping it to print lines is allowed). stdout `r8a|<mismatches>|<open orders>` · `r8b|…|<open orders>` ·
//             `r8c|…|<started orders>` · `r8d|…|<served orders>` · `r8e|…|<takeovers>`. One gate per sub-part:
//               `reconciliation-8a (one open order per owner; all of dev, read-only): <m> mismatches over <n> open orders PASS|FAIL`
//               `reconciliation-8b (every preparing/ready order has an owner): <m> mismatches over <n> open orders PASS|FAIL`
//               `reconciliation-8c (FIFO at start, 2 s tolerance): <m> mismatches over <n> started orders PASS|FAIL`
//               `reconciliation-8d (owner-served: preparing_at <= ready_at <= served_at): <m> mismatches over <n> served orders PASS|FAIL`
//               `reconciliation-8e (takeovers: two different owners, state preparing or ready): <m> mismatches over <n> takeovers PASS|FAIL`
//             a missing or garbled sub-part line (non-digits, negative, wrong field count, wrong prefix) →
//             `<line prefix>no usable result FAIL`; each failing sub-part is one gate in `RESULT: FAIL (<n> gate(s) …)`.
//   --self-test gains a header line starting `# self-test verdict (11 A10, AC-27/AC-28): ` (text after it is tester B's).
// Every earlier gate line, the 03/04 curl count (92), the 05 log (40), the 06 log (20), the 2 sign-ins and exactly one
// `reconciliation ` line are unchanged. Names here avoid VOLUME_SHARD_RE except where they name T10–T14 (shard 1).
// RED before tester B: no psql step reconcile11 and no `reconciliation-8…` line; T10 still builds through
// queue_advance_order and prints t10|…|50|25 (the stub's 11 line is refused); T11 still calls queue_advance_order; T12
// still sends `advance`/`queued`; reconcile05 part 4 has no 'ready'; no 11 A10 self-test header.

const CANON11_FILE = path.join(here, '..', '..', 'supabase', 'tests', 'functions', 'queue-workflow-concurrency.test.ts');
/** The canonical PART8_SQL (template literal const) with the `-- per-center` lines dropped, whitespace collapsed. */
function canonicalPart8(): string {
  const src = fs.readFileSync(CANON11_FILE, 'utf8');
  const m = /^const PART8_SQL = `([^`]*)`;/m.exec(src);
  assert.ok(m, 'PART8_SQL not found in queue-workflow-concurrency.test.ts (canonical part 8 text)');
  const kept = m[1].split('\n').filter((l) => !l.includes('-- per-center')).join('\n');
  assert.ok(!kept.includes('$1'), 'PART8_SQL: a centre parameter survives outside the -- per-center lines');
  return squash(kept);
}
type P8 = '8a' | '8b' | '8c' | '8d' | '8e';
const P8S: P8[] = ['8a', '8b', '8c', '8d', '8e'];
const R8_LINE: Record<P8, string> = {
  '8a': 'reconciliation-8a (one open order per owner; all of dev, read-only): ',
  '8b': 'reconciliation-8b (every preparing/ready order has an owner): ',
  '8c': 'reconciliation-8c (FIFO at start, 2 s tolerance): ',
  '8d': 'reconciliation-8d (owner-served: preparing_at <= ready_at <= served_at): ',
  '8e': 'reconciliation-8e (takeovers: two different owners, state preparing or ready): ',
};
const R8_UNIT: Record<P8, string> = { '8a': 'open orders', '8b': 'open orders', '8c': 'started orders', '8d': 'served orders', '8e': 'takeovers' };
const R8_CLEAN_N: Record<P8, string> = { '8a': '3', '8b': '3', '8c': '5', '8d': '4', '8e': '1' };
const GATES11 = [...GATES07B, ...P8S.map((p) => `reconciliation-${p}`)];
/** Every gate except <failing> still passes (part 8 included) and exactly <n> gate(s) are breached. */
function assertOnlyGate11(label: string, r: TimingRun, failing: string[]) {
  for (const g of GATES11) {
    if (failing.includes(g)) continue;
    assert.match(r.timing ?? '', new RegExp(`^${esc(g)} .*PASS$`, 'm'), `${label}: ${g} no longer passes`);
  }
  assert.match(r.timing ?? '', new RegExp(`RESULT: FAIL \\(${failing.length} gate`), `${label}: timing.txt lacks RESULT: FAIL (${failing.length} gate…)`);
  assertNoLeak(label, r);
}
const R8_NO_WRITE = /\bcommit\b|\b(insert|update|delete|truncate|merge|alter|create|grant|revoke)\b|queue_start_order|queue_advance_order|queue_take_over_order|queue_cancel_visit|member_check_in/i;

test('volume-timing.test.sh --full: reconcile11 (part 8): one read-only psql step over all of dev, after part 7; SQL = canonical PART8_SQL minus the -- per-center lines; the 2 s tolerance literal; five PASS lines 8a–8e in order', () => {
  const ok = runTiming(['--full'], LOCAL_ENV());
  const calls = sqlSegments06(ok.sql, 'reconcile11');
  assert.equal(calls.length, 1, `want exactly one psql step reconcile11, got ${calls.length} -- ${shown(ok)}`);
  const seg = calls[0];
  assert.match(seg, /start\s+transaction\s+read\s+only/i, 'part 8 SQL is not run in a read-only transaction');
  assert.match(seg, /\brollback\b/i, 'part 8 transaction does not end in rollback');
  assert.doesNotMatch(seg, R8_NO_WRITE, 'part 8 SQL writes, commits or calls a queue function');
  assert.ok(squash(seg).includes(canonicalPart8()), 'psql step reconcile11 does not hold PART8_SQL verbatim (minus -- per-center lines)');
  assert.match(seg, /interval\s+'2 seconds'/, "part 8 SQL lacks the 8c tolerance literal interval '2 seconds' (Risk 3)");
  for (const [what, re] of [['public.orders', /public\.orders\b/], ['public.visits', /public\.visits\b/], ['public.audit_events', /public\.audit_events\b/],
    ["'order.advanced' rows", /'order\.advanced'/], ["'order.taken_over' rows", /'order\.taken_over'/], ['owner_id', /\bowner_id\b/],
    ["'ready'", /'ready'/], ['ready_at', /\bready_at\b/], ['service_day', /\bservice_day\b/]] as const) {
    assert.match(seg, re, `part 8 SQL does not read ${what}`);
  }
  assert.doesNotMatch(seg, /vol-[ab]|:'vol_a'|\$1|-- per-center/, 'part 8 is filtered to one centre (must cover all of dev)');
  assert.equal(ok.status, 0, `clean: want exit 0, got ${ok.status} -- ${shown(ok)}`);
  const t = ok.timing ?? '';
  let prev = t.indexOf('\nreconciliation-7c ');
  assert.ok(prev >= 0, 'no reconciliation-7c line (part 7) to order part 8 after');
  for (const p of P8S) {
    assert.deepEqual(linesOf(ok, `reconciliation-${p} `), [`${R8_LINE[p]}0 mismatches over ${R8_CLEAN_N[p]} ${R8_UNIT[p]} PASS`], `reconciliation-${p} PASS line`);
    const at = t.indexOf(`\nreconciliation-${p} `);
    assert.ok(at > prev, `reconciliation-${p} is not after the previous part 7/8 line (order 7c, 8a … 8e)`);
    prev = at;
  }
  assert.ok(prev < t.indexOf('\nRESULT: '), 'part 8 lines come after the RESULT line');
  assert.ok(R8_LINE['8c'].includes('2 s'), 'the 8c line names the 2 s tolerance');
  assertNoLeak('reconcile11 clean', ok);
});

test('volume-timing.test.sh --full: reconcile11 (part 8): r8a–r8e parsed; a nonzero count → FAIL; missing or garbled line → no usable result FAIL', () => {
  const clean: Record<string, string> = { r8a: 'r8a|0|3', r8b: 'r8b|0|3', r8c: 'r8c|0|5', r8d: 'r8d|0|4', r8e: 'r8e|0|1' };
  const with8 = (o: Record<string, string | null>) => Object.keys(clean).map((k) => (k in o ? o[k] : clean[k])).filter((l) => l !== null).join('\n');
  const cases: Array<[string, string, P8, string, string]> = [
    ['8a: 1 owner with two open orders', with8({ r8a: 'r8a|1|3' }), '8a', '1', '3'],
    ['8b: 2 open orders without an owner', with8({ r8b: 'r8b|2|3' }), '8b', '2', '3'],
    ['8c: 1 skipped earlier queued order', with8({ r8c: 'r8c|1|5' }), '8c', '1', '5'],
    ['8d: 1 served order without ready_at', with8({ r8d: 'r8d|1|4' }), '8d', '1', '4'],
    ['8e: 1 same-owner takeover', with8({ r8e: 'r8e|1|1' }), '8e', '1', '1'],
    ['8a line missing', with8({ r8a: null }), '8a', '', ''],
    ['8b garbled', with8({ r8b: 'r8b|x|y' }), '8b', '', ''],
    ['8c negative', with8({ r8c: 'r8c|-1|5' }), '8c', '', ''],
    ['8d short', with8({ r8d: 'r8d|0' }), '8d', '', ''],
    ['8e extra field', with8({ r8e: 'r8e|0|1|2' }), '8e', '', ''],
    ['8e line under the 8d prefix', with8({ r8e: null, r8d: 'r8d|0|4\nr8d|0|4' }), '8e', '', ''],
  ];
  for (const [label, reconcile11, p, m, n] of cases) {
    const x = runTiming(['--full'], LOCAL_ENV(), { reconcile11 });
    assert.equal(x.status, 1, `reconcile11 ${label}: want exit 1, got ${x.status} -- ${shown(x)}`);
    const line = linesOf(x, `reconciliation-${p} `);
    assert.equal(line.length, 1, `reconcile11 ${label}: want one reconciliation-${p} line, got ${line.length}`);
    if (m) assert.equal(line[0], `${R8_LINE[p]}${m} mismatches over ${n} ${R8_UNIT[p]} FAIL`, `reconcile11 ${label}: FAIL line`);
    else assert.equal(line[0], `${R8_LINE[p]}no usable result FAIL`, `reconcile11 ${label}: not "no usable result FAIL"`);
    assertOnlyGate11(`reconcile11 ${label}`, x, [`reconciliation-${p}`]);
  }
  const none = runTiming(['--full'], LOCAL_ENV(), { reconcile11: '' });
  assert.equal(none.status, 1, `reconcile11 no output: want exit 1, got ${none.status}`);
  for (const p of P8S) {
    assert.deepEqual(linesOf(none, `reconciliation-${p} `), [`${R8_LINE[p]}no usable result FAIL`], `reconcile11 no output: reconciliation-${p}`);
  }
  assertOnlyGate11('reconcile11 no output', none, P8S.map((p) => `reconciliation-${p}`));
});

test('volume-timing.test.sh --full: reconcile05 part 4 (state consistency, AC-5 shapes) accepts ready in the active branch; its line text and the other parts unchanged', () => {
  const r = runTiming(['--full'], LOCAL_ENV());
  const p4 = squash(statementOf(sqlSegment(r.sql, 'reconcile05'), 'r4'));
  assert.notEqual(p4, '', "the part 4 statement (select 'r4|' … ;) was not found");
  assert.match(p4, /in \('queued', ?'preparing', ?'ready', ?'served', ?'completed'\)/, "part 4: an active visit's tea may not be 'ready' (visit_state_check after 11)");
  assert.match(p4, /in \('queued', ?'preparing', ?'ready'\)/, "part 4: an unlocked shake of an active visit may not be 'ready' (visit_state_check after 11)");
  assert.match(p4, /when 'completed' then [\w.]+ = 'completed' and [\w.]+ = 'served'/, 'part 4: the completed branch changed');
  assert.match(p4, /when 'cancelled' then [\w.]+ in \('served', ?'completed', ?'cancelled'\) and [\w.]+ = 'cancelled'/, 'part 4: the cancelled branch changed');
  assert.equal(r.status, 0, `clean: want exit 0, got ${r.status} -- ${shown(r)}`);
  assert.deepEqual(linesOf(r, 'reconciliation-4 '), ['reconciliation-4 (visit and order states, all of dev, read-only): 0 mismatches over 12 visits PASS'], 'part 4 line text changed');
});

test('volume-timing.test.sh --full: T16 build (11): owner-role updates with synthetic owners and ready rows, no queue function; t16|150 unchanged', () => {
  const r = runTiming(['--full'], LOCAL_ENV());
  const segs = sqlSegments06(r.sql, 'T16');
  assert.equal(segs.length, 1, `want one psql step T16, got ${segs.length} -- ${shown(r)}`);
  const seg = segs[0];
  assert.doesNotMatch(seg, /queue_advance_order|queue_start_order|queue_take_over_order/, 'T16 builds its queue through a queue function (11: owner-role updates only)');
  assert.match(seg, /update\s+public\.orders\b/i, 'T16 has no owner-role `update public.orders`');
  assert.match(seg, /'ready'/, "T16 never sets a tea to 'ready' (its build must hold ≥ 1 ready row)");
  assert.match(seg, /owner_id\s*=\s*gen_random_uuid\(\)/i, 'T16 does not give each started tea its own synthetic owner');
  const firstRole = seg.search(/set\s+local\s+role/i);
  const lastUpdate = [...seg.matchAll(/update\s+public\.orders\b/gi)].pop()?.index ?? -1;
  assert.ok(lastUpdate >= 0 && lastUpdate < firstRole, 'T16 updates orders after the first role switch (the build must run as owner)');
  assert.equal(r.status, 0, `T16 fast, queue built: want exit 0, got ${r.status} -- ${shown(r)}`);
  assert.match(r.timing ?? '', /^T16 tv_board \(anon, 150-visit queue, rolled back\): db p95 [0-9.]+ ms \(limit 50 ms\) PASS$/m, 'T16 line text changed');
});

test('volume-timing.test.sh: T12 static: the queue_action_http_time function never sends advance (11: step)', () => {
  const src = fs.readFileSync(timingScript, 'utf8');
  const m = /^queue_action_http_time\(\) \{\n([\s\S]*?)^\}/m.exec(src);
  assert.ok(m, 'queue_action_http_time() not found in volume-timing.test.sh');
  assert.doesNotMatch(m[1], /advance/, 'the T12 function still holds advance');
  assert.match(m[1], /step/, 'the T12 function does not send action step');
  assert.match(m[1], /preparing/, 'the T12 function does not send expectedState preparing');
});

test('volume-timing.test.sh --full: part 8 added: earlier gates unchanged (curl 92, 40, 20, 2 sign-ins, one reconciliation line); refused targets and a short seed run no reconcile11', () => {
  const r = runTiming(['--full'], LOCAL_ENV());
  assert.equal(r.status, 0, `all fast and clean: want exit 0, got ${r.status} -- ${shown(r)}`);
  assert.match(r.timing ?? '', /RESULT: PASS/, 'timing.txt lacks RESULT: PASS');
  for (const p of GATES11) {
    assert.equal(linesOf(r, `${p} `).filter((l) => / PASS$/.test(l)).length, 1, `want one ${p} PASS line`);
  }
  assert.equal(r.curlCalls.length, 2 + 50 + 20 + 20, `03/04 curl calls changed: ${r.curlCalls.length}`);
  assert.equal(r.log05.filter((l) => l.startsWith('curl call ')).length, 40, 'want exactly 20 queue-action + 20 staff_queue calls');
  assert.equal(calls06(r), 20, `want exactly 20 tv_board calls, got ${calls06(r)}`);
  assert.equal(r.curlCalls.filter((c) => c.endsWith('pin-login')).length, 2, 'part 8 signs in (want exactly the 2 existing pin-login calls)');
  assert.equal(linesOf(r, 'reconciliation ').length, 1, 'part 1 keeps exactly one 04 `reconciliation …` line');
  for (const s of ['T1', 'T2', 'T3', 'T4', 'T5', 'T7', 'T8menu', 'T10', 'T11', 'T16', 'reconcile', 'reconcile05', 'reconcile07', 'reconcile_guest']) {
    assert.doesNotMatch(sqlSegment(r.sql, s), /'order\.taken_over'|interval\s+'2 seconds'/, `${s} SQL holds part 8 statements`);
  }
  assertNoLeak('all gates with part 8', r);
  for (const [label, db, api] of [['refused DB', DB_OTHER_T, API_LOCAL], ['look-alike DB', DB_LOOKALIKE_T, API_LOCAL], ['refs differ', DB_DEV_POOLER_T, API_LOCAL]] as const) {
    const x = runTiming(['--full'], { DEV_DB_URL: db, SUPABASE_URL: api });
    assert.equal(x.status, 3, `${label}: want exit 3, got ${x.status} -- ${shown(x)}`);
    assert.equal(x.psqlCalls, 0, `${label}: a psql call before refusing`);
  }
  const short = runTiming(['--full'], LOCAL_ENV(), { counts: `49999|2000|2|${VOL_A}|${HEAVY}|${T6_MID}` });
  assert.equal(sqlSegment(short.sql, 'reconcile11'), '', 'reconcile11 ran although the counts check failed (short seed)');
});

test('volume-timing.test.sh --self-test: 11 A10 verdict header (AC-27/AC-28), still no connection', () => {
  const r = runTiming(['--self-test'], {});
  assert.equal(r.status, 0, `--self-test: want exit 0, got ${r.status} -- ${shown(r)}`);
  assert.match(r.stdout, /^# self-test verdict \(11 A10, AC-27\/AC-28\): \S.*$/m, '--self-test has no 11 A10 verdict header');
  assert.match(r.stdout, /^# self-test verdict \(07-B, AC-B11\): /m, '--self-test lost the 07-B verdict header');
  assert.match(r.stdout, /volume-timing self-test: all cases pass/, '--self-test summary missing');
  assert.equal(r.psqlCalls + r.curlCalls.length, 0, '--self-test made a psql or curl call');
});
