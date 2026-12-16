import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { SettingsForm } from '@/components/console/SettingsForm';
import { requireConsoleAccess } from '@/lib/access';
import { loadPlatformSettings } from '@/lib/platform-settings';

// Platform settings (08-A, spec API §3 "Page"; FR-6; ux-08a.md §3, §3d). Platform admin only: a center admin opening the
// URL goes to /console before any read (§9 ruling 32, the centers-page rule); the action re-checks the role. No active
// center needed (the values are platform-wide). The client gets exactly the three stored values (`initial`).

const PAGE_TITLE = 'Settings · Wellness Pass';
export const metadata: Metadata = { title: PAGE_TITLE };

const linkClass = 'font-medium text-green underline focus:outline-none focus-visible:ring-2 focus-visible:ring-green';

export default async function SettingsPage() {
  const access = await requireConsoleAccess();
  if (access.role !== 'platform_admin') redirect('/console');
  const settings = await loadPlatformSettings();

  return (
    <section aria-labelledby="settings-title">
      <title>{PAGE_TITLE}</title>
      <p className="text-sm font-semibold uppercase tracking-widest text-green">Network</p>
      <h1 id="settings-title" tabIndex={-1} className="mt-1 text-2xl font-semibold focus:outline-none">
        Settings
      </h1>
      <p className="mt-2 text-sm text-muted">These apply to every center. Staff phones and TV boards pick up a change within 10 minutes.</p>
      {settings === null ? (
        <div role="alert" className="mt-6 rounded-3xl border border-line bg-paper p-6">
          <p className="font-medium text-danger">
            <span aria-hidden="true">! </span>We couldn&apos;t load the settings.
          </p>
          <a href="/console/settings" className={`mt-2 inline-block ${linkClass}`}>
            Try again
          </a>
        </div>
      ) : (
        <>
          <SettingsForm initial={settings} />
          <p className="mt-6 text-sm">
            <a href="/console/audit?scope=platform&category=center" className={linkClass}>
              Past changes are listed in the Audit log.
            </a>
          </p>
        </>
      )}
    </section>
  );
}
