// 08-A A7 (spec API §1, FR-1, FR-2; AC-A1, AC-A2, AC-A7 monitor half, AC-A13 monitor paging; Risk 1; Test strategy
// §3 rows A1, A2, A7, A13). `apps/web/lib/queue-monitor-query.ts` → `loadQueueMonitor(centerId)`:
// - read 1: `centers.select('timezone').eq('id', centerId).maybeSingle()`; the timezone goes through
//   `centerServiceDay` (service-day.ts, FR-2): unreadable (error, 0 rows, '', 'Not/AZone', not a string) → null and
//   **no visits request** (no Asia/Kolkata fallback);
// - read 2, keyset-paged by token_no in pages of 1000:
//   `visits.select('token_no, kind, orders!orders_visit_center_fk(kind, state, queued_at)')
//     .eq('center_id', centerId).eq('service_day', T).eq('status', 'active').order('token_no').limit(1000)`
//   + `.gt('token_no', last)` from page 2; the FK hint is load-bearing (Risk 1: `orders_visit_fk` joins on user_id,
//   which is null for guest orders);
// - every read `.abortSignal(AbortSignal.timeout(8_000))`; any error or null data on any read → null (no partial);
// - aggregation: rows = orders in queued|preparing only, `visitKind` from visits.kind, grouped by order kind, sorted by
//   queued_at asc then token_no asc; `open` = row counts by state; `context.teaServed` = tea orders in served,
//   `context.shakeLocked` = shake orders in locked; `serverNow` = new Date().toISOString() at read time.
// `supabaseServer` is mocked (fake PostgREST builder); `service-day.ts` is the real module (W1a). No network.
// Fixture-style ids only; no names, no phones.
// Red at the test commit: `apps/web/lib/queue-monitor-query.ts` does not exist ("Cannot find module" from load()).
// 11 E-13 (A9, 11-A part; spec Console, AC-33 [A compat]): rows = orders in queued|preparing|ready; `open` = counts
// {queued, preparing, ready}; the select is unchanged (no owner column: tokens only).
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';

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

// ---- local copy of the API §1 contract (never imported) ----
type MonitorRow = { tokenNo: number; visitKind: 'member' | 'guest'; kind: 'tea' | 'shake'; state: 'queued' | 'preparing' | 'ready'; queuedAt: string };
type MonitorSnapshot = {
  serviceDay: string;
  serverNow: string;
  timezone: string;
  tea: MonitorRow[];
  shake: MonitorRow[];
  open: { tea: { queued: number; preparing: number; ready: number }; shake: { queued: number; preparing: number; ready: number } };
  context: { teaServed: number; shakeLocked: number };
};
type QueryModule = { loadQueueMonitor(centerId: string): Promise<MonitorSnapshot | null> };
const QUERY_MODULE: string = '@/lib/queue-monitor-query';
const load = async () => (await import(/* @vite-ignore */ QUERY_MODULE)) as QueryModule;

// ---- fake PostgREST client ----
type Call = { method: string; args: unknown[] };
type Reply = { data: unknown; error: { message: string } | null } | 'reject';
let requests: { table: string; calls: Call[] }[] = [];

