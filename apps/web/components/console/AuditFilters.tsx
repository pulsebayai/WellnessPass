'use client';
import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useOnline } from '@/components/ui/OfflineBanner';
import type { AuditQuery } from '@/lib/audit-query';

// Audit log filter row (spec UX §2a 3, §2e Offline). A GET form (`/console/audit?from=&to=&category=&scope=`) that
// works without JavaScript; with it, the same URL is pushed and the To-before-From rule is checked first, so a bad
// range loads nothing. Client only for the offline rule and the focus moves (h1 after filtering or paging, To on the
// date error). Option values are fixed words, never ids (the Scope option "center" means the active center).

const TO_BEFORE_FROM = 'The end date must be on or after the start date.';

const CATEGORIES: ReadonlyArray<{ value: string; label: string }> = [
  { value: '', label: 'All categories' },
  { value: 'credit', label: 'Credits' },
  { value: 'member', label: 'Members' },
  { value: 'role', label: 'Staff and accounts' },
  { value: 'visit', label: 'Queue and visits' },
  { value: 'center', label: 'Centers and settings' },
  { value: 'menu', label: 'Menu' },
];

const fieldClass =
  'mt-1 h-12 w-full rounded-xl border border-line bg-paper px-3 text-base text-ink focus:outline-none focus-visible:ring-2 focus-visible:ring-green';

export type AuditFocus = 'heading' | 'to' | null;

/** The only query fields the client receives (spec ec54e2d, review #4): no center id; the server holds the scope. */
export type AuditFilterValues = Pick<AuditQuery, 'category' | 'from' | 'to' | 'error'> & {
  scope: { kind: AuditQuery['scope']['kind'] };
};

export function AuditFilters({
  query,
  isPlatformAdmin,
  activeCenterName,
  filtersSet,
  focus,
}: {
  query: AuditFilterValues;
  isPlatformAdmin: boolean;
  activeCenterName: string | null;
  /** "Clear filters" is shown only when a filter is set. */
  filtersSet: boolean;
  /** Focus target on mount: the h1 after a filter submit or a page change, To on a date-range error. */
  focus: AuditFocus;
}) {
  const router = useRouter();
  const online = useOnline();
  const toRef = useRef<HTMLInputElement>(null);
  const [rangeError, setRangeError] = useState(query.error === 'to_before_from');

  useEffect(() => {
    if (focus === 'to') toRef.current?.focus();
    else if (focus === 'heading') document.getElementById('audit-title')?.focus();
  }, [focus]);

  const submit = (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!online) return;
    const data = new FormData(e.currentTarget);
    const get = (k: string) => {
      const v = data.get(k);
      return typeof v === 'string' ? v.trim() : '';
    };
    const from = get('from');
    const to = get('to');
    if (from && to && to < from) {
      setRangeError(true);
      toRef.current?.focus();
      return;
    }
    setRangeError(false);
    const params = new URLSearchParams();
    if (from) params.set('from', from);
    if (to) params.set('to', to);
    const category = get('category');
    if (category) params.set('category', category);
    if (get('scope') === 'platform') params.set('scope', 'platform');
    const search = params.toString();
    router.push(search ? `/console/audit?${search}` : '/console/audit');
  };

  const scope = query.scope.kind;

  return (
    <form method="get" action="/console/audit" aria-label="Filter the audit log" onSubmit={submit} className="mb-4">
      <div className="flex flex-col gap-4 lg:flex-row lg:flex-wrap lg:items-start">
        <div>
          <div className="flex flex-col gap-4 md:flex-row">
            <div>
              <label htmlFor="audit-from" className="block text-sm font-medium">
                From
              </label>
              <input id="audit-from" name="from" type="date" defaultValue={query.from ?? ''} aria-describedby="audit-dates-help" className={fieldClass} />
            </div>
            <div>
              <label htmlFor="audit-to" className="block text-sm font-medium">
                To
              </label>
              <input
                ref={toRef}
                id="audit-to"
                name="to"
                type="date"
                defaultValue={query.to ?? ''}
                aria-invalid={rangeError || undefined}
                aria-describedby={rangeError ? 'audit-to-error audit-dates-help' : 'audit-dates-help'}
                className={fieldClass}
              />
              {rangeError && (
                <p id="audit-to-error" className="mt-1 text-sm text-danger">
                  {TO_BEFORE_FROM}
                </p>
              )}
            </div>
          </div>
          <p id="audit-dates-help" className="mt-1 text-xs text-muted">
            Leave empty to see all dates.
          </p>
        </div>
        <div>
          <label htmlFor="audit-category" className="block text-sm font-medium">
            Category
          </label>
          <select id="audit-category" name="category" defaultValue={query.category ?? ''} className={fieldClass}>
            {CATEGORIES.map((c) => (
              <option key={c.value} value={c.value}>
                {c.label}
              </option>
            ))}
          </select>
        </div>
        {isPlatformAdmin && (
          <div>
            <label htmlFor="audit-scope" className="block text-sm font-medium">
              Scope
            </label>
            <select id="audit-scope" name="scope" defaultValue={scope === 'platform' ? 'platform' : 'center'} className={fieldClass}>
              {activeCenterName !== null && <option value="center">{activeCenterName}</option>}
              <option value="platform">Platform (no center)</option>
            </select>
          </div>
        )}
        <div className="flex flex-wrap items-center gap-4 lg:mt-6">
          <button
            type="submit"
            disabled={!online}
            className="h-12 rounded-xl bg-green px-5 font-medium text-paper focus:outline-none focus-visible:ring-2 focus-visible:ring-green focus-visible:ring-offset-2 disabled:opacity-50"
          >
            Apply filters
          </button>
          {filtersSet && (
            <Link
              href="/console/audit"
              prefetch={false}
              className="text-sm font-medium text-green underline focus:outline-none focus-visible:ring-2 focus-visible:ring-green"
            >
              Clear filters
            </Link>
          )}
        </div>
      </div>
      {!online && <p className="mt-2 text-sm text-muted">Connect to the internet to filter.</p>}
    </form>
  );
}
