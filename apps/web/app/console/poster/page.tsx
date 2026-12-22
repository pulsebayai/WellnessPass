import type { Metadata } from 'next';
import { PosterActions, PosterOfflineLine } from '@/components/console/PosterActions';
import { PosterPreview } from '@/components/console/PosterPreview';
import { requireConsoleAccess } from '@/lib/access';

// Check-in poster (13 P4; spec API §5, FR-4, AC-6; ux.md §2). Center admins (own active center) and platform admins
// (the active center). The center is the server-side active center only (URL params are ignored, D-30); no read
// beyond console admission. Both actions and the preview name this center's id explicitly; the poster routes decide.
// Read-only page: no write, no dialog, no polling.

const PAGE_TITLE = 'Check-in poster · Wellness Pass';
export const metadata: Metadata = { title: PAGE_TITLE };

const linkClass = 'font-medium text-green underline focus:outline-none focus-visible:ring-2 focus-visible:ring-green';

function Heading() {
  return (
    <h1 tabIndex={-1} className="text-2xl font-semibold focus:outline-none">
      Check-in poster
    </h1>
  );
}

export default async function PosterPage() {
  const access = await requireConsoleAccess();
  const center = access.activeCenter;

  if (center === null) {
    return (
      <section>
        <title>{PAGE_TITLE}</title>
        <Heading />
        <div className="mt-6 rounded-3xl border border-dashed border-line bg-paper p-10 text-center">
          <p>No active centers yet. Create a center to get its check-in poster.</p>
          <a href="/console/centers" className={`mt-2 inline-block ${linkClass}`}>
            Go to Centers
          </a>
        </div>
      </section>
    );
  }

  return (
    <section className="break-words">
      <title>{PAGE_TITLE}</title>
      <Heading />
      <p className="mt-2 text-sm text-muted">
        {`Members scan this code with the Wellness Pass app to check in at ${center.name}. Print it and put it up where members arrive.`}
      </p>
      <PosterOfflineLine />

      <div className="mt-6 flex flex-col gap-6 rounded-3xl border border-line bg-paper p-4 md:flex-row md:items-start md:p-6">
        <PosterPreview centerId={center.id} name={center.name} slug={center.slug} />
        <div className="flex min-w-0 flex-col gap-4">
          <p className="text-sm">
            The A5 poster shows the center name, this code, three steps to check in, “Tea + Shake Combo - 1 Credit” and the
            center code.
          </p>
          <PosterActions variant="page" centerId={center.id} slug={center.slug} />
        </div>
      </div>

      <h2 className="mt-8 text-xl font-semibold">How to print</h2>
      <ol className="mt-3 list-decimal space-y-1 pl-6">
        <li>Select Open print page.</li>
        <li>In the new tab, press Ctrl + P (Cmd + P on a Mac).</li>
        <li>Choose A5 paper and 100% scale, and turn off headers and footers.</li>
        <li>Check that the print preview shows one page with the whole code, then print.</li>
        <li>
          Put the poster up where members arrive, at eye level and out of direct glare. Scan it once with the app to check it
          works.
        </li>
      </ol>
      <p className="mt-6 text-sm text-muted">
        {`The code never changes for ${center.name}. If a poster is torn or faded, print a new one: old and new posters both work.`}
      </p>
    </section>
  );
}
