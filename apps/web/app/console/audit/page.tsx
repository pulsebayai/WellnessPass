import type { Metadata } from 'next';
import Link from 'next/link';
import { AuditFilters, type AuditFocus } from '@/components/console/AuditFilters';
import { AuditLogTable } from '@/components/console/AuditLogTable';
import { requireConsoleAccess } from '@/lib/access';
import { auditCategoryLabel } from '@/lib/audit-copy';
import { loadAuditPage, parseAuditParams, type AuditQuery, type AuditViewer } from '@/lib/audit-query';
import { supabaseServer } from '@/lib/supabase-server';

// Audit log (07-A, spec UX §2, API "Audit read", D-64). Read-only; every read runs under the viewer's own RLS session
// (`console_audit_events`), and the scope comes from the viewer's role and server-side active center only: a center
// admin always reads the active center, a platform admin the active center or Platform (no center); no all-centers
// scope (A-4 (a)). URL params are untrusted (parseAuditParams): a bad value falls back to the default and no param's
// text is ever rendered; the page builds its links from the parsed query. No client fetch.

const PAGE_TITLE = 'Audit log · Wellness Pass';
export const metadata: Metadata = { title: PAGE_TITLE };

const PLATFORM_TZ = 'Asia/Kolkata';
const NO_MATCH = 'No entries match these filters.';
const linkClass = 'font-medium text-green underline focus:outline-none focus-visible:ring-2 focus-visible:ring-green';

function validTz(tz: unknown): string | null {
  if (typeof tz !== 'string' || tz === '') return null;
  try {
    new Intl.DateTimeFormat('en-IN', { timeZone: tz });
    return tz;
  } catch {
    return null;
  }
}

/** The page URL for the parsed filters (never a raw param), plus an optional cursor. */
function cursorOf(q: AuditQuery): { dir: 'before' | 'after'; ts: string; id: string } | undefined {
  return q.cursor ? { dir: q.cursor.dir === 'older' ? 'before' : 'after', ts: q.cursor.ts, id: q.cursor.id } : undefined;
}

function auditHref(q: AuditQuery, cursor?: { dir: 'before' | 'after'; ts: string; id: string }): string {
  const params = new URLSearchParams();
  if (q.error === null) {
    if (q.from) params.set('from', q.from);
    if (q.to) params.set('to', q.to);
  }
  if (q.category) params.set('category', q.category);
  if (q.scope.kind === 'platform') params.set('scope', 'platform');
  if (cursor) params.set(cursor.dir, `${cursor.ts}_${cursor.id}`);
  const search = params.toString();
  return search ? `/console/audit?${search}` : '/console/audit';
}

/** "12 Dec 2026" in the scope's timezone. */
function formatDate(iso: string, timeZone: string): string {
  return new Date(iso).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone });
}

/** Parts of a YYYY-MM-DD service date (a calendar date, no timezone shift): day, "Dec", year. */
function dayParts(day: string): { d: number; mon: string; y: string; key: string } {
  const date = new Date(`${day}T00:00:00Z`);
  return {
    d: date.getUTCDate(),
    mon: date.toLocaleDateString('en-IN', { month: 'short', timeZone: 'UTC' }),
    y: String(date.getUTCFullYear()),
    key: day.slice(0, 7),
  };
}

/** "12 Dec 2026" for a YYYY-MM-DD service date. */
function formatDay(day: string): string {
  const p = dayParts(day);
  return `${p.d} ${p.mon} ${p.y}`;
}

/** Date part of the result-line prefix (UX §2a 4): "1–12 Dec 2026", "28 Nov – 12 Dec 2026", "28 Dec 2026 – 3 Jan 2027",
 *  "12 Dec 2026", "from 1 Dec 2026", "until 12 Dec 2026", or "all dates". */
function datePart(from: string | null, to: string | null): string {
  if (from && to) {
    if (from === to) return formatDay(from);
    const a = dayParts(from);
    const b = dayParts(to);
    if (a.key === b.key) return `${a.d}–${b.d} ${b.mon} ${b.y}`;
    if (a.y === b.y) return `${a.d} ${a.mon} – ${b.d} ${b.mon} ${b.y}`;
    return `${formatDay(from)} – ${formatDay(to)}`;
  }
  if (from) return `from ${formatDay(from)}`;
  if (to) return `until ${formatDay(to)}`;
  return 'all dates';
}

/** Result-line prefix (UX §2a 4): "{category or All categories} · {date part}. " when Category, From or To is set;
 *  empty otherwise (scope never adds one). Only parsed values reach here, never a raw param. */
function filterSummary(q: AuditQuery): string {
  if (q.category === null && q.from === null && q.to === null) return '';
  const category = q.category ? auditCategoryLabel(q.category) : 'All categories';
  return `${category} · ${datePart(q.from, q.to)}. `;
}

/** Result line base (UX §2a 4): the Time-column dates of the rows shown, oldest – newest (the spec's example order). */
function resultBase(first: string, last: string): string {
  return first === last ? `Showing entries from ${first} on this page.` : `Showing entries ${first} – ${last} on this page.`;
}

