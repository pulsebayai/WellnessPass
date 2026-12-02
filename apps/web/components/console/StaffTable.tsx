import { maskPhoneIN, type ConsoleCenter } from '@wp/domain';
import { StatusBadge } from '@/components/ui/StatusBadge';
import { AddPersonButton } from './AddPersonDialog';
import { PersonLink } from './PersonLink';
import { PersonRowActions } from './PersonRowActions';
import { supabaseServer } from '@/lib/supabase-server';

// Server-only (no 'use client'): full phone numbers are read here and masked before anything is rendered, so neither
// the HTML nor the RSC payload ever holds one (AC-34, P-7). The full number is shown only on person detail (B).

export type StaffRow = {
  id: string;
  userId: string;
  name: string;
  role: 'staff' | 'center_admin';
  maskedPhone: string;
  last4: string;
  mustSetPin: boolean;
  createdAt: string;
};

type AssignmentRead = {
  id: string;
  role: string;
  created_at: string;
  user_id: string;
  profiles: { display_name: string; phone_e164: string } | null;
};

const ROLE_LABEL: Record<StaffRow['role'], string> = { staff: 'Staff', center_admin: 'Center admin' };

/**
 * Active role assignments at one center through the viewer's RLS (spec API → Reads), plus the pending-PIN flag from
 * `auth_pins` (AC-35). Returns null on a read error.
 */
