import Link from 'next/link';
import { StatusBadge } from '@/components/ui/StatusBadge';
import { NewCenterButton } from './NewCenterDialog';
import { loadCentersList, type CenterRow } from '@/lib/centers-query';
import { formatCount } from '@/lib/ops-format';
import { FocusHeadingOnChange } from './FocusHeadingOnChange';

// Platform admin centers list (spec UX §3a) with "+ New center" (B, step 22). Rows come from the paged loader.

export type { CenterRow };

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

const CENTERS_PATH = '/console/centers';
const linkClass = 'font-medium text-green underline focus:outline-none focus-visible:ring-2 focus-visible:ring-green';
const toggleClass =
  'inline-flex min-h-12 items-center rounded-lg border border-line bg-paper px-4 font-medium text-ink hover:bg-mint focus:outline-none focus-visible:ring-2 focus-visible:ring-green';

/** Result line (UX §4, §13 5): default "Showing {n} active centers."; inactive shown "Showing all {n} centers, active first.". */
function resultLine(n: number, showInactive: boolean): string {
  if (showInactive) return n === 1 ? 'Showing 1 center.' : `Showing all ${formatCount(n)} centers, active first.`;
  return n === 1 ? 'Showing 1 active center.' : `Showing ${formatCount(n)} active centers.`;
}

/**
 * Centers content: `/console/centers`, and the `/console` landing for a platform admin without an active center.
 * 08-A (FR-7, UX §4): active centers only unless `showInactive` (`?show=inactive`); the toggle always targets
 * `/console/centers` and shows in every state but the couldn't-load card; the retry keeps the toggle. Reads only through
 * `loadCentersList` (the probe for inactive centers lives there, L-1).
 */
export async function CentersSection({ retryHref, showInactive }: { retryHref: string; showInactive: boolean }) {
  const list = await loadCentersList(showInactive);
  const toggleHref = showInactive ? CENTERS_PATH : `${CENTERS_PATH}?show=inactive`;
  const toggle = (
    <Link href={toggleHref} className={toggleClass}>
      {showInactive ? 'Hide inactive centers' : 'Show inactive centers'}
    </Link>
  );
  return (
    <section aria-labelledby="centers-title">
      <div className="mb-6 flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="text-sm font-semibold uppercase tracking-widest text-green">Network</p>
          <h1 id="centers-title" tabIndex={-1} className="mt-1 text-2xl font-semibold focus:outline-none">
            Centers
          </h1>
        </div>
        <NewCenterButton />
      </div>
      <FocusHeadingOnChange scope="centers-show" value={showInactive ? 'inactive' : 'active'} headingId="centers-title" />
      {list === null ? (
        <div role="alert" className="rounded-3xl border border-line bg-paper p-6">
          <p className="font-medium text-danger">
            <span aria-hidden="true">! </span>We couldn&apos;t load centers.
          </p>
          <a href={retryHref + (showInactive ? '?show=inactive' : '')} className="mt-2 inline-block font-medium text-green underline">
            Try again
          </a>
        </div>
      ) : list.rows.length === 0 ? (
        <>
          <div className="mb-4">{toggle}</div>
          {!showInactive && list.inactiveExist ? (
            <p className="rounded-3xl border border-dashed border-line bg-paper p-10 text-center">
              No active centers. Create a center, or{' '}
              <Link href={toggleHref} className={linkClass}>
                show inactive centers to reactivate one
              </Link>
              .
            </p>
          ) : (
            <p className="rounded-3xl border border-dashed border-line bg-paper p-10 text-center">
              No centers yet. Create the first center, then add its center admin.
            </p>
          )}
        </>
      ) : (
        <>
          <div className="mb-4 flex flex-wrap items-center justify-between gap-4">
            <p data-testid="centers-result-line" className="text-sm text-muted">
              {resultLine(list.rows.length, showInactive)}
            </p>
            {toggle}
          </div>
          <CentersTable rows={list.rows} />
        </>
      )}
    </section>
  );
}
