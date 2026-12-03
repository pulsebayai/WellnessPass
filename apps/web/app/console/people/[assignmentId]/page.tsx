import { maskPhoneIN } from '@wp/domain';
import Link from 'next/link';
import { PersonRowActions } from '@/components/console/PersonRowActions';
import { formatAdded, rowAction } from '@/components/console/StaffTable';
import { StatusBadge } from '@/components/ui/StatusBadge';
import { requireConsoleAccess } from '@/lib/access';
import { supabaseServer } from '@/lib/supabase-server';

// Person detail (spec UX §4c, API → Reads "Person detail", UX-AC-22). The only console surface with the full phone
// number (D-27, AC-34). Reads run under the viewer's RLS session only. The assignment must be active and at the
// server-side active center; anything else (other center, removed, guessed id) → "not visible", and the phone is
// read only after that check passes, so it never reaches the HTML or RSC payload. Opening this URL never changes the
// active center (the name link on center detail switches it first, PersonLink). A read error → error state, never
// "not visible" and never a sign-out (A-30).

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ROLE_LABEL = { staff: 'Staff', center_admin: 'Center admin' } as const;
type PersonRole = keyof typeof ROLE_LABEL;

type Person = {
  assignmentId: string;
  userId: string;
  role: PersonRole;
  createdAt: string;
  name: string;
  phoneE164: string;
  mustSetPin: boolean;
};

/** "+919000000002" → "+91 90000 00002" (spec UX §4c). */
function spacedPhone(e164: string): string {
  return /^\+91\d{10}$/.test(e164) ? `+91 ${e164.slice(3, 8)} ${e164.slice(8)}` : e164;
}

async function loadPerson(assignmentId: string, centerId: string): Promise<Person | 'not_visible' | 'error'> {
  if (!UUID_RE.test(assignmentId)) return 'not_visible';
  try {
    const supabase = await supabaseServer();
    // 1. The assignment alone (no profile columns): active and at the active center, or not visible.
    const { data: a, error: aError } = await supabase
      .from('role_assignments')
      .select('id, role, center_id, created_at, user_id')
      .eq('id', assignmentId)
      .eq('center_id', centerId)
      .is('revoked_at', null)
      .maybeSingle();
    if (aError) return 'error';
    const row = a as { id: string; role: string; center_id: string; created_at: string; user_id: string } | null;
    if (!row || row.center_id !== centerId || (row.role !== 'staff' && row.role !== 'center_admin')) return 'not_visible';

    // 2. Only now the profile (full phone) and the pending-PIN flag, both under RLS.
    const { data: p, error: pError } = await supabase
      .from('profiles')
      .select('display_name, phone_e164')
      .eq('id', row.user_id)
      .maybeSingle();
    if (pError) return 'error';
    if (!p) return 'not_visible';
    const { data: pin, error: pinError } = await supabase
      .from('auth_pins')
      .select('must_change_pin')
      .eq('user_id', row.user_id)
      .maybeSingle();
    if (pinError) return 'error';

    const profile = p as { display_name: string; phone_e164: string };
    return {
      assignmentId: row.id,
      userId: row.user_id,
      role: row.role,
      createdAt: row.created_at,
      name: profile.display_name,
      phoneE164: profile.phone_e164,
      mustSetPin: (pin as { must_change_pin: boolean } | null)?.must_change_pin === true,
    };
  } catch {
    return 'error';
  }
}

const backLink = (
  <Link href="/console/staff" className="text-sm font-medium text-green underline">
    Staff
  </Link>
);

export default async function PersonDetailPage({ params }: { params: Promise<{ assignmentId: string }> }) {
  const access = await requireConsoleAccess();
  const { assignmentId } = await params;
  const center = access.activeCenter;
  const result = center ? await loadPerson(assignmentId, center.id) : 'not_visible';

  if (result === 'error') {
    return (
      <section>
        {backLink}
        <div role="alert" className="mt-4 rounded-3xl border border-line bg-paper p-6">
          <p className="font-medium text-danger">
            <span aria-hidden="true">! </span>We couldn&apos;t load this person.
          </p>
          <a href={`/console/people/${encodeURIComponent(assignmentId)}`} className="mt-2 inline-block font-medium text-green underline">
            Try again
          </a>
        </div>
      </section>
    );
  }

  if (result === 'not_visible' || !center) {
    return (
      <section>
        {backLink}
        <h1 className="mt-4 text-xl font-semibold">This person isn&apos;t on your staff list.</h1>
      </section>
    );
  }

  const person = result;
  const action = rowAction(person, access.userId, access.role);
  return (
    <section aria-labelledby="person-title">
      {backLink}
      <div className="mb-6 mt-4 flex flex-wrap items-center gap-3">
        <h1 id="person-title" className="text-2xl font-semibold">
          {person.name}
        </h1>
        {person.userId === access.userId && <span className="rounded-full bg-mint px-2 py-0.5 text-xs text-green">You</span>}
      </div>

      <dl className="grid max-w-xl grid-cols-1 gap-x-6 gap-y-2 text-sm sm:grid-cols-[auto_1fr]">
        <dt className="text-muted">Phone</dt>
        <dd>
          <a href={`tel:${person.phoneE164}`} className="font-medium text-green underline">
            {spacedPhone(person.phoneE164)}
          </a>
        </dd>
        <dt className="text-muted">Role</dt>
        <dd>
          {ROLE_LABEL[person.role]} at {center.name}
        </dd>
        <dt className="text-muted">Status</dt>
        <dd>
          <StatusBadge status={person.mustSetPin ? 'must_set_pin' : 'active'} />
        </dd>
        <dt className="text-muted">Added</dt>
        <dd>{formatAdded(person.createdAt)}</dd>
      </dl>

      <div className="mt-8">
        {action === 'managed' && <p className="text-sm text-muted">Managed by platform admin</p>}
        {action === 'actions' && (
          <PersonRowActions
            person={{ assignmentId: person.assignmentId, userId: person.userId, name: person.name, maskedPhone: maskPhoneIN(person.phoneE164) }}
            centerName={center.name}
            centerId={center.id}
            backToStaffAfterRemove
          />
        )}
      </div>
    </section>
  );
}
