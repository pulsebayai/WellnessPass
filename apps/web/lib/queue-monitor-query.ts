import { supabaseServer } from '@/lib/supabase-server';
import { POSTGREST_MAX_ROWS } from '@/lib/member-roster-query';
import { centerServiceDay, validTimezone } from '@/lib/service-day';

// 08-A queue monitor read (spec API §1, §9 rulings 9, 10, 15, 16; FR-1, FR-2). Reads the active visits of the center's
// current service day under the viewer's RLS and returns the open orders (queued|preparing|ready, 11) plus count lines. No ids,
// names or phones are selected (AC-A2). Any error, null data, unreadable timezone or rejection → null (no partial rows).

export type MonitorRow = { tokenNo: number; visitKind: 'member' | 'guest'; kind: 'tea' | 'shake'; state: 'queued' | 'preparing' | 'ready'; queuedAt: string };
export type MonitorSnapshot = {
  serviceDay: string;
  serverNow: string;
  timezone: string;
  tea: MonitorRow[];
  shake: MonitorRow[];
  open: { tea: { queued: number; preparing: number; ready: number }; shake: { queued: number; preparing: number; ready: number } };
  context: { teaServed: number; shakeLocked: number }; // count lines only (UX-3), never rows
};

/** One deadline for the whole call (ruling 15): answers before the client's 10 s limit. */
const MONITOR_READ_DEADLINE_MS = 8_000;
const VISITS_PAGE_SIZE = POSTGREST_MAX_ROWS;
/** The FK hint is load-bearing (Risk 1): `orders_visit_fk` joins on user_id, which is null for guest orders. */
const VISITS_SELECT = 'token_no, kind, orders!orders_visit_center_fk(kind, state, queued_at)';

type OrderRead = { kind: string; state: string; queued_at: string | null };
type VisitRead = { token_no: number; kind: string; orders: OrderRead[] | null };

const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
/** queuedAt by code-unit order (µs kept, ruling 10), then token ascending. */
const byQueue = (a: MonitorRow, b: MonitorRow): number => cmp(a.queuedAt, b.queuedAt) || a.tokenNo - b.tokenNo;

export async function loadQueueMonitor(centerId: string): Promise<MonitorSnapshot | null> {
  try {
    const signal = AbortSignal.timeout(MONITOR_READ_DEADLINE_MS);
    const supabase = await supabaseServer();

    const center = await supabase.from('centers').select('timezone').eq('id', centerId).abortSignal(signal).maybeSingle();
    if (center.error || !center.data) return null;
    const rawTz: unknown = (center.data as { timezone?: unknown }).timezone;
    const serviceDay = centerServiceDay(rawTz, Date.now());
    const timezone = validTimezone(rawTz);
    if (serviceDay === null || timezone === null) return null;

    const visits: VisitRead[] = [];
    let last: number | null = null;
    for (;;) {
      let query = supabase
        .from('visits')
        .select(VISITS_SELECT)
        .eq('center_id', centerId)
        .eq('service_day', serviceDay)
        .eq('status', 'active');
      if (last !== null) query = query.gt('token_no', last);
      const { data, error } = await query.order('token_no').limit(VISITS_PAGE_SIZE).abortSignal(signal);
      if (error || !data) return null;
      const page = data as unknown as VisitRead[];
      visits.push(...page);
      if (page.length < VISITS_PAGE_SIZE) break;
      last = page[page.length - 1]!.token_no;
    }

    const tea: MonitorRow[] = [];
    const shake: MonitorRow[] = [];
    let teaServed = 0;
    let shakeLocked = 0;
    for (const v of visits) {
      const visitKind = v.kind === 'guest' ? 'guest' : 'member';
      for (const o of v.orders ?? []) {
        if (o.kind === 'tea' && o.state === 'served') teaServed += 1;
        if (o.kind === 'shake' && o.state === 'locked') shakeLocked += 1;
        if ((o.state === 'queued' || o.state === 'preparing' || o.state === 'ready') && (o.kind === 'tea' || o.kind === 'shake') && typeof o.queued_at === 'string') {
          const row: MonitorRow = { tokenNo: v.token_no, visitKind, kind: o.kind, state: o.state, queuedAt: o.queued_at };
          (o.kind === 'tea' ? tea : shake).push(row);
        }
      }
    }
    tea.sort(byQueue);
    shake.sort(byQueue);
    const count = (rows: MonitorRow[], state: MonitorRow['state']) => rows.filter((r) => r.state === state).length;

    return {
      serviceDay,
      serverNow: new Date().toISOString(),
      timezone,
      tea,
      shake,
      open: {
        tea: { queued: count(tea, 'queued'), preparing: count(tea, 'preparing'), ready: count(tea, 'ready') },
        shake: { queued: count(shake, 'queued'), preparing: count(shake, 'preparing'), ready: count(shake, 'ready') },
      },
      context: { teaServed, shakeLocked },
    };
  } catch {
    // ruling 9: a rejection (deadline AbortError included) answers like an error; nothing with row data is logged
    return null;
  }
}
