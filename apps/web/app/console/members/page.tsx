import type { Metadata } from 'next';
import Link from 'next/link';
import type { ConsoleCenter } from '@wp/domain';
import { AddPersonButton } from '@/components/console/AddPersonDialog';
import { ClearSearchButton, MembersSearch, MembersTable, type MemberRow } from '@/components/console/MembersTable';
import { ShowMoreButton } from '@/components/console/ShowMoreButton';
import { formatAdded } from '@/components/console/StaffTable';
import { requireConsoleAccess } from '@/lib/access';
import { capText, maskRosterRows, pageWindow, parsePage, rosterFilter, showMoreState } from '@/lib/member-roster-query';
import { isOwnMembership } from '@/lib/own-membership';
import { supabaseServer } from '@/lib/supabase-server';

// Members at the server-side active center (spec UX §2, API → Reads → Roster; AC-24, D-27). Reads go through the
// viewer's RLS; phones are masked here, before anything is rendered. Paging is a cumulative window (`?page=n`, plan
// P-2): the read asks for one row more than it shows, and showMoreState decides between "Show more members", the cap
// line and nothing.

type RosterRead = {
  id: string;
  user_id: string;
  display_name: string;
  phone_e164: string;
  status: 'active' | 'paused';
  status_changed_at: string | null;
  created_at: string;
  balance: number;
};

/** Roster rows (masked) or null on a read error. `filter` is never `short` here. */
async function loadRoster(centerId: string, filter: ReturnType<typeof rosterFilter>, limit: number, viewerId: string): Promise<MemberRow[] | null> {
  const supabase = await supabaseServer();
  let query = supabase
    .from('member_roster')
    .select('id,user_id,display_name,phone_e164,status,status_changed_at,created_at,balance')
    .eq('center_id', centerId);
  if (filter.kind === 'name') query = query.ilike('display_name', filter.ilike);
  if (filter.kind === 'phone') query = query.like('phone_e164', filter.like);
  const { data, error } = await query.order('display_name', { ascending: true }).order('id', { ascending: true }).limit(limit);
  if (error || !data) return null;
  const rows = maskRosterRows(data as RosterRead[]);

  const userIds = [...new Set(rows.map((r) => r.user_id))];
  const pending = new Set<string>();
  if (userIds.length > 0) {
    const { data: pins, error: pinsError } = await supabase.from('auth_pins').select('user_id, must_change_pin').in('user_id', userIds);
    if (pinsError || !pins) return null;
    for (const p of pins as { user_id: string; must_change_pin: boolean }[]) if (p.must_change_pin) pending.add(p.user_id);
  }

  return rows.map((r) => ({
    id: r.id,
    name: r.display_name,
    phoneMasked: r.phoneMasked,
    balance: r.balance,
    status: r.status === 'paused' ? 'paused' : 'active',
    mustSetPin: pending.has(r.user_id),
    added: formatAdded(r.created_at),
    own: isOwnMembership(r, viewerId),
  }));
}

// Document title, rendered in the page as well as in `metadata`: the page's <title> stays in <head> while Next
// re-resolves the streamed metadata on "Show more members" (`?page=n`), so the route announcer sees an unchanged
// title and adds no live-region text (designer: Show more adds none).
const ROSTER_TITLE = 'Members · Wellness Pass';
export const metadata: Metadata = { title: ROSTER_TITLE };

const one = (v: string | string[] | undefined): string => (typeof v === 'string' ? v : '');

/**
 * What the page may echo of a search (D-27, spec UX §2 "nothing unmasked leaves the server"): a name query as typed;
 * a phone query of more than 4 digits only as its last 4 ("…0001"), and the search box then starts empty, so a full
 * number typed into the search never comes back in the HTML or RSC payload.
 */
function searchEcho(q: string, filter: ReturnType<typeof rosterFilter>): { echo: string; inputValue: string } {
  if (filter.kind !== 'phone') return { echo: q, inputValue: q };
  const digits = filter.like.replace(/\D/g, '');
  return digits.length <= 4 ? { echo: digits, inputValue: digits } : { echo: `…${digits.slice(-4)}`, inputValue: '' };
}

