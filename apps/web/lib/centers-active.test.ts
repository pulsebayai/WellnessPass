// 08-A A6 (spec API §4 and §8, FR-7, Test strategy §3 rows A18/A19; plan P-A3 as accepted by the architect).
// `apps/web/lib/centers-query.ts`:
// - `loadCenters(opts: { activeOnly?: boolean } = {})`: `activeOnly` true adds `.eq('is_active', true)` on every page
//   (keyset `.gt('id', last)` unchanged); `{}` / `{ activeOnly: false }` send exactly today's query (A-2 (a)), which
//   `centers-query.test.ts` pins for the no-argument call and which stays byte-identical.
// - `loadCentersList(showInactive)`: `loadCenters({ activeOnly: !showInactive })`; only when `!showInactive` and the
//   active list is empty, one probe `from('centers').select('id').eq('is_active', false).limit(1)` (error → null);
//   otherwise no probe and `inactiveExist = rows.some(r => !r.is_active)`. Any page error → null.
// - `parseShowInactive(raw)`: `raw === 'inactive'`, anything else false.
// `supabaseServer` is mocked; no network. Fixture-style ids and names only.
// Red at the test commit: `activeOnly: true` sends no `eq('is_active', true)` (assertion diff), and
// `loadCentersList` / `parseShowInactive` are not exported ("is not a function").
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

// Non-literal specifier + local type: the new signatures type-check before the module has them.
type CenterRow = { id: string; slug: string; name: string; location: string | null; timezone: string; is_active: boolean; created_at: string };
type CentersModule = {
  CENTERS_PAGE_SIZE: number;
  loadCenters(opts?: { activeOnly?: boolean }): Promise<CenterRow[] | null>;
  loadCentersList(showInactive: boolean): Promise<{ rows: CenterRow[]; inactiveExist: boolean } | null>;
  parseShowInactive(raw: unknown): boolean;
};
const CENTERS_MODULE: string = '@/lib/centers-query';
const load = async () => (await import(/* @vite-ignore */ CENTERS_MODULE)) as CentersModule;

type Call = { method: string; args: unknown[] };
type Reply = { data: unknown[] | null; error: { message: string } | null };

let requests: { table: string; calls: Call[] }[] = [];

