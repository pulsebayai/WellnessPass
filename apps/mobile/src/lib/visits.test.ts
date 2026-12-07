// 04 B3 (AC-15, AC-23, AC-25; spec API → Reads; UX §1, §4, §6 lost response, §8, §9).
//   my_visits?select=*&status=eq.active[&center_id=eq.<id>]   → 0 or 1 row
// `my_visits` already returns only the caller's own visits (view `where v.user_id = auth.uid()`, RLS, D-49), so the
// app adds no user filter. `fetchActiveVisit(centerId?)` resolves to that row or null; a failed read rejects (the
// screen shows its error state, never "no visit"). The Supabase client is a recording fake (wallet.test.ts pattern)
// that answers like PostgREST: a plain query yields an array, `.maybeSingle()` / `.single()` yields one row or null.
type Op = [string, unknown[]];
type Call = { table: string; ops: Op[] };
const mockState: { calls: Call[]; rows: unknown[]; error: { message: string } | null } = {
  calls: [],
  rows: [],
  error: null,
};

jest.mock('./supabase', () => {
  const settle = (call: Call) => {
    if (mockState.error) return { data: null, error: mockState.error };
    const single = call.ops.some(([n]) => n === 'maybeSingle' || n === 'single');
    if (single) return { data: mockState.rows[0] ?? null, error: null };
    return { data: mockState.rows, error: null };
  };
  const chain = (call: Call): unknown =>
    new Proxy(
      {},
      {
        get(_target, prop) {
          if (prop === 'then') {
            return (resolve: (v: unknown) => unknown, reject: (e: unknown) => unknown) =>
              Promise.resolve(settle(call)).then(resolve, reject);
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

import { fetchActiveVisit } from './visits';

const CENTER_A = 'aaaaaaaa-0000-4000-8000-00000000000a';
// The 13 `my_visits` columns (spec M1 views).
const MY_VISITS_COLUMNS = [
  'visit_id', 'center_id', 'center_name', 'token_no', 'service_day', 'status', 'accepted_at',
  'tea_state', 'tea_label', 'temperature_label', 'surprise', 'shake_state', 'shake_label',
];
const VISIT = {
  visit_id: '22222222-0000-4000-8000-000000000001',
  center_id: CENTER_A,
  center_name: 'E2E Center',
  token_no: 12,
  service_day: '2026-12-07',
  status: 'active',
  accepted_at: '2026-12-07T04:45:00.123+00:00',
  tea_state: 'queued',
  tea_label: 'Ginger',
  temperature_label: 'Hot',
  surprise: false,
  shake_state: 'locked',
  shake_label: 'Vanilla',
};

const columns = (arg: unknown) => String(arg).split(',').map((c) => c.trim()).filter(Boolean).sort();
const opsNamed = (call: Call, name: string) => call.ops.filter(([n]) => n === name).map(([, args]) => args);
const onlyCall = () => {
  expect(mockState.calls).toHaveLength(1);
  return mockState.calls[0]!;
};
/** Every PostgREST filter the query applied, as [column, operator, value]. */
const filters = (call: Call) => {
  const out: Array<[string, string, unknown]> = [];
  for (const [name, args] of call.ops) {
    if (name === 'eq') out.push([String(args[0]), 'eq', args[1]]);
    else if (name === 'match') {
      for (const [k, v] of Object.entries(args[0] as Record<string, unknown>)) out.push([k, 'eq', v]);
    } else if (name === 'filter') out.push([String(args[0]), String(args[1]), args[2]]);
    else if (['neq', 'in', 'is', 'or', 'not', 'gt', 'lt', 'gte', 'lte', 'like', 'ilike'].includes(name)) {
      out.push([String(args[0]), name, args[1]]);
    }
  }
  return out.sort((a, b) => a[0].localeCompare(b[0]));
};

beforeEach(() => {
  mockState.calls = [];
  mockState.rows = [];
  mockState.error = null;
});

it('own my_visits, status=eq.active, optional center filter', async () => {
  // With a center: the active visit there (Confirm center, status screen, wallet row).
  mockState.rows = [VISIT];
  await expect(fetchActiveVisit(CENTER_A)).resolves.toEqual(VISIT);
  let call = onlyCall();
  expect(call.table).toBe('my_visits');
  const selects = opsNamed(call, 'select');
  expect(selects).toHaveLength(1);
  const sel = String(selects[0]![0]).trim();
  // `select=*` (spec) or exactly the 13 view columns; never anything else.
  if (sel !== '*') expect(columns(sel)).toEqual([...MY_VISITS_COLUMNS].sort());
  expect(filters(call)).toEqual([
    ['center_id', 'eq', CENTER_A],
    ['status', 'eq', 'active'],
  ]);

  // No visit there → null, not an empty array or undefined.
  mockState.calls = [];
  mockState.rows = [];
  await expect(fetchActiveVisit(CENTER_A)).resolves.toBeNull();
  expect(filters(onlyCall())).toEqual([
    ['center_id', 'eq', CENTER_A],
    ['status', 'eq', 'active'],
  ]);

  // T-1 (owner 8 Dec, B10b N-1): the center is required and its filter unconditional; even '' is filtered
  // (center_id=eq.''), never an any-center read.
  mockState.calls = [];
  mockState.rows = [VISIT];
  await expect(fetchActiveVisit('')).resolves.toEqual(VISIT);
  call = onlyCall();
  expect(call.table).toBe('my_visits');
  expect(filters(call)).toEqual([
    ['center_id', 'eq', ''],
    ['status', 'eq', 'active'],
  ]);

  mockState.calls = [];
  mockState.rows = [];
  await expect(fetchActiveVisit('')).resolves.toBeNull();
  expect(filters(onlyCall())).toEqual([
    ['center_id', 'eq', ''],
    ['status', 'eq', 'active'],
  ]);

  // Never a user filter or a non-view source: the view and RLS decide whose rows these are.
  for (const c of mockState.calls) {
    expect(c.table).toBe('my_visits');
    for (const [arg] of opsNamed(c, 'select')) expect(String(arg)).not.toMatch(/user_id|reason|actor|phone/i);
  }

  // A failed read rejects: the caller shows its error state, never "no active visit".
  mockState.error = { message: 'network down' };
  await expect(fetchActiveVisit(CENTER_A)).rejects.toBeDefined();
  await expect(fetchActiveVisit('')).rejects.toBeDefined();
});

// ---------------------------------------------------------------------------------------------
// 04 B10b — N-1 (reviewer; owner ruling T-1, 8 Dec): `fetchActiveVisit(centerId: string)` always filters by the center
// it is given, so no input (not even '') can produce an unfiltered, any-center read. Additions only.
// ---------------------------------------------------------------------------------------------
describe('fetchActiveVisit — required center (B10b, N-1)', () => {
  it('fetchActiveVisit("") → center_id=eq."" + status=eq.active, never unfiltered', async () => {
    mockState.rows = [];
    await expect(fetchActiveVisit('')).resolves.toBeNull();
    const call = onlyCall();
    expect(call.table).toBe('my_visits');
    expect(filters(call)).toEqual([
      ['center_id', 'eq', ''],
      ['status', 'eq', 'active'],
    ]);
    // Never the status filter alone (that would read the active visit at any center).
    expect(filters(call).some(([c]) => c === 'center_id')).toBe(true);
  });
});
