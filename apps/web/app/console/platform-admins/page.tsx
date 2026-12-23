import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { AddPlatformAdminButton } from '@/components/console/AddPersonDialog';
import { PlatformAdminsTable, type PlatformAdminTableRow } from '@/components/console/PlatformAdminsTable';
import { formatAdded } from '@/components/console/StaffTable';
import { requireConsoleAccess } from '@/lib/access';
import { PLATFORM_ADMINS_MAX } from '@/lib/platform-admins';
import { loadPlatformAdmins, type PlatformAdminAddedBy } from '@/lib/platform-admins-query';
import { supabaseServer } from '@/lib/supabase-server';

// 12 Platform admins (spec API §3; ux §2). Platform admin only: anyone else admitted to the console goes to /console
// before any read (Settings rule). No center is needed or used. Phones are masked by `loadPlatformAdmins` on the
// server (D-27); the client gets masked phones and worded dates only.

const PAGE_TITLE = 'Platform admins · Wellness Pass';
export const metadata: Metadata = { title: PAGE_TITLE };

const PAGE_HREF = '/console/platform-admins';
const H1_ID = 'platform-admins-title';
const linkClass = 'font-medium text-green underline focus:outline-none focus-visible:ring-2 focus-visible:ring-green';

function addedByText(a: PlatformAdminAddedBy): string {
  if (a.kind === 'initial') return 'Initial setup';
  if (a.kind === 'former') return 'A former platform admin';
  return a.name;
}

export default async function PlatformAdminsPage() {
  const access = await requireConsoleAccess();
  if (access.role !== 'platform_admin') redirect('/console');
  const result = await loadPlatformAdmins(await supabaseServer(), access.userId);

  const rows: PlatformAdminTableRow[] = result.ok
    ? result.rows.map((r) => ({
        assignmentId: r.assignmentId,
        userId: r.userId,
        name: r.name,
        maskedPhone: r.maskedPhone,
        mustChangePin: r.mustChangePin,
        since: formatAdded(r.since),
        addedBy: addedByText(r.addedBy),
        isSelf: r.isSelf,
      }))
    : [];
  const n = rows.length;

  return (
    <section aria-labelledby={H1_ID}>
      <title>{PAGE_TITLE}</title>
      <p className="text-sm font-semibold uppercase tracking-widest text-green">Network</p>
      <h1 id={H1_ID} tabIndex={-1} className="mt-1 text-2xl font-semibold focus:outline-none">
        Platform admins
      </h1>
      <p className="mt-2 text-sm text-muted">
        Platform admins can create centers, assign center admins and change network settings at every center. Keep at least
        two, so one can reset the other&apos;s PIN.
      </p>
      {!result.ok ? (
        <div role="alert" className="mt-6 rounded-3xl border border-line bg-paper p-6">
          <p className="font-medium text-danger">
            <span aria-hidden="true">! </span>We couldn&apos;t load the platform admins.
          </p>
          <a href={PAGE_HREF} className={`mt-2 inline-block ${linkClass}`}>
            Try again
          </a>
        </div>
      ) : (
        <>
          <div className="mt-6 flex flex-wrap items-start justify-between gap-3">
            <p className="mt-3 text-base">{`${n} of ${PLATFORM_ADMINS_MAX} platform admins`}</p>
            <AddPlatformAdminButton count={n} />
          </div>
          {n === 1 && (
            <div className="mt-4 flex gap-3 rounded-3xl bg-lime p-4 text-ink">
              <span aria-hidden="true" className="font-semibold">
                i
              </span>
              <p>You&apos;re the only platform admin. Add a second one so someone can reset your PIN if you&apos;re locked out.</p>
            </div>
          )}
          <div className="mt-6">
            <PlatformAdminsTable rows={rows} h1Id={H1_ID} />
          </div>
          <p className="mt-6 text-sm">
            <a href="/console/audit?scope=platform&category=role" className={linkClass}>
              Past changes are listed in the Audit log.
            </a>
          </p>
          <p className="mt-2 text-xs text-muted">Changes take effect at once. Nobody is notified: tell the person yourself.</p>
        </>
      )}
    </section>
  );
}
