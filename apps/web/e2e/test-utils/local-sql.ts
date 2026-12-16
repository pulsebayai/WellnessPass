// 08-A ops-config, plan step A1, session B (spec-08a.md Test strategy §1, T-A8; plan L-5 author ≠ checker).
// TEST-ONLY, LOCAL-ONLY helper: runs one SQL statement with `psql` against the ephemeral local Supabase stack.
// - The database URL is a constant literal (the local stack's default), never read from the environment.
// - The guard runs before any spawn: it refuses unless SUPABASE_URL is exactly `http://127.0.0.1:<port>` or
//   `http://localhost:<port>` (optional trailing slash, anchored, so look-alike hosts fail) and WP_BASE_URL is unset
//   or is `http://localhost[:<port>]` followed by `/` or the end (anchored, R2 N-3, so `http://localhost.example.com`
//   fails; playwright.config.ts `local`). Hosted targets are never reached.
// - `execFileSync` with an argument array (no shell); stdout is returned to the caller and never logged here.
// Guard cases: apps/web/lib/local-sql-guard.test.ts.
import { execFileSync } from 'node:child_process';

const LOCAL_DB_URL = 'postgresql://postgres:postgres@127.0.0.1:54322/postgres';
const LOCAL_SUPABASE_URL = /^http:\/\/(?:127\.0\.0\.1|localhost):\d{1,5}\/?$/;
const LOCAL_BASE_URL = /^http:\/\/localhost(?::\d{1,5})?(?:\/|$)/;

export function isLocalStack(): boolean {
  const supabaseUrl = process.env.SUPABASE_URL;
  if (supabaseUrl === undefined || !LOCAL_SUPABASE_URL.test(supabaseUrl)) return false;
  const baseUrl = process.env.WP_BASE_URL;
  return baseUrl === undefined || LOCAL_BASE_URL.test(baseUrl);
}

export function localSql(sql: string): string {
  if (!isLocalStack()) throw new Error('local-sql: refused (not a local stack)');
  return execFileSync('psql', [LOCAL_DB_URL, '-X', '-A', '-t', '-v', 'ON_ERROR_STOP=1', '-c', sql], {
    encoding: 'utf8',
  });
}
