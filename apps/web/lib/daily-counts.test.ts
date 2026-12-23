// 08-A A9 (spec API §2–§2.6, §6, §8 P-A4/P-A5; FR-1, FR-2, FR-5; AC-A7..AC-A13 data layer; intent metrics 2 and 3;
// Test strategy §3 rows A7–A13). `apps/web/lib/daily-counts-query.ts`:
// - pure: `parseCountsDay(raw, today)` (window [T, T−6], fallback T, never echoes a bad value), `countsDays(T)`
//   ([T, T−1, …, T−6], UTC calendar arithmetic), `hourRows(counts)` (UI gap fill over the three sparse maps),
//   `aggregateDailyCounts({visits, creditBacks, timezone, day})` (R2 N-4, spec §9 38: no `days` in the input or the
//   result; the page alone reads the clock for T);
// - reads (fake client): `loadCenterTimezone(centerId)` = `centers.select('timezone').eq('id', id).maybeSingle()` through
//   `validTimezone` (no Asia/Kolkata fallback); `loadDailyCounts(centerId, day)` = that read, then visits keyset-paged by
//   token_no with `orders!orders_visit_center_fk(kind, state, queued_at, ready_at, served_at)` (Risk 1, 11 B6), and credit-backs
//   keyset-paged by id with `.gte('created_at', '<day − 1>T00:00:00Z')`; any page error or null data → null.
// Architect rulings (spec API §9): 17 no `abortSignal` on any request; 18 a rejected request → null in both loaders,
// and every request without a queued reply is recorded and asserted empty after each case; 19–21 need no test change.
// Expected values are hand-derived and written next to each case (metric 2: nearest rank = percentile_disc,
// `value[ceil(p·n) − 1]`; metric 3: outcomes per kind). `supabaseServer` is mocked; `service-day.ts` is the real
// module (W1a). No network. Fixture-style ids only; no names, no phones.
// Red at the test commit: `apps/web/lib/daily-counts-query.ts` does not exist ("Cannot find module" / "Failed to load
// url" from load(), ENOENT for the source check).
// 11 B6 (spec AC-33 [B], E-13, O-7 (a); ux §6 "Made and collected"; aligned edits, owner default under the owner's 23 Dec
// rule): the orders select adds `ready_at` (`queued_at, ready_at, served_at`); the result gains
// `madeAndCollected: { tea, shake }`, each `{ made, collected }` = WaitStats | null over the whole day (made = ready_at −
// queued_at, collected = served_at − ready_at, both timestamps set; orders without `ready_at` (days before R1.1) count in
// neither); the hourly and day waits keep served_at − queued_at. Fixture orders carry `ready_at` (null unless given).
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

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

// ---- local copy of the API §2 / §8 contract (never imported) ----
type OrderState = 'queued' | 'preparing' | 'ready' | 'served' | 'completed' | 'locked' | 'cancelled';
type VisitRow = {
  id: string;
  kind: 'member' | 'guest';
  status: 'active' | 'completed' | 'cancelled';
  end_reason: 'served' | 'staff_cancelled' | 'day_closed' | null;
  token_no: number;
  accepted_at: string;
  orders: { kind: 'tea' | 'shake'; state: OrderState; queued_at: string | null; ready_at: string | null; served_at: string | null }[];
};
type CreditBackRow = { id: string; visit_id: string; entry_type: 'refund' | 'adjustment' };
type KindCounts = { total: number; served: number; staffCancelled: number; dayClosed: number; active: number };
type WaitStats = { n: number; medianMs: number; p90Ms: number };
type MadeCollected = { made: WaitStats | null; collected: WaitStats | null };
type DailyCounts = {
  serviceDay: string;
  member: KindCounts;
  guest: KindCounts;
  creditBacks: { total: number; refund: number; adjustment: number };
  guestServed: { tea: number; shake: number };
  waits: { tea: { day: WaitStats | null; byHour: Record<number, WaitStats> }; shake: { day: WaitStats | null; byHour: Record<number, WaitStats> } };
  tokensUsed: number;
  visitsByHour: Record<number, { member: number; guest: number }>;
  peakHour: number | null;
  madeAndCollected: { tea: MadeCollected; shake: MadeCollected }; // 11 B6
};
type CountsModule = {
  parseCountsDay(raw: unknown, today: string): string;
  countsDays(today: string): string[];
  hourRows(c: DailyCounts): number[];
  loadCenterTimezone(centerId: string): Promise<string | null>;
  loadDailyCounts(centerId: string, day: string): Promise<DailyCounts | null>;
  aggregateDailyCounts(input: { visits: VisitRow[]; creditBacks: CreditBackRow[]; timezone: string; day: string }): DailyCounts;
};
const COUNTS_MODULE: string = '@/lib/daily-counts-query';
const load = async () => (await import(/* @vite-ignore */ COUNTS_MODULE)) as CountsModule;

// ---- fake PostgREST client: replies are queued per table, so the order of the visits and credit-back reads is free ----
type Call = { method: string; args: unknown[] };
type Reply = { data: unknown; error: { message: string } | null } | 'reject';
type Req = { table: string; calls: Call[] };
let requests: Req[] = [];
/** Requests with no queued reply (ruling 18: the loaders swallow rejections, so these are asserted empty in afterEach). */
let unexpected: string[] = [];

/** The n-th request to `table` resolves to replies[table][n] ('reject' → the awaited builder rejects); a request with no
 * queued reply is recorded in `unexpected` (asserted empty after every case) and rejects. */
function fakeClient(replies: Record<string, Reply[]>) {
  requests = [];
  unexpected = [];
  const used: Record<string, number> = {};
  return {
    from(table: string) {
      const req: Req = { table, calls: [] };
      const index = used[table] ?? 0;
      used[table] = index + 1;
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
        const reply = replies[table]?.[index];
        if (!reply) {
          unexpected.push(`${table}#${index + 1}`);
          return Promise.reject(new Error(`unexpected request #${index + 1} to ${table}`)).then(resolve, reject);
        }
        if (reply === 'reject') return Promise.reject(new Error('fetch failed')).then(resolve, reject);
        return Promise.resolve(reply).then(resolve, reject);
      };
      return builder;
    },
  };
}
function use(replies: Record<string, Reply[]>) {
  vi.mocked(supabaseServer).mockResolvedValue(fakeClient(replies) as never);
}
const ok = (data: unknown): Reply => ({ data, error: null });
const fail: Reply = { data: null, error: { message: 'boom' } };
const callsOf = (req: Req, method: string) => req.calls.filter((c) => c.method === method).map((c) => c.args);
const reqsTo = (table: string) => requests.filter((r) => r.table === table);
const keys = (o: object) => Object.keys(o).map(Number).sort((a, b) => a - b);

// ---- fixtures ----
const CENTER = '10000000-0000-4000-8000-0000000000a1';
const TZ = 'Asia/Kolkata';
const DAY = '2026-12-16';
const NOW_ISO = '2026-12-16T12:00:00.000Z'; // 17:30 IST → T = 2026-12-16 in Asia/Kolkata
const DAYS_T = ['2026-12-16', '2026-12-15', '2026-12-14', '2026-12-13', '2026-12-12', '2026-12-11', '2026-12-10'];
const VISITS_SELECT = 'id, kind, status, end_reason, token_no, accepted_at, orders!orders_visit_center_fk(kind, state, queued_at, ready_at, served_at)';
const CREDIT_SELECT = 'id, visit_id, entry_type';

/** IST wall time on 2026-12-16 → the PostgREST timestamptz text in UTC (IST = UTC + 5:30). */
function ist(hms: string): string {
  const [h, m, s] = hms.split(':') as [string, string, string];
  const [whole, frac = '0'] = s.split('.');
  const ms = Date.UTC(2026, 11, 16, Number(h), Number(m), Number(whole), Number(frac.padEnd(3, '0').slice(0, 3))) - 5.5 * 3_600_000;
  return new Date(ms).toISOString().replace('Z', '+00:00');
}
const vid = (n: number) => `20000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const cid = (n: number) => `30000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