export async function loadStaffRows(centerId: string, onlyRole?: StaffRow['role']): Promise<StaffRow[] | null> {
  const supabase = await supabaseServer();
  let query = supabase
    .from('role_assignments')
    .select('id, role, created_at, user_id, profiles(display_name, phone_e164)')
    .eq('center_id', centerId)
    .is('revoked_at', null);
  if (onlyRole) query = query.eq('role', onlyRole);
  const { data, error } = await query;
  if (error || !data) return null;

  const reads = (data as unknown as AssignmentRead[]).filter(
    (r): r is AssignmentRead & { role: StaffRow['role'] } => r.role === 'staff' || r.role === 'center_admin',
  );
  const userIds = [...new Set(reads.map((r) => r.user_id))];
  const pending = new Set<string>();
  if (userIds.length > 0) {
    const { data: pins, error: pinsError } = await supabase.from('auth_pins').select('user_id, must_change_pin').in('user_id', userIds);
    if (pinsError || !pins) return null;
    for (const p of pins as { user_id: string; must_change_pin: boolean }[]) if (p.must_change_pin) pending.add(p.user_id);
  }

  return reads
    .map((r) => {
      const phone = r.profiles?.phone_e164 ?? '';
      const masked = maskPhoneIN(phone);
      return {
        id: r.id,
        userId: r.user_id,
        name: r.profiles?.display_name ?? '',
        role: r.role,
        maskedPhone: masked,
        last4: masked.startsWith('+91') ? masked.slice(-4) : '',
        mustSetPin: pending.has(r.user_id),
        createdAt: r.created_at,
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name));
}

export function formatAdded(iso: string): string {
  return new Date(iso).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' });
}

/** Masked phone, read by screen readers as "phone ending 1 2 3 4" (spec UX §0). */
export function MaskedPhone({ masked, last4 }: { masked: string; last4: string }) {
  if (!last4) return <span>{masked}</span>;
  return (
    <>
      <span aria-hidden="true">{masked}</span>
      <span className="sr-only">phone ending {last4.split('').join(' ')}</span>
    </>
  );
}

/** Row actions (step 23): who is viewing, and where. Absent → read-only table (inactive center detail). */
export type StaffTableActions = {
  viewerRole: 'platform_admin' | 'center_admin';
  centerName: string;
  /** The center this table lists (A-43): row actions (Reset PIN) always apply here, for both viewer roles. */
  centerId: string;
};

/** Center admins never manage center admins (D-16, AC-8); nobody acts on their own row. The server rejects both
 * anyway (console-admin SQL authZ); this only decides what is offered. */
export function rowAction(r: Pick<StaffRow, 'userId' | 'role'>, viewerId: string, viewerRole: StaffTableActions['viewerRole']): 'none' | 'managed' | 'actions' {
  if (r.userId === viewerId) return 'none';
  if (viewerRole === 'center_admin' && r.role === 'center_admin') return 'managed';
  return 'actions';
}

/** Name links to person detail (step 24). `switchCenterId`: make that center active first (center detail, §3c). */
export type StaffTableLinks = { switchCenterId?: string };

/** People table (spec UX §4b, §3c); B adds Reset PIN and Remove (step 23) and name links to person detail (step 24). */
export function StaffTable({
  rows,
  viewerId,
  caption,
  showRole = true,
  actions,
  links,
}: {
  rows: StaffRow[];
  viewerId: string;
  caption: string;
  showRole?: boolean;
  actions?: StaffTableActions;
  /** Absent → names are plain text (inactive center detail: its people can't be opened). */
  links?: StaffTableLinks;
}) {
  return (
    <div className="overflow-x-auto rounded-3xl border border-line bg-paper">
      <table className="w-full text-left text-sm">
        <caption className="sr-only">{caption}</caption>
        <thead className="border-b border-line text-xs uppercase tracking-wide text-muted">
          <tr>
            <th scope="col" className="px-4 py-3 font-semibold">Name</th>
            {showRole && <th scope="col" className="px-4 py-3 font-semibold">Role</th>}
            <th scope="col" className="px-4 py-3 font-semibold">Phone</th>
            <th scope="col" className="px-4 py-3 font-semibold">Status</th>
            <th scope="col" className="px-4 py-3 font-semibold">Added</th>
            {actions && (
              <th scope="col" className="px-4 py-3 font-semibold">
                <span className="sr-only">Actions</span>
              </th>
            )}
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.id} className="border-b border-line last:border-b-0">
              <td className="px-4 py-3 font-medium">
                {links ? <PersonLink href={`/console/people/${r.id}`} name={r.name} switchCenterId={links.switchCenterId} /> : r.name}
                {r.userId === viewerId && <span className="ml-2 rounded-full bg-mint px-2 py-0.5 text-xs text-green">You</span>}
              </td>
              {showRole && <td className="px-4 py-3">{ROLE_LABEL[r.role]}</td>}
              <td className="px-4 py-3 whitespace-nowrap">
                <MaskedPhone masked={r.maskedPhone} last4={r.last4} />
              </td>
              <td className="px-4 py-3">
                <StatusBadge status={r.mustSetPin ? 'must_set_pin' : 'active'} />
              </td>
              <td className="px-4 py-3 whitespace-nowrap text-muted">{formatAdded(r.createdAt)}</td>
              {actions && (
                <td className="px-4 py-3">
                  {(() => {
                    const kind = rowAction(r, viewerId, actions.viewerRole);
                    if (kind === 'managed') return <span className="text-sm text-muted">Managed by platform admin</span>;
                    if (kind === 'none') return null;
                    return (
                      <PersonRowActions
                        person={{ assignmentId: r.id, userId: r.userId, name: r.name, maskedPhone: r.maskedPhone }}
                        centerName={actions.centerName}
                        centerId={actions.centerId}
                      />
                    );
                  })()}
                </td>
              )}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** Staff content for the active center: shared by the `/console` landing and `/console/staff` (spec UX §4b). */
export async function StaffSection({
  center,
  viewerId,
  viewerRole,
  retryHref,
}: {
  center: ConsoleCenter;
  viewerId: string;
  viewerRole: 'platform_admin' | 'center_admin';
  retryHref: string;
}) {
  const rows = await loadStaffRows(center.id);
  return (
    <section aria-labelledby="staff-title">
      <p className="text-sm font-semibold tracking-wide text-green">{center.name}</p>
      <div className="mb-6 mt-1 flex flex-wrap items-center justify-between gap-3">
        <h1 id="staff-title" className="text-2xl font-semibold">
          Staff
        </h1>
        <AddPersonButton role="staff" centerId={center.id} centerName={center.name} viewer={viewerRole} />
      </div>
      {rows === null ? (
        <div role="alert" className="rounded-3xl border border-line bg-paper p-6">
          <p className="font-medium text-danger">
            <span aria-hidden="true">! </span>We couldn&apos;t load staff.
          </p>
          <a href={retryHref} className="mt-2 inline-block font-medium text-green underline">
            Try again
          </a>
        </div>
      ) : rows.length === 0 ? (
        <p className="rounded-3xl border border-dashed border-line bg-paper p-10 text-center">
          No staff yet. Add the people who serve at the counter; they sign in on the Android app.
        </p>
      ) : (
        <StaffTable
          rows={rows}
          viewerId={viewerId}
          caption={`Staff at ${center.name}`}
          actions={{ viewerRole, centerName: center.name, centerId: center.id }}
          links={{}}
        />
      )}
    </section>
  );
}
