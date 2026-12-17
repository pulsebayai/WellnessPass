// 07-A audit log query (spec API "Audit read", UX §2a/§2e; A-4 (a): active center or Platform, no all-centers scope).
// URL params are untrusted: a bad value falls back to the default and is never echoed. Cursor params (tester A8
// contract): `before=<occurred_at>_<id>` (older page, cursor = last shown row), `after=<occurred_at>_<id>` (newer
// page, cursor = first shown row); the timestamp is kept verbatim (µs). The id is the bigint `audit_events.id` in
// canonical decimal (digits only, no sign or leading zero, 1 … 2^63−1), kept as a string end to end (never a JS
// number, which loses precision above 2^53) and passed to PostgREST as text.
import type { SupabaseClient } from '@supabase/supabase-js';
import type { AuditRow } from '@/lib/audit-copy';

export type AuditCategory = 'credit' | 'member' | 'role' | 'visit' | 'center' | 'menu';

export type AuditViewer = {
  role: 'platform_admin' | 'center_admin';
  activeCenter: { id: string; name: string; timezone: string } | null;
};

export type AuditQuery = {
  scope: { kind: 'center'; centerId: string; timezone: string } | { kind: 'platform' };
  category: AuditCategory | null;
  from: string | null;
  to: string | null;
  cursor: { dir: 'older' | 'newer'; ts: string; id: string } | null;
  error: 'to_before_from' | null;
};

type PageLink = { ts: string; id: string } | null;

const CATEGORIES: readonly AuditCategory[] = ['credit', 'member', 'role', 'visit', 'center', 'menu'];
const PAGE_SIZE = 50;
const READ_LIMIT = 51;
const PLATFORM_TIMEZONE = 'Asia/Kolkata';
const SELECT = [
  'id:id::text',
  'occurred_at',
  'center_name',
  'center_timezone',
  'category',
  'action',
  'actor_role',
  'actor_name',
  'object_type',
  'reason',
  'before',
  'after',
  'subject_membership_id',
  'subject_name',
  'token_no',
  'visit_kind',
].join(',');

const BIGINT_ID = /^[1-9]\d{0,18}$/;
const BIGINT_MAX = '9223372036854775807';

/** Canonical decimal bigint id, 1 ≤ id ≤ 2^63−1 (string compare: same length, so lexical = numeric). */
function isAuditId(v: string): boolean {
  return BIGINT_ID.test(v) && (v.length < BIGINT_MAX.length || v <= BIGINT_MAX);
}
const ISO_TS = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})$/;
const DAY = /^(\d{4})-(\d{2})-(\d{2})$/;

function single(v: string | string[] | undefined): string | null {
  return typeof v === 'string' ? v : null;
}

function parseDay(v: string | null): string | null {
  if (v === null) return null;
  const m = DAY.exec(v);
  if (!m) return null;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const t = new Date(Date.UTC(y, mo - 1, d));
  return t.getUTCFullYear() === y && t.getUTCMonth() === mo - 1 && t.getUTCDate() === d ? v : null;
}

function parseCursor(v: string | null): { ts: string; id: string } | null {
  if (v === null) return null;
  const parts = v.split('_');
  if (parts.length !== 2) return null;
  const [ts, id] = parts as [string, string];
  if (!ISO_TS.test(ts) || Number.isNaN(Date.parse(ts)) || !isAuditId(id)) return null;
  return { ts, id };
}

export function parseAuditParams(
  params: Record<string, string | string[] | undefined>,
  viewer: AuditViewer,
): AuditQuery {
  const center = viewer.activeCenter;
  let scope: AuditQuery['scope'];
  if (viewer.role === 'platform_admin' && (center === null || single(params.scope) === 'platform')) {
    scope = { kind: 'platform' };
  } else if (center !== null) {
    scope = { kind: 'center', centerId: center.id, timezone: center.timezone };
  } else {
    // A center admin always has an active center on this page; without one, show no center's rows.
    scope = { kind: 'platform' };
  }

  const rawCategory = single(params.category);
  const category = CATEGORIES.find((c) => c === rawCategory) ?? null;
  const from = parseDay(single(params.from));
  const to = parseDay(single(params.to));
  const error = from !== null && to !== null && to < from ? 'to_before_from' : null;

  const before = parseCursor(single(params.before));
  const after = parseCursor(single(params.after));
  const hasBoth = params.before !== undefined && params.after !== undefined;
  let cursor: AuditQuery['cursor'] = null;
  if (!hasBoth && before) cursor = { dir: 'older', ...before };
  else if (!hasBoth && after) cursor = { dir: 'newer', ...after };

  return { scope, category, from, to, cursor, error };
}