type O = VisitRow['orders'][number];
const tea = (state: OrderState, queued: string | null, served: string | null = null, ready: string | null = null): O => ({
  kind: 'tea',
  state,
  queued_at: queued,
  ready_at: ready,
  served_at: served,
});
const shake = (state: OrderState, queued: string | null, served: string | null = null, ready: string | null = null): O => ({
  kind: 'shake',
  state,
  queued_at: queued,
  ready_at: ready,
  served_at: served,
});
/** 11 B6: no order of the day has a Ready time (days before R1.1). */
const NO_READY = { tea: { made: null, collected: null }, shake: { made: null, collected: null } };
function visit(n: number, kind: VisitRow['kind'], status: VisitRow['status'], endReason: VisitRow['end_reason'], accepted: string, orders: O[]): VisitRow {
  return { id: vid(n), kind, status, end_reason: endReason, token_no: n, accepted_at: accepted, orders };
}

/**
 * Golden day D at Asia/Kolkata (all times IST):
 *  #1 member completed/served, in 07:05; tea completed 07:05:00→07:06:00 (60 000); shake served 07:10:00→07:12:00 (120 000)
 *  #2 member cancelled/staff_cancelled, in 07:20; tea cancelled; shake cancelled (never unlocked). Refund.
 *  #3 member cancelled/day_closed, in 08:15; tea served 08:15:00→08:15:30 (30 000) kept; shake cancelled after unlock.
 *  #4 member active, in 10:40; tea preparing; shake locked.
 *  #5 member completed/served, in 10:50; tea completed 10:50:00→10:54:00 (240 000); shake served 10:58:00→11:01:00
 *     (180 000, bucket 10 by queued_at though served at 11). Linked adjustment.
 *  #6 guest completed/served, in 08:30; tea completed 08:30:00→08:31:30 (90 000); shake served 08:35:00→08:35:45 (45 000)
 *  #7 guest cancelled/staff_cancelled, in 08:40; tea served 08:40:00→08:42:00 (120 000) kept; shake cancelled (locked).
 *  #8 guest active, in 10:45; tea served 10:45:00→10:47:00 (120 000); shake locked.
 *  #9 guest active, in 10:55; tea queued 10:55; shake locked.
 */
function goldenVisits(): VisitRow[] {
  return [
    visit(1, 'member', 'completed', 'served', ist('07:05:00'), [tea('completed', ist('07:05:00'), ist('07:06:00')), shake('served', ist('07:10:00'), ist('07:12:00'))]),
    visit(2, 'member', 'cancelled', 'staff_cancelled', ist('07:20:00'), [tea('cancelled', ist('07:20:00')), shake('cancelled', null)]),
    visit(3, 'member', 'cancelled', 'day_closed', ist('08:15:00'), [tea('served', ist('08:15:00'), ist('08:15:30')), shake('cancelled', ist('08:16:00'))]),
    visit(4, 'member', 'active', null, ist('10:40:00'), [tea('preparing', ist('10:40:00')), shake('locked', null)]),
    visit(5, 'member', 'completed', 'served', ist('10:50:00'), [tea('completed', ist('10:50:00'), ist('10:54:00')), shake('served', ist('10:58:00'), ist('11:01:00'))]),
    visit(6, 'guest', 'completed', 'served', ist('08:30:00'), [tea('completed', ist('08:30:00'), ist('08:31:30')), shake('served', ist('08:35:00'), ist('08:35:45'))]),
    visit(7, 'guest', 'cancelled', 'staff_cancelled', ist('08:40:00'), [tea('served', ist('08:40:00'), ist('08:42:00')), shake('cancelled', null)]),
    visit(8, 'guest', 'active', null, ist('10:45:00'), [tea('served', ist('10:45:00'), ist('10:47:00')), shake('locked', null)]),
    visit(9, 'guest', 'active', null, ist('10:55:00'), [tea('queued', ist('10:55:00')), shake('locked', null)]),
  ];
}
/** Refund on #2, linked adjustment on #5; traps: a refund naming another day's visit, an adjustment naming guest #7. */
function goldenCreditBacks(): CreditBackRow[] {
  return [
    { id: cid(1), visit_id: vid(2), entry_type: 'refund' },
    { id: cid(2), visit_id: vid(5), entry_type: 'adjustment' },
    { id: cid(3), visit_id: '20000000-0000-4000-8000-0000000009ff', entry_type: 'refund' },
    { id: cid(4), visit_id: vid(7), entry_type: 'adjustment' },
  ];
}
const agg = (m: CountsModule, visits: VisitRow[], creditBacks: CreditBackRow[] = [], timezone = TZ, day = DAY) =>
  m.aggregateDailyCounts({ visits, creditBacks, timezone, day });

/** One served tea per wait value, every one queued in IST hour 9 (09:00 + i min), each its own guest visit. */
function teaWaits(waits: number[]): VisitRow[] {
  return waits.map((w, i) => {
    const queuedMs = Date.parse(ist(`09:${String(i).padStart(2, '0')}:00`));
    const served = new Date(queuedMs + w).toISOString().replace('Z', '+00:00');
    return visit(i + 1, 'guest', 'active', null, ist('09:00:00'), [tea('served', ist(`09:${String(i).padStart(2, '0')}:00`), served), shake('locked', null)]);
  });
}

beforeEach(() => {
  vi.mocked(supabaseServer).mockReset();
  requests = [];
  unexpected = [];
  vi.useFakeTimers({ toFake: ['Date'], now: Date.parse(NOW_ISO) });
});
afterEach(() => {
  vi.useRealTimers();
  expect(unexpected, 'requests with no queued reply').toEqual([]);
});

// ======================================================================================================================
describe('daily-counts: parseCountsDay (AC-A7, URL param untrusted)', () => {
  it('keeps T and each of T−1…T−6 (returns the same string)', async () => {
    const { parseCountsDay } = await load();
    for (const d of DAYS_T) expect(parseCountsDay(d, DAY)).toBe(d);
  });

  for (const [name, raw] of [
    ['T+1 2026-12-17', '2026-12-17'],
    ['T−7 2026-12-09', '2026-12-09'],
    ['2020-01-01', '2020-01-01'],
    ["'bogus'", 'bogus'],
    ["'2026-02-30'", '2026-02-30'],
    ["''", ''],
    ["' 2026-12-15' (leading space)", ' 2026-12-15'],
    ["'2026-12-15 ' (trailing space)", '2026-12-15 '],
    ["'2026-12-15\\n'", '2026-12-15\n'],
    ["'2026-12-15T00:00:00Z'", '2026-12-15T00:00:00Z'],
    ["'2026-12-1' (short)", '2026-12-1'],
    ["'20261215'", '20261215'],
    ["['2026-12-15'] (array)", ['2026-12-15']],
    ['undefined', undefined],
    ['null', null],
    ['20261215 (number)', 20261215],
    ['{} (object)', {}],
  ] as [string, unknown][]) {
    it(`${name} → T`, async () => {
      const { parseCountsDay } = await load();
      expect(parseCountsDay(raw, DAY)).toBe(DAY);
    });
  }

  it('window across a month end: T 2027-03-01 keeps 2027-02-23, refuses 2027-02-22; an impossible date that rolls over into the window (2027-02-29) → T, not echoed', async () => {
    const { parseCountsDay } = await load();
    expect(parseCountsDay('2027-02-23', '2027-03-01')).toBe('2027-02-23');
    expect(parseCountsDay('2027-02-28', '2027-03-01')).toBe('2027-02-28');
    expect(parseCountsDay('2027-02-22', '2027-03-01')).toBe('2027-03-01');
    expect(parseCountsDay('2027-02-29', '2027-03-01')).toBe('2027-03-01');
    expect(parseCountsDay('2026-11-31', '2026-12-03')).toBe('2026-12-03');
  });

  it('window across a year end: T 2027-01-02 keeps 2026-12-27, refuses 2026-12-26', async () => {
    const { parseCountsDay } = await load();
    expect(parseCountsDay('2026-12-27', '2027-01-02')).toBe('2026-12-27');
    expect(parseCountsDay('2026-12-26', '2027-01-02')).toBe('2027-01-02');
  });
});

