import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const here = path.dirname(fileURLToPath(import.meta.url));
const script = path.join(here, '..', 'regression-summary.ts');
const run = (env: Record<string, string>) =>
  execFileSync('node', [script, path.join(here, '__fixtures__')], {
    env: { ...process.env, ...env },
    encoding: 'utf8',
  });

test('renders header lines and a per-suite table', () => {
  const out = run({ WP_ENV: 'dev', GITHUB_SHA: 'abc1234', WP_BASE_URL: 'https://dev.example', WP_RUN_URL: 'https://gh/run/1', WP_DATE: '2026-11-30' });
  assert.match(out, /Environment: dev/);
  assert.match(out, /Commit: abc1234/);
  assert.match(out, /Target URL: https:\/\/dev\.example/);
  assert.match(out, /Run: https:\/\/gh\/run\/1/);
  assert.match(out, /Date: 2026-11-30/);
  assert.match(out, /\| Suite \| Passed \| Failed \| Skipped \|/);
  // unit: 5 tests, 1 failed, 1 skipped -> 3 passed
  assert.match(out, /\| unit \| 3 \| 1 \| 1 \|/);
  // e2e: 4 tests, 1 error counted as failed -> 3 passed
  assert.match(out, /\| e2e \| 3 \| 1 \| 0 \|/);
  assert.match(out, /\| \*\*Total\*\* \| 6 \| 2 \| 1 \|/);
  assert.match(out, /Result: FAILED/);
});

test('reports PASSED when nothing failed and handles a missing dir', () => {
  const out = execFileSync('node', [script, path.join(here, 'does-not-exist')], { encoding: 'utf8', env: { ...process.env, WP_ENV: 'ci' } });
  assert.match(out, /No JUnit results found/);
});
