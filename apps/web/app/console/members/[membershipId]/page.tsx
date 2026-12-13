import { formatCreditChange, maskPhoneIN, type LedgerEntryType } from '@wp/domain';
import type { Metadata } from 'next';
import type { ConsoleCenter } from '@wp/domain';
import { LedgerHistoryTable, type HistoryRow } from '@/components/console/LedgerHistoryTable';
import { MemberActions } from '@/components/console/MemberActions';
import { MembersBackLink } from '@/components/console/MembersTable';
import { ShowMoreButton } from '@/components/console/ShowMoreButton';
import { formatAdded } from '@/components/console/StaffTable';
import { StatusBadge } from '@/components/ui/StatusBadge';
import { requireConsoleAccess } from '@/lib/access';
import { consoleLedgerLabel } from '@/lib/adjustment';
import { capText, pageWindow, parsePage, showMoreState, type ShowMoreState } from '@/lib/member-roster-query';
import { isOwnMembership } from '@/lib/own-membership';
import { supabaseServer } from '@/lib/supabase-server';

// Member detail (spec UX §3, API → Reads → Member detail; AC-8, UX-AC-8; D-27, D-36, D-41). With person detail the
// only console surface with the full phone (D-27). Every read runs under the viewer's RLS session. The membership is
// read with `center_id = <server-side active center>` first; anything else (other center, guessed id, center
// switched) → "not visible", so the phone never reaches the HTML or RSC payload. Opening this URL never changes the
// active center. History: cumulative window `?page=n` (plan P-2/N8), order created_at desc, id desc; reasons and
// actors from the admin-only notes; actor names only where 02 RLS already lets the viewer read the profile,
// otherwise the role. A read error → error state, never "not visible". Reset PIN: one boolean from
// `member_reset_permission`, by membership id only (O-2 decided in SQL, no reason; spec API → Reads, Risk 11).

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DEFAULT_TZ = 'Asia/Kolkata';
/** Ids per `in.(…)` filter: keeps each REST URL short (≤ 951 history rows → at most 10 reads). */
const IN_CHUNK = 100;
const ROLE_FALLBACK: Record<string, string> = {
  platform_admin: 'Platform admin',
  center_admin: 'Center admin',
  staff: 'Staff',
  system: 'System',
};

type Membership = {
  id: string;
  user_id: string;
  display_name: string;
  phone_e164: string;
  status: 'active' | 'paused';
  status_changed_at: string | null;
  created_at: string;
  consent_confirmed_at: string;
  consent_confirmed_by: string;
  consent_actor_role: string;
  balance: number;
  has_live_opening_balance: boolean;
};

type LedgerRead = {
  id: string;
  entry_type: string;
  quantity: number;
  order_ref: string | null;
  voids_entry_id: string | null;
  voided_by_entry_id: string | null;
  voided_at: string | null;
  created_at: string;
  visit_token_no: number | null;
  visit_id: string | null;
  visit_status: string | null;
  visit_credit_returned: boolean | null;
};

type NoteRead = { entry_id: string; reason: string | null; actor_id: string; actor_role: string };

type Detail = {
  m: Membership;
  mustSetPin: boolean;
  /** `member_reset_permission.can_reset_pin` (false when no row). */
  canResetPin: boolean;
  pauseReason: string | null;
  consentBy: string;
  /** null = the history could not be read. */
  history: { rows: HistoryRow[]; state: ShowMoreState } | null;
};

/** "+919000000001" → "+91 90000 00001" (spec UX §3, as 02 person detail). */
function spacedPhone(e164: string): string {
  return /^\+91\d{10}$/.test(e164) ? `+91 ${e164.slice(3, 8)} ${e164.slice(8)}` : e164;
}

function validTz(tz: unknown): string {
  if (typeof tz !== 'string' || tz === '') return DEFAULT_TZ;
  try {
    new Intl.DateTimeFormat('en-IN', { timeZone: tz });
    return tz;
  } catch {
    return DEFAULT_TZ;
  }
}

/** "3 Dec 2026, 10:15 am" (spec UX §0 Dates, en-IN, the center's timezone). */
function formatDateTime(iso: string, timeZone: string): string {
  const d = new Date(iso);
  const date = d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone });
  const time = d.toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit', hour12: true, timeZone });
  return `${date}, ${time}`;
}

function formatDayMonth(iso: string, timeZone: string): string {
  return new Date(iso).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', timeZone });
}

const chunks = <T,>(xs: T[], n: number): T[][] => {
  const out: T[][] = [];
  for (let i = 0; i < xs.length; i += n) out.push(xs.slice(i, i + n));
  return out;
};

type Db = Awaited<ReturnType<typeof supabaseServer>>;