describe('daily-counts: countsDays (AC-A7, UTC calendar arithmetic)', () => {
  it('2026-12-16 → [T, T−1, …, T−6]', async () => {
    const { countsDays } = await load();
    expect(countsDays('2026-12-16')).toEqual(DAYS_T);
  });

  it('across a month end (2027-03-03)', async () => {
    const { countsDays } = await load();
    expect(countsDays('2027-03-03')).toEqual(['2027-03-03', '2027-03-02', '2027-03-01', '2027-02-28', '2027-02-27', '2027-02-26', '2027-02-25']);
  });

  it('across a year end (2027-01-02)', async () => {
    const { countsDays } = await load();
    expect(countsDays('2027-01-02')).toEqual(['2027-01-02', '2027-01-01', '2026-12-31', '2026-12-30', '2026-12-29', '2026-12-28', '2026-12-27']);
  });

  it('across 29 Feb 2028 (leap year)', async () => {
    const { countsDays } = await load();
    expect(countsDays('2028-03-02')).toEqual(['2028-03-02', '2028-03-01', '2028-02-29', '2028-02-28', '2028-02-27', '2028-02-26', '2028-02-25']);
  });

  it('across a US DST change (2027-03-16 → 2027-03-10): plain dates, no hour drift', async () => {
    const { countsDays } = await load();
    expect(countsDays('2027-03-16')).toEqual(['2027-03-16', '2027-03-15', '2027-03-14', '2027-03-13', '2027-03-12', '2027-03-11', '2027-03-10']);
  });
});

// ======================================================================================================================
describe('daily-counts: aggregateDailyCounts golden day (AC-A8..A12, metric 3)', () => {
  it('serviceDay = input day; no `days` key (R2 N-4, spec §9 38)', async () => {
    const m = await load();
    const c = m.aggregateDailyCounts({ visits: goldenVisits(), creditBacks: [], timezone: TZ, day: '2026-12-14' });
    expect(c.serviceDay).toBe('2026-12-14');
    expect(c).not.toHaveProperty('days');
  });

  it('AC-A8 outcomes per kind: member {5, 2, 1, 1, 1}, guest {4, 1, 1, 0, 2}; outcomes sum to total', async () => {
    const m = await load();
    const c = agg(m, goldenVisits(), goldenCreditBacks());
    expect(c.member).toEqual({ total: 5, served: 2, staffCancelled: 1, dayClosed: 1, active: 1 });
    expect(c.guest).toEqual({ total: 4, served: 1, staffCancelled: 1, dayClosed: 0, active: 2 });
    for (const k of [c.member, c.guest]) expect(k.served + k.staffCancelled + k.dayClosed + k.active).toBe(k.total);
  });

  it('AC-A9 credit-backs: member visits of the day only, split by entry type → {total 2, refund 1, adjustment 1} (another day\'s visit and a guest visit never count)', async () => {
    const m = await load();
    expect(agg(m, goldenVisits(), goldenCreditBacks()).creditBacks).toEqual({ total: 2, refund: 1, adjustment: 1 });
  });

  it('AC-A9 credit-backs: only trap rows (unknown visit, guest visit) → all 0', async () => {
    const m = await load();
    const traps = goldenCreditBacks().slice(2);
    expect(agg(m, goldenVisits(), traps).creditBacks).toEqual({ total: 0, refund: 0, adjustment: 0 });
  });

  it('AC-A10 guest drinks served: teas in served|completed (#6, #7, #8) = 3, shakes in served (#6) = 1; member orders never', async () => {
    const m = await load();
    expect(agg(m, goldenVisits()).guestServed).toEqual({ tea: 3, shake: 1 });
  });

  it('AC-A10 a member-only day → guest drinks 0 even with served member teas and shakes', async () => {
    const m = await load();
    expect(agg(m, goldenVisits().filter((v) => v.kind === 'member')).guestServed).toEqual({ tea: 0, shake: 0 });
  });

  it('AC-A11 tea waits (members + guests): samples 30 000, 60 000, 90 000, 120 000, 120 000, 240 000 → day {6, 90 000, 240 000}; hours 7 {1, 60 000, 60 000}, 8 {3, 90 000, 120 000}, 10 {2, 120 000, 240 000}', async () => {
    const m = await load();
    const { tea: t } = agg(m, goldenVisits()).waits;
    expect(t.day).toEqual({ n: 6, medianMs: 90_000, p90Ms: 240_000 });
    expect(t.byHour).toEqual({
      7: { n: 1, medianMs: 60_000, p90Ms: 60_000 },
      8: { n: 3, medianMs: 90_000, p90Ms: 120_000 },
      10: { n: 2, medianMs: 120_000, p90Ms: 240_000 },
    });
  });

  it('AC-A11 shake waits (unlock → served): 45 000, 120 000, 180 000 → day {3, 120 000, 180 000}; #5 served at 11:01 buckets in 10 (queued 10:58)', async () => {
    const m = await load();
    const { shake: s } = agg(m, goldenVisits()).waits;
    expect(s.day).toEqual({ n: 3, medianMs: 120_000, p90Ms: 180_000 });
    expect(s.byHour).toEqual({
      7: { n: 1, medianMs: 120_000, p90Ms: 120_000 },
      8: { n: 1, medianMs: 45_000, p90Ms: 45_000 },
      10: { n: 1, medianMs: 180_000, p90Ms: 180_000 },
    });
    expect(keys(s.byHour)).not.toContain(11);
  });

  it('AC-A12 signals: tokensUsed 9; visitsByHour by accepted_at {7: 2/0, 8: 1/2, 10: 2/2}; peakHour 10 (4 visits)', async () => {
    const m = await load();
    const c = agg(m, goldenVisits());
    expect(c.tokensUsed).toBe(9);
    expect(c.visitsByHour).toEqual({ 7: { member: 2, guest: 0 }, 8: { member: 1, guest: 2 }, 10: { member: 2, guest: 2 } });
    expect(c.peakHour).toBe(10);
  });

  it('sparse data layer: exact key sets, no zero entries for hour 9, never extended to the current hour (17 IST)', async () => {
    const m = await load();
    const c = agg(m, goldenVisits());
    expect(keys(c.visitsByHour)).toEqual([7, 8, 10]);
    expect(keys(c.waits.tea.byHour)).toEqual([7, 8, 10]);
    expect(keys(c.waits.shake.byHour)).toEqual([7, 8, 10]);
    for (const map of [c.visitsByHour, c.waits.tea.byHour, c.waits.shake.byHour]) {
      expect(keys(map)).not.toContain(9);
      expect(keys(map)).not.toContain(17);
    }
  });

  it('the whole result for the golden day (key set exact)', async () => {
    const m = await load();
    expect(agg(m, goldenVisits(), goldenCreditBacks())).toEqual({
      serviceDay: DAY,
      member: { total: 5, served: 2, staffCancelled: 1, dayClosed: 1, active: 1 },
      guest: { total: 4, served: 1, staffCancelled: 1, dayClosed: 0, active: 2 },
      creditBacks: { total: 2, refund: 1, adjustment: 1 },
      guestServed: { tea: 3, shake: 1 },
      waits: {
        tea: {
          day: { n: 6, medianMs: 90_000, p90Ms: 240_000 },
          byHour: { 7: { n: 1, medianMs: 60_000, p90Ms: 60_000 }, 8: { n: 3, medianMs: 90_000, p90Ms: 120_000 }, 10: { n: 2, medianMs: 120_000, p90Ms: 240_000 } },
        },
        shake: {
          day: { n: 3, medianMs: 120_000, p90Ms: 180_000 },
          byHour: { 7: { n: 1, medianMs: 120_000, p90Ms: 120_000 }, 8: { n: 1, medianMs: 45_000, p90Ms: 45_000 }, 10: { n: 1, medianMs: 180_000, p90Ms: 180_000 } },
        },
      },
      tokensUsed: 9,
      visitsByHour: { 7: { member: 2, guest: 0 }, 8: { member: 1, guest: 2 }, 10: { member: 2, guest: 2 } },
      peakHour: 10,
      madeAndCollected: NO_READY,
    });
  });

  it('an empty day → zero counts, null waits, empty maps, tokensUsed 0, peakHour null (not null overall)', async () => {
    const m = await load();
    expect(agg(m, [], [])).toEqual({
      serviceDay: DAY,
      member: { total: 0, served: 0, staffCancelled: 0, dayClosed: 0, active: 0 },
      guest: { total: 0, served: 0, staffCancelled: 0, dayClosed: 0, active: 0 },
      creditBacks: { total: 0, refund: 0, adjustment: 0 },
      guestServed: { tea: 0, shake: 0 },
      waits: { tea: { day: null, byHour: {} }, shake: { day: null, byHour: {} } },
      tokensUsed: 0,
      visitsByHour: {},
      peakHour: null,
      madeAndCollected: NO_READY,
    });
  });

  it('a day with visits but no served order → waits day null and byHour {} for both kinds', async () => {
    const m = await load();
    const c = agg(m, [visit(1, 'member', 'active', null, ist('09:10:00'), [tea('queued', ist('09:10:00')), shake('locked', null)])]);
    expect(c.waits).toEqual({ tea: { day: null, byHour: {} }, shake: { day: null, byHour: {} } });
    expect(c.visitsByHour).toEqual({ 9: { member: 1, guest: 0 } });
  });
});

