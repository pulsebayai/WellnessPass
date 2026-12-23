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

// 05 B6 #10 (C-1): `fetchVisitById` is the read for every later status-screen read (any status).
import { fetchActiveVisit, fetchActiveVisits, fetchVisitById } from './visits';

const CENTER_A = 'aaaaaaaa-0000-4000-8000-00000000000a';
// The `my_visits` columns (spec M1 views): the 13 of 04 + the 4 appended in 05 (#10, AC-18: end_reason, ended_at,
// is_current_day, refunded).
const MY_VISITS_COLUMNS = [
  'visit_id', 'center_id', 'center_name', 'token_no', 'service_day', 'status', 'accepted_at',
  'tea_state', 'tea_label', 'temperature_label', 'surprise', 'shake_state', 'shake_label',
  'end_reason', 'ended_at', 'is_current_day', 'refunded',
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
  end_reason: null,
  ended_at: null,
  is_current_day: true,
  refunded: false,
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
  // `select=*` (spec) or exactly the 17 view columns (#10); never anything else.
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

// ---------------------------------------------------------------------------------------------
// 05 B6 — #10 (owner-approved; spec AC-32, AC-18, UX §3 C-1, API "Reads (RLS)"): the status screen's first read stays
// `fetchActiveVisit(centerId)` (above, unchanged); every later read on that screen is
//   my_visits?select=*&visit_id=eq.<id>   → 0 or 1 row, ANY status (active, completed, cancelled)
// `fetchVisitById(visitId: string): Promise<MyVisit | null>`: the visit_id filter is the only filter (no status, no
// center, no user filter: the view and RLS decide whose rows these are); a failed read rejects.
// ---------------------------------------------------------------------------------------------
describe('fetchVisitById — later status reads by visit_id (05 B6, #10)', () => {
  const VISIT_ID = VISIT.visit_id;
  const COMPLETED = { ...VISIT, status: 'completed', end_reason: 'served', ended_at: '2026-12-07T05:30:00.000+00:00', tea_state: 'completed', shake_state: 'served' };
  const CANCELLED = { ...VISIT, status: 'cancelled', end_reason: 'staff_cancelled', ended_at: '2026-12-07T05:20:00.000+00:00', tea_state: 'cancelled', shake_state: 'cancelled', refunded: true };

  it('my_visits, visit_id=eq.<id> only (no status, no center filter), any status, null when absent, rejects on error', async () => {
    expect(typeof fetchVisitById).toBe('function');
    for (const row of [VISIT, COMPLETED, CANCELLED]) {
      mockState.calls = [];
      mockState.rows = [row];
      await expect(fetchVisitById(VISIT_ID)).resolves.toEqual(row);
      const call = onlyCall();
      expect(call.table).toBe('my_visits');
      const selects = opsNamed(call, 'select');
      expect(selects).toHaveLength(1);
      const sel = String(selects[0]![0]).trim();
      if (sel !== '*') expect(columns(sel)).toEqual([...MY_VISITS_COLUMNS].sort());
      expect(String(sel)).not.toMatch(/user_id|reason|actor|phone/i);
      // One row: `.maybeSingle()` (or `.single()`), never a list.
      expect(call.ops.some(([n]) => n === 'maybeSingle' || n === 'single')).toBe(true);
      // Exactly the visit_id filter: never status=eq.active (the screen must see completed/cancelled), never a center.
      expect(filters(call)).toEqual([['visit_id', 'eq', VISIT_ID]]);
    }

    // Not readable (another member's id, RLS) → null, not undefined or [].
    mockState.calls = [];
    mockState.rows = [];
    await expect(fetchVisitById(VISIT_ID)).resolves.toBeNull();
    expect(filters(onlyCall())).toEqual([['visit_id', 'eq', VISIT_ID]]);

    // A failed read rejects: the screen keeps its last read and shows "Couldn't update", never "ended".
    mockState.error = { message: 'network down' };
    await expect(fetchVisitById(VISIT_ID)).rejects.toBeDefined();
  });
});

// 10 S10 (W-CARDS; spec AC-22): `my_visits` gains `ice_label` (18th column). The reads keep `select=*` (or the exact
// column list, which then must name `ice_label`) and return the column as read. Green on arrival when the read is
// `select=*` (pinned as a guard for S10).
describe('10 S10: my_visits ice_label (AC-22)', () => {
  it('fetchActiveVisit and fetchVisitById return ice_label as read (value or null); select=* or a list naming ice_label', async () => {
    for (const ice of ['With ice', null]) {
      mockState.calls = [];
      mockState.rows = [{ ...VISIT, ice_label: ice }];
      await expect(fetchActiveVisit(CENTER_A)).resolves.toEqual({ ...VISIT, ice_label: ice });
      const sel = String(opsNamed(onlyCall(), 'select')[0]![0]).trim();
      if (sel !== '*') expect(columns(sel)).toContain('ice_label');
      mockState.calls = [];
      await expect(fetchVisitById(VISIT.visit_id)).resolves.toEqual({ ...VISIT, ice_label: ice });
      const sel2 = String(opsNamed(onlyCall(), 'select')[0]![0]).trim();
      if (sel2 !== '*') expect(columns(sel2)).toContain('ice_label');
    }
  });
});

// 11 A8 (spec "11-A compatibility strings"; E-16 visits compat; AC-32): `my_visits` can now hold `ready` orders. Both
// reads return them as read (no state filter, no mapping), and fetchActiveVisits keeps an active visit whose tea or
// shake is `ready`. Green on arrival (the reads never filter by order state); pinned as a guard for A8.
describe('11 A8: ready orders pass through the member reads', () => {
  it.each([[{ tea_state: 'ready' }], [{ tea_state: 'completed', shake_state: 'ready' }]] as const)('%o', async (over) => {
    const row = { ...VISIT, ...over };
    mockState.rows = [row];
    await expect(fetchActiveVisit(CENTER_A)).resolves.toEqual(row);
    expect(filters(onlyCall()).some(([c]) => c === 'tea_state' || c === 'shake_state')).toBe(false);
    mockState.calls = [];
    await expect(fetchVisitById(VISIT.visit_id)).resolves.toEqual(row);
    mockState.calls = [];
    await expect(fetchActiveVisits()).resolves.toEqual([row]);
    expect(filters(onlyCall()).some(([c]) => c === 'tea_state' || c === 'shake_state')).toBe(false);
  });
});
