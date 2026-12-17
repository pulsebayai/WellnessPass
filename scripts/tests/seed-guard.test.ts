import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const script = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'seed-fixtures.ts');
const run = (url: string) =>
  spawnSync('node', [script], { encoding: 'utf8', env: { ...process.env, SUPABASE_URL: url, SUPABASE_SERVICE_ROLE_KEY: 'x', FIXTURE_PIN: '482915' } });

test('refuses a production / unknown project ref', () => {
  const r = run('https://rryzbijeosprdxpscxsx.supabase.co');
  assert.equal(r.status, 3);
  assert.match(r.stderr, /refusing to seed/i);
});

test('refuses when FIXTURE_PIN is missing', () => {
  const r = spawnSync('node', [script], { encoding: 'utf8', env: { ...process.env, SUPABASE_URL: 'http://127.0.0.1:54321', SUPABASE_SERVICE_ROLE_KEY: 'x', FIXTURE_PIN: '' } });
  assert.equal(r.status, 2);
});

// ---- maint pre-staging S1 (plan §2.3): seed-fixtures.ts calls the guard with --fixtures, so a STAGING_REFS ref is
// accepted for fixture seeding only. Mechanism: __fixtures__/staging-mirror.ts (temp mirror of scripts/ whose
// assert-dev-ref.sh copy lists FAKE_STAGING_REF). "Passes the guard" = exit 2 on the missing FIXTURE_PIN (the next
// check), never 3, and no network call (__fixtures__/no-network.mjs).
import fs from 'node:fs';
import os from 'node:os';
import { FAKE_STAGING_REF, makeStagingMirror } from './__fixtures__/staging-mirror.ts';

const noNetwork = path.join(path.dirname(fileURLToPath(import.meta.url)), '__fixtures__', 'no-network.mjs');
function runSeed(scriptPath: string, url: string, pinValue: string) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wp-seed-guard-'));
  const marker = path.join(dir, 'network.log');
  try {
    const r = spawnSync('node', ['--import', noNetwork, scriptPath], {
      encoding: 'utf8',
      timeout: 15_000,
      env: { ...process.env, SUPABASE_URL: url, SUPABASE_SERVICE_ROLE_KEY: 'x', FIXTURE_PIN: pinValue, NO_NETWORK_MARKER: marker },
    });
    assert.equal(r.error, undefined, `spawn failed or timed out: ${r.error?.message}`);
    return { ...r, network: fs.existsSync(marker) ? fs.readFileSync(marker, 'utf8') : '' };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('S1: a STAGING_REFS ref passes the seed-fixtures guard (exit 2 on missing FIXTURE_PIN, not 3), no network', () => {
  const m = makeStagingMirror();
  try {
    const mirrored = path.join(m.scripts, 'seed-fixtures.ts');
    for (const url of [`https://${FAKE_STAGING_REF}.supabase.co`, `https://${FAKE_STAGING_REF}.supabase.co/`, FAKE_STAGING_REF]) {
      const r = runSeed(mirrored, url, '');
      assert.doesNotMatch(r.stderr, /ERR_MODULE_NOT_FOUND|Cannot find module/, `${url}: mirror broken (stderr: ${r.stderr})`);
      assert.equal(r.status, 2, `${url}: want 2 (guard passed, FIXTURE_PIN missing), got ${r.status} (stderr: ${r.stderr})`);
      assert.doesNotMatch(r.stderr, /refusing to seed/i, `${url}: guard refused`);
      assert.equal(r.network, '', `${url}: made a network call:\n${r.network}`);
    }
  } finally {
    m.cleanup();
  }
});

test('S1: in the same mirror, prod-like and look-alike targets are still refused (exit 3), no network', () => {
  const m = makeStagingMirror();
  try {
    const mirrored = path.join(m.scripts, 'seed-fixtures.ts');
    for (const url of [
      'https://rryzbijeosprdxpscxsx.supabase.co',
      `https://${FAKE_STAGING_REF}.supabase.co.evil.com`,
      `https://${FAKE_STAGING_REF}.supabase.co@evil.com`,
      `http://${FAKE_STAGING_REF}.supabase.co`,
    ]) {
      const r = runSeed(mirrored, url, '482915');
      assert.equal(r.status, 3, `${url}: want 3, got ${r.status} (stderr: ${r.stderr})`);
      assert.match(r.stderr, /refusing to seed/i, `${url}: no refusal text`);
      assert.equal(r.network, '', `${url}: made a network call:\n${r.network}`);
    }
  } finally {
    m.cleanup();
  }
});

test('S1: without the mirror (real allow-list), the fake staging ref is refused (exit 3)', () => {
  const r = runSeed(script, `https://${FAKE_STAGING_REF}.supabase.co`, '482915');
  assert.equal(r.status, 3, `got ${r.status} (stderr: ${r.stderr})`);
  assert.match(r.stderr, /refusing to seed/i);
  assert.equal(r.network, '');
});