/** UTC offset (ms) of `timezone` at instant `t`. */
function offsetMs(t: number, timezone: string): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: timezone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(new Date(t));
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value);
  const local = Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'), get('second'));
  return local - Math.floor(t / 1000) * 1000;
}

/** Local midnight of the UTC-calendar date `utcMidnight` in `timezone`, as an instant. */
function localMidnight(utcMidnight: number, timezone: string): number {
  let t = utcMidnight - offsetMs(utcMidnight, timezone);
  t = utcMidnight - offsetMs(t, timezone);
  return t;
}

/** Center-local day → [start, end) instants (ISO, UTC). */
export function dayBoundsUtc(day: string, timezone: string): { start: string; end: string } {
  const m = DAY.exec(day);
  if (!m) throw new RangeError('dayBoundsUtc: day must be YYYY-MM-DD');
  const base = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return {
    start: new Date(localMidnight(base, timezone)).toISOString(),
    end: new Date(localMidnight(base + 86_400_000, timezone)).toISOString(),
  };
}

type AuditRead = { filters: Array<[string, string]>; order: string; limit: 51 };

/** The PostgREST reads for a page: one for the first page, two (ties, then range) for a cursor page. */
export function auditReads(q: AuditQuery): AuditRead[] {
  const tz = q.scope.kind === 'center' ? q.scope.timezone : PLATFORM_TIMEZONE;
  const base: Array<[string, string]> = [
    q.scope.kind === 'center' ? ['center_id', `eq.${q.scope.centerId}`] : ['center_id', 'is.null'],
  ];
  if (q.category) base.push(['category', `eq.${q.category}`]);
  if (q.from) base.push(['occurred_at', `gte.${dayBoundsUtc(q.from, tz).start}`]);
  if (q.to) base.push(['occurred_at', `lt.${dayBoundsUtc(q.to, tz).end}`]);

  const c = q.cursor;
  if (!c) return [{ filters: base, order: 'occurred_at.desc,id.desc', limit: READ_LIMIT }];
  if (c.dir === 'older') {
    return [
      { filters: [...base, ['occurred_at', `eq.${c.ts}`], ['id', `lt.${c.id}`]], order: 'id.desc', limit: READ_LIMIT },
      { filters: [...base, ['occurred_at', `lt.${c.ts}`]], order: 'occurred_at.desc,id.desc', limit: READ_LIMIT },
    ];
  }
  return [
    { filters: [...base, ['occurred_at', `eq.${c.ts}`], ['id', `gt.${c.id}`]], order: 'id.asc', limit: READ_LIMIT },
    { filters: [...base, ['occurred_at', `gt.${c.ts}`]], order: 'occurred_at.asc,id.asc', limit: READ_LIMIT },
  ];
}

function link(r: AuditRow | undefined): PageLink {
  // The read selects `id:id::text`, so the bigint id arrives as a JSON string and is used as is (never a JS number).
  return r ? { ts: r.occurred_at, id: r.id } : null;
}

/** Keyset merge: reads concatenated in order, 50 kept (newer pages reversed), the 51st decides the far link. */
export function mergeAuditPage(
  q: AuditQuery,
  results: AuditRow[][],
): { rows: AuditRow[]; older: PageLink; newer: PageLink } {
  const all = results.flat();
  const more = all.length > PAGE_SIZE;
  const kept = all.slice(0, PAGE_SIZE);
  if (q.cursor?.dir === 'newer') {
    const rows = [...kept].reverse();
    return { rows, newer: more ? link(rows[0]) : null, older: link(rows[rows.length - 1]) };
  }
  return {
    rows: kept,
    older: more ? link(kept[kept.length - 1]) : null,
    newer: q.cursor ? link(kept[0]) : null,
  };
}

/** Runs the page's reads under the caller's session (RLS); any failure → { ok: false }; never throws. */
export async function loadAuditPage(
  supabase: SupabaseClient,
  q: AuditQuery,
): Promise<{ ok: true; rows: AuditRow[]; older: PageLink; newer: PageLink } | { ok: false }> {
  try {
    const results = await Promise.all(
      auditReads(q).map(async (read) => {
        let query = supabase.from('console_audit_events').select(SELECT);
        for (const [column, value] of read.filters) {
          const dot = value.indexOf('.');
          query = query.filter(column, value.slice(0, dot), value.slice(dot + 1));
        }
        let ordered = query;
        for (const part of read.order.split(',')) {
          const [column, dir] = part.split('.') as [string, string];
          ordered = ordered.order(column, { ascending: dir === 'asc' });
        }
        const { data, error } = await ordered.limit(read.limit);
        if (error || !Array.isArray(data)) throw new Error('audit read failed');
        return data as unknown as AuditRow[];
      }),
    );
    return { ok: true, ...mergeAuditPage(q, results) };
  } catch {
    return { ok: false };
  }
}