/** Notes (reason, actor) for the listed entries; null on a read error. */
async function loadNotes(supabase: Db, ids: string[]): Promise<Map<string, NoteRead> | null> {
  const results = await Promise.all(
    chunks(ids, IN_CHUNK).map((c) => supabase.from('credit_ledger_notes').select('entry_id, reason, actor_id, actor_role').in('entry_id', c)),
  );
  const out = new Map<string, NoteRead>();
  for (const r of results) {
    if (r.error || !r.data) return null;
    for (const n of r.data as NoteRead[]) out.set(n.entry_id, n);
  }
  return out;
}

/** History rows + paging state; null on any read error (never a partial list). */
async function loadHistory(
  supabase: Db,
  membershipId: string,
  page: number,
  timeZone: string,
  extraActorIds: string[],
  own: boolean,
): Promise<{ rows: HistoryRow[]; state: ShowMoreState; names: Map<string, string> } | null> {
  const { limit, take } = pageWindow(page);
  const { data, error } = await supabase
    .from('ledger_history')
    .select(
      'id, entry_type, quantity, order_ref, voids_entry_id, voided_by_entry_id, voided_at, created_at, visit_token_no, visit_id, visit_status, visit_credit_returned',
    )
    .eq('membership_id', membershipId)
    .order('created_at', { ascending: false })
    .order('id', { ascending: false })
    .limit(limit);
  if (error || !data) return null;
  const all = data as LedgerRead[];
  const state = showMoreState(all.length, page);
  const shown = all.slice(0, take);

  const notes = await loadNotes(
    supabase,
    shown.map((e) => e.id),
  );
  if (!notes) return null;

  // Order ID of a voided subscription whose original row is older than the window.
  const byId = new Map(shown.map((e) => [e.id, e]));
  const missing = [...new Set(shown.filter((e) => e.voids_entry_id && !byId.has(e.voids_entry_id)).map((e) => e.voids_entry_id as string))];
  const originals = new Map<string, string | null>();
  if (missing.length > 0) {
    const { data: o, error: oError } = await supabase.from('ledger_history').select('id, order_ref').in('id', missing);
    if (oError || !o) return null;
    for (const x of o as { id: string; order_ref: string | null }[]) originals.set(x.id, x.order_ref);
  }

  // Actor names: only profiles the viewer may already read under 02 RLS; the rest falls back to the role.
  const actorIds = [...new Set([...[...notes.values()].map((n) => n.actor_id), ...extraActorIds])];
  const names = new Map<string, string>();
  if (actorIds.length > 0) {
    const { data: p, error: pError } = await supabase.from('profiles').select('id, display_name').in('id', actorIds);
    if (!pError && p) for (const x of p as { id: string; display_name: string }[]) names.set(x.id, x.display_name);
  }

  const rows: HistoryRow[] = shown.map((e) => {
    const type = e.entry_type as LedgerEntryType;
    const note = notes.get(e.id);
    const reason = note?.reason ?? null;
    let reference = '—';
    if (type === 'grant') reference = `Order ${e.order_ref ?? ''}`;
    else if (type === 'grant_void') {
      const ref = e.voids_entry_id ? (byId.get(e.voids_entry_id)?.order_ref ?? originals.get(e.voids_entry_id) ?? null) : null;
      reference = [ref ? `Voids order ${ref}` : 'Voids subscription', reason].filter(Boolean).join(' · ');
    } else if (reason) reference = reason;
    const live = e.voided_by_entry_id === null;
    const tokenNo =
      (e.entry_type === 'debit' || e.entry_type === 'refund' || e.entry_type === 'adjustment') && typeof e.visit_token_no === 'number'
        ? e.visit_token_no
        : null;
    return {
      id: e.id,
      label: consoleLedgerLabel(e.entry_type),
      change: formatCreditChange(e.quantity),
      quantity: e.quantity,
      tokenNo,
      visitId: e.visit_id ?? null,
      visitStatus: e.visit_status ?? null,
      visitCreditReturned: typeof e.visit_credit_returned === 'boolean' ? e.visit_credit_returned : null,
      // "Give back 1 credit…" (07-A AC-9a, UX §1c): a debit with a token, not own, visit ended, nothing credited back.
      giveBack:
        e.entry_type === 'debit' &&
        tokenNo !== null &&
        e.visit_id !== null &&
        !own &&
        (e.visit_status === 'completed' || e.visit_status === 'cancelled') &&
        e.visit_credit_returned === false,
      reference,
      by: note ? (names.get(note.actor_id) ?? ROLE_FALLBACK[note.actor_role] ?? '—') : '—',
      date: formatDateTime(e.created_at, timeZone),
      voidedTag: !live && e.voided_at ? `Voided ${formatDayMonth(e.voided_at, timeZone)}` : null,
      voidable:
        live && (type === 'grant' || type === 'opening_balance')
          ? { id: e.id, kind: type, orderRef: e.order_ref, quantity: e.quantity, date: formatDateTime(e.created_at, timeZone) }
          : null,
    };
  });
  return { rows, state, names };
}

