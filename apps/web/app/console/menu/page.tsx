import type { Metadata } from 'next';
import { MenuEditor } from '@/components/console/MenuEditor';
import { requireConsoleAccess } from '@/lib/access';
import { loadMenu } from '@/lib/menu-query';

// Drinks menu (08-B, D-66; spec-08b API §3; plan B8; ux-08b.md §2). Center admins (own active center) and platform
// admins (the active center). The center is the server-side active center only (URL params are ignored, D-30); the menu
// is read here under the viewer's RLS, and the client gets exactly the center id, its name, the rows (no `code`) and the
// viewer's role (P-B6). Every write names this center explicitly; SQL decides `forbidden` / `center_inactive`.

const PAGE_TITLE = 'Drinks menu · Wellness Pass';
export const metadata: Metadata = { title: PAGE_TITLE };

const linkClass = 'font-medium text-green underline focus:outline-none focus-visible:ring-2 focus-visible:ring-green';

function Heading() {
  return (
    <h1 tabIndex={-1} className="text-2xl font-semibold focus:outline-none">
      Drinks menu
    </h1>
  );
}

function Intro({ centerName }: { centerName: string }) {
  return (
    <p className="mt-2 text-sm text-muted">
      {`What members and staff can order at ${centerName}. Items are listed in the order members see them. Changes show the next time someone opens the order screen; orders already placed keep their names.`}
    </p>
  );
}

export default async function MenuPage() {
  const access = await requireConsoleAccess();
  const center = access.activeCenter;

  if (center === null) {
    return (
      <section>
        <title>{PAGE_TITLE}</title>
        <Heading />
        <div className="mt-6 rounded-3xl border border-dashed border-line bg-paper p-10 text-center">
          <p>No active centers yet. Create a center to set up its menu.</p>
          <a href="/console/centers" className={`mt-2 inline-block ${linkClass}`}>
            Go to Centers
          </a>
        </div>
      </section>
    );
  }

  const rows = await loadMenu(center.id);
  if (rows === null) {
    return (
      <section>
        <title>{PAGE_TITLE}</title>
        <Heading />
        <Intro centerName={center.name} />
        <div role="alert" className="mt-6 rounded-3xl border border-line bg-paper p-6">
          <p className="font-medium text-danger">
            <span aria-hidden="true">! </span>We couldn&apos;t load the menu.
          </p>
          <a href="/console/menu" className={`mt-2 inline-block ${linkClass}`}>
            Try again
          </a>
        </div>
      </section>
    );
  }

  return (
    <section>
      <title>{PAGE_TITLE}</title>
      <Heading />
      <Intro centerName={center.name} />
      <MenuEditor centerId={center.id} centerName={center.name} rows={rows} role={access.role} />
    </section>
  );
}
