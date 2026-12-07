// 04 B3 (AC-15, AC-23; spec API → Reads; UX §4 Confirm center reads the menu before §5 Order opens).
//   menu_items?select=id,kind,code,label&center_id=eq.<id>&is_active=eq.true&order=kind,sort_order
// RLS already limits members to active items of their member centers (D-49); the app still asks for the selected
// center's active items only, in menu order. A failed read rejects (Confirm shows "We couldn't load this center.").
// The Supabase client is a recording fake (wallet.test.ts pattern).
type Op = [string, unknown[]];
type Call = { table: string; ops: Op[] };
const mockState: { calls: Call[]; result: { data: unknown; error: { message: string } | null } } = {
  calls: [],
  result: { data: [], error: null },
};

jest.mock('./supabase', () => {
  const chain = (call: Call): unknown =>
    new Proxy(
      {},
      {
        get(_target, prop) {
          if (prop === 'then') {
            return (resolve: (v: unknown) => unknown, reject: (e: unknown) => unknown) =>
              Promise.resolve(mockState.result).then(resolve, reject);
          }
          return (...args: unknown[]) => {
            call.ops.push([String(prop), args]);
            return chain(call);
          };
        },
      },
    );
  const supabase = {
    from: jest.fn((table: string) => {
      const call: Call = { table, ops: [] };
      mockState.calls.push(call);
      return chain(call);
    }),
  };
  return { supabase, SUPABASE_URL: 'http://fake.test', SUPABASE_ANON_KEY: 'anon' };
});

import { fetchMenu } from './menu';

const CENTER_A = 'aaaaaaaa-0000-4000-8000-00000000000a';
const MENU_COLUMNS = ['id', 'kind', 'code', 'label'];
const ROWS = [
  { id: '11111111-0000-4000-8000-000000000003', kind: 'shake', code: 'vanilla', label: 'Vanilla' },
  { id: '11111111-0000-4000-8000-000000000001', kind: 'tea_flavor', code: 'ginger', label: 'Ginger' },
  { id: '11111111-0000-4000-8000-000000000002', kind: 'tea_temperature', code: 'hot', label: 'Hot' },
];

const columns = (arg: unknown) => String(arg).split(',').map((c) => c.trim()).filter(Boolean).sort();
const opsNamed = (call: Call, name: string) => call.ops.filter(([n]) => n === name).map(([, args]) => args);
const onlyCall = () => {
  expect(mockState.calls).toHaveLength(1);
  return mockState.calls[0]!;
};

beforeEach(() => {
  mockState.calls = [];
  mockState.result = { data: [], error: null };
});

it('menu_items of centerId, active, sort_order', async () => {
  mockState.result = { data: ROWS, error: null };
  await expect(fetchMenu(CENTER_A)).resolves.toEqual(ROWS);

  const call = onlyCall();
  expect(call.table).toBe('menu_items');
  const selects = opsNamed(call, 'select');
  expect(selects).toHaveLength(1);
  expect(columns(selects[0]![0])).toEqual([...MENU_COLUMNS].sort());

  // Exactly the selected center and active items; no other filter.
  const eqs = opsNamed(call, 'eq').map(([c, v]) => [c, v]).sort((a, b) => String(a[0]).localeCompare(String(b[0])));
  expect(eqs).toEqual([
    ['center_id', CENTER_A],
    ['is_active', true],
  ]);
  for (const name of ['neq', 'in', 'is', 'or', 'not', 'filter', 'match', 'limit', 'range']) {
    expect(opsNamed(call, name)).toEqual([]);
  }

  // Menu order: kind, then sort_order (both ascending).
  const orders = opsNamed(call, 'order');
  expect(orders.map(([c]) => c)).toEqual(['kind', 'sort_order']);
  for (const [, opts] of orders) {
    expect((opts as { ascending?: boolean } | undefined)?.ascending ?? true).toBe(true);
  }

  // Nothing found → empty list (Confirm decides what an empty menu means), not null.
  mockState.calls = [];
  mockState.result = { data: null, error: null };
  await expect(fetchMenu(CENTER_A)).resolves.toEqual([]);

  // A failed read rejects.
  mockState.result = { data: null, error: { message: 'network down' } };
  await expect(fetchMenu(CENTER_A)).rejects.toBeDefined();
});
