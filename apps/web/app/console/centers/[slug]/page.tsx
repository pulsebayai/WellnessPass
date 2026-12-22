import Link from 'next/link';
import { redirect } from 'next/navigation';
import { AddPersonButton } from '@/components/console/AddPersonDialog';
import { CenterStatusAction } from '@/components/console/CenterStatusAction';
import { PosterActions } from '@/components/console/PosterActions';
import { formatAdded, loadStaffRows, StaffTable } from '@/components/console/StaffTable';
import type { CenterRow } from '@/components/console/CentersTable';
import { StatusBadge } from '@/components/ui/StatusBadge';
import { requireConsoleAccess } from '@/lib/access';
import { supabaseServer } from '@/lib/supabase-server';

// Center detail (spec UX §3c), platform admin only (AC-26). Step 22: "+ Add center admin" and Deactivate on an active
// center; an inactive center shows only "Reactivate center" and a read-only admin table (UX-AC-21). Reset PIN and
// Remove on admin rows (step 23) only on an active center. 13 P5: an active center shows a "Check-in poster" section
// whose actions name this page's center id (D-30), never the active-center cookie; an inactive center has none.
export default async function CenterDetailPage({ params }: { params: Promise<{ slug: string }> }) {
  const access = await requireConsoleAccess();
  if (access.role !== 'platform_admin') redirect('/console');
  const { slug } = await params;

  const supabase = await supabaseServer();
  const { data, error } = await supabase
    .from('centers')
    .select('id, slug, name, location, timezone, is_active, created_at')
    .eq('slug', slug)
    .maybeSingle();
  const back = (
    <Link href="/console/centers" className="text-sm font-medium text-green underline">
      All centers
    </Link>
  );

  if (error) {
    return (
      <section>
        {back}
        <div role="alert" className="mt-4 rounded-3xl border border-line bg-paper p-6">
          <p className="font-medium text-danger">
            <span aria-hidden="true">! </span>We couldn&apos;t load centers.
          </p>
          <a href={`/console/centers/${encodeURIComponent(slug)}`} className="mt-2 inline-block font-medium text-green underline">
            Try again
          </a>
        </div>
      </section>
    );
  }
  if (!data) {
    return (
      <section>
        {back}
        <h1 className="mt-4 text-2xl font-semibold">Center not found.</h1>
      </section>
    );
  }

  const center = data as CenterRow;
  const admins = await loadStaffRows(center.id, 'center_admin');
  return (
    <section aria-labelledby="center-title">
      {back}
      <div className="mt-4 flex flex-wrap items-center gap-3">
        <h1 id="center-title" className="text-2xl font-semibold">
          {center.name}
        </h1>
        <StatusBadge status={center.is_active ? 'active' : 'inactive'} />
      </div>
      {!center.is_active && <p className="mt-2 text-sm">This center is inactive. Its staff and admins can&apos;t use it.</p>}

      <dl className="mt-6 grid max-w-xl grid-cols-[auto_1fr] gap-x-6 gap-y-2 text-sm">
        <dt className="text-muted">Identifier</dt>
        <dd className="font-mono">{center.slug}</dd>
        <dt className="text-muted">Location</dt>
        <dd>{center.location ?? '—'}</dd>
        <dt className="text-muted">Timezone</dt>
        <dd>{center.timezone}</dd>
        <dt className="text-muted">Created</dt>
        <dd>{formatAdded(center.created_at)}</dd>
      </dl>

      {center.is_active && (
        <div className="mt-8">
          <h2 className="text-lg font-semibold">Check-in poster</h2>
          <p className="mb-3 mt-1 text-sm">{`Members scan this code with the Wellness Pass app to check in at ${center.name}.`}</p>
          <PosterActions variant="detail" centerId={center.id} slug={center.slug} />
        </div>
      )}

      <div className="mb-3 mt-8 flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-lg font-semibold">Center admins</h2>
        {center.is_active && <AddPersonButton role="center_admin" centerId={center.id} centerName={center.name} viewer="platform_admin" />}
      </div>
      {admins === null ? (
        <p role="alert" className="font-medium text-danger">
          <span aria-hidden="true">! </span>We couldn&apos;t load center admins.
        </p>
      ) : admins.length === 0 ? (
        <p className="rounded-3xl border border-dashed border-line bg-paper p-8 text-center">
          No center admin yet. Add one so they can set up staff.
        </p>
      ) : (
        <StaffTable
          rows={admins}
          viewerId={access.userId}
          caption={`Center admins of ${center.name}`}
          showRole={false}
          actions={center.is_active ? { viewerRole: 'platform_admin', centerName: center.name, centerId: center.id } : undefined}
          links={center.is_active ? { switchCenterId: center.id } : undefined}
        />
      )}

      {center.is_active ? (
        <div className="mt-10 rounded-3xl border border-line bg-paper p-6">
          <h2 className="mb-4 text-lg font-semibold">Danger zone</h2>
          <CenterStatusAction centerId={center.id} name={center.name} isActive />
        </div>
      ) : (
        <div className="mt-10">
          <CenterStatusAction centerId={center.id} name={center.name} isActive={false} />
        </div>
      )}
    </section>
  );
}
