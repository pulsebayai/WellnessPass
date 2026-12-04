'use client';
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { memberSearch } from '@wp/domain';
import { useOnline } from '@/components/ui/OfflineBanner';
import { StatusBadge } from '@/components/ui/StatusBadge';
import { parsePage } from '@/lib/member-roster-query';

// Members roster pieces (spec UX §2). The page (server) reads `member_roster` under RLS and masks every phone with
// maskRosterRows before these components get the rows, so neither the HTML nor the RSC payload holds a full phone
// (D-27). Search is a GET form (`?q=`), so it works by keyboard and survives reload; a short query shows the hint and
// sends nothing.

export type MemberRow = {
  id: string;
  name: string;
  phoneMasked: string;
  balance: number;
  status: 'active' | 'paused';
  mustSetPin: boolean;
  /** Pre-formatted on the server (en-IN, Asia/Kolkata). */
  added: string;
  /** The viewer's own membership (D-41): "You" tag. */
  own: boolean;
};

const SHORT_HINT = 'Type at least 2 letters or 4 digits.';

/** sessionStorage key: the roster search (`q`, `page`) this tab showed last, for the detail page's back link. */
const RETURN_KEY = 'wp_members_return';

/**
 * Roster href for `q` and `page`, validated: `page` through parsePage (1 → omitted), `q` trimmed, capped and encoded
 * by URLSearchParams. Anything else in the stored value is dropped.
 */
function rosterHref(raw: string | null): string {
  const stored = new URLSearchParams(raw ?? '');
  const params = new URLSearchParams();
  const q = (stored.get('q') ?? '').trim().slice(0, 100);
  const page = parsePage(stored.get('page') ?? undefined);
  if (q) params.set('q', q);
  if (page > 1) params.set('page', String(page));
  const search = params.toString();
  return search ? `/console/members?${search}` : '/console/members';
}

/**
 * Back link "Members" on member detail (UX-AC-21): returns to the roster with the search and page this tab showed
 * last. The value lives in this tab's sessionStorage only and is applied after mount, so it is never part of the
 * server HTML or RSC payload (a phone query stays out of them, D-27); the server renders the plain roster link.
 */
export function MembersBackLink() {
  const [href, setHref] = useState('/console/members');
  useEffect(() => {
    try {
      setHref(rosterHref(window.sessionStorage.getItem(RETURN_KEY)));
    } catch {
      // storage unavailable: the plain roster link stays
    }
  }, []);
  return (
    <Link href={href} className="text-sm font-medium text-green underline focus:outline-none focus-visible:ring-2 focus-visible:ring-green">
      Members
    </Link>
  );
}

/** Keeps the roster's current `q` and `page` (validated) for MembersBackLink. */
function useRememberRosterSearch() {
  const searchParams = useSearchParams();
  const q = searchParams.get('q') ?? '';
  const page = searchParams.get('page') ?? '';
  useEffect(() => {
    try {
      const href = rosterHref(new URLSearchParams({ q, page }).toString());
      window.sessionStorage.setItem(RETURN_KEY, href.split('?')[1] ?? '');
    } catch {
      // storage unavailable: the back link falls back to the plain roster
    }
  }, [q, page]);
}

const textButtonClass = 'text-sm font-medium text-green underline focus:outline-none focus-visible:ring-2 focus-visible:ring-green';

