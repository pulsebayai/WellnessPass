import Link from 'next/link';
import { StatusBadge } from '@/components/ui/StatusBadge';
import { NewCenterButton } from './NewCenterDialog';
import { supabaseServer } from '@/lib/supabase-server';

// Platform admin centers list (spec UX §3a) with "+ New center" (B, step 22).

export type CenterRow = { id: string; slug: string; name: string; location: string | null; timezone: string; is_active: boolean; created_at: string };

/** Every center the viewer can read (RLS: all for a platform admin), active first, then by name. Null on error. */
export async function loadCenters(): Promise<CenterRow[] | null> {
  const supabase = await supabaseServer();
  const { data, error } = await supabase.from('centers').select('id, slug, name, location, timezone, is_active, created_at').order('name');
  if (error || !data) return null;
  return (data as CenterRow[]).sort((a, b) => Number(b.is_active) - Number(a.is_active) || a.name.localeCompare(b.name));
}

export function CentersTable({ rows }: { rows: CenterRow[] }) {
  return (
    <div className="overflow-x-auto rounded-3xl border border-line bg-paper">
      <table className="w-full text-left text-sm">
        <caption className="sr-only">Centers</caption>
        <thead className="border-b border-line text-xs uppercase tracking-wide text-muted">
          <tr>
            <th scope="col" className="px-4 py-3 font-semibold">Name</th>
            <th scope="col" className="px-4 py-3 font-semibold">Identifier</th>
            <th scope="col" className="px-4 py-3 font-semibold">Location</th>
            <th scope="col" className="px-4 py-3 font-semibold">Status</th>
            <th scope="col" className="px-4 py-3 font-semibold">
              <span className="sr-only">Details</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map((c) => (
            <tr key={c.id} className="border-b border-line last:border-b-0">
              <td className="px-4 py-3 font-medium">{c.name}</td>
              <td className="px-4 py-3 font-mono text-xs">{c.slug}</td>
              <td className="px-4 py-3">{c.location ?? ''}</td>
              <td className="px-4 py-3">
                <StatusBadge status={c.is_active ? 'active' : 'inactive'} />
              </td>
              <td className="px-4 py-3 text-right">
                <Link href={`/console/centers/${c.slug}`} aria-label={`Open ${c.name}`} className="font-medium text-green underline">
                  Open
                </Link>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** Centers content: `/console/centers`, and the `/console` landing for a platform admin without an active center. */
export async function CentersSection({ retryHref }: { retryHref: string }) {
  const rows = await loadCenters();
  return (
    <section aria-labelledby="centers-title">
      <div className="mb-6 flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="text-sm font-semibold uppercase tracking-widest text-green">Network</p>
          <h1 id="centers-title" className="mt-1 text-2xl font-semibold">
            Centers
          </h1>
        </div>
        <NewCenterButton />
      </div>
      {rows === null ? (
        <div role="alert" className="rounded-3xl border border-line bg-paper p-6">
          <p className="font-medium text-danger">
            <span aria-hidden="true">! </span>We couldn&apos;t load centers.
          </p>
          <a href={retryHref} className="mt-2 inline-block font-medium text-green underline">
            Try again
          </a>
        </div>
      ) : rows.length === 0 ? (
        <p className="rounded-3xl border border-dashed border-line bg-paper p-10 text-center">
          No centers yet. Create the first center, then add its center admin.
        </p>
      ) : (
        <CentersTable rows={rows} />
      )}
    </section>
  );
}