describe('daily-counts: nearest-rank percentile = percentile_disc (AC-A11, metric 2; idx = ceil(p·n) − 1)', () => {
  for (const [name, waits, median, p90] of [
    ['n = 1 [7 000] → median 7 000 (1st), p90 7 000 (1st)', [7_000], 7_000, 7_000],
    ['n = 2 [9 000, 3 000] → median 3 000 (1st, not the interpolated 6 000), p90 9 000 (2nd)', [9_000, 3_000], 3_000, 9_000],
    ['n = 3 [5 000, 1 000, 3 000] → median 3 000 (2nd), p90 5 000 (3rd)', [5_000, 1_000, 3_000], 3_000, 5_000],
    ['n = 10 shuffled 1..10 s → median 5 000 (5th), p90 9 000 (9th)', [7, 2, 10, 4, 1, 9, 3, 8, 6, 5].map((k) => k * 1_000), 5_000, 9_000],
    ['n = 20 descending 20..1 s → median 10 000 (10th), p90 18 000 (18th)', Array.from({ length: 20 }, (_, i) => (20 - i) * 1_000), 10_000, 18_000],
    ['n = 30 shuffled 1..30 s (7i mod 31) → median 15 000 (15th), p90 27 000 (27th)', Array.from({ length: 30 }, (_, i) => (((i + 1) * 7) % 31) * 1_000), 15_000, 27_000],
    ['duplicates [4 000, 4 000, 4 000, 1 000, 9 000] → median 4 000 (3rd), p90 9 000 (5th)', [4_000, 4_000, 4_000, 1_000, 9_000], 4_000, 9_000],
  ] as [string, number[], number, number][]) {
    it(name, async () => {
      const m = await load();
      const { tea: t } = agg(m, teaWaits(waits)).waits;
      expect(t.day).toEqual({ n: waits.length, medianMs: median, p90Ms: p90 });
      expect(t.byHour).toEqual({ 9: { n: waits.length, medianMs: median, p90Ms: p90 } });
    });
  }

  it('the n = 30 fixture is a permutation of 1..30 s (sanity of the hand-derived case)', () => {
    const w = Array.from({ length: 30 }, (_, i) => ((i + 1) * 7) % 31).sort((a, b) => a - b);
    expect(w).toEqual(Array.from({ length: 30 }, (_, i) => i + 1));
  });

  it('µs are dropped per timestamp (trunc_ms): served …:15.123999, queued …:10.000001 → 5 123 ms exactly (not 5 124, not 5 123.998)', async () => {
    const m = await load();
    const v = visit(1, 'guest', 'active', null, '2026-12-16T05:00:10.000001+00:00', [
      tea('served', '2026-12-16T05:00:10.000001+00:00', '2026-12-16T05:00:15.123999+00:00'),
      shake('locked', null),
    ]);
    const { tea: t } = agg(m, [v]).waits;
    expect(t.day).toEqual({ n: 1, medianMs: 5_123, p90Ms: 5_123 });
    expect(t.byHour).toEqual({ 10: { n: 1, medianMs: 5_123, p90Ms: 5_123 } }); // 05:00Z = 10:30 IST
  });

  it('completed teas count (served_at set); cancelled, queued, preparing teas and locked/cancelled shakes never', async () => {
    const m = await load();
    const visits = [
      visit(1, 'member', 'completed', 'served', ist('09:00:00'), [tea('completed', ist('09:00:00'), ist('09:00:10')), shake('served', ist('09:01:00'), ist('09:01:20'))]),
      visit(2, 'member', 'cancelled', 'staff_cancelled', ist('09:05:00'), [tea('cancelled', ist('09:05:00')), shake('cancelled', null)]),
      visit(3, 'guest', 'active', null, ist('09:06:00'), [tea('queued', ist('09:06:00')), shake('locked', null)]),
      visit(4, 'guest', 'active', null, ist('09:07:00'), [tea('preparing', ist('09:07:00')), shake('locked', null)]),
      visit(5, 'member', 'cancelled', 'staff_cancelled', ist('09:08:00'), [tea('completed', ist('09:08:00'), ist('09:08:30')), shake('cancelled', ist('09:09:00'))]),
    ];
    const { tea: t, shake: s } = agg(m, visits).waits;
    expect(t.day).toEqual({ n: 2, medianMs: 10_000, p90Ms: 30_000 });
    expect(s.day).toEqual({ n: 1, medianMs: 20_000, p90Ms: 20_000 });
  });
});

describe('daily-counts: hour buckets (AC-A11 by queued_at, AC-A12 by accepted_at; center timezone)', () => {
  it('a tea queued 10:59:59.999 local and served 11:00:30 counts in hour 10, not 11 (served counts bucket by queued_at); one queued 11:00:00.000 is in 11', async () => {
    const m = await load();
    const visits = [
      visit(1, 'guest', 'active', null, ist('10:59:59.000'), [tea('served', '2026-12-16T05:29:59.999+00:00', '2026-12-16T05:30:30+00:00'), shake('locked', null)]),
      visit(2, 'guest', 'active', null, ist('11:00:00.000'), [tea('served', '2026-12-16T05:30:00+00:00', '2026-12-16T05:30:10+00:00'), shake('locked', null)]),
    ];
    const c = agg(m, visits);
    expect(c.waits.tea.byHour).toEqual({
      10: { n: 1, medianMs: 30_001, p90Ms: 30_001 },
      11: { n: 1, medianMs: 10_000, p90Ms: 10_000 },
    });
    expect(c.visitsByHour).toEqual({ 10: { member: 0, guest: 1 }, 11: { member: 0, guest: 1 } });
  });

  it('Asia/Kolkata instants: 02:29:59.999Z → hour 7, 02:30:00.000Z → 8, 18:29:59.999Z → 23 (visits and tea waits)', async () => {
    const m = await load();
    const at = (iso: string, n: number) =>
      visit(n, 'member', 'active', null, iso, [tea('served', iso, new Date(Date.parse(iso) + 1_000).toISOString().replace('Z', '+00:00')), shake('locked', null)]);
    const c = agg(m, [at('2026-12-16T02:29:59.999+00:00', 1), at('2026-12-16T02:30:00.000+00:00', 2), at('2026-12-16T18:29:59.999+00:00', 3)]);
    expect(keys(c.visitsByHour)).toEqual([7, 8, 23]);
    expect(keys(c.waits.tea.byHour)).toEqual([7, 8, 23]);
  });

  it('the input timezone is used, not Asia/Kolkata: Pacific/Kiritimati (UTC+14) 10:00Z → hour 0', async () => {
    const m = await load();
    const v = visit(1, 'member', 'active', null, '2026-12-16T10:00:00+00:00', [tea('served', '2026-12-16T10:00:00+00:00', '2026-12-16T10:00:05+00:00'), shake('locked', null)]);
    const c = agg(m, [v], [], 'Pacific/Kiritimati', '2026-12-17');
    expect(c.visitsByHour).toEqual({ 0: { member: 1, guest: 0 } });
    expect(c.waits.tea.byHour).toEqual({ 0: { n: 1, medianMs: 5_000, p90Ms: 5_000 } });
    expect(c.peakHour).toBe(0);
  });

  it('America/New_York DST start (14 Mar 2027): 06:59:59.999Z → hour 1, 07:00:00.000Z → hour 3', async () => {
    const m = await load();
    const a = visit(1, 'guest', 'active', null, '2027-03-14T06:59:59.999+00:00', [tea('queued', '2027-03-14T06:59:59.999+00:00'), shake('locked', null)]);
    const b = visit(2, 'guest', 'active', null, '2027-03-14T07:00:00+00:00', [tea('queued', '2027-03-14T07:00:00+00:00'), shake('locked', null)]);
    const c = agg(m, [a, b], [], 'America/New_York', '2027-03-14');
    expect(c.visitsByHour).toEqual({ 1: { member: 0, guest: 1 }, 3: { member: 0, guest: 1 } });
  });

  it('peakHour: earliest hour on a tie (hours 9 and 8 with 2 visits each, hour 9 listed first) → 8; members and guests summed', async () => {
    const m = await load();
    const v = (n: number, kind: VisitRow['kind'], hms: string) => visit(n, kind, 'active', null, ist(hms), [tea('queued', ist(hms)), shake('locked', null)]);
    const c = agg(m, [v(1, 'member', '09:10:00'), v(2, 'guest', '09:20:00'), v(3, 'member', '08:10:00'), v(4, 'guest', '08:20:00'), v(5, 'member', '07:00:00')]);
    expect(c.peakHour).toBe(8);
    expect(c.visitsByHour).toEqual({ 7: { member: 1, guest: 0 }, 8: { member: 1, guest: 1 }, 9: { member: 1, guest: 1 } });
  });

  it('peakHour counts members + guests together: 3 guests at 10 beat 2 members at 9', async () => {
    const m = await load();
    const v = (n: number, kind: VisitRow['kind'], hms: string) => visit(n, kind, 'active', null, ist(hms), [tea('queued', ist(hms)), shake('locked', null)]);
    const c = agg(m, [v(1, 'member', '09:00:00'), v(2, 'member', '09:30:00'), v(3, 'guest', '10:00:00'), v(4, 'guest', '10:10:00'), v(5, 'guest', '10:20:00')]);
    expect(c.peakHour).toBe(10);
  });

  it('tokensUsed = max(token_no), not the count or the last row: tokens 3, 12, 7 → 12', async () => {
    const m = await load();
    const v = (n: number) => visit(n, 'member', 'active', null, ist('09:00:00'), [tea('queued', ist('09:00:00')), shake('locked', null)]);
    expect(agg(m, [v(3), v(12), v(7)]).tokensUsed).toBe(12);
  });
});