export default async function MembersPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const access = await requireConsoleAccess();
  const params = await searchParams;
  return (
    <>
      <title>{ROSTER_TITLE}</title>
      {access.activeCenter ? (
        <Roster center={access.activeCenter} viewer={access.role} viewerId={access.userId} q={one(params.q).trim()} page={parsePage(params.page)} />
      ) : (
        <NoCenter />
      )}
    </>
  );
}

async function Roster({
  center,
  viewer,
  viewerId,
  q,
  page,
}: {
  center: ConsoleCenter;
  viewer: 'platform_admin' | 'center_admin';
  viewerId: string;
  q: string;
  page: number;
}) {
  const parsed = rosterFilter(q);
  // A short query in the URL shows the hint (as the form does) and the unfiltered list.
  const short = parsed.kind === 'short';
  const filter = short ? ({ kind: 'all' } as const) : parsed;
  const searching = filter.kind !== 'all';
  const { echo, inputValue } = searchEcho(q, filter);
  const { limit, take } = pageWindow(page);
  const rows = await loadRoster(center.id, filter, limit, viewerId);
  const state = rows ? showMoreState(rows.length, page) : 'end';
  const shown = rows ? rows.slice(0, take) : [];
  const n = shown.length;
  const noResults = rows !== null && n === 0 && searching;

  return (
    <section aria-labelledby="members-title">
      <p className="text-sm font-semibold tracking-wide text-green">{center.name.toUpperCase()}</p>
      <div className="mb-6 mt-1 flex flex-wrap items-center justify-between gap-3">
        <h1 id="members-title" className="text-2xl font-semibold">
          Members
        </h1>
        <AddPersonButton role="member" centerId={center.id} centerName={center.name} viewer={viewer} />
      </div>

      <MembersSearch key={inputValue} q={inputValue} showClear={q !== '' && !noResults} initialHint={short} />

      {rows === null ? (
        <div role="alert" className="rounded-3xl border border-line bg-paper p-6">
          <p className="font-medium text-danger">
            <span aria-hidden="true">! </span>We couldn&apos;t load members.
          </p>
          <a href={`/console/members${inputValue ? `?${new URLSearchParams({ q: inputValue })}` : ''}`} className="mt-2 inline-block font-medium text-green underline">
            Try again
          </a>
        </div>
      ) : noResults ? (
        <div className="rounded-3xl border border-dashed border-line bg-paper p-10 text-center">
          <p>No members match “{echo}”. Check the spelling, or search by the last 4 digits of their phone.</p>
          <div className="mt-2">
            <ClearSearchButton />
          </div>
        </div>
      ) : n === 0 ? (
        <p className="rounded-3xl border border-dashed border-line bg-paper p-10 text-center">
          No members at {center.name} yet. Add a member, then record their subscription.
        </p>
      ) : (
        <>
          {state !== 'cap' && (
            <p role="status" className="mb-3 text-sm text-muted">
              {searching ? `${n} ${n === 1 ? 'member matches' : 'members match'} “${echo}”` : `${n} ${n === 1 ? 'member' : 'members'}`}
            </p>
          )}
          <div id="members-region">
            <MembersTable rows={shown} caption={`Members at ${center.name}`} />
          </div>
          {state === 'more' && <ShowMoreButton label="Show more members" nextPage={page + 1} regionId="members-region" focusIdPrefix="member-row-" />}
          {state === 'cap' && <p className="mt-4 rounded-xl bg-mint px-4 py-3 text-sm text-ink">{capText('members')}</p>}
        </>
      )}
    </section>
  );
}

/** Platform admin without an active center (spec UX §2 "No active center"). */
function NoCenter() {
  return (
    <section aria-labelledby="members-title">
      <h1 id="members-title" className="mb-6 text-2xl font-semibold">
        Members
      </h1>
      <div className="rounded-3xl border border-dashed border-line bg-paper p-10 text-center">
        <p>Create a center first.</p>
        <Link href="/console/centers" className="mt-2 inline-block font-medium text-green underline">
          Go to Centers
        </Link>
      </div>
    </section>
  );
}