async function loadDetail(membershipId: string, center: ConsoleCenter, page: number, viewerId: string): Promise<Detail | 'not_visible' | 'error'> {
  if (!UUID_RE.test(membershipId)) return 'not_visible';
  try {
    const supabase = await supabaseServer();
    // 1. The membership at the active center only, or not visible.
    const { data, error } = await supabase
      .from('member_roster')
      .select(
        'id, user_id, display_name, phone_e164, status, status_changed_at, created_at, consent_confirmed_at, consent_confirmed_by, consent_actor_role, balance, has_live_opening_balance',
      )
      .eq('id', membershipId)
      .eq('center_id', center.id)
      .maybeSingle();
    if (error) return 'error';
    if (!data) return 'not_visible';
    const m = data as Membership;

    // 2. Everything else, under RLS.
    const [tz, pin, reset, pause] = await Promise.all([
      supabase.from('centers').select('timezone').eq('id', center.id).maybeSingle(),
      supabase.from('auth_pins').select('must_change_pin').eq('user_id', m.user_id).maybeSingle(),
      supabase.from('member_reset_permission').select('can_reset_pin').eq('membership_id', m.id).maybeSingle(),
      m.status === 'paused'
        ? supabase
            .from('membership_status_changes')
            .select('reason')
            .eq('membership_id', m.id)
            .order('created_at', { ascending: false })
            .limit(1)
            .maybeSingle()
        : Promise.resolve({ data: null, error: null }),
    ]);
    if (pin.error || reset.error || pause.error) return 'error';
    const timezone = validTz((tz.data as { timezone?: unknown } | null)?.timezone);
    const history = await loadHistory(supabase, m.id, page, timezone, [m.consent_confirmed_by], isOwnMembership(m, viewerId));

    let consentBy = ROLE_FALLBACK[m.consent_actor_role] ?? '—';
    if (history) consentBy = history.names.get(m.consent_confirmed_by) ?? consentBy;
    else {
      const { data: p } = await supabase.from('profiles').select('display_name').eq('id', m.consent_confirmed_by).maybeSingle();
      if (p) consentBy = (p as { display_name: string }).display_name;
    }

    return {
      m,
      mustSetPin: (pin.data as { must_change_pin: boolean } | null)?.must_change_pin === true,
      canResetPin: (reset.data as { can_reset_pin: boolean | null } | null)?.can_reset_pin === true,
      pauseReason: (pause.data as { reason: string } | null)?.reason ?? null,
      consentBy,
      history: history ? { rows: history.rows, state: history.state } : null,
    };
  } catch {
    return 'error';
  }
}

// Back to the roster with the search and page it last showed (UX-AC-21; MembersBackLink keeps both client-side).
const backLink = <MembersBackLink />;

// Document title, rendered in the page as well as in `metadata`: the page's <title> stays in <head> while Next
// re-resolves the streamed metadata on "Show older entries" (`?page=n`), so the route announcer sees an unchanged
// title and adds no live-region text (designer: Show more adds none).
const DETAIL_TITLE = 'Member details · Wellness Pass';
const pageTitle = <title>{DETAIL_TITLE}</title>;
export const metadata: Metadata = { title: DETAIL_TITLE };

