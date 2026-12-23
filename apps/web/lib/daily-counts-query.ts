import type { OrderState } from '@wp/domain';
import { supabaseServer } from '@/lib/supabase-server';
import { POSTGREST_MAX_ROWS } from '@/lib/member-roster-query';
import { centerHour, validTimezone } from '@/lib/service-day';

// 08-A daily counts read (spec API §2–§2.6, §8 P-A4/P-A5, §9 rulings 17–21; FR-1, FR-2, FR-5). Reads the center's
// visits of one service day (with their orders) and the visit-linked credit-backs under the viewer's RLS, then
// aggregates them in pure code. No ids, names or phones leave this module. Any error, null data, unreadable timezone
// or rejection → null (never partial counts). No request deadline (ruling 17): a one-shot server render.

export type VisitRow = {
  id: string;
  kind: 'member' | 'guest';
  status: 'active' | 'completed' | 'cancelled';
  end_reason: 'served' | 'staff_cancelled' | 'day_closed' | null;
  token_no: number;
  accepted_at: string;
  orders: { kind: 'tea' | 'shake'; state: OrderState; queued_at: string | null; ready_at: string | null; served_at: string | null }[];
};
export type CreditBackRow = { id: string; visit_id: string; entry_type: 'refund' | 'adjustment' };

export type KindCounts = { total: number; served: number; staffCancelled: number; dayClosed: number; active: number };
export type WaitStats = { n: number; medianMs: number; p90Ms: number };
/** 11 (O-7 (a)): made = ready_at − queued_at, collected = served_at − ready_at; whole day; null without samples. */
export type MadeCollected = { made: WaitStats | null; collected: WaitStats | null };
export type DailyCounts = {
  serviceDay: string;
  member: KindCounts;
  guest: KindCounts;
  creditBacks: { total: number; refund: number; adjustment: number };
  guestServed: { tea: number; shake: number };
  waits: { tea: { day: WaitStats | null; byHour: Record<number, WaitStats> }; shake: { day: WaitStats | null; byHour: Record<number, WaitStats> } }; // sparse
  tokensUsed: number; // of TOKEN cap 9999
  visitsByHour: Record<number, { member: number; guest: number }>; // sparse
  peakHour: number | null;
  madeAndCollected: { tea: MadeCollected; shake: MadeCollected }; // 11: orders without ready_at count in neither
};

const PAGE_SIZE = POSTGREST_MAX_ROWS;
const COUNTS_WINDOW_DAYS = 7;
/** The FK hint is load-bearing (Risk 1): the user_id-based order FK misses guest orders (null user). */
const VISITS_SELECT = 'id, kind, status, end_reason, token_no, accepted_at, orders!orders_visit_center_fk(kind, state, queued_at, ready_at, served_at)';
const CREDIT_BACKS_SELECT = 'id, visit_id, entry_type';
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

// ---- calendar helpers (UTC date math on YYYY-MM-DD, no timezone) ----

function shiftDay(day: string, deltaDays: number): string {
  const [y, m, d] = day.split('-').map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d + deltaDays)).toISOString().slice(0, 10);
}

/** [T, T-1, …, T-6]. */
export function countsDays(today: string): string[] {
  return Array.from({ length: COUNTS_WINDOW_DAYS }, (_, i) => shiftDay(today, -i));
}

/** A URL `day` value inside the window [T-6, T], returned unchanged; anything else → T (never echoed). */
export function parseCountsDay(raw: unknown, today: string): string {
  if (typeof raw !== 'string' || !DAY_RE.test(raw)) return today;
  return countsDays(today).includes(raw) ? raw : today;
}

/** UI gap fill: every hour from the first to the last key of visitsByHour ∪ waits.*.byHour, ascending; [] when none. */
export function hourRows(c: DailyCounts): number[] {
  const hours = [...Object.keys(c.visitsByHour), ...Object.keys(c.waits.tea.byHour), ...Object.keys(c.waits.shake.byHour)].map(Number);
  if (hours.length === 0) return [];
  const min = Math.min(...hours);
  const max = Math.max(...hours);
  return Array.from({ length: max - min + 1 }, (_, i) => min + i);
}

