// 08-B step B6 (batch W1; plan-08b B6; spec-08b.md API §3; AC-B15 vt half; Test strategy §3 row B15).
// `apps/web/lib/menu-query.ts` → `loadMenu(centerId): Promise<MenuRow[] | null>` with the signed-in user's server
// client (RLS), exactly one request:
//   from('menu_items').select('id,kind,label,sort_order,is_active').eq('center_id', centerId)
//     .order('kind').order('sort_order').order('id')
// no `code` column, no `abortSignal`, no other builder call; rows mapped to `{id, kind, label, sortOrder, isActive}` in
// the order returned (the tie-break is `id`, so the page and `admin_reorder_menu_items` see the same order); an error,
// null data, a rejected request or a throwing builder → null (the couldn't-load card); `centerId` passed unchanged.
// `supabaseServer` is mocked (fake PostgREST builder); no network. Fixture-style ids and drink names only.
// Loading (06 W1 rule): non-literal specifier + local type; each test fails alone with
// "Cannot find module '@/lib/menu-query'" from `load()` until B6's builder pass.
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

type MenuItemKind = 'tea_flavor' | 'tea_temperature' | 'shake';
type MenuRow = { id: string; kind: MenuItemKind; label: string; sortOrder: number; isActive: boolean };
type QueryModule = { loadMenu(centerId: string): Promise<MenuRow[] | null> };
const QUERY_MODULE: string = '@/lib/menu-query';
const load = async () => (await import(/* @vite-ignore */ QUERY_MODULE)) as QueryModule;

// ---- fake PostgREST client ----
type Call = { method: string; args: unknown[] };
type Reply = { data: unknown; error: { message: string } | null } | 'reject' | 'throw';
let requests: { table: string; calls: Call[] }[] = [];

/** The n-th request (awaited builder) resolves to replies[n]; 'reject' → the await rejects; 'throw' → `from` throws. */
function fakeClient(replies: Reply[]) {
  requests = [];
  return {
    from(table: string) {
      const index = requests.length;
      if (replies[index] === 'throw') throw new Error('builder failed');
      const req = { table, calls: [] as Call[] };
      requests.push(req);
      const builder: Record<string, unknown> = {};
      for (const method of [
        'select', 'eq', 'neq', 'gt', 'gte', 'lt', 'lte', 'in', 'is', 'not', 'or', 'filter', 'match',
        'order', 'limit', 'range', 'abortSignal', 'maybeSingle', 'single', 'returns',
      ]) {
        builder[method] = (...args: unknown[]) => {
          req.calls.push({ method, args });
          return builder;
        };
      }
      builder.then = (resolve: (r: unknown) => unknown, reject: (e: unknown) => unknown) => {
        const reply = replies[index];
        if (!reply) return Promise.reject(new Error(`unexpected request #${index + 1} (${table})`)).then(resolve, reject);
        if (reply === 'reject') return Promise.reject(new Error('fetch failed')).then(resolve, reject);
        return Promise.resolve(reply).then(resolve, reject);
      };
      return builder;
    },
  };
}
function use(replies: Reply[]) {
  vi.mocked(supabaseServer).mockResolvedValue(fakeClient(replies) as never);
}
const ok = (data: unknown): Reply => ({ data, error: null });

const CENTER = '10000000-0000-4000-8000-0000000000a1';
const iid = (n: number) => `70000000-0000-4000-8000-${n.toString(16).padStart(12, '0')}`;
type DbRow = { id: string; kind: MenuItemKind; label: string; sort_order: number; is_active: boolean };
const DB_ROWS: DbRow[] = [
  { id: iid(1), kind: 'tea_flavor', label: 'Ginger', sort_order: 0, is_active: true },
  { id: iid(2), kind: 'tea_flavor', label: 'Lemon', sort_order: 1, is_active: true },
  { id: iid(4), kind: 'tea_flavor', label: 'Peach', sort_order: 2, is_active: false },
  { id: iid(3), kind: 'tea_flavor', label: 'Mint', sort_order: 2, is_active: true },
  { id: iid(5), kind: 'tea_temperature', label: 'Hot', sort_order: 0, is_active: true },
  { id: iid(6), kind: 'shake', label: 'Vanilla', sort_order: 0, is_active: true },
];
const EXPECTED_CALLS: Call[] = [
  { method: 'select', args: ['id,kind,label,sort_order,is_active'] },
  { method: 'eq', args: ['center_id', CENTER] },
  { method: 'order', args: ['kind'] },
  { method: 'order', args: ['sort_order'] },
  { method: 'order', args: ['id'] },
];