/** A fake client whose n-th request (awaited builder) resolves to replies[n]; an extra request rejects. */
function fakeClient(replies: Reply[]) {
  requests = [];
  return {
    from(table: string) {
      const req = { table, calls: [] as Call[] };
      const index = requests.length;
      requests.push(req);
      const builder: Record<string, unknown> = {};
      for (const method of ['select', 'order', 'range', 'limit', 'gt', 'gte', 'lt', 'eq', 'neq', 'in', 'is', 'not', 'filter', 'match']) {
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

function use(replies: Reply[]) {
  vi.mocked(supabaseServer).mockResolvedValue(fakeClient(replies) as never);
}

function rows(n: number, prefix: string, active = true): CenterRow[] {
  return Array.from({ length: n }, (_, i) => ({
    id: `20000000-0000-4000-8000-${(prefix.charCodeAt(0) * 100000 + i).toString(16).padStart(12, '0')}`,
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
const ok = (data: unknown[]): Reply => ({ data, error: null });
const fail: Reply = { data: null, error: { message: 'boom' } };

beforeEach(() => {
  vi.mocked(supabaseServer).mockReset();
});

describe('loadCenters({ activeOnly }) (row A18, FR-7)', () => {
  it('activeOnly: true → eq(is_active, true) on every page incl. the keyset second page at 1000 rows; gt(id, last) unchanged', async () => {
    const { loadCenters } = await load();
    const page1 = rows(1000, 'A');
    const page2 = rows(3, 'B');
    use([ok(page1), ok(page2)]);
    const result = await loadCenters({ activeOnly: true });
    expect(requests).toHaveLength(2);
    expect(requests.every((r) => r.table === 'centers')).toBe(true);
    expect(callsOf('eq')).toEqual([[['is_active', true]], [['is_active', true]]]);
    expect(callsOf('gt')).toEqual([[], [['id', lastId(page1)]]]);
    expect(callsOf('limit')).toEqual([[[1000]], [[1000]]]);
    expect(callsOf('order').map((o) => o.map((a) => a[0]))).toEqual([['id'], ['id']]);
    for (const m of ['range', 'gte', 'lt', 'neq', 'in', 'is', 'not', 'filter', 'match']) expect(callsOf(m)).toEqual([[], []]);
    for (const req of requests) {
      const select = req.calls.filter((c) => c.method === 'select');
      expect(select).toHaveLength(1);
      expect(
        String(select[0]!.args[0])
          .split(',')
          .map((s) => s.trim())
          .sort(),
      ).toEqual(['created_at', 'id', 'is_active', 'location', 'name', 'slug', 'timezone']);
    }
    expect(result).toHaveLength(1003);
  });

  for (const [name, opts] of [
    ['{}', {}],
    ['{ activeOnly: false }', { activeOnly: false }],
    ['no argument', undefined],
  ] as const) {
    it(`${name} → exactly the calls of today's query (no eq), page by page`, async () => {
      const { loadCenters } = await load();
      const page1 = rows(1000, 'C', false);
      const page2 = rows(2, 'D');
      use([ok(page1), ok(page2)]);
      const result = opts === undefined ? await loadCenters() : await loadCenters(opts);
      const cols = 'id, slug, name, location, timezone, is_active, created_at';
      expect(requests.map((r) => r.calls)).toEqual([
        [
          { method: 'select', args: [cols] },
          { method: 'order', args: ['id'] },
          { method: 'limit', args: [1000] },
        ],
        [
          { method: 'select', args: [cols] },
          { method: 'gt', args: ['id', lastId(page1)] },
          { method: 'order', args: ['id'] },
          { method: 'limit', args: [1000] },
        ],
      ]);
      expect(result).toHaveLength(1002);
    });
  }
});

describe('loadCentersList(showInactive) (row A19, P-A3)', () => {
  it('default (showInactive false), active rows found → loadCenters activeOnly, no probe, inactiveExist false', async () => {
    const { loadCentersList } = await load();
    const active = rows(2, 'E');
    use([ok(active)]);
    const result = await loadCentersList(false);
    expect(requests).toHaveLength(1);
    expect(callsOf('eq')).toEqual([[['is_active', true]]]);
    expect(result).not.toBeNull();
    expect(result!.rows.map((r) => r.id).sort()).toEqual(active.map((r) => r.id).sort());
    expect(result!.inactiveExist).toBe(false);
  });

  it('default, active list empty, inactive centers exist → exactly one probe select(id).eq(is_active,false).limit(1); inactiveExist true', async () => {
    const { loadCentersList } = await load();
    use([ok([]), ok([{ id: rows(1, 'F', false)[0]!.id }])]);
    const result = await loadCentersList(false);
    expect(requests).toHaveLength(2);
    expect(requests[0]!.calls).toContainEqual({ method: 'eq', args: ['is_active', true] });
    expect(requests[1]!.table).toBe('centers');
    expect(requests[1]!.calls).toEqual([
      { method: 'select', args: ['id'] },
      { method: 'eq', args: ['is_active', false] },
      { method: 'limit', args: [1] },
    ]);
    expect(result).toEqual({ rows: [], inactiveExist: true });
  });

  it('default, active list empty, no inactive centers either → one probe, inactiveExist false', async () => {
    const { loadCentersList } = await load();
    use([ok([]), ok([])]);
    const result = await loadCentersList(false);
    expect(requests).toHaveLength(2);
    expect(result).toEqual({ rows: [], inactiveExist: false });
  });

  it('default, active list empty, probe error → null', async () => {
    const { loadCentersList } = await load();
    use([ok([]), fail]);
    expect(await loadCentersList(false)).toBeNull();
    expect(requests).toHaveLength(2);
  });

  it('default, a page error → null and no probe', async () => {
    const { loadCentersList } = await load();
    use([fail]);
    expect(await loadCentersList(false)).toBeNull();
    expect(requests).toHaveLength(1);
  });

  it('showInactive true → today\'s query (no eq), no probe even when the list is empty', async () => {
    const { loadCentersList } = await load();
    use([ok([])]);
    const result = await loadCentersList(true);
    expect(requests).toHaveLength(1);
    expect(callsOf('eq')).toEqual([[]]);
    expect(result).toEqual({ rows: [], inactiveExist: false });
  });

  it('showInactive true with an inactive row → no probe, inactiveExist from the rows (true), active first', async () => {
    const { loadCentersList } = await load();
    const inactive = rows(1, 'G', false);
    const active = rows(1, 'H');
    use([ok([...inactive, ...active])]);
    const result = await loadCentersList(true);
    expect(requests).toHaveLength(1);
    expect(callsOf('eq')).toEqual([[]]);
    expect(result!.inactiveExist).toBe(true);
    expect(result!.rows.map((r) => r.is_active)).toEqual([true, false]);
  });

  it('showInactive true, only active rows → inactiveExist false', async () => {
    const { loadCentersList } = await load();
    use([ok(rows(2, 'J'))]);
    const result = await loadCentersList(true);
    expect(requests).toHaveLength(1);
    expect(result!.inactiveExist).toBe(false);
  });
});

describe('parseShowInactive (P-A3, untrusted ?show=)', () => {
  it("'inactive' → true", async () => {
    expect((await load()).parseShowInactive('inactive')).toBe(true);
  });

  for (const [name, raw] of [
    ["'bogus'", 'bogus'],
    ["['inactive']", ['inactive']],
    ['undefined', undefined],
    ["''", ''],
    ["'Inactive'", 'Inactive'],
    ["' inactive'", ' inactive'],
    ['null', null],
    ['true', true],
  ] as const) {
    it(`${name} → false`, async () => {
      expect((await load()).parseShowInactive(raw)).toBe(false);
    });
  }
});