// ---- aggregation (pure) ----

const emptyKind = (): KindCounts => ({ total: 0, served: 0, staffCancelled: 0, dayClosed: 0, active: 0 });

/** Nearest rank = Postgres percentile_disc: sorted ascending, value[ceil(p·n) − 1]; p as num/den keeps it exact. */
function stats(samples: number[]): WaitStats {
  const sorted = [...samples].sort((a, b) => a - b);
  const n = sorted.length;
  const rank = (num: number, den: number) => sorted[Math.ceil((n * num) / den) - 1]!;
  return { n, medianMs: rank(1, 2), p90Ms: rank(9, 10) };
}

function waitBlock(samples: { hour: number; ms: number }[]): { day: WaitStats | null; byHour: Record<number, WaitStats> } {
  const perHour = new Map<number, number[]>();
  for (const s of samples) {
    const list = perHour.get(s.hour);
    if (list) list.push(s.ms);
    else perHour.set(s.hour, [s.ms]);
  }
  const byHour: Record<number, WaitStats> = {};
  for (const hour of [...perHour.keys()].sort((a, b) => a - b)) byHour[hour] = stats(perHour.get(hour)!);
  return { day: samples.length === 0 ? null : stats(samples.map((s) => s.ms)), byHour };
}

const statsOrNull = (samples: number[]): WaitStats | null => (samples.length === 0 ? null : stats(samples));

export function aggregateDailyCounts(input: { visits: VisitRow[]; creditBacks: CreditBackRow[]; timezone: string; day: string }): DailyCounts {
  const { visits, creditBacks, timezone, day } = input;
  const member = emptyKind();
  const guest = emptyKind();
  const guestServed = { tea: 0, shake: 0 };
  const teaSamples: { hour: number; ms: number }[] = [];
  const shakeSamples: { hour: number; ms: number }[] = [];
  const made = { tea: [] as number[], shake: [] as number[] };
  const collected = { tea: [] as number[], shake: [] as number[] };
  const visitsByHourMap = new Map<number, { member: number; guest: number }>();
  const memberVisitIds = new Set<string>();
  let tokensUsed = 0;

  for (const v of visits) {
    const isGuest = v.kind === 'guest';
    const k = isGuest ? guest : member;
    k.total += 1;
    if (v.status === 'active') k.active += 1;
    else if (v.status === 'completed') k.served += 1;
    else if (v.status === 'cancelled' && v.end_reason === 'staff_cancelled') k.staffCancelled += 1;
    else if (v.status === 'cancelled' && v.end_reason === 'day_closed') k.dayClosed += 1;
    if (!isGuest) memberVisitIds.add(v.id);
    if (v.token_no > tokensUsed) tokensUsed = v.token_no;

    const hour = centerHour(timezone, v.accepted_at);
    const bucket = visitsByHourMap.get(hour) ?? { member: 0, guest: 0 };
    if (isGuest) bucket.guest += 1;
    else bucket.member += 1;
    visitsByHourMap.set(hour, bucket);

    for (const o of v.orders ?? []) {
      if (isGuest) {
        if (o.kind === 'tea' && (o.state === 'served' || o.state === 'completed')) guestServed.tea += 1;
        if (o.kind === 'shake' && o.state === 'served') guestServed.shake += 1;
      }
      if (o.served_at !== null && o.queued_at !== null) {
        const sample = { hour: centerHour(timezone, o.queued_at), ms: Date.parse(o.served_at) - Date.parse(o.queued_at) };
        if (o.kind === 'tea') teaSamples.push(sample);
        else if (o.kind === 'shake') shakeSamples.push(sample);
      }
      // 11 (O-7 (a)): a drink cancelled after Ready was still made; rows from before R1.1 have no ready_at.
      if ((o.kind === 'tea' || o.kind === 'shake') && o.ready_at != null) {
        const readyMs = Date.parse(o.ready_at);
        if (o.queued_at !== null) made[o.kind].push(readyMs - Date.parse(o.queued_at));
        if (o.served_at !== null) collected[o.kind].push(Date.parse(o.served_at) - readyMs);
      }
    }
  }

  // §2.3: distinct visit_id among member visits of this day (≤ 1 row per visit by the DB index).
  const creditByVisit = new Map<string, CreditBackRow['entry_type']>();
  for (const c of creditBacks) {
    if (memberVisitIds.has(c.visit_id) && !creditByVisit.has(c.visit_id)) creditByVisit.set(c.visit_id, c.entry_type);
  }
  let refund = 0;
  let adjustment = 0;
  for (const t of creditByVisit.values()) {
    if (t === 'refund') refund += 1;
    else adjustment += 1;
  }

  const visitsByHour: Record<number, { member: number; guest: number }> = {};
  let peakHour: number | null = null;
  let peakCount = 0;
  for (const hour of [...visitsByHourMap.keys()].sort((a, b) => a - b)) {
    const b = visitsByHourMap.get(hour)!;
    visitsByHour[hour] = b;
    if (b.member + b.guest > peakCount) {
      peakCount = b.member + b.guest;
      peakHour = hour;
    }
  }

  return {
    serviceDay: day,
    member,
    guest,
    creditBacks: { total: refund + adjustment, refund, adjustment },
    guestServed,
    waits: { tea: waitBlock(teaSamples), shake: waitBlock(shakeSamples) },
    tokensUsed,
    visitsByHour,
    peakHour,
    madeAndCollected: {
      tea: { made: statsOrNull(made.tea), collected: statsOrNull(collected.tea) },
      shake: { made: statsOrNull(made.shake), collected: statsOrNull(collected.shake) },
    },
  };
}

