// 02 step 33 (owner decision 2): argument and environment guards of scripts/bootstrap-platform-admin.ts.
// No database: every case must refuse before any network call. Proof of "no network": the script runs under
// __fixtures__/no-network.mjs (node --import), which records every fetch / socket connect in a marker file and
// throws; each case asserts the marker file stays empty, and a 15 s timeout catches a hang.
// The DB-dependent guard ("refuses when an active platform admin exists") is in
// supabase/tests/functions/bootstrap-platform-admin.test.ts (local stack, CI functions job).
// Test data: +91 90000 5xxxx phone, "E2E Tmp" name (docs/test-data.md); no real refs except the dev ref.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const here = path.dirname(fileURLToPath(import.meta.url));
const script = path.join(here, '..', 'bootstrap-platform-admin.ts');
const noNetwork = path.join(here, '__fixtures__', 'no-network.mjs');

const PHONE = '+919000051234';
const NAME = 'E2E Tmp Bootstrap';
const LOCAL_URL = 'http://127.0.0.1:54321';
const PROD_LIKE_REF = 'rryzbijeosprdxpscxsx'; // not an approved non-production ref → treated as production
const PROD_LIKE_URL = `https://${PROD_LIKE_REF}.supabase.co`;

type Run = { status: number | null; stdout: string; stderr: string; network: string };

function run(args: string[], url: string): Run {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wp-bootstrap-guard-'));
  const marker = path.join(dir, 'network.log');
  try {
    const r = spawnSync('node', ['--import', noNetwork, script, ...args], {
      encoding: 'utf8',
      timeout: 15_000,
      env: { ...process.env, SUPABASE_URL: url, SUPABASE_SERVICE_ROLE_KEY: 'x', NO_NETWORK_MARKER: marker },
    });
    assert.equal(r.error, undefined, `spawn failed or timed out: ${r.error?.message}`);
    const network = fs.existsSync(marker) ? fs.readFileSync(marker, 'utf8') : '';
    return { status: r.status, stdout: r.stdout, stderr: r.stderr, network };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/** A six-digit run not embedded in a longer number (the shape of a temporary PIN). */
const PIN_SHAPE = /(?<!\d)\d{6}(?!\d)/;

function assertNoPin(r: Run, label: string) {
  assert.doesNotMatch(r.stdout, PIN_SHAPE, `${label}: stdout holds a 6-digit PIN-shaped value`);
  assert.doesNotMatch(r.stderr, PIN_SHAPE, `${label}: stderr holds a 6-digit PIN-shaped value`);
  assert.doesNotMatch(`${r.stdout}\n${r.stderr}`, /temporary pin/i, `${label}: output mentions a temporary PIN`);
}

const REFUSALS: Array<{ label: string; args: string[]; url: string }> = [
  { label: 'no --phone', args: ['--name', NAME], url: LOCAL_URL },
  { label: 'no --name', args: ['--phone', PHONE], url: LOCAL_URL },
  { label: 'no arguments', args: [], url: LOCAL_URL },
  { label: 'prod-like URL, no --confirm-env', args: ['--phone', PHONE, '--name', NAME], url: PROD_LIKE_URL },
  { label: 'prod-like URL, other ref', args: ['--phone', PHONE, '--name', NAME, '--confirm-env=ywubiirafqprhipoihak'], url: PROD_LIKE_URL },
];

test('refuses without --phone or --name: exit 1, usage on stderr, no network call', () => {
  for (const c of REFUSALS.slice(0, 3)) {
    const r = run(c.args, c.url);
    assert.equal(r.status, 1, `${c.label}: exit code (stderr: ${r.stderr})`);
    assert.match(r.stderr, /usage/i, `${c.label}: stderr has no usage text`);
    assert.match(r.stderr, /--phone/, `${c.label}: usage does not name --phone`);
    assert.match(r.stderr, /--name/, `${c.label}: usage does not name --name`);
    assert.equal(r.network, '', `${c.label}: made a network call`);
  }
});

test('refuses a non-local, non-dev SUPABASE_URL without --confirm-env=<ref>, before any network call', () => {
  for (const c of REFUSALS.slice(3)) {
    const r = run(c.args, c.url);
    assert.notEqual(r.status, 0, `${c.label}: exited 0`);
    assert.notEqual(r.status, null, `${c.label}: killed by a signal`);
    assert.match(r.stderr, /--confirm-env/, `${c.label}: stderr does not name --confirm-env`);
    assert.match(r.stderr, new RegExp(PROD_LIKE_REF), `${c.label}: stderr does not name the target ref`);
    assert.doesNotMatch(r.stderr, /ERR_MODULE_NOT_FOUND|Cannot find module/, `${c.label}: script missing`);
    assert.equal(r.network, '', `${c.label}: made a network call before refusing:\n${r.network}`);
  }
});

test('never prints a PIN on refusal', () => {
  for (const c of REFUSALS) {
    const r = run(c.args, c.url);
    assert.notEqual(r.status, 0, `${c.label}: exited 0`);
    assert.doesNotMatch(r.stderr, /ERR_MODULE_NOT_FOUND|Cannot find module/, `${c.label}: script missing`);
    assertNoPin(r, c.label);
  }
});
