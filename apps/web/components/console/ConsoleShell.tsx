'use client';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useState } from 'react';
import type { ConsoleCenter } from '@wp/domain';
import { signOut } from '@/app/login/actions';
import { OfflineBanner, useOnline } from '@/components/ui/OfflineBanner';
import { ToastProvider } from '@/components/ui/Toast';
import { CenterPicker } from './CenterPicker';
import { navFor, type ConsoleRole } from './nav';

export type ConsoleShellProps = {
  displayName: string;
  role: ConsoleRole;
  centers: ConsoleCenter[];
  activeCenter: ConsoleCenter | null;
  /** Stale active-center info line (A-4), already worded by the layout; null when not stale. */
  staleNotice: string | null;
  children: React.ReactNode;
};

const ROLE_TAG: Record<ConsoleRole, string> = { platform_admin: 'Platform admin', center_admin: 'Center admin' };

/** Console header, nav and active center (spec UX §2). Receives no personal data beyond the viewer's own name. */
export function ConsoleShell({ displayName, role, centers, activeCenter, staleNotice, children }: ConsoleShellProps) {
  const pathname = usePathname();
  const online = useOnline();
  const [menuOpen, setMenuOpen] = useState(false);
  const items = navFor(role, activeCenter !== null);
  const current = (href: string) =>
    pathname === href || pathname.startsWith(`${href}/`) || (href === '/console/staff' && pathname === '/console' && activeCenter !== null) ||
    (href === '/console/centers' && pathname === '/console' && activeCenter === null);

  return (
    <div className="flex min-h-screen flex-col md:flex-row">
      <nav aria-label="Console" className="border-b border-line bg-paper p-4 md:w-56 md:shrink-0 md:border-b-0 md:border-r">
        <div className="flex flex-wrap items-center justify-between gap-y-2">
          <p className="text-sm font-semibold uppercase tracking-widest text-green">Wellness Pass</p>
          <button
            type="button"
            className="rounded-lg border border-line px-3 py-1 text-sm md:hidden"
            aria-expanded={menuOpen}
            aria-controls="console-nav-list"
            onClick={() => setMenuOpen((o) => !o)}
          >
            Menu
          </button>
        </div>
        <ul id="console-nav-list" className={`mt-6 flex-col gap-1 ${menuOpen ? 'flex' : 'hidden'} md:flex`}>
          {items.map((item) =>
            item.kind === 'link' ? (
              <li key={item.label}>
                <Link
                  href={item.href}
                  aria-current={current(item.href) ? 'page' : undefined}
                  className="block rounded-lg px-3 py-2 font-medium text-ink hover:bg-mint focus:outline-none focus-visible:ring-2 focus-visible:ring-green aria-[current=page]:bg-mint aria-[current=page]:text-green"
                >
                  {item.label}
                </Link>
              </li>
            ) : (
              <li key={item.label}>
                <span aria-disabled="true" className="block rounded-lg px-3 py-2 text-muted">
                  {item.label} <span className="text-xs">· {item.hint}</span>
                </span>
              </li>
            ),
          )}
        </ul>
      </nav>

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-line bg-paper px-6 py-3 md:px-8">
          <span className="rounded-full bg-ink px-2 py-0.5 text-xs font-semibold uppercase tracking-wide text-paper">{ROLE_TAG[role]}</span>
          <p className="rounded-full bg-mint px-3 py-1 text-sm font-medium text-green">
            {activeCenter ? `Center: ${activeCenter.name}` : 'No centers yet'}
          </p>
          {activeCenter && centers.length > 1 && (
            <CenterPicker key={activeCenter.id} centers={centers} activeId={activeCenter.id} disabled={!online} />
          )}
          <div className="ml-auto flex items-center gap-3">
            <span className="text-sm text-muted">{displayName}</span>
            <form action={signOut}>
              <button className="h-10 rounded-lg border border-line px-3 text-sm font-medium focus:outline-none focus-visible:ring-2 focus-visible:ring-green">
                Sign out
              </button>
            </form>
          </div>
        </header>

        <div className="flex flex-col gap-2 px-6 pt-4 empty:hidden md:px-8">
          <OfflineBanner online={online} />
          {staleNotice && (
            <p role="status" className="rounded-lg bg-lime px-3 py-2 text-sm">
              {staleNotice}
            </p>
          )}
        </div>

        <main className="flex-1 p-6 md:p-8">
          <ToastProvider>{children}</ToastProvider>
        </main>
      </div>
    </div>
  );
}