// ======================================================================================================================
function emptyCounts(): DailyCounts {
  return {
    serviceDay: DAY,
    member: { total: 0, served: 0, staffCancelled: 0, dayClosed: 0, active: 0 },
    guest: { total: 0, served: 0, staffCancelled: 0, dayClosed: 0, active: 0 },
    creditBacks: { total: 0, refund: 0, adjustment: 0 },
    guestServed: { tea: 0, shake: 0 },
    waits: { tea: { day: null, byHour: {} }, shake: { day: null, byHour: {} } },
    tokensUsed: 0,
    visitsByHour: {},
    peakHour: null,
    madeAndCollected: { tea: { made: null, collected: null }, shake: { made: null, collected: null } },
  };
}
const ws = (n: number): WaitStats => ({ n, medianMs: 1_000, p90Ms: 1_000 });

describe('daily-counts: hourRows (UI gap fill, UX-AC-A32)', () => {
  it('visits in hours 7 and 10 only → [7, 8, 9, 10]', async () => {
    const { hourRows } = await load();
    const c = emptyCounts();
    c.visitsByHour = { 7: { member: 1, guest: 0 }, 10: { member: 0, guest: 2 } };
    expect(hourRows(c)).toEqual([7, 8, 9, 10]);
  });

  it('keys from different maps (visits in 9, a shake wait in 12) → [9, 10, 11, 12]', async () => {
    const { hourRows } = await load();
    const c = emptyCounts();
    c.visitsByHour = { 9: { member: 1, guest: 0 } };
    c.waits.shake.byHour = { 12: ws(1) };
    expect(hourRows(c)).toEqual([9, 10, 11, 12]);
  });

  it('a tea wait hour extends the range too (tea in 6, visits in 8) → [6, 7, 8]', async () => {
    const { hourRows } = await load();
    const c = emptyCounts();
    c.visitsByHour = { 8: { member: 1, guest: 0 } };
    c.waits.tea.byHour = { 6: ws(1) };
    expect(hourRows(c)).toEqual([6, 7, 8]);
  });

  it('one hour → [h]', async () => {
    const { hourRows } = await load();
    const c = emptyCounts();
    c.visitsByHour = { 14: { member: 0, guest: 1 } };
    expect(hourRows(c)).toEqual([14]);
  });

  it('none → []', async () => {
    const { hourRows } = await load();
    expect(hourRows(emptyCounts())).toEqual([]);
  });

  it('ascending whatever the key insertion order: {14, 3} → 3..14; hour 0 and 23 included as numbers', async () => {
    const { hourRows } = await load();
    const c = emptyCounts();
    c.visitsByHour = { 14: { member: 1, guest: 0 }, 3: { member: 1, guest: 0 } };
    expect(hourRows(c)).toEqual([3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14]);
    const d = emptyCounts();
    d.waits.tea.byHour = { 23: ws(1) };
    d.waits.shake.byHour = { 0: ws(1) };
    expect(hourRows(d)).toEqual(Array.from({ length: 24 }, (_, i) => i));
  });

  it('the golden day → [7, 8, 9, 10] (gap hour 9 filled by the UI, not the data layer)', async () => {
    const m = await load();
    expect(m.hourRows(agg(m, goldenVisits()))).toEqual([7, 8, 9, 10]);
  });
});

// ======================================================================================================================
describe('daily-counts: loadCenterTimezone (API §2.1, P-A5; FR-2 no fallback)', () => {
  it('centers select(timezone).eq(id, centerId).maybeSingle() → the zone', async () => {
    const { loadCenterTimezone } = await load();
    use({ centers: [ok({ timezone: 'Pacific/Kiritimati' })] });
    expect(await loadCenterTimezone(CENTER)).toBe('Pacific/Kiritimati');
    expect(requests.map((r) => r.table)).toEqual(['centers']);
    const [c] = requests as [Req];
    expect(callsOf(c, 'select')).toEqual([['timezone']]);
    expect(callsOf(c, 'eq')).toEqual([['id', CENTER]]);
    expect(callsOf(c, 'maybeSingle')).toEqual([[]]);
    expect(callsOf(c, 'single')).toEqual([]);
    expect(callsOf(c, 'abortSignal')).toEqual([]); // ruling 17: no request deadline
  });

  it('ruling 18: a rejected centers read → null; only the centers request', async () => {
    const { loadCenterTimezone } = await load();
    use({ centers: ['reject'] });
    expect(await loadCenterTimezone(CENTER)).toBeNull();
    expect(requests.map((r) => r.table)).toEqual(['centers']);
  });

  for (const [name, reply] of [
    ["timezone ''", ok({ timezone: '' })],
    ["timezone '   '", ok({ timezone: '   ' })],
    ["timezone 'Not/AZone'", ok({ timezone: 'Not/AZone' })],
    ['timezone null', ok({ timezone: null })],
    ['timezone 123', ok({ timezone: 123 })],
    ['0 rows (data null)', ok(null)],
    ['a read error', fail],
  ] as const) {
    it(`${name} → null (never Asia/Kolkata)`, async () => {
      const { loadCenterTimezone } = await load();
      use({ centers: [reply] });
      expect(await loadCenterTimezone(CENTER)).toBeNull();
    });
  }
});