/** Search form (`role="search"`). `showClear`: the "Clear search" button sits here unless the no-results card has it. */
export function MembersSearch({ q, showClear, initialHint = false }: { q: string; showClear: boolean; initialHint?: boolean }) {
  const router = useRouter();
  const online = useOnline();
  const [value, setValue] = useState(q);
  const [hint, setHint] = useState(initialHint);

  const submit = (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!online) return;
    const trimmed = value.trim();
    if (memberSearch(trimmed).kind === 'short') {
      setHint(true);
      return;
    }
    setHint(false);
    router.push(trimmed === '' ? '/console/members' : `/console/members?${new URLSearchParams({ q: trimmed })}`);
  };

  return (
    <form role="search" action="/console/members" method="get" onSubmit={submit} className="mb-4">
      <label htmlFor="members-search" className="block text-sm font-medium">
        Search members
      </label>
      <div className="mt-1 flex flex-wrap items-center gap-3">
        <input
          id="members-search"
          name="q"
          type="search"
          placeholder="Name or phone"
          autoComplete="off"
          value={value}
          disabled={!online}
          aria-describedby={hint ? 'members-search-hint' : undefined}
          onChange={(e) => {
            setValue(e.target.value);
            setHint(false);
          }}
          className="h-12 w-full max-w-sm rounded-xl border border-line bg-paper px-3 text-base text-ink focus:outline-none focus-visible:ring-2 focus-visible:ring-green"
        />
        <button
          type="submit"
          disabled={!online}
          className="h-12 rounded-xl border border-line px-5 font-medium text-ink focus:outline-none focus-visible:ring-2 focus-visible:ring-green disabled:opacity-50"
        >
          Search
        </button>
        {showClear && <ClearSearchButton />}
      </div>
      {hint && (
        <p id="members-search-hint" className="mt-1 text-sm text-muted">
          {SHORT_HINT}
        </p>
      )}
    </form>
  );
}

/** "Clear search": back to the unfiltered roster (page reset). */
export function ClearSearchButton() {
  const router = useRouter();
  return (
    <button type="button" onClick={() => router.push('/console/members')} className={textButtonClass}>
      Clear search
    </button>
  );
}

/** Roster table (masked rows only). Name link of row i: `id="member-row-<i>"` (Show more focus target, P-2). */
export function MembersTable({ rows, caption }: { rows: MemberRow[]; caption: string }) {
  useRememberRosterSearch();
  return (
    <div className="overflow-x-auto rounded-3xl border border-line bg-paper">
      <table className="w-full text-left text-sm">
        <caption className="sr-only">{caption}</caption>
        <thead className="border-b border-line text-xs uppercase tracking-wide text-muted">
          <tr>
            <th scope="col" className="px-4 py-3 font-semibold">Name</th>
            <th scope="col" className="px-4 py-3 font-semibold">Phone</th>
            <th scope="col" className="px-4 py-3 text-right font-semibold">Balance</th>
            <th scope="col" className="px-4 py-3 font-semibold">Status</th>
            <th scope="col" className="px-4 py-3 font-semibold">Added</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => {
            const last4 = r.phoneMasked.startsWith('+91') ? r.phoneMasked.slice(-4) : '';
            return (
              <tr key={r.id} className="border-b border-line last:border-b-0">
                <td className="px-4 py-3 font-medium">
                  <Link
                    id={`member-row-${i}`}
                    data-membership-id={r.id}
                    href={`/console/members/${r.id}`}
                    prefetch={false}
                    className="font-medium text-green underline focus:outline-none focus-visible:ring-2 focus-visible:ring-green"
                  >
                    {r.name}
                  </Link>
                  {r.own && <span className="ml-2 rounded-full bg-mint px-2 py-0.5 text-xs text-green">You</span>}
                </td>
                <td className="px-4 py-3 whitespace-nowrap">
                  {last4 ? (
                    <>
                      <span aria-hidden="true">{r.phoneMasked}</span>
                      <span className="sr-only">phone ending {last4.split('').join(' ')}</span>
                    </>
                  ) : (
                    <span>{r.phoneMasked}</span>
                  )}
                </td>
                <td className="px-4 py-3 text-right tabular-nums">
                  {r.balance}
                  <span className="sr-only"> credits</span>
                </td>
                <td className="px-4 py-3">
                  <span className="inline-flex flex-wrap gap-1">
                    <StatusBadge status={r.status} />
                    {r.mustSetPin && <StatusBadge status="must_set_pin" />}
                  </span>
                </td>
                <td className="px-4 py-3 whitespace-nowrap text-muted">{r.added}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
