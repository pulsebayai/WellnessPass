import { redirect } from 'next/navigation';
import { ConsoleShell } from '@/components/console/ConsoleShell';
import { getConsoleAccess, isAccessError } from '@/lib/access';
import { staleNotice } from '@/lib/stale-notice';
import { ConsoleUnavailable } from './unavailable';

// UX only: every console page and server action calls requireConsoleAccess() itself (P-3 ruling).
// Admission error (A-30, UX-AC-27) → error page without the shell and without children; nobody is signed out.
export default async function ConsoleLayout({ children }: { children: React.ReactNode }) {
  const access = await getConsoleAccess();
  if (isAccessError(access)) return <ConsoleUnavailable />;
  if (!access) redirect('/console/access-changed');
  return (
    <ConsoleShell
      displayName={access.displayName}
      role={access.role}
      centers={access.centers}
      activeCenter={access.activeCenter}
      staleNotice={await staleNotice(access)}
    >
      {children}
    </ConsoleShell>
  );
}
