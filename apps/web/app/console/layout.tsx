import { cookies } from 'next/headers';
import { ConsoleShell } from '@/components/console/ConsoleShell';
import { requireConsoleAccess, type Admitted } from '@/lib/access';
import { ACTIVE_CENTER_COOKIE } from '@/lib/active-center';
import { supabaseServer } from '@/lib/supabase-server';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Stale active-center line (A-4; designer step-13 ruling, spec UX §2/§10). Shown only when the cookie named a center
 * that is no longer eligible and another center is shown instead. The old name is used only when RLS still lets the
 * viewer read it (platform admin); the raw cookie value is never rendered.
 */
async function staleNotice(access: Admitted): Promise<string | null> {
  if (!access.staleCenter || !access.activeCenter) return null;
  const showing = access.activeCenter.name;
  const cookieValue = (await cookies()).get(ACTIVE_CENTER_COOKIE)?.value ?? '';
  let oldName: string | null = null;
  if (UUID.test(cookieValue)) {
    const supabase = await supabaseServer();
    const { data } = await supabase.from('centers').select('name').eq('id', cookieValue).maybeSingle();
    oldName = typeof data?.name === 'string' ? data.name : null;
  }
  return oldName
    ? `${oldName} is no longer available to you. Showing ${showing}.`
    : `The center you were viewing is no longer available to you. Showing ${showing}.`;
}

// UX only: every console page and server action calls requireConsoleAccess() itself (P-3 ruling).
export default async function ConsoleLayout({ children }: { children: React.ReactNode }) {
  const access = await requireConsoleAccess();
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