describe('daily-counts: loadDailyCounts reads (API §2.1, Risk 1)', () => {
  it('visits: exact select string incl. orders!orders_visit_center_fk; eq center_id + service_day (the day passed); order(token_no) asc; limit(1000); no gt on page 1; no other filter', async () => {
    const { loadDailyCounts } = await load();
    use({ centers: [ok({ timezone: TZ })], visits: [ok([])], credit_ledger: [ok([])] });
    expect(await loadDailyCounts(CENTER, '2026-12-14')).not.toBeNull();
    const vs = reqsTo('visits');
    expect(vs).toHaveLength(1);
    const v = vs[0]!;
    expect(callsOf(v, 'select')).toEqual([[VISITS_SELECT]]);
    expect(callsOf(v, 'eq').map((a) => JSON.stringify(a)).sort()).toEqual(
      [['center_id', CENTER], ['service_day', '2026-12-14']].map((a) => JSON.stringify(a)).sort(),
    );
    const order = callsOf(v, 'order');
    expect(order).toHaveLength(1);
    expect(order[0]![0]).toBe('token_no');
    if (order[0]!.length > 1) expect((order[0]![1] as { ascending?: boolean }).ascending).not.toBe(false);
    expect(callsOf(v, 'limit')).toEqual([[1000]]);
    expect(callsOf(v, 'gt')).toEqual([]);
    for (const m of ['neq', 'gte', 'lt', 'lte', 'in', 'is', 'not', 'or', 'filter', 'match', 'range', 'maybeSingle', 'single', 'abortSignal']) {
      expect(callsOf(v, m)).toEqual([]);
    }
  });

  it('credit-backs: select(id, visit_id, entry_type); eq center_id; in entry_type [refund, adjustment]; not visit_id is null; gte created_at <day−1>T00:00:00Z; order(id) asc; limit(1000); no gt on page 1; no other filter', async () => {
    const { loadDailyCounts } = await load();
    use({ centers: [ok({ timezone: TZ })], visits: [ok([])], credit_ledger: [ok([])] });
    await loadDailyCounts(CENTER, DAY);
    const cs = reqsTo('credit_ledger');
    expect(cs).toHaveLength(1);
    const c = cs[0]!;
    expect(callsOf(c, 'select')).toEqual([[CREDIT_SELECT]]);
    expect(callsOf(c, 'eq')).toEqual([['center_id', CENTER]]);
    expect(callsOf(c, 'in')).toEqual([['entry_type', ['refund', 'adjustment']]]);
    expect(callsOf(c, 'not')).toEqual([['visit_id', 'is', null]]);
    expect(callsOf(c, 'gte')).toEqual([['created_at', '2026-12-15T00:00:00Z']]);
    const order = callsOf(c, 'order');
    expect(order).toHaveLength(1);
    expect(order[0]![0]).toBe('id');
    if (order[0]!.length > 1) expect((order[0]![1] as { ascending?: boolean }).ascending).not.toBe(false);
    expect(callsOf(c, 'limit')).toEqual([[1000]]);
    expect(callsOf(c, 'gt')).toEqual([]);
    for (const m of ['neq', 'lt', 'lte', 'is', 'or', 'filter', 'match', 'range', 'maybeSingle', 'single', 'abortSignal']) {
      expect(callsOf(c, m)).toEqual([]);
    }
  });

  for (const [day, nowIso, bound] of [
    ['2027-01-01', '2027-01-01T06:30:00.000Z', '2026-12-31T00:00:00Z'],
    ['2028-03-01', '2028-03-01T06:30:00.000Z', '2028-02-29T00:00:00Z'],
  ] as const) {
    it(`credit-back lower bound for D = ${day} → gte('created_at', '${bound}') exactly (calendar day − 1, UTC midnight)`, async () => {
      vi.setSystemTime(Date.parse(nowIso)); // T = D in Asia/Kolkata, so D is in the window
      const { loadDailyCounts } = await load();
      use({ centers: [ok({ timezone: TZ })], visits: [ok([])], credit_ledger: [ok([])] });
      await loadDailyCounts(CENTER, day);
      expect(callsOf(reqsTo('credit_ledger')[0]!, 'gte')).toEqual([['created_at', bound]]);
    });
  }

  it('the centers read is the same as loadCenterTimezone and comes first', async () => {
    const { loadDailyCounts } = await load();
    use({ centers: [ok({ timezone: TZ })], visits: [ok([])], credit_ledger: [ok([])] });
    await loadDailyCounts(CENTER, DAY);
    expect(requests[0]!.table).toBe('centers');
    expect(reqsTo('centers')).toHaveLength(1);
    const c = requests[0]!;
    expect(callsOf(c, 'select')).toEqual([['timezone']]);
    expect(callsOf(c, 'eq')).toEqual([['id', CENTER]]);
    expect(callsOf(c, 'maybeSingle')).toEqual([[]]);
  });
});

describe('daily-counts: loadDailyCounts result (API §2, §2.3 JS filter)', () => {
  it('= aggregateDailyCounts of the read rows; serviceDay = the day passed; no `days` key (R2 N-4, spec §9 38)', async () => {
    const m = await load();
    use({ centers: [ok({ timezone: TZ })], visits: [ok(goldenVisits())], credit_ledger: [ok(goldenCreditBacks())] });
    const c = await m.loadDailyCounts(CENTER, '2026-12-14');
    expect(c).toEqual(m.aggregateDailyCounts({ visits: goldenVisits(), creditBacks: goldenCreditBacks(), timezone: TZ, day: '2026-12-14' }));
    expect(c!.serviceDay).toBe('2026-12-14');
    expect(c).not.toHaveProperty('days');
    expect(c!.creditBacks).toEqual({ total: 2, refund: 1, adjustment: 1 }); // superset read, filtered in JS
    expect(c!.member.total).toBe(5);
    expect(c!.guest.total).toBe(4);
  });

  it('Pacific/Kiritimati at 12:00Z, day 2026-12-17: hours in that zone; no `days` key (R2 N-4: T is read by the page only)', async () => {
    vi.setSystemTime(Date.parse('2026-12-16T12:00:00.000Z'));
    const m = await load();
    const v = visit(1, 'guest', 'active', null, '2026-12-16T10:00:00+00:00', [tea('queued', '2026-12-16T10:00:00+00:00'), shake('locked', null)]);
    use({ centers: [ok({ timezone: 'Pacific/Kiritimati' })], visits: [ok([v])], credit_ledger: [ok([])] });
    const c = await m.loadDailyCounts(CENTER, '2026-12-17');
    expect(c).not.toHaveProperty('days');
    expect(c!.serviceDay).toBe('2026-12-17');
    expect(c!.visitsByHour).toEqual({ 0: { member: 0, guest: 1 } });
  });
});

describe('daily-counts: unreadable timezone → null, no visits or credit-back request (FR-2, AC-A7, no fallback)', () => {
  for (const [name, reply] of [
    ["timezone ''", ok({ timezone: '' })],
    ["timezone '   '", ok({ timezone: '   ' })],
    ["timezone 'Not/AZone'", ok({ timezone: 'Not/AZone' })],
    ['timezone null', ok({ timezone: null })],
    ['timezone 123', ok({ timezone: 123 })],
    ['0 rows (data null)', ok(null)],
    ['a read error', fail],
  ] as const) {
    it(`${name} → null; only the centers request was sent`, async () => {
      const { loadDailyCounts } = await load();
      use({ centers: [reply], visits: [ok([])], credit_ledger: [ok([])] });
      expect(await loadDailyCounts(CENTER, DAY)).toBeNull();
      expect(requests.map((r) => r.table)).toEqual(['centers']);
    });
  }
});

/** n member visits with tokens from..from+n−1, each served (tea completed, shake served), accepted 09:00 IST. */
function memberVisits(from: number, n: number): VisitRow[] {
  return Array.from({ length: n }, (_, i) =>
    visit(from + i, 'member', 'completed', 'served', ist('09:00:00'), [
      tea('completed', ist('09:00:00'), ist('09:00:01')),
      shake('served', ist('09:00:02'), ist('09:00:03')),
    ]),
  );
}

