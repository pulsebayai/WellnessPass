// 05 B2 (batch WB1) — staff queue data layer `lib/queue.ts` (spec API "Reads (RLS)", "Polling contract",
// `queue-action`; plan B2 interfaces, P-3; AC-19a, AC-19b, AC-28, AC-29, AC-31 read).
// Contract (tester, WB1):
//   - `fetchStaffQueue(centerId)` = `supabase.from('staff_queue').select(STAFF_QUEUE_COLUMNS.join(','))
//     .eq('center_id', centerId).eq('visit_status', 'active')`: explicit columns (never `*`), exactly those two filters
//     (the app sorts; no other filter); resolves to the rows; rejects on a PostgREST error.
//   - `STAFF_QUEUE_COLUMNS` comes from `@wp/domain` (architect P-3 condition): `lib/queue.ts` has no local copy.
//   - `fetchUnservedVisits(centerId, offset)` = `staff_unserved_visits`, only filter `center_id = centerId`,
//     `order('service_day', desc)` then `order('token_no', desc)`, `range(offset, offset + 49)`; rejects on error.
//   - `fetchPollSettings()` = `platform_settings` `select('staff_poll_interval_ms')` `.maybeSingle()`, value through
//     `normalizePollInterval` (no row / invalid → 2000); rejects on error.
//   - `invokeQueueAction(body)` = `supabase.functions.invoke('queue-action', { body, region: FunctionRegion.ApSouth1,
//     signal })`, body forwarded unchanged (action-agnostic), with its own QUEUE_ACTION_TIMEOUT_MS (10 s) abort.
//     Never rejects: 2xx → `{kind:'ok', body}`; 4xx → `{kind:'refused', status, code, body}`; 5xx, network error,
//     a throw, or no reply within 10 s → `{kind:'no_answer'}`.
// The `supabase` double records every builder call; `functions.invoke` behaves like supabase-js 2.119.2
// (non-2xx → FunctionsHttpError(Response), network → FunctionsFetchError).
import { FunctionRegion, FunctionsFetchError, FunctionsHttpError } from '@supabase/supabase-js';
import { QUEUE_ACTION_TIMEOUT_MS, STAFF_QUEUE_COLUMNS } from '@wp/domain';

type Reply = { data: unknown; error: unknown };
type InvokeOptions = { body?: unknown; region?: string; signal?: AbortSignal; method?: string };

const mockCalls: Array<[string, unknown[]]> = [];
const mockResult: { current: Reply } = { current: { data: [], error: null } };
const mockInvoke = jest.fn<Promise<Reply>, [string, InvokeOptions?]>();

jest.mock('./supabase', () => {
  const chain = (): unknown =>
    new Proxy(
      {},
      {
        get(_target, prop) {
          if (prop === 'then') {
            return (resolve: (v: unknown) => unknown, reject: (e: unknown) => unknown) =>
              Promise.resolve(mockResult.current).then(resolve, reject);
          }
          return (...args: unknown[]) => {
            mockCalls.push([String(prop), args]);
            return chain();
          };
        },
      },
    );
  return {
    supabase: {
      from: jest.fn((...args: unknown[]) => {
        mockCalls.push(['from', args]);
        return chain();
      }),
      rpc: jest.fn(() => {
        throw new Error('the queue data layer calls no RPC');
      }),
      functions: { invoke: (...args: [string, InvokeOptions?]) => mockInvoke(...args) },
    },
    SUPABASE_URL: 'http://fake.test',
    SUPABASE_ANON_KEY: 'anon',
  };
});

import { fetchPollSettings, fetchStaffQueue, fetchUnservedVisits, invokeQueueAction } from './queue';

// Node built-ins without @types/node (apps/mobile types only jest): typed locally, loaded through jest.
declare const __dirname: string;
const { readFileSync } = jest.requireActual<{ readFileSync: (path: string, encoding: 'utf8') => string }>('fs');
const { join } = jest.requireActual<{ join: (...parts: string[]) => string }>('path');

const CENTER_A = 'aaaaaaaa-0000-4000-8000-00000000000a';
const ORDER_1 = '33333333-0000-4000-8000-000000000001';
const VISIT_1 = '22222222-0000-4000-8000-000000000001';
const KEY_1 = '44444444-0000-4000-8000-000000000001';

