// 08-A ops-config, plan step A1, session A (spec-08a.md Test strategy §1, T-A8; plan L-5 author ≠ checker):
// unit cases for the test-path helper `apps/web/e2e/test-utils/local-sql.ts`, which runs `psql` against the constant
// local stack URL. The guard must refuse, before any spawn, unless SUPABASE_URL is `http://127.0.0.1:<port>` or
// `http://localhost:<port>` and WP_BASE_URL is unset or matches `^http://localhost(:\d{1,5})?(/|$)` (R2 N-3; was a prefix
// check; playwright.config.ts `local`).
// `isLocalStack()` exports the same check. On refusal nothing is spawned and nothing is printed.
//
// Loading (tv-board-logic.test.ts precedent): the helper is loaded with a NON-literal specifier and a local type, so
// `typecheck` stays green before session B writes it (`@/e2e/test-utils/local-sql` = `../e2e/test-utils/local-sql`). Every test calls `load()` itself, so before session B each test
// fails on its own with Vitest's missing-module error naming `local-sql`.
//
// `node:child_process` is module-mocked: no test ever starts a process. Hosted-looking URLs are fixtures only
// (20-char fake ref), never a real project.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { execFileSync } = vi.hoisted(() => ({ execFileSync: vi.fn() }));
vi.mock('node:child_process', () => ({ execFileSync, default: { execFileSync } }));

// ---- local copy of the helper's contract (plan-08a.md A1 session B; never imported) ----
type LocalSqlModule = {
  isLocalStack(): boolean;
  localSql(sql: string): string;
};
// `@/` alias (vitest.config.ts) = apps/web, i.e. `../e2e/test-utils/local-sql` from this file. A bare relative
// non-literal specifier is resolved from the project root by Vite, not from this file, so the alias is required.
const LOCAL_SQL_MODULE: string = '@/e2e/test-utils/local-sql';
async function load(): Promise<LocalSqlModule> {
  return (await import(/* @vite-ignore */ LOCAL_SQL_MODULE)) as LocalSqlModule;
}

const LOCAL_DB_URL = 'postgresql://postgres:postgres@127.0.0.1:54322/postgres';
const HOSTED_SUPABASE_URL = 'https://abcdefghijklmnopqrst.supabase.co';
const REFUSED = /local-sql: refused \(not a local stack\)/;
const SQL = 'select 1';
const ENV_KEYS = ['SUPABASE_URL', 'WP_BASE_URL'] as const;

let saved: Record<string, string | undefined> = {};
let spies: ReturnType<typeof vi.spyOn>[] = [];

function setEnv(env: { SUPABASE_URL?: string; WP_BASE_URL?: string }): void {
  for (const k of ENV_KEYS) {
    const v = env[k];
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
}

function expectNothingPrinted(): void {
  for (const s of spies) expect(s).not.toHaveBeenCalled();
}

beforeEach(() => {
  vi.resetModules();
  vi.clearAllMocks();
  saved = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
  spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((m) =>
    vi.spyOn(console, m).mockImplementation(() => undefined),
  );
});

afterEach(() => {
  for (const k of ENV_KEYS) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
  for (const s of spies) s.mockRestore();
});

describe('local-sql guard: refusals (throw before any spawn, print nothing)', () => {
  const refusals: { name: string; env: { SUPABASE_URL?: string; WP_BASE_URL?: string } }[] = [
    { name: 'hosted SUPABASE_URL', env: { SUPABASE_URL: HOSTED_SUPABASE_URL } },
    {
      name: 'WP_BASE_URL=https://… with a local SUPABASE_URL',
      env: { SUPABASE_URL: 'http://127.0.0.1:54321', WP_BASE_URL: 'https://wellnesspass-dev.vercel.app' },
    },
    { name: 'look-alike http://127.0.0.1.evil.test:54321', env: { SUPABASE_URL: 'http://127.0.0.1.evil.test:54321' } },
    { name: 'SUPABASE_URL unset', env: {} },
    { name: 'https scheme on a loopback host', env: { SUPABASE_URL: 'https://127.0.0.1:54321' } },
    // R2 N-3 (reviewer): a prefix check on WP_BASE_URL let a look-alike host through; the check is anchored
    // `^http://localhost(:\d{1,5})?(/|$)`.
    {
      name: 'look-alike WP_BASE_URL=http://localhost.example.com with a local SUPABASE_URL (N-3)',
      env: { SUPABASE_URL: 'http://127.0.0.1:54321', WP_BASE_URL: 'http://localhost.example.com' },
    },
  ];

  for (const r of refusals) {
    it(`local-sql guard: ${r.name} → localSql throws, isLocalStack() false, execFileSync never called`, async () => {
      setEnv(r.env);
      const mod = await load();
      expect(mod.isLocalStack()).toBe(false);
      expect(() => mod.localSql(SQL)).toThrow(REFUSED);
      expect(execFileSync).not.toHaveBeenCalled();
      expectNothingPrinted();
    });
  }
});

describe('local-sql guard: local stack accepted', () => {
  it('local-sql guard: http://localhost:54321 + WP_BASE_URL unset → isLocalStack() true', async () => {
    setEnv({ SUPABASE_URL: 'http://localhost:54321' });
    const mod = await load();
    expect(mod.isLocalStack()).toBe(true);
    expect(execFileSync).not.toHaveBeenCalled();
    expectNothingPrinted();
  });

  it('local-sql guard: http://127.0.0.1:54321 + WP_BASE_URL=http://localhost:3000 → isLocalStack() true', async () => {
    setEnv({ SUPABASE_URL: 'http://127.0.0.1:54321', WP_BASE_URL: 'http://localhost:3000' });
    const mod = await load();
    expect(mod.isLocalStack()).toBe(true);
  });

  it('local-sql guard: accepted call runs psql with the constant URL, no shell, returns stdout, prints nothing', async () => {
    setEnv({ SUPABASE_URL: 'http://127.0.0.1:54321' });
    execFileSync.mockReturnValue('row-value-not-to-print\n');
    const mod = await load();
    const out = mod.localSql(SQL);
    expect(out).toBe('row-value-not-to-print\n');
    expect(execFileSync).toHaveBeenCalledTimes(1);
    const [cmd, args, opts] = execFileSync.mock.calls[0] as [string, string[], Record<string, unknown> | undefined];
    expect(cmd).toBe('psql');
    expect(args).toEqual([LOCAL_DB_URL, '-X', '-A', '-t', '-v', 'ON_ERROR_STOP=1', '-c', SQL]);
    expect(opts?.shell).toBeFalsy();
    expectNothingPrinted();
  });
});