export default async function MemberDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ membershipId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const access = await requireConsoleAccess();
  const { membershipId } = await params;
  const page = parsePage((await searchParams).page);
  const center = access.activeCenter;
  const result = center ? await loadDetail(membershipId, center, page, access.userId) : 'not_visible';

  if (result === 'error') {
    return (
      <section>
        {pageTitle}
        {backLink}
        <div role="alert" className="mt-4 rounded-3xl border border-line bg-paper p-6">
          <p className="font-medium text-danger">
            <span aria-hidden="true">! </span>We couldn&apos;t load this member.
          </p>
          <a href={`/console/members/${encodeURIComponent(membershipId)}`} className="mt-2 inline-block font-medium text-green underline">
            Try again
          </a>
        </div>
      </section>
    );
  }

  if (result === 'not_visible' || !center) {
    return (
      <section>
        {pageTitle}
        {backLink}
        <h1 className="mt-4 text-xl font-semibold">This member isn&apos;t on your member list.</h1>
      </section>
    );
  }

  const { m, mustSetPin, canResetPin, pauseReason, consentBy, history } = result;
  const own = isOwnMembership(m, access.userId);
  const paused = m.status === 'paused';
  const balance = history ? m.balance : null;

  return (
    <section aria-labelledby="member-title">
      {pageTitle}
      {backLink}
      <div className="mt-4 flex flex-wrap items-center gap-3">
        <h1 id="member-title" tabIndex={-1} className="text-2xl font-semibold focus:outline-none focus-visible:ring-2 focus-visible:ring-green">
          {m.display_name}
          {own && <span className="ml-3 rounded-full bg-mint px-2 py-0.5 align-middle text-xs text-green">You</span>}
        </h1>
        <StatusBadge status={paused ? 'paused' : 'active'} />
        {mustSetPin && <StatusBadge status="must_set_pin" />}
      </div>
      {paused && (
        <p className="mt-2 text-sm">
          Paused: they can&apos;t order at {center.name}. You can still record subscriptions.
        </p>
      )}

      <dl className="mt-6 grid max-w-2xl grid-cols-1 gap-x-6 gap-y-2 text-sm sm:grid-cols-[auto_1fr]">
        <dt className="text-muted">Phone</dt>
        <dd>
          <a href={`tel:${m.phone_e164}`} className="font-medium text-green underline focus:outline-none focus-visible:ring-2 focus-visible:ring-green">
            {spacedPhone(m.phone_e164)}
          </a>
        </dd>
        <dt className="text-muted">Member at</dt>
        <dd>{center.name}</dd>
        <dt className="text-muted">Member since</dt>
        <dd>{formatAdded(m.created_at)}</dd>
        <dt className="text-muted">Privacy notice</dt>
        <dd>
          Confirmed {formatAdded(m.consent_confirmed_at)} by {consentBy}
        </dd>
        <dt className="text-muted">Status</dt>
        <dd>
          <StatusBadge status={paused ? 'paused' : 'active'} />
          {paused && m.status_changed_at && <span> since {formatAdded(m.status_changed_at)}</span>}
          {paused && pauseReason && <span className="mt-1 block text-muted">Reason: {pauseReason}</span>}
          {mustSetPin && <span className="mt-1 block">They haven&apos;t set their own PIN yet.</span>}
        </dd>
      </dl>

      <div className="mt-6 max-w-md rounded-3xl border border-line bg-paper p-6">
        <p className="text-sm text-muted">Balance at {center.name}</p>
        {balance === null ? (
          <>
            <p className="mt-1 text-[28px] font-semibold leading-tight">—</p>
            <p className="mt-1 text-sm">Balance unavailable</p>
          </>
        ) : (
          <p className="mt-1 text-[28px] font-semibold leading-tight">{`${balance} ${balance === 1 ? 'credit' : 'credits'}`}</p>
        )}
        <p className="mt-2 text-sm text-muted">Credits never expire. They can be used only at {center.name}.</p>
        {balance === 0 && <p className="mt-1 text-sm">No credits left. Record their next subscription when they buy one.</p>}
      </div>

      <div className="mt-6">
        <MemberActions
          membershipId={m.id}
          userId={m.user_id}
          maskedPhone={maskPhoneIN(m.phone_e164)}
          name={m.display_name}
          centerId={center.id}
          centerName={center.name}
          viewer={access.role}
          status={paused ? 'paused' : 'active'}
          hasLiveOpeningBalance={m.has_live_opening_balance}
          balance={balance}
          own={own}
          canResetPin={!own && canResetPin}
        />
      </div>

      <section aria-labelledby="history-heading" className="mt-10">
        <h2 id="history-heading" tabIndex={-1} className="mb-4 text-xl font-semibold focus:outline-none focus-visible:ring-2 focus-visible:ring-green">
          History at {center.name}
        </h2>
        {history === null ? (
          <div role="alert" className="rounded-3xl border border-line bg-paper p-6">
            <p className="font-medium text-danger">
              <span aria-hidden="true">! </span>We couldn&apos;t load the history.
            </p>
            <a href={`/console/members/${m.id}${page > 1 ? `?page=${page}` : ''}`} className="mt-2 inline-block font-medium text-green underline">
              Try again
            </a>
          </div>
        ) : history.rows.length === 0 ? (
          <p className="rounded-3xl border border-dashed border-line bg-paper p-10 text-center">
            No credits recorded yet. Record their subscription or add an opening balance from the paper register.
          </p>
        ) : (
          <>
            <div id="history-region">
              <LedgerHistoryTable
                rows={history.rows}
                centerId={center.id}
                centerName={center.name}
                membershipId={m.id}
                memberName={m.display_name}
                viewer={access.role}
                balance={balance}
                paused={paused}
                own={own}
              />
            </div>
            {history.state === 'more' && (
              <ShowMoreButton label="Show older entries" nextPage={page + 1} regionId="history-region" focusIdPrefix="history-row-" />
            )}
            {history.state === 'cap' && <p className="mt-4 rounded-xl bg-mint px-4 py-3 text-sm text-ink">{capText('history')}</p>}
            <p className="mt-4 text-sm text-muted">Balance = sum of all entries.</p>
          </>
        )}
      </section>
    </section>
  );
}
