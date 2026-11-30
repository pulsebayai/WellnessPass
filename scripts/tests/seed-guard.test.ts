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