// ---- reads ----

type Client = Awaited<ReturnType<typeof supabaseServer>>;

async function readTimezone(supabase: Client, centerId: string): Promise<string | null> {
  const center = await supabase.from('centers').select('timezone').eq('id', centerId).maybeSingle();
  if (center.error || !center.data) return null;
  return validTimezone((center.data as { timezone?: unknown }).timezone);
}

/** The center's timezone through validTimezone (FR-2: no fallback zone); any failure → null. */
export async function loadCenterTimezone(centerId: string): Promise<string | null> {
  try {
    return await readTimezone(await supabaseServer(), centerId);
  } catch {
    return null; // ruling 18
  }
}

/** Counts for `day` (callers pass a parseCountsDay result, ruling 19); the page owns the only clock read (spec §9 38). */
export async function loadDailyCounts(centerId: string, day: string): Promise<DailyCounts | null> {
  try {
    const supabase = await supabaseServer();
    const timezone = await readTimezone(supabase, centerId);
    if (timezone === null) return null;

    const visits: VisitRow[] = [];
    let lastToken: number | null = null;
    for (;;) {
      let query = supabase.from('visits').select(VISITS_SELECT).eq('center_id', centerId).eq('service_day', day);
      if (lastToken !== null) query = query.gt('token_no', lastToken);
      const { data, error } = await query.order('token_no').limit(PAGE_SIZE);
      if (error || !data) return null;
      const page = data as unknown as VisitRow[];
      visits.push(...page);
      if (page.length < PAGE_SIZE) break;
      lastToken = page[page.length - 1]!.token_no;
    }

    // Superset lower bound (§2.1): UTC midnight of day − 1 is at or before the center-local midnight of `day`.
    const createdFrom = `${shiftDay(day, -1)}T00:00:00Z`;
    const creditBacks: CreditBackRow[] = [];
    let lastId: string | null = null;
    for (;;) {
      let query = supabase
        .from('credit_ledger')
        .select(CREDIT_BACKS_SELECT)
        .eq('center_id', centerId)
        .in('entry_type', ['refund', 'adjustment'])
        .not('visit_id', 'is', null)
        .gte('created_at', createdFrom);
      if (lastId !== null) query = query.gt('id', lastId);
      const { data, error } = await query.order('id').limit(PAGE_SIZE);
      if (error || !data) return null;
      const page = data as unknown as CreditBackRow[];
      creditBacks.push(...page);
      if (page.length < PAGE_SIZE) break;
      lastId = page[page.length - 1]!.id;
    }

    return aggregateDailyCounts({ visits, creditBacks, timezone, day });
  } catch {
    // ruling 18: a rejection answers like an error; nothing with row data is logged
    return null;
  }
}