beforeEach(() => {
  vi.mocked(supabaseServer).mockReset();
});

describe('loadMenu: the exact read (API §3)', () => {
  it('one request to menu_items with exactly select → eq(center_id) → order(kind) → order(sort_order) → order(id)', async () => {
    use([ok(DB_ROWS)]);
    const { loadMenu } = await load();
    await loadMenu(CENTER);
    expect(supabaseServer).toHaveBeenCalledTimes(1);
    expect(requests.map((r) => r.table)).toEqual(['menu_items']);
    expect(requests[0]!.calls).toEqual(EXPECTED_CALLS);
  });
  it('selects no `code` column and sets no abortSignal', async () => {
    use([ok(DB_ROWS)]);
    const { loadMenu } = await load();
    await loadMenu(CENTER);
    const calls = requests[0]!.calls;
    const select = calls.filter((c) => c.method === 'select').map((c) => String(c.args[0]));
    expect(select).toHaveLength(1);
    expect(select[0]!.split(',').map((s) => s.trim())).not.toContain('code');
    expect(calls.some((c) => c.method === 'abortSignal')).toBe(false);
  });
  it('centerId is passed unchanged (the page\'s active center; no fallback)', async () => {
    const other = '10000000-0000-4000-8000-0000000000B2';
    use([ok([])]);
    const { loadMenu } = await load();
    await loadMenu(other);
    expect(requests[0]!.calls.filter((c) => c.method === 'eq')).toEqual([{ method: 'eq', args: ['center_id', other] }]);
  });
});

describe('loadMenu: mapping', () => {
  it('rows → {id, kind, label, sortOrder, isActive}, exactly these keys, in the order returned (no client re-sort)', async () => {
    use([ok(DB_ROWS)]);
    const { loadMenu } = await load();
    const out = await loadMenu(CENTER);
    expect(out).toEqual(
      DB_ROWS.map((r) => ({ id: r.id, kind: r.kind, label: r.label, sortOrder: r.sort_order, isActive: r.is_active })),
    );
    for (const r of out!) expect(Object.keys(r).sort()).toEqual(['id', 'isActive', 'kind', 'label', 'sortOrder']);
  });
  it('labels are kept verbatim (case, inner spaces, non-ASCII)', async () => {
    const rows: DbRow[] = [
      { id: iid(7), kind: 'shake', label: 'E2E  Café SHAKE', sort_order: 0, is_active: true },
      { id: iid(8), kind: 'shake', label: 'இஞ்சி', sort_order: 1, is_active: false },
    ];
    use([ok(rows)]);
    const { loadMenu } = await load();
    expect((await loadMenu(CENTER))!.map((r) => r.label)).toEqual(['E2E  Café SHAKE', 'இஞ்சி']);
  });
  it('no rows → [] (not null)', async () => {
    use([ok([])]);
    const { loadMenu } = await load();
    await expect(loadMenu(CENTER)).resolves.toEqual([]);
  });
});

describe('loadMenu: failures → null (the couldn\'t-load card; 08-A ruling 18 pattern)', () => {
  it('an error reply → null', async () => {
    use([{ data: null, error: { message: 'permission denied' } }]);
    const { loadMenu } = await load();
    await expect(loadMenu(CENTER)).resolves.toBeNull();
  });
  it('an error reply that also carries data → null (never a partial list)', async () => {
    use([{ data: DB_ROWS, error: { message: 'boom' } }]);
    const { loadMenu } = await load();
    await expect(loadMenu(CENTER)).resolves.toBeNull();
  });
  it('null data without an error → null', async () => {
    use([ok(null)]);
    const { loadMenu } = await load();
    await expect(loadMenu(CENTER)).resolves.toBeNull();
  });
  it('a rejected request → null (does not throw)', async () => {
    use(['reject']);
    const { loadMenu } = await load();
    await expect(loadMenu(CENTER)).resolves.toBeNull();
  });
  it('a throwing builder → null (does not throw)', async () => {
    use(['throw']);
    const { loadMenu } = await load();
    await expect(loadMenu(CENTER)).resolves.toBeNull();
  });
});
