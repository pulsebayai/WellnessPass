'use server';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { normalizePhoneIN } from '@wp/domain';
import { ConsoleUnavailableError, isAccessError, probeAccess, requireConsoleAccess } from '@/lib/access';
import { ACTIVE_CENTER_COOKIE, resolveActiveCenter, writeActiveCenter } from '@/lib/active-center';
import { pinLogin, supabaseServer, supabaseWithToken } from '@/lib/supabase-server';

export type LoginState = { error?: string };

const MESSAGES: Record<string, string> = {
  invalid: 'Phone or PIN is incorrect.',
  invalid_request: 'Phone or PIN is incorrect.',
  rate_limited: 'Too many attempts. Please wait a minute and try again.',
  error: 'Something went wrong. Try again.',
};

/** Best-effort local sign-out of a session minted for a sign-in that is not completed; errors ignored. */
async function revokeThrowaway(accessToken: string, refreshToken: string) {
  try {
    const throwaway = supabaseWithToken(accessToken);
    await throwaway.auth.setSession({ access_token: accessToken, refresh_token: refreshToken });
    await throwaway.auth.signOut({ scope: 'local' });
  } catch {
    // ignored: the session expires on its own; no cookie was written
  }
}

export async function signIn(_prev: LoginState, form: FormData): Promise<LoginState> {
  const phone = normalizePhoneIN(String(form.get('phone') ?? ''));
  const pin = String(form.get('pin') ?? '');
  if (!phone.ok || !/^\d{6}$/.test(pin)) return { error: MESSAGES.invalid };

  const r = await pinLogin(phone.e164, pin);
  if (!r.ok) {
    if (r.code === 'locked') return { error: `Too many attempts. Try again in ${r.retryAfterMin ?? 15} min or ask your center admin.` };
    return { error: MESSAGES[r.code] ?? MESSAGES.error };
  }

  // Admission BEFORE any cookie is written (AC-24, review B4): probeAccess reads with the bare token and never
  // writes cookies. A rejected sign-in revokes only the session just minted (scope 'local'), never the user's
  // sessions on other devices.
  // An admission error (A-30) is not a rejection: same throwaway sign-out, but the §10 `error` copy.
  const access = await probeAccess(r.access_token);
  if (isAccessError(access) || !access.admitted) {
    await revokeThrowaway(r.access_token, r.refresh_token);
    return { error: isAccessError(access) ? MESSAGES.error : 'This console is for center admins.' };
  }

  const supabase = await supabaseServer();
  const { error } = await supabase.auth.setSession({ access_token: r.access_token, refresh_token: r.refresh_token });
  if (error) return { error: MESSAGES.error };
  // Active center: a UI preference only (AC-25), written after admission and the session.
  const store = await cookies();
  const { center } = resolveActiveCenter(access.centers, store.get(ACTIVE_CENTER_COOKIE)?.value);
  if (center) await writeActiveCenter(center.id);
  redirect('/console');
}

/**
 * Changes the active center (AC-25, UX-AC-4). A UI preference only: written only for an id in the caller's
 * eligible centers, re-read from the server on every request, never used for authZ.
 */
export async function switchCenter(centerId: string): Promise<{ ok: boolean }> {
  let access;
  try {
    access = await requireConsoleAccess();
  } catch (e) {
    // Admission error (A-30): no cookie write, no sign-out. Redirects (lost admission) still propagate.
    if (e instanceof ConsoleUnavailableError) return { ok: false };
    throw e;
  }
  if (typeof centerId !== 'string' || !access.centers.some((c) => c.id === centerId)) return { ok: false };
  await writeActiveCenter(centerId);
  return { ok: true };
}

export async function signOut() {
  const supabase = await supabaseServer();
  await supabase.auth.signOut({ scope: 'local' });
  redirect('/login');
}
