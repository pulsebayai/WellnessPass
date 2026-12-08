// 03 B2 (T-5) — mobile wallet reads (spec API → Reads → Mobile; D-36, AC-21, AC-27).
//   my_memberships?select=membership_id,center_id,center_name,center_location,status,balance&order=center_name
//   ledger_history?center_id=eq.<sel>&order=created_at.desc,id.desc&limit=20
//   older pages: or=(created_at.lt.<t>,and(created_at.eq.<t>,id.lt.<id>))
// The Supabase client is a recording fake: every builder call is kept with its arguments, awaiting the chain
// yields `mockState.result` ({ data, error } as PostgREST would). A PostgREST error must reject.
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

import { loadHistory, loadMemberships } from './wallet';

const CENTER_A = 'aaaaaaaa-0000-4000-8000-00000000000a';
const ENTRY_ID = 'eeeeeeee-0000-4000-8000-000000000014';
const T = '2026-12-03T04:45:00.123456+00:00';

const MEMBERSHIP_COLUMNS = ['membership_id', 'center_id', 'center_name', 'center_location', 'status', 'balance', 'center_slug'];
// `ledger_history` columns minus `user_id` (plan B2: LedgerRow).
const LEDGER_COLUMNS = [
  'id', 'membership_id', 'center_id', 'entry_type', 'quantity', 'order_ref',
  'voids_entry_id', 'voided_by_entry_id', 'voided_at', 'created_at', 'visit_token_no',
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

it('loadMemberships selects spec columns, order center_name', async () => {
  const rows = [
    { membership_id: 'm-a', center_id: CENTER_A, center_name: 'E2E Center', center_location: null, status: 'active', balance: 10 },
  ];
  mockState.result = { data: rows, error: null };
  await expect(loadMemberships()).resolves.toEqual(rows);

  const call = onlyCall();
  expect(call.table).toBe('my_memberships');
  const selects = opsNamed(call, 'select');
  expect(selects).toHaveLength(1);
  expect(columns(selects[0]![0])).toEqual([...MEMBERSHIP_COLUMNS].sort());
  const orders = opsNamed(call, 'order');
  expect(orders).toHaveLength(1);
  expect(orders[0]![0]).toBe('center_name');
  expect((orders[0]![1] as { ascending?: boolean } | undefined)?.ascending ?? true).toBe(true);

  // A failed read is an error for the screen, never an empty wallet.
  mockState.result = { data: null, error: { message: 'network down' } };
  await expect(loadMemberships()).rejects.toBeDefined();
});

it('loadHistory limit 20, keyset or= string', async () => {
  // First page: selected center, newest first (created_at desc, id desc), 20 rows, no keyset.
  await loadHistory(CENTER_A);
  let call = onlyCall();
  expect(call.table).toBe('ledger_history');
  expect(opsNamed(call, 'eq')).toEqual([['center_id', CENTER_A]]);
  expect(opsNamed(call, 'order')).toEqual([
    ['created_at', expect.objectContaining({ ascending: false })],
    ['id', expect.objectContaining({ ascending: false })],
  ]);
  expect(opsNamed(call, 'limit')).toEqual([[20]]);
  expect(opsNamed(call, 'or')).toEqual([]);

  // Older page: the exact spec keyset (supabase-js wraps the string in `or=(…)`).
  mockState.calls = [];
  await loadHistory(CENTER_A, { createdAt: T, id: ENTRY_ID });
  call = onlyCall();
  expect(call.table).toBe('ledger_history');
  expect(opsNamed(call, 'eq')).toEqual([['center_id', CENTER_A]]);
  expect(opsNamed(call, 'or')).toEqual([[`created_at.lt.${T},and(created_at.eq.${T},id.lt.${ENTRY_ID})`]]);
  expect(opsNamed(call, 'limit')).toEqual([[20]]);

  // A failed page rejects (the wallet shows its error card / "couldn't load more history").
  mockState.result = { data: null, error: { message: 'network down' } };
  await expect(loadHistory(CENTER_A)).rejects.toBeDefined();
});

it('no reason/actor column requested', async () => {
  await loadMemberships();
  await loadHistory(CENTER_A);
  await loadHistory(CENTER_A, { createdAt: T, id: ENTRY_ID });

  expect(mockState.calls.map((c) => c.table)).toEqual(['my_memberships', 'ledger_history', 'ledger_history']);
  for (const call of mockState.calls) {
    for (const [arg] of opsNamed(call, 'select')) {
      expect(String(arg)).not.toMatch(/\*|reason|actor|user_id|note/i);
    }
  }
  for (const call of mockState.calls.slice(1)) {
    expect(columns(opsNamed(call, 'select')[0]![0])).toEqual([...LEDGER_COLUMNS].sort());
  }
});