describe('daily-counts: paging past max_rows 1000 (AC-A13)', () => {
  it('exactly 1000 visits → a second visits request with gt(token_no, 1000), empty → stop; totals 1000', async () => {
    const { loadDailyCounts } = await load();
    use({ centers: [ok({ timezone: TZ })], visits: [ok(memberVisits(1, 1000)), ok([])], credit_ledger: [ok([])] });
    const c = await loadDailyCounts(CENTER, DAY);
    const vs = reqsTo('visits');
    expect(vs).toHaveLength(2);
    expect(callsOf(vs[0]!, 'gt')).toEqual([]);
    expect(callsOf(vs[1]!, 'gt')).toEqual([['token_no', 1000]]);
    expect(callsOf(vs[1]!, 'limit')).toEqual([[1000]]);
    expect(callsOf(vs[1]!, 'select')).toEqual([[VISITS_SELECT]]);
    expect(c!.member.total).toBe(1000);
    expect(c!.tokensUsed).toBe(1000);
  });

  it('1001 visits → two pages (1000 + 1), the second with gt(token_no, 1000); totals 1001, tea samples 1001', async () => {
    const { loadDailyCounts } = await load();
    use({ centers: [ok({ timezone: TZ })], visits: [ok(memberVisits(1, 1000)), ok(memberVisits(1001, 1))], credit_ledger: [ok([])] });
    const c = await loadDailyCounts(CENTER, DAY);
    expect(reqsTo('visits')).toHaveLength(2);
    expect(c!.member).toEqual({ total: 1001, served: 1001, staffCancelled: 0, dayClosed: 0, active: 0 });
    expect(c!.waits.tea.day).toEqual({ n: 1001, medianMs: 1_000, p90Ms: 1_000 });
    expect(c!.tokensUsed).toBe(1001);
  });

  it('a short first page (999) stops: one visits request only', async () => {
    const { loadDailyCounts } = await load();
    use({ centers: [ok({ timezone: TZ })], visits: [ok(memberVisits(1, 999))], credit_ledger: [ok([])] });
    const c = await loadDailyCounts(CENTER, DAY);
    expect(reqsTo('visits')).toHaveLength(1);
    expect(c!.member.total).toBe(999);
  });

  it('the visits cursor is the last token of the page as returned (gaps allowed): page ending at token 2400 → gt(token_no, 2400)', async () => {
    const { loadDailyCounts } = await load();
    const page1 = memberVisits(1401, 1000); // tokens 1401..2400
    use({ centers: [ok({ timezone: TZ })], visits: [ok(page1), ok(memberVisits(2405, 3))], credit_ledger: [ok([])] });
    const c = await loadDailyCounts(CENTER, DAY);
    expect(callsOf(reqsTo('visits')[1]!, 'gt')).toEqual([['token_no', 2400]]);
    expect(c!.tokensUsed).toBe(2407);
  });

  it('1001 credit-backs → two credit-back pages, the second with gt(id, the 1000th id); all 1001 count (1001 member visits)', async () => {
    const { loadDailyCounts } = await load();
    const visits = memberVisits(1, 1001);
    const backs: CreditBackRow[] = visits.map((v, i) => ({ id: cid(i + 1), visit_id: v.id, entry_type: i % 2 === 0 ? 'refund' : 'adjustment' }));
    use({
      centers: [ok({ timezone: TZ })],
      visits: [ok(visits.slice(0, 1000)), ok(visits.slice(1000))],
      credit_ledger: [ok(backs.slice(0, 1000)), ok(backs.slice(1000))],
    });
    const c = await loadDailyCounts(CENTER, DAY);
    const cs = reqsTo('credit_ledger');
    expect(cs).toHaveLength(2);
    expect(callsOf(cs[0]!, 'gt')).toEqual([]);
    expect(callsOf(cs[1]!, 'gt')).toEqual([['id', cid(1000)]]);
    expect(callsOf(cs[1]!, 'gte')).toEqual([['created_at', '2026-12-15T00:00:00Z']]);
    expect(callsOf(cs[1]!, 'limit')).toEqual([[1000]]);
    // i even → refund: i = 0, 2, …, 1000 → 501 refunds; 500 adjustments
    expect(c!.creditBacks).toEqual({ total: 1001, refund: 501, adjustment: 500 });
  });

  it('exactly 1000 credit-backs → a second credit-back request, empty → stop', async () => {
    const { loadDailyCounts } = await load();
    const visits = memberVisits(1, 1000);
    const backs: CreditBackRow[] = visits.map((v, i) => ({ id: cid(i + 1), visit_id: v.id, entry_type: 'refund' }));
    use({ centers: [ok({ timezone: TZ })], visits: [ok(visits), ok([])], credit_ledger: [ok(backs), ok([])] });
    const c = await loadDailyCounts(CENTER, DAY);
    expect(reqsTo('credit_ledger')).toHaveLength(2);
    expect(c!.creditBacks).toEqual({ total: 1000, refund: 1000, adjustment: 0 });
  });

  for (const [name, replies] of [
    ['visits page 1 error', { visits: [fail], credit_ledger: [ok([])] }],
    ['visits page 1 null data', { visits: [ok(null)], credit_ledger: [ok([])] }],
    ['visits page 2 error', { visits: [ok(memberVisits(1, 1000)), fail], credit_ledger: [ok([])] }],
    ['visits page 2 null data', { visits: [ok(memberVisits(1, 1000)), ok(null)], credit_ledger: [ok([])] }],
    ['credit-back page 1 error', { visits: [ok(memberVisits(1, 3))], credit_ledger: [fail] }],
    ['credit-back page 1 null data', { visits: [ok(memberVisits(1, 3))], credit_ledger: [ok(null)] }],
    [
      'credit-back page 2 error',
      { visits: [ok(memberVisits(1, 3))], credit_ledger: [ok(Array.from({ length: 1000 }, (_, i) => ({ id: cid(i + 1), visit_id: vid(1), entry_type: 'refund' }))), fail] },
    ],
    [
      'credit-back page 2 null data',
      { visits: [ok(memberVisits(1, 3))], credit_ledger: [ok(Array.from({ length: 1000 }, (_, i) => ({ id: cid(i + 1), visit_id: vid(1), entry_type: 'refund' }))), ok(null)] },
    ],
  ] as [string, Record<string, Reply[]>][]) {
    it(`${name} → null (never partial counts)`, async () => {
      const { loadDailyCounts } = await load();
      use({ centers: [ok({ timezone: TZ })], ...replies });
      expect(await loadDailyCounts(CENTER, DAY)).toBeNull();
    });
  }
});

describe('daily-counts: ruling 17 no request deadline, ruling 18 rejections → null', () => {
  it('no abortSignal on any request of loadDailyCounts (centers, both visits pages, both credit-back pages)', async () => {
    const { loadDailyCounts } = await load();
    const visits = memberVisits(1, 1001);
    const backs: CreditBackRow[] = visits.map((v, i) => ({ id: cid(i + 1), visit_id: v.id, entry_type: 'refund' }));
    use({
      centers: [ok({ timezone: TZ })],
      visits: [ok(visits.slice(0, 1000)), ok(visits.slice(1000))],
      credit_ledger: [ok(backs.slice(0, 1000)), ok(backs.slice(1000))],
    });
    expect(await loadDailyCounts(CENTER, DAY)).not.toBeNull();
    expect(requests.map((r) => r.table).sort()).toEqual(['centers', 'credit_ledger', 'credit_ledger', 'visits', 'visits']);
    for (const r of requests) expect(callsOf(r, 'abortSignal')).toEqual([]);
  });

  it('centers rejects → loadDailyCounts null; only the centers request was sent', async () => {
    const { loadDailyCounts } = await load();
    use({ centers: ['reject'], visits: [ok([])], credit_ledger: [ok([])] });
    expect(await loadDailyCounts(CENTER, DAY)).toBeNull();
    expect(requests.map((r) => r.table)).toEqual(['centers']);
  });

  it('visits page 2 rejects → null (never partial counts)', async () => {
    const { loadDailyCounts } = await load();
    use({ centers: [ok({ timezone: TZ })], visits: [ok(memberVisits(1, 1000)), 'reject'], credit_ledger: [ok([])] });
    expect(await loadDailyCounts(CENTER, DAY)).toBeNull();
    expect(reqsTo('visits')).toHaveLength(2);
    expect(reqsTo('centers')).toHaveLength(1);
    expect(reqsTo('credit_ledger').length).toBeLessThanOrEqual(1);
  });

  it('credit-back page 1 rejects → null (never partial counts)', async () => {
    const { loadDailyCounts } = await load();
    use({ centers: [ok({ timezone: TZ })], visits: [ok(memberVisits(1, 3))], credit_ledger: ['reject'] });
    expect(await loadDailyCounts(CENTER, DAY)).toBeNull();
    expect(reqsTo('credit_ledger')).toHaveLength(1);
    expect(reqsTo('centers')).toHaveLength(1);
    expect(reqsTo('visits').length).toBeLessThanOrEqual(1);
  });
});

