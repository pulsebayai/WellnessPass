// maint/centers-list-paging — the platform admin's centers list must not stop at PostgREST max_rows (1000).
// Cause [Likely]: `loadCenters()` ran one unranged `centers` select, so on hosted dev (test centers accumulate, D-25:
// never deleted) the newest centers were cut and dev regression `centers.spec.ts:197`/`:259` failed (runs 47737156518,
// 47737679224). Fix contract for the builder: `apps/web/lib/centers-query.ts` exports
//   `CENTERS_PAGE_SIZE` (= POSTGREST_MAX_ROWS, 1000) and `loadCenters(): Promise<CenterRow[] | null>`,
// which orders in SQL (is_active desc, name, id), pages with `.range(from, from + 999)` until a short page, and returns
// null (the "couldn't load" card) if any page fails, never a partial list. `CentersTable.tsx` uses that loader.
// `supabaseServer` is mocked; no network. Fixture-style ids and names only.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('next/headers', () => ({
  cookies: vi.fn(async () => ({ get: vi.fn(), getAll: vi.fn(() => []), has: vi.fn(() => false), set: vi.fn(), delete: vi.fn() })),
  headers: vi.fn(async () => new Headers()),
}));

vi.mock('@/lib/supabase-server', () => ({
  SUPABASE_URL: 'http://127.0.0.1:54321',
  SUPABASE_ANON_KEY: 'anon-key-for-tests',
  supabaseServer: vi.fn(),
  supabaseWithToken: vi.fn(),
  consoleAdmin: vi.fn(),
}));

import { supabaseServer } from '@/lib/supabase-server';

// Loaded with a non-literal specifier and a local type, so this file type-checks (and `next build` passes) before the
// module exists; at runtime a missing module fails the file with "Cannot find module" (same pattern as
// member-roster-query.test.ts).
type CenterRow = { id: string; slug: string; name: string; location: string | null; timezone: string; is_active: boolean; created_at: string };
type CentersModule = { CENTERS_PAGE_SIZE: number; loadCenters(): Promise<CenterRow[] | null> };
const CENTERS_MODULE: string = '@/lib/centers-query';
const { CENTERS_PAGE_SIZE, loadCenters } = (await import(/* @vite-ignore */ CENTERS_MODULE)) as CentersModule;

type Call = { method: string; args: unknown[] };
type Reply = { data: CenterRow[] | null; error: { message: string } | null };

/** One PostgREST request as the loader built it: every builder call in order. */
let requests: { table: string; calls: Call[] }[] = [];

/** A fake client whose n-th request (awaited builder) resolves to replies[n]. */
function fakeClient(replies: Reply[]) {
  requests = [];
  return {
    from(table: string) {
      const req = { table, calls: [] as Call[] };
      const index = requests.length;
      requests.push(req);
      const builder: Record<string, unknown> = {};
      for (const method of ['select', 'order', 'range', 'limit', 'eq', 'neq', 'in', 'is']) {
        builder[method] = (...args: unknown[]) => {
          req.calls.push({ method, args });
          return builder;
        };
      }
      builder.then = (resolve: (r: Reply) => unknown, reject: (e: unknown) => unknown) => {
        const reply = replies[index];
        if (!reply) return Promise.reject(new Error(`unexpected request #${index + 1}`)).then(resolve, reject);
        return Promise.resolve(reply).then(resolve, reject);
      };
      return builder;
    },
  };
}

function rows(n: number, prefix: string, active = true): CenterRow[] {
  return Array.from({ length: n }, (_, i) => ({
    id: `10000000-0000-4000-8000-${(prefix.charCodeAt(0) * 100000 + i).toString(16).padStart(12, '0')}`,
    slug: `${prefix.toLowerCase()}-${i}`,
    name: `E2E Tmp ${prefix} ${String(i).padStart(4, '0')}`,
    location: null,
    timezone: 'Asia/Kolkata',
    is_active: active,
    created_at: '2026-12-01T00:00:00Z',
  }));
}