export default async function AuditPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const access = await requireConsoleAccess();
  const params = await searchParams;
  const supabase = await supabaseServer();

  // The active center's timezone (center-local dates, UX §2a 3); a failed read shows the error card.
  let activeCenter: AuditViewer['activeCenter'] = null;
  let readFailed = false;
  if (access.activeCenter) {
    const { data, error } = await supabase.from('centers').select('timezone').eq('id', access.activeCenter.id).maybeSingle();
    const tz = validTz((data as { timezone?: unknown } | null)?.timezone);
    if (error || !tz) readFailed = true;
    activeCenter = { id: access.activeCenter.id, name: access.activeCenter.name, timezone: tz ?? PLATFORM_TZ };
  }

  const viewer: AuditViewer = { role: access.role, activeCenter };
  const query = parseAuditParams(params, viewer);
  // A bad range loads nothing with that range: the list reads without the dates and the error sits under To.
  const effective: AuditQuery = query.error ? { ...query, from: null, to: null } : query;
  const page = readFailed ? ({ ok: false } as const) : await loadAuditPage(supabase, effective);

  const platform = query.scope.kind === 'platform';
  const scopeName = platform ? null : (activeCenter?.name ?? null);
  const timeZone = platform ? PLATFORM_TZ : (activeCenter?.timezone ?? PLATFORM_TZ);
  const filtered = effective.category !== null || effective.from !== null || effective.to !== null;
  const filtersSet = filtered || query.error !== null || (platform && activeCenter !== null);
  const navigated = filtersSet || query.cursor !== null;
  const focus: AuditFocus = query.error ? 'to' : navigated ? 'heading' : null;

  return (
    <section aria-labelledby="audit-title">
      <title>{PAGE_TITLE}</title>
      <h1 id="audit-title" tabIndex={-1} className="text-2xl font-semibold focus:outline-none">
        Audit log
      </h1>
      <p className="mb-6 mt-1 text-sm text-muted">
        {scopeName !== null
          ? `Who changed what at ${scopeName}, newest first. Entries can't be edited or deleted.`
          : "Platform changes that belong to no center, newest first. Entries can't be edited or deleted."}
      </p>

      {/* Client component: its props and key go into the RSC payload, so they carry no center id (spec ec54e2d, #4). */}
      <AuditFilters
        key={`${activeCenter?.name ?? ''}|${auditHref(query, cursorOf(query))}|${query.error ?? ''}`}
        query={{ scope: { kind: query.scope.kind }, category: query.category, from: query.from, to: query.to, error: query.error }}
        isPlatformAdmin={access.role === 'platform_admin'}
        activeCenterName={activeCenter?.name ?? null}
        filtersSet={filtersSet}
        focus={focus}
      />

      {!page.ok ? (
        <div role="alert" className="rounded-3xl border border-line bg-paper p-6">
          <p data-testid="audit-load-error" className="font-medium text-danger">
            <span aria-hidden="true">! </span>We couldn&apos;t load the audit log.
          </p>
          <a
            href={auditHref(query, cursorOf(query))}
            className={`mt-2 inline-block ${linkClass}`}
          >
            Try again
          </a>
        </div>
      ) : page.rows.length === 0 ? (
        <div className="rounded-3xl border border-dashed border-line bg-paper p-10 text-center">
          {query.cursor !== null ? (
            <>
              <p data-testid="audit-empty">{NO_MATCH}</p>
              <Link href={auditHref(query)} prefetch={false} className={`mt-2 inline-block ${linkClass}`}>
                Back to the newest entries
              </Link>
            </>
          ) : filtered ? (
            <>
              <p data-testid="audit-empty">{NO_MATCH}</p>
              <Link href="/console/audit" prefetch={false} className={`mt-2 inline-block ${linkClass}`}>
                Clear filters
              </Link>
            </>
          ) : (
            <p data-testid="audit-empty">
              {scopeName !== null
                ? `Nothing recorded at ${scopeName} yet. Changes made in the console and at the counter appear here.`
                : 'No platform changes recorded yet.'}
            </p>
          )}
        </div>
      ) : (
        <>
          <p data-testid="audit-result-line" role="status" className="mb-3 text-sm text-muted">
            {`${filterSummary(effective)}${resultBase(formatDate(page.rows[page.rows.length - 1]!.occurred_at, timeZone), formatDate(page.rows[0]!.occurred_at, timeZone))}`}
          </p>
          <AuditLogTable
            rows={page.rows}
            scope={platform ? 'platform' : 'center'}
            activeCenterId={activeCenter?.id ?? null}
            caption={scopeName !== null ? `Audit log for ${scopeName}` : 'Platform audit log'}
          />
          {(page.newer || page.older) && (
            <div className="mt-4 flex flex-col gap-2 sm:flex-row sm:justify-between">
              {page.newer ? (
                <Link
                  href={auditHref(query, { dir: 'after', ...page.newer })}
                  prefetch={false}
                  className={`inline-flex min-h-12 items-center ${linkClass}`}
                >
                  ← Newer entries
                </Link>
              ) : (
                <span />
              )}
              {page.older && (
                <Link
                  href={auditHref(query, { dir: 'before', ...page.older })}
                  prefetch={false}
                  className={`inline-flex min-h-12 items-center ${linkClass}`}
                >
                  Older entries →
                </Link>
              )}
            </div>
          )}
        </>
      )}

      <p className="mt-6 text-xs text-muted">{`Times in ${timeZone}. Phone numbers and PINs are never recorded here.`}</p>
    </section>
  );
}