describe('daily-counts: source rules (plan A9 verifier items, Risk 1, FR-2)', () => {
  it('the module names orders!orders_visit_center_fk, has no Asia/Kolkata literal and imports nothing from a packages/ path', async () => {
    await load(); // red for the same reason as every other case before the module exists
    const src = readFileSync(fileURLToPath(new URL('./daily-counts-query.ts', import.meta.url)), 'utf8');
    expect(src.includes('orders!orders_visit_center_fk(kind, state, queued_at, ready_at, served_at)')).toBe(true);
    expect(src.includes('orders_visit_fk')).toBe(false);
    expect(src.includes('Asia/Kolkata')).toBe(false);
    const specs = [...src.matchAll(/\bfrom\s*['"]([^'"]+)['"]/g), ...src.matchAll(/\bimport\s*\(\s*['"]([^'"]+)['"]/g)].map((m) => m[1]!);
    for (const s of specs) expect(s.includes('packages/')).toBe(false);
  });
});

// =====================================================================================================================
// 11 B6 — "Made and collected" (spec AC-33 [B], O-7 (a), E-13; ux §6): per kind, whole day, nearest rank as the waits.
// made = ready_at − queued_at (both set, any state: a drink cancelled after Ready was still made); collected =
// served_at − ready_at (both set). Orders without ready_at (served before R1.1) count in neither, but keep their
// served_at − queued_at wait. Red at the test commit: no `madeAndCollected` key; the select has no `ready_at`.
// =====================================================================================================================
describe('daily-counts: 11 B6 made and collected (AC-33 [B], O-7 (a))', () => {
  /**
   * IST, all on D:
   *  #1 member completed: tea completed q 09:00:00 r 09:03:10 s 09:03:50 (made 190 000, collected 40 000, wait 230 000);
   *     shake served q 09:10:00 r 09:12:30 s 09:13:00 (made 150 000, collected 30 000, wait 180 000)
   *  #2 guest active: tea served q 09:01:00 r 09:02:00 s 09:04:00 (made 60 000, collected 120 000, wait 180 000); shake locked
   *  #3 member active: tea ready q 09:05:00 r 09:10:00 (made 300 000; not collected, no wait); shake locked
   *  #4 member staff-cancelled: tea cancelled after Ready q 09:20:00 r 09:25:00 (made 300 000); shake cancelled (locked)
   *  #5 member completed before R1.1: tea q 08:00:00 s 08:05:00, shake q 08:10:00 s 08:12:00, no ready_at
   *     (waits 300 000 and 120 000 only)
   *  #6 guest active: tea preparing q 09:30:00 (nothing)
   * tea made [60 000, 190 000, 300 000, 300 000] → n 4, median idx 1 = 190 000, p90 idx ceil(3.6) − 1 = 3 = 300 000;
   * tea collected [40 000, 120 000] → n 2, median 40 000, p90 120 000; shake made 150 000, collected 30 000 (n 1).
   */
  function readyDay(): VisitRow[] {
    return [
      visit(1, 'member', 'completed', 'served', ist('09:00:00'), [
        tea('completed', ist('09:00:00'), ist('09:03:50'), ist('09:03:10')),
        shake('served', ist('09:10:00'), ist('09:13:00'), ist('09:12:30')),
      ]),
      visit(2, 'guest', 'active', null, ist('09:01:00'), [tea('served', ist('09:01:00'), ist('09:04:00'), ist('09:02:00')), shake('locked', null)]),
      visit(3, 'member', 'active', null, ist('09:05:00'), [tea('ready', ist('09:05:00'), null, ist('09:10:00')), shake('locked', null)]),
      visit(4, 'member', 'cancelled', 'staff_cancelled', ist('09:20:00'), [tea('cancelled', ist('09:20:00'), null, ist('09:25:00')), shake('cancelled', null)]),
      visit(5, 'member', 'completed', 'served', ist('08:00:00'), [tea('completed', ist('08:00:00'), ist('08:05:00')), shake('served', ist('08:10:00'), ist('08:12:00'))]),
      visit(6, 'guest', 'active', null, ist('09:30:00'), [tea('preparing', ist('09:30:00')), shake('locked', null)]),
    ];
  }

  it('made = ready − queued and collected = served − ready, medians and p90 by nearest rank, whole day per kind; pre-R1.1 rows and unready rows count in neither', async () => {
    const m = await load();
    expect(agg(m, readyDay()).madeAndCollected).toEqual({
      tea: { made: { n: 4, medianMs: 190_000, p90Ms: 300_000 }, collected: { n: 2, medianMs: 40_000, p90Ms: 120_000 } },
      shake: { made: { n: 1, medianMs: 150_000, p90Ms: 150_000 }, collected: { n: 1, medianMs: 30_000, p90Ms: 30_000 } },
    });
  });

  it('the 08 waits keep served − queued (O-7 (a)): tea day {3, 230 000, 300 000}, hours 8 and 9; shake day {2, 120 000, 180 000}', async () => {
    const m = await load();
    const { waits } = agg(m, readyDay());
    expect(waits.tea).toEqual({
      day: { n: 3, medianMs: 230_000, p90Ms: 300_000 },
      byHour: { 8: { n: 1, medianMs: 300_000, p90Ms: 300_000 }, 9: { n: 2, medianMs: 180_000, p90Ms: 230_000 } },
    });
    expect(waits.shake).toEqual({
      day: { n: 2, medianMs: 120_000, p90Ms: 180_000 },
      byHour: { 8: { n: 1, medianMs: 120_000, p90Ms: 120_000 }, 9: { n: 1, medianMs: 180_000, p90Ms: 180_000 } },
    });
  });

  it('a day before R1.1 (no ready_at anywhere, the golden day) → made and collected null for both kinds, waits unchanged', async () => {
    const m = await load();
    const c = agg(m, goldenVisits(), goldenCreditBacks());
    expect(c.madeAndCollected).toEqual(NO_READY);
    expect(c.waits.tea.day).toEqual({ n: 6, medianMs: 90_000, p90Ms: 240_000 });
  });

  it('only open Ready drinks (nothing served yet) → made set, collected null', async () => {
    const m = await load();
    const c = agg(m, [visit(1, 'guest', 'active', null, ist('10:00:00'), [tea('ready', ist('10:00:00'), null, ist('10:01:30')), shake('locked', null)])]);
    expect(c.madeAndCollected).toEqual({ tea: { made: { n: 1, medianMs: 90_000, p90Ms: 90_000 }, collected: null }, shake: { made: null, collected: null } });
    expect(c.waits.tea.day, 'no served drink → no wait sample').toBeNull();
  });

  it('µs are dropped per timestamp (trunc_ms, as the waits): q …:10.000001, r …:15.123999, s …:20.500000 → made 5 123, collected 5 377', async () => {
    const m = await load();
    const v = visit(1, 'guest', 'active', null, '2026-12-16T05:00:10.000001+00:00', [
      tea('served', '2026-12-16T05:00:10.000001+00:00', '2026-12-16T05:00:20.500000+00:00', '2026-12-16T05:00:15.123999+00:00'),
      shake('locked', null),
    ]);
    expect(agg(m, [v]).madeAndCollected.tea).toEqual({ made: { n: 1, medianMs: 5_123, p90Ms: 5_123 }, collected: { n: 1, medianMs: 5_377, p90Ms: 5_377 } });
  });

  it('loadDailyCounts reads ready_at in the orders embed (exact select) and returns madeAndCollected from the read rows', async () => {
    const m = await load();
    use({ centers: [ok({ timezone: TZ })], visits: [ok(readyDay())], credit_ledger: [ok([])] });
    const c = await m.loadDailyCounts(CENTER, DAY);
    expect(callsOf(reqsTo('visits')[0]!, 'select')).toEqual([[VISITS_SELECT]]);
    expect(VISITS_SELECT).toContain('orders!orders_visit_center_fk(kind, state, queued_at, ready_at, served_at)');
    expect(c!.madeAndCollected).toEqual(agg(m, readyDay()).madeAndCollected);
    expect(c!.madeAndCollected.tea.made).toEqual({ n: 4, medianMs: 190_000, p90Ms: 300_000 });
  });
});
