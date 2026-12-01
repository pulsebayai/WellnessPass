import Link from 'next/link';
import { redirect } from 'next/navigation';
import { formatAdded, loadStaffRows, StaffTable } from '@/components/console/StaffTable';
import type { CenterRow } from '@/components/console/CentersTable';
import { StatusBadge } from '@/components/ui/StatusBadge';
import { requireConsoleAccess } from '@/lib/access';
import { supabaseServer } from '@/lib/supabase-server';

// Center detail (spec UX §3c), platform admin only (AC-26). Read-only in milestone A; B adds the admin actions,
// "+ Add center admin" and Deactivate / Reactivate.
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

      <h2 className="mb-3 mt-8 text-lg font-semibold">Center admins</h2>
      {admins === null ? (
        <p role="alert" className="font-medium text-danger">
          <span aria-hidden="true">! </span>We couldn&apos;t load center admins.
        </p>
      ) : admins.length === 0 ? (
        <p className="rounded-3xl border border-dashed border-line bg-paper p-8 text-center">
          No center admin yet. Add one so they can set up staff.
        </p>
      ) : (
        <StaffTable rows={admins} viewerId={access.userId} caption={`Center admins of ${center.name}`} showRole={false} />
      )}
    </section>
  );
}