const ranges = () => requests.map((r) => r.calls.filter((c) => c.method === 'range').map((c) => c.args));

beforeEach(() => {
  vi.mocked(supabaseServer).mockReset();
});

function use(replies: Reply[]) {
  vi.mocked(supabaseServer).mockResolvedValue(fakeClient(replies) as never);
}

describe('loadCenters pages past PostgREST max_rows (centers list, spec UX §3a)', () => {
  it('page size is the PostgREST max_rows (1000)', () => {
    expect(CENTERS_PAGE_SIZE).toBe(1000);
  });

  it('a full page of 1000 then a short page: fetches ranges 0–999 and 1000–1999 and concatenates in order', async () => {
    const page1 = [...rows(990, 'A', true), ...rows(10, 'B', false)];
    const page2 = rows(3, 'C', false);
    use([
      { data: page1, error: null },
      { data: page2, error: null },
    ]);
    const result = await loadCenters();
    expect(requests).toHaveLength(2);
    expect(requests.every((r) => r.table === 'centers')).toBe(true);
    expect(ranges()).toEqual([[[0, 999]], [[1000, 1999]]]);
    expect(result).toEqual([...page1, ...page2]);
  });

  it('a full page then an empty page: stops after the empty page, returns the 1000 rows', async () => {
    const page1 = rows(1000, 'A');
    use([
      { data: page1, error: null },
      { data: [], error: null },
    ]);
    const result = await loadCenters();
    expect(ranges()).toEqual([[[0, 999]], [[1000, 1999]]]);
    expect(result).toEqual(page1);
  });

  it('one short page: exactly one request (range 0–999)', async () => {
    const page1 = rows(5, 'A');
    use([{ data: page1, error: null }]);
    const result = await loadCenters();
    expect(requests).toHaveLength(1);
    expect(ranges()).toEqual([[[0, 999]]]);
    expect(result).toEqual(page1);
  });

  it('an error on a later page returns null (the "couldn\'t load" card), never a partial list', async () => {
    use([
      { data: rows(1000, 'A'), error: null },
      { data: null, error: { message: 'boom' } },
    ]);
    expect(await loadCenters()).toBeNull();
  });

  it('an error on the first page returns null', async () => {
    use([{ data: null, error: { message: 'boom' } }]);
    expect(await loadCenters()).toBeNull();
  });

  it('every page orders in SQL: is_active desc, then name, then id (stable across pages)', async () => {
    use([
      { data: rows(1000, 'A'), error: null },
      { data: rows(1, 'B'), error: null },
    ]);
    await loadCenters();
    expect(requests).toHaveLength(2);
    for (const req of requests) {
      const orders = req.calls.filter((c) => c.method === 'order');
      expect(orders.map((c) => c.args[0])).toEqual(['is_active', 'name', 'id']);
      expect(orders[0]!.args[1]).toMatchObject({ ascending: false });
      for (const o of orders.slice(1)) {
        expect((o.args[1] as { ascending?: boolean } | undefined)?.ascending ?? true).toBe(true);
      }
      const select = req.calls.find((c) => c.method === 'select');
      const cols = String(select?.args[0] ?? '')
        .split(',')
        .map((s) => s.trim())
        .sort();
      expect(cols).toEqual(['created_at', 'id', 'is_active', 'location', 'name', 'slug', 'timezone']);
    }
  });
});

describe('the centers page uses the paged loader', () => {
  it('CentersTable.tsx imports loadCenters from @/lib/centers-query and runs no centers query of its own', () => {
    const src = readFileSync(fileURLToPath(new URL('../components/console/CentersTable.tsx', import.meta.url)), 'utf8');
    expect(src).toMatch(/import\s*\{[^}]*\bloadCenters\b[^}]*\}\s*from\s*'@\/lib\/centers-query'/);
    expect(src.includes(".from('centers')")).toBe(false);
  });
});