const ROW = {
  visit_id: VISIT_1,
  center_id: CENTER_A,
  service_day: '2026-12-10',
  token_no: 12,
  visit_status: 'active',
  member_name: 'E2E Member',
  is_own: false,
  tea_order_id: ORDER_1,
  tea_state: 'queued',
  tea_label: 'Ginger',
  temperature_label: 'Warm',
  surprise: false,
  tea_queued_at: '2026-12-10T05:00:00.000+00:00',
  tea_state_changed_at: '2026-12-10T05:00:00.000+00:00',
  shake_order_id: '33333333-0000-4000-8000-000000000002',
  shake_state: 'locked',
  shake_label: 'Vanilla',
  shake_queued_at: null,
  shake_state_changed_at: '2026-12-10T05:00:00.000+00:00',
  refunded: false,
};

/** Builder calls after `from(...)`, by method name. */
const callsOf = (name: string) => mockCalls.filter(([m]) => m === name).map(([, args]) => args);
const columnsOf = (selectArg: unknown) =>
  String(selectArg)
    .split(',')
    .map((c) => c.trim())
    .filter((c) => c.length > 0);
/** Methods that narrow the rows (PostgREST filters), as opposed to select/order/range/modifiers. */
const FILTERS = new Set([
  'eq', 'neq', 'gt', 'gte', 'lt', 'lte', 'like', 'ilike', 'is', 'in', 'contains', 'containedBy', 'match', 'not', 'or',
  'filter', 'textSearch', 'overlaps', 'rangeGt', 'rangeGte', 'rangeLt', 'rangeLte', 'rangeAdjacent',
]);
const filterCalls = () => mockCalls.filter(([m]) => FILTERS.has(m));

const httpError = (status: number, body: unknown): Reply => ({
  data: null,
  error: new FunctionsHttpError(new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })),
});
const bodyOfCall = (n: number): unknown => {
  const raw = mockInvoke.mock.calls[n]![1]?.body;
  return typeof raw === 'string' ? JSON.parse(raw) : raw;
};

beforeEach(() => {
  mockCalls.length = 0;
  mockResult.current = { data: [], error: null };
  mockInvoke.mockReset();
});