/** The n-th request (awaited builder) resolves to replies[n] ('reject' → the awaited builder rejects); an extra request rejects. */
function fakeClient(replies: Reply[]) {
  requests = [];
  return {
    from(table: string) {
      const req = { table, calls: [] as Call[] };
      const index = requests.length;
      requests.push(req);
      const builder: Record<string, unknown> = {};
      for (const method of [
        'select', 'eq', 'neq', 'gt', 'gte', 'lt', 'lte', 'in', 'is', 'not', 'or', 'filter', 'match',
        'order', 'limit', 'range', 'abortSignal', 'maybeSingle', 'single',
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
const fail: Reply = { data: null, error: { message: 'boom' } };
const callsOf = (req: { calls: Call[] }, method: string) => req.calls.filter((c) => c.method === method).map((c) => c.args);

// ---- fixtures ----
const CENTER = '10000000-0000-4000-8000-0000000000a1';
const NOW_ISO = '2026-12-16T05:00:00.000Z'; // 10:30 IST → service day 2026-12-16 in Asia/Kolkata
const SELECT = 'token_no, kind, orders!orders_visit_center_fk(kind, state, queued_at)';
type OrderRow = { kind: 'tea' | 'shake'; state: string; queued_at: string | null };
type VisitRow = { token_no: number; kind: 'member' | 'guest'; orders: OrderRow[] };
const q = (hms: string) => `2026-12-16T${hms}+00:00`;

/** n active visits with tokens from..from+n-1, each a member visit with a queued tea and a locked shake. */
function visits(from: number, n: number): VisitRow[] {
  return Array.from({ length: n }, (_, i) => ({
    token_no: from + i,
    kind: 'member' as const,
    orders: [
      { kind: 'tea' as const, state: 'queued', queued_at: q('04:00:00.000000') },
      { kind: 'shake' as const, state: 'locked', queued_at: null },
    ],
  }));
}

let timeoutSpy: MockInstance<(ms: number) => AbortSignal>;
beforeEach(() => {
  vi.mocked(supabaseServer).mockReset();
  vi.useFakeTimers({ toFake: ['Date'], now: Date.parse(NOW_ISO) });
  timeoutSpy = vi.spyOn(AbortSignal, 'timeout');
});
afterEach(() => {
  timeoutSpy.mockRestore();
  vi.useRealTimers();
});

describe('queue-monitor-query: reads (API §1, Risk 1)', () => {
  it('read 1 = centers select(timezone).eq(id, centerId).maybeSingle(); read 2 = visits with the exact select string incl. orders!orders_visit_center_fk', async () => {
    const { loadQueueMonitor } = await load();
    use([ok({ timezone: 'Asia/Kolkata' }), ok([])]);
    const snap = await loadQueueMonitor(CENTER);
    expect(snap).not.toBeNull();
    expect(requests.map((r) => r.table)).toEqual(['centers', 'visits']);
    const [centers, visitsReq] = requests as [{ table: string; calls: Call[] }, { table: string; calls: Call[] }];
    expect(callsOf(centers, 'select')).toEqual([['timezone']]);
    expect(callsOf(centers, 'eq')).toEqual([['id', CENTER]]);
    expect(callsOf(centers, 'maybeSingle')).toEqual([[]]);
    expect(callsOf(centers, 'single')).toEqual([]);
    expect(callsOf(visitsReq, 'select')).toEqual([[SELECT]]);
  });

  it('visits filters: eq center_id / service_day (center-local T) / status active, order(token_no) ascending, limit(1000), no gt on page 1, no other filter', async () => {
    const { loadQueueMonitor } = await load();
    use([ok({ timezone: 'Asia/Kolkata' }), ok([])]);
    await loadQueueMonitor(CENTER);
    const v = requests[1]!;
    expect(callsOf(v, 'eq').map((a) => JSON.stringify(a)).sort()).toEqual(
      [['center_id', CENTER], ['service_day', '2026-12-16'], ['status', 'active']].map((a) => JSON.stringify(a)).sort(),
    );
    const order = callsOf(v, 'order');
    expect(order).toHaveLength(1);
    expect(order[0]![0]).toBe('token_no');
    if (order[0]!.length > 1) expect((order[0]![1] as { ascending?: boolean }).ascending).not.toBe(false);
    expect(callsOf(v, 'limit')).toEqual([[1000]]);
    expect(callsOf(v, 'gt')).toEqual([]);
    for (const m of ['neq', 'gte', 'lt', 'lte', 'in', 'is', 'not', 'or', 'filter', 'match', 'range', 'maybeSingle', 'single']) {
      expect(callsOf(v, m)).toEqual([]);
    }
  });

  it('service day comes from the center timezone, not UTC or Asia/Kolkata: Pacific/Kiritimati at 12:00Z → 2026-12-17', async () => {
    vi.setSystemTime(Date.parse('2026-12-16T12:00:00.000Z'));
    const { loadQueueMonitor } = await load();
    use([ok({ timezone: 'Pacific/Kiritimati' }), ok([])]);
    const snap = await loadQueueMonitor(CENTER);
    expect(callsOf(requests[1]!, 'eq')).toContainEqual(['service_day', '2026-12-17']);
    expect(snap!.serviceDay).toBe('2026-12-17');
    expect(snap!.timezone).toBe('Pacific/Kiritimati');
  });

  it('IST midnight boundary: 18:29:59.999Z reads 2026-12-16, 18:30:00.000Z reads 2026-12-17', async () => {
    const { loadQueueMonitor } = await load();
    vi.setSystemTime(Date.parse('2026-12-16T18:29:59.999Z'));
    use([ok({ timezone: 'Asia/Kolkata' }), ok([])]);
    expect((await loadQueueMonitor(CENTER))!.serviceDay).toBe('2026-12-16');
    expect(callsOf(requests[1]!, 'eq')).toContainEqual(['service_day', '2026-12-16']);
    vi.setSystemTime(Date.parse('2026-12-16T18:30:00.000Z'));
    use([ok({ timezone: 'Asia/Kolkata' }), ok([])]);
    expect((await loadQueueMonitor(CENTER))!.serviceDay).toBe('2026-12-17');
    expect(callsOf(requests[1]!, 'eq')).toContainEqual(['service_day', '2026-12-17']);
  });

  it('one shared deadline per call (ruling 15): AbortSignal.timeout called exactly once, with 8_000, and that same signal on every request (centers + each visits page)', async () => {
    const { loadQueueMonitor } = await load();
    use([ok({ timezone: 'Asia/Kolkata' }), ok(visits(1, 1000)), ok(visits(1001, 5))]);
    await loadQueueMonitor(CENTER);
    expect(requests).toHaveLength(3);
    expect(timeoutSpy).toHaveBeenCalledTimes(1);
    expect(timeoutSpy).toHaveBeenCalledWith(8_000);
    const deadline = timeoutSpy.mock.results[0]!.value as AbortSignal;
    expect(deadline).toBeInstanceOf(AbortSignal);
    for (const req of requests) {
      const sig = callsOf(req, 'abortSignal');
      expect(sig).toHaveLength(1);
      expect(sig[0]![0]).toBe(deadline);
    }
  });

  it('a second call creates its own deadline (one AbortSignal.timeout per call)', async () => {
    const { loadQueueMonitor } = await load();
    use([ok({ timezone: 'Asia/Kolkata' }), ok([])]);
    await loadQueueMonitor(CENTER);
    use([ok({ timezone: 'Asia/Kolkata' }), ok([])]);
    await loadQueueMonitor(CENTER);
    expect(timeoutSpy).toHaveBeenCalledTimes(2);
    expect(timeoutSpy.mock.calls).toEqual([[8_000], [8_000]]);
  });

  it('AC-A2 least data: the visits select names no id, user_id or membership_id (and no name/phone/label column)', async () => {
    const { loadQueueMonitor } = await load();
    use([ok({ timezone: 'Asia/Kolkata' }), ok([])]);
    await loadQueueMonitor(CENTER);
    const select = String(callsOf(requests[1]!, 'select')[0]![0]);
    const columns = select.replace(/orders!orders_visit_center_fk/, 'orders').split(/[(),]/).map((s) => s.trim()).filter(Boolean);
    expect(columns.sort()).toEqual(['kind', 'kind', 'orders', 'queued_at', 'state', 'token_no']);
    for (const banned of ['id', 'user_id', 'membership_id', 'visit_id', 'center_id', 'display_name', 'phone', 'label']) {
      expect(columns).not.toContain(banned);
    }
    expect(select).not.toContain('orders_visit_fk(');
  });
});

describe('queue-monitor-query: paging past max_rows 1000 (AC-A13)', () => {
  it('exactly 1000 visits → a second request with gt(token_no, 1000th token), empty → stop; all 1000 tea rows kept', async () => {
    const { loadQueueMonitor } = await load();
    const page1 = visits(1, 1000);
    use([ok({ timezone: 'Asia/Kolkata' }), ok(page1), ok([])]);
    const snap = await loadQueueMonitor(CENTER);
    expect(requests.map((r) => r.table)).toEqual(['centers', 'visits', 'visits']);
    expect(callsOf(requests[1]!, 'gt')).toEqual([]);
    expect(callsOf(requests[2]!, 'gt')).toEqual([['token_no', 1000]]);
    expect(callsOf(requests[2]!, 'select')).toEqual([[SELECT]]);
    expect(callsOf(requests[2]!, 'limit')).toEqual([[1000]]);
    expect(callsOf(requests[2]!, 'eq').map((a) => JSON.stringify(a)).sort()).toEqual(
      [['center_id', CENTER], ['service_day', '2026-12-16'], ['status', 'active']].map((a) => JSON.stringify(a)).sort(),
    );
    expect(snap!.tea).toHaveLength(1000);
    expect(snap!.open.tea).toEqual({ queued: 1000, preparing: 0, ready: 0 });
    expect(snap!.context.shakeLocked).toBe(1000);
  });

  it('1001 visits → two visits pages (1000 + 1), the second with gt(token_no, 1000); 1001 rows', async () => {
    const { loadQueueMonitor } = await load();
    use([ok({ timezone: 'Asia/Kolkata' }), ok(visits(1, 1000)), ok(visits(1001, 1))]);
    const snap = await loadQueueMonitor(CENTER);
    expect(requests).toHaveLength(3);
    expect(callsOf(requests[2]!, 'gt')).toEqual([['token_no', 1000]]);
    expect(snap!.tea).toHaveLength(1001);
    expect(snap!.tea.map((r) => r.tokenNo)).toEqual(Array.from({ length: 1001 }, (_, i) => i + 1));
  });

  it('a short first page (999) stops: one visits request only', async () => {
    const { loadQueueMonitor } = await load();
    use([ok({ timezone: 'Asia/Kolkata' }), ok(visits(1, 999))]);
    const snap = await loadQueueMonitor(CENTER);
    expect(requests).toHaveLength(2);
    expect(snap!.tea).toHaveLength(999);
  });

  it('the keyset cursor is the last token of the page as returned (gaps allowed): page ending at token 2400 → gt(token_no, 2400)', async () => {
    const { loadQueueMonitor } = await load();
    const page1 = visits(1401, 1000); // 1401..2400
    use([ok({ timezone: 'Asia/Kolkata' }), ok(page1), ok(visits(2401, 2))]);
    await loadQueueMonitor(CENTER);
    expect(callsOf(requests[2]!, 'gt')).toEqual([['token_no', 2400]]);
  });

  for (const [name, second] of [
    ['an error on page 2', fail],
    ['null data without an error on page 2', ok(null)],
    ['a rejected page 2', 'reject'],
  ] as const) {
    it(`${name} → null (never partial rows)`, async () => {
      const { loadQueueMonitor } = await load();
      use([ok({ timezone: 'Asia/Kolkata' }), ok(visits(1, 1000)), second]);
      expect(await loadQueueMonitor(CENTER)).toBeNull();
      expect(requests).toHaveLength(3);
    });
  }

  for (const [name, first] of [
    ['an error on page 1', fail],
    ['null data without an error on page 1', ok(null)],
    ['a rejected page 1', 'reject'],
  ] as const) {
    it(`${name} → null, no further request`, async () => {
      const { loadQueueMonitor } = await load();
      use([ok({ timezone: 'Asia/Kolkata' }), first]);
      expect(await loadQueueMonitor(CENTER)).toBeNull();
      expect(requests).toHaveLength(2);
    });
  }
});

describe('queue-monitor-query: unreadable timezone → null, no visits request (FR-2, AC-A7, no fallback)', () => {
  for (const [name, reply] of [
    ["timezone ''", ok({ timezone: '' })],
    ["timezone '   '", ok({ timezone: '   ' })],
    ["timezone 'Not/AZone'", ok({ timezone: 'Not/AZone' })],
    ['timezone null', ok({ timezone: null })],
    ['timezone 123', ok({ timezone: 123 })],
    ['0 rows (data null)', ok(null)],
    ['a read error', fail],
    ['a rejected centers read', 'reject'],
  ] as const) {
    it(`${name} → null; only the centers request was sent`, async () => {
      const { loadQueueMonitor } = await load();
      use([reply, ok([])]);
      expect(await loadQueueMonitor(CENTER)).toBeNull();
      expect(requests.map((r) => r.table)).toEqual(['centers']);
    });
  }
});

describe('queue-monitor-query: aggregation (AC-A1, AC-A2)', () => {
  // Every order state appears: locked, served, completed and cancelled orders are never rows.
  const DAY: VisitRow[] = [
    { token_no: 1, kind: 'member', orders: [
      { kind: 'tea', state: 'queued', queued_at: q('04:10:05.000000') },
      { kind: 'shake', state: 'locked', queued_at: null },
    ] },
    { token_no: 2, kind: 'guest', orders: [
      { kind: 'tea', state: 'preparing', queued_at: q('04:10:01.000000') },
      { kind: 'shake', state: 'locked', queued_at: null },
    ] },
    { token_no: 3, kind: 'member', orders: [
      { kind: 'tea', state: 'completed', queued_at: q('04:00:00.000000') },
      { kind: 'shake', state: 'queued', queued_at: q('04:13:00.000000') },
    ] },
    { token_no: 4, kind: 'guest', orders: [
      { kind: 'tea', state: 'served', queued_at: q('04:01:00.000000') },
      { kind: 'shake', state: 'locked', queued_at: null },
    ] },
    { token_no: 5, kind: 'member', orders: [
      { kind: 'shake', state: 'preparing', queued_at: q('04:12:00.000000') }, // embed order is not guaranteed
      { kind: 'tea', state: 'completed', queued_at: q('04:02:00.000000') },
    ] },
    { token_no: 6, kind: 'guest', orders: [
      { kind: 'tea', state: 'cancelled', queued_at: q('04:03:00.000000') },
      { kind: 'shake', state: 'cancelled', queued_at: null },
    ] },
  ];

  it('rows = queued|preparing only, grouped by order kind, sorted by queued_at (a later-unlocked shake with a lower token sorts after); guest rows kept with visitKind guest', async () => {
    const { loadQueueMonitor } = await load();
    use([ok({ timezone: 'Asia/Kolkata' }), ok(DAY)]);
    const snap = await loadQueueMonitor(CENTER);
    expect(snap!.tea).toEqual([
      { tokenNo: 2, visitKind: 'guest', kind: 'tea', state: 'preparing', queuedAt: q('04:10:01.000000') },
      { tokenNo: 1, visitKind: 'member', kind: 'tea', state: 'queued', queuedAt: q('04:10:05.000000') },
    ]);
    expect(snap!.shake).toEqual([
      { tokenNo: 5, visitKind: 'member', kind: 'shake', state: 'preparing', queuedAt: q('04:12:00.000000') },
      { tokenNo: 3, visitKind: 'member', kind: 'shake', state: 'queued', queuedAt: q('04:13:00.000000') },
    ]);
  });

  it('open counts by state; context.teaServed = tea served, context.shakeLocked = every locked shake; cancelled/completed counted nowhere', async () => {
    const { loadQueueMonitor } = await load();
    use([ok({ timezone: 'Asia/Kolkata' }), ok(DAY)]);
    const snap = await loadQueueMonitor(CENTER);
    expect(snap!.open).toEqual({ tea: { queued: 1, preparing: 1, ready: 0 }, shake: { queued: 1, preparing: 1, ready: 0 } });
    expect(snap!.context).toEqual({ teaServed: 1, shakeLocked: 3 });
  });

  it('11 AC-33: ready orders are open rows (sorted with the others by queued_at, then token) and counted as ready; served/locked still are not', async () => {
    const { loadQueueMonitor } = await load();
    const withReady: VisitRow[] = [
      ...DAY,
      { token_no: 7, kind: 'member', orders: [
        { kind: 'tea', state: 'ready', queued_at: q('04:10:03.000000') },
        { kind: 'shake', state: 'locked', queued_at: null },
      ] },
      { token_no: 8, kind: 'guest', orders: [
        { kind: 'shake', state: 'ready', queued_at: q('04:11:00.000000') },
        { kind: 'tea', state: 'completed', queued_at: q('04:04:00.000000') },
      ] },
    ];
    use([ok({ timezone: 'Asia/Kolkata' }), ok(withReady)]);
    const snap = await loadQueueMonitor(CENTER);
    expect(snap!.tea).toEqual([
      { tokenNo: 2, visitKind: 'guest', kind: 'tea', state: 'preparing', queuedAt: q('04:10:01.000000') },
      { tokenNo: 7, visitKind: 'member', kind: 'tea', state: 'ready', queuedAt: q('04:10:03.000000') },
      { tokenNo: 1, visitKind: 'member', kind: 'tea', state: 'queued', queuedAt: q('04:10:05.000000') },
    ]);
    expect(snap!.shake).toEqual([
      { tokenNo: 8, visitKind: 'guest', kind: 'shake', state: 'ready', queuedAt: q('04:11:00.000000') },
      { tokenNo: 5, visitKind: 'member', kind: 'shake', state: 'preparing', queuedAt: q('04:12:00.000000') },
      { tokenNo: 3, visitKind: 'member', kind: 'shake', state: 'queued', queuedAt: q('04:13:00.000000') },
    ]);
    expect(snap!.open).toEqual({ tea: { queued: 1, preparing: 1, ready: 1 }, shake: { queued: 1, preparing: 1, ready: 1 } });
    expect(snap!.context).toEqual({ teaServed: 1, shakeLocked: 4 });
    expect(callsOf(requests[1]!, 'select')).toEqual([[SELECT]]);
  });

  it('a tie on the same queued_at string sorts by token_no ascending, whatever the returned order', async () => {
    const { loadQueueMonitor } = await load();
    const same = q('04:20:00.000000');
    const tie: VisitRow[] = [9, 4, 7].map((t) => ({
      token_no: t,
      kind: 'member' as const,
      orders: [
        { kind: 'tea' as const, state: 'completed', queued_at: q('04:00:00.000000') },
        { kind: 'shake' as const, state: 'queued', queued_at: same },
      ],
    }));
    use([ok({ timezone: 'Asia/Kolkata' }), ok(tie)]);
    const snap = await loadQueueMonitor(CENTER);
    expect(snap!.shake.map((r) => r.tokenNo)).toEqual([4, 7, 9]);
    expect(snap!.tea).toEqual([]);
  });

  it('ruling 10: sort is code-unit string order of queuedAt, so microseconds count (…:00.12 < …:00.123001 < …:00.123999; Date.parse would tie the last two)', async () => {
    const { loadQueueMonitor } = await load();
    const mk = (t: number, queuedAt: string): VisitRow => ({
      token_no: t,
      kind: 'member',
      orders: [
        { kind: 'tea', state: 'completed', queued_at: q('04:00:00.000000') },
        { kind: 'shake', state: 'queued', queued_at: queuedAt },
      ],
    });
    // token 3 has the earlier µs but the higher token: a Date.parse tie would put token 2 first
    use([ok({ timezone: 'Asia/Kolkata' }), ok([mk(2, q('04:20:00.123999')), mk(3, q('04:20:00.123001')), mk(4, q('04:20:00.12'))])]);
    const snap = await loadQueueMonitor(CENTER);
    expect(snap!.shake.map((r) => r.tokenNo)).toEqual([4, 3, 2]); // .12 (= .120000, trimmed by Postgres) < .123001 < .123999
    expect(snap!.shake.map((r) => r.queuedAt)).toEqual([q('04:20:00.12'), q('04:20:00.123001'), q('04:20:00.123999')]);
  });

  it('guest orders are never dropped: a day of guests only gives tea and shake rows with visitKind guest', async () => {
    const { loadQueueMonitor } = await load();
    const guests: VisitRow[] = [
      { token_no: 11, kind: 'guest', orders: [
        { kind: 'tea', state: 'queued', queued_at: q('04:30:00.000000') },
        { kind: 'shake', state: 'locked', queued_at: null },
      ] },
      { token_no: 12, kind: 'guest', orders: [
        { kind: 'tea', state: 'completed', queued_at: q('04:25:00.000000') },
        { kind: 'shake', state: 'queued', queued_at: q('04:31:00.000000') },
      ] },
    ];
    use([ok({ timezone: 'Asia/Kolkata' }), ok(guests)]);
    const snap = await loadQueueMonitor(CENTER);
    expect(snap!.tea.map((r) => [r.tokenNo, r.visitKind])).toEqual([[11, 'guest']]);
    expect(snap!.shake.map((r) => [r.tokenNo, r.visitKind])).toEqual([[12, 'guest']]);
    expect(snap!.open).toEqual({ tea: { queued: 1, preparing: 0, ready: 0 }, shake: { queued: 1, preparing: 0, ready: 0 } });
    expect(snap!.context).toEqual({ teaServed: 0, shakeLocked: 1 });
  });

  it('AC-A2 key sets exact: snapshot {serviceDay, serverNow, timezone, tea, shake, open, context}; row {tokenNo, visitKind, kind, state, queuedAt}', async () => {
    const { loadQueueMonitor } = await load();
    use([ok({ timezone: 'Asia/Kolkata' }), ok(DAY)]);
    const snap = (await loadQueueMonitor(CENTER))!;
    expect(Object.keys(snap).sort()).toEqual(['context', 'open', 'serverNow', 'serviceDay', 'shake', 'tea', 'timezone']);
    expect(Object.keys(snap.open).sort()).toEqual(['shake', 'tea']);
    expect(Object.keys(snap.open.tea).sort()).toEqual(['preparing', 'queued', 'ready']);
    expect(Object.keys(snap.open.shake).sort()).toEqual(['preparing', 'queued', 'ready']);
    expect(Object.keys(snap.context).sort()).toEqual(['shakeLocked', 'teaServed']);
    for (const row of [...snap.tea, ...snap.shake]) {
      expect(Object.keys(row).sort()).toEqual(['kind', 'queuedAt', 'state', 'tokenNo', 'visitKind']);
    }
  });

  it('serverNow = new Date().toISOString() at read time; serviceDay and timezone as read', async () => {
    const { loadQueueMonitor } = await load();
    use([ok({ timezone: 'Asia/Kolkata' }), ok(DAY)]);
    const snap = (await loadQueueMonitor(CENTER))!;
    expect(snap.serverNow).toBe(NOW_ISO);
    expect(snap.serviceDay).toBe('2026-12-16');
    expect(snap.timezone).toBe('Asia/Kolkata');
  });

  it('an empty day → empty lists and zero counts (not null)', async () => {
    const { loadQueueMonitor } = await load();
    use([ok({ timezone: 'Asia/Kolkata' }), ok([])]);
    expect(await loadQueueMonitor(CENTER)).toEqual({
      serviceDay: '2026-12-16',
      serverNow: NOW_ISO,
      timezone: 'Asia/Kolkata',
      tea: [],
      shake: [],
      open: { tea: { queued: 0, preparing: 0, ready: 0 }, shake: { queued: 0, preparing: 0, ready: 0 } },
      context: { teaServed: 0, shakeLocked: 0 },
    });
  });
});
