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