describe('lib/queue reads (AC-19a, AC-28, AC-31)', () => {
  it('staff_queue query: explicit columns = STAFF_QUEUE_COLUMNS (no `*`), exactly center_id + visit_status filters', async () => {
    mockResult.current = { data: [ROW], error: null };
    const rows = await fetchStaffQueue(CENTER_A);
    expect(rows).toEqual([ROW]);

    expect(callsOf('from')).toEqual([['staff_queue']]);
    const selects = callsOf('select');
    expect(selects).toHaveLength(1);
    const columns = columnsOf(selects[0]![0]);
    expect(columns).not.toContain('*');
    expect([...columns].sort()).toEqual([...STAFF_QUEUE_COLUMNS].sort());
    expect(columns).toHaveLength(STAFF_QUEUE_COLUMNS.length);

    // Exactly the two filters, nothing else narrows the read.
    const filters = filterCalls();
    expect(filters).toHaveLength(2);
    expect(filters).toEqual(
      expect.arrayContaining([
        ['eq', ['center_id', CENTER_A]],
        ['eq', ['visit_status', 'active']],
      ]),
    );

    // A PostgREST error rejects (the hook turns it into "Reconnecting…").
    mockResult.current = { data: null, error: { message: 'boom', code: '500' } };
    await expect(fetchStaffQueue(CENTER_A)).rejects.toBeDefined();
  });

  it('STAFF_QUEUE_COLUMNS is imported from @wp/domain, no local copy (architect P-3)', () => {
    const src = readFileSync(join(__dirname, 'queue.ts'), 'utf8');
    expect(src).toMatch(/import\s*\{[^}]*\bSTAFF_QUEUE_COLUMNS\b[^}]*\}\s*from\s*['"]@wp\/domain['"]/);
    // No column list of its own (a view column that only the list would name).
    expect(src).not.toMatch(/['"]tea_state_changed_at['"]/);
    expect(src).not.toMatch(/['"]shake_state_changed_at['"]/);
  });

  it('unserved query: order + range', async () => {
    mockResult.current = { data: [ROW], error: null };
    expect(await fetchUnservedVisits(CENTER_A, 0)).toEqual([ROW]);
    expect(callsOf('from')).toEqual([['staff_unserved_visits']]);
    expect(filterCalls()).toEqual([['eq', ['center_id', CENTER_A]]]);
    const orders = callsOf('order');
    expect(orders).toHaveLength(2);
    expect(orders[0]![0]).toBe('service_day');
    expect(orders[0]![1]).toMatchObject({ ascending: false });
    expect(orders[1]![0]).toBe('token_no');
    expect(orders[1]![1]).toMatchObject({ ascending: false });
    expect(callsOf('range')).toEqual([[0, 49]]);

    mockCalls.length = 0;
    await fetchUnservedVisits(CENTER_A, 50);
    expect(callsOf('range')).toEqual([[50, 99]]);
    expect(filterCalls()).toEqual([['eq', ['center_id', CENTER_A]]]);

    mockResult.current = { data: null, error: { message: 'boom', code: '500' } };
    await expect(fetchUnservedVisits(CENTER_A, 0)).rejects.toBeDefined();
  });

  it('settings: invalid value → 2000', async () => {
    mockResult.current = { data: { staff_poll_interval_ms: 3000 }, error: null };
    expect(await fetchPollSettings()).toBe(3000);
    expect(callsOf('from')).toEqual([['platform_settings']]);
    const selects = callsOf('select');
    expect(selects).toHaveLength(1);
    expect(columnsOf(selects[0]![0])).toEqual(['staff_poll_interval_ms']);
    expect(callsOf('maybeSingle')).toHaveLength(1);

    for (const ok of [1000, 2000, 30000]) {
      mockResult.current = { data: { staff_poll_interval_ms: ok }, error: null };
      expect(await fetchPollSettings()).toBe(ok);
    }
    for (const bad of [999, 30001, 1500.5, Number.NaN, '3000', null, undefined]) {
      mockResult.current = { data: { staff_poll_interval_ms: bad }, error: null };
      expect(await fetchPollSettings()).toBe(2000);
    }
    // No readable row (e.g. RLS gives 0 rows) → the default.
    mockResult.current = { data: null, error: null };
    expect(await fetchPollSettings()).toBe(2000);

    mockResult.current = { data: null, error: { message: 'boom', code: '500' } };
    await expect(fetchPollSettings()).rejects.toBeDefined();
  });
});

describe('lib/queue invokeQueueAction (AC-29; D-48 applied to staff actions)', () => {
  // 11 A5 (E-16): `advance` retired; the action-agnostic transport is exercised with a `start` body.
  const ADVANCE = { action: 'start' as const, idempotencyKey: KEY_1, orderId: ORDER_1 };
  const TEA_DONE = { action: 'tea_done' as const, idempotencyKey: KEY_1, visitId: VISIT_1 };

  afterEach(() => {
    jest.useRealTimers();
  });

  it('invoke has region ap-south-1; 5xx/network/10 s → no_answer; 4xx → refused with code', async () => {
    // 200 → ok with the server body; the body is sent unchanged, pinned to ap-south-1.
    const okBody = { ok: true, noop: false, orderId: ORDER_1, state: 'preparing', tokenNo: 12 };
    mockInvoke.mockResolvedValueOnce({ data: okBody, error: null });
    await expect(invokeQueueAction(ADVANCE)).resolves.toEqual({ kind: 'ok', body: okBody });
    expect(mockInvoke).toHaveBeenCalledTimes(1);
    expect(mockInvoke.mock.calls[0]![0]).toBe('queue-action');
    expect(mockInvoke.mock.calls[0]![1]?.region).toBe(FunctionRegion.ApSouth1);
    expect(mockInvoke.mock.calls[0]![1]?.region).toBe('ap-south-1');
    expect(bodyOfCall(0)).toEqual(ADVANCE);

    // Action-agnostic: any request body goes through unchanged.
    mockInvoke.mockResolvedValueOnce({ data: { ok: true, noop: true }, error: null });
    await expect(invokeQueueAction(TEA_DONE)).resolves.toMatchObject({ kind: 'ok' });
    expect(bodyOfCall(1)).toEqual(TEA_DONE);
    expect(mockInvoke.mock.calls[1]![1]?.region).toBe('ap-south-1');

    // 4xx → refused with the server's code and body.
    const changed = { ok: false, code: 'state_changed', currentState: 'served', tokenNo: 12 };
    mockInvoke.mockResolvedValueOnce(httpError(409, changed));
    await expect(invokeQueueAction(ADVANCE)).resolves.toEqual({ kind: 'refused', status: 409, code: 'state_changed', body: changed });
    for (const [status, code] of [
      [400, 'reason_required'],
      [403, 'forbidden'],
      [404, 'not_found'],
      [409, 'visit_not_active'],
      [429, 'rate_limited'],
    ] as const) {
      mockInvoke.mockResolvedValueOnce(httpError(status, { ok: false, code }));
      await expect(invokeQueueAction(ADVANCE)).resolves.toMatchObject({ kind: 'refused', status, code });
    }

    // 5xx, network error, a throw → no answer (never a rejection).
    for (const status of [500, 502, 503, 504]) {
      mockInvoke.mockResolvedValueOnce(httpError(status, { ok: false, code: 'error' }));
      await expect(invokeQueueAction(ADVANCE)).resolves.toEqual({ kind: 'no_answer' });
    }
    mockInvoke.mockResolvedValueOnce({ data: null, error: new FunctionsFetchError(new TypeError('Network request failed')) });
    await expect(invokeQueueAction(ADVANCE)).resolves.toEqual({ kind: 'no_answer' });
    mockInvoke.mockRejectedValueOnce(new TypeError('Network request failed'));
    await expect(invokeQueueAction(ADVANCE)).resolves.toEqual({ kind: 'no_answer' });

    // No reply within QUEUE_ACTION_TIMEOUT_MS (10 s) → no answer, and the request is aborted.
    expect(QUEUE_ACTION_TIMEOUT_MS).toBe(10_000);
    jest.useFakeTimers();
    let signal: AbortSignal | undefined;
    mockInvoke.mockImplementationOnce((_name, options) => {
      signal = options?.signal;
      return new Promise<Reply>((resolve) => {
        options?.signal?.addEventListener('abort', () =>
          resolve({ data: null, error: new FunctionsFetchError(new Error('aborted')) }),
        );
      });
    });
    const state: { settled: boolean; value?: unknown } = { settled: false };
    void invokeQueueAction(ADVANCE).then((value: unknown) => {
      state.settled = true;
      state.value = value;
    });
    await jest.advanceTimersByTimeAsync(9_999);
    expect(state.settled).toBe(false);
    await jest.advanceTimersByTimeAsync(1);
    expect(state.settled).toBe(true);
    expect(state.value).toEqual({ kind: 'no_answer' });
    expect(signal).toBeDefined();
    expect(signal?.aborted).toBe(true);
  });
});

// 10 S10 (W-CARDS; spec AC-22, D-56 amended by D-68): the staff queue and Not served reads select
// `STAFF_QUEUE_COLUMNS`, which holds `ice_label` since S6, and hand the row's `ice_label` (or null) to the cards
// unchanged. Green on arrival (S6 shipped the column list); listed as a guard for S10.
describe('10 S10: staff reads carry ice_label (AC-22)', () => {
  it('fetchStaffQueue selects ice_label and returns it as read (value or null)', async () => {
    const rows = [
      { ...ROW, ice_label: 'With ice' },
      { ...ROW, visit_id: '22222222-0000-4000-8000-000000000002', ice_label: null },
    ];
    mockResult.current = { data: rows, error: null };
    await expect(fetchStaffQueue(CENTER_A)).resolves.toEqual(rows);
    expect(columnsOf(callsOf('select')[0]![0])).toContain('ice_label');
  });
  it('fetchUnservedVisits reads ice_label too (select=* as today, or a list naming it) and returns it as read', async () => {
    const rows = [{ ...ROW, ice_label: 'Without ice' }];
    mockResult.current = { data: rows, error: null };
    await expect(fetchUnservedVisits(CENTER_A, 0)).resolves.toEqual(rows);
    const selects = callsOf('select');
    expect(selects).toHaveLength(1);
    const columns = columnsOf(selects[0]![0]);
    if (columns.join(',') !== '*') expect(columns).toContain('ice_label');
  });
});
