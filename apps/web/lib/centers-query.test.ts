// maint/centers-list-paging — the platform admin's centers list must not stop at PostgREST max_rows (1000).
// Cause [Likely]: `loadCenters()` ran one unranged `centers` select, so on hosted dev (test centers accumulate, D-25:
// never deleted) the newest centers were cut and dev regression `centers.spec.ts:197`/`:259` failed (runs 47737156518,
// 47737679224).
// Contract v2 (verifier finding on dee47f0, owner 7 Dec "fix first, then merge"): offset paging over
// `is_active desc, name, id` can repeat or skip a row at a page boundary when a center is created, deactivated or
// reactivated between page requests (parallel e2e workers on hosted dev). So `apps/web/lib/centers-query.ts` exports
//   `CENTERS_PAGE_SIZE` (= POSTGREST_MAX_ROWS, 1000) and `loadCenters(): Promise<CenterRow[] | null>`, which
// - pages by keyset on the immutable `id` only: every page `.select(<7 columns>).order('id')` (ascending) `.limit(1000)`;
//   the first page has no filter, every later page `.gt('id', <id of the last row of the previous page>)`; no `.range`;
// - stops on a short page (< 1000 rows, including an empty page);
// - returns null (the "couldn't load" card) if any page has an error or null data, never a partial list;
// - returns each id at most once;
// - sorts in JS: active first, then `name` by plain UTF-16 code-unit comparison (`a < b`, NOT localeCompare, so the
//   order is deterministic across runtimes/locales), then `id` (same comparison) as the tie-break.
// `CentersTable.tsx` uses that loader. `supabaseServer` is mocked; no network. Fixture-style ids and names only.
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
      for (const method of ['select', 'order', 'range', 'limit', 'gt', 'gte', 'lt', 'eq', 'neq', 'in', 'is', 'filter']) {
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

const callsOf = (method: string) => requests.map((r) => r.calls.filter((c) => c.method === method).map((c) => c.args));
const lastId = (page: CenterRow[]) => page[page.length - 1]!.id;

/** The expected final order: active first, then name, then id, by plain code-unit comparison. */
function expectedOrder(list: CenterRow[]): CenterRow[] {
  const cmp = (x: string, y: string) => (x < y ? -1 : x > y ? 1 : 0);
  return [...list].sort((x, y) => Number(y.is_active) - Number(x.is_active) || cmp(x.name, y.name) || cmp(x.id, y.id));
}

beforeEach(() => {
  vi.mocked(supabaseServer).mockReset();
});

function use(replies: Reply[]) {
  vi.mocked(supabaseServer).mockResolvedValue(fakeClient(replies) as never);
}

describe('loadCenters pages past PostgREST max_rows by keyset on id (centers list, spec UX §3a)', () => {
  it('page size is the PostgREST max_rows (1000)', () => {
    expect(CENTERS_PAGE_SIZE).toBe(1000);
  });

  it('(a) every page selects the same columns, orders by id ascending only, limit 1000, no range; later pages gt(id, last id of previous page)', async () => {
    const page1 = rows(1000, 'A');
    const page2 = rows(1000, 'B');
    const page3 = rows(2, 'C');
    use([
      { data: page1, error: null },
      { data: page2, error: null },
      { data: page3, error: null },
    ]);
    await loadCenters();
    expect(requests).toHaveLength(3);
    expect(requests.every((r) => r.table === 'centers')).toBe(true);
    for (const req of requests) {
      const select = req.calls.filter((c) => c.method === 'select');
      expect(select).toHaveLength(1);
      const cols = String(select[0]!.args[0] ?? '')
        .split(',')
        .map((s) => s.trim())
        .sort();
      expect(cols).toEqual(['created_at', 'id', 'is_active', 'location', 'name', 'slug', 'timezone']);
      const orders = req.calls.filter((c) => c.method === 'order');
      expect(orders).toHaveLength(1);
      expect(orders[0]!.args[0]).toBe('id');
      expect((orders[0]!.args[1] as { ascending?: boolean } | undefined)?.ascending ?? true).toBe(true);
    }
    expect(callsOf('limit')).toEqual([[[1000]], [[1000]], [[1000]]]);
    expect(callsOf('range')).toEqual([[], [], []]);
    expect(callsOf('gt')).toEqual([[], [['id', lastId(page1)]], [['id', lastId(page2)]]]);
    // No other filter narrows a page (RLS decides visibility).
    for (const m of ['gte', 'lt', 'eq', 'neq', 'in', 'is', 'filter']) expect(callsOf(m)).toEqual([[], [], []]);
  });

  it('(b) a full page of 1000 then a short page: exactly two requests, rows joined', async () => {
    const page1 = rows(1000, 'A');
    const page2 = rows(3, 'C');
    use([
      { data: page1, error: null },
      { data: page2, error: null },
    ]);
    const result = await loadCenters();
    expect(requests).toHaveLength(2);
    expect(result).not.toBeNull();
    expect(result).toHaveLength(1003);
    expect(new Set(result!.map((r) => r.id))).toEqual(new Set([...page1, ...page2].map((r) => r.id)));
  });

  it('(b) a full page then an empty page: stops after the empty page, returns the 1000 rows', async () => {
    const page1 = rows(1000, 'A');
    use([
      { data: page1, error: null },
      { data: [], error: null },
    ]);
    const result = await loadCenters();
    expect(requests).toHaveLength(2);
    expect(result).toEqual(expectedOrder(page1));
  });

  it('(b) one short page: exactly one request, no gt', async () => {
    const page1 = rows(5, 'A');
    use([{ data: page1, error: null }]);
    const result = await loadCenters();
    expect(requests).toHaveLength(1);
    expect(callsOf('gt')).toEqual([[]]);
    expect(result).toEqual(expectedOrder(page1));
  });

  it('(c) final order is active first, then name, then id, though pages arrive in id order with mixed active states', async () => {
    // Pages are in id order (as the server returns them); active state and names are interleaved across both pages.
    const page1 = rows(1000, 'A').map((r, i) => ({
      ...r,
      is_active: i % 3 !== 0,
      name: `E2E Tmp ${String((i * 7919) % 1000).padStart(4, '0')}`,
    }));
    const page2 = rows(4, 'B').map((r, i) => ({ ...r, is_active: i % 2 === 0, name: 'E2E Tmp 0000' }));
    use([
      { data: page1, error: null },
      { data: page2, error: null },
    ]);
    const result = await loadCenters();
    expect(result).not.toBeNull();
    const all = [...page1, ...page2];
    expect(result!.map((r) => r.id)).toEqual(expectedOrder(all).map((r) => r.id));
    // Spot checks of the rule itself, independent of the helper above.
    const firstInactive = result!.findIndex((r) => !r.is_active);
    expect(result!.slice(0, firstInactive).every((r) => r.is_active)).toBe(true);
    expect(result!.slice(firstInactive).every((r) => !r.is_active)).toBe(true);
    // Same name and same active state → id ascending (tie-break).
    const ties = result!.filter((r) => r.is_active && r.name === 'E2E Tmp 0000').map((r) => r.id);
    expect(ties.length).toBeGreaterThan(1);
    expect(ties).toEqual([...ties].sort());
  });

  it('(c) names compare by plain code units, not locale: "E2E Tmp Z" sorts before "E2E Tmp a"', async () => {
    const base = rows(3, 'A');
    const page = [
      { ...base[0]!, name: 'E2E Tmp a' },
      { ...base[1]!, name: 'E2E Tmp Z' },
      { ...base[2]!, name: 'E2E Tmp B' },
    ];
    use([{ data: page, error: null }]);
    const result = await loadCenters();
    expect(result!.map((r) => r.name)).toEqual(['E2E Tmp B', 'E2E Tmp Z', 'E2E Tmp a']);
  });

  it('the result has no duplicate ids, even if a page repeats a row', async () => {
    const page1 = rows(1000, 'A');
    const page2 = [page1[999]!, ...rows(2, 'B')];
    use([
      { data: page1, error: null },
      { data: page2, error: null },
    ]);
    const result = await loadCenters();
    expect(result).not.toBeNull();
    const ids = result!.map((r) => r.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toHaveLength(1002);
  });

  it('(d) an error on a later page returns null (the "couldn\'t load" card), never a partial list', async () => {
    use([
      { data: rows(1000, 'A'), error: null },
      { data: null, error: { message: 'boom' } },
    ]);
    expect(await loadCenters()).toBeNull();
  });

  it('(d) an error on the first page returns null', async () => {
    use([{ data: null, error: { message: 'boom' } }]);
    expect(await loadCenters()).toBeNull();
  });

  it('(d) null data without an error on a later page returns null', async () => {
    use([
      { data: rows(1000, 'A'), error: null },
      { data: null, error: null },
    ]);
    expect(await loadCenters()).toBeNull();
  });
});

describe('the centers page uses the paged loader', () => {
  it('CentersTable.tsx imports loadCenters or loadCentersList from @/lib/centers-query and runs no centers query of its own', () => {
    const src = readFileSync(fileURLToPath(new URL('../components/console/CentersTable.tsx', import.meta.url)), 'utf8');
    expect(src).toMatch(/import\s*\{[^}]*\bloadCenters(?:List)?\b[^}]*\}\s*from\s*'@\/lib\/centers-query'/);
    expect(src.includes(".from('centers')")).toBe(false);
  });
});
