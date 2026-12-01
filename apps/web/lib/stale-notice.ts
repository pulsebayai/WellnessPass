import { cookies } from 'next/headers';
import type { Admitted } from './access';
import { ACTIVE_CENTER_COOKIE } from './active-center';
import { supabaseServer } from './supabase-server';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Stale active-center line (A-4; designer §2 naming rule, UX-AC-28). Shown only when the cookie named a center that
 * is no longer eligible and another center is shown instead. The old name is used only for a platform admin whose
 * by-id lookup returns a row (their eligible set is every active center). A center admin never gets a name and no
 * lookup is made: what they can read is not their eligible set. The raw cookie value is never rendered.
 */
export async function staleNotice(access: Admitted): Promise<string | null> {
  if (!access.staleCenter || !access.activeCenter) return null;
  const showing = access.activeCenter.name;
  let oldName: string | null = null;
  if (access.role === 'platform_admin') {
    const cookieValue = (await cookies()).get(ACTIVE_CENTER_COOKIE)?.value ?? '';
    if (UUID.test(cookieValue)) {
      try {
        const supabase = await supabaseServer();
        const { data, error } = await supabase.from('centers').select('name').eq('id', cookieValue).maybeSingle();
        oldName = !error && typeof data?.name === 'string' ? data.name : null;
      } catch {
        oldName = null; // lookup failure → no-name copy, never an error state (§2)
      }
    }
  }
  return oldName
    ? `${oldName} is no longer available to you. Showing ${showing}.`
    : `The center you were viewing is no longer available to you. Showing ${showing}.`;
}
